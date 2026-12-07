package com.claude.tvremote;

import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.math.BigInteger;
import java.nio.charset.StandardCharsets;
import java.security.KeyFactory;
import java.security.KeyPair;
import java.security.KeyPairGenerator;
import java.security.PrivateKey;
import java.security.SecureRandom;
import java.security.Signature;
import java.security.cert.CertificateFactory;
import java.security.cert.X509Certificate;
import java.security.spec.PKCS8EncodedKeySpec;

/** Generates a self-signed RSA client certificate without any external library. */
public final class CertUtil {

    public static final class Identity {
        public final PrivateKey key;
        public final X509Certificate cert;
        Identity(PrivateKey key, X509Certificate cert) { this.key = key; this.cert = cert; }
    }

    private static final byte[] OID_SHA256_RSA = {0x2a, (byte) 0x86, 0x48, (byte) 0x86, (byte) 0xf7, 0x0d, 0x01, 0x01, 0x0b};
    private static final byte[] OID_CN = {0x55, 0x04, 0x03};

    /** Returns {pkcs8 private key, DER certificate}. */
    public static byte[][] generate(String commonName) throws Exception {
        KeyPairGenerator g = KeyPairGenerator.getInstance("RSA");
        g.initialize(2048, new SecureRandom());
        KeyPair kp = g.generateKeyPair();

        byte[] algId = seq(cat(tlv(0x06, OID_SHA256_RSA), new byte[]{0x05, 0x00}));
        byte[] name = seq(tlv(0x31, seq(cat(tlv(0x06, OID_CN), tlv(0x0c, commonName.getBytes(StandardCharsets.UTF_8))))));
        byte[] validity = seq(cat(
                tlv(0x17, "240101000000Z".getBytes(StandardCharsets.US_ASCII)),
                tlv(0x17, "491231235959Z".getBytes(StandardCharsets.US_ASCII))));
        byte[] serial = new BigInteger(63, new SecureRandom()).add(BigInteger.ONE).toByteArray();

        byte[] tbs = seq(cat(
                tlv(0xa0, tlv(0x02, new byte[]{0x02})),   // version v3
                tlv(0x02, serial),
                algId,
                name,
                validity,
                name,
                kp.getPublic().getEncoded()));

        Signature s = Signature.getInstance("SHA256withRSA");
        s.initSign(kp.getPrivate());
        s.update(tbs);
        byte[] sig = s.sign();

        byte[] cert = seq(cat(tbs, algId, tlv(0x03, cat(new byte[]{0x00}, sig))));
        return new byte[][]{kp.getPrivate().getEncoded(), cert};
    }

    public static Identity load(byte[] pkcs8, byte[] certDer) throws Exception {
        PrivateKey key = KeyFactory.getInstance("RSA").generatePrivate(new PKCS8EncodedKeySpec(pkcs8));
        X509Certificate cert = (X509Certificate) CertificateFactory.getInstance("X.509")
                .generateCertificate(new ByteArrayInputStream(certDer));
        return new Identity(key, cert);
    }

    private static byte[] seq(byte[] content) { return tlv(0x30, content); }

    private static byte[] tlv(int tag, byte[] content) {
        ByteArrayOutputStream o = new ByteArrayOutputStream();
        o.write(tag);
        int len = content.length;
        if (len < 0x80) {
            o.write(len);
        } else if (len < 0x100) {
            o.write(0x81); o.write(len);
        } else if (len < 0x10000) {
            o.write(0x82); o.write(len >> 8); o.write(len & 0xff);
        } else {
            o.write(0x83); o.write(len >> 16); o.write((len >> 8) & 0xff); o.write(len & 0xff);
        }
        o.write(content, 0, content.length);
        return o.toByteArray();
    }

    private static byte[] cat(byte[]... parts) {
        ByteArrayOutputStream o = new ByteArrayOutputStream();
        for (byte[] p : parts) o.write(p, 0, p.length);
        return o.toByteArray();
    }

    private CertUtil() {}
}
