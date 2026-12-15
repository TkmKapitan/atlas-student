import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { api, type CardMark, type CardMask, type DocumentRow, type NoteRow } from './api.ts';
import { Card, Pill, Empty } from './ui.tsx';
import { PdfPage, cropPagePng, findCardSpots, findInDocument, pageAspect, pageAspects, samePlace, scrollParent, type CardSpot, type LinkTarget } from './pdf.tsx';
import { t, tp } from './i18n.ts';
import { PomodoroButton } from './views/Pomodoro.tsx';

/**
 * The page reader.
 *
 * Lifted out of the notes screen so that studying and note-taking read the same way, off the same
 * component. They are the same act: the difference between "I am reading chapter 7" and "I am
 * making notes on chapter 7" is which pane the student is looking at, not which program they are
 * in — and two readers that drifted apart would have made that difference real.
 *
 * Two ways to get something off the page and into a note: select text and send it, which carries
 * a quotation, or hold the clip key and drag a box, which crops that region out of the rendered
 * page. The crop happens here, in the browser, against the exact rendering the rectangle was
 * drawn over. Storing the rectangle and re-cropping on read breaks silently the first time a
 * document is re-imported at a different scale, and a clip that quietly points at the wrong part
 * of a page is worse than a clip that is gone, because nothing says it moved.
 *
 * It reads the way a PDF reader does: a page at a time or as one long scroll, the arrow keys and
 * Page Up/Down to turn pages, a page number to jump to, zoom from the buttons or Ctrl+wheel, fit to
 * the width or to the whole page, and Ctrl+F to find words in the document.
 */

/** Where a reading goes on: a label for the student, and the move. */
export interface Continuation {
  readonly label: string;
  readonly go: () => void;
}

export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** The section being studied, when the reader was opened at one. */
export interface PageRange {
  first: number;
  last: number;
}

type ViewMode = 'page' | 'scroll';
type Source = HTMLCanvasElement | HTMLImageElement;

function remembered<T extends string | number>(key: string, fallback: T, ok: (v: string) => boolean): T {
  try {
    const v = localStorage.getItem(key);
    if (v === null || !ok(v)) return fallback;
    return (typeof fallback === 'number' ? Number(v) : v) as T;
  } catch {
    return fallback;
  }
}

function remember(key: string, value: string | number): void {
  try {
    localStorage.setItem(key, String(value));
  } catch {
    // not remembered
  }
}

/** Typing somewhere: the page keys belong to the text box then. */
/** The top of what can be seen of a scrolling element, in the window's coordinates. */
const viewTop = (box: HTMLElement): number =>
  box === document.scrollingElement || box === document.documentElement || box === document.body ? 0 : box.getBoundingClientRect().top;

const typing = (target: EventTarget | null): boolean =>
  target instanceof HTMLElement &&
  (/^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName) || target.isContentEditable || target.closest('[contenteditable=""], [contenteditable="true"], [role="textbox"]') !== null);

/**
 * One page's surface: the drawing, and the box dragged over it while clipping. Coordinates are the
 * page's own, scroll included, so a zoomed page clips what is under the box.
 */
function Surface({
  clipping,
  source,
  onFinish,
  className,
  children,
}: {
  clipping: boolean;
  source: () => Source | null;
  onFinish: (source: Source, rect: Rect) => void;
  className: string;
  children: ReactNode;
}) {
  const [drag, setDrag] = useState<{ from: { x: number; y: number }; to: { x: number; y: number } } | null>(null);
  const rect = useMemo<Rect | null>(() => {
    if (!drag) return null;
    return {
      x: Math.min(drag.from.x, drag.to.x),
      y: Math.min(drag.from.y, drag.to.y),
      width: Math.abs(drag.to.x - drag.from.x),
      height: Math.abs(drag.to.y - drag.from.y),
    };
  }, [drag]);
  const at = (e: React.MouseEvent<HTMLDivElement>) => {
    const box = e.currentTarget.getBoundingClientRect();
    return { x: e.clientX - box.left + e.currentTarget.scrollLeft, y: e.clientY - box.top + e.currentTarget.scrollTop };
  };
  return (
    <div
      className={`${className}${clipping ? ' clipping' : ''}`}
      onMouseDown={(e) => {
        if (!clipping) return;
        const p = at(e);
        setDrag({ from: p, to: p });
      }}
      onMouseMove={(e) => {
        if (drag) setDrag({ ...drag, to: at(e) });
      }}
      onMouseUp={() => {
        const s = source();
        if (s && rect && rect.width >= 8 && rect.height >= 8) onFinish(s, rect);
        setDrag(null);
      }}
    >
      {children}
      {rect && rect.width > 2 && <div className="clip-rect" style={{ left: rect.x, top: rect.y, width: rect.width, height: rect.height }} />}
    </div>
  );
}

/** A page in the long scroll: drawn only while near the screen, a sized space otherwise. */
function ScrollPage({
  reading,
  pageNo,
  isPdf,
  near,
  height,
  zoom,
  clipping,
  highlight,
  onFinish,
  onPdfError,
  slotRef,
  onLink,
  onLayout,
  marks,
  onMark,
}: {
  reading: DocumentRow;
  pageNo: number;
  isPdf: boolean;
  near: boolean;
  height: number;
  zoom: number;
  clipping: boolean;
  highlight: string;
  onFinish: (source: Source, rect: Rect) => void;
  onPdfError: (message: string) => void;
  slotRef: (el: HTMLDivElement | null) => void;
  onLink: (target: LinkTarget) => void;
  onLayout: () => void;
  marks: readonly CardMark[];
  onMark: (cardId: string, at: { x: number; y: number }) => void;
}) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const imageRef = useRef<HTMLImageElement | null>(null);
  /*
   * Drawn, or at least sized for drawing. Until then a page that has just come near keeps the
   * space it had: without it, the pages coming near above the view collapsed for a moment to an
   * empty strip, the book slid up under the reader, and a scroll landed pages further on.
   */
  const [sized, setSized] = useState(false);
  useEffect(() => {
    if (!near) setSized(false);
  }, [near]);
  const layout = useCallback(() => {
    setSized(true);
    onLayout();
  }, [onLayout]);
  return (
    <div className="page-slot" data-page={pageNo} ref={slotRef} style={!near ? { height } : isPdf && !sized ? { minHeight: height } : undefined}>
      {near && (
        <Surface clipping={clipping} source={() => canvasRef.current ?? imageRef.current} onFinish={onFinish} className="page-surface">
          {isPdf ? (
            <PdfPage documentId={reading.id} pageNo={pageNo} canvasRef={canvasRef} onError={onPdfError} zoom={zoom} highlight={highlight} onLink={onLink} onLayout={layout} marks={marks} onMark={onMark} />
          ) : (
            <img ref={imageRef} src={api.pageImageUrl(reading.id, pageNo)} alt={t('common.pageN', { n: pageNo })} draggable={false} style={{ width: `${zoom * 100}%`, maxWidth: 'none' }} />
          )}
        </Surface>
      )}
      <span className="page-slot-no">{pageNo}</span>
    </div>
  );
}

/** What a mark offers: its card's question, opening the card, taking its picture again. */
function MarkMenu({ menu, onEdit, onReclip, onClose }: { menu: { mark: CardMark; x: number; y: number }; onEdit: (() => void) | null; onReclip: () => void; onClose: () => void }) {
  return createPortal(
    <>
      <div style={{ position: 'fixed', inset: 0, zIndex: 109 }} onClick={onClose} />
      <div className="mark-menu" style={{ left: Math.max(8, menu.x), top: Math.max(8, menu.y) }} role="dialog" aria-label={t('reader.card_on_this_page')}>
        <div className="small muted">{t('reader.a_card_was_made_here')}</div>
        <div className="front">{menu.mark.front}</div>
        <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
          {onEdit && <button className="btn small primary" onClick={onEdit}>{t('reader.open_the_card')}</button>}
          <button className="btn small" title={t('reader.drag_a_new_box_on')} onClick={onReclip}>{t('reader.new_picture')}</button>
          <button className="btn small ghost" onClick={onClose}>{t('reader.close')}</button>
        </div>
      </div>
    </>,
    document.body,
  );
}

/**
 * The way back after following a link: a button floating over the bottom right of what can be
 * seen of the page, wherever the page has been scrolled to, with an × in its corner to dismiss it.
 * Drawn into the body, so no transformed or clipped panel around the reader can move or hide it.
 */
function BackChip({ anchor, page, onBack, onClose }: { anchor: () => HTMLElement | null; page: number; onBack: () => void; onClose: () => void }) {
  const [pos, setPos] = useState<{ right: number; bottom: number } | null>(null);
  useEffect(() => {
    let frame = 0;
    const place = () => {
      frame = 0;
      const el = anchor();
      if (!el) {
        setPos(null);
        return;
      }
      const r = el.getBoundingClientRect();
      const right = Math.max(12, window.innerWidth - Math.min(r.right, window.innerWidth) + 18);
      const bottom = Math.min(window.innerHeight - 64, Math.max(12, window.innerHeight - Math.min(r.bottom, window.innerHeight) + 18));
      setPos((old) => (old && old.right === right && old.bottom === bottom ? old : { right, bottom }));
    };
    const schedule = () => {
      if (!frame) frame = requestAnimationFrame(place);
    };
    place();
    window.addEventListener('scroll', schedule, true);
    window.addEventListener('resize', schedule);
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(schedule);
    const el = anchor();
    if (el) observer?.observe(el);
    return () => {
      window.removeEventListener('scroll', schedule, true);
      window.removeEventListener('resize', schedule);
      observer?.disconnect();
      if (frame) cancelAnimationFrame(frame);
    };
  }, [anchor]);
  if (!pos) return null;
  return createPortal(
    <div className="back-chip" style={{ right: pos.right, bottom: pos.bottom }}>
      <button className="back-chip-go" title={t('reader.back_to_where_the_link')} onClick={onBack}>
        {t('reader.back_to_p', { page: page })}
      </button>
      <button className="back-chip-close" aria-label={t('reader.close')} title={t('reader.close_stay_here')} onClick={onClose}>
        ×
      </button>
    </div>,
    document.body,
  );
}

export function Reader({
  documents,
  reading,
  setReading,
  page,
  setPage,
  onQuote,
  onClip,
  notify,
  fail,
  range = null,
  onDwell,
  clipRequest,
  onPageSeen,
  continuation,
  onCard,
  marksVersion = 0,
  onEditCard,
}: {
  documents: DocumentRow[];
  reading: DocumentRow | null;
  setReading: (d: DocumentRow | null) => void;
  page: number;
  setPage: (n: number) => void;
  onQuote: (quote: string) => void;
  onClip: (mediaAssetId: string, rect: Rect) => void;
  notify: (text: string, danger?: boolean) => void;
  fail: (e: unknown) => void;
  /** Highlighted as the section this reading is for. Navigation is never blocked by it. */
  range?: PageRange | null;
  /**
   * How long a page was actually on screen, reported when it is left.
   *
   * The only measure of reading effort that the student cannot simply assert, which is exactly
   * why the study session asks for it. Absent here, nothing is measured and nothing is claimed.
   */
  onDwell?: ((pageNo: number, ms: number) => void) | undefined;
  /**
   * Changed by a "clip" button elsewhere (the notebook's): the next box dragged on the page is
   * clipped, without holding C — the way a screenshot tool waits for one rectangle.
   */
  clipRequest?: number;
  /** A PDF page has been on screen a few seconds. */
  onPageSeen?: ((pageNo: number) => void) | undefined;
  /**
   * A reading that goes on in another file (or came from one): turning past the last page, or
   * before the first, goes there instead of stopping.
   */
  continuation?: { readonly next?: Continuation | null; readonly previous?: Continuation | null } | undefined;
  /**
   * A flashcard from the page: the selected words, or — with nothing selected — the next box
   * dragged on the page, as a picture. Absent: no card button.
   */
  onCard?: ((made: { kind: 'quote'; text: string; page: number; documentId: string } | { kind: 'clip'; mediaAssetId: string; page: number; documentId: string; rect: CardMask; text?: string }) => void) | undefined;
  /** Changed when a card was saved or removed elsewhere, so the marks on the pages are read again. */
  marksVersion?: number;
  /** A mark was asked to open its card. Absent: the marks offer only a new picture. */
  onEditCard?: ((cardId: string) => void) | undefined;
}) {
  const [zoom, setZoomState] = useState(() => remembered<number>('atlas.reader.zoom', 1, (v) => Number(v) >= 0.25 && Number(v) <= 5));
  const setZoom = (next: number) => {
    const z = Math.round(Math.min(5, Math.max(0.25, next)) * 100) / 100;
    holdUntil.current = Date.now() + 2500;
    setZoomState(z);
    remember('atlas.reader.zoom', z);
  };
  // The long scroll unless the student chose a page at a time: it is how a PDF is read everywhere
  // else, and the first thing a new reader tries is the wheel.
  const [mode, setModeState] = useState<ViewMode>(() => remembered<ViewMode>('atlas.reader.mode', 'scroll', (v) => v === 'page' || v === 'scroll'));
  const setMode = (next: ViewMode) => {
    setModeState(next);
    remember('atlas.reader.mode', next);
  };
  const [armed, setArmed] = useState(false);
  /** The box being dragged is for a card, not for the note. */
  const [forCard, setForCard] = useState(false);
  /**
   * The places on this document's pages that are already cards, drawn as marks: seen as done, not
   * turned into a second card, and opened with a click. Only where cards are made from the reader.
   */
  const [marks, setMarks] = useState<CardMark[]>([]);
  const [marksRead, setMarksRead] = useState(0);
  const [markMenu, setMarkMenu] = useState<{ mark: CardMark; x: number; y: number } | null>(null);
  /** The card whose picture the next box replaces. */
  const [reclipFor, setReclipFor] = useState<string | null>(null);
  /**
   * Card spots: the definitions, theorems and the like on the pages being read that have no card
   * yet — found from the page's own text and where it sits, so the card is a picture of the book
   * exactly as it prints it. Also the answer to "which cards am I missing here?".
   */
  const [spots, setSpots] = useState<{ pages: string; list: CardSpot[] } | null>(null);
  const [spotBusy, setSpotBusy] = useState<string | null>(null);
  /** "Make all" for more than a handful asks once more: each one is a page drawn and a model asked. */
  const [confirmAll, setConfirmAll] = useState(false);
  const readingId = reading?.id ?? null;
  useEffect(() => setReclipFor(null), [readingId]);
  useEffect(() => {
    if (!readingId || !onCard) {
      setMarks([]);
      return;
    }
    let live = true;
    void api.cardMarks(readingId).then((m) => live && setMarks(m)).catch(() => live && setMarks([]));
    return () => {
      live = false;
    };
    // onCard's identity changes every render; whether it is given is what matters.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [readingId, marksVersion, marksRead, onCard !== undefined]);
  const spotPages = (): number[] => {
    const total = reading?.pageCount ?? 0;
    const from = range ? range.first : Math.max(1, page - 2);
    const to = range ? Math.min(range.last, range.first + 59) : Math.min(total, page + 8);
    return Array.from({ length: Math.max(0, to - from + 1) }, (_, i) => from + i);
  };
  const scanSpots = async () => {
    if (!reading) return;
    const pageList = spotPages();
    setSpotBusy(t('reader.lookingThroughPages'));
    try {
      const found = await findCardSpots(reading.id, pageList);
      const fresh = found.filter((s) => !marks.some((m) => m.page === s.page && samePlace(m.rect, s.rect))).slice(0, 300);
      setConfirmAll(false);
      setSpots({ pages: pageList.length > 0 ? `pp. ${pageList[0]}–${pageList[pageList.length - 1]}` : '', list: fresh });
    } catch (e) {
      fail(e);
    } finally {
      setSpotBusy(null);
    }
  };
  /** One spot as a picture, uploaded: what a card's back is made of. */
  const spotPicture = async (spot: CardSpot) => {
    if (!reading) return null;
    const cut = await cropPagePng(reading.id, spot.page, spot.rect);
    if (!cut) return null;
    return api.uploadClip(cut.png, { width: cut.width, height: cut.height });
  };
  /** One spot into the card editor, its question suggested from its words. */
  const spotToEditor = async (spot: CardSpot) => {
    if (!reading || !onCard) return;
    try {
      const stored = await spotPicture(spot);
      if (!stored) throw new Error(t('reader.notDrawn'));
      onCard({ kind: 'clip', mediaAssetId: stored.mediaAssetId, page: spot.page, documentId: reading.id, rect: spot.rect, text: spot.text });
      setSpots((s) => (s ? { ...s, list: s.list.filter((x) => x !== spot) } : s));
    } catch (e) {
      fail(e);
    }
  };
  /** Every spot made into a card without stopping: picture, a suggested question, saved. */
  const spotsToCards = async () => {
    if (!reading || !spots) return;
    let made = 0;
    const left: CardSpot[] = [];
    for (const [i, spot] of spots.list.entries()) {
      setSpotBusy(t('reader.makingCard', { i: i + 1, total: spots.list.length }));
      try {
        const stored = await spotPicture(spot);
        if (!stored) throw new Error(t('reader.notDrawn'));
        const back = `![clip](${api.clipUrl(stored.mediaAssetId)})`;
        const draft = { back, backText: spot.text, origin: 'clip' as const, courseId: reading.courseId, sourceDocumentId: reading.id, sourcePage: spot.page };
        const front = await api
          .suggestFront(draft)
          .then((s) => s.front.trim())
          .catch(() => '');
        await api.createCard({ ...draft, front: front || `State ${spot.name}.`, sourceRect: spot.rect });
        made += 1;
      } catch {
        left.push(spot);
      }
    }
    setSpotBusy(null);
    setSpots((s) => (s ? { ...s, list: left } : s));
    setMarksRead((n) => n + 1);
    notify(left.length === 0 ? t('reader.cardsMade', { cards: tp('reader.cards', made) }) : t('reader.madeSome', { made, left: left.length }), left.length > 0);
  };
  const openMark = useCallback(
    (cardId: string, at: { x: number; y: number }) => {
      const mark = marks.find((m) => m.cardId === cardId);
      if (mark) setMarkMenu({ mark, x: Math.min(at.x, window.innerWidth - 340), y: Math.min(at.y + 8, window.innerHeight - 160) });
    },
    [marks],
  );
  useEffect(() => {
    if (!markMenu) return;
    const close = (e: KeyboardEvent) => e.key === 'Escape' && setMarkMenu(null);
    window.addEventListener('keydown', close);
    return () => window.removeEventListener('keydown', close);
  }, [markMenu]);
  const clipping = armed;
  const [pageInput, setPageInput] = useState(String(page));
  const [query, setQuery] = useState('');
  const [found, setFound] = useState('');
  const [finding, setFinding] = useState<string | null>(null);
  const findToken = useRef(0);
  const findRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => setPageInput(String(page)), [page]);

  useEffect(() => {
    if (clipRequest !== undefined && clipRequest > 0) setArmed(true);
  }, [clipRequest]);

  useEffect(() => {
    if (!armed) return;
    const cancel = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setArmed(false);
        setForCard(false);
        setReclipFor(null);
      }
    };
    window.addEventListener('keydown', cancel);
    return () => window.removeEventListener('keydown', cancel);
  }, [armed]);
  const [pageNotes, setPageNotes] = useState<NoteRow[]>([]);
  const imageRef = useRef<HTMLImageElement | null>(null);

  /**
   * Stable across renders, on purpose: `PdfPage` re-opens the document whenever this identity
   * changes, and a new function every render would restart it on every keystroke elsewhere on
   * the page — pointlessly on a good day, and in a loop if the render it triggered ever failed
   * and called this again.
   */
  const onPdfError = useCallback(
    (message: string) => notify(t('reader.pageWouldNotRender', { message }), true),
    [notify],
  );
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  const pages = reading?.pageCount ?? 0;

  /**
   * A PDF is drawn from the file; anything else is served as a page image.
   *
   * The two paths exist because the two kinds of document arrive differently. A textbook is a
   * PDF with a text layer and no pictures of pages; a photographed page of handwriting is a
   * picture with no text until the reader has been over it. Neither can be rendered the other's
   * way, and pretending otherwise gives a broken image for half the library.
   */
  const isPdf = reading !== null && /pdf/i.test(reading.mime);

  const go = useCallback((n: number) => {
    if (pages > 0 && n > pages && continuation?.next) {
      continuation.next.go();
      return;
    }
    if (n < 1 && continuation?.previous) {
      continuation.previous.go();
      return;
    }
    if (pages > 0) setPage(Math.min(pages, Math.max(1, Math.round(n))));
  }, [continuation, pages, setPage]);

  /*
   * A page at a time: turned by a button, a key or the bar under the page. The new page is shown
   * from its top, the way a book's next page starts at its top — so when the top of the page has
   * been scrolled up out of sight (the student read down to the bottom), it is brought back into
   * view, and only that far. Nothing moves when it is already in sight.
   */
  const viewRef = useRef<HTMLDivElement | null>(null);
  const turnPage = useCallback(
    (to: number) => {
      go(to);
      const view = viewRef.current;
      if (!view || view.classList.contains('page-scroll')) return;
      const box = scrollParent(view);
      const above = view.getBoundingClientRect().top - viewTop(box);
      if (above < 0) box.scrollTop += above - 8;
    },
    [go],
  );

  useEffect(() => {
    if (!reading) return;
    void (async () => {
      try {
        setPageNotes(await api.pageNotes(reading.id, page));
      } catch {
        setPageNotes([]);
      }
    })();
  }, [reading, page]);

  /**
   * Time on the page, reported when the page is left or the reader closes.
   *
   * Refs rather than state: the cleanup runs with the values from the render that set it up, and
   * a state variable read in there would be whatever it was when this page was opened — which for
   * the timestamp is right and for the callback is stale.
   */
  const dwellRef = useRef(onDwell);
  dwellRef.current = onDwell;

  useEffect(() => {
    if (!reading) return;
    const openedAt = Date.now();
    const at = page;
    return () => {
      const ms = Date.now() - openedAt;
      // Under two seconds is paging through to find something, not reading it.
      if (ms >= 2000) dwellRef.current?.(at, ms);
    };
  }, [reading, page]);

  const seenRef = useRef(onPageSeen);
  seenRef.current = onPageSeen;
  useEffect(() => {
    if (!reading || !isPdf) return;
    const timer = setTimeout(() => seenRef.current?.(page), 4000);
    return () => clearTimeout(timer);
  }, [reading, page, isPdf]);

  /*
   * C, pressed once, does what the Clip button does: the box is then dragged with the key let go.
   * It used to be held down while dragging, and a laptop's touchpad stops working while a key is
   * held (the system takes it for a palm resting while typing), so the box could not be drawn at
   * all. C again, Esc, or a finished box turns it off.
   *
   * Typing a C is never taken for it:
   * - not in any box that takes text (a note, Ask, the find box, a card's back), wherever the
   *   cursor is — the focused element is checked as well as the key's target;
   * - not while another part of the window has the focus: only when the reader itself has it, or
   *   nothing does (after a click on the page);
   * - not with Ctrl, Alt, AltGr or Cmd, and not while an input method is composing;
   * - and a C that was the first letter of a word typed where nothing takes text ("Calculus") is
   *   let go of at the next letter: words, not a clip.
   */
  const armedByKey = useRef(false);
  useEffect(() => {
    if (!armed) armedByKey.current = false;
  }, [armed]);
  useEffect(() => {
    const down = (e: KeyboardEvent) => {
      if (e.ctrlKey || e.metaKey || e.altKey || e.isComposing) return;
      const active = document.activeElement;
      if (typing(e.target) || typing(active)) return;
      const key = e.key.length === 1 ? e.key.toLocaleLowerCase('en') : '';
      if (key === 'c') {
        if (e.repeat) return;
        const reader = readerRef.current;
        if (!reader || reader.offsetParent === null) return; // not on screen
        if (active && active !== document.body && !reader.contains(active)) return;
        setForCard(false);
        setReclipFor(null);
        setArmed((was) => {
          armedByKey.current = !was;
          return !was;
        });
        return;
      }
      if (armedByKey.current && /^\p{L}$/u.test(key)) {
        armedByKey.current = false;
        setArmed(false);
      }
    };
    window.addEventListener('keydown', down);
    return () => window.removeEventListener('keydown', down);
  }, []);

  // --- the long scroll ----------------------------------------------------------------------

  const scrollRef = useRef<HTMLDivElement | null>(null);
  const slots = useRef(new Map<number, HTMLDivElement>());
  const [near, setNear] = useState<ReadonlySet<number>>(new Set([page]));
  const [aspect, setAspect] = useState(1.414);
  /*
   * Every page's own shape (height over width). A page not drawn yet keeps the space of its own
   * shape, not page 1's: with a half-height page in between, a jump to page 7 landed on page 6 once
   * the smaller page drew and the book above shrank.
   */
  const [aspects, setAspects] = useState<readonly number[] | null>(null);
  const [boxWidth, setBoxWidth] = useState(700);
  /** The page the scroll itself last reported, so following it does not scroll back. */
  const scrolledTo = useRef<number | null>(null);

  useEffect(() => {
    if (!reading || !isPdf) return;
    let live = true;
    setAspects(null);
    void pageAspect(reading.id, 1).then((a) => live && setAspect(a)).catch(() => undefined);
    void pageAspects(reading.id, () => live)
      .then((all) => {
        if (live && all) setAspects(all);
      })
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [reading, isPdf]);

  useEffect(() => {
    const box = scrollRef.current;
    if (mode !== 'scroll' || !box || !reading) return;
    // The width a page is drawn at: the box's, less its padding.
    const width = new ResizeObserver(() => {
      const style = getComputedStyle(box);
      const inner = box.clientWidth - (parseFloat(style.paddingLeft) || 0) - (parseFloat(style.paddingRight) || 0);
      setBoxWidth(inner > 0 ? inner : 700);
    });
    width.observe(box);

    // Which pages are near enough to draw, and which one is mostly on screen.
    const nearNow = new Set<number>();
    const proximity = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          const n = Number((entry.target as HTMLElement).dataset['page']);
          if (entry.isIntersecting) nearNow.add(n);
          else nearNow.delete(n);
        }
        setNear(new Set(nearNow));
      },
      { root: box, rootMargin: '150% 0px' },
    );
    const shown = new Map<number, number>();
    const current = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) shown.set(Number((entry.target as HTMLElement).dataset['page']), entry.intersectionRatio * entry.boundingClientRect.height);
        let best = 0;
        let bestShown = 0;
        for (const [n, px] of shown) if (px > bestShown) [best, bestShown] = [n, px];
        if (best > 0 && best !== scrolledTo.current) {
          scrolledTo.current = best;
          setPage(best);
        }
      },
      { root: box, threshold: [0, 0.1, 0.25, 0.5, 0.75, 1] },
    );
    for (const el of slots.current.values()) {
      proximity.observe(el);
      current.observe(el);
    }
    return () => {
      width.disconnect();
      proximity.disconnect();
      current.disconnect();
    };
    // setPage is the parent's; observing again on each of its renders would reset the scroll.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mode, reading, pages]);

  // A page chosen by a button, a key or the page box: scroll the reader's own box to it. Never
  // scrollIntoView, which scrolls the whole screen too and carried the reader's toolbar off the top.
  useEffect(() => {
    if (mode !== 'scroll') return;
    if (scrolledTo.current === page) return;
    scrolledTo.current = page;
    const box = scrollRef.current;
    const slot = slots.current.get(page);
    if (box && slot) box.scrollTop += slot.getBoundingClientRect().top - box.getBoundingClientRect().top;
  }, [page, mode]);

  // --- keys, wheel, finding -----------------------------------------------------------------

  const find = useCallback(
    async (direction: 1 | -1) => {
      if (!reading || !isPdf || query.trim().length === 0) return;
      const token = ++findToken.current;
      setFinding('…');
      try {
        const hit = await findInDocument(reading.id, query, page, direction, (n) => {
          if (token !== findToken.current) return false;
          setFinding(`p. ${n}`);
          return true;
        });
        if (token !== findToken.current) return;
        setFound(query.trim());
        if (hit === null) notify(t('reader.notInDoc', { q: query.trim() }), true);
        else go(hit);
      } catch (e) {
        fail(e);
      } finally {
        if (token === findToken.current) setFinding(null);
      }
    },
    [fail, go, isPdf, notify, page, query, reading],
  );

  useEffect(() => {
    if (!reading) return;
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'f' && isPdf) {
        e.preventDefault();
        findRef.current?.focus();
        findRef.current?.select();
        return;
      }
      if (e.altKey && e.key === 'ArrowLeft' && !typing(e.target) && trailRef.current.length > 0) {
        e.preventDefault();
        backRef.current();
        return;
      }
      if (typing(e.target) || e.altKey || e.ctrlKey || e.metaKey) return;
      const turn: Record<string, number> = { ArrowRight: 1, ArrowLeft: -1 };
      if (mode === 'page') Object.assign(turn, { PageDown: 1, PageUp: -1, ArrowDown: 0, ArrowUp: 0 });
      if (e.key in turn && turn[e.key] !== 0) {
        e.preventDefault();
        turnPage(page + (turn[e.key] ?? 0));
      } else if (e.key === 'Home') {
        e.preventDefault();
        turnPage(1);
      } else if (e.key === 'End') {
        e.preventDefault();
        turnPage(pages);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [turnPage, isPdf, mode, page, pages, reading]);

  // Ctrl+wheel zooms the page, not the window.
  const zoomRef = useRef(zoom);
  zoomRef.current = zoom;
  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    const onWheel = (e: WheelEvent) => {
      if (!e.ctrlKey) return;
      e.preventDefault();
      setZoom(zoomRef.current * (e.deltaY < 0 ? 1.1 : 1 / 1.1));
    };
    view.addEventListener('wheel', onWheel, { passive: false });
    return () => view.removeEventListener('wheel', onWheel);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [reading, mode]);

  /*
   * The whole page on screen at once. Measured from the reader itself, not from wherever it
   * happens to sit on the screen now — low on the screen, the space "left below" was a sliver and
   * the page shrank to a stamp. In the long scroll the reader's own box is the room; a page at a
   * time, the screen's height less what stands above the page in the reader and the page-turn row
   * below it — and the reader is then brought to the top so the fitted page is all in view.
   */
  const fitPage = () => {
    const view = viewRef.current;
    const root = readerRef.current;
    if (!view) return;
    const box = scrollerNow();
    const shape = aspects?.[pageRef.current - 1] ?? aspect;
    const width = view.clientWidth || 700;
    let height: number;
    if (modeRef.current === 'scroll' && box) {
      height = box.clientHeight - 24;
    } else {
      const above = root ? view.getBoundingClientRect().top - root.getBoundingClientRect().top : 0;
      const turn = root?.querySelector<HTMLElement>('.page-turn')?.offsetHeight ?? 0;
      height = (box ? box.clientHeight : window.innerHeight) - above - turn - 24;
      if (box && root) box.scrollTop += root.getBoundingClientRect().top - viewTop(box);
    }
    place.current = { page: pageRef.current, rel: 0 };
    setZoom(Math.min(1, Math.max(200, height) / shape / width));
  };

  // --- keeping the place --------------------------------------------------------------------

  /*
   * Where the reading is: a page, and how far down it the top of the view sits (0 = its top edge,
   * 0.5 = half way down). Followed as the student scrolls, and put back whenever the pages are
   * drawn again at another size — going full screen and back, opening the side panel, zooming —
   * which would otherwise leave the same number of pixels scrolled over pages of a different
   * height, somewhere else in the book. It is also how a link lands on the line it names.
   *
   * After a change of size the place is held for a moment, while the pages redraw one by one;
   * the student's own wheel, key or click ends the hold at once.
   */
  const readerRef = useRef<HTMLDivElement | null>(null);
  const place = useRef<{ page: number; rel: number }>({ page, rel: 0 });
  const holdUntil = useRef(0);
  const pageRef = useRef(page);
  pageRef.current = page;
  const modeRef = useRef(mode);
  modeRef.current = mode;

  const scrollerNow = useCallback(
    (): HTMLElement | null => (modeRef.current === 'scroll' ? scrollRef.current : viewRef.current ? scrollParent(viewRef.current) : null),
    [],
  );
  const anchorFor = useCallback((n: number): HTMLElement | null => (modeRef.current === 'scroll' ? slots.current.get(n) ?? null : viewRef.current), []);

  const capturePlace = useCallback(
    (force = false) => {
      if (!force && Date.now() < holdUntil.current) return;
      const box = scrollerNow();
      if (!box) return;
      const top = viewTop(box);
      let n = pageRef.current;
      if (modeRef.current === 'scroll') {
        // The page across the top of the view, walked to from the current one.
        for (let step = 0; step < 50; step++) {
          const r = slots.current.get(n)?.getBoundingClientRect();
          if (!r) break;
          if (r.top > top + 1 && slots.current.has(n - 1)) n -= 1;
          else if (r.bottom <= top + 1 && slots.current.has(n + 1)) n += 1;
          else break;
        }
      }
      const el = anchorFor(n);
      if (!el) return;
      const r = el.getBoundingClientRect();
      if (r.height > 0) place.current = { page: n, rel: (top - r.top) / r.height };
    },
    [anchorFor, scrollerNow],
  );

  const restorePlace = useCallback(() => {
    const box = scrollerNow();
    if (!box) return;
    if (modeRef.current === 'page' && place.current.page !== pageRef.current) return;
    const el = anchorFor(place.current.page);
    if (!el) return;
    const r = el.getBoundingClientRect();
    const top = viewTop(box);
    // A page whose top was below the top of the view — the reader sitting low on the screen —
    // has no place inside it to keep: while its top is still in sight, nothing is moved (keeping a
    // negative offset scrolled the whole screen after a zoom).
    if (place.current.rel <= 0 && r.top >= top - 1) return;
    const delta = r.top + Math.max(0, place.current.rel) * r.height - top;
    if (Math.abs(delta) >= 1) box.scrollTop += delta;
  }, [anchorFor, scrollerNow]);

  /** A page has just been sized for drawing: while the place is held, put it back. */
  const onPageLayout = useCallback(() => {
    if (Date.now() < holdUntil.current) restorePlace();
  }, [restorePlace]);

  // Follow the place as the student scrolls (once a frame at most); their own move ends a hold.
  useEffect(() => {
    if (!reading) return;
    let frame = 0;
    const onScroll = () => {
      if (frame) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        capturePlace();
      });
    };
    const release = () => {
      holdUntil.current = 0;
    };
    window.addEventListener('scroll', onScroll, true);
    window.addEventListener('wheel', release, { passive: true });
    window.addEventListener('keydown', release);
    window.addEventListener('pointerdown', release);
    return () => {
      window.removeEventListener('scroll', onScroll, true);
      window.removeEventListener('wheel', release);
      window.removeEventListener('keydown', release);
      window.removeEventListener('pointerdown', release);
      if (frame) cancelAnimationFrame(frame);
    };
  }, [reading, capturePlace]);

  // A change of width — full screen and back, the side panel, the window — holds the place.
  useEffect(() => {
    const root = readerRef.current;
    if (!root || typeof ResizeObserver === 'undefined') return;
    let width = root.clientWidth;
    const observer = new ResizeObserver(() => {
      if (root.clientWidth === width) return;
      width = root.clientWidth;
      holdUntil.current = Date.now() + 2500;
      requestAnimationFrame(restorePlace);
    });
    observer.observe(root);
    return () => observer.disconnect();
  }, [reading, restorePlace]);

  // --- links inside the book ----------------------------------------------------------------

  /** Places left by following a link, newest last. Alt+← (or the button) goes back. */
  const [trail, setTrail] = useState<{ page: number; rel: number }[]>([]);
  const trailRef = useRef(trail);
  trailRef.current = trail;
  useEffect(() => setTrail([]), [reading?.id]);

  const jumpTo = useCallback(
    (to: { page: number; rel: number }) => {
      place.current = to;
      holdUntil.current = Date.now() + 2500;
      if (modeRef.current === 'scroll') {
        scrolledTo.current = to.page;
        setPage(to.page);
      } else {
        go(to.page);
      }
      requestAnimationFrame(restorePlace);
    },
    [go, restorePlace, setPage],
  );

  const followLink = useCallback(
    (target: LinkTarget) => {
      capturePlace(true);
      setTrail((t) => [...t.slice(-19), { ...place.current }]);
      // A little above the line it names, so that line is not flush against the top edge.
      jumpTo({ page: target.pageNo, rel: Math.max(0, (target.top ?? 0) - 0.015) });
    },
    [capturePlace, jumpTo],
  );

  const back = useCallback(() => {
    const t = trailRef.current;
    const last = t[t.length - 1];
    if (!last) return;
    setTrail(t.slice(0, -1));
    jumpTo(last);
  }, [jumpTo]);
  const backRef = useRef(back);
  backRef.current = back;
  /** What the back button floats over: the page, or the long scroll. */
  const viewAnchor = useCallback(() => viewRef.current, []);

  // The space kept for pages not yet drawn follows the width and the zoom: while held, the place
  // is put back as soon as it has changed, before the screen shows the wrong page.
  useLayoutEffect(() => {
    if (Date.now() < holdUntil.current) restorePlace();
  }, [boxWidth, zoom, aspect, aspects, restorePlace]);

  /**
   * Crop the drawn region out of the rendered page and send the pixels.
   *
   * Scaled from displayed pixels back to the image's own, because the page is shown to fit the
   * pane and a rectangle in screen coordinates would clip the wrong part of a large scan.
   */
  const finishClip = useCallback(
    // `drawnOn`: the page the box was drawn on (in the long scroll, not necessarily `page`).
    async (source: Source, rect: Rect, drawnOn?: number) => {
      setArmed(false);
      const onPage = drawnOn ?? page;
      try {
        const natural = source instanceof HTMLCanvasElement ? source.width : source.naturalWidth;
        const scale = natural / source.clientWidth;
        const canvas = document.createElement('canvas');
        canvas.width = Math.round(rect.width * scale);
        canvas.height = Math.round(rect.height * scale);

        const context = canvas.getContext('2d');
        if (!context) throw new Error(t('pdf.noCanvas'));
        context.drawImage(source, rect.x * scale, rect.y * scale, canvas.width, canvas.height, 0, 0, canvas.width, canvas.height);

        const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'));
        if (!blob) throw new Error(t('reader.clipNotEncoded'));

        const stored = await api.uploadClip(blob, { width: canvas.width, height: canvas.height });
        // Where the box is on the page, as fractions of it: what the card's mark is drawn from.
        const frac = (v: number) => Math.min(1, Math.max(0, v));
        const box: CardMask = {
          x: frac(rect.x / source.clientWidth),
          y: frac(rect.y / source.clientHeight),
          w: frac(rect.width / source.clientWidth),
          h: frac(rect.height / source.clientHeight),
        };
        if (reclipFor) {
          const target = reclipFor;
          setReclipFor(null);
          const card = await api.card(target);
          const picture = `![clip](${api.clipUrl(stored.mediaAssetId)})`;
          const first = /!\[[^\]\n]*\]\([^)\s]+\)/;
          const back = first.test(card.back) ? card.back.replace(first, picture) : `${picture}\n\n${card.back}`;
          await api.updateCard(target, { back, sourceRect: box, sourcePage: onPage, masks: null });
          setMarksRead((n) => n + 1);
          notify(t('reader.the_card_has_its_new'));
        } else if (forCard && onCard && reading) {
          setForCard(false);
          onCard({ kind: 'clip', mediaAssetId: stored.mediaAssetId, page: onPage, documentId: reading.id, rect: box });
        } else {
          onClip(stored.mediaAssetId, rect);
        }
      } catch (e) {
        fail(e);
      }
    },
    [fail, forCard, onCard, onClip, page, reading, reclipFor, notify],
  );

  const sendSelection = useCallback(() => {
    const text = window.getSelection()?.toString().trim() ?? '';
    if (text.length === 0) {
      notify(t('reader.select_some_text_on_the'), true);
      return;
    }
    onQuote(text);
  }, [notify, onQuote]);

  if (!reading) {
    return (
      <div className="reader">
        <Card title={t('reader.read')}>
          {documents.length === 0 ? (
            <Empty>{t('reader.import_a_pdf_first_then')}</Empty>
          ) : (
            <div className="list">
              {documents.map((d) => (
                <button key={d.id} className="list-row" onClick={() => { setReading(d); setPage(1); }}>
                  <span>{d.filename}</span>
                  <div className="spacer" />
                  <span className="mono small">{t('reader.pp', { pageCount: d.pageCount ?? '' })}</span>
                </button>
              ))}
            </div>
          )}
        </Card>
      </div>
    );
  }

  const outsideRange = range !== null && (page < range.first || page > range.last);
  const slotHeight = Math.round(boxWidth * zoom * aspect);

  return (
    <div className="reader" ref={readerRef}>
      {trail.length > 0 && (
        <BackChip anchor={viewAnchor} page={trail[trail.length - 1]!.page} onBack={back} onClose={() => setTrail([])} />
      )}
      {(spots || spotBusy) && (
        <div className="card spot-panel" style={{ marginBottom: 8 }}>
          {spotBusy ? (
            <div className="small muted">{spotBusy}</div>
          ) : spots && spots.list.length === 0 ? (
            <div className="row small" style={{ gap: 8 }}>
              <span>{t('reader.nothing_on_looks_like_a', { pages: spots.pages })}</span>
              <div className="spacer" />
              <button className="btn small ghost" onClick={() => setSpots(null)}>{t('reader.close')}</button>
            </div>
          ) : spots ? (
            <>
              <div className="row small" style={{ gap: 8, marginBottom: 6 }}>
                <strong>{t('reader.placesLine', { places: tp('reader.places', spots.list.length), pages: spots.pages })}</strong>
                <div className="spacer" />
                <button
                  className="btn small primary"
                  title={t('reader.a_picture_of_each_a')}
                  onClick={() => {
                    if (spots.list.length > 25 && !confirmAll) {
                      setConfirmAll(true);
                      return;
                    }
                    void spotsToCards();
                  }}
                >
                  {confirmAll ? t('reader.confirmAllCards', { n: spots.list.length }) : t('reader.makeAll', { n: spots.list.length })}
                </button>
                <button className="btn small ghost" onClick={() => setSpots(null)}>{t('reader.close')}</button>
              </div>
              <div className="list">
                {spots.list.map((spot) => (
                  <div key={`${spot.page}-${spot.rect.y}`} className="list-row small">
                    <span className="muted mono">p. {spot.page}</span>
                    <span style={{ minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{spot.label}</span>
                    <div className="spacer" />
                    <button className="btn small ghost" onClick={() => go(spot.page)}>{t('reader.show')}</button>
                    <button className="btn small" onClick={() => void spotToEditor(spot)}>{t('reader.make_card')}</button>
                  </div>
                ))}
              </div>
            </>
          ) : null}
        </div>
      )}
      {markMenu && (
        <MarkMenu
          menu={markMenu}
          onEdit={
            onEditCard
              ? () => {
                  setMarkMenu(null);
                  onEditCard(markMenu.mark.cardId);
                }
              : null
          }
          onReclip={() => {
            setReclipFor(markMenu.mark.cardId);
            setForCard(false);
            setArmed(true);
            setMarkMenu(null);
          }}
          onClose={() => setMarkMenu(null)}
        />
      )}
      <div className="row reader-head" style={{ marginBottom: 8 }}>
        <button className="btn small" onClick={() => setReading(null)}>{t('reader.library')}</button>
        <strong className="reader-title" style={{ marginLeft: 8 }}>{reading.filename}</strong>
        <div className="spacer" />
        {range && (
          <Pill tone={outsideRange ? 'warn' : 'ok'}>
            {outsideRange ? t('reader.sectionIs', { a: range.first, b: range.last }) : t('reader.inSection', { a: range.first, b: range.last })}
          </Pill>
        )}
        <button className="btn small" title={page <= 1 && continuation?.previous ? t('reader.backTo', { label: continuation.previous.label }) : t('reader.previous_page')} disabled={page <= 1 && !continuation?.previous} onClick={() => turnPage(page - 1)}>‹</button>
        <span className="mono small page-jump">
          <input
            className="page-input"
            value={pageInput}
            inputMode="numeric"
            title={t('reader.type_a_page_number_and')}
            onChange={(e) => setPageInput(e.target.value.replace(/\D/g, '').slice(0, 6))}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                go(Number(pageInput) || page);
                (e.target as HTMLInputElement).blur();
              }
              if (e.key === 'Escape') setPageInput(String(page));
            }}
            onBlur={() => setPageInput(String(page))}
          />
          / {pages}
        </span>
        <button className="btn small" title={page >= pages && continuation?.next ? t('reader.onTo', { label: continuation.next.label }) : t('reader.next_page')} disabled={page >= pages && !continuation?.next} onClick={() => turnPage(page + 1)}>›</button>
      </div>

      <div className="row small reader-tools" style={{ marginBottom: 8, color: 'var(--dim)' }}>
        <button className="btn small" onClick={sendSelection}>{t('reader.send_selection')}</button>
        <button className={`btn small${armed && !forCard ? ' primary' : ''}`} title={t('reader.drag_a_box_on_the')} onClick={() => {
          setForCard(false);
          setArmed(!(armed && !forCard));
        }}>
          {t('reader.clip')}
        </button>
        {onCard && (
          <button
            className={`btn small${armed && forCard ? ' primary' : ''}`}
            title={t('reader.a_flashcard_the_selected_words')}
            onMouseDown={(e) => e.preventDefault() /* keep the selection */}
            onClick={() => {
              const text = window.getSelection()?.toString().trim() ?? '';
              if (text.length > 0 && reading) {
                onCard({ kind: 'quote', text, page, documentId: reading.id });
                return;
              }
              setForCard(!(armed && forCard));
              setArmed(!(armed && forCard));
            }}
          >
            {t('reader.card')}
          </button>
        )}
        {onCard && isPdf && (
          <button
            className={`btn small${spots ? ' primary' : ''}`}
            title={t('reader.definitions_theorems_and_the_like')}
            disabled={spotBusy !== null}
            onClick={() => (spots ? setSpots(null) : void scanSpots())}
          >
            {t('reader.card_spots')}
          </button>
        )}
        <span style={{ marginLeft: 6 }}>
          {armed ? (reclipFor ? t('reader.drag_the_new_box_for') : forCard ? t('reader.drag_a_box_around_what') : t('reader.drag_a_box_on_the_2')) : <>{t('reader.orPress')} <kbd>C</kbd> {t('reader.thenDrag')}</>}
        </span>
        {clipping && <Pill tone="ok">{t('reader.clipping')}</Pill>}
        <div className="spacer" />
        <PomodoroButton />
        {isPdf && (
          <span className="find-box">
            <input
              ref={findRef}
              className="input"
              value={query}
              placeholder={t('reader.find_ctrl_f')}
              maxLength={200}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') void find(e.shiftKey ? -1 : 1);
                if (e.key === 'Escape') {
                  findToken.current += 1;
                  setQuery('');
                  setFound('');
                  setFinding(null);
                }
              }}
            />
            <button className="btn small" title={t('reader.previous_match_shift_enter')} disabled={!query.trim()} onClick={() => void find(-1)}>↑</button>
            <button className="btn small" title={t('reader.next_match_enter')} disabled={!query.trim()} onClick={() => void find(1)}>↓</button>
            {finding && <span className="mono">{finding}</span>}
          </span>
        )}
        <span className="zoom-controls">
          <span className="seg" role="tablist">
            <button role="tab" aria-selected={mode === 'scroll'} className={`btn small${mode === 'scroll' ? ' on' : ''}`} title={t('reader.all_pages_scrolled_with_the')} onClick={() => setMode('scroll')}>☰ {t('reader.mode_scroll')}</button>
            <button role="tab" aria-selected={mode === 'page'} className={`btn small${mode === 'page' ? ' on' : ''}`} title={t('reader.one_page_at_a_time')} onClick={() => setMode('page')}>▯ {t('reader.mode_page')}</button>
          </span>
          <button className="btn small" title={t('reader.zoom_out_ctrl_wheel')} onClick={() => setZoom(zoom / 1.1)}>−</button>
          <button className="btn small mono" title={t('reader.fit_the_width')} onClick={() => setZoom(1)}>{Math.round(zoom * 100)}%</button>
          <button className="btn small" title={t('reader.zoom_in_ctrl_wheel')} onClick={() => setZoom(zoom * 1.1)}>+</button>
          <button className="btn small" title={t('reader.fit_the_whole_page')} onClick={fitPage}>⤢</button>
        </span>
      </div>

      {mode === 'page' ? (
        <div ref={viewRef}>
          <Surface clipping={clipping} source={() => canvasRef.current ?? imageRef.current} onFinish={(s, r) => void finishClip(s, r)} className="page-canvas">
            {isPdf ? (
              <PdfPage documentId={reading.id} pageNo={page} canvasRef={canvasRef} onError={onPdfError} zoom={zoom} highlight={found} onLink={followLink} onLayout={onPageLayout} marks={marks.filter((m) => m.page === page)} onMark={openMark} />
            ) : (
              <img
                ref={imageRef}
                src={api.pageImageUrl(reading.id, page)}
                alt={t('common.pageN', { n: page })}
                draggable={false}
                style={{ width: `${zoom * 100}%`, maxWidth: 'none' }}
              />
            )}
          </Surface>
          {(pages > 1 || continuation?.next || continuation?.previous) && (
            // The page is turned where the eye ends up: under it, not only in the bar above it.
            <div className="page-turn">
              <button className="btn small" disabled={page <= 1 && !continuation?.previous} onClick={() => turnPage(page - 1)}>{t('reader.turn_back')}</button>
              <span className="mono small">{page} / {pages}</span>
              <button className="btn small primary" disabled={page >= pages && !continuation?.next} onClick={() => turnPage(page + 1)}>{t('reader.turn_on')}</button>
            </div>
          )}
        </div>
      ) : (
        <div
          className="page-scroll"
          ref={(el) => {
            scrollRef.current = el;
            viewRef.current = el;
          }}
        >
          {Array.from({ length: pages }, (_, i) => i + 1).map((n) => (
            <ScrollPage
              key={`${reading.id}-${n}`}
              reading={reading}
              pageNo={n}
              isPdf={isPdf}
              near={near.has(n)}
              height={aspects?.[n - 1] !== undefined ? Math.round(boxWidth * zoom * aspects[n - 1]!) : slotHeight}
              zoom={zoom}
              clipping={clipping}
              highlight={found}
              onFinish={(s, r) => void finishClip(s, r, n)}
              onPdfError={onPdfError}
              onLink={followLink}
              onLayout={onPageLayout}
              marks={marks.filter((m) => m.page === n)}
              onMark={openMark}
              slotRef={(el) => {
                if (el) slots.current.set(n, el);
                else slots.current.delete(n);
              }}
            />
          ))}
        </div>
      )}

      {continuation?.next && (page >= pages || mode === 'scroll') && (
        <div className="row reading-continues">
          <span className="small muted">{t('reader.the_reading_goes_on_in')}</span>
          <div className="spacer" />
          <button className="btn small primary" onClick={() => continuation.next?.go()}>{t('reader.continues_in', { label: continuation.next.label })}</button>
        </div>
      )}
      {pageNotes.length > 0 && (
        <div className="small" style={{ marginTop: 8, color: 'var(--dim)' }}>
          {t('reader.pageNotes', { titles: pageNotes.map((n) => n.title).join(', ') })}
        </div>
      )}
    </div>
  );
}
