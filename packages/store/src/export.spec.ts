/**
 * A bundle is untrusted input, and the import must refuse to do unbounded work on it: inflate a
 * bomb, materialise an impossible page count, or prepare a statement per varied row. Each refusal
 * here is exercised with a tiny crafted file and a small limit, so the test is fast and allocates
 * almost nothing — the point is that the import returns an error rather than looping or growing.
 */

import { describe, it, expect, afterEach } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createHash } from 'node:crypto';
import { gzipSync } from 'node:zlib';
import { Store } from './store.ts';
import { importBundle, BUNDLE_LIMITS, inflateCap, BUNDLE_FORMAT } from './export.ts';
import { createTar } from './tar.ts';
import { SCHEMA_VERSION } from './schema/migrate.ts';

const dirs: string[] = [];
const fresh = () => {
  const d = mkdtempSync(join(tmpdir(), 'atlas-export-'));
  dirs.push(d);
  return d;
};
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

const open = (dataDir: string) => {
  const r = Store.open({ dataDir, wal: false, autoBackup: false, skipGuard: true } as never);
  if (!r.ok) throw new Error(r.error.message);
  return r.value;
};

/** A plaintext bundle carrying exactly the given data.jsonl lines, with a matching checksum. */
const writeBundle = (lines: string[]): string => {
  const data = Buffer.from(lines.join('\n'), 'utf8');
  const manifest = {
    format: BUNDLE_FORMAT,
    schemaVersion: SCHEMA_VERSION,
    createdAt: '2030-01-01T00:00:00.000Z',
    eventHead: 0,
    tables: {},
    blobCount: 0,
    dataChecksum: createHash('sha256').update(data).digest('hex').slice(0, 32),
  };
  const entries = [
    { name: 'manifest.json', data: new Uint8Array(Buffer.from(JSON.stringify(manifest), 'utf8')) },
    { name: 'data.jsonl', data: new Uint8Array(data) },
  ];
  const path = join(fresh(), 'crafted.atlasbundle');
  writeFileSync(path, gzipSync(createTar(entries)));
  return path;
};

const noteRow = (id: string, extra: Record<string, unknown> = {}) =>
  JSON.stringify({ t: 'note', r: { id, title: id, slug: id, created_at: '2030-01-01T00:00:00.000Z', updated_at: '2030-01-01T00:00:00.000Z', version: 1, ...extra } });

const docRow = (pageCount: unknown) =>
  JSON.stringify({ t: 'document', r: { id: 'd1', filename: 'x.pdf', mime: 'application/pdf', byte_size: 1, blob_hash: 'h'.repeat(64), page_count: pageCount, ingest_state: 'parsed', created_at: '2030-01-01T00:00:00.000Z', updated_at: '2030-01-01T00:00:00.000Z', version: 1 } });

describe('importing a bundle of a term\'s work', () => {
  it('leaves nothing behind when it refuses a bundle whose rows do not hold together', () => {
    const target = open(fresh());
    const orphan = JSON.parse(docRow(3)) as { t: string; r: Record<string, unknown> };
    orphan.r.course_id = 'no-such-course';
    const r = importBundle(target, writeBundle([noteRow('n1'), JSON.stringify(orphan)]), { allowPlaintext: true });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error.kind).toBe('corrupt_data');
    expect(target.db.get<{ n: number }>('SELECT count(*) AS n FROM note')?.n).toBe(0);
    expect(target.db.get<{ n: number }>('SELECT count(*) AS n FROM document')?.n).toBe(0);
    target.close();
  });

  it('refuses a JSON column that is not JSON, rather than keep a row every later read would choke on', () => {
    const target = open(fresh());
    const bad = JSON.stringify({ t: 'event_log', r: { id: 'e1', actor: 'student', event_kind: 'note.created', entity_kind: 'note', entity_id: 'x', payload_json: 'not json', occurred_at: '2030-01-01T00:00:00.000Z' } });
    const r = importBundle(target, writeBundle([bad]), { allowPlaintext: true });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error.message).toMatch(/not JSON/);
    expect(target.db.get<{ n: number }>("SELECT count(*) AS n FROM event_log WHERE id = 'e1'")?.n).toBe(0);
    target.close();
  });

  it('takes a small honest bundle unchanged', () => {
    const target = open(fresh());
    const path = writeBundle([noteRow('n1')]);
    const r = importBundle(target, path, { allowPlaintext: true });
    expect(r.ok).toBe(true);
    expect(target.db.get<{ n: number }>('SELECT count(*) AS n FROM note')?.n).toBe(1);
    target.close();
  });

  it('lets a bundle inflate in proportion to its own size: a real one opens, a bomb does not', () => {
    // PDFs and photos barely shrink: 300 MB compressed may become the full 2 GB allowed.
    expect(inflateCap(300 * 1024 * 1024, BUNDLE_LIMITS)).toBe(BUNDLE_LIMITS.maxBytes);
    // A few kilobytes may become no more than the small allowance, not gigabytes.
    expect(inflateCap(4096, BUNDLE_LIMITS)).toBe(4096 * BUNDLE_LIMITS.maxRatio + BUNDLE_LIMITS.ratioAllowance);
    expect(inflateCap(4096, BUNDLE_LIMITS)).toBeLessThan(100 * 1024 * 1024);
  });

  it('refuses a small bundle that would inflate far past its own size', () => {
    // A megabyte of zeros gzips to about a kilobyte: with no allowance, twenty times that is far short.
    const path = join(fresh(), 'bomb.atlasbundle');
    writeFileSync(path, gzipSync(Buffer.alloc(1024 * 1024)));
    const target = open(fresh());
    const r = importBundle(target, path, { allowPlaintext: true }, { ...BUNDLE_LIMITS, ratioAllowance: 0 });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error.message).toMatch(/inflates to more than/);
    target.close();
  });

  it('refuses a bundle that inflates past the size a term needs, without reading it all', () => {
    // A megabyte of zeros gzips to about a kilobyte; the limit is set far below its inflated size.
    const path = join(fresh(), 'bomb.atlasbundle');
    writeFileSync(path, gzipSync(Buffer.alloc(1024 * 1024)));
    const target = open(fresh());
    const r = importBundle(target, path, { allowPlaintext: true }, { ...BUNDLE_LIMITS, maxBytes: 1024 });
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.error.kind).toBe('validation_failed');
      expect(r.error.message).toMatch(/inflates to more than/);
    }
    target.close();
  });

  it('refuses a bundle with more entries than a term\'s work should hold', () => {
    const target = open(fresh());
    const path = writeBundle([noteRow('n1')]); // manifest.json + data.jsonl = 2 entries
    const r = importBundle(target, path, { allowPlaintext: true }, { ...BUNDLE_LIMITS, maxEntries: 1 });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error.message).toMatch(/entries/);
    target.close();
  });

  it('refuses a many-entry bundle while parsing, as a validation failure rather than corrupt data', () => {
    // The cap must reach readTar itself: a crafted archive of tiny zero-size entries is
    // refused before they are all materialised in memory, not after.
    const target = open(fresh());
    const filler = Array.from({ length: 100 }, (_, i) => ({ name: `f${i}`, data: new Uint8Array(0) }));
    const path = join(fresh(), 'many.atlasbundle');
    writeFileSync(path, gzipSync(createTar(filler)));
    const r = importBundle(target, path, { allowPlaintext: true }, { ...BUNDLE_LIMITS, maxEntries: 5 });
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.error.kind).toBe('validation_failed');
      expect(r.error.message).toMatch(/entries/);
    }
    target.close();
  });

  it('refuses a bundle with more rows than a term\'s work should hold', () => {
    const target = open(fresh());
    const path = writeBundle([noteRow('n1'), noteRow('n2')]);
    const r = importBundle(target, path, { allowPlaintext: true }, { ...BUNDLE_LIMITS, maxRows: 1 });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error.message).toMatch(/more than 1 rows/);
    expect(target.db.get<{ n: number }>('SELECT count(*) AS n FROM note')?.n).toBe(0);
    target.close();
  });

  it('refuses a bundle with more rows of one table than a term\'s work should hold', () => {
    const target = open(fresh());
    const path = writeBundle([noteRow('n1'), noteRow('n2')]);
    const r = importBundle(target, path, { allowPlaintext: true }, { ...BUNDLE_LIMITS, maxRowsPerTable: 1 });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error.message).toMatch(/rows of note/);
    target.close();
  });

  it('refuses a bundle that varies its column sets row by row, so the statement cache cannot grow without bound', () => {
    const target = open(fresh());
    const path = writeBundle([
      noteRow('n1'),
      noteRow('n2', { body: 'x' }),
      noteRow('n3', { pinned: 0 }),
    ]);
    const r = importBundle(target, path, { allowPlaintext: true }, { ...BUNDLE_LIMITS, maxInsertShapes: 2 });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error.message).toMatch(/column sets/);
    target.close();
  });
});

describe('a declared page count', () => {
  it.each([1e9, -1, 2.5, 20_001])('refuses %s, which is not a whole number of pages a real document could have', (bad) => {
    const target = open(fresh());
    const path = writeBundle([docRow(bad)]);
    const r = importBundle(target, path, { allowPlaintext: true });
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.error.kind).toBe('validation_failed');
      expect(r.error.message).toMatch(/page_count/);
    }
    expect(target.db.get<{ n: number }>('SELECT count(*) AS n FROM document')?.n).toBe(0);
    target.close();
  });

  it.each([0, 400, 20_000])('takes %s, a page count within the bound', (good) => {
    const target = open(fresh());
    const path = writeBundle([docRow(good)]);
    const r = importBundle(target, path, { allowPlaintext: true });
    expect(r.ok).toBe(true);
    expect(target.db.get<{ page_count: number }>('SELECT page_count FROM document')?.page_count).toBe(good);
    target.close();
  });
});
