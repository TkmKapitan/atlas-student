import { useSyncExternalStore } from 'react';

/**
 * Night, day, or whatever the phone is set to — night unless the student chooses otherwise (it is
 * mostly read early in the morning and late at night). The colours are tokens on the root element
 * (styles.css); the day look redefines them under `[data-theme="light"]`.
 */

export type ThemeChoice = 'dark' | 'light' | 'system';
const STORAGE = 'atlas.phone.theme';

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

function resolved(): 'dark' | 'light' {
  return choice === 'system' ? (media?.matches ? 'light' : 'dark') : choice;
}

function apply(): void {
  if (typeof document === 'undefined') return;
  const look = resolved();
  document.documentElement.dataset.theme = look;
  document.documentElement.style.colorScheme = look;
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', look === 'light' ? '#f4f5fa' : '#0b0e14');
}

media?.addEventListener('change', () => {
  if (choice === 'system') {
    apply();
    for (const l of listeners) l();
  }
});

apply();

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
  );
}
