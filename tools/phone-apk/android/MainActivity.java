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
        super.onCreate(savedInstanceState);
    }
}
