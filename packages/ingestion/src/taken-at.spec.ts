import { describe, it, expect } from 'vitest';
import { exifTakenAt, filenameTakenAt } from './taken-at.ts';

/** The smallest JPEG prefix that carries an EXIF DateTimeOriginal, little-endian. */
function jpegWithExif(stamp: string): Uint8Array {
  const tiff: number[] = [];
  const push16 = (n: number) => tiff.push(n & 0xff, (n >> 8) & 0xff);
  const push32 = (n: number) => tiff.push(n & 0xff, (n >> 8) & 0xff, (n >> 16) & 0xff, (n >>> 24) & 0xff);
  tiff.push(0x49, 0x49, 0x2a, 0x00); // II*\0
  push32(8); // IFD0 at 8
  push16(1); // one entry: pointer to the EXIF IFD
  push16(0x8769); push16(4); push32(1); push32(26);
  push32(0); // no next IFD
  // EXIF IFD at 26
  push16(1);
  push16(0x9003); push16(2); push32(20); push32(44);
  push32(0);
  // the string at 44
  for (const c of `${stamp}\0`) tiff.push(c.charCodeAt(0));

  const app1 = [...'Exif'].map((c) => c.charCodeAt(0)).concat([0, 0], tiff);
  const length = app1.length + 2;
  return new Uint8Array([0xff, 0xd8, 0xff, 0xe1, length >> 8, length & 0xff, ...app1, 0xff, 0xda, 0, 2]);
}

describe('when a photo was taken', () => {
  it('reads the camera’s own record', () => {
    expect(exifTakenAt(jpegWithExif('2030:01:01 12:00:00'))).toBe('2030-01-01T12:00:00');
  });

  it('returns null for anything that is not a well-formed JPEG with EXIF', () => {
    expect(exifTakenAt(new Uint8Array([0xff, 0xd8, 0xff, 0xda]))).toBeNull();
    expect(exifTakenAt(new Uint8Array([1, 2, 3]))).toBeNull();
    const broken = jpegWithExif('2030:01:01 12:00:00');
    expect(exifTakenAt(broken.subarray(0, 30))).toBeNull();
    // A clock that was never set is not a lecture.
    expect(exifTakenAt(jpegWithExif('1970:01:01 00:00:00'))).toBeNull();
  });

  it('reads the names phones and WhatsApp give photos', () => {
    expect(filenameTakenAt('WhatsApp Image 2030-01-01 at 12.00.00 (1).jpeg')).toBe('2030-01-01T12:00:00');
    expect(filenameTakenAt('IMG_20300101_120000.jpg')).toBe('2030-01-01T12:00:00');
    expect(filenameTakenAt('PXL_20300101_120000000.jpg')).toBe('2030-01-01T12:00:00');
    expect(filenameTakenAt('Screenshot_20300101-120000.png')).toBe('2030-01-01T12:00:00');
    expect(filenameTakenAt('analysis notes.jpg')).toBeNull();
  });
});
