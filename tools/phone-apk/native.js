// Registers the native plugins the phone client reaches through the global Capacitor object.
// Loaded before the app bundle, only in the packaged app; the browser version never sees it.
//
// CapacitorHttp is the app's own HTTP, used for one thing: Discover looking on its own away from
// home, where the page's fetch cannot read a feed that does not allow it (CORS). The phone code
// calls it only for the kernel's list of hosts — see apps/mobile/src/discover.ts.
import { Capacitor, CapacitorHttp, registerPlugin } from '@capacitor/core';
import { LocalNotifications } from '@capacitor/local-notifications';

void Capacitor;
void CapacitorHttp;
void LocalNotifications;

// The app's own native piece: going home by itself (tools/phone-apk/android/HomeSync*.java).
globalThis.AtlasHomeSync = registerPlugin('HomeSync');
