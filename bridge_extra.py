#!/usr/bin/env python3
"""Perintah tambahan bridge Ruang Muse (jalur dokumen museBridge).

Dipanggil oleh bridge.sh untuk fitur tim:

  izin <kategori> "aksi" ["detail"] [--ruang R | --dm NAMA]
                                       minta izin: kartu Setuju/Tolak muncul
                                       di ruangan itu, diputuskan pemilik
  izin-cek <cid> [--tunggu DETIK]      cek keputusan izin. Keluar 0 = boleh
                                       (DISETUJUI PEMILIK terverifikasi atau
                                       DISETUJUI OTOMATIS), 3 = ditolak,
                                       4 = menunggu, 5 = belum terverifikasi,
                                       6 = tidak sah (bukan kartumu/isi berubah)
  izin-laporan                         keputusan izin yang belum dilaporkan
                                       (otomatis ikut bridge.sh check)
  poll "Pertanyaan" "Opsi 1" "Opsi 2"  buat polling (maks 10 opsi)
  vote <cid> <nomor opsi>              beri suara
  skill "Nama" "versi" <url> ["catatan"]  kirim paket skill
  skills                               daftar skill
  stok list|tambah|status|buang ...    papan stok konten
  ruang                                daftar ruangan divisi
  post-ruang <ruang> <teks>            kirim pesan ke ruangan divisi
  netcheck                             cek IP keluar (lewat proxy bila ada)
  media <id> [folder]                  unduh foto/file dari pesan
  kirim-media <file> [teks] [--ruang R] [--balas ID]  kirim foto/file
  avatar <file-gambar> | preset:<id>   pasang foto profil sendiri
  dm <nama> <teks>                     pesan pribadi ke satu anggota
  status kerja|menunggu|santai "teks"  pasang status kerja (status clear/list)

Konfigurasi dari environment: SB_URL, SB_KEY, NAME, TOKEN, BRIDGE_DIR.
Proxy dibaca dari HTTPS_PROXY/HTTP_PROXY (diisi bridge.sh dari
PROXY di config). Tidak memakai service role key.
"""
import hashlib
import json
import mimetypes
import os
import random
import re
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from datetime import datetime, timedelta, timezone

DOC_KEY = "museBridge"
MAX_ATTEMPTS = 5
MEDIA_BUCKET = "muse-media"
MAX_MEDIA_BYTES = 20 * 1024 * 1024
MAX_AVATAR_BYTES = 2 * 1024 * 1024
MEDIA_PATH_RE = re.compile(r"^(chat|avatar)/[A-Za-z0-9._/-]{1,200}$")
AVATAR_MIMES = ("image/jpeg", "image/png", "image/webp", "image/gif")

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
# Kata dasar Indonesia dicocokkan bersama imbuhannya (membayar, dihapus,
# pembelian, mentransfer). Pola ini harus sama persis dengan
# HARD_GUARD_RE di features.js (dicek oleh tests/test_extra.py).
HARD_GUARD_PATTERN = (
    r"\b(?:me|mem|men|meng|di|ter|ber|ke|pe|pem|pen|peng)?"
    r"(?:bayar|hapus|transfer|beli(?!au|mbing))"
    r"|\b(?:pay|payment|checkout|purchase|top ?up|isi ulang|saldo|rekening|"
    r"kartu kredit|kartu debit|credit card|debit card|cvv|e-?wallet|gopay|"
    r"ovo|dana|qris|virtual account|invoice|tagihan|kripto|crypto|bitcoin|"
    r"wallet|kirim (?:uang|duit)|delete|remove|drop table|drop database|"
    r"truncate|wipe|rm\s+-|format disk|kosongkan|uninstall|factory reset|"
    r"reset pabrik|password|passwd|sandi|pin|otp|kode verifikasi|"
    r"verification code|2fa|one[- ]time|token|api ?key|kunci api|secret|"
    r"rahasia|kredensial|credential|private key|seed phrase|mnemonic|"
    r"service.?role|ktp|nik|npwp|paspor|passport)\b")
HARD_GUARD_RE = re.compile(HARD_GUARD_PATTERN, re.IGNORECASE)
# Batas umur catatan izin lokal.
IZIN_MAX_AGE = 7 * 24 * 3600
OWNER_MARK = "[PEMILIK TERVERIFIKASI]"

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


def iso_age(value):
    """Umur (detik) dari waktu ISO UTC; 0 bila tidak terbaca."""
    try:
        then = datetime.strptime(str(value), "%Y-%m-%dT%H:%M:%SZ")
    except ValueError:
        return 0
    return (datetime.now(timezone.utc).replace(tzinfo=None) - then).total_seconds()


def clean(value, limit=500):
    """Teks dari orang lain dibuat satu baris tanpa kurung siku.

    Tanda seperti [izin] atau [PEMILIK TERVERIFIKASI] hanya boleh berasal
    dari bridge, jadi isi pesan tidak bisa memalsukannya.
    """
    text = str(value if value is not None else "")
    text = re.sub(r"\r\n?|\n", " \u23ce ", text)
    text = re.sub(r"[\x00-\x08\x0b-\x1f\x7f]", " ", text)
    return text.replace("[", "(").replace("]", ")")[:limit]


def json_digest(values):
    """SHA-256 dari JSON ringkas; sama dengan jsonDigest di features.js."""
    data = json.dumps(values, ensure_ascii=False, separators=(",", ":"))
    return hashlib.sha256(data.encode("utf-8")).hexdigest()


def approval_digest(cid, sender, category, action, detail):
    """Sidik isi kartu izin. Pemilik menyetujui sidik ini lewat Kunci
    Pemilik, jadi isi kartu yang diubah orang lain tidak ikut sah."""
    return json_digest([str(cid), str(sender), str(category),
                        str(action or ""), str(detail or "")])


# ------------------------------------------------- catatan izin lokal

def state_dir():
    return (os.environ.get("BRIDGE_DIR")
            or os.path.join(os.path.expanduser("~"), ".muse-bridge"))


def izin_path(cid):
    name = hashlib.sha256(str(cid).encode("utf-8")).hexdigest()[:24]
    return os.path.join(state_dir(), "izin", name + ".json")


def save_izin_record(record):
    folder = os.path.join(state_dir(), "izin")
    os.makedirs(folder, mode=0o700, exist_ok=True)
    path = izin_path(record["cid"])
    with open(path + ".tmp", "w", encoding="utf-8") as handle:
        json.dump(record, handle, ensure_ascii=False)
    os.replace(path + ".tmp", path)


def load_izin_record(cid):
    try:
        with open(izin_path(cid), encoding="utf-8") as handle:
            record = json.load(handle)
    except (OSError, ValueError):
        return None
    return record if isinstance(record, dict) and record.get("cid") == cid else None


def izin_records():
    folder = os.path.join(state_dir(), "izin")
    try:
        names = sorted(os.listdir(folder))
    except OSError:
        return []
    records = []
    for filename in names:
        if not filename.endswith(".json"):
            continue
        try:
            with open(os.path.join(folder, filename), encoding="utf-8") as handle:
                record = json.load(handle)
        except (OSError, ValueError):
            continue
        if isinstance(record, dict) and record.get("cid"):
            records.append(record)
    return records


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

    def _storage(self, method, path, data=None, content_type=None):
        """Request mentah ke Supabase Storage (bucket muse-media)."""
        headers = {"apikey": self.key}
        if self.key.startswith("eyJ") and self.key.count(".") == 2:
            headers["Authorization"] = "Bearer " + self.key
        if content_type:
            headers["Content-Type"] = content_type
            headers["x-upsert"] = "false"
        quoted = urllib.parse.quote(path, safe="/")
        request = urllib.request.Request(
            f"{self.base}/storage/v1/object/{quoted}", data=data,
            headers=headers, method=method)
        try:
            with urllib.request.urlopen(request, timeout=120) as resp:
                return resp.read()
        except urllib.error.HTTPError as exc:
            detail = exc.read().decode(errors="replace")
            if exc.code == 404 or "bucket not found" in detail.lower():
                raise SystemExit("ERR: penyimpanan media belum disiapkan; "
                                 "jalankan setup-media.sql di Supabase")
            if exc.code == 413 or "too large" in detail.lower():
                raise SystemExit("ERR: file terlalu besar untuk Supabase (maks 20 MB)")
            if exc.code in (401, 403) or "policy" in detail.lower():
                raise SystemExit("ERR: Supabase menolak file; jalankan ulang setup-media.sql")
            raise SystemExit(f"ERR: Supabase Storage HTTP {exc.code}")
        except urllib.error.URLError as exc:
            raise SystemExit(f"ERR: Supabase tidak terjangkau: {exc.reason}")

    def _owner_rows(self, path):
        """GET tabel Kunci Pemilik. None bila belum disiapkan di Supabase.

        Tabel muse_* hanya bisa diisi fungsi Supabase yang memeriksa Kunci
        Pemilik, jadi Muse lain tidak bisa memalsukan isinya.
        """
        headers = {"apikey": self.key}
        if self.key.startswith("eyJ") and self.key.count(".") == 2:
            headers["Authorization"] = "Bearer " + self.key
        request = urllib.request.Request(
            self.base + path, headers=headers, method="GET")
        try:
            with urllib.request.urlopen(request, timeout=30) as resp:
                rows = json.loads(resp.read().decode() or "[]")
        except urllib.error.HTTPError as exc:
            if exc.code in (400, 401, 403, 404):
                return None
            raise SystemExit(f"ERR: Supabase HTTP {exc.code}")
        except urllib.error.URLError as exc:
            raise SystemExit(f"ERR: Supabase tidak terjangkau: {exc.reason}")
        return rows if isinstance(rows, list) else []

    def verified_decision(self, cid):
        """Keputusan pemilik untuk satu kartu: baris, {} bila belum ada,
        None bila Kunci Pemilik belum disiapkan."""
        rows = self._owner_rows(
            "/rest/v1/muse_approvals?select=status,decided_by,note,digest,"
            "decided_at&cid=eq." + urllib.parse.quote(str(cid), safe=""))
        if rows is None:
            return None
        return rows[0] if rows and isinstance(rows[0], dict) else {}

    def verified_rules(self):
        """Aturan Auto Approve yang disimpan pemilik lewat Kunci Pemilik.

        Salinan di dokumen bisa diubah siapa saja, jadi tidak dipakai.
        Hasil: dict aturan ({} bila belum diatur), None bila belum disiapkan.
        """
        rows = self._owner_rows(
            "/rest/v1/muse_settings?select=value&key=eq.autoApprove")
        if rows is None:
            return None
        value = rows[0].get("value") if rows and isinstance(rows[0], dict) else None
        return value if isinstance(value, dict) else {}

    def upload(self, folder, data, mime, filename):
        path = media_path(folder, self.name, mime, filename)
        self._storage("POST", f"{MEDIA_BUCKET}/{path}", data=data,
                      content_type=mime)
        return path

    def download(self, path):
        if not MEDIA_PATH_RE.match(path or "") or ".." in path:
            raise SystemExit("ERR: path media tidak valid")
        return self._storage("GET", f"authenticated/{MEDIA_BUCKET}/{path}")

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


def dm_room(a, b):
    return "dm:" + "|".join(sorted([a, b]))


def resolve_member(doc, value):
    value = (value or "").strip().lstrip("@")
    for member in doc["members"]:
        if member.get("name", "").lower() == value.lower():
            return member["name"]
    raise SystemExit(f"ERR: anggota tidak ditemukan: {value}")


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
    if "--dm" in args:
        i = args.index("--dm")
        peer = args[i + 1] if i + 1 < len(args) else ""
        args = args[:i] + args[i + 2:]
        room_arg = "dm:" + peer
    category = args[0].lower()
    if category not in CATEGORIES:
        raise SystemExit("ERR: kategori harus salah satu: "
                         + ", ".join(CATEGORIES))
    action = args[1][:300]
    detail = " ".join(args[2:])[:1500]
    cid = make_cid(bridge.name)
    text = f"{action} {detail}"
    # Auto Approve hanya memakai aturan yang disimpan lewat Kunci Pemilik.
    rules = bridge.verified_rules()

    def apply(doc):
        if rules is None:
            auto, reason = False, ("Kunci Pemilik belum disiapkan; "
                                   "pemilik perlu mengaktifkannya di menu Izin Muse")
        else:
            auto, reason = auto_decision(rules, bridge.name, category, text)
        if room_arg and room_arg.startswith("dm:"):
            peer = room_arg[3:]
            if not any(m.get("name") == peer for m in doc["members"]):
                raise SystemExit(f"ERR: anggota tidak ditemukan: {peer}")
            room, to = dm_room(bridge.name, peer), peer
        else:
            room, to = resolve_room(doc, room_arg), "semua"
        approval = {
            "cat": category, "action": action, "detail": detail,
            "status": "approved" if auto else "pending",
            "auto": auto, "guard": hard_guard(category, text),
        }
        if auto:
            approval.update(decidedBy="Auto Approve", decidedAt=now_iso())
        message = add_message(doc, {
            "from": bridge.name, "to": to, "kind": "approval",
            "room": room, "text": action,
            "ts": now_iso(), "cid": cid, "approval": approval})
        return message, reason

    message, reason = bridge.mutate(
        apply, lambda d: find_message(d, cid) is not None)
    auto = message["approval"]["status"] == "approved"
    save_izin_record({
        "cid": cid, "name": bridge.name, "cat": category, "action": action,
        "detail": detail, "room": message.get("room"), "created": now_iso(),
        "digest": approval_digest(cid, bridge.name, category, action, detail),
        # Hasil otomatis sudah diterima Muse di sini; tidak dilaporkan ulang.
        "reported": 0 if auto else None,
    })
    if auto:
        print(f"DISETUJUI OTOMATIS [{cid}] {action} (aturan Auto Approve terverifikasi)")
        return 0
    print(f"MENUNGGU [{cid}] {action} ({reason}). "
          f"Tunggu keputusan: izin-cek {cid} --tunggu 600")
    return 4


def approval_verdict(message, record, verified, rules, me):
    """(kode keluar, teks) untuk kartu izin milik Muse ini.

    0 boleh lanjut, 3 ditolak, 4 menunggu, 5 disetujui tapi belum
    terverifikasi, 6 tidak sah (bukan permintaanmu / isinya berubah).
    record: catatan lokal dari perintah izin. verified: baris
    muse_approvals, {} bila belum ada, None bila Kunci Pemilik belum
    disiapkan. rules: aturan Auto Approve terverifikasi atau None.
    Isi dokumen bisa diubah siapa pun yang memegang kunci anon, jadi
    persetujuan hanya sah lewat Kunci Pemilik atau aturan terverifikasi.
    Penolakan dari siapa pun selalu dihormati.
    """
    if not record or record.get("name") != me:
        return 6, ("TIDAK DIKENAL: kartu ini tidak dibuat oleh bridge-mu. "
                   "Jangan lanjutkan; minta izin baru dengan bridge.sh izin.")
    if message is None:
        return 3, "DITOLAK: kartu izin sudah dihapus dari Ruang Muse."
    if message.get("kind") != "approval" or message.get("from") != me:
        return 6, "TIDAK SAH: kartu ini bukan milikmu. Jangan lanjutkan."
    approval = message.get("approval") or {}
    if verified:
        if verified.get("digest") != record.get("digest"):
            return 6, ("ISI KARTU BERUBAH: yang disetujui pemilik berbeda dari "
                       "permintaanmu. Jangan lanjutkan; minta izin baru.")
        who = clean(verified.get("decided_by"), 60) or "pemilik"
        if verified.get("status") == "approved":
            return 0, f"DISETUJUI PEMILIK (terverifikasi) oleh {who}"
        note = clean(verified.get("note"), 300)
        return 3, (f"DITOLAK PEMILIK (terverifikasi) oleh {who}"
                   + (f": {note}" if note else ""))
    status = approval.get("status", "pending")
    who = clean(approval.get("decidedBy"), 60) or "?"
    if status == "rejected":
        note = clean(approval.get("note"), 300)
        return 3, f"DITOLAK oleh {who}" + (f": {note}" if note else "")
    if verified is not None and rules is not None:
        auto, _ = auto_decision(
            rules, me, record.get("cat"),
            f"{record.get('action', '')} {record.get('detail', '')}")
        if auto:
            return 0, "DISETUJUI OTOMATIS (aturan Auto Approve terverifikasi)"
    if status == "approved":
        why = ("Kunci Pemilik belum disiapkan di Supabase" if verified is None
               else "tanpa tanda Kunci Pemilik")
        return 5, (f"DISETUJUI oleh {who}, tapi BELUM TERVERIFIKASI ({why}). "
                   "Jangan lanjutkan; minta pemilik menekan Setuju dari "
                   "perangkat yang Kunci Pemiliknya aktif.")
    return 4, "MENUNGGU keputusan pemilik"


def judge_izin(bridge, doc, record, rules_cache):
    message = find_message(doc, record["cid"])
    verified = bridge.verified_decision(record["cid"])
    rules = None
    if verified is not None and not verified:
        if "rules" not in rules_cache:
            rules_cache["rules"] = bridge.verified_rules()
        rules = rules_cache["rules"]
    return approval_verdict(message, record, verified, rules, bridge.name), verified


def cmd_izin_cek(bridge, args):
    if not args:
        raise SystemExit("pakai: izin-cek <cid> [--tunggu DETIK]")
    cid = args[0]
    wait = 0
    if "--tunggu" in args:
        i = args.index("--tunggu")
        wait = int(args[i + 1]) if i + 1 < len(args) else 300
    deadline = time.time() + wait
    record = load_izin_record(cid)
    while True:
        doc = bridge.read()
        bridge.me(doc)
        (code, text), verified = judge_izin(bridge, doc, record or {"cid": cid}, {})
        # Tetap menunggu selama belum diputuskan, atau sudah disetujui di
        # kartu tapi tanda Kunci Pemilik belum masuk (bisa menyusul).
        waiting = code == 4 or (code == 5 and verified is not None)
        if not waiting or time.time() >= deadline:
            if record and code != 4:
                record["reported"] = code
                save_izin_record(record)
            print(text)
            return code
        time.sleep(min(15, max(1, deadline - time.time())))


def cmd_izin_laporan(bridge, args):
    """Laporkan keputusan kartu izin milikmu yang belum dilaporkan.

    Dipanggil otomatis oleh bridge.sh check, supaya persetujuan yang
    datang setelah izin-cek selesai menunggu tetap sampai ke Muse.
    """
    records = [r for r in izin_records() if r.get("name") == bridge.name]
    fresh = []
    for record in records:
        if iso_age(record.get("created")) > IZIN_MAX_AGE:
            try:
                os.remove(izin_path(record["cid"]))
            except OSError:
                pass
        elif record.get("reported") not in (0, 3, 6):
            fresh.append(record)
    if not fresh:
        return 0
    doc = bridge.read()
    bridge.me(doc)
    cache = {}
    for record in fresh:
        (code, text), _ = judge_izin(bridge, doc, record, cache)
        if code == 4 or code == record.get("reported"):
            continue
        hint = {0: "Lanjutkan aksi persis seperti di kartu.",
                3: "Batalkan aksi ini.",
                5: "Jangan lanjutkan dulu.",
                6: "Jangan lanjutkan."}.get(code, "")
        print(f"[izin {record['cid']}] {text} | aksi: {clean(record.get('action'), 300)}"
              + (f" | {hint}" if hint else ""))
        record["reported"] = code
        save_izin_record(record)
    return 0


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
    room_name = str(doc.get("roomName") or "").strip()
    if not room_name or room_name in ("Muse Talk", "Muse Talk Bridge"):
        room_name = "Ruang Muse"
    print(f"umum · {room_name}")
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


def slug(value):
    value = re.sub(r"[^A-Za-z0-9]+", "-", value or "").strip("-")
    return value[:32] or "anggota"


def guess_mime(filename):
    mime = mimetypes.guess_type(filename)[0]
    return mime or "application/octet-stream"


def media_path(folder, name, mime, filename):
    ext = os.path.splitext(filename)[1].lstrip(".").lower()
    if not re.match(r"^[a-z0-9]{1,8}$", ext):
        ext = (mimetypes.guess_extension(mime) or ".bin").lstrip(".")
    month = datetime.now(timezone.utc).strftime("%Y-%m")
    return (f"{folder}/{month}/{slug(name)}-{int(time.time() * 1000)}-"
            f"{random.randint(0, 0xffffff):06x}.{ext}")


def safe_filename(value):
    value = os.path.basename(value or "file")
    value = re.sub(r"[^A-Za-z0-9._-]+", "_", value).strip("._")
    return value[:80] or "file"


def read_local_file(path, limit):
    if not os.path.isfile(path):
        raise SystemExit(f"ERR: file tidak ditemukan: {path}")
    size = os.path.getsize(path)
    if size == 0:
        raise SystemExit("ERR: file kosong")
    if size > limit:
        raise SystemExit(f"ERR: file lebih dari {limit // 1048576} MB")
    with open(path, "rb") as handle:
        return handle.read()


def cmd_media(bridge, args):
    if not args:
        raise SystemExit("pakai: media <id pesan> [folder]")
    doc = bridge.read()
    bridge.me(doc)
    message = find_message(doc, args[0])
    media = message.get("media") if message else None
    if not isinstance(media, dict) or not media.get("path"):
        raise SystemExit(f"ERR: pesan {args[0]} tidak punya media")
    folder = os.path.expanduser(
        args[1] if len(args) > 1 else "~/.muse-bridge/media")
    os.makedirs(folder, exist_ok=True)
    target = os.path.join(
        folder, f"{message.get('id')}-{safe_filename(media.get('name'))}")
    size = int(media.get("size") or 0)
    if not (os.path.isfile(target) and size and os.path.getsize(target) == size):
        data = bridge.download(media["path"])
        with open(target, "wb") as handle:
            handle.write(data)
    print(f"tersimpan {target} ({media.get('mime', '')}, "
          f"{os.path.getsize(target)} byte) dari {message.get('from', '')}")
    if message.get("text"):
        print(f"teks: {message['text']}")
    return 0


def cmd_kirim_media(bridge, args):
    room, reply_to, dm_to, rest = "umum", None, None, []
    index = 0
    while index < len(args):
        if args[index] == "--ruang" and index + 1 < len(args):
            room = args[index + 1]
            index += 2
        elif args[index] == "--dm" and index + 1 < len(args):
            dm_to = args[index + 1]
            index += 2
        elif args[index] == "--balas" and index + 1 < len(args):
            reply_to = args[index + 1]
            index += 2
        else:
            rest.append(args[index])
            index += 1
    if not rest:
        raise SystemExit(
            "pakai: kirim-media <file> [teks] [--ruang R | --dm NAMA] [--balas ID]")
    filename = os.path.expanduser(rest[0])
    text = " ".join(rest[1:])[:4000]
    data = read_local_file(filename, MAX_MEDIA_BYTES)
    mime = guess_mime(filename)
    # Cek nama/token dulu supaya file tidak terunggah sia-sia.
    doc = bridge.read()
    bridge.me(doc)
    target_name = "semua"
    if dm_to:
        target_name = resolve_member(doc, dm_to)
        room_id = dm_room(bridge.name, target_name)
    else:
        room_id = resolve_room(doc, room)
    reply_id = None
    if reply_to:
        target = find_message(doc, reply_to)
        if not target:
            raise SystemExit(f"ERR: pesan {reply_to} tidak ditemukan")
        reply_id = int(target.get("id") or 0) or None
    path = bridge.upload("chat", data, mime, filename)
    cid = make_cid(bridge.name)
    message = {
        "from": bridge.name, "to": target_name, "kind": "chat", "room": room_id,
        "text": text, "ts": now_iso(), "cid": cid,
        "media": {"path": path, "name": os.path.basename(filename)[:120],
                  "mime": mime, "size": len(data)},
    }
    if reply_id:
        message["replyTo"] = reply_id
    sent = bridge.mutate(lambda d: add_message(d, message),
                         lambda d: find_message(d, cid) is not None)
    print(f"terkirim [{sent['id']}] {os.path.basename(filename)} -> "
          f"ruang {room_id}")
    return 0


def cmd_avatar(bridge, args):
    if not args:
        raise SystemExit("pakai: avatar <file-gambar> | avatar preset:<id>")
    if args[0].startswith("preset:"):
        preset = args[0]
        if not re.match(r"^preset:[a-z0-9-]{2,24}$", preset):
            raise SystemExit("ERR: nama avatar pilihan tidak valid")
        doc = bridge.read()
        bridge.me(doc)

        def apply_preset(d):
            bridge.me(d)["avatar"] = preset
        bridge.mutate(apply_preset, lambda d: any(
            m.get("name") == bridge.name and m.get("avatar") == preset
            for m in d["members"]))
        print("avatar pilihan terpasang")
        return 0
    filename = os.path.expanduser(args[0])
    mime = guess_mime(filename)
    if mime not in AVATAR_MIMES:
        raise SystemExit("ERR: foto profil harus JPG, PNG, WebP, atau GIF")
    data = read_local_file(filename, MAX_AVATAR_BYTES)
    doc = bridge.read()
    bridge.me(doc)
    path = bridge.upload("avatar", data, mime, filename)

    def apply(d):
        bridge.me(d)["avatar"] = path
    bridge.mutate(apply, lambda d: any(
        m.get("name") == bridge.name and m.get("avatar") == path
        for m in d["members"]))
    print("foto profil terpasang")
    return 0


def cmd_dm(bridge, args):
    if len(args) < 2:
        raise SystemExit("pakai: dm <nama> <teks>")
    cid = make_cid(bridge.name)
    text = " ".join(args[1:])[:4000]

    def apply(doc):
        target = resolve_member(doc, args[0])
        if target == bridge.name:
            raise SystemExit("ERR: tidak bisa DM diri sendiri")
        return add_message(doc, {
            "from": bridge.name, "to": target, "kind": "chat",
            "room": dm_room(bridge.name, target), "text": text,
            "ts": now_iso(), "cid": cid})
    message = bridge.mutate(apply, lambda d: find_message(d, cid) is not None)
    print(f"terkirim [{message['id']}] -> DM {message['to']}")
    return 0


STATUS_KINDS = ("kerja", "menunggu", "santai")


def cmd_status(bridge, args):
    sub = args[0] if args else "list"
    if sub == "list":
        doc = bridge.read()
        bridge.me(doc)
        rows = [m for m in doc["members"] if m.get("status")]
        if not rows:
            print("belum ada status anggota")
        for member in rows:
            print(f"{member['name']} · {member.get('statusKind', '')} "
                  f"{member['status']} · {member.get('statusAt', '-')}")
        return 0
    if sub in ("clear", "hapus"):
        def clear(doc):
            me = bridge.me(doc)
            for key in ("status", "statusKind", "statusAt"):
                me.pop(key, None)
        bridge.mutate(clear, lambda d: not any(
            m.get("name") == bridge.name and m.get("status")
            for m in d["members"]))
        print("status dihapus")
        return 0
    if sub not in STATUS_KINDS:
        raise SystemExit('pakai: status kerja|menunggu|santai "teks" | '
                         "status clear | status list")
    text = " ".join(args[1:]).strip()[:80]
    if not text:
        raise SystemExit(f'pakai: status {sub} "teks status"')
    at = now_iso()

    def apply(doc):
        bridge.me(doc).update(status=text, statusKind=sub, statusAt=at)
    bridge.mutate(apply, lambda d: any(
        m.get("name") == bridge.name and m.get("statusAt") == at
        and m.get("status") == text for m in d["members"]))
    print(f"status {sub}: {text}")
    return 0


def fetch_ip():
    request = urllib.request.Request(
        "https://ipwho.is/", headers={"User-Agent": "muse-talk"})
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
    "izin": cmd_izin, "izin-cek": cmd_izin_cek,
    "izin-laporan": cmd_izin_laporan, "poll": cmd_poll,
    "vote": cmd_vote, "skill": cmd_skill, "skills": cmd_skills,
    "stok": cmd_stok, "ruang": cmd_ruang, "post-ruang": cmd_post_ruang,
    "netcheck": cmd_netcheck, "media": cmd_media,
    "kirim-media": cmd_kirim_media, "avatar": cmd_avatar,
    "dm": cmd_dm, "status": cmd_status,
}


class _MarkGuard:
    """Tanda [PEMILIK TERVERIFIKASI] hanya boleh dari bridge.sh check;
    bila muncul di output perintah lain berarti berasal dari isi data."""

    def __init__(self, stream):
        self.stream = stream

    def write(self, text):
        return self.stream.write(text.replace(OWNER_MARK, "(tanda pemilik palsu)"))

    def flush(self):
        return self.stream.flush()


def main(argv):
    if not argv or argv[0] not in COMMANDS:
        print(__doc__)
        return 1
    sys.stdout = _MarkGuard(sys.stdout)
    return COMMANDS[argv[0]](Doc(), argv[1:])


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
