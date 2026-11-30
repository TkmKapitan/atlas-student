/**
 * The desk-discovery sweep's one request to strangers.
 *
 * `hello` is sent to every address on the network, paired or not — so its reply is the one
 * place an unauthenticated device gets to put bytes into the phone. These tests pin the cap
 * on that reply: a normal hello still finds the desk, and an oversized one is refused while
 * reading, not held whole and measured afterwards.
 */

import { describe, it, expect, afterEach, vi } from 'vitest';
import { findDesk } from './link.ts';

const DESK = 'http://192.168.1.50:4317';

/** One address answers with `reply`; every other address on the sweep has nothing there. */
function stubNetwork(reply: () => Response): void {
  vi.stubGlobal('fetch', (input: unknown) =>
    Promise.resolve(String(input).startsWith(`${DESK}/`) ? reply() : new Response(null, { status: 404 })),
  );
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('the hello sweep', () => {
  it('still finds a desk that answers with a small hello', async () => {
    stubNetwork(() => new Response(JSON.stringify({ atlas: 1, proofs: [] })));
    expect(await findDesk(DESK, null)).toBe(DESK);
  });

  it('caps a stranger\'s oversized hello instead of holding all of it', async () => {
    let cancelled = false;
    stubNetwork(() => {
      // A valid hello padded past 64 KB with whitespace: without the cap the phone would read
      // all of it and believe the stranger is a desk.
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(new TextEncoder().encode('{"atlas":1,"proofs":[]}'));
          controller.enqueue(new Uint8Array(40 * 1024).fill(32));
          controller.enqueue(new Uint8Array(40 * 1024).fill(32));
        },
        cancel() {
          cancelled = true;
        },
      });
      return new Response(stream);
    });
    expect(await findDesk(DESK, null)).toBeNull();
    expect(cancelled).toBe(true);
  });

  it('refuses a declared oversized hello without reading the body', async () => {
    let served: Response | undefined;
    stubNetwork(() => {
      served = new Response(
        new ReadableStream<Uint8Array>({
          pull(controller) {
            controller.enqueue(new Uint8Array(1));
          },
        }),
        { headers: { 'content-length': String(100 * 1024 * 1024) } },
      );
      return served;
    });
    expect(await findDesk(DESK, null)).toBeNull();
    expect(served?.bodyUsed).toBe(false);
  });
});
