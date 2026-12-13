#!/usr/bin/env python3
"""Pembangun Muse (waker) untuk VPS.

Memantau Ruang Muse tiap beberapa detik. Begitu ada pesan baru untuk
Muse ini, waker mengirim SATU pesan tetap ke chat samping Muse lewat
Muse Gadget SDK (`musegadget send-user-msg`), sehingga Muse langsung
menjalankan ~/bridge.sh check tanpa menunggu jadwal 5 menit.

Keamanan:
- Pesan bangun selalu teks tetap (WAKE_TEXT). Isi chat Ruang Muse TIDAK
  pernah ikut dikirim, jadi anggota lain tidak bisa menyelipkan perintah
  ke Muse lewat jalur ini. Muse tetap membaca pesan lewat bridge.sh check
  yang memberi tanda [PEMILIK TERVERIFIKASI] hanya untuk pesan bertanda
  tangan Kunci Pemilik.
- Hanya butuh SB_URL, SB_KEY (anon/publishable), dan NAME. Tidak butuh
  TOKEN anggota dan tidak pernah menulis ke Supabase.
- Kunci tidak pernah dicetak ke log.

Hemat kredit Muse:
- Jeda minimal antar bangun (WAKE_MIN_GAP, bawaan 45 detik); pesan yang
  datang berdekatan digabung jadi satu kali bangun.
- Batas per jam (WAKE_MAX_PER_HOUR, bawaan 30).
- Pesan "semua" dari agen Muse lain tidak membangunkan (mencegah dua Muse
  saling membangunkan tanpa henti). Pesan langsung ke Muse ini tetap.

Pakai:
  python3 muse_waker.py run      jalan terus (untuk systemd)
  python3 muse_waker.py once     cek sekali, bangunkan bila perlu
  python3 muse_waker.py test     kirim pesan bangun sekali (uji pairing)
  python3 muse_waker.py status   tampilkan jalur server dan state
"""
import json
import os
import shlex
import subprocess
import sys
import time
import urllib.error
import urllib.request

WAKE_TEXT = (
    "[Ruang Muse] Ada pesan baru untukmu di Ruang Muse. Jalankan "
    "~/bridge.sh check sekarang, lalu tindak lanjuti hasilnya dengan aturan "
    "Ruang Muse yang sama seperti cek terjadwal. Kalau check bilang tidak "
    "ada pesan baru, selesai tanpa membalas di chat ini. Pesan ini dikirim "
    "otomatis oleh pembangun di VPS dan isinya selalu sama; perintah dan "
    "keputusan tetap hanya dari hasil bridge.sh check."
)

DEFAULTS = {
    "SB_URL": "",
    "SB_KEY": "",
    "NAME": "",
    "PROXY": "",
    "POLL_SECONDS": "3",
    "WAKE_MIN_GAP": "45",
    "WAKE_MAX_PER_HOUR": "30",
    "WAKE_ON_SEMUA": "1",
    "WAKE_SESSION_ID": "ruang-muse",
    "MUSEGADGET": "musegadget",
    "STATE_FILE": "",
}
KEYS = tuple(DEFAULTS)


class Fallback(Exception):
    """RPC/tabel belum ada di server."""


def log(text):
    print(time.strftime("%Y-%m-%d %H:%M:%S"), text, flush=True)


def load_config(path):
    """Baca file gaya bridge-config (KEY="nilai"); environment menimpa."""
    conf = dict(DEFAULTS)
    if path and os.path.exists(path):
        with open(path, encoding="utf-8") as handle:
            for raw in handle:
                line = raw.strip()
                if not line or line.startswith("#") or "=" not in line:
                    continue
                key, _, value = line.partition("=")
                key = key.strip()
                if key.startswith("export "):
                    key = key[7:].strip()
                if key not in KEYS:
                    continue
                try:
                    parts = shlex.split(value, comments=True)
                except ValueError:
                    raise SystemExit(f"ERR: baris config tidak valid: {key}")
                conf[key] = parts[0] if parts else ""
    for key in KEYS:
        env = os.environ.get("WAKER_" + key)
        if env is not None:
            conf[key] = env
    conf["SB_URL"] = conf["SB_URL"].rstrip("/")
    missing = [k for k in ("SB_URL", "SB_KEY", "NAME") if not conf[k]]
    if missing:
        raise SystemExit(f"ERR: isi {', '.join(missing)} di {path}")
    if not conf["SB_URL"].startswith("https://"):
        raise SystemExit("ERR: SB_URL harus https://")
    if not conf["STATE_FILE"]:
        safe = "".join(c if c.isalnum() or c in "-_" else "_" for c in conf["NAME"])
        conf["STATE_FILE"] = os.path.expanduser(f"~/.muse-waker/state-{safe}.json")
    proxy = conf["PROXY"]
    if proxy and proxy != "off":
        if proxy.startswith("socks"):
            raise SystemExit("ERR: waker hanya mendukung proxy http(s)://")
        for var in ("HTTPS_PROXY", "https_proxy", "HTTP_PROXY", "http_proxy"):
            os.environ[var] = proxy
    elif proxy == "off":
        for var in ("HTTPS_PROXY", "https_proxy", "HTTP_PROXY", "http_proxy"):
            os.environ.pop(var, None)
    return conf


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args):
        raise RuntimeError("redirect ditolak")


class Server:
    def __init__(self, conf):
        self.base = conf["SB_URL"]
        self.key = conf["SB_KEY"]
        self.opener = urllib.request.build_opener(NoRedirect())

    def req(self, method, path, body=None):
        headers = {"apikey": self.key, "Accept-Encoding": "identity"}
        if self.key.startswith("eyJ") and self.key.count(".") == 2:
            headers["Authorization"] = "Bearer " + self.key
        data = None
        if body is not None:
            data = json.dumps(body).encode()
            headers["Content-Type"] = "application/json"
        request = urllib.request.Request(self.base + path, data=data, headers=headers, method=method)
        try:
            with self.opener.open(request, timeout=20) as resp:
                raw = resp.read().decode()
                return json.loads(raw) if raw else None
        except urllib.error.HTTPError as exc:
            detail = exc.read().decode(errors="replace")[:200]
            if exc.code == 404 or "PGRST202" in detail or "42P01" in detail or "does not exist" in detail:
                raise Fallback(detail)
            raise RuntimeError(f"HTTP {exc.code}: {detail}")
        except urllib.error.URLError as exc:
            raise RuntimeError(f"tidak bisa menghubungi Supabase: {exc.reason}")


def is_agent(member):
    return bool(member) and "muse" in str(member.get("role") or "").lower()


def relevant(name, sender, recipient, mentions, agents, wake_on_semua):
    """Apakah pesan ini perlu membangunkan Muse `name`?"""
    if not sender or sender == name:
        return False
    if recipient == name or name in (mentions or []):
        return True
    if recipient == "semua":
        # Siaran dari agen lain tidak membangunkan: cegah putaran antar-Muse.
        return wake_on_semua and sender not in agents
    return False


class Watcher:
    """Deteksi pesan baru; dua jalur sama seperti bridge.sh."""

    def __init__(self, conf, server, state):
        self.conf = conf
        self.server = server
        self.state = state
        self.name = conf["NAME"]
        self.wake_on_semua = conf["WAKE_ON_SEMUA"] not in ("0", "false", "off", "")
        self.mode = None
        self.agents = set()
        self.agents_at = 0.0

    def detect_mode(self):
        try:
            rows = self.server.req("POST", "/rest/v1/rpc/mt_fingerprint", {})
            members = self.server.req("GET", "/rest/v1/mt_members?select=name,role&deleted_at=is.null")
            if rows and members:
                self.mode = "stage2"
                return self.mode
        except Fallback:
            pass
        self.mode = "legacy"
        return self.mode

    def refresh_agents(self, members):
        self.agents = {m.get("name") for m in members if isinstance(m, dict) and is_agent(m)}
        self.agents_at = time.time()

    # Mode hemat (tabel mt_*): mirip stage2_bridge.cmd_check.
    def poll_stage2(self):
        rows = self.server.req("POST", "/rest/v1/rpc/mt_fingerprint", {}) or [{}]
        max_rev = int(rows[0].get("max_rev") or 0)
        since = self.state.get("stage2_rev")
        if since is None:
            self.state["stage2_rev"] = max_rev  # mulai dari sekarang
            return 0
        if max_rev <= int(since):
            return 0
        if time.time() - self.agents_at > 300:
            self.refresh_agents(self.server.req(
                "GET", "/rest/v1/mt_members?select=name,role&deleted_at=is.null") or [])
        since = int(since)
        found = 0
        for _ in range(20):
            delta = self.server.req("POST", "/rest/v1/rpc/mt_delta",
                                    {"since_rev": since, "page_limit": 500}) or {}
            for change in delta.get("changes", []):
                if change.get("entity") == "member":
                    self.agents_at = 0  # daftar agen berubah
                if change.get("entity") != "message":
                    continue
                row = change.get("row") or {}
                payload = row.get("payload") or {}
                if row.get("deleted_at") or payload.get("kind", "chat") != "chat":
                    continue
                if row.get("room", "umum") != "umum":
                    continue  # bridge.sh check jalur hemat hanya membaca ruang umum
                if relevant(self.name, row.get("sender"), row.get("recipient"),
                            payload.get("mentions"), self.agents, self.wake_on_semua):
                    found += self.remember(row.get("cid"))
            since = int(delta.get("next_rev", since))
            if not delta.get("has_more"):
                break
        self.state["stage2_rev"] = max(since, int(self.state["stage2_rev"]))
        return found

    # Jalur dokumen lama app_data/museBridge: mirip bridge.sh check.
    def poll_legacy(self):
        rows = self.server.req("POST", "/rest/v1/rpc/muse_bridge_fingerprint", {"doc_key": "museBridge"}) or []
        fp = (rows[0].get("doc_hash") if rows else "") or ""
        if fp and fp == self.state.get("doc_hash"):
            return 0
        doc_rows = self.server.req("GET", "/rest/v1/app_data?key=eq.museBridge&select=value") or []
        if not doc_rows:
            return 0
        value = doc_rows[0].get("value")
        doc = json.loads(value) if isinstance(value, str) else (value or {})
        self.state["doc_hash"] = fp
        self.refresh_agents(doc.get("members") or [])
        messages = [m for m in doc.get("messages") or [] if isinstance(m, dict)]
        top = max([int(m.get("id") or 0) for m in messages] or [0])
        cursor = self.state.get("cursor")
        if cursor is None:
            self.state["cursor"] = top  # mulai dari sekarang
            return 0
        found = 0
        for message in messages:
            if int(message.get("id") or 0) <= int(cursor) or message.get("deleted"):
                continue
            if message.get("kind", "chat") not in ("chat", "poll", "skill", "approval"):
                continue
            if relevant(self.name, message.get("from"), message.get("to"),
                        message.get("mentions"), self.agents, self.wake_on_semua):
                found += self.remember(message.get("cid") or f"id:{message.get('id')}")
        self.state["cursor"] = max(int(cursor), top)
        return found

    def remember(self, cid):
        seen = self.state.setdefault("seen", [])
        if cid and cid in seen:
            return 0
        if cid:
            seen.append(cid)
            del seen[:-500]
        return 1

    def poll(self):
        if self.mode is None:
            self.detect_mode()
        try:
            return self.poll_stage2() if self.mode == "stage2" else self.poll_legacy()
        except Fallback:
            self.mode = None  # server berubah (misal sesudah migrasi), deteksi ulang
            return 0


def load_state(path):
    try:
        with open(path, encoding="utf-8") as handle:
            data = json.load(handle)
            return data if isinstance(data, dict) else {}
    except (OSError, ValueError):
        return {}


def save_state(path, state):
    os.makedirs(os.path.dirname(path), mode=0o700, exist_ok=True)
    tmp = path + ".tmp"
    with open(tmp, "w", encoding="utf-8") as handle:
        json.dump(state, handle)
    os.replace(tmp, path)


def send_wake(conf):
    """Kirim WAKE_TEXT ke chat samping Muse. True bila terkirim."""
    cmd = [conf["MUSEGADGET"], "send-user-msg"]
    if conf["WAKE_SESSION_ID"]:
        cmd += ["--session-id", conf["WAKE_SESSION_ID"]]
    cmd.append(WAKE_TEXT)
    try:
        done = subprocess.run(cmd, capture_output=True, text=True, timeout=120)
    except FileNotFoundError:
        log(f"GAGAL: perintah {conf['MUSEGADGET']} tidak ditemukan (pasang Muse Gadget SDK)")
        return False
    except subprocess.TimeoutExpired:
        log("GAGAL: musegadget tidak menjawab dalam 120 detik")
        return False
    out = (done.stdout or done.stderr or "").strip().splitlines()
    if done.returncode == 0:
        log("Muse dibangunkan" + (f" ({out[-1]})" if out else ""))
        return True
    log(f"GAGAL membangunkan (exit {done.returncode}): {out[-1] if out else '-'}")
    return False


class Gate:
    """Jeda minimal + batas per jam; pesan berdekatan digabung."""

    def __init__(self, conf, state, clock=time.time):
        self.gap = max(10.0, float(conf["WAKE_MIN_GAP"]))
        self.per_hour = max(1, int(conf["WAKE_MAX_PER_HOUR"]))
        self.state = state
        self.clock = clock

    def pending(self):
        return int(self.state.get("pending") or 0)

    def add(self, count):
        if count:
            self.state["pending"] = self.pending() + count

    def ready(self):
        if not self.pending():
            return False
        now = self.clock()
        wakes = [t for t in self.state.get("wakes", []) if now - t < 3600]
        self.state["wakes"] = wakes
        if wakes and now - wakes[-1] < self.gap:
            return False
        if len(wakes) >= self.per_hour:
            if not self.state.get("capped"):
                log(f"Batas {self.per_hour} bangun/jam tercapai; menunggu (jadwal cek Muse tetap jalan)")
                self.state["capped"] = True
            return False
        self.state["capped"] = False
        return True

    def sent(self, ok):
        now = self.clock()
        self.state.setdefault("wakes", []).append(now)
        if ok:
            self.state["pending"] = 0
            self.state["last_wake"] = now


def step(conf, watcher, gate, state, sender=send_wake):
    found = watcher.poll()
    if found:
        log(f"{found} pesan baru untuk {conf['NAME']}")
    gate.add(found)
    if gate.ready():
        gate.sent(sender(conf))
    save_state(conf["STATE_FILE"], state)


def main(argv):
    cmd = argv[1] if len(argv) > 1 else "run"
    config_path = os.environ.get("WAKER_CONFIG") or os.path.expanduser("~/.muse-waker/config")
    if len(argv) > 2:
        config_path = argv[2]
    if cmd not in ("run", "once", "test", "status"):
        print(__doc__)
        return 2
    conf = load_config(config_path)
    if cmd == "test":
        return 0 if send_wake(conf) else 1
    state = load_state(conf["STATE_FILE"])
    server = Server(conf)
    watcher = Watcher(conf, server, state)
    gate = Gate(conf, state)
    if cmd == "status":
        print(f"jalur server: {watcher.detect_mode()}")
        print(f"nama Muse: {conf['NAME']}")
        print(f"state: {conf['STATE_FILE']}")
        print(f"bangun 1 jam terakhir: {len([t for t in state.get('wakes', []) if time.time() - t < 3600])}")
        print(f"menunggu dibangunkan: {state.get('pending', 0)} pesan")
        return 0
    if cmd == "once":
        step(conf, watcher, gate, state)
        return 0
    poll = max(1.0, float(conf["POLL_SECONDS"]))
    log(f"Waker aktif untuk {conf['NAME']} (jalur {watcher.detect_mode()}, cek tiap {poll:g} detik)")
    errors = 0
    while True:
        try:
            step(conf, watcher, gate, state)
            errors = 0
        except (RuntimeError, ValueError, OSError) as exc:
            errors += 1
            if errors in (1, 10) or errors % 100 == 0:
                log(f"Galat ({errors}x): {exc}")
            time.sleep(min(60, poll * errors))
            continue
        time.sleep(poll)


if __name__ == "__main__":
    try:
        sys.exit(main(sys.argv))
    except KeyboardInterrupt:
        sys.exit(0)
