/**
 * Sharing with a friend, from the phone.
 *
 * The desk makes and reads the files (what goes in and what never does is the desk's rule, see
 * services/share.ts); the phone asks for them sealed, when it is home. Android carries them: out
 * through the share sheet, in through "Open with ATLAS" from WhatsApp or Files — the native half is
 * tools/phone-apk/android/SharePlugin.java. A file that arrives away from home is kept on the phone
 * until the desk can read it.
 */

import { deskBytes, deskGet, deskPost, deskPostLarge, type Outcome } from './link.ts';
import type { ShareCatalogView, ShareCourseChoice, ShareExportBody, SharePreviewView, ShareReceiptView } from '../../desktop/src/api.ts';

/** As on the desk (PHONE_SHARE_BYTES): the most the phone sends or opens in one share. */
export const PHONE_SHARE_BYTES = 50 * 1024 * 1024;
/** One piece across the bridge to the native side (it takes up to 4 MB). */
const PIECE = 2 * 1024 * 1024;

interface AtlasShare {
  begin(options: { name: string }): Promise<void>;
  append(options: { base64: string }): Promise<void>;
  send(options: { title: string }): Promise<void>;
  incoming(): Promise<{ has: boolean; name?: string; size?: number; tooBig?: boolean; mime?: string }>;
  chunk(options: { offset: number; length: number }): Promise<{ base64: string }>;
  forget(): Promise<void>;
  /** The bridge's own object (Capacitor.Plugins) hands the handle back at once; registerPlugin's hands a promise. */
  addListener(event: 'shareFile', listener: (data: { name?: string }) => void): ListenerHandle | Promise<ListenerHandle>;
}

interface ListenerHandle {
  remove(): void | Promise<void>;
}

function plugin(): AtlasShare | null {
  const g = globalThis as { Capacitor?: { isNativePlatform?: () => boolean; Plugins?: { AtlasShare?: AtlasShare } } };
  if (!g.Capacitor?.isNativePlatform?.()) return null;
  return g.Capacitor.Plugins?.AtlasShare ?? null;
}

/** Whether the phone's own share sheet is there (the app), or only a download (a browser). */
export const shareSheetAvailable = (): boolean => plugin() !== null;

function toBase64(bytes: Uint8Array): string {
  let text = '';
  for (let i = 0; i < bytes.length; i += 0x8000) text += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(text);
}

function fromBase64(base64: string): Uint8Array<ArrayBuffer> {
  const binary = atob(base64);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i);
  return out;
}

// --- the desk ------------------------------------------------------------------------------------

export const shareCatalog = (courseId: string): Promise<Outcome<ShareCatalogView>> =>
  deskGet<ShareCatalogView>(`/api/mobile/share/catalog${courseId ? `?courseId=${encodeURIComponent(courseId)}` : ''}`);

/** The file made at the desk, brought back inside the sealed answer. */
export async function makeShare(body: ShareExportBody): Promise<Outcome<{ filename: string; items: number; bytes: Uint8Array<ArrayBuffer> }>> {
  const got = await deskPostLarge<{ filename: string; items: number; base64: string }>('/api/mobile/share/export', body);
  if (!got.ok || !got.value) return { ok: false, value: null, message: got.message };
  const filename = /^[A-Za-z0-9._-]{1,100}\.atlas$/.test(got.value.filename) ? got.value.filename : 'ATLAS.atlas';
  return { ok: true, value: { filename, items: got.value.items, bytes: fromBase64(got.value.base64) }, message: 'ok' };
}

export async function openShare(file: File): Promise<Outcome<SharePreviewView>> {
  if (file.size > PHONE_SHARE_BYTES) return { ok: false, value: null, message: 'the file is too big for the phone' };
  return deskBytes<SharePreviewView>('/api/mobile/share/open', new Uint8Array(await file.arrayBuffer()), file.name.slice(-120) || 'shared.atlas', 180_000);
}

export const acceptShare = (body: { pendingId: string; courses: Record<string, ShareCourseChoice>; skip: number[]; lang: 'tr' | 'en' }): Promise<Outcome<ShareReceiptView>> =>
  deskPost<ShareReceiptView>('/api/mobile/share/accept', body);

export const closeShare = (pendingId: string): Promise<Outcome<{ ok: true }>> => deskPost<{ ok: true }>('/api/mobile/share/close', { pendingId });

// --- Android ------------------------------------------------------------------------------------

/** Hand a made file to the share sheet (in the app), or download it (in a browser). */
export async function sendFile(bytes: Uint8Array<ArrayBuffer>, name: string, title: string): Promise<'sent' | 'saved'> {
  const p = plugin();
  if (p) {
    await p.begin({ name });
    for (let i = 0; i < bytes.length; i += PIECE) await p.append({ base64: toBase64(bytes.subarray(i, i + PIECE)) });
    await p.send({ title });
    return 'sent';
  }
  const url = URL.createObjectURL(new Blob([bytes], { type: 'application/octet-stream' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
  return 'saved';
}

/** The other app's name for the file, with the ending its type implies when the name has none. */
function nameFor(name: string | null, mime: string | null): string {
  const given = name && name.trim() !== '' ? name : 'shared';
  if (/\.[A-Za-z0-9]{2,5}$/.test(given)) return given;
  const ending = mime === 'application/pdf' ? '.pdf' : mime === 'image/jpeg' ? '.jpg' : mime === 'image/png' ? '.png' : '.atlas';
  return given + ending;
}

/** A friend's share file, or a tablet's notes and photos for the desk's pile. */
export const isShareFile = (name: string): boolean => !/\.(pdf|jpe?g|png)$/i.test(name);

/**
 * A file the app was opened with ("Open with ATLAS", or shared to ATLAS), read across, and let go
 * on the native side. Several shared at once come one per call, in order.
 */
export async function takeIncoming(): Promise<{ file: File } | { tooBig: string } | null> {
  const p = plugin();
  if (!p) return null;
  const info = await p.incoming();
  if (!info.has) return null;
  const name = nameFor(info.name ?? null, info.mime ?? null);
  if (info.tooBig || (info.size ?? 0) > PHONE_SHARE_BYTES) {
    await p.forget();
    return { tooBig: name };
  }
  const size = info.size ?? 0;
  const out = new Uint8Array(size);
  for (let offset = 0; offset < size; offset += PIECE) {
    const { base64 } = await p.chunk({ offset, length: Math.min(PIECE, size - offset) });
    const part = fromBase64(base64);
    if (part.length === 0) break;
    out.set(part.subarray(0, size - offset), offset);
  }
  await p.forget();
  return { file: new File([out], name, { type: 'application/octet-stream' }) };
}

/** Told when a file arrives while the app is open. */
export function onIncoming(listener: () => void): () => void {
  const p = plugin();
  if (!p) return () => undefined;
  let handle: ListenerHandle | null = null;
  let gone = false;
  const drop = (h: ListenerHandle): void => {
    try {
      void Promise.resolve(h.remove()).catch(() => undefined);
    } catch {
      /* already gone */
    }
  };
  try {
    // Either shape (see AtlasShare.addListener): a missed "file arrived" must never stop the app drawing.
    void Promise.resolve(p.addListener('shareFile', () => listener()))
      .then((h) => {
        if (gone) drop(h);
        else handle = h;
      })
      .catch(() => undefined);
  } catch {
    return () => undefined;
  }
  return () => {
    gone = true;
    if (handle) drop(handle);
  };
}

// --- a file kept for home -----------------------------------------------------------------------

/*
 * One file, the last one that came while the desk was out of reach, kept in this app's own
 * storage (IndexedDB) until it is opened at home or removed. Never more than one: a second
 * replaces the first, so the phone does not quietly fill with friends' files.
 */

const DB = 'atlas-share';
const STORE = 'waiting';
const KEY = 'file';

function database(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error('storage is not available'));
  });
}

async function inStore<T>(mode: IDBTransactionMode, run: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const db = await database();
  try {
    return await new Promise<T>((resolve, reject) => {
      const req = run(db.transaction(STORE, mode).objectStore(STORE));
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error ?? new Error('storage failed'));
    });
  } finally {
    db.close();
  }
}

export interface WaitingFile {
  readonly name: string;
  readonly at: string;
  readonly bytes: ArrayBuffer;
}

export async function keepForHome(file: File): Promise<void> {
  const kept: WaitingFile = { name: file.name, at: new Date().toISOString(), bytes: await file.arrayBuffer() };
  await inStore('readwrite', (s) => s.put(kept, KEY));
}

export async function waitingFile(): Promise<WaitingFile | null> {
  try {
    const got = await inStore<WaitingFile | undefined>('readonly', (s) => s.get(KEY) as IDBRequest<WaitingFile | undefined>);
    return got && typeof got.name === 'string' && got.bytes instanceof ArrayBuffer ? got : null;
  } catch {
    return null;
  }
}

export async function dropWaiting(): Promise<void> {
  await inStore('readwrite', (s) => s.delete(KEY)).catch(() => undefined);
}
