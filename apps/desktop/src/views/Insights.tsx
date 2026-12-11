import { useEffect, useMemo, useState } from 'react';
import { api, type HabitKey, type StudyInsights } from '../api.ts';
import { t, getLang, type Key } from '../i18n.ts';
import { CourseScope, useCourseScope } from '../scope.tsx';

/**
 * Your rhythm: the last five weeks of work, drawn so that a glance says how it is going.
 *
 * A number first — the share of days with any work — and which way it is moving. Under it the
 * days as a curve, then as a grid: one row per kind of work, one dot per day, lit when something
 * was done. Last, the kinds of work ranked by how steadily they are kept up. Every dot is a record
 * of work done (a page read to its end, a card reviewed, a game answered), never of time spent.
 */

const HABIT_LABEL: Record<HabitKey, Key> = {
  read: 'insights.habit.read',
  cards: 'insights.habit.cards',
  lesson: 'insights.habit.lesson',
  play: 'insights.habit.play',
  gym: 'insights.habit.gym',
  practice: 'insights.habit.practice',
  recall: 'insights.habit.recall',
};

const HABIT_TINT: Record<HabitKey, string> = {
  read: 'var(--tint-study)',
  cards: 'var(--tint-course)',
  lesson: 'var(--tint-day)',
  play: 'var(--mark)',
  gym: 'var(--tint-tools)',
  practice: 'var(--accent-2)',
  recall: 'var(--tint-system)',
};

const pct = (n: number): number => Math.round(n * 100);

/** How brightly a day is lit: nothing, a little, a fair amount, a lot. */
const level = (n: number): 0 | 1 | 2 | 3 => (n <= 0 ? 0 : n === 1 ? 1 : n <= 4 ? 2 : 3);

function dayLabel(iso: string): string {
  const d = new Date(`${iso}T12:00:00Z`);
  return d.toLocaleDateString(getLang() === 'tr' ? 'tr-TR' : 'en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' });
}

/** A smooth line through the points (Catmull-Rom as cubic Béziers), kept inside the box. */
function smooth(points: readonly [number, number][], floor: number): string {
  if (points.length === 0) return '';
  let d = `M${points[0]![0]},${points[0]![1]}`;
  for (let i = 0; i < points.length - 1; i++) {
    const p0 = points[i - 1] ?? points[i]!;
    const p1 = points[i]!;
    const p2 = points[i + 1]!;
    const p3 = points[i + 2] ?? p2;
    const c1y = Math.min(floor, p1[1] + (p2[1] - p0[1]) / 6);
    const c2y = Math.min(floor, p2[1] - (p3[1] - p1[1]) / 6);
    d += ` C${p1[0] + (p2[0] - p0[0]) / 6},${c1y} ${p2[0] - (p3[0] - p1[0]) / 6},${c2y} ${p2[0]},${p2[1]}`;
  }
  return d;
}

function Curve({ daily, days }: { daily: readonly number[]; days: readonly string[] }) {
  const W = 720;
  const H = 150;
  const top = 14;
  const bottom = H - 22;
  const max = Math.max(1, ...daily);
  const step = daily.length > 1 ? W / (daily.length - 1) : W;
  const points = daily.map((v, i): [number, number] => [i * step, bottom - (v / max) * (bottom - top)]);
  const line = smooth(points, bottom);
  const area = `${line} L${W},${bottom} L0,${bottom} Z`;
  const last = points[points.length - 1];
  const ticks = [0, Math.floor((days.length - 1) / 2), days.length - 1];
  return (
    <svg className="ins-curve" viewBox={`-8 0 ${W + 16} ${H}`} role="img" aria-label={t('insights.daily')}>
      <defs>
        <linearGradient id="ins-fill" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" style={{ stopColor: 'var(--lit)', stopOpacity: 0.5 }} />
          <stop offset="100%" style={{ stopColor: 'var(--lit)', stopOpacity: 0.04 }} />
        </linearGradient>
        <filter id="ins-glow" x="-10%" y="-40%" width="120%" height="180%">
          <feGaussianBlur stdDeviation="4" result="blur" />
          <feMerge>
            <feMergeNode in="blur" />
            <feMergeNode in="SourceGraphic" />
          </feMerge>
        </filter>
      </defs>
      <line x1="0" x2={W} y1={bottom} y2={bottom} className="ins-axis" />
      <path d={area} fill="url(#ins-fill)" />
      <path d={line} className="ins-line" pathLength={1} filter="url(#ins-glow)" />
      {last && <circle cx={last[0]} cy={last[1]} r="5" className="ins-now" />}
      {ticks.map((i) => (
        <text key={i} x={i * step} y={H - 4} className="ins-tick" textAnchor={i === 0 ? 'start' : i === days.length - 1 ? 'end' : 'middle'}>
          {i === days.length - 1 ? t('insights.today') : dayLabel(days[i]!)}
        </text>
      ))}
      <text x="0" y={top - 2} className="ins-tick">{max}</text>
    </svg>
  );
}

const Check = () => (
  <svg viewBox="0 0 12 12" aria-hidden="true">
    <path d="M3 6.4 5.1 8.5 9 4" />
  </svg>
);

export function Insights() {
  const [view, setView] = useState<StudyInsights | null>(null);
  const [course] = useCourseScope();

  useEffect(() => {
    let live = true;
    void api
      .insights(35, course)
      .then((v) => live && setView(v))
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [course]);

  const ranked = useMemo(() => (view ? [...view.habits].filter((h) => h.total > 0).sort((a, b) => b.consistency - a.consistency || b.total - a.total) : []), [view]);

  if (!view) return null;
  const any = view.daily.some((n) => n > 0);
  const delta = pct(view.after) - pct(view.before);
  const trend = delta > 0 ? t('insights.trend.up', { n: delta }) : delta < 0 ? t('insights.trend.down', { n: -delta }) : t('insights.trend.flat');

  return (
    <section className="ins" aria-label={t('insights.title')}>
      <header className="ins-head">
        <div>
          <h2>{t('insights.title')}</h2>
          <p className="ins-sub">{t('insights.sub', { n: view.days.length })}</p>
        </div>
        <div className="ins-score">
          <span className="ins-big">{pct(view.consistency)}%</span>
          <span className="ins-big-label">{t('insights.consistency')}</span>
          {any && <span className={`ins-trend ${delta > 0 ? 'up' : delta < 0 ? 'down' : ''}`}>{delta > 0 ? '▲ ' : delta < 0 ? '▼ ' : ''}{trend}</span>}
        </div>
        <CourseScope className="ins-scope" />
        <div className="ins-flames">
          <span className="ins-flame">🔥 {t('insights.streak', { n: view.streak })}</span>
          <span className="ins-star">★ {t('insights.best', { n: view.best })}</span>
        </div>
      </header>

      {!any ? (
        <p className="ins-none">{t('insights.none')}</p>
      ) : (
        <>
          <Curve daily={view.daily} days={view.days} />

          <div className="ins-grid-wrap">
            <div className="ins-grid" style={{ ['--ins-days' as string]: view.days.length }}>
              {view.habits.filter((h) => h.total > 0).map((h, row) => (
                <div key={h.key} className="ins-row">
                  <span className="ins-label">
                    <i style={{ background: HABIT_TINT[h.key] }} />
                    {t(HABIT_LABEL[h.key])}
                  </span>
                  <span className="ins-dots">
                    {h.counts.map((n, i) => {
                      const lit = level(n);
                      return (
                        <span
                          key={view.days[i]}
                          className={`ins-dot l${lit}${i === view.days.length - 1 ? ' today' : ''}${i % 7 === 6 ? ' week-end' : ''}`}
                          style={{ animationDelay: `${(i + row * 3) * 14}ms` }}
                          title={t('insights.dayTip', { day: dayLabel(view.days[i]!), n })}
                        >
                          {lit > 0 && <Check />}
                        </span>
                      );
                    })}
                  </span>
                  <span className="ins-stats">
                    <b>{pct(h.consistency)}%</b>
                    {h.streak > 0 && <span className="ins-mini-flame">🔥{h.streak}</span>}
                  </span>
                </div>
              ))}
            </div>
          </div>
          {view.habits.some((h) => h.total === 0) && (
            <p className="ins-quiet">
              {t('insights.quiet', {
                list: view.habits
                  .filter((h) => h.total === 0)
                  .map((h) => t(HABIT_LABEL[h.key]))
                  .join(', '),
              })}
            </p>
          )}

          {ranked.length > 0 && (
            <div className="ins-rank">
              <h3>{t('insights.ranking')}</h3>
              {ranked.map((h) => (
                <div key={h.key} className="ins-rank-row">
                  <span className="ins-rank-name">{t(HABIT_LABEL[h.key])}</span>
                  <span className="ins-rank-bar">
                    <span style={{ width: `${Math.max(3, pct(h.consistency))}%` }} />
                  </span>
                  <span className="ins-rank-num">{pct(h.consistency)}%</span>
                  <span className="ins-rank-best">★ {h.best}</span>
                </div>
              ))}
            </div>
          )}
        </>
      )}
    </section>
  );
}
