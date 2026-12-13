package com.musetalk.bridge;

import android.Manifest;
import android.content.Context;
import android.content.Intent;
import android.net.ConnectivityManager;
import android.net.LinkProperties;
import android.net.Network;
import android.net.NetworkCapabilities;
import android.os.Build;
import android.provider.Settings;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PermissionState;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;

/**
 * Status VPN langsung dari sistem Android dan proxy aplikasi (WebView).
 * VPN dibaca dari NetworkCapabilities.TRANSPORT_VPN, jadi aplikasi VPN apa
 * pun yang aktif di HP (WireGuard, OpenVPN, dsb.) terdeteksi.
 */
@CapacitorPlugin(
    name = "NetTools",
    permissions = {
        @Permission(alias = "notifications", strings = { Manifest.permission.POST_NOTIFICATIONS }),
        @Permission(alias = "storage", strings = { Manifest.permission.WRITE_EXTERNAL_STORAGE })
    }
)
public class NetToolsPlugin extends Plugin {
    private ConnectivityManager connectivity;
    private ConnectivityManager.NetworkCallback callback;

    @Override
    public void load() {
        connectivity = (ConnectivityManager) getContext().getSystemService(Context.CONNECTIVITY_SERVICE);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N && connectivity != null) {
            callback = new ConnectivityManager.NetworkCallback() {
                @Override
                public void onAvailable(Network network) { emit(); }

                @Override
                public void onLost(Network network) { emit(); }

                @Override
                public void onCapabilitiesChanged(Network network, NetworkCapabilities caps) { emit(); }
            };
            try {
                connectivity.registerDefaultNetworkCallback(callback);
            } catch (RuntimeException ignored) {
                callback = null;
            }
        }
    }

    @Override
    protected void handleOnDestroy() {
        if (callback != null && connectivity != null) {
            try {
                connectivity.unregisterNetworkCallback(callback);
            } catch (RuntimeException ignored) {
                // sudah dilepas
            }
        }
    }

    private void emit() {
        notifyListeners("networkChange", status());
    }

    private static String transportName(NetworkCapabilities caps) {
        if (caps.hasTransport(NetworkCapabilities.TRANSPORT_WIFI)) return "wifi";
        if (caps.hasTransport(NetworkCapabilities.TRANSPORT_CELLULAR)) return "seluler";
        if (caps.hasTransport(NetworkCapabilities.TRANSPORT_ETHERNET)) return "ethernet";
        if (caps.hasTransport(NetworkCapabilities.TRANSPORT_BLUETOOTH)) return "bluetooth";
        return "lainnya";
    }

    private JSObject status() {
        JSObject out = new JSObject();
        boolean vpn = false;
        boolean activeVpn = false;
        boolean online = false;
        String transport = "";
        JSArray interfaces = new JSArray();
        if (connectivity != null && Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
            Network active = connectivity.getActiveNetwork();
            for (Network network : connectivity.getAllNetworks()) {
                NetworkCapabilities caps = connectivity.getNetworkCapabilities(network);
                if (caps == null) continue;
                boolean isVpn = caps.hasTransport(NetworkCapabilities.TRANSPORT_VPN);
                if (isVpn) {
                    vpn = true;
                    LinkProperties link = connectivity.getLinkProperties(network);
                    if (link != null && link.getInterfaceName() != null) interfaces.put(link.getInterfaceName());
                }
                if (network.equals(active)) {
                    activeVpn = isVpn;
                    online = caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_VALIDATED);
                    transport = isVpn ? "vpn" : transportName(caps);
                }
            }
            // Transport fisik di bawah VPN.
            if (activeVpn) {
                for (Network network : connectivity.getAllNetworks()) {
                    NetworkCapabilities caps = connectivity.getNetworkCapabilities(network);
                    if (caps != null && !caps.hasTransport(NetworkCapabilities.TRANSPORT_VPN)
                        && caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET)) {
                        out.put("underlying", transportName(caps));
                        break;
                    }
                }
            }
        }
        out.put("supported", connectivity != null && Build.VERSION.SDK_INT >= Build.VERSION_CODES.M);
        out.put("vpn", vpn);
        out.put("activeVpn", activeVpn);
        out.put("online", online);
        out.put("transport", transport);
        out.put("interfaces", interfaces);
        ProxyStore.Parsed proxy = ProxyStore.saved(getContext());
        out.put("proxyActive", proxy != null && ProxyStore.supported());
        out.put("proxy", proxy == null ? "" : proxy.masked());
        return out;
    }

    @PluginMethod
    public void getStatus(PluginCall call) {
        call.resolve(status());
    }

    @PluginMethod
    public void getProxy(PluginCall call) {
        JSObject out = new JSObject();
        ProxyStore.Parsed proxy = ProxyStore.saved(getContext());
        out.put("supported", ProxyStore.supported());
        out.put("active", proxy != null && ProxyStore.supported());
        out.put("proxy", proxy == null ? "" : proxy.masked());
        call.resolve(out);
    }

    @PluginMethod
    public void setProxy(PluginCall call) {
        String url = call.getString("url", "");
        ProxyStore.Parsed parsed;
        try {
            parsed = ProxyStore.parse(url);
        } catch (IllegalArgumentException e) {
            call.reject(e.getMessage());
            return;
        }
        if (!ProxyStore.supported()) {
            call.reject("WebView di HP ini belum mendukung proxy aplikasi. Perbarui Android System WebView.");
            return;
        }
        ProxyStore.save(getContext(), url.trim());
        if (getBridge().getWebViewClient() instanceof ProxyAuthWebViewClient) {
            ((ProxyAuthWebViewClient) getBridge().getWebViewClient()).resetAttempts();
        }
        ProxyStore.apply(parsed, () -> {
            JSObject out = new JSObject();
            out.put("active", true);
            out.put("proxy", parsed.masked());
            call.resolve(out);
            emit();
        });
    }

    @PluginMethod
    public void clearProxy(PluginCall call) {
        ProxyStore.clear(getContext());
        ProxyStore.reset(() -> {
            JSObject out = new JSObject();
            out.put("active", false);
            call.resolve(out);
            emit();
        });
    }

    /** Notifikasi HP: cek berkala tiap ±15 menit, plus mode realtime opsional. */
    @PluginMethod
    public void setNotify(PluginCall call) {
        boolean enabled = Boolean.TRUE.equals(call.getBoolean("enabled", false));
        if (enabled && Build.VERSION.SDK_INT >= 33 && getPermissionState("notifications") != PermissionState.GRANTED) {
            requestPermissionForAlias("notifications", call, "notifyPermissionResult");
            return;
        }
        applyNotify(call, enabled);
    }

    @PermissionCallback
    private void notifyPermissionResult(PluginCall call) {
        boolean granted = getPermissionState("notifications") == PermissionState.GRANTED;
        applyNotify(call, granted);
    }

    private void applyNotify(PluginCall call, boolean enabled) {
        Context context = getContext();
        boolean realtime = enabled && Boolean.TRUE.equals(call.getBoolean("realtime", false));
        NotifyStore.save(context, enabled, realtime,
            call.getString("url", ""), call.getString("key", ""), call.getString("name", ""));
        NotifyChecker.ensureChannels(context);
        if (enabled) NotifyWorker.schedule(context);
        else NotifyWorker.cancel(context);
        if (realtime) RealtimeService.start(context);
        else RealtimeService.stop(context);
        JSObject out = new JSObject();
        out.put("enabled", enabled);
        out.put("realtime", realtime);
        boolean asked = Boolean.TRUE.equals(call.getBoolean("enabled", false));
        out.put("permission", asked && !enabled ? "denied" : "granted");
        call.resolve(out);
    }

    @PluginMethod
    public void getNotify(PluginCall call) {
        JSObject out = new JSObject();
        out.put("enabled", NotifyStore.enabled(getContext()));
        out.put("realtime", NotifyStore.realtime(getContext()));
        call.resolve(out);
    }

    /** Warna status bar HP mengikuti tema aplikasi (terang/gelap). */
    @PluginMethod
    public void setStatusBar(PluginCall call) {
        final int color;
        try {
            color = android.graphics.Color.parseColor(call.getString("color", "#075E54"));
        } catch (IllegalArgumentException e) {
            call.reject("Warna tidak valid");
            return;
        }
        getActivity().runOnUiThread(() -> {
            android.view.Window window = getActivity().getWindow();
            window.addFlags(android.view.WindowManager.LayoutParams.FLAG_DRAWS_SYSTEM_BAR_BACKGROUNDS);
            window.setStatusBarColor(color);
            call.resolve();
        });
    }

    // ------------------------------------------------ simpan file ke Download

    @PluginMethod
    public void saveStart(PluginCall call) {
        try {
            JSObject out = new JSObject();
            out.put("id", FileSaver.start(getContext(), call.getString("name", "file"), call.getString("mime", "")));
            call.resolve(out);
        } catch (Exception e) {
            call.reject("File tidak bisa disiapkan: " + e.getMessage());
        }
    }

    @PluginMethod
    public void saveChunk(PluginCall call) {
        String id = call.getString("id", "");
        try {
            FileSaver.append(id, call.getString("data", ""));
            call.resolve();
        } catch (Exception e) {
            FileSaver.cancel(id);
            call.reject("File gagal ditulis: " + e.getMessage());
        }
    }

    @PluginMethod
    public void saveCancel(PluginCall call) {
        FileSaver.cancel(call.getString("id", ""));
        call.resolve();
    }

    @PluginMethod
    public void saveFinish(PluginCall call) {
        if (FileSaver.needsLegacyPermission() && getPermissionState("storage") != PermissionState.GRANTED) {
            requestPermissionForAlias("storage", call, "storagePermissionResult");
            return;
        }
        finishSave(call);
    }

    @PermissionCallback
    private void storagePermissionResult(PluginCall call) {
        if (getPermissionState("storage") != PermissionState.GRANTED) {
            FileSaver.cancel(call.getString("id", ""));
            call.reject("Izin penyimpanan ditolak, file tidak disimpan.");
            return;
        }
        finishSave(call);
    }

    private void finishSave(PluginCall call) {
        try {
            FileSaver.Saved saved = FileSaver.finish(getContext(), call.getString("id", ""));
            JSObject out = new JSObject();
            out.put("uri", saved.uri.toString());
            out.put("name", saved.name);
            out.put("mime", saved.mime);
            out.put("size", saved.size);
            out.put("folder", "Download/" + FileSaver.FOLDER);
            call.resolve(out);
        } catch (Exception e) {
            call.reject("File gagal disimpan: " + e.getMessage());
        }
    }

    @PluginMethod
    public void openFile(PluginCall call) {
        String uri = call.getString("uri", "");
        if (!uri.startsWith("content://")) {
            call.reject("Alamat file tidak valid");
            return;
        }
        Intent intent = new Intent(Intent.ACTION_VIEW);
        intent.setDataAndType(android.net.Uri.parse(uri), FileSaver.safeMime(call.getString("mime", "")));
        intent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_ACTIVITY_NEW_TASK);
        try {
            getContext().startActivity(Intent.createChooser(intent, "Buka dengan").addFlags(Intent.FLAG_ACTIVITY_NEW_TASK));
            call.resolve();
        } catch (RuntimeException e) {
            call.reject("Tidak ada aplikasi untuk membuka file ini");
        }
    }

    @PluginMethod
    public void openVpnSettings(PluginCall call) {
        Intent intent = new Intent(Settings.ACTION_VPN_SETTINGS);
        intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        try {
            getContext().startActivity(intent);
        } catch (RuntimeException e) {
            getContext().startActivity(new Intent(Settings.ACTION_WIRELESS_SETTINGS).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK));
        }
        call.resolve();
    }
}
