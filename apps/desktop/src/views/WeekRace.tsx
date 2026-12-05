import { useEffect, useState } from 'react';
import { api, type WeekRace } from '../api.ts';
import { t } from '../i18n.ts';

/**
 * The week against yourself, and the mirror of how it was studied (services/week-race.ts says
 * why each number is what it is).
 *
 * Left: this week's right-from-memory score racing last week's you at this same moment, with the
 * record and the usual week beside it and the last eight weeks as bars — the next target always in
 * sight, which is most of what keeps a game going. Right: minutes of reading against minutes of
 * getting it back out, with the one line that matters about method, and the way to act on it.
 */
export function WeekRacePanel({ onOpen, stamp }: { onOpen: (view: string) => void; stamp?: unknown }) {
  const [race, setRace] = useState<WeekRace | null>(null);

  useEffect(() => {
    let live = true;
    void api.weekRace().then((r) => live && setRace(r)).catch(() => undefined);
    return () => {
      live = false;
    };
  }, [stamp]);

  if (!race) return null;

  const { score, ghost, best, usual, parts, method } = race;
  const top = Math.max(score, ghost, 1);
  const gap = score - ghost;
  const bars = [...race.weeks, score];
  const barTop = Math.max(1, ...bars);
  const measured = method.readMinutes + method.recallMinutes;
  const recallPct = measured > 0 ? Math.round((method.recallMinutes / measured) * 100) : 0;

  return (
    <div className="race-grid">
      <section className="card race-card">
        <div className="race-head">
          <div>
            <h3 className="card-title">{t('race.title')}</h3>
            <div className="small muted">{t('race.sub')}</div>
          </div>
          <strong className="race-score">{score}</strong>
        </div>

        <div className="race-lanes">
          <div className="race-lane">
            <span>{t('race.you')}</span>
            <span className="race-track"><i className="you" style={{ width: `${(score / top) * 100}%` }} /></span>
            <span className="mono">{score}</span>
          </div>
          <div className="race-lane">
            <span>{t('race.ghost')}</span>
            <span className="race-track"><i className="ghost" style={{ width: `${(ghost / top) * 100}%` }} /></span>
            <span className="mono">{ghost}</span>
          </div>
        </div>
        <div className={`race-verdict ${gap > 0 ? 'ahead' : gap < 0 ? 'behind' : ''}`}>
          {gap > 0 ? t('race.ahead', { n: gap }) : gap < 0 ? t('race.behind', { n: -gap }) : t('race.level')}
        </div>

        <div className="race-meta">
          {best === 0 ? (
            <span>{t('race.first')}</span>
          ) : score > best ? (
            <span className="race-record">{t('race.newRecord')}</span>
          ) : (
            <span>{t('race.record', { n: best })} · {t('race.toRecord', { n: best + 1 - score })}</span>
          )}
          {usual !== null && <span className="muted">{t('race.usual', { n: usual })}</span>}
        </div>

        <div className="race-weeks" aria-label={t('race.weeks')} title={t('race.weeks')}>
          {bars.map((n, i) => (
            <i key={i} className={i === bars.length - 1 ? 'now' : ''} style={{ height: `${Math.max(4, (n / barTop) * 100)}%` }} title={String(n)} />
          ))}
        </div>
        <div className="small muted">{t('race.parts', parts)}</div>
        <p className="small muted" style={{ margin: '10px 0 0' }}>{t('race.why')}</p>
      </section>

      <section className="card race-card">
        <h3 className="card-title">{t('mirror.title')}</h3>
        <div className="mirror-bar" aria-hidden={measured === 0}>
          <i className="read" style={{ width: measured > 0 ? `${100 - recallPct}%` : '0%' }} />
          <i className="recall" style={{ width: measured > 0 ? `${recallPct}%` : '0%' }} />
        </div>
        <div className="mirror-legend small">
          <span><b className="dot read" />{t('mirror.read', { n: method.readMinutes })}</span>
          <span><b className="dot recall" />{t('mirror.recall', { n: method.recallMinutes })}</span>
          <span className="muted">{t('mirror.pages', { n: method.pages })}</span>
        </div>
        <p className={`mirror-verdict ${method.verdict}`}>
          {method.verdict === 'early'
            ? t('mirror.early')
            : method.verdict === 'reading'
              ? t('mirror.reading')
              : method.verdict === 'close'
                ? t('mirror.close', { pct: recallPct })
                : t('mirror.good')}
        </p>
        <ul className="mirror-tips small">
          <li>{t('mirror.tip1')}</li>
          <li>{t('mirror.tip2')}</li>
          <li>{t('mirror.tip3')}</li>
          <li>{t('mirror.tip4')}</li>
        </ul>
        <div className="row wrap">
          <button className="btn sm primary" onClick={() => onOpen('practice')}>{t('mirror.practice')}</button>
          <button className="btn sm" onClick={() => onOpen('cards')}>{t('mirror.cards')}</button>
        </div>
        <p className="small muted" style={{ margin: '10px 0 0' }}>{t('mirror.source')}</p>
      </section>
    </div>
  );
}
