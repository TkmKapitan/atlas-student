import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { cardStore, dueNow, nextDue, preview, answer, syncCards, canUndo, undo, forecast, type PhoneCard, deleteCard, editCard } from './cards.ts';
import { clozeFront, clozeFull, hasCloze } from '@atlas/kernel/cloze';
import { deskBytes, deskPost, unreachable } from './link.ts';
import { Card, useDesk } from './DeskScreens.tsx';
import { MathText } from './math.tsx';
import { t, tp, serverText } from '../../desktop/src/i18n.ts';
import { useScopeLabel } from './scope.tsx';

/**
 * Flashcards on the phone: review what the pack holds (with or without the desk), and add a card —
 * a photo, a few words — when the desk can be reached, with its question suggested.
 */

const RATINGS = [
  { rating: 'again', label: 'Again' },
  { rating: 'hard', label: 'Hard' },
  { rating: 'good', label: 'Good' },
  { rating: 'easy', label: 'Easy' },
] as const;

/** A pack picture: only the data the desk inlined, exactly a PNG in base64. */
const PICTURE = /!\[[^\]\n]*\]\((data:image\/png;base64,[A-Za-z0-9+/=]+)\)/g;

/** A back as the phone shows it: its pictures, and its words with their mathematics. */
export function Back({ source }: { source: string }) {
  const parts: { kind: 'text' | 'image'; value: string }[] = [];
  let at = 0;
  for (const m of source.matchAll(PICTURE)) {
    if ((m.index ?? 0) > at) parts.push({ kind: 'text', value: source.slice(at, m.index) });
    parts.push({ kind: 'image', value: m[1] ?? '' });
    at = (m.index ?? 0) + m[0].length;
  }
  if (at < source.length) parts.push({ kind: 'text', value: source.slice(at) });
  return (
    <div className="flash-back">
      {parts.map((p, i) =>
        p.kind === 'image' ? (
          <img key={i} src={p.value} alt="" className="flash-picture" />
        ) : (
          <p key={i} className="flash-text">
            <MathText text={p.value.replace(/!\[[^\]\n]*\]\([^)]*\)/g, '(picture — at the desk)').replace(/\*\*|__|\+\+|~~|==|\{[^}\n]*\}|\{\/\}|\{:[^}\n]*\}/g, '').trim()} />
          </p>
        ),
      )}
    </div>
  );
}

/** The first picture a back carries, when the desk put it inside the pack. */
export const firstPicture = (back: string): string | null => /!\[[^\]\n]*\]\((data:image\/png;base64,[A-Za-z0-9+/=]+)\)/.exec(back)?.[1] ?? null;

/** A picture with parts of it covered: the question side of a card made from a clipped theorem. */
export function Masked({ src, masks }: { src: string; masks: NonNullable<PhoneCard['masks']> }) {
  return (
    <div className="masked">
      <img src={src} alt="" className="flash-picture" />
      {masks.map((m, i) => (
        <span key={i} className="mask" style={{ left: `${m.x * 100}%`, top: `${m.y * 100}%`, width: `${m.w * 100}%`, height: `${m.h * 100}%` }} />
      ))}
    </div>
  );
}

export function CardsScreen() {
  const [tab, setTab] = useState<'review' | 'add'>('review');
  return (
    <>
      <div className="row" style={{ gap: 6, marginBottom: 10 }}>
        <button className={`btn small${tab === 'review' ? ' primary' : ''}`} onClick={() => setTab('review')}>{t('m_cards.review')}</button>
        <button className={`btn small${tab === 'add' ? ' primary' : ''}`} onClick={() => setTab('add')}>{t('m_cards.add_a_card')}</button>
      </div>
      {tab === 'review' ? <Review /> : <AddCard onAdded={() => setTab('review')} />}
    </>
  );
}

function Review() {
  const store = useSyncExternalStore(cardStore.subscribe, cardStore.get);
  const [shown, setShown] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [, setTick] = useState(0);
  const shownAt = useRef(Date.now());

  // One course's cards, or all of them; and the cards put off for now, which wait at the back.
  const [course, setCourse] = useState('');
  const [skipped, setSkipped] = useState<string[]>([]);
  // The course chosen on Play holds here too; the list below can still change it for this review.
  const scopeLabel = useScopeLabel();
  useEffect(() => {
    setCourse(scopeLabel ?? '');
    setSkipped([]);
  }, [scopeLabel]);
  const courses = [...new Set(store.cards.map((c) => c.courseLabel ?? '').filter(Boolean))].sort();
  const inCourse = dueNow().filter((c) => course === '' || (c.courseLabel ?? '') === course);
  const queue = [
    ...inCourse.filter((c) => !skipped.includes(c.id)),
    ...skipped.map((id) => inCourse.find((c) => c.id === id)).filter((c): c is PhoneCard => c !== undefined),
  ];
  const current: PhoneCard | undefined = queue[0];
  const soon = current ? null : nextDue();

  // Editing the words of the card on screen.
  const [editing, setEditing] = useState<{ front: string; back: string | null } | null>(null);
  useEffect(() => setEditing(null), [current?.id]);
  const saveEdit = async () => {
    if (!current || !editing) return;
    setBusy(true);
    const result = await editCard(current.id, editing.front.trim(), editing.back === null ? null : editing.back.trim());
    setBusy(false);
    setMessage(result.ok ? serverText(result.message) : unreachable(result.message) ? t('m_cards.editingNeedsDesk') : serverText(result.message));
    if (result.ok) setEditing(null);
  };

  useEffect(() => {
    shownAt.current = Date.now();
    setShown(false);
  }, [current?.id, current?.dueAt]);
  useEffect(() => {
    if (soon === null) return;
    const t = setInterval(() => setTick((n) => n + 1), 15_000);
    return () => clearInterval(t);
  }, [soon]);

  // Deleting asks twice: the first tap arms the button, the second (on the same card) deletes.
  const [armed, setArmed] = useState<string | null>(null);
  useEffect(() => setArmed(null), [current?.id]);

  const sync = async () => {
    setBusy(true);
    const result = await syncCards();
    setMessage(result.ok ? serverText(result.message) : unreachable(result.message) ? t('m_cards.awayAnswersWait') : serverText(result.message));
    setBusy(false);
  };

  return (
    <>
      <div className="row small" style={{ gap: 8, marginBottom: 8 }}>
        <span>{t('m_cards.to_review', { queue: queue.length })}</span>
        {canUndo() && <button className="btn small" title={t('m_cards.take_the_last_answer_back')} onClick={() => undo()}>{t('m_cards.undo')}</button>}
        {store.queue.length > 0 && <span className="muted">{t('m_cards.answersWaitingLine', { answers: tp('m_cards.answersWaiting', store.queue.length) })}</span>}
        <span className="spacer" />
        <button className="btn small" disabled={busy} onClick={() => void sync()}>{busy ? '…' : t('m_cards.sync_cards')}</button>
      </div>
      {message && <p className="small muted">{message}</p>}
      {courses.length > 1 && (
        <select className="input" style={{ marginBottom: 8 }} value={course} onChange={(e) => { setCourse(e.target.value); setSkipped([]); }}>
          <option value="">{t('m_cards.all_courses')}</option>
          {courses.map((c) => (
            <option key={c} value={c}>{c}</option>
          ))}
        </select>
      )}
      {store.cards.length > 0 && (
        <p className="small muted" style={{ marginTop: 0 }}>
          {forecast().map((d) => `${d.label} ${d.due}`).join(' · ')}
        </p>
      )}

      {!current ? (
        <Card>
          {store.cards.length === 0 ? (
            <p>{t('m_cards.no_cards_on_the_phone')}</p>
          ) : soon ? (
            <p>{t('m_cards.the_cards_you_are_learning', { v: Math.max(1, Math.ceil((soon - Date.now()) / 60_000)) })}</p>
          ) : (
            <p><strong>{t('m_cards.done')}</strong> {t('m_cards.nothingElseDue')}</p>
          )}
        </Card>
      ) : (
        <>
          <div className="flash-card" onClick={() => !shown && setShown(true)}>
            <div className="small muted">
              {current.courseLabel ?? ''}{current.nodeLabel ? ` · ${current.nodeLabel.slice(0, 50)}` : ''}{current.state === 'new' ? t('m_cards.new') : ''}
            </div>
            <div className={`flash-front${shown && hasCloze(current.front) ? ' filled' : ''}`}>
              <MathText text={shown ? clozeFull(current.front) : clozeFront(current.front)} />
            </div>
            {!shown && (current.masks?.length ?? 0) > 0 && firstPicture(current.back) && (
              <Masked src={firstPicture(current.back)!} masks={current.masks ?? []} />
            )}
            {shown ? (
              current.back.trim() === clozeFull(current.front).trim() ? null : <Back source={current.back} />
            ) : (
              <p className="small muted" style={{ textAlign: 'center' }}>{t('m_cards.tap_to_see_the_answer')}</p>
            )}
          </div>
          {editing && (
            <div className="card" style={{ marginTop: 8 }}>
              <label className="small muted">{t('m_cards.question')}</label>
              <textarea className="input" rows={3} maxLength={2000} value={editing.front} onChange={(e) => setEditing({ ...editing, front: e.target.value })} />
              {editing.back !== null ? (
                <>
                  <label className="small muted">{t('m_cards.answer')}</label>
                  <textarea className="input" rows={5} maxLength={20000} value={editing.back} onChange={(e) => setEditing({ ...editing, back: e.target.value })} />
                </>
              ) : (
                <p className="small muted">{t('m_cards.the_answer_has_a_picture')}</p>
              )}
              <div className="row" style={{ gap: 6, justifyContent: 'flex-end' }}>
                <button className="btn small" onClick={() => setEditing(null)}>{t('m_cards.cancel')}</button>
                <button className="btn small primary" disabled={busy || editing.front.trim() === '' || editing.back?.trim() === ''} onClick={() => void saveEdit()}>{t('m_cards.save')}</button>
              </div>
            </div>
          )}
          <div className="row" style={{ justifyContent: 'flex-end', marginTop: 6, gap: 6 }}>
            {queue.length > 1 && (
              <button className="btn small" title={t('m_cards.not_now_to_the_back')} onClick={() => setSkipped((s) => [...s.filter((x) => x !== current.id), current.id])}>
                {t('m_cards.skip')}
              </button>
            )}
            {!editing && (
              <button className="btn small" onClick={() => setEditing({ front: current.front, back: /!\[[^\]\n]*\]\(/.test(current.back) ? null : current.back })}>
                {t('m_cards.edit')}
              </button>
            )}
            <button
              className={`btn small${armed === current.id ? ' danger' : ''}`}
              onClick={() => {
                if (armed !== current.id) {
                  setArmed(current.id);
                  return;
                }
                deleteCard(current.id);
                setArmed(null);
                setMessage(t('m_cards.card_deleted_at_the_desk'));
              }}
            >
              {armed === current.id ? t('m_cards.tap_again_to_delete') : t('m_cards.delete_card')}
            </button>
          </div>
          {shown && (
            <div className="flash-rate">
              {RATINGS.map((r) => {
                const when = preview(current)[r.rating];
                return (
                  <button key={r.rating} className={r.rating} onClick={() => answer(current, r.rating, Date.now() - shownAt.current)}>
                    <strong>{r.label}</strong>
                    <span>{when}</span>
                  </button>
                );
              })}
            </div>
          )}
        </>
      )}
    </>
  );
}

interface PhoneCourse {
  id: string;
  code: string | null;
  title: string;
}

/** A photo as a PNG no wider than 1280 px, which is what a card's picture is stored as. */
async function photoPng(file: File): Promise<Uint8Array<ArrayBuffer>> {
  const bitmap = await createImageBitmap(file);
  const scale = Math.min(1, 1280 / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(bitmap.width * scale);
  canvas.height = Math.round(bitmap.height * scale);
  canvas.getContext('2d')?.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close();
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'));
  if (!blob) throw new Error(t('m_cards.photoUnread'));
  return new Uint8Array(await blob.arrayBuffer());
}

function AddCard({ onAdded }: { onAdded: () => void }) {
  const courses = useDesk<PhoneCourse[]>('/api/mobile/courses', 'courses');
  const [courseId, setCourseId] = useState('');
  const [front, setFront] = useState('');
  const [backText, setBackText] = useState('');
  const [picture, setPicture] = useState<{ url: string; preview: string } | null>(null);
  const [suggestion, setSuggestion] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const frontRef = useRef<HTMLTextAreaElement>(null);

  /** Wrap what is selected in the front as a hidden part: the card then asks for exactly that. */
  const hideSelection = () => {
    const el = frontRef.current;
    if (!el || el.selectionStart === el.selectionEnd) {
      setMessage(t('m_cards.write_the_whole_sentence_as'));
      return;
    }
    const a = el.selectionStart;
    const b = el.selectionEnd;
    setFront(`${front.slice(0, a)}{{c::${front.slice(a, b)}}}${front.slice(b)}`);
  };

  const back = (): string => [backText.trim(), picture ? `![image](${picture.url})` : ''].filter(Boolean).join('\n\n');

  const say = (m: string) => setMessage(unreachable(m) ? t('m_cards.addedWhenDeskReached') : serverText(m));

  const takePhoto = async (file: File) => {
    setBusy(t('m_cards.sendingPicture'));
    try {
      const bytes = await photoPng(file);
      const sent = await deskBytes<{ mediaAssetId: string; url: string }>('/api/mobile/cards/image', bytes, 'card.png');
      if (!sent.ok || !sent.value) {
        say(sent.message);
        return;
      }
      setPicture({ url: sent.value.url, preview: URL.createObjectURL(file) });
    } catch (e) {
      setMessage(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(null);
    }
  };

  const suggest = async () => {
    if (!back()) return;
    setBusy(t('m_cards.writingQuestion'));
    const made = await deskPost<{ front: string }>('/api/mobile/cards/suggest', { back: back(), courseId: courseId || null });
    setBusy(null);
    if (made.ok && made.value) setSuggestion(made.value.front);
    else say(made.message);
  };

  const save = async () => {
    const text = front.trim() || suggestion?.trim() || '';
    // A sentence with a hidden part is its own answer.
    if (!text || (!back() && !hasCloze(text))) {
      setMessage(t('m_cards.a_card_needs_a_question'));
      return;
    }
    setBusy('Adding…');
    const made = await deskPost('/api/mobile/cards', { front: text, back: back(), origin: picture ? 'image' : 'manual', courseId: courseId || null });
    setBusy(null);
    if (!made.ok) {
      say(made.message);
      return;
    }
    setFront('');
    setBackText('');
    setPicture(null);
    setSuggestion(null);
    setMessage(t('m_cards.card_added_it_comes_with'));
    void syncCards();
    onAdded();
  };

  return (
    <Card title={t('m_cards.a_new_card')}>
      <label className="small muted">{t('m_cards.course')}</label>
      <select className="input" value={courseId} onChange={(e) => setCourseId(e.target.value)}>
        <option value="">{t('m_cards.no_course')}</option>
        {(courses.data ?? []).map((c) => (
          <option key={c.id} value={c.id}>{c.code ?? c.title}</option>
        ))}
      </select>

      <label className="small muted" style={{ marginTop: 10, display: 'block' }}>{t('m_cards.back_the_answer')}</label>
      <textarea className="input" rows={4} value={backText} maxLength={5000} placeholder={t('m_cards.words_a_formula_in_or')} onChange={(e) => setBackText(e.target.value)} />
      <label className="btn small" style={{ marginTop: 6 }}>
        📷 {picture ? t('m_cards.another_photo') : t('m_cards.add_a_photo')}
        <input type="file" accept="image/*" capture="environment" hidden onChange={(e) => {
          const file = e.target.files?.[0];
          e.target.value = '';
          if (file) void takePhoto(file);
        }} />
      </label>
      {picture && <img src={picture.preview} alt="" className="flash-picture" style={{ marginTop: 8 }} />}

      <label className="small muted" style={{ marginTop: 12, display: 'block' }}>{t('m_cards.front_the_question')}</label>
      <textarea ref={frontRef} className="input" rows={2} value={front} maxLength={2000} placeholder={suggestion ?? t('m_cards.your_question_or_a_whole')} onChange={(e) => setFront(e.target.value)} />
      {hasCloze(front) && <p className="small muted" style={{ margin: '4px 0 0' }}>Asks: <MathText text={clozeFront(front)} /></p>}
      <div className="row" style={{ gap: 6, marginTop: 6, flexWrap: 'wrap' }}>
        <button className="btn small" disabled={!!busy || !back()} onClick={() => void suggest()}>{t('m_cards.suggest')}</button>
        <button className="btn small" disabled={!!busy || !front} onMouseDown={(e) => e.preventDefault()} onClick={hideSelection}>{t('m_cards.hide_selection')}</button>
        {suggestion && !front && (
          <button className="btn small" onClick={() => setFront(suggestion)}>{t('m_cards.useSuggestion', { text: suggestion.slice(0, 60) })}{suggestion.length > 60 ? '…' : ''}</button>
        )}
      </div>

      <div className="row" style={{ marginTop: 12 }}>
        <span className="small muted">{busy ?? message ?? ''}</span>
        <span className="spacer" />
        <button className="btn primary" disabled={!!busy} onClick={() => void save()}>{t('m_cards.add_card')}</button>
      </div>
    </Card>
  );
}
