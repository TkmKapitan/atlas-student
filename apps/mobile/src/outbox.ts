/**
 * Files kept on the phone until the desk can take them: photos of the board, and a tablet's notes
 * as a PDF, that came while the desk was out of reach.
 *
 * They wait in the app's own storage (IndexedDB) and go on their own the next time the phone is
 * home (connection.ts), one at a time, each removed once the desk has it. A ceiling keeps a phone
 * from filling up with them: thirty files or 300 MB, and past that the newest is refused, not the
 * oldest dropped — what was kept first is still kept.
 */

import { snap, unreachable } from './link.ts';

const DB = 'atlas-outbox';
const STORE = 'files';
const MAX_FILES = 30;
const MAX_BYTES = 300 * 1024 * 1024;
/** As the desk takes them from the phone (capture-routes.ts). */
export const PHONE_PDF_BYTES = 50 * 1024 * 1024;
export const PHONE_PHOTO_BYTES = 15 * 1024 * 1024;

/** A photo or a PDF: what the desk's pile takes from the phone. */
export const isPileFile = (name: string): boolean => /\.(jpe?g|png|pdf)$/i.test(name);

/** Too big for the desk's door from the phone, or not a kind it takes: why, else null. */
export function refusalOf(file: File): string | null {
  if (!isPileFile(file.name)) return 'only photos and PDFs';
  const cap = /\.pdf$/i.test(file.name) ? PHONE_PDF_BYTES : PHONE_PHOTO_BYTES;
  return file.size > cap ? `larger than ${cap / 1024 / 1024} MB` : null;
}

export interface KeptFile {
  readonly id: string;
  readonly name: string;
  readonly at: string;
  readonly size: number;
}

interface Row extends KeptFile {
  readonly bytes: ArrayBuffer;
}

function database(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE, { keyPath: 'id' });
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

async function rows(): Promise<Row[]> {
  try {
    const got = await inStore<Row[]>('readonly', (s) => s.getAll() as IDBRequest<Row[]>);
    return got.filter((r) => typeof r.id === 'string' && typeof r.name === 'string' && r.bytes instanceof ArrayBuffer).sort((a, b) => a.at.localeCompare(b.at));
  } catch {
    return [];
  }
}

export async function keptFiles(): Promise<KeptFile[]> {
  return (await rows()).map(({ id, name, at, size }) => ({ id, name, at, size }));
}

/** Keep these for home. The ones past the ceiling are named back. */
export async function keepToSend(files: readonly File[]): Promise<{ kept: number; refused: string[] }> {
  const held = await rows();
  let count = held.length;
  let bytes = held.reduce((sum, r) => sum + r.size, 0);
  let kept = 0;
  const refused: string[] = [];
  for (const file of files) {
    if (count >= MAX_FILES || bytes + file.size > MAX_BYTES) {
      refused.push(file.name);
      continue;
    }
    const row: Row = { id: crypto.randomUUID(), name: file.name, at: new Date().toISOString(), size: file.size, bytes: await file.arrayBuffer() };
    await inStore('readwrite', (s) => s.put(row));
    count++;
    bytes += file.size;
    kept++;
  }
  return { kept, refused };
}

export async function dropKept(id: string): Promise<void> {
  await inStore('readwrite', (s) => s.delete(id)).catch(() => undefined);
}

let sending: Promise<number> | null = null;

/** Send what was kept, oldest first; stops at the first sign the desk is out of reach. How many went. */
export function sendKept(): Promise<number> {
  if (sending) return sending;
  sending = (async () => {
    let sent = 0;
    for (const row of await rows()) {
      const result = await snap([new File([row.bytes], row.name)]);
      if (result.ok) {
        await dropKept(row.id);
        sent++;
        continue;
      }
      if (unreachable(result.message) || /not paired/.test(result.message)) break;
      // Refused for good (not a file the desk reads): it would be refused every time.
      await dropKept(row.id);
    }
    return sent;
  })().finally(() => {
    sending = null;
  });
  return sending;
}
