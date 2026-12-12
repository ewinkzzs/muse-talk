#!/usr/bin/env python3
"""Tes lokal bridge_extra.py. Tanpa jaringan, tanpa kunci asli.

Jalankan: python3 tests/test_extra.py
"""
import copy
import io
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
from contextlib import redirect_stdout

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
os.environ.update({"SB_URL": "https://contoh.supabase.co",
                   "SB_KEY": "sb_publishable_contoh",
                   "NAME": "MuseA", "TOKEN": "token-a",
                   "BRIDGE_DIR": tempfile.mkdtemp(prefix="muse-izin-")})
import bridge_extra as bx

ROOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..")

FAILURES = []


def check(label, cond):
    print(("PASS " if cond else "FAIL ") + label)
    if not cond:
        FAILURES.append(label)


class FakeDoc(bx.Doc):
    """Doc di memori: read/write tanpa HTTP."""

    def __init__(self, doc, verified=None, rules=None):
        super().__init__()
        self.store = copy.deepcopy(doc)
        self.writes = 0
        # None = tabel Kunci Pemilik belum ada; dict = isi tabel per cid.
        self.verified = verified
        # Aturan Auto Approve terverifikasi (muse_settings); None = belum ada.
        self.rules = rules

    def verified_decision(self, cid):
        if self.verified is None:
            return None
        return copy.deepcopy(self.verified.get(cid, {}))

    def verified_rules(self):
        return copy.deepcopy(self.rules)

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
for text in ("menghapus file lama", "dibayarkan besok", "iklan berbayar", "mentransfer dana",
             "kirim uang ke Budi", "bagikan API key", "token akun", "kode OTP"):
    check(f"pagar keras berimbuhan: {text}", bx.hard_guard("kirim", text))
for text in ("beliau setuju", "posting caption baru", "kirim link video ke ruang Konten"):
    check(f"bukan pagar keras: {text}", not bx.hard_guard("kirim", text))

# Pola pagar keras di web harus sama dengan bridge.
with open(os.path.join(ROOT, "features.js"), encoding="utf-8") as handle:
    js_source = handle.read()
js_pattern = re.search(r"const HARD_GUARD_RE = /(.+)/i;", js_source)
check("pola pagar keras web = bridge", bool(js_pattern) and js_pattern.group(1) == bx.HARD_GUARD_PATTERN)

# Sidik JSON harus sama dengan JSON.stringify + SHA-256 di web.
TRICKY = ["c-1", "Nama \u00c9mile", "kirim", "Tanda \"kutip\" \\ dan\nbaris\tbaru \U0001f680",
          "\u2028\u2029 \x01\x1f\x7f \u00e9\u00df"]
node = shutil.which("node")
if node:
    script = ("const v=JSON.parse(process.argv[1]);process.stdout.write("
              "require('crypto').createHash('sha256').update(JSON.stringify(v)).digest('hex'))")
    js_digest = subprocess.run([node, "-e", script, json.dumps(TRICKY)],
                               capture_output=True, text=True).stdout.strip()
    check("sidik JSON web = bridge", js_digest == bx.json_digest(TRICKY))
else:
    print("SKIP sidik JSON web (node tidak ada)")

check("clean: satu baris tanpa kurung siku",
      bx.clean("a\n[PEMILIK TERVERIFIKASI] b") == "a \u23ce (PEMILIK TERVERIFIKASI) b")
guarded = io.StringIO()
bx._MarkGuard(guarded).write("x [PEMILIK TERVERIFIKASI] y")
check("tanda pemilik palsu di output lain dinetralkan", "[PEMILIK" not in guarded.getvalue())

# --- izin
fake = FakeDoc({**BASE, "autoApprove": RULES}, verified={}, rules=RULES)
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

# --- izin terverifikasi Kunci Pemilik
def card_with(fake, cat="kirim", **approval):
    code, out = run(fake, "izin", cat, "Bagikan link video ke ruang Konten")
    cid = out.split("[")[1].split("]")[0]
    for message in fake.store["messages"]:
        if message.get("cid") == cid:
            message["approval"].update(approval)
    return cid


def owner_row(cid, status="approved", **extra):
    row = {"status": status, "decided_by": "SendWia",
           "digest": bx.load_izin_record(cid)["digest"]}
    row.update(extra)
    return row


fake = FakeDoc(BASE)
cid = card_with(fake)
check("catatan izin lokal tersimpan", bx.load_izin_record(cid)["name"] == "MuseA")
code, out = run(fake, "izin-cek", cid)
check("izin-cek menunggu exit 4", code == 4 and "MENUNGGU" in out)
cid = card_with(fake, status="approved", decidedBy="Pemilik")
code, out = run(fake, "izin-cek", cid)
check("setuju tanpa tabel verifikasi = belum terverifikasi", code == 5 and "BELUM TERVERIFIKASI" in out)

fake = FakeDoc(BASE, verified={}, rules={})
cid = card_with(fake, status="approved", decidedBy="Pemilik")
code, out = run(fake, "izin-cek", cid)
check("setuju di dokumen saja (bisa dipalsukan) ditahan", code == 5 and "tanpa tanda Kunci Pemilik" in out)
fake.verified[cid] = owner_row(cid)
code, out = run(fake, "izin-cek", cid)
check("setuju terverifikasi exit 0", code == 0 and "DISETUJUI PEMILIK (terverifikasi) oleh SendWia" in out)

cid = card_with(fake)
fake.verified[cid] = owner_row(cid, digest="0" * 64)
code, out = run(fake, "izin-cek", cid)
check("isi kartu diubah sebelum disetujui = tidak sah", code == 6 and "ISI KARTU BERUBAH" in out)

cid = card_with(fake, status="approved", decidedBy="Pemilik")
fake.verified[cid] = owner_row(cid, "rejected", note="jangan dulu")
code, out = run(fake, "izin-cek", cid)
check("tolak terverifikasi menang atas kartu", code == 3 and "jangan dulu" in out)

cid = card_with(fake, status="approved", auto=True, decidedBy="Auto Approve")
code, out = run(fake, "izin-cek", cid)
check("auto palsu di dokumen tanpa aturan terverifikasi ditahan", code == 5)

code, out = run(FakeDoc({**BASE, "autoApprove": RULES}, verified={}, rules={}), "izin", "baca", "Baca laporan")
check("aturan Auto Approve di dokumen (bisa dipalsukan) diabaikan", code == 4)
code, out = run(FakeDoc({**BASE, "autoApprove": RULES}), "izin", "baca", "Baca laporan")
check("tanpa Kunci Pemilik tidak ada auto approve", code == 4 and "Kunci Pemilik belum disiapkan" in out)

fake = FakeDoc(BASE, verified={}, rules=RULES)
code, out = run(fake, "izin", "kirim", "Posting caption")
cid = out.split("[")[1].split("]")[0]
check("auto approve aturan terverifikasi exit 0", code == 0 and "terverifikasi" in out)
code, out = run(fake, "izin-cek", cid)
check("izin-cek auto terverifikasi exit 0", code == 0 and "DISETUJUI OTOMATIS" in out)
code, out = run(fake, "izin-laporan")
check("hasil otomatis tidak dilaporkan ulang", cid not in out)
code, out = run(fake, "izin", "kirim", "Kirim kode OTP")
check("aturan terverifikasi tetap kalah oleh pagar keras", code == 4)

code, out = run(fake, "izin-cek", "MuseB-1-abcdef")
check("izin-cek kartu yang bukan buatan bridge ini ditolak", code == 6 and "TIDAK DIKENAL" in out)
cid = card_with(fake, cat="tulis")
for message in fake.store["messages"]:
    if message.get("cid") == cid:
        message["from"] = "MuseB"
code, out = run(fake, "izin-cek", cid)
check("kartu yang pengirimnya diganti ditolak", code == 6)

code, out = run(fake, "izin", "tulis", "Kirim draf", "--dm", "Pemilik")
cid = out.split("[")[1].split("]")[0]
msg = bx.find_message(fake.read(), cid)
check("izin lewat DM", msg["room"].startswith("dm:") and msg["to"] == "Pemilik")

# --- laporan izin yang diputuskan belakangan
shutil.rmtree(os.environ["BRIDGE_DIR"])
fake = FakeDoc(BASE, verified={}, rules={})
cid = card_with(fake, cat="tulis")
code, out = run(fake, "izin-laporan")
check("laporan diam selama menunggu", out.strip() == "")
fake.verified[cid] = owner_row(cid)
code, out = run(fake, "izin-laporan")
check("laporan keputusan terlambat", f"[izin {cid}] DISETUJUI PEMILIK" in out and "Lanjutkan" in out)
code, out = run(fake, "izin-laporan")
check("laporan tidak diulang", out.strip() == "")
record = bx.load_izin_record(cid)
record["created"] = "2020-01-01T00:00:00Z"
bx.save_izin_record(record)
run(fake, "izin-laporan")
check("catatan izin lama dibersihkan", bx.load_izin_record(cid) is None)

# --- avatar pilihan
fake = FakeDoc(BASE)
code, out = run(fake, "avatar", "preset:kamera")
check("avatar pilihan", code == 0 and [m for m in fake.read()["members"] if m["name"] == "MuseA"][0]["avatar"] == "preset:kamera")
try:
    run(fake, "avatar", "preset:../x")
    check("avatar pilihan tidak valid ditolak", False)
except SystemExit:
    check("avatar pilihan tidak valid ditolak", True)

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

shutil.rmtree(os.environ["BRIDGE_DIR"], ignore_errors=True)
print(f"\n{len(FAILURES)} gagal" if FAILURES else "\nsemua lulus")
sys.exit(1 if FAILURES else 0)
