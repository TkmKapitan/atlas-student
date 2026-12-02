import { useEffect, useRef, useSyncExternalStore } from 'react';
import { t } from './i18n.ts';

/**
 * The focus music player — one for the whole application, not one per screen.
 *
 * It used to live inside the Study card and was mounted only while the card was unfolded, so
 * folding the card or leaving the screen took the player away mid-song. Now the player is mounted
 * once at the top of the application as soon as music is started and stays until it is stopped:
 * fold the card, change screens, the music goes on. A small bar in the corner plays, pauses and
 * skips without opening anything; the video itself is shown only when asked for.
 *
 * Control is YouTube's own postMessage protocol with the player in the iframe (`enablejsapi=1`) —
 * no script is loaded from YouTube into this page, which the page's policy would refuse anyway.
 * What comes back is read as data from that one frame and that one origin, and only two things are
 * taken from it: whether it is playing, and the title of what is playing, shown as text.
 */

const YT_ORIGIN = 'https://www.youtube-nocookie.com';

interface MusicState {
  readonly started: boolean;
  /** The video is on screen; otherwise the player keeps playing out of sight. */
  readonly shown: boolean;
  readonly playing: boolean;
  /** The list or the stream, as ATLAS names it. */
  readonly title: string | null;
  /** What is playing now, as YouTube names it. */
  readonly track: string | null;
  readonly src: string | null;
}

let state: MusicState = { started: false, shown: false, playing: false, title: null, track: null, src: null };
const listeners = new Set<() => void>();
let frame: HTMLIFrameElement | null = null;

/**
 * Not getting stuck. A list on YouTube always has a few videos that cannot be played here —
 * removed, private, or "embedding disabled" ("Bu video kullanılamıyor") — and the player stops on
 * them and waits for a hand. It says so (an onError event), and then the next one is played; one
 * that neither plays nor says anything for a quarter of a minute is skipped too. A whole list of
 * unplayable videos is stopped, saying so, rather than skipped through for ever.
 */
let wanted = false;
let skippedInARow = 0;
let lastProgressAt = 0;
let lastTime = -1;
/** Heard from the player at all (only then is silence meaningful), and its last state (2 = paused). */
let heard = false;
let lastState: unknown = null;
const STALL_MS = 15_000;
const GIVE_UP_AFTER = 25;

function set(patch: Partial<MusicState>): void {
  state = { ...state, ...patch };
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function command(func: 'playVideo' | 'pauseVideo' | 'nextVideo' | 'previousVideo'): void {
  frame?.contentWindow?.postMessage(JSON.stringify({ event: 'command', func, args: [] }), YT_ORIGIN);
}

/** The embed address with the player's control channel on; null for anything not YouTube's. */
function controllable(embedUrl: string): string | null {
  let url: URL;
  try {
    url = new URL(embedUrl);
  } catch {
    return null;
  }
  if (url.origin !== YT_ORIGIN) return null;
  url.searchParams.set('enablejsapi', '1');
  url.searchParams.set('autoplay', '1');
  url.searchParams.set('origin', window.location.origin);
  return url.toString();
}

export const music = {
  /** Start, or switch to, a list. */
  start(embedUrl: string, title: string): boolean {
    const src = controllable(embedUrl);
    if (src === null) return false;
    wanted = true;
    skippedInARow = 0;
    lastProgressAt = Date.now();
    set({ started: true, src, title, track: null, playing: true });
    return true;
  },
  toggle(): void {
    if (!state.started) return;
    command(state.playing ? 'pauseVideo' : 'playVideo');
    wanted = !state.playing;
    lastProgressAt = Date.now();
    set({ playing: !state.playing });
  },
  next(): void {
    lastProgressAt = Date.now();
    command('nextVideo');
  },
  previous(): void {
    command('previousVideo');
  },
  show(shown: boolean): void {
    set({ shown });
  },
  stop(): void {
    wanted = false;
    set({ started: false, shown: false, playing: false, src: null, track: null });
  },
};

export function useMusic(): MusicState {
  return useSyncExternalStore(subscribe, () => state);
}

function skip(): void {
  if (!state.started) return;
  skippedInARow++;
  lastProgressAt = Date.now();
  if (skippedInARow > GIVE_UP_AFTER) {
    wanted = false;
    set({ playing: false, track: t('music.nothingPlayable') });
    return;
  }
  set({ track: t('music.skippingUnplayable') });
  window.setTimeout(() => command('nextVideo'), 600);
}

/** Play, pause, previous, next — the same four buttons wherever they are shown. */
export function MusicControls({ compact = false }: { compact?: boolean }) {
  const now = useMusic();
  if (!now.started) return null;
  return (
    <span className={`music-controls${compact ? ' compact' : ''}`}>
      <button className="btn sm ghost" title="Previous" aria-label="Previous" onClick={() => music.previous()}>⏮</button>
      <button className="btn sm" title={now.playing ? 'Pause' : 'Play'} aria-label={now.playing ? 'Pause' : 'Play'} onClick={() => music.toggle()}>
        {now.playing ? '⏸' : '▶'}
      </button>
      <button className="btn sm ghost" title={t('music.next')} aria-label={t('music.next')} onClick={() => music.next()}>⏭</button>
    </span>
  );
}

/** Mounted once, in the application shell: the player itself, and the bar in the corner. */
export function MusicDock() {
  const now = useMusic();
  const ref = useRef<HTMLIFrameElement | null>(null);

  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      if (event.origin !== YT_ORIGIN || event.source !== frame?.contentWindow || typeof event.data !== 'string') return;
      let data: unknown;
      try {
        data = JSON.parse(event.data);
      } catch {
        return;
      }
      if (typeof data !== 'object' || data === null) return;
      const { event: kind, info } = data as { event?: unknown; info?: unknown };
      heard = true;
      // 1 playing, 3 buffering: both are "on" to the student.
      const playingFrom = (s: unknown): boolean | null => (typeof s === 'number' ? s === 1 || s === 3 : null);
      if (kind === 'onError') {
        skip();
        return;
      }
      if (kind === 'onStateChange') {
        const playing = playingFrom(info);
        lastState = info;
        if (info === 1) {
          skippedInARow = 0;
          lastProgressAt = Date.now();
        }
        if (playing !== null && playing !== state.playing) set({ playing });
      } else if (kind === 'infoDelivery' && typeof info === 'object' && info !== null) {
        const details = info as { playerState?: unknown; videoData?: { title?: unknown }; currentTime?: unknown };
        if (typeof details.currentTime === 'number' && details.currentTime !== lastTime) {
          lastTime = details.currentTime;
          lastProgressAt = Date.now();
          skippedInARow = 0;
        }
        const playing = playingFrom(details.playerState);
        if (details.playerState !== undefined) lastState = details.playerState;
        if (playing !== null && playing !== state.playing) set({ playing });
        const title = details.videoData?.title;
        if (typeof title === 'string' && title.length > 0 && title !== state.track) set({ track: title.slice(0, 140) });
      }
    };
    window.addEventListener('message', onMessage);

    // A video that neither plays nor says why: moved past.
    const watchdog = window.setInterval(() => {
      if (!state.started || !wanted || !heard || lastState === 2) return;
      if (Date.now() - lastProgressAt > STALL_MS) skip();
    }, 3000);

    return () => {
      window.removeEventListener('message', onMessage);
      window.clearInterval(watchdog);
    };
  }, []);

  if (!now.started || now.src === null) return null;

  return (
    <div className="music-dock">
      <div className={`music-player${now.shown ? '' : ' out-of-sight'}`} aria-hidden={!now.shown}>
        <iframe
          ref={(el) => {
            ref.current = el;
            frame = el;
          }}
          title="Focus music"
          src={now.src}
          width="356"
          height="200"
          allow="autoplay; encrypted-media; picture-in-picture"
          referrerPolicy="strict-origin-when-cross-origin"
          sandbox="allow-scripts allow-same-origin allow-presentation"
          onLoad={() => {
            // Ask the player to report its state and what it is playing.
            ref.current?.contentWindow?.postMessage(JSON.stringify({ event: 'listening', id: 'atlas-music', channel: 'widget' }), YT_ORIGIN);
          }}
        />
      </div>
      <div className="music-bar">
        <span className="music-title small" title={now.track ?? now.title ?? ''}>♪ {now.track ?? now.title}</span>
        <MusicControls compact />
        <button className="btn sm ghost" title={now.shown ? t('music.hideVideo') : t('music.showVideo')} onClick={() => music.show(!now.shown)}>
          {now.shown ? '▾' : '▴'}
        </button>
        <button className="btn sm ghost" title={t('music.stop')} aria-label={t('music.stop')} onClick={() => music.stop()}>✕</button>
      </div>
    </div>
  );
}
