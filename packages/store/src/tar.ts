/**
 * Minimal ustar reader/writer.
 *
 * A portable export must be one file the student can copy to a USB stick, and it must open
 * with tools they already have. `.tar.gz` satisfies both, and Node ships gzip in `node:zlib` —
 * so the only missing piece is tar itself, which is 512-byte headers and padding.
 *
 * Writing ~120 lines here instead of taking an archive dependency is the right trade for a
 * format this stable: the bundle is the student's escape hatch from this application, and it
 * should not stop working because a package went unmaintained.
 */

const BLOCK = 512;
const NAME_MAX = 100;

export interface TarEntry {
  readonly name: string;
  readonly data: Uint8Array;
  readonly mtime?: number;
}

// --- writing ----------------------------------------------------------------

export function createTar(entries: readonly TarEntry[]): Uint8Array {
  const chunks: Uint8Array[] = [];
  for (const entry of entries) {
    chunks.push(header(entry));
    chunks.push(entry.data);
    const remainder = entry.data.byteLength % BLOCK;
    if (remainder !== 0) chunks.push(new Uint8Array(BLOCK - remainder));
  }
  // Two zero blocks terminate the archive.
  chunks.push(new Uint8Array(BLOCK * 2));
  return concat(chunks);
}

function header(entry: TarEntry): Uint8Array {
  if (Buffer.byteLength(entry.name, 'utf8') > NAME_MAX) {
    throw new RangeError(`tar entry name too long (max ${NAME_MAX} bytes): ${entry.name}`);
  }
  const buf = Buffer.alloc(BLOCK);
  writeString(buf, entry.name, 0, NAME_MAX);
  writeOctal(buf, 0o644, 100, 8); // mode
  writeOctal(buf, 0, 108, 8); // uid
  writeOctal(buf, 0, 116, 8); // gid
  writeOctal(buf, entry.data.byteLength, 124, 12);
  writeOctal(buf, Math.floor((entry.mtime ?? Date.now()) / 1000), 136, 12);
  buf.fill(0x20, 148, 156); // checksum field is spaces while checksumming
  buf[156] = 0x30; // typeflag '0' = regular file
  writeString(buf, 'ustar', 257, 6);
  writeString(buf, '00', 263, 2);

  const sum = buf.reduce((a, b) => a + b, 0);
  writeString(buf, sum.toString(8).padStart(6, '0'), 148, 7);
  buf[154] = 0x20;
  return new Uint8Array(buf);
}

// --- reading ----------------------------------------------------------------

/** The entry cap was reached while parsing — refused before the whole archive was materialised. */
export class TarEntryLimitError extends Error {}

export function readTar(archive: Uint8Array, maxEntries = Infinity): TarEntry[] {
  const buf = Buffer.from(archive.buffer, archive.byteOffset, archive.byteLength);
  const entries: TarEntry[] = [];
  let offset = 0;

  while (offset + BLOCK <= buf.length) {
    const head = buf.subarray(offset, offset + BLOCK);
    if (head.every((b) => b === 0)) break; // terminator

    const name = readString(head, 0, NAME_MAX);
    if (!name) break;

    const size = readOctal(head, 124, 12);
    // parseInt reads "-1000" as -512: the next header would then be this one again, for ever.
    if (!Number.isSafeInteger(size) || size < 0) {
      throw new Error(`tar entry "${name}" has an impossible size — archive is corrupt`);
    }
    if (!verifyChecksum(head)) {
      throw new Error(`tar header checksum mismatch for "${name}" — archive is corrupt`);
    }

    const start = offset + BLOCK;
    const end = start + size;
    if (end > buf.length) {
      throw new Error(`tar entry "${name}" is truncated — archive is incomplete`);
    }

    // The cap is enforced here, during the parse: millions of zero-size entries fit inside
    // any byte cap, and materialising them all first would spend the memory the cap exists
    // to save.
    if (entries.length >= maxEntries) {
      throw new TarEntryLimitError(`tar holds more than ${maxEntries} entries — refused before reading them all`);
    }
    entries.push({ name, data: new Uint8Array(buf.subarray(start, end)) });
    offset = start + Math.ceil(size / BLOCK) * BLOCK;
  }
  return entries;
}

function verifyChecksum(head: Buffer): boolean {
  const stated = readOctal(head, 148, 8);
  const copy = Buffer.from(head);
  copy.fill(0x20, 148, 156);
  const actual = copy.reduce((a, b) => a + b, 0);
  return stated === actual;
}

// --- helpers ----------------------------------------------------------------

function writeString(buf: Buffer, value: string, offset: number, length: number): void {
  buf.write(value.slice(0, length - 1), offset, length - 1, 'utf8');
}

function writeOctal(buf: Buffer, value: number, offset: number, length: number): void {
  buf.write(value.toString(8).padStart(length - 1, '0'), offset, length - 1, 'ascii');
}

function readString(buf: Buffer, offset: number, length: number): string {
  const slice = buf.subarray(offset, offset + length);
  const end = slice.indexOf(0);
  return slice.subarray(0, end === -1 ? slice.length : end).toString('utf8');
}

function readOctal(buf: Buffer, offset: number, length: number): number {
  const text = readString(buf, offset, length).trim().replace(/\0/g, '');
  return text ? parseInt(text, 8) : 0;
}

function concat(chunks: readonly Uint8Array[]): Uint8Array {
  const total = chunks.reduce((a, c) => a + c.byteLength, 0);
  const out = new Uint8Array(total);
  let at = 0;
  for (const c of chunks) {
    out.set(c, at);
    at += c.byteLength;
  }
  return out;
}
