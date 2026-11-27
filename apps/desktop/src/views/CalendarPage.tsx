import { useEffect, useState } from 'react';
import { api, type CampusLocation } from '../api.ts';
import { Calendar } from './Calendar.tsx';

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
    if (!opened) notify('The calendar window could not be opened.', true);
  };

  return (
    <>
      <div className="page-head">
        <div>
          <h1>Calendar</h1>
          <div className="page-sub">
            Every class with when it starts and ends, your exams, and your own events. Click an empty
            slot to add an event; only your own events can be changed or removed.
          </div>
        </div>
        {!standalone && (
          <button className="btn sm" onClick={popOut}>
            Open in its own window
          </button>
        )}
      </div>
      <Calendar notify={notify} locations={locations} onChanged={() => undefined} />
    </>
  );
}
