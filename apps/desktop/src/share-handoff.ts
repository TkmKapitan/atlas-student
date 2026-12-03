/**
 * Handing things to the Share screen from another one: a friend's `.atlas` file dropped into the
 * intake box, one double-clicked in Windows (the window opens it with the core and names it in the
 * address, `#share-open=<id>`), or "share this" pressed on a note or a file. Held in memory, taken
 * once.
 */

import { goTo } from './ui.tsx';

export interface SharePick {
  readonly courseId?: string;
  readonly documents?: readonly string[];
  readonly notes?: readonly string[];
  readonly cards?: readonly string[];
  readonly photos?: readonly string[];
}

/** A friend's file to open: the file itself, or one the core has opened already. */
export type ShareHanded = { readonly file: File } | { readonly pendingId: string };

const HANDED = 'atlas:share-handed';
let handed: ShareHanded | null = null;
let pick: SharePick | null = null;

/** Whether a dropped file is a share file, by its name. */
export const isShareFile = (file: File): boolean => /\.atlas$/i.test(file.name);

function hand(next: ShareHanded): void {
  handed = next;
  // The Share screen, when it is already open, takes it now; otherwise it takes it as it opens.
  window.dispatchEvent(new Event(HANDED));
  goTo('share');
}

export const openShareFile = (file: File): void => hand({ file });

const PENDING = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** A file the core has opened already (double-clicked in Windows), by the id it gave it. */
export function openSharePending(id: string): void {
  if (PENDING.test(id)) hand({ pendingId: id });
}

export function takeHanded(): ShareHanded | null {
  const h = handed;
  handed = null;
  return h;
}

/** Told when something is handed while the Share screen is open. */
export function onHanded(listener: () => void): () => void {
  window.addEventListener(HANDED, listener);
  return () => window.removeEventListener(HANDED, listener);
}

/**
 * The window names a double-clicked file in the address: taken from there once, and the address
 * cleaned, so a reload does not open it again.
 */
export function watchShareAddress(): () => void {
  const look = () => {
    const m = /^#share-open=([0-9a-f-]{36})$/i.exec(window.location.hash);
    if (!m) return;
    history.replaceState(null, '', window.location.pathname + window.location.search);
    openSharePending(m[1]!);
  };
  look();
  window.addEventListener('hashchange', look);
  return () => window.removeEventListener('hashchange', look);
}

export function shareThis(p: SharePick): void {
  pick = p;
  goTo('share');
}

export function takeSharePick(): SharePick | null {
  const p = pick;
  pick = null;
  return p;
}
