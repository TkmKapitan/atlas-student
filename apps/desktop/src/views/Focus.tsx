import { useCallback, useEffect, useState } from 'react';
import {
  api,
  ApiError,
  type FocusSession,
  type FocusReport,
  type PaceCalibration,
  type Mission,
} from '../api.ts';
import { Card, Bar, Pill, Empty } from '../ui.tsx';
import { t as say, tp, serverText, serverSentences, type Key } from '../i18n.ts';
import { play } from '../sound.ts';
import { readGuardMode, readGuardBlock, saveGuard, type GuardMode } from './TimeGuard.tsx';

/**
 * Focus mode (§35, §45).
 *
 * Three things this screen deliberately does not have.
 *
 * **No countdown unless asked for.** A session ends when the work does. A clock made the goal is
 * what §35 exists to stop — the number that grows is the outcomes. What watches the time is the
 * guard (TimeGuard.tsx): by default one quiet line that speaks up only when a block has gone on
 * without a break or the work has run a quarter past its plan. A student who works better against
 * a visible clock can have one (Pomodoro blocks and the session's box, against Parkinson's law);
 * the choice says, where it is made, that the clock only keeps the time in hand and that success
 * is never counted in minutes, only in what was done.
 *
 * **No claim to block anything.** A web page cannot stop anyone opening another tab, and saying
 * otherwise would be the first lie the system told. What it does instead is ask what you meant
 * to stay off, and record every break with your reason — which turns out to be the more useful
 * artefact, because nine breaks that all say "phone" and nine that all say "stuck" call for
 * completely different responses.
 *
 * **No interruptions.** Anything worth announcing that happens mid-session is held by the server
 * and replayed in the debrief. Held, not dropped: protecting the session never costs you the
 * information.
 */
export function Focus({
  notify,
  refresh,
  onFocusChange,
  onStudy,
}: {
  notify: (text: string, danger?: boolean) => void;
  refresh: () => Promise<void>;
  onFocusChange: (active: boolean) => void;
  onStudy: (nodeId: string, taskId: string | null, title: string) => void;
}) {
  const [session, setSession] = useState<FocusSession | null>(null);
  const [pace, setPace] = useState<PaceCalibration | null>(null);
  const [mission, setMission] = useState<Mission | null>(null);
  const [report, setReport] = useState<FocusReport | null>(null);
  const [picked, setPicked] = useState<string[]>([]);
  const [blocked, setBlocked] = useState(() => say('focus.default_blocked'));
  const [busy, setBusy] = useState(false);

  const fail = useCallback(
    (e: unknown) => notify(e instanceof ApiError ? e.message : String(e), true),
    [notify],
  );

  const load = useCallback(async () => {
    try {
      const [f, m] = await Promise.all([api.focus(), api.mission()]);
      setSession(f.session);
      setPace(f.pace);
      setMission(m);
      onFocusChange(f.session !== null);
    } catch (e) {
      fail(e);
    }
  }, [fail, onFocusChange]);

  useEffect(() => {
    void load();
  }, [load]);

  const act = async (fn: () => Promise<unknown>) => {
    setBusy(true);
    try {
      await fn();
      await load();
      await refresh();
    } catch (e) {
      fail(e);
    } finally {
      setBusy(false);
    }
  };

  const start = () =>
    void act(async () => {
      await api.startFocus(
        picked,
        blocked
          .split(',')
          .map((s) => s.trim())
          .filter((s) => s.length > 0),
      );
      setReport(null);
    });

  const end = () =>
    void act(async () => {
      setReport(await api.endFocus(null));
      play('done');
      setPicked([]);
    });

  if (session) {
    return <Running session={session} busy={busy} act={act} onEnd={end} onStudy={onStudy} />;
  }

  const available = (mission?.tasks ?? []).filter((t) => t.state !== 'done' && t.taskId);

  return (
    <>
      <div className="page-head">
        <div>
          <h1>{say('focus.focus')}</h1>
          <div className="page-sub">
            {say('focus.pick_what_this_session_is')}
          </div>
        </div>
      </div>

      {report && <Debrief report={report} />}

      <Card title={say('focus.what_is_this_session_for')}>
        {available.length === 0 ? (
          <Empty>{say('focus.nothing_outstanding_in_today_s')}</Empty>
        ) : (
          <div className="list">
            {available.map((task) => {
              const on = picked.includes(task.taskId!);
              return (
                <button
                  key={task.id}
                  className={`choice${on ? ' on' : ''}`}
                  onClick={() =>
                    setPicked((p) =>
                      on ? p.filter((id) => id !== task.taskId) : [...p, task.taskId!],
                    )
                  }
                >
                  <div className="row">
                    <div style={{ minWidth: 0, textAlign: 'left' }}>
                      <div>{serverText(task.title)}</div>
                      <div className="small" style={{ color: 'var(--dim)' }}>{serverText(task.definitionOfDone)}</div>
                    </div>
                    <div className="spacer" />
                    <span className="mono small">{say('focus.min', { estMinutes: Math.round(task.estMinutes) })}</span>
                  </div>
                </button>
              );
            })}
          </div>
        )}
      </Card>

      <TimerChoice />

      <Card title={say('focus.what_are_you_staying_off')}>
        <p className="small muted" style={{ marginTop: 0 }}>
          {say('focus.atlas_cannot_block_any_of')}
        </p>
        <label className="field">
          {say('focus.comma_separated')}
          <input value={blocked} onChange={(e) => setBlocked(e.target.value)} />
        </label>
        <button
          className="btn primary"
          style={{ marginTop: 12 }}
          disabled={busy || picked.length === 0}
          onClick={start}
        >
          {say('focus.startOn', { things: tp('focus.things', picked.length) })}
        </button>
      </Card>

      {pace && <Pace pace={pace} />}
    </>
  );
}

// --- the clock, if wanted ----------------------------------------------------

const BLOCK_CHOICES: readonly { n: number; label: Key }[] = [
  { n: 25, label: 'timer.block25' },
  { n: 50, label: 'timer.block50' },
  { n: 0, label: 'timer.blockNone' },
];

/**
 * Quiet guard or visible timer, and the block length. Kept where the strip keeps them, so the
 * choice made here is the one the strip shows during the session (and can be changed there).
 */
function TimerChoice() {
  const [mode, setMode] = useState<GuardMode>(readGuardMode);
  const [block, setBlock] = useState(readGuardBlock);
  const pick = (m: GuardMode, b: number) => {
    setMode(m);
    setBlock(b);
    saveGuard(m, b);
  };
  return (
    <Card title={say('timer.title')}>
      <p className="small" style={{ marginTop: 0 }}><strong>{say('timer.principle')}</strong></p>
      <p className="small muted">{say('timer.parkinson')}</p>
      <div className="row wrap" style={{ marginBottom: 10 }}>
        <button className={`btn sm${mode === 'quiet' ? ' primary' : ''}`} aria-pressed={mode === 'quiet'} onClick={() => pick('quiet', block)}>
          {say('timer.quiet')}
        </button>
        <button className={`btn sm${mode === 'timer' ? ' primary' : ''}`} aria-pressed={mode === 'timer'} onClick={() => pick('timer', block)}>
          {say('timer.visible')}
        </button>
      </div>
      <div className="row wrap">
        {BLOCK_CHOICES.map((c) => (
          <button key={c.n} className={`btn sm${block === c.n ? ' primary' : ' ghost'}`} aria-pressed={block === c.n} onClick={() => pick(mode, c.n)}>
            {say(c.label)}
          </button>
        ))}
      </div>
      <p className="small muted" style={{ marginBottom: 0 }}>
        {mode === 'timer' ? say('timer.visibleWhat') : say('timer.quietWhat')}
      </p>
    </Card>
  );
}

// --- a session in progress ---------------------------------------------------

const OVERRIDES: { kind: string; labelKey?: Key }[] = [
  { kind: 'distraction' },
  { kind: 'stuck', labelKey: 'focus.stuck' },
  { kind: 'interrupted', labelKey: 'focus.interrupted' },
  { kind: 'break', labelKey: 'focus.break' },
];

function Running({
  session,
  busy,
  act,
  onEnd,
  onStudy,
}: {
  session: FocusSession;
  busy: boolean;
  act: (fn: () => Promise<unknown>) => Promise<void>;
  onEnd: () => void;
  onStudy: (nodeId: string, taskId: string | null, title: string) => void;
}) {
  const [reason, setReason] = useState('');

  return (
    <>
      <div className="page-head">
        <div>
          <h1>{say('focus.focusing')}</h1>
          <div className="page-sub">{serverText(session.note)}</div>
        </div>
        <button className="btn" disabled={busy} onClick={onEnd}>
          {say('focus.end_session')}
        </button>
      </div>

      <Card title={say('focus.what_this_session_is_for')}>
        <div style={{ marginBottom: 12 }}>
          <Bar
            value={session.committed === 0 ? 0 : session.completed / session.committed}
            tone={session.completed === session.committed ? 'ok' : undefined}
          />
        </div>
        <div className="list">
          {session.tasks.map((t) => (
            <div key={t.id} className={`list-row${t.done ? ' done' : ''}`}>
              <span className="check" data-done={t.done}>{t.done ? '✓' : ''}</span>
              <div style={{ minWidth: 0 }}>
                <div>{serverText(t.title)}</div>
                <div className="small" style={{ color: 'var(--dim)' }}>{serverText(t.definitionOfDone)}</div>
              </div>
              <div className="spacer" />
              {t.done ? (
                <Pill tone="ok">{say('focus.done')}</Pill>
              ) : (
                t.nodeId && (
                  <button className="btn sm" onClick={() => onStudy(t.nodeId!, t.id, t.title)}>
                    {say('focus.study')}
                  </button>
                )
              )}
            </div>
          ))}
        </div>
        <p className="small muted" style={{ marginBottom: 0 }}>
          {say('focus.press_study_on_any_of')}
        </p>
        <p className="small" style={{ marginBottom: 0 }}>{say('paper.howto')}</p>
      </Card>

      <Card title={say('focus.broke_focus')}>
        <p className="small muted" style={{ marginTop: 0 }}>
          {say('focus.saying_so_costs_nothing_and')}
        </p>
        <label className="field" style={{ marginBottom: 10 }}>
          {say('focus.what_happened_optional')}
          <input value={reason} onChange={(e) => setReason(e.target.value)} placeholder={say('focus.phone')} />
        </label>
        <div className="row wrap">
          {OVERRIDES.map((o) => (
            <button
              key={o.kind}
              className="btn sm"
              disabled={busy}
              onClick={() =>
                void act(async () => {
                  await api.focusOverride(o.kind, reason.trim() === '' ? null : reason.trim());
                  setReason('');
                })
              }
            >
              {o.kind === 'distraction' ? say('focus.somethingPulledMeAway') : o.labelKey ? say(o.labelKey) : ''}
            </button>
          ))}
        </div>
      </Card>

      <div className="grid cols-3">
        <div className="card">
          <div className="stat">{session.completed}/{session.committed}</div>
          <div className="stat-sub">{say('focus.outcomes_done')}</div>
        </div>
        <div className="card">
          <div className="stat">{session.overrides}</div>
          <div className="stat-sub">{say('focus.breaks_recorded')}</div>
        </div>
        <div className="card">
          <div className="stat">{session.heldCount}</div>
          <div className="stat-sub">{say('focus.things_held_until_you_finish')}</div>
        </div>
      </div>

      {session.blocked.length > 0 && (
        <Card title={say('focus.staying_off')}>
          <div className="row wrap">
            {session.blocked.map((b) => (
              <Pill key={b}>{b}</Pill>
            ))}
          </div>
        </Card>
      )}

      {/* Small, and last. The number that matters is above. */}
      <p className="small" style={{ color: 'var(--dim)' }}>
        {say('focus.minutes_so_far_which_is', { elapsedMinutes: Math.round(session.elapsedMinutes) })}</p>
    </>
  );
}

// --- afterwards --------------------------------------------------------------

function Debrief({ report }: { report: FocusReport }) {
  const s = report.summary;
  return (
    <Card title={say('focus.last_session')}>
      <p style={{ marginTop: 0 }}>{serverText(report.note)}</p>
      <div className="grid cols-4" style={{ marginBottom: 12 }}>
        <div className="card">
          <div className="stat">{s.completed}/{s.committed}</div>
          <div className="stat-sub">{say('focus.outcomes_done')}</div>
        </div>
        <div className="card">
          <div className="stat">{s.overrides}</div>
          <div className="stat-sub">{say('focus.breaks')}</div>
        </div>
        <div className="card">
          <div className="stat">{Math.round(s.measuredMinutes)}</div>
          <div className="stat-sub">{say('focus.min_measured')}</div>
        </div>
        <div className="card">
          <div className="stat">{Math.round(s.estimatedMinutes)}</div>
          <div className="stat-sub">{say('focus.min_planned')}</div>
        </div>
      </div>
      <p className="small muted">{serverSentences(s.rationale.summary)}</p>
      <p className="small muted">{say('timer.debrief', { done: s.completed, of: s.committed })}</p>

      {report.held.length > 0 && (
        <>
          <p className="small muted" style={{ marginBottom: 6 }}>
            {say('focus.held_back_while_you_were')}
          </p>
          <div className="list">
            {report.held.map((h, i) => (
              <div key={`${h.at}-${i}`} className="list-row">
                <Pill tone={h.kind === 'level' ? 'ok' : undefined}>{h.kind}</Pill>
                <span>{h.text}</span>
              </div>
            ))}
          </div>
        </>
      )}
    </Card>
  );
}

function Pace({ pace }: { pace: PaceCalibration }) {
  return (
    <Card title={say('focus.how_long_things_actually_take')}>
      <div className="row wrap" style={{ gap: 24, marginBottom: 10 }}>
        <div>
          <div className="stat" style={{ fontSize: 22 }}>{pace.observed}×</div>
          <div className="stat-sub">{say('focus.measured_against_planned')}</div>
        </div>
        <div>
          <div className="stat" style={{ fontSize: 22 }}>{pace.samples}</div>
          <div className="stat-sub">{say('focus.tasks_measured')}</div>
        </div>
        <div>
          <Pill tone={pace.measured ? 'ok' : undefined}>
            {pace.measured ? say('focus.applied_to_your_plans') : say('focus.not_enough_evidence_yet')}
          </Pill>
        </div>
      </div>
      <p className="small muted" style={{ marginBottom: 0 }}>{serverSentences(pace.rationale.summary)}</p>
    </Card>
  );
}
