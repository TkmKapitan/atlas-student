import { useCallback, useEffect, useRef, useState } from 'react';
import { api, ApiError, type CardDeck, type CardRating, type CardRow, type CardStats } from '../api.ts';
import { Card, Empty, Pill } from '../ui.tsx';
import { Markdown } from '../markdown.tsx';
import { MathText } from '../math.tsx';
import { CardEditor } from '../card-editor.tsx';
import { firstPicture, MaskedPicture } from '../card-masks.tsx';
import { HarvestPanel } from './CardHarvest.tsx';
import { clozeFront, clozeFull, hasCloze } from '@atlas/kernel/cloze';
import { t, tp, dateLocale, serverText, type Key } from '../i18n.ts';
import { play } from '../sound.ts';
import { CourseScope, useCourseScope } from '../scope.tsx';

/**
 * Flashcards: the decks (a course, its topics), the review, and the cards themselves.
 *
 * The review is a flashcard program's: the front, Space to see the back, then how well it came back
 * — Again, Hard, Good, Easy (1–4), each with when the card will be seen next. Cards in their
 * learning steps come back within the session when their minutes are up.
 */

type Tab = 'decks' | 'browse';
interface Scope {
  courseId?: string | null;
  nodeId?: string | null;
  label?: string;
  labelKey?: Key;
}

const RATINGS: { rating: CardRating; label: string; key: string }[] = [
  { rating: 'again', label: 'Again', key: '1' },
  { rating: 'hard', label: 'Hard', key: '2' },
  { rating: 'good', label: 'Good', key: '3' },
  { rating: 'easy', label: 'Easy', key: '4' },
];

export function Cards({
  notify, onChanged, find,
}: {
  notify: (text: string, danger?: boolean) => void;
  onChanged?: () => void;
  /** Words to look for in Browse — from the search box. */
  find?: { text: string; n: number };
}) {
  const [tab, setTab] = useState<Tab>(find ? 'browse' : 'decks');
  useEffect(() => {
    if (find) setTab('browse');
  }, [find?.n]);
  const [decks, setDecks] = useState<CardDeck[]>([]);
  const [summary, setSummary] = useState({ dueNow: 0, newLeft: 0 });
  const [reviewing, setReviewing] = useState<Scope | null>(null);
  const [making, setMaking] = useState(false);
  const [stats, setStats] = useState<CardStats | null>(null);
  const [scope] = useCourseScope();

  const fail = useCallback((e: unknown) => notify(e instanceof ApiError ? e.message : String(e), true), [notify]);
  const load = useCallback(async () => {
    try {
      const d = await api.cardDecks();
      void api.cardStats(scope).then(setStats).catch(() => undefined);
      setDecks(d.decks);
      setSummary({ dueNow: d.dueNow, newLeft: d.newLeft });
    } catch (e) {
      fail(e);
    }
  }, [fail, scope]);
  useEffect(() => {
    void load();
  }, [load]);

  if (reviewing) {
    return (
      <Review
        scope={reviewing}
        notify={notify}
        onDone={() => {
          setReviewing(null);
          void load();
          onChanged?.();
        }}
      />
    );
  }

  // With one course chosen, its decks only, and "review all" means all of that course.
  const shown = scope ? decks.filter((d) => d.courseId === scope) : decks;
  const courses = [...new Map(shown.map((d) => [d.courseId ?? 'none', d.courseLabel])).entries()];
  const scopeLabel = scope ? shown[0]?.courseLabel ?? null : null;
  const waiting = (d: CardDeck) => d.due + Math.min(d.fresh, summary.newLeft);
  // The count and the button follow the choice: a course with no decks has nothing due.
  const dueShown = scope ? shown.reduce((n, d) => n + d.due, 0) : summary.dueNow;
  const waitingShown = scope ? shown.reduce((n, d) => n + waiting(d), 0) : summary.dueNow + summary.newLeft;

  return (
    <div className="grid" style={{ gap: 14 }}>
      <div className="row wrap" style={{ gap: 8 }}>
        <h2 style={{ margin: 0 }}>{t('cards.cards')}</h2>
        <Pill tone={dueShown > 0 ? 'ok' : undefined}>{t('cards.due_2', { dueNow: dueShown })}</Pill>
        <span className="small muted">{t('cards.new_left_today', { newLeft: summary.newLeft })}</span>
        <div className="spacer" />
        <div className="seg" role="tablist">
          <button role="tab" aria-selected={tab === 'decks'} className={`btn small${tab === 'decks' ? ' on' : ''}`} onClick={() => setTab('decks')}>{t('cards.decks')}</button>
          <button role="tab" aria-selected={tab === 'browse'} className={`btn small${tab === 'browse' ? ' on' : ''}`} onClick={() => setTab('browse')}>{t('cards.browse')}</button>
        </div>
        <button className="btn small" onClick={() => setMaking(true)}>{t('cards.new_card')}</button>
        <button className="btn small primary" disabled={waitingShown === 0 || shown.length === 0} onClick={() => setReviewing(scope ? { courseId: scope, label: scopeLabel ?? '' } : { labelKey: 'cards.allCards' })}>
          {t('cards.review_all')}
        </button>
      </div>

      <CourseScope />

      {tab === 'decks' && <HarvestPanel notify={notify} onChanged={() => { void load(); onChanged?.(); }} />}
      {tab === 'decks' && stats && stats.total > 0 && <StatsPanel stats={stats} />}

      {tab === 'decks' && (
        <Card>
          {shown.length === 0 ? (
            <Empty>
              {t('cards.no_cards_yet_make_them')}
            </Empty>
          ) : (
            <>
              <div className="deck-row small muted">
                <span>{t('cards.deck')}</span>
                <span className="num">{t('cards.due')}</span>
                <span className="num">{t('cards.new')}</span>
                <span className="num">{t('cards.all')}</span>
                <span />
              </div>
              {courses.map(([key, label]) => {
                const rows = decks.filter((d) => (d.courseId ?? 'none') === key);
                const sum = rows.reduce((a, d) => ({ due: a.due + d.due, fresh: a.fresh + d.fresh, total: a.total + d.total }), { due: 0, fresh: 0, total: 0 });
                const courseId = key === 'none' ? null : key;
                return (
                  <div key={key}>
                    <div className="deck-row course">
                      <span>{label}</span>
                      <span className="num due">{sum.due}</span>
                      <span className="num new">{sum.fresh}</span>
                      <span className="num">{sum.total}</span>
                      <button className="btn small" disabled={sum.due + Math.min(sum.fresh, summary.newLeft) === 0} onClick={() => setReviewing({ courseId, label })}>{t('cards.review')}</button>
                    </div>
                    {rows.filter((d) => d.nodeId).map((d) => (
                      <div key={d.nodeId} className="deck-row">
                        <span className="small" style={{ paddingLeft: 16, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{d.nodeLabel}</span>
                        <span className="num due small">{d.due}</span>
                        <span className="num new small">{d.fresh}</span>
                        <span className="num small">{d.total}</span>
                        <button className="btn small ghost" disabled={waiting(d) === 0} onClick={() => setReviewing({ courseId: d.courseId, nodeId: d.nodeId, label: d.nodeLabel ?? label })}>{t('cards.review')}</button>
                      </div>
                    ))}
                  </div>
                );
              })}
            </>
          )}
        </Card>
      )}

      {tab === 'browse' && <Browse key={find?.n ?? 0} notify={notify} onChanged={() => void load()} initial={find?.text ?? ''} />}

      {making && (
        <CardEditor
          draft={{ back: '', origin: 'manual' }}
          onClose={() => setMaking(false)}
          onSaved={() => {
            notify(t('cards.card_added'));
            void load();
          }}
          notify={notify}
        />
      )}
    </div>
  );
}

/** How the deck is doing: the week ahead, what is being remembered, and the cards that keep failing. */
function StatsPanel({ stats }: { stats: CardStats }) {
  const most = Math.max(1, ...stats.forecast.map((d) => d.due));
  const weekday = (date: string, i: number): string => (i === 0 ? t('cards.today') : new Date(`${date}T12:00:00`).toLocaleDateString(dateLocale(), { weekday: 'short' }));
  return (
    <Card title={t('cards.the_week_ahead')}>
      <div className="card-stats">
        <div className="forecast" role="img" aria-label={t('cards.cards_due_on_each_of')}>
          {stats.forecast.map((d, i) => (
            <div key={d.date} className="forecast-day" title={tp('cards.dueCards', d.due)}>
              <span className="forecast-n">{d.due}</span>
              <span className="forecast-bar"><i style={{ height: `${Math.round((d.due / most) * 100)}%` }} /></span>
              <span className="forecast-label">{weekday(d.date, i)}</span>
            </div>
          ))}
        </div>
        <div className="card-facts small">
          <div><strong>{stats.reviewedToday}</strong>{t('cards.answeredToday')}{stats.streakDays > 1 ? t('cards.streakTail', { days: tp('cards.streakDays', stats.streakDays) }) : ''}</div>
          <div>
            {stats.retention.pct === null
              ? <span className="muted">{t('cards.remembered_not_enough_answers_yet')}</span>
              : <><strong>{stats.retention.pct}%</strong> {t('cards.rememberedOver30')} <span className="muted">{t('cards.of_about_90_is_the', { remembered: stats.retention.remembered, answers: stats.retention.answers })}</span></>}
          </div>
          <div className="muted">
            {t('cards.stateLine', {
              total: tp('cards.count', stats.total),
              fresh: tp('cards.newCount', stats.byState.new ?? 0),
              learning: tp('cards.learningCount', (stats.byState.learning ?? 0) + (stats.byState.relearning ?? 0)),
              learned: tp('cards.learnedCount', stats.byState.review ?? 0),
            })}
            {(stats.byState.suspended ?? 0) > 0 ? t('cards.suspendedTail', { suspended: tp('cards.suspendedCount', stats.byState.suspended ?? 0) }) : ''}
          </div>
        </div>
      </div>
      {stats.leeches.length > 0 && (
        <div className="leeches">
          <div className="small"><strong>{tp('cards.leeches', stats.leeches.length)}</strong>{' '}
            <span className="muted">{t('cards.the_card_is_the_problem')}</span>
          </div>
          {stats.leeches.slice(0, 5).map((l) => (
            <div key={l.id} className="small leech"><span className="mono muted">{l.lapses}×</span> <MathText text={l.front.length > 110 ? `${l.front.slice(0, 110)}…` : l.front} /></div>
          ))}
        </div>
      )}
    </Card>
  );
}

function Review({ scope, notify, onDone }: { scope: Scope; notify: (text: string, danger?: boolean) => void; onDone: () => void }) {
  const [queue, setQueue] = useState<CardRow[] | null>(null);
  const [shown, setShown] = useState(false);
  const [done, setDone] = useState(0);
  const [editing, setEditing] = useState<CardRow | null>(null);
  const [, setTick] = useState(0);
  const shownAt = useRef(Date.now());
  // The last card answered, for taking the answer back.
  const [last, setLast] = useState<{ id: string; rating: CardRating } | null>(null);

  const undo = async () => {
    if (!last) return;
    try {
      const card = await api.undoCardReview(last.id);
      setLast(null);
      setDone((n) => Math.max(0, n - 1));
      // Back to the front of the queue, as it was before the answer.
      setQueue((q) => [card, ...(q ?? []).filter((c) => c.id !== card.id)]);
    } catch (e) {
      notify(e instanceof ApiError ? e.message : String(e), true);
    }
  };

  useEffect(() => {
    void api
      .cardQueue({ courseId: scope.courseId ?? null, nodeId: scope.nodeId ?? null })
      .then((q) => setQueue(q.cards))
      .catch((e: unknown) => notify(e instanceof ApiError ? e.message : String(e), true));
  }, [notify, scope.courseId, scope.nodeId]);

  // The first card that is due; a card still in its minutes waits behind the others.
  const now = Date.now();
  const current = queue?.find((c) => c.state === 'new' || !c.dueAt || Date.parse(c.dueAt) <= now) ?? null;
  const waitingFor = queue && queue.length > 0 && !current ? queue.reduce((m, c) => Math.min(m, Date.parse(c.dueAt ?? '') || Infinity), Infinity) : null;

  useEffect(() => {
    if (waitingFor === null) return;
    const t = setInterval(() => setTick((n) => n + 1), 5000);
    return () => clearInterval(t);
  }, [waitingFor]);

  useEffect(() => {
    shownAt.current = Date.now();
    setShown(false);
  }, [current?.id]);

  const rate = async (rating: CardRating) => {
    if (!current) return;
    try {
      const after = await api.reviewCard(current.id, rating, Date.now() - shownAt.current);
      if (rating !== 'again') play('tick');
      setLast({ id: current.id, rating });
      setDone((n) => n + 1);
      setQueue((q) => {
        const rest = (q ?? []).filter((c) => c.id !== current.id);
        // Back within the session if it is due again within twenty minutes.
        if (after && after.dueAt && Date.parse(after.dueAt) - Date.now() <= 20 * 60_000 && after.state !== 'review') return [...rest, after];
        return rest;
      });
    } catch (e) {
      notify(e instanceof ApiError ? e.message : String(e), true);
    }
  };

  /** Not now: to the back of this session's queue, unanswered — nothing is recorded or rescheduled. */
  const skip = () => {
    if (!current) return;
    setQueue((q) => [...(q ?? []).filter((c) => c.id !== current.id), current]);
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (editing || (e.target instanceof HTMLElement && (e.target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName)))) return;
      if (current && e.key.toLowerCase() === 's' && !e.ctrlKey && !e.metaKey && !e.altKey) {
        e.preventDefault();
        skip();
        return;
      }
      if (last && ((e.key.toLowerCase() === 'z' && (e.ctrlKey || e.metaKey)) || e.key.toLowerCase() === 'u')) {
        e.preventDefault();
        void undo();
        return;
      }
      if (!current) return;
      if (!shown && (e.key === ' ' || e.key === 'Enter')) {
        e.preventDefault();
        setShown(true);
        return;
      }
      if (shown) {
        const r = RATINGS.find((x) => x.key === e.key) ?? (e.key === ' ' || e.key === 'Enter' ? RATINGS[2] : undefined);
        if (r) {
          e.preventDefault();
          void rate(r.rating);
        }
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  const left = queue?.length ?? 0;

  return (
    <div className="flash">
      <div className="row" style={{ marginBottom: 10, gap: 8 }}>
        <button className="btn small" onClick={onDone}>{t('cards.decks_2')}</button>
        <strong>{scope.labelKey ? t(scope.labelKey) : scope.label}</strong>
        <div className="spacer" />
        {last && (
          <button className="btn small ghost" title={t('cards.take_the_last_answer_back')} onClick={() => void undo()}>
            {t('cards.undo', { rating: last.rating })}</button>
        )}
        <span className="small muted">{t('cards.done_left', { done: done, left: left })}</span>
        {current && left > 1 && (
          <button className="btn small ghost" title={t('cards.not_now_to_the_back')} onClick={skip}>
            {t('cards.skip')}
          </button>
        )}
        {current && <button className="btn small ghost" title={t('cards.edit_this_card')} onClick={() => setEditing(current)}>✎</button>}
      </div>

      {queue === null ? (
        <Empty>{t('cards.loading')}</Empty>
      ) : !current ? (
        waitingFor !== null && Number.isFinite(waitingFor) ? (
          <Card>
            <p>{t('cards.the_cards_you_are_learning', { v: Math.max(1, Math.ceil((waitingFor - now) / 60_000)) })}</p>
            <div className="row" style={{ gap: 8 }}>
              <button className="btn small" onClick={() => setQueue((q) => (q ?? []).map((c) => ({ ...c, dueAt: new Date().toISOString() })))}>{t('cards.show_them_now')}</button>
              <button className="btn small primary" onClick={onDone}>{t('cards.done_for_now')}</button>
            </div>
          </Card>
        ) : (
          <Card>
            <p><strong>{t('cards.done')}</strong> {done > 0 ? tp('cards.reviewed', done) : t('cards.nothing_is_due_here_right')}</p>
            <button className="btn small primary" onClick={onDone}>{t('cards.back_to_the_decks')}</button>
          </Card>
        )
      ) : (
        <>
          <div className="flash-card">
            <div className="row small muted" style={{ gap: 6 }}>
              {current.courseLabel && <span>{serverText(current.courseLabel)}</span>}
              {current.nodeLabel && <span>· {current.nodeLabel.slice(0, 60)}</span>}
              <div className="spacer" />
              {current.state === 'new' && <Pill>{t('cards.new_2')}</Pill>}
            </div>
            <div className={`flash-front${shown && hasCloze(current.front) ? ' filled' : ''}`}>
              <MathText text={shown ? clozeFull(current.front) : clozeFront(current.front)} />
            </div>
            {!shown && current.masks.length > 0 && firstPicture(current.back) && (
              <MaskedPicture src={firstPicture(current.back)!} masks={current.masks} />
            )}
            {shown ? (
              <div className="flash-back">
                {current.back.trim() !== clozeFull(current.front).trim() && (
                  <Markdown source={current.back} math onOpenNote={() => undefined} onOpenTag={() => undefined} />
                )}
                {current.sourceFilename && (
                  <div className="flash-source">{t('cards.fromSource', { filename: current.sourceFilename })}{current.sourcePage ? t('cards.sourcePageTail', { page: current.sourcePage }) : ''}</div>
                )}
              </div>
            ) : (
              <button className="btn primary" style={{ alignSelf: 'center', marginTop: 'auto' }} onClick={() => setShown(true)}>
                {t('cards.showAnswer')} <span className="small muted">{t('cards.space')}</span>
              </button>
            )}
          </div>
          {shown && (
            <div className="flash-rate">
              {RATINGS.map((r) => (
                <button key={r.rating} className={r.rating} onClick={() => void rate(r.rating)} title={`${r.label} (${r.key})`}>
                  <strong>{r.label}</strong>
                  <span>{current.preview[r.rating]}</span>
                </button>
              ))}
            </div>
          )}
        </>
      )}

      {editing && (
        <CardEditor
          editing={editing}
          onClose={() => setEditing(null)}
          onSaved={(saved) => setQueue((q) => (q ?? []).map((c) => (c.id === saved.id ? { ...saved } : c)))}
          onDeleted={(id) => setQueue((q) => (q ?? []).filter((c) => c.id !== id))}
          notify={notify}
        />
      )}
    </div>
  );
}

function Browse({ notify, onChanged, initial }: { notify: (text: string, danger?: boolean) => void; onChanged: () => void; initial: string }) {
  const [query, setQuery] = useState(initial);
  const [cards, setCards] = useState<CardRow[]>([]);
  const [editing, setEditing] = useState<CardRow | null>(null);
  const [confirm, setConfirm] = useState<string | null>(null);
  const [scope] = useCourseScope();

  const load = useCallback(async () => {
    try {
      setCards((await api.cards({ ...(query.trim() ? { q: query.trim() } : {}), ...(scope ? { courseId: scope } : {}) })).cards);
    } catch (e) {
      notify(e instanceof ApiError ? e.message : String(e), true);
    }
  }, [notify, query, scope]);
  useEffect(() => {
    const t = setTimeout(() => void load(), 200);
    return () => clearTimeout(t);
  }, [load]);

  const act = async (work: () => Promise<unknown>) => {
    try {
      await work();
      await load();
      onChanged();
    } catch (e) {
      notify(e instanceof ApiError ? e.message : String(e), true);
    }
  };

  const due = (c: CardRow): string => {
    if (c.state === 'suspended') return t('cards.state.suspended');
    if (c.state === 'new') return t('cards.state.new');
    if (!c.dueAt) return '—';
    const days = Math.round((Date.parse(c.dueAt) - Date.now()) / 86_400_000);
    return days <= 0 ? t('cards.state.due') : t('time.inDays', { n: days });
  };

  return (
    <Card>
      <input className="input" style={{ width: 280, marginBottom: 10 }} placeholder={t('cards.search_the_cards')} value={query} onChange={(e) => setQuery(e.target.value)} />
      {cards.length === 0 ? (
        <Empty>{query ? t('cards.no_card_says_that') : t('cards.no_cards_yet')}</Empty>
      ) : (
        cards.map((c) => (
          <div key={c.id} className="card-list-row">
            <span className="front" title={t('cards.edit')} onClick={() => setEditing(c)}><MathText text={clozeFront(c.front)} /></span>
            <span className="small muted" style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{c.courseLabel ? serverText(c.courseLabel) : '—'}</span>
            <span className="small">{due(c)}</span>
            <span className="row" style={{ gap: 4 }}>
              <button className="btn sm ghost" onClick={() => void act(() => api.updateCard(c.id, { suspended: c.state !== 'suspended' }))}>
                {c.state === 'suspended' ? t('cards.unsuspend') : t('cards.suspend')}
              </button>
              <button
                className={`btn sm ${confirm === c.id ? 'danger' : 'ghost'}`}
                onClick={() => {
                  if (confirm !== c.id) {
                    setConfirm(c.id);
                    return;
                  }
                  setConfirm(null);
                  void act(() => api.deleteCard(c.id));
                }}
              >
                {confirm === c.id ? t('cards.delete') : t('cards.delete_2')}
              </button>
            </span>
          </div>
        ))
      )}
      {editing && (
        <CardEditor
          editing={editing}
          onClose={() => setEditing(null)}
          onSaved={() => void load()}
          onDeleted={() => void load()}
          notify={notify}
        />
      )}
    </Card>
  );
}
