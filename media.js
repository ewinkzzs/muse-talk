"use strict";

// Foto profil dan media chat. File disimpan di Supabase Storage (bucket
// privat "muse-media", lihat setup-media.sql); dokumen museBridge hanya
// menyimpan path-nya. File yang sudah diunduh disimpan di Cache API
// supaya tidak diunduh ulang (hemat egress).

const MEDIA_BUCKET = "muse-media";
const MEDIA_CACHE = "musetalk-media-v1";
const MAX_MEDIA_BYTES = 20 * 1024 * 1024;
const IMAGE_MAX_DIM = 2048;
const IMAGE_SHRINK_BYTES = 1024 * 1024;
const AVATAR_DIM = 256;
// Hanya gambar raster yang ditampilkan langsung; SVG bisa berisi skrip,
// jadi diperlakukan sebagai file biasa.
const INLINE_IMAGE_RE = /^image\/(jpeg|png|webp|gif|avif|bmp)$/i;
const ATTACH_ICON = '<path d="m21.44 11.05-9.19 9.19a6 6 0 0 1-8.49-8.49l8.57-8.57A4 4 0 1 1 18 8.84l-8.59 8.57a2 2 0 0 1-2.83-2.83l8.49-8.48"/>';
const FILE_ICON = '<path d="M14.5 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7.5L14.5 2z"/><polyline points="14 2 14 8 20 8"/>';
const PLAY_ICON = '<polygon points="6 3 20 12 6 21 6 3"/>';
const DOWNLOAD_ICON = '<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" x2="12" y1="15" y2="3"/>';

const mediaUrls = new Map();
const mediaLoading = new Map();
let pendingMedia = null;

function mediaKind(mime) {
  const type = String(mime || "").toLowerCase();
  if (INLINE_IMAGE_RE.test(type)) return "image";
  if (type.startsWith("video/")) return "video";
  if (type.startsWith("audio/")) return "audio";
  return "file";
}

function mediaLabel(media) {
  if (media && media.voice) return "Pesan suara";
  return { image: "Foto", video: "Video", audio: "Audio", file: "File" }[mediaKind(media && media.mime)];
}

// Teks ringkas pesan untuk kutipan, notifikasi, pencarian, dan salin.
function messagePreviewText(message) {
  const text = String((message && message.text) || "");
  if (!message || !message.media) return text;
  const label = message.media.voice
    ? `[Pesan suara ${formatDuration((message.media.duration || 0) * 1000)}]`
    : `[${mediaLabel(message.media)}${message.media.name ? `: ${message.media.name}` : ""}]`;
  return text ? `${label} ${text}` : label;
}

function storageObjectUrl(path) {
  const encoded = String(path).split("/").map(encodeURIComponent).join("/");
  return `${config.url}/storage/v1/object/authenticated/${MEDIA_BUCKET}/${encoded}`;
}

function storageHeaders() {
  const result = { ...headers() };
  delete result["Content-Type"];
  return result;
}

function validMediaPath(path) {
  return typeof path === "string" && /^(chat|avatar)\/[A-Za-z0-9._\/-]{1,200}$/.test(path) && !path.includes("..");
}

async function storageError(response) {
  let detail = "";
  try {
    const body = await response.json();
    detail = String(body.message || body.error || "");
  } catch (_) {
    detail = "";
  }
  if (/bucket not found/i.test(detail) || response.status === 404) {
    return "Penyimpanan media belum disiapkan. Jalankan setup-media.sql di Supabase SQL Editor.";
  }
  if (response.status === 413 || /maximum allowed size|too large/i.test(detail)) {
    return "File terlalu besar untuk penyimpanan Supabase (maks 20 MB).";
  }
  if (response.status === 401 || response.status === 403 || /row-level security|policy/i.test(detail)) {
    return "Supabase menolak file. Jalankan ulang setup-media.sql untuk memasang policy media.";
  }
  return `Gagal menyimpan file (error ${response.status}${detail ? `: ${detail}` : ""}).`;
}

function slugName(value) {
  return String(value || "anggota").normalize("NFKD").replace(/[^A-Za-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 32) || "anggota";
}

function extensionFor(mime, name) {
  const fromName = String(name || "").match(/\.([A-Za-z0-9]{1,8})$/);
  const known = {
    "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp", "image/gif": "gif",
    "video/mp4": "mp4", "video/webm": "webm", "audio/mpeg": "mp3", "audio/ogg": "ogg",
    "audio/webm": "webm", "application/pdf": "pdf"
  };
  return (known[String(mime).toLowerCase()] || (fromName ? fromName[1] : "bin")).toLowerCase();
}

async function uploadMedia(blob, folder, mime, name) {
  const month = new Date().toISOString().slice(0, 7);
  const random = Math.floor(Math.random() * 0xffffff).toString(16).padStart(6, "0");
  const path = `${folder}/${month}/${slugName(config.name)}-${Date.now()}-${random}.${extensionFor(mime, name)}`;
  const encoded = path.split("/").map(encodeURIComponent).join("/");
  let response;
  try {
    response = await fetch(`${config.url}/storage/v1/object/${MEDIA_BUCKET}/${encoded}`, {
      method: "POST",
      headers: { ...storageHeaders(), "Content-Type": mime || "application/octet-stream", "x-upsert": "false", "cache-control": "31536000" },
      body: blob
    });
  } catch (_) {
    throw new Error("Server Supabase tidak terjangkau saat mengunggah file.");
  }
  if (!response.ok) throw new Error(await storageError(response));
  rememberMediaBlob(path, blob);
  return path;
}

function rememberMediaBlob(path, blob) {
  const url = URL.createObjectURL(blob);
  mediaUrls.set(path, url);
  if ("caches" in window) {
    caches.open(MEDIA_CACHE)
      .then((cache) => cache.put(storageObjectUrl(path), new Response(blob, { headers: { "Content-Type": blob.type || "application/octet-stream" } })))
      .catch(() => {});
  }
}

// Unduh satu file (sekali per path), cek Cache API dulu.
function loadMedia(path) {
  if (!validMediaPath(path)) return Promise.reject(new Error("Path media tidak valid."));
  if (mediaUrls.has(path)) return Promise.resolve(mediaUrls.get(path));
  if (mediaLoading.has(path)) return mediaLoading.get(path);
  const task = (async () => {
    const url = storageObjectUrl(path);
    let cache = null;
    if ("caches" in window) {
      try {
        cache = await caches.open(MEDIA_CACHE);
        const hit = await cache.match(url);
        if (hit) {
          const objectUrl = URL.createObjectURL(await hit.blob());
          mediaUrls.set(path, objectUrl);
          return objectUrl;
        }
      } catch (_) {
        cache = null;
      }
    }
    let response;
    try {
      response = await fetch(url, { headers: storageHeaders() });
    } catch (_) {
      throw new Error("Media tidak bisa diunduh. Periksa koneksi internet.");
    }
    if (!response.ok) throw new Error(await storageError(response));
    const blob = await response.blob();
    if (cache) cache.put(url, new Response(blob, { headers: { "Content-Type": blob.type || "application/octet-stream" } })).catch(() => {});
    const objectUrl = URL.createObjectURL(blob);
    mediaUrls.set(path, objectUrl);
    return objectUrl;
  })();
  mediaLoading.set(path, task);
  task.catch(() => {}).finally(() => mediaLoading.delete(path));
  return task;
}

function decodeImage(file) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const image = new Image();
    image.onload = () => resolve({ image, url });
    image.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error("Gambar tidak bisa dibaca."));
    };
    image.src = url;
  });
}

function canvasBlob(canvas, quality) {
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error("Gambar gagal dikompres."))), "image/jpeg", quality);
  });
}

// Perkecil foto besar jadi JPEG supaya hemat penyimpanan dan kuota.
async function prepareImage(file) {
  const { image, url } = await decodeImage(file);
  try {
    const width = image.naturalWidth;
    const height = image.naturalHeight;
    const scale = Math.min(1, IMAGE_MAX_DIM / Math.max(width, height));
    const needsShrink = scale < 1 || file.size > IMAGE_SHRINK_BYTES;
    if (!needsShrink || /gif/i.test(file.type)) {
      return { blob: file, mime: file.type, width, height };
    }
    const canvas = document.createElement("canvas");
    canvas.width = Math.round(width * scale);
    canvas.height = Math.round(height * scale);
    const context = canvas.getContext("2d");
    context.fillStyle = "#ffffff";
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.drawImage(image, 0, 0, canvas.width, canvas.height);
    const blob = await canvasBlob(canvas, 0.85);
    if (blob.size >= file.size) return { blob: file, mime: file.type, width, height };
    return { blob, mime: "image/jpeg", width: canvas.width, height: canvas.height };
  } finally {
    URL.revokeObjectURL(url);
  }
}

// Foto profil: potong persegi di tengah, 256x256 JPEG.
async function prepareAvatar(file) {
  const { image, url } = await decodeImage(file);
  try {
    const side = Math.min(image.naturalWidth, image.naturalHeight);
    const canvas = document.createElement("canvas");
    canvas.width = AVATAR_DIM;
    canvas.height = AVATAR_DIM;
    const context = canvas.getContext("2d");
    context.fillStyle = "#ffffff";
    context.fillRect(0, 0, AVATAR_DIM, AVATAR_DIM);
    context.drawImage(
      image,
      (image.naturalWidth - side) / 2, (image.naturalHeight - side) / 2, side, side,
      0, 0, AVATAR_DIM, AVATAR_DIM
    );
    return canvasBlob(canvas, 0.85);
  } finally {
    URL.revokeObjectURL(url);
  }
}

async function uploadPendingMedia() {
  if (!pendingMedia) return null;
  if (pendingMedia.uploaded) return pendingMedia.uploaded;
  const file = pendingMedia.file;
  let prepared = { blob: file, mime: file.type || "application/octet-stream" };
  if (mediaKind(file.type) === "image") prepared = await prepareImage(file);
  if (prepared.blob.size > MAX_MEDIA_BYTES) throw new Error("File lebih dari 20 MB. Kirim tautan saja untuk file besar.");
  const path = await uploadMedia(prepared.blob, "chat", prepared.mime, file.name);
  const media = {
    path,
    name: String(file.name || "file").slice(0, 120),
    mime: prepared.mime || "application/octet-stream",
    size: prepared.blob.size
  };
  if (prepared.width && prepared.height) {
    media.w = prepared.width;
    media.h = prepared.height;
  }
  if (pendingMedia.voice) {
    media.voice = true;
    media.duration = pendingMedia.voice.duration;
  }
  pendingMedia.uploaded = media;
  return media;
}

// ------------------------------------------------------------ avatar

function memberByName(name) {
  return (currentMembers || []).find((member) => member && member.name === name) || null;
}

// ------------------------------------------------ avatar siap pakai
// Disimpan di anggota sebagai "preset:<id>", digambar di perangkat
// (tanpa unggah). Ikon garis gaya Lucide (lisensi ISC).
const MUSE_AVATARS = [
  { id: "asisten", label: "Asisten", colors: ["#25D366", "#128C7E"], icon: '<path d="M9.94 14.06A2 2 0 0 0 8.5 12.62l-6.14-1.58a.5.5 0 0 1 0-.96L8.5 8.5a2 2 0 0 0 1.44-1.44l1.58-6.14a.5.5 0 0 1 .96 0l1.58 6.14a2 2 0 0 0 1.44 1.44l6.14 1.58a.5.5 0 0 1 0 .96L15.5 12.62a2 2 0 0 0-1.44 1.44l-1.58 6.14a.5.5 0 0 1-.96 0z"/>' },
  { id: "kreator", label: "Kreator", colors: ["#FF7A59", "#E8505B"], icon: '<path d="M14.5 4h-5L7 7H4a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V9a2 2 0 0 0-2-2h-3z"/><circle cx="12" cy="13" r="3"/>' },
  { id: "video", label: "Video", colors: ["#0EA5E9", "#0369A1"], icon: '<path d="M20.2 6 3 11l-.9-2.4c-.3-1.1.3-2.2 1.3-2.5l13.5-4c1.1-.3 2.2.3 2.5 1.3Z"/><path d="m6.2 5.3 3.1 3.9"/><path d="m12.4 3.4 3.1 4"/><path d="M3 11h18v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z"/>' },
  { id: "marketing", label: "Marketing", colors: ["#F59E0B", "#C2410C"], icon: '<path d="m3 11 18-5v12L3 14v-3z"/><path d="M11.6 16.8a3 3 0 1 1-5.8-1.6"/>' },
  { id: "desain", label: "Desain", colors: ["#A855F7", "#6366F1"], icon: '<circle cx="13.5" cy="6.5" r="1"/><circle cx="17.5" cy="10.5" r="1"/><circle cx="8.5" cy="7.5" r="1"/><circle cx="6.5" cy="12.5" r="1"/><path d="M12 2C6.5 2 2 6.5 2 12s4.5 10 10 10c.93 0 1.65-.75 1.65-1.69 0-.44-.18-.84-.44-1.13-.29-.29-.44-.65-.44-1.13a1.64 1.64 0 0 1 1.67-1.67h2c3.05 0 5.55-2.5 5.55-5.55C21.97 6.01 17.46 2 12 2z"/>' },
  { id: "penulis", label: "Penulis", colors: ["#14B8A6", "#0F766E"], icon: '<path d="M12 20h9"/><path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4Z"/>' },
  { id: "data", label: "Data", colors: ["#3B82F6", "#1D4ED8"], icon: '<path d="M3 3v18h18"/><path d="M18 17V9"/><path d="M13 17V5"/><path d="M8 17v-3"/>' },
  { id: "sosmed", label: "Sosmed", colors: ["#F43F5E", "#BE123C"], icon: '<path d="M19 14c1.49-1.46 3-3.21 3-5.5A5.5 5.5 0 0 0 16.5 3c-1.76 0-3 .5-4.5 2-1.5-1.5-2.74-2-4.5-2A5.5 5.5 0 0 0 2 8.5c0 2.3 1.5 4.05 3 5.5l7 7Z"/>' },
  { id: "musik", label: "Musik", colors: ["#EC4899", "#8B5CF6"], icon: '<path d="M9 18V5l12-2v13"/><circle cx="6" cy="18" r="3"/><circle cx="18" cy="16" r="3"/>' },
  { id: "layanan", label: "Layanan", colors: ["#10B981", "#047857"], icon: '<path d="M3 14h3a2 2 0 0 1 2 2v3a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-7a9 9 0 0 1 18 0v7a2 2 0 0 1-2 2h-1a2 2 0 0 1-2-2v-3a2 2 0 0 1 2-2h3"/>' },
  { id: "ide", label: "Ide", colors: ["#FBBF24", "#D97706"], icon: '<path d="M15 14c.2-1 .7-1.7 1.5-2.5 1-.9 1.5-2.2 1.5-3.5A6 6 0 0 0 6 8c0 1 .2 2.2 1.5 3.5.7.7 1.3 1.5 1.5 2.5"/><path d="M9 18h6"/><path d="M10 22h4"/>' },
  { id: "riset", label: "Riset", colors: ["#06B6D4", "#0E7490"], icon: '<circle cx="11" cy="11" r="8"/><path d="m21 21-4.3-4.3"/>' },
  { id: "growth", label: "Growth", colors: ["#8B5CF6", "#4C1D95"], icon: '<path d="M4.5 16.5c-1.5 1.26-2 5-2 5s3.74-.5 5-2c.71-.84.7-2.13-.09-2.91a2.18 2.18 0 0 0-2.91-.09z"/><path d="m12 15-3-3a22 22 0 0 1 2-3.95A12.88 12.88 0 0 1 22 2c0 2.72-.78 7.5-6 11a22.35 22.35 0 0 1-4 2z"/><path d="M9 12H4s.55-3.03 2-4c1.62-1.08 5 0 5 0"/><path d="M12 15v5s3.03-.55 4-2c1.08-1.62 0-5 0-5"/>' },
  { id: "toko", label: "Toko", colors: ["#F97316", "#B91C1C"], icon: '<path d="M6 2 3 6v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V6l-3-4Z"/><path d="M3 6h18"/><path d="M16 10a4 4 0 0 1-8 0"/>' },
  { id: "jadwal", label: "Jadwal", colors: ["#6366F1", "#3730A3"], icon: '<rect width="18" height="18" x="3" y="4" rx="2"/><path d="M16 2v4"/><path d="M8 2v4"/><path d="M3 10h18"/><path d="M8 14h.01"/><path d="M12 14h.01"/><path d="M16 14h.01"/><path d="M8 18h.01"/><path d="M12 18h.01"/>' },
  { id: "robot", label: "Robot", colors: ["#64748B", "#1E293B"], icon: '<path d="M12 8V4H8"/><rect width="16" height="12" x="4" y="8" rx="2"/><path d="M2 14h2"/><path d="M20 14h2"/><path d="M15 13v2"/><path d="M9 13v2"/>' }
];
const presetAvatarCache = new Map();

function presetAvatarUrl(value) {
  const match = typeof value === "string" && value.match(/^preset:([a-z0-9-]{2,24})$/);
  const preset = match && MUSE_AVATARS.find((item) => item.id === match[1]);
  if (!preset) return "";
  if (!presetAvatarCache.has(preset.id)) {
    const [from, to] = preset.colors;
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${from}"/><stop offset="1" stop-color="${to}"/></linearGradient></defs><rect width="64" height="64" fill="url(#g)"/><circle cx="54" cy="8" r="22" fill="#fff" fill-opacity=".14"/><circle cx="6" cy="62" r="16" fill="#000" fill-opacity=".08"/><g transform="translate(17 17) scale(1.25)" fill="none" stroke="#fff" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round">${preset.icon}</g></svg>`;
    presetAvatarCache.set(preset.id, `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`);
  }
  return presetAvatarCache.get(preset.id);
}

// Pilihan foto profil: inisial, avatar siap pakai, foto sekarang, atau unggah.
// Nilai di input tersembunyi: "", "preset:<id>", path foto lama, atau "upload".
function buildAvatarPicker(wrap, input, field) {
  input.dataset.avatarPicker = "1";
  const grid = el("div", "avatar-picker");
  grid.setAttribute("role", "radiogroup");
  const file = el("input");
  file.type = "file";
  file.accept = "image/jpeg,image/png,image/webp,image/gif";
  file.hidden = true;
  const options = [];
  const select = (value) => {
    input.value = value;
    for (const option of options) {
      const on = option.dataset.value === value;
      option.classList.toggle("selected", on);
      option.setAttribute("aria-checked", String(on));
    }
  };
  const addOption = (value, label, swatch) => {
    const option = el("button", "avatar-option");
    option.type = "button";
    option.dataset.value = value;
    option.setAttribute("role", "radio");
    option.title = label;
    option.append(swatch, el("span", "avatar-name", label));
    option.addEventListener("click", () => {
      if (value === "upload" && !input._avatarFile) {
        file.click();
        return;
      }
      select(value);
    });
    options.push(option);
    grid.append(option);
    return option;
  };
  const initial = el("span", "avatar-swatch swatch-initial", field.initials || "Aa");
  addOption("", "Inisial", initial);
  const current = field.value || "";
  if (current && !current.startsWith("preset:") && validMediaPath(current)) {
    const swatch = el("span", "avatar-swatch");
    loadMedia(current).then((url) => { swatch.style.backgroundImage = `url("${url}")`; }).catch(() => {});
    addOption(current, "Foto sekarang", swatch);
  }
  for (const preset of MUSE_AVATARS) {
    const swatch = el("span", "avatar-swatch");
    swatch.style.backgroundImage = `url("${presetAvatarUrl(`preset:${preset.id}`)}")`;
    addOption(`preset:${preset.id}`, preset.label, swatch);
  }
  const uploadSwatch = el("span", "avatar-swatch swatch-upload");
  uploadSwatch.innerHTML = iconSvg(UI_ICONS.upload);
  const uploadOption = addOption("upload", "Unggah", uploadSwatch);
  uploadOption.addEventListener("dblclick", () => file.click());
  file.addEventListener("change", () => {
    const chosen = file.files[0];
    if (!chosen) return;
    if (mediaKind(chosen.type) !== "image") {
      setError("Pilih file gambar (JPG, PNG, WebP, atau GIF).");
      return;
    }
    input._avatarFile = chosen;
    if (uploadSwatch._url) URL.revokeObjectURL(uploadSwatch._url);
    uploadSwatch._url = URL.createObjectURL(chosen);
    uploadSwatch.innerHTML = "";
    uploadSwatch.classList.remove("swatch-upload");
    uploadSwatch.style.backgroundImage = `url("${uploadSwatch._url}")`;
    uploadOption.querySelector(".avatar-name").textContent = "Foto baru";
    select("upload");
  });
  wrap.append(grid, file);
  select(options.some((option) => option.dataset.value === current) ? current : "");
}

// Simpan pilihan avatar: kembalikan nilai baru untuk member.avatar
// ("" = inisial), atau null bila gagal / tidak berubah.
async function resolveAvatarChoice(choice, previous) {
  if (!choice || choice.choice === undefined) return null;
  if (choice.choice === "upload") {
    if (!choice.file) {
      setError("Pilih foto yang mau diunggah dulu.");
      return null;
    }
    setStatus("Mengunggah foto...", 0);
    return uploadMedia(await prepareAvatar(choice.file), "avatar", "image/jpeg", "avatar.jpg");
  }
  if (choice.choice === (previous || "")) return null;
  return choice.choice;
}

function decorateAvatar(node, name) {
  const member = memberByName(name);
  const path = member && member.avatar;
  const apply = (url) => {
    node.textContent = "";
    node.classList.add("has-photo");
    node.style.backgroundImage = `url("${url}")`;
  };
  const preset = presetAvatarUrl(path);
  if (preset) {
    apply(preset);
    return;
  }
  if (!validMediaPath(path)) return;
  if (mediaUrls.has(path)) {
    apply(mediaUrls.get(path));
    return;
  }
  loadMedia(path).then(apply).catch(() => {});
}

function canEditAvatar(member) {
  return Boolean(config && member && (member.name === config.name || /muse/i.test(member.role || "")));
}

function openAvatarForm(member) {
  if (!canEditAvatar(member)) return;
  const own = member.name === config.name;
  const fields = [
    { name: "avatar", label: "Foto profil", type: "avatar", value: member.avatar || "", initials: initials(member.name),
      hint: own ? "Pilih gambar siap pakai atau unggah foto (dipotong persegi 256 px)."
        : "Pilih gambar siap pakai, atau unggah foto profil resmi Muse ini dari muse.ai." }
  ];
  if (own) {
    fields.push(
      { name: "statusKind", label: "Status kerja", type: "select", options: [["", "Tanpa status"], ["kerja", "🔨 Kerja"], ["menunggu", "⏳ Menunggu"], ["santai", "☕ Santai"]], value: member.statusKind || "" },
      { name: "statusText", label: "Keterangan status", maxlength: 80, placeholder: "Sedang review konten", value: member.status || "" }
    );
  }
  openFormModal(
    own ? "Profil Kamu" : `Profil ${member.name}`,
    own ? "Foto dan status tampil untuk semua anggota." : "Foto tampil untuk semua anggota.",
    fields,
    "Simpan",
    async (values) => {
      let path = null;
      try {
        path = await resolveAvatarChoice(values.avatar, member.avatar);
      } catch (error) {
        setStatus("");
        setError(error.message);
        return false;
      }
      if (values.avatar && values.avatar.choice === "upload" && path === null) return false;
      const statusChanged = own && (values.statusKind !== (member.statusKind || "") || values.statusText !== (member.status || ""));
      if (path === null && !statusChanged) return true;
      if (statusChanged && values.statusKind && !values.statusText) {
        setError("Isi keterangan status, misalnya \"Sedang review konten\".");
        return false;
      }
      if (path !== null) {
        await teamWrite({
          apply(doc) {
            const target = doc.members.find((item) => item && item.name === member.name);
            if (!target) return;
            if (path) target.avatar = path;
            else delete target.avatar;
          },
          verify(doc) {
            const target = doc.members.find((item) => item && item.name === member.name);
            return Boolean(target) && (path ? target.avatar === path : !target.avatar);
          }
        }, path ? "Foto profil disimpan." : "Foto profil dihapus.");
      }
      if (statusChanged) await saveOwnStatus(values.statusKind, values.statusKind ? values.statusText : "");
      return true;
    }
  );
  if (!own && /muse/i.test(member.role || "")) {
    const form = document.getElementById("form-modal-form");
    const extras = el("div", "form-extra-row");
    if (member.token) {
      extras.append(button("Prompt pemasangan", "btn-secondary form-extra-btn", () => showMusePrompt(member), UI_ICONS.clipboard));
    }
    extras.append(button("Prompt pembaruan", "btn-secondary form-extra-btn", () => showMuseUpdatePrompt(member), UI_ICONS.refresh));
    form.querySelector(".rename-actions").before(extras);
  }
}

// ------------------------------------------------------- tampilan media

function openLightbox(url, media) {
  const backdrop = el("div", "media-lightbox");
  backdrop.setAttribute("role", "dialog");
  backdrop.setAttribute("aria-label", media.name || "Foto");
  const image = el("img", "media-lightbox-img");
  image.src = url;
  image.alt = media.name || "Foto";
  const bar = el("div", "media-lightbox-bar");
  const save = button("Unduh", "btn-secondary compact", (event) => {
    event.stopPropagation();
    downloadMedia(media, save);
  }, DOWNLOAD_ICON);
  const close = button("Tutup", "btn-secondary compact", () => backdrop.remove());
  bar.append(save, close);
  backdrop.append(image, bar);
  const onKey = (event) => {
    if (event.key === "Escape") backdrop.remove();
  };
  backdrop.addEventListener("click", (event) => {
    if (event.target === backdrop) backdrop.remove();
  });
  document.addEventListener("keydown", onKey);
  new MutationObserver((_, observer) => {
    if (!backdrop.isConnected) {
      document.removeEventListener("keydown", onKey);
      observer.disconnect();
    }
  }).observe(document.body, { childList: true });
  document.body.append(backdrop);
  close.focus();
}

// Nama file unduhan: pakai nama asli, tambah ekstensi bila tidak ada.
function downloadName(media) {
  const name = String(media.name || "").trim() || `${mediaLabel(media).toLowerCase()}-ruang-muse`;
  return /\.[A-Za-z0-9]{1,8}$/.test(name) ? name : `${name}.${extensionFor(media.mime, name)}`;
}

function blobChunkBase64(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).slice(String(reader.result).indexOf(",") + 1));
    reader.onerror = () => reject(new Error("File tidak bisa dibaca."));
    reader.readAsDataURL(blob);
  });
}

// WebView Android mengabaikan <a download> dan URL blob:, jadi di aplikasi
// file dikirim ke kode native per potongan lalu disimpan ke Download.
async function saveToDownloadsNative(tools, blob, media) {
  const CHUNK = 768 * 1024; // kelipatan 3: tiap potongan base64 utuh
  const { id } = await tools.saveStart({ name: downloadName(media), mime: media.mime || blob.type || "application/octet-stream" });
  try {
    for (let offset = 0; offset < blob.size; offset += CHUNK) {
      const data = await blobChunkBase64(blob.slice(offset, offset + CHUNK));
      await tools.saveChunk({ id, data });
      if (blob.size > CHUNK * 2) setStatus(`Menyimpan ${Math.min(100, Math.round(((offset + CHUNK) / blob.size) * 100))}%...`, 0);
    }
  } catch (error) {
    tools.saveCancel({ id }).catch(() => {});
    throw error;
  }
  const saved = await tools.saveFinish({ id });
  setStatus(`Tersimpan di ${saved.folder}: ${saved.name}`, 9000);
  const message = statusBox.querySelector(".toast-message");
  const open = button("Buka", "toast-action", () => {
    tools.openFile({ uri: saved.uri, mime: saved.mime }).catch((error) => setError(error.message || String(error)));
  });
  message.append(" ", open);
}

async function downloadMedia(media, trigger) {
  if (trigger) trigger.disabled = true;
  try {
    const url = await loadMedia(media.path);
    const blob = await (await fetch(url)).blob();
    const tools = typeof nativeTools === "function" ? nativeTools() : null;
    if (tools && typeof tools.saveStart === "function") {
      setStatus("Menyimpan ke Download...", 0);
      await saveToDownloadsNative(tools, blob, media);
      return;
    }
    // Browser: selalu unduh sebagai biner agar file HTML/SVG tidak pernah
    // dibuka sebagai halaman di origin aplikasi ini.
    const safeUrl = URL.createObjectURL(new Blob([blob], { type: "application/octet-stream" }));
    const link = document.createElement("a");
    link.href = safeUrl;
    link.download = downloadName(media);
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(safeUrl), 30000);
  } catch (error) {
    setStatus("");
    setError(`Gagal mengunduh: ${error.message || error}`);
  } finally {
    if (trigger) trigger.disabled = false;
  }
}

function mediaDownloadButton(media) {
  const save = button("Unduh", "media-download", (event) => {
    event.stopPropagation();
    downloadMedia(media, save);
  }, DOWNLOAD_ICON);
  save.title = `Unduh ${downloadName(media)}`;
  return save;
}

function mediaMeta(media) {
  return [media.name, formatBytes(media.size)].filter(Boolean).join(" · ");
}

function renderMediaBlock(media) {
  if (!media || !validMediaPath(media.path)) return null;
  const kind = mediaKind(media.mime);
  const box = el("div", `msg-media media-${kind}`);

  if (kind === "image") {
    const frame = el("button", "media-frame");
    frame.type = "button";
    frame.setAttribute("aria-label", `Buka foto ${media.name || ""}`.trim());
    if (media.w && media.h) frame.style.aspectRatio = `${media.w} / ${media.h}`;
    const image = el("img", "media-img");
    image.alt = media.name || "Foto";
    image.decoding = "async";
    frame.append(image);
    const show = (url) => {
      image.src = url;
      frame.classList.add("loaded");
    };
    if (mediaUrls.has(media.path)) show(mediaUrls.get(media.path));
    else loadMedia(media.path).then(show).catch((error) => {
      frame.classList.add("failed");
      frame.title = error.message;
      frame.append(el("span", "media-fail", "Foto gagal dimuat"));
    });
    frame.addEventListener("click", () => {
      if (frame.classList.contains("loaded")) openLightbox(image.src, media);
    });
    box.append(frame);
    return box;
  }

  if (kind === "video" || kind === "audio") {
    const mount = (url) => {
      const player = el(kind, "media-player");
      player.controls = true;
      player.preload = "metadata";
      // Menu "Download" bawaan pemutar tidak jalan di WebView APK (URL blob:);
      // sembunyikan, pakai tombol Unduh di bawahnya.
      player.setAttribute("controlsList", "nodownload");
      player.src = url;
      const foot = el("div", "media-foot");
      foot.append(el("span", "media-caption", media.voice ? "Pesan suara" : mediaMeta(media)), mediaDownloadButton(media));
      box.replaceChildren(player, foot);
      return player;
    };
    if (mediaUrls.has(media.path)) {
      mount(mediaUrls.get(media.path));
      return box;
    }
    // Video/audio baru diunduh saat diputar supaya hemat kuota.
    const playLabel = media.voice
      ? `Putar pesan suara · ${formatDuration((media.duration || 0) * 1000)}`
      : `Putar ${mediaLabel(media).toLowerCase()} · ${formatBytes(media.size)}`;
    const play = button(playLabel, "media-play", async () => {
      play.disabled = true;
      play.querySelector("span").textContent = "Memuat...";
      try {
        const player = mount(await loadMedia(media.path));
        player.play().catch(() => {});
      } catch (error) {
        play.disabled = false;
        play.querySelector("span").textContent = "Coba lagi";
        setError(error.message);
      }
    }, PLAY_ICON);
    const foot = el("div", "media-foot");
    if (!media.voice) foot.append(el("span", "media-caption", media.name || ""));
    foot.append(mediaDownloadButton(media));
    box.append(play, foot);
    return box;
  }

  const file = button(mediaMeta(media) || "File", "media-file", () => downloadMedia(media, file), FILE_ICON);
  file.title = "Unduh file";
  box.append(file);
  return box;
}

// ----------------------------------------------------- lampiran composer

function setPendingMedia(file) {
  clearPendingMedia();
  if (!file) return;
  if (file.size > MAX_MEDIA_BYTES && mediaKind(file.type) !== "image") {
    setError("File lebih dari 20 MB. Kirim tautan saja untuk file besar.");
    return;
  }
  pendingMedia = { file, preview: mediaKind(file.type) === "image" ? URL.createObjectURL(file) : "" };
  const bar = document.getElementById("attach-bar");
  const thumb = document.getElementById("attach-thumb");
  document.getElementById("attach-text").textContent = `${mediaLabel({ mime: file.type })}: ${file.name || "file"} · ${formatBytes(file.size)}`;
  thumb.hidden = !pendingMedia.preview;
  if (pendingMedia.preview) thumb.src = pendingMedia.preview;
  bar.hidden = false;
  document.getElementById("message").focus();
}

function clearPendingMedia() {
  if (pendingMedia && pendingMedia.preview) URL.revokeObjectURL(pendingMedia.preview);
  pendingMedia = null;
  const bar = document.getElementById("attach-bar");
  if (bar) bar.hidden = true;
  const input = document.getElementById("attach-input");
  if (input) input.value = "";
}

function initMedia() {
  const input = document.getElementById("attach-input");
  document.getElementById("attach-btn").addEventListener("click", () => input.click());
  input.addEventListener("change", () => setPendingMedia(input.files[0] || null));
  document.getElementById("attach-cancel").addEventListener("click", clearPendingMedia);
  // Tempel gambar dari clipboard langsung jadi lampiran.
  document.getElementById("message").addEventListener("paste", (event) => {
    const item = [...(event.clipboardData ? event.clipboardData.items : [])].find((entry) => entry.kind === "file");
    if (!item) return;
    const file = item.getAsFile();
    if (!file) return;
    event.preventDefault();
    setPendingMedia(file);
  });
}
