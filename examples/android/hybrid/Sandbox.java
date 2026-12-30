package org.qa.hybrid;

import android.net.Uri;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.Proxy;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.Map;
import java.util.Set;
import org.json.JSONException;
import org.json.JSONObject;

/** The only origins this test build can talk to. They are fixed when it is built. */
final class Sandbox {
    static final String ORIGIN = "http://127.0.0.1:18766";
    /** build.sh --two-sites sets this in its own copy of the source. */
    private static final boolean TWO_SITES = false;
    /** Signs the user in. The same site as the desks, unless this is a two-site build. */
    static final String ISSUER = TWO_SITES ? "http://127.0.0.1:18767" : ORIGIN;
    private static final Set<String> PAGES = Set.of("/catalog", "/callback");
    private static final int MAX = 64 * 1024;

    private Sandbox() {}

    static boolean owns(Uri uri) {
        return at(ORIGIN, uri);
    }

    private static boolean at(String origin, Uri uri) {
        return origin.equals(uri.getScheme() + "://" + uri.getEncodedAuthority());
    }

    static boolean isPage(Uri uri) {
        String path = uri.getEncodedPath();
        return "/authorize".equals(path) ? at(ISSUER, uri) : owns(uri) && PAGES.contains(path);
    }

    /** Read from the primary site. This is the only call that carries an access token. */
    static JSONObject get(String path, String token) throws IOException, JSONException {
        return call(ORIGIN + path, token, null);
    }

    static JSONObject issuerGet(String path) throws IOException, JSONException {
        return call(ISSUER + path, null, null);
    }

    static JSONObject issuerPost(String path, Map<String, String> form) throws IOException, JSONException {
        StringBuilder body = new StringBuilder();
        for (Map.Entry<String, String> field : form.entrySet()) {
            if (body.length() > 0) body.append('&');
            body.append(Uri.encode(field.getKey())).append('=').append(Uri.encode(field.getValue()));
        }
        return call(ISSUER + path, null, body.toString().getBytes(StandardCharsets.UTF_8));
    }

    private static JSONObject call(String address, String token, byte[] body) throws IOException, JSONException {
        HttpURLConnection http = (HttpURLConnection) new URL(address).openConnection(Proxy.NO_PROXY);
        try {
            http.setInstanceFollowRedirects(false);
            http.setUseCaches(false);
            http.setConnectTimeout(10_000);
            http.setReadTimeout(15_000);
            http.setRequestProperty("Accept", "application/json");
            http.setRequestProperty("Connection", "close");
            if (token != null) http.setRequestProperty("Authorization", "Bearer " + token);
            if (body != null) {
                http.setDoOutput(true);
                // A fixed length also stops the platform from resending the form.
                http.setFixedLengthStreamingMode(body.length);
                http.setRequestProperty("Content-Type", "application/x-www-form-urlencoded");
                try (OutputStream out = http.getOutputStream()) { out.write(body); }
            }
            if (http.getResponseCode() != 200) throw new IOException("refused");
            try (InputStream in = http.getInputStream()) {
                byte[] data = in.readNBytes(MAX + 1);
                if (data.length > MAX) throw new IOException("too large");
                return new JSONObject(new String(data, StandardCharsets.UTF_8));
            }
        } finally {
            http.disconnect();
        }
    }
}
