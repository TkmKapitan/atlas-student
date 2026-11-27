/**
 * Minimal ZIP reader.
 *
 * DOCX and PPTX are ZIP archives of XML. Reading them needs exactly one capability — pull a
 * named entry out of a ZIP — and `node:zlib` already provides the only hard part (`inflateRaw`).
 * The rest is a well-documented, frozen-since-1989 header format, so this is ~100 lines rather
 * than a dependency that can change under a project holding someone's coursework.
 *
 * Reads the central directory rather than scanning local headers: the central directory is the
 * authoritative index, and streaming scanners are exactly where ZIP parsers get confused by
 * data descriptors and nested archives.
 */

import { inflateRawSync } from 'node:zlib';

const EOCD_SIGNATURE = 0x06054b50;
const CENTRAL_SIGNATURE = 0x02014b50;
const LOCAL_SIGNATURE = 0x04034b50;

const EOCD_MIN_SIZE = 22;
/** ZIP allows a trailing comment up to 64 KiB, so the EOCD is searched backwards. */
const MAX_COMMENT = 0xffff;

export interface ZipEntry {
  readonly name: string;
  readonly compressedSize: number;
  readonly uncompressedSize: number;
  readonly method: number;
  readonly offset: number;
}

/** Guards against a zip bomb: a single entry inflating to something absurd. */
const MAX_ENTRY_BYTES = 64 * 1024 * 1024;
const MAX_ENTRIES = 5000;

export function listZipEntries(data: Uint8Array): ZipEntry[] {
  const buf = Buffer.from(data.buffer, data.byteOffset, data.byteLength);
  const eocd = findEocd(buf);
  if (eocd < 0) throw new Error('not a ZIP archive (no end-of-central-directory record)');

  const count = buf.readUInt16LE(eocd + 10);
  if (count > MAX_ENTRIES) throw new Error(`ZIP has too many entries (${count})`);

  let offset = buf.readUInt32LE(eocd + 16);
  const entries: ZipEntry[] = [];

  for (let i = 0; i < count; i++) {
    if (offset + 46 > buf.length) throw new Error('ZIP central directory is truncated');
    if (buf.readUInt32LE(offset) !== CENTRAL_SIGNATURE) {
      throw new Error('ZIP central directory is corrupt');
    }

    const method = buf.readUInt16LE(offset + 10);
    const compressedSize = buf.readUInt32LE(offset + 20);
    const uncompressedSize = buf.readUInt32LE(offset + 24);
    const nameLength = buf.readUInt16LE(offset + 28);
    const extraLength = buf.readUInt16LE(offset + 30);
    const commentLength = buf.readUInt16LE(offset + 32);
    const localOffset = buf.readUInt32LE(offset + 42);
    const name = buf.subarray(offset + 46, offset + 46 + nameLength).toString('utf8');

    entries.push({ name, compressedSize, uncompressedSize, method, offset: localOffset });
    offset += 46 + nameLength + extraLength + commentLength;
  }

  return entries;
}

/**
 * Read one entry. `maxBytes` raises the ceiling for one trusted source that is known to be large —
 * the city's bus timetable carries a stop_times.txt of two million rows — without raising it for
 * every archive a student drops, which is where a zip bomb would come from.
 */
export function readZipEntry(data: Uint8Array, entry: ZipEntry, maxBytes: number = MAX_ENTRY_BYTES): Uint8Array {
  if (entry.uncompressedSize > maxBytes) {
    throw new Error(`ZIP entry "${entry.name}" is too large to read safely`);
  }

  const buf = Buffer.from(data.buffer, data.byteOffset, data.byteLength);
  if (entry.offset + 30 > buf.length) throw new Error('ZIP local header is out of range');
  if (buf.readUInt32LE(entry.offset) !== LOCAL_SIGNATURE) {
    throw new Error(`ZIP local header for "${entry.name}" is corrupt`);
  }

  // The local header's own name/extra lengths are authoritative for where the data begins;
  // they can legitimately differ from the central directory's.
  const nameLength = buf.readUInt16LE(entry.offset + 26);
  const extraLength = buf.readUInt16LE(entry.offset + 28);
  const start = entry.offset + 30 + nameLength + extraLength;
  const end = start + entry.compressedSize;
  if (end > buf.length) throw new Error(`ZIP entry "${entry.name}" is truncated`);

  const raw = buf.subarray(start, end);

  if (entry.method === 0) return new Uint8Array(raw); // stored
  if (entry.method === 8) {
    // The declared size is the archive's claim; the output limit is what enforces it.
    const out = inflateRawSync(raw, { maxOutputLength: maxBytes });
    return new Uint8Array(out);
  }
  throw new Error(`ZIP entry "${entry.name}" uses unsupported compression method ${entry.method}`);
}

/** Read one entry by exact name, or null if the archive has no such member. */
export function readZipFile(data: Uint8Array, name: string, maxBytes?: number): Uint8Array | null {
  const entry = listZipEntries(data).find((e) => e.name === name);
  return entry ? readZipEntry(data, entry, maxBytes) : null;
}

/**
 * What all the entries read out of one archive may add up to.
 *
 * Each entry is capped on its own, but a presentation of five thousand slides that all point at
 * the same compressed bytes would still inflate to hundreds of gigabytes, one capped entry at a
 * time: a file under a megabyte that takes the whole process down. So the archive has a budget,
 * spent as entries are actually inflated, and a document that needs more is refused whole.
 */
const MAX_TOTAL_BYTES = 256 * 1024 * 1024;

/** Every entry whose name matches, in archive order, within one budget for the whole archive. */
export function readZipMatching(
  data: Uint8Array,
  predicate: (name: string) => boolean,
  totalBytes: number = MAX_TOTAL_BYTES,
): { name: string; data: Uint8Array }[] {
  let left = totalBytes;
  const out: { name: string; data: Uint8Array }[] = [];
  for (const e of listZipEntries(data)) {
    if (!predicate(e.name) || e.uncompressedSize === 0) continue;
    if (e.uncompressedSize > left) throw new Error('ZIP inflates to more than can be read safely');
    const bytes = readZipEntry(data, e, Math.min(MAX_ENTRY_BYTES, left));
    left -= bytes.byteLength;
    out.push({ name: e.name, data: bytes });
  }
  return out;
}

export const isZip = (data: Uint8Array): boolean =>
  data.byteLength >= 4 && data[0] === 0x50 && data[1] === 0x4b;

function findEocd(buf: Buffer): number {
  const from = Math.max(0, buf.length - EOCD_MIN_SIZE - MAX_COMMENT);
  for (let i = buf.length - EOCD_MIN_SIZE; i >= from; i--) {
    if (buf.readUInt32LE(i) === EOCD_SIGNATURE) return i;
  }
  return -1;
}
