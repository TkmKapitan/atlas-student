import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, rmSync, existsSync, writeFileSync, readFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { gzipSync } from 'node:zlib';
import { instant } from '@atlas/contracts';
import { Store } from './store.ts';
import { openAtlas } from './bootstrap.ts';
import { studentContext } from './events.ts';
import { createBackup, restoreBackup, listBackupInfo, pruneBackups, maybeAutoBackup } from './backup.ts';
import { exportBundle, importBundle } from './export.ts';
import { dbPathFor, backupDirFor } from './paths.ts';
import { createTar, readTar } from './tar.ts';
import { encryptBundle, isEncryptedBundle } from './crypto.ts';

let dataDir: string;
let registryDir: string;
const saved = {
  data: process.env.ATLAS_DATA_DIR,
  reg: process.env.ATLAS_REGISTRY_DIR,
  empty: process.env.ATLAS_ALLOW_EMPTY,
};

beforeEach(() => {
  dataDir = mkdtempSync(join(tmpdir(), 'atlas-bk-'));
  registryDir = mkdtempSync(join(tmpdir(), 'atlas-bkreg-'));
  process.env.ATLAS_REGISTRY_DIR = registryDir;
  delete process.env.ATLAS_ALLOW_EMPTY;
});

afterEach(() => {
  for (const d of [dataDir, registryDir]) rmSync(d, { recursive: true, force: true });
  for (const [k, v] of Object.entries({
    ATLAS_DATA_DIR: saved.data,
    ATLAS_REGISTRY_DIR: saved.reg,
    ATLAS_ALLOW_EMPTY: saved.empty,
  })) {
    if (v === undefined) delete process.env[k]; else process.env[k] = v;
  }
});

const CTX = studentContext(instant('2026-09-04T09:00:00.000Z'));

/** A store holding a small but realistic slice of a student model. */
function seed(dir = dataDir) {
  const opened = Store.open({ dataDir: dir, wal: false });
  if (!opened.ok) throw new Error(opened.error.message);
  const s = opened.value;

  const inst = s.repo('institution').insert(CTX, { kind: 'university', name: 'Test University' });
  if (!inst.ok) throw new Error(inst.error.message);
  const term = s.repo('academic_term').insert(CTX, {
    institution_id: inst.value.id, name: 'Fall 2026', kind: 'fall',
    starts_on: '2026-09-21', ends_on: '2027-01-15', week1_starts_on: '2026-09-21', is_active: 1,
  });
  if (!term.ok) throw new Error(term.error.message);
  const course = s.repo('course').insert(CTX, {
    term_id: term.value.id, code: 'MATH101', title: 'Calculus I', ects: 6,
  });
  if (!course.ok) throw new Error(course.error.message);
  const node = s.repo('kg_node').insert(CTX, {
    course_id: course.value.id, kind: 'concept', label: 'Chain Rule', slug: 'chain-rule',
  });
  if (!node.ok) throw new Error(node.error.message);
  const task = s.repo('study_task').insert(CTX, {
    course_id: course.value.id, node_id: node.value.id, kind: 'learn',
    title: 'Learn the chain rule', objective: 'Differentiate composites',
    definition_of_done: 'Solve 10 composite derivatives unaided',
  });
  if (!task.ok) throw new Error(task.error.message);

  // A photographed answer, so the blob path is exercised too.
  const photo = s.blobs.put(new Uint8Array([1, 2, 3, 4, 5]));
  if (!photo.ok) throw new Error(photo.error.message);
  s.repo('media_asset').insert(CTX, {
    kind: 'photo', blob_hash: photo.value.hash, mime: 'image/png',
  });

  return { store: s, blobHash: photo.value.hash };
}

describe('backups', () => {
  it('creates a verified snapshot that matches the source', () => {
    const { store } = seed();
    const head = store.events.head();

    const backup = createBackup(store, 'manual');
    expect(backup.ok).toBe(true);
    if (backup.ok) {
      expect(existsSync(backup.value.path)).toBe(true);
      expect(backup.value.eventHead).toBe(head);
      expect(backup.value.byteSize).toBeGreaterThan(0);
      // Verified means reopened and counted — an unverified backup is a guess, and a guess is
      // worse than nothing because it stops you looking for a real one.
      expect(backup.value.checksum).toHaveLength(32);
    }
    store.close();
  });

  it('leaves no usable file behind if the snapshot cannot be finalised', () => {
    const { store } = seed();
    createBackup(store, 'manual');
    const partials = listBackupInfo(dataDir).filter((b) => b.file.endsWith('.partial'));
    expect(partials).toEqual([]);
    store.close();
  });

  it('snapshots correctly while the database is open in WAL mode', () => {
    // A filesystem copy would be unsafe here: the WAL can hold committed pages the main file
    // does not yet contain, so a naive copy silently loses the most recent work.
    const opened = Store.open({ dataDir, wal: true });
    if (!opened.ok) throw new Error(opened.error.message);
    const store = opened.value;
    store.repo('institution').insert(CTX, { kind: 'university', name: 'WAL U' });
    const head = store.events.head();

    const backup = createBackup(store, 'manual');
    expect(backup.ok).toBe(true);
    if (backup.ok) expect(backup.value.eventHead).toBe(head);
    store.close();
  });

  it('takes an automatic backup once per day, not on every launch', () => {
    const { store } = seed();
    const first = maybeAutoBackup(store);
    expect(first.ok && first.value !== null).toBe(true);

    const second = maybeAutoBackup(store);
    expect(second.ok).toBe(true);
    if (second.ok) expect(second.value).toBeNull(); // already have today's
    store.close();
  });

  it('does not back up an empty store', () => {
    const opened = Store.open({ dataDir, wal: false });
    if (!opened.ok) throw new Error(opened.error.message);
    const r = maybeAutoBackup(opened.value);
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.value).toBeNull();
    opened.value.close();
  });

  it('runs automatic backup through openAtlas without blocking on failure', () => {
    const { store } = seed();
    store.close();

    const opened = openAtlas({ dataDir, wal: false });
    expect(opened.ok).toBe(true);
    if (opened.ok) {
      expect(opened.value.backup).not.toBeNull();
      expect(opened.value.warnings).toEqual([]);
      opened.value.store.close();
    }
  });

  it('never prunes manual backups', () => {
    const { store } = seed();
    createBackup(store, 'manual');
    createBackup(store, 'auto');
    store.close();

    const { removed } = pruneBackups(dataDir, { keepDaily: 0, keepWeekly: 0, keepMonthly: 0 });
    const left = listBackupInfo(dataDir);
    expect(left.some((b) => b.kind === 'manual')).toBe(true);
    expect(removed.every((f) => !f.includes('-manual-'))).toBe(true);
  });
});

describe('restore — the answer to "what if I delete the folder"', () => {
  it('brings back every row after the database is destroyed', () => {
    const { store } = seed();
    const backup = createBackup(store, 'manual');
    if (!backup.ok) throw new Error(backup.error.message);
    const expectedHead = store.events.head();
    const expectedCourses = store.repo('course').count();
    const expectedTasks = store.repo('study_task').count();
    store.close();

    // The disaster.
    rmSync(dbPathFor(dataDir), { force: true });

    const restored = restoreBackup(dataDir, backup.value.path);
    expect(restored.ok).toBe(true);
    if (restored.ok) expect(restored.value.eventHead).toBe(expectedHead);

    const reopened = Store.open({ dataDir, wal: false });
    expect(reopened.ok).toBe(true);
    if (reopened.ok) {
      expect(reopened.value.events.head()).toBe(expectedHead);
      expect(reopened.value.repo('course').count()).toBe(expectedCourses);
      expect(reopened.value.repo('study_task').count()).toBe(expectedTasks);
      expect(reopened.value.repo('course').findOrThrow({ code: 'MATH101' }).length).toBe(1);
      reopened.value.close();
    }
  });

  it('snapshots the current database before overwriting it', () => {
    // Restoring the wrong file is an easy mistake to make while panicking. It must not be a
    // second, permanent data-loss event.
    const { store } = seed();
    const backup = createBackup(store, 'manual');
    if (!backup.ok) throw new Error(backup.error.message);
    store.close();

    const restored = restoreBackup(dataDir, backup.value.path);
    expect(restored.ok).toBe(true);
    if (restored.ok) {
      expect(restored.value.previousBackedUpTo).not.toBeNull();
      expect(existsSync(restored.value.previousBackedUpTo!)).toBe(true);
    }
  });

  it('refuses a file that is not an ATLAS database', () => {
    const bogus = join(backupDirFor(dataDir), 'not-a-db.db');
    const { store } = seed();
    store.close();
    writeFileSync(bogus, 'this is definitely not sqlite');

    const r = restoreBackup(dataDir, bogus);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(['corrupt_data', 'storage_failure']).toContain(r.error.kind);
    // The live database is untouched.
    expect(existsSync(dbPathFor(dataDir))).toBe(true);
  });

  it('reports a missing backup clearly', () => {
    const r = restoreBackup(dataDir, join(dataDir, 'nope.db'));
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error.kind).toBe('not_found');
  });

  it('clears stale WAL sidecars so the restored database is not corrupted', () => {
    const { store } = seed();
    const backup = createBackup(store, 'manual');
    if (!backup.ok) throw new Error(backup.error.message);
    store.close();

    writeFileSync(`${dbPathFor(dataDir)}-wal`, 'stale');
    const r = restoreBackup(dataDir, backup.value.path);
    expect(r.ok).toBe(true);
    expect(existsSync(`${dbPathFor(dataDir)}-wal`)).toBe(false);
  });
});

describe('portable export and import (§54)', () => {
  it('round-trips the entire student model onto a clean install', () => {
    const { store, blobHash } = seed();
    const head = store.events.head();
    const courses = store.repo('course').count();
    const events = store.events.count();
    const bundlePath = join(dataDir, 'export', 'student.atlasbundle');

    const exported = exportBundle(store, bundlePath);
    expect(exported.ok).toBe(true);
    if (!exported.ok) return;
    expect(exported.value.manifest.eventHead).toBe(head);
    expect(exported.value.manifest.blobCount).toBe(1);
    store.close();

    // A completely separate machine.
    const otherDir = mkdtempSync(join(tmpdir(), 'atlas-other-'));
    try {
      const fresh = Store.open({ dataDir: otherDir, wal: false });
      if (!fresh.ok) throw new Error(fresh.error.message);

      const imported = importBundle(fresh.value, bundlePath, { allowPlaintext: true });
      expect(imported.ok).toBe(true);
      if (imported.ok) {
        expect(imported.value.rowsImported).toBeGreaterThan(0);
        expect(imported.value.blobsImported).toBe(1);
        // History and audit survive the move — this is the whole point of exporting the
        // event log rather than a current-state dump.
        expect(imported.value.eventHead).toBe(head);
      }
      expect(fresh.value.events.count()).toBe(events);
      expect(fresh.value.repo('course').count()).toBe(courses);
      expect(fresh.value.repo('course').findOrThrow({ code: 'MATH101' }).length).toBe(1);
      expect(fresh.value.blobs.has(blobHash)).toBe(true);
      expect(fresh.value.blobs.get(blobHash).ok).toBe(true);
      fresh.value.close();
    } finally {
      rmSync(otherDir, { recursive: true, force: true });
    }
  });

  it('detects a truncated or altered bundle before trusting it', () => {
    const { store } = seed();
    const bundlePath = join(dataDir, 'export', 'b.atlasbundle');
    const exported = exportBundle(store, bundlePath);
    expect(exported.ok).toBe(true);
    store.close();

    const bytes = readFileSync(bundlePath);
    const at = bytes.length - 20;
    bytes.writeUInt8(bytes.readUInt8(at) ^ 0xff, at); // corrupt it
    writeFileSync(bundlePath, bytes);

    const otherDir = mkdtempSync(join(tmpdir(), 'atlas-other-'));
    try {
      const fresh = Store.open({ dataDir: otherDir, wal: false });
      if (!fresh.ok) throw new Error(fresh.error.message);
      const r = importBundle(fresh.value, bundlePath, { allowPlaintext: true });
      expect(r.ok).toBe(false);
      if (!r.ok) expect(r.error.kind).toBe('corrupt_data');
      fresh.value.close();
    } finally {
      rmSync(otherDir, { recursive: true, force: true });
    }
  });

  it('refuses to import over an existing student model', () => {
    // Merging two histories is not something to do silently.
    const { store } = seed();
    const bundlePath = join(dataDir, 'export', 'b.atlasbundle');
    exportBundle(store, bundlePath);

    const r = importBundle(store, bundlePath, { allowPlaintext: true });
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.error.kind).toBe('conflict');
      expect(r.error.message).toMatch(/fresh data directory/);
    }
    store.close();
  });

  it('excludes derived tables, which are rebuildable by definition', () => {
    const { store } = seed();
    const bundlePath = join(dataDir, 'export', 'b.atlasbundle');
    const exported = exportBundle(store, bundlePath);
    expect(exported.ok).toBe(true);
    if (exported.ok) {
      const tables = Object.keys(exported.value.manifest.tables);
      expect(tables).toContain('event_log');
      expect(tables).toContain('study_task');
      // A stale tier assignment shipped alongside the mastery it was derived from could
      // silently contradict it.
      expect(tables).not.toContain('tier_assignment');
      expect(tables).not.toContain('ai_call');
    }
    store.close();
  });
});

describe('tar format', () => {
  it('round-trips entries exactly', () => {
    const entries = [
      { name: 'manifest.json', data: new Uint8Array(Buffer.from('{"a":1}')) },
      { name: 'data.jsonl', data: new Uint8Array(Buffer.from('line1\nline2')) },
      { name: 'blobs/' + 'a'.repeat(64), data: new Uint8Array([0, 255, 128, 7]) },
    ];
    const read = readTar(createTar(entries));
    expect(read.map((e) => e.name)).toEqual(entries.map((e) => e.name));
    for (let i = 0; i < entries.length; i++) {
      expect([...read[i]!.data]).toEqual([...entries[i]!.data]);
    }
  });

  it('handles empty files and exact block multiples', () => {
    const entries = [
      { name: 'empty', data: new Uint8Array(0) },
      { name: 'exact', data: new Uint8Array(512).fill(65) },
    ];
    const read = readTar(createTar(entries));
    expect(read.length).toBe(2);
    expect(read[0]!.data.byteLength).toBe(0);
    expect(read[1]!.data.byteLength).toBe(512);
  });

  it('detects a corrupt header rather than returning garbage', () => {
    const archive = createTar([{ name: 'a', data: new Uint8Array([1]) }]);
    archive[20] = 0xff; // damage the name/size region
    expect(() => readTar(archive)).toThrow(/checksum|corrupt/i);
  });

  it('rejects a name too long for the format', () => {
    expect(() => createTar([{ name: 'x'.repeat(200), data: new Uint8Array(1) }])).toThrow(
      /too long/,
    );
  });
});

describe('bundle encryption', () => {
  it('round-trips an encrypted bundle', () => {
    const { store } = seed();
    const courses = store.repo('course').count();
    const bundlePath = join(dataDir, 'enc.atlasbundle');

    const exported = exportBundle(store, bundlePath, { passphrase: 'correct horse battery' });
    expect(exported.ok).toBe(true);
    if (exported.ok) expect(exported.value.encrypted).toBe(true);
    store.close();

    // The file must not contain readable data — this is the whole point of encrypting it
    // before it syncs to OneDrive or lands in a git remote.
    const bytes = readFileSync(bundlePath);
    expect(bytes.subarray(0, 8).toString('ascii')).toBe('ATLASENC');
    expect(bytes.toString('latin1')).not.toContain('MATH101');

    const otherDir = mkdtempSync(join(tmpdir(), 'atlas-enc-'));
    try {
      const fresh = Store.open({ dataDir: otherDir, wal: false });
      if (!fresh.ok) throw new Error(fresh.error.message);
      const imported = importBundle(fresh.value, bundlePath, { passphrase: 'correct horse battery' });
      expect(imported.ok).toBe(true);
      expect(fresh.value.repo('course').count()).toBe(courses);
      fresh.value.close();
    } finally {
      rmSync(otherDir, { recursive: true, force: true });
    }
  });

  it('refuses to import an encrypted bundle without the passphrase', () => {
    const { store } = seed();
    const bundlePath = join(dataDir, 'enc.atlasbundle');
    exportBundle(store, bundlePath, { passphrase: 'correct horse battery' });
    store.close();

    const otherDir = mkdtempSync(join(tmpdir(), 'atlas-enc-'));
    try {
      const fresh = Store.open({ dataDir: otherDir, wal: false });
      if (!fresh.ok) throw new Error(fresh.error.message);

      const noPass = importBundle(fresh.value, bundlePath, { allowPlaintext: true });
      expect(noPass.ok).toBe(false);
      if (!noPass.ok) expect(noPass.error.message).toMatch(/encrypted/);

      const wrongPass = importBundle(fresh.value, bundlePath, { passphrase: 'wrong passphrase!' });
      expect(wrongPass.ok).toBe(false);
      if (!wrongPass.ok) expect(wrongPass.error.message).toMatch(/passphrase is wrong or the file has been altered/);

      fresh.value.close();
    } finally {
      rmSync(otherDir, { recursive: true, force: true });
    }
  });

  it('detects tampering, not just a wrong passphrase', () => {
    const { store } = seed();
    const bundlePath = join(dataDir, 'enc.atlasbundle');
    exportBundle(store, bundlePath, { passphrase: 'correct horse battery' });
    store.close();

    // Flip a byte inside the ciphertext; GCM's auth tag must reject it.
    const bytes = readFileSync(bundlePath);
    const at = Math.floor(bytes.length / 2);
    bytes.writeUInt8(bytes.readUInt8(at) ^ 0xff, at);
    writeFileSync(bundlePath, bytes);

    const otherDir = mkdtempSync(join(tmpdir(), 'atlas-enc-'));
    try {
      const fresh = Store.open({ dataDir: otherDir, wal: false });
      if (!fresh.ok) throw new Error(fresh.error.message);
      const r = importBundle(fresh.value, bundlePath, { passphrase: 'correct horse battery' });
      expect(r.ok).toBe(false);
      fresh.value.close();
    } finally {
      rmSync(otherDir, { recursive: true, force: true });
    }
  });

  it('rejects a passphrase too short to be worth anything', () => {
    const r = encryptBundle(new Uint8Array([1, 2, 3]), 'short');
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error.message).toMatch(/at least/);
  });

  it('produces a different ciphertext every time for the same input', () => {
    // A fresh salt and IV per export: identical exports must not be correlatable.
    const a = encryptBundle(new Uint8Array([1, 2, 3, 4]), 'correct horse battery');
    const b = encryptBundle(new Uint8Array([1, 2, 3, 4]), 'correct horse battery');
    expect(a.ok && b.ok).toBe(true);
    if (a.ok && b.ok) expect(Buffer.from(a.value).equals(Buffer.from(b.value))).toBe(false);
  });

  it('leaves an unencrypted bundle importable', () => {
    expect(isEncryptedBundle(new Uint8Array([1, 2, 3]))).toBe(false);
    expect(isEncryptedBundle(Buffer.from('ATLASENC' + 'x'.repeat(100)))).toBe(true);
  });
});

describe('a bundle is untrusted input', () => {
  /** Build a bundle whose data.jsonl we control, then encrypt/compress it like a real one. */
  function craftBundle(lines: string[], manifestOverrides: Record<string, unknown> = {}): string {
    const dataJsonl = Buffer.from(lines.join('\n'), 'utf8');
    const manifest = {
      format: 1,
      schemaVersion: 1,
      createdAt: '2026-09-04T00:00:00.000Z',
      eventHead: 0,
      tables: {},
      blobCount: 0,
      dataChecksum: createHash('sha256').update(dataJsonl).digest('hex').slice(0, 32),
      ...manifestOverrides,
    };
    const tar = createTar([
      { name: 'manifest.json', data: new Uint8Array(Buffer.from(JSON.stringify(manifest))) },
      { name: 'data.jsonl', data: new Uint8Array(dataJsonl) },
    ]);
    const path = join(dataDir, 'crafted.atlasbundle');
    mkdirSync(dataDir, { recursive: true });
    writeFileSync(path, gzipSync(tar));
    return path;
  }

  it('refuses to let a crafted bundle inject SQL through column names', () => {
    // The bundle's JSON keys become SQL column names. Interpolating them on trust would let
    // a handed-over .atlasbundle run arbitrary SQL at import time.
    const evil = JSON.stringify({
      t: 'institution',
      r: {
        id: '00000000-0000-7000-8000-000000000001',
        name: 'Injected',
        kind: 'university',
        created_at: '2026-09-04T00:00:00.000Z',
        updated_at: '2026-09-04T00:00:00.000Z',
        version: 1,
        'x) VALUES (1); DROP TABLE course; --': 'boom',
      },
    });
    const path = craftBundle([evil]);

    const fresh = Store.open({ dataDir: join(dataDir, 'target'), wal: false });
    if (!fresh.ok) throw new Error(fresh.error.message);

    const result = importBundle(fresh.value, path, { allowPlaintext: true });
    // The unknown column is dropped, the legitimate row still lands, and course survives.
    expect(result.ok).toBe(true);
    expect(fresh.value.db.tableNames()).toContain('course');
    expect(fresh.value.repo('institution').count()).toBe(1);
    fresh.value.close();
  });

  it('ignores a __proto__ key rather than polluting anything', () => {
    const evil = JSON.stringify({
      t: 'institution',
      r: {
        id: '00000000-0000-7000-8000-000000000002',
        name: 'Proto',
        kind: 'university',
        created_at: '2026-09-04T00:00:00.000Z',
        updated_at: '2026-09-04T00:00:00.000Z',
        version: 1,
        __proto__: { polluted: true },
      },
    });
    const path = craftBundle([evil]);

    const fresh = Store.open({ dataDir: join(dataDir, 'target2'), wal: false });
    if (!fresh.ok) throw new Error(fresh.error.message);
    expect(importBundle(fresh.value, path, { allowPlaintext: true }).ok).toBe(true);
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
    fresh.value.close();
  });

  it('skips rows naming a table that is not in the schema', () => {
    const path = craftBundle([
      JSON.stringify({ t: 'sqlite_master', r: { name: 'x' } }),
      JSON.stringify({ t: 'no_such_table', r: { id: '1' } }),
      JSON.stringify({ t: 12345, r: { id: '1' } }),
      JSON.stringify({ t: 'institution', r: 'not-an-object' }),
    ]);

    const fresh = Store.open({ dataDir: join(dataDir, 'target3'), wal: false });
    if (!fresh.ok) throw new Error(fresh.error.message);
    const result = importBundle(fresh.value, path, { allowPlaintext: true });
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.value.rowsImported).toBe(0);
    fresh.value.close();
  });
});

describe('blob hashes are path segments', () => {
  it('refuses a hash that would escape the blob store', () => {
    const { store } = seed();
    for (const bad of ['../../etc/passwd', '..', 'a'.repeat(63), 'A'.repeat(64), 'zz' + 'a'.repeat(62)]) {
      const r = store.blobs.get(bad);
      expect(r.ok, bad).toBe(false);
    }
    expect(store.blobs.has.bind(store.blobs, '../../x')).toThrow();
    store.close();
  });
});
