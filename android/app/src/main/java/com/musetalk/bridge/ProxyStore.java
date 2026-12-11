package com.musetalk.bridge;

import android.content.Context;
import android.content.SharedPreferences;
import android.net.Uri;
import androidx.webkit.ProxyConfig;
import androidx.webkit.ProxyController;
import androidx.webkit.WebViewFeature;
import java.util.Locale;
import java.util.concurrent.Executor;

/**
 * Proxy aplikasi: disimpan di SharedPreferences privat aplikasi dan
 * diterapkan ke seluruh lalu lintas WebView lewat ProxyController.
 */
final class ProxyStore {
    private static final String PREFS = "musetalk_proxy";
    private static final Executor DIRECT = Runnable::run;

    static final class Parsed {
        String scheme;
        String host;
        int port;
        String user = "";
        String pass = "";

        String rule() {
            return scheme + "://" + host + ":" + port;
        }

        String masked() {
            String auth = user.isEmpty() ? "" : "***@";
            return scheme + "://" + auth + host + ":" + port;
        }
    }

    private ProxyStore() {}

    static boolean supported() {
        return WebViewFeature.isFeatureSupported(WebViewFeature.PROXY_OVERRIDE);
    }

    static Parsed parse(String url) {
        Uri uri = Uri.parse(url.trim());
        String scheme = uri.getScheme() == null ? "" : uri.getScheme().toLowerCase(Locale.ROOT);
        Parsed p = new Parsed();
        switch (scheme) {
            case "http":
            case "https":
                p.scheme = scheme;
                break;
            case "socks":
            case "socks5":
            case "socks5h":
                p.scheme = "socks5";
                break;
            case "socks4":
                p.scheme = "socks4";
                break;
            default:
                throw new IllegalArgumentException("Skema proxy harus http, https, atau socks5");
        }
        if (uri.getHost() == null || uri.getHost().isEmpty()) {
            throw new IllegalArgumentException("Host proxy kosong");
        }
        p.host = uri.getHost();
        int port = uri.getPort();
        if (port <= 0) port = p.scheme.startsWith("socks") ? 1080 : ("https".equals(p.scheme) ? 443 : 8080);
        p.port = port;
        String info = uri.getUserInfo();
        if (info != null && !info.isEmpty()) {
            int i = info.indexOf(':');
            p.user = Uri.decode(i >= 0 ? info.substring(0, i) : info);
            p.pass = i >= 0 ? Uri.decode(info.substring(i + 1)) : "";
        }
        return p;
    }

    private static SharedPreferences prefs(Context context) {
        return context.getApplicationContext().getSharedPreferences(PREFS, Context.MODE_PRIVATE);
    }

    static String savedUrl(Context context) {
        return prefs(context).getString("url", "");
    }

    static Parsed saved(Context context) {
        String url = savedUrl(context);
        if (url.isEmpty()) return null;
        try {
            return parse(url);
        } catch (IllegalArgumentException e) {
            return null;
        }
    }

    static void save(Context context, String url) {
        prefs(context).edit().putString("url", url).apply();
    }

    static void clear(Context context) {
        prefs(context).edit().remove("url").apply();
    }

    /** Terapkan proxy; callback dipanggil setelah WebView memakai aturan baru. */
    static void apply(Parsed p, Runnable done) {
        if (!supported()) throw new IllegalStateException("WebView di HP ini belum mendukung proxy aplikasi");
        ProxyConfig config = new ProxyConfig.Builder()
            .addProxyRule(p.rule())
            .addBypassRule("localhost")
            .addBypassRule("127.0.0.1")
            .build();
        ProxyController.getInstance().setProxyOverride(config, DIRECT, done == null ? () -> {} : done);
    }

    static void reset(Runnable done) {
        if (!supported()) {
            if (done != null) done.run();
            return;
        }
        ProxyController.getInstance().clearProxyOverride(DIRECT, done == null ? () -> {} : done);
    }

    static void applySaved(Context context, Runnable done) {
        Parsed p = saved(context);
        if (p == null || !supported()) {
            if (done != null) done.run();
            return;
        }
        apply(p, done);
    }
}
