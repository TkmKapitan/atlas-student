import { useSyncExternalStore } from 'react';

/**
 * Night, day, or whatever Windows is set to — night unless the student chooses otherwise.
 *
 * The look is a set of colour tokens on the root element (theme.css); the day theme redefines them
 * under \`[data-theme="light"]\`. The choice is kept on this computer and applied before the first
 * paint, so a student who chose day never sees a flash of night.
 */

export type ThemeChoice = 'dark' | 'light' | 'system';
const STORAGE = 'atlas.theme';

function read(): ThemeChoice {
  try {
    const saved = localStorage.getItem(STORAGE);
    if (saved === 'dark' || saved === 'light' || saved === 'system') return saved;
  } catch {
    /* storage unavailable */
  }
  return 'dark';
}

let choice: ThemeChoice = read();
const listeners = new Set<() => void>();
const media = typeof window !== 'undefined' && window.matchMedia ? window.matchMedia('(prefers-color-scheme: light)') : null;

/** What is on screen now, after "system" is resolved. */
export function resolvedTheme(): 'dark' | 'light' {
  return choice === 'system' ? (media?.matches ? 'light' : 'dark') : choice;
}

function apply(): void {
  if (typeof document === 'undefined') return;
  document.documentElement.dataset.theme = resolvedTheme();
  document.documentElement.style.colorScheme = resolvedTheme();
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
