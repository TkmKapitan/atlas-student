import { useCallback, useEffect, useState } from 'react';
import {
  api,
  ApiError,
  type AchievementView,
  type Achievement,
  type MethodReport,
  type Dashboard,
} from '../api.ts';
import { Card, Bar, Pill, Empty, pct } from '../ui.tsx';
import { t, tp, serverText } from '../i18n.ts';
import { Insights } from './Insights.tsx';

/**
 * Progress: the gamification surface, kept honest.
 *
 * Everything on this page is a consequence of academic work rather than of time spent, and the
 * page says so. The one thing it does that most such screens avoid is show what has been
 * **lost** — a maintainable achievement describes a state, and when that state stops being true
 * the honest thing is to say so and keep the record of when it was.
 */
export function Progress({ notify }: { notify: (text: string, danger?: boolean) => void }) {
  const [achievements, setAchievements] = useState<AchievementView | null>(null);
  const [methods, setMethods] = useState<MethodReport | null>(null);
  const [dashboard, setDashboard] = useState<Dashboard | null>(null);

  const fail = useCallback(
    (e: unknown) => notify(e instanceof ApiError ? e.message : String(e), true),
    [notify],
  );

  useEffect(() => {
    void (async () => {
      try {
        const [a, m, d] = await Promise.all([api.achievements(), api.methodReport(), api.dashboard()]);
        setAchievements(a);
        setMethods(m);
        setDashboard(d);
        if (a.xpAwarded > 0) notify(t('progress.xpFromAch', { n: a.xpAwarded }));
      } catch (e) {
        fail(e);
      }
    })();
  }, [fail, notify]);

  const level = dashboard?.level;
  const span = level ? level.xpIntoLevel + level.xpToNext : 0;

  return (
    <>
      <div className="page-head">
        <div>
          <h1>{t('progress.progress')}</h1>
          <div className="page-sub">
            {t('progress.all_of_this_follows_from')}
          </div>
        </div>
      </div>

      <Insights />

      {level && (
        <Card title={t('progress.level')}>
          <div className="row wrap" style={{ gap: 20, marginBottom: 10 }}>
            <div>
              <div className="stat">{level.level}</div>
              <div className="stat-sub">{serverText(level.title)}</div>
            </div>
            <div>
              <div className="stat" style={{ fontSize: 22 }}>{level.xpTotal}</div>
              <div className="stat-sub">{t('progress.xp_earned')}</div>
            </div>
            <div>
              <div className="stat" style={{ fontSize: 22 }}>{level.xpToNext}</div>
              <div className="stat-sub">{t('progress.to_the_next_level')}</div>
            </div>
          </div>
          <Bar value={span === 0 ? 0 : level.xpIntoLevel / span} />
          <p className="small muted" style={{ marginBottom: 0 }}>
            {t('progress.xp_scales_with_how_much')}
          </p>
        </Card>
      )}

      {achievements && (
        <>
          <Card title={t('progress.earned')}>
            <p className="small muted" style={{ marginTop: 0 }}>{serverText(achievements.note)}</p>
            {achievements.earned.length === 0 ? (
              <Empty>{t('progress.nothing_yet')}</Empty>
            ) : (
              <div className="grid cols-2">
                {achievements.earned.map((a) => (
                  <Badge key={a.key} achievement={a} />
                ))}
              </div>
            )}
          </Card>

          {achievements.lost.length > 0 && (
            <Card title={t('progress.no_longer_true')}>
              <p className="small muted" style={{ marginTop: 0 }}>
                {t('progress.these_describe_a_state_rather')}
              </p>
              <div className="grid cols-2">
                {achievements.lost.map((a) => (
                  <Badge key={a.key} achievement={a} />
                ))}
              </div>
            </Card>
          )}

          <Card title={t('progress.in_reach')}>
            {achievements.inProgress.length === 0 ? (
              <Empty>{t('progress.everything_available_has_been_earned')}</Empty>
            ) : (
              <div className="grid cols-2">
                {achievements.inProgress.map((a) => (
                  <Badge key={a.key} achievement={a} />
                ))}
              </div>
            )}
          </Card>
        </>
      )}

      {methods && (
        <Card title={t('progress.what_works_for_you')}>
          <p className="small muted" style={{ marginTop: 0 }}>{serverText(methods.note)}</p>
          {methods.rows.length === 0 ? (
            <Empty>{t('progress.no_trials_yet_start_one')}</Empty>
          ) : (
            <div className="list">
              {methods.rows.map((row) => (
                <div key={`${row.method}-${row.context}`} className="list-row">
                  <div style={{ minWidth: 0 }}>
                    <div>{serverText(row.name)}</div>
                    <div className="small" style={{ color: 'var(--dim)' }}>
                      {row.context.replace(':', ' · ')} · {tp('progress.trials', row.trials)}
                    </div>
                  </div>
                  <div className="spacer" />
                  <span className="mono small">
                    {pct(row.expected)}{' '}
                    <span style={{ color: 'var(--dim)' }}>
                      ({pct(row.interval[0])}–{pct(row.interval[1])})
                    </span>
                  </span>
                  <Pill tone={row.measured ? 'ok' : undefined}>
                    {row.measured ? 'measured' : t('progress.still_exploring')}
                  </Pill>
                </div>
              ))}
            </div>
          )}
        </Card>
      )}
    </>
  );
}

function Badge({ achievement }: { achievement: Achievement }) {
  const tone = achievement.state === 'earned' ? 'ok' : achievement.state === 'lost' ? 'warn' : undefined;

  return (
    <div className={`badge ${achievement.state}`}>
      <div className="row" style={{ marginBottom: 6 }}>
        <strong>{serverText(achievement.name)}</strong>
        <div className="spacer" />
        <Pill tone={tone}>{t('progress.xp', { xp: achievement.xp })}</Pill>
      </div>
      <p className="small muted" style={{ margin: '0 0 8px' }}>{serverText(achievement.description)}</p>

      {achievement.state !== 'earned' && (
        <Bar value={achievement.progress} tone={achievement.state === 'lost' ? 'warn' : undefined} />
      )}

      <div className="row small" style={{ color: 'var(--dim)', marginTop: 6 }}>
        <span className="mono">
          {achievement.value} / {achievement.target}
        </span>
        <div className="spacer" />
        {/* The high-water mark is shown whenever it is ahead of now: a broken 47-day streak
            still records 47, and hiding that would erase something that was true. */}
        {achievement.bestValue > achievement.value && (
          <span className="mono">{t('progress.best', { bestValue: achievement.bestValue })}</span>
        )}
        {achievement.timesEarned > 1 && <span>{t('progress.earned_2', { timesEarned: achievement.timesEarned })}</span>}
      </div>
    </div>
  );
}
