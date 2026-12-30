package org.qa.hybrid;

import android.app.Activity;
import android.content.res.ColorStateList;
import android.graphics.Color;
import android.graphics.Insets;
import android.graphics.Typeface;
import android.graphics.drawable.GradientDrawable;
import android.graphics.drawable.RippleDrawable;
import android.view.Gravity;
import android.view.View;
import android.view.ViewGroup.LayoutParams;
import android.view.WindowInsets;
import android.view.WindowInsetsController;
import android.widget.Button;
import android.widget.LinearLayout;
import android.widget.TextView;

/** A few native building blocks that match the web pages. */
final class Look {
    static final int INK = Color.rgb(28, 43, 38);
    static final int SOFT = Color.rgb(91, 106, 99);
    static final int GREEN = Color.rgb(31, 77, 63);
    static final int CREAM = Color.rgb(246, 243, 236);
    private static final int LINE = Color.rgb(226, 220, 205);

    private final Activity activity;

    Look(Activity activity) {
        this.activity = activity;
    }

    int dp(float value) {
        return Math.round(value * activity.getResources().getDisplayMetrics().density);
    }

    LinearLayout column(int side, int ends) {
        LinearLayout view = new LinearLayout(activity);
        view.setOrientation(LinearLayout.VERTICAL);
        view.setPadding(dp(side), dp(ends), dp(side), dp(ends));
        return view;
    }

    LinearLayout card() {
        LinearLayout view = column(20, 18);
        GradientDrawable shape = shape(Color.WHITE, 20);
        shape.setStroke(dp(1), LINE);
        view.setBackground(shape);
        return view;
    }

    TextView text(String value, int size, int color, boolean strong) {
        TextView view = new TextView(activity);
        view.setText(value);
        view.setTextSize(size);
        view.setTextColor(color);
        view.setLineSpacing(0, 1.12f);
        if (strong) view.setTypeface(Typeface.create("sans-serif-medium", Typeface.NORMAL));
        return view;
    }

    Button button(int id, String label, Runnable action) {
        Button view = new Button(activity);
        view.setId(id);
        view.setText(label);
        view.setAllCaps(false);
        view.setTextSize(17);
        view.setTextColor(Color.WHITE);
        view.setMinHeight(dp(56));
        view.setStateListAnimator(null);
        view.setBackground(new RippleDrawable(ColorStateList.valueOf(0x33FFFFFF), shape(GREEN, 16), null));
        view.setOnClickListener(clicked -> action.run());
        return view;
    }

    TextView badge(String symbol) {
        TextView view = text(symbol, 30, Color.WHITE, true);
        view.setGravity(Gravity.CENTER);
        view.setBackground(shape(GREEN, 36));
        view.setImportantForAccessibility(View.IMPORTANT_FOR_ACCESSIBILITY_NO);
        return view;
    }

    /** Full width, below the previous view by the given gap. */
    void add(LinearLayout parent, View child, int gap) {
        LinearLayout.LayoutParams at = new LinearLayout.LayoutParams(LayoutParams.MATCH_PARENT, LayoutParams.WRAP_CONTENT);
        at.topMargin = dp(gap);
        parent.addView(child, at);
    }

    void show(View content) {
        LinearLayout frame = column(0, 0);
        frame.setBackgroundColor(CREAM);
        frame.addView(content, new LinearLayout.LayoutParams(LayoutParams.MATCH_PARENT, 0, 1));
        frame.setOnApplyWindowInsetsListener((view, insets) -> {
            Insets edge = insets.getInsets(WindowInsets.Type.systemBars() | WindowInsets.Type.displayCutout());
            view.setPadding(edge.left, edge.top, edge.right, edge.bottom);
            return WindowInsets.CONSUMED;
        });
        activity.setContentView(frame);
        int dark = WindowInsetsController.APPEARANCE_LIGHT_STATUS_BARS | WindowInsetsController.APPEARANCE_LIGHT_NAVIGATION_BARS;
        frame.getWindowInsetsController().setSystemBarsAppearance(dark, dark);
    }

    private GradientDrawable shape(int color, int radius) {
        GradientDrawable shape = new GradientDrawable();
        shape.setColor(color);
        shape.setCornerRadius(dp(radius));
        return shape;
    }
}
