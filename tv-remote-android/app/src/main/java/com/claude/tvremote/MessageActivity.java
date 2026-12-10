package com.claude.tvremote;

import android.app.Activity;
import android.content.Intent;
import android.graphics.Color;
import android.graphics.Typeface;
import android.graphics.drawable.GradientDrawable;
import android.media.Ringtone;
import android.media.RingtoneManager;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.util.TypedValue;
import android.view.Gravity;
import android.view.KeyEvent;
import android.view.View;
import android.view.WindowManager;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import android.widget.TextView;

import java.text.SimpleDateFormat;
import java.util.Date;
import java.util.Locale;

/**
 * Runs on the TV. The phone opens it with an app link:
 *   tvmsg://show?t=<message>&s=<seconds, 0 = until dismissed>&f=<sender>
 * Opened from the TV's launcher with no link, it shows that the TV is ready.
 */
public class MessageActivity extends Activity {

    private static final int MAX_LEN = 300;

    private final Handler handler = new Handler(Looper.getMainLooper());
    private final Runnable closer = this::finish;

    private LinearLayout card;
    private TextView label, body, hint;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        if (Build.VERSION.SDK_INT >= 27) {
            setTurnScreenOn(true);
            setShowWhenLocked(true);
        }
        buildUi();
        show(getIntent());
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        show(intent);
    }

    private int dp(float v) {
        return (int) TypedValue.applyDimension(TypedValue.COMPLEX_UNIT_DIP, v, getResources().getDisplayMetrics());
    }

    private TextView text(float sp, int color, boolean bold) {
        TextView t = new TextView(this);
        t.setTextSize(TypedValue.COMPLEX_UNIT_SP, sp);
        t.setTextColor(color);
        t.setGravity(Gravity.CENTER);
        t.setTextDirection(View.TEXT_DIRECTION_FIRST_STRONG);
        if (bold) t.setTypeface(Typeface.DEFAULT_BOLD);
        return t;
    }

    private void buildUi() {
        FrameLayout root = new FrameLayout(this);
        root.setBackgroundColor(Color.parseColor("#B3000000"));

        card = new LinearLayout(this);
        card.setOrientation(LinearLayout.VERTICAL);
        card.setGravity(Gravity.CENTER_HORIZONTAL);
        card.setPadding(dp(48), dp(36), dp(48), dp(32));
        GradientDrawable bg = new GradientDrawable();
        bg.setColor(Color.parseColor("#F21D1F23"));
        bg.setCornerRadius(dp(28));
        bg.setStroke(dp(3), Color.parseColor("#2EC4B6"));
        card.setBackground(bg);
        card.setElevation(dp(16));

        label = text(20, Color.parseColor("#2EC4B6"), true);
        body = text(42, Color.WHITE, true);
        body.setLineSpacing(0, 1.15f);
        body.setPadding(0, dp(18), 0, dp(18));
        hint = text(15, Color.parseColor("#9A9CA3"), false);

        card.addView(label);
        card.addView(body);
        card.addView(hint);

        int maxW = (int) (getResources().getDisplayMetrics().widthPixels * 0.8f);
        FrameLayout.LayoutParams lp = new FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.WRAP_CONTENT, FrameLayout.LayoutParams.WRAP_CONTENT, Gravity.CENTER);
        root.addView(card, lp);
        body.setMaxWidth(maxW - dp(96));
        label.setMaxWidth(maxW - dp(96));
        root.setOnClickListener(v -> finish());
        setContentView(root);
    }

    private void show(Intent intent) {
        handler.removeCallbacks(closer);
        Uri u = intent == null ? null : intent.getData();
        String msg = u == null ? null : u.getQueryParameter("t");

        if (msg == null || msg.trim().isEmpty()) {
            label.setText("ريموت التلفزيون");
            body.setText("✓ التلفزيون جاهز يستقبل الرسائل");
            body.setTextSize(TypedValue.COMPLEX_UNIT_SP, 32);
            hint.setText("أرسل رسالة من تطبيق ريموت التلفزيون في جوالك • اضغط OK للإغلاق");
            animateIn();
            return;
        }

        msg = msg.trim();
        if (msg.length() > MAX_LEN) msg = msg.substring(0, MAX_LEN) + "…";
        String from = u.getQueryParameter("f");
        int secs = 10;
        try { secs = Integer.parseInt(u.getQueryParameter("s")); } catch (Exception ignored) {}
        secs = Math.max(0, Math.min(secs, 600));

        String time = new SimpleDateFormat("h:mm a", new Locale("ar")).format(new Date());
        label.setText((from == null || from.trim().isEmpty() ? "📩 رسالة جديدة" : "📩 رسالة من " + from.trim()) + "  •  " + time);
        body.setText(msg);
        body.setTextSize(TypedValue.COMPLEX_UNIT_SP, msg.length() > 120 ? 30 : msg.length() > 50 ? 36 : 44);
        hint.setText(secs > 0 ? "تختفي بعد " + secs + " ثانية • اضغط OK للإغلاق" : "اضغط OK للإغلاق");

        animateIn();
        chime();
        if (secs > 0) handler.postDelayed(closer, secs * 1000L);
    }

    private void animateIn() {
        card.setAlpha(0f);
        card.setScaleX(0.92f);
        card.setScaleY(0.92f);
        card.animate().alpha(1f).scaleX(1f).scaleY(1f).setDuration(280).start();
    }

    private void chime() {
        try {
            Ringtone r = RingtoneManager.getRingtone(this, RingtoneManager.getDefaultUri(RingtoneManager.TYPE_NOTIFICATION));
            if (r != null) r.play();
        } catch (Exception ignored) {}
    }

    @Override
    public boolean onKeyDown(int keyCode, KeyEvent event) {
        switch (keyCode) {
            case KeyEvent.KEYCODE_DPAD_CENTER:
            case KeyEvent.KEYCODE_ENTER:
            case KeyEvent.KEYCODE_BACK:
            case KeyEvent.KEYCODE_ESCAPE:
                finish();
                return true;
        }
        return super.onKeyDown(keyCode, event);
    }

    @Override
    protected void onDestroy() {
        handler.removeCallbacks(closer);
        super.onDestroy();
    }
}
