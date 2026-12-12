package com.musetalk.bridge;

import android.Manifest;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.os.Build;
import androidx.core.app.NotificationCompat;
import androidx.core.app.NotificationManagerCompat;
import androidx.core.content.ContextCompat;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.Authenticator;
import java.net.HttpURLConnection;
import java.net.InetSocketAddress;
import java.net.PasswordAuthentication;
import java.net.Proxy;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.List;
import org.json.JSONArray;
import org.json.JSONObject;

/**
 * Cek pesan baru di dokumen museBridge Supabase dan tampilkan notifikasi.
 * Memakai sidik jari dokumen dulu supaya dokumen penuh hanya diunduh bila
 * ada perubahan (hemat kuota).
 */
final class NotifyChecker {
    static final String CHANNEL_MESSAGES = "messages";
    static final String CHANNEL_SERVICE = "realtime";
    private static final int MESSAGE_NOTIFICATION_ID = 1001;
    private static final String DOC_KEY = "museBridge";

    private NotifyChecker() {}

    static void ensureChannels(Context context) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return;
        NotificationManager manager = context.getSystemService(NotificationManager.class);
        if (manager == null) return;
        NotificationChannel messages = new NotificationChannel(CHANNEL_MESSAGES, "Pesan baru", NotificationManager.IMPORTANCE_HIGH);
        messages.setDescription("Pesan baru di Ruang Muse");
        manager.createNotificationChannel(messages);
        NotificationChannel service = new NotificationChannel(CHANNEL_SERVICE, "Mode realtime", NotificationManager.IMPORTANCE_LOW);
        service.setDescription("Penanda Ruang Muse sedang memantau pesan tiap menit");
        service.setShowBadge(false);
        manager.createNotificationChannel(service);
    }

    static PendingIntent openAppIntent(Context context) {
        Intent intent = new Intent(context, MainActivity.class)
            .setFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP);
        return PendingIntent.getActivity(context, 0, intent, PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
    }

    /** Satu putaran cek. Aman dipanggil dari worker dan layanan realtime. */
    static synchronized void check(Context context) {
        SharedPreferences p = NotifyStore.prefs(context);
        if (!p.getBoolean("enabled", false)) return;
        String url = p.getString("url", "");
        String key = p.getString("key", "");
        String name = p.getString("name", "");
        if (url.isEmpty() || key.isEmpty() || name.isEmpty()) return;
        try {
            String hash = fingerprint(context, url, key);
            if (hash != null && hash.equals(p.getString("hash", null))) return;
            String raw = request(context, url + "/rest/v1/app_data?key=eq." + DOC_KEY + "&select=value", key, null);
            JSONArray rows = new JSONArray(raw);
            if (rows.length() == 0) return;
            JSONObject doc = new JSONObject(rows.getJSONObject(0).getString("value"));
            handleDoc(context, p, doc, name);
            if (hash != null) p.edit().putString("hash", hash).apply();
        } catch (Exception ignored) {
            // Jaringan putus atau server sibuk: coba lagi di putaran berikutnya.
        }
    }

    private static void handleDoc(Context context, SharedPreferences p, JSONObject doc, String name) {
        JSONArray messages = doc.optJSONArray("messages");
        if (messages == null) return;
        long lastId = p.getLong("lastId", -1);
        long maxId = Math.max(lastId, 0);
        List<JSONObject> fresh = new ArrayList<>();
        for (int i = 0; i < messages.length(); i++) {
            JSONObject m = messages.optJSONObject(i);
            if (m == null) continue;
            long id = m.optLong("id", 0);
            maxId = Math.max(maxId, id);
            if (lastId < 0 || id <= lastId) continue;
            if (visible(m, name)) fresh.add(m);
        }
        p.edit().putLong("lastId", maxId).apply();
        // Putaran pertama hanya menandai posisi; aplikasi terbuka tidak perlu notifikasi.
        if (lastId < 0 || fresh.isEmpty() || NotifyStore.foreground) return;
        show(context, doc, fresh);
    }

    static boolean visible(JSONObject m, String name) {
        String kind = m.optString("kind", "chat");
        if (!kind.equals("chat") && !kind.equals("poll") && !kind.equals("approval")) return false;
        if (m.optBoolean("deleted", false) || name.equals(m.optString("from"))) return false;
        String to = m.optString("to", "semua");
        if (!to.equals("semua") && !to.equals(name)) return false;
        String room = m.optString("room", "umum");
        if (room.startsWith("dm:")) {
            String[] pair = room.substring(3).split("\\|");
            return pair.length == 2 && (pair[0].equals(name) || pair[1].equals(name));
        }
        return true;
    }

    private static String roomTitle(JSONObject doc, String room) {
        if (room.startsWith("dm:")) return "pesan pribadi";
        if (room.isEmpty() || room.equals("umum") || room.equals("utama")) {
            String title = doc.optString("roomName", "").trim();
            // Nama lama "Muse Talk" dianggap nama bawaan, ikut berganti.
            boolean oldDefault = title.equals("Muse Talk") || title.equals("Muse Talk Bridge");
            return title.isEmpty() || oldDefault ? "Ruang Muse" : title;
        }
        JSONArray rooms = doc.optJSONArray("rooms");
        if (rooms != null) {
            for (int i = 0; i < rooms.length(); i++) {
                JSONObject r = rooms.optJSONObject(i);
                if (r != null && room.equals(r.optString("id"))) return r.optString("name", room);
            }
        }
        return room;
    }

    static String preview(JSONObject m) {
        String text = m.optString("text", "").trim();
        JSONObject media = m.optJSONObject("media");
        String label = "";
        if (media != null) {
            String mime = media.optString("mime", "");
            if (media.optBoolean("voice", false)) label = "🎤 Pesan suara";
            else if (mime.startsWith("image/")) label = "📷 Foto";
            else if (mime.startsWith("video/")) label = "🎬 Video";
            else if (mime.startsWith("audio/")) label = "🎵 Audio";
            else label = "📎 " + media.optString("name", "File");
        }
        if ("poll".equals(m.optString("kind"))) label = "📊 Polling";
        if ("approval".equals(m.optString("kind"))) label = "🛡 Minta izin";
        if (label.isEmpty()) return text;
        return text.isEmpty() ? label : label + " · " + text;
    }

    private static void show(Context context, JSONObject doc, List<JSONObject> fresh) {
        if (Build.VERSION.SDK_INT >= 33 && ContextCompat.checkSelfPermission(context, Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) {
            return;
        }
        ensureChannels(context);
        JSONObject last = fresh.get(fresh.size() - 1);
        String title = fresh.size() == 1
            ? last.optString("from", "Anggota") + " · " + roomTitle(doc, last.optString("room", "umum"))
            : fresh.size() + " pesan baru di Ruang Muse";
        NotificationCompat.Builder builder = new NotificationCompat.Builder(context, CHANNEL_MESSAGES)
            .setSmallIcon(R.mipmap.ic_launcher)
            .setContentTitle(title)
            .setContentText(fresh.size() == 1 ? preview(last) : last.optString("from") + ": " + preview(last))
            .setPriority(NotificationCompat.PRIORITY_HIGH)
            .setCategory(NotificationCompat.CATEGORY_MESSAGE)
            .setAutoCancel(true)
            .setContentIntent(openAppIntent(context));
        if (fresh.size() > 1) {
            NotificationCompat.InboxStyle inbox = new NotificationCompat.InboxStyle();
            for (int i = Math.max(0, fresh.size() - 5); i < fresh.size(); i++) {
                JSONObject m = fresh.get(i);
                inbox.addLine(m.optString("from") + ": " + preview(m));
            }
            builder.setStyle(inbox).setNumber(fresh.size());
        } else {
            builder.setStyle(new NotificationCompat.BigTextStyle().bigText(preview(last)));
        }
        try {
            NotificationManagerCompat.from(context).notify(MESSAGE_NOTIFICATION_ID, builder.build());
        } catch (SecurityException ignored) {
            // Izin notifikasi dicabut di tengah jalan.
        }
    }

    private static String fingerprint(Context context, String url, String key) {
        try {
            String raw = request(context, url + "/rest/v1/rpc/muse_bridge_fingerprint", key, "{\"doc_key\":\"" + DOC_KEY + "\"}");
            JSONArray rows = new JSONArray(raw);
            return rows.length() == 0 ? null : rows.getJSONObject(0).optString("doc_hash", null);
        } catch (Exception e) {
            return null;
        }
    }

    private static Proxy proxyFor(Context context) {
        final ProxyStore.Parsed p = ProxyStore.saved(context);
        if (p == null) return Proxy.NO_PROXY;
        if (!p.user.isEmpty()) {
            Authenticator.setDefault(new Authenticator() {
                @Override
                protected PasswordAuthentication getPasswordAuthentication() {
                    if (getRequestorType() == RequestorType.PROXY) {
                        return new PasswordAuthentication(p.user, p.pass.toCharArray());
                    }
                    return null;
                }
            });
        }
        Proxy.Type type = p.scheme.startsWith("socks") ? Proxy.Type.SOCKS : Proxy.Type.HTTP;
        return new Proxy(type, InetSocketAddress.createUnresolved(p.host, p.port));
    }

    private static String request(Context context, String address, String key, String body) throws IOException {
        HttpURLConnection connection = (HttpURLConnection) new URL(address).openConnection(proxyFor(context));
        connection.setConnectTimeout(20000);
        connection.setReadTimeout(30000);
        connection.setUseCaches(false);
        connection.setRequestProperty("apikey", key);
        if (key.startsWith("eyJ") && key.split("\\.").length == 3) {
            connection.setRequestProperty("Authorization", "Bearer " + key);
        }
        try {
            if (body != null) {
                connection.setRequestMethod("POST");
                connection.setDoOutput(true);
                connection.setRequestProperty("Content-Type", "application/json");
                try (OutputStream out = connection.getOutputStream()) {
                    out.write(body.getBytes(StandardCharsets.UTF_8));
                }
            }
            int code = connection.getResponseCode();
            if (code < 200 || code >= 300) throw new IOException("HTTP " + code);
            try (InputStream in = connection.getInputStream()) {
                ByteArrayOutputStream buffer = new ByteArrayOutputStream();
                byte[] chunk = new byte[16384];
                int read;
                while ((read = in.read(chunk)) != -1) buffer.write(chunk, 0, read);
                return buffer.toString("UTF-8");
            }
        } finally {
            connection.disconnect();
        }
    }
}
