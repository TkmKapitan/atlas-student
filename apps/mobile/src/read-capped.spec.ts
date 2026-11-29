import { describe, it, expect } from 'vitest';
import { readCapped } from './read-capped.ts';

describe('a reply read with a ceiling on it', () => {
  it('returns the bytes when they are under the cap', async () => {
    const bytes = new Uint8Array([1, 2, 3, 4, 5]);
    expect(await readCapped(new Response(bytes), 10)).toEqual(bytes);
  });

  it('accepts a body exactly at the cap', async () => {
    const bytes = new Uint8Array(10);
    expect(await readCapped(new Response(bytes), 10)).toEqual(bytes);
  });

  it('joins a stream that arrives in pieces', async () => {
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new Uint8Array([1, 2]));
        controller.enqueue(new Uint8Array([3]));
        controller.enqueue(new Uint8Array([4, 5]));
        controller.close();
      },
    });
    expect(await readCapped(new Response(stream), 10)).toEqual(new Uint8Array([1, 2, 3, 4, 5]));
  });

  it('refuses a declared Content-Length over the cap without reading the body', async () => {
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        controller.enqueue(new Uint8Array(1));
      },
    });
    const response = new Response(stream, { headers: { 'content-length': '1000' } });
    await expect(readCapped(response, 10)).rejects.toThrow('reply too large');
    expect(response.bodyUsed).toBe(false);
  });

  it('stops a stream that grows past the cap and cancels it', async () => {
    let cancelled = false;
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        // Two chunks of 8 cross a cap of 10; the stream never closes on its own.
        controller.enqueue(new Uint8Array(8));
        controller.enqueue(new Uint8Array(8));
        controller.enqueue(new Uint8Array(8));
      },
      cancel() {
        cancelled = true;
      },
    });
    await expect(readCapped(new Response(stream), 10)).rejects.toThrow('reply too large');
    expect(cancelled).toBe(true);
  });

  it('falls back to arrayBuffer when there is no stream, under the cap', async () => {
    const bytes = new Uint8Array([7, 7]);
    const response = { headers: new Headers(), body: null, arrayBuffer: async () => bytes.buffer } as unknown as Response;
    expect(await readCapped(response, 10)).toEqual(bytes);
  });

  it('enforces the cap on the arrayBuffer path too', async () => {
    const response = {
      headers: new Headers(),
      body: null,
      arrayBuffer: async () => new Uint8Array(11).buffer,
    } as unknown as Response;
    await expect(readCapped(response, 10)).rejects.toThrow('reply too large');
  });

  it('returns nothing for an empty reply', async () => {
    expect(await readCapped(new Response(null, { status: 204 }), 10)).toEqual(new Uint8Array(0));
  });
});
