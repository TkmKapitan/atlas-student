/** Shared presentational pieces. Deliberately small and unopinionated. */

import type { CSSProperties, ReactNode } from 'react';
import type { Key } from './i18n.ts';

export function Card({ title, children, action }: { title?: string; children: ReactNode; action?: ReactNode }) {
  return (
    <section className="card">
      {title && (
        <div className="row card-head" style={{ marginBottom: 12 }}>
          <h3 style={{ margin: 0 }}>{title}</h3>
          <div className="spacer" />
          {action}
        </div>
      )}
      {children}
    </section>
  );
}

export function Stat({ value, label, tone }: { value: ReactNode; label: string; tone?: 'ok' | 'warn' | 'danger' }) {
  const color = tone === 'ok' ? 'var(--ok)' : tone === 'warn' ? 'var(--warn)' : tone === 'danger' ? 'var(--danger)' : undefined;
  return (
    <div className="card">
      <div className="stat" style={color ? { color } : undefined}>{value}</div>
      <div className="stat-sub">{label}</div>
    </div>
  );
}

export function Bar({ value, tone }: { value: number; tone?: 'ok' | 'warn' | 'danger' }) {
  const pct = Math.max(0, Math.min(1, value)) * 100;
  return (
    <div className={`bar${tone ? ` ${tone}` : ''}`}>
      <i style={{ width: `${pct}%` }} />
    </div>
  );
}

export const Tier = ({ tier }: { tier: string }) => <span className={`tier ${tier}`}>{tier}</span>;

export function Pill({ children, tone }: { children: ReactNode; tone?: 'ok' | 'warn' | 'danger' }) {
  return <span className={`pill${tone ? ` ${tone}` : ''}`}>{children}</span>;
}

/** How far along a slider's value is, for the filled part of its track: `style={fill(v)}`. */
export function fill(value: number, min = 0, max = 1): CSSProperties {
  const share = max > min ? (value - min) / (max - min) : 0;
  return { '--fill': `${Math.round(Math.max(0, Math.min(1, share)) * 1000) / 10}%` } as CSSProperties;
}

export const pct = (n: number): string => `${Math.round(n * 100)}%`;

/** Risk and academic-status vocabularies, mapped to the same three tones. */
export function toneForRisk(risk: string): 'ok' | 'warn' | 'danger' | undefined {
  if (risk === 'low') return 'ok';
  if (risk === 'moderate') return 'warn';
  if (risk === 'high' || risk === 'critical') return 'danger';
  return undefined;
}

export function toneForStatus(status: string): 'ok' | 'warn' | 'danger' | undefined {
  if (status === 'ahead' || status === 'on_track') return 'ok';
  if (status === 'slightly_behind') return 'warn';
  if (status === 'behind' || status === 'critical') return 'danger';
  return undefined;
}

export const STATUS_LABEL: Record<string, Key> = {
  ahead: 'status.ahead',
  on_track: 'status.on_track',
  slightly_behind: 'status.slightly_behind',
  behind: 'status.behind',
  critical: 'status.critical',
  unknown: 'status.unknown',
};

/**
 * Open another screen from inside one (a hint that says "add it in Library" should be a way there).
 * App listens and only takes the names of screens it has.
 */
export const goTo = (view: string): void => {
  window.dispatchEvent(new CustomEvent('atlas:go', { detail: view }));
};

export function Empty({ children }: { children: ReactNode }) {
  return <p className="empty">{children}</p>;
}

/** "LİNEER CEBİR I" as "Lineer Cebir I": catalogue titles arrive in capitals, and read better as names. */
export const titleCase = (title: string): string =>
  title
    .split(/(\s+)/)
    .map((word) => {
      // Only words in capitals are touched; "ve", "(Seçmeli)" stay as written.
      if (word.trim() === '' || word !== word.toLocaleUpperCase('tr') || !/\p{L}{2,}/u.test(word)) return word;
      if (/^(I|II|III|IV|V|VI)$/.test(word)) return word;
      if (/^(VE|İLE|AND|OF|THE)$/.test(word)) return word.toLocaleLowerCase('tr');
      const lower = word.toLocaleLowerCase('tr');
      return lower.replace(/\p{L}/u, (ch) => ch.toLocaleUpperCase('tr'));
    })
    .join('');
