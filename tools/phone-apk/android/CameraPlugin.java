package dev.atlas.phone;

import android.app.Activity;
import android.content.ContentResolver;
import android.content.ContentValues;
import android.content.Intent;
import android.net.Uri;
import android.os.Build;
import android.provider.MediaStore;
import android.util.Base64;

import androidx.activity.result.ActivityResult;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.ActivityCallback;
import com.getcapacitor.annotation.CapacitorPlugin;

import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.text.SimpleDateFormat;
import java.util.Date;
import java.util.Locale;

/**
 * "Take a photo" on Snap: the phone's own camera app, and the picture kept in the gallery.
 *
 * A file input with capture= in a WebView opens a picker, not the camera. So the camera app is
 * asked directly, told to write the picture into the gallery (Pictures/ATLAS) — which needs no
 * permission on Android 10 and later, and no camera permission at all, because it is the camera
 * app that takes it. The bytes are then read back, untouched (the time it was taken stays in
 * them, which is how the desk tells the course), and handed to the page to send.
 */
@CapacitorPlugin(name = "AtlasCamera")
public class CameraPlugin extends Plugin {

    private static final String PREFS = "atlas-camera";

    @PluginMethod
    public void take(PluginCall call) {
        try {
            String name = "ATLAS_" + new SimpleDateFormat("yyyyMMdd_HHmmss", Locale.US).format(new Date()) + ".jpg";
            ContentValues values = new ContentValues();
            values.put(MediaStore.Images.Media.DISPLAY_NAME, name);
            values.put(MediaStore.Images.Media.MIME_TYPE, "image/jpeg");
            if (Build.VERSION.SDK_INT >= 29) values.put(MediaStore.Images.Media.RELATIVE_PATH, "Pictures/ATLAS");
            Uri uri = getContext().getContentResolver().insert(MediaStore.Images.Media.EXTERNAL_CONTENT_URI, values);
            if (uri == null) {
                call.reject("the gallery would not take a new picture");
                return;
            }
            // Kept outside the call, so a camera that sends the app to the background (and Android
            // that recreates it) still finds the picture when it comes back.
            getContext().getSharedPreferences(PREFS, 0).edit().putString("uri", uri.toString()).putString("name", name).apply();
            Intent intent = new Intent(MediaStore.ACTION_IMAGE_CAPTURE);
            intent.putExtra(MediaStore.EXTRA_OUTPUT, uri);
            intent.addFlags(Intent.FLAG_GRANT_WRITE_URI_PERMISSION | Intent.FLAG_GRANT_READ_URI_PERMISSION);
            startActivityForResult(call, intent, "captured");
        } catch (Exception e) {
            call.reject("the camera could not be opened: " + e.getMessage());
        }
    }

    @ActivityCallback
    private void captured(PluginCall call, ActivityResult result) {
        if (call == null) return;
        String saved = getContext().getSharedPreferences(PREFS, 0).getString("uri", null);
        String name = getContext().getSharedPreferences(PREFS, 0).getString("name", "photo.jpg");
        getContext().getSharedPreferences(PREFS, 0).edit().clear().apply();
        if (saved == null) {
            call.reject("the picture was lost");
            return;
        }
        Uri uri = Uri.parse(saved);
        ContentResolver resolver = getContext().getContentResolver();
        if (result.getResultCode() != Activity.RESULT_OK) {
            // Nothing taken: the empty gallery entry made for it goes again.
            try {
                resolver.delete(uri, null, null);
            } catch (Exception ignored) {
            }
            JSObject none = new JSObject();
            none.put("cancelled", true);
            call.resolve(none);
            return;
        }
        try (InputStream in = resolver.openInputStream(uri)) {
            if (in == null) throw new Exception("no picture");
            ByteArrayOutputStream out = new ByteArrayOutputStream();
            byte[] buf = new byte[64 * 1024];
            int n;
            while ((n = in.read(buf)) > 0) out.write(buf, 0, n);
            JSObject ret = new JSObject();
            ret.put("cancelled", false);
            ret.put("name", name);
            ret.put("base64", Base64.encodeToString(out.toByteArray(), Base64.NO_WRAP));
            call.resolve(ret);
        } catch (Exception e) {
            call.reject("the picture could not be read: " + e.getMessage());
        }
    }
}
