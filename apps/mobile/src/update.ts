import { useSyncExternalStore } from 'react';

/**
 * A new ATLAS for the phone, from inside the app: once a day the app asks GitHub for the project's
 * latest release (one request to one address, carrying nothing about the student — what the
 * computer asks once a week), and when it is newer than this copy, "Update" fetches that release's
 * phone app and opens Android's installer, which asks the student to confirm.
 *
 * Every address and every check lives in the app's native piece (tools/phone-apk/android/
 * UpdatePlugin.java): the fingerprint the release lists, the package, the release key. This side
 * only says which version, keeps when it last asked, and shows how far the download has got.
 * It can be turned off; the choice is this phone's.
 */

interface Progress {
  done: number;
  total: number;
}
interface Handle {
  remove(): Promise<void> | void;
}
interface AtlasUpdate {
  version(): Promise<{ name: string; code: number }>;
  latest(): Promise<{ tag: string; hasApk: boolean; page: string }>;
  install(o: { tag: string }): Promise<{ state: 'installer' | 'not-allowed' }>;
  /** The bridge's own object (Capacitor.Plugins) hands the handle back at once; registerPlugin's hands a promise. */
  addListener(event: 'progress', fn: (p: Progress) => void): Promise<Handle> | Handle;
}

function plugin(): AtlasUpdate | null {
  const g = globalThis as { Capacitor?: { isNativePlatform?: () => boolean; Plugins?: { AtlasUpdate?: AtlasUpdate } } };
  if (!g.Capacitor?.isNativePlatform?.()) return null;
  return g.Capacitor.Plugins?.AtlasUpdate ?? null;
}

export const updatesSupported = (): boolean => plugin() !== null;

const KEY = 'atlas.update';
const EVERY_MS = 86_400_000;
const VERSION = /^v?(\d{1,4})\.(\d{1,4})\.(\d{1,4})$/;

interface Kept {
  enabled: boolean;
  checkedAt: number;
  latest: string | null;
}

/** Why an update stopped, as the native piece names it (UpdatePlugin.java); anything else is 'fetch'. */
export const REASONS = ['offline', 'no-hash', 'mismatch', 'not-atlas', 'older', 'wrong-key', 'unchecked', 'lost', 'installer', 'fetch'] as const;
export type UpdateReason = (typeof REASONS)[number];

function reasonOf(e: unknown): UpdateReason {
  const code = typeof e === 'object' && e !== null ? (e as { code?: unknown }).code : undefined;
  return typeof code === 'string' && (REASONS as readonly string[]).includes(code) ? (code as UpdateReason) : 'fetch';
}

export type UpdatePhase =
  | { kind: 'idle' }
  | { kind: 'checking' }
  | { kind: 'downloading'; pct: number | null }
  | { kind: 'installer' }
  | { kind: 'not-allowed' }
  | { kind: 'failed'; reason: UpdateReason };

export interface UpdateState {
  readonly supported: boolean;
  readonly enabled: boolean;
  readonly current: string | null;
  readonly latest: string | null;
  readonly available: boolean;
  readonly checkedAt: number;
  readonly phase: UpdatePhase;
}

/** Whether `candidate` is a later version than `current` (both x.y.z, a leading v allowed). */
export function isNewer(candidate: string, current: string): boolean {
  const a = VERSION.exec(candidate);
  const b = VERSION.exec(current);
  if (!a || !b) return false;
  for (let i = 1; i <= 3; i++) {
    const d = Number(a[i]) - Number(b[i]);
    if (d !== 0) return d > 0;
  }
  return false;
}

function readKept(): Kept {
  const fallback: Kept = { enabled: true, checkedAt: 0, latest: null };
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return fallback;
    const v = JSON.parse(raw) as Partial<Kept>;
    return {
      enabled: v.enabled !== false,
      checkedAt: typeof v.checkedAt === 'number' && Number.isFinite(v.checkedAt) ? v.checkedAt : 0,
      latest: typeof v.latest === 'string' && VERSION.test(v.latest) ? v.latest : null,
    };
  } catch {
    return fallback;
  }
}

function writeKept(k: Kept): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(k));
  } catch {
    /* storage refused: asked again next time */
  }
}

let kept = readKept();
let current: string | null = null;
let phase: UpdatePhase = { kind: 'idle' };
/** True from the press of Update until Android's installer has been opened or it failed. */
let installing = false;
let snapshot: UpdateState = build();
const listeners = new Set<() => void>();

function build(): UpdateState {
  return {
    supported: updatesSupported(),
    enabled: kept.enabled,
    current,
    latest: kept.latest,
    available: current !== null && kept.latest !== null && isNewer(kept.latest, current),
    checkedAt: kept.checkedAt,
    phase,
  };
}
function changed(): void {
  snapshot = build();
  for (const fn of listeners) fn();
}

export function useUpdate(): UpdateState {
  return useSyncExternalStore(
    (fn) => {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    () => snapshot,
  );
}

/** Asks GitHub when a day has passed since the last time (or at once when `force`). */
export async function checkForUpdate(force = false): Promise<void> {
  const native = plugin();
  if (!native) return;
  if (current === null) {
    try {
      const v = await native.version();
      current = VERSION.test(v.name) ? v.name.replace(/^v/, '') : null;
    } catch {
      current = null;
    }
    changed();
  }
  if (!force && (!kept.enabled || Date.now() - kept.checkedAt < EVERY_MS)) return;
  // A download under way owns the screen: a check never turns its button back on, and one that
  // ends after the download failed does not wipe the reason off it.
  if (installing) return;
  phase = { kind: 'checking' };
  changed();
  let next: UpdatePhase;
  try {
    const r = await native.latest();
    kept = { ...kept, checkedAt: Date.now(), latest: r.hasApk && VERSION.test(r.tag) ? r.tag.replace(/^v/, '') : kept.latest };
    writeKept(kept);
    next = { kind: 'idle' };
  } catch {
    next = force ? { kind: 'failed', reason: 'offline' } : { kind: 'idle' };
  }
  if (phase.kind === 'checking') phase = next;
  changed();
}

export function setUpdateChecks(enabled: boolean): void {
  kept = { ...kept, enabled };
  writeKept(kept);
  changed();
  if (enabled) void checkForUpdate();
}

/** Fetches the latest release's phone app and opens Android's installer for it. */
export async function installUpdate(): Promise<void> {
  const native = plugin();
  if (!native || !snapshot.available || !kept.latest) return;
  if (installing) return;
  installing = true;
  const tag = `v${kept.latest}`;
  phase = { kind: 'downloading', pct: null };
  changed();
  let handle: Handle | null = null;
  try {
    handle = await Promise.resolve(
      native.addListener('progress', (p) => {
        phase = { kind: 'downloading', pct: p.total > 0 ? Math.min(100, Math.round((p.done / p.total) * 100)) : null };
        changed();
      }),
    );
  } catch {
    handle = null;
  }
  try {
    const r = await native.install({ tag });
    phase = r.state === 'not-allowed' ? { kind: 'not-allowed' } : { kind: 'installer' };
  } catch (e) {
    phase = { kind: 'failed', reason: reasonOf(e) };
  } finally {
    try {
      await handle?.remove();
    } catch {
      /* the listener went with the page */
    }
    installing = false;
  }
  changed();
}
