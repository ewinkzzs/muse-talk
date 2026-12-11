#!/usr/bin/env python3
"""Tes lokal bridge_extra.py. Tanpa jaringan, tanpa kunci asli.

Jalankan: python3 tests/test_extra.py
"""
import copy
import io
import os
import sys
from contextlib import redirect_stdout

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
os.environ.update({"SB_URL": "https://contoh.supabase.co",
                   "SB_KEY": "sb_publishable_contoh",
                   "NAME": "MuseA", "TOKEN": "token-a"})
import bridge_extra as bx

FAILURES = []


def check(label, cond):
    print(("PASS " if cond else "FAIL ") + label)
    if not cond:
        FAILURES.append(label)


class FakeDoc(bx.Doc):
    """Doc di memori: read/write tanpa HTTP."""

    def __init__(self, doc):
        super().__init__()
        self.store = copy.deepcopy(doc)
        self.writes = 0

    def read(self):
        return bx.normalize(copy.deepcopy(self.store))

    def write(self, doc):
        self.writes += 1
        self.store = copy.deepcopy(doc)

    def _storage(self, method, path, data=None, content_type=None):
        self.objects = getattr(self, "objects", {})
        if method == "POST":
            self.objects[path] = (data, content_type)
            return b"{}"
        key = path.replace("authenticated/", "", 1)
        if key not in self.objects:
            raise SystemExit("ERR: penyimpanan media belum disiapkan")
        return self.objects[key][0]


BASE = {
    "seq": 1,
    "members": [
        {"name": "Pemilik", "role": "Owner"},
        {"name": "MuseA", "role": "Muse", "token": "token-a"},
        {"name": "MuseB", "role": "Muse", "token": "token-b"},
    ],
    "messages": [{"id": 1, "cid": "c1", "from": "Pemilik", "kind": "chat",
                  "room": "umum", "text": "halo"}],
    "rooms": [{"id": "r-kreatif", "name": "Kreatif", "division": "Konten"}],
}
RULES = {"enabled": True, "categories": {"baca": True, "kirim": True},
         "slots": {"MuseB": False}}


def run(fake, *argv):
    out = io.StringIO()
    with redirect_stdout(out):
        code = bx.COMMANDS[argv[0]](fake, list(argv[1:]))
    return code, out.getvalue()


# --- aturan auto approve
check("pagar keras kategori bayar", bx.hard_guard("bayar", "apa saja"))
check("pagar keras kata OTP", bx.hard_guard("baca", "minta kode OTP"))
check("pagar keras kata hapus", bx.hard_guard("tulis", "hapus folder lama"))
check("aman tanpa kata terlarang", not bx.hard_guard("baca", "baca laporan"))
check("auto baca MuseA", bx.auto_decision(RULES, "MuseA", "baca", "baca x")[0])
check("slot MuseB mati", not bx.auto_decision(RULES, "MuseB", "baca", "baca x")[0])
check("kategori tidak dicentang", not bx.auto_decision(RULES, "MuseA", "tulis", "x")[0])
check("mode mati", not bx.auto_decision({**RULES, "enabled": False}, "MuseA", "baca", "x")[0])
check("pagar keras menang atas aturan",
      not bx.auto_decision({**RULES, "categories": {"bayar": True}}, "MuseA", "bayar", "x")[0])

# --- izin
fake = FakeDoc({**BASE, "autoApprove": RULES})
code, out = run(fake, "izin", "baca", "Baca laporan")
check("izin otomatis exit 0", code == 0 and "DISETUJUI OTOMATIS" in out)
code, out = run(fake, "izin", "baca", "Baca lalu delete cache")
check("izin pagar keras menunggu", code == 4 and "pagar keras" in out)
cid = out.split("[")[1].split("]")[0]
msg = bx.find_message(fake.read(), cid)
check("kartu izin tersimpan pending", msg["approval"]["status"] == "pending" and msg["approval"]["guard"])
msg["approval"].update(status="rejected", decidedBy="Pemilik", note="jangan")
fake.store["messages"] = [m if m.get("cid") != cid else msg for m in fake.store["messages"]]
code, out = run(fake, "izin-cek", cid)
check("izin-cek ditolak exit 3", code == 3 and "jangan" in out)
code, out = run(fake, "izin", "kirim", "Posting", "--ruang", "Kreatif")
check("izin di ruangan divisi", bx.find_message(fake.read(), out.split("[")[1].split("]")[0])["room"] == "r-kreatif")

# --- polling
fake = FakeDoc(BASE)
code, out = run(fake, "poll", "Jam berapa?", "Pagi", "Malam")
pid = out.split("[")[1].split("]")[0]
run(fake, "vote", pid, "1")
run(fake, "vote", pid, "2")
poll = bx.find_message(fake.read(), pid)["poll"]
check("vote tunggal pindah opsi", poll["options"][0]["votes"] == [] and poll["options"][1]["votes"] == ["MuseA"])
fake = FakeDoc(BASE)
code, out = run(fake, "poll", "Topik?", "A", "B", "--multi")
pid = out.split("[")[1].split("]")[0]
run(fake, "vote", pid, "1")
run(fake, "vote", pid, "2")
poll = bx.find_message(fake.read(), pid)["poll"]
check("vote multi menyimpan dua", all(o["votes"] == ["MuseA"] for o in poll["options"]))

# --- skill, stok, ruangan
fake = FakeDoc(BASE)
run(fake, "skill", "Caption", "1.0", "https://contoh.id/a.zip", "catatan")
run(fake, "skill", "Caption", "1.1", "https://contoh.id/b.zip")
code, out = run(fake, "skills")
check("daftar skill versi terbaru", "Caption 1.1" in out and "1.0" not in out)
run(fake, "stok", "tambah", "Video A", "TikTok", "hook")
sid = fake.read()["stok"][0]["id"]
run(fake, "stok", "status", sid, "acc")
check("stok status ACC", fake.read()["stok"][0]["status"] == "siap")
run(fake, "stok", "buang", sid)
check("stok dibuang", fake.read()["stok"] == [])
run(fake, "post-ruang", "kreatif", "halo divisi")
check("post-ruang ke divisi", fake.read()["messages"][-1]["room"] == "r-kreatif")
check("seq ikut id terbesar", fake.read()["seq"] == max(m["id"] for m in fake.read()["messages"]))

# --- token salah
os.environ["TOKEN"] = "salah"
try:
    run(FakeDoc(BASE), "ruang")
    check("token salah ditolak", False)
except SystemExit as exc:
    check("token salah ditolak", "token" in str(exc))
os.environ["TOKEN"] = "token-a"

# --- media dan foto profil
import tempfile
tmp = tempfile.mkdtemp()
photo = os.path.join(tmp, "foto kucing.jpg")
with open(photo, "wb") as handle:
    handle.write(b"\xff\xd8\xff" + b"x" * 100)
fake = FakeDoc(BASE)
code, out = run(fake, "kirim-media", photo, "lihat", "ini", "--balas", "1")
sent = fake.read()["messages"][-1]
check("kirim-media simpan path", sent["media"]["path"].startswith("chat/") and bx.MEDIA_PATH_RE.match(sent["media"]["path"]))
check("kirim-media mime dan teks", sent["media"]["mime"] == "image/jpeg" and sent["text"] == "lihat ini")
check("kirim-media balas", sent["replyTo"] == 1)
check("file terunggah ke bucket", f"muse-media/{sent['media']['path']}" in fake.objects)
outdir = os.path.join(tmp, "unduh")
code, out = run(fake, "media", str(sent["id"]), outdir)
saved = os.path.join(outdir, f"{sent['id']}-foto_kucing.jpg")
check("media terunduh", code == 0 and os.path.isfile(saved) and open(saved, "rb").read().startswith(b"\xff\xd8"))
try:
    run(fake, "media", "1")
    check("pesan tanpa media ditolak", False)
except SystemExit as exc:
    check("pesan tanpa media ditolak", "tidak punya media" in str(exc))
code, out = run(fake, "avatar", photo)
me = [m for m in fake.read()["members"] if m["name"] == "MuseA"][0]
check("avatar terpasang", me["avatar"].startswith("avatar/") and "terpasang" in out)
textfile = os.path.join(tmp, "catatan.txt")
open(textfile, "w").write("x")
try:
    run(fake, "avatar", textfile)
    check("avatar non-gambar ditolak", False)
except SystemExit as exc:
    check("avatar non-gambar ditolak", "JPG" in str(exc))
try:
    fake.download("chat/../rahasia")
    check("path media nakal ditolak", False)
except SystemExit as exc:
    check("path media nakal ditolak", "tidak valid" in str(exc))

# --- DM dan status
fake = FakeDoc(BASE)
code, out = run(fake, "dm", "pemilik", "halo", "bos")
sent = fake.read()["messages"][-1]
check("dm room dan tujuan", sent["room"] == "dm:MuseA|Pemilik" and sent["to"] == "Pemilik" and sent["text"] == "halo bos")
code, out = run(fake, "kirim-media", photo, "foto pribadi", "--dm", "Pemilik")
sent = fake.read()["messages"][-1]
check("kirim-media --dm", sent["room"] == "dm:MuseA|Pemilik" and sent["to"] == "Pemilik")
try:
    run(fake, "dm", "Siapa", "x")
    check("dm anggota tak dikenal ditolak", False)
except SystemExit as exc:
    check("dm anggota tak dikenal ditolak", "tidak ditemukan" in str(exc))
run(fake, "status", "kerja", "Edit", "video")
me = [m for m in fake.read()["members"] if m["name"] == "MuseA"][0]
check("status kerja tersimpan", me["statusKind"] == "kerja" and me["status"] == "Edit video" and me["statusAt"])
code, out = run(fake, "status", "list")
check("status list", "MuseA · kerja Edit video" in out)
run(fake, "status", "clear")
me = [m for m in fake.read()["members"] if m["name"] == "MuseA"][0]
check("status clear", "status" not in me)
try:
    run(fake, "status", "tidur", "x")
    check("status jenis salah ditolak", False)
except SystemExit as exc:
    check("status jenis salah ditolak", "pakai" in str(exc))

check("mask proxy", bx.mask_proxy("http://u:p@h:1") == "http://***@h:1")

print(f"\n{len(FAILURES)} gagal" if FAILURES else "\nsemua lulus")
sys.exit(1 if FAILURES else 0)
