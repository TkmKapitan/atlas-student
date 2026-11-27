/**
 * What the system said while nobody was looking, and the rules that decide what it says next.
 *
 * Two halves on purpose. The list on the left is a record — an alert worth making is worth still
 * being able to read afterwards, and a notification that only ever existed as a toast is one that
 * vanished the moment the student stepped away from the desk. The settings on the right are the
 * reason the list stays short: quiet hours and a handful of reminder rules are the whole of what
 * can be turned up or down, because everything else here is raised by a condition the machine
 * observed rather than by a preference.
 *
 * The one guarded thing in this file is `action.view`. A notice can carry somewhere to go, and
 * that destination is checked against the screens this application actually has before it is
 * followed. A notice body can arrive from a synced phone or, one day, from a model, and "somewhere
 * to click" is exactly where that would turn into somewhere unintended.
 */

import { useCallback, useEffect, useState } from 'react';
import { api, ApiError, type InboxView, type NoticeRow, type QuietHours, type ReminderRow } from '../api.ts';
import { Card, Empty, Pill } from '../ui.tsx';

/** The screens a notification is allowed to send the student to. */
const DESTINATIONS = new Set([
  'today', 'day', 'focus', 'courses', 'map', 'import',
  'notes', 'study', 'exams', 'progress', 'phone', 'data',
]);

const OFFSETS = [10, 15, 30, 45, 60, 90, 120];

const TONE: Record<string, 'ok' | 'warn' | 'danger' | undefined> = {
  info: undefined,
  warning: 'warn',
  urgent: 'danger',
};

export function Inbox({
  notify,
  refreshCount,
  onOpen,
}: {
  notify: (text: string, danger?: boolean) => void;
  refreshCount: () => void;
  onOpen: (view: string) => void;
}) {
  const [view, setView] = useState<InboxView>({ notices: [], unread: 0 });
  const [reminders, setReminders] = useState<ReminderRow[]>([]);
  const [quiet, setQuiet] = useState<QuietHours>({ fromMinute: 23 * 60, toMinute: 7 * 60 });
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      const [read, rules] = await Promise.all([api.inbox(), api.reminders()]);
      setView(read);
      setReminders(rules.reminders);
      setQuiet(rules.quiet);
      refreshCount();
    } catch (e) {
      notify(e instanceof ApiError ? e.message : 'Could not read the inbox.', true);
    }
  }, [notify, refreshCount]);

  useEffect(() => {
    void load();
  }, [load]);

  const act = async (work: () => Promise<unknown>, done?: string) => {
    setBusy(true);
    try {
      await work();
      if (done) notify(done);
      await load();
    } catch (e) {
      notify(e instanceof ApiError ? e.message : 'That did not work.', true);
    } finally {
      setBusy(false);
    }
  };

  const open = (notice: NoticeRow) => {
    void act(() => api.readNotices([notice.id]));
    const destination = notice.action?.view;
    if (destination && DESTINATIONS.has(destination)) onOpen(destination);
  };

  return (
    <>
      <div className="page-head">
        <div>
          <h1>Inbox</h1>
          <div className="page-sub">
            Everything ATLAS decided was worth saying without being asked. Each line is a condition
            it observed, not a setting somebody chose.
          </div>
        </div>
        <div className="row">
          <button className="btn sm" disabled={busy} onClick={() => void act(() => api.sweepNotices(), 'Checked.')}>
            Check now
          </button>
          <button
            className="btn sm"
            disabled={busy || view.unread === 0}
            onClick={() => void act(() => api.readAllNotices())}
          >
            Mark all read
          </button>
        </div>
      </div>

      <div className="grid cols-2">
        <Card title={view.unread > 0 ? `${view.unread} unread` : 'Nothing unread'}>
          {view.notices.length === 0 ? (
            <Empty>
              Nothing yet. Reviews falling due, an exam close enough to act on, and a background job
              that has given up are what will appear here.
            </Empty>
          ) : (
            <div className="list">
              {view.notices.map((notice) => (
                <div key={notice.id} className={`list-row notice${notice.readAt === null ? ' unread' : ''}`}>
                  <div>
                    <div className="row">
                      <strong>{notice.title}</strong>
                      <Pill tone={TONE[notice.severity]}>{notice.kind.replace(/_/g, ' ')}</Pill>
                      <div className="spacer" />
                      <span className="small muted mono">{when(notice.sentAt ?? notice.createdAt)}</span>
                    </div>
                    {notice.body && <div className="small muted">{notice.body}</div>}
                    <div className="row" style={{ marginTop: 6 }}>
                      {notice.action && DESTINATIONS.has(notice.action.view) && (
                        <button className="btn sm ghost" onClick={() => open(notice)}>
                          Open {notice.action.view}
                        </button>
                      )}
                      {notice.readAt === null && (
                        <button
                          className="btn sm ghost"
                          disabled={busy}
                          onClick={() => void act(() => api.readNotices([notice.id]))}
                        >
                          Mark read
                        </button>
                      )}
                    </div>
                  </div>
                </div>
              ))}
            </div>
          )}
        </Card>

        <div className="grid">
          <Card title="Quiet hours">
            <p className="small muted" style={{ marginTop: 0 }}>
              Nothing is announced inside this window, and nothing is lost either — it waits and
              arrives when the window ends. A wake-up alarm is the exception and always rings:
              silencing the one message that gets you to a nine o&rsquo;clock lecture would defeat
              the point of having one.
            </p>
            <div className="row wrap">
              <label className="field small">
                <span className="muted">From</span>
                <input
                  className="input mono"
                  type="time"
                  value={hhmm(quiet.fromMinute)}
                  onChange={(e) => setQuiet({ ...quiet, fromMinute: minutesOf(e.target.value) })}
                />
              </label>
              <label className="field small">
                <span className="muted">Until</span>
                <input
                  className="input mono"
                  type="time"
                  value={hhmm(quiet.toMinute)}
                  onChange={(e) => setQuiet({ ...quiet, toMinute: minutesOf(e.target.value) })}
                />
              </label>
              <button
                className="btn sm"
                disabled={busy}
                onClick={() => void act(() => api.setQuietHours(quiet), 'Quiet hours saved.')}
              >
                Save
              </button>
            </div>
          </Card>

          <Card title="Remind me before">
            <p className="small muted" style={{ marginTop: 0 }}>
              These go to the phone, which is where a reminder is any use. One is never delivered
              late: once the thing has started, saying so is commentary rather than help.
            </p>

            <AddReminder busy={busy} onAdd={(body) => act(() => api.saveReminder(body), 'Saved.')} />

            {reminders.length === 0 ? (
              <Empty>No rules yet.</Empty>
            ) : (
              <div className="list" style={{ marginTop: 12 }}>
                {reminders.map((rule) => (
                  <div key={rule.id} className="list-row">
                    <span>
                      {rule.offsetMinutes} min before{' '}
                      {rule.entityKind === 'assessment' ? 'every exam' : 'every class'}
                      {rule.entityId !== '*' && <span className="small muted"> (one only)</span>}
                    </span>
                    <div className="spacer" />
                    <button
                      className="btn sm ghost"
                      disabled={busy}
                      onClick={() => void act(() => api.deleteReminder(rule.id), 'Removed.')}
                    >
                      Remove
                    </button>
                  </div>
                ))}
              </div>
            )}
          </Card>
        </div>
      </div>
    </>
  );
}

function AddReminder({
  busy,
  onAdd,
}: {
  busy: boolean;
  onAdd: (body: { entityKind: string; offsetMinutes: number }) => Promise<void>;
}) {
  const [kind, setKind] = useState('class_meeting');
  const [offset, setOffset] = useState(30);

  return (
    <div className="row wrap">
      <label className="field small">
        <span className="muted">Before</span>
        <select className="input" value={kind} onChange={(e) => setKind(e.target.value)}>
          <option value="class_meeting">every class</option>
          <option value="assessment">every exam</option>
        </select>
      </label>
      <label className="field small">
        <span className="muted">By</span>
        <select className="input" value={offset} onChange={(e) => setOffset(Number(e.target.value))}>
          {OFFSETS.map((m) => (
            <option key={m} value={m}>{m} minutes</option>
          ))}
        </select>
      </label>
      <button
        className="btn sm"
        disabled={busy}
        onClick={() => void onAdd({ entityKind: kind, offsetMinutes: offset })}
      >
        Add
      </button>
    </div>
  );
}

const hhmm = (minute: number): string =>
  `${String(Math.floor(minute / 60)).padStart(2, '0')}:${String(minute % 60).padStart(2, '0')}`;

function minutesOf(value: string): number {
  const [h, m] = value.split(':');
  const total = Number(h) * 60 + Number(m);
  return Number.isFinite(total) ? Math.min(1439, Math.max(0, total)) : 0;
}

/** The interface is in English, so the locale is stated rather than taken from the machine. */
function when(iso: string): string {
  const at = new Date(iso);
  const today = new Date().toDateString() === at.toDateString();
  return today
    ? at.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })
    : at.toLocaleDateString('en-GB', { day: '2-digit', month: 'short' });
}
