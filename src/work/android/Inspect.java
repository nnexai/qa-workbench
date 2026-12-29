package qa.workbench.inspect;

import android.accessibilityservice.AccessibilityServiceInfo;
import android.app.Activity;
import android.app.Instrumentation;
import android.app.UiAutomation;
import android.graphics.Rect;
import android.os.Bundle;
import android.util.Base64;
import android.view.accessibility.AccessibilityNodeInfo;
import java.nio.charset.StandardCharsets;
import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

/** One read of the active window. A running timer need never go idle. */
public final class Inspect extends Instrumentation {
    private final JSONArray nodes = new JSONArray();

    private boolean partial;

    @Override public void onCreate(Bundle args) {
        super.onCreate(args);
        start();
    }

    @Override public void onStart() {
        Bundle status = new Bundle();
        try {
            UiAutomation ui = getUiAutomation(UiAutomation.FLAG_DONT_SUPPRESS_ACCESSIBILITY_SERVICES);
            AccessibilityServiceInfo info = ui.getServiceInfo();
            info.flags |= AccessibilityServiceInfo.FLAG_REPORT_VIEW_IDS;
            ui.setServiceInfo(info);
            AccessibilityNodeInfo root = null;
            for (int i = 0; i < 10 && root == null; i++) {
                root = ui.getRootInActiveWindow();
                if (root == null) android.os.SystemClock.sleep(120);
            }
            if (root == null) throw new IllegalStateException("window unavailable");
            visit(root, -1, 0);
            if (partial) status.putString("partial", "yes");
            byte[] json = nodes.toString().getBytes(StandardCharsets.UTF_8);
            // Bound the single Base64 status line, including Binder's UTF-16 overhead.
            if (json.length > 192 * 1024) throw new IllegalStateException("snapshot too large");
            status.putString("nodes", Base64.encodeToString(json, Base64.NO_WRAP));
        } catch (Exception e) {
            status.putString("error", e instanceof IllegalStateException ? e.getMessage() : e.getClass().getSimpleName());
        }
        sendStatus(0, status);
        finish(status.containsKey("nodes") ? Activity.RESULT_OK : Activity.RESULT_CANCELED, new Bundle());
    }

    private static String value(CharSequence text) {
        if (text == null) return "";
        if (text.length() > 4096) throw new IllegalStateException("node label too long");
        return text.toString();
    }

    private void visit(AccessibilityNodeInfo node, int parent, int depth) throws JSONException {
        // System UI rebuilds unrelated subtrees while the timer is ticking.
        // A missing child cannot prove absence, but other nodes still give
        // positive evidence of controls we can identify and tap.
        if (node == null) { partial = true; return; }
        if (depth > 64 || nodes.length() >= 512) throw new IllegalStateException("node limit exceeded");
        int index = nodes.length();
        Rect r = new Rect();
        node.getBoundsInScreen(r);
        nodes.put(new JSONObject()
            .put("text", node.isPassword() ? "" : value(node.getText()))
            .put("desc", value(node.getContentDescription()))
            .put("pkg", value(node.getPackageName()))
            .put("id", value(node.getViewIdResourceName()))
            .put("class", value(node.getClassName()))
            .put("bounds", new JSONArray().put(r.left).put(r.top).put(r.right).put(r.bottom))
            .put("parent", parent)
            .put("editable", node.isEditable()).put("focused", node.isFocused())
            .put("clickable", node.isClickable()));
        for (int i = 0; i < node.getChildCount(); i++) visit(node.getChild(i), index, depth + 1);
    }
}
