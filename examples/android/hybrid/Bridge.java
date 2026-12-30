package org.qa.hybrid;

import android.net.Uri;
import android.webkit.WebMessage;
import android.webkit.WebMessagePort;
import android.webkit.WebView;
import org.json.JSONException;
import org.json.JSONObject;

/**
 * A private message channel to the catalog page. The browser engine delivers
 * the page's end only to a main document of the exact sandbox origin. No Java
 * object is exposed to the page, and only three short messages are understood.
 */
final class Bridge {
    interface Host {
        void signIn();
        /** The page asks to reserve. Return an access token or null. */
        String access();
        void reserved(String reservation);
    }

    private final Host host;
    private WebMessagePort port;

    Bridge(Host host) {
        this.host = host;
    }

    void connect(WebView web, boolean member) {
        close();
        WebMessagePort[] ends = web.createWebMessageChannel();
        port = ends[0];
        port.setWebMessageCallback(new WebMessagePort.WebMessageCallback() {
            @Override public void onMessage(WebMessagePort from, WebMessage message) {
                if (port == ends[0]) receive(message.getData());
            }
        });
        web.postWebMessage(new WebMessage(member ? "member" : "guest", new WebMessagePort[] {ends[1]}),
            Uri.parse(Sandbox.ORIGIN));
    }

    void close() {
        if (port != null) port.close();
        port = null;
    }

    private void receive(String text) {
        if (text == null || text.length() > 512) return;
        try {
            JSONObject message = new JSONObject(text);
            switch (message.getString("type")) {
                case "sign-in":
                    host.signIn();
                    break;
                case "reserve":
                    String token = host.access();
                    if (token != null) port.postMessage(new WebMessage(token));
                    break;
                case "reserved":
                    host.reserved(message.getString("reservation"));
                    break;
                default:
            }
        } catch (JSONException e) {
            // Not a message of this app.
        }
    }
}
