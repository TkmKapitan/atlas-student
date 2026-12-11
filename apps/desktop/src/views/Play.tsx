import { useEffect, useState } from 'react';
import { api, type QuestBoard } from '../api.ts';
import { Paths } from './Paths.tsx';
import { Bites } from './Bites.tsx';
import { GymPage } from './GymPage.tsx';
import { Games } from './Games.tsx';
import { t, t as say, serverText, type Key } from '../i18n.ts';
import { CourseScope } from '../scope.tsx';

/**
 * Play: the three quick, game-like ways to learn in one place, under one day's score.
 *
 * - **Paths** teach: a lesson per topic, asking before telling.
 * - **Bites** keep: twelve quick recalls from your own cards and notes.
 * - **Gym** sharpens: reflexes, reading at speed, a problem you are stuck on.
 * - **Games** play: the student's own cards as matching, a true-or-false blitz and terms in context —
 *   for every course, because they are built from what the student already has.
 *
 * They used to be three screens with three tallies. Here they share the day's quests — finish a
 * lesson, a run of bites, a drill — and the chest at the end of them.
 */

export type PlayTab = 'paths' | 'bites' | 'games' | 'gym';

const TABS: readonly { id: PlayTab; label: Key; what: Key }[] = [
  { id: 'paths', label: 'm_play.paths', what: 'play.what.paths' },
  { id: 'bites', label: 'm_play.bites', what: 'play.what.bites' },
  { id: 'games', label: 'play.games', what: 'play.what.games' },
  { id: 'gym', label: 'm_play.gym', what: 'play.what.gym' },
];

const PLAY_QUESTS = new Set(['lesson', 'bites', 'gym']);


export function Play({
  tab,
  onTab,
  notify,
  onStudy,
}: {
  tab: PlayTab;
  onTab: (tab: PlayTab) => void;
  notify: (text: string, danger?: boolean) => void;
  onStudy: (nodeId: string, taskId: string | null, title: string) => void;
}) {
  const [board, setBoard] = useState<QuestBoard | null>(null);

  useEffect(() => {
    let live = true;
    const read = () => void api.quests().then((b) => live && setBoard(b)).catch(() => undefined);
    read();
    const t = window.setInterval(read, 20_000);
    return () => {
      live = false;
      window.clearInterval(t);
    };
  }, [tab]);

  const mine = (board?.quests ?? []).filter((q) => PLAY_QUESTS.has(q.kind));

  return (
    <div className="play">
      <div className="play-head">
        <div className="play-tabs" role="tablist">
          {TABS.map((t) => (
            <button key={t.id} role="tab" aria-selected={tab === t.id} className={`play-tab${tab === t.id ? ' on' : ''}`} onClick={() => onTab(t.id)}>
              <strong>{say(t.label)}</strong>
              <span>{say(t.what)}</span>
            </button>
          ))}
        </div>
        {board && (
          <div className="play-quests">
            {mine.map((q) => (
              <span key={q.id} className={`play-quest${q.done ? ' done' : ''}`} title={q.detail ? serverText(q.detail) : ''}>
                {q.done ? '✓' : `${q.progress}/${q.target}`} {serverText(q.title)}
              </span>
            ))}
            <span className="play-quest chest" title={t('play.every_quest_of_the_day')}>
              {board.chest.opened ? t('play.opened') : `🎁 ${board.done}/${board.total}`}
            </span>
            {board.streakDays > 1 && <span className="play-quest">{t('play.days', { streakDays: board.streakDays })}</span>}
          </div>
        )}
        <CourseScope className="play-scope" />
      </div>

      {tab === 'paths' && <Paths notify={notify} />}
      {tab === 'bites' && <Bites notify={notify} />}
      {tab === 'games' && <Games notify={notify} />}
      {tab === 'gym' && <GymPage notify={notify} onStudy={onStudy} />}
    </div>
  );
}
