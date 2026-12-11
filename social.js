"use strict";

// Chat pribadi (DM), status kerja, pesan suara, galeri media, dan
// notifikasi HP (khusus aplikasi Android).

const DM_PREFIX = "dm:";
const STATUS_KINDS = {
  kerja: { label: "Kerja", icon: "🔨" },
  menunggu: { label: "Menunggu", icon: "⏳" },
  santai: { label: "Santai", icon: "☕" }
};
const STATUS_STALE_MS = 12 * 60 * 60 * 1000;
const MAX_VOICE_MS = 5 * 60 * 1000;
const NATIVE_NOTIFY_KEY = "musetalk-bridge-native-notify";
const DM_ICON = '<path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/>';
const MIC_ICON = '<path d="M12 2a3 3 0 0 0-3 3v7a3 3 0 0 0 6 0V5a3 3 0 0 0-3-3Z"/><path d="M19 10v2a7 7 0 0 1-14 0v-2"/><line x1="12" x2="12" y1="19" y2="22"/>';
const GALLERY_ICON = '<rect width="18" height="18" x="3" y="3" rx="2"/><circle cx="9" cy="9" r="2"/><path d="m21 15-3.09-3.09a2 2 0 0 0-2.82 0L6 21"/>';

// ------------------------------------------------------------ DM

function dmRoomId(a, b) {
  return DM_PREFIX + [String(a), String(b)].sort().join("|");
}

function dmMembers(roomId) {
  return String(roomId || "").startsWith(DM_PREFIX) ? String(roomId).slice(DM_PREFIX.length).split("|") : null;
}

function dmPeer(roomId) {
  const pair = dmMembers(roomId);
  if (!pair || !config || !pair.includes(config.name)) return null;
  return pair[0] === config.name ? pair[1] : pair[0];
}

function currentDmPeer() {
  return dmPeer(currentRoomId());
}

// DM orang lain tidak ditampilkan di web ini.
function messageVisibleToMe(message) {
  const pair = dmMembers(roomOfMessage(message));
  return !pair || Boolean(config && pair.includes(config.name));
}

function dmRoom(roomId) {
  const peer = dmPeer(roomId);
  return peer ? { id: roomId, name: peer, division: "Pesan pribadi", dm: true } : null;
}

function roomTitle(roomId) {
  const dm = dmRoom(roomId);
  if (dm) return `DM ${dm.name}`;
  const room = teamRooms(currentDoc).find((item) => item.id === roomId);
  return room ? room.name : currentRoomName;
}

function renderDmNav(doc) {
  const list = document.getElementById("dm-list");
  if (!list || !config) return;
  list.replaceChildren();
  const messages = doc.messages || [];
  const peers = (doc.members || []).filter((member) => member && member.name && member.name !== config.name);
  if (!peers.length) {
    list.append(el("p", "nav-empty", "Belum ada anggota lain."));
    return;
  }
  for (const member of peers) {
    const roomId = dmRoomId(config.name, member.name);
    const view = `room:${roomId}`;
    const row = el("button", `nav-row${currentView === view ? " active" : ""}`);
    row.type = "button";
    if (currentView === view) row.setAttribute("aria-current", "page");
    const lead = el("span", "nav-row-lead");
    lead.append(avatar(member.name, 18, "nav-avatar", true), el("span", "nav-row-label", member.name));
    const status = memberStatus(member);
    if (status) lead.append(el("span", "nav-row-sub", `${status.icon} ${status.text}`));
    row.append(lead);
    const inRoom = messages.filter((m) => m && roomOfMessage(m) === roomId);
    if (currentView === view) {
      const maxId = inRoom.reduce((max, m) => Math.max(max, Number(m.id) || 0), 0);
      localStorage.setItem(roomLastReadKey(roomId), String(maxId));
    } else {
      const lastRead = Number(localStorage.getItem(roomLastReadKey(roomId))) || 0;
      const unread = inRoom.filter((m) => m.from !== config.name && (Number(m.id) || 0) > lastRead).length;
      if (unread) row.append(el("span", "nav-badge", unread > 99 ? "99+" : unread));
    }
    row.addEventListener("click", () => setView(view));
    list.append(row);
  }
}

// ------------------------------------------------------- status kerja

function memberStatus(member) {
  if (!member || !member.status || !STATUS_KINDS[member.statusKind]) return null;
  const at = Date.parse(member.statusAt || "");
  const kind = STATUS_KINDS[member.statusKind];
  return {
    kind: member.statusKind,
    icon: kind.icon,
    label: kind.label,
    text: String(member.status).slice(0, 80),
    at,
    stale: Number.isFinite(at) && Date.now() - at > STATUS_STALE_MS
  };
}

function statusAgo(at) {
  if (!Number.isFinite(at)) return "";
  const minutes = Math.max(0, Math.floor((Date.now() - at) / 60000));
  if (minutes < 1) return "baru saja";
  if (minutes < 60) return `${minutes} mnt lalu`;
  if (minutes < 1440) return `${Math.floor(minutes / 60)} jam lalu`;
  return new Date(at).toLocaleDateString("id-ID", { day: "numeric", month: "short" });
}

function statusLine(member) {
  const status = memberStatus(member);
  if (!status) return null;
  const line = el("div", `member-status-line status-${status.kind}${status.stale ? " stale" : ""}`);
  line.title = `${status.label}: ${status.text}${status.at ? ` · ${statusAgo(status.at)}` : ""}`;
  line.append(el("span", "", `${status.icon} ${status.text}`));
  return line;
}

function saveOwnStatus(kind, text) {
  const now = new Date().toISOString();
  return teamWrite({
    apply(doc) {
      const me = doc.members.find((item) => item && item.name === config.name);
      if (!me) return;
      if (kind && text) Object.assign(me, { status: text.slice(0, 80), statusKind: kind, statusAt: now });
      else {
        delete me.status;
        delete me.statusKind;
        delete me.statusAt;
      }
    },
    verify(doc) {
      const me = doc.members.find((item) => item && item.name === config.name);
      return Boolean(me) && (kind && text ? me.statusAt === now : !me.status);
    }
  }, kind && text ? "Status disimpan." : "Status dihapus.");
}

function renderStatusCard(panel, doc) {
  const card = el("section", "panel-card");
  card.append(el("h3", "panel-h3", "Status kerja tim"));
  const rows = (doc.members || []).filter((member) => member && member.name);
  const withStatus = rows.filter((member) => memberStatus(member));
  if (!withStatus.length) {
    card.append(el("p", "login-hint", "Belum ada status. Muse memasang status dengan bridge.sh status kerja \"teks\"."));
  }
  for (const member of withStatus) {
    const status = memberStatus(member);
    const row = el("div", `status-row${status.stale ? " stale" : ""}`);
    const who = el("span", "rank-name");
    who.append(avatar(member.name, 22, "", true), el("span", "", member.name));
    row.append(who, el("span", `status-pill-kind status-${status.kind}`, `${status.icon} ${status.label}`),
      el("span", "status-text", status.text), el("span", "status-ago", statusAgo(status.at)));
    card.append(row);
  }
  panel.append(card);
}

// ------------------------------------------------------------ pesan suara

let voiceRecorder = null;
let voiceTimer = null;

function voiceMime() {
  if (typeof MediaRecorder === "undefined") return null;
  for (const type of ["audio/webm;codecs=opus", "audio/webm", "audio/mp4", "audio/ogg;codecs=opus"]) {
    if (MediaRecorder.isTypeSupported(type)) return type;
  }
  return "";
}

function formatDuration(ms) {
  const total = Math.max(0, Math.round(ms / 1000));
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, "0")}`;
}

function setRecordingUi(on, label) {
  const mic = document.getElementById("voice-btn");
  const input = document.getElementById("message");
  mic.classList.toggle("recording", on);
  mic.setAttribute("aria-pressed", String(on));
  mic.setAttribute("aria-label", on ? "Berhenti merekam" : "Rekam pesan suara");
  mic.title = on ? "Berhenti merekam" : "Rekam pesan suara";
  input.disabled = on;
  input.placeholder = on ? label : `Tulis pesan ke ${currentRoom().name}...`;
}

async function toggleVoice() {
  if (voiceRecorder) {
    voiceRecorder.stop();
    return;
  }
  const mime = voiceMime();
  if (mime === null || !navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
    setError("Perangkat ini belum mendukung rekam suara.");
    return;
  }
  let stream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({ audio: true });
  } catch (_) {
    setError("Izin mikrofon ditolak. Izinkan mikrofon untuk Muse Talk lalu coba lagi.");
    return;
  }
  const chunks = [];
  const recorder = new MediaRecorder(stream, mime ? { mimeType: mime } : undefined);
  const started = Date.now();
  voiceRecorder = recorder;
  recorder.ondataavailable = (event) => {
    if (event.data && event.data.size) chunks.push(event.data);
  };
  recorder.onstop = () => {
    clearInterval(voiceTimer);
    stream.getTracks().forEach((track) => track.stop());
    voiceRecorder = null;
    setRecordingUi(false);
    const duration = Date.now() - started;
    if (duration < 700 || !chunks.length) {
      setStatus("Rekaman terlalu pendek.");
      return;
    }
    const type = (recorder.mimeType || mime || "audio/webm").split(";")[0];
    const ext = type.includes("mp4") ? "m4a" : type.includes("ogg") ? "ogg" : "webm";
    const stamp = new Date().toTimeString().slice(0, 5).replace(":", "");
    const file = new File(chunks, `pesan-suara-${stamp}.${ext}`, { type });
    setPendingMedia(file);
    if (pendingMedia) pendingMedia.voice = { duration: Math.round(duration / 1000) };
    document.getElementById("attach-text").textContent = `Pesan suara · ${formatDuration(duration)}`;
  };
  recorder.start(1000);
  setRecordingUi(true, "Merekam 0:00 · ketuk mic untuk berhenti");
  voiceTimer = setInterval(() => {
    const elapsed = Date.now() - started;
    setRecordingUi(true, `Merekam ${formatDuration(elapsed)} · ketuk mic untuk berhenti`);
    if (elapsed >= MAX_VOICE_MS) recorder.stop();
  }, 500);
}

// ------------------------------------------------------------ galeri

let galleryRoom = "semua";
let galleryKind = "semua";

function galleryItems(doc) {
  return (doc.messages || [])
    .filter((m) => m && !m.deleted && m.media && validMediaPath(m.media.path) && messageVisibleToMe(m))
    .filter((m) => galleryRoom === "semua" || roomOfMessage(m) === galleryRoom)
    .filter((m) => galleryKind === "semua" || mediaKind(m.media.mime) === galleryKind)
    .sort((a, b) => (Number(b.id) || 0) - (Number(a.id) || 0));
}

function galleryRoomOptions(doc) {
  const options = [["semua", "Semua ruangan"], ...teamRooms(doc).map((room) => [room.id, room.name])];
  for (const member of doc.members || []) {
    if (member && member.name && config && member.name !== config.name) {
      options.push([dmRoomId(config.name, member.name), `DM ${member.name}`]);
    }
  }
  return options;
}

function lazyThumb(frame, image, media) {
  const show = (url) => {
    image.src = url;
    frame.classList.add("loaded");
  };
  if (mediaUrls.has(media.path)) {
    show(mediaUrls.get(media.path));
    return;
  }
  // Unduh foto hanya saat terlihat di layar (hemat kuota).
  const observer = new IntersectionObserver((entries) => {
    if (!entries.some((entry) => entry.isIntersecting)) return;
    observer.disconnect();
    loadMedia(media.path).then(show).catch(() => frame.classList.add("failed"));
  }, { rootMargin: "200px" });
  observer.observe(frame);
}

function renderGalleryPanel(panel, doc) {
  const filters = el("div", "gallery-filters");
  const roomSelect = el("select", "login-input gallery-select");
  roomSelect.setAttribute("aria-label", "Filter ruangan");
  for (const [value, text] of galleryRoomOptions(doc)) {
    const option = el("option", "", text);
    option.value = value;
    roomSelect.append(option);
  }
  if (![...roomSelect.options].some((option) => option.value === galleryRoom)) galleryRoom = "semua";
  roomSelect.value = galleryRoom;
  roomSelect.addEventListener("change", () => {
    galleryRoom = roomSelect.value;
    lastPanelSignature = "";
    renderPanel(currentDoc);
  });
  const kinds = el("div", "gallery-kinds");
  for (const [value, text] of [["semua", "Semua"], ["image", "Foto"], ["video", "Video"], ["audio", "Audio"], ["file", "File"]]) {
    const chip = button(text, `chip-btn${galleryKind === value ? " active" : ""}`, () => {
      galleryKind = value;
      lastPanelSignature = "";
      renderPanel(currentDoc);
    });
    chip.setAttribute("aria-pressed", String(galleryKind === value));
    kinds.append(chip);
  }
  filters.append(roomSelect, kinds);
  panel.append(filters);

  const items = galleryItems(doc);
  if (!items.length) {
    panel.append(el("p", "login-hint", "Belum ada media di pilihan ini."));
    return;
  }
  const images = items.filter((m) => mediaKind(m.media.mime) === "image");
  const others = items.filter((m) => mediaKind(m.media.mime) !== "image");
  if (images.length) {
    const grid = el("div", "gallery-grid");
    for (const message of images) {
      const frame = el("button", "gallery-thumb media-frame");
      frame.type = "button";
      frame.title = `${message.from} · ${roomTitle(roomOfMessage(message))} · ${formatTime(message.ts)}`;
      const image = el("img", "media-img");
      image.alt = message.media.name || "Foto";
      frame.append(image);
      lazyThumb(frame, image, message.media);
      frame.addEventListener("click", () => {
        if (frame.classList.contains("loaded")) openLightbox(image.src, message.media);
      });
      grid.append(frame);
    }
    panel.append(grid);
  }
  if (others.length) {
    const list = el("div", "gallery-list");
    for (const message of others) {
      const row = el("div", "gallery-row");
      const info = el("div", "skill-info");
      info.append(el("strong", "", message.media.voice ? `Pesan suara · ${formatDuration((message.media.duration || 0) * 1000)}` : message.media.name || "File"),
        el("span", "skill-meta", `${message.from} · ${roomTitle(roomOfMessage(message))} · ${formatBytes(message.media.size)}`));
      const open = button("Lihat di chat", "btn-secondary compact", () => {
        setView(`room:${roomOfMessage(message)}`);
        setTimeout(() => jumpToMessage(message), 50);
      });
      row.append(info, renderMediaBlock(message.media) || el("span"), open);
      list.append(row);
    }
    panel.append(list);
  }
}

// ------------------------------------------------- notifikasi HP (APK)

function nativeNotifyPrefs() {
  try {
    return { enabled: false, realtime: false, ...(JSON.parse(localStorage.getItem(NATIVE_NOTIFY_KEY) || "{}")) };
  } catch (_) {
    return { enabled: false, realtime: false };
  }
}

async function applyNativeNotify(prefs) {
  const tools = nativeTools();
  if (!tools || typeof tools.setNotify !== "function" || !config) return null;
  const result = await tools.setNotify({
    enabled: Boolean(prefs.enabled),
    realtime: Boolean(prefs.enabled && prefs.realtime),
    url: config.url,
    key: config.key,
    name: config.name
  });
  const enabled = result && typeof result.enabled === "boolean" ? result.enabled : Boolean(prefs.enabled);
  localStorage.setItem(NATIVE_NOTIFY_KEY, JSON.stringify({ enabled, realtime: enabled && Boolean(prefs.realtime) }));
  return result;
}

function updateNativeNotifyUi() {
  const realtimeItem = document.getElementById("menu-realtime");
  if (!realtimeItem) return;
  const native = Boolean(nativeTools());
  realtimeItem.hidden = !native;
  if (!native) return;
  const prefs = nativeNotifyPrefs();
  document.getElementById("notification-label").textContent = prefs.enabled ? "Matikan Notifikasi HP" : "Aktifkan Notifikasi HP";
  document.getElementById("menu-notifications").setAttribute("aria-pressed", String(prefs.enabled));
  realtimeItem.disabled = !prefs.enabled;
  realtimeItem.setAttribute("aria-pressed", String(prefs.enabled && prefs.realtime));
  document.getElementById("realtime-label").textContent = prefs.enabled && prefs.realtime
    ? "Mode Realtime: ON"
    : "Mode Realtime: OFF";
}

// Dipanggil dari toggleNotifications di app.js; true bila ditangani native.
async function toggleNativeNotifications() {
  if (!nativeTools()) return false;
  const prefs = nativeNotifyPrefs();
  try {
    const result = await applyNativeNotify({ ...prefs, enabled: !prefs.enabled });
    if (!prefs.enabled && result && result.permission === "denied") {
      setError("Izin notifikasi ditolak. Aktifkan di Pengaturan Android > Aplikasi > Muse Talk > Notifikasi.");
    } else {
      setStatus(prefs.enabled ? "Notifikasi HP dimatikan." : "Notifikasi HP aktif: cek pesan tiap ±15 menit.");
    }
  } catch (error) {
    setError(`Notifikasi HP gagal diatur: ${error.message || error}`);
  }
  updateNativeNotifyUi();
  return true;
}

async function toggleRealtime() {
  const prefs = nativeNotifyPrefs();
  if (!prefs.enabled) return;
  try {
    await applyNativeNotify({ ...prefs, realtime: !prefs.realtime });
    setStatus(prefs.realtime
      ? "Mode realtime dimatikan. Cek pesan tiap ±15 menit."
      : "Mode realtime aktif: cek tiap 1 menit. Pakai baterai lebih banyak.");
  } catch (error) {
    setError(`Mode realtime gagal diatur: ${error.message || error}`);
  }
  updateNativeNotifyUi();
}

// Sinkronkan konfigurasi server ke layanan native setiap aplikasi dibuka.
async function syncNativeNotify() {
  const tools = nativeTools();
  let prefs = nativeNotifyPrefs();
  // Realtime bisa dimatikan dari notifikasi Android; ikuti status native.
  if (prefs.enabled && tools && typeof tools.getNotify === "function") {
    try {
      const state = await tools.getNotify();
      if (state && state.enabled) prefs = { ...prefs, realtime: Boolean(state.realtime) };
    } catch (_) {
      // versi native lama
    }
  }
  if (prefs.enabled) await applyNativeNotify(prefs).catch(() => {});
  updateNativeNotifyUi();
}

function initSocial() {
  document.getElementById("voice-btn").addEventListener("click", toggleVoice);
  const realtimeItem = document.getElementById("menu-realtime");
  if (realtimeItem) realtimeItem.addEventListener("click", toggleRealtime);
  if (config) syncNativeNotify();
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden && config && nativeTools()) syncNativeNotify();
  });
}
