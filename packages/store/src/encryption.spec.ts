/**
 * Everything on disk is encrypted: a copied data folder is unreadable bytes without its key.
 */

import { describe, it, expect, afterEach } from 'vitest';
import { mkdtempSync, rmSync, readFileSync, writeFileSync, readdirSync, mkdirSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createHash, randomBytes } from 'node:crypto';
import Database from 'better-sqlite3-multiple-ciphers';
import { isErr } from '@atlas/contracts';
import { Store } from './store.ts';
import { dbPathFor, blobDirFor } from './paths.ts';
import { KEY_FILE, setRecoveryPassword, unlockWithPassword, keyState } from './keyring.ts';
import { createBackup } from './backup.ts';

const SECRET = 'MY-PRIVATE-NOTE-7f3a';
const dirs: string[] = [];
const fresh = (): string => {
  const d = mkdtempSync(join(tmpdir(), 'atlas-enc-'));
  dirs.push(d);
  return d;
};
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

const open = (dataDir: string) => Store.open({ dataDir, skipGuard: true, wal: false, autoBackup: false } as never);
const containsSecret = (dir: string): boolean => {
  const walk = (d: string): boolean =>
    readdirSync(d, { withFileTypes: true }).some((e) => (e.isDirectory() ? walk(join(d, e.name)) : readFileSync(join(d, e.name)).includes(SECRET)));
  return walk(dir);
};
const write = (store: Store) => store.db.run(`INSERT INTO setting (key, value_json, updated_at) VALUES ('note', ?, '2030-01-01T00:00:00Z')`, [JSON.stringify(SECRET)]);
const read = (store: Store) => store.db.get<{ value_json: string }>(`SELECT value_json FROM setting WHERE key = 'note'`)?.value_json;

describe('a data folder at rest', () => {
  it('holds nothing readable: not the database, not a picture, not a backup', () => {
    const dir = fresh();
    const opened = open(dir);
    if (isErr(opened)) throw new Error(opened.error.message);
    const store = opened.value;
    write(store);
    const blob = store.blobs.put(Buffer.from(`photo of the board: ${SECRET}`));
    if (isErr(blob)) throw new Error(blob.error.message);
    const backup = createBackup(store, 'manual');
    if (isErr(backup)) throw new Error(backup.error.message);
    store.close();

    expect(existsSync(join(dir, KEY_FILE))).toBe(true);
    expect(containsSecret(dir)).toBe(false);
    // And it all opens again with the key.
    const again = open(dir);
    if (isErr(again)) throw new Error(again.error.message);
    expect(read(again.value)).toContain(SECRET);
    expect(Buffer.from(again.value.blobs.get(blob.value.hash).ok ? (again.value.blobs.get(blob.value.hash) as { value: Uint8Array }).value : []).toString()).toContain(SECRET);
    again.value.close();
  });

  it('does not open a copy that came without its key, and does not make it a new one', () => {
    const dir = fresh();
    const opened = open(dir);
    if (isErr(opened)) throw new Error(opened.error.message);
    write(opened.value);
    opened.value.close();
    rmSync(join(dir, KEY_FILE));
    const copy = open(dir);
    expect(isErr(copy)).toBe(true);
    expect(existsSync(join(dir, KEY_FILE))).toBe(false);
    // Nor with somebody else's key.
    const raw = new Database(dbPathFor(dir));
    raw.pragma(`key = "x'${randomBytes(32).toString('hex')}'"`);
    expect(() => raw.prepare('SELECT count(*) FROM sqlite_master').get()).toThrow();
    raw.close();
  });

  it('encrypts a database written before encryption, in place, keeping what is in it', () => {
    const dir = fresh();
    mkdirSync(dir, { recursive: true });
    const plain = new Database(dbPathFor(dir));
    plain.exec(`CREATE TABLE legacy (body TEXT); INSERT INTO legacy VALUES ('${SECRET}')`);
    plain.close();
    // A picture stored in the clear, the old way.
    const legacyBlob = Buffer.from(`old picture ${SECRET}`);
    const hash = createHash('sha256').update(legacyBlob).digest('hex');
    mkdirSync(join(blobDirFor(dir), hash.slice(0, 2)), { recursive: true });
    writeFileSync(join(blobDirFor(dir), hash.slice(0, 2), hash), legacyBlob);

    const opened = open(dir);
    if (isErr(opened)) throw new Error(opened.error.message);
    expect(opened.value.db.get<{ body: string }>('SELECT body FROM legacy')?.body).toBe(SECRET);
    expect(opened.value.blobs.encryptLegacy().encrypted).toBe(1);
    expect(Buffer.from((opened.value.blobs.get(hash) as { value: Uint8Array }).value).toString()).toContain(SECRET);
    opened.value.close();
    expect(containsSecret(dir)).toBe(false);
  });

  it('comes back on a new computer with the recovery password, and not with a wrong one', () => {
    const dir = fresh();
    const opened = open(dir);
    if (isErr(opened)) throw new Error(opened.error.message);
    write(opened.value);
    expect(isErr(setRecoveryPassword(dir, opened.value.key!, 'short'))).toBe(true);
    expect(isErr(setRecoveryPassword(dir, opened.value.key!, 'correct horse battery'))).toBe(false);
    opened.value.close();

    // Another machine: the key held for this one is no use there.
    const file = JSON.parse(readFileSync(join(dir, KEY_FILE), 'utf8'));
    writeFileSync(join(dir, KEY_FILE), JSON.stringify({ ...file, held: randomBytes(32).toString('hex') }));
    expect(isErr(open(dir))).toBe(true);

    expect(isErr(unlockWithPassword(dir, 'wrong password'))).toBe(true);
    expect(isErr(unlockWithPassword(dir, 'correct horse battery'))).toBe(false);
    const back = open(dir);
    if (isErr(back)) throw new Error(back.error.message);
    expect(read(back.value)).toContain(SECRET);
    back.value.close();
  });

  it('says whether the folder opens here without making a key', () => {
    const dir = fresh();
    expect(keyState(dir)).toBe('none');
    expect(existsSync(join(dir, KEY_FILE))).toBe(false);
    const opened = open(dir);
    if (isErr(opened)) throw new Error(opened.error.message);
    opened.value.close();
    expect(keyState(dir)).toBe('open');
    // Held by Windows for another user: it does not come out here.
    const file = JSON.parse(readFileSync(join(dir, KEY_FILE), 'utf8'));
    writeFileSync(join(dir, KEY_FILE), JSON.stringify({ ...file, holder: 'dpapi', held: 'not a protected blob' }));
    expect(keyState(dir)).toBe('locked');
    writeFileSync(join(dir, KEY_FILE), '{ not json');
    expect(keyState(dir)).toBe('unreadable');
  });
});
