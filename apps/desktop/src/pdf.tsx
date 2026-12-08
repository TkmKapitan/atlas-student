import { useEffect, useRef, useState } from 'react';
// The legacy build: the modern one needs JavaScript newer than Electron 38 has (see pdf-worker.ts).
import * as pdfjs from 'pdfjs-dist/legacy/build/pdf.mjs';
import type { PDFDocumentProxy, RenderTask } from 'pdfjs-dist';
import workerUrl from './pdf-worker.ts?worker&url';
import { cappedPageScale } from './pdf-scale.ts';
import { t } from './i18n.ts';

/**
 * Rendering a page of a PDF, in the client, off the original file.
 *
 * The alternative was rasterising every page at import time: hours of work on a nine-hundred-page
 * textbook, a gigabyte of PNGs sitting beside the file they came from, and — the part that
 * actually decides it — a page the student cannot select a sentence out of. Quoting a line into a
 * note is half of what this reader is for, so the page has to keep its text.
 *
 * So the file is fetched once per document and kept, and each page is drawn to a canvas with
 * pdf.js's own transparent text layer laid over it. That text layer is what makes selection work:
 * invisible positioned spans over the picture, which the browser selects and copies exactly as if
 * the page were a document. It is also what makes the clip tool work against the same pixels the
 * student can see, since the canvas is the rendering the rectangle was drawn over.
 *
 * The worker is bundled rather than fetched from a CDN. This application runs on a computer that is
 * often offline and never talks to anything it does not have to.
 *
 * Both halves are pdf.js's legacy build. This application ships on Electron 38 (Chromium 140),
 * and the modern build calls JavaScript that version does not have — see `pdf-worker.ts`.
 */

pdfjs.GlobalWorkerOptions.workerSrc = workerUrl;

/**
 * Pictures in a page are always drawn smoothed.
 *
 * Notes exported from a tablet app (slides with handwriting over them) embed each
 * slide as a picture marked `/Interpolate false`. pdf.js obeys that and shrinks the picture by
 * picking pixels — the slide comes out grainy and broken, while every desktop PDF reader ignores
 * the flag when shrinking and shows it clean. Nothing in this application wants a canvas drawn
 * unsmoothed, so the switch is simply not allowed to go off: on the page, on pdf.js's own scratch
 * canvases for masks and groups, and on the clip tool's crop.
 */
const smoothing = Object.getOwnPropertyDescriptor(CanvasRenderingContext2D.prototype, 'imageSmoothingEnabled');
if (smoothing?.set && smoothing.get) {
  const set = smoothing.set;
  Object.defineProperty(CanvasRenderingContext2D.prototype, 'imageSmoothingEnabled', {
    configurable: true,
    enumerable: smoothing.enumerable ?? true,
    get: smoothing.get,
    set(this: CanvasRenderingContext2D) {
      set.call(this, true);
    },
  });
}

/**
 * Open documents, kept between page turns.
 *
 * Paging through a book must not re-download and re-parse it every time. Small and bounded: three
 * books is more than anyone reads at once, and the fourth evicts the oldest rather than growing
 * until the tab runs out of memory.
 */
const OPEN_LIMIT = 3;
const open = new Map<string, Promise<PDFDocumentProxy>>();

function openDocument(documentId: string): Promise<PDFDocumentProxy> {
  const existing = open.get(documentId);
  if (existing) {
    // Refresh its position in the eviction order.
    open.delete(documentId);
    open.set(documentId, existing);
    return existing;
  }

  const loading = pdfjs
    .getDocument({
      url: `/api/documents/${encodeURIComponent(documentId)}/file`,
      withCredentials: false,
      // Served by the core off the installed package, never from a CDN: a textbook whose fonts
      // are not embedded renders as boxes without these, and this application does not reach out
      // to the internet to draw a page of the student's own book.
      cMapUrl: '/api/pdf-assets/cmaps/',
      cMapPacked: true,
      standardFontDataUrl: '/api/pdf-assets/standard_fonts/',
    })
    .promise;

  open.set(documentId, loading);

  while (open.size > OPEN_LIMIT) {
    const oldest = open.keys().next();
    if (oldest.done === true) break;
    const evicted = open.get(oldest.value);
    open.delete(oldest.value);
    void evicted?.then((doc) => doc.loadingTask.destroy()).catch(() => undefined);
  }

  return loading;
}

/**
 * A page drawn off screen at a fixed, generous width, as a PNG — for the vision model to read.
 * The page on screen is drawn to fit its pane, which in a narrow window is far too small to read
 * a subscript from.
 */
export async function renderPagePng(documentId: string, pageNo: number, width = 1600): Promise<Blob | null> {
  const doc = await openDocument(documentId);
  const page = await doc.getPage(Math.min(Math.max(1, pageNo), doc.numPages));
  const base = page.getViewport({ scale: 1 });
  // A crafted sliver of a page must not ask for a canvas of hundreds of megabytes (see pdf-scale.ts).
  const viewport = page.getViewport({ scale: cappedPageScale(base.width, base.height, width) });
  const canvas = document.createElement('canvas');
  canvas.width = Math.floor(viewport.width);
  canvas.height = Math.floor(viewport.height);
  const context = canvas.getContext('2d');
  if (!context) return null;
  context.fillStyle = '#ffffff';
  context.fillRect(0, 0, canvas.width, canvas.height);
  await page.render({ canvas, canvasContext: context, viewport }).promise;
  return new Promise((resolve) => canvas.toBlob(resolve, 'image/png'));
}

/** A box on a page, as fractions of it. */
export interface PageBox {
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
}

/** A place on a page worth a card: a definition, a theorem and the like, with its words. */
export interface CardSpot {
  readonly page: number;
  readonly rect: PageBox;
  /** "Definition", "Theorem", "Tanım", … */
  readonly kind: string;
  /** Its first line, as the book prints it. */
  readonly label: string;
  /** What the book calls it: "Definition 2.2.3". */
  readonly name: string;
  /** All its words, for the question to be written from. */
  readonly text: string;
}

/** What starts a block worth a card, in English and Turkish books and notes. */
const SPOT_START =
  /^\s*(Definition|Theorem|Lemma|Proposition|Corollary|Axiom|Tanım|Teorem|Önerme|Lemma|Sonuç|Aksiyom)\b\.?\s*(\d+(?:\.\d+)*)?/i;
/** What ends one: a proof, an example, an exercise, a remark — or the next block. */
const SPOT_END = /^\s*(Proof|Example|Examples|Exercise|Exercises|Remark|Note|İspat|Kanıt|Örnek|Örnekler|Alıştırma|Not|Uyarı)\b/i;

/**
 * The definitions, theorems and the like on these pages, each with the box it occupies.
 *
 * Read from the text layer pdf.js gives every page, with positions: lines are put back together by
 * their height on the page, a block starts at a line such as "Definition 2.2.3" or "Teorem 4.1"
 * and runs until a proof, an example, the next block, a wide gap or twenty lines. A page that is a
 * scan has no text layer and yields nothing — its cards are clipped by hand.
 */
export async function findCardSpots(documentId: string, pages: readonly number[]): Promise<CardSpot[]> {
  const doc = await openDocument(documentId);
  const out: CardSpot[] = [];
  for (const pageNo of pages) {
    if (pageNo < 1 || pageNo > doc.numPages) continue;
    const page = await doc.getPage(pageNo);
    const viewport = page.getViewport({ scale: 1 });
    const content = await page.getTextContent();
    type Bit = { str: string; x0: number; x1: number; top: number; bottom: number };
    const bits: Bit[] = [];
    for (const item of content.items as Array<{ str?: string; transform?: number[]; width?: number; height?: number }>) {
      if (!item.str || !item.transform || item.str.trim() === '') continue;
      const [, , , , e = 0, f = 0] = item.transform;
      const height = Math.max(1, item.height ?? Math.abs(item.transform[3] ?? 10));
      // Into the page as it is shown (rotation included), top-left origin.
      const [ax, ay] = viewport.convertToViewportPoint(e, f + height);
      const [bx, by] = viewport.convertToViewportPoint(e + (item.width ?? 0), f - height * 0.25);
      bits.push({ str: item.str, x0: Math.min(ax, bx), x1: Math.max(ax, bx), top: Math.min(ay, by), bottom: Math.max(ay, by) });
    }
    // A page of tens of thousands of pieces is a drawing set as text, not a page of definitions.
    if (bits.length > 6000) continue;
    // Lines: bits whose middles are within half a line of each other.
    bits.sort((a, b) => a.top - b.top || a.x0 - b.x0);
    const lines: { text: string; x0: number; x1: number; top: number; bottom: number }[] = [];
    // Lines kept by the height of their middle, two units to a bucket: a piece looks in its own
    // bucket and the two beside it, not through every line of the page.
    const buckets = new Map<number, (typeof lines)[number][]>();
    const near = (mid: number) => [-1, 0, 1].flatMap((d) => buckets.get(Math.round(mid / 2) + d) ?? []);
    for (const bit of bits) {
      const mid = (bit.top + bit.bottom) / 2;
      const line = near(mid).find((l) => Math.abs((l.top + l.bottom) / 2 - mid) < (l.bottom - l.top) * 0.5);
      if (line) {
        line.text += (bit.x0 > line.x1 + 1 ? ' ' : '') + bit.str;
        line.x0 = Math.min(line.x0, bit.x0);
        line.x1 = Math.max(line.x1, bit.x1);
        line.top = Math.min(line.top, bit.top);
        line.bottom = Math.max(line.bottom, bit.bottom);
      } else {
        const made = { text: bit.str, x0: bit.x0, x1: bit.x1, top: bit.top, bottom: bit.bottom };
        lines.push(made);
        const key = Math.round(mid / 2);
        buckets.set(key, [...(buckets.get(key) ?? []), made]);
      }
    }
    lines.sort((a, b) => a.top - b.top);
    const gaps = lines.slice(1).map((l, i) => l.top - lines[i]!.top).filter((g) => g > 0).sort((a, b) => a - b);
    const usual = gaps[Math.floor(gaps.length / 2)] ?? 14;

    let onThisPage = 0;
    for (let i = 0; i < lines.length && onThisPage < 30; i++) {
      const start = SPOT_START.exec(lines[i]!.text);
      if (!start) continue;
      let end = i;
      for (let j = i + 1; j < lines.length && j < i + 20; j++) {
        const line = lines[j]!;
        if (SPOT_START.test(line.text) || SPOT_END.test(line.text)) break;
        if (line.top - lines[j - 1]!.top > usual * 2.2) break;
        end = j;
      }
      const block = lines.slice(i, end + 1);
      // A little room around the words, more on the right: a glyph's advance is not its ink.
      const pad = 5;
      const x0 = Math.max(0, Math.min(...block.map((l) => l.x0)) - pad);
      const x1 = Math.min(viewport.width, Math.max(...block.map((l) => l.x1)) + pad * 2.5);
      const y0 = Math.max(0, block[0]!.top - pad);
      const y1 = Math.min(viewport.height, block[block.length - 1]!.bottom + pad);
      out.push({
        page: pageNo,
        rect: { x: x0 / viewport.width, y: y0 / viewport.height, w: (x1 - x0) / viewport.width, h: (y1 - y0) / viewport.height },
        kind: start[1]!.charAt(0).toUpperCase() + start[1]!.slice(1).toLowerCase(),
        label: lines[i]!.text.trim().slice(0, 90),
        name: start[0].trim().replace(/[.:]$/, ''),
        text: block.map((l) => l.text.trim()).join('\n').slice(0, 4000),
      });
      onThisPage += 1;
      i = end;
    }
  }
  return out;
}

/** Whether two boxes on a page are the same place: most of the smaller lies inside the larger. */
export function samePlace(a: PageBox, b: PageBox): boolean {
  const w = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x);
  const h = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
  if (w <= 0 || h <= 0) return false;
  return (w * h) / Math.min(a.w * a.h, b.w * b.h) > 0.5;
}

/** A box cut out of a page, drawn off screen at a readable size, as a PNG. */
export async function cropPagePng(documentId: string, pageNo: number, rect: PageBox, width = 1800): Promise<{ png: Blob; width: number; height: number } | null> {
  const doc = await openDocument(documentId);
  const page = await doc.getPage(Math.min(Math.max(1, pageNo), doc.numPages));
  const base = page.getViewport({ scale: 1 });
  // The same pixel budget as the reader: a clip of a crafted tall page is still a tall canvas.
  const viewport = page.getViewport({ scale: cappedPageScale(base.width, base.height, width) });
  const canvas = document.createElement('canvas');
  canvas.width = Math.floor(viewport.width);
  canvas.height = Math.floor(viewport.height);
  const context = canvas.getContext('2d');
  if (!context) return null;
  context.fillStyle = '#ffffff';
  context.fillRect(0, 0, canvas.width, canvas.height);
  await page.render({ canvas, canvasContext: context, viewport }).promise;
  const cut = document.createElement('canvas');
  cut.width = Math.max(1, Math.round(rect.w * canvas.width));
  cut.height = Math.max(1, Math.round(rect.h * canvas.height));
  const c2 = cut.getContext('2d');
  if (!c2) return null;
  c2.drawImage(canvas, rect.x * canvas.width, rect.y * canvas.height, cut.width, cut.height, 0, 0, cut.width, cut.height);
  const png = await new Promise<Blob | null>((resolve) => cut.toBlob(resolve, 'image/png'));
  return png ? { png, width: cut.width, height: cut.height } : null;
}

/** A page's height over its width, for laying out pages not drawn yet. */
export async function pageAspect(documentId: string, pageNo = 1): Promise<number> {
  const doc = await openDocument(documentId);
  const page = await doc.getPage(Math.min(Math.max(1, pageNo), doc.numPages));
  const base = page.getViewport({ scale: 1 });
  return base.height / base.width;
}

/**
 * Every page's height over its width, in order — read from the page sizes, nothing is drawn.
 * Stops as soon as `wanted` says the reader moved on (another document, the screen closed), so a
 * long book does not keep the worker busy for pages nobody will lay out.
 */
export async function pageAspects(documentId: string, wanted: () => boolean = () => true): Promise<number[] | null> {
  const doc = await openDocument(documentId);
  const out: number[] = [];
  for (let n = 1; n <= doc.numPages; n++) {
    if (!wanted()) return null;
    const base = (await doc.getPage(n)).getViewport({ scale: 1 });
    out.push(base.height / base.width);
  }
  return out;
}

/** Text of each page, once read, for finding words in a document. Kept for the open documents only. */
const pageTexts = new Map<string, Map<number, string>>();

// Turkish and English alike: I, İ, ı and i all match each other.
const fold = (text: string): string => text.replace(/İ/g, 'i').toLowerCase().replace(/̇/g, '').replace(/ı/g, 'i').replace(/\s+/g, ' ');

async function textOfPage(doc: PDFDocumentProxy, documentId: string, pageNo: number): Promise<string> {
  let texts = pageTexts.get(documentId);
  if (!texts) {
    texts = new Map();
    pageTexts.set(documentId, texts);
    // Only the documents still open keep their text.
    for (const key of [...pageTexts.keys()]) if (!open.has(key) && key !== documentId) pageTexts.delete(key);
  }
  const known = texts.get(pageNo);
  if (known !== undefined) return known;
  const page = await doc.getPage(pageNo);
  const content = await page.getTextContent();
  const text = fold(content.items.map((item) => ('str' in item ? item.str : '')).join(' '));
  texts.set(pageNo, text);
  return text;
}

/**
 * The next page (after `from`, or before it going back) whose text contains the words, wrapping
 * round the end of the document; null when no page has them. `progress` hears each page looked at.
 */
export async function findInDocument(
  documentId: string,
  query: string,
  from: number,
  direction: 1 | -1,
  progress: (pageNo: number) => boolean,
): Promise<number | null> {
  const needle = fold(query.trim());
  if (needle.length === 0) return null;
  const doc = await openDocument(documentId);
  const total = doc.numPages;
  for (let step = 1; step <= total; step++) {
    const pageNo = ((((from - 1 + direction * step) % total) + total) % total) + 1;
    if (!progress(pageNo)) return null;
    if ((await textOfPage(doc, documentId, pageNo)).includes(needle)) return pageNo;
  }
  return null;
}

/** Where a link inside the book goes: a page, and how far down it (0 = its top edge), when the link says. */
export interface LinkTarget {
  readonly pageNo: number;
  readonly top: number | null;
}

/**
 * The page and height a link's destination names.
 *
 * A book made with LaTeX links every "Definition 4.1.2" to the definition itself, by a named
 * destination or an explicit one: a page reference, then how to show it — `XYZ left top zoom`,
 * `FitH top`, `FitR left bottom right top`, or a plain fit with no height. The height is turned
 * into a fraction of the page, so the reader can put that line at the top of the view whatever
 * size the page is drawn at.
 */
export async function resolveDestination(doc: PDFDocumentProxy, dest: unknown): Promise<LinkTarget | null> {
  const explicit = typeof dest === 'string' ? await doc.getDestination(dest) : dest;
  if (!Array.isArray(explicit) || explicit.length === 0) return null;
  const ref: unknown = explicit[0];
  let index: number;
  if (typeof ref === 'number' && Number.isInteger(ref)) index = ref;
  else if (ref !== null && typeof ref === 'object' && 'num' in ref && 'gen' in ref) index = await doc.getPageIndex(ref as { num: number; gen: number });
  else return null;
  if (index < 0 || index >= doc.numPages) return null;
  const pageNo = index + 1;

  const kind = (explicit[1] as { name?: unknown } | undefined)?.name;
  const y = kind === 'XYZ' ? explicit[3] : kind === 'FitH' || kind === 'FitBH' ? explicit[2] : kind === 'FitR' ? explicit[5] : null;
  if (typeof y !== 'number' || !Number.isFinite(y)) return { pageNo, top: null };
  const target = await doc.getPage(pageNo);
  const viewport = target.getViewport({ scale: 1 });
  const [, top] = viewport.convertToViewportPoint(0, y);
  return { pageNo, top: Math.min(1, Math.max(0, top / viewport.height)) };
}

/** The element a page scrolls in: the nearest ancestor that scrolls, or the document. */
export function scrollParent(el: HTMLElement | null): HTMLElement {
  for (let node = el?.parentElement ?? null; node; node = node.parentElement) {
    const style = getComputedStyle(node);
    if (/(auto|scroll)/.test(style.overflowY) && node.scrollHeight > node.clientHeight) return node;
  }
  return (document.scrollingElement as HTMLElement | null) ?? document.documentElement;
}

export function PdfPage({
  documentId,
  pageNo,
  canvasRef,
  onError,
  zoom = 1,
  highlight = '',
  onLink,
  onLayout,
  marks,
  onMark,
}: {
  documentId: string;
  pageNo: number;
  /** The rendered canvas, so the clip tool can crop the pixels the student is looking at. */
  canvasRef: { current: HTMLCanvasElement | null };
  onError: (message: string) => void;
  /** 1 fits the pane's width; above it the page is larger than the pane and scrolls. */
  zoom?: number;
  /** Words being searched for: the pieces of text holding them are marked. */
  highlight?: string;
  /** A link inside the book was clicked. Absent: the page's links are not shown. */
  onLink?: ((target: LinkTarget) => void) | undefined;
  /** The page has just been given its size for this drawing (before the picture is in). */
  onLayout?: (() => void) | undefined;
  /** Boxes on this page that are already cards. */
  marks?: readonly { cardId: string; rect: { x: number; y: number; w: number; h: number }; front: string }[] | undefined;
  /** A mark was clicked: the card, and where on the screen. */
  onMark?: ((cardId: string, at: { x: number; y: number }) => void) | undefined;
}) {
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const textRef = useRef<HTMLDivElement | null>(null);
  const linkRef = useRef<HTMLDivElement | null>(null);
  // Read when a link is clicked, so a new callback does not mean drawing the page again.
  const onLinkRef = useRef(onLink);
  onLinkRef.current = onLink;
  const onLayoutRef = useRef(onLayout);
  onLayoutRef.current = onLayout;
  const linked = onLink !== undefined;
  const [rendering, setRendering] = useState(true);
  // The drawn page's size, for the layer of marks laid over it.
  const [box, setBox] = useState<{ w: number; h: number } | null>(null);

  // The pane's width, so the page is drawn again when it changes — going full screen, opening or
  // closing the side panel — rather than staying the size it was first drawn at.
  const [paneWidth, setPaneWidth] = useState(0);
  useEffect(() => {
    const wrap = wrapRef.current;
    if (!wrap || typeof ResizeObserver === 'undefined') return;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const seen: { w: number; at: number }[] = [];
    const observer = new ResizeObserver(() => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => {
        const w = Math.round(wrap.clientWidth);
        const now = Date.now();
        while (seen.length > 0 && now - seen[0]!.at > 3000) seen.shift();
        // A width that was here a moment ago, back again: the page drawn wide brought a scroll bar
        // that made the pane narrower, and drawn narrower it sent the bar away again — round and
        // round, the page drawn over and over. It settles on the narrower width and stays there.
        const back = seen.length >= 2 && seen.slice(0, -1).some((s) => Math.abs(s.w - w) <= 1);
        seen.push({ w, at: now });
        setPaneWidth((old) => (back && old > 0 && Math.abs(old - w) <= 40 ? Math.min(old, w) : w));
      }, 120);
    });
    observer.observe(wrap);
    return () => {
      observer.disconnect();
      if (timer) clearTimeout(timer);
    };
  }, []);

  useEffect(() => {
    let cancelled = false;
    let task: RenderTask | null = null;
    setRendering(true);

    void (async () => {
      try {
        const doc = await openDocument(documentId);
        if (cancelled) return;

        const page = await doc.getPage(Math.min(Math.max(1, pageNo), doc.numPages));
        if (cancelled) return;

        const canvas = canvasRef.current;
        const wrap = wrapRef.current;
        const text = textRef.current;
        if (!canvas || !wrap || !text) return;

        // Fit the pane, and draw at the screen's real pixel density so the text is sharp on a
        // high-DPI display rather than a resampled blur.
        // The settled width once there is one, so a page drawn for any other reason does not
        // start the scroll bar going round again.
        const width = (paneWidth > 0 ? Math.min(paneWidth, wrap.clientWidth || paneWidth) : wrap.clientWidth || 700) * zoom;
        const base = page.getViewport({ scale: 1 });
        const scale = width / base.width;
        const viewport = page.getViewport({ scale });
        // Never below one pixel per pixel, even with the window zoomed out (which lowers the
        // ratio and would draw the page small and stretch it); never so large a zoomed page
        // runs the graphics memory out.
        const ratio = Math.min(
          3,
          Math.max(1, window.devicePixelRatio || 1),
          Math.sqrt(24_000_000 / Math.max(1, viewport.width * viewport.height)),
        );

        canvas.width = Math.floor(viewport.width * ratio);
        canvas.height = Math.floor(viewport.height * ratio);
        canvas.style.width = `${Math.floor(viewport.width)}px`;
        canvas.style.height = `${Math.floor(viewport.height)}px`;
        setBox({ w: Math.floor(viewport.width), h: Math.floor(viewport.height) });
        onLayoutRef.current?.();

        const context = canvas.getContext('2d');
        if (!context) throw new Error(t('pdf.noCanvas'));
        context.setTransform(ratio, 0, 0, ratio, 0, 0);
        context.clearRect(0, 0, viewport.width, viewport.height);

        task = page.render({ canvas, canvasContext: context, viewport });
        await task.promise;
        if (cancelled) return;

        // The text layer, over the top and invisible. `--scale-factor` is how pdf.js sizes its
        // spans; without it every one of them is laid out at scale 1 and selection lands on the
        // wrong words.
        text.replaceChildren();
        text.style.setProperty('--scale-factor', String(scale));
        text.style.width = `${Math.floor(viewport.width)}px`;
        text.style.height = `${Math.floor(viewport.height)}px`;

        const layer = new pdfjs.TextLayer({
          textContentSource: page.streamTextContent(),
          container: text,
          viewport,
        });
        await layer.render();
        const needle = fold(highlight.trim());
        if (needle.length > 0) {
          for (const span of text.querySelectorAll('span')) {
            if (fold(span.textContent ?? '').includes(needle)) span.classList.add('pdf-hit');
          }
        }

        // The page's links, over the text: "Definition 4.1.2" goes to the definition, as it
        // does in any other PDF reader. Only two kinds are followed — a place in this book, and
        // a web address (handed to the real browser) — never a file, a script or a form.
        const links = linkRef.current;
        if (links) {
          links.replaceChildren();
          links.style.width = `${Math.floor(viewport.width)}px`;
          links.style.height = `${Math.floor(viewport.height)}px`;
          if (linked) {
            const annotations = (await page.getAnnotations({ intent: 'display' })) as Array<{ subtype?: string; rect?: number[]; dest?: unknown; url?: unknown }>;
            if (cancelled) return;
            for (const a of annotations) {
              if (a.subtype !== 'Link' || !Array.isArray(a.rect) || a.rect.length !== 4) continue;
              const [x1, y1] = viewport.convertToViewportPoint(a.rect[0]!, a.rect[1]!) as [number, number];
              const [x2, y2] = viewport.convertToViewportPoint(a.rect[2]!, a.rect[3]!) as [number, number];
              const box = document.createElement('a');
              box.className = 'pdf-link';
              box.style.left = `${Math.min(x1, x2)}px`;
              box.style.top = `${Math.min(y1, y2)}px`;
              box.style.width = `${Math.abs(x2 - x1)}px`;
              box.style.height = `${Math.abs(y2 - y1)}px`;
              if (a.dest !== undefined && a.dest !== null) {
                const dest = a.dest;
                box.href = '#';
                box.title = t('pdf.goThere');
                box.addEventListener('click', (e) => {
                  e.preventDefault();
                  void resolveDestination(doc, dest)
                    .then((target) => {
                      if (target) onLinkRef.current?.(target);
                    })
                    .catch(() => undefined);
                });
              } else if (typeof a.url === 'string' && /^https?:\/\//i.test(a.url)) {
                box.href = a.url;
                box.target = '_blank';
                box.rel = 'noopener noreferrer';
                box.title = a.url;
              } else {
                continue;
              }
              links.append(box);
            }
          }
        }
      } catch (e) {
        // A cancelled render is the ordinary consequence of turning the page quickly, not a fault.
        const message = e instanceof Error ? e.message : String(e);
        if (!cancelled && !/cancel/i.test(message)) onError(message);
      } finally {
        if (!cancelled) setRendering(false);
      }
    })();

    return () => {
      cancelled = true;
      task?.cancel();
    };
  }, [documentId, pageNo, canvasRef, onError, paneWidth, zoom, highlight, linked]);

  return (
    <div className="pdf-page" ref={wrapRef}>
      <canvas ref={canvasRef} />
      <div className="pdf-text-layer" ref={textRef} />
      <div className="pdf-link-layer" ref={linkRef} />
      {box && marks && marks.length > 0 && (
        <div className="pdf-mark-layer" style={{ width: box.w, height: box.h }}>
          {marks.map((m) => (
            <button
              key={m.cardId}
              type="button"
              className="pdf-mark"
              title={`Card: ${m.front}`}
              aria-label={`Card: ${m.front}`}
              style={{ left: `${m.rect.x * 100}%`, top: `${m.rect.y * 100}%`, width: `${m.rect.w * 100}%`, height: `${m.rect.h * 100}%` }}
              onClick={(e) => {
                e.stopPropagation();
                onMark?.(m.cardId, { x: e.clientX, y: e.clientY });
              }}
            >
              <span className="pdf-mark-tag">▣</span>
            </button>
          ))}
        </div>
      )}
      {rendering && <div className="pdf-rendering">{t('pdfv.rendering')}</div>}
    </div>
  );
}
