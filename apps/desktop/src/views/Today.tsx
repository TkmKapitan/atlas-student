import { QuestPanel } from './Quests.tsx';
import { WeekRacePanel } from './WeekRace.tsx';
import { useEffect, useState } from 'react';
import { api, ApiError, type Dashboard, type MissionTask, type Runway, type RunwayCourse, type RunwayStep } from '../api.ts';
import { Card, Stat, Bar, Tier, Pill, Empty, pct, toneForStatus, STATUS_LABEL, titleCase } from '../ui.tsx';
import { t, tp, serverText, serverSentences, dateLocale, type Key } from '../i18n.ts';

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
          <div className="page-sub">{t('today.sub', { date: longDate(dashboard.today) })}{state ? t('today.sub.week', { n: state.currentWeek }) : ''}</div>
        </div>
        <button className="btn sm" disabled={busy} title={t('today.rebuild.title')} onClick={() => void act(api.rebuildMission, t('today.rebuilt'))}>
          {t('today.rebuild')}
        </button>
      </div>

      <section className="hero">
        <div className="hero-label">
          {t('today.now')}
          {runway && (runway.streakDays > 0 || runway.today.cards + runway.today.answers + runway.today.readings + runway.today.recalls > 0) && (
            <span className="hero-streak" title={t('today.streak.title')}>
              {runway.streakDays > 1 ? t('today.streak.days', { n: runway.streakDays }) : runway.streakDays === 1 ? t('today.streak.day1') : ''}
              {doneToday(runway.today) ? `${runway.streakDays > 0 ? ' · ' : ''}${t('today.streak.today', { what: doneToday(runway.today) })}` : runway.streakDays > 0 ? ` · ${t('today.streak.nothing')}` : ''}
            </span>
          )}
        </div>
        {first ? (
          <>
            <div className="hero-row">
              <div style={{ minWidth: 0 }}>
                <h2>{serverText(first.title)}</h2>
                <div className="hero-detail">{serverText(first.detail)}</div>
              </div>
              <button className="btn primary hero-go" autoFocus onClick={() => go(first)}>
                {first.kind === 'cards' ? t('today.go.cards') : first.kind === 'check' ? t('today.go.check') : first.kind === 'start' ? t('today.go.start') : t('today.go.continue')} →
              </button>
            </div>
            {then.length > 0 && (
              <div className="hero-then">
                <span className="small muted">{t('today.then')}</span>
                {then.map((step, i) => (
                  <button key={i} className="then-step" onClick={() => go(step)} title={serverText(step.detail)}>
                    <span className="then-n">{i + 2}</span>
                    <span className="then-title">{serverText(step.title)}</span>
                    <span className="small muted">{step.course ?? ''}</span>
                  </button>
                ))}
              </div>
            )}
          </>
        ) : runway ? (
          <div className="hero-row">
            <div>
              <h2>{t('today.allLearned')}</h2>
              <div className="hero-detail">{t('today.allLearned.detail')}</div>
            </div>
          </div>
        ) : (
          <div className="hero-detail">{t('today.looking')}</div>
        )}
      </section>

      <QuestPanel notify={notify} onOpen={onOpen} onStudy={onStudy} stamp={runway} />
      <WeekRacePanel onOpen={onOpen} stamp={runway} />

      <div className="grid cols-4" style={{ marginBottom: 16 }}>
        <Stat
          value={runway ? runway.cards.due + runway.cards.fresh : dashboard.reviewsDue}
          label={runway ? tp('today.stat.cards', runway.cards.due + runway.cards.fresh) : t('today.stat.reviews')}
          {...(runway && runway.cards.due > 0 ? { tone: 'warn' as const } : {})}
        />
        <Stat
          value={hours === null ? '—' : hours === 0 ? '0 h' : `${hours} h`}
          label={
            runway && runway.daysOfWork !== null && runway.minutesNeeded > 0
              ? tp('today.stat.catchup', runway.daysOfWork, { d: runway.daysOfWork, m: runway.minutesPlanned })
              : t('today.stat.open')
          }
        />
        <Stat value={`${open.length}`} label={tp('today.stat.outcomes', open.length, { p: mission?.completionPct ?? 0 })} />
        <Stat
          value={nextExam ? `${nextExam.daysAway} d` : '—'}
          label={nextExam ? t('today.stat.exam', { name: `${nextExam.course ?? ''} ${nextExam.title}`.trim() }) : t('today.stat.noExam')}
          {...(nextExam && nextExam.daysAway <= 7 ? { tone: 'danger' as const } : {})}
        />
      </div>

      {runway && runway.undated.length > 0 && (
        <div className="banner warn">
          <div className="row" style={{ gap: 12 }}>
            <div>
              <strong>{tp('today.undated', runway.undated.length)}</strong>{' '}
              {t('today.undated.body', { list: summariseUndated(runway.undated) })}
            </div>
            <div className="spacer" />
            <button className="btn sm" onClick={() => onOpen('exams')}>{t('today.undated.enter')}</button>
          </div>
        </div>
      )}

      {mission && mission.needsDecision.length > 0 && (
        <div className="banner danger">
          <strong>{t('today.decide.title')}</strong>{' '}
          {t('today.decide.body')}
          <div className="list" style={{ marginTop: 10 }}>
            {mission.needsDecision.map((task) => (
              <div key={task.id} className="list-row">
                <span>{serverText(task.title)}</span>
                <div className="spacer" />
                <Pill tone="danger">{t('today.decide.postponed', { n: task.carryCount })}</Pill>
                <button className="btn sm" disabled={busy} onClick={() => void act(() => api.decideTask(task.id, 'again'), t('today.decide.again.done'))}>{t('today.decide.again')}</button>
                <button className="btn sm ghost" disabled={busy} title={t('today.decide.drop.title')} onClick={() => void act(() => api.decideTask(task.id, 'drop'), t('today.decide.drop.done'))}>{t('today.decide.drop')}</button>
              </div>
            ))}
          </div>
        </div>
      )}

      <Card
        title={t('today.courses')}
        action={<span className="small muted">{t('today.courses.legend')} <i className="wk learned" /> {t('today.legend.learned')} <i className="wk started" /> {t('today.legend.started')} <i className="wk untouched" /> {t('today.legend.untouched')}</span>}
      >
        {!runway ? (
          <Empty>{t('common.loading')}</Empty>
        ) : runway.courses.length === 0 ? (
          <Empty>{t('today.noCourses')}</Empty>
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
            title={t('today.plan')}
            action={
              mission && (
                <span className="small muted">
                  {t('today.plan.minutes', { a: Math.round(mission.totalEstMinutes), b: mission.capacityMinutes })}
                </span>
              )
            }
          >
            {!mission || mission.tasks.length === 0 ? (
              <Empty>{t('today.plan.empty')}</Empty>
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
                    onComplete={() => void act(() => api.completeTask(task.taskId!), t('today.marked'))}
                    onStudy={() => task.nodeId && onStudy(task.nodeId, task.taskId, task.title)}
                    onTest={() => task.nodeId && onStudy(task.nodeId, task.taskId, task.title, 'test')}
                  />
                ))}
                {mission.tasks.length > 5 && (
                  <button className="btn sm ghost" style={{ marginTop: 8 }} onClick={() => setAllTasks(!allTasks)}>
                    {allTasks ? t('today.showFewer') : t('today.showAll', { n: mission.tasks.length })}
                  </button>
                )}
              </>
            )}
          </Card>
        </div>

        <div className="grid" style={{ alignContent: 'start' }}>
          <Card title={t('today.upcoming')}>
            {dashboard.upcomingAssessments.length === 0 && dashboard.undatedAssessments.length === 0 ? (
              <Empty>{t('today.upcoming.none')}</Empty>
            ) : dashboard.upcomingAssessments.length === 0 ? (
              <Empty>{t('today.upcoming.undated')}</Empty>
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
            <Card title={t('today.weakest')}>
              <div className="list">
                {dashboard.criticalWeaknesses.slice(0, 5).map((w) => (
                  <div key={w.nodeId} className="list-row">
                    <Tier tier={w.tier} />
                    <div style={{ minWidth: 0 }}>
                      <div>{w.label}</div>
                      <div className="small" style={{ color: 'var(--dim)' }}>{serverText(w.reason)}</div>
                    </div>
                    <div className="spacer" />
                    <button className="btn sm ghost" onClick={() => onStudy(w.nodeId, null, w.label)}>{t('common.study')}</button>
                  </div>
                ))}
              </div>
            </Card>
          )}

          {dashboard.openRepairs.length > 0 && (
            <Card title={t('today.repairs')}>
              <div className="list">
                {dashboard.openRepairs.map((r) => (
                  <div key={r.id} className="list-row">
                    <div>
                      <div>{r.targetLabel}</div>
                      <div className="small" style={{ color: 'var(--dim)' }}>
                        {t('today.repairs.blocked')} <strong>{r.prerequisiteLabel}</strong> {t('today.repairs.paused')}
                      </div>
                    </div>
                    <div className="spacer" />
                    <Pill tone="warn">{REPAIR_STATE[r.state] !== undefined ? t(REPAIR_STATE[r.state]!) : r.state}</Pill>
                  </div>
                ))}
              </div>
            </Card>
          )}

          <Card title={t('today.improving')}>
            {dashboard.trend.samples === 0 ? (
              <Empty>{t('today.improving.none')}</Empty>
            ) : (
              <>
                <div className="stat" style={{ color: dashboard.trend.deltaAvg >= 0 ? 'var(--ok)' : 'var(--danger)' }}>
                  {dashboard.trend.deltaAvg >= 0 ? '+' : ''}{pct(dashboard.trend.deltaAvg)}
                </div>
                <div className="stat-sub">
                  {t('today.improving.sub', { n: dashboard.trend.samples })}
                </div>
              </>
            )}
            {state && (
              <p className="small muted" style={{ marginTop: 10 }} title={serverSentences(state.summary)}>
                {t('today.improving.evidence')} <span style={{ color: toneColor(toneForStatus(state.status)) }}>{(STATUS_LABEL[state.status] !== undefined ? t(STATUS_LABEL[state.status]!) : state.status).toLowerCase()}</span>.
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
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleDateString(dateLocale(), { weekday: 'long', day: 'numeric', month: 'long' });
}

/** "MATH 101 Midterm, Final · MATH 102 Midterm, Final …", cut to what a line holds. */
function summariseUndated(undated: Runway['undated']): string {
  const byCourse = new Map<string, string[]>();
  for (const u of undated) byCourse.set(u.course, [...(byCourse.get(u.course) ?? []), u.title]);
  const parts = [...byCourse.entries()].map(([course, titles]) => `${course} ${titles.join(t('common.and'))}`);
  return parts.length > 3 ? t('today.undatedMore', { list: parts.slice(0, 3).join(' · '), n: parts.length - 3 }) : parts.join(' · ');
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
        <div className="mono small muted">{course.code ?? ''}{course.exempt ? t('today.course.exempt') : ''}</div>
        <div className="runway-title" title={course.title}>{titleCase(course.title)}</div>
      </div>

      <div className="runway-weeks">
        {course.weeks.length === 0 ? (
          <span className="small muted">{t('today.course.noPlan')}</span>
        ) : (
          course.weeks.map((week) => {
            const target = week.topics.find((t) => t.state !== 'learned') ?? week.topics[0];
            return (
              <button
                key={week.weekNo}
                className={`wk ${week.state}`}
                title={`${t('today.course.week', { n: week.weekNo })} — ${week.topics.map((topic) => `${topic.title} (${topicWord(topic.state)}${topic.scorePct !== null ? ` ${Math.round(topic.scorePct)}%` : ''})`).join('; ')}`}
                onClick={() => target && onStudy(target.nodeId, null, target.title)}
              >
                {week.weekNo}
              </button>
            );
          })
        )}
      </div>

      <div className="runway-facts small">
        <div>{tp('today.course.learned', course.weeks.length, { a: learnedWeeks, b: course.weeks.length })}</div>
        <div className="muted">
          {course.minutesNeeded === 0
            ? t('today.course.nothingOpen')
            : `${t('today.course.open', { h: hours })}${course.minutesPerDay !== null ? t('today.course.perDay', { m: course.minutesPerDay }) : ''}`}
        </div>
      </div>

      <div className="runway-exam">
        {course.nextExam ? (
          <Pill tone={course.nextExam.daysAway <= 7 ? 'danger' : course.nextExam.daysAway <= 21 ? 'warn' : undefined}>
            {course.nextExam.title} · {course.nextExam.daysAway}d
          </Pill>
        ) : course.undatedExams.length > 0 ? (
          <span className="small muted" title={course.undatedExams.join(', ')}>{t('today.course.noExamDate')}</span>
        ) : null}
      </div>

      <div className="runway-go">
        {course.next ? (
          <button className="btn sm" title={serverText(course.next.title)} onClick={() => go(course.next!)}>
            {course.next.kind === 'check' ? t('today.course.finishCheck') : course.next.kind === 'start' ? t('today.course.week', { n: course.next.detail.replace(/^.*week /, '') }) : t('today.go.continue')} →
          </button>
        ) : (
          course.weeks.length > 0 && <Pill tone="ok">{t('today.course.allLearned')}</Pill>
        )}
      </div>
    </div>
  );
}

const TOPIC_KEYS: Record<string, Key> = {
  learned: 'today.topic.learned',
  reread: 'today.topic.reread',
  checking: 'today.topic.checking',
  reading: 'today.topic.reading',
  practised: 'today.topic.practised',
  untouched: 'today.topic.untouched',
};
const topicWord = (state: string): string => (TOPIC_KEYS[state] ? t(TOPIC_KEYS[state]) : state);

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
        title={done ? t('today.task.completed') : t('today.task.mark')}
      >
        {done ? '✓' : ''}
      </button>

      <div style={{ minWidth: 0 }}>
        <div className="row" style={{ gap: 8 }}>
          <Tier tier={task.tier} />
          <h4>{serverText(task.title)}</h4>
          {task.isRepairStep && <Pill tone="danger">{t('today.task.repair')}</Pill>}
          {task.carryCount > 1 && <Pill tone="warn">{t('today.task.waiting', { n: task.carryCount })}</Pill>}
        </div>
        <div className="dod">{serverText(task.definitionOfDone)}</div>
      </div>

      <div style={{ textAlign: 'right' }}>
        <div className="small muted mono">{Math.round(task.estMinutes)}m</div>
        {task.nodeId && !done && (
          <span className="row" style={{ gap: 6, marginTop: 6 }}>
            <button className="btn sm" onClick={onStudy}>{t('common.study')}</button>
            <button className="btn sm ghost" title={t('today.task.test.title')} onClick={onTest}>
              {t('today.task.test')}
            </button>
          </span>
        )}
      </div>
    </div>
  );
}

const REPAIR_STATE: Record<string, Key> = {
  open: 'today.repairs.state.open',
  active: 'today.repairs.state.active',
  retesting: 'today.repairs.state.retesting',
};

/** "12 cards, 3 answers" — what was actually done today, in words. */
function doneToday(today: { cards: number; answers: number; readings: number; recalls: number }): string {
  const parts: string[] = [];
  if (today.cards > 0) parts.push(tp('today.done.cards', today.cards));
  if (today.answers > 0) parts.push(tp('today.done.answers', today.answers));
  if (today.readings > 0) parts.push(tp('today.done.readings', today.readings));
  if (today.recalls > 0) parts.push(tp('today.done.recalls', today.recalls));
  return parts.join(', ');
}

/** Good morning, afternoon or evening, by the clock on this computer. */
function greeting(): string {
  const h = new Date().getHours();
  return t(h < 5 ? 'today.greet.late' : h < 12 ? 'today.greet.morning' : h < 18 ? 'today.greet.afternoon' : 'today.greet.evening');
}
