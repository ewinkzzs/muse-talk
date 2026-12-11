"use strict";

/*
 * Fitur tim Muse Talk Bridge: ruangan divisi, polling, approval izin,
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
// Sama dengan HARD_GUARD_RE di bridge_extra.py.
const HARD_GUARD_RE = /\b(bayar|pembayaran|payment|pay|transfer|checkout|purchase|beli|top[ -]?up|saldo|kartu kredit|credit card|rekening|hapus|delete|remove|drop|truncate|wipe|rm\s+-|password|passwd|kata sandi|sandi|pin|otp|kode verifikasi|verification code|2fa|one[- ]time)\b/i;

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

const PANEL_VIEWS = {
  skill: { title: "Transfer Skill", icon: '<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" x2="12" y1="15" y2="3"/>' },
  skills: { title: "Daftar Skill", icon: '<path d="M4 19.5v-15A2.5 2.5 0 0 1 6.5 2H20v20H6.5a2.5 2.5 0 0 1 0-5H20"/>' },
  stok: { title: "Stok Konten", icon: '<rect width="7" height="7" x="3" y="3" rx="1"/><rect width="7" height="7" x="14" y="3" rx="1"/><rect width="7" height="7" x="14" y="14" rx="1"/><rect width="7" height="7" x="3" y="14" rx="1"/>' },
  stats: { title: "Statistik Tim", icon: '<path d="M3 3v18h18"/><path d="M18 17V9"/><path d="M13 17V5"/><path d="M8 17v-3"/>' },
  auto: { title: "Auto Approve", icon: '<path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10"/><path d="m9 12 2 2 4-4"/>' },
  galeri: { title: "Galeri Media", icon: '<rect width="18" height="18" x="3" y="3" rx="2"/><circle cx="9" cy="9" r="2"/><path d="m21 15-3.09-3.09a2 2 0 0 0-2.82 0L6 21"/>' },
  net: { title: "Proxy, VPN & IP", icon: '<path d="M5 12.55a11 11 0 0 1 14.08 0"/><path d="M1.42 9a16 16 0 0 1 21.16 0"/><path d="M8.53 16.11a6 6 0 0 1 6.95 0"/><line x1="12" x2="12.01" y1="20" y2="20"/>' }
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
    { id: "umum", name: (doc && doc.roomName) || "Muse Talk", division: "" },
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
  if (isRoom) {
    const room = currentRoom();
    title.textContent = room.division ? `${room.name} · ${room.division}` : room.name;
  } else {
    title.textContent = (PANEL_VIEWS[currentView] || {}).title || "";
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
      const on = Boolean(doc.autoApprove && doc.autoApprove.enabled);
      row.append(el("span", `nav-pill${on ? " on" : ""}`, on ? "ON" : "OFF"));
    }
    row.addEventListener("click", () => setView(view));
    teamList.append(row);
  }
  renderDmNav(doc);
}

// ------------------------------------------------------------ modal formulir

function openFormModal(title, subtitle, fields, submitLabel, onSubmit) {
  const modal = document.getElementById("form-modal");
  const form = document.getElementById("form-modal-form");
  form.replaceChildren();
  const head = el("div", "login-brand");
  const logo = el("span", "brand-logo", "m");
  logo.setAttribute("aria-hidden", "true");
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
    group.append(wrap);
    if (field.hint) group.append(el("p", "login-hint", field.hint));
    form.append(group);
    inputs[field.name] = input;
  }

  const actions = el("div", "rename-actions");
  const cancel = button("Batal", "btn-secondary", () => { modal.hidden = true; });
  const submit = el("button", "login-submit", submitLabel);
  submit.type = "submit";
  actions.append(cancel, submit);
  form.append(actions);

  form.onsubmit = async (event) => {
    event.preventDefault();
    const values = {};
    for (const [name, input] of Object.entries(inputs)) {
      values[name] = input.type === "checkbox" ? input.checked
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
    const decision = autoDecision(currentDoc.autoApprove, config.name, values.cat, `${values.action} ${values.detail}`);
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

function decideApproval(message, status) {
  const note = status === "rejected" ? (window.prompt("Alasan menolak (opsional):", "") || "") : "";
  updateMessage(messageKey(message), (target) => {
    if (!target.approval || target.approval.status !== "pending") throw new Error("Izin ini sudah diputuskan.");
    target.approval = {
      ...target.approval,
      status,
      auto: false,
      decidedBy: config.name,
      decidedAt: new Date().toISOString(),
      ...(note ? { note: note.slice(0, 300) } : {})
    };
  }, (target) => target.approval && target.approval.status === status,
  status === "approved" ? "Izin disetujui." : "Izin ditolak.");
}

function renderApprovalCard(message) {
  const approval = message.approval || {};
  const status = approval.status || "pending";
  const card = el("div", `team-card approval-card approval-${status}`);
  const head = el("div", "team-card-head");
  head.append(el("span", "team-chip", `Minta izin · ${APPROVAL_CATEGORIES[approval.cat] || approval.cat || "Lainnya"}`));
  if (approval.guard || hardGuarded(approval.cat, `${approval.action} ${approval.detail}`)) {
    const guard = el("span", "team-chip chip-danger", "Pagar keras");
    guard.title = "Pembayaran, hapus data, password, dan OTP selalu wajib disetujui manual.";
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
  if (status === "pending") {
    if (message.from !== config.name) {
      const actions = el("div", "approval-actions");
      actions.append(
        button("Setuju", "approve-btn", () => decideApproval(message, "approved"), '<path d="M20 6 9 17l-5-5"/>'),
        button("Tolak", "reject-btn", () => decideApproval(message, "rejected"), '<path d="M18 6 6 18M6 6l12 12"/>')
      );
      foot.append(actions);
    } else {
      foot.append(el("span", "status-pill pill-wait", "Menunggu keputusan"));
    }
  } else {
    const label = status === "approved"
      ? (approval.auto ? "Disetujui otomatis" : `Disetujui ${approval.decidedBy || ""}`)
      : `Ditolak ${approval.decidedBy || ""}`;
    foot.append(el("span", `status-pill ${status === "approved" ? "pill-ok" : "pill-bad"}`, label.trim()));
    if (approval.decidedAt) foot.append(el("span", "turn-time", formatTime(approval.decidedAt)));
    if (approval.note) foot.append(el("span", "team-card-note", `"${approval.note}"`));
  }
  card.append(foot);
  return card;
}

// Saat web terbuka, kartu lama yang kini memenuhi aturan disetujui otomatis.
async function runAutoApprove(doc) {
  if (autoApproveRunning || busy || !doc.autoApprove || !doc.autoApprove.enabled) return;
  const due = doc.messages.filter((m) => m && m.kind === "approval" && m.approval &&
    m.approval.status === "pending" &&
    autoDecision(doc.autoApprove, m.from, m.approval.cat, `${m.approval.action} ${m.approval.detail}`).auto);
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
          const rules = docToUpdate.autoApprove;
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
  const rules = doc.autoApprove || {};
  const categories = rules.categories || {};
  const slots = rules.slots || {};

  const save = (mutate, message) => teamWrite({
    apply(docToUpdate) {
      const next = JSON.parse(JSON.stringify(docToUpdate.autoApprove || {}));
      next.categories = next.categories || {};
      next.slots = next.slots || {};
      mutate(next);
      for (const guard of HARD_GUARD) delete next.categories[guard];
      next.updatedBy = config.name;
      next.updatedAt = new Date().toISOString();
      docToUpdate.autoApprove = next;
    }
  }, message);

  const intro = el("section", "panel-card");
  const switchRow = el("label", "switch-row");
  const toggle = el("input");
  toggle.type = "checkbox";
  toggle.checked = Boolean(rules.enabled);
  toggle.addEventListener("change", () => save((next) => { next.enabled = toggle.checked; },
    toggle.checked ? "Mode Auto Approve aktif." : "Mode Auto Approve mati."));
  const switchText = el("span", "switch-text");
  switchText.append(el("strong", "", "Mode Auto Approve"),
    el("span", "", "Setujui kartu izin Muse otomatis per kategori dan per slot."));
  switchRow.append(switchText, toggle);
  intro.append(switchRow);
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
    input.disabled = guarded || !rules.enabled;
    input.addEventListener("change", () => save((next) => { next.categories[key] = input.checked; }, "Kategori disimpan."));
    const text = el("span", "", label);
    row.append(input, text);
    if (guarded) row.append(el("span", "team-chip chip-danger", "Pagar keras"));
    grid.append(row);
  }
  catCard.append(grid);
  catCard.append(el("p", "login-hint", "Pagar keras: pembayaran, hapus data, password, dan OTP selalu manual. Teks izin yang menyebut kata seperti bayar, transfer, hapus, delete, password, PIN, atau OTP juga dipaksa manual walau kategorinya aman."));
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
    input.disabled = !rules.enabled;
    input.addEventListener("change", () => save((next) => { next.slots[member.name] = input.checked; }, `Slot ${member.name} disimpan.`));
    row.append(input, avatar(member.name, 22, "", true), el("span", "", member.name), el("span", "toggle-sub", member.role || ""));
    slotGrid.append(row);
  }
  slotCard.append(slotGrid);
  slotCard.append(el("p", "login-hint", "Bridge Muse menerapkan aturan ini saat membuat kartu (bridge.sh izin). Saat web terbuka, kartu lama yang memenuhi aturan juga disetujui otomatis."));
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
        status === "approved" ? (approval.auto ? "Otomatis" : "Setuju") : status === "rejected" ? "Tolak" : "Menunggu"));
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
  const tile = (label, value) => {
    const node = el("div", "stat-tile");
    node.append(el("span", "stat-value mono", value), el("span", "stat-label", label));
    return node;
  };
  tiles.append(
    tile("Pesan 7 hari", recent.length),
    tile("Anggota aktif", perMember.size),
    tile("Polling", recent.filter((m) => m.kind === "poll").length),
    tile("Izin diputuskan", recent.filter((m) => m.kind === "approval" && m.approval && m.approval.status !== "pending").length),
    tile("Skill dikirim", recent.filter((m) => m.kind === "skill").length),
    tile("Stok tayang", doc.stok.filter((s) => s.status === "tayang" && Number(s.upd) >= since).length)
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
  group.append(el("span", "field-label", "Semua koneksi aplikasi Muse Talk di HP ini lewat proxy"));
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
