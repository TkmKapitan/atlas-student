package dev.atlas.phone;

import android.os.Bundle;

import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    @Override
    public void onCreate(Bundle savedInstanceState) {
        // The phone's own plugin: going home by itself (HomeSync). Registered before the bridge starts.
        registerPlugin(HomeSyncPlugin.class);
        // "Take a photo": the camera app, the picture kept in the gallery too.
        registerPlugin(CameraPlugin.class);
        // A friend's .atlas file: out through the share sheet, in through "Open with ATLAS".
        registerPlugin(SharePlugin.class);
        // The AI keys the student lets the phone carry: in Android's key store, never back to the page.
        registerPlugin(VaultPlugin.class);
        // "A new ATLAS is out — Update": the release's phone app, checked, handed to Android's installer.
        registerPlugin(UpdatePlugin.class);
        super.onCreate(savedInstanceState);
    }
}
