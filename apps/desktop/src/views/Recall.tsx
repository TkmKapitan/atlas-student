import { useCallback, useEffect, useState } from 'react';
import { api, ApiError, type RecallData, type RecallEntry, type RecallTopic } from '../api.ts';
import { Card, Empty, Pill } from '../ui.tsx';
import { MathText } from '../math.tsx';

/**
 * The blank page: a topic read a day or more ago, written out from memory with the notes closed,
 * then compared with what the pages say. What is missing from the page is what rereading hides.
 */
export function RecallCard({
  notify, onStudy,
}: {
  notify: (text: string, danger?: boolean) => void;
  onStudy: (nodeId: string, taskId: string | null, title: string, mode?: 'read' | 'test') => void;
}) {
  const [data, setData] = useState<RecallData | null>(null);
  const [writing, setWriting] = useState<RecallTopic | null>(null);
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<RecallEntry | null>(null);
  const [showRecent, setShowRecent] = useState(false);

  const load = useCallback(async () => {
    try {
      setData(await api.recall());
    } catch (e) {
      notify(e instanceof ApiError ? e.message : String(e), true);
    }
  }, [notify]);
  useEffect(() => void load(), [load]);

  const compare = async () => {
    if (!writing) return;
    setBusy(true);
    try {
      const entry = await api.saveRecall({ nodeId: writing.nodeId, written: text.trim() });
      setResult(entry);
      setWriting(null);
      setText('');
      if (!entry.marked) notify('Kept. No model could read it just now — it will be compared with the pages shortly.');
      await load();
    } catch (e) {
      notify(e instanceof ApiError ? e.message : String(e), true);
    } finally {
      setBusy(false);
    }
  };

  const markNow = async (entry: RecallEntry) => {
    setBusy(true);
    try {
      setResult(await api.markRecall(entry.id));
      await load();
    } catch (e) {
      notify(e instanceof ApiError ? e.message : String(e), true);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card
      title="Blank page"
      action={
        data && data.recent.length > 0 ? (
          <button className="btn sm ghost" onClick={() => setShowRecent((v) => !v)}>{showRecent ? 'Hide earlier pages' : `Earlier pages (${data.recent.length})`}</button>
        ) : undefined
      }
    >
      <p className="small muted" style={{ marginTop: 0 }}>
        Close the notes and write what you remember of a topic you read a day or more ago — the definitions, the theorems
        with their conditions, how the method goes. Then it is compared with the pages you read. Three minutes of this
        does more than rereading the chapter, because it shows exactly what is not there.
      </p>

      {writing ? (
        <div className="recall-write">
          <div className="row" style={{ gap: 8 }}>
            <span className="mono small muted">{writing.course}</span>
            <strong>{writing.title}</strong>
          </div>
          <textarea
            className="input"
            rows={10}
            autoFocus
            maxLength={12000}
            value={text}
            placeholder="Everything you remember — in your own words, Turkish or English. Formulas in $…$ if you like. Do not look anything up."
            onChange={(e) => setText(e.target.value)}
          />
          <div className="row" style={{ gap: 8, marginTop: 8 }}>
            <span className="small muted">{text.trim().length < 20 ? 'A few sentences at least.' : `${text.trim().split(/\s+/).length} words`}</span>
            <div className="spacer" />
            <button className="btn sm ghost" disabled={busy} onClick={() => { setWriting(null); setText(''); }}>Cancel</button>
            <button className="btn sm primary" disabled={busy || text.trim().length < 20} onClick={() => void compare()}>
              {busy ? 'Reading your page…' : 'Compare with the pages'}
            </button>
          </div>
        </div>
      ) : !data ? (
        <Empty>Loading…</Empty>
      ) : data.topics.length === 0 ? (
        <Empty>Nothing has rested long enough yet. A topic appears here the day after you read it.</Empty>
      ) : (
        <div className="list">
          {data.topics.slice(0, 6).map((t) => (
            <div key={t.nodeId} className="list-row">
              <div style={{ minWidth: 0 }}>
                <div><span className="mono small muted">{t.course}</span> {t.title}</div>
                <div className="small muted">
                  {t.weekNo !== null ? `Week ${t.weekNo} · ` : ''}last worked on {t.daysSince === 0 ? 'yesterday' : `${t.daysSince} day${t.daysSince === 1 ? '' : 's'} ago`}
                  {t.lastCoveredPct !== null ? ` · last page had ${t.lastCoveredPct}% of it` : ''}
                </div>
              </div>
              <div className="spacer" />
              <button className="btn sm primary" style={{ flex: 'none', whiteSpace: 'nowrap' }} onClick={() => { setResult(null); setWriting(t); }}>Write it</button>
            </div>
          ))}
        </div>
      )}

      {result && <RecallResult entry={result} busy={busy} onMark={() => void markNow(result)} onStudy={onStudy} />}

      {showRecent && data && (
        <div style={{ marginTop: 12 }}>
          {data.recent.map((entry) => (
            <RecallResult key={entry.id} entry={entry} busy={busy} onMark={() => void markNow(entry)} onStudy={onStudy} compact />
          ))}
        </div>
      )}
    </Card>
  );
}

const MARK: Record<string, string> = { have: '✓', partly: '~', missing: '✗' };

function RecallResult({
  entry, busy, onMark, onStudy, compact,
}: {
  entry: RecallEntry;
  busy: boolean;
  onMark: () => void;
  onStudy: (nodeId: string, taskId: string | null, title: string, mode?: 'read' | 'test') => void;
  compact?: boolean;
}) {
  const [open, setOpen] = useState(!compact);
  return (
    <div className="recall-result">
      <div className="row" style={{ gap: 8, cursor: compact ? 'pointer' : undefined }} onClick={() => compact && setOpen((v) => !v)}>
        <span className="mono small muted">{entry.course ?? ''}</span>
        <strong>{entry.topic}</strong>
        <div className="spacer" />
        {entry.marked && entry.coveredPct !== null ? (
          <Pill tone={entry.coveredPct >= 70 ? 'ok' : entry.coveredPct >= 40 ? 'warn' : 'danger'}>{entry.coveredPct}% of it was on your page</Pill>
        ) : (
          <Pill>waiting to be read</Pill>
        )}
        <span className="small muted">{new Date(entry.writtenAt).toLocaleDateString()}</span>
      </div>
      {open && (
        <>
          {!entry.marked && (
            <div className="row" style={{ gap: 8, marginTop: 6 }}>
              <span className="small muted">Your page is kept. It has not been compared with the pages yet.</span>
              <button className="btn sm" disabled={busy} onClick={onMark}>{busy ? '…' : 'Compare now'}</button>
            </div>
          )}
          {entry.ideas.length > 0 && (
            <ul className="recall-ideas">
              {entry.ideas.map((idea, i) => (
                <li key={i} className={idea.state}>
                  <span className="recall-mark">{MARK[idea.state]}</span>
                  <MathText text={idea.idea} />
                </li>
              ))}
            </ul>
          )}
          {entry.wrong.length > 0 && (
            <div className="recall-wrong">
              <div className="small"><strong>Stated wrongly</strong></div>
              <ul>{entry.wrong.map((w, i) => <li key={i}><MathText text={w} /></li>)}</ul>
            </div>
          )}
          {entry.marked && !entry.grounded && (
            <div className="small muted">No reading with a text layer was found for this topic, so the page was judged against the topic in general.</div>
          )}
          {entry.marked && entry.ideas.some((i) => i.state !== 'have') && (
            <button className="btn sm" style={{ marginTop: 6 }} onClick={() => onStudy(entry.nodeId, null, entry.topic, 'read')}>Read the missing parts again</button>
          )}
          <details className="small" style={{ marginTop: 6 }}>
            <summary className="muted">What you wrote</summary>
            <div className="recall-written"><MathText text={entry.written} /></div>
          </details>
        </>
      )}
    </div>
  );
}
