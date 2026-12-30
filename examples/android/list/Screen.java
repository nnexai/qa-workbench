package org.qa.list;

import android.app.Activity;
import android.graphics.Insets;
import android.view.View;
import android.view.ViewGroup;
import android.view.WindowInsets;
import android.widget.LinearLayout;
import android.widget.TextView;

/** Shared layout. The scrolling area runs under the navigation bar, as in many apps. */
abstract class Screen extends Activity {
    TextView text(String value, int size) {
        TextView view = new TextView(this);
        view.setText(value);
        view.setTextSize(size);
        view.setPadding(32, 24, 32, 24);
        return view;
    }

    LinearLayout column() {
        LinearLayout view = new LinearLayout(this);
        view.setOrientation(LinearLayout.VERTICAL);
        return view;
    }

    void show(LinearLayout page, ViewGroup scrolling) {
        page.addView(scrolling, new LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, 0, 1));
        scrolling.setClipToPadding(false);
        page.setOnApplyWindowInsetsListener((View view, WindowInsets insets) -> {
            Insets bars = insets.getInsets(WindowInsets.Type.systemBars());
            view.setPadding(0, bars.top, 0, 0);
            scrolling.setPadding(0, 0, 0, bars.bottom);
            return insets;
        });
        setContentView(page);
    }
}
