import { useSyncExternalStore } from 'react';

/**
 * Neon, night, day, or whatever Windows is set to — neon unless the student chooses otherwise.
 *
 * Neon is the night look with light in it: the same deep surfaces, and what was done — a lit day, a
 * matched pair, a streak — glowing. Reading surfaces stay as calm as in night.
 *
 * The look is a set of colour tokens on the root element (theme.css); the day theme redefines them
 * under \`[data-theme="light"]\`. The choice is kept on this computer and applied before the first
 * paint, so a student who chose day never sees a flash of night.
 */

export type ThemeChoice = 'neon' | 'dark' | 'light' | 'system';
const STORAGE = 'atlas.theme';

function read(): ThemeChoice {
  try {
    const saved = localStorage.getItem(STORAGE);
    if (saved === 'neon' || saved === 'dark' || saved === 'light' || saved === 'system') return saved;
  } catch {
    /* storage unavailable */
  }
  return 'neon';
}

let choice: ThemeChoice = read();
const listeners = new Set<() => void>();
const media = typeof window !== 'undefined' && window.matchMedia ? window.matchMedia('(prefers-color-scheme: light)') : null;

/** What is on screen now, after "system" is resolved. */
export function resolvedTheme(): 'neon' | 'dark' | 'light' {
  return choice === 'system' ? (media?.matches ? 'light' : 'dark') : choice;
}

function apply(): void {
  if (typeof document === 'undefined') return;
  const theme = resolvedTheme();
  document.documentElement.dataset.theme = theme;
  document.documentElement.style.colorScheme = theme === 'light' ? 'light' : 'dark';
}

media?.addEventListener('change', () => {
  if (choice === 'system') {
    apply();
    for (const l of listeners) l();
  }
});

apply();

export function getTheme(): ThemeChoice {
  return choice;
}

export function setTheme(next: ThemeChoice): void {
  if (next === choice) return;
  choice = next;
  try {
    localStorage.setItem(STORAGE, next);
  } catch {
    /* kept for this session only */
  }
  apply();
  for (const l of listeners) l();
}

export function useTheme(): ThemeChoice {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => choice,
    () => choice,
  );
}
