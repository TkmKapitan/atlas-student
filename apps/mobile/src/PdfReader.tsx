import { useEffect, useRef, useState } from 'react';
// The legacy build, as on the desk: it carries the polyfills an older WebView may need.
import * as pdfjs from 'pdfjs-dist/legacy/build/pdf.mjs';
import type { PDFDocumentProxy, RenderTask } from 'pdfjs-dist';
import workerUrl from '../../desktop/src/pdf-worker.ts?worker&url';
import { pixelBudgetRatio } from '../../desktop/src/pdf-scale.ts';
import { deskGetLarge, deskPost } from './link.ts';
import { t } from '../../desktop/src/i18n.ts';

pdfjs.GlobalWorkerOptions.workerSrc = workerUrl;

/**
 * A study session's reading, on the phone: the pages of the lecturer's PDF, one at a time.
 *
 * The file comes once from the desk, inside the sealed reply, and is kept in the phone's own
 * storage (IndexedDB) — after that the reading opens with no desk at all, on the bus. The last
 * few files are kept; older ones make room. How long each page was on screen goes to the desk, as
 * the desk's reader does, so a page read on the phone counts as read.
 */

export interface ReadingPart {
  documentId: string;
  filename: string;
  firstPage: number;
  lastPage: number;
}

// --- the phone's shelf: files kept in IndexedDB ------------------------------------------------------

const DB = 'atlas-docs';
const STORE = 'files';
const KEEP = 8;

function openShelf(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error('storage refused'));
  });
}

async function shelfGet(id: string): Promise<ArrayBuffer | null> {
  try {
    const db = await openShelf();
    return await new Promise((resolve) => {
      const req = db.transaction(STORE).objectStore(STORE).get(id);
      req.onsuccess = () => resolve((req.result as { bytes: ArrayBuffer } | undefined)?.bytes ?? null);
      req.onerror = () => resolve(null);
    });
  } catch {
    return null;
  }
}

async function shelfPut(id: string, bytes: ArrayBuffer): Promise<void> {
  try {
    const db = await openShelf();
    const store = db.transaction(STORE, 'readwrite').objectStore(STORE);
    store.put({ bytes, at: Date.now() }, id);
    // Make room: only the last few files stay.
    const all = await new Promise<{ key: IDBValidKey; at: number }[]>((resolve) => {
      const out: { key: IDBValidKey; at: number }[] = [];
      const cur = db.transaction(STORE).objectStore(STORE).openCursor();
      cur.onsuccess = () => {
        const c = cur.result;
        if (!c) return resolve(out);
        out.push({ key: c.key, at: (c.value as { at: number }).at });
        c.continue();
      };
      cur.onerror = () => resolve(out);
    });
    const old = all.sort((a, b) => b.at - a.at).slice(KEEP);
    if (old.length > 0) {
      const tx = db.transaction(STORE, 'readwrite').objectStore(STORE);
      for (const o of old) tx.delete(o.key);
    }
  } catch {
    /* not kept: it is read from the desk again next time */
  }
}

async function loadFile(id: string): Promise<{ bytes: ArrayBuffer | null; message: string | null }> {
  const kept = await shelfGet(id);
  if (kept) return { bytes: kept, message: null };
  const got = await deskGetLarge<{ base64: string; size: number }>(`/api/mobile/documents/${id}/file`);
  if (!got.ok || !got.value) return { bytes: null, message: got.message };
  const binary = atob(got.value.base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  await shelfPut(id, bytes.buffer);
  return { bytes: bytes.buffer, message: null };
}

// --- the reader -----------------------------------------------------------------------------------------

export function PdfReader({ sessionId, parts }: { sessionId: string; parts: readonly ReadingPart[] }) {
  const [partIx, setPartIx] = useState(0);
  const part = parts[partIx];
  const [page, setPage] = useState(part?.firstPage ?? 1);
  const [doc, setDoc] = useState<PDFDocumentProxy | null>(null);
  const [status, setStatus] = useState<string | null>('Opening the file…');
  const [zoom, setZoom] = useState(1);
  const canvas = useRef<HTMLCanvasElement>(null);
  const shownAt = useRef(Date.now());
  const touch = useRef<{ x: number; y: number } | null>(null);

  // The file of the current part, from the shelf or the desk.
  useEffect(() => {
    if (!part) return;
    let live = true;
    setDoc(null);
    setStatus(t('m_pdf.opening_the_file'));
    void loadFile(part.documentId).then(async ({ bytes, message }) => {
      if (!live) return;
      if (!bytes) {
        setStatus(message ? t('m_pdf.couldNotGetFileWhy', { message }) : t('m_pdf.couldNotGetFile'));
        return;
      }
      try {
        const opened = await pdfjs.getDocument({ data: new Uint8Array(bytes.slice(0)) }).promise;
        if (live) {
          setDoc(opened);
          setStatus(null);
        }
      } catch (e) {
        if (live) setStatus(t('m_pdf.fileWouldNotOpen', { message: e instanceof Error ? e.message : String(e) }));
      }
    });
    return () => {
      live = false;
    };
  }, [part?.documentId]);

  // Draw the page at the screen's width (times the zoom), sharp on a high-density screen.
  useEffect(() => {
    if (!doc || !canvas.current) return;
    let task: RenderTask | null = null;
    let live = true;
    void doc.getPage(Math.min(Math.max(1, page), doc.numPages)).then((p) => {
      if (!live || !canvas.current) return;
      const width = (canvas.current.parentElement?.clientWidth ?? window.innerWidth) * zoom;
      const base = p.getViewport({ scale: 1 });
      // The desk reader's pixel budget: a crafted tall page at a high pixel density must not
      // run the phone's graphics memory out (see the desktop's pdf-scale.ts).
      const ratio = Math.min(window.devicePixelRatio || 1, pixelBudgetRatio(width, (base.height * width) / base.width));
      const viewport = p.getViewport({ scale: (width / base.width) * ratio });
      const c = canvas.current;
      c.width = Math.floor(viewport.width);
      c.height = Math.floor(viewport.height);
      c.style.width = `${Math.floor(viewport.width / ratio)}px`;
      c.style.height = `${Math.floor(viewport.height / ratio)}px`;
      task = p.render({ canvas: c, viewport });
      task.promise.catch(() => undefined);
    });
    return () => {
      live = false;
      task?.cancel();
    };
  }, [doc, page, zoom]);

  // Each page's time on screen, to the desk (a page read here counts as read).
  useEffect(() => {
    shownAt.current = Date.now();
    const pageNo = page;
    return () => {
      const ms = Date.now() - shownAt.current;
      if (ms > 1500) void deskPost(`/api/mobile/desk/study/${sessionId}/page`, { pageNo, ms: Math.min(ms, 3_600_000) });
    };
  }, [page, sessionId, partIx]);

  if (!part) return <p className="small muted">{t('m_pdf.this_topic_has_no_reading')}</p>;

  const atStart = page <= part.firstPage && partIx === 0;
  const atEnd = page >= part.lastPage && partIx === parts.length - 1;
  const go = (step: 1 | -1) => {
    if (step === 1) {
      if (page < part.lastPage) setPage(page + 1);
      else if (partIx < parts.length - 1) {
        setPartIx(partIx + 1);
        setPage(parts[partIx + 1]!.firstPage);
      }
    } else if (page > part.firstPage) setPage(page - 1);
    else if (partIx > 0) {
      setPartIx(partIx - 1);
      setPage(parts[partIx - 1]!.lastPage);
    }
    window.scrollTo({ top: 0 });
  };
  const total = parts.reduce((n, p) => n + (p.lastPage - p.firstPage + 1), 0);
  const done = parts.slice(0, partIx).reduce((n, p) => n + (p.lastPage - p.firstPage + 1), 0) + (page - part.firstPage + 1);

  return (
    <div className="pdf-m">
      <div className="pdf-m-bar">
        <span className="small muted pdf-m-name">{part.filename} · p. {page}</span>
        <span className="small">{done}/{total}</span>
        <button className="btn small" onClick={() => setZoom((z) => (z >= 2 ? 1 : z + 0.5))}>{zoom === 1 ? t('m_pdf.zoom') : `${zoom}×`}</button>
      </div>
      <div className="pdf-m-progress"><i style={{ width: `${(done / total) * 100}%` }} /></div>
      {status && <p className="small muted">{status}</p>}
      <div
        className="pdf-m-page"
        onTouchStart={(e) => {
          const t = e.touches[0];
          if (t && e.touches.length === 1) touch.current = { x: t.clientX, y: t.clientY };
        }}
        onTouchEnd={(e) => {
          const t = e.changedTouches[0];
          const s = touch.current;
          touch.current = null;
          if (!t || !s || zoom > 1) return;
          const dx = t.clientX - s.x;
          if (Math.abs(dx) > 70 && Math.abs(dx) > Math.abs(t.clientY - s.y) * 1.5) go(dx < 0 ? 1 : -1);
        }}
      >
        <canvas ref={canvas} />
      </div>
      <div className="pdf-m-nav">
        <button className="btn" disabled={atStart} onClick={() => go(-1)}>{t('m_pdf.back')}</button>
        <button className="btn primary" disabled={atEnd} onClick={() => go(1)}>{t('m_pdf.next_page')}</button>
      </div>
      {atEnd && <p className="small ok">{t('m_pdf.that_is_the_whole_reading')}</p>}
    </div>
  );
}
