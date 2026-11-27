import { describe, it, expect, afterEach } from 'vitest';
import { mkdtempSync, rmSync, readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { randomBytes } from 'node:crypto';
import { SecretStore, SECRETS_FILE } from './secrets.ts';

const dirs: string[] = [];
const fresh = () => {
  const d = mkdtempSync(join(tmpdir(), 'atlas-secrets-'));
  dirs.push(d);
  return d;
};
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

const SECRET = 'sk-test-0123456789abcdef'; // privacy-scan: allow (a made-up test key)

describe('the secrets file', () => {
  it('keeps a key sealed on disk and gives it back with the data key', () => {
    const dir = fresh();
    const key = randomBytes(32);
    const store = new SecretStore(dir, key);
    expect(store.set('ai.endpoint.one', SECRET).ok).toBe(true);
    expect(readFileSync(join(dir, SECRETS_FILE)).includes(SECRET)).toBe(false);
    expect(new SecretStore(dir, key).get('ai.endpoint.one')).toBe(SECRET);
  });

  it('gives nothing to another key, and refuses names it does not use', () => {
    const dir = fresh();
    const store = new SecretStore(dir, randomBytes(32));
    store.set('ai.endpoint.one', SECRET);
    expect(new SecretStore(dir, randomBytes(32)).get('ai.endpoint.one')).toBeNull();
    expect(store.set('../escape', SECRET).ok).toBe(false);
    expect(store.set('ok-name', '').ok).toBe(false);
  });

  it('removes the file with the last secret, and keeps secrets in memory for an in-memory store', () => {
    const dir = fresh();
    const store = new SecretStore(dir, randomBytes(32));
    store.set('a', 'one');
    store.delete('a');
    expect(existsSync(join(dir, SECRETS_FILE))).toBe(false);

    const memory = new SecretStore(null, null);
    memory.set('a', 'one');
    expect(memory.get('a')).toBe('one');
  });
});
