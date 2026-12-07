package com.claude.tvremote;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;

/** Minimal protobuf encoder/decoder (varint + length-delimited fields only). */
public final class Proto {

    /** Builder for one protobuf message. */
    public static final class Msg {
        private final ByteArrayOutputStream out = new ByteArrayOutputStream();

        public Msg varint(int field, long value) {
            writeVarint(out, ((long) field << 3));
            writeVarint(out, value);
            return this;
        }

        public Msg bytes(int field, byte[] value) {
            writeVarint(out, ((long) field << 3) | 2);
            writeVarint(out, value.length);
            out.write(value, 0, value.length);
            return this;
        }

        public Msg string(int field, String value) {
            return bytes(field, value.getBytes(StandardCharsets.UTF_8));
        }

        public Msg msg(int field, Msg value) {
            return bytes(field, value.build());
        }

        public byte[] build() {
            return out.toByteArray();
        }
    }

    /** Parsed message: field number -> list of values (Long for varints, byte[] for length-delimited). */
    public static final class Parsed {
        private final Map<Integer, List<Object>> fields = new HashMap<>();

        public boolean has(int f) { return fields.containsKey(f); }

        public long num(int f, long def) {
            List<Object> l = fields.get(f);
            if (l == null || !(l.get(0) instanceof Long)) return def;
            return (Long) l.get(0);
        }

        public byte[] raw(int f) {
            List<Object> l = fields.get(f);
            if (l == null || !(l.get(0) instanceof byte[])) return null;
            return (byte[]) l.get(0);
        }

        public Parsed sub(int f) {
            byte[] b = raw(f);
            return b == null ? null : parse(b);
        }

        public String str(int f) {
            byte[] b = raw(f);
            return b == null ? null : new String(b, StandardCharsets.UTF_8);
        }

        void add(int f, Object v) {
            fields.computeIfAbsent(f, k -> new ArrayList<>()).add(v);
        }
    }

    public static Parsed parse(byte[] data) {
        Parsed p = new Parsed();
        int[] pos = {0};
        while (pos[0] < data.length) {
            long key = readVarint(data, pos);
            int field = (int) (key >>> 3);
            int type = (int) (key & 7);
            switch (type) {
                case 0:
                    p.add(field, readVarint(data, pos));
                    break;
                case 2: {
                    int len = (int) readVarint(data, pos);
                    if (len < 0 || pos[0] + len > data.length) throw new IllegalArgumentException("bad length");
                    byte[] b = new byte[len];
                    System.arraycopy(data, pos[0], b, 0, len);
                    pos[0] += len;
                    p.add(field, b);
                    break;
                }
                case 1: pos[0] += 8; break;
                case 5: pos[0] += 4; break;
                default: throw new IllegalArgumentException("unsupported wire type " + type);
            }
        }
        return p;
    }

    /** Writes a message prefixed with its varint length. */
    public static void writeDelimited(OutputStream os, byte[] msg) throws IOException {
        ByteArrayOutputStream b = new ByteArrayOutputStream();
        writeVarint(b, msg.length);
        b.write(msg, 0, msg.length);
        os.write(b.toByteArray());
        os.flush();
    }

    /** Reads one varint-length-prefixed message. Returns null on end of stream. */
    public static byte[] readDelimited(InputStream is) throws IOException {
        long len = 0;
        int shift = 0;
        while (true) {
            int b = is.read();
            if (b < 0) {
                if (shift == 0) return null;
                throw new IOException("stream ended");
            }
            len |= (long) (b & 0x7f) << shift;
            if ((b & 0x80) == 0) break;
            shift += 7;
            if (shift > 35) throw new IOException("bad varint");
        }
        if (len > 1 << 20) throw new IOException("message too large");
        byte[] buf = new byte[(int) len];
        int off = 0;
        while (off < len) {
            int n = is.read(buf, off, (int) len - off);
            if (n < 0) throw new IOException("stream ended");
            off += n;
        }
        return buf;
    }

    static void writeVarint(ByteArrayOutputStream out, long v) {
        while ((v & ~0x7FL) != 0) {
            out.write((int) ((v & 0x7F) | 0x80));
            v >>>= 7;
        }
        out.write((int) v);
    }

    static long readVarint(byte[] d, int[] pos) {
        long r = 0;
        int shift = 0;
        while (true) {
            if (pos[0] >= d.length) throw new IllegalArgumentException("truncated varint");
            int b = d[pos[0]++] & 0xff;
            r |= (long) (b & 0x7f) << shift;
            if ((b & 0x80) == 0) return r;
            shift += 7;
            if (shift > 63) throw new IllegalArgumentException("bad varint");
        }
    }

    private Proto() {}
}
