import { useEffect, useRef, useState } from 'react';
// The legacy build: the modern one needs JavaScript newer than Electron 38 has (see pdf-worker.ts).
import * as pdfjs from 'pdfjs-dist/legacy/build/pdf.mjs';
import type { PDFDocumentProxy, RenderTask } from 'pdfjs-dist';
import workerUrl from './pdf-worker.ts?worker&url';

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
  const viewport = page.getViewport({ scale: width / base.width });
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

/** A page's height over its width, for laying out pages not drawn yet. */
export async function pageAspect(documentId: string, pageNo = 1): Promise<number> {
  const doc = await openDocument(documentId);
  const page = await doc.getPage(Math.min(Math.max(1, pageNo), doc.numPages));
  const base = page.getViewport({ scale: 1 });
  return base.height / base.width;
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

  // The pane's width, so the page is drawn again when it changes — going full screen, opening or
  // closing the side panel — rather than staying the size it was first drawn at.
  const [paneWidth, setPaneWidth] = useState(0);
  useEffect(() => {
    const wrap = wrapRef.current;
    if (!wrap || typeof ResizeObserver === 'undefined') return;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const observer = new ResizeObserver(() => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => setPaneWidth(Math.round(wrap.clientWidth)), 120);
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
        const width = (wrap.clientWidth || 700) * zoom;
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
        onLayoutRef.current?.();

        const context = canvas.getContext('2d');
        if (!context) throw new Error('this browser will not give up a canvas');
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
                box.title = 'Go there (Alt+← comes back)';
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
      {rendering && <div className="pdf-rendering">rendering…</div>}
    </div>
  );
}
