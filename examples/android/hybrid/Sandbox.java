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

/** The one origin this test build can talk to. There is no setting for another. */
final class Sandbox {
    static final String ORIGIN = "http://127.0.0.1:18766";
    private static final Set<String> PAGES = Set.of("/catalog", "/authorize", "/callback");
    private static final int MAX = 64 * 1024;

    private Sandbox() {}

    static boolean owns(Uri uri) {
        return "http".equals(uri.getScheme()) && "127.0.0.1:18766".equals(uri.getEncodedAuthority());
    }

    static boolean isPage(Uri uri) {
        return owns(uri) && PAGES.contains(uri.getEncodedPath());
    }

    static JSONObject get(String path, String token) throws IOException, JSONException {
        return call(path, token, null);
    }

    static JSONObject post(String path, Map<String, String> form) throws IOException, JSONException {
        StringBuilder body = new StringBuilder();
        for (Map.Entry<String, String> field : form.entrySet()) {
            if (body.length() > 0) body.append('&');
            body.append(Uri.encode(field.getKey())).append('=').append(Uri.encode(field.getValue()));
        }
        return call(path, null, body.toString().getBytes(StandardCharsets.UTF_8));
    }

    private static JSONObject call(String path, String token, byte[] body) throws IOException, JSONException {
        HttpURLConnection http = (HttpURLConnection) new URL(ORIGIN + path).openConnection(Proxy.NO_PROXY);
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
