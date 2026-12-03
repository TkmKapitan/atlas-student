/**
 * Making the phone ring.
 *
 * This is the one thing the desktop deliberately does not do, and it is the reason there is a
 * phone client at all. It is also the part that depends most on where the application is running,
 * so the capability is detected rather than assumed:
 *
 *   **Packaged (Capacitor).** `LocalNotifications` hands the alarm to the operating system, which
 *   rings it whether or not the application is running, whether or not the screen is on, and
 *   whether or not there is a network. This is the only arrangement that can be relied on for
 *   getting somebody out of bed, and it is what the APK build exists for.
 *
 *   **In a browser.** A page cannot ask the operating system to wake it. What is possible is a
 *   notification while the page is open, and a countdown that is honest about the difference. So
 *   in a browser the application says plainly that it will only ring while it is open, rather than
 *   implying a reliability it does not have — a student who trusts an alarm that does not go off
 *   misses a lecture, and stops trusting the whole system.
 *
 * The plugin is reached through the global Capacitor object rather than an import, so the same
 * bundle runs in both places with no build flags and no dependency that only resolves in one.
 */

export type AlarmChannel = 'system' | 'page' | 'none';

interface LocalNotificationsPlugin {
  requestPermissions(): Promise<{ display: string }>;
  checkPermissions(): Promise<{ display: string }>;
  schedule(options: {
    notifications: {
      id: number;
      title: string;
      body: string;
      schedule: { at: Date; allowWhileIdle: boolean };
    }[];
  }): Promise<void>;
  cancel(options: { notifications: { id: number }[] }): Promise<void>;
  getPending(): Promise<{ notifications: { id: number }[] }>;
}

interface CapacitorGlobal {
  isNativePlatform?: () => boolean;
  Plugins?: { LocalNotifications?: LocalNotificationsPlugin };
}

function plugin(): LocalNotificationsPlugin | null {
  const capacitor = (globalThis as { Capacitor?: CapacitorGlobal }).Capacitor;
  if (!capacitor?.isNativePlatform?.()) return null;
  return capacitor.Plugins?.LocalNotifications ?? null;
}

export function channel(): AlarmChannel {
  if (plugin()) return 'system';
  if (typeof Notification !== 'undefined') return 'page';
  return 'none';
}

/** What the interface should promise the student, in their own terms. */
export function channelNote(): string {
  switch (channel()) {
    case 'system':
      return 'Alarms are handed to the phone itself, so they ring with the app closed.';
    case 'page':
      return 'This is the browser version: it can only notify you while it is open. Install the app for alarms that ring on their own.';
    default:
      return 'This phone will not let anything ring. The times are still shown.';
  }
}

/**
 * Whether the phone may show a notification now. Android 13 and later ask the student once; until
 * they say yes every notification is dropped without a word — the usual reason "it never rings".
 */
export type Permission = 'granted' | 'denied' | 'prompt' | 'unsupported';

export async function permission(): Promise<Permission> {
  const native = plugin();
  if (native) {
    const state = await native.checkPermissions().catch(() => ({ display: 'prompt' }));
    return state.display === 'granted' ? 'granted' : state.display === 'denied' ? 'denied' : 'prompt';
  }
  if (typeof Notification === 'undefined') return 'unsupported';
  return Notification.permission === 'granted' ? 'granted' : Notification.permission === 'denied' ? 'denied' : 'prompt';
}

export async function askPermission(): Promise<boolean> {
  const native = plugin();
  if (native) {
    const granted = await native.requestPermissions();
    return granted.display === 'granted';
  }
  if (typeof Notification === 'undefined') return false;
  if (Notification.permission === 'granted') return true;
  return (await Notification.requestPermission()) === 'granted';
}

export interface PlannedAlarm {
  readonly key: string;
  readonly title: string;
  readonly body: string;
  readonly at: string;
}

/**
 * A stable small number for a notification, derived from the alarm's own id.
 *
 * The system keeps notifications by integer id, so re-scheduling the same alarm has to reuse the
 * same number or the phone ends up with yesterday's wake-up still pending beside today's.
 */
function numericId(key: string): number {
  let hash = 0;
  for (let i = 0; i < key.length; i++) hash = (Math.imul(hash, 31) + key.charCodeAt(i)) | 0;
  return Math.abs(hash % 100_000) + 1;
}

/** Timers for the browser case, cleared and rebuilt whenever the plan changes. */
let pageTimers: ReturnType<typeof setTimeout>[] = [];

/**
 * Put the day's alarms where they will go off.
 *
 * Everything already past is skipped rather than fired immediately: an alarm for a departure that
 * has been and gone is noise, and noise is how notifications get switched off.
 */
export async function schedule(alarms: readonly PlannedAlarm[]): Promise<AlarmChannel> {
  const now = Date.now();
  const future = alarms.filter((alarm) => Date.parse(alarm.at) > now);

  const native = plugin();
  if (native) {
    const pending = await native.getPending().catch(() => ({ notifications: [] }));
    if (pending.notifications.length > 0) {
      await native.cancel({ notifications: pending.notifications }).catch(() => undefined);
    }

    if ((await permission()) !== 'granted') return 'none';
    if (future.length > 0) {
      try {
        await native.schedule({
          notifications: future.map((alarm) => ({
            id: numericId(alarm.key),
            title: alarm.title,
            body: alarm.body,
            // Android idles aggressively; without this the alarm arrives when the phone next wakes,
            // which for a wake-up alarm is exactly too late.
            schedule: { at: new Date(alarm.at), allowWhileIdle: true },
          })),
        });
      } catch {
        return 'none';
      }
    }
    return 'system';
  }

  for (const timer of pageTimers) clearTimeout(timer);
  pageTimers = [];

  if (typeof Notification === 'undefined' || Notification.permission !== 'granted') return 'none';

  for (const alarm of future) {
    const delay = Date.parse(alarm.at) - now;
    // setTimeout takes a 32-bit delay; anything beyond about twenty-five days is not an alarm
    // this application will ever need, and clamping keeps a bad date from firing at once.
    if (delay > 2_000_000_000) continue;
    pageTimers.push(
      setTimeout(() => {
        try {
          new Notification(alarm.title, { body: alarm.body, tag: alarm.key });
        } catch {
          // Some browsers refuse the constructor outside a service worker. Nothing to do; the
          // screen still shows the time.
        }
      }, delay),
    );
  }

  return 'page';
}
