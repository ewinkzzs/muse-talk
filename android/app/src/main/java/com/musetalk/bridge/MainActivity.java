package com.musetalk.bridge;

import android.os.Bundle;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    @Override
    public void onCreate(Bundle savedInstanceState) {
        registerPlugin(NetToolsPlugin.class);
        // Terapkan proxy tersimpan sebelum WebView memuat halaman, supaya
        // permintaan pertama ke Supabase sudah lewat proxy.
        ProxyStore.applySaved(this, null);
        super.onCreate(savedInstanceState);
        bridge.setWebViewClient(new ProxyAuthWebViewClient(bridge));
    }

    @Override
    public void onResume() {
        super.onResume();
        NotifyStore.foreground = true;
    }

    @Override
    public void onPause() {
        NotifyStore.foreground = false;
        super.onPause();
    }
}
