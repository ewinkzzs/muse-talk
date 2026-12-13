package com.musetalk.bridge;

import android.content.ContentResolver;
import android.content.ContentValues;
import android.content.Context;
import android.media.MediaScannerConnection;
import android.net.Uri;
import android.os.Build;
import android.os.Environment;
import android.provider.MediaStore;
import android.util.Base64;
import androidx.core.content.FileProvider;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.util.Locale;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;

/**
 * Simpan file dari WebView ke folder Download/Ruang Muse.
 *
 * WebView Android mengabaikan <a download> dan URL blob:, jadi isi file
 * dikirim dari JavaScript dalam potongan base64 (supaya video 20 MB tidak
 * menjadi satu string raksasa di jembatan JS), ditulis ke file sementara di
 * cache, lalu disalin ke Download lewat MediaStore (Android 10+) atau ke
 * folder Download publik (Android 9 ke bawah).
 */
final class FileSaver {
    static final String FOLDER = "Ruang Muse";
    private static final long MAX_BYTES = 200L * 1024 * 1024;

    private static final class Pending {
        final File temp;
        final String name;
        final String mime;
        long size;

        Pending(File temp, String name, String mime) {
            this.temp = temp;
            this.name = name;
            this.mime = mime;
        }
    }

    static final class Saved {
        final Uri uri;
        final String name;
        final String mime;
        final long size;

        Saved(Uri uri, String name, String mime, long size) {
            this.uri = uri;
            this.name = name;
            this.mime = mime;
            this.size = size;
        }
    }

    private static final ConcurrentHashMap<String, Pending> PENDING = new ConcurrentHashMap<>();

    private FileSaver() {}

    static String safeName(String name) {
        String clean = name == null ? "" : name.replaceAll("[\\\\/:*?\"<>|\\p{Cntrl}]", "_").trim();
        while (clean.startsWith(".")) clean = clean.substring(1);
        if (clean.isEmpty()) clean = "file";
        return clean.length() > 120 ? clean.substring(clean.length() - 120) : clean;
    }

    static String safeMime(String mime) {
        String m = mime == null ? "" : mime.trim().toLowerCase(Locale.ROOT);
        return m.matches("[a-z0-9.+-]+/[a-z0-9.+-]+") ? m : "application/octet-stream";
    }

    static String start(Context context, String name, String mime) throws IOException {
        File dir = new File(context.getCacheDir(), "unduhan");
        if (!dir.isDirectory() && !dir.mkdirs()) throw new IOException("Folder sementara tidak bisa dibuat");
        String id = UUID.randomUUID().toString();
        File temp = new File(dir, id + ".part");
        if (!temp.createNewFile()) throw new IOException("File sementara tidak bisa dibuat");
        PENDING.put(id, new Pending(temp, safeName(name), safeMime(mime)));
        return id;
    }

    static void append(String id, String base64) throws IOException {
        Pending p = PENDING.get(id);
        if (p == null) throw new IOException("Unduhan tidak dikenal");
        byte[] bytes = Base64.decode(base64, Base64.DEFAULT);
        p.size += bytes.length;
        if (p.size > MAX_BYTES) {
            cancel(id);
            throw new IOException("File terlalu besar");
        }
        try (FileOutputStream out = new FileOutputStream(p.temp, true)) {
            out.write(bytes);
        }
    }

    static void cancel(String id) {
        Pending p = PENDING.remove(id);
        if (p != null) p.temp.delete();
    }

    static boolean needsLegacyPermission() {
        return Build.VERSION.SDK_INT < Build.VERSION_CODES.Q;
    }

    static Saved finish(Context context, String id) throws IOException {
        Pending p = PENDING.remove(id);
        if (p == null) throw new IOException("Unduhan tidak dikenal");
        try {
            return Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q ? toMediaStore(context, p) : toPublicDir(context, p);
        } finally {
            p.temp.delete();
        }
    }

    private static Saved toMediaStore(Context context, Pending p) throws IOException {
        ContentResolver resolver = context.getContentResolver();
        ContentValues values = new ContentValues();
        values.put(MediaStore.MediaColumns.DISPLAY_NAME, p.name);
        values.put(MediaStore.MediaColumns.MIME_TYPE, p.mime);
        values.put(MediaStore.MediaColumns.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS + "/" + FOLDER);
        values.put(MediaStore.MediaColumns.IS_PENDING, 1);
        Uri uri = resolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values);
        if (uri == null) throw new IOException("Android menolak membuat file di Download");
        try (InputStream in = new FileInputStream(p.temp); OutputStream out = resolver.openOutputStream(uri)) {
            if (out == null) throw new IOException("File Download tidak bisa ditulis");
            copy(in, out);
        } catch (IOException e) {
            resolver.delete(uri, null, null);
            throw e;
        }
        values.clear();
        values.put(MediaStore.MediaColumns.IS_PENDING, 0);
        resolver.update(uri, values, null, null);
        return new Saved(uri, p.name, p.mime, p.size);
    }

    @SuppressWarnings("deprecation")
    private static Saved toPublicDir(Context context, Pending p) throws IOException {
        File dir = new File(Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_DOWNLOADS), FOLDER);
        if (!dir.isDirectory() && !dir.mkdirs()) throw new IOException("Folder Download tidak bisa dibuat");
        File target = uniqueFile(dir, p.name);
        try (InputStream in = new FileInputStream(p.temp); OutputStream out = new FileOutputStream(target)) {
            copy(in, out);
        }
        MediaScannerConnection.scanFile(context, new String[] { target.getAbsolutePath() }, new String[] { p.mime }, null);
        Uri uri = FileProvider.getUriForFile(context, context.getPackageName() + ".fileprovider", target);
        return new Saved(uri, target.getName(), p.mime, p.size);
    }

    private static File uniqueFile(File dir, String name) {
        File file = new File(dir, name);
        if (!file.exists()) return file;
        int dot = name.lastIndexOf('.');
        String base = dot > 0 ? name.substring(0, dot) : name;
        String ext = dot > 0 ? name.substring(dot) : "";
        for (int i = 1; i < 1000; i++) {
            file = new File(dir, base + " (" + i + ")" + ext);
            if (!file.exists()) return file;
        }
        return new File(dir, base + "-" + System.currentTimeMillis() + ext);
    }

    private static void copy(InputStream in, OutputStream out) throws IOException {
        byte[] buffer = new byte[64 * 1024];
        int read;
        while ((read = in.read(buffer)) != -1) out.write(buffer, 0, read);
    }
}
