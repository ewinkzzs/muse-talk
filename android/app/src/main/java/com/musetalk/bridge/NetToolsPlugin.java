package com.musetalk.bridge;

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
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

/**
 * Status VPN langsung dari sistem Android dan proxy aplikasi (WebView).
 * VPN dibaca dari NetworkCapabilities.TRANSPORT_VPN, jadi aplikasi VPN apa
 * pun yang aktif di HP (WireGuard, OpenVPN, dsb.) terdeteksi.
 */
@CapacitorPlugin(name = "NetTools")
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
