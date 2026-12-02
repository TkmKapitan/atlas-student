import { useEffect, useState } from 'react';
import { api, type CampusLocation } from '../api.ts';
import { Calendar } from './Calendar.tsx';
import { t } from '../i18n.ts';

/**
 * The calendar on its own: the week with every class's start and end, the exams, and the
 * student's own events — in the sidebar, or in a window of its own beside the rest of ATLAS.
 *
 * The same calendar as on Day, so it cannot disagree with it: click empty space to add an event,
 * and only events you made can be moved or removed. A class belongs to the timetable, an exam to
 * its course.
 */
export function CalendarPage({
  notify,
  standalone = false,
}: {
  notify: (text: string, danger?: boolean) => void;
  standalone?: boolean;
}) {
  const [locations, setLocations] = useState<CampusLocation[]>([]);

  useEffect(() => {
    void api.locations().then(setLocations).catch(() => undefined);
  }, []);

  const popOut = () => {
    const opened = window.open(`${window.location.origin}/#calendar`, 'atlas-calendar', 'popup,width=1200,height=860');
    if (!opened) notify(t('calpage.the_calendar_window_could_not'), true);
  };

  return (
    <>
      <div className="page-head">
        <div>
          <h1>{t('calpage.calendar')}</h1>
          <div className="page-sub">
            {t('calpage.every_class_with_when_it')}
          </div>
        </div>
        {!standalone && (
          <button className="btn sm" onClick={popOut}>
            {t('calpage.open_in_its_own_window')}
          </button>
        )}
      </div>
      <Calendar notify={notify} locations={locations} onChanged={() => void api.locations().then(setLocations).catch(() => undefined)} />
    </>
  );
}
