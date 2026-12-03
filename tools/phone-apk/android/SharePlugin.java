package dev.atlas.phone;

import android.content.ClipData;
import android.content.Intent;
import android.database.Cursor;
import android.net.Uri;
import android.provider.OpenableColumns;
import android.util.Base64;

import androidx.core.content.FileProvider;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.RandomAccessFile;
import java.util.ArrayList;
import java.util.List;

/**
 * A friend's share file (`.atlas`) in and out of the phone.
 *
 * Out: the page hands the file over in pieces (the bridge carries text, and one fifty-megabyte
 * string is more than it should be asked to), it is written into the app's own cache, and offered
 * to Android's share sheet — WhatsApp, mail, Drive, Bluetooth, whatever the phone has — through a
 * content link that only the app the student picks may read.
 *
 * In: "Open with ATLAS" from WhatsApp, Files or a mail app, or "Share" to ATLAS — a friend's share
 * file, or a tablet's notes (a PDF) and photos for the desk's pile, up to ten at once. Each file is
 * copied into the cache when the page asks for it (at most PHONE_LIMIT: a stranger's huge file
 * stops here), read by the page in pieces, and let go. Whatever it is, nothing is added until the
 * student says so, and the desk checks every byte of it first.
 */
@CapacitorPlugin(name = "AtlasShare")
public class SharePlugin extends Plugin {
    /** As on the desk (PHONE_SHARE_BYTES in services/share.ts). */
    private static final long PHONE_LIMIT = 50L * 1024 * 1024;
    /** One piece across the bridge, either way. */
    private static final int MAX_PIECE = 4 * 1024 * 1024;
    private static final String OUT_DIR = "share-out";
    private static final String IN_DIR = "share-in";
    private static final String TAKEN = "dev.atlas.phone.share-taken";

    private File outFile = null;
    /** At most this many files from one share. */
    private static final int MAX_FILES = 10;

    /** The files the app was last handed, in order; the first until the page has read it. */
    private final List<Uri> waiting = new ArrayList<>();
    private Uri incoming = null;
    private String incomingName = null;
    private String incomingMime = null;
    private File inFile = null;
    private boolean inTooBig = false;

    @Override
    public void load() {
        take(getActivity().getIntent());
    }

    @Override
    protected void handleOnNewIntent(Intent intent) {
        super.handleOnNewIntent(intent);
        if (take(intent)) {
            JSObject data = new JSObject();
            data.put("name", incomingName);
            // Kept until the page listens, if it is not listening yet.
            notifyListeners("shareFile", data, true);
        }
    }

    /** The file an intent carries, if it carries one. Each intent is taken once. */
    private synchronized boolean take(Intent intent) {
        if (intent == null || intent.getBooleanExtra(TAKEN, false)) return false;
        List<Uri> uris = new ArrayList<>();
        String action = intent.getAction();
        if (Intent.ACTION_VIEW.equals(action)) uris.add(intent.getData());
        else if (Intent.ACTION_SEND.equals(action)) uris.add(intent.getParcelableExtra(Intent.EXTRA_STREAM));
        else if (Intent.ACTION_SEND_MULTIPLE.equals(action)) {
            ArrayList<Uri> many = intent.getParcelableArrayListExtra(Intent.EXTRA_STREAM);
            if (many != null) uris.addAll(many);
        }
        String own = getContext().getPackageName() + ".fileprovider";
        List<Uri> taken = new ArrayList<>();
        for (Uri uri : uris) {
            // Only what another app hands over through its own content link: a bare file:// path could
            // name anything, and a link to this app's own files is not a friend's file.
            if (uri == null || !"content".equals(uri.getScheme()) || own.equals(uri.getAuthority())) continue;
            taken.add(uri);
            if (taken.size() >= MAX_FILES) break;
        }
        if (taken.isEmpty()) return false;
        intent.putExtra(TAKEN, true);
        forgetAll();
        waiting.addAll(taken);
        next();
        return true;
    }

    /** The next waiting file becomes the one the page reads. */
    private void next() {
        incoming = waiting.isEmpty() ? null : waiting.remove(0);
        incomingName = incoming == null ? null : displayName(incoming);
        String type = null;
        try {
            if (incoming != null) type = getContext().getContentResolver().getType(incoming);
        } catch (Exception ignored) {
        }
        incomingMime = type;
    }

    private String displayName(Uri uri) {
        String name = null;
        try (Cursor c = getContext().getContentResolver().query(uri, new String[] { OpenableColumns.DISPLAY_NAME }, null, null, null)) {
            if (c != null && c.moveToFirst()) name = c.getString(0);
        } catch (Exception ignored) {
        }
        if (name == null || name.trim().isEmpty()) name = "shared";
        name = name.replaceAll("[\\\\/:*?\"<>|\\p{Cntrl}]", "_");
        return name.length() > 120 ? name.substring(name.length() - 120) : name;
    }

    /** Whether a file is waiting, its name and size — copied in from the other app on first asking. */
    @PluginMethod
    public void incoming(PluginCall call) {
        JSObject ret = new JSObject();
        synchronized (this) {
            if (incoming == null) {
                ret.put("has", false);
                call.resolve(ret);
                return;
            }
            try {
                if (inFile == null && !inTooBig) copyIn();
            } catch (Exception e) {
                forgetIncoming();
                call.reject("the file could not be read: " + e.getMessage());
                return;
            }
            ret.put("has", true);
            ret.put("name", incomingName);
            if (incomingMime != null) ret.put("mime", incomingMime);
            ret.put("tooBig", inTooBig);
            ret.put("size", inFile != null ? inFile.length() : 0);
        }
        call.resolve(ret);
    }

    private void copyIn() throws Exception {
        File dir = new File(getContext().getCacheDir(), IN_DIR);
        clear(dir);
        if (!dir.mkdirs() && !dir.isDirectory()) throw new Exception("no room in the cache");
        File out = new File(dir, "incoming.bin");
        long total = 0;
        try (InputStream in = getContext().getContentResolver().openInputStream(incoming); FileOutputStream os = new FileOutputStream(out)) {
            if (in == null) throw new Exception("nothing to read");
            byte[] buf = new byte[64 * 1024];
            int n;
            while ((n = in.read(buf)) > 0) {
                total += n;
                if (total > PHONE_LIMIT) {
                    inTooBig = true;
                    break;
                }
                os.write(buf, 0, n);
            }
        }
        if (inTooBig) {
            //noinspection ResultOfMethodCallIgnored
            out.delete();
            inFile = null;
        } else {
            inFile = out;
        }
    }

    /** A piece of the waiting file, as base64. */
    @PluginMethod
    public void chunk(PluginCall call) {
        Integer offset = call.getInt("offset", 0);
        Integer length = call.getInt("length", 0);
        if (offset == null || length == null || offset < 0 || length <= 0 || length > MAX_PIECE) {
            call.reject("that is not a piece of the file");
            return;
        }
        File file;
        synchronized (this) {
            file = inFile;
        }
        if (file == null) {
            call.reject("no file is waiting");
            return;
        }
        try (RandomAccessFile raf = new RandomAccessFile(file, "r")) {
            long size = raf.length();
            int n = offset >= size ? 0 : (int) Math.min(length, size - offset);
            byte[] buf = new byte[n];
            raf.seek(offset);
            raf.readFully(buf);
            JSObject ret = new JSObject();
            ret.put("base64", Base64.encodeToString(buf, Base64.NO_WRAP));
            call.resolve(ret);
        } catch (Exception e) {
            call.reject("the file could not be read: " + e.getMessage());
        }
    }

    /** The waiting file is read, or not wanted: let it go, and the next one shared with it is up. */
    @PluginMethod
    public void forget(PluginCall call) {
        synchronized (this) {
            forgetIncoming();
            next();
        }
        call.resolve();
    }

    private synchronized void forgetIncoming() {
        incoming = null;
        incomingName = null;
        incomingMime = null;
        inFile = null;
        inTooBig = false;
        clear(new File(getContext().getCacheDir(), IN_DIR));
    }

    private synchronized void forgetAll() {
        waiting.clear();
        forgetIncoming();
    }

    // --- out -------------------------------------------------------------------------------------

    /** A new file to send, by name; the last one sent is let go now. */
    @PluginMethod
    public void begin(PluginCall call) {
        String name = call.getString("name", "ATLAS.atlas");
        if (name == null || !name.matches("[A-Za-z0-9._-]{1,100}\\.atlas")) name = "ATLAS.atlas";
        File dir = new File(getContext().getCacheDir(), OUT_DIR);
        clear(dir);
        if (!dir.mkdirs() && !dir.isDirectory()) {
            call.reject("no room in the cache");
            return;
        }
        File file = new File(dir, name);
        try (FileOutputStream ignored = new FileOutputStream(file)) {
            synchronized (this) {
                outFile = file;
            }
            call.resolve();
        } catch (Exception e) {
            call.reject("the file could not be written: " + e.getMessage());
        }
    }

    @PluginMethod
    public void append(PluginCall call) {
        File file;
        synchronized (this) {
            file = outFile;
        }
        if (file == null) {
            call.reject("nothing was begun");
            return;
        }
        byte[] bytes;
        try {
            bytes = Base64.decode(call.getString("base64", ""), Base64.DEFAULT);
        } catch (IllegalArgumentException e) {
            call.reject("that piece is not base64");
            return;
        }
        if (bytes.length > MAX_PIECE || file.length() + bytes.length > PHONE_LIMIT) {
            call.reject("the file is too big for the phone");
            return;
        }
        try (FileOutputStream os = new FileOutputStream(file, true)) {
            os.write(bytes);
            call.resolve();
        } catch (Exception e) {
            call.reject("the file could not be written: " + e.getMessage());
        }
    }

    /** Offer the file to Android's share sheet; whichever app is picked may read it, and no other. */
    @PluginMethod
    public void send(PluginCall call) {
        File file;
        synchronized (this) {
            file = outFile;
        }
        if (file == null || !file.isFile() || file.length() == 0) {
            call.reject("nothing to send");
            return;
        }
        try {
            Uri uri = FileProvider.getUriForFile(getContext(), getContext().getPackageName() + ".fileprovider", file);
            Intent send = new Intent(Intent.ACTION_SEND);
            send.setType("application/octet-stream");
            send.putExtra(Intent.EXTRA_STREAM, uri);
            send.setClipData(ClipData.newRawUri(file.getName(), uri));
            send.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
            String title = call.getString("title", "ATLAS");
            Intent chooser = Intent.createChooser(send, title);
            chooser.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
            getActivity().runOnUiThread(() -> {
                try {
                    getActivity().startActivity(chooser);
                    call.resolve();
                } catch (Exception e) {
                    call.reject("nothing on this phone can send a file: " + e.getMessage());
                }
            });
        } catch (Exception e) {
            call.reject("the file could not be offered: " + e.getMessage());
        }
    }

    private static void clear(File dir) {
        File[] files = dir.listFiles();
        if (files == null) return;
        for (File f : files) {
            //noinspection ResultOfMethodCallIgnored
            f.delete();
        }
    }
}
