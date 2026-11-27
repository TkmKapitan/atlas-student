import { useEffect, useState } from 'react';
import { api, type QuestBoard, type Quest } from '../api.ts';
import { Icon } from '../icons.tsx';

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
      if (b.justDone.length > 0) notify(`Quest done: ${b.justDone.join(', ')} — XP added.`);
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
            <h3 className="card-title">Today’s quests</h3>
            <div className="small muted">Done when the work shows up — nothing to tick.</div>
          </div>
          <div className="quests-score">
            <strong>{board.done}<span>/{board.total}</span></strong>
            <span className="small muted">+{board.xpToday} XP today</span>
          </div>
        </div>
        <div className="quest-list">
          {board.quests.map((q) => (
            <button key={q.id} className={`quest-row${q.done ? ' done' : ''}`} onClick={() => go(q)} disabled={q.done} title={q.detail ?? ''}>
              <span className="quest-tick">{q.done ? <Icon name="check" size={14} /> : null}</span>
              <span className="quest-text">
                <span className="quest-title">{q.title}</span>
                {q.detail && <span className="quest-detail">{q.detail}</span>}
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
          <span>{board.chest.opened ? `Chest opened — +${board.chest.xp} XP` : `Finish every quest to open the chest · +${board.chest.xp} XP`}</span>
        </div>
      </section>

      <section className="card boss-card">
        {boss ? (
          <>
            <div className="boss-top">
              <span className="boss-badge"><Icon name="sword" size={16} /> Boss</span>
              <span className="small muted">in {boss.daysAway} day{boss.daysAway === 1 ? '' : 's'}</span>
            </div>
            <div className="boss-name">{boss.course} · {boss.title}</div>
            <div className="boss-hp"><i style={{ width: `${hpPct}%` }} /></div>
            <div className="boss-meta">
              <span>{boss.hp === 0 ? 'Defeated' : `${boss.hp} / ${boss.maxHp} HP`}</span>
              {boss.minutesPerDay !== null && boss.hp > 0 && <span className="muted">{boss.minutesPerDay} min a day brings it down</span>}
            </div>
            <p className="small muted" style={{ margin: '10px 0 0' }}>
              One hit point for every week taught and not learned yet. A week falls when every topic in it passes its check.
            </p>
          </>
        ) : (
          <>
            <div className="boss-top"><span className="boss-badge"><Icon name="sword" size={16} /> Boss</span></div>
            <p className="small muted" style={{ margin: '10px 0 0' }}>No dated exam yet. Enter the dates under Exams and the nearest one becomes the boss.</p>
          </>
        )}
        <div className="streak-row">
          <Icon name="flame" size={18} />
          <span>{board.streakDays > 0 ? `${board.streakDays} day${board.streakDays === 1 ? '' : 's'} in a row` : 'Start a run today'}</span>
        </div>
      </section>
    </div>
  );
}
