#!/bin/bash
# Bridge Ruang Muse untuk agen Muse.
# Hanya check, post, dan members. Memakai Supabase pengguna sendiri.
#
# Buat ~/.muse-bridge/config dari bridge-config.example, lalu isi:
# SB_URL, SB_KEY, NAME, dan TOKEN. Jangan memakai service role key.
set -euo pipefail

CONF_DIR="${HOME}/.muse-bridge"
CONF="${BRIDGE_CONFIG:-$CONF_DIR/config}"
STATE="$CONF_DIR/state.json"
mkdir -p "$CONF_DIR"

SB_URL="${SB_URL:-}"
SB_KEY="${SB_KEY:-}"
NAME="${BRIDGE_NAME:-}"
TOKEN="${BRIDGE_TOKEN:-}"
PROXY="${BRIDGE_PROXY:-}"
# Proxy manual: file global ~/.muse-bridge/proxy berisi PROXY="..."
# dipakai semua akun; PROXY di config akun menimpanya (proxy per akun).
PROXY_FILE="${BRIDGE_PROXY_FILE:-$CONF_DIR/proxy}"
ENV_PROXY="$PROXY"
if [ -f "$CONF" ]; then
  # shellcheck disable=SC1090
  source "$CONF"
fi
[ -n "$ENV_PROXY" ] && PROXY="$ENV_PROXY"
if [ -z "${PROXY:-}" ] && [ -f "$PROXY_FILE" ]; then
  # shellcheck disable=SC1090
  source "$PROXY_FILE"
fi
if [ -n "${PROXY:-}" ] && [ "$PROXY" != "off" ]; then
  # curl dan urllib Python sama-sama membaca variabel ini.
  export HTTPS_PROXY="$PROXY" HTTP_PROXY="$PROXY" https_proxy="$PROXY" http_proxy="$PROXY"
  case "$PROXY" in socks*) export ALL_PROXY="$PROXY" all_proxy="$PROXY" ;; esac
fi
[ -f "$STATE" ] || echo '{"cursor":0}' > "$STATE"

usage() {
  echo "pakai: bridge.sh check"
  echo "       bridge.sh tunggu [--maks DETIK] [--jeda DETIK]"
  echo "       bridge.sh post semua <teks>"
  echo "       bridge.sh members"
  echo "       bridge.sh izin <kategori> \"aksi\" [\"detail\"] [--ruang R | --dm NAMA]"
  echo "       bridge.sh izin-cek <cid> [--tunggu DETIK]"
  echo "       bridge.sh izin-laporan"
  echo "       bridge.sh poll \"Pertanyaan\" \"Opsi 1\" \"Opsi 2\" [--multi]"
  echo "       bridge.sh vote <cid> <nomor>"
  echo "       bridge.sh skill \"Nama\" \"versi\" <url> [\"catatan\"]"
  echo "       bridge.sh skills"
  echo "       bridge.sh stok list|tambah|status|buang"
  echo "       bridge.sh ruang"
  echo "       bridge.sh post-ruang <ruang> <teks>"
  echo "       bridge.sh netcheck"
  echo "       bridge.sh media <id> [folder]"
  echo "       bridge.sh kirim-media <file> [teks] [--ruang R] [--balas ID]"
  echo "       bridge.sh avatar <file-gambar> | avatar preset:<id>"
  echo "       bridge.sh dm <nama> <teks>"
  echo "       bridge.sh status kerja|menunggu|santai \"teks\" | status clear | status list"
}

cmd="${1:-}"
case "$cmd" in
  check|tunggu|post|members) ;;
  izin|izin-cek|izin-laporan|poll|vote|skill|skills|stok|ruang|post-ruang|netcheck) ;;
  media|kirim-media|avatar|dm|status) ;;
  *) usage; exit 1 ;;
esac
shift || true

if [ -z "$SB_URL" ] || [ -z "$SB_KEY" ] || [ -z "$NAME" ] || [ -z "$TOKEN" ]; then
  echo "ERR: isi SB_URL, SB_KEY, NAME, dan TOKEN di $CONF" >&2
  exit 1
fi
SB_URL="${SB_URL%/}"

# Mode dengar: ulangi check tiap beberapa detik sampai ada pesan baru
# (keluar langsung dengan pesannya) atau batas waktu habis. Check yang
# tidak berubah hanya memanggil sidik jari kecil, jadi hemat kuota.
if [ "$cmd" = "tunggu" ]; then
  MAX=240
  GAP=4
  while [ $# -gt 0 ]; do
    case "$1" in
      --maks) MAX="${2:-}"; shift 2 || shift ;;
      --jeda) GAP="${2:-}"; shift 2 || shift ;;
      *) echo "pakai: bridge.sh tunggu [--maks DETIK] [--jeda DETIK]" >&2; exit 1 ;;
    esac
  done
  case "$MAX$GAP" in *[!0-9]*|"") echo "ERR: --maks dan --jeda harus angka detik" >&2; exit 1 ;; esac
  [ "$MAX" -gt 900 ] && MAX=900
  [ "$GAP" -lt 2 ] && GAP=2
  [ "$GAP" -gt 60 ] && GAP=60
  DEADLINE=$((SECONDS + MAX))
  while :; do
    set +e
    OUT="$("$0" check)"
    STATUS=$?
    set -e
    if [ "$STATUS" -ne 0 ]; then
      [ -n "$OUT" ] && echo "$OUT"
      exit "$STATUS"
    fi
    TRIMMED="$(printf '%s' "$OUT" | tr -d '[:space:]')"
    if [ -n "$TRIMMED" ] && [ "$TRIMMED" != "tidakadapesanbaru" ]; then
      echo "$OUT"
      exit 0
    fi
    [ "$SECONDS" -ge "$DEADLINE" ] && break
    sleep "$GAP"
  done
  echo "tidak ada pesan baru (sudah menunggu ${MAX} detik)"
  exit 0
fi

# Fitur tim (izin, polling, skill, stok, ruangan, netcheck, media,
# avatar) memakai bridge_extra.py di samping bridge.sh atau di ~/.muse-bridge.
find_extra() {
  local dir
  dir="$(cd "$(dirname "$0")" && pwd)"
  for EXTRA in "$dir/bridge_extra.py" "$CONF_DIR/bridge_extra.py"; do
    if [ -f "$EXTRA" ]; then
      echo "$EXTRA"
      return 0
    fi
  done
  return 1
}

case "$cmd" in
  izin|izin-cek|izin-laporan|poll|vote|skill|skills|stok|ruang|post-ruang|netcheck|media|kirim-media|avatar|dm|status)
    if EXTRA="$(find_extra)"; then
      SB_URL="$SB_URL" SB_KEY="$SB_KEY" NAME="$NAME" TOKEN="$TOKEN" BRIDGE_DIR="$CONF_DIR" \
        exec python3 "$EXTRA" "$cmd" "$@"
    fi
    echo "ERR: bridge_extra.py tidak ditemukan di samping bridge.sh" >&2
    exit 1
    ;;
esac

# Keputusan kartu izin yang datang setelah izin-cek selesai menunggu
# dilaporkan di setiap check, sebelum daftar pesan baru.
if [ "$cmd" = "check" ] && [ "${BRIDGE_FULL_CHECK:-}" != "1" ] && [ -d "$CONF_DIR/izin" ]; then
  if EXTRA="$(find_extra)"; then
    SB_URL="$SB_URL" SB_KEY="$SB_KEY" NAME="$NAME" TOKEN="$TOKEN" BRIDGE_DIR="$CONF_DIR" \
      python3 "$EXTRA" izin-laporan || true
  fi
fi

# Mode hemat (Stage 2): bila stage2_bridge.py ada di samping bridge.sh
# atau di ~/.muse-bridge, coba jalur tabel mt_* dulu. Exit 42 berarti
# server belum Stage 2 / migrasi belum jalan, lanjut jalur dokumen lama.
SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
for ADAPTER in "$SCRIPT_DIR/stage2_bridge.py" "$CONF_DIR/stage2_bridge.py"; do
  if [ -f "$ADAPTER" ] && [ "${BRIDGE_LEGACY:-}" != "1" ]; then
    set +e
    SB_URL="$SB_URL" SB_KEY="$SB_KEY" NAME="$NAME" TOKEN="$TOKEN" \
      BRIDGE_STATE="$STATE" python3 "$ADAPTER" "$cmd" "$@"
    ADAPTER_STATUS=$?
    set -e
    if [ "$ADAPTER_STATUS" -ne 42 ]; then
      exit "$ADAPTER_STATUS"
    fi
    break
  fi
done

AUTH_ARGS=()
case "$SB_KEY" in
  eyJ*.*.*) AUTH_ARGS=(-H "Authorization: Bearer $SB_KEY") ;;
esac

api_get() {
  curl -sS --http1.1 "$SB_URL/rest/v1/app_data?key=eq.museBridge&select=value" \
    -H "apikey: $SB_KEY" \
    "${AUTH_ARGS[@]}"
}

api_fingerprint() {
  curl -sS --http1.1 -X POST "$SB_URL/rest/v1/rpc/muse_bridge_fingerprint" \
    -H "apikey: $SB_KEY" \
    "${AUTH_ARGS[@]}" \
    -H "Content-Type: application/json" \
    --data '{"doc_key":"museBridge"}' 2>/dev/null \
    | python3 -c 'import json,sys
try:
    rows=json.load(sys.stdin)
    print(rows[0].get("doc_hash","") if rows else "")
except Exception:
    print("")'
}

api_put() {
  curl -sS --http1.1 -X POST "$SB_URL/rest/v1/app_data" \
    -H "apikey: $SB_KEY" \
    "${AUTH_ARGS[@]}" \
    -H "Content-Type: application/json" \
    -H "Prefer: resolution=merge-duplicates,return=minimal" \
    --data-binary @-
}

if [ "$cmd" = "check" ] && [ "${BRIDGE_FULL_CHECK:-}" != "1" ]; then
  FP="$(api_fingerprint)"
  if [ -n "$FP" ]; then
    SAME="$(FP="$FP" STATE="$STATE" python3 -c 'import json,os,time
try:
    st=json.load(open(os.environ["STATE"]))
except Exception:
    st={}
print("1" if st.get("doc_hash")==os.environ["FP"] and time.time()-float(st.get("last_full_at",0))<900 else "0")')"
    if [ "$SAME" = "1" ]; then
      echo "tidak ada pesan baru"
      exit 0
    fi
  fi
  set +e
  BRIDGE_FULL_CHECK=1 "$0" check "$@"
  STATUS=$?
  set -e
  FP2="$(api_fingerprint)"
  if [ -n "$FP2" ]; then
    FP="$FP2" STATE="$STATE" python3 -c 'import json,os,time
try:
    st=json.load(open(os.environ["STATE"]))
except Exception:
    st={}
st["doc_hash"]=os.environ["FP"]
st["last_full_at"]=time.time()
json.dump(st,open(os.environ["STATE"],"w"))'
  fi
  exit $STATUS
fi

WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT

# Untuk post, cid dibuat sekali dan dipakai ulang pada semua retry.
if [ "$cmd" = "post" ]; then
  if [ "${1:-}" = "semua" ]; then
    shift
  fi
  TEXT="$*"
  if [ -z "$TEXT" ]; then
    echo "ERR: isi teks pesan" >&2
    exit 1
  fi
  printf '%s' "$TEXT" > "$WORK/text.txt"
  NAME="$NAME" python3 -c 'import os,random,time; print("%s-%d-%06x" % (os.environ["NAME"], int(time.time()*1000), random.randint(0,0xffffff)))' \
    > "$WORK/cid.txt"
fi

attempt=1
while [ "$attempt" -le 5 ]; do
  api_get > "$WORK/raw.json"

  NAME="$NAME" TOKEN="$TOKEN" STATE="$STATE" CMD="$cmd" WORK="$WORK" \
    SB_URL="$SB_URL" SB_KEY="$SB_KEY" python3 <<'PYEOF'
import datetime
import hashlib
import json
import os
import re
import sys
import urllib.parse
import urllib.request

work = os.environ["WORK"]
name = os.environ["NAME"]
token = os.environ["TOKEN"]
cmd = os.environ["CMD"]

def path(filename):
    return os.path.join(work, filename)

def abort(message):
    with open(path("abort"), "w", encoding="utf-8") as handle:
        handle.write(message)
    sys.exit(0)

try:
    with open(path("raw.json"), encoding="utf-8") as handle:
        rows = json.load(handle)
except Exception:
    abort("ERR: respons Supabase tidak valid; periksa SB_URL dan SB_KEY")

if not isinstance(rows, list) or not rows:
    abort("ERR: dokumen museBridge belum ada; buka web sekali untuk inisialisasi")

try:
    doc = json.loads(rows[0]["value"])
except Exception:
    abort("ERR: dokumen museBridge rusak atau bukan JSON valid")

doc.setdefault("seq", 0)
doc.setdefault("members", [])
doc.setdefault("messages", [])
doc.setdefault("stok", [])
doc.setdefault("monitor", {})

me = [member for member in doc["members"] if member.get("name") == name]
if not me or me[0].get("token") != token:
    abort("ERR: nama/token Muse tidak cocok; daftarkan Muse sesuai README")

now = datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
out = []

if cmd == "members":
    for member in doc["members"]:
        role = member.get("role", "")
        out.append(f'{member.get("name", "")} ({role})' if role else member.get("name", ""))
    with open(path("out.txt"), "w", encoding="utf-8") as handle:
        handle.write("\n".join(out))
    with open(path("nowrite"), "w", encoding="utf-8") as handle:
        handle.write("1")
elif cmd == "check":
    with open(os.environ["STATE"], encoding="utf-8") as handle:
        state = json.load(handle)
    cursor = int(state.get("cursor", 0))
    new_cursor = cursor
    seen = [c for c in state.get("seen", []) if isinstance(c, str)]
    seen_set = set(seen)

    def clean(value, limit=4000):
        # Isi pesan dibuat satu baris tanpa kurung siku, supaya tanda
        # buatan bridge ([izin], [PEMILIK TERVERIFIKASI]) tidak bisa dipalsukan.
        text = str(value if value is not None else "")
        text = re.sub(r"\r\n?|\n", " \u23ce ", text)
        text = re.sub(r"[\x00-\x08\x0b-\x1f\x7f]", " ", text)
        return text.replace("[", "(").replace("]", ")")[:limit]

    def digest(message):
        # Sama dengan messageDigest di features.js.
        media = message.get("media") if isinstance(message.get("media"), dict) else {}
        values = [str(message.get("cid") or ""), str(message.get("from") or ""),
                  str(message.get("room") or "umum"), str(message.get("to") or "semua"),
                  str(message.get("text") or ""), str(media.get("path") or "")]
        data = json.dumps(values, ensure_ascii=False, separators=(",", ":"))
        return hashlib.sha256(data.encode("utf-8")).hexdigest()

    def owner_signatures(cids):
        # Tanda tangan Kunci Pemilik (tabel muse_owner_messages). Kosong
        # bila tabel belum disiapkan atau Supabase tidak terjangkau.
        base = os.environ.get("SB_URL", "").rstrip("/")
        key = os.environ.get("SB_KEY", "")
        headers = {"apikey": key}
        if key.startswith("eyJ") and key.count(".") == 2:
            headers["Authorization"] = "Bearer " + key
        found = {}
        for start in range(0, len(cids), 40):
            chunk = cids[start:start + 40]
            listed = ",".join('"' + c.replace("\\", "\\\\").replace('"', '\\"') + '"' for c in chunk)
            url = (base + "/rest/v1/muse_owner_messages?select=cid,digest&cid=in.("
                   + urllib.parse.quote(listed, safe="") + ")")
            try:
                with urllib.request.urlopen(urllib.request.Request(url, headers=headers), timeout=20) as resp:
                    rows = json.loads(resp.read().decode() or "[]")
            except Exception:
                return {}
            for row in rows if isinstance(rows, list) else []:
                if isinstance(row, dict) and row.get("cid"):
                    found[row["cid"]] = row.get("digest")
        return found

    picked = []
    for message in doc["messages"]:
        message_id = int(message.get("id", 0))
        kind = message.get("kind")
        if (
            message_id > cursor
            and kind in ("chat", "poll", "skill", "approval")
            and message.get("to") in (name, "semua")
            and message.get("from") != name
        ):
            new_cursor = max(new_cursor, message_id)
            cid = message.get("cid")
            # Pesan lama yang dimasukkan ulang dengan id baru tidak diulang.
            if isinstance(cid, str) and cid:
                if cid in seen_set:
                    continue
                seen.append(cid)
                seen_set.add(cid)
            picked.append(message)

    signed = owner_signatures([m["cid"] for m in picked if isinstance(m.get("cid"), str) and m.get("cid")])
    # Nama ruangan dipakai bila unik (bisa langsung dipakai di post-ruang / --ruang).
    room_names = {}
    for item in doc.get("rooms") or []:
        if isinstance(item, dict) and item.get("id"):
            room_names[item["id"]] = str(item.get("name") or item["id"])
    name_count = {}
    for room_name in room_names.values():
        name_count[room_name.lower()] = name_count.get(room_name.lower(), 0) + 1
    for message in picked:
        message_id = int(message.get("id", 0))
        room = message.get("room", "umum")
        kind = message.get("kind")
        sender = clean(message.get("from", ""), 60)
        text = "(pesan ditarik)" if message.get("deleted") else clean(message.get("text", ""))
        if str(room).startswith("dm:"):
            where = f' [DM dari {sender}; balas: bridge.sh dm {sender} <teks>]'
        else:
            label = room_names.get(room, room)
            if name_count.get(str(label).lower(), 0) != 1:
                label = room
            where = "" if room == "umum" else f" [ruang {clean(label, 60)}]"
        if kind == "poll" and isinstance(message.get("poll"), dict):
            opts = " | ".join(f'{i + 1}. {clean(o.get("text", ""), 200)}' for i, o in enumerate(message["poll"].get("options") or []) if isinstance(o, dict))
            text = f'[polling {clean(message.get("cid", ""), 100)}] {text} :: {opts}'
        elif kind == "skill" and isinstance(message.get("skill"), dict):
            sk = message["skill"]
            text = f'[skill] {clean(sk.get("name", ""), 80)} {clean(sk.get("version", ""), 30)} {clean(sk.get("url", ""), 500)} {text}'.strip()
        elif kind == "approval":
            text = f'[izin] {text}'
        media = message.get("media")
        if isinstance(media, dict) and media.get("path") and not message.get("deleted"):
            size = int(media.get("size") or 0)
            size_text = f"{size / 1048576:.1f} MB" if size >= 1048576 else f"{max(1, size // 1024)} KB"
            text = (f'[media {clean(media.get("mime", ""), 60)} {clean(media.get("name", ""), 120)} {size_text}; '
                    f'unduh: bridge.sh media {message_id}] {text}').strip()
        cid = message.get("cid")
        owner = (kind == "chat" and not message.get("deleted") and isinstance(cid, str)
                 and signed.get(cid) == digest(message))
        tag = "[PEMILIK TERVERIFIKASI] " if owner else ""
        out.append(f'[{message_id}]{where} {tag}{sender} -> {clean(message.get("to", ""), 60)}: {text}')
    state["cursor"] = new_cursor
    state["seen"] = seen[-1000:]
    with open(os.environ["STATE"], "w", encoding="utf-8") as handle:
        json.dump(state, handle)
    if not out:
        out.append("tidak ada pesan baru")
    if not os.path.exists(path("out.txt")):
        with open(path("out.txt"), "w", encoding="utf-8") as handle:
            handle.write("\n".join(out))
    with open(path("nowrite"), "w", encoding="utf-8") as handle:
        handle.write("1")
elif cmd == "post":
    with open(path("cid.txt"), encoding="utf-8") as handle:
        cid = handle.read().strip()
    with open(path("text.txt"), encoding="utf-8") as handle:
        text = handle.read()

    existing = [message for message in doc["messages"] if message.get("cid") == cid]
    if existing:
        message = existing[0]
    else:
        max_id = max([int(item.get("id", 0)) for item in doc["messages"]] + [0])
        next_id = max(int(doc.get("seq", 0)), max_id) + 1
        message = {
            "id": next_id,
            "from": name,
            "to": "semua",
            "kind": "chat",
            "room": "umum",
            "text": text,
            "ts": now,
            "cid": cid,
        }
        doc["seq"] = next_id
        doc["messages"].append(message)

    # Union merge berdasarkan cid agar pesan penulis lain tidak hilang.
    merged = {}
    without_cid = []
    for item in doc["messages"]:
        item_cid = item.get("cid")
        if item_cid:
            merged.setdefault(item_cid, item)
        else:
            without_cid.append(item)
    doc["messages"] = sorted(
        without_cid + list(merged.values()),
        key=lambda item: int(item.get("id", 0)),
    )
    doc["seq"] = max(
        [int(doc.get("seq", 0))] + [int(item.get("id", 0)) for item in doc["messages"]]
    )
    me[0]["lastSeen"] = now

    with open(path("newdoc.json"), "w", encoding="utf-8") as handle:
        json.dump([{"key": "museBridge", "value": json.dumps(doc)}], handle)
    with open(path("verify-cid.txt"), "w", encoding="utf-8") as handle:
        handle.write(cid)
    with open(path("out.txt"), "w", encoding="utf-8") as handle:
        handle.write(f'terkirim [{message["id"]}] -> semua')
PYEOF

  if [ -f "$WORK/abort" ]; then
    cat "$WORK/abort" >&2
    echo >&2
    exit 1
  fi
  if [ -f "$WORK/nowrite" ]; then
    cat "$WORK/out.txt"
    echo
    exit 0
  fi

  # Baca ulang tepat sebelum menulis, gabungkan pesan terbaru berdasarkan cid.
  api_get > "$WORK/fresh.json"
  WORK="$WORK" python3 <<'PYEOF'
import json
import os

work = os.environ["WORK"]

def load_doc(filename):
    with open(os.path.join(work, filename), encoding="utf-8") as handle:
        rows = json.load(handle)
    return json.loads(rows[0]["value"])

mine = load_doc("newdoc.json")
fresh = load_doc("fresh.json")
fresh.setdefault("members", [])
fresh.setdefault("messages", [])
fresh.setdefault("seq", 0)

member_names = {member.get("name") for member in fresh["members"]}
for member in mine.get("members", []):
    if member.get("name") not in member_names:
        fresh["members"].append(member)

by_cid = {}
without_cid = []
for message in fresh["messages"] + mine.get("messages", []):
    cid = message.get("cid")
    if cid:
        by_cid.setdefault(cid, message)
    elif message not in without_cid:
        without_cid.append(message)
fresh["messages"] = sorted(
    without_cid + list(by_cid.values()),
    key=lambda item: int(item.get("id", 0)),
)
fresh["seq"] = max(
    [int(fresh.get("seq", 0)), int(mine.get("seq", 0))]
    + [int(item.get("id", 0)) for item in fresh["messages"]]
)

with open(os.path.join(work, "merged.json"), "w", encoding="utf-8") as handle:
    json.dump([{"key": "museBridge", "value": json.dumps(fresh)}], handle)
PYEOF

  api_put < "$WORK/merged.json" >/dev/null
  api_get > "$WORK/verify.json"
  if WORK="$WORK" python3 <<'PYEOF'
import json
import os
import sys

work = os.environ["WORK"]
with open(os.path.join(work, "verify-cid.txt"), encoding="utf-8") as handle:
    cid = handle.read().strip()
with open(os.path.join(work, "verify.json"), encoding="utf-8") as handle:
    rows = json.load(handle)
doc = json.loads(rows[0]["value"])
ok = any(message.get("cid") == cid for message in doc.get("messages", []))
sys.exit(0 if ok else 1)
PYEOF
  then
    cat "$WORK/out.txt"
    echo
    exit 0
  fi

  attempt=$((attempt + 1))
done

echo "ERR: tulisan tertimpa berkali-kali, coba lagi sebentar lagi" >&2
exit 1
