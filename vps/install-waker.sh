#!/bin/bash
# Pasang pembangun Muse (waker) di VPS Linux (Debian/Ubuntu, systemd).
#
#   sudo bash install-waker.sh [--run-as USER]
#
# USER harus akun yang sama dengan --run-as Muse Gadget SDK (bawaan: muse),
# karena hanya akun itu yang boleh memakai soket /run/musegadget.
# Skrip ini tidak memasang Gadget SDK dan tidak menyentuh pairing.
set -euo pipefail

RUN_AS="muse"
while [ $# -gt 0 ]; do
  case "$1" in
    --run-as) RUN_AS="${2:?}"; shift 2 ;;
    *) echo "pakai: sudo bash install-waker.sh [--run-as USER]" >&2; exit 2 ;;
  esac
done

[ "$(id -u)" = "0" ] || { echo "ERR: jalankan dengan sudo" >&2; exit 1; }
[ "$RUN_AS" != "root" ] || { echo "ERR: jangan pakai root" >&2; exit 1; }
id "$RUN_AS" >/dev/null 2>&1 || { echo "ERR: user $RUN_AS belum ada (buat dulu: sudo adduser --disabled-password $RUN_AS)" >&2; exit 1; }
command -v python3 >/dev/null || { echo "ERR: python3 belum terpasang" >&2; exit 1; }
command -v musegadget >/dev/null || echo "PERINGATAN: musegadget belum terpasang. Pasang Muse Gadget SDK dulu."

HERE="$(cd "$(dirname "$0")" && pwd)"
HOME_DIR="$(getent passwd "$RUN_AS" | cut -d: -f6)"

install -d -m 0755 /opt/muse-waker
install -m 0755 "$HERE/muse_waker.py" /opt/muse-waker/muse_waker.py
install -d -m 0700 -o "$RUN_AS" -g "$RUN_AS" "$HOME_DIR/.muse-waker"
if [ ! -f "$HOME_DIR/.muse-waker/config" ]; then
  install -m 0600 -o "$RUN_AS" -g "$RUN_AS" "$HERE/waker-config.example" "$HOME_DIR/.muse-waker/config"
  CREATED=1
fi
sed -e "s|@RUN_AS@|$RUN_AS|g" -e "s|@HOME@|$HOME_DIR|g" "$HERE/muse-waker.service" \
  > /etc/systemd/system/muse-waker.service
systemctl daemon-reload

if [ "${CREATED:-0}" = "1" ] || grep -q "ISI-PROYEK-KAMU" "$HOME_DIR/.muse-waker/config"; then
  echo "Terpasang. Isi dulu config: sudo -u $RUN_AS nano $HOME_DIR/.muse-waker/config"
  echo "Lalu: sudo systemctl enable --now muse-waker"
else
  systemctl enable muse-waker >/dev/null
  systemctl restart muse-waker
  echo "Waker berjalan. Log: sudo journalctl -u muse-waker -f"
fi
