/**
 * Handing things to the Share screen from another one: a friend's `.atlas` file dropped into the
 * intake box, or "share this" pressed on a note or a file. Held in memory, taken once.
 */

import { goTo } from './ui.tsx';

export interface SharePick {
  readonly courseId?: string;
  readonly documents?: readonly string[];
  readonly notes?: readonly string[];
  readonly cards?: readonly string[];
  readonly photos?: readonly string[];
}

let incoming: File | null = null;
let pick: SharePick | null = null;

/** Whether a dropped file is a share file, by its name. */
export const isShareFile = (file: File): boolean => /\.atlas$/i.test(file.name);

export function openShareFile(file: File): void {
  incoming = file;
  goTo('share');
}

export function takeShareFile(): File | null {
  const file = incoming;
  incoming = null;
  return file;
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
