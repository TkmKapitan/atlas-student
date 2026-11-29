package dev.atlas.phone;

import android.content.Context;
import android.content.SharedPreferences;
import android.util.Base64;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.security.MessageDigest;
import java.security.SecureRandom;
import java.util.Arrays;

import javax.crypto.Cipher;
import javax.crypto.Mac;
import javax.crypto.spec.GCMParameterSpec;
import javax.crypto.spec.SecretKeySpec;

/**
 * The phone going home by itself.
 *
 * Runs with no screen and no WebView — from a job the system starts when the phone joins an
 * unmetered network (home Wi-Fi) and every fifteen minutes while it stays on one. It does what the
 * app does when it is opened at home, without anyone opening it:
 *
 *   1. hands the desk what the app queued while away (the outbox the app keeps mirrored here:
 *      card answers, answers on paper, pages from memory, marks, trips, notices read…);
 *   2. fetches what the app will want next time it opens: the day's bundle, the card pack,
 *      practice, the blank-page topics, the marks.
 *
 * Every request is sealed exactly as the app seals it (apps/mobile/src/seal.ts; the desk's side is
 * packages/services/src/seal.ts): an AES-256-GCM key derived with HKDF from the hash of the device
 * token, a sealed ticket in the header (method, path, time, a fresh nonce), the body sealed to that
 * nonce, and the answer opened only if the paired desk sealed it for this request. Nothing leaves
 * the phone in the clear, and an answer from anything else on the network is thrown away.
 *
 * Every write the app queues carries its own reference and the desk counts a repeat once, so a
 * job that is cut off half-way, or that races the app sending the same thing, does no harm.
 */
public final class HomeSync {
    static final String PREFS = "atlas_home_sync";
    private static final String SEALED_TYPE = "application/x-atlas-sealed";
    private static final int CONNECT_MS = 3000;
    private static final int READ_MS = 30000;
    /** The seal is checked after the bytes arrive, so the bytes themselves need a limit. */
    private static final int MAX_REPLY_BYTES = 32 * 1024 * 1024;
    /** READ_MS is per read; a trickling reply must not hold the job forever either. */
    private static final long READ_TOTAL_MS = 60_000;
    /** A run is not repeated sooner than this, however many times the network says hello. */
    private static final long QUIET_MS = 60_000;
    private static final SecureRandom RANDOM = new SecureRandom();
    private static final Object LOCK = new Object();

    /** What is fetched for the app, by the name it is kept under. */
    private static final String[][] SNAPSHOTS = {
        {"bundle", "/api/mobile/bundle"},
        {"cards", "/api/mobile/cards/pack"},
        {"practice", "/api/mobile/practice"},
        {"recall", "/api/mobile/recall"},
        {"grades", "/api/mobile/grades"},
    };

    private HomeSync() {}

    static SharedPreferences prefs(Context context) {
        return context.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
    }

    static File dir(Context context) {
        File d = new File(context.getFilesDir(), "home-sync");
        if (!d.exists()) d.mkdirs();
        return d;
    }

    static String readFile(Context context, String name) {
        try {
            File f = new File(dir(context), name);
            if (!f.exists()) return null;
            return new String(Files.readAllBytes(f.toPath()), StandardCharsets.UTF_8);
        } catch (Exception e) {
            return null;
        }
    }

    static void writeFile(Context context, String name, String text) {
        try {
            File tmp = new File(dir(context), name + ".tmp");
            try (OutputStream out = new FileOutputStream(tmp)) {
                out.write(text.getBytes(StandardCharsets.UTF_8));
            }
            File f = new File(dir(context), name);
            if (!tmp.renameTo(f)) {
                f.delete();
                tmp.renameTo(f);
            }
        } catch (Exception ignored) {
            // A snapshot not kept is one the app fetches itself.
        }
    }

    static JSONArray readArray(Context context, String name) {
        try {
            String text = readFile(context, name);
            return text == null ? new JSONArray() : new JSONArray(text);
        } catch (Exception e) {
            return new JSONArray();
        }
    }

    // --- the outbox, shared with the app ------------------------------------------------------------

    static void setOutbox(Context context, JSONArray items) {
        synchronized (LOCK) {
            writeFile(context, "outbox.json", items.toString());
        }
    }

    /** References the job sent that the app has not acknowledged yet. */
    static JSONArray sent(Context context) {
        synchronized (LOCK) {
            return readArray(context, "sent.json");
        }
    }

    static void ack(Context context, JSONArray refs) {
        synchronized (LOCK) {
            JSONArray kept = new JSONArray();
            JSONArray sent = readArray(context, "sent.json");
            for (int i = 0; i < sent.length(); i++) {
                String ref = sent.optString(i);
                if (!contains(refs, ref)) kept.put(ref);
            }
            writeFile(context, "sent.json", kept.toString());
        }
    }

    private static boolean contains(JSONArray array, String value) {
        for (int i = 0; i < array.length(); i++) if (value.equals(array.optString(i))) return true;
        return false;
    }

    // --- one run -------------------------------------------------------------------------------------

    /** Go home once. Returns a line saying what happened, which is also kept for the app to show. */
    static String run(Context context, boolean force) {
        SharedPreferences p = prefs(context);
        String url = p.getString("url", null);
        String token = p.getString("token", null);
        if (url == null || token == null) return "not paired";
        long last = p.getLong("lastRunAt", 0);
        if (!force && System.currentTimeMillis() - last < QUIET_MS) return "ran a moment ago";
        p.edit().putLong("lastRunAt", System.currentTimeMillis()).apply();

        String line;
        try {
            Keys keys = Keys.of(token);
            // Is it there? One cheap question before anything else; away from home this is all that happens.
            Answer ping = call(url, keys, "GET", "/api/mobile/ping", null);
            if (!ping.reached) {
                line = "away from the desk";
            } else if (!ping.ok) {
                line = "the desk refused (" + ping.status + ")";
            } else {
                int sent = sendOutbox(context, url, keys);
                int fetched = 0;
                for (String[] snap : SNAPSHOTS) {
                    Answer a = call(url, keys, "GET", snap[1], null);
                    if (!a.ok || a.text == null) continue;
                    synchronized (LOCK) {
                        writeFile(context, "snap-" + snap[0] + ".json", a.text);
                        p.edit().putLong("snapAt-" + snap[0], System.currentTimeMillis()).apply();
                    }
                    fetched++;
                }
                line = (sent > 0 ? sent + " sent, " : "") + fetched + " of " + SNAPSHOTS.length + " fetched";
            }
        } catch (Exception e) {
            line = "failed: " + e.getClass().getSimpleName();
        }
        p.edit().putString("lastLine", line).putLong("lastLineAt", System.currentTimeMillis()).apply();
        return line;
    }

    /** Send what the app queued, in order; stop at the first thing the desk could not take now. */
    private static int sendOutbox(Context context, String url, Keys keys) throws Exception {
        JSONArray outbox;
        synchronized (LOCK) {
            outbox = readArray(context, "outbox.json");
        }
        int sent = 0;
        JSONArray done = new JSONArray();
        for (int i = 0; i < outbox.length(); i++) {
            JSONObject item = outbox.optJSONObject(i);
            if (item == null) continue;
            String ref = item.optString("ref", "");
            String path = item.optString("path", "");
            String body = item.optString("body", "{}");
            if (ref.isEmpty() || !path.startsWith("/api/mobile/")) continue;
            Answer a = call(url, keys, "POST", path, body);
            if (!a.reached || a.status >= 500 || a.status == 401 || a.status == 403 || a.status == 429) break;
            // Taken, or refused for good (gone, malformed): either way it is not sent again.
            done.put(ref);
            sent++;
        }
        if (done.length() > 0) {
            synchronized (LOCK) {
                JSONArray current = readArray(context, "outbox.json");
                JSONArray kept = new JSONArray();
                for (int i = 0; i < current.length(); i++) {
                    JSONObject item = current.optJSONObject(i);
                    if (item != null && !contains(done, item.optString("ref", ""))) kept.put(item);
                }
                writeFile(context, "outbox.json", kept.toString());
                JSONArray acked = readArray(context, "sent.json");
                for (int i = 0; i < done.length(); i++) acked.put(done.optString(i));
                // Bounded: the app acknowledges at its next opening; a phone left alone for weeks
                // should not grow this without end.
                while (acked.length() > 5000) acked.remove(0);
                writeFile(context, "sent.json", acked.toString());
            }
        }
        return sent;
    }

    // --- the sealed call -------------------------------------------------------------------------------

    static final class Answer {
        boolean reached;
        boolean ok;
        int status;
        String text;
    }

    static Answer call(String base, Keys keys, String method, String path, String jsonBody) {
        Answer answer = new Answer();
        HttpURLConnection http = null;
        try {
            String nonce = b64url(random(18));
            String kind = jsonBody == null ? "none" : "json";
            JSONObject ticket = new JSONObject();
            ticket.put("m", method);
            ticket.put("p", path);
            ticket.put("t", System.currentTimeMillis());
            ticket.put("n", nonce);
            ticket.put("c", kind);
            byte[] sealedTicket = seal(keys.key, ticket.toString().getBytes(StandardCharsets.UTF_8), "atlas-ticket|" + keys.keyId);
            String header = keys.keyId + "." + b64url(Arrays.copyOfRange(sealedTicket, 0, 12)) + "." + b64url(Arrays.copyOfRange(sealedTicket, 12, sealedTicket.length));

            http = (HttpURLConnection) new URL(base.replaceAll("/+$", "") + path).openConnection();
            http.setConnectTimeout(CONNECT_MS);
            http.setReadTimeout(READ_MS);
            http.setRequestMethod(method);
            http.setRequestProperty("x-atlas-seal", header);
            if (jsonBody != null) {
                byte[] body = seal(keys.key, jsonBody.getBytes(StandardCharsets.UTF_8), "atlas-body|" + nonce);
                http.setDoOutput(true);
                http.setRequestProperty("content-type", SEALED_TYPE);
                http.setFixedLengthStreamingMode(body.length);
                try (OutputStream out = http.getOutputStream()) {
                    out.write(body);
                }
            }
            answer.status = http.getResponseCode();
            answer.reached = true;
            InputStream in = answer.status >= 400 ? http.getErrorStream() : http.getInputStream();
            byte[] bytes = in == null ? new byte[0] : readAll(in, MAX_REPLY_BYTES);
            String type = http.getContentType();
            if (type != null && type.startsWith(SEALED_TYPE)) {
                byte[] plain = unseal(keys.key, bytes, "atlas-reply|" + nonce + "|" + answer.status);
                // Something answered at the desk's address, but not the desk this phone paired with.
                if (plain == null) {
                    answer.reached = false;
                    return answer;
                }
                answer.text = new String(plain, StandardCharsets.UTF_8);
                answer.ok = answer.status >= 200 && answer.status < 300;
            } else {
                // An unsealed success is not trusted; an unsealed refusal is still a refusal.
                answer.ok = false;
            }
        } catch (Exception e) {
            answer.reached = false;
        } finally {
            if (http != null) http.disconnect();
        }
        return answer;
    }

    // --- the link key, as the app derives it -------------------------------------------------------------

    static final class Keys {
        final SecretKeySpec key;
        final String keyId;

        private Keys(SecretKeySpec key, String keyId) {
            this.key = key;
            this.keyId = keyId;
        }

        static Keys of(String token) throws Exception {
            String tokenHash = sha256Hex(token);
            byte[] bits = hkdf(tokenHash.getBytes(StandardCharsets.UTF_8), "atlas-link-v1".getBytes(StandardCharsets.UTF_8), "seal".getBytes(StandardCharsets.UTF_8));
            return new Keys(new SecretKeySpec(bits, "AES"), sha256Hex("atlas-key-id|" + tokenHash).substring(0, 32));
        }
    }

    static String sha256Hex(String text) throws Exception {
        byte[] digest = MessageDigest.getInstance("SHA-256").digest(text.getBytes(StandardCharsets.UTF_8));
        StringBuilder out = new StringBuilder();
        for (byte b : digest) out.append(String.format("%02x", b & 0xff));
        return out.toString();
    }

    /** HKDF-SHA256 for one block (32 bytes), as WebCrypto's deriveBits(…, 256). */
    static byte[] hkdf(byte[] ikm, byte[] salt, byte[] info) throws Exception {
        Mac mac = Mac.getInstance("HmacSHA256");
        mac.init(new SecretKeySpec(salt, "HmacSHA256"));
        byte[] prk = mac.doFinal(ikm);
        mac.init(new SecretKeySpec(prk, "HmacSHA256"));
        mac.update(info);
        mac.update((byte) 1);
        return mac.doFinal();
    }

    /** iv ‖ ciphertext ‖ tag. */
    static byte[] seal(SecretKeySpec key, byte[] plain, String aad) throws Exception {
        byte[] iv = random(12);
        Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
        cipher.init(Cipher.ENCRYPT_MODE, key, new GCMParameterSpec(128, iv));
        cipher.updateAAD(aad.getBytes(StandardCharsets.UTF_8));
        byte[] body = cipher.doFinal(plain);
        byte[] out = new byte[12 + body.length];
        System.arraycopy(iv, 0, out, 0, 12);
        System.arraycopy(body, 0, out, 12, body.length);
        return out;
    }

    static byte[] unseal(SecretKeySpec key, byte[] sealed, String aad) {
        if (sealed.length < 28) return null;
        try {
            Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
            cipher.init(Cipher.DECRYPT_MODE, key, new GCMParameterSpec(128, Arrays.copyOfRange(sealed, 0, 12)));
            cipher.updateAAD(aad.getBytes(StandardCharsets.UTF_8));
            return cipher.doFinal(sealed, 12, sealed.length - 12);
        } catch (Exception e) {
            return null;
        }
    }

    static byte[] random(int n) {
        byte[] b = new byte[n];
        RANDOM.nextBytes(b);
        return b;
    }

    static String b64url(byte[] bytes) {
        return Base64.encodeToString(bytes, Base64.URL_SAFE | Base64.NO_PADDING | Base64.NO_WRAP);
    }

    private static byte[] readAll(InputStream in, int maxBytes) throws IOException {
        long start = System.currentTimeMillis();
        try (InputStream input = in; ByteArrayOutputStream out = new ByteArrayOutputStream()) {
            byte[] buffer = new byte[16384];
            int n;
            int total = 0;
            while ((n = input.read(buffer)) > 0) {
                total += n;
                if (total > maxBytes) throw new IOException("reply too large");
                if (System.currentTimeMillis() - start > READ_TOTAL_MS) throw new IOException("reply took too long");
                out.write(buffer, 0, n);
            }
            return out.toByteArray();
        }
    }
}
