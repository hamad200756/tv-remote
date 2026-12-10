package com.claude.tvremote;

import android.annotation.SuppressLint;
import android.app.Activity;
import android.content.ClipData;
import android.content.ClipboardManager;
import android.content.Context;
import android.content.SharedPreferences;
import android.graphics.Color;
import android.net.Uri;
import android.net.nsd.NsdManager;
import android.net.nsd.NsdServiceInfo;
import android.net.wifi.WifiManager;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.util.Base64;
import android.view.HapticFeedbackConstants;
import android.view.KeyEvent;
import android.view.Window;
import android.webkit.JavascriptInterface;
import android.webkit.WebSettings;
import android.webkit.WebView;

import org.json.JSONObject;

import java.util.ArrayDeque;
import java.util.HashSet;
import java.util.Set;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

public class MainActivity extends Activity implements TvRemote.Listener {

    private static final String SERVICE_TYPE = "_androidtvremote2._tcp";

    private WebView web;
    private SharedPreferences prefs;
    private final ExecutorService net = Executors.newSingleThreadExecutor();
    private final Handler main = new Handler(Looper.getMainLooper());

    private CertUtil.Identity identity;
    private TvRemote remote;
    private String host;
    private boolean resumed;
    private boolean wantConnected;

    private NsdManager nsd;
    private NsdManager.DiscoveryListener discovery;
    private WifiManager.MulticastLock multicastLock;
    private final ArrayDeque<NsdServiceInfo> resolveQueue = new ArrayDeque<>();
    private boolean resolving;

    @SuppressLint({"SetJavaScriptEnabled", "AddJavascriptInterface"})
    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        Window w = getWindow();
        w.setStatusBarColor(Color.parseColor("#0f1012"));
        w.setNavigationBarColor(Color.parseColor("#0f1012"));

        prefs = getSharedPreferences("tv", MODE_PRIVATE);
        host = prefs.getString("host", null);

        web = new WebView(this);
        web.setBackgroundColor(Color.parseColor("#0f1012"));
        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setAllowFileAccess(false);
        s.setAllowContentAccess(false);
        web.addJavascriptInterface(new Bridge(), "Android");
        web.setHapticFeedbackEnabled(true);
        setContentView(web);
        web.loadUrl("file:///android_asset/remote.html");
    }

    // ------------------------------------------------------------------ identity

    private CertUtil.Identity identity() throws Exception {
        if (identity != null) return identity;
        String k = prefs.getString("key", null), c = prefs.getString("cert", null);
        if (k == null || c == null) {
            byte[][] gen = CertUtil.generate("atvremote");
            k = Base64.encodeToString(gen[0], Base64.NO_WRAP);
            c = Base64.encodeToString(gen[1], Base64.NO_WRAP);
            prefs.edit().putString("key", k).putString("cert", c).apply();
        }
        identity = CertUtil.load(Base64.decode(k, Base64.NO_WRAP), Base64.decode(c, Base64.NO_WRAP));
        return identity;
    }

    private Set<String> paired() {
        return new HashSet<>(prefs.getStringSet("paired", new HashSet<>()));
    }

    private void setPaired(String h, boolean on) {
        Set<String> p = paired();
        if (on) p.add(h); else p.remove(h);
        prefs.edit().putStringSet("paired", p).apply();
    }

    // ------------------------------------------------------------------ connection (runs on `net`)

    private TvRemote remoteFor(String h) throws Exception {
        if (remote == null || !h.equals(host)) {
            if (remote != null) remote.disconnect();
            remote = new TvRemote(identity(), h, this);
            host = h;
        }
        return remote;
    }

    private void doConnect(String h, boolean allowPairing) {
        emit("status", obj("text", "جاري الاتصال بـ " + h + "…"));
        try {
            TvRemote r = remoteFor(h);
            r.connect();
            prefs.edit().putString("host", h).apply();
            setPaired(h, true);
            wantConnected = true;
        } catch (Exception e) {
            boolean wasPaired = paired().contains(h);
            if (allowPairing && !wasPaired) {
                doStartPairing(h);
            } else {
                emit("error", obj("text", wasPaired
                        ? "ما قدرت أتصل بالتلفزيون. تأكد أنه شغّال وعلى نفس الواي فاي."
                        : "ما قدرت أوصل للتلفزيون على العنوان " + h + ". تأكد من العنوان ومن الشبكة.")
                        .put2("host", h));
            }
        }
    }

    private void doStartPairing(String h) {
        try {
            TvRemote r = remoteFor(h);
            r.startPairing(Build.MODEL == null ? "Phone" : Build.MODEL);
            emit("pair", obj("host", h));
        } catch (Exception e) {
            emit("error", obj("text", "ما قدرت أبدأ الاقتران مع " + h + ". تأكد أن التلفزيون شغّال وأن العنوان صحيح.").put2("host", h));
        }
    }

    private void doFinishPairing(String code) {
        try {
            if (remote == null) throw new IllegalStateException();
            if (!remote.finishPairing(code)) {
                emit("badcode", obj("text", "الكود غير صحيح، تأكد منه وأعد كتابته."));
                return;
            }
            setPaired(host, true);
            doConnect(host, false);
        } catch (TvRemote.PairingException e) {
            emit("badcode", obj("text", "التلفزيون رفض الكود. نطلب كود جديد…"));
            main.postDelayed(() -> net.execute(() -> doStartPairing(host)), 1200);
        } catch (Exception e) {
            emit("error", obj("text", "انقطع الاقتران. حاول مرة ثانية.").put2("host", host));
        }
    }

    private interface Op { void run(TvRemote r) throws Exception; }

    /**
     * Runs one command on the TV, reconnecting first if the connection dropped
     * (phone slept, app was in the background, TV went to standby...).
     * Runs on `net`. Returns false if the TV can't be reached.
     */
    private boolean withRemote(Op op) {
        try {
            if (remote == null && host != null) remoteFor(host);
            if (remote == null) return false;
            if (!remote.isConnected()) remote.connect();
            op.run(remote);
            return true;
        } catch (Exception first) {
            try {
                if (remote == null) return false;
                remote.connect();
                op.run(remote);
                return true;
            } catch (Exception again) {
                return false;
            }
        }
    }

    private void doKey(int code, int dir) {
        if (!withRemote(r -> r.sendKey(code, dir))) {
            emit("disconnected", obj("text", "غير متصل بالتلفزيون"));
        }
    }

    // ------------------------------------------------------------------ TvRemote.Listener (reader thread)

    @Override
    public void onConnected(String model, String vendor) {
        String name = ((vendor == null ? "" : vendor + " ") + (model == null ? "" : model)).trim();
        emit("connected", obj("name", name.isEmpty() ? "التلفزيون" : name).put2("host", host));
    }

    @Override
    public void onDisconnected(String reason) {
        emit("disconnected", obj("text", "انقطع الاتصال، جاري إعادة الاتصال…"));
        main.postDelayed(() -> {
            if (resumed && wantConnected && host != null) net.execute(() -> doConnect(host, false));
        }, 2000);
    }

    @Override
    public void onPower(boolean on) {
        emit("power", obj("on", on));
    }

    @Override
    public void onVolume(int level, int max, boolean muted) {
        emit("volume", obj("level", level).put2("max", max).put2("muted", muted));
    }

    // ------------------------------------------------------------------ discovery

    private void startDiscovery() {
        stopDiscovery();
        nsd = (NsdManager) getSystemService(Context.NSD_SERVICE);
        WifiManager wifi = (WifiManager) getApplicationContext().getSystemService(Context.WIFI_SERVICE);
        if (wifi != null) {
            multicastLock = wifi.createMulticastLock("tv-discovery");
            multicastLock.setReferenceCounted(false);
            multicastLock.acquire();
        }
        discovery = new NsdManager.DiscoveryListener() {
            public void onStartDiscoveryFailed(String t, int e) { emit("scan", obj("done", true)); }
            public void onStopDiscoveryFailed(String t, int e) {}
            public void onDiscoveryStarted(String t) {}
            public void onDiscoveryStopped(String t) {}
            public void onServiceFound(NsdServiceInfo info) { main.post(() -> { resolveQueue.add(info); resolveNext(); }); }
            public void onServiceLost(NsdServiceInfo info) {}
        };
        try {
            nsd.discoverServices(SERVICE_TYPE, NsdManager.PROTOCOL_DNS_SD, discovery);
        } catch (Exception e) {
            discovery = null;
        }
        main.postDelayed(() -> { stopDiscovery(); emit("scan", obj("done", true)); }, 12000);
    }

    @SuppressWarnings("deprecation")
    private void resolveNext() {
        if (resolving || resolveQueue.isEmpty() || nsd == null) return;
        resolving = true;
        NsdServiceInfo info = resolveQueue.poll();
        nsd.resolveService(info, new NsdManager.ResolveListener() {
            public void onResolveFailed(NsdServiceInfo i, int e) { main.post(() -> { resolving = false; resolveNext(); }); }
            public void onServiceResolved(NsdServiceInfo i) {
                if (i.getHost() != null) {
                    emit("found", obj("name", i.getServiceName()).put2("host", i.getHost().getHostAddress()));
                }
                main.post(() -> { resolving = false; resolveNext(); });
            }
        });
    }

    private void stopDiscovery() {
        if (nsd != null && discovery != null) {
            try { nsd.stopServiceDiscovery(discovery); } catch (Exception ignored) {}
        }
        discovery = null;
        resolveQueue.clear();
        if (multicastLock != null && multicastLock.isHeld()) multicastLock.release();
    }

    // ------------------------------------------------------------------ JS bridge

    private class Bridge {
        @JavascriptInterface
        public String init() {
            return obj("host", host).put2("paired", host != null && paired().contains(host)).toString();
        }

        @JavascriptInterface
        public void discover() { main.post(MainActivity.this::startDiscovery); }

        @JavascriptInterface
        public void connect(String h) {
            final String clean = h == null ? "" : h.trim();
            if (clean.isEmpty()) return;
            main.post(MainActivity.this::stopDiscovery);
            net.execute(() -> doConnect(clean, true));
        }

        @JavascriptInterface
        public void pair(String h) {
            net.execute(() -> { setPaired(h, false); doStartPairing(h); });
        }

        @JavascriptInterface
        public void code(String c) { net.execute(() -> doFinishPairing(c)); }

        @JavascriptInterface
        public void cancelPair() { net.execute(() -> { if (remote != null) remote.cancelPairing(); }); }

        @JavascriptInterface
        public boolean key(String name, String dir) {
            int code = KeyEvent.keyCodeFromString("KEYCODE_" + name);
            if (code == KeyEvent.KEYCODE_UNKNOWN) return false;
            int d = "START_LONG".equals(dir) ? TvRemote.DIR_START_LONG
                    : "END_LONG".equals(dir) ? TvRemote.DIR_END_LONG : TvRemote.DIR_SHORT;
            net.execute(() -> doKey(code, d));
            return true;
        }

        @JavascriptInterface
        public void app(String link) {
            net.execute(() -> {
                if (!withRemote(r -> r.launchApp(link))) emit("disconnected", obj("text", "غير متصل بالتلفزيون"));
            });
        }

        /** Shows a message on the TV (needs this app installed on the TV too). */
        @JavascriptInterface
        public void message(String text, int seconds, String from) {
            String t = text == null ? "" : text.trim();
            if (t.isEmpty()) return;
            if (t.length() > 300) t = t.substring(0, 300);
            String link = "tvmsg://show?t=" + Uri.encode(t)
                    + "&s=" + Math.max(0, Math.min(seconds, 600))
                    + (from == null || from.trim().isEmpty() ? "" : "&f=" + Uri.encode(from.trim()));
            net.execute(() -> {
                boolean ok = withRemote(r -> r.launchApp(link));
                emit("sent", obj("ok", ok));
                if (ok) wantConnected = true;
            });
        }

        @JavascriptInterface
        public void copy(String text) {
            main.post(() -> {
                ClipboardManager cm = (ClipboardManager) getSystemService(Context.CLIPBOARD_SERVICE);
                if (cm != null) cm.setPrimaryClip(ClipData.newPlainText("tv-remote", text));
            });
        }

        @JavascriptInterface
        public void haptic() {
            main.post(() -> web.performHapticFeedback(HapticFeedbackConstants.KEYBOARD_TAP));
        }

        @JavascriptInterface
        public void forget() {
            wantConnected = false;
            net.execute(() -> {
                if (remote != null) { remote.disconnect(); remote = null; }
                host = null;
                prefs.edit().remove("host").apply();
            });
        }
    }

    // ------------------------------------------------------------------ lifecycle

    @Override
    protected void onResume() {
        super.onResume();
        resumed = true;
        if (wantConnected && host != null && (remote == null || !remote.isConnected())) {
            net.execute(() -> doConnect(host, false));
        }
    }

    @Override
    protected void onPause() {
        super.onPause();
        resumed = false;
    }

    @Override
    protected void onDestroy() {
        stopDiscovery();
        wantConnected = false;
        net.execute(() -> { if (remote != null) remote.disconnect(); });
        net.shutdown();
        super.onDestroy();
    }

    /** Phone volume buttons control the TV volume while connected. */
    @Override
    public boolean dispatchKeyEvent(KeyEvent e) {
        int k = e.getKeyCode();
        if ((k == KeyEvent.KEYCODE_VOLUME_UP || k == KeyEvent.KEYCODE_VOLUME_DOWN)
                && remote != null && remote.isConnected()) {
            if (e.getAction() == KeyEvent.ACTION_DOWN) net.execute(() -> doKey(k, TvRemote.DIR_SHORT));
            return true;
        }
        return super.dispatchKeyEvent(e);
    }

    @Override
    public void onBackPressed() {
        web.evaluateJavascript("window.onBack&&onBack()", v -> {
            if (!"true".equals(v)) super.onBackPressed();
        });
    }

    // ------------------------------------------------------------------ helpers

    private void emit(String type, J data) {
        final String js = "window.onTv&&onTv(" + JSONObject.quote(type) + "," + data + ")";
        main.post(() -> web.evaluateJavascript(js, null));
    }

    private static J obj(String k, Object v) { return new J().put2(k, v); }

    /** JSONObject with a chainable put that never throws. */
    private static class J extends JSONObject {
        J put2(String k, Object v) {
            try { put(k, v == null ? JSONObject.NULL : v); } catch (Exception ignored) {}
            return this;
        }
    }
}
