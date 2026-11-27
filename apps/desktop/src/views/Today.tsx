import { QuestPanel } from './Quests.tsx';
import { useEffect, useState } from 'react';
import { api, ApiError, type Dashboard, type MissionTask, type Runway, type RunwayCourse, type RunwayStep } from '../api.ts';
import { Card, Stat, Bar, Tier, Pill, Empty, pct, toneForStatus, STATUS_LABEL, titleCase } from '../ui.tsx';

/**
 * The dashboard. It has to answer §63's six questions without the student hunting:
 * where am I, what today, what am I weak at, what exam is coming, why this, am I improving.
 *
 * It opens on one thing to do. A list of eighteen outcomes answers "what is there to do", which
 * nobody asked; the question at the desk is "what do I do now", and the screen says it in its
 * first line with one button. The courses follow as a runway — the weeks taught, which of them are
 * learned, the next paper and the work between — and the day's full list is underneath.
 */
export function Today({
  dashboard, refresh, notify, onStudy, onOpen,
}: {
  dashboard: Dashboard;
  refresh: () => Promise<void>;
  notify: (t: string, danger?: boolean) => void;
  onStudy: (nodeId: string, taskId: string | null, title: string, mode?: 'read' | 'test') => void;
  onOpen: (view: string) => void;
}) {
  const [busy, setBusy] = useState(false);
  const [runway, setRunway] = useState<Runway | null>(null);
  const [allTasks, setAllTasks] = useState(false);
  const mission = dashboard.mission;
  const state = dashboard.academicState;

  useEffect(() => {
    let live = true;
    api.runway().then((r) => live && setRunway(r)).catch(() => undefined);
    return () => {
      live = false;
    };
  }, [dashboard]);

  const act = async (fn: () => Promise<unknown>, message?: string) => {
    setBusy(true);
    try {
      await fn();
      await refresh();
      if (message) notify(message);
    } catch (e) {
      notify(e instanceof ApiError ? e.message : String(e), true);
    } finally {
      setBusy(false);
    }
  };

  const go = (step: RunwayStep) => {
    if (step.mode === 'cards') onOpen('cards');
    else if (step.nodeId) onStudy(step.nodeId, step.taskId, step.title.replace(/^.*? — /, ''), step.mode === 'test' ? 'test' : 'read');
  };

  const first = runway?.steps[0] ?? null;
  const then = runway?.steps.slice(1, 4) ?? [];
  const open = mission?.tasks.filter((t) => t.state !== 'done') ?? [];
  const shown = allTasks ? mission?.tasks ?? [] : (mission?.tasks ?? []).slice(0, 5);
  const nextExam = dashboard.upcomingAssessments[0];
  const hours = runway ? Math.round(runway.minutesNeeded / 6) / 10 : null;

  return (
    <>
      <div className="page-head">
        <div>
          <h1>{greeting()}</h1>
          <div className="page-sub">Today · {longDate(dashboard.today)}{state ? ` · week ${state.currentWeek} of term` : ''}</div>
        </div>
        <button className="btn sm" disabled={busy} title="Plan the day again — after adding an exam date, a course, or finishing something elsewhere" onClick={() => void act(api.rebuildMission, 'Plan rebuilt.')}>
          Rebuild plan
        </button>
      </div>

      <section className="hero">
        <div className="hero-label">
          Do this now
          {runway && (runway.streakDays > 0 || runway.today.cards + runway.today.answers + runway.today.readings + runway.today.recalls > 0) && (
            <span className="hero-streak" title="Days in a row with something answered, reviewed, read or written from memory">
              {runway.streakDays > 1 ? `${runway.streakDays} days in a row` : runway.streakDays === 1 ? 'day 1' : ''}
              {doneToday(runway.today) ? `${runway.streakDays > 0 ? ' · ' : ''}today: ${doneToday(runway.today)}` : runway.streakDays > 0 ? ' · nothing yet today' : ''}
            </span>
          )}
        </div>
        {first ? (
          <>
            <div className="hero-row">
              <div style={{ minWidth: 0 }}>
                <h2>{first.title}</h2>
                <div className="hero-detail">{first.detail}</div>
              </div>
              <button className="btn primary hero-go" autoFocus onClick={() => go(first)}>
                {first.kind === 'cards' ? 'Review cards' : first.kind === 'check' ? 'Open the check' : first.kind === 'start' ? 'Start' : 'Continue'} →
              </button>
            </div>
            {then.length > 0 && (
              <div className="hero-then">
                <span className="small muted">Then</span>
                {then.map((step, i) => (
                  <button key={i} className="then-step" onClick={() => go(step)} title={step.detail}>
                    <span className="then-n">{i + 2}</span>
                    <span className="then-title">{step.title}</span>
                    <span className="small muted">{step.course ?? ''}</span>
                  </button>
                ))}
              </div>
            )}
          </>
        ) : runway ? (
          <div className="hero-row">
            <div>
              <h2>Everything taught so far is learned.</h2>
              <div className="hero-detail">Nothing is open. Prepare the next class, or sit a practice paper.</div>
            </div>
          </div>
        ) : (
          <div className="hero-detail">Looking at where each course stands…</div>
        )}
      </section>

      <QuestPanel notify={notify} onOpen={onOpen} onStudy={onStudy} stamp={runway} />

      <div className="grid cols-4" style={{ marginBottom: 16 }}>
        <Stat
          value={runway ? runway.cards.due + runway.cards.fresh : dashboard.reviewsDue}
          label={runway ? `card${runway.cards.due + runway.cards.fresh === 1 ? '' : 's'} to review today` : 'Reviews due'}
          {...(runway && runway.cards.due > 0 ? { tone: 'warn' as const } : {})}
        />
        <Stat
          value={hours === null ? '—' : hours === 0 ? '0 h' : `${hours} h`}
          label={
            runway && runway.daysOfWork !== null && runway.minutesNeeded > 0
              ? `of reading and checks to catch up — ${runway.daysOfWork} day${runway.daysOfWork === 1 ? '' : 's'} at your ${runway.minutesPlanned} min a day`
              : 'of work open on what has been taught'
          }
        />
        <Stat value={`${open.length}`} label={`outcome${open.length === 1 ? '' : 's'} planned for today · ${mission?.completionPct ?? 0}% done`} />
        <Stat
          value={nextExam ? `${nextExam.daysAway} d` : '—'}
          label={nextExam ? `to ${nextExam.course ?? ''} ${nextExam.title}`.replace('  ', ' ') : 'No dated exams'}
          {...(nextExam && nextExam.daysAway <= 7 ? { tone: 'danger' as const } : {})}
        />
      </div>

      {runway && runway.undated.length > 0 && (
        <div className="banner warn">
          <div className="row" style={{ gap: 12 }}>
            <div>
              <strong>{runway.undated.length} exam{runway.undated.length === 1 ? ' has' : 's have'} no date.</strong>{' '}
              Nothing can be paced toward a paper whose day is unknown:{' '}
              {summariseUndated(runway.undated)}. Enter each date as soon as it is announced.
            </div>
            <div className="spacer" />
            <button className="btn sm" onClick={() => onOpen('exams')}>Enter dates</button>
          </div>
        </div>
      )}

      {mission && mission.needsDecision.length > 0 && (
        <div className="banner danger">
          <strong>These need a decision from you.</strong>{' '}
          They have been postponed five times, and rescheduling them again would not be honest.
          <div className="list" style={{ marginTop: 10 }}>
            {mission.needsDecision.map((t) => (
              <div key={t.id} className="list-row">
                <span>{t.title}</span>
                <div className="spacer" />
                <Pill tone="danger">postponed {t.carryCount}×</Pill>
                <button className="btn sm" disabled={busy} onClick={() => void act(() => api.decideTask(t.id, 'again'), 'Planned again, from today.')}>Plan it again</button>
                <button className="btn sm ghost" disabled={busy} title="Take it out of the plan. The topic stays in the course." onClick={() => void act(() => api.decideTask(t.id, 'drop'), 'Dropped from the plan.')}>Drop it</button>
              </div>
            ))}
          </div>
        </div>
      )}

      <Card
        title="Your courses"
        action={<span className="small muted">each square is a week taught — <i className="wk learned" /> learned <i className="wk started" /> started <i className="wk untouched" /> not yet</span>}
      >
        {!runway ? (
          <Empty>Loading…</Empty>
        ) : runway.courses.length === 0 ? (
          <Empty>No courses yet.</Empty>
        ) : (
          <div className="runway">
            {runway.courses.map((course) => (
              <CourseRow key={course.courseId} course={course} onStudy={onStudy} go={go} />
            ))}
          </div>
        )}
      </Card>

      <div className="grid cols-2" style={{ marginTop: 14 }}>
        <div>
          <Card
            title="Today's plan"
            action={
              mission && (
                <span className="small muted">
                  ~{Math.round(mission.totalEstMinutes)} of {mission.capacityMinutes} min
                </span>
              )
            }
          >
            {!mission || mission.tasks.length === 0 ? (
              <Empty>Nothing planned. Add topics to a course, then rebuild the plan.</Empty>
            ) : (
              <>
                <div style={{ marginBottom: 12 }}>
                  <Bar value={mission.completionPct / 100} tone={mission.completionPct >= 100 ? 'ok' : undefined} />
                </div>
                {shown.map((task) => (
                  <TaskRow
                    key={task.id}
                    task={task}
                    busy={busy}
                    onComplete={() => void act(() => api.completeTask(task.taskId!), 'Marked done.')}
                    onStudy={() => task.nodeId && onStudy(task.nodeId, task.taskId, task.title)}
                    onTest={() => task.nodeId && onStudy(task.nodeId, task.taskId, task.title, 'test')}
                  />
                ))}
                {mission.tasks.length > 5 && (
                  <button className="btn sm ghost" style={{ marginTop: 8 }} onClick={() => setAllTasks(!allTasks)}>
                    {allTasks ? 'Show fewer' : `Show all ${mission.tasks.length}`}
                  </button>
                )}
              </>
            )}
          </Card>
        </div>

        <div className="grid" style={{ alignContent: 'start' }}>
          <Card title="Upcoming">
            {dashboard.upcomingAssessments.length === 0 && dashboard.undatedAssessments.length === 0 ? (
              <Empty>No assessments recorded yet.</Empty>
            ) : dashboard.upcomingAssessments.length === 0 ? (
              <Empty>No exam has a date yet.</Empty>
            ) : (
              <div className="list">
                {dashboard.upcomingAssessments.map((a) => (
                  <div key={a.id} className="list-row">
                    <span>
                      {a.course && <span className="muted small mono">{a.course} </span>}
                      {a.title}
                    </span>
                    <div className="spacer" />
                    <Pill tone={a.daysAway <= 7 ? 'danger' : a.daysAway <= 21 ? 'warn' : undefined}>
                      {a.daysAway}d
                    </Pill>
                  </div>
                ))}
              </div>
            )}
          </Card>

          {dashboard.criticalWeaknesses.length > 0 && (
            <Card title="Weakest where it matters">
              <div className="list">
                {dashboard.criticalWeaknesses.slice(0, 5).map((w) => (
                  <div key={w.nodeId} className="list-row">
                    <Tier tier={w.tier} />
                    <div style={{ minWidth: 0 }}>
                      <div>{w.label}</div>
                      <div className="small" style={{ color: 'var(--dim)' }}>{w.reason}</div>
                    </div>
                    <div className="spacer" />
                    <button className="btn sm ghost" onClick={() => onStudy(w.nodeId, null, w.label)}>Study</button>
                  </div>
                ))}
              </div>
            </Card>
          )}

          {dashboard.openRepairs.length > 0 && (
            <Card title="Foundations being repaired">
              <div className="list">
                {dashboard.openRepairs.map((r) => (
                  <div key={r.id} className="list-row">
                    <div>
                      <div>{r.targetLabel}</div>
                      <div className="small" style={{ color: 'var(--dim)' }}>
                        blocked by <strong>{r.prerequisiteLabel}</strong> — new work here is paused
                      </div>
                    </div>
                    <div className="spacer" />
                    <Pill tone="warn">{r.state}</Pill>
                  </div>
                ))}
              </div>
            </Card>
          )}

          <Card title="Are you improving?">
            {dashboard.trend.samples === 0 ? (
              <Empty>Not enough evidence yet. Pass a check or two and this becomes real.</Empty>
            ) : (
              <>
                <div className="stat" style={{ color: dashboard.trend.deltaAvg >= 0 ? 'var(--ok)' : 'var(--danger)' }}>
                  {dashboard.trend.deltaAvg >= 0 ? '+' : ''}{pct(dashboard.trend.deltaAvg)}
                </div>
                <div className="stat-sub">
                  average mastery change per attempt, over {dashboard.trend.samples} measurements in 14 days
                </div>
              </>
            )}
            {state && (
              <p className="small muted" style={{ marginTop: 10 }} title={state.summary}>
                By the evidence so far: <span style={{ color: toneColor(toneForStatus(state.status)) }}>{(STATUS_LABEL[state.status] ?? state.status).toLowerCase()}</span>.
              </p>
            )}
          </Card>
        </div>
      </div>
    </>
  );
}

const toneColor = (tone: 'ok' | 'warn' | 'danger' | undefined): string =>
  tone === 'ok' ? 'var(--ok)' : tone === 'warn' ? 'var(--warn)' : tone === 'danger' ? 'var(--danger)' : 'inherit';

function longDate(iso: string): string {
  const d = new Date(`${iso}T12:00:00`);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long' });
}

/** "MATH 101 Midterm, Final · MATH 102 Midterm, Final …", cut to what a line holds. */
function summariseUndated(undated: Runway['undated']): string {
  const byCourse = new Map<string, string[]>();
  for (const u of undated) byCourse.set(u.course, [...(byCourse.get(u.course) ?? []), u.title]);
  const parts = [...byCourse.entries()].map(([course, titles]) => `${course} ${titles.join(' and ')}`);
  return parts.length > 3 ? `${parts.slice(0, 3).join(' · ')} and ${parts.length - 3} more` : parts.join(' · ');
}

function CourseRow({
  course, onStudy, go,
}: {
  course: RunwayCourse;
  onStudy: (nodeId: string, taskId: string | null, title: string, mode?: 'read' | 'test') => void;
  go: (step: RunwayStep) => void;
}) {
  const learnedWeeks = course.weeks.filter((w) => w.state === 'learned').length;
  const hours = Math.round(course.minutesNeeded / 6) / 10;
  return (
    <div className="runway-row">
      <div className="runway-name">
        <div className="mono small muted">{course.code ?? ''}{course.exempt ? ' · exempt' : ''}</div>
        <div className="runway-title" title={course.title}>{titleCase(course.title)}</div>
      </div>

      <div className="runway-weeks">
        {course.weeks.length === 0 ? (
          <span className="small muted">no weekly plan yet</span>
        ) : (
          course.weeks.map((week) => {
            const target = week.topics.find((t) => t.state !== 'learned') ?? week.topics[0];
            return (
              <button
                key={week.weekNo}
                className={`wk ${week.state}`}
                title={`Week ${week.weekNo} — ${week.topics.map((t) => `${t.title} (${TOPIC_WORD[t.state]}${t.scorePct !== null ? ` ${Math.round(t.scorePct)}%` : ''})`).join('; ')}`}
                onClick={() => target && onStudy(target.nodeId, null, target.title)}
              >
                {week.weekNo}
              </button>
            );
          })
        )}
      </div>

      <div className="runway-facts small">
        <div>{learnedWeeks} of {course.weeks.length} week{course.weeks.length === 1 ? '' : 's'} learned</div>
        <div className="muted">
          {course.minutesNeeded === 0
            ? 'nothing open'
            : `≈ ${hours} h open${course.minutesPerDay !== null ? ` · ${course.minutesPerDay} min a day` : ''}`}
        </div>
      </div>

      <div className="runway-exam">
        {course.nextExam ? (
          <Pill tone={course.nextExam.daysAway <= 7 ? 'danger' : course.nextExam.daysAway <= 21 ? 'warn' : undefined}>
            {course.nextExam.title} · {course.nextExam.daysAway}d
          </Pill>
        ) : course.undatedExams.length > 0 ? (
          <span className="small muted" title={course.undatedExams.join(', ')}>no exam date</span>
        ) : null}
      </div>

      <div className="runway-go">
        {course.next ? (
          <button className="btn sm" title={course.next.title} onClick={() => go(course.next!)}>
            {course.next.kind === 'check' ? 'Finish check' : course.next.kind === 'start' ? `Week ${course.next.detail.replace(/^.*week /, '')}` : 'Continue'} →
          </button>
        ) : (
          course.weeks.length > 0 && <Pill tone="ok">all learned</Pill>
        )}
      </div>
    </div>
  );
}

const TOPIC_WORD: Record<string, string> = {
  learned: 'learned',
  reread: 'to read again',
  checking: 'check open',
  reading: 'being read',
  practised: 'practised, no check passed',
  untouched: 'not started',
};

function TaskRow({
  task, busy, onComplete, onStudy, onTest,
}: { task: MissionTask; busy: boolean; onComplete: () => void; onStudy: () => void; onTest: () => void }) {
  const done = task.state === 'done';
  return (
    <div className={`task${done ? ' done' : ''}${task.isRepairStep ? ' repair' : ''}`}>
      <button
        className="check"
        data-done={done}
        disabled={busy || done || !task.taskId}
        onClick={onComplete}
        title={done ? 'Completed' : 'Mark as done'}
      >
        {done ? '✓' : ''}
      </button>

      <div style={{ minWidth: 0 }}>
        <div className="row" style={{ gap: 8 }}>
          <Tier tier={task.tier} />
          <h4>{task.title}</h4>
          {task.isRepairStep && <Pill tone="danger">repair</Pill>}
          {task.carryCount > 1 && <Pill tone="warn">waiting {task.carryCount} days</Pill>}
        </div>
        <div className="dod">{task.definitionOfDone}</div>
      </div>

      <div style={{ textAlign: 'right' }}>
        <div className="small muted mono">{Math.round(task.estMinutes)}m</div>
        {task.nodeId && !done && (
          <span className="row" style={{ gap: 6, marginTop: 6 }}>
            <button className="btn sm" onClick={onStudy}>Study</button>
            <button className="btn sm ghost" title="I studied it already — the check decides whether it is learned" onClick={onTest}>
              Test me
            </button>
          </span>
        )}
      </div>
    </div>
  );
}

/** "12 cards, 3 answers" — what was actually done today, in words. */
function doneToday(today: { cards: number; answers: number; readings: number; recalls: number }): string {
  const parts: string[] = [];
  if (today.cards > 0) parts.push(`${today.cards} card${today.cards === 1 ? '' : 's'}`);
  if (today.answers > 0) parts.push(`${today.answers} answer${today.answers === 1 ? '' : 's'}`);
  if (today.readings > 0) parts.push(`${today.readings} reading${today.readings === 1 ? '' : 's'}`);
  if (today.recalls > 0) parts.push(`${today.recalls} page${today.recalls === 1 ? '' : 's'} from memory`);
  return parts.join(', ');
}

/** Good morning, afternoon or evening, by the clock on this computer. */
function greeting(): string {
  const h = new Date().getHours();
  return h < 5 ? 'Up late' : h < 12 ? 'Good morning' : h < 18 ? 'Good afternoon' : 'Good evening';
}
