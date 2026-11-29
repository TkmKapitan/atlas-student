/**
 * Opening a bundle must not hold the thread: a sync pull can face a remote full of files
 * that each demand a key derivation, and the core serves the application from this thread.
 */

import { describe, it, expect, beforeAll } from 'vitest';
import { encryptBundle, decryptBundleAsync } from './crypto.ts';

const PASS = 'a-long-shared-passphrase';
const PLAIN = Buffer.from('the student’s whole history, in one bundle');

let sealed: Uint8Array;
beforeAll(() => {
  const r = encryptBundle(PLAIN, PASS);
  if (!r.ok) throw new Error(r.error.message);
  sealed = r.value;
});

describe('opening a bundle without holding the thread', () => {
  it('opens what the synchronous path sealed — old backups still open', async () => {
    const opened = await decryptBundleAsync(sealed, PASS);
    expect(opened.ok).toBe(true);
    if (opened.ok) expect(Buffer.from(opened.value)).toEqual(PLAIN);
  });

  it('lets the event loop turn while the key is derived', async () => {
    let settled = false;
    const pending = decryptBundleAsync(sealed, PASS).then((r) => {
      settled = true;
      return r;
    });
    await new Promise((r) => setTimeout(r, 0));
    // scrypt at this cost takes a good fraction of a second; run synchronously it would have
    // finished before this timer ever fired.
    expect(settled).toBe(false);
    const opened = await pending;
    expect(opened.ok).toBe(true);
  });

  it('refuses a tampered bundle', async () => {
    const bytes = Buffer.from(sealed);
    const at = bytes.length - 1;
    bytes.writeUInt8(bytes.readUInt8(at) ^ 0xff, at);
    expect((await decryptBundleAsync(bytes, PASS)).ok).toBe(false);
  });

  it('refuses a wrong passphrase', async () => {
    expect((await decryptBundleAsync(sealed, 'a-different-passphrase')).ok).toBe(false);
  });
});
