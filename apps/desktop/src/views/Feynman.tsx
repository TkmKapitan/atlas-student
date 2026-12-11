import { useEffect, useState } from 'react';
import { api, ApiError, type FeynmanFeedbackView, type FeynmanTopicView } from '../api.ts';
import { t, useLang, type Key } from '../i18n.ts';
import { CourseScope, useCourseScope } from '../scope.tsx';
import { MathText } from '../math.tsx';

/**
 * Teach it back — the Feynman technique.
 *
 * The topic sits at the top, as on the head of a page. The student explains it as if to a child;
 * the connected AI listens as that child (the plain questions a child would ask) and as a tutor with
 * the student's own sources (where the explanation skipped, stayed vague, went wrong or hid behind a
 * word — and what to reread). Then the student simplifies, finds an everyday comparison, and
 * explains again; each round is measured against the one before.
 */

const STEPS: readonly [Key, Key][] = [
  ['feynman.step1', 'feynman.step1.body'],
  ['feynman.step2', 'feynman.step2.body'],
  ['feynman.step3', 'feynman.step3.body'],
  ['feynman.step4', 'feynman.step4.body'],
];

const KIND: Record<'skipped' | 'unclear' | 'wrong' | 'jargon', Key> = {
  skipped: 'feynman.kind.skipped',
  unclear: 'feynman.kind.unclear',
  wrong: 'feynman.kind.wrong',
  jargon: 'feynman.kind.jargon',
};

const VERDICT: Record<'clear' | 'almost' | 'not_yet', Key> = {
  clear: 'feynman.verdict.clear',
  almost: 'feynman.verdict.almost',
  not_yet: 'feynman.verdict.notYet',
};

const MAX = 6000;

export function Feynman({ notify }: { notify: (text: string, danger?: boolean) => void }) {
  const lang = useLang();
  const [topics, setTopics] = useState<FeynmanTopicView[] | null>(null);
  const [nodeId, setNodeId] = useState('');
  const [text, setText] = useState('');
  const [previous, setPrevious] = useState<string | null>(null);
  const [round, setRound] = useState(1);
  const [busy, setBusy] = useState(false);
  const [heard, setHeard] = useState<FeynmanFeedbackView | null>(null);
  const [showSteps, setShowSteps] = useState(true);

  const [course] = useCourseScope();
  useEffect(() => {
    void api
      .feynmanTopics(course)
      .then((r) => {
        setTopics(r.topics);
        setNodeId((held) => (r.topics.some((x) => x.nodeId === held) ? held : r.topics[0]?.nodeId ?? ''));
      })
      .catch(() => setTopics([]));
  }, [course]);

  const topic = topics?.find((x) => x.nodeId === nodeId) ?? null;

  const pick = (id: string) => {
    setNodeId(id);
    setText('');
    setPrevious(null);
    setRound(1);
    setHeard(null);
  };

  const explain = async () => {
    setBusy(true);
    try {
      const got = await api.teachBack(nodeId, text, previous, lang === 'tr' ? 'tr' : 'en');
      setHeard(got);
      setShowSteps(false);
    } catch (e) {
      notify(e instanceof ApiError ? e.message : String(e), true);
    } finally {
      setBusy(false);
    }
  };

  const again = () => {
    setPrevious(text);
    setRound(round + 1);
    setHeard(null);
    // The screen scrolls in `.main`, not in the window.
    document.querySelector('.main')?.scrollTo({ top: 0, behavior: 'smooth' });
  };

  return (
    <div className="page">
      <CourseScope />
      <div className="card">
        <blockquote className="feynman-quote" style={{ margin: 0 }}>
          <p style={{ margin: 0 }}>“{t('feynman.quote1')}”</p>
          <p style={{ margin: '6px 0 0' }}>“{t('feynman.quote2')}”</p>
          <p className="small dim" style={{ margin: '6px 0 0' }}>— Richard P. Feynman</p>
        </blockquote>
        <div className="row" style={{ marginTop: 8 }}>
          <button className="btn small ghost" onClick={() => setShowSteps(!showSteps)}>
            {showSteps ? t('feynman.hideSteps') : t('feynman.showSteps')}
          </button>
        </div>
        {showSteps && (
          <ol className="small" style={{ marginBottom: 0 }}>
            {STEPS.map(([title, body]) => (
              <li key={title} style={{ marginBottom: 4 }}>
                <strong>{t(title)}</strong> {t(body)}
              </li>
            ))}
          </ol>
        )}
      </div>

      <div className="card" style={{ marginTop: 12 }}>
        {topics === null ? (
          <p className="small muted">…</p>
        ) : topics.length === 0 ? (
          <p className="small muted">{t('feynman.noTopics')}</p>
        ) : (
          <>
            <label className="field">
              {t('feynman.topic')}
              <select className="input" value={nodeId} onChange={(e) => pick(e.target.value)}>
                {topics.map((x) => (
                  <option key={x.nodeId} value={x.nodeId}>
                    {x.course}
                    {x.weekNo !== null ? ` · ${t('feynman.week', { n: x.weekNo })}` : ''} · {x.title}
                  </option>
                ))}
              </select>
            </label>
            {topic && (
              <h2 style={{ margin: '12px 0 4px' }}>
                <MathText text={topic.title} />
              </h2>
            )}
            <p className="small muted" style={{ marginTop: 0 }}>
              {round === 1 ? t('feynman.prompt') : t('feynman.promptAgain', { n: round })}
            </p>
            <textarea
              className="input"
              rows={10}
              value={text}
              maxLength={MAX}
              placeholder={t('feynman.placeholder')}
              onChange={(e) => setText(e.target.value)}
              style={{ width: '100%', resize: 'vertical' }}
            />
            <div className="row" style={{ gap: 8, alignItems: 'center' }}>
              <span className="small dim">
                {text.length} / {MAX}
              </span>
              <div className="spacer" />
              <button className="btn primary" disabled={busy || text.trim().length < 40 || !nodeId} onClick={() => void explain()}>
                {busy ? t('feynman.listening') : t('feynman.explain')}
              </button>
            </div>
          </>
        )}
      </div>

      {heard && (
        <div className="card" style={{ marginTop: 12 }}>
          <div className="row" style={{ gap: 8, alignItems: 'center' }}>
            <span className={`pill${heard.verdict === 'clear' ? ' ok' : heard.verdict === 'almost' ? ' warn' : ' danger'}`}>{t(VERDICT[heard.verdict])}</span>
            <span className="small">{heard.encouragement}</span>
          </div>

          {heard.childQuestions.length > 0 && (
            <>
              <h3>{t('feynman.childAsks')}</h3>
              <ul>
                {heard.childQuestions.map((q, i) => (
                  <li key={i}>
                    <MathText text={q} />
                  </li>
                ))}
              </ul>
            </>
          )}

          {heard.gaps.length > 0 && (
            <>
              <h3>{t('feynman.gaps')}</h3>
              <ul>
                {heard.gaps.map((g, i) => (
                  <li key={i} style={{ marginBottom: 6 }}>
                    <span className="pill">{t(KIND[g.kind])}</span> <MathText text={g.what} />
                    <div className="small muted">
                      {t('feynman.reread')} <MathText text={g.reread} />
                    </div>
                  </li>
                ))}
              </ul>
            </>
          )}
          {!heard.sourced && <p className="small dim">{t('feynman.noSources')}</p>}

          {heard.simplify.length > 0 && (
            <>
              <h3>{t('feynman.simplify')}</h3>
              <ul>
                {heard.simplify.map((s, i) => (
                  <li key={i}>
                    <MathText text={s} />
                  </li>
                ))}
              </ul>
            </>
          )}

          <div className="row" style={{ marginTop: 8 }}>
            <button className="btn primary" onClick={again}>
              {heard.verdict === 'clear' ? t('feynman.againAnyway') : t('feynman.again')}
            </button>
          </div>
          <p className="small dim" style={{ marginBottom: 0 }}>{t('feynman.aiNote')}</p>
        </div>
      )}
    </div>
  );
}
