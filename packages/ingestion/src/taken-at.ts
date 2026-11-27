/**
 * When a photo was taken, as far as the file itself can say.
 *
 * Two places to look, in order of trust. The camera's own record — EXIF `DateTimeOriginal`, written
 * by the phone at the moment the shutter closed — and failing that the file name, which Android
 * cameras (`IMG_20300101_120000.jpg`, `PXL_…`) and WhatsApp (`WhatsApp Image 2030-01-01 at
 * 12.00.00.jpeg`) both stamp with a local time. WhatsApp removes EXIF when it sends a photo, and
 * the name it gives is the time it *received* the photo, not the time it was taken — which is why
 * the caller, not this file, decides how much a file-name time is worth.
 *
 * Both are local wall-clock time with no zone. They are returned as `YYYY-MM-DDTHH:MM:SS` and
 * turned into an instant by the caller, which knows the student's time zone.
 *
 * The EXIF reader walks untrusted bytes, so every offset is bounds-checked and the walk is capped:
 * a malformed or hostile file yields null, never an exception or a loop.
 */

const MAX_IFD_ENTRIES = 512;

const DATE_TIME_ORIGINAL = 0x9003;
const EXIF_IFD_POINTER = 0x8769;
const DATE_TIME = 0x0132;

/** Local "YYYY-MM-DDTHH:MM:SS" from a JPEG's EXIF, or null. */
export function exifTakenAt(data: Uint8Array): string | null {
  if (data.length < 4 || data[0] !== 0xff || data[1] !== 0xd8) return null;

  let offset = 2;
  // Only the markers before the image data; EXIF is always near the start.
  for (let guard = 0; guard < 64 && offset + 4 <= data.length; guard++) {
    if (data[offset] !== 0xff) return null;
    const marker = data[offset + 1]!;
    if (marker === 0xda || marker === 0xd9) return null; // start of scan / end of image
    const length = (data[offset + 2]! << 8) | data[offset + 3]!;
    if (length < 2 || offset + 2 + length > data.length) return null;

    if (marker === 0xe1) {
      const segment = data.subarray(offset + 4, offset + 2 + length);
      const found = readExif(segment);
      if (found) return found;
    }
    offset += 2 + length;
  }
  return null;
}

function readExif(segment: Uint8Array): string | null {
  // "Exif\0\0" then a TIFF header.
  if (segment.length < 14) return null;
  if (String.fromCharCode(...segment.subarray(0, 4)) !== 'Exif') return null;
  const tiff = segment.subarray(6);
  const little = tiff[0] === 0x49 && tiff[1] === 0x49;
  const big = tiff[0] === 0x4d && tiff[1] === 0x4d;
  if (!little && !big) return null;

  const view = new DataView(tiff.buffer, tiff.byteOffset, tiff.byteLength);
  const u16 = (at: number): number | null => (at + 2 <= tiff.length ? view.getUint16(at, little) : null);
  const u32 = (at: number): number | null => (at + 4 <= tiff.length ? view.getUint32(at, little) : null);

  const ifd0 = u32(4);
  if (ifd0 === null) return null;

  const entries = (at: number): Map<number, { type: number; count: number; value: number }> => {
    const out = new Map<number, { type: number; count: number; value: number }>();
    const n = u16(at);
    if (n === null || n > MAX_IFD_ENTRIES) return out;
    for (let i = 0; i < n; i++) {
      const base = at + 2 + i * 12;
      const tag = u16(base);
      const type = u16(base + 2);
      const count = u32(base + 4);
      const value = u32(base + 8);
      if (tag === null || type === null || count === null || value === null) break;
      out.set(tag, { type, count, value });
    }
    return out;
  };

  const ascii = (entry: { type: number; count: number; value: number } | undefined): string | null => {
    if (!entry || entry.type !== 2 || entry.count < 19 || entry.count > 64) return null;
    if (entry.value + 19 > tiff.length) return null;
    const raw = String.fromCharCode(...tiff.subarray(entry.value, entry.value + 19));
    const m = /^(\d{4}):(\d{2}):(\d{2}) (\d{2}):(\d{2}):(\d{2})$/.exec(raw);
    return m ? `${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:${m[6]}` : null;
  };

  const first = entries(ifd0);
  const pointer = first.get(EXIF_IFD_POINTER);
  if (pointer && pointer.value < tiff.length) {
    const original = ascii(entries(pointer.value).get(DATE_TIME_ORIGINAL));
    if (original) return sane(original);
  }
  const modified = ascii(first.get(DATE_TIME));
  return modified ? sane(modified) : null;
}

/** Local "YYYY-MM-DDTHH:MM:SS" from a camera or messaging-app file name, or null. */
export function filenameTakenAt(filename: string): string | null {
  const patterns = [
    // WhatsApp Image 2030-01-01 at 12.00.00 (1).jpeg
    /(\d{4})-(\d{2})-(\d{2}) at (\d{2})\.(\d{2})\.(\d{2})/,
    // IMG_20300101_120000.jpg, PXL_20300101_120000000.jpg, Screenshot_20300101-120000.png
    /(?:^|[^\d])(20\d{2})(\d{2})(\d{2})[_-](\d{2})(\d{2})(\d{2})/,
    // Screenshot 2030-01-01 120000.png, 2030-01-01 12.00.00.jpg
    /(20\d{2})-(\d{2})-(\d{2})[ _](\d{2})[.:]?(\d{2})[.:]?(\d{2})/,
  ];
  for (const pattern of patterns) {
    const m = pattern.exec(filename);
    if (m) return sane(`${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:${m[6]}`);
  }
  return null;
}

/** A camera clock that was never set says 1970 or 2000; neither is a lecture. */
function sane(local: string): string | null {
  const year = Number(local.slice(0, 4));
  const month = Number(local.slice(5, 7));
  const day = Number(local.slice(8, 10));
  const hour = Number(local.slice(11, 13));
  const minute = Number(local.slice(14, 16));
  if (year < 2010 || year > 2100 || month < 1 || month > 12 || day < 1 || day > 31) return null;
  if (hour > 23 || minute > 59) return null;
  return local;
}
