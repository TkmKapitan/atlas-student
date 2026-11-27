/**
 * The Data page's encryption card: the desk sees how the key is held and can add a recovery copy,
 * and never sees the key.
 */

import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { ProviderRegistry } from '@atlas/ai';
import { KEY_FILE } from '@atlas/store';
import { createServer, type RunningServer } from './index.ts';

let running: RunningServer;
let dir: string;

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'atlas-data-routes-'));
  const r = await createServer({ port: 47_331, dataDir: dir, skipGuard: true, autoBackup: false, wal: false, registry: new ProviderRegistry() } as never);
  if (!r.ok) throw new Error(r.error.message);
  running = r.value;
});

afterAll(async () => {
  await running.close();
  rmSync(dir, { recursive: true, force: true });
});

const call = (path: string, init: RequestInit = {}) =>
  fetch(`${running.url}${path}`, {
    ...init,
    headers: {
      'x-atlas-token': running.token,
      ...(init.body !== undefined ? { 'content-type': 'application/json' } : {}),
    },
  });

describe('the encryption card', () => {
  it('says the folder is encrypted and has no recovery password yet, and shows no key', async () => {
    const res = await call('/api/data/encryption');
    expect(res.status).toBe(200);
    // Never into the browser's disk cache.
    expect(res.headers.get('cache-control')).toBe('no-store');
    const body = await res.json();
    expect(body).toEqual({ encrypted: true, holder: 'test', recovery: false });
    const key = JSON.parse(readFileSync(join(dir, KEY_FILE), 'utf8')).held as string;
    expect(JSON.stringify(body)).not.toContain(key);
  });

  it('refuses a short recovery password, and keeps a good one', async () => {
    const short = await call('/api/data/recovery-password', { method: 'POST', body: JSON.stringify({ password: 'short' }) });
    expect(short.status).toBe(400);
    const good = await call('/api/data/recovery-password', { method: 'POST', body: JSON.stringify({ password: 'a long enough password' }) });
    expect(good.status).toBe(200);
    expect(await (await call('/api/data/encryption')).json()).toMatchObject({ recovery: true });
  });

  it('will not set one without the session token', async () => {
    const res = await fetch(`${running.url}/api/data/recovery-password`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ password: 'another long password' }),
    });
    expect(res.status).toBe(403);
  });
});
