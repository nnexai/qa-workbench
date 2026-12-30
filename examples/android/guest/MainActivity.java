package org.qa.bridge;
import android.app.*;
import android.os.*;
import android.widget.*;
import java.net.*;
import java.io.*;
import java.nio.charset.StandardCharsets;
import org.json.JSONObject;

public class MainActivity extends Activity {
    private TextView message;
    private Button refresh;
    public void onCreate(Bundle b) {
        super.onCreate(b);
        LinearLayout content = new LinearLayout(this);
        content.setOrientation(LinearLayout.VERTICAL);
        content.setPadding(35, 155, 35, 35);
        TextView title = new TextView(this);
        title.setText("Server message");
        title.setTextSize(20);
        content.addView(title);
        message = new TextView(this);
        message.setTextSize(26);
        message.setPadding(0, 40, 0, 48);
        message.setId(R.id.message);
        content.addView(message);
        refresh = new Button(this);
        refresh.setId(R.id.refresh);
        refresh.setText("Read again");
        refresh.setAllCaps(false);
        refresh.setOnClickListener(v -> read());
        content.addView(refresh);
        setContentView(content);
        read();
    }
    private void read() {
        refresh.setEnabled(false);
        message.setText("Reading");
        new Thread(() -> {
            String result;
            try {
                URL url = new URL("http://127.0.0.1:18765/qa-data");
                HttpURLConnection conn = (HttpURLConnection) url.openConnection();
                conn.setConnectTimeout(5000);
                conn.setReadTimeout(14500);
                conn.setUseCaches(false);
                conn.setInstanceFollowRedirects(false);
                if (conn.getResponseCode() != 200) throw new IOException("unexpected");
                try (BufferedReader in = new BufferedReader(new InputStreamReader(conn.getInputStream(), StandardCharsets.UTF_8))) {
                    StringBuilder body = new StringBuilder();
                    String line;
                    while ((line = in.readLine()) != null) body.append(line);
                    result = new JSONObject(body.toString()).getString("message");
                } finally { conn.disconnect(); }
            } catch (Exception ex) { result = "Unavailable " + ex.getClass().getSimpleName(); }
            final String content = result;
            runOnUiThread(() -> {
                message.setText(content);
                refresh.setEnabled(true);
            });
        }).start();
    }
}
