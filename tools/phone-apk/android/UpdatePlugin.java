package dev.atlas.phone;

import android.content.Intent;
import android.content.pm.PackageInfo;
import android.content.pm.PackageManager;
import android.content.pm.Signature;
import android.net.Uri;
import android.os.Build;
import android.provider.Settings;

import androidx.activity.result.ActivityResult;
import androidx.core.content.FileProvider;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.ActivityCallback;
import com.getcapacitor.annotation.CapacitorPlugin;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.HashSet;
import java.util.Locale;
import java.util.Set;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * Updating the phone app from inside it: "a new ATLAS is out — Update".
 *
 * Asks GitHub for the project's latest release (one request, to one address, carrying nothing about
 * the student — the same question the computer asks), and on the student's tap fetches that
 * release's ATLAS-phone.apk and hands it to Android's own installer, which asks the student to
 * confirm. Nothing installs by itself.
 *
 * The page only ever names a version tag; every address is built here, for this project alone, so
 * a script in the page cannot make the app fetch or install anything else. Before the installer
 * sees the file it must:
 *   - match, byte for byte, the SHA-256 the release lists for it in SHA256SUMS.txt;
 *   - be this app (same package name), not older than this copy;
 *   - be signed with the same certificate as this copy — the release key. Android refuses an
 *     update signed otherwise anyway; checking first gives a plain answer instead of its error.
 * The first time, Android asks the student to let ATLAS install apps ("Install unknown apps"); the
 * settings page is opened for it, and the update carries on when the student comes back.
 */
@CapacitorPlugin(name = "AtlasUpdate")
public class UpdatePlugin extends Plugin {

    /** The project, named once; the API address and the download addresses are built from it. */
    private static final String PROJECT = "https://github.com/TkmKapitan/atlas-student";
    private static final String LATEST = "https://api.github.com/repos/" + PROJECT.substring("https://github.com/".length()) + "/releases/latest";
    private static final String DOWNLOAD = PROJECT + "/releases/download/";
    private static final String APK = "ATLAS-phone.apk";
    private static final Pattern TAG = Pattern.compile("^v(\\d{1,4})\\.(\\d{1,4})\\.(\\d{1,4})$");
    private static final long MAX_APK_BYTES = 150L * 1024 * 1024;
    private static final int MAX_TEXT_BYTES = 512 * 1024;
    private static final String DIR = "atlas-update";

    private final ExecutorService pool = Executors.newSingleThreadExecutor();
    /** The checked file waiting for the student to allow installs; null when none is. */
    private File ready = null;

    /** This copy's version, as Android knows it. */
    @PluginMethod
    public void version(PluginCall call) {
        try {
            PackageInfo own = getContext().getPackageManager().getPackageInfo(getContext().getPackageName(), 0);
            JSObject out = new JSObject();
            out.put("name", own.versionName);
            out.put("code", Build.VERSION.SDK_INT >= 28 ? own.getLongVersionCode() : own.versionCode);
            call.resolve(out);
        } catch (Exception e) {
            call.reject("the app's own version could not be read");
        }
    }

    /** The latest release's tag and page; whether it is newer is the page's to say. */
    @PluginMethod
    public void latest(PluginCall call) {
        pool.execute(() -> {
            try {
                JSONObject release = new JSONObject(new String(fetch(LATEST, MAX_TEXT_BYTES), StandardCharsets.UTF_8));
                String tag = release.optString("tag_name", "");
                if (!TAG.matcher(tag).matches()) {
                    call.reject("the latest release has no version", "offline");
                    return;
                }
                boolean hasApk = false;
                JSONArray assets = release.optJSONArray("assets");
                if (assets != null) {
                    for (int i = 0; i < assets.length(); i++) {
                        if (APK.equals(assets.getJSONObject(i).optString("name"))) hasApk = true;
                    }
                }
                JSObject out = new JSObject();
                out.put("tag", tag);
                out.put("hasApk", hasApk);
                out.put("page", PROJECT + "/releases/tag/" + tag);
                call.resolve(out);
            } catch (Exception e) {
                call.reject("GitHub could not be reached", "offline");
            }
        });
    }

    /** Fetch, check and hand the release's phone app to Android's installer. */
    @PluginMethod
    public void install(PluginCall call) {
        String tag = call.getString("tag", "");
        if (tag == null || !TAG.matcher(tag).matches()) {
            call.reject("not a version", "fetch");
            return;
        }
        pool.execute(() -> {
            try {
                String expected = expectedHash(tag);
                if (expected == null) {
                    call.reject("the release does not list the phone app's fingerprint", "no-hash");
                    return;
                }
                File dir = new File(getContext().getCacheDir(), DIR);
                if (!dir.isDirectory() && !dir.mkdirs()) throw new IllegalStateException("no room");
                File file = new File(dir, "ATLAS-phone-" + tag + ".apk");
                // A file fetched before (the student went to allow installs) is used again if it still matches.
                if (!(file.isFile() && expected.equals(sha256(file)))) {
                    for (File old : listed(dir)) old.delete();
                    String got = download(DOWNLOAD + tag + "/" + APK, file);
                    if (!expected.equals(got)) {
                        file.delete();
                        call.reject("the downloaded file does not match the release's fingerprint; nothing was installed", "mismatch");
                        return;
                    }
                }
                String[] refused = refuse(file);
                if (refused != null) {
                    file.delete();
                    call.reject(refused[1], refused[0]);
                    return;
                }
                synchronized (this) {
                    ready = file;
                }
                if (Build.VERSION.SDK_INT >= 26 && !getContext().getPackageManager().canRequestPackageInstalls()) {
                    Intent allow = new Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.parse("package:" + getContext().getPackageName()));
                    getActivity().runOnUiThread(() -> startActivityForResult(call, allow, "allowed"));
                    return;
                }
                openInstaller(call, file);
            } catch (Exception e) {
                call.reject("the update could not be fetched", "fetch");
            }
        });
    }

    @ActivityCallback
    private void allowed(PluginCall call, ActivityResult result) {
        if (call == null) return;
        File file;
        synchronized (this) {
            file = ready;
        }
        if (Build.VERSION.SDK_INT >= 26 && !getContext().getPackageManager().canRequestPackageInstalls()) {
            JSObject out = new JSObject();
            out.put("state", "not-allowed");
            call.resolve(out);
            return;
        }
        if (file == null || !file.isFile()) {
            call.reject("the update was lost; try again", "lost");
            return;
        }
        openInstaller(call, file);
    }

    private void openInstaller(PluginCall call, File file) {
        try {
            Uri uri = FileProvider.getUriForFile(getContext(), getContext().getPackageName() + ".fileprovider", file);
            Intent open = new Intent(Intent.ACTION_VIEW);
            open.setDataAndType(uri, "application/vnd.android.package-archive");
            open.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_ACTIVITY_NEW_TASK);
            getActivity().runOnUiThread(() -> {
                try {
                    getActivity().startActivity(open);
                } catch (Exception e) {
                    call.reject("Android's installer could not be opened", "installer");
                    return;
                }
                JSObject out = new JSObject();
                out.put("state", "installer");
                call.resolve(out);
            });
        } catch (Exception e) {
            call.reject("Android's installer could not be opened", "installer");
        }
    }

    /** Why this file may not be installed over this app ({code, words}), or null when it may. */
    private String[] refuse(File file) {
        try {
            PackageManager pm = getContext().getPackageManager();
            String own = getContext().getPackageName();
            int flags = Build.VERSION.SDK_INT >= 28 ? PackageManager.GET_SIGNING_CERTIFICATES : PackageManager.GET_SIGNATURES;
            PackageInfo incoming = pm.getPackageArchiveInfo(file.getAbsolutePath(), flags);
            PackageInfo installed = pm.getPackageInfo(own, flags);
            if (incoming == null || !own.equals(incoming.packageName)) return new String[] { "not-atlas", "the downloaded file is not ATLAS" };
            long newCode = Build.VERSION.SDK_INT >= 28 ? incoming.getLongVersionCode() : incoming.versionCode;
            long oldCode = Build.VERSION.SDK_INT >= 28 ? installed.getLongVersionCode() : installed.versionCode;
            if (newCode < oldCode) return new String[] { "older", "the release is older than this copy" };
            // Some Android versions read no certificate from a file not yet installed; then the
            // installer's own rule (an update must carry the installed app's key) is the check.
            Set<String> theirs = signers(incoming);
            if (!theirs.isEmpty() && !theirs.equals(signers(installed))) {
                return new String[] { "wrong-key", "the downloaded file is not signed with ATLAS's release key; nothing was installed" };
            }
            return null;
        } catch (Exception e) {
            return new String[] { "unchecked", "the downloaded file could not be checked" };
        }
    }

    private static Set<String> signers(PackageInfo info) throws Exception {
        Signature[] list;
        if (Build.VERSION.SDK_INT >= 28) {
            list = info.signingInfo == null ? null : info.signingInfo.getApkContentsSigners();
        } else {
            list = info.signatures;
        }
        Set<String> out = new HashSet<>();
        if (list == null) return out;
        for (Signature s : list) out.add(hex(MessageDigest.getInstance("SHA-256").digest(s.toByteArray())));
        return out;
    }

    /** The SHA-256 the release lists for the phone app, lower-case hex; null when it lists none. */
    private String expectedHash(String tag) throws Exception {
        String sums = new String(fetch(DOWNLOAD + tag + "/SHA256SUMS.txt", 64 * 1024), StandardCharsets.UTF_8);
        Matcher m = Pattern.compile("(?m)^([0-9a-fA-F]{64})\\s+\\*?" + Pattern.quote(APK) + "\\s*$").matcher(sums);
        return m.find() ? m.group(1).toLowerCase(Locale.ROOT) : null;
    }

    /** Streams the file to disk, telling the page how far it has got; returns its SHA-256. */
    private String download(String address, File to) throws Exception {
        MessageDigest digest = MessageDigest.getInstance("SHA-256");
        HttpURLConnection conn = open(address);
        try {
            long total = conn.getContentLengthLong();
            if (total > MAX_APK_BYTES) throw new IllegalStateException("too large");
            long done = 0;
            long told = -1;
            try (InputStream in = conn.getInputStream(); OutputStream out = new FileOutputStream(to)) {
                byte[] buf = new byte[64 * 1024];
                for (int n; (n = in.read(buf)) != -1; ) {
                    done += n;
                    if (done > MAX_APK_BYTES) throw new IllegalStateException("too large");
                    digest.update(buf, 0, n);
                    out.write(buf, 0, n);
                    long pct = total > 0 ? (done * 100) / total : -1;
                    if (pct != told) {
                        told = pct;
                        JSObject progress = new JSObject();
                        progress.put("done", done);
                        progress.put("total", total);
                        notifyListeners("progress", progress);
                    }
                }
            }
        } finally {
            conn.disconnect();
        }
        return hex(digest.digest());
    }

    private byte[] fetch(String address, int max) throws Exception {
        HttpURLConnection conn = open(address);
        try (InputStream in = conn.getInputStream()) {
            ByteArrayOutputStream out = new ByteArrayOutputStream();
            byte[] buf = new byte[16 * 1024];
            int total = 0;
            for (int n; (n = in.read(buf)) != -1; ) {
                total += n;
                if (total > max) throw new IllegalStateException("reply too large");
                out.write(buf, 0, n);
            }
            return out.toByteArray();
        } finally {
            conn.disconnect();
        }
    }

    /**
     * An https connection to GitHub, following its redirects by hand: only https, only to GitHub's
     * own hosts (a release file is served from githubusercontent.com), at most five times.
     */
    private static HttpURLConnection open(String address) throws Exception {
        String at = address;
        for (int hop = 0; hop <= 5; hop++) {
            URL url = new URL(at);
            String host = url.getHost().toLowerCase(Locale.ROOT);
            boolean github = host.equals("github.com") || host.equals("api.github.com") || host.endsWith(".githubusercontent.com");
            if (!"https".equals(url.getProtocol()) || !github) throw new IllegalStateException("not GitHub");
            HttpURLConnection conn = (HttpURLConnection) url.openConnection();
            conn.setInstanceFollowRedirects(false);
            conn.setUseCaches(false);
            conn.setConnectTimeout(20_000);
            conn.setReadTimeout(60_000);
            conn.setRequestProperty("User-Agent", "ATLAS-phone");
            if (host.equals("api.github.com")) conn.setRequestProperty("Accept", "application/vnd.github+json");
            int status = conn.getResponseCode();
            if (status >= 300 && status < 400) {
                String next = conn.getHeaderField("Location");
                conn.disconnect();
                if (next == null) throw new IllegalStateException("redirect without a place");
                at = new URL(url, next).toString();
                continue;
            }
            if (status != 200) {
                conn.disconnect();
                throw new IllegalStateException("status " + status);
            }
            return conn;
        }
        throw new IllegalStateException("too many redirects");
    }

    private static String sha256(File file) throws Exception {
        MessageDigest digest = MessageDigest.getInstance("SHA-256");
        try (InputStream in = new FileInputStream(file)) {
            byte[] buf = new byte[64 * 1024];
            for (int n; (n = in.read(buf)) != -1; ) digest.update(buf, 0, n);
        }
        return hex(digest.digest());
    }

    private static String hex(byte[] bytes) {
        StringBuilder s = new StringBuilder(bytes.length * 2);
        for (byte b : bytes) s.append(String.format(Locale.ROOT, "%02x", b));
        return s.toString();
    }

    private static File[] listed(File dir) {
        File[] files = dir.listFiles();
        return files == null ? new File[0] : files;
    }
}
