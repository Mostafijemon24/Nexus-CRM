package app.nexus.phone;

import android.Manifest;
import android.app.Activity;
import android.app.KeyguardManager;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.graphics.Color;
import android.graphics.drawable.GradientDrawable;
import android.os.Build;
import android.os.Bundle;
import android.view.Gravity;
import android.view.WindowManager;
import android.widget.Button;
import android.widget.LinearLayout;
import android.widget.TextView;

/** The full screen while somebody calls and during the call. It works above the lock screen and shows only who calls. */
public class RingActivity extends Activity implements Ring.Watcher {

    private LinearLayout box;
    private final Runnable clock = this::tick;
    private TextView time;

    @Override
    protected void onCreate(Bundle b) {
        super.onCreate(b);
        Ring.use(this);
        if (Build.VERSION.SDK_INT >= 27) {
            setShowWhenLocked(true);
            setTurnScreenOn(true);
        } else getWindow().addFlags(WindowManager.LayoutParams.FLAG_SHOW_WHEN_LOCKED | WindowManager.LayoutParams.FLAG_TURN_SCREEN_ON);
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        box = new LinearLayout(this);
        box.setOrientation(LinearLayout.VERTICAL);
        box.setGravity(Gravity.CENTER);
        box.setBackgroundColor(Color.parseColor("#11151F"));
        int p = dp(28);
        box.setPadding(p, p, p, p);
        setContentView(box);
        take(getIntent());
    }

    @Override
    protected void onNewIntent(Intent i) {
        super.onNewIntent(i);
        take(i);
    }

    private void take(Intent i) {
        if (!Ring.busy()) {
            finish();
            return;
        }
        if ("answer".equals(i.getAction())) answer();
        changed();
    }

    @Override
    protected void onStart() {
        super.onStart();
        Ring.screen = this;
        changed();
    }

    @Override
    protected void onStop() {
        super.onStop();
        Ring.screen = null;
        Ring.MAIN.removeCallbacks(clock);
    }

    private void answer() {
        // The other kind of call is taken inside the app, and Android asks for the code of the phone first.
        if (!Ring.go.isEmpty()) {
            KeyguardManager k = getSystemService(KeyguardManager.class);
            if (k.isKeyguardLocked()) k.requestDismissKeyguard(this, new KeyguardManager.KeyguardDismissCallback() {
                @Override
                public void onDismissSucceeded() {
                    Ring.answer();
                }
            });
            else Ring.answer();
            return;
        }
        if (checkSelfPermission(Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) requestPermissions(new String[] { Manifest.permission.RECORD_AUDIO }, 1);
        else Ring.answer();
    }

    @Override
    public void onRequestPermissionsResult(int code, String[] names, int[] got) {
        super.onRequestPermissionsResult(code, names, got);
        if (got.length > 0 && got[0] == PackageManager.PERMISSION_GRANTED) Ring.answer();
    }

    private int dp(int n) {
        return Math.round(n * getResources().getDisplayMetrics().density);
    }

    private TextView line(String s, int size, String color) {
        TextView t = new TextView(this);
        t.setText(s);
        t.setTextSize(size);
        t.setTextColor(Color.parseColor(color));
        t.setGravity(Gravity.CENTER);
        t.setPadding(0, 0, 0, dp(8));
        box.addView(t);
        return t;
    }

    private void button(LinearLayout row, String s, String color, Runnable r) {
        Button b = new Button(this);
        b.setText(s);
        b.setAllCaps(false);
        b.setTextColor(Color.WHITE);
        b.setTextSize(17);
        GradientDrawable g = new GradientDrawable();
        g.setColor(Color.parseColor(color));
        g.setCornerRadius(dp(14));
        b.setBackground(g);
        LinearLayout.LayoutParams l = new LinearLayout.LayoutParams(0, dp(56), 1);
        l.setMargins(dp(6), dp(6), dp(6), dp(6));
        b.setOnClickListener(v -> r.run());
        row.addView(b, l);
    }

    private LinearLayout row() {
        LinearLayout r = new LinearLayout(this);
        box.addView(r, new LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT));
        return r;
    }

    @Override
    public void changed() {
        if (!Ring.busy()) {
            finish();
            return;
        }
        box.removeAllViews();
        boolean in = Ring.state.equals("incoming");
        line(in ? Ring.word("incoming", "Incoming call") : Ring.word("live", "On a call"), 15, "#A7B0C4");
        line(Ring.name.isEmpty() ? Ring.number : Ring.name, 30, "#FFFFFF");
        if (!Ring.name.isEmpty() && !Ring.name.equals(Ring.number)) line(Ring.number, 16, "#A7B0C4");
        time = in ? null : line("", 18, "#FFFFFF");
        LinearLayout a = row();
        a.setPadding(0, dp(48), 0, 0);
        if (in) {
            button(a, Ring.word("decline", "Decline"), "#C0362C", Ring::decline);
            button(a, Ring.word("answer", "Answer"), "#12834B", this::answer);
        } else {
            button(a, Ring.muted ? Ring.word("unmute", "Microphone on") : Ring.word("mute", "Mute"), Ring.muted ? "#2F5BFF" : "#2B3245", () -> Ring.mute(!Ring.muted));
            button(a, Ring.word("speaker", "Speaker"), Ring.loud ? "#2F5BFF" : "#2B3245", () -> Ring.speaker(!Ring.loud));
            LinearLayout b = row();
            button(b, Ring.word("app", "Open the app"), "#2B3245", () -> {
                Ring.open(this, "");
                finish();
            });
            button(b, Ring.word("end", "End call"), "#C0362C", Ring::hang);
        }
        tick();
    }

    private void tick() {
        Ring.MAIN.removeCallbacks(clock);
        if (time == null) return;
        long s = Ring.state.equals("live") ? (System.currentTimeMillis() - Ring.since) / 1000 : 0;
        time.setText(String.format(java.util.Locale.ROOT, "%d:%02d", s / 60, s % 60));
        Ring.MAIN.postDelayed(clock, 1000);
    }
}
