import { useCallback, useEffect, useState } from 'react';
import { api, ApiError, type HarvestView } from '../api.ts';
import { Card, Pill } from '../ui.tsx';

/**
 * Cards ATLAS makes for you from each week's material: the lecturer's pages, the class photos and
 * your notes, topic by topic. A background job does it every two hours — the current week first —
 * and here it can be run now, for this week or for everything still waiting.
 */
export function HarvestPanel({ notify, onChanged }: { notify: (text: string, danger?: boolean) => void; onChanged: () => void }) {
  const [view, setView] = useState<HarvestView | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [open, setOpen] = useState(false);

  const load = useCallback(async () => {
    try {
      setView(await api.harvest());
    } catch {
      // The panel is a convenience; the deck works without it.
    }
  }, []);
  useEffect(() => void load(), [load]);

  const run = async (scope: 'week' | 'all') => {
    setBusy(scope);
    try {
      const { line } = await api.runHarvest(scope);
      notify(`Cards from your material: ${line}.`);
      await load();
      onChanged();
    } catch (e) {
      notify(e instanceof ApiError ? e.message : String(e), true);
    } finally {
      setBusy(null);
    }
  };

  if (!view) return null;
  const weekLine = view.thisWeek.map((w) => `${w.course} week ${w.weekNo}`).join(' · ');
  const pendingThisWeek = view.topics.filter((t) => t.pending && view.thisWeek.some((w) => w.course === t.course && w.weekNo === t.weekNo)).length;

  return (
    <Card
      title="Made for you from your material"
      action={
        <div className="row" style={{ gap: 8 }}>
          <button className="btn sm primary" disabled={busy !== null || pendingThisWeek === 0} onClick={() => void run('week')}>
            {busy === 'week' ? 'Reading this week…' : pendingThisWeek === 0 ? 'This week is done' : `Make this week’s (${pendingThisWeek} topic${pendingThisWeek === 1 ? '' : 's'})`}
          </button>
          <button className="btn sm" disabled={busy !== null || view.pending === 0} onClick={() => void run('all')}>
            {busy === 'all' ? 'Reading…' : `Everything waiting (${view.pending})`}
          </button>
        </div>
      }
    >
      <p className="small muted" style={{ marginTop: 0 }}>
        For every topic your classes have reached, ATLAS reads the pages of the lecturer’s notes for that week, the class
        photos filed under it and your own notes, and writes cards from them — definitions, theorems with their conditions,
        formulas, methods. Never a problem to solve: that is Practice. It runs by itself every two hours, the current week
        first; a topic is read again only when something new is added to it. The new cards come in at the day’s pace.
      </p>
      <div className="row wrap" style={{ gap: 10 }}>
        <Pill tone="ok">{view.inDeck} card{view.inDeck === 1 ? '' : 's'} in your deck</Pill>
        <Pill>{view.topics.length - view.pending} of {view.topics.length} topics read</Pill>
        {view.pending > 0 && <Pill tone="warn">{view.pending} waiting</Pill>}
        {weekLine && <span className="small muted">This week: {weekLine}</span>}
        <div className="spacer" />
        <button className="btn sm ghost" onClick={() => setOpen((v) => !v)}>{open ? 'Hide topics' : 'By topic'}</button>
      </div>
      {open && (
        <div className="list" style={{ marginTop: 12 }}>
          {view.topics.map((t) => (
            <div key={t.nodeId} className="list-row">
              <div style={{ minWidth: 0, flex: 1 }}>
                <div><span className="mono small muted">{t.course}</span> {t.title}</div>
                <div className="small muted">
                  Week {t.weekNo ?? '?'} · {t.pending ? (t.lastAt ? 'new material since the last read' : 'not read yet') : t.lastOutcome ?? 'no material yet'}
                  {t.cards > 0 ? ` · ${t.cards} made` : ''}
                </div>
              </div>
              {t.pending && (
                <button
                  className="btn sm"
                  disabled={busy !== null}
                  onClick={() => {
                    setBusy(t.nodeId);
                    void api
                      .harvestTopic(t.nodeId)
                      .then((r) => notify(`${t.title}: ${r.outcome}.`))
                      .catch((e) => notify(e instanceof ApiError ? e.message : String(e), true))
                      .finally(() => {
                        setBusy(null);
                        void load();
                        onChanged();
                      });
                  }}
                >
                  {busy === t.nodeId ? 'Reading…' : 'Make cards'}
                </button>
              )}
            </div>
          ))}
        </div>
      )}
    </Card>
  );
}
