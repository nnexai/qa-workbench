package org.qa.list;

import android.content.Intent;
import android.os.Bundle;
import android.view.View;
import android.view.ViewGroup;
import android.widget.BaseAdapter;
import android.widget.Button;
import android.widget.HorizontalScrollView;
import android.widget.LinearLayout;
import android.widget.ListView;
import android.widget.TextView;

/** A long native list below a sideways strip that a scroll step must leave alone. */
public class MainActivity extends Screen {
    private static final int COUNT = 60;
    private static final int SHARED = 30;

    @Override public void onCreate(Bundle state) {
        super.onCreate(state);
        LinearLayout page = column();
        page.addView(text("Parcels", 22));
        TextView opened = text("Nothing opened", 18);
        opened.setId(R.id.opened);
        page.addView(opened);
        Button form = new Button(this);
        form.setId(R.id.open_form);
        form.setText("Open the form");
        form.setAllCaps(false);
        form.setOnClickListener(view -> startActivity(new Intent(this, FormActivity.class)));
        page.addView(form);

        LinearLayout chips = new LinearLayout(this);
        for (int i = 1; i <= 12; i++) chips.addView(text("Filter " + i, 16));
        HorizontalScrollView strip = new HorizontalScrollView(this);
        strip.addView(chips);
        page.addView(strip);

        ListView list = new ListView(this);
        list.setId(R.id.parcels);
        list.setAdapter(new Parcels());
        list.setOnItemClickListener((parent, row, position, id) -> {
            if (position != SHARED) opened.setText("Opened " + name(position));
        });
        show(page, list);
    }

    private static String name(int position) {
        int number = position < SHARED ? position + 1 : position;
        return "Parcel " + (number < 10 ? "0" : "") + number;
    }

    private final class Parcels extends BaseAdapter {
        @Override public int getCount() { return COUNT + 1; }
        @Override public Object getItem(int position) { return position; }
        @Override public long getItemId(int position) { return position; }

        @Override public View getView(int position, View old, ViewGroup parent) {
            if (position != SHARED) return text(name(position), 20);
            // Both labels are always on screen together, so neither is unique.
            LinearLayout pair = new LinearLayout(MainActivity.this);
            pair.addView(text("Shared label", 20));
            pair.addView(text("Shared label", 20));
            return pair;
        }
    }
}
