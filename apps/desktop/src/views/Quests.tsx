import { useEffect, useState } from 'react';
import { api, type QuestBoard, type Quest } from '../api.ts';
import { Icon } from '../icons.tsx';
import { t, tp, serverText } from '../i18n.ts';

/**
 * Today's quests and the boss.
 *
 * Each quest is a piece of the real work, issued in the morning from where the student stands, and
 * done when the record shows it — there is nothing to tick. Clicking one goes to where it is done.
 * All of them done opens the chest. The boss is the nearest dated paper: one hit point per week
 * taught and not yet learned.
 */
export function QuestPanel({
  notify, onOpen, onStudy, stamp,
}: {
  notify: (text: string) => void;
  onOpen: (view: string) => void;
  onStudy: (nodeId: string, taskId: string | null, title: string, mode?: 'read' | 'test') => void;
  stamp?: unknown;
}) {
  const [board, setBoard] = useState<QuestBoard | null>(null);

  useEffect(() => {
    let live = true;
    void api.quests().then((b) => {
      if (!live) return;
      setBoard(b);
      if (b.justDone.length > 0) notify(t('quests.done', { list: b.justDone.join(', ') }));
    }).catch(() => undefined);
    return () => {
      live = false;
    };
  }, [notify, stamp]);

  if (!board || board.total === 0) return null;

  const go = (q: Quest) => {
    if (q.done) return;
    if (q.action.view === 'study' && q.action.nodeId) onStudy(q.action.nodeId, null, q.title.replace(/^.*?: /, ''), q.action.mode ?? 'read');
    else onOpen(q.action.view);
  };
  const boss = board.boss;
  const hpPct = boss && boss.maxHp > 0 ? (boss.hp / boss.maxHp) * 100 : 0;

  return (
    <div className="quest-grid">
      <section className="card quests-card">
        <div className="quests-head">
          <div>
            <h3 className="card-title">{t('quests.today_s_quests')}</h3>
            <div className="small muted">{t('quests.done_when_the_work_shows')}</div>
          </div>
          <div className="quests-score">
            <strong>{board.done}<span>/{board.total}</span></strong>
            <span className="small muted">{t('quests.xp_today', { xpToday: board.xpToday })}</span>
          </div>
        </div>
        <div className="quest-list">
          {board.quests.map((q) => (
            <button key={q.id} className={`quest-row${q.done ? ' done' : ''}`} onClick={() => go(q)} disabled={q.done} title={q.detail ? serverText(q.detail) : ''}>
              <span className="quest-tick">{q.done ? <Icon name="check" size={14} /> : null}</span>
              <span className="quest-text">
                <span className="quest-title">{serverText(q.title)}</span>
                {q.detail && <span className="quest-detail">{serverText(q.detail)}</span>}
                {q.target > 1 && (
                  <span className="quest-bar"><i style={{ width: `${Math.min(100, (q.progress / q.target) * 100)}%` }} /></span>
                )}
              </span>
              <span className="quest-xp">{q.target > 1 && !q.done ? `${q.progress}/${q.target} · ` : ''}+{q.xp} XP</span>
            </button>
          ))}
        </div>
        <div className={`chest-row${board.chest.opened ? ' open' : ''}`}>
          <Icon name="chest" size={18} />
          <span>{board.chest.opened ? t('quests.chestOpened', { xp: board.chest.xp }) : t('quests.chestLocked', { xp: board.chest.xp })}</span>
        </div>
      </section>

      <section className="card boss-card">
        {boss ? (
          <>
            <div className="boss-top">
              <span className="boss-badge"><Icon name="sword" size={16} />{' '}{t('quests.boss')}</span>
              <span className="small muted">{t('quests.inDays', { days: tp('quests.days', boss.daysAway) })}</span>
            </div>
            <div className="boss-name">{boss.course} · {boss.title}</div>
            <div className="boss-hp"><i style={{ width: `${hpPct}%` }} /></div>
            <div className="boss-meta">
              <span>{boss.hp === 0 ? t('quests.defeated') : `${boss.hp} / ${boss.maxHp} HP`}</span>
              {boss.minutesPerDay !== null && boss.hp > 0 && <span className="muted">{t('quests.min_a_day_brings_it', { minutesPerDay: boss.minutesPerDay })}</span>}
            </div>
            <p className="small muted" style={{ margin: '10px 0 0' }}>
              {t('quests.one_hit_point_for_every')}
            </p>
          </>
        ) : (
          <>
            <div className="boss-top"><span className="boss-badge"><Icon name="sword" size={16} />{' '}{t('quests.boss')}</span></div>
            <p className="small muted" style={{ margin: '10px 0 0' }}>{t('quests.no_dated_exam_yet_enter')}</p>
          </>
        )}
        <div className="streak-row">
          <Icon name="flame" size={18} />
          <span>{board.streakDays > 0 ? t('quests.streakLine', { days: tp('quests.days', board.streakDays) }) : t('quests.start_a_run_today')}</span>
        </div>
      </section>
    </div>
  );
}
