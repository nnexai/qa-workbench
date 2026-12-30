package qa.workbench.inspect;

import android.accessibilityservice.AccessibilityServiceInfo;
import android.app.Activity;
import android.app.Instrumentation;
import android.app.UiAutomation;
import android.graphics.Rect;
import android.os.Bundle;
import android.util.Base64;
import android.view.accessibility.AccessibilityNodeInfo;
import android.view.accessibility.AccessibilityNodeInfo.AccessibilityAction;
import android.view.accessibility.AccessibilityWindowInfo;
import java.nio.charset.StandardCharsets;
import java.util.List;
import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

/**
 * Read just the active window. Omit hidden labels and password contents.
 * With "webs" it reads only where WebViews are and never enters a web page.
 * With "act" it asks one node from an earlier read to scroll, show itself or click.
 * That uses the app's accessibility actions. It sends no touch or coordinates.
 */
public final class Inspect extends Instrumentation {
    private final JSONArray nodes = new JSONArray();
    private Bundle request = new Bundle();

    private boolean partial;

    @Override public void onCreate(Bundle args) {
        super.onCreate(args);
        if (args != null) request = args;
        start();
    }

    @Override public void onStart() {
        Bundle status = new Bundle();
        try {
            UiAutomation ui = getUiAutomation(UiAutomation.FLAG_DONT_SUPPRESS_ACCESSIBILITY_SERVICES);
            AccessibilityServiceInfo info = ui.getServiceInfo();
            info.flags |= AccessibilityServiceInfo.FLAG_REPORT_VIEW_IDS;
            boolean covers = request.containsKey("covers");
            if (covers) info.flags |= AccessibilityServiceInfo.FLAG_RETRIEVE_INTERACTIVE_WINDOWS;
            ui.setServiceInfo(info);
            if (request.containsKey("act")) {
                status.putString("acted", encode(act(ui)));
                sendStatus(0, status);
                finish(Activity.RESULT_OK, new Bundle());
                return;
            }
            AccessibilityNodeInfo root = null;
            for (int i = 0; i < 10 && root == null; i++) {
                root = ui.getRootInActiveWindow();
                if (root == null) android.os.SystemClock.sleep(120);
            }
            if (root == null) throw new IllegalStateException("window unavailable");
            status.putString("owner", encode(value(root.getPackageName())));
            if (request.containsKey("webs")) {
                JSONArray frames = new JSONArray();
                webs(root, 0, frames);
                status.putString("webs", encode(frames.toString()));
            } else visit(root, 0);
            if (covers) status.putString("covers", encode(covers(ui, root.getWindowId()).toString()));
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

    private static String encode(String text) {
        return Base64.encodeToString(text.getBytes(StandardCharsets.UTF_8), Base64.NO_WRAP);
    }

    private static JSONArray box(Rect r) {
        return new JSONArray().put(r.left).put(r.top).put(r.right).put(r.bottom);
    }

    private static String value(CharSequence text) {
        if (text == null) return "";
        if (text.length() > 4096) throw new IllegalStateException("node label too long");
        return text.toString();
    }

    private void visit(AccessibilityNodeInfo node, int depth) throws JSONException {
        if (node == null) { partial = true; return; }
        if (depth > 64 || ++visited > 512) throw new IllegalStateException("node limit exceeded");
        if (node.isVisibleToUser()) {
            Rect r = new Rect();
            node.getBoundsInScreen(r);
            JSONObject item = new JSONObject()
                .put("n", visited).put("depth", depth)
                .put("text", node.isPassword() ? "" : value(node.getText()))
                .put("desc", node.isPassword() ? "" : value(node.getContentDescription()))
                .put("pkg", value(node.getPackageName()))
                .put("id", value(node.getViewIdResourceName()))
                .put("bounds", box(r))
                .put("editable", node.isEditable() && !node.isPassword())
                .put("focused", node.isFocused()).put("enabled", node.isEnabled());
            if (request.containsKey("covers")) {
                if (node.isClickable()) item.put("clickable", true);
                if (node.isPassword()) item.put("private", true);
            }
            if (node.isScrollable()) scrolling(node, item);
            nodes.put(item);
        }
        for (int i = 0; i < node.getChildCount(); i++) visit(node.getChild(i), depth + 1);
    }

    /** Frames of the WebViews in this window. Their page content is not visited. */
    private void webs(AccessibilityNodeInfo node, int depth, JSONArray frames) {
        if (node == null) { partial = true; return; }
        if (depth > 64 || ++visited > 512) throw new IllegalStateException("node limit exceeded");
        if (!node.isVisibleToUser()) return;
        if (value(node.getClassName()).equals("android.webkit.WebView")) {
            Rect r = new Rect();
            node.getBoundsInScreen(r);
            frames.put(box(r));
            return;
        }
        for (int i = 0; i < node.getChildCount(); i++) webs(node.getChild(i), depth + 1, frames);
    }

    /** Facts Workbench needs to tell a vertical list from a carousel. */
    private static void scrolling(AccessibilityNodeInfo node, JSONObject item) throws JSONException {
        JSONArray ways = new JSONArray();
        if (node.getActionList().contains(AccessibilityAction.ACTION_SCROLL_LEFT)
                || node.getActionList().contains(AccessibilityAction.ACTION_SCROLL_RIGHT)) ways.put("sideways");
        if (node.getActionList().contains(AccessibilityAction.ACTION_SCROLL_DOWN)
                || node.getActionList().contains(AccessibilityAction.ACTION_SCROLL_UP)) ways.put("vertical");
        for (String way : new String[] {"down", "up"}) if (action(node, way) != null) ways.put(way);
        AccessibilityNodeInfo.CollectionInfo size = node.getCollectionInfo();
        item.put("class", value(node.getClassName())).put("ways", ways)
            .put("rows", size == null ? -1 : size.getRowCount())
            .put("columns", size == null ? -1 : size.getColumnCount());
    }

    private static AccessibilityAction action(AccessibilityNodeInfo node, String name) {
        AccessibilityAction[] choices;
        switch (name) {
            case "down":
                choices = new AccessibilityAction[] {
                    AccessibilityAction.ACTION_SCROLL_DOWN, AccessibilityAction.ACTION_SCROLL_FORWARD};
                break;
            case "up":
                choices = new AccessibilityAction[] {
                    AccessibilityAction.ACTION_SCROLL_UP, AccessibilityAction.ACTION_SCROLL_BACKWARD};
                break;
            case "show":
                choices = new AccessibilityAction[] {AccessibilityAction.ACTION_SHOW_ON_SCREEN};
                break;
            case "click":
                choices = new AccessibilityAction[] {AccessibilityAction.ACTION_CLICK};
                break;
            default:
                return null;
        }
        for (AccessibilityAction choice : choices) if (node.getActionList().contains(choice)) return choice;
        return null;
    }

    /**
     * Windows above the active one, such as system bars and the keyboard.
     * A control under them counts as visible to the app but a tap misses it.
     */
    private JSONArray covers(UiAutomation ui, int active) {
        for (int i = 0; i < 10; i++) {
            List<AccessibilityWindowInfo> windows = ui.getWindows();
            for (AccessibilityWindowInfo own : windows) {
                if (own.getId() != active) continue;
                JSONArray result = new JSONArray();
                for (AccessibilityWindowInfo other : windows) {
                    if (other.getLayer() <= own.getLayer()) continue;
                    Rect r = new Rect();
                    other.getBoundsInScreen(r);
                    result.put(box(r));
                }
                return result;
            }
            android.os.SystemClock.sleep(120);
        }
        throw new IllegalStateException("windows unavailable");
    }

    /** Act once, and only if the node is exactly where the last read saw it. */
    private String act(UiAutomation ui) {
        int wanted = Integer.parseInt(request.getString("node"));
        for (int i = 0; i < 10; i++) {
            AccessibilityNodeInfo root = ui.getRootInActiveWindow();
            visited = 0;
            AccessibilityNodeInfo node = root == null ? null : find(root, wanted, false);
            if (node != null && node.isVisibleToUser() && here(root) && here(node)) {
                Rect r = new Rect();
                node.getBoundsInScreen(r);
                String act = request.getString("act");
                AccessibilityNodeInfo target = "click".equals(act) ? control(node) : node;
                AccessibilityAction action = target == null ? null : action(target, act);
                if (action != null && r.flattenToString().equals(request.getString("bounds")))
                    return target.performAction(action.getId()) ? "yes" : "no";
            }
            android.os.SystemClock.sleep(120);
        }
        return "stale";
    }

    /** The control a tap on this still identically named node would reach. */
    private AccessibilityNodeInfo control(AccessibilityNodeInfo node) {
        if (node.isPassword()) return null;
        String name = value(node.getViewIdResourceName()) + "\n" + value(node.getText()) + "\n"
            + value(node.getContentDescription());
        if (!encode(name).equals(request.getString("is"))) return null;
        for (AccessibilityNodeInfo at = node; at != null; at = at.getParent()) {
            if (at.isEditable() || at.isPassword() || !at.isEnabled() || !here(at)) return null;
            if (at.isClickable()) return at;
        }
        return null;
    }

    private boolean here(AccessibilityNodeInfo node) {
        return value(node.getPackageName()).equals(request.getString("pkg"));
    }

    /** Count nodes in visit order, even while crossing a WebView. A staged
     * discovery may act on web content only through the reviewed DOM checks. */
    private AccessibilityNodeInfo find(AccessibilityNodeInfo node, int wanted, boolean inWeb) {
        if (node == null || visited >= wanted) return null;
        if (request.containsKey("native") && "android.webkit.WebView".equals(value(node.getClassName())))
            inWeb = true;
        if (++visited == wanted) return inWeb ? null : node;
        for (int i = 0; i < node.getChildCount(); i++) {
            AccessibilityNodeInfo found = find(node.getChild(i), wanted, inWeb);
            if (found != null) return found;
        }
        return null;
    }

    private int visited;
}
