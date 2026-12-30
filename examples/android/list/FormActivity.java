package org.qa.list;

import android.os.Bundle;
import android.widget.Button;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;

/** A page taller than the screen, with its only button at the bottom. */
public class FormActivity extends Screen {
    @Override public void onCreate(Bundle state) {
        super.onCreate(state);
        LinearLayout page = column();
        TextView status = text("Form not sent", 22);
        status.setId(R.id.form_status);
        page.addView(status);
        LinearLayout questions = column();
        for (int i = 1; i <= 30; i++) questions.addView(text("Question " + i, 18));
        Button send = new Button(this);
        send.setId(R.id.send);
        send.setText("Send");
        send.setAllCaps(false);
        send.setOnClickListener(view -> status.setText("Form sent"));
        questions.addView(send);
        ScrollView form = new ScrollView(this);
        form.setId(R.id.form);
        form.addView(questions);
        show(page, form);
    }
}
