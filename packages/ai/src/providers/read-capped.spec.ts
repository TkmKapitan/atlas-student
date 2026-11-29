import { describe, it, expect } from 'vitest';
import { readCapped, readJsonCapped, readTextCapped, MAX_BODY_BYTES } from './read-capped.ts';

describe('reading a provider body under a ceiling', () => {
  it('reads a small body whole', async () => {
    const bytes = await readCapped(new Response('{"a":1}'), 1024);
    expect(bytes && new TextDecoder().decode(bytes)).toBe('{"a":1}');
  });

  it('abandons a stream past the ceiling as it arrives, without a content-length to trust', async () => {
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        for (let i = 0; i < 10; i++) controller.enqueue(new Uint8Array(100));
        controller.close();
      },
    });
    expect(await readCapped(new Response(stream), 256)).toBeNull();
  });

  it('refuses a declared oversize before reading the body', async () => {
    const response = new Response('{"a":1}', { headers: { 'content-length': String(MAX_BODY_BYTES + 1) } });
    expect(await readCapped(response, MAX_BODY_BYTES)).toBeNull();
  });

  it('parses a normal JSON body and throws on an oversize one', async () => {
    expect(await readJsonCapped(new Response('{"a":1}'))).toEqual({ a: 1 });
    const oversize = new Response('{"a":1}', { headers: { 'content-length': String(MAX_BODY_BYTES + 1) } });
    await expect(readJsonCapped(oversize)).rejects.toThrow(/ceiling/);
  });

  it('reads error detail under the same ceiling, and returns empty when it cannot', async () => {
    expect(await readTextCapped(new Response('bad key'))).toBe('bad key');
    const oversize = new Response('x', { headers: { 'content-length': String(MAX_BODY_BYTES + 1) } });
    expect(await readTextCapped(oversize)).toBe('');
  });
});
