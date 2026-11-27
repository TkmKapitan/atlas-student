import { describe, it, expect, beforeAll, afterAll, afterEach } from 'vitest';
import { createServer, type Server } from 'node:http';
import { mkdtempSync, rmSync, readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { isErr } from '@atlas/contracts';
import { SECRETS_FILE } from '@atlas/store';
import { AtlasApp } from './app.ts';
import { addEndpoint, removeEndpoint, testEndpoint, aiChoice, setAiDeclined, listEndpoints } from './ai-endpoints.ts';

const KEY = 'sk-local-test-key-1234567890'; // privacy-scan: allow (a made-up test key)
let fake: Server;
let base: string;
const seenAuth: string[] = [];

beforeAll(async () => {
  fake = createServer((req, res) => {
    seenAuth.push(String(req.headers.authorization ?? ''));
    res.setHeader('content-type', 'application/json');
    if (req.url === '/v1/models') {
      res.end(JSON.stringify({ data: [{ id: 'tiny-chat-7b' }] }));
      return;
    }
    res.statusCode = 404;
    res.end('{}');
  });
  await new Promise<void>((resolve) => fake.listen(0, '127.0.0.1', resolve));
  const address = fake.address();
  base = `http://127.0.0.1:${typeof address === 'object' && address ? address.port : 0}/v1`;
});
afterAll(() => new Promise<void>((resolve) => fake.close(() => resolve())));

const dirs: string[] = [];
const open = (dir: string) => {
  const r = AtlasApp.open({ dataDir: dir, skipGuard: true, autoBackup: false, wal: false } as never);
  if (isErr(r)) throw new Error(r.error.message);
  return r.value;
};
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

describe('the AI the student connects', () => {
  it('tries an endpoint without keeping it', async () => {
    const r = await testEndpoint({ kind: 'openai_compatible', baseUrl: base, apiKey: KEY });
    expect(r.ok && r.value).toEqual({ models: ['tiny-chat-7b'], local: true });
    expect(seenAuth.at(-1)).toBe(`Bearer ${KEY}`);
  });

  it('keeps it with its key sealed, never shows the key, and brings it back on the next start', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'atlas-ai-'));
    dirs.push(dir);
    const app = open(dir);
    const added = await addEndpoint(app, { kind: 'openai_compatible', label: 'LM Studio', baseUrl: `${base}/`, apiKey: KEY });
    if (isErr(added)) throw new Error(added.error.message);
    expect(added.value).toMatchObject({ label: 'LM Studio', local: true, hasKey: true });
    expect(JSON.stringify(listEndpoints(app))).not.toContain(KEY);
    expect(aiChoice(app).ready).toBe(true);
    // Not in the database, and not readable in the secrets file either.
    expect(JSON.stringify(app.store.db.all('SELECT * FROM provider_config'))).not.toContain(KEY);
    expect(existsSync(join(dir, SECRETS_FILE))).toBe(true);
    expect(readFileSync(join(dir, SECRETS_FILE)).includes(KEY)).toBe(false);
    const id = added.value.id;
    app.close();

    const again = open(dir);
    expect(again.registry.get(id)).toBeDefined();
    expect((await removeEndpoint(again, id)).ok).toBe(true);
    expect(again.registry.get(id)).toBeUndefined();
    expect(listEndpoints(again)).toEqual([]);
    expect(existsSync(join(dir, SECRETS_FILE))).toBe(false);
    again.close();
  });

  it('will not send a key over plain HTTP to another machine, nor take one inside the address', async () => {
    const plain = await testEndpoint({ kind: 'openai_compatible', baseUrl: 'http://192.168.1.50:1234/v1', apiKey: KEY });
    expect(!plain.ok && plain.error.message).toMatch(/https/);
    const inUrl = await testEndpoint({ kind: 'openai_compatible', baseUrl: 'https://user:pass@example.com/v1' });
    expect(!inUrl.ok && inUrl.error.message).toMatch(/key field/);
    const notWeb = await testEndpoint({ kind: 'openai_compatible', baseUrl: 'file:///etc/passwd' });
    expect(notWeb.ok).toBe(false);
  });

  it('remembers a choice to go without AI, and forgets it once an AI is connected', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'atlas-ai-'));
    dirs.push(dir);
    const app = open(dir);
    expect(setAiDeclined(app, true).declined).toBe(true);
    await addEndpoint(app, { kind: 'openai_compatible', baseUrl: base });
    expect(aiChoice(app).declined).toBe(false);
    app.close();
  });
});
