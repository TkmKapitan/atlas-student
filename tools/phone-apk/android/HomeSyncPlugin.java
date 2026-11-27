package dev.atlas.phone;

import android.content.Context;
import android.content.SharedPreferences;

import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;


/**
 * The app's side of going home by itself (see {@link HomeSync}).
 *
 * The app tells it where the desk is and the token, keeps the outbox mirrored here as it changes,
 * and on opening asks what was sent while it was closed (to drop it from its own queues) and what
 * was fetched (to show it at once).
 */
@CapacitorPlugin(name = "HomeSync")
public class HomeSyncPlugin extends Plugin {

    @PluginMethod
    public void configure(PluginCall call) {
        Context context = getContext();
        String url = call.getString("url");
        String token = call.getString("token");
        SharedPreferences.Editor edit = HomeSync.prefs(context).edit();
        if (url == null || token == null) {
            edit.remove("url").remove("token").apply();
            HomeSyncJob.cancel(context);
        } else {
            edit.putString("url", url).putString("token", token).apply();
            HomeSyncJob.schedule(context);
        }
        call.resolve();
    }

    @PluginMethod
    public void setOutbox(PluginCall call) {
        JSArray items = call.getArray("items", new JSArray());
        HomeSync.setOutbox(getContext(), items);
        call.resolve();
    }

    /** What happened while the app was closed: refs sent, the snapshots fetched, the last run. */
    @PluginMethod
    public void state(PluginCall call) {
        Context context = getContext();
        SharedPreferences p = HomeSync.prefs(context);
        JSObject ret = new JSObject();
        try {
            ret.put("sent", new JSArray(HomeSync.sent(context).toString()));
        } catch (Exception e) {
            ret.put("sent", new JSArray());
        }
        JSObject snaps = new JSObject();
        for (String name : new String[] {"bundle", "cards", "practice", "recall", "grades"}) {
            long at = p.getLong("snapAt-" + name, 0);
            if (at == 0) continue;
            if (call.getBoolean("withData", true)) {
                String text = HomeSync.readFile(context, "snap-" + name + ".json");
                if (text == null) continue;
                JSObject snap = new JSObject();
                snap.put("at", at);
                snap.put("json", text);
                snaps.put(name, snap);
            }
        }
        ret.put("snapshots", snaps);
        ret.put("lastLine", p.getString("lastLine", null));
        ret.put("lastLineAt", p.getLong("lastLineAt", 0));
        call.resolve(ret);
    }

    @PluginMethod
    public void ack(PluginCall call) {
        JSArray refs = call.getArray("refs", new JSArray());
        HomeSync.ack(getContext(), refs);
        call.resolve();
    }

    /** A run now, waited for — the Desk screen's "Sync in the background now". */
    @PluginMethod
    public void runNow(PluginCall call) {
        final Context context = getContext();
        new Thread(() -> {
            String line = HomeSync.run(context, true);
            JSObject ret = new JSObject();
            ret.put("line", line);
            call.resolve(ret);
        }, "atlas-home-sync-now").start();
    }
}
