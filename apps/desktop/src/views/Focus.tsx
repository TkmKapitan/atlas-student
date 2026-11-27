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

/**
 * Focus mode (§35, §45).
 *
 * Three things this screen deliberately does not have.
 *
 * **No countdown.** Not a Pomodoro, not an elapsed clock in large type. A session ends when the
 * work does. Putting a clock at the top would make the clock the goal, and §35 exists to stop
 * exactly that — the number that grows is the outcomes. What watches the time is the guard
 * (TimeGuard.tsx): one quiet line that speaks up only when a block has gone on without a break or
 * the work has run a quarter past its plan.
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
  const [blocked, setBlocked] = useState('phone, messages');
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
          <h1>Focus</h1>
          <div className="page-sub">
            Pick what this session is for. It ends when those are done — there is no timer here
            on purpose.
          </div>
        </div>
      </div>

      {report && <Debrief report={report} />}

      <Card title="What is this session for?">
        {available.length === 0 ? (
          <Empty>Nothing outstanding in today’s plan. Rebuild it from Today, or take the evening off.</Empty>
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
                      <div>{task.title}</div>
                      <div className="small" style={{ color: 'var(--dim)' }}>{task.definitionOfDone}</div>
                    </div>
                    <div className="spacer" />
                    <span className="mono small">{Math.round(task.estMinutes)} min</span>
                  </div>
                </button>
              );
            })}
          </div>
        )}
      </Card>

      <Card title="What are you staying off?">
        <p className="small muted" style={{ marginTop: 0 }}>
          ATLAS cannot block any of it, and will not pretend to. It records what you said and
          counts every break, with your reason — which is the part you can actually act on.
        </p>
        <label className="field">
          Comma separated
          <input value={blocked} onChange={(e) => setBlocked(e.target.value)} />
        </label>
        <button
          className="btn primary"
          style={{ marginTop: 12 }}
          disabled={busy || picked.length === 0}
          onClick={start}
        >
          Start on {picked.length} {picked.length === 1 ? 'thing' : 'things'}
        </button>
      </Card>

      {pace && <Pace pace={pace} />}
    </>
  );
}

// --- a session in progress ---------------------------------------------------

const OVERRIDES: { kind: string; label: string }[] = [
  { kind: 'distraction', label: 'Something pulled me away' },
  { kind: 'stuck', label: 'I am stuck' },
  { kind: 'interrupted', label: 'Someone interrupted me' },
  { kind: 'break', label: 'Taking a break' },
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
          <h1>Focusing</h1>
          <div className="page-sub">{session.note}</div>
        </div>
        <button className="btn" disabled={busy} onClick={onEnd}>
          End session
        </button>
      </div>

      <Card title="What this session is for">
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
                <div>{t.title}</div>
                <div className="small" style={{ color: 'var(--dim)' }}>{t.definitionOfDone}</div>
              </div>
              <div className="spacer" />
              {t.done ? (
                <Pill tone="ok">done</Pill>
              ) : (
                t.nodeId && (
                  <button className="btn sm" onClick={() => onStudy(t.nodeId!, t.id, t.title)}>
                    Study
                  </button>
                )
              )}
            </div>
          ))}
        </div>
        <p className="small muted" style={{ marginBottom: 0 }}>
          Press Study on any of these to open the reading, the notebook and the check for it,
          right here. Anything left when you stop goes back into the plan — it is not counted
          against you.
        </p>
      </Card>

      <Card title="Broke focus?">
        <p className="small muted" style={{ marginTop: 0 }}>
          Saying so costs nothing and is not a failure. It is the only way the system can tell
          the difference between a distracting room and material that is too hard.
        </p>
        <label className="field" style={{ marginBottom: 10 }}>
          What happened (optional)
          <input value={reason} onChange={(e) => setReason(e.target.value)} placeholder="phone" />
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
              {o.label}
            </button>
          ))}
        </div>
      </Card>

      <div className="grid cols-3">
        <div className="card">
          <div className="stat">{session.completed}/{session.committed}</div>
          <div className="stat-sub">outcomes done</div>
        </div>
        <div className="card">
          <div className="stat">{session.overrides}</div>
          <div className="stat-sub">breaks recorded</div>
        </div>
        <div className="card">
          <div className="stat">{session.heldCount}</div>
          <div className="stat-sub">things held until you finish</div>
        </div>
      </div>

      {session.blocked.length > 0 && (
        <Card title="Staying off">
          <div className="row wrap">
            {session.blocked.map((b) => (
              <Pill key={b}>{b}</Pill>
            ))}
          </div>
        </Card>
      )}

      {/* Small, and last. The number that matters is above. */}
      <p className="small" style={{ color: 'var(--dim)' }}>
        {Math.round(session.elapsedMinutes)} minutes so far, which is not what this is scored on.
      </p>
    </>
  );
}

// --- afterwards --------------------------------------------------------------

function Debrief({ report }: { report: FocusReport }) {
  const s = report.summary;
  return (
    <Card title="Last session">
      <p style={{ marginTop: 0 }}>{report.note}</p>
      <div className="grid cols-4" style={{ marginBottom: 12 }}>
        <div className="card">
          <div className="stat">{s.completed}/{s.committed}</div>
          <div className="stat-sub">outcomes done</div>
        </div>
        <div className="card">
          <div className="stat">{s.overrides}</div>
          <div className="stat-sub">breaks</div>
        </div>
        <div className="card">
          <div className="stat">{Math.round(s.measuredMinutes)}</div>
          <div className="stat-sub">min measured</div>
        </div>
        <div className="card">
          <div className="stat">{Math.round(s.estimatedMinutes)}</div>
          <div className="stat-sub">min planned</div>
        </div>
      </div>
      <p className="small muted">{s.rationale.summary}</p>

      {report.held.length > 0 && (
        <>
          <p className="small muted" style={{ marginBottom: 6 }}>
            Held back while you were working:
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
    <Card title="How long things actually take you">
      <div className="row wrap" style={{ gap: 24, marginBottom: 10 }}>
        <div>
          <div className="stat" style={{ fontSize: 22 }}>{pace.observed}×</div>
          <div className="stat-sub">measured against planned</div>
        </div>
        <div>
          <div className="stat" style={{ fontSize: 22 }}>{pace.samples}</div>
          <div className="stat-sub">tasks measured</div>
        </div>
        <div>
          <Pill tone={pace.measured ? 'ok' : undefined}>
            {pace.measured ? 'applied to your plans' : 'not enough evidence yet'}
          </Pill>
        </div>
      </div>
      <p className="small muted" style={{ marginBottom: 0 }}>{pace.rationale.summary}</p>
    </Card>
  );
}
