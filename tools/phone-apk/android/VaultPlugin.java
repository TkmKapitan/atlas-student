package dev.atlas.phone;

import android.content.Context;
import android.content.SharedPreferences;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;
import android.util.Base64;

import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.security.KeyStore;
import java.util.HashSet;
import java.util.Iterator;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

import javax.crypto.Cipher;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;

/**
 * The AI keys the student lets the phone carry, locked away from the app's own web page.
 *
 * A key is encrypted here with an AES key that lives in Android's key store — generated there and
 * never exportable, so the file it is written to is useless off this phone — and it never goes back
 * to the page: there is no method that returns it. The page asks for a request instead ("this body,
 * to this address, with endpoint X's key"), and the key is added here, only when the address is the
 * provider's own (the https origin the key was kept with), with redirects refused. So even a script
 * that found its way into the page could use the key while the app is open, but never read it, copy
 * it or send it anywhere else.
 */
@CapacitorPlugin(name = "AtlasVault")
public class VaultPlugin extends Plugin {
    private static final String ALIAS = "atlas-ai-keys";
    private static final String PREFS = "atlas-vault";
    private static final int IV_BYTES = 12;
    private static final int MAX_REPLY_BYTES = 16 * 1024 * 1024;
    private static final int MAX_BODY_CHARS = 8 * 1024 * 1024;
    private final ExecutorService pool = Executors.newFixedThreadPool(2);

    private SharedPreferences prefs() {
        return getContext().getSharedPreferences(PREFS, Context.MODE_PRIVATE);
    }

    private static SecretKey secret() throws Exception {
        KeyStore store = KeyStore.getInstance("AndroidKeyStore");
        store.load(null);
        KeyStore.Entry entry = store.getEntry(ALIAS, null);
        if (entry instanceof KeyStore.SecretKeyEntry) return ((KeyStore.SecretKeyEntry) entry).getSecretKey();
        KeyGenerator generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore");
        generator.init(
            new KeyGenParameterSpec.Builder(ALIAS, KeyProperties.PURPOSE_ENCRYPT | KeyProperties.PURPOSE_DECRYPT)
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                .setKeySize(256)
                .setRandomizedEncryptionRequired(true)
                .build()
        );
        return generator.generateKey();
    }

    private static String seal(String plain) throws Exception {
        Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
        cipher.init(Cipher.ENCRYPT_MODE, secret());
        byte[] iv = cipher.getIV();
        byte[] body = cipher.doFinal(plain.getBytes(StandardCharsets.UTF_8));
        byte[] out = new byte[iv.length + body.length];
        System.arraycopy(iv, 0, out, 0, iv.length);
        System.arraycopy(body, 0, out, iv.length, body.length);
        return Base64.encodeToString(out, Base64.NO_WRAP);
    }

    private static String open(String sealed) throws Exception {
        byte[] all = Base64.decode(sealed, Base64.NO_WRAP);
        if (all.length <= IV_BYTES + 16) throw new IllegalStateException("damaged");
        Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
        cipher.init(Cipher.DECRYPT_MODE, secret(), new GCMParameterSpec(128, all, 0, IV_BYTES));
        return new String(cipher.doFinal(all, IV_BYTES, all.length - IV_BYTES), StandardCharsets.UTF_8);
    }

    /** scheme://host:port of an https address; anything else is refused. */
    private static String originOf(String address) throws Exception {
        URL url = new URL(address);
        if (!"https".equals(url.getProtocol())) throw new IllegalArgumentException("https only");
        if (url.getUserInfo() != null) throw new IllegalArgumentException("no credentials in the address");
        int port = url.getPort() == -1 ? 443 : url.getPort();
        return "https://" + url.getHost().toLowerCase(Locale.ROOT) + ":" + port;
    }

    private static boolean validId(String id) {
        return id != null && !id.isEmpty() && id.length() <= 120;
    }

    /** Keep (or replace) one endpoint's key, bound to the origin of its address. */
    @PluginMethod
    public void keep(PluginCall call) {
        String id = call.getString("id");
        String baseUrl = call.getString("baseUrl");
        String key = call.getString("key");
        if (!validId(id) || baseUrl == null || key == null || key.isEmpty() || key.length() > 4096) {
            call.reject("invalid key");
            return;
        }
        try {
            String origin = originOf(baseUrl);
            prefs().edit().putString("k:" + id, seal(key)).putString("o:" + id, origin).apply();
            call.resolve();
        } catch (Exception e) {
            call.reject("the key could not be kept");
        }
    }

    /** Forget every key but these (the desk no longer lists the rest, or the phone was unpaired). */
    @PluginMethod
    public void keepOnly(PluginCall call) {
        JSArray ids = call.getArray("ids", new JSArray());
        Set<String> kept = new HashSet<>();
        try {
            for (int i = 0; i < ids.length(); i++) kept.add(ids.getString(i));
        } catch (Exception e) {
            call.reject("invalid list");
            return;
        }
        SharedPreferences.Editor edit = prefs().edit();
        for (String name : prefs().getAll().keySet()) {
            if (name.length() < 3 || !kept.contains(name.substring(2))) edit.remove(name);
        }
        edit.apply();
        call.resolve();
    }

    /** Which endpoints have a key here — never the keys. */
    @PluginMethod
    public void held(PluginCall call) {
        JSArray ids = new JSArray();
        for (String name : prefs().getAll().keySet()) if (name.startsWith("k:")) ids.put(name.substring(2));
        JSObject out = new JSObject();
        out.put("ids", ids);
        call.resolve(out);
    }

    /** One request to an endpoint's own provider, with its key added here. */
    @PluginMethod
    public void request(PluginCall call) {
        pool.execute(() -> {
            HttpURLConnection conn = null;
            try {
                String id = call.getString("id");
                String address = call.getString("url");
                String method = call.getString("method", "GET");
                String body = call.getString("body");
                if (!validId(id) || address == null || !("GET".equals(method) || "POST".equals(method))) {
                    call.reject("invalid request");
                    return;
                }
                String sealed = prefs().getString("k:" + id, null);
                String origin = prefs().getString("o:" + id, null);
                if (sealed == null || origin == null) {
                    call.reject("no key on this phone for that AI");
                    return;
                }
                if (!origin.equals(originOf(address))) {
                    call.reject("a key goes only to its own provider");
                    return;
                }
                if (body != null && body.length() > MAX_BODY_CHARS) {
                    call.reject("the request is too large");
                    return;
                }
                conn = (HttpURLConnection) new URL(address).openConnection();
                conn.setInstanceFollowRedirects(false);
                conn.setUseCaches(false);
                conn.setConnectTimeout(20_000);
                conn.setReadTimeout(Math.max(5_000, Math.min(call.getInt("timeoutMs", 180_000), 600_000)));
                conn.setRequestMethod(method);
                JSObject headers = call.getObject("headers", new JSObject());
                Iterator<String> names = headers.keys();
                while (names.hasNext()) {
                    String name = names.next();
                    String lower = name.toLowerCase(Locale.ROOT);
                    // The key is added here and nowhere else; the rest the connection sets itself.
                    if (lower.equals("authorization") || lower.equals("host") || lower.equals("cookie") || lower.equals("content-length")) continue;
                    String value = headers.getString(name);
                    if (value != null && value.indexOf('\r') < 0 && value.indexOf('\n') < 0) conn.setRequestProperty(name, value);
                }
                conn.setRequestProperty("Authorization", "Bearer " + open(sealed));
                if (body != null && "POST".equals(method)) {
                    byte[] bytes = body.getBytes(StandardCharsets.UTF_8);
                    conn.setDoOutput(true);
                    conn.setFixedLengthStreamingMode(bytes.length);
                    try (OutputStream out = conn.getOutputStream()) {
                        out.write(bytes);
                    }
                }
                int status = conn.getResponseCode();
                InputStream in = status >= 400 ? conn.getErrorStream() : conn.getInputStream();
                String text = in == null ? "" : read(in);
                JSObject replyHeaders = new JSObject();
                for (Map.Entry<String, List<String>> e : conn.getHeaderFields().entrySet()) {
                    if (e.getKey() != null && e.getValue() != null && !e.getValue().isEmpty()) replyHeaders.put(e.getKey().toLowerCase(Locale.ROOT), e.getValue().get(0));
                }
                JSObject out = new JSObject();
                out.put("status", status);
                out.put("data", text);
                out.put("headers", replyHeaders);
                call.resolve(out);
            } catch (Exception e) {
                // Never the exception's own text: nothing that might carry a header goes back.
                call.reject("could not reach the AI provider");
            } finally {
                if (conn != null) conn.disconnect();
            }
        });
    }

    private static String read(InputStream in) throws Exception {
        try (InputStream stream = in) {
            ByteArrayOutputStream out = new ByteArrayOutputStream();
            byte[] buf = new byte[16 * 1024];
            int total = 0;
            for (int n; (n = stream.read(buf)) != -1; ) {
                total += n;
                if (total > MAX_REPLY_BYTES) throw new IllegalStateException("reply too large");
                out.write(buf, 0, n);
            }
            return out.toString("UTF-8");
        }
    }
}
