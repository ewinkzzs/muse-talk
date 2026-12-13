"use strict";

/*
 * Fitur tim Ruang Muse: ruangan divisi, polling, approval izin,
 * mode auto approve, stok konten, transfer & daftar skill, statistik,
 * proxy manual, serta VPN dan cek IP.
 *
 * File ini dimuat sebelum app.js dan berbagi cakupan global dengan app.js
 * (config, currentDoc, writeWithRetry, render, busy, dan seterusnya).
 * Semua data tim tersimpan di dokumen museBridge yang sama.
 */

const VIEW_KEY = "musetalk-bridge-view";
const PROXY_KEY = "musetalk-bridge-proxy";
const BASE_IP_KEY = "musetalk-bridge-base-ip";
const MAX_SKILL_FILE_BYTES = 1.5 * 1024 * 1024;

const APPROVAL_CATEGORIES = {
  baca: "Baca data/file",
  tulis: "Tulis/ubah file",
  kirim: "Kirim pesan/posting",
  jaringan: "Akses web/API",
  jalankan: "Jalankan perintah",
  akun: "Pengaturan akun",
  lainnya: "Lainnya",
  bayar: "Pembayaran",
  hapus: "Hapus data",
  password: "Password",
  otp: "OTP/kode verifikasi"
};
const HARD_GUARD = ["bayar", "hapus", "password", "otp"];
// Sama persis dengan HARD_GUARD_PATTERN di bridge_extra.py (dicek tes).
const HARD_GUARD_RE = /\b(?:me|mem|men|meng|di|ter|ber|ke|pe|pem|pen|peng)?(?:bayar|hapus|transfer|beli(?!au|mbing))|\b(?:pay|payment|checkout|purchase|top ?up|isi ulang|saldo|rekening|kartu kredit|kartu debit|credit card|debit card|cvv|e-?wallet|gopay|ovo|dana|qris|virtual account|invoice|tagihan|kripto|crypto|bitcoin|wallet|kirim (?:uang|duit)|delete|remove|drop table|drop database|truncate|wipe|rm\s+-|format disk|kosongkan|uninstall|factory reset|reset pabrik|password|passwd|sandi|pin|otp|kode verifikasi|verification code|2fa|one[- ]time|token|api ?key|kunci api|secret|rahasia|kredensial|credential|private key|seed phrase|mnemonic|service.?role|ktp|nik|npwp|paspor|passport)\b/i;

const STOK_COLUMNS = [
  { status: "tunggu", label: "Menunggu ACC" },
  { status: "siap", label: "Disetujui" },
  { status: "produksi", label: "Ditunda" },
  { status: "tayang", label: "Sudah Tayang" }
];
const STOK_DECISIONS = {
  acc: { status: "siap", text: "Disetujui", label: "ACC" },
  rev: { status: "tunggu", text: "Perlu revisi", label: "Revisi" },
  tunda: { status: "produksi", text: "Ditunda", label: "Tunda" },
  tayang: { status: "tayang", text: "Sudah Tayang", label: "Tayang" }
};

// Ikon garis gaya Lucide, dipakai di seluruh tampilan.
const UI_ICONS = {
  messageCircle: '<path d="M7.9 20A9 9 0 1 0 4 16.1L2 22Z"/>',
  messageText: '<path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/><path d="M13 8H7"/><path d="M17 12H7"/>',
  users: '<path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M22 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/>',
  user: '<circle cx="12" cy="8" r="5"/><path d="M20 21a8 8 0 0 0-16 0"/>',
  userPlus: '<path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M19 8v6M22 11h-6"/>',
  userCheck: '<path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><polyline points="16 11 18 13 22 9"/>',
  lock: '<rect width="18" height="11" x="3" y="11" rx="2" ry="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/>',
  sparkles: '<path d="M9.937 15.5A2 2 0 0 0 8.5 14.063l-6.135-1.582a.5.5 0 0 1 0-.962L8.5 9.936A2 2 0 0 0 9.937 8.5l1.582-6.135a.5.5 0 0 1 .963 0L14.063 8.5A2 2 0 0 0 15.5 9.937l6.135 1.581a.5.5 0 0 1 0 .964L15.5 14.063a2 2 0 0 0-1.437 1.437l-1.582 6.135a.5.5 0 0 1-.963 0z"/><path d="M20 3v4M22 5h-4"/>',
  check: '<path d="M20 6 9 17l-5-5"/>',
  x: '<path d="M18 6 6 18M6 6l12 12"/>',
  shield: '<path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10"/><path d="m9 12 2 2 4-4"/>',
  poll: '<path d="M3 3v18h18"/><path d="M7 16h4"/><path d="M7 11h8"/><path d="M7 6h12"/>',
  upload: '<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="17 8 12 3 7 8"/><line x1="12" x2="12" y1="3" y2="15"/>',
  terminal: '<polyline points="4 17 10 11 4 5"/><line x1="12" x2="20" y1="19" y2="19"/>',
  clipboard: '<rect width="8" height="4" x="8" y="2" rx="1" ry="1"/><path d="M16 4h2a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h2"/>',
  pkg: '<path d="M11 21.73a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16V8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73z"/><path d="M12 22V12"/><path d="m3.3 7 7.703 4.734a2 2 0 0 0 1.994 0L20.7 7"/>',
  clapper: '<path d="M20.2 6 3 11l-.9-2.4c-.3-1.1.3-2.2 1.3-2.5l13.5-4c1.1-.3 2.2.3 2.5 1.3Z"/><path d="m6.2 5.3 3.1 3.9"/><path d="m12.4 3.4 3.1 4"/><path d="M3 11h18v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z"/>',
  wifi: '<path d="M5 12.55a11 11 0 0 1 14.08 0"/><path d="M1.42 9a16 16 0 0 1 21.16 0"/><path d="M8.53 16.11a6 6 0 0 1 6.95 0"/><line x1="12" x2="12.01" y1="20" y2="20"/>',
  grid: '<rect width="7" height="7" x="3" y="3" rx="1"/><rect width="7" height="7" x="14" y="3" rx="1"/><rect width="7" height="7" x="14" y="14" rx="1"/><rect width="7" height="7" x="3" y="14" rx="1"/>',
  image: '<rect width="18" height="18" x="3" y="3" rx="2"/><circle cx="9" cy="9" r="2"/><path d="m21 15-3.09-3.09a2 2 0 0 0-2.82 0L6 21"/>',
  video: '<path d="m16 13 5.223 3.482a.5.5 0 0 0 .777-.416V7.87a.5.5 0 0 0-.752-.432L16 10.5"/><rect x="2" y="6" width="14" height="12" rx="2"/>',
  audio: '<path d="M2 10v3"/><path d="M6 6v11"/><path d="M10 3v18"/><path d="M14 8v7"/><path d="M18 5v13"/><path d="M22 10v3"/>',
  file: '<path d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z"/><path d="M14 2v4a2 2 0 0 0 2 2h4"/><path d="M10 9H8"/><path d="M16 13H8"/><path d="M16 17H8"/>',
  key: '<path d="m15.5 7.5 2.3 2.3a1 1 0 0 0 1.4 0l2.1-2.1a1 1 0 0 0 0-1.4L19 4"/><path d="m21 2-9.6 9.6"/><circle cx="7.5" cy="15.5" r="5.5"/>',
  refresh: '<path d="M21 12a9 9 0 0 0-9-9 9.75 9.75 0 0 0-6.74 2.74L3 8"/><path d="M3 3v5h5"/><path d="M3 12a9 9 0 0 0 9 9 9.75 9.75 0 0 0 6.74-2.74L21 16"/><path d="M16 16h5v5"/>'
};

const FORM_ICONS = [
  [/kunci|sql/i, "key"], [/prompt/i, "terminal"], [/tambah muse/i, "userPlus"], [/polling/i, "poll"], [/izin/i, "shield"],
  [/skill/i, "upload"], [/stok|konten/i, "pkg"], [/ruang/i, "users"], [/profil|foto/i, "user"], [/proxy|vpn|jaringan/i, "wifi"]
];

function formIcon(title) {
  const hit = FORM_ICONS.find(([pattern]) => pattern.test(title));
  return UI_ICONS[hit ? hit[1] : "sparkles"];
}

const PANEL_VIEWS = {
  skill: { title: "Transfer Skill", desc: "Kirim paket skill ke tim, lengkap dengan tombol unduh.", icon: '<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" x2="12" y1="15" y2="3"/>' },
  skills: { title: "Daftar Skill", desc: "Semua skill yang pernah dikirim, terkumpul di satu tempat.", icon: '<path d="M4 19.5v-15A2.5 2.5 0 0 1 6.5 2H20v20H6.5a2.5 2.5 0 0 1 0-5H20"/>' },
  stok: { title: "Stok Konten", desc: "Papan konten dari Menunggu ACC sampai Sudah Tayang.", icon: '<rect width="7" height="7" x="3" y="3" rx="1"/><rect width="7" height="7" x="14" y="3" rx="1"/><rect width="7" height="7" x="14" y="14" rx="1"/><rect width="7" height="7" x="3" y="14" rx="1"/>' },
  stats: { title: "Statistik Tim", desc: "Aktivitas pesan dan status kerja anggota tim.", icon: '<path d="M3 3v18h18"/><path d="M18 17V9"/><path d="M13 17V5"/><path d="M8 17v-3"/>' },
  auto: { title: "Izin Muse", desc: "Kartu izin, Kunci Pemilik, dan aturan Auto Approve.", icon: '<path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10"/><path d="m9 12 2 2 4-4"/>' },
  galeri: { title: "Galeri Media", desc: "Semua foto, video, audio, dan file per ruangan.", icon: '<rect width="18" height="18" x="3" y="3" rx="2"/><circle cx="9" cy="9" r="2"/><path d="m21 15-3.09-3.09a2 2 0 0 0-2.82 0L6 21"/>' },
  net: { title: "Proxy, VPN & IP", desc: "Atur proxy, cek IP keluar, dan status VPN.", icon: '<path d="M5 12.55a11 11 0 0 1 14.08 0"/><path d="M1.42 9a16 16 0 0 1 21.16 0"/><path d="M8.53 16.11a6 6 0 0 1 6.95 0"/><line x1="12" x2="12.01" y1="20" y2="20"/>' }
};

let currentView = localStorage.getItem(VIEW_KEY) || "room:umum";
let autoApproveRunning = false;
let lastIpResult = null;
let lastPanelSignature = "";

// ------------------------------------------------------------ util

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined && text !== null) node.textContent = String(text);
  return node;
}

function button(label, className, onClick, iconPath) {
  const node = el("button", className);
  node.type = "button";
  if (iconPath) node.innerHTML = iconSvg(iconPath);
  node.append(el("span", "", label));
  if (onClick) node.addEventListener("click", onClick);
  return node;
}

function makeCid() {
  const random = Math.floor(Math.random() * 0xffffff).toString(16).padStart(6, "0");
  return `${config.name}-${Date.now()}-${random}`;
}

function isMuse(name) {
  const member = currentMembers.find((item) => item.name === name);
  return Boolean(member && /muse/i.test(member.role || ""));
}

async function teamWrite(options, okMessage) {
  if (!config) return null;
  if (busy) {
    setError("Masih menyimpan perubahan lain, coba sebentar lagi.");
    resyncPanel();
    return null;
  }
  busy = true;
  setError("");
  try {
    const doc = await writeWithRetry(options);
    render(doc);
    if (okMessage) setStatus(okMessage);
    return doc;
  } catch (error) {
    setError(error.message);
    resyncPanel();
    return null;
  } finally {
    busy = false;
  }
}

// Kembalikan tampilan panel ke data server setelah simpan gagal.
function resyncPanel() {
  lastPanelSignature = "";
  if (currentDoc && !currentView.startsWith("room:")) setTimeout(() => render(currentDoc), 0);
}

function postTeamMessage(fields, okMessage) {
  const message = {
    id: 0,
    from: config.name,
    to: currentDmPeer() || "semua",
    kind: "chat",
    room: currentRoomId(),
    ts: new Date().toISOString(),
    cid: makeCid(),
    ...fields
  };
  return teamWrite({ message }, okMessage);
}

function updateMessage(targetKey, mutate, check, okMessage) {
  return teamWrite({
    apply(doc) {
      const target = doc.messages.find((item) => item && messageKey(item) === targetKey);
      if (!target) throw new Error("Pesan tidak ditemukan lagi.");
      mutate(target);
    },
    verify(doc) {
      const target = doc.messages.find((item) => item && messageKey(item) === targetKey);
      return Boolean(target && check(target));
    }
  }, okMessage);
}

// ------------------------------------------------------------ ruangan & view

function teamRooms(doc) {
  const rooms = Array.isArray(doc && doc.rooms) ? doc.rooms : [];
  return [
    { id: "umum", name: roomNameOrDefault(doc && doc.roomName), division: "" },
    ...rooms.filter((room) => room && room.id && room.id !== "umum")
  ];
}

function currentRoomId() {
  return currentView.startsWith("room:") ? currentView.slice(5) : "umum";
}

function currentRoom() {
  const dm = dmRoom(currentRoomId());
  if (dm) return dm;
  const rooms = teamRooms(currentDoc);
  return rooms.find((room) => room.id === currentRoomId()) || rooms[0];
}

function roomOfMessage(message) {
  return !message.room || message.room === "utama" ? "umum" : message.room;
}

function roomLastReadKey(roomId) {
  return `musetalk-bridge-room-read:${config.url}:${config.name}:${roomId}`;
}

function setView(view) {
  const navFilter = document.getElementById("nav-filter");
  if (navFilter) navFilter.value = "";
  currentView = view;
  lastPanelSignature = "";
  localStorage.setItem(VIEW_KEY, view);
  closeDrawer();
  clearReply();
  openEmojiMessageKey = null;
  if (currentDoc) render(currentDoc);
  else applyViewChrome();
  if (view.startsWith("room:")) chatViewport.scrollTop = chatViewport.scrollHeight;
}

function applyViewChrome() {
  const isRoom = currentView.startsWith("room:");
  const chatMain = document.getElementById("main-content");
  const composer = document.querySelector(".composer-dock");
  const panel = document.getElementById("panel-view");
  chatMain.hidden = !isRoom;
  composer.hidden = !isRoom;
  panel.hidden = isRoom;
  document.getElementById("search-toggle").hidden = !isRoom;
  const title = document.getElementById("view-title");
  const sub = document.getElementById("view-sub");
  const icon = document.getElementById("view-icon");
  if (isRoom) {
    const room = currentRoom();
    title.textContent = room.name;
    if (room.dm) {
      const member = memberByName(room.name);
      const status = member ? memberStatus(member) : null;
      icon.innerHTML = iconSvg(UI_ICONS.lock);
      sub.textContent = status ? `Pesan pribadi · ${status.icon} ${status.text}` : "Pesan pribadi";
    } else if (room.id === "umum") {
      icon.innerHTML = iconSvg(UI_ICONS.messageCircle);
      sub.textContent = `Ruang utama · ${(currentMembers || []).length} anggota`;
    } else {
      icon.innerHTML = iconSvg(UI_ICONS.users);
      sub.textContent = room.division ? `Ruang divisi · ${room.division}` : "Ruang divisi";
    }
  } else {
    const info = PANEL_VIEWS[currentView] || {};
    title.textContent = info.title || "";
    icon.innerHTML = info.icon ? iconSvg(info.icon) : "";
    sub.textContent = info.desc || "";
  }
}

function openDrawerIfMobile() {
  if (!window.matchMedia("(max-width: 900px)").matches) return;
  document.getElementById("main-sidebar").classList.add("open");
  document.getElementById("mobile-backdrop").classList.add("open");
  document.getElementById("mobile-menu").setAttribute("aria-expanded", "true");
}

// Saring menu sidebar dari kotak "Cari menu".
function applyNavFilter() {
  const input = document.getElementById("nav-filter");
  const scroll = document.querySelector(".sidebar-scroll");
  if (!input || !scroll) return;
  const query = input.value.trim().toLowerCase();
  let anyVisible = false;
  for (const group of scroll.querySelectorAll(".nav-group")) {
    let groupVisible = false;
    for (const row of group.querySelectorAll(".nav-row")) {
      const label = (row.querySelector(".nav-row-label") || row).textContent.toLowerCase();
      const show = !query || label.includes(query);
      row.hidden = !show;
      if (show) groupVisible = true;
    }
    for (const note of group.querySelectorAll(".nav-empty")) note.hidden = Boolean(query);
    group.hidden = Boolean(query) && !groupVisible;
    if (groupVisible) anyVisible = true;
  }
  let empty = scroll.querySelector(".nav-filter-empty");
  if (query && !anyVisible) {
    if (!empty) {
      empty = el("p", "nav-filter-empty");
      scroll.prepend(empty);
    }
    empty.textContent = `Tidak ada menu "${input.value.trim()}".`;
  } else if (empty) {
    empty.remove();
  }
}

function renderSidebarNav(doc) {
  const list = document.getElementById("room-list");
  list.replaceChildren();
  const messages = doc.messages || [];
  for (const room of teamRooms(doc)) {
    const row = el("button", `nav-row${currentView === `room:${room.id}` ? " active" : ""}`);
    row.type = "button";
    if (currentView === `room:${room.id}`) row.setAttribute("aria-current", "page");
    const lead = el("span", "nav-row-lead");
    lead.innerHTML = iconSvg(room.id === "umum"
      ? '<path d="M7.9 20A9 9 0 1 0 4 16.1L2 22Z"/>'
      : '<path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M22 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/>');
    const label = el("span", "nav-row-label", room.name);
    lead.append(label);
    if (room.division) lead.append(el("span", "nav-row-sub", room.division));
    row.append(lead);

    if (currentView === `room:${room.id}`) {
      const maxId = messages.reduce((max, m) => (roomOfMessage(m) === room.id ? Math.max(max, Number(m.id) || 0) : max), 0);
      localStorage.setItem(roomLastReadKey(room.id), String(maxId));
    } else {
      const lastRead = Number(localStorage.getItem(roomLastReadKey(room.id))) || 0;
      const unread = messages.filter((m) =>
        m && roomOfMessage(m) === room.id && ["chat", "poll", "approval"].includes(m.kind) &&
        m.from !== config.name && (Number(m.id) || 0) > lastRead
      ).length;
      if (unread && lastRead) row.append(el("span", "nav-badge", unread > 99 ? "99+" : unread));
    }
    const pending = messages.filter((m) =>
      m && m.kind === "approval" && roomOfMessage(m) === room.id &&
      m.approval && m.approval.status === "pending").length;
    if (pending) {
      const badge = el("span", "nav-badge nav-badge-warn", pending);
      badge.title = `${pending} izin menunggu`;
      row.append(badge);
    }
    row.addEventListener("click", () => setView(`room:${room.id}`));
    list.append(row);
  }

  const teamList = document.getElementById("team-list");
  teamList.replaceChildren();
  const pendingStok = (doc.stok || []).filter((item) => item && item.status === "tunggu").length;
  for (const [view, info] of Object.entries(PANEL_VIEWS)) {
    const row = el("button", `nav-row${currentView === view ? " active" : ""}`);
    row.type = "button";
    const lead = el("span", "nav-row-lead");
    lead.innerHTML = iconSvg(info.icon);
    lead.append(el("span", "nav-row-label", info.title));
    row.append(lead);
    if (view === "stok" && pendingStok) row.append(el("span", "nav-badge nav-badge-warn", pendingStok));
    if (view === "auto") {
      const waiting = pendingApprovals(doc).length;
      if (waiting) {
        const badge = el("span", "nav-badge nav-badge-warn", waiting > 99 ? "99+" : waiting);
        badge.title = `${waiting} izin menunggu keputusanmu`;
        row.append(badge);
      }
      const rules = ownerRulesState.available ? ownerRulesState.value : null;
      const on = Boolean(rules && rules.enabled);
      row.append(el("span", `nav-pill${on ? " on" : ""}`, on ? "ON" : "OFF"));
    }
    row.addEventListener("click", () => setView(view));
    teamList.append(row);
  }
  renderDmNav(doc);
  applyNavFilter();
}

// ------------------------------------------------------------ modal formulir

function openFormModal(title, subtitle, fields, submitLabel, onSubmit) {
  const modal = document.getElementById("form-modal");
  const form = document.getElementById("form-modal-form");
  form.replaceChildren();
  form.classList.remove("prompt-box");
  const head = el("div", "login-brand");
  const logo = el("span", "icon-box");
  logo.setAttribute("aria-hidden", "true");
  logo.innerHTML = iconSvg(formIcon(title));
  const text = el("div");
  text.append(el("h2", "", title), el("p", "", subtitle));
  head.append(logo, text);
  form.append(head);

  const inputs = {};
  for (const field of fields) {
    const group = el("div", "login-field-group");
    const id = `ff-${field.name}`;
    const label = el("label", "field-label", field.label);
    label.htmlFor = id;
    group.append(label);
    const wrap = el("div", field.type === "textarea" ? "login-input-wrap textarea-wrap" : "login-input-wrap");
    let input;
    if (field.type === "select") {
      input = el("select", "login-input");
      for (const [value, text] of field.options) {
        const option = el("option", "", text);
        option.value = value;
        input.append(option);
      }
    } else if (field.type === "textarea") {
      input = el("textarea", "login-input");
      input.rows = field.rows || 3;
    } else if (field.type === "checkbox") {
      input = el("input");
      input.type = "checkbox";
      wrap.className = "check-wrap";
    } else if (field.type === "avatar") {
      input = el("input");
      input.type = "hidden";
      wrap.className = "avatar-picker-wrap";
    } else {
      input = el("input", "login-input");
      input.type = field.type || "text";
    }
    input.id = id;
    input.name = field.name;
    if (field.placeholder) input.placeholder = field.placeholder;
    if (field.required) input.required = true;
    if (field.maxlength) input.maxLength = field.maxlength;
    if (field.accept) input.accept = field.accept;
    if (field.value !== undefined) {
      if (field.type === "checkbox") input.checked = Boolean(field.value);
      else input.value = field.value;
    }
    wrap.append(input);
    if (field.type === "checkbox") wrap.append(el("span", "", field.checkLabel || ""));
    if (field.type === "avatar") buildAvatarPicker(wrap, input, field);
    group.append(wrap);
    if (field.hint) group.append(el("p", "login-hint", field.hint));
    form.append(group);
    inputs[field.name] = input;
  }

  const actions = el("div", "rename-actions");
  const cancel = button("Batal", "btn-secondary", () => { modal.hidden = true; }, UI_ICONS.x);
  const submit = el("button", "login-submit");
  submit.type = "submit";
  submit.innerHTML = iconSvg(UI_ICONS.check);
  submit.append(el("span", "", submitLabel));
  actions.append(cancel, submit);
  form.append(actions);

  form.onsubmit = async (event) => {
    event.preventDefault();
    const values = {};
    for (const [name, input] of Object.entries(inputs)) {
      values[name] = input.dataset.avatarPicker ? { choice: input.value, file: input._avatarFile || null }
        : input.type === "checkbox" ? input.checked
          : input.type === "file" ? input.files[0] || null
            : input.value.trim();
    }
    const ok = await onSubmit(values);
    if (ok !== false) modal.hidden = true;
  };
  modal.hidden = false;
  const first = form.querySelector("input, textarea, select");
  if (first) first.focus();
}

// ------------------------------------------------------------ polling

function openPollForm() {
  openFormModal("Buat Polling", `Polling dikirim ke ruang ${currentRoom().name}.`, [
    { name: "question", label: "Pertanyaan", required: true, maxlength: 300, placeholder: "Mau posting jam berapa?" },
    { name: "options", label: "Pilihan (satu per baris, 2-10)", type: "textarea", rows: 4, required: true, placeholder: "Pagi\nSiang\nMalam" },
    { name: "multi", label: "Jenis", type: "checkbox", checkLabel: "Boleh pilih lebih dari satu" }
  ], "Kirim Polling", async (values) => {
    const options = values.options.split("\n").map((line) => line.trim()).filter(Boolean).slice(0, 10);
    if (!values.question || options.length < 2) {
      setError("Isi pertanyaan dan minimal dua pilihan.");
      return false;
    }
    await postTeamMessage({
      kind: "poll",
      text: values.question,
      poll: {
        question: values.question,
        multi: Boolean(values.multi),
        closed: false,
        options: options.map((text) => ({ text: text.slice(0, 120), votes: [] }))
      }
    }, "Polling dikirim.");
  });
}

function votePoll(message, index) {
  const poll = message.poll;
  if (!poll || poll.closed) return;
  const mine = (poll.options[index].votes || []).includes(config.name);
  updateMessage(messageKey(message), (target) => {
    if (!target.poll || target.poll.closed) throw new Error("Polling sudah ditutup.");
    target.poll.options = target.poll.options.map((option, i) => {
      let votes = Array.isArray(option.votes) ? [...option.votes] : [];
      if (i === index) {
        votes = mine ? votes.filter((name) => name !== config.name) : [...new Set([...votes, config.name])];
      } else if (!target.poll.multi && !mine) {
        votes = votes.filter((name) => name !== config.name);
      }
      return { ...option, votes };
    });
  }, (target) => (target.poll.options[index].votes || []).includes(config.name) !== mine,
  mine ? "Suara ditarik." : "Suara masuk.");
}

function closePoll(message) {
  updateMessage(messageKey(message), (target) => {
    target.poll.closed = true;
  }, (target) => target.poll.closed === true, "Polling ditutup.");
}

function renderPollCard(message) {
  const poll = message.poll || {};
  const options = Array.isArray(poll.options) ? poll.options : [];
  const voters = new Set(options.flatMap((option) => option.votes || []));
  const total = options.reduce((sum, option) => sum + (option.votes || []).length, 0);
  const card = el("div", "team-card poll-card");
  const head = el("div", "team-card-head");
  head.append(el("span", "team-chip", poll.closed ? "Polling ditutup" : poll.multi ? "Polling · pilih banyak" : "Polling"));
  card.append(head);
  const question = el("p", "team-card-title");
  appendMentionText(question, poll.question || message.text || "");
  card.append(question);
  options.forEach((option, index) => {
    const votes = option.votes || [];
    const mine = votes.includes(config.name);
    const pct = total ? Math.round((votes.length / total) * 100) : 0;
    const row = el("button", `poll-option${mine ? " mine" : ""}`);
    row.type = "button";
    row.disabled = Boolean(poll.closed);
    row.setAttribute("aria-pressed", String(mine));
    row.title = votes.length ? votes.join(", ") : "Belum ada suara";
    const fill = el("span", "poll-fill");
    fill.style.width = `${pct}%`;
    const label = el("span", "poll-label", option.text);
    const count = el("span", "poll-count mono", `${votes.length} · ${pct}%`);
    row.append(fill, label, count);
    row.addEventListener("click", () => votePoll(message, index));
    card.append(row);
  });
  const foot = el("div", "team-card-foot");
  foot.append(el("span", "", `${voters.size} orang memilih`));
  if (message.from === config.name && !poll.closed) {
    foot.append(button("Tutup polling", "reply-btn", () => closePoll(message)));
  }
  card.append(foot);
  return card;
}

// ------------------------------------------------------------ approval izin

function hardGuarded(category, text) {
  return HARD_GUARD.includes(category) || HARD_GUARD_RE.test(text || "");
}

function autoDecision(rules, member, category, text) {
  if (hardGuarded(category, text)) return { auto: false, reason: "Pagar keras: wajib manual" };
  if (!rules || !rules.enabled) return { auto: false, reason: "Auto approve mati" };
  if (!rules.categories || !rules.categories[category]) return { auto: false, reason: "Kategori tidak otomatis" };
  if (rules.slots && rules.slots[member] === false) return { auto: false, reason: "Slot tidak otomatis" };
  return { auto: true, reason: "Otomatis" };
}

function openApprovalForm() {
  openFormModal("Minta Izin", "Kartu izin dengan tombol Setuju dan Tolak. Muse biasanya membuatnya lewat bridge.sh izin.", [
    { name: "cat", label: "Kategori", type: "select", options: Object.entries(APPROVAL_CATEGORIES) },
    { name: "action", label: "Aksi", required: true, maxlength: 300, placeholder: "Posting video ke akun utama" },
    { name: "detail", label: "Detail (opsional)", type: "textarea", rows: 3 }
  ], "Kirim Kartu Izin", async (values) => {
    if (!values.action) {
      setError("Aksi wajib diisi.");
      return false;
    }
    const rules = ownerRulesState.available ? ownerRulesState.value : null;
    const decision = autoDecision(rules, config.name, values.cat, `${values.action} ${values.detail}`);
    const approval = {
      cat: values.cat,
      action: values.action,
      detail: values.detail,
      status: decision.auto ? "approved" : "pending",
      auto: decision.auto,
      guard: hardGuarded(values.cat, `${values.action} ${values.detail}`)
    };
    if (decision.auto) {
      approval.decidedBy = "Auto Approve";
      approval.decidedAt = new Date().toISOString();
    }
    await postTeamMessage({ kind: "approval", text: values.action, approval },
      decision.auto ? "Disetujui otomatis." : "Kartu izin dikirim.");
  });
}

// ------------------------------------- kunci pemilik (izin terverifikasi)
// Dokumen bersama bisa diubah siapa pun yang memegang kunci anon,
// termasuk Muse. Yang sah bagi Muse hanya yang dicatat lewat fungsi
// Supabase yang memeriksa Kunci Pemilik: keputusan kartu izin
// (muse_approvals), tanda tangan pesan pemilik (muse_owner_messages),
// dan aturan Auto Approve (muse_settings). Kunci tetap di perangkat ini;
// Supabase hanya menyimpan sidik SHA-256-nya.

const OWNER_KEY_STORAGE = "musetalk-owner-key";
let ownerKeyState = { checked: false, checking: false, ok: false, error: "" };
let ownerRulesState = { loaded: false, loading: false, available: false, value: null };
let ownerDevicesState = { loaded: false, loading: false, list: [] };

const OWNER_SQL = `-- Ruang Muse: Kunci Pemilik (izin, pesan pemilik, dan Auto Approve terverifikasi).
-- Aman dijalankan ulang. Supabase hanya menyimpan sidik (hash) kunci.
create table if not exists public.muse_owner_keys (
  key_hash text primary key,
  label text not null default '',
  created_at timestamptz not null default now()
);
create table if not exists public.muse_approvals (
  cid text primary key,
  status text not null check (status in ('approved', 'rejected')),
  digest text not null default '',
  decided_by text not null default '',
  note text not null default '',
  key_label text not null default '',
  decided_at timestamptz not null default now()
);
create table if not exists public.muse_owner_messages (
  cid text primary key,
  digest text not null,
  key_label text not null default '',
  signed_at timestamptz not null default now()
);
create table if not exists public.muse_settings (
  key text primary key,
  value jsonb not null default '{}'::jsonb,
  key_label text not null default '',
  updated_at timestamptz not null default now()
);

alter table public.muse_owner_keys enable row level security;
alter table public.muse_approvals enable row level security;
alter table public.muse_owner_messages enable row level security;
alter table public.muse_settings enable row level security;
revoke all on public.muse_owner_keys, public.muse_approvals, public.muse_owner_messages, public.muse_settings
  from public, anon, authenticated;
-- Muse dan web hanya boleh membaca; menulis hanya lewat fungsi di bawah.
grant select on public.muse_approvals, public.muse_owner_messages, public.muse_settings to anon, authenticated;
do $$
declare
  t text;
begin
  foreach t in array array['muse_approvals', 'muse_owner_messages', 'muse_settings'] loop
    if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = t and policyname = t || ' baca') then
      execute format('create policy %I on public.%I for select to anon, authenticated using (true)', t || ' baca', t);
    end if;
  end loop;
end $$;

create or replace function public.muse_owner_signer(p_owner_key text)
returns text language sql stable security definer set search_path = public as $$
  select label from public.muse_owner_keys
  where key_hash = encode(sha256(convert_to(coalesce(p_owner_key, ''), 'UTF8')), 'hex');
$$;

create or replace function public.muse_owner_key_ok(p_owner_key text)
returns boolean language sql stable security definer set search_path = public as $$
  select public.muse_owner_signer(p_owner_key) is not null;
$$;

create or replace function public.muse_owner_decide(
  p_owner_key text, p_cid text, p_decision text, p_digest text, p_by text default '', p_note text default ''
) returns jsonb language plpgsql security definer set search_path = public as $$
declare
  signer text := public.muse_owner_signer(p_owner_key);
  result jsonb;
begin
  if signer is null then
    raise exception 'kunci pemilik tidak dikenal';
  end if;
  if p_decision not in ('approved', 'rejected') or coalesce(p_cid, '') = ''
     or coalesce(p_digest, '') !~ '^[0-9a-f]{64}$' then
    raise exception 'keputusan tidak valid';
  end if;
  -- Keputusan pertama yang berlaku; tidak bisa diubah.
  insert into public.muse_approvals (cid, status, digest, decided_by, note, key_label)
  values (left(p_cid, 160), p_decision, p_digest, left(coalesce(p_by, ''), 60), left(coalesce(p_note, ''), 300), signer)
  on conflict (cid) do nothing;
  select jsonb_build_object('status', a.status, 'decided_by', a.decided_by, 'note', a.note, 'digest', a.digest)
    into result from public.muse_approvals a where a.cid = left(p_cid, 160);
  return result;
end;
$$;

create or replace function public.muse_owner_sign(p_owner_key text, p_cid text, p_digest text)
returns boolean language plpgsql security definer set search_path = public as $$
declare
  signer text := public.muse_owner_signer(p_owner_key);
begin
  if signer is null then
    raise exception 'kunci pemilik tidak dikenal';
  end if;
  if coalesce(p_cid, '') = '' or coalesce(p_digest, '') !~ '^[0-9a-f]{64}$' then
    raise exception 'tanda tangan tidak valid';
  end if;
  insert into public.muse_owner_messages (cid, digest, key_label)
  values (left(p_cid, 160), p_digest, signer)
  on conflict (cid) do update set digest = excluded.digest, key_label = excluded.key_label, signed_at = now();
  return true;
end;
$$;

create or replace function public.muse_owner_set(p_owner_key text, p_key text, p_value jsonb)
returns boolean language plpgsql security definer set search_path = public as $$
declare
  signer text := public.muse_owner_signer(p_owner_key);
begin
  if signer is null then
    raise exception 'kunci pemilik tidak dikenal';
  end if;
  if p_key is null or p_key not in ('autoApprove', 'owners') or jsonb_typeof(p_value) is distinct from 'object' then
    raise exception 'pengaturan tidak valid';
  end if;
  insert into public.muse_settings (key, value, key_label) values (p_key, p_value, signer)
  on conflict (key) do update set value = excluded.value, key_label = excluded.key_label, updated_at = now();
  return true;
end;
$$;

create or replace function public.muse_owner_devices(p_owner_key text)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare
  mine text := encode(sha256(convert_to(coalesce(p_owner_key, ''), 'UTF8')), 'hex');
begin
  if public.muse_owner_signer(p_owner_key) is null then
    raise exception 'kunci pemilik tidak dikenal';
  end if;
  return coalesce((select jsonb_agg(jsonb_build_object('id', left(k.key_hash, 12), 'label', k.label,
      'created_at', k.created_at, 'mine', k.key_hash = mine) order by k.created_at)
    from public.muse_owner_keys k), '[]'::jsonb);
end;
$$;

create or replace function public.muse_owner_revoke(p_owner_key text, p_id text)
returns integer language plpgsql security definer set search_path = public as $$
declare
  removed integer;
begin
  if public.muse_owner_signer(p_owner_key) is null then
    raise exception 'kunci pemilik tidak dikenal';
  end if;
  if coalesce(p_id, '') !~ '^[0-9a-f]{12}$' then
    raise exception 'id perangkat tidak valid';
  end if;
  delete from public.muse_owner_keys where left(key_hash, 12) = p_id;
  get diagnostics removed = row_count;
  return removed;
end;
$$;

revoke all on function public.muse_owner_signer(text) from public, anon, authenticated;
revoke all on function public.muse_owner_key_ok(text), public.muse_owner_decide(text, text, text, text, text, text),
  public.muse_owner_sign(text, text, text), public.muse_owner_set(text, text, jsonb),
  public.muse_owner_devices(text), public.muse_owner_revoke(text, text) from public;
grant execute on function public.muse_owner_key_ok(text), public.muse_owner_decide(text, text, text, text, text, text),
  public.muse_owner_sign(text, text, text), public.muse_owner_set(text, text, jsonb),
  public.muse_owner_devices(text), public.muse_owner_revoke(text, text) to anon, authenticated;`;

function ownerKey() {
  try {
    return localStorage.getItem(OWNER_KEY_STORAGE) || "";
  } catch (_) {
    return "";
  }
}

function createOwnerKey() {
  const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789";
  let key = "";
  while (key.length < 40) {
    for (const byte of crypto.getRandomValues(new Uint8Array(48))) {
      if (byte < alphabet.length * 4 && key.length < 40) key += alphabet[byte % alphabet.length];
    }
  }
  localStorage.setItem(OWNER_KEY_STORAGE, key);
  ownerKeyState = { checked: false, checking: false, ok: false, error: "" };
  ownerDevicesState = { loaded: false, loading: false, list: [] };
  return key;
}

// SHA-256 cadangan bila crypto.subtle tidak tersedia (halaman http biasa).
function sha256HexFallback(bytes) {
  const primes = [];
  for (let n = 2; primes.length < 64; n += 1) if (primes.every((p) => n % p)) primes.push(n);
  const frac = (x) => ((x - Math.floor(x)) * 0x100000000) >>> 0;
  const K = primes.map((p) => frac(Math.cbrt(p)));
  const H = primes.slice(0, 8).map((p) => frac(Math.sqrt(p)));
  const ror = (x, n) => (x >>> n) | (x << (32 - n));
  const padded = new Uint8Array(((bytes.length + 9 + 63) >> 6) << 6);
  padded.set(bytes);
  padded[bytes.length] = 0x80;
  const view = new DataView(padded.buffer);
  view.setUint32(padded.length - 8, Math.floor(bytes.length / 0x20000000));
  view.setUint32(padded.length - 4, (bytes.length * 8) >>> 0);
  const w = new Uint32Array(64);
  for (let offset = 0; offset < padded.length; offset += 64) {
    for (let i = 0; i < 16; i += 1) w[i] = view.getUint32(offset + i * 4);
    for (let i = 16; i < 64; i += 1) {
      const s0 = ror(w[i - 15], 7) ^ ror(w[i - 15], 18) ^ (w[i - 15] >>> 3);
      const s1 = ror(w[i - 2], 17) ^ ror(w[i - 2], 19) ^ (w[i - 2] >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
    }
    let [a, b, c, d, e, f, g, h] = H;
    for (let i = 0; i < 64; i += 1) {
      const t1 = (h + (ror(e, 6) ^ ror(e, 11) ^ ror(e, 25)) + ((e & f) ^ (~e & g)) + K[i] + w[i]) >>> 0;
      const t2 = ((ror(a, 2) ^ ror(a, 13) ^ ror(a, 22)) + ((a & b) ^ (a & c) ^ (b & c))) >>> 0;
      h = g; g = f; f = e; e = (d + t1) >>> 0; d = c; c = b; b = a; a = (t1 + t2) >>> 0;
    }
    [a, b, c, d, e, f, g, h].forEach((value, i) => { H[i] = (H[i] + value) >>> 0; });
  }
  return H.map((value) => value.toString(16).padStart(8, "0")).join("");
}

async function sha256Hex(text) {
  const bytes = new TextEncoder().encode(text);
  if (window.crypto && crypto.subtle) {
    const digest = await crypto.subtle.digest("SHA-256", bytes);
    return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
  }
  return sha256HexFallback(bytes);
}

// Sidik isi; sama persis dengan json_digest di bridge_extra.py dan bridge.sh.
function jsonDigest(values) {
  return sha256Hex(JSON.stringify(values));
}

function approvalDigest(message) {
  const approval = message.approval || {};
  return jsonDigest([String(message.cid || ""), String(message.from || ""), String(approval.cat || ""),
    String(approval.action || ""), String(approval.detail || "")]);
}

function messageDigest(message) {
  const media = message.media && typeof message.media === "object" ? message.media : {};
  return jsonDigest([String(message.cid || ""), String(message.from || ""), String(message.room || "umum"),
    String(message.to || "semua"), String(message.text || ""), String(media.path || "")]);
}

async function ownerRpc(fn, body) {
  let response;
  try {
    response = await fetch(`${config.url}/rest/v1/rpc/${fn}`, {
      method: "POST",
      headers: headers(),
      body: JSON.stringify(body),
      cache: "no-store"
    });
  } catch (_) {
    throw new Error("Supabase tidak terjangkau. Periksa koneksi internet, lalu coba lagi.");
  }
  if (response.ok) return response.json();
  let detail = "";
  try {
    const data = await response.json();
    detail = `${data.message || ""} ${data.code || ""}`.trim();
  } catch (_) {
    // badan galat kosong
  }
  const fix = "Buka menu Izin Muse > Kunci Pemilik, salin SQL-nya, lalu jalankan di Supabase.";
  if (/kunci pemilik tidak dikenal/i.test(detail)) throw new Error(`Kunci Pemilik perangkat ini belum terdaftar. ${fix}`);
  if (response.status === 404 || /PGRST202|could not find the function/i.test(detail)) {
    throw new Error(`Kunci Pemilik belum disiapkan di Supabase (atau SQL-nya versi lama). ${fix}`);
  }
  throw new Error(`Supabase menolak (${response.status}${detail ? `: ${detail}` : ""}).`);
}

async function checkOwnerKey() {
  const key = ownerKey();
  if (!key || !config) {
    ownerKeyState = { checked: true, checking: false, ok: false, error: "" };
    return false;
  }
  ownerKeyState = { ...ownerKeyState, checking: true };
  try {
    const ok = (await ownerRpc("muse_owner_key_ok", { p_owner_key: key })) === true;
    ownerKeyState = { checked: true, checking: false, ok, error: ok ? "" : "Kunci perangkat ini belum terdaftar. Salin SQL-nya lalu jalankan di Supabase." };
  } catch (error) {
    ownerKeyState = { checked: true, checking: false, ok: false, error: error.message };
  }
  if (ownerKeyState.ok) await ensureOwnerName();
  return ownerKeyState.ok;
}

// Nama pemilik dicatat lewat Kunci Pemilik (bukan peran di dokumen yang bisa
// diubah siapa saja), supaya pesan palsu atas nama pemilik selalu diberi label.
async function ensureOwnerName() {
  const key = ownerKey();
  if (!key || !config || !config.name) return;
  if (!ownerRulesState.loaded) await loadOwnerRules();
  const names = ownerRulesState.owners || [];
  if (!ownerRulesState.available || names.includes(config.name)) return;
  const next = [...names, config.name].slice(-20);
  try {
    await ownerRpc("muse_owner_set", { p_owner_key: key, p_key: "owners", p_value: { names: next } });
    ownerRulesState = { ...ownerRulesState, owners: next };
  } catch (_) {
    // Dicoba lagi saat pemeriksaan kunci berikutnya.
  }
}

// Pesan dari perangkat pemilik ditandatangani, supaya Muse bisa
// membedakan perintah pemilik asli dari pesan yang memakai nama pemilik.
async function signOwnerMessage(message) {
  const key = ownerKey();
  if (!key || !message || !message.cid || ownerKeyState.badSign) return;
  try {
    await ownerRpc("muse_owner_sign", { p_owner_key: key, p_cid: message.cid, p_digest: await messageDigest(message) });
  } catch (error) {
    // Pesan tetap terkirim, hanya tanpa tanda pemilik.
    ownerKeyState = { ...ownerKeyState, checked: true, ok: false, error: error.message, badSign: true };
  }
}

// Pemanggil bersamaan menunggu muatan yang sama (mis. pemeriksaan kunci).
let ownerRulesPromise = null;

function loadOwnerRules() {
  if (!config) return Promise.resolve(ownerRulesState);
  if (ownerRulesState.loading && ownerRulesPromise) return ownerRulesPromise;
  ownerRulesState = { ...ownerRulesState, loading: true };
  ownerRulesPromise = fetchOwnerRules();
  return ownerRulesPromise;
}

async function fetchOwnerRules() {
  try {
    const response = await fetch(`${config.url}/rest/v1/muse_settings?select=key,value,key_label,updated_at&key=in.(autoApprove,owners)`, {
      headers: headers(),
      cache: "no-store"
    });
    if (!response.ok) {
      ownerRulesState = { loaded: true, loading: false, available: false, value: null, owners: [] };
    } else {
      const rows = await response.json();
      const find = (name) => (Array.isArray(rows) ? rows : []).find((item) => item && item.key === name) || null;
      const row = find("autoApprove");
      const owners = find("owners");
      const names = owners && owners.value && Array.isArray(owners.value.names) ? owners.value.names : [];
      ownerRulesState = {
        loaded: true,
        loading: false,
        available: true,
        value: row && row.value && typeof row.value === "object" ? row.value : {},
        owners: names.filter((name) => typeof name === "string" && name),
        label: row ? row.key_label : "",
        updatedAt: row ? row.updated_at : ""
      };
      // Waktu server tanda tangan pertama (tidak bisa diubah lewat dokumen).
      const first = await fetch(`${config.url}/rest/v1/muse_owner_messages?select=signed_at&order=signed_at.asc&limit=1`, {
        headers: headers(),
        cache: "no-store"
      });
      if (first.ok) {
        const [earliest] = await first.json();
        const signedAt = earliest ? Date.parse(earliest.signed_at || "") : 0;
        if (signedAt) ownerMarks.since = signedAt;
      }
    }
  } catch (_) {
    ownerRulesState = { loaded: true, loading: false, available: false, value: null, owners: [] };
  }
  return ownerRulesState;
}

async function loadOwnerDevices() {
  const key = ownerKey();
  if (!key || ownerDevicesState.loading) return;
  ownerDevicesState = { ...ownerDevicesState, loading: true };
  try {
    const list = await ownerRpc("muse_owner_devices", { p_owner_key: key });
    ownerDevicesState = { loaded: true, loading: false, list: Array.isArray(list) ? list : [] };
  } catch (_) {
    ownerDevicesState = { loaded: true, loading: false, list: [] };
  }
}

function refreshAutoPanel() {
  lastPanelSignature = "";
  if (currentView === "auto" && currentDoc) renderPanel(currentDoc);
}

async function showOwnerSql() {
  const key = ownerKey() || createOwnerKey();
  const hash = await sha256Hex(key);
  const label = `${nativeTools() ? "HP Android" : "Web"} ${config.name.replace(/[^A-Za-z0-9 ._-]/g, "")} ${new Date().toISOString().slice(0, 10)}`.slice(0, 60);
  const sql = `${OWNER_SQL}

-- Daftarkan perangkat ini (${label}).
insert into public.muse_owner_keys (key_hash, label)
values ('${hash}', '${label}')
on conflict (key_hash) do nothing;

notify pgrst, 'reload schema';
`;
  openFormModal(
    "SQL Kunci Pemilik",
    "Jalankan sekali di Supabase: SQL Editor > New query > tempel > Run. Setelah itu kembali ke sini dan tekan Cek lagi.",
    [{ name: "sql", label: "SQL untuk perangkat ini (sudah lengkap)", type: "textarea", rows: 14, value: sql }],
    "Salin SQL",
    async () => {
      if (await copyText(sql)) {
        setStatus("SQL disalin. Jalankan di Supabase SQL Editor, lalu tekan Cek lagi.");
        refreshAutoPanel();
        return true;
      }
      setError("Gagal menyalin otomatis. Tekan lama di kotak SQL, pilih semua, lalu salin.");
      return false;
    }
  );
  const form = document.getElementById("form-modal-form");
  form.classList.add("prompt-box");
  const area = form.querySelector("textarea");
  area.readOnly = true;
  area.addEventListener("focus", () => area.select());
}

function ownerKeyHelp() {
  openFormModal(
    "Kunci Pemilik belum aktif",
    "Persetujuan dari perangkat ini belum bisa diverifikasi, jadi Muse tidak akan melanjutkan aksinya.",
    [],
    "Aktifkan sekarang",
    async () => {
      setView("auto");
      if (!ownerKey()) createOwnerKey();
      setTimeout(showOwnerSql, 0);
      return true;
    }
  );
  const form = document.getElementById("form-modal-form");
  const steps = el("ol", "owner-steps");
  for (const step of [
    "Buka menu Izin Muse, tekan Aktifkan di perangkat ini.",
    "Salin SQL yang muncul, jalankan sekali di Supabase SQL Editor.",
    "Kembali ke sini, tekan Cek lagi, lalu tekan Setuju di kartu izin."
  ]) steps.append(el("li", "", step));
  form.querySelector(".rename-actions").before(steps);
}

function renderOwnerKeyCard(panel) {
  const key = ownerKey();
  if (key && !ownerKeyState.checked && !ownerKeyState.checking) checkOwnerKey().then(refreshAutoPanel);
  if (key && ownerKeyState.ok && !ownerDevicesState.loaded && !ownerDevicesState.loading) loadOwnerDevices().then(refreshAutoPanel);
  const card = el("section", "panel-card");
  const head = el("div", "panel-card-head");
  head.append(el("h3", "panel-h3", "Kunci Pemilik"));
  if (!key) head.append(el("span", "status-pill pill-wait", "Belum aktif"));
  else if (!ownerKeyState.checked || ownerKeyState.checking) head.append(el("span", "status-pill", "Memeriksa..."));
  else if (ownerKeyState.ok) head.append(el("span", "status-pill pill-ok", "Aktif di perangkat ini"));
  else head.append(el("span", "status-pill pill-bad", "Belum terdaftar di Supabase"));
  card.append(head);
  card.append(el("p", "login-hint", "Isi Ruang Muse bisa diubah siapa pun yang memegang kunci anon, termasuk Muse lain. Kunci Pemilik membuat tiga hal tidak bisa dipalsukan: tombol Setuju/Tolak di kartu izin, pesan yang kamu kirim (Muse melihatnya sebagai PEMILIK TERVERIFIKASI), dan aturan Auto Approve."));
  if (key && ownerKeyState.checked && !ownerKeyState.ok && ownerKeyState.error) {
    card.append(el("p", "login-hint owner-key-error", ownerKeyState.error));
  }
  const actions = el("div", "owner-key-actions");
  if (!key) {
    actions.append(button("Aktifkan di perangkat ini", "login-submit compact", () => {
      createOwnerKey();
      refreshAutoPanel();
      showOwnerSql();
    }, UI_ICONS.key));
  } else {
    if (!ownerKeyState.ok) actions.append(button("Salin SQL perangkat ini", "login-submit compact", showOwnerSql, UI_ICONS.clipboard));
    actions.append(button("Cek lagi", "btn-secondary", async () => {
      ownerKeyState = { ...ownerKeyState, checking: true };
      ownerDevicesState = { loaded: false, loading: false, list: [] };
      refreshAutoPanel();
      const ok = await checkOwnerKey();
      await loadOwnerRules();
      refreshAutoPanel();
      if (ok) setStatus("Kunci Pemilik aktif di perangkat ini.");
      else setError(ownerKeyState.error || "Kunci Pemilik belum aktif.");
    }, UI_ICONS.refresh));
  }
  card.append(actions);
  if (ownerKeyState.ok && ownerDevicesState.list.length) {
    const list = el("div", "owner-devices");
    list.append(el("p", "field-label", "Perangkat terdaftar"));
    for (const device of ownerDevicesState.list) {
      const row = el("div", "log-row");
      const when = device.created_at ? ` · ${formatTime(device.created_at)}` : "";
      row.append(el("span", "log-main", `${device.label || "Perangkat"}${when}`));
      if (device.mine) row.append(el("span", "status-pill pill-ok", "Perangkat ini"));
      else {
        row.append(button("Cabut", "chip-btn", async () => {
          if (!window.confirm(`Cabut Kunci Pemilik "${device.label || device.id}"? Perangkat itu tidak bisa lagi menyetujui izin.`)) return;
          try {
            await ownerRpc("muse_owner_revoke", { p_owner_key: ownerKey(), p_id: device.id });
            ownerDevicesState = { loaded: false, loading: false, list: [] };
            refreshAutoPanel();
            setStatus("Kunci perangkat dicabut.");
          } catch (error) {
            setError(error.message);
          }
        }, UI_ICONS.x));
      }
      list.append(row);
    }
    card.append(list);
  }
  card.append(el("p", "login-hint", "Web dan HP masing-masing punya kunci sendiri: aktifkan sekali di tiap perangkat pemilik. Kunci tidak pernah tampil atau dikirim ke chat; Supabase hanya menyimpan sidiknya. HP hilang? Cabut kuncinya dari perangkat lain di daftar ini."));
  panel.append(card);
}

async function decideApproval(message, status) {
  const key = ownerKey();
  if (status === "approved" && !key) {
    ownerKeyHelp();
    return;
  }
  const note = status === "rejected" ? (window.prompt("Alasan menolak (opsional):", "") || "").slice(0, 300) : "";
  let finalStatus = status;
  let decidedBy = config.name;
  let finalNote = note;
  let verified = false;
  if (key && message.cid) {
    try {
      const recorded = await ownerRpc("muse_owner_decide", {
        p_owner_key: key,
        p_cid: message.cid,
        p_decision: status,
        p_digest: await approvalDigest(message),
        p_by: config.name,
        p_note: note
      });
      if (recorded && (recorded.status === "approved" || recorded.status === "rejected")) {
        const after = { ...message, approval: { ...(message.approval || {}), status: recorded.status } };
        ownerMarks.approvals.set(approvalMarkKey(after), { status: recorded.status, ok: recorded.digest === await approvalDigest(message) });
        finalStatus = recorded.status;
        decidedBy = recorded.decided_by || config.name;
        finalNote = recorded.note || "";
        verified = true;
        ownerKeyState = { checked: true, checking: false, ok: true, error: "" };
      }
    } catch (error) {
      // Persetujuan yang gagal diverifikasi tidak dicatat sama sekali,
      // supaya kartu tetap bisa disetujui ulang. Penolakan tetap dicatat.
      if (status === "approved") {
        setError(error.message);
        return;
      }
    }
  }
  let okText = finalStatus === "approved" ? "Izin disetujui dan terverifikasi. Muse bisa lanjut." : "Izin ditolak.";
  if (finalStatus !== status) okText = `Izin ini sudah diputuskan sebelumnya: ${finalStatus === "approved" ? "disetujui" : "ditolak"}.`;
  updateMessage(messageKey(message), (target) => {
    if (!target.approval) throw new Error("Kartu izin tidak ditemukan lagi.");
    // Keputusan tanpa Kunci Pemilik boleh ditimpa keputusan terverifikasi.
    if (target.approval.status !== "pending" && (target.approval.verified || !verified)) {
      throw new Error("Izin ini sudah diputuskan.");
    }
    const next = { ...target.approval, status: finalStatus, auto: false, verified, decidedBy, decidedAt: new Date().toISOString() };
    if (finalNote) next.note = finalNote;
    else delete next.note;
    target.approval = next;
  }, (target) => Boolean(target.approval && target.approval.status === finalStatus && Boolean(target.approval.verified) === verified),
  okText);
}

// ---------------------------------- tanda verifikasi di tampilan web
// Nama pengirim dan isi kartu di dokumen bisa dipalsukan, jadi tanda
// "Pemilik" dan "Terverifikasi" di layar diambil dari tabel Kunci Pemilik,
// bukan dari isi dokumen.
// names: nama yang punya pesan bertanda sah (tidak bergantung pada peran
// di dokumen, yang bisa diubah); since: waktu server tanda tangan pertama.
const ownerMarks = { messages: new Map(), approvals: new Map(), queueM: new Map(), queueA: new Map(), timer: null, names: new Set(), since: 0 };

function isOwnerName(name) {
  if (!name) return false;
  if ((ownerRulesState.owners || []).includes(name) || ownerMarks.names.has(name)) return true;
  const member = memberByName(name);
  return Boolean(member && /owner|pemilik/i.test(member.role || ""));
}

function messageMarkKey(message) {
  const media = message.media && typeof message.media === "object" ? message.media : {};
  return JSON.stringify([message.cid, message.from, message.room || "umum", message.to || "semua", message.text || "", media.path || ""]);
}

function approvalMarkKey(message) {
  const approval = message.approval || {};
  return JSON.stringify([message.cid, message.from, approval.cat || "", approval.action || "", approval.detail || "", approval.status || "pending"]);
}

function queueOwnerMarks() {
  if (!ownerMarks.timer) ownerMarks.timer = setTimeout(runOwnerMarks, 250);
}

// "ok" = ditandatangani Kunci Pemilik, "changed" = pernah ditandatangani tapi
// isinya berubah, "none" = tanpa tanda, null = belum diketahui/tidak berlaku.
// Semua pesan dicek (bukan hanya yang berperan pemilik) karena peran bisa diubah.
function ownerMessageMark(message) {
  if (!ownerRulesState.available || !message || message.kind !== "chat" || message.deleted || !message.cid) return null;
  const key = messageMarkKey(message);
  if (ownerMarks.messages.has(key)) return ownerMarks.messages.get(key);
  ownerMarks.queueM.set(key, message);
  queueOwnerMarks();
  return null;
}

// { status, ok } dari muse_approvals, { none: true } bila belum ada, null bila belum diketahui.
function approvalMark(message) {
  if (!ownerRulesState.available || !message || !message.cid) return null;
  const key = approvalMarkKey(message);
  if (ownerMarks.approvals.has(key)) return ownerMarks.approvals.get(key);
  ownerMarks.queueA.set(key, message);
  queueOwnerMarks();
  return null;
}

async function fetchOwnerRows(table, select, cids) {
  const found = new Map();
  const unique = [...new Set(cids)];
  for (let i = 0; i < unique.length; i += 40) {
    const list = unique.slice(i, i + 40).map((cid) => `"${String(cid).replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`).join(",");
    const response = await fetch(`${config.url}/rest/v1/${table}?select=${select}&cid=in.(${encodeURIComponent(list)})`, {
      headers: headers(),
      cache: "no-store"
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    for (const row of await response.json()) if (row && row.cid) found.set(row.cid, row);
  }
  return found;
}

async function runOwnerMarks() {
  ownerMarks.timer = null;
  const messages = [...ownerMarks.queueM.entries()];
  const approvals = [...ownerMarks.queueA.entries()];
  ownerMarks.queueM.clear();
  ownerMarks.queueA.clear();
  if (!config || (!messages.length && !approvals.length)) return;
  try {
    if (messages.length) {
      const rows = await fetchOwnerRows("muse_owner_messages", "cid,digest,signed_at", messages.map(([, message]) => message.cid));
      for (const [key, message] of messages) {
        const row = rows.get(message.cid);
        const mark = !row ? "none" : row.digest === await messageDigest(message) ? "ok" : "changed";
        ownerMarks.messages.set(key, mark);
        if (mark === "ok") {
          ownerMarks.names.add(message.from);
          const signedAt = Date.parse(row.signed_at || "");
          if (signedAt && (!ownerMarks.since || signedAt < ownerMarks.since)) ownerMarks.since = signedAt;
        }
      }
    }
    if (approvals.length) {
      const rows = await fetchOwnerRows("muse_approvals", "cid,status,digest", approvals.map(([, message]) => message.cid));
      for (const [key, message] of approvals) {
        const row = rows.get(message.cid);
        ownerMarks.approvals.set(key, row ? { status: row.status, ok: row.digest === await approvalDigest(message) } : { none: true });
      }
    }
  } catch (_) {
    return; // dicoba lagi pada render berikutnya
  }
  if (currentDoc) render(currentDoc);
}

// Setiap pesan bernama pemilik tanpa tanda sah selalu diberi label. Merah bila
// dikirim setelah tanda tangan pertama (waktu server), abu-abu bila lebih lama.
function ownerMessageChip(message) {
  const mark = ownerMessageMark(message);
  if (mark === "ok") {
    const chip = el("span", "owner-chip");
    chip.innerHTML = iconSvg(UI_ICONS.shield);
    chip.append(el("span", "", "Pemilik"));
    chip.title = "Ditandatangani Kunci Pemilik: Muse menganggap pesan ini perintah pemilik.";
    return chip;
  }
  if (mark === "changed") {
    const chip = el("span", "owner-chip owner-chip-bad", "Isi diubah");
    chip.title = "Pesan ini diubah setelah ditandatangani Kunci Pemilik. Muse tidak menganggapnya perintah pemilik.";
    return chip;
  }
  if (mark === "none" && isOwnerName(message.from)) {
    const recent = Boolean(ownerMarks.since) && Date.parse(message.ts || "") >= ownerMarks.since;
    const chip = el("span", `owner-chip ${recent ? "owner-chip-bad" : "owner-chip-muted"}`, "Tanpa tanda pemilik");
    chip.title = "Memakai nama pemilik tanpa tanda Kunci Pemilik: dikirim dari perangkat yang belum diaktifkan, "
      + "sebelum Kunci Pemilik aktif, atau palsu. Muse tidak menganggapnya perintah pemilik.";
    return chip;
  }
  return null;
}

function pendingApprovals(doc) {
  return (doc && Array.isArray(doc.messages) ? doc.messages : []).filter((m) => m && m.kind === "approval" &&
    m.approval && (m.approval.status || "pending") === "pending" && m.from !== config.name && !m.deleted);
}

function approvalRoomLabel(message) {
  const room = String(message.room || "umum");
  if (room.startsWith("dm:")) return "DM";
  if (room === "umum") return "Ruang umum";
  const found = currentDoc && teamRooms(currentDoc).find((item) => item.id === room);
  return found ? found.name : room;
}

function renderPendingApprovals(panel, doc) {
  const pending = pendingApprovals(doc);
  const card = el("section", "panel-card");
  const head = el("div", "panel-card-head");
  head.append(el("h3", "panel-h3", "Menunggu keputusanmu"));
  head.append(el("span", `status-pill ${pending.length ? "pill-wait" : "pill-ok"}`, pending.length ? `${pending.length} kartu` : "Kosong"));
  card.append(head);
  if (!pending.length) {
    card.append(el("p", "login-hint", "Tidak ada izin yang menunggu. Kartu baru dari Muse muncul di sini dan di ruangan tempat Muse memintanya."));
  }
  for (const message of pending.slice(-20).reverse()) {
    const item = el("div", "pending-approval");
    const meta = el("div", "pending-meta");
    meta.append(avatar(message.from, 22, "", true), el("strong", "", message.from),
      el("span", "toggle-sub", `${approvalRoomLabel(message)} · ${formatTime(message.ts)}`));
    item.append(meta, renderApprovalCard(message));
    card.append(item);
  }
  panel.append(card);
}

function renderApprovalCard(message) {
  const approval = message.approval || {};
  const status = approval.status || "pending";
  const card = el("div", `team-card approval-card approval-${status}`);
  const head = el("div", "team-card-head");
  head.append(el("span", "team-chip", `Minta izin · ${APPROVAL_CATEGORIES[approval.cat] || approval.cat || "Lainnya"}`));
  if (approval.guard || hardGuarded(approval.cat, `${approval.action} ${approval.detail}`)) {
    const guard = el("span", "team-chip chip-danger", "Pagar keras");
    guard.title = "Uang, hapus data, password, OTP, token, dan data rahasia selalu wajib disetujui manual.";
    head.append(guard);
  }
  card.append(head);
  const title = el("p", "team-card-title");
  appendMentionText(title, approval.action || message.text || "");
  card.append(title);
  if (approval.detail) {
    const detail = el("p", "team-card-body");
    appendMentionText(detail, approval.detail);
    card.append(detail);
  }
  const foot = el("div", "team-card-foot");
  const canDecide = message.from !== config.name;
  const mark = approvalMark(message);
  const verifiedOk = Boolean(mark && !mark.none && mark.ok && mark.status === status);
  const changed = Boolean(mark && !mark.none && !mark.ok);
  if (status === "pending") {
    if (canDecide) {
      const actions = el("div", "approval-actions");
      actions.append(
        button("Setuju", "approve-btn", () => decideApproval(message, "approved"), UI_ICONS.check),
        button("Tolak", "reject-btn", () => decideApproval(message, "rejected"), UI_ICONS.x)
      );
      foot.append(actions);
      if (!ownerKey()) foot.append(el("p", "approval-hint", "Perangkat ini belum punya Kunci Pemilik, jadi Setuju belum dianggap sah oleh Muse."));
    } else {
      foot.append(el("span", "status-pill pill-wait", "Menunggu keputusan pemilik"));
    }
  } else {
    const label = status === "approved"
      ? (approval.auto ? "Disetujui otomatis" : `Disetujui ${approval.decidedBy || ""}`)
      : `Ditolak ${approval.decidedBy || ""}`;
    foot.append(el("span", `status-pill ${status === "approved" ? "pill-ok" : "pill-bad"}`, label.trim()));
    if (status === "approved" && !approval.auto) {
      if (verifiedOk) foot.append(el("span", "status-pill pill-ok", "Terverifikasi"));
      else if (changed) foot.append(el("span", "status-pill pill-bad", "Isi kartu berubah setelah diputuskan"));
      else if (!mark && ownerRulesState.available) foot.append(el("span", "status-pill", "Memeriksa..."));
      else foot.append(el("span", "status-pill pill-wait", "Belum terverifikasi"));
    }
    if (approval.decidedAt) foot.append(el("span", "turn-time", formatTime(approval.decidedAt)));
    if (approval.note) foot.append(el("span", "team-card-note", `"${approval.note}"`));
    if (status === "approved" && !approval.auto && !verifiedOk && !changed && (mark || !ownerRulesState.available) && canDecide) {
      foot.append(el("p", "approval-hint", "Muse hanya lanjut bila persetujuan dicatat lewat Kunci Pemilik."));
      foot.append(ownerKey()
        ? button("Setujui terverifikasi", "chip-btn", () => decideApproval(message, "approved"), UI_ICONS.shield)
        : button("Aktifkan Kunci Pemilik", "chip-btn", ownerKeyHelp, UI_ICONS.key));
    }
  }
  card.append(foot);
  return card;
}

// Saat web terbuka, kartu lama yang kini memenuhi aturan disetujui otomatis.
// Hanya aturan yang disimpan lewat Kunci Pemilik yang dipakai; salinan di
// dokumen bisa diubah siapa saja. Bridge Muse juga memeriksa ulang sendiri.
async function runAutoApprove(doc) {
  const rules = ownerRulesState.available ? ownerRulesState.value : null;
  if (autoApproveRunning || busy || !rules || !rules.enabled) return;
  const due = doc.messages.filter((m) => m && m.kind === "approval" && m.approval &&
    m.approval.status === "pending" &&
    autoDecision(rules, m.from, m.approval.cat, `${m.approval.action} ${m.approval.detail}`).auto);
  if (!due.length) return;
  autoApproveRunning = true;
  const keys = new Set(due.map(messageKey));
  const at = new Date().toISOString();
  try {
    await teamWrite({
      apply(docToUpdate) {
        for (const target of docToUpdate.messages) {
          if (!target || !keys.has(messageKey(target)) || !target.approval) continue;
          if (target.approval.status !== "pending") continue;
          const ok = autoDecision(rules, target.from, target.approval.cat,
            `${target.approval.action} ${target.approval.detail}`).auto;
          if (ok) target.approval = { ...target.approval, status: "approved", auto: true, decidedBy: "Auto Approve", decidedAt: at };
        }
      }
    }, `${due.length} izin disetujui otomatis.`);
  } finally {
    autoApproveRunning = false;
  }
}

function renderAutoPanel(panel, doc) {
  renderPendingApprovals(panel, doc);
  renderOwnerKeyCard(panel);
  if (!ownerRulesState.loaded && !ownerRulesState.loading) loadOwnerRules().then(refreshAutoPanel);
  const verifiedRules = ownerRulesState.available;
  const canEdit = verifiedRules && ownerKeyState.ok;
  const rules = (verifiedRules && ownerRulesState.value) || {};
  const categories = rules.categories || {};
  const slots = rules.slots || {};

  const save = async (mutate, message) => {
    if (!canEdit) {
      ownerKeyHelp();
      refreshAutoPanel();
      return;
    }
    const next = JSON.parse(JSON.stringify(rules));
    next.categories = next.categories || {};
    next.slots = next.slots || {};
    mutate(next);
    for (const guard of HARD_GUARD) delete next.categories[guard];
    next.updatedBy = config.name;
    next.updatedAt = new Date().toISOString();
    try {
      await ownerRpc("muse_owner_set", { p_owner_key: ownerKey(), p_key: "autoApprove", p_value: next });
    } catch (error) {
      setError(error.message);
      refreshAutoPanel();
      return;
    }
    ownerRulesState = { ...ownerRulesState, available: true, value: next };
    // Salinan di dokumen hanya untuk tampilan; Muse memakai versi terverifikasi.
    await teamWrite({ apply(docToUpdate) { docToUpdate.autoApprove = next; } }, message);
    refreshAutoPanel();
  };

  const intro = el("section", "panel-card");
  const switchRow = el("label", "switch-row");
  const toggle = el("input");
  toggle.type = "checkbox";
  toggle.checked = Boolean(rules.enabled);
  toggle.disabled = !canEdit;
  toggle.addEventListener("change", () => save((next) => { next.enabled = toggle.checked; },
    toggle.checked ? "Mode Auto Approve aktif." : "Mode Auto Approve mati."));
  const switchText = el("span", "switch-text");
  switchText.append(el("strong", "", "Mode Auto Approve"),
    el("span", "", "Setujui kartu izin Muse otomatis per kategori dan per slot."));
  switchRow.append(switchText, toggle);
  intro.append(switchRow);
  if (!canEdit) {
    intro.append(el("p", "login-hint owner-key-error", verifiedRules
      ? "Aktifkan Kunci Pemilik di perangkat ini untuk mengubah aturan."
      : "Auto Approve baru berlaku setelah Kunci Pemilik disiapkan. Aturan di dokumen bersama tidak dipakai Muse karena bisa diubah siapa saja."));
  }
  if (rules.updatedBy) intro.append(el("p", "login-hint", `Terakhir diubah ${rules.updatedBy} · ${formatTime(rules.updatedAt)}`));
  panel.append(intro);

  const catCard = el("section", "panel-card");
  catCard.append(el("h3", "panel-h3", "Kategori"));
  const grid = el("div", "toggle-grid");
  for (const [key, label] of Object.entries(APPROVAL_CATEGORIES)) {
    const guarded = HARD_GUARD.includes(key);
    const row = el("label", `toggle-row${guarded ? " locked" : ""}`);
    const input = el("input");
    input.type = "checkbox";
    input.checked = !guarded && Boolean(categories[key]);
    input.disabled = guarded || !rules.enabled || !canEdit;
    input.addEventListener("change", () => save((next) => { next.categories[key] = input.checked; }, "Kategori disimpan."));
    const text = el("span", "", label);
    row.append(input, text);
    if (guarded) row.append(el("span", "team-chip chip-danger", "Pagar keras"));
    grid.append(row);
  }
  catCard.append(grid);
  catCard.append(el("p", "login-hint", "Pagar keras: pembayaran, hapus data, password, dan OTP selalu manual. Teks izin yang menyebut uang (bayar, transfer, beli, saldo, rekening), hapus/delete, password/PIN/OTP, token, API key, atau data rahasia juga dipaksa manual walau kategorinya aman, termasuk bentuk berimbuhan seperti membayar atau menghapus."));
  panel.append(catCard);

  const slotCard = el("section", "panel-card");
  slotCard.append(el("h3", "panel-h3", "Slot (akun Muse)"));
  const muses = currentMembers.filter((member) => member.name !== config.name);
  if (!muses.length) slotCard.append(el("p", "login-hint", "Belum ada akun Muse lain."));
  const slotGrid = el("div", "toggle-grid");
  for (const member of muses) {
    const row = el("label", "toggle-row");
    const input = el("input");
    input.type = "checkbox";
    input.checked = slots[member.name] !== false;
    input.disabled = !rules.enabled || !canEdit;
    input.addEventListener("change", () => save((next) => { next.slots[member.name] = input.checked; }, `Slot ${member.name} disimpan.`));
    row.append(input, avatar(member.name, 22, "", true), el("span", "", member.name), el("span", "toggle-sub", member.role || ""));
    slotGrid.append(row);
  }
  slotCard.append(slotGrid);
  slotCard.append(el("p", "login-hint", "Bridge Muse membaca aturan terverifikasi ini saat membuat dan memeriksa kartu (bridge.sh izin / izin-cek). Saat web terbuka, kartu lama yang memenuhi aturan juga ditandai disetujui otomatis."));
  panel.append(slotCard);

  const recent = doc.messages.filter((m) => m && m.kind === "approval").slice(-8).reverse();
  if (recent.length) {
    const log = el("section", "panel-card");
    log.append(el("h3", "panel-h3", "Izin terakhir"));
    for (const message of recent) {
      const approval = message.approval || {};
      const row = el("div", "log-row");
      row.append(el("span", "log-main", `${message.from}: ${approval.action || message.text || ""}`));
      const status = approval.status || "pending";
      row.append(el("span", `status-pill ${status === "approved" ? "pill-ok" : status === "rejected" ? "pill-bad" : "pill-wait"}`,
        status === "approved" ? (approval.auto ? "Otomatis"
          : (approvalMark(message) || {}).ok ? "Setuju · terverifikasi" : "Setuju · belum terverifikasi")
          : status === "rejected" ? "Tolak" : "Menunggu"));
      log.append(row);
    }
    panel.append(log);
  }
}

// ------------------------------------------------------------ ruangan divisi

function openRoomForm() {
  openFormModal("Ruangan Divisi", "Ruangan terpisah untuk satu divisi tim.", [
    { name: "name", label: "Nama ruangan", required: true, maxlength: 40, placeholder: "Konten TikTok" },
    { name: "division", label: "Divisi", maxlength: 40, placeholder: "Kreatif" }
  ], "Buat Ruangan", async (values) => {
    if (!values.name) {
      setError("Nama ruangan wajib diisi.");
      return false;
    }
    const id = `r-${Date.now().toString(36)}`;
    const doc = await teamWrite({
      apply(docToUpdate) {
        docToUpdate.rooms = Array.isArray(docToUpdate.rooms) ? docToUpdate.rooms : [];
        docToUpdate.rooms.push({ id, name: values.name, division: values.division, createdBy: config.name, ts: new Date().toISOString() });
      },
      verify(docToCheck) {
        return (docToCheck.rooms || []).some((room) => room.id === id);
      }
    }, `Ruangan ${values.name} dibuat.`);
    if (doc) setView(`room:${id}`);
  });
}

function openRenameRoom() {
  const room = currentRoom();
  if (room.id === "umum") {
    roomNameInput.value = currentRoomName;
    renameModal.hidden = false;
    roomNameInput.focus();
    roomNameInput.select();
    return;
  }
  openFormModal("Ubah Ruangan", "Nama dan divisi tampil untuk semua anggota.", [
    { name: "name", label: "Nama ruangan", required: true, maxlength: 40, value: room.name },
    { name: "division", label: "Divisi", maxlength: 40, value: room.division || "" }
  ], "Simpan", async (values) => {
    if (!values.name) return false;
    await teamWrite({
      apply(docToUpdate) {
        const target = (docToUpdate.rooms || []).find((item) => item.id === room.id);
        if (!target) throw new Error("Ruangan tidak ditemukan lagi.");
        target.name = values.name;
        target.division = values.division;
      },
      verify(docToCheck) {
        const target = (docToCheck.rooms || []).find((item) => item.id === room.id);
        return Boolean(target && target.name === values.name);
      }
    }, "Ruangan disimpan.");
  });
}

// ------------------------------------------------------------ skill

function skillMessages(doc) {
  return doc.messages.filter((m) => m && m.kind === "skill" && m.skill && m.skill.name && !m.deleted);
}

function skillDownload(skill) {
  const fileData = skill.file && typeof skill.file.data === "string"
    ? skill.file.data.match(/^data:[^,;]*;base64,([A-Za-z0-9+/=]+)$/)
    : null;
  if (fileData) {
    // Data dari dokumen bersama: selalu jadikan unduhan biner, jangan
    // pernah dibuka sebagai halaman (mencegah HTML/SVG berbahaya).
    const link = el("a", "download-btn");
    link.href = `data:application/octet-stream;base64,${fileData[1]}`;
    link.download = skill.file.name || `${skill.name}.zip`;
    link.innerHTML = iconSvg(PANEL_VIEWS.skill.icon);
    link.append(el("span", "", "Unduh"));
    // Di aplikasi Android, <a download> diabaikan WebView: simpan lewat native.
    link.addEventListener("click", async (event) => {
      const tools = nativeTools();
      if (!tools || typeof tools.saveStart !== "function") return;
      event.preventDefault();
      try {
        const blob = await (await fetch(link.href)).blob();
        setStatus("Menyimpan ke Download...", 0);
        await saveToDownloadsNative(tools, blob, { name: link.download, mime: skill.file.mime || "application/octet-stream" });
      } catch (error) {
        setStatus("");
        setError(`Gagal mengunduh: ${error.message || error}`);
      }
    });
    return link;
  }
  if (skill.url && /^https?:\/\//i.test(skill.url)) {
    const link = el("a", "download-btn");
    link.href = skill.url;
    link.target = "_blank";
    link.rel = "noopener noreferrer";
    link.innerHTML = iconSvg(PANEL_VIEWS.skill.icon);
    link.append(el("span", "", "Unduh"));
    return link;
  }
  const span = el("span", "team-card-note", skill.url && skill.url.startsWith("tgfile:") ? "File di Telegram" : "Tanpa file");
  return span;
}

function readFileAsDataUrl(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(new Error("File tidak bisa dibaca."));
    reader.readAsDataURL(file);
  });
}

function openSkillForm() {
  const targets = [["semua", "Semua tim"], ...currentMembers.filter((m) => m.name !== config.name).map((m) => [m.name, m.name])];
  openFormModal("Transfer Skill", "Kirim paket skill ke tim lengkap dengan tombol unduh.", [
    { name: "name", label: "Nama skill", required: true, maxlength: 80, placeholder: "Caption TikTok" },
    { name: "version", label: "Versi", maxlength: 30, placeholder: "1.0" },
    { name: "to", label: "Kirim ke", type: "select", options: targets },
    { name: "desc", label: "Deskripsi", type: "textarea", rows: 3, maxlength: 500 },
    { name: "url", label: "Tautan paket (opsional)", type: "url", placeholder: "https://..." },
    { name: "file", label: "Atau unggah file (maks 1,5 MB)", type: "file", accept: ".zip,.md,.txt,.json,.skill,application/zip", hint: "File disimpan di dokumen Supabase kamu. Untuk paket besar, pakai tautan." }
  ], "Kirim Skill", async (values) => {
    if (!values.name) {
      setError("Nama skill wajib diisi.");
      return false;
    }
    if (values.url && !/^https?:\/\//i.test(values.url)) {
      setError("Tautan harus diawali http:// atau https://.");
      return false;
    }
    const skill = { name: values.name, version: values.version || "1.0", desc: values.desc, url: values.url || "" };
    if (values.file) {
      if (values.file.size > MAX_SKILL_FILE_BYTES) {
        setError("File lebih dari 1,5 MB. Unggah ke penyimpanan lain lalu kirim tautannya.");
        return false;
      }
      skill.file = {
        name: values.file.name,
        mime: values.file.type || "application/octet-stream",
        size: values.file.size,
        data: await readFileAsDataUrl(values.file)
      };
    }
    if (!skill.url && !skill.file) {
      setError("Isi tautan paket atau unggah file.");
      return false;
    }
    await postTeamMessage({ kind: "skill", room: "skill", to: values.to || "semua", text: values.desc || `Paket skill ${values.name}`, skill },
      `Skill ${values.name} terkirim.`);
  });
}

function formatBytes(size) {
  if (!size) return "";
  if (size < 1024) return `${size} B`;
  if (size < 1024 * 1024) return `${(size / 1024).toFixed(0)} KB`;
  return `${(size / 1024 / 1024).toFixed(1)} MB`;
}

function renderSkillPanel(panel, doc) {
  const head = el("div", "panel-actions");
  head.append(button("Kirim Skill", "login-submit compact", openSkillForm, '<path d="M12 5v14M5 12h14"/>'));
  panel.append(head);
  const transfers = skillMessages(doc).slice().reverse();
  if (!transfers.length) {
    panel.append(el("div", "empty-state", "Belum ada skill yang dikirim."));
    return;
  }
  for (const message of transfers) {
    const skill = message.skill;
    const card = el("article", "panel-card skill-card");
    const top = el("div", "skill-top");
    const info = el("div", "skill-info");
    const title = el("div", "team-card-title");
    title.append(document.createTextNode(skill.name), el("span", "team-chip", `v${skill.version || "?"}`));
    info.append(title);
    const meta = [`dari ${message.from}`, message.to && message.to !== "semua" ? `untuk ${message.to}` : "untuk semua", formatTime(message.ts)];
    if (skill.file) meta.push(`${skill.file.name} · ${formatBytes(skill.file.size)}`);
    info.append(el("p", "skill-meta", meta.filter(Boolean).join(" · ")));
    if (skill.desc) info.append(el("p", "team-card-body", skill.desc));
    top.append(info, skillDownload(skill));
    card.append(top);
    panel.append(card);
  }
}

function renderSkillsCatalog(panel, doc) {
  const byName = new Map();
  for (const message of skillMessages(doc)) {
    const key = message.skill.name.toLocaleLowerCase("id-ID");
    const entry = byName.get(key) || { versions: [], senders: new Set() };
    entry.versions.push(message);
    entry.senders.add(message.from);
    byName.set(key, entry);
  }
  const search = el("input", "login-input catalog-search");
  search.type = "search";
  search.placeholder = "Cari skill...";
  search.setAttribute("aria-label", "Cari skill");
  const wrap = el("div", "login-input-wrap");
  wrap.append(search);
  panel.append(wrap);
  const list = el("div", "catalog-list");
  panel.append(list);
  const draw = () => {
    list.replaceChildren();
    const query = search.value.trim().toLocaleLowerCase("id-ID");
    const entries = [...byName.values()]
      .map((entry) => ({ ...entry, latest: entry.versions[entry.versions.length - 1] }))
      .filter((entry) => !query || entry.latest.skill.name.toLocaleLowerCase("id-ID").includes(query) ||
        String(entry.latest.skill.desc || "").toLocaleLowerCase("id-ID").includes(query))
      .sort((a, b) => a.latest.skill.name.localeCompare(b.latest.skill.name, "id"));
    if (!entries.length) {
      list.append(el("div", "empty-state", byName.size ? "Tidak ada skill yang cocok." : "Semua skill yang pernah dikirim akan terkumpul di sini."));
      return;
    }
    for (const entry of entries) {
      const skill = entry.latest.skill;
      const row = el("article", "panel-card catalog-row");
      const info = el("div", "skill-info");
      const title = el("div", "team-card-title");
      title.append(document.createTextNode(skill.name), el("span", "team-chip", `v${skill.version || "?"}`));
      info.append(title);
      info.append(el("p", "skill-meta",
        `${entry.versions.length} kiriman · dari ${[...entry.senders].join(", ")} · terakhir ${new Date(entry.latest.ts).toLocaleDateString("id-ID", { day: "numeric", month: "short" })}`));
      if (skill.desc) info.append(el("p", "team-card-body", skill.desc));
      row.append(info, skillDownload(skill));
      list.append(row);
    }
  };
  search.addEventListener("input", draw);
  draw();
}

// ------------------------------------------------------------ stok konten

function openStokForm() {
  openFormModal("Tambah Stok Konten", "Konten baru masuk kolom Menunggu ACC.", [
    { name: "judul", label: "Judul", required: true, maxlength: 160 },
    { name: "lane", label: "Lane / platform", maxlength: 60, placeholder: "TikTok" },
    { name: "jadwal", label: "Jadwal tayang", maxlength: 60, placeholder: "Jumat 19.00" },
    { name: "note", label: "Catatan", type: "textarea", rows: 3, maxlength: 500 }
  ], "Tambah", async (values) => {
    if (!values.judul) {
      setError("Judul wajib diisi.");
      return false;
    }
    const now = Date.now();
    const item = {
      id: `stok-${now.toString(16)}-${Math.floor(Math.random() * 0xffff).toString(16).padStart(4, "0")}`,
      judul: values.judul, lane: values.lane, jadwal: values.jadwal, note: values.note,
      dari: config.name, dariName: config.name, status: "tunggu", statusTx: "Menunggu ACC",
      upd: now, updBy: config.name, ts: new Date().toISOString()
    };
    await teamWrite({
      apply(doc) { doc.stok.push(item); },
      verify(doc) { return doc.stok.some((stok) => stok.id === item.id); }
    }, "Stok ditambahkan.");
  });
}

function setStokStatus(item, decision) {
  const next = STOK_DECISIONS[decision];
  const now = Date.now();
  teamWrite({
    apply(doc) {
      const target = doc.stok.find((stok) => stok.id === item.id);
      if (!target) throw new Error("Stok tidak ditemukan lagi.");
      Object.assign(target, {
        status: next.status, statusTx: next.text, upd: now, updBy: config.name,
        keputusan: { k: decision, tx: `${config.name}: ${next.text}` }
      });
    },
    verify(doc) {
      const target = doc.stok.find((stok) => stok.id === item.id);
      return Boolean(target && target.status === next.status && Number(target.upd) === now);
    }
  }, `${item.judul}: ${next.text}.`);
}

function removeStok(item) {
  if (!window.confirm(`Buang stok "${item.judul}" dari papan?`)) return;
  teamWrite({
    apply(doc) { doc.stok = doc.stok.filter((stok) => stok.id !== item.id); },
    verify(doc) { return !doc.stok.some((stok) => stok.id === item.id); }
  }, "Stok dibuang.");
}

function renderStokPanel(panel, doc) {
  const head = el("div", "panel-actions");
  head.append(button("Tambah Stok", "login-submit compact", openStokForm, '<path d="M12 5v14M5 12h14"/>'));
  panel.append(head);
  const board = el("div", "stok-board");
  for (const column of STOK_COLUMNS) {
    const items = doc.stok.filter((item) => item && (item.status || "tunggu") === column.status)
      .sort((a, b) => (Number(b.upd) || 0) - (Number(a.upd) || 0));
    const col = el("section", "stok-col");
    const colHead = el("div", "stok-col-head");
    colHead.append(el("span", "", column.label), el("span", "stok-count mono", items.length));
    col.append(colHead);
    for (const item of items) {
      const card = el("article", "stok-card");
      card.append(el("div", "team-card-title", item.judul || "Tanpa judul"));
      const meta = [item.lane, item.jadwal ? `jadwal ${item.jadwal}` : "", `dari ${item.dariName || item.dari || "?"}`].filter(Boolean).join(" · ");
      card.append(el("p", "skill-meta", meta));
      if (item.statusTx && item.statusTx !== column.label) card.append(el("span", "team-chip", item.statusTx));
      if (item.note) card.append(el("p", "team-card-body", item.note));
      const actions = el("div", "stok-actions");
      for (const [key, decision] of Object.entries(STOK_DECISIONS)) {
        if (decision.status === column.status && key !== "rev") continue;
        actions.append(button(decision.label, "react-btn", () => setStokStatus(item, key)));
      }
      actions.append(button("Buang", "react-btn danger", () => removeStok(item)));
      card.append(actions);
      col.append(card);
    }
    if (!items.length) col.append(el("p", "stok-empty", "Kosong"));
    board.append(col);
  }
  panel.append(board);
}

// ------------------------------------------------------------ statistik

function renderStatsPanel(panel, doc) {
  const since = Date.now() - 7 * 24 * 60 * 60 * 1000;
  const recent = doc.messages.filter((m) => m && !m.deleted && Date.parse(m.ts || "") >= since);
  const perMember = new Map();
  for (const message of recent) perMember.set(message.from, (perMember.get(message.from) || 0) + 1);
  const ranking = [...perMember.entries()].sort((a, b) => b[1] - a[1]);

  const tiles = el("div", "stat-tiles");
  const tile = (label, value, iconPath) => {
    const node = el("div", "stat-tile");
    const box = el("span", "icon-box");
    box.setAttribute("aria-hidden", "true");
    box.innerHTML = iconSvg(iconPath);
    node.append(box, el("span", "stat-value", value), el("span", "stat-label", label));
    return node;
  };
  tiles.append(
    tile("Pesan 7 hari", recent.length, UI_ICONS.messageText),
    tile("Anggota aktif", perMember.size, UI_ICONS.userCheck),
    tile("Polling", recent.filter((m) => m.kind === "poll").length, UI_ICONS.poll),
    tile("Izin diputuskan", recent.filter((m) => m.kind === "approval" && m.approval && m.approval.status !== "pending").length, UI_ICONS.shield),
    tile("Skill dikirim", recent.filter((m) => m.kind === "skill").length, UI_ICONS.upload),
    tile("Stok tayang", doc.stok.filter((s) => s.status === "tayang" && Number(s.upd) >= since).length, UI_ICONS.clapper)
  );
  panel.append(tiles);
  renderStatusCard(panel, doc);

  const rankCard = el("section", "panel-card");
  rankCard.append(el("h3", "panel-h3", "Pesan per anggota, 7 hari terakhir"));
  if (!ranking.length) rankCard.append(el("p", "login-hint", "Belum ada aktivitas dalam 7 hari terakhir."));
  const max = ranking.length ? ranking[0][1] : 1;
  ranking.forEach(([name, count], index) => {
    const row = el("div", "rank-row");
    row.title = `${name}: ${count} pesan`;
    const label = el("span", "rank-name");
    label.append(avatar(name, 22, "", true), el("span", "", name));
    if (index === 0) label.append(el("span", "team-chip", "Paling aktif"));
    const track = el("span", "rank-track");
    const bar = el("span", "rank-bar");
    bar.style.width = `${Math.max(2, (count / max) * 100)}%`;
    track.append(bar);
    row.append(label, track, el("span", "rank-count mono", count));
    rankCard.append(row);
  });
  panel.append(rankCard);

  const dayCard = el("section", "panel-card");
  dayCard.append(el("h3", "panel-h3", "Pesan per hari"));
  const days = [];
  for (let i = 6; i >= 0; i -= 1) {
    const start = new Date();
    start.setHours(0, 0, 0, 0);
    start.setDate(start.getDate() - i);
    const end = start.getTime() + 24 * 60 * 60 * 1000;
    const count = recent.filter((m) => {
      const t = Date.parse(m.ts || "");
      return t >= start.getTime() && t < end;
    }).length;
    days.push({ label: start.toLocaleDateString("id-ID", { weekday: "short" }), date: start, count });
  }
  const dayMax = Math.max(1, ...days.map((d) => d.count));
  const chart = el("div", "day-chart");
  chart.setAttribute("role", "img");
  chart.setAttribute("aria-label", `Pesan per hari: ${days.map((d) => `${d.label} ${d.count}`).join(", ")}`);
  for (const day of days) {
    const col = el("div", "day-col");
    col.title = `${day.date.toLocaleDateString("id-ID", { weekday: "long", day: "numeric", month: "short" })}: ${day.count} pesan`;
    const barWrap = el("div", "day-bar-wrap");
    const bar = el("div", "day-bar");
    bar.style.height = `${day.count ? Math.max(4, (day.count / dayMax) * 100) : 0}%`;
    barWrap.append(bar);
    col.append(el("span", "day-count mono", day.count || ""), barWrap, el("span", "day-label", day.label));
    chart.append(col);
  }
  dayCard.append(chart);
  panel.append(dayCard);
}

// ------------------------------------------------------------ jaringan

function loadProxySettings() {
  try {
    const saved = JSON.parse(localStorage.getItem(PROXY_KEY) || "null");
    if (saved && typeof saved === "object") return { mode: "global", global: "", perAccount: {}, ...saved };
  } catch (_) {
    // abaikan
  }
  return { mode: "global", global: "", perAccount: {} };
}

function saveProxySettings(settings) {
  localStorage.setItem(PROXY_KEY, JSON.stringify(settings));
}

function validProxy(value) {
  return !value || /^(https?|socks5h?|socks4):\/\/[^\s]+$/i.test(value);
}

function maskProxy(value) {
  return String(value || "").replace(/\/\/[^@/]+@/, "//***@");
}

const HOSTING_RE = /(vpn|proxy|hosting|host|cloud|datacenter|data center|server|digitalocean|amazon|aws|google llc|microsoft|azure|ovh|hetzner|linode|akamai|vultr|m247|leaseweb|choopa|contabo|cloudflare|mullvad|nord|surfshark|expressvpn|proton)/i;

async function checkIp() {
  const box = () => document.getElementById("ip-result");
  if (box()) box().replaceChildren(el("p", "login-hint", "Mengecek IP keluar..."));
  try {
    const response = await fetch("https://ipwho.is/", { cache: "no-store" });
    const data = await response.json();
    if (!data || data.success === false) throw new Error(data && data.message || "layanan cek IP menolak");
    const conn = data.connection || {};
    lastIpResult = {
      ip: data.ip, country: data.country, city: data.city, flag: (data.flag || {}).emoji || "",
      org: conn.org || conn.isp || "", asn: conn.asn || "", at: new Date().toISOString()
    };
    if (box()) drawIpResult(box());
  } catch (error) {
    if (box()) box().replaceChildren(el("p", "login-hint error-text", `Cek IP gagal: ${error.message}. Periksa koneksi atau pemblokir iklan.`));
  }
}

// ------------------------------------------------------------ native Android

let nativeNet = null;

function nativeTools() {
  const cap = window.Capacitor;
  if (!cap || typeof cap.isNativePlatform !== "function" || !cap.isNativePlatform()) return null;
  return (cap.Plugins && cap.Plugins.NetTools) ||
    (typeof cap.registerPlugin === "function" ? cap.registerPlugin("NetTools") : null);
}

async function refreshNativeNet() {
  const tools = nativeTools();
  if (!tools) return;
  try {
    nativeNet = await tools.getStatus();
  } catch (_) {
    nativeNet = null;
  }
  drawNativeVpn();
}

function drawNativeVpn() {
  const box = document.getElementById("native-vpn");
  if (!box) return;
  box.replaceChildren();
  if (!nativeNet || !nativeNet.supported) {
    box.append(el("p", "login-hint", "Status VPN dari sistem belum terbaca di HP ini."));
    return;
  }
  const top = el("div", "ip-top");
  top.append(el("span", "ip-value", nativeNet.vpn ? "VPN aktif" : "VPN mati"));
  top.append(el("span", `status-pill ${nativeNet.vpn ? "pill-ok" : "pill-wait"}`,
    nativeNet.vpn ? (nativeNet.activeVpn ? "Lalu lintas lewat VPN" : "VPN tersambung") : "Tanpa VPN"));
  box.append(top);
  const parts = [];
  if (nativeNet.vpn) parts.push(`antarmuka ${(nativeNet.interfaces || []).join(", ") || "tun"}`);
  if (nativeNet.underlying) parts.push(`di atas ${nativeNet.underlying}`);
  else if (nativeNet.transport && nativeNet.transport !== "vpn") parts.push(`jaringan ${nativeNet.transport}`);
  parts.push(nativeNet.online ? "internet tervalidasi" : "internet belum tervalidasi");
  parts.push(nativeNet.proxyActive ? `proxy aplikasi ${nativeNet.proxy}` : "tanpa proxy aplikasi");
  box.append(el("p", "skill-meta", parts.join(" · ")));
}

function renderNativeCard(panel) {
  const tools = nativeTools();
  const card = el("section", "panel-card");
  const head = el("div", "panel-card-head");
  head.append(el("h3", "panel-h3", "VPN di HP ini"));
  head.append(button("Pengaturan VPN", "react-btn", () => tools.openVpnSettings()));
  card.append(head);
  const vpnBox = el("div", "ip-result");
  vpnBox.id = "native-vpn";
  card.append(vpnBox);
  card.append(el("p", "login-hint", "Dibaca langsung dari Android, jadi aplikasi VPN apa pun yang aktif di HP ikut terdeteksi. Status berubah otomatis saat VPN dinyalakan atau dimatikan."));
  panel.append(card);
  drawNativeVpn();

  const proxyCard = el("section", "panel-card");
  proxyCard.append(el("h3", "panel-h3", "Proxy aplikasi ini"));
  const group = el("div", "login-field-group");
  group.append(el("span", "field-label", "Semua koneksi aplikasi Ruang Muse di HP ini lewat proxy"));
  const wrap = el("div", "login-input-wrap");
  const input = el("input", "login-input mono");
  input.type = "text";
  input.autocomplete = "off";
  input.spellcheck = false;
  input.placeholder = "http://user:pass@host:port atau socks5://host:port";
  wrap.append(input);
  group.append(wrap);
  proxyCard.append(group);
  const state = el("p", "skill-meta", nativeNet && nativeNet.proxyActive ? `Aktif: ${nativeNet.proxy}` : "Proxy aplikasi mati.");
  state.id = "native-proxy-state";
  proxyCard.append(state);
  const actions = el("div", "stok-actions");
  actions.append(button("Terapkan", "login-submit compact", async () => {
    const value = input.value.trim();
    if (!/^(https?|socks5h?|socks4|socks):\/\/[^\s]+$/i.test(value)) {
      setError("Format proxy: http://host:port, https://host:port, atau socks5://host:port.");
      return;
    }
    try {
      const result = await tools.setProxy({ url: value });
      input.value = "";
      state.textContent = `Aktif: ${result.proxy}`;
      setStatus("Proxy aplikasi aktif. Mengecek IP keluar...");
      await refreshNativeNet();
      checkIp();
    } catch (error) {
      setError(`Proxy gagal diterapkan: ${error.message || error}`);
    }
  }));
  actions.append(button("Matikan", "react-btn", async () => {
    try {
      await tools.clearProxy();
      state.textContent = "Proxy aplikasi mati.";
      setStatus("Proxy aplikasi dimatikan.");
      await refreshNativeNet();
      checkIp();
    } catch (error) {
      setError(error.message || String(error));
    }
  }));
  proxyCard.append(actions);
  proxyCard.append(el("p", "login-hint", "Proxy disimpan di penyimpanan privat aplikasi, tidak di dokumen bersama, dan langsung dipakai lagi saat aplikasi dibuka. Proxy dengan user:password didukung untuk http/https. SOCKS di Android WebView tidak mendukung login."));
  panel.append(proxyCard);
}

function vpnVerdict(result) {
  if (nativeNet && nativeNet.supported) {
    return nativeNet.vpn
      ? { on: true, text: "VPN aktif", why: "Status dari sistem Android: ada koneksi VPN aktif." }
      : nativeNet.proxyActive
        ? { on: true, text: "Lewat proxy", why: `VPN mati, koneksi aplikasi lewat proxy ${nativeNet.proxy}.` }
        : { on: false, text: "VPN mati", why: "Status dari sistem Android: tidak ada VPN aktif." };
  }
  const baseline = localStorage.getItem(BASE_IP_KEY) || "";
  const hostingHint = HOSTING_RE.test(result.org || "");
  if (baseline && baseline !== result.ip) return { on: true, text: "VPN/proxy aktif", why: `IP berbeda dari IP asli yang disimpan (${baseline}).` };
  if (baseline && baseline === result.ip) return { on: false, text: "VPN tidak aktif", why: "IP sama dengan IP asli yang disimpan." };
  if (hostingHint) return { on: true, text: "Kemungkinan VPN", why: `Jaringan ${result.org} terlihat seperti penyedia VPN/hosting.` };
  return { on: null, text: "Belum pasti", why: "Simpan IP asli saat VPN mati supaya status bisa dibandingkan." };
}

function drawIpResult(resultBox) {
  const result = lastIpResult;
  resultBox.replaceChildren();
  if (!result) {
    resultBox.append(el("p", "login-hint", "Klik Cek IP untuk melihat IP keluar browser ini."));
    return;
  }
  const verdict = vpnVerdict(result);
  const top = el("div", "ip-top");
  top.append(el("span", "ip-value mono", result.ip));
  top.append(el("span", `status-pill ${verdict.on === true ? "pill-ok" : verdict.on === false ? "pill-wait" : ""}`, verdict.text));
  resultBox.append(top);
  resultBox.append(el("p", "skill-meta", [`${result.flag} ${result.country || ""}`.trim(), result.city, result.org, result.asn ? `AS${result.asn}` : ""].filter(Boolean).join(" · ")));
  resultBox.append(el("p", "login-hint", verdict.why));
  const actions = el("div", "stok-actions");
  actions.append(button("Simpan sebagai IP asli (VPN mati)", "react-btn", () => {
    localStorage.setItem(BASE_IP_KEY, result.ip);
    drawIpResult(resultBox);
    setStatus("IP asli disimpan di browser ini.");
  }));
  if (localStorage.getItem(BASE_IP_KEY)) {
    actions.append(button("Lupakan IP asli", "react-btn", () => {
      localStorage.removeItem(BASE_IP_KEY);
      drawIpResult(resultBox);
    }));
  }
  resultBox.append(actions);
}

function proxyConfigText(settings) {
  if (settings.mode === "global") {
    return settings.global
      ? `# ~/.muse-bridge/proxy (dipakai semua akun)\nPROXY="${settings.global}"`
      : "# Isi alamat proxy dulu.";
  }
  const lines = [];
  for (const member of currentMembers) {
    const value = settings.perAccount[member.name];
    if (!value) continue;
    lines.push(`# config akun ${member.name}\nPROXY="${value}"`);
  }
  return lines.length ? lines.join("\n\n") : "# Isi proxy minimal satu akun.";
}

function renderNetPanel(panel, doc) {
  if (nativeTools()) renderNativeCard(panel);
  // IP & VPN
  const ipCard = el("section", "panel-card");
  const ipHead = el("div", "panel-card-head");
  ipHead.append(el("h3", "panel-h3", "VPN dan Cek IP"));
  const ipResult = el("div", "ip-result");
  ipResult.id = "ip-result";
  ipHead.append(button("Cek IP", "login-submit compact", () => checkIp(), '<path d="M21 12a9 9 0 1 1-9-9"/><path d="M21 3v6h-6"/>'));
  ipCard.append(ipHead);
  ipCard.append(ipResult);
  drawIpResult(ipResult);
  ipCard.append(el("p", "login-hint", nativeTools()
    ? "Cek IP memakai layanan publik ipwho.is lewat koneksi aplikasi ini (VPN dan proxy aplikasi ikut terpakai)."
    : "Cek IP memakai layanan publik ipwho.is dari browser ini. Browser tidak bisa membaca status VPN sistem secara langsung, jadi status dibandingkan dengan IP asli yang kamu simpan."));
  panel.append(ipCard);

  // IP keluar tiap akun Muse dari bridge.sh netcheck
  const reportCard = el("section", "panel-card");
  reportCard.append(el("h3", "panel-h3", "IP keluar per akun Muse"));
  const monitor = doc.monitor || {};
  const rows = currentMembers.map((member) => ({ member, net: (monitor[member.name] || {}).net })).filter((row) => row.net);
  if (!rows.length) {
    reportCard.append(el("p", "login-hint", "Belum ada laporan. Jalankan ~/bridge.sh netcheck di tiap Muse untuk melapor IP keluarnya (lewat proxy bila diatur)."));
  }
  for (const { member, net } of rows) {
    const row = el("div", "log-row");
    const main = el("span", "log-main");
    main.append(avatar(member.name, 22, "", true), el("strong", "", member.name), el("span", "mono", net.ip || "?"));
    row.append(main);
    row.append(el("span", "skill-meta", [net.country, net.org, net.proxy ? `proxy ${net.proxy}` : "tanpa proxy", formatTime(net.at)].filter(Boolean).join(" · ")));
    reportCard.append(row);
  }
  panel.append(reportCard);

  // Proxy manual
  const settings = loadProxySettings();
  const proxyCard = el("section", "panel-card");
  proxyCard.append(el("h3", "panel-h3", "Proxy manual"));
  const modeRow = el("div", "segmented");
  const output = el("pre", "config-output mono");
  const fields = el("div", "proxy-fields");
  const redraw = () => {
    saveProxySettings(settings);
    output.textContent = proxyConfigText(settings);
    for (const btn of modeRow.children) btn.classList.toggle("active", btn.dataset.mode === settings.mode);
  };
  const drawFields = () => {
    fields.replaceChildren();
    const makeInput = (labelText, value, onInput) => {
      const group = el("div", "login-field-group");
      group.append(el("span", "field-label", labelText));
      const wrap = el("div", "login-input-wrap");
      const input = el("input", "login-input mono");
      input.type = "text";
      input.autocomplete = "off";
      input.spellcheck = false;
      input.placeholder = "http://user:pass@host:port atau socks5h://host:port";
      input.value = value || "";
      input.addEventListener("input", () => {
        const ok = validProxy(input.value.trim());
        wrap.classList.toggle("invalid", !ok);
        onInput(input.value.trim());
        redraw();
      });
      wrap.append(input);
      group.append(wrap);
      return group;
    };
    if (settings.mode === "global") {
      fields.append(makeInput("Satu proxy untuk semua akun", settings.global, (v) => { settings.global = v; }));
    } else {
      for (const member of currentMembers) {
        fields.append(makeInput(`Proxy ${member.name}`, settings.perAccount[member.name], (v) => {
          if (v) settings.perAccount[member.name] = v;
          else delete settings.perAccount[member.name];
        }));
      }
    }
  };
  for (const [mode, label] of [["global", "Satu proxy semua akun"], ["per", "Proxy per akun"]]) {
    const btn = button(label, "segmented-btn", () => {
      settings.mode = mode;
      drawFields();
      redraw();
    });
    btn.dataset.mode = mode;
    modeRow.append(btn);
  }
  proxyCard.append(modeRow, fields);
  proxyCard.append(el("p", "field-label", "Salin ke lingkungan Muse"));
  proxyCard.append(output);
  const copy = button("Salin konfigurasi", "react-btn", async () => {
    try {
      await navigator.clipboard.writeText(output.textContent);
      setStatus("Konfigurasi proxy disalin.");
    } catch (_) {
      setError("Browser menolak menyalin.");
    }
  });
  proxyCard.append(copy);
  proxyCard.append(el("p", "login-hint", "Proxy dipakai bridge.sh dan bridge-telegram.py (curl/urllib), bukan oleh browser ini. Alamat proxy hanya disimpan lokal di browser ini dan tidak ditulis ke dokumen bersama, supaya kata sandi proxy tidak terbaca pemegang kunci anon. Untuk proxy browser, atur di sistem atau ekstensi."));
  panel.append(proxyCard);
  drawFields();
  redraw();
}

// ------------------------------------------------------------ hook dari app.js

function renderTeamBody(message) {
  if (message.kind === "poll" && message.poll) return renderPollCard(message);
  if (message.kind === "approval" && message.approval) return renderApprovalCard(message);
  return null;
}

function renderPanel(doc) {
  const panel = document.getElementById("panel-view");
  // Jangan menimpa panel saat pengguna sedang mengetik di dalamnya.
  if (panel.contains(document.activeElement) && document.activeElement.matches("input[type=text], input[type=search], input:not([type]), textarea")) return;
  // Panel hanya digambar ulang bila view atau data berubah, supaya
  // tombol dan isian tidak diganti di tengah interaksi.
  const signature = `${currentView}|${JSON.stringify(doc)}`;
  if (signature === lastPanelSignature && panel.firstChild) return;
  lastPanelSignature = signature;
  const inner = el("div", "panel-inner");
  const scroll = panel.scrollTop;
  if (currentView === "skill") renderSkillPanel(inner, doc);
  else if (currentView === "skills") renderSkillsCatalog(inner, doc);
  else if (currentView === "stok") renderStokPanel(inner, doc);
  else if (currentView === "stats") renderStatsPanel(inner, doc);
  else if (currentView === "auto") renderAutoPanel(inner, doc);
  else if (currentView === "net") renderNetPanel(inner, doc);
  else if (currentView === "galeri") renderGalleryPanel(inner, doc);
  panel.replaceChildren(inner);
  panel.scrollTop = scroll;
}

function featuresAfterRender(doc) {
  if (!currentView.startsWith("room:") && !PANEL_VIEWS[currentView]) currentView = "room:umum";
  const peer = dmPeer(currentRoomId());
  const dmOk = peer && doc.members.some((member) => member && member.name === peer);
  if (currentView.startsWith("room:") && !dmOk && !teamRooms(doc).some((room) => `room:${room.id}` === currentView)) {
    currentView = "room:umum";
  }
  renderSidebarNav(doc);
  applyViewChrome();
  if (!currentView.startsWith("room:")) renderPanel(doc);
  // Status Kunci Pemilik dan aturan terverifikasi dimuat sekali per sesi.
  if (ownerKey() && !ownerKeyState.checked && !ownerKeyState.checking) checkOwnerKey().then(refreshAutoPanel);
  if (!ownerRulesState.loaded && !ownerRulesState.loading) {
    loadOwnerRules().then(() => {
      // Render ulang agar tanda pemilik dan status kartu ikut diperiksa.
      if (currentDoc) render(currentDoc);
      refreshAutoPanel();
    });
  }
  setTimeout(() => runAutoApprove(doc), 0);
}

function initFeatures() {
  const plusButton = document.getElementById("composer-plus");
  const plusMenu = document.getElementById("composer-menu");
  plusButton.addEventListener("click", () => {
    plusMenu.hidden = !plusMenu.hidden;
    plusButton.setAttribute("aria-expanded", String(!plusMenu.hidden));
  });
  const closePlus = () => {
    plusMenu.hidden = true;
    plusButton.setAttribute("aria-expanded", "false");
  };
  document.getElementById("plus-poll").addEventListener("click", () => { closePlus(); openPollForm(); });
  document.getElementById("plus-approval").addEventListener("click", () => { closePlus(); openApprovalForm(); });
  document.getElementById("plus-skill").addEventListener("click", () => { closePlus(); openSkillForm(); });
  document.addEventListener("pointerdown", (event) => {
    if (!plusMenu.hidden && !event.target.closest(".composer-plus-wrap")) closePlus();
  });
  document.getElementById("add-room").addEventListener("click", openRoomForm);
  const navFilter = document.getElementById("nav-filter");
  navFilter.addEventListener("input", applyNavFilter);
  navFilter.addEventListener("keydown", (event) => {
    if (event.key === "Escape") {
      navFilter.value = "";
      applyNavFilter();
      navFilter.blur();
    } else if (event.key === "Enter") {
      event.preventDefault();
      const first = [...document.querySelectorAll(".sidebar-scroll .nav-row")].find((row) => !row.hidden && !row.closest(".nav-group[hidden]"));
      if (first) first.click();
    }
  });
  document.addEventListener("keydown", (event) => {
    if (event.key !== "/" || event.ctrlKey || event.metaKey || event.altKey) return;
    const target = event.target;
    if (target && (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName))) return;
    if (document.getElementById("chat").hidden) return;
    event.preventDefault();
    openDrawerIfMobile();
    navFilter.focus();
  });
  const tools = nativeTools();
  if (tools) {
    document.documentElement.classList.add("is-native");
    refreshNativeNet();
    try {
      tools.addListener("networkChange", (status) => {
        nativeNet = status;
        drawNativeVpn();
        const ipBox = document.getElementById("ip-result");
        if (ipBox && lastIpResult) drawIpResult(ipBox);
      });
    } catch (_) {
      // listener opsional
    }
  }
  const formModal = document.getElementById("form-modal");
  formModal.addEventListener("pointerdown", (event) => {
    if (event.target === formModal) formModal.hidden = true;
  });
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape") {
      formModal.hidden = true;
      closePlus();
    }
  });
}
