/**
 * The phone's own sweep request, through the native HTTP door.
 *
 * The native stack hands over the whole body at once and its readTimeout restarts with every
 * byte, so the request carries a total deadline of its own: a host that trickles bytes forever
 * is dropped like any other failure, and an oversized reply is still dropped (null), not thrown.
 */

import { describe, it, expect, afterEach, vi } from 'vitest';
import { phoneGet } from './discover.ts';
import { MAX_BODY_BYTES } from '@atlas/kernel/discover';

const FEED = 'https://www.youtube.com/feeds/videos.xml?channel_id=UC123';

type Reply = { status: number; data: unknown; url?: string };

function stubNative(request: (options: Record<string, unknown>) => Promise<Reply>): void {
  vi.stubGlobal('Capacitor', {
    isNativePlatform: () => true,
    Plugins: { CapacitorHttp: { request } },
  });
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('the phone sweep request', () => {
  it('returns a normal reply unchanged', async () => {
    stubNative(async () => ({ status: 200, data: '<feed>ok</feed>' }));
    expect(await phoneGet(FEED)).toBe('<feed>ok</feed>');
  });

  it('hands the native stack its per-read timeouts', async () => {
    const request = vi.fn(async (_options: Record<string, unknown>) => ({ status: 200, data: 'ok' }));
    stubNative(request);
    await phoneGet(FEED);
    const options = request.mock.calls[0]![0]!;
    expect(options.connectTimeout).toBeTypeOf('number');
    expect(options.readTimeout).toBeTypeOf('number');
  });

  it('drops a reply over the kernel\'s cap, without throwing', async () => {
    stubNative(async () => ({ status: 200, data: 'x'.repeat(MAX_BODY_BYTES + 1) }));
    expect(await phoneGet(FEED)).toBeNull();
  });

  it('gives a trickling reply a total deadline and moves on', async () => {
    vi.useFakeTimers();
    // The native read never settles: per-read timeouts keep restarting on every byte.
    stubNative(() => new Promise<Reply>(() => {}));
    const pending = phoneGet(FEED);
    await vi.advanceTimersByTimeAsync(20_000);
    expect(await pending).toBeNull();
  });

  it('does not ask a host nobody allowed', async () => {
    const request = vi.fn(async () => ({ status: 200, data: 'x' }));
    stubNative(request);
    expect(await phoneGet('https://evil.example/feed')).toBeNull();
    expect(request).not.toHaveBeenCalled();
  });
});
