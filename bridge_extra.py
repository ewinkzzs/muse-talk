#!/usr/bin/env python3
"""Perintah tambahan Muse Talk Bridge (jalur dokumen museBridge).

Dipanggil oleh bridge.sh untuk fitur tim:

  izin <kategori> "aksi" ["detail"]    minta izin (kartu Setuju/Tolak)
  izin-cek <cid> [--tunggu DETIK]      cek keputusan izin
  poll "Pertanyaan" "Opsi 1" "Opsi 2"  buat polling (maks 10 opsi)
  vote <cid> <nomor opsi>              beri suara
  skill "Nama" "versi" <url> ["catatan"]  kirim paket skill
  skills                               daftar skill
  stok list|tambah|status|buang ...    papan stok konten
  ruang                                daftar ruangan divisi
  post-ruang <ruang> <teks>            kirim pesan ke ruangan divisi
  netcheck                             cek IP keluar (lewat proxy bila ada)

Konfigurasi dari environment: SB_URL, SB_KEY, NAME, TOKEN.
Proxy dibaca dari HTTPS_PROXY/HTTP_PROXY (diisi bridge.sh dari
PROXY di config). Tidak memakai service role key.
"""
import json
import os
import random
import re
import sys
import time
import urllib.error
import urllib.request
from datetime import datetime, timedelta, timezone

DOC_KEY = "museBridge"
MAX_ATTEMPTS = 5

# Kategori izin. Kategori pagar keras tidak pernah disetujui otomatis.
CATEGORIES = {
    "baca": "Baca data/file",
    "tulis": "Tulis/ubah file",
    "kirim": "Kirim pesan/posting",
    "jaringan": "Akses web/API",
    "jalankan": "Jalankan perintah",
    "akun": "Pengaturan akun",
    "lainnya": "Lainnya",
    "bayar": "Pembayaran",
    "hapus": "Hapus data",
    "password": "Password",
    "otp": "OTP/kode verifikasi",
}
HARD_GUARD = ("bayar", "hapus", "password", "otp")
# Kata kunci pagar keras: walau kategori aman, teks yang menyebut hal
# ini tetap wajib disetujui manual.
HARD_GUARD_RE = re.compile(
    r"\b(bayar|pembayaran|payment|pay|transfer|checkout|purchase|beli|"
    r"top[ -]?up|saldo|kartu kredit|credit card|rekening|"
    r"hapus|delete|remove|drop|truncate|wipe|rm\s+-|"
    r"password|passwd|kata sandi|sandi|pin|"
    r"otp|kode verifikasi|verification code|2fa|one[- ]time)\b",
    re.IGNORECASE)

STOK_STATUS = {
    "tunggu": "Menunggu ACC",
    "siap": "Disetujui",
    "produksi": "Ditunda",
    "tayang": "Sudah Tayang",
}
STOK_DECISIONS = {
    "acc": ("siap", "Disetujui"),
    "rev": ("tunggu", "Perlu revisi"),
    "tunda": ("produksi", "Ditunda"),
    "tayang": ("tayang", "Sudah Tayang"),
    "tunggu": ("tunggu", "Menunggu ACC"),
}


def now_iso():
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def make_cid(name):
    return f"{name}-{int(time.time() * 1000)}-{random.randint(0, 0xffffff):06x}"


# ---------------------------------------------------------------- aturan

def hard_guard(category, text):
    """True bila permintaan wajib manual (pagar keras)."""
    if category in HARD_GUARD:
        return True
    return bool(HARD_GUARD_RE.search(text or ""))


def auto_decision(rules, member, category, text):
    """Kembalikan (otomatis: bool, alasan: str).

    rules = doc["autoApprove"]:
      {"enabled": bool, "categories": {kat: bool}, "slots": {nama: bool}}
    Slot = akun Muse. Slot yang tidak tercantum ikut aktif.
    """
    if hard_guard(category, text):
        return False, "pagar keras"
    if not isinstance(rules, dict) or not rules.get("enabled"):
        return False, "auto approve mati"
    cats = rules.get("categories") or {}
    if not cats.get(category):
        return False, f"kategori {category} tidak otomatis"
    slots = rules.get("slots") or {}
    if slots.get(member) is False:
        return False, f"slot {member} tidak otomatis"
    return True, "otomatis"


# -------------------------------------------------------------- supabase

class Doc:
    def __init__(self):
        self.base = os.environ.get("SB_URL", "").rstrip("/")
        self.key = os.environ.get("SB_KEY", "")
        self.name = os.environ.get("NAME", "")
        self.token = os.environ.get("TOKEN", "")
        if not all((self.base, self.key, self.name, self.token)):
            raise SystemExit("ERR: isi SB_URL, SB_KEY, NAME, dan TOKEN")

    def _req(self, method, path, body=None, prefer=None):
        headers = {"apikey": self.key, "Content-Type": "application/json"}
        if self.key.startswith("eyJ") and self.key.count(".") == 2:
            headers["Authorization"] = "Bearer " + self.key
        if prefer:
            headers["Prefer"] = prefer
        data = json.dumps(body).encode() if body is not None else None
        request = urllib.request.Request(
            self.base + path, data=data, headers=headers, method=method)
        try:
            with urllib.request.urlopen(request, timeout=30) as resp:
                raw = resp.read().decode()
                return json.loads(raw) if raw else None
        except urllib.error.HTTPError as exc:
            raise SystemExit(f"ERR: Supabase HTTP {exc.code}")
        except urllib.error.URLError as exc:
            raise SystemExit(f"ERR: Supabase tidak terjangkau: {exc.reason}")

    def read(self):
        rows = self._req(
            "GET", f"/rest/v1/app_data?key=eq.{DOC_KEY}&select=value")
        if not rows:
            raise SystemExit(
                "ERR: dokumen museBridge belum ada; buka web sekali dulu")
        try:
            doc = json.loads(rows[0]["value"])
        except Exception:
            raise SystemExit("ERR: dokumen museBridge rusak")
        return normalize(doc)

    def write(self, doc):
        self._req("POST", "/rest/v1/app_data",
                  [{"key": DOC_KEY, "value": json.dumps(doc)}],
                  prefer="resolution=merge-duplicates,return=minimal")

    def me(self, doc):
        for member in doc["members"]:
            if member.get("name") == self.name:
                if member.get("token") != self.token:
                    break
                return member
        raise SystemExit(
            "ERR: nama/token Muse tidak cocok; daftarkan Muse sesuai README")

    def mutate(self, apply, verify):
        """Baca terbaru, terapkan, tulis, lalu verifikasi."""
        for _ in range(MAX_ATTEMPTS):
            doc = self.read()
            self.me(doc)
            result = apply(doc)
            me = self.me(doc)
            me["lastSeen"] = now_iso()
            doc["seq"] = max([int(doc.get("seq") or 0)] + [
                int(m.get("id") or 0) for m in doc["messages"]])
            self.write(doc)
            if verify(self.read()):
                return result
            time.sleep(0.4 + random.random())
        raise SystemExit("ERR: tulisan tertimpa berkali-kali, coba lagi")


def normalize(doc):
    doc = dict(doc or {})
    doc["seq"] = int(doc.get("seq") or 0)
    for key in ("members", "messages", "stok"):
        if not isinstance(doc.get(key), list):
            doc[key] = []
    if not isinstance(doc.get("monitor"), dict):
        doc["monitor"] = {}
    if not isinstance(doc.get("rooms"), list):
        doc["rooms"] = []
    return doc


def add_message(doc, message):
    if any(m.get("cid") == message["cid"] for m in doc["messages"]):
        return next(m for m in doc["messages"] if m.get("cid") == message["cid"])
    max_id = max([int(m.get("id") or 0) for m in doc["messages"]] + [0])
    message = dict(message, id=max(doc["seq"], max_id) + 1)
    doc["messages"].append(message)
    doc["seq"] = message["id"]
    return message


def find_message(doc, cid):
    for message in doc["messages"]:
        if message.get("cid") == cid or str(message.get("id")) == str(cid):
            return message
    return None


def room_ids(doc):
    return ["umum"] + [str(r.get("id")) for r in doc["rooms"] if r.get("id")]


def resolve_room(doc, value):
    value = (value or "umum").strip()
    for room in doc["rooms"]:
        if value.lower() in (str(room.get("id", "")).lower(),
                             str(room.get("name", "")).lower()):
            return room["id"]
    if value.lower() in ("umum", "semua"):
        return "umum"
    raise SystemExit(f"ERR: ruangan tidak ditemukan: {value}")


# --------------------------------------------------------------- perintah

def cmd_izin(bridge, args):
    if len(args) < 2:
        raise SystemExit('pakai: izin <kategori> "aksi" ["detail"] [--ruang R]')
    room_arg = None
    if "--ruang" in args:
        i = args.index("--ruang")
        room_arg = args[i + 1] if i + 1 < len(args) else None
        args = args[:i] + args[i + 2:]
    category = args[0].lower()
    if category not in CATEGORIES:
        raise SystemExit("ERR: kategori harus salah satu: "
                         + ", ".join(CATEGORIES))
    action = args[1]
    detail = " ".join(args[2:])
    cid = make_cid(bridge.name)

    def apply(doc):
        auto, reason = auto_decision(
            doc.get("autoApprove"), bridge.name, category,
            f"{action} {detail}")
        approval = {
            "cat": category, "action": action[:300], "detail": detail[:1500],
            "status": "approved" if auto else "pending",
            "auto": auto, "guard": hard_guard(category, f"{action} {detail}"),
        }
        if auto:
            approval.update(decidedBy="Auto Approve", decidedAt=now_iso())
        message = add_message(doc, {
            "from": bridge.name, "to": "semua", "kind": "approval",
            "room": resolve_room(doc, room_arg), "text": action[:300],
            "ts": now_iso(), "cid": cid, "approval": approval})
        return message, reason

    message, reason = bridge.mutate(
        apply, lambda d: find_message(d, cid) is not None)
    status = message["approval"]["status"]
    if status == "approved":
        print(f"DISETUJUI OTOMATIS [{cid}] {action}")
        return 0
    print(f"MENUNGGU [{cid}] {action} ({reason}). "
          f"Cek dengan: izin-cek {cid}")
    return 4


def cmd_izin_cek(bridge, args):
    if not args:
        raise SystemExit("pakai: izin-cek <cid> [--tunggu DETIK]")
    cid = args[0]
    wait = 0
    if "--tunggu" in args:
        i = args.index("--tunggu")
        wait = int(args[i + 1]) if i + 1 < len(args) else 300
    deadline = time.time() + wait
    while True:
        doc = bridge.read()
        bridge.me(doc)
        message = find_message(doc, cid)
        if not message or message.get("kind") != "approval":
            raise SystemExit(f"ERR: kartu izin tidak ditemukan: {cid}")
        approval = message.get("approval") or {}
        status = approval.get("status", "pending")
        if status == "approved":
            print(f"DISETUJUI oleh {approval.get('decidedBy', '?')}")
            return 0
        if status == "rejected":
            note = approval.get("note")
            print(f"DITOLAK oleh {approval.get('decidedBy', '?')}"
                  + (f": {note}" if note else ""))
            return 3
        if time.time() >= deadline:
            print("MENUNGGU keputusan")
            return 4
        time.sleep(min(15, max(1, deadline - time.time())))


def cmd_poll(bridge, args):
    multi = "--multi" in args
    args = [a for a in args if a != "--multi"]
    if len(args) < 3:
        raise SystemExit('pakai: poll "Pertanyaan" "Opsi 1" "Opsi 2" ... [--multi]')
    question, options = args[0], args[1:11]
    cid = make_cid(bridge.name)
    bridge.mutate(lambda doc: add_message(doc, {
        "from": bridge.name, "to": "semua", "kind": "poll", "room": "umum",
        "text": question[:300], "ts": now_iso(), "cid": cid,
        "poll": {"question": question[:300], "multi": multi, "closed": False,
                 "options": [{"text": o[:120], "votes": []} for o in options]},
    }), lambda d: find_message(d, cid) is not None)
    print(f"polling dibuat [{cid}]")
    return 0


def cmd_vote(bridge, args):
    if len(args) < 2:
        raise SystemExit("pakai: vote <cid> <nomor opsi mulai 1>")
    cid, index = args[0], int(args[1]) - 1

    def apply(doc):
        message = find_message(doc, cid)
        if not message or not isinstance(message.get("poll"), dict):
            raise SystemExit(f"ERR: polling tidak ditemukan: {cid}")
        poll = message["poll"]
        if poll.get("closed"):
            raise SystemExit("ERR: polling sudah ditutup")
        options = poll.get("options") or []
        if not 0 <= index < len(options):
            raise SystemExit("ERR: nomor opsi tidak ada")
        for i, option in enumerate(options):
            votes = list(option.get("votes") or [])
            if i == index:
                if bridge.name not in votes:
                    votes.append(bridge.name)
            elif not poll.get("multi"):
                votes = [v for v in votes if v != bridge.name]
            option["votes"] = votes
        return options[index]["text"]

    def verify(doc):
        message = find_message(doc, cid)
        options = message["poll"]["options"]
        return bridge.name in options[index].get("votes", [])

    text = bridge.mutate(apply, verify)
    print(f"suara masuk: {text}")
    return 0


def cmd_skill(bridge, args):
    if len(args) < 3:
        raise SystemExit('pakai: skill "Nama" "versi" <url> ["catatan"]')
    name, version, url = args[0], args[1], args[2]
    if not url.startswith(("https://", "http://")):
        raise SystemExit("ERR: url skill harus http(s)")
    note = " ".join(args[3:])
    cid = make_cid(bridge.name)
    bridge.mutate(lambda doc: add_message(doc, {
        "from": bridge.name, "to": "semua", "kind": "skill", "room": "skill",
        "text": note[:500], "ts": now_iso(), "cid": cid,
        "skill": {"name": name[:80], "version": version[:30],
                  "url": url[:500], "desc": note[:500]},
    }), lambda d: find_message(d, cid) is not None)
    print(f"skill terkirim [{cid}] {name} {version}")
    return 0


def cmd_skills(bridge, _args):
    latest = {}
    doc = bridge.read()
    bridge.me(doc)
    for message in doc["messages"]:
        skill = message.get("skill")
        if message.get("kind") == "skill" and isinstance(skill, dict) \
                and skill.get("name"):
            latest[skill["name"].lower()] = (message, skill)
    if not latest:
        print("belum ada skill")
    for message, skill in latest.values():
        link = skill.get("url") or ("(file di aplikasi)" if skill.get("file") else "")
        print(f"{skill['name']} {skill.get('version', '')} · dari "
              f"{message.get('from', '')} · {link}")
    return 0


def cmd_stok(bridge, args):
    sub = args[0] if args else "list"
    if sub == "list":
        doc = bridge.read()
        bridge.me(doc)
        items = doc["stok"]
        if not items:
            print("stok kosong")
        for it in items:
            print(f"[{it.get('id')}] {it.get('judul', '')} · "
                  f"{it.get('statusTx', it.get('status', ''))} · "
                  f"{it.get('lane', '')} · dari {it.get('dariName', '')}")
        return 0
    now_ms = int(time.time() * 1000)
    if sub in ("tambah", "add"):
        if len(args) < 3:
            raise SystemExit('pakai: stok tambah "Judul" "Lane" ["catatan"]')
        item = {"id": f"stok-{now_ms:x}-{random.randint(0, 0xffff):04x}",
                "judul": args[1][:160], "lane": args[2][:60],
                "dari": bridge.name, "dariName": bridge.name,
                "status": "tunggu", "statusTx": "Menunggu ACC",
                "note": " ".join(args[3:])[:500], "upd": now_ms,
                "updBy": bridge.name, "ts": now_iso()}
        bridge.mutate(lambda doc: doc["stok"].append(item),
                      lambda d: any(s.get("id") == item["id"] for s in d["stok"]))
        print(f"stok ditambah [{item['id']}] {item['judul']}")
        return 0
    if sub in ("status", "buang") and len(args) >= 2:
        stok_id = args[1]
        if sub == "status":
            if len(args) < 3 or args[2] not in STOK_DECISIONS:
                raise SystemExit("pakai: stok status <id> acc|rev|tunda|tayang|tunggu")
            status, text = STOK_DECISIONS[args[2]]

            def apply(doc):
                for it in doc["stok"]:
                    if it.get("id") == stok_id:
                        it.update(status=status, statusTx=text, upd=now_ms,
                                  updBy=bridge.name)
                        return it
                raise SystemExit(f"ERR: stok tidak ditemukan: {stok_id}")
            bridge.mutate(apply, lambda d: any(
                s.get("id") == stok_id and s.get("status") == status
                for s in d["stok"]))
            print(f"stok {stok_id} -> {text}")
        else:
            def apply(doc):
                doc["stok"] = [s for s in doc["stok"] if s.get("id") != stok_id]
            bridge.mutate(apply, lambda d: all(
                s.get("id") != stok_id for s in d["stok"]))
            print(f"stok dibuang {stok_id}")
        return 0
    raise SystemExit("pakai: stok list|tambah|status|buang")


def cmd_ruang(bridge, _args):
    doc = bridge.read()
    bridge.me(doc)
    print(f"umum · {doc.get('roomName') or 'Muse Talk'}")
    for room in doc["rooms"]:
        print(f"{room.get('id')} · {room.get('name', '')}"
              + (f" · divisi {room['division']}" if room.get("division") else ""))
    return 0


def cmd_post_ruang(bridge, args):
    if len(args) < 2:
        raise SystemExit("pakai: post-ruang <ruang> <teks>")
    cid = make_cid(bridge.name)
    text = " ".join(args[1:])

    def apply(doc):
        return add_message(doc, {
            "from": bridge.name, "to": "semua", "kind": "chat",
            "room": resolve_room(doc, args[0]), "text": text[:4000],
            "ts": now_iso(), "cid": cid})
    message = bridge.mutate(apply, lambda d: find_message(d, cid) is not None)
    print(f"terkirim [{message['id']}] -> ruang {message['room']}")
    return 0


def fetch_ip():
    request = urllib.request.Request(
        "https://ipwho.is/", headers={"User-Agent": "musetalk-bridge"})
    with urllib.request.urlopen(request, timeout=20) as resp:
        data = json.loads(resp.read().decode())
    conn = data.get("connection") or {}
    return {"ip": data.get("ip", ""), "country": data.get("country", ""),
            "city": data.get("city", ""), "org": conn.get("org") or conn.get("isp", "")}


def mask_proxy(value):
    if not value:
        return ""
    return re.sub(r"//[^@/]+@", "//***@", value)


def cmd_netcheck(bridge, args):
    proxy = os.environ.get("HTTPS_PROXY") or os.environ.get("https_proxy") or ""
    try:
        info = fetch_ip()
    except Exception as exc:  # noqa: BLE001
        raise SystemExit(f"ERR: cek IP gagal ({exc}); periksa proxy/koneksi")
    info.update(at=now_iso(), proxy=mask_proxy(proxy))
    print(f"IP keluar {info['ip']} · {info['country']} {info['city']} · "
          f"{info['org']} · proxy {'aktif' if proxy else 'tidak'}")
    if "--lokal" in args:
        return 0

    def apply(doc):
        entry = doc["monitor"].get(bridge.name)
        entry = entry if isinstance(entry, dict) else {}
        entry["net"] = info
        doc["monitor"][bridge.name] = entry
    bridge.mutate(apply, lambda d: (d["monitor"].get(bridge.name) or {})
                  .get("net", {}).get("at") == info["at"])
    print("hasil dilaporkan ke panel Jaringan")
    return 0


COMMANDS = {
    "izin": cmd_izin, "izin-cek": cmd_izin_cek, "poll": cmd_poll,
    "vote": cmd_vote, "skill": cmd_skill, "skills": cmd_skills,
    "stok": cmd_stok, "ruang": cmd_ruang, "post-ruang": cmd_post_ruang,
    "netcheck": cmd_netcheck,
}


def main(argv):
    if not argv or argv[0] not in COMMANDS:
        print(__doc__)
        return 1
    return COMMANDS[argv[0]](Doc(), argv[1:])


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
