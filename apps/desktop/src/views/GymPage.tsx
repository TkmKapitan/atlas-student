/**
 * The gym: short, deliberate practice of the things that cost time in an exam.
 *
 *   Reflexes — recognise the type, the form, the rule, in seconds. Generated here from a seed,
 *     answered here with instant feedback, and checked again on the desk from the same seed.
 *   Fast comprehension — a precise statement, read against the clock, then three questions on it.
 *   Stuck on a problem — photograph or type it: where it belongs, that week's lesson and
 *     exercises, and hints one at a time.
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import { reflexCorrect, reflexDrill, type ReflexItem } from '@atlas/kernel/reflex';
import { api, ApiError, type ComprehensionItemView, type ProblemView, type ReflexSkillView } from '../api.ts';
import { Card, Empty, Pill } from '../ui.tsx';
import { MathText } from '../math.tsx';
import { t, tp, type Key } from '../i18n.ts';
import { useCourseScope } from '../scope.tsx';
import { play, runPitch } from '../sound.ts';

type Tab = 'reflex' | 'comprehension' | 'problem';

const TABS: readonly { id: Tab; labelKey?: Key; hintKey?: Key }[] = [
  { id: 'reflex', labelKey: 'gym.reflexes', hintKey: 'gym.reflexHint' },
  { id: 'comprehension', labelKey: 'gym.fast_comprehension', hintKey: 'gym.comprehensionHint' },
  { id: 'problem' },
];

export function GymPage({
  notify,
  onStudy,
}: {
  notify: (text: string, danger?: boolean) => void;
  onStudy: (nodeId: string, taskId: string | null, title: string, mode?: 'read' | 'test') => void;
}) {
  const [tab, setTab] = useState<Tab>('reflex');
  const active = TABS.find((x) => x.id === tab);
  return (
    <>
      <div className="page-head">
        <div>
          <h1>{t('gym.gym')}</h1>
          <div className="page-sub">{tab === 'problem' ? t('gym.stuckHint') : active?.hintKey ? t(active.hintKey) : ''}</div>
        </div>
      </div>
      <div className="row wrap" style={{ marginBottom: 16 }}>
        {TABS.map((x) => (
          <button key={x.id} className={`btn sm${tab === x.id ? ' primary' : ' ghost'}`} onClick={() => setTab(x.id)}>
            {x.id === 'problem' ? t('gym.stuck_on_a_problem') : x.labelKey ? t(x.labelKey) : ''}
          </button>
        ))}
      </div>
      {tab === 'reflex' && <Reflexes notify={notify} />}
      {tab === 'comprehension' && <Comprehension notify={notify} />}
      {tab === 'problem' && <Problem notify={notify} onStudy={onStudy} />}
    </>
  );
}

// --- reflexes ------------------------------------------------------------------------------------

function Reflexes({ notify }: { notify: (text: string, danger?: boolean) => void }) {
  const [skills, setSkills] = useState<ReflexSkillView[] | null>(null);
  const [drill, setDrill] = useState<{ skill: ReflexSkillView; seed: number; items: ReflexItem[] } | null>(null);

  const [course] = useCourseScope();
  const load = useCallback(async () => {
    try {
      setSkills((await api.reflex(course)).skills);
    } catch (e) {
      notify(e instanceof ApiError ? e.message : t('gym.couldNotReadDrills'), true);
    }
  }, [notify, course]);

  useEffect(() => {
    void load();
  }, [load]);

  if (skills === null) return <Card title={t('gym.reflexes')}><Empty>{t('gym.reading')}</Empty></Card>;
  if (drill) {
    return (
      <Drill
        skill={drill.skill}
        seed={drill.seed}
        items={drill.items}
        notify={notify}
        onDone={async () => {
          setDrill(null);
          await load();
        }}
      />
    );
  }

  return (
    <Card title={t('gym.reflexes')}>
      {skills.length === 0 ? (
        <Empty>{t('gym.nothing_to_drill_yet_drills')}</Empty>
      ) : (
        <div className="list">
          {skills.map((s) => (
            <div key={s.skill} className="list-row">
              <div>
                <strong>{s.label}</strong>
                <div className="small muted">
                  {t('gym.courseLevel', { course: s.course, level: s.level })}
                  {s.accuracy !== null ? t('gym.accuracyTail', { pct: Math.round(s.accuracy * 100) }) : ''}
                  {s.medianMs !== null ? t('gym.typicalTail', { seconds: (s.medianMs / 1000).toFixed(1) }) : ''}
                  {s.answered > 0 ? t('gym.answeredTail', { answered: tp('gym.answered', s.answered) }) : ''}
                </div>
              </div>
              <div className="spacer" />
              <button
                className="btn sm primary"
                onClick={() => {
                  const seed = Math.floor(Math.random() * 4_000_000_000);
                  setDrill({ skill: s, seed, items: reflexDrill(s.skill, s.level, seed, 10, s.reach) });
                }}
              >
                {t('gym.start_10')}
              </button>
            </div>
          ))}
        </div>
      )}
    </Card>
  );
}

function Drill({
  skill,
  seed,
  items,
  notify,
  onDone,
}: {
  skill: ReflexSkillView;
  seed: number;
  items: ReflexItem[];
  notify: (text: string, danger?: boolean) => void;
  onDone: () => Promise<void>;
}) {
  const [index, setIndex] = useState(0);
  const [typed, setTyped] = useState('');
  const [feedback, setFeedback] = useState<{ correct: boolean; response: string } | null>(null);
  const [answers, setAnswers] = useState<{ index: number; response: string; ms: number }[]>([]);
  const [summary, setSummary] = useState<string | null>(null);
  const started = useRef(Date.now());
  const run = useRef(0);
  const item = items[index];

  useEffect(() => {
    started.current = Date.now();
  }, [index]);

  const finish = async (all: { index: number; response: string; ms: number }[]) => {
    try {
      const r = await api.recordReflex({ skill: skill.skill, level: skill.level, seed, reach: skill.reach, count: items.length, answers: all });
      setSummary(
        t('gym.drillSummary', { right: r.right, total: r.total, sec: (r.meanMs / 1000).toFixed(1) }) +
          (r.change === 'up' ? t('gym.levelUp', { level: r.level }) : r.change === 'down' ? t('gym.levelDown', { level: r.level }) : ''),
      );
      play('done');
    } catch (e) {
      notify(e instanceof ApiError ? e.message : t('gym.couldNotSaveDrill'), true);
    }
  };

  const answer = (response: string) => {
    if (!item || feedback) return;
    const ms = Date.now() - started.current;
    const correct = reflexCorrect(item, response);
    run.current = correct ? run.current + 1 : 0;
    // The last answer is answered by the drill's own end sound.
    if (correct && index < items.length - 1) play('right', { pitch: runPitch(run.current) });
    const all = [...answers, { index, response, ms }];
    setAnswers(all);
    setFeedback({ correct, response });
    if (index === items.length - 1) void finish(all);
  };

  const next = () => {
    setFeedback(null);
    setTyped('');
    setIndex((i) => i + 1);
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!item) return;
      if (feedback && (e.key === 'Enter' || e.key === ' ') && index < items.length - 1) {
        e.preventDefault();
        next();
        return;
      }
      if (!feedback && item.kind === 'choice' && /^[1-4]$/.test(e.key)) {
        const option = item.options[Number(e.key) - 1];
        if (option) answer(option);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  if (summary !== null || !item) {
    return (
      <Card title={skill.label}>
        <p>{summary ?? t('gym.saving')}</p>
        <button className="btn primary" onClick={() => void onDone()}>{t('gym.done')}</button>
      </Card>
    );
  }

  return (
    <Card title={`${skill.label} · ${index + 1}/${items.length} · level ${skill.level}`}>
      <p className="small muted" style={{ marginTop: 0 }}><MathText text={item.prompt} /></p>
      <pre className="reflex-expression">{item.expression}</pre>
      {item.kind === 'choice' ? (
        <div className="row wrap" style={{ gap: 8 }}>
          {item.options.map((o, i) => (
            <button
              key={o}
              className={`btn${feedback ? (o === item.answer ? ' primary' : o === feedback.response ? ' danger' : ' ghost') : ''}`}
              disabled={feedback !== null}
              onClick={() => answer(o)}
            >
              <span className="mono small muted">{i + 1}</span> {o}
            </button>
          ))}
        </div>
      ) : (
        <div className="row" style={{ gap: 8 }}>
          <input
            className="input"
            autoFocus
            value={typed}
            disabled={feedback !== null}
            onChange={(e) => setTyped(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && typed.trim()) answer(typed.trim());
            }}
          />
          <button className="btn primary" disabled={feedback !== null || !typed.trim()} onClick={() => answer(typed.trim())}>{t('gym.answer')}</button>
        </div>
      )}
      {feedback && (
        <div className={`banner ${feedback.correct ? 'ok' : 'warn'}`} style={{ marginTop: 12 }}>
          <strong>{feedback.correct ? t('gym.right') : t('common.itIs', { answer: item.answer })}</strong> {item.why}
          {index < items.length - 1 && (
            <div style={{ marginTop: 8 }}>
              <button className="btn sm primary" autoFocus onClick={next}>{t('gym.next_enter')}</button>
            </div>
          )}
        </div>
      )}
    </Card>
  );
}

// --- fast comprehension ---------------------------------------------------------------------------

function Comprehension({ notify }: { notify: (text: string, danger?: boolean) => void }) {
  const [stats, setStats] = useState<Awaited<ReturnType<typeof api.comprehension>> | null>(null);
  const [item, setItem] = useState<ComprehensionItemView | null>(null);
  const [phase, setPhase] = useState<'read' | 'answer' | 'marked'>('read');
  const [readMs, setReadMs] = useState(0);
  const [answers, setAnswers] = useState<string[]>([]);
  const [result, setResult] = useState<Awaited<ReturnType<typeof api.answerComprehension>> | null>(null);
  const [busy, setBusy] = useState(false);
  const shownAt = useRef(0);
  const [, tick] = useState(0);

  const [course] = useCourseScope();
  const load = useCallback(async () => {
    try {
      setStats(await api.comprehension(course));
    } catch {
      // The numbers are a bonus; the exercise works without them.
    }
  }, [course]);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    if (phase !== 'read' || !item) return;
    const t = setInterval(() => tick((n) => n + 1), 500);
    return () => clearInterval(t);
  }, [phase, item]);

  const start = async () => {
    setBusy(true);
    try {
      const next = await api.nextComprehension(course ?? undefined);
      setItem(next);
      setAnswers(next.questions.map(() => ''));
      setResult(null);
      setPhase('read');
      shownAt.current = Date.now();
    } catch (e) {
      notify(e instanceof ApiError ? e.message : t('gym.couldNotFindStatement'), true);
    } finally {
      setBusy(false);
    }
  };

  const submit = async () => {
    if (!item) return;
    setBusy(true);
    try {
      const marked = await api.answerComprehension(item.id, readMs, answers);
      setResult(marked);
      setPhase('marked');
      if (marked.score !== null) {
        if (marked.score >= 0.999) play('done');
        else if (marked.score >= 0.5) play('right');
        else if (marked.score > 0) play('partly');
      }
      await load();
    } catch (e) {
      notify(e instanceof ApiError ? e.message : t('gym.couldNotMarkAnswers'), true);
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <Card
        title={t('gym.fast_comprehension')}
        action={
          <button className="btn sm primary" disabled={busy} onClick={() => void start()}>
            {busy && !item ? t('gym.finding_one') : item ? t('gym.another_statement') : t('gym.give_me_a_statement')}
          </button>
        }
      >
        {!item ? (
          <Empty>{t('gym.a_definition_or_theorem_from')}</Empty>
        ) : (
          <>
            <div className="row wrap small muted" style={{ gap: 8, marginBottom: 6 }}>
              <span>{item.course}{item.topic ? ` · ${item.topic}` : ''}</span>
              <Pill>{item.source === 'book' ? t('gym.from_your_book') : item.source === 'ai' ? t('gym.written_for_this_topic') : t('gym.from_your_notes')}</Pill>
            </div>
            <h3 style={{ margin: '4px 0 8px' }}>{item.title}</h3>
            {phase === 'read' ? (
              <>
                <blockquote className="statement"><MathText text={item.statement} /></blockquote>
                <div className="row" style={{ gap: 8 }}>
                  <span className="mono">{((Date.now() - shownAt.current) / 1000).toFixed(0)} s</span>
                  <div className="spacer" />
                  <button className="btn primary" onClick={() => { setReadMs(Date.now() - shownAt.current); setPhase('answer'); }}>{t('gym.i_ve_got_it')}</button>
                </div>
              </>
            ) : (
              <>
                {phase === 'marked' && <blockquote className="statement"><MathText text={item.statement} /></blockquote>}
                <p className="small muted">{t('gym.readInS', { seconds: (readMs / 1000).toFixed(1) })}{phase === 'answer' ? t('gym.nowWithoutLooking') : ''}</p>
                {item.questions.map((q, i) => (
                  <div key={i} style={{ marginBottom: 10 }}>
                    <div><strong>{i + 1}.</strong> <MathText question text={q.prompt} /></div>
                    {phase === 'answer' ? (
                      <textarea className="input" rows={2} style={{ width: '100%' }} value={answers[i] ?? ''} onChange={(e) => setAnswers(answers.map((a, j) => (j === i ? e.target.value : a)))} />
                    ) : (
                      result && (
                        <div className="small">
                          <div className="muted">{t('gym.you', { answer: answers[i] || '—' })}</div>
                          <div>{result.marks[i]?.correct === true ? '✓ ' : result.marks[i]?.correct === false ? '✗ ' : ''}{result.marks[i]?.feedback}</div>
                          {result.marks[i]?.answer && <div className="muted">{t('gym.reference', { answer: result.marks[i]!.answer })}</div>}
                        </div>
                      )
                    )}
                  </div>
                ))}
                {phase === 'answer' && (
                  <button className="btn primary" disabled={busy || answers.every((a) => !a.trim())} onClick={() => void submit()}>
                    {busy ? t('gym.marking') : t('gym.mark_my_answers')}
                  </button>
                )}
                {phase === 'marked' && result && result.score !== null && <div className="banner ok">{t('gym.score_read_in_s', { score: Math.round(result.score * 100), toFixed: (result.readMs / 1000).toFixed(1) })}</div>}
              </>
            )}
          </>
        )}
      </Card>
      {stats && stats.recent.length > 0 && (
        <Card title={t('gym.lately')}>
          <p className="small muted" style={{ marginTop: 0 }}>
            {t('gym.typicalReadingTime', { time: stats.medianReadMs !== null ? `${(stats.medianReadMs / 1000).toFixed(0)} s` : '—' })}
            {stats.meanScore !== null ? t('gym.averageScoreTail', { pct: Math.round(stats.meanScore * 100) }) : ''}
          </p>
          <div className="list small">
            {stats.recent.map((r, i) => (
              <div key={i} className="list-row">
                {r.title} <span className="muted">· {r.course}</span>
                <div className="spacer" />
                {r.readMs !== null ? `${(r.readMs / 1000).toFixed(0)} s` : ''} {r.score !== null ? `· ${Math.round(r.score * 100)}%` : ''}
              </div>
            ))}
          </div>
        </Card>
      )}
    </>
  );
}

// --- stuck on a problem ----------------------------------------------------------------------------

function Problem({
  notify,
  onStudy,
}: {
  notify: (text: string, danger?: boolean) => void;
  onStudy: (nodeId: string, taskId: string | null, title: string, mode?: 'read' | 'test') => void;
}) {
  const [text, setText] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const [current, setCurrent] = useState<ProblemView | null>(null);
  const [recent, setRecent] = useState<ProblemView[]>([]);
  const [confirmSolution, setConfirmSolution] = useState(false);

  useEffect(() => {
    void api.problems().then((r) => setRecent(r.problems)).catch(() => undefined);
  }, []);

  const run = async (label: string, work: () => Promise<ProblemView>) => {
    setBusy(label);
    try {
      const view = await work();
      setCurrent(view);
      setConfirmSolution(false);
      setRecent((list) => [view, ...list.filter((p) => p.id !== view.id)].slice(0, 10));
    } catch (e) {
      notify(e instanceof ApiError ? e.message : t('gym.thatDidNotWork'), true);
    } finally {
      setBusy(null);
    }
  };

  return (
    <>
      <Card title={t('gym.stuck_on_a_problem')}>
        <textarea className="input" rows={4} style={{ width: '100%' }} placeholder={t('gym.type_or_paste_the_problem')} value={text} onChange={(e) => setText(e.target.value)} />
        <div className="row wrap" style={{ gap: 8, marginTop: 8 }}>
          <button className="btn primary" disabled={busy !== null || text.trim().length < 5} onClick={() => void run('Reading…', () => api.problemText(text.trim()))}>
            {busy ?? t('gym.help_me')}
          </button>
          <label className={`btn${busy ? ' disabled' : ''}`}>
            {t('gym.or_a_photo_of_it')}
            <input
              type="file"
              accept="image/jpeg,image/png"
              hidden
              onChange={(e) => {
                const file = e.target.files?.[0];
                e.target.value = '';
                if (file) void run(t('gym.readingPhoto'), () => api.problemPhoto(file));
              }}
            />
          </label>
          <span className="small muted">{t('gym.a_photo_is_read_on')}</span>
        </div>
      </Card>

      {current && (
        <Card title={current.course ? `${current.course.title}${current.topic ? ` · ${current.topic.weekNo ? `week ${current.topic.weekNo}: ` : ''}${current.topic.title}` : ''}` : t('gym.your_problem')}>
          {current.note && <div className="banner warn">{current.note}</div>}
          <p style={{ whiteSpace: 'pre-wrap' }}><MathText text={current.text} /></p>
          <div className="row wrap" style={{ gap: 6, marginBottom: 10 }}>
            {current.lesson && <a className="btn sm ghost" href={current.lesson.url} target="_blank" rel="noreferrer noopener">{t('gym.lesson', { channel: current.lesson.channel })}</a>}
            {current.topic?.nodeId && <button className="btn sm ghost" onClick={() => onStudy(current.topic!.nodeId!, null, current.topic!.title, 'read')}>{t('gym.the_book_on_this')}</button>}
            {current.exercises.length > 0 && (
              <span className="small muted">{t('gym.likeInBook', { items: current.exercises.map((x) => `${x.label ?? t('gym.exercise')}${x.page ? t('gym.exercisePage', { page: x.page }) : ''}`).join(', ') })}</span>
            )}
          </div>
          {current.hints.map((h, i) => (
            <p key={i} style={{ whiteSpace: 'pre-wrap' }}><strong>{t('gym.hint', { i: i + 1 })}</strong> <MathText text={h} /></p>
          ))}
          {current.hints.length > 0 && current.method && <p className="small muted">{t('gym.method', { method: current.method })}</p>}
          <div className="row wrap" style={{ gap: 8 }}>
            <button className="btn sm primary" disabled={busy !== null || current.hintsLeft === 0} onClick={() => void run('…', () => api.problemHint(current.id))}>
              {current.hintsLeft === 0 ? t('gym.no_hints_left') : current.hints.length === 0 ? t('gym.first_hint') : t('gym.next_hint')}
            </button>
            {current.solution === null &&
              (confirmSolution ? (
                <>
                  <span className="small muted">{t('gym.show_the_full_solution')}</span>
                  <button className="btn sm" onClick={() => void run('…', () => api.problemSolution(current.id))}>{t('gym.yes')}</button>
                  <button className="btn sm ghost" onClick={() => setConfirmSolution(false)}>{t('gym.not_yet')}</button>
                </>
              ) : (
                <button className="btn sm ghost" onClick={() => setConfirmSolution(true)}>{t('gym.solution')}</button>
              ))}
          </div>
          {current.solution && <div className="solution" style={{ whiteSpace: 'pre-wrap', marginTop: 12 }}><MathText text={current.solution} /></div>}
        </Card>
      )}

      {recent.length > 0 && (
        <Card title={t('gym.earlier_problems')}>
          <div className="list small">
            {recent.map((p) => (
              <button key={p.id} className="list-row" style={{ textAlign: 'left' }} onClick={() => { setCurrent(p); setConfirmSolution(false); }}>
                <span style={{ flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{p.text}</span>
                <span className="muted">{p.course?.title ?? ''}</span>
              </button>
            ))}
          </div>
        </Card>
      )}
    </>
  );
}
