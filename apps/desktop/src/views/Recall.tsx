import { useCallback, useEffect, useState } from 'react';
import { api, ApiError, type RecallData, type RecallEntry, type RecallTopic } from '../api.ts';
import { Card, Empty, Pill } from '../ui.tsx';
import { MathText } from '../math.tsx';
import { t as say, tp } from '../i18n.ts';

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
      if (!entry.marked) notify(say('recall.kept_no_model_could_read'));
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
      title={say('recall.blank_page')}
      action={
        data && data.recent.length > 0 ? (
          <button className="btn sm ghost" onClick={() => setShowRecent((v) => !v)}>{showRecent ? say('recall.hide_earlier_pages') : say('recall.earlierPages', { n: data.recent.length })}</button>
        ) : undefined
      }
    >
      <p className="small muted" style={{ marginTop: 0 }}>
        {say('recall.close_the_notes_and_write')}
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
            placeholder={say('recall.everything_you_remember_in_your')}
            onChange={(e) => setText(e.target.value)}
          />
          <div className="row" style={{ gap: 8, marginTop: 8 }}>
            <span className="small muted">{text.trim().length < 20 ? say('recall.a_few_sentences_at_least') : `${text.trim().split(/\s+/).length} words`}</span>
            <div className="spacer" />
            <button className="btn sm ghost" disabled={busy} onClick={() => { setWriting(null); setText(''); }}>{say('recall.cancel')}</button>
            <button className="btn sm primary" disabled={busy || text.trim().length < 20} onClick={() => void compare()}>
              {busy ? say('recall.reading_your_page') : say('recall.compare_with_the_pages')}
            </button>
          </div>
        </div>
      ) : !data ? (
        <Empty>{say('recall.loading')}</Empty>
      ) : data.topics.length === 0 ? (
        <Empty>{say('recall.nothing_has_rested_long_enough')}</Empty>
      ) : (
        <div className="list">
          {data.topics.slice(0, 6).map((t) => (
            <div key={t.nodeId} className="list-row">
              <div style={{ minWidth: 0 }}>
                <div><span className="mono small muted">{t.course}</span> {t.title}</div>
                <div className="small muted">
                  {t.weekNo !== null ? say('recall.weekTail', { week: t.weekNo }) : ''}{say('recall.lastWorked', { when: t.daysSince === 0 ? say('recall.yesterday') : tp('recall.daysAgo', t.daysSince) })}
                  {t.lastCoveredPct !== null ? say('recall.lastPageTail', { pct: t.lastCoveredPct }) : ''}
                </div>
              </div>
              <div className="spacer" />
              <button className="btn sm primary" style={{ flex: 'none', whiteSpace: 'nowrap' }} onClick={() => { setResult(null); setWriting(t); }}>{say('recall.write_it')}</button>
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
          <Pill tone={entry.coveredPct >= 70 ? 'ok' : entry.coveredPct >= 40 ? 'warn' : 'danger'}>{say('recall.of_it_was_on_your', { coveredPct: entry.coveredPct })}</Pill>
        ) : (
          <Pill>{say('recall.waiting_to_be_read')}</Pill>
        )}
        <span className="small muted">{new Date(entry.writtenAt).toLocaleDateString()}</span>
      </div>
      {open && (
        <>
          {!entry.marked && (
            <div className="row" style={{ gap: 8, marginTop: 6 }}>
              <span className="small muted">{say('recall.your_page_is_kept_it')}</span>
              <button className="btn sm" disabled={busy} onClick={onMark}>{busy ? '…' : say('recall.compare_now')}</button>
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
              <div className="small"><strong>{say('recall.stated_wrongly')}</strong></div>
              <ul>{entry.wrong.map((w, i) => <li key={i}><MathText text={w} /></li>)}</ul>
            </div>
          )}
          {entry.marked && !entry.grounded && (
            <div className="small muted">{say('recall.no_reading_with_a_text')}</div>
          )}
          {entry.marked && entry.ideas.some((i) => i.state !== 'have') && (
            <button className="btn sm" style={{ marginTop: 6 }} onClick={() => onStudy(entry.nodeId, null, entry.topic, 'read')}>{say('recall.read_the_missing_parts_again')}</button>
          )}
          <details className="small" style={{ marginTop: 6 }}>
            <summary className="muted">{say('recall.what_you_wrote')}</summary>
            <div className="recall-written"><MathText text={entry.written} /></div>
          </details>
        </>
      )}
    </div>
  );
}
