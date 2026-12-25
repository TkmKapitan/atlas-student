import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { noteSlug, outline, parseMarkdown, wordCount } from '@atlas/kernel/markdown';
import {
  api,
  ApiError,
  type NoteRow,
  type NoteDetailRow,
  type NoteGraphView,
  type TagCountRow,
  type DocumentRow,
} from '../api.ts';
import { Card, Pill, Empty } from '../ui.tsx';
import { NoteGraph } from './NoteGraph.tsx';
import { Reader } from '../reader.tsx';
import { RichEditor } from '../rich-editor.tsx';
import { CardEditor } from '../card-editor.tsx';
import type { CardDraft } from '../api.ts';
import { t, tp, serverSentences } from '../i18n.ts';
import { shareThis } from '../share-handoff.ts';
import { UNDONE_EVENT } from './Trash.tsx';

/**
 * Notes: a notebook, the book being read, and the map of what connects to what.
 *
 * Three panes. On the left the notes themselves — searched, filtered by tag, with the line a
 * search matched on rather than a list of titles that all look the same. In the middle either the
 * page of a textbook or the graph. On the right the note being written, which can be shown as
 * text, as it will be read, or both at once.
 *
 * The reader and the editor sit side by side on purpose: a student who has to leave the page to
 * write about it stops writing about it. Two ways to get something across — select text and send
 * it, which carries a quotation, or hold the clip key and drag a box, which crops that region out
 * of the rendered page. The crop happens here, in the browser, on the exact rendering the
 * rectangle was drawn over; storing the rectangle and re-cropping later breaks silently the first
 * time a document is re-rendered at a different scale.
 */
export function Notes({ notify, open: jumpTo }: { notify: (text: string, danger?: boolean) => void; open?: { id: string; n: number } }) {
  const [notes, setNotes] = useState<NoteRow[]>([]);
  const [everyNote, setEveryNote] = useState<NoteRow[]>([]);
  const [tags, setTags] = useState<TagCountRow[]>([]);
  const [search, setSearch] = useState('');
  const [tag, setTag] = useState<string | null>(null);
  const [openId, setOpenId] = useState<string | null>(null);
  const [detail, setDetail] = useState<NoteDetailRow | null>(null);
  const [graph, setGraph] = useState<NoteGraphView | null>(null);
  const [centre, setCentre] = useState<'read' | 'graph'>('read');
  const [deleted, setDeleted] = useState<{ id: string; title: string } | null>(null);

  const [documents, setDocuments] = useState<DocumentRow[]>([]);
  const [reading, setReading] = useState<DocumentRow | null>(null);
  const [page, setPage] = useState(1);

  const fail = useCallback(
    (e: unknown) => notify(e instanceof ApiError ? e.message : String(e), true),
    [notify],
  );

  // Kept in refs so the loader is a stable callback: it is called from effects, from saves and
  // from every button on the page, and a new function identity on each keystroke would restart
  // the effects that depend on it.
  const searchRef = useRef('');
  const tagRef = useRef<string | null>(null);

  const loadNotes = useCallback(async () => {
    try {
      const query: { search?: string; tag?: string } = {};
      const needle = searchRef.current.trim();
      if (needle) query.search = needle;
      if (tagRef.current) query.tag = tagRef.current;

      setNotes(await api.notes(query));
      setGraph(await api.noteGraph());
      setTags(await api.noteTags());
      // The unfiltered set, for suggesting a link while typing. What is on screen is a filtered
      // view; the names available to link to are not.
      setEveryNote(await api.notes({}));
    } catch (e) {
      fail(e);
    }
  }, [fail]);

  useEffect(() => {
    void loadNotes();
    void (async () => {
      try {
        setDocuments((await api.documents()).filter((d) => (d.pageCount ?? 0) > 0));
      } catch (e) {
        fail(e);
      }
    })();
  }, [fail, loadNotes]);

  const open = useCallback(
    async (id: string) => {
      try {
        setOpenId(id);
        setDetail(await api.note(id));
      } catch (e) {
        fail(e);
      }
    },
    [fail],
  );

  // Asked for from the search box.
  useEffect(() => {
    if (jumpTo) void open(jumpTo.id);
  }, [jumpTo?.id, jumpTo?.n, open]);

  const openSlug = useCallback(
    async (slug: string) => {
      try {
        const note = await api.noteBySlug(slug).catch(() => api.createNoteFromLink(slug));
        await loadNotes();
        await open(note.id);
      } catch (e) {
        fail(e);
      }
    },
    [fail, loadNotes, open],
  );

  const create = useCallback(async () => {
    try {
      const created = await api.createNote({ title: t('notes.untitled'), body: '' });
      await loadNotes();
      await open(created.id);
    } catch (e) {
      fail(e);
    }
  }, [fail, loadNotes, open]);

  const chooseTag = useCallback(
    (name: string | null) => {
      const next = name === null || tagRef.current === name.toLocaleLowerCase('tr')
        ? null
        : name.toLocaleLowerCase('tr');
      tagRef.current = next;
      setTag(next);
      void loadNotes();
    },
    [loadNotes],
  );

  /**
   * Delete a note and close it.
   *
   * The note is only hidden, so the bar that replaces it offers it back until another note is
   * deleted or the page is left. Leaving it open in the editor after deleting it — which is what
   * this screen used to do — looked exactly like the button had not worked.
   */
  const remove = useCallback(
    async (id: string, title: string) => {
      try {
        await api.deleteNote(id);
        setOpenId(null);
        setDetail(null);
        setDeleted({ id, title });
        await loadNotes();
      } catch (e) {
        fail(e);
      }
    },
    [fail, loadNotes],
  );

  const undoRemove = useCallback(async () => {
    if (!deleted) return;
    try {
      await api.restoreNote(deleted.id);
      setDeleted(null);
      // Brought back here: the desk's own Undo bar for the same deletion has nothing left to undo.
      window.dispatchEvent(new CustomEvent(UNDONE_EVENT));
      await loadNotes();
      await open(deleted.id);
    } catch (e) {
      fail(e);
    }
  }, [deleted, fail, loadNotes, open]);

  /** Append to whichever note is open, creating one if none is. */
  const appendToNote = useCallback(
    async (text: string, anchor?: Omit<Parameters<typeof api.anchorNote>[0], 'noteId'>) => {
      try {
        let id = openId;
        if (!id) {
          const created = await api.createNote({
            title: reading ? t('notes.notesOn', { file: reading.filename }) : t('notes.untitled'),
            body: '',
          });
          id = created.id;
        }

        const current = await api.note(id);
        const body = current.body.length > 0 ? `${current.body}\n\n${text}` : text;
        await api.updateNote(id, { body });
        if (anchor) await api.anchorNote({ ...anchor, noteId: id });

        setOpenId(id);
        setDetail(await api.note(id));
        await loadNotes();
        notify(t('notes.added_to_the_note'));
      } catch (e) {
        fail(e);
      }
    },
    [fail, loadNotes, notify, openId, reading],
  );

  return (
    <>
      <div className="page-head">
        <div>
          <h1>{t('notes.notes')}</h1>
          <div className="page-sub">
            {(graph ? serverSentences(graph.rationale.summary) : null) ??
              t('notes.write_about_what_you_read')}
          </div>
        </div>
        <div className="spacer" />
        <button className="btn primary" onClick={() => void create()}>{t('notes.new_note')}</button>
      </div>

      <div className={`notes-layout${centre === 'graph' ? ' graphing' : ''}`}>
        <div className="notes-list">
          <input
            className="input"
            placeholder={t('notes.search_notes')}
            value={search}
            onChange={(e) => {
              setSearch(e.target.value);
              searchRef.current = e.target.value;
              void loadNotes();
            }}
          />

          {tags.length > 0 && (
            <div className="row wrap" style={{ gap: 4 }}>
              {tags.slice(0, 24).map((t) => (
                <button
                  key={t.tag}
                  className={`tag-chip${tag === t.tag ? ' active' : ''}`}
                  onClick={() => chooseTag(t.tag)}
                >
                  #{t.label} <span className="muted">{t.count}</span>
                </button>
              ))}
              {tag && (
                <button className="btn small ghost" onClick={() => chooseTag(null)}>
                  {t('notes.clear')}
                </button>
              )}
            </div>
          )}

          {deleted && (
            <div className="row small note-deleted">
              <span>{t('notes.deleted', { title: deleted.title })}</span>
              <div className="spacer" />
              <button className="btn small" onClick={() => void undoRemove()}>{t('notes.undo')}</button>
              <button className="btn small ghost" onClick={() => setDeleted(null)}>{t('notes.dismiss')}</button>
            </div>
          )}

          {notes.length === 0 ? (
            <Empty>{search || tag ? t('notes.nothing_matches') : t('notes.no_notes_yet')}</Empty>
          ) : (
            <div className="list">
              {notes.map((note) => (
                <button
                  key={note.id}
                  className={`note-row${note.id === openId ? ' active' : ''}`}
                  onClick={() => void open(note.id)}
                >
                  <div className="row">
                    <strong>{note.title}</strong>
                    {note.pinned && <Pill>{t('notes.pinned')}</Pill>}
                  </div>
                  <div className="small" style={{ color: 'var(--dim)' }}>
                    {note.match ?? note.stub ?? t('notes.empty')}
                  </div>
                </button>
              ))}
            </div>
          )}

          {graph && graph.wanted.length > 0 && (
            <Card title={t('notes.linked_but_not_written')}>
              <p className="small muted" style={{ marginTop: 0 }}>
                {t('notes.a_reading_list_you_made')}
              </p>
              <div className="row wrap" style={{ gap: 6 }}>
                {graph.wanted.slice(0, 12).map((w) => (
                  <button key={w.slug} className="btn small" onClick={() => void openSlug(w.slug)}>
                    {w.label} ({w.referencedBy.length})
                  </button>
                ))}
              </div>
            </Card>
          )}
        </div>

        <div className="centre-pane">
          <div className="seg small" role="tablist" style={{ marginBottom: 8 }}>
            <button
              role="tab"
              aria-selected={centre === 'read'}
              className={`btn small${centre === 'read' ? ' on' : ''}`}
              onClick={() => setCentre('read')}
            >
              {t('notes.read')}
            </button>
            <button
              role="tab"
              aria-selected={centre === 'graph'}
              className={`btn small${centre === 'graph' ? ' on' : ''}`}
              onClick={() => setCentre('graph')}
            >
              {t('notes.graph')}
            </button>
          </div>

          {centre === 'read' ? (
            <Reader
              documents={documents}
              reading={reading}
              setReading={setReading}
              page={page}
              setPage={setPage}
              onQuote={(quote) =>
                void appendToNote(`> ${quote}\n>\n> — p. ${page}`, {
                  documentId: reading!.id,
                  pageNo: page,
                  kind: 'quote',
                  quote,
                })
              }
              onClip={(assetId, rect) =>
                void appendToNote(`![clip](${api.clipUrl(assetId)})\n*p. ${page}*`, {
                  documentId: reading!.id,
                  pageNo: page,
                  kind: 'clip',
                  rect,
                  mediaAssetId: assetId,
                })
              }
              notify={notify}
              fail={fail}
            />
          ) : graph ? (
            <NoteGraph
              graph={graph}
              focusId={openId}
              onOpen={(id) => void open(id)}
              onOpenSlug={(slug) => void openSlug(slug)}
            />
          ) : (
            <Empty>{t('notes.no_graph_yet')}</Empty>
          )}
        </div>

        <Editor
          detail={detail}
          everyNote={everyNote}
          onChange={setDetail}
          onSaved={() => void loadNotes()}
          onDelete={(id, title) => void remove(id, title)}
          onOpen={(id) => void open(id)}
          onOpenSlug={(slug) => void openSlug(slug)}
          onOpenTag={(name) => chooseTag(name)}
          onReload={() => {
            if (openId) void open(openId);
          }}
          notify={notify}
          fail={fail}
        />
      </div>
    </>
  );
}

// --- the editor --------------------------------------------------------------


function Editor({
  detail,
  everyNote,
  onChange,
  onSaved,
  onDelete,
  onOpen,
  onOpenSlug,
  onOpenTag,
  onReload,
  notify,
  fail,
}: {
  detail: NoteDetailRow | null;
  everyNote: NoteRow[];
  onChange: (d: NoteDetailRow) => void;
  onSaved: () => void;
  onDelete: (id: string, title: string) => void;
  onOpen: (id: string) => void;
  onOpenSlug: (slug: string) => void;
  onOpenTag: (tag: string) => void;
  onReload: () => void;
  notify: (text: string, danger?: boolean) => void;
  fail: (e: unknown) => void;
}) {
  const [dirty, setDirty] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [cardDraft, setCardDraft] = useState<CardDraft | null>(null);

  /**
   * Save a moment after typing stops.
   *
   * A student writing a note is not going to press a save button, and losing a paragraph because
   * they clicked another note is the kind of thing that makes people stop trusting an editor.
   */
  useEffect(() => {
    if (!detail || !dirty) return;
    if (timer.current) clearTimeout(timer.current);

    timer.current = setTimeout(() => {
      void (async () => {
        try {
          const saved = await api.updateNote(detail.id, { title: detail.title, body: detail.body });
          setDirty(false);
          onSaved();
          if (saved.relinked > 0) {
            // The one place this program edits text somebody else wrote. It says so.
            notify(
              tp('notes.renamed', saved.relinked),
            );
          }
        } catch (e) {
          fail(e);
        }
      })();
    }, 700);

    return () => {
      if (timer.current) clearTimeout(timer.current);
    };
  }, [detail, dirty, fail, notify, onSaved]);

  const edit = useCallback(
    (next: Partial<NoteDetailRow>) => {
      if (!detail) return;
      onChange({ ...detail, ...next });
      setDirty(true);
    },
    [detail, onChange],
  );

  // A second click confirms, and only for the note the first click was on.
  const detailId = detail?.id;
  useEffect(() => setConfirming(false), [detailId]);

  const headings = useMemo(() => (detail ? outline(parseMarkdown(detail.body)) : []), [detail]);

  if (!detail) {
    return (
      <div className="note-editor">
        <Empty>{t('notes.pick_a_note_or_start')}</Empty>
      </div>
    );
  }

  return (
    <div className="note-editor">
      <input
        className="input title-input"
        value={detail.title}
        onChange={(e) => edit({ title: e.target.value })}
      />

      <div className="row small">
        <div className="spacer" />
        <span className="muted">{t('notes.words', { body: wordCount(detail.body) })}</span>
        <button className="btn small ghost" title={t('share.thisNote')} onClick={() => shareThis({ ...(detail.courseId ? { courseId: detail.courseId } : {}), notes: [detail.id] })}>
          {t('share.button')}
        </button>
        <button
          className={`btn small ${confirming ? 'danger' : 'ghost'}`}
          title={t('notes.delete_this_note')}
          onClick={() => {
            if (!confirming) {
              setConfirming(true);
              return;
            }
            // A save still waiting to happen would write the note back after it was deleted.
            if (timer.current) clearTimeout(timer.current);
            setDirty(false);
            onDelete(detail.id, detail.title);
          }}
        >
          {confirming ? t('notes.delete_sure') : t('notes.delete')}
        </button>
      </div>

      {/* The note as it reads, written in place — the same editor as Study's notebook. A [[ offers
          the notes there are; a link or a #tag opens with a click. */}
      <RichEditor
        key={detail.id}
        value={detail.body}
        onChange={(next) => edit({ body: next })}
        fail={fail}
        linkTitles={everyNote.map((note) => note.title)}
        onOpenLink={(target) => onOpenSlug(noteSlug(target))}
        onOpenTag={onOpenTag}
        placeholder={t('notes.write_here_links_to_another')}
        onMakeCard={(markdown) => setCardDraft({ back: markdown, origin: 'note', courseId: detail.courseId, nodeId: detail.nodeId })}
      />
      {cardDraft && (
        <CardEditor draft={cardDraft} onClose={() => setCardDraft(null)} onSaved={() => notify(t('notes.card_added_it_is_in'))} notify={notify} />
      )}

      <div className="row small" style={{ color: 'var(--dim)' }}>
        <span>{dirty ? t('notes.saving') : t('notes.saved')}</span>
      </div>

      {headings.length > 1 && (
        <Card title={t('notes.outline')}>
          <div className="list">
            {headings.map((entry) => (
              <button
                key={entry.index}
                className="list-row outline-row"
                style={{ paddingLeft: 8 + (entry.level - 1) * 12 }}
                onClick={() => {
                  const heading = document.querySelectorAll<HTMLElement>(
                    '.note-editor .rich-page h1, .note-editor .rich-page h2, .note-editor .rich-page h3, .note-editor .rich-page h4, .note-editor .rich-page h5, .note-editor .rich-page h6',
                  )[entry.index];
                  if (heading) revealBelowToolbar(heading);
                }}
              >
                <span className="small">{entry.text}</span>
              </button>
            ))}
          </div>
        </Card>
      )}

      {detail.outbound.length > 0 && (
        <Card title={t('notes.links_out')}>
          <div className="row wrap" style={{ gap: 6 }}>
            {detail.outbound.map((link) => (
              <button
                key={link.slug}
                className={`btn small${link.id ? '' : ' ghost'}`}
                onClick={() => (link.id ? onOpen(link.id) : onOpenSlug(link.slug))}
              >
                {link.label}
                {!link.id && ' +'}
              </button>
            ))}
          </div>
        </Card>
      )}

      {detail.backlinks.length > 0 && (
        <Card title={t('notes.links_here')}>
          <div className="list">
            {detail.backlinks.map((back) => (
              <button key={back.id} className="backlink" onClick={() => onOpen(back.id)}>
                <strong className="small">{back.title}</strong>
                {back.context && <div className="small muted">{back.context}</div>}
              </button>
            ))}
          </div>
        </Card>
      )}

      {detail.unlinked.length > 0 && (
        <Card title={t('notes.mentioned_not_linked')}>
          <p className="small muted" style={{ marginTop: 0 }}>
            {t('notes.these_notes_talk_about_this')}
          </p>
          <div className="list">
            {detail.unlinked.map((mention) => (
              <div key={mention.id} className="mention">
                <button className="small link-like" onClick={() => onOpen(mention.id)}>
                  {mention.title}
                </button>
                <div className="small muted">{mention.context}</div>
                <button
                  className="btn small"
                  onClick={() =>
                    void (async () => {
                      try {
                        await api.linkMention(detail.id, mention.id);
                        onSaved();
                        onReload();
                        notify(t('notes.linkedFrom', { title: mention.title }));
                      } catch (e) {
                        fail(e);
                      }
                    })()
                  }
                >
                  {t('notes.link_it')}
                </button>
              </div>
            ))}
          </div>
        </Card>
      )}

      {detail.anchors.length > 0 && (
        <Card title={t('notes.from_the_book')}>
          <div className="list">
            {detail.anchors.map((anchor) => (
              <div key={anchor.id} className="list-row" style={{ alignItems: 'flex-start' }}>
                <span className="mono small">p. {anchor.pageNo}</span>
                <div style={{ marginLeft: 10, minWidth: 0 }}>
                  {anchor.kind === 'clip' && anchor.mediaAssetId ? (
                    <img className="clip-thumb" src={api.clipUrl(anchor.mediaAssetId)} alt={t('notes.clip')} />
                  ) : (
                    <span className="small">{anchor.quote ?? t('notes.the_page')}</span>
                  )}
                </div>
              </div>
            ))}
          </div>
        </Card>
      )}

      {detail.tags.length > 0 && (
        <div className="row wrap small" style={{ gap: 4 }}>
          {detail.tags.map((name) => (
            <button
              key={name}
              className="tag-chip"
              onClick={() => onOpenTag(name)}
              title={t('notes.showTagged', { name })}
            >
              #{name}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

/**
 * A heading chosen in the outline, brought to just under the editor's toolbar — scrollIntoView put
 * it behind the toolbar, with the lines under it hidden. First the note's own page scrolls the
 * heading to its top; then the screen, only if needed, so that it sits below the toolbar where the
 * toolbar sticks.
 */
function revealBelowToolbar(heading: HTMLElement): void {
  const main = heading.closest<HTMLElement>('.main');
  const bar = heading.closest('.rich')?.querySelector<HTMLElement>('.rich-bar') ?? null;
  let box = heading.parentElement;
  while (box && box !== main && !(/(auto|scroll)/.test(getComputedStyle(box).overflowY) && box.scrollHeight > box.clientHeight)) box = box.parentElement;
  if (box && box !== main) {
    const inside = bar && box.contains(bar) ? bar.offsetHeight : 0;
    box.scrollTop += heading.getBoundingClientRect().top - box.getBoundingClientRect().top - inside - 10;
  }
  if (!main) return;
  const m = main.getBoundingClientRect();
  const cover = bar && !(box && box !== main && box.contains(bar)) && getComputedStyle(bar).position === 'sticky' ? bar.offsetHeight : 0;
  const want = m.top + (parseFloat(getComputedStyle(main).paddingTop) || 0) + cover + 10;
  const top = heading.getBoundingClientRect().top;
  if (top < want || top > m.bottom - 60) main.scrollTop += top - want;
}
