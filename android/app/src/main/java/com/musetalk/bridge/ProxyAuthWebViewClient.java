package com.musetalk.bridge;

import android.webkit.HttpAuthHandler;
import android.webkit.WebView;
import com.getcapacitor.Bridge;
import com.getcapacitor.BridgeWebViewClient;

/** Menjawab permintaan login proxy (407) dengan user/password proxy aplikasi. */
public class ProxyAuthWebViewClient extends BridgeWebViewClient {
    private final Bridge bridge;
    private int attempts = 0;

    public ProxyAuthWebViewClient(Bridge bridge) {
        super(bridge);
        this.bridge = bridge;
    }

    @Override
    public void onReceivedHttpAuthRequest(WebView view, HttpAuthHandler handler, String host, String realm) {
        ProxyStore.Parsed p = ProxyStore.saved(bridge.getContext());
        if (p != null && !p.user.isEmpty() && p.host.equalsIgnoreCase(host) && attempts < 3) {
            attempts++;
            handler.proceed(p.user, p.pass);
            return;
        }
        attempts = 0;
        super.onReceivedHttpAuthRequest(view, handler, host, realm);
    }

    void resetAttempts() {
        attempts = 0;
    }
}
