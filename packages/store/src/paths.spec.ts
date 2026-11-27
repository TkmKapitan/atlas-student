import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, rmSync, existsSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { instant } from '@atlas/contracts';
import { Store } from './store.ts';
import {
  defaultDataDir,
  registryPath,
  dbPathFor,
  backupDirFor,
  inspectDataDir,
  lookupRegistry,
  listBackups,
} from './paths.ts';
import { studentContext } from './events.ts';

let dataDir: string;
let registryDir: string;
const saved = { data: process.env.ATLAS_DATA_DIR, reg: process.env.ATLAS_REGISTRY_DIR, empty: process.env.ATLAS_ALLOW_EMPTY };

beforeEach(() => {
  dataDir = mkdtempSync(join(tmpdir(), 'atlas-data-'));
  registryDir = mkdtempSync(join(tmpdir(), 'atlas-reg-'));
  process.env.ATLAS_REGISTRY_DIR = registryDir;
  delete process.env.ATLAS_ALLOW_EMPTY;
});

afterEach(() => {
  for (const d of [dataDir, registryDir]) rmSync(d, { recursive: true, force: true });
  restore('ATLAS_DATA_DIR', saved.data);
  restore('ATLAS_REGISTRY_DIR', saved.reg);
  restore('ATLAS_ALLOW_EMPTY', saved.empty);
});

function restore(key: string, value: string | undefined) {
  if (value === undefined) delete process.env[key];
  else process.env[key] = value;
}

/** Open a real on-disk store, write something, and close it cleanly. */
function seedRealStore(): number {
  const r = Store.open({ dataDir, wal: false });
  if (!r.ok) throw new Error(r.error.message);
  const store = r.value;
  const ctx = studentContext(instant('2026-09-03T09:00:00.000Z'));
  const inst = store.repo('institution').insert(ctx, { kind: 'university', name: 'Test U' });
  if (!inst.ok) throw new Error(inst.error.message);
  const head = store.events.head();
  store.close();
  return head;
}

describe('data directory choice', () => {
  it('defaults to a location that is neither %APPDATA% nor OneDrive-synced', () => {
    delete process.env.ATLAS_DATA_DIR;
    const dir = defaultDataDir();
    if (process.platform === 'win32') {
      // %APPDATA% gets wiped by cleaning tools; Desktop and Documents are often
      // OneDrive-redirected, and OneDrive + SQLite WAL corrupts.
      expect(dir.toLowerCase()).not.toContain('appdata');
      expect(dir.toLowerCase()).not.toContain('onedrive');
      expect(dir.toLowerCase()).toContain('atlas');
    }
    expect(dir.length).toBeGreaterThan(0);
  });

  it('is overridable with a single environment variable', () => {
    process.env.ATLAS_DATA_DIR = dataDir;
    expect(defaultDataDir()).toBe(dataDir);
  });

  it('keeps the registry under a different root than the data', () => {
    // One folder wipe must not destroy both the data and the record that data existed.
    process.env.ATLAS_DATA_DIR = dataDir;
    expect(registryPath().startsWith(dataDir)).toBe(false);
  });

  it('creates the full directory layout on first open', () => {
    const r = Store.open({ dataDir, wal: false });
    expect(r.ok).toBe(true);
    if (r.ok) r.value.close();
    for (const sub of ['blobs', 'backups', 'export']) {
      expect(existsSync(join(dataDir, sub)), `missing ${sub}/`).toBe(true);
    }
    expect(existsSync(dbPathFor(dataDir))).toBe(true);
  });
});

describe('the missing-data guard', () => {
  it('opens normally on a genuinely fresh install', () => {
    const verdict = inspectDataDir(dataDir);
    expect(verdict.kind).toBe('fresh_install');
    const r = Store.open({ dataDir, wal: false });
    expect(r.ok).toBe(true);
    if (r.ok) r.value.close();
  });

  it('records what it saw, under the separate registry root', () => {
    const head = seedRealStore();
    expect(head).toBeGreaterThan(0);
    const entry = lookupRegistry(dataDir);
    expect(entry).toBeDefined();
    expect(entry!.eventHead).toBe(head);
    expect(entry!.dbPath).toBe(dbPathFor(dataDir));
  });

  it('reopens a healthy store and keeps the same install id', () => {
    seedRealStore();
    const first = lookupRegistry(dataDir)!.installId;
    const r = Store.open({ dataDir, wal: false });
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.value.installId).toBe(first);
      expect(r.value.events.count()).toBeGreaterThan(0);
      r.value.close();
    }
  });

  it('REFUSES to start with an empty database after the folder is wiped', () => {
    // This is the scenario that matters: the student clears the folder, and a naive app
    // silently creates a fresh database and reports "0 courses" as though that were the truth.
    seedRealStore();
    rmSync(dataDir, { recursive: true, force: true }); // the wipe

    const verdict = inspectDataDir(dataDir);
    expect(verdict.kind).toBe('data_missing');

    const r = Store.open({ dataDir, wal: false });
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.error.kind).toBe('corrupt_data');
      expect(r.error.message).toMatch(/Student data appears to be missing/);
      expect(r.error.message).toMatch(/Refusing to start with an empty database/);
      // The error must be actionable, not just alarming.
      expect(r.error.message).toMatch(/ATLAS_ALLOW_EMPTY=1/);
      expect(r.error.details?.lastEventHead).toBeGreaterThan(0);
    }
  });

  it('also catches a truncated (zero-byte) database file', () => {
    seedRealStore();
    rmSync(dbPathFor(dataDir), { force: true });
    writeFileSync(dbPathFor(dataDir), '');
    const r = Store.open({ dataDir, wal: false });
    expect(r.ok).toBe(false);
  });

  it('lets the student deliberately start over with an explicit override', () => {
    seedRealStore();
    rmSync(dataDir, { recursive: true, force: true });

    process.env.ATLAS_ALLOW_EMPTY = '1';
    const r = Store.open({ dataDir, wal: false });
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.value.events.count()).toBe(0);
      r.value.close();
    }
  });

  it('names available backups in the error so recovery is obvious', () => {
    seedRealStore();
    const backups = backupDirFor(dataDir);
    mkdirSync(backups, { recursive: true });
    writeFileSync(join(backups, '2026-09-01T000000Z.db'), 'x');
    writeFileSync(join(backups, '2026-09-02T000000Z.db'), 'x');
    rmSync(dbPathFor(dataDir), { force: true });

    expect(listBackups(dataDir)[0]).toBe('2026-09-02T000000Z.db'); // newest first

    const r = Store.open({ dataDir, wal: false });
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.error.message).toMatch(/2 backup\(s\) found/);
      expect(r.error.message).toMatch(/2026-09-02T000000Z\.db/);
    }
  });

  it('says so plainly when there is nothing to restore from', () => {
    seedRealStore();
    rmSync(dataDir, { recursive: true, force: true });
    const r = Store.open({ dataDir, wal: false });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error.message).toMatch(/no backups found/);
  });

  it('does not fire for a store that never held any history', () => {
    // An empty-but-registered store is not data loss; it is an install nobody has used yet.
    const first = Store.open({ dataDir, wal: false });
    if (first.ok) first.value.close();
    rmSync(dbPathFor(dataDir), { force: true });

    const r = Store.open({ dataDir, wal: false });
    expect(r.ok).toBe(true);
    if (r.ok) r.value.close();
  });

  it('survives a corrupt registry file without blocking startup', () => {
    // The safety net must never become a dependency.
    seedRealStore();
    writeFileSync(registryPath(), '{ this is not json');
    const r = Store.open({ dataDir, wal: false });
    expect(r.ok).toBe(true);
    if (r.ok) r.value.close();
  });
});
