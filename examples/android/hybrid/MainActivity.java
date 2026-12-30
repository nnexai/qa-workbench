package org.qa.hybrid;

import android.annotation.SuppressLint;
import android.app.Activity;
import android.content.pm.ApplicationInfo;
import android.graphics.Bitmap;
import android.net.Uri;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.view.ViewGroup.LayoutParams;
import android.webkit.CookieManager;
import android.webkit.RenderProcessGoneDetail;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;
import android.window.OnBackInvokedCallback;
import android.window.OnBackInvokedDispatcher;
import java.io.ByteArrayInputStream;
import java.security.GeneralSecurityException;
import java.util.Map;
import java.util.concurrent.Callable;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import org.json.JSONObject;

/** Native start, web catalog and sign-in, then a native confirmation the server agrees with. */
public class MainActivity extends Activity implements Bridge.Host {
    private interface Use<T> { void with(T value); }

    private final ExecutorService network = Executors.newSingleThreadExecutor();
    private final Bridge bridge = new Bridge(this);
    private final Look look = new Look(this);
    private final OnBackInvokedCallback back = () -> showStart(null);
    private boolean backTaken;

    // All of this belongs to one visit to the web view and ends with it.
    private WebView web;
    private TextView status;
    private SignIn signIn;
    private SignIn.Account account;
    private boolean connected;
    private boolean confirming;

    @Override public void onCreate(Bundle state) {
        super.onCreate(state);
        showStart(null);
    }

    @Override protected void onDestroy() {
        leaveWeb();
        network.shutdownNow();
        super.onDestroy();
    }

    private void showStart(String notice) {
        leaveWeb();
        takeBack(false);
        LinearLayout page = look.column(24, 32);
        look.add(page, look.text("Quiet Hours", 16, Look.GREEN, true), 0);
        look.add(page, look.text("Find a quiet place", 34, Look.INK, true), 28);
        look.add(page, look.text("Reserve a calm desk for a morning of focused work.", 18, Look.SOFT, false), 10);
        LinearLayout card = look.card();
        look.add(card, look.text("How it works", 17, Look.INK, true), 0);
        look.add(card, look.text("1.  Choose a space", 16, Look.SOFT, false), 10);
        look.add(card, look.text("2.  Sign in with the sample account", 16, Look.SOFT, false), 6);
        look.add(card, look.text("3.  Get your confirmation here", 16, Look.SOFT, false), 6);
        look.add(page, card, 28);
        if (notice != null) {
            TextView view = look.text(notice, 16, Look.INK, true);
            view.setId(R.id.notice);
            look.add(page, view, 20);
        }
        look.add(page, look.button(R.id.browse, "Browse spaces", this::showWeb), 24);
        look.add(page, look.text("Test build with synthetic data", 14, Look.SOFT, false), 16);
        scroll(page);
    }

    private void showConfirmation(String name, String when) {
        leaveWeb();
        takeBack(true);
        LinearLayout page = look.column(24, 40);
        page.addView(look.badge("✓"), new LinearLayout.LayoutParams(look.dp(72), look.dp(72)));
        look.add(page, look.text("Reservation confirmed", 30, Look.INK, true), 24);
        look.add(page, look.text("The desk is held for the sample account.", 17, Look.SOFT, false), 8);
        LinearLayout card = look.card();
        TextView space = look.text(name, 20, Look.INK, true);
        space.setId(R.id.confirmed_space);
        look.add(card, space, 0);
        TextView time = look.text(when, 17, Look.SOFT, false);
        time.setId(R.id.confirmed_time);
        look.add(card, time, 4);
        look.add(page, card, 28);
        look.add(page, look.button(R.id.done, "Done", () -> showStart(null)), 24);
        scroll(page);
    }

    private void scroll(LinearLayout page) {
        ScrollView view = new ScrollView(this);
        view.setFillViewport(true);
        view.addView(page);
        look.show(view);
    }

    // JavaScript runs only on pages of the sandbox, which name their exact script.
    @SuppressLint("SetJavaScriptEnabled")
    private void showWeb() {
        leaveWeb();
        takeBack(true);
        if ((getApplicationInfo().flags & ApplicationInfo.FLAG_DEBUGGABLE) != 0)
            WebView.setWebContentsDebuggingEnabled(true);
        web = new WebView(this);
        web.setBackgroundColor(Look.CREAM);
        WebSettings settings = web.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setAllowFileAccess(false);
        settings.setAllowContentAccess(false);
        settings.setGeolocationEnabled(false);
        settings.setCacheMode(WebSettings.LOAD_NO_CACHE);
        settings.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        CookieManager.getInstance().setAcceptCookie(false);
        web.setWebViewClient(new Pages());

        LinearLayout page = look.column(0, 0);
        LinearLayout head = look.column(20, 14);
        look.add(head, look.text("Quiet Hours", 20, Look.INK, true), 0);
        status = look.text("Browsing as a guest", 15, Look.SOFT, false);
        status.setId(R.id.account);
        look.add(head, status, 2);
        page.addView(head);
        page.addView(web, new LinearLayout.LayoutParams(LayoutParams.MATCH_PARENT, 0, 1));
        look.show(page);
        web.loadUrl(Sandbox.ORIGIN + "/catalog");
    }

    /** End the visit. Late results from it are ignored and its secrets dropped. */
    private void leaveWeb() {
        bridge.close();
        signIn = null;
        account = null;
        status = null;
        connected = confirming = false;
        WebView old = web;
        web = null;
        // This can run inside a callback of the same web view.
        if (old != null) new Handler(Looper.getMainLooper()).post(old::destroy);
    }

    private void takeBack(boolean take) {
        if (take == backTaken) return;
        backTaken = take;
        OnBackInvokedDispatcher system = getOnBackInvokedDispatcher();
        if (take) system.registerOnBackInvokedCallback(OnBackInvokedDispatcher.PRIORITY_DEFAULT, back);
        else system.unregisterOnBackInvokedCallback(back);
    }

    @Override public void signIn() {
        if (web == null || account != null || signIn != null) return;
        try {
            signIn = new SignIn();
            bridge.close();
            web.loadUrl(signIn.address());
        } catch (GeneralSecurityException e) {
            showStart("Sign-in is not available on this phone.");
        }
    }

    private void finishSignIn(Uri answer) {
        SignIn attempt = signIn;
        // An answer nobody asked for, or a second one, has no effect.
        if (attempt == null) return;
        signIn = null;
        background(() -> attempt.finish(answer), "The sign-in could not be verified.", result -> {
            account = result;
            status.setText("Signed in as " + result.name);
            web.loadUrl(Sandbox.ORIGIN + "/catalog");
        });
    }

    @Override public String access() {
        return account == null || confirming ? null : account.token;
    }

    /** The page only reports a reservation. The server has to confirm it to the app. */
    @Override public void reserved(String reservation) {
        if (account == null || confirming) return;
        confirming = true;
        String token = account.token;
        background(() -> {
            JSONObject found = Sandbox.get("/reservation", token);
            if (!found.getString("reservation").equals(reservation)) throw new GeneralSecurityException("reservation");
            return new String[] {found.getString("name"), found.getString("when")};
        }, "The reservation could not be confirmed.", found -> showConfirmation(found[0], found[1]));
    }

    private <T> void background(Callable<T> work, String problem, Use<T> done) {
        WebView visit = web;
        network.execute(() -> {
            T result = null;
            String failed = null;
            try {
                result = work.call();
            } catch (SignIn.Declined e) {
                failed = "You did not sign in. Nothing was reserved.";
            } catch (Exception e) {
                failed = problem;
            }
            T value = result;
            String notice = failed;
            runOnUiThread(() -> {
                if (visit == null || visit != web) return;
                if (notice != null) showStart(notice);
                else done.with(value);
            });
        });
    }

    private final class Pages extends WebViewClient {
        @Override public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
            return !Sandbox.isPage(request.getUrl());
        }

        /** Runs off the main thread. Null lets the web view make the request. */
        @Override public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
            Uri uri = request.getUrl();
            if ("data".equals(uri.getScheme()) || Sandbox.isPage(uri)
                    || (Sandbox.owns(uri) && "/reserve".equals(uri.getEncodedPath()))) return null;
            return new WebResourceResponse("text/plain", "utf-8", 403, "Blocked", Map.of(),
                new ByteArrayInputStream(new byte[0]));
        }

        @Override public void onPageStarted(WebView view, String url, Bitmap icon) {
            if (view != web) return;
            connected = false;
            bridge.close();
        }

        /** The document and its script have loaded, so the page is listening. */
        @Override public void onPageFinished(WebView view, String url) {
            if (view != web) return;
            Uri uri = Uri.parse(url);
            if (!Sandbox.isPage(uri)) return;
            if ("/callback".equals(uri.getEncodedPath())) finishSignIn(uri);
            else if ("/catalog".equals(uri.getEncodedPath()) && !connected && signIn == null) {
                connected = true;
                bridge.connect(view, account != null);
            }
        }

        @Override public void onReceivedError(WebView view, WebResourceRequest request, WebResourceError error) {
            if (view == web && request.isForMainFrame()) showStart("The sandbox could not be reached.");
        }

        @Override public void onReceivedHttpError(WebView view, WebResourceRequest request, WebResourceResponse response) {
            if (view == web && request.isForMainFrame()) showStart("The sandbox refused this step.");
        }

        @Override public boolean onRenderProcessGone(WebView view, RenderProcessGoneDetail detail) {
            if (view == web) showStart("The page stopped working.");
            return true;
        }
    }
}
