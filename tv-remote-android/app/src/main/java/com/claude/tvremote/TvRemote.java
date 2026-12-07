package com.claude.tvremote;

import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.math.BigInteger;
import java.net.InetSocketAddress;
import java.security.KeyStore;
import java.security.MessageDigest;
import java.security.cert.Certificate;
import java.security.cert.X509Certificate;
import java.security.interfaces.RSAPublicKey;

import javax.net.ssl.KeyManagerFactory;
import javax.net.ssl.SSLContext;
import javax.net.ssl.SSLSocket;
import javax.net.ssl.TrustManager;
import javax.net.ssl.X509TrustManager;

/**
 * Android TV Remote protocol v2 (the protocol used by Google's own TV remote).
 * Port 6467: pairing (PairingMessage). Port 6466: remote control (RemoteMessage).
 * Plain Java, no Android dependencies, so it can be unit-tested anywhere.
 */
public class TvRemote {

    public interface Listener {
        void onConnected(String model, String vendor);
        void onDisconnected(String reason);
        void onPower(boolean on);
        void onVolume(int level, int max, boolean muted);
    }

    public static class PairingException extends IOException {
        public final int status;
        PairingException(int status) { super("pairing status " + status); this.status = status; }
    }

    public static final int PAIRING_PORT = 6467;
    public static final int REMOTE_PORT = 6466;

    public static final int DIR_START_LONG = 1;
    public static final int DIR_END_LONG = 2;
    public static final int DIR_SHORT = 3;

    private static final int STATUS_OK = 200;
    private static final int ROLE_INPUT = 1;
    private static final int ENCODING_HEX = 3;

    private final CertUtil.Identity identity;
    private final String host;
    private final Listener listener;
    private final SSLContext ssl;

    private SSLSocket pairSocket;
    private volatile SSLSocket remoteSocket;
    private volatile OutputStream remoteOut;
    private volatile boolean closing;
    private String model, vendor;

    public TvRemote(CertUtil.Identity identity, String host, Listener listener) throws Exception {
        this.identity = identity;
        this.host = host;
        this.listener = listener;

        KeyStore ks = KeyStore.getInstance(KeyStore.getDefaultType());
        ks.load(null, null);
        char[] pw = "atv".toCharArray();
        ks.setKeyEntry("client", identity.key, pw, new Certificate[]{identity.cert});
        KeyManagerFactory kmf = KeyManagerFactory.getInstance(KeyManagerFactory.getDefaultAlgorithm());
        kmf.init(ks, pw);

        // The TV uses a self-signed certificate, so any server certificate is accepted.
        TrustManager[] trustAll = {new X509TrustManager() {
            public void checkClientTrusted(X509Certificate[] c, String a) {}
            public void checkServerTrusted(X509Certificate[] c, String a) {}
            public X509Certificate[] getAcceptedIssuers() { return new X509Certificate[0]; }
        }};
        ssl = SSLContext.getInstance("TLS");
        ssl.init(kmf.getKeyManagers(), trustAll, null);
    }

    private SSLSocket open(int port, int readTimeoutMs) throws IOException {
        SSLSocket s = (SSLSocket) ssl.getSocketFactory().createSocket();
        s.connect(new InetSocketAddress(host, port), 5000);
        s.setSoTimeout(readTimeoutMs);
        s.setTcpNoDelay(true);
        s.startHandshake();
        return s;
    }

    // ------------------------------------------------------------------ pairing

    private static Proto.Msg pairing() {
        return new Proto.Msg().varint(1, 2).varint(2, STATUS_OK);
    }

    private Proto.Parsed pairExchange(Proto.Msg msg) throws IOException {
        Proto.writeDelimited(pairSocket.getOutputStream(), msg.build());
        byte[] resp = Proto.readDelimited(pairSocket.getInputStream());
        if (resp == null) throw new IOException("TV closed the pairing connection");
        Proto.Parsed p = Proto.parse(resp);
        int status = (int) p.num(2, 0);
        if (status != STATUS_OK) throw new PairingException(status);
        return p;
    }

    /** Connects to the pairing port; after this returns the TV shows a 6-character code. */
    public void startPairing(String clientName) throws IOException {
        cancelPairing();
        pairSocket = open(PAIRING_PORT, 15000);
        Proto.Msg encoding = new Proto.Msg().varint(1, ENCODING_HEX).varint(2, 6);
        pairExchange(pairing().msg(10, new Proto.Msg().string(1, "atvremote").string(2, clientName)));
        pairExchange(pairing().msg(20, new Proto.Msg().msg(1, encoding).varint(3, ROLE_INPUT)));
        pairExchange(pairing().msg(30, new Proto.Msg().msg(1, encoding).varint(2, ROLE_INPUT)));
    }

    /**
     * Sends the code shown on the TV. Returns false if the code is not valid for this
     * connection (checked locally, nothing is sent). Throws PairingException if the TV rejects it.
     */
    public boolean finishPairing(String code) throws IOException {
        if (pairSocket == null) throw new IOException("pairing not started");
        byte[] secret = computeSecret(code);
        if (secret == null) return false;
        try {
            pairExchange(pairing().msg(40, new Proto.Msg().bytes(1, secret)));
        } finally {
            cancelPairing();
        }
        return true;
    }

    /** Hash = SHA-256(client modulus, client exponent, server modulus, server exponent, code[2:]). */
    public byte[] computeSecret(String code) throws IOException {
        code = code == null ? "" : code.trim().toUpperCase();
        if (!code.matches("[0-9A-F]{6}")) return null;
        RSAPublicKey client = (RSAPublicKey) identity.cert.getPublicKey();
        RSAPublicKey server = (RSAPublicKey) pairSocket.getSession().getPeerCertificates()[0].getPublicKey();
        return computeSecret(client, server, code);
    }

    static byte[] computeSecret(RSAPublicKey client, RSAPublicKey server, String code) {
        try {
            MessageDigest d = MessageDigest.getInstance("SHA-256");
            d.update(hexBytes(client.getModulus()));
            d.update(hexBytes(client.getPublicExponent()));
            d.update(hexBytes(server.getModulus()));
            d.update(hexBytes(server.getPublicExponent()));
            d.update(hexDecode(code.substring(2)));
            byte[] hash = d.digest();
            if ((hash[0] & 0xff) != Integer.parseInt(code.substring(0, 2), 16)) return null;
            return hash;
        } catch (Exception e) {
            return null;
        }
    }

    static byte[] hexBytes(BigInteger v) {
        String h = v.toString(16);
        if (h.length() % 2 == 1) h = "0" + h;
        return hexDecode(h);
    }

    static byte[] hexDecode(String h) {
        byte[] out = new byte[h.length() / 2];
        for (int i = 0; i < out.length; i++) out[i] = (byte) Integer.parseInt(h.substring(i * 2, i * 2 + 2), 16);
        return out;
    }

    public void cancelPairing() {
        if (pairSocket != null) {
            try { pairSocket.close(); } catch (IOException ignored) {}
            pairSocket = null;
        }
    }

    // ------------------------------------------------------------------ remote

    /**
     * Connects to the remote port and waits for the TV's first message.
     * Throws if the TV refuses this device (usually means pairing is needed).
     */
    public void connect() throws IOException {
        disconnect();
        closing = false;
        SSLSocket s = open(REMOTE_PORT, 6000);
        InputStream in = s.getInputStream();
        OutputStream out = s.getOutputStream();
        byte[] first;
        try {
            first = Proto.readDelimited(in);
        } catch (IOException e) {
            try { s.close(); } catch (IOException ignored) {}
            throw new IOException("TV refused the connection", e);
        }
        if (first == null) {
            s.close();
            throw new IOException("TV refused the connection");
        }
        s.setSoTimeout(25000); // TV pings every ~5 s
        remoteSocket = s;
        remoteOut = out;
        handle(Proto.parse(first));
        Thread t = new Thread(() -> readLoop(s, in), "tv-reader");
        t.setDaemon(true);
        t.start();
    }

    private void readLoop(SSLSocket s, InputStream in) {
        String reason = "closed";
        try {
            byte[] m;
            while ((m = Proto.readDelimited(in)) != null) handle(Proto.parse(m));
        } catch (Exception e) {
            reason = e.getClass().getSimpleName();
        }
        try { s.close(); } catch (IOException ignored) {}
        if (remoteSocket == s) {
            remoteSocket = null;
            remoteOut = null;
            if (!closing) listener.onDisconnected(reason);
        }
    }

    private void handle(Proto.Parsed m) throws IOException {
        if (m.has(1)) { // remote_configure
            Proto.Parsed cfg = m.sub(1);
            Proto.Parsed info = cfg == null ? null : cfg.sub(2);
            send(new Proto.Msg().msg(1, new Proto.Msg()
                    .varint(1, 622)
                    .msg(2, new Proto.Msg()
                            .string(1, "Phone")
                            .string(2, "Claude")
                            .varint(3, 1)
                            .string(4, "1")
                            .string(5, "atvremote")
                            .string(6, "1.0.0"))));
            model = info == null ? null : info.str(1);
            vendor = info == null ? null : info.str(2);
        }
        if (m.has(2)) { // remote_set_active
            send(new Proto.Msg().msg(2, new Proto.Msg().varint(1, 622)));
            listener.onConnected(model, vendor);
        }
        if (m.has(8)) { // ping request
            Proto.Parsed ping = m.sub(8);
            send(new Proto.Msg().msg(9, new Proto.Msg().varint(1, ping == null ? 0 : ping.num(1, 0))));
        }
        if (m.has(40)) { // remote_start
            Proto.Parsed st = m.sub(40);
            listener.onPower(st != null && st.num(1, 0) != 0);
        }
        if (m.has(50)) { // volume
            Proto.Parsed v = m.sub(50);
            if (v != null) listener.onVolume((int) v.num(7, 0), (int) v.num(6, 0), v.num(8, 0) != 0);
        }
    }

    private void send(Proto.Msg msg) throws IOException {
        OutputStream out = remoteOut;
        if (out == null) throw new IOException("not connected");
        synchronized (this) {
            Proto.writeDelimited(out, msg.build());
        }
    }

    public boolean isConnected() { return remoteOut != null; }

    /** keyCode is an Android KeyEvent code, e.g. 19 = DPAD_UP. */
    public void sendKey(int keyCode, int direction) throws IOException {
        send(new Proto.Msg().msg(10, new Proto.Msg().varint(1, keyCode).varint(2, direction)));
    }

    public void launchApp(String link) throws IOException {
        send(new Proto.Msg().msg(90, new Proto.Msg().string(1, link)));
    }

    public void disconnect() {
        closing = true;
        SSLSocket s = remoteSocket;
        remoteSocket = null;
        remoteOut = null;
        if (s != null) try { s.close(); } catch (IOException ignored) {}
    }
}
