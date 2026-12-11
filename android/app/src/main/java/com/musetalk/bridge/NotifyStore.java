package com.musetalk.bridge;

import android.content.Context;
import android.content.SharedPreferences;

/** Setelan notifikasi HP dan penanda pesan terakhir, di penyimpanan privat aplikasi. */
final class NotifyStore {
    private static final String PREFS = "musetalk_notify";
    /** True saat aplikasi terbuka di layar; notifikasi tidak perlu muncul. */
    static volatile boolean foreground = false;

    private NotifyStore() {}

    static SharedPreferences prefs(Context context) {
        return context.getApplicationContext().getSharedPreferences(PREFS, Context.MODE_PRIVATE);
    }

    static boolean enabled(Context context) {
        return prefs(context).getBoolean("enabled", false);
    }

    static boolean realtime(Context context) {
        SharedPreferences p = prefs(context);
        return p.getBoolean("enabled", false) && p.getBoolean("realtime", false);
    }

    static void save(Context context, boolean enabled, boolean realtime, String url, String key, String name) {
        SharedPreferences p = prefs(context);
        SharedPreferences.Editor edit = p.edit()
            .putBoolean("enabled", enabled)
            .putBoolean("realtime", enabled && realtime);
        if (url != null && !url.isEmpty()) {
            boolean changed = !url.equals(p.getString("url", "")) || !name.equals(p.getString("name", ""));
            edit.putString("url", url).putString("key", key).putString("name", name);
            // Server atau nama berganti: mulai hitung ulang supaya pesan lama tidak jadi notifikasi.
            if (changed) edit.remove("lastId").remove("hash");
        }
        edit.apply();
    }

    static void setRealtime(Context context, boolean realtime) {
        prefs(context).edit().putBoolean("realtime", realtime).apply();
    }
}
