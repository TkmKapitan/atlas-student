import { firstPicture, MaskEditor } from './card-masks.tsx';
import type { CardMask } from './api.ts';
import { useEffect, useRef, useState } from 'react';
import { api, ApiError, type CardDraft, type CardRow, type Course, type Topic } from './api.ts';
import { RichEditor } from './rich-editor.tsx';
import { MathText } from './math.tsx';
import { clozeFront, clozeFull, hasCloze } from '@atlas/kernel/cloze';
import { t } from './i18n.ts';

/**
 * Making a card, or changing one.
 *
 * The back is what was captured, already filled in and still editable — a picture can be added, a
 * line changed. The front is the student's question: ATLAS offers one, written for this back (a
 * clipped picture is read first, on this computer), shown faintly in the empty field; Tab takes it,
 * typing ignores it, ↻ asks for another.
 */
export function CardEditor({
  draft,
  editing,
  onClose,
  onSaved,
  onDeleted,
  notify,
}: {
  /** A new card's makings. */
  draft?: CardDraft;
  /** An existing card, to change. */
  editing?: CardRow;
  onClose: () => void;
  onSaved: (card: CardRow) => void;
  /** Given when the card being edited may be deleted from here; called with its id once it is gone. */
  onDeleted?: (id: string) => void;
  notify: (text: string, danger?: boolean) => void;
}) {
  const [front, setFront] = useState(editing?.front ?? draft?.front ?? '');
  const [back, setBack] = useState(editing?.back ?? draft?.back ?? '');
  const [courseId, setCourseId] = useState<string | null>(editing?.courseId ?? draft?.courseId ?? null);
  const [nodeId, setNodeId] = useState<string | null>(editing?.nodeId ?? draft?.nodeId ?? null);
  const [courses, setCourses] = useState<Course[]>([]);
  const [topics, setTopics] = useState<Topic[]>([]);
  const [suggestion, setSuggestion] = useState<string | null>(null);
  const [suggesting, setSuggesting] = useState(false);
  const [offered, setOffered] = useState<string[]>([]);
  const [backText, setBackText] = useState<string | null>(draft?.backText ?? null);
  const [masks, setMasks] = useState<CardMask[]>(editing?.masks ?? []);
  const [masking, setMasking] = useState((editing?.masks.length ?? 0) > 0);
  const picture = firstPicture(back);
  const [saving, setSaving] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const frontRef = useRef<HTMLTextAreaElement | null>(null);

  useEffect(() => {
    void api.courses().then((list) => setCourses(list.filter((c) => !c.archived))).catch(() => undefined);
  }, []);
  useEffect(() => {
    if (!courseId) {
      setTopics([]);
      return;
    }
    void api.topics(courseId).then((list) => setTopics(list.filter((t) => t.nodeId !== null))).catch(() => setTopics([]));
  }, [courseId]);

  const suggest = async (avoid: string[] = offered) => {
    if (back.trim().length === 0) return;
    setSuggesting(true);
    try {
      const made = await api.suggestFront({
        back,
        backText,
        origin: draft?.origin ?? editing?.origin ?? 'manual',
        courseId,
        nodeId,
        sourceDocumentId: draft?.sourceDocumentId ?? editing?.sourceDocumentId ?? null,
        sourcePage: draft?.sourcePage ?? editing?.sourcePage ?? null,
        avoid,
      });
      setSuggestion(made.front);
      setOffered((o) => [...o, made.front].slice(-5));
      if (made.backText) setBackText(made.backText);
    } catch (e) {
      // No suggestion is fine: the student writes the front.
      setSuggestion(null);
      if (!(e instanceof ApiError) || e.status >= 500) notify(e instanceof Error ? e.message : String(e), true);
      else if (/picture could not be read/.test(e.message)) notify('The picture could not be read just now, so no question is suggested. Write the front, or press Suggest again in a moment.');
    } finally {
      setSuggesting(false);
    }
  };

  // A new card gets its suggestion at once; an edited one only when asked.
  useEffect(() => {
    if (!editing) void suggest([]);
    frontRef.current?.focus();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const save = async (another = false) => {
    const text = front.trim() || (suggestion ?? '').trim();
    if (!text) {
      notify('Write the front of the card, or press Tab to take the suggestion.', true);
      return;
    }
    // A sentence with a hidden part is its own answer: the back may stay empty.
    const filled = back.trim() ? back : hasCloze(text) ? clozeFull(text) : '';
    if (!filled.trim()) {
      notify('The back of the card is empty. (Or hide part of the front: select it and press "Hide selection".)', true);
      return;
    }
    setSaving(true);
    try {
      const saved = editing
        ? await api.updateCard(editing.id, { front: text, back: filled, courseId, nodeId, masks: picture ? masks : null })
        : await api.createCard({
            front: text,
            back: filled,
            backText,
            origin: draft?.origin ?? 'manual',
            courseId,
            nodeId,
            sourceDocumentId: draft?.sourceDocumentId ?? null,
            sourcePage: draft?.sourcePage ?? null,
            sourceRect: draft?.sourceRect ?? null,
            masks: picture && masks.length > 0 ? masks : null,
          });
      onSaved(saved);
      if (another) {
        setFront('');
        setBack('');
        setSuggestion(null);
        setOffered([]);
        setBackText(null);
        setMasks([]);
        setMasking(false);
      } else {
        onClose();
      }
    } catch (e) {
      notify(e instanceof ApiError ? e.message : String(e), true);
    } finally {
      setSaving(false);
    }
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
      if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
        e.preventDefault();
        void save();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  /** Wrap what is selected in the front as a hidden part: the card then asks for exactly that. */
  const hideSelection = () => {
    const el = frontRef.current;
    if (!el) return;
    const a = el.selectionStart;
    const b = el.selectionEnd;
    if (a === b) {
      notify('Write the whole sentence on the front, select the part to recall, then press this.', true);
      return;
    }
    setFront(`${front.slice(0, a)}{{c::${front.slice(a, b)}}}${front.slice(b)}`);
    el.focus();
  };

  const ghost = front.length === 0 ? (suggesting ? 'Writing a question for this…' : suggestion) : null;

  return (
    <div className="card-editor-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="card-editor" role="dialog" aria-label={editing ? 'Edit card' : 'New card'}>
        <div className="row" style={{ marginBottom: 8 }}>
          <strong>{editing ? 'Edit card' : 'New card'}</strong>
          <div className="spacer" />
          <button className="btn small ghost" title={t('cardeditor.close_esc')} onClick={onClose}>✕</button>
        </div>

        <label className="small muted">{t('cardeditor.front_the_question')}</label>
        <div className="card-front-wrap">
          {ghost && <div className="card-front-ghost">{ghost}</div>}
          <textarea
            ref={frontRef}
            className="input card-front"
            rows={2}
            maxLength={2000}
            value={front}
            onChange={(e) => setFront(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Tab' && !e.shiftKey && front.length === 0 && suggestion) {
                e.preventDefault();
                setFront(suggestion);
              }
            }}
          />
        </div>
        <div className="row small muted" style={{ gap: 8, marginTop: 4 }}>
          <span>{suggestion && front.length === 0 ? 'Tab takes the suggestion · or write your own' : front ? 'Your front' : ' '}</span>
          <div className="spacer" />
          <button className="btn small" title={t('cardeditor.fill_in_the_blank_write')} onMouseDown={(e) => e.preventDefault()} onClick={hideSelection}>
            {t('cardeditor.hide_selection')}
          </button>
          <button className="btn small" disabled={suggesting} title={t('cardeditor.another_suggestion')} onClick={() => void suggest()}>
            {suggesting ? '…' : '↻ Suggest'}
          </button>
        </div>
        {(front.includes('$') || hasCloze(front)) && (
          <div className="card-front-preview small"><MathText text={clozeFront(front)} /></div>
        )}

        <label className="small muted" style={{ marginTop: 10, display: 'block' }}>{t('cardeditor.back_what_you_captured')}</label>
        <div className="card-back-edit">
          <RichEditor value={back} onChange={setBack} placeholder={t('cardeditor.the_answer_a_clip_a')} fail={(e) => notify(e instanceof Error ? e.message : String(e), true)} />
        </div>

        {picture && (
          <div className="card-masks">
            <div className="row small" style={{ gap: 8 }}>
              <label className="row" style={{ gap: 6 }}>
                <input type="checkbox" checked={masking} onChange={(e) => {
                  setMasking(e.target.checked);
                  if (!e.target.checked) setMasks([]);
                }} />
                {t('cardeditor.cover_part_of_the_picture')}
              </label>
              {masking && <span className="muted">drag a box over what you must recall · click a box to uncover it{masks.length > 0 ? ` · ${masks.length} covered` : ''}</span>}
            </div>
            {masking && <MaskEditor src={picture} masks={masks} onChange={setMasks} />}
          </div>
        )}

        <div className="row wrap" style={{ gap: 8, marginTop: 10 }}>
          <select className="input" style={{ width: 'auto' }} value={courseId ?? ''} onChange={(e) => {
            setCourseId(e.target.value || null);
            setNodeId(null);
          }}>
            <option value="">{t('cardeditor.no_course')}</option>
            {courses.map((c) => (
              <option key={c.id} value={c.id}>{c.code ?? c.title}</option>
            ))}
          </select>
          <select className="input" style={{ width: 'auto', maxWidth: 320 }} value={nodeId ?? ''} disabled={!courseId} onChange={(e) => setNodeId(e.target.value || null)}>
            <option value="">{t('cardeditor.no_topic')}</option>
            {topics.map((t) => (
              <option key={t.id} value={t.nodeId ?? ''}>{t.weekNo ? `W${t.weekNo} · ` : ''}{t.title.slice(0, 70)}</option>
            ))}
          </select>
          <div className="spacer" />
          {editing && onDeleted && (
            <button
              className={`btn small ${confirmDelete ? 'danger' : 'ghost'}`}
              disabled={saving}
              title={t('cardeditor.delete_this_card_asks_once')}
              onClick={() => {
                if (!confirmDelete) {
                  setConfirmDelete(true);
                  return;
                }
                setSaving(true);
                void api
                  .deleteCard(editing.id)
                  .then(() => {
                    notify('Card deleted.');
                    onDeleted(editing.id);
                    onClose();
                  })
                  .catch((e: unknown) => notify(e instanceof Error ? e.message : String(e), true))
                  .finally(() => setSaving(false));
              }}
            >
              {confirmDelete ? 'Delete? Click again' : 'Delete card'}
            </button>
          )}
          {!editing && (
            <button className="btn small" disabled={saving} onClick={() => void save(true)}>{t('cardeditor.save_amp_another')}</button>
          )}
          <button className="btn small primary" disabled={saving} title={t('cardeditor.ctrl_enter')} onClick={() => void save()}>
            {saving ? 'Saving…' : editing ? 'Save' : 'Add card'}
          </button>
        </div>
      </div>
    </div>
  );
}
