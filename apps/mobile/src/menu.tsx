import { useEffect, useRef, useState, type ReactNode } from 'react';
import { t } from '../../desktop/src/i18n.ts';

/**
 * The menu's two conveniences.
 *
 * The groups (My day, Learn, …) open and close like the desk's sidebar, and stay as they were left.
 * The round button that opens the menu can be dragged anywhere on the screen — a tap still opens
 * the menu, a drag only moves it — and it stays where it was put. The menu opens on the side of
 * the screen the button is on.
 */

const GROUPS_KEY = 'atlas.phone.menu.closed';
const FAB_KEY = 'atlas.phone.menu.fab';
const SIZE = 56;
const MARGIN = 8;

function readJson<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
}

function writeJson(key: string, value: unknown): void {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    /* not kept: it applies until the app closes */
  }
}

/** Which groups are closed. The one holding the current screen opens by itself when the menu does. */
export function useClosedGroups(): [Set<string>, (group: string) => void] {
  const [closed, setClosed] = useState<Set<string>>(() => new Set(readJson<string[]>(GROUPS_KEY, [])));
  const toggle = (group: string) =>
    setClosed((prev) => {
      const next = new Set(prev);
      if (next.has(group)) next.delete(group);
      else next.add(group);
      writeJson(GROUPS_KEY, [...next]);
      return next;
    });
  return [closed, toggle];
}

/** Where the button is: distance from the right and bottom edges, so it stays put when the screen turns. */
interface Spot {
  right: number;
  bottom: number;
}

function clamp(spot: Spot): Spot {
  const w = window.innerWidth;
  const h = window.innerHeight;
  return {
    right: Math.min(Math.max(spot.right, MARGIN), Math.max(MARGIN, w - SIZE - MARGIN)),
    bottom: Math.min(Math.max(spot.bottom, MARGIN), Math.max(MARGIN, h - SIZE - MARGIN)),
  };
}

/** The button, draggable. `onLeft` says which half of the screen it sits on, for the menu's side. */
export function MenuFab({ open, onToggle, children, onSide }: { open: boolean; onToggle: () => void; children: ReactNode; onSide: (left: boolean) => void }) {
  const [spot, setSpot] = useState<Spot>(() => clamp(readJson<Spot>(FAB_KEY, { right: 16, bottom: 16 })));
  const drag = useRef<{ x: number; y: number; start: Spot; moved: boolean } | null>(null);

  useEffect(() => {
    const onResize = () => setSpot((s) => clamp(s));
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  useEffect(() => {
    onSide(window.innerWidth - spot.right - SIZE / 2 < window.innerWidth / 2);
  }, [spot, onSide]);

  return (
    <button
      className={`menu-fab${drag.current?.moved ? ' dragging' : ''}`}
      style={{ right: spot.right, bottom: spot.bottom, touchAction: 'none' }}
      aria-label={open ? t('m_menu.close_the_menu') : t('m_menu.open_the_menu')}
      aria-expanded={open}
      onPointerDown={(e) => {
        drag.current = { x: e.clientX, y: e.clientY, start: spot, moved: false };
        e.currentTarget.setPointerCapture(e.pointerId);
      }}
      onPointerMove={(e) => {
        const d = drag.current;
        if (!d) return;
        const dx = e.clientX - d.x;
        const dy = e.clientY - d.y;
        if (!d.moved && Math.hypot(dx, dy) < 8) return;
        d.moved = true;
        setSpot(clamp({ right: d.start.right - dx, bottom: d.start.bottom - dy }));
      }}
      onPointerUp={() => {
        const d = drag.current;
        drag.current = null;
        if (d?.moved) {
          setSpot((s) => {
            writeJson(FAB_KEY, s);
            return s;
          });
        } else onToggle();
      }}
      onPointerCancel={() => {
        drag.current = null;
      }}
    >
      {children}
    </button>
  );
}
