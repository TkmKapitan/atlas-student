/**
 * The phone's camera, through the app's own plugin (tools/phone-apk/android/CameraPlugin.java):
 * the camera app opens, the picture is kept in the gallery (Pictures/ATLAS), and its bytes come
 * back here to be sent. Null from `cameraAvailable` in a plain browser, where Snap falls back to
 * the file input.
 */

interface AtlasCamera {
  take(): Promise<{ cancelled: boolean; name?: string; base64?: string }>;
}

function plugin(): AtlasCamera | null {
  const g = globalThis as { Capacitor?: { isNativePlatform?: () => boolean; Plugins?: { AtlasCamera?: AtlasCamera } } };
  if (!g.Capacitor?.isNativePlatform?.()) return null;
  return g.Capacitor.Plugins?.AtlasCamera ?? null;
}

export const cameraAvailable = (): boolean => plugin() !== null;

/** A photo taken now, as a file; null when the student closed the camera without taking one. */
export async function takePhoto(): Promise<File | null> {
  const native = plugin();
  if (!native) return null;
  const shot = await native.take();
  if (shot.cancelled || !shot.base64) return null;
  const binary = atob(shot.base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return new File([bytes], shot.name ?? 'photo.jpg', { type: 'image/jpeg', lastModified: Date.now() });
}
