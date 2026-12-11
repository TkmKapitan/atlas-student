import { useState } from 'react';
import { PathsScreen } from './PathsScreen.tsx';
import { BitesScreen } from './BitesScreen.tsx';
import { GymScreen } from './GymScreens.tsx';
import { t as say } from '../../desktop/src/i18n.ts';
import { CourseScope } from './scope.tsx';

/**
 * Play on the phone: Paths (learn a topic), Bites (quick recall) and the Gym (reflexes), one screen
 * with three tabs — the same three the desk keeps together. Paths and Bites work offline.
 */

export type PlayTab = 'paths' | 'bites' | 'gym';

let wanted: PlayTab = 'paths';

export function PlayScreen({ paired, initial }: { paired: boolean; initial?: PlayTab }) {
  const [tab, setTab] = useState<PlayTab>(() => initial ?? wanted);
  const pick = (t: PlayTab) => {
    wanted = t;
    setTab(t);
  };
  return (
    <>
      <div className="play-tabs-m">
        {(['paths', 'bites', 'gym'] as const).map((t) => (
          <button key={t} className={tab === t ? 'on' : ''} onClick={() => pick(t)}>
            {t === 'paths' ? say('m_play.paths') : t === 'bites' ? say('m_play.bites') : say('m_play.gym')}
          </button>
        ))}
      </div>
      <CourseScope />
      {tab === 'paths' && <PathsScreen />}
      {tab === 'bites' && <BitesScreen />}
      {tab === 'gym' && (paired ? <GymScreen /> : <p className="muted">{say('m_play.pair_with_the_desk_first')}</p>)}
    </>
  );
}
