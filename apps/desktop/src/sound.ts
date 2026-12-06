import rightUrl from './sounds/right.ogg';
import partlyUrl from './sounds/partly.ogg';
import doneUrl from './sounds/done.ogg';
import tickUrl from './sounds/tick.ogg';
import notifyUrl from './sounds/notify.ogg';

/**
 * A few quiet sounds, for what the student did and what came of it — never for what happens by
 * itself, and never for a wrong answer. A game answers every move at once; a page of study answers
 * none, and that silence is part of why it is hard to keep at (services/paper-tally.ts). So a right
 * answer, a finished lesson or check, a problem ticked off on paper, a card put away, and the end of
 * a break (the one sound meant to reach someone looking elsewhere) each get a short sound. A wrong
 * answer gets none: a buzzer is a small punishment, and the app is trying to make mistakes cheap.
 *
 * The files are made for ATLAS with earshot (sounds/README.md) and bundled with the client, so
 * nothing is fetched from anywhere else. On by default at a desk; off by default on a phone, which
 * goes into lecture halls and libraries. The choice is this window's, kept in its storage.
 */

export type Cue = 'right' | 'partly' | 'done' | 'tick' | 'notify';

const FILES: Record<Cue, string> = { right: rightUrl, partly: partlyUrl, done: doneUrl, tick: tickUrl, notify: notifyUrl };
const KEY = 'atlas.sound';
const VOLUME = 0.55;

/** Said when the setting changes, so every toggle on screen follows at once. */
export const SOUND_EVENT = 'atlas-sound';

export function soundOn(): boolean {
  try {
    const v = localStorage.getItem(KEY);
    if (v === 'on') return true;
    if (v === 'off') return false;
  } catch {
    /* storage refused: fall back to the default */
  }
  try {
    return !window.matchMedia('(pointer: coarse)').matches;
  } catch {
    return true;
  }
}

export function setSoundOn(on: boolean): void {
  try {
    localStorage.setItem(KEY, on ? 'on' : 'off');
  } catch {
    /* storage refused: this window only, until it is reloaded */
  }
  window.dispatchEvent(new Event(SOUND_EVENT));
}

const loaded = new Map<Cue, HTMLAudioElement>();

/**
 * Play a cue. `pitch` above 1 plays it a little higher and quicker — used for a run of right
 * answers, so the fifth sounds brighter than the first. Silent when sounds are off, when the
 * window is hidden (except the break's end), or when the system refuses to play.
 */
export function play(cue: Cue, opts?: { pitch?: number }): void {
  if (!soundOn()) return;
  if (cue !== 'notify' && document.visibilityState === 'hidden') return;
  try {
    let base = loaded.get(cue);
    if (!base) {
      base = new Audio(FILES[cue]);
      base.preload = 'auto';
      loaded.set(cue, base);
    }
    const a = base.cloneNode() as HTMLAudioElement;
    a.volume = VOLUME;
    const pitch = Math.min(1.4, Math.max(0.7, opts?.pitch ?? 1));
    if (pitch !== 1) {
      a.preservesPitch = false;
      a.playbackRate = pitch;
    }
    void a.play().catch(() => undefined);
  } catch {
    /* no sound here */
  }
}

/** A run of n right answers in a row, as a pitch: one step up per answer, for the first eight. */
export const runPitch = (n: number): number => 1 + Math.min(Math.max(n - 1, 0), 8) * 0.04;
