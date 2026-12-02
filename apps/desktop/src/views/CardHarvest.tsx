import { useCallback, useEffect, useState } from 'react';
import { api, ApiError, type HarvestView } from '../api.ts';
import { Card, Pill } from '../ui.tsx';
import { t as say, tp } from '../i18n.ts';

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
      notify(say('harvest.cardsFromMaterial', { line }));
      await load();
      onChanged();
    } catch (e) {
      notify(e instanceof ApiError ? e.message : String(e), true);
    } finally {
      setBusy(null);
    }
  };

  if (!view) return null;
  const weekLine = view.thisWeek.map((w) => `${w.course} ${say('common.weekN', { n: w.weekNo })}`).join(' · ');
  const pendingThisWeek = view.topics.filter((t) => t.pending && view.thisWeek.some((w) => w.course === t.course && w.weekNo === t.weekNo)).length;

  return (
    <Card
      title={say('harvest.made_for_you_from_your')}
      action={
        <div className="row" style={{ gap: 8 }}>
          <button className="btn sm primary" disabled={busy !== null || pendingThisWeek === 0} onClick={() => void run('week')}>
            {busy === 'week' ? say('harvest.reading_this_week') : pendingThisWeek === 0 ? say('harvest.this_week_is_done') : say('harvest.makeThisWeek', { topics: tp('harvest.topics', pendingThisWeek) })}
          </button>
          <button className="btn sm" disabled={busy !== null || view.pending === 0} onClick={() => void run('all')}>
            {busy === 'all' ? say('harvest.reading') : say('harvest.everythingWaiting', { n: view.pending })}
          </button>
        </div>
      }
    >
      <p className="small muted" style={{ marginTop: 0 }}>
        {say('harvest.for_every_topic_your_classes')}
      </p>
      <div className="row wrap" style={{ gap: 10 }}>
        <Pill tone="ok">{tp('harvest.inDeck', view.inDeck)}</Pill>
        <Pill>{say('harvest.of_topics_read', { pending: view.topics.length - view.pending, topics: view.topics.length })}</Pill>
        {view.pending > 0 && <Pill tone="warn">{say('harvest.waiting', { pending: view.pending })}</Pill>}
        {weekLine && <span className="small muted">{say('harvest.this_week', { weekLine: weekLine })}</span>}
        <div className="spacer" />
        <button className="btn sm ghost" onClick={() => setOpen((v) => !v)}>{open ? say('harvest.hide_topics') : say('harvest.by_topic')}</button>
      </div>
      {open && (
        <div className="list" style={{ marginTop: 12 }}>
          {view.topics.map((t) => (
            <div key={t.nodeId} className="list-row">
              <div style={{ minWidth: 0, flex: 1 }}>
                <div><span className="mono small muted">{t.course}</span> {t.title}</div>
                <div className="small muted">
                  {say('harvest.weekN', { weekNo: t.weekNo ?? '?' })} · {t.pending ? (t.lastAt ? say('harvest.new_material_since_the_last') : say('harvest.not_read_yet')) : t.lastOutcome ?? say('harvest.no_material_yet')}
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
                  {busy === t.nodeId ? say('harvest.reading') : say('harvest.make_cards')}
                </button>
              )}
            </div>
          ))}
        </div>
      )}
    </Card>
  );
}
