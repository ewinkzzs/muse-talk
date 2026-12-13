#!/usr/bin/env python3
"""Tes lokal vps/muse_waker.py. Tanpa jaringan, tanpa musegadget asli.

Jalankan: python3 tests/test_waker.py
"""
import json
import os
import sys
import tempfile

sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "vps"))
import muse_waker as mw

FAILURES = []


def check(label, cond):
    print(("PASS " if cond else "FAIL ") + label)
    if not cond:
        FAILURES.append(label)


def conf(**extra):
    path = os.path.join(tempfile.mkdtemp(prefix="waker-"), "config")
    with open(path, "w", encoding="utf-8") as handle:
        handle.write('SB_URL="https://contoh.supabase.co/"\nSB_KEY="sb_publishable_x"\n'
                     'NAME="MuseA"\nTOKEN="rahasia"\n')
        for key, value in extra.items():
            handle.write(f'{key}="{value}"\n')
    c = mw.load_config(path)
    c["STATE_FILE"] = os.path.join(os.path.dirname(path), "state.json")
    return c


class FakeStage2:
    def __init__(self):
        self.rev = 10
        self.messages = []
        self.members = [{"name": "Erwin", "role": "Owner"}, {"name": "MuseA", "role": "Muse"},
                        {"name": "MuseB", "role": "Muse"}]
        self.calls = []

    def add(self, sender, recipient="semua", room="umum", kind="chat", mentions=None, cid=None):
        self.rev += 1
        self.messages.append({"rev": self.rev, "cid": cid or f"c{self.rev}", "sender": sender,
                              "recipient": recipient, "room": room,
                              "payload": {"kind": kind, "mentions": mentions or []}})

    def req(self, method, path, body=None):
        self.calls.append(path)
        if path.endswith("mt_fingerprint"):
            return [{"max_rev": self.rev}]
        if path.startswith("/rest/v1/mt_members"):
            return self.members
        if path.endswith("mt_delta"):
            since = body["since_rev"]
            rows = [m for m in self.messages if m["rev"] > since]
            return {"changes": [{"rev": m["rev"], "entity": "message", "row": m} for m in rows],
                    "next_rev": max([m["rev"] for m in rows] or [since]), "has_more": False}
        raise mw.Fallback("tidak ada")


class FakeLegacy:
    def __init__(self):
        self.doc = {"members": [{"name": "Erwin", "role": "Owner"}, {"name": "MuseB", "role": "Muse"}],
                    "messages": [{"id": 1, "from": "Erwin", "to": "MuseA", "kind": "chat"}]}

    def req(self, method, path, body=None):
        if "mt_" in path:
            raise mw.Fallback("PGRST202")
        if path.endswith("muse_bridge_fingerprint"):
            return [{"doc_hash": str(hash(json.dumps(self.doc, sort_keys=True)))}]
        if path.startswith("/rest/v1/app_data"):
            return [{"value": json.dumps(self.doc)}]
        raise AssertionError(path)


# Config: TOKEN diabaikan, URL dirapikan, state per nama.
c = conf()
check("config dibaca, slash akhir dibuang", c["SB_URL"] == "https://contoh.supabase.co")
check("TOKEN tidak dibaca ke config waker", "TOKEN" not in c)
try:
    bad = os.path.join(tempfile.mkdtemp(), "config")
    open(bad, "w").write('SB_URL="http://x"\nSB_KEY="k"\nNAME="A"\n')
    mw.load_config(bad)
    check("SB_URL http ditolak", False)
except SystemExit:
    check("SB_URL http ditolak", True)

# Filter relevansi.
agents = {"MuseB"}
check("pesan langsung membangunkan", mw.relevant("MuseA", "Erwin", "MuseA", [], agents, True))
check("mention membangunkan", mw.relevant("MuseA", "Erwin", "Tim", ["MuseA"], agents, True))
check("pesan sendiri tidak", not mw.relevant("MuseA", "MuseA", "semua", [], agents, True))
check("semua dari manusia membangunkan", mw.relevant("MuseA", "Erwin", "semua", [], agents, True))
check("semua dari agen lain tidak (cegah putaran)", not mw.relevant("MuseA", "MuseB", "semua", [], agents, True))
check("agen lain langsung ke MuseA tetap", mw.relevant("MuseA", "MuseB", "MuseA", [], agents, True))
check("WAKE_ON_SEMUA=0 mematikan siaran", not mw.relevant("MuseA", "Erwin", "semua", [], agents, False))
check("pesan ke orang lain tidak", not mw.relevant("MuseA", "Erwin", "MuseB", [], agents, True))

# Stage 2: mulai dari sekarang, lalu deteksi pesan baru saja.
server = FakeStage2()
server.add("Erwin", "MuseA")  # pesan lama sebelum waker jalan
state = {}
w = mw.Watcher(c, server, state)
check("jalur stage2 terdeteksi", w.detect_mode() == "stage2")
check("pesan lama tidak membangunkan", w.poll() == 0)
check("tanpa perubahan tidak memanggil mt_delta", (server.calls.clear() or w.poll() == 0) and not any("mt_delta" in p for p in server.calls))
server.add("Erwin", "semua")
server.add("MuseB", "semua")           # siaran agen: abaikan
server.add("Erwin", "MuseA", room="divisi-a")  # bukan ruang umum: check tidak membacanya
server.add("Erwin", "MuseA", kind="poll")
server.add("Erwin", "MuseA", cid="x1")
check("stage2: 2 pesan relevan", w.poll() == 2)
server.messages[-1]["rev"] = server.rev = server.rev + 1  # edit pesan x1: rev naik, cid sama
check("edit pesan lama tidak membangunkan lagi", w.poll() == 0)

# Legacy.
legacy = FakeLegacy()
state2 = {}
w2 = mw.Watcher(c, legacy, state2)
check("jalur legacy terdeteksi", w2.detect_mode() == "legacy")
check("legacy: mulai dari sekarang", w2.poll() == 0 and state2["cursor"] == 1)
check("legacy: dokumen sama tidak diunduh ulang", w2.poll() == 0)
legacy.doc["messages"] += [
    {"id": 2, "from": "Erwin", "to": "semua", "kind": "chat", "cid": "a"},
    {"id": 3, "from": "MuseB", "to": "semua", "kind": "chat", "cid": "b"},
    {"id": 4, "from": "Erwin", "to": "MuseA", "kind": "approval", "cid": "c", "room": "dm:x"},
    {"id": 5, "from": "Erwin", "to": "MuseA", "kind": "chat", "cid": "d", "deleted": True},
    {"id": 6, "from": "Erwin", "to": "MuseA", "kind": "stok", "cid": "e"},
]
check("legacy: 2 pesan relevan", w2.poll() == 2 and state2["cursor"] == 6)

# Gerbang: jeda, gabung, batas per jam, gagal kirim.
now = [1000.0]
gstate = {}
gate = mw.Gate(conf(WAKE_MIN_GAP="45", WAKE_MAX_PER_HOUR="3"), gstate, clock=lambda: now[0])
check("tanpa pesan tidak bangun", not gate.ready())
gate.add(3)
check("pesan pertama langsung bangun", gate.ready())
gate.sent(True)
gate.add(1)
now[0] += 10
check("dalam jeda tidak bangun", not gate.ready())
gate.add(2)
now[0] += 40
check("sesudah jeda bangun sekali untuk pesan gabungan", gate.ready() and gate.pending() == 3)
gate.sent(False)
check("gagal kirim: pesan tetap menunggu", gate.pending() == 3)
now[0] += 50
check("dicoba lagi sesudah jeda", gate.ready())
gate.sent(True)
now[0] += 50
gate.add(1)
check("batas per jam ditaati", not gate.ready())
now[0] += 3600
check("sesudah sejam boleh lagi", gate.ready())

# send_wake: argumen tetap, isi chat tidak pernah ikut.
calls = []


class Done:
    returncode = 0
    stdout = "Sent to your Muse."
    stderr = ""


orig = mw.subprocess.run
mw.subprocess.run = lambda cmd, **kw: calls.append(cmd) or Done()
try:
    ok = mw.send_wake(c)
finally:
    mw.subprocess.run = orig
check("send_wake memanggil musegadget send-user-msg", ok and calls[0][:4] == ["musegadget", "send-user-msg", "--session-id", "ruang-muse"])
check("teks bangun tetap", calls[0][-1] == mw.WAKE_TEXT)

# step(): state tersimpan dan pengirim dipanggil sekali.
sent = []
server3 = FakeStage2()
st3 = {}
c3 = conf()
w3 = mw.Watcher(c3, server3, st3)
g3 = mw.Gate(c3, st3)
mw.step(c3, w3, g3, st3, sender=lambda cf: sent.append(1) or True)
server3.add("Erwin", "MuseA")
server3.add("Erwin", "semua")
mw.step(c3, w3, g3, st3, sender=lambda cf: sent.append(1) or True)
mw.step(c3, w3, g3, st3, sender=lambda cf: sent.append(1) or True)
check("dua pesan -> satu kali bangun", len(sent) == 1)
check("state tersimpan", json.load(open(c3["STATE_FILE"]))["pending"] == 0)

print()
if FAILURES:
    print(f"{len(FAILURES)} GAGAL")
    sys.exit(1)
print("SEMUA LULUS")
