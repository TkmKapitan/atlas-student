import { describe, it, expect } from 'vitest';
import { createTar, readTar } from './tar.ts';

/** A tar header for "a" whose size field holds `size` as written, checksum made to match. */
function headerWithSize(size: string): Uint8Array {
  const block = new Uint8Array(1024);
  const put = (text: string, at: number) => block.set(new TextEncoder().encode(text), at);
  put('a', 0);
  put(size, 124);
  put('        ', 148);
  let sum = 0;
  for (let i = 0; i < 512; i += 1) sum += block[i]!;
  put(sum.toString(8).padStart(6, '0') + '\0 ', 148);
  return block;
}

describe('reading a backup archive', () => {
  it('gets back what was written', () => {
    const data = new TextEncoder().encode('hello');
    const [entry] = readTar(createTar([{ name: 'x.txt', data }]));
    expect(entry?.name).toBe('x.txt');
    expect(new TextDecoder().decode(entry?.data)).toBe('hello');
  });

  it('refuses a negative size instead of reading the same header for ever', () => {
    expect(() => readTar(headerWithSize('-1000'))).toThrow(/impossible size/);
  });
});
