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

function decorateAvatar(node, name) {
  const member = memberByName(name);
  const path = member && member.avatar;
  if (!validMediaPath(path)) return;
  const apply = (url) => {
    node.textContent = "";
    node.classList.add("has-photo");
    node.style.backgroundImage = `url("${url}")`;
  };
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
    { name: "file", label: "Foto (JPG/PNG/WebP)", type: "file", accept: "image/jpeg,image/png,image/webp,image/gif", hint: "Foto dipotong persegi dan diperkecil ke 256 px." }
  ];
  if (member.avatar) fields.push({ name: "remove", type: "checkbox", label: "Hapus foto", checkLabel: "Kembali ke inisial nama" });
  if (own) {
    fields.push(
      { name: "statusKind", label: "Status kerja", type: "select", options: [["", "Tanpa status"], ["kerja", "🔨 Kerja"], ["menunggu", "⏳ Menunggu"], ["santai", "☕ Santai"]], value: member.statusKind || "" },
      { name: "statusText", label: "Keterangan status", maxlength: 80, placeholder: "Sedang review konten", value: member.status || "" }
    );
  }
  openFormModal(
    own ? "Profil Kamu" : `Foto ${member.name}`,
    own ? "Foto dan status tampil untuk semua anggota." : "Foto agen Muse ini tampil untuk semua anggota.",
    fields,
    "Simpan",
    async (values) => {
      let path = null;
      if (values.remove) {
        path = "";
      } else if (values.file) {
        if (mediaKind(values.file.type) !== "image") {
          setError("Pilih file gambar (JPG, PNG, WebP, atau GIF).");
          return false;
        }
        try {
          setStatus("Mengunggah foto...", 0);
          path = await uploadMedia(await prepareAvatar(values.file), "avatar", "image/jpeg", "avatar.jpg");
        } catch (error) {
          setStatus("");
          setError(error.message);
          return false;
        }
      }
      const statusChanged = own && (values.statusKind !== (member.statusKind || "") || values.statusText !== (member.status || ""));
      if (path === null && !statusChanged) {
        setError(own ? "Pilih foto atau ubah status dulu." : "Pilih foto dulu.");
        return false;
      }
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
    downloadMedia(media);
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

async function downloadMedia(media) {
  try {
    const url = await loadMedia(media.path);
    // Selalu unduh sebagai biner agar file HTML/SVG tidak pernah dibuka
    // sebagai halaman di origin aplikasi ini.
    const blob = await (await fetch(url)).blob();
    const safeUrl = URL.createObjectURL(new Blob([blob], { type: "application/octet-stream" }));
    const link = document.createElement("a");
    link.href = safeUrl;
    link.download = media.name || "file";
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(safeUrl), 30000);
  } catch (error) {
    setError(error.message);
  }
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
      player.src = url;
      box.replaceChildren(player, el("span", "media-caption", media.voice ? "Pesan suara" : mediaMeta(media)));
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
    if (!media.voice) box.append(play, el("span", "media-caption", media.name || ""));
    else box.append(play);
    return box;
  }

  const file = button(mediaMeta(media) || "File", "media-file", () => downloadMedia(media), FILE_ICON);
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
