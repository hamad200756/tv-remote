package com.claude.banksms;

import android.Manifest;
import android.annotation.SuppressLint;
import android.app.Activity;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.database.Cursor;
import android.graphics.Color;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.webkit.JavascriptInterface;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.widget.Toast;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.OutputStream;
import java.nio.charset.StandardCharsets;
import java.util.HashSet;
import java.util.Set;

public class MainActivity extends Activity {

    private static final int REQ_SMS = 1;
    private static final int REQ_SAVE = 2;
    private static final String SMS_RECEIVED = "android.provider.Telephony.SMS_RECEIVED";

    private WebView web;
    private SharedPreferences prefs;
    private final Handler main = new Handler(Looper.getMainLooper());
    private String pendingSave;
    private boolean receiverOn;

    /** Refreshes the page shortly after a new SMS arrives (it is written to the inbox a moment later). */
    private final BroadcastReceiver smsReceiver = new BroadcastReceiver() {
        @Override
        public void onReceive(Context c, Intent i) {
            main.postDelayed(() -> js("window.onNewSms && onNewSms()"), 2500);
        }
    };

    @SuppressLint({"SetJavaScriptEnabled", "AddJavascriptInterface"})
    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        getWindow().setStatusBarColor(Color.parseColor("#121316"));
        getWindow().setNavigationBarColor(Color.parseColor("#121316"));
        prefs = getSharedPreferences("bank", MODE_PRIVATE);

        web = new WebView(this);
        web.setBackgroundColor(Color.parseColor("#121316"));
        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setAllowFileAccess(false);
        s.setAllowContentAccess(false);
        web.addJavascriptInterface(new Bridge(), "Android");
        setContentView(web);
        web.loadUrl("file:///android_asset/index.html");
    }

    @Override
    protected void onResume() {
        super.onResume();
        registerSmsReceiver();
        js("window.onResumeApp && onResumeApp()");
    }

    @Override
    protected void onPause() {
        super.onPause();
        if (receiverOn) {
            try { unregisterReceiver(smsReceiver); } catch (Exception ignored) { }
            receiverOn = false;
        }
    }

    private void registerSmsReceiver() {
        if (receiverOn || checkSelfPermission(Manifest.permission.RECEIVE_SMS) != PackageManager.PERMISSION_GRANTED) return;
        IntentFilter f = new IntentFilter(SMS_RECEIVED);
        f.setPriority(999);
        if (Build.VERSION.SDK_INT >= 33) registerReceiver(smsReceiver, f, Context.RECEIVER_EXPORTED);
        else registerReceiver(smsReceiver, f);
        receiverOn = true;
    }

    private void js(String code) {
        main.post(() -> { if (web != null) web.evaluateJavascript(code, null); });
    }

    @Override
    public void onBackPressed() {
        web.evaluateJavascript("window.goBack ? goBack() : false", v -> {
            if (!"true".equals(v)) MainActivity.super.onBackPressed();
        });
    }

    @Override
    public void onRequestPermissionsResult(int code, String[] perms, int[] results) {
        super.onRequestPermissionsResult(code, perms, results);
        if (code == REQ_SMS) {
            registerSmsReceiver();
            js("window.onPermission && onPermission(" + hasSms() + ")");
        }
    }

    private boolean hasSms() {
        return checkSelfPermission(Manifest.permission.READ_SMS) == PackageManager.PERMISSION_GRANTED;
    }

    @Override
    protected void onActivityResult(int req, int res, Intent data) {
        super.onActivityResult(req, res, data);
        if (req != REQ_SAVE) return;
        String content = pendingSave;
        pendingSave = null;
        if (res != RESULT_OK || data == null || data.getData() == null || content == null) return;
        try (OutputStream os = getContentResolver().openOutputStream(data.getData())) {
            os.write(new byte[]{(byte) 0xEF, (byte) 0xBB, (byte) 0xBF}); // UTF-8 BOM so Excel shows Arabic
            os.write(content.getBytes(StandardCharsets.UTF_8));
            Toast.makeText(this, "تم حفظ الملف", Toast.LENGTH_SHORT).show();
        } catch (Exception e) {
            Toast.makeText(this, "تعذر الحفظ: " + e.getMessage(), Toast.LENGTH_LONG).show();
        }
    }

    /** Senders that look like a business id (letters or a short code), or that the user added. */
    private static boolean candidateSender(String addr, Set<String> custom) {
        if (addr == null) return false;
        String a = addr.trim();
        if (custom.contains(a.toLowerCase())) return true;
        for (int i = 0; i < a.length(); i++) if (Character.isLetter(a.charAt(i))) return true;
        String digits = a.replaceAll("[^0-9]", "");
        return digits.length() > 0 && digits.length() <= 6;
    }

    private class Bridge {
        @JavascriptInterface
        public boolean hasPermission() { return hasSms(); }

        @JavascriptInterface
        public void requestPermission() {
            main.post(() -> requestPermissions(new String[]{
                    Manifest.permission.READ_SMS, Manifest.permission.RECEIVE_SMS}, REQ_SMS));
        }

        /** Returns inbox messages newer than sinceMillis from likely bank senders as a JSON array. */
        @JavascriptInterface
        public String readSms(double sinceMillis) {
            JSONArray out = new JSONArray();
            if (!hasSms()) return out.toString();
            Set<String> custom = new HashSet<>();
            try {
                JSONArray c = new JSONArray(prefs.getString("senders", "[]"));
                for (int i = 0; i < c.length(); i++) custom.add(c.getString(i).trim().toLowerCase());
            } catch (Exception ignored) { }
            String sel = sinceMillis > 0 ? "date >= ?" : null;
            String[] args = sinceMillis > 0 ? new String[]{String.valueOf((long) sinceMillis)} : null;
            try (Cursor cur = getContentResolver().query(Uri.parse("content://sms/inbox"),
                    new String[]{"_id", "address", "body", "date"}, sel, args, "date DESC")) {
                if (cur == null) return out.toString();
                while (cur.moveToNext()) {
                    String addr = cur.getString(1);
                    if (!candidateSender(addr, custom)) continue;
                    JSONObject o = new JSONObject();
                    o.put("id", cur.getLong(0));
                    o.put("a", addr);
                    o.put("b", cur.getString(2));
                    o.put("d", cur.getLong(3));
                    out.put(o);
                }
            } catch (Exception e) {
                return "{\"error\":" + JSONObject.quote(String.valueOf(e.getMessage())) + "}";
            }
            return out.toString();
        }

        /** Opens this app's system settings page (to allow restricted settings / grant SMS manually). */
        @JavascriptInterface
        public void openAppSettings() {
            main.post(() -> {
                Intent i = new Intent(android.provider.Settings.ACTION_APPLICATION_DETAILS_SETTINGS,
                        Uri.fromParts("package", getPackageName(), null));
                startActivity(i);
            });
        }

        @JavascriptInterface
        public String getPref(String key) { return prefs.getString(key, null); }

        @JavascriptInterface
        public void setPref(String key, String value) {
            if (value == null) prefs.edit().remove(key).apply();
            else prefs.edit().putString(key, value).apply();
        }

        @JavascriptInterface
        public void saveFile(String name, String content) {
            main.post(() -> {
                pendingSave = content;
                Intent i = new Intent(Intent.ACTION_CREATE_DOCUMENT);
                i.addCategory(Intent.CATEGORY_OPENABLE);
                i.setType("text/csv");
                i.putExtra(Intent.EXTRA_TITLE, name);
                try { startActivityForResult(i, REQ_SAVE); }
                catch (Exception e) { toast("لا يوجد تطبيق لحفظ الملفات"); }
            });
        }

        @JavascriptInterface
        public void shareText(String text) {
            main.post(() -> {
                Intent i = new Intent(Intent.ACTION_SEND);
                i.setType("text/plain");
                i.putExtra(Intent.EXTRA_TEXT, text);
                startActivity(Intent.createChooser(i, "مشاركة التقرير"));
            });
        }

        @JavascriptInterface
        public void toast(String msg) {
            main.post(() -> Toast.makeText(MainActivity.this, msg, Toast.LENGTH_SHORT).show());
        }
    }
}
