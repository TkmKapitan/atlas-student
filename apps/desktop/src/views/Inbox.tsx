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
import { t, serverText } from '../i18n.ts';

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
      // An event's own reminder is set, and shown, on the event itself.
      setReminders(rules.reminders.filter((r) => r.entityKind !== 'calendar_event'));
      setQuiet(rules.quiet);
      refreshCount();
    } catch (e) {
      notify(e instanceof ApiError ? e.message : t('inbox.couldNotReadInbox'), true);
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
      notify(e instanceof ApiError ? e.message : t('inbox.thatDidNotWork'), true);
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
          <h1>{t('inbox.inbox')}</h1>
          <div className="page-sub">
            {t('inbox.everything_atlas_decided_was_worth')}
          </div>
        </div>
        <div className="row">
          <button className="btn sm" disabled={busy} onClick={() => void act(() => api.sweepNotices(), 'Checked.')}>
            {t('inbox.check_now')}
          </button>
          <button
            className="btn sm"
            disabled={busy || view.unread === 0}
            onClick={() => void act(() => api.readAllNotices())}
          >
            {t('inbox.mark_all_read')}
          </button>
        </div>
      </div>

      <div className="grid cols-2">
        <Card title={view.unread > 0 ? `${view.unread} unread` : t('inbox.nothing_unread')}>
          {view.notices.length === 0 ? (
            <Empty>
              {t('inbox.nothing_yet_reviews_falling_due')}
            </Empty>
          ) : (
            <div className="list">
              {view.notices.map((notice) => (
                <div key={notice.id} className={`list-row notice${notice.readAt === null ? ' unread' : ''}`}>
                  <div>
                    <div className="row">
                      <strong>{serverText(notice.title)}</strong>
                      <Pill tone={TONE[notice.severity]}>{notice.kind.replace(/_/g, ' ')}</Pill>
                      <div className="spacer" />
                      <span className="small muted mono">{when(notice.sentAt ?? notice.createdAt)}</span>
                    </div>
                    {notice.body && <div className="small muted">{serverText(notice.body)}</div>}
                    <div className="row" style={{ marginTop: 6 }}>
                      {notice.action && DESTINATIONS.has(notice.action.view) && (
                        <button className="btn sm ghost" onClick={() => open(notice)}>
                          {t('inbox.open', { view: notice.action.view })}
                        </button>
                      )}
                      {notice.readAt === null && (
                        <button
                          className="btn sm ghost"
                          disabled={busy}
                          onClick={() => void act(() => api.readNotices([notice.id]))}
                        >
                          {t('inbox.mark_read')}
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
          <Card title={t('inbox.quiet_hours')}>
            <p className="small muted" style={{ marginTop: 0 }}>
              {t('inbox.nothing_is_announced_inside_this')}
            </p>
            <div className="row wrap">
              <label className="field small">
                <span className="muted">{t('inbox.from')}</span>
                <input
                  className="input mono"
                  type="time"
                  value={hhmm(quiet.fromMinute)}
                  onChange={(e) => setQuiet({ ...quiet, fromMinute: minutesOf(e.target.value) })}
                />
              </label>
              <label className="field small">
                <span className="muted">{t('inbox.until')}</span>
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
                onClick={() => void act(() => api.setQuietHours(quiet), t('inbox.quietSaved'))}
              >
                {t('inbox.save')}
              </button>
            </div>
          </Card>

          <Card title={t('inbox.remind_me_before')}>
            <p className="small muted" style={{ marginTop: 0 }}>
              {t('inbox.these_go_to_the_phone')}
            </p>

            <AddReminder busy={busy} onAdd={(body) => act(() => api.saveReminder(body), 'Saved.')} />

            {reminders.length === 0 ? (
              <Empty>{t('inbox.no_rules_yet')}</Empty>
            ) : (
              <div className="list" style={{ marginTop: 12 }}>
                {reminders.map((rule) => (
                  <div key={rule.id} className="list-row">
                    <span>
                      {t('inbox.reminderLine', { n: rule.offsetMinutes, entity: rule.entityKind === 'assessment' ? t('inbox.every_exam_2') : t('inbox.every_class_2') })}
                      {rule.entityId !== '*' && <span className="small muted">{' '}{t('inbox.one_only')}</span>}
                    </span>
                    <div className="spacer" />
                    <button
                      className="btn sm ghost"
                      disabled={busy}
                      onClick={() => void act(() => api.deleteReminder(rule.id), 'Removed.')}
                    >
                      {t('inbox.remove')}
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
        <span className="muted">{t('inbox.before')}</span>
        <select className="input" value={kind} onChange={(e) => setKind(e.target.value)}>
          <option value="class_meeting">{t('inbox.every_class')}</option>
          <option value="assessment">{t('inbox.every_exam')}</option>
        </select>
      </label>
      <label className="field small">
        <span className="muted">{t('inbox.by')}</span>
        <select className="input" value={offset} onChange={(e) => setOffset(Number(e.target.value))}>
          {OFFSETS.map((m) => (
            <option key={m} value={m}>{t('inbox.minutes', { m: m })}</option>
          ))}
        </select>
      </label>
      <button
        className="btn sm"
        disabled={busy}
        onClick={() => void onAdd({ entityKind: kind, offsetMinutes: offset })}
      >
        {t('inbox.add')}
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
