import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, rmSync, readdirSync, readFileSync, writeFileSync, mkdirSync, cpSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { instant, isErr } from '@atlas/contracts';
import { Store, studentContext, SCHEMA_VERSION } from '@atlas/store';
import { sync, deviceId, buildBatch, encodeBatch, decodeBatch, pickWinner, applyBatch, MAX_DECODE_FAILURES_PER_RUN, type SyncProgress } from './engine.ts';
import { FolderRemote, GitRemote, type Remote } from './remote.ts';
import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { parseBatchName, batchFileName, BATCH_FORMAT, type Batch } from './batch.ts';
import { blobKey, blobName, sealBlob, remoteSalts } from './blobs.ts';

const PASS = 'a-long-shared-passphrase';
const CTX = studentContext(instant('2026-09-04T09:00:00.000Z'));

let root: string;
let laptop: Store;
let desktop: Store;
let remoteDir: string;

/** Two independent installs and a shared, untrusted folder between them. */
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'atlas-sync-'));
  remoteDir = join(root, 'remote');
  mkdirSync(remoteDir, { recursive: true });
  const open = (name: string) => {
    const r = Store.open({ dataDir: join(root, name), wal: false, skipGuard: true });
    if (isErr(r)) throw new Error(r.error.message);
    return r.value;
  };
  laptop = open('laptop');
  desktop = open('desktop');
});

afterEach(() => {
  laptop.close();
  desktop.close();
  rmSync(root, { recursive: true, force: true });
});

const remote = () => new FolderRemote(remoteDir, 'test-remote');

function addCourse(store: Store, title: string, code: string): string {
  const inst = store.repo('institution').insert(CTX, { kind: 'university', name: 'Test U' });
  if (isErr(inst)) throw new Error(inst.error.message);
  const term = store.repo('academic_term').insert(CTX, {
    institution_id: inst.value.id, name: 'Fall 2026', kind: 'fall',
    starts_on: '2026-09-21', ends_on: '2027-01-15', week1_starts_on: '2026-09-21', is_active: 1,
  });
  if (isErr(term)) throw new Error(term.error.message);
  const course = store.repo('course').insert(CTX, { term_id: term.value.id, title, code, ects: 6 });
  if (isErr(course)) throw new Error(course.error.message);
  return String(course.value.id);
}

describe('device identity', () => {
  it('issues one id per install and keeps it', () => {
    const first = deviceId(laptop);
    expect(first).toMatch(/^[0-9a-f]{24}$/);
    expect(deviceId(laptop)).toBe(first);
    // Two installs are genuinely distinct, which is what makes a merged log attributable.
    expect(deviceId(desktop)).not.toBe(first);
  });

  it('gives a copied data folder an id of its own, so the copy never writes under the original’s names', () => {
    const open = (dir: string) => {
      const r = Store.open({ dataDir: dir, wal: false, skipGuard: true });
      if (isErr(r)) throw new Error(r.error.message);
      return r.value;
    };
    const original = open(join(root, 'original'));
    const id = deviceId(original);
    original.close();
    cpSync(join(root, 'original'), join(root, 'copy'), { recursive: true });

    const copy = open(join(root, 'copy'));
    const again = open(join(root, 'original'));
    try {
      expect(deviceId(copy)).not.toBe(id);
      expect(deviceId(copy)).toBe(deviceId(copy));
      expect(deviceId(again)).toBe(id);
    } finally {
      copy.close();
      again.close();
    }
  });
});

describe('a run says how far it is', () => {
  it('step by step: looking, sending, the files, and on the other side receiving', async () => {
    addCourse(laptop, 'Calculus I', 'MATH101');
    const blob = laptop.blobs.put(new TextEncoder().encode('%PDF-1.4 lecture one'));
    if (isErr(blob)) throw new Error(blob.error.message);
    const doc = laptop.repo('document').insert(CTX, {
      filename: 'notes.pdf', mime: 'application/pdf', byte_size: 20, blob_hash: blob.value.hash, page_count: 1, ingest_state: 'complete',
    } as never);
    if (isErr(doc)) throw new Error(doc.error.message);

    const sent: SyncProgress[] = [];
    const push = await sync(laptop, remote(), { passphrase: PASS, onProgress: (p) => sent.push(p) });
    if (isErr(push)) throw new Error(push.error.message);
    expect(sent[0]!.step).toBe('look');
    const sending = sent.filter((p) => p.step === 'send');
    expect(sending[0]).toMatchObject({ done: 0 });
    expect(sending.at(-1)!.done).toBe(push.value.pushed.events);
    expect(sending.at(-1)!.total).toBe(push.value.pushed.events);
    expect(sending.at(-1)!.bytes).toBeGreaterThan(0);
    expect(sent.filter((p) => p.step === 'files').at(-1)).toMatchObject({ done: 1, total: 1 });

    const got: SyncProgress[] = [];
    const pull = await sync(desktop, remote(), { passphrase: PASS, onProgress: (p) => got.push(p) });
    if (isErr(pull)) throw new Error(pull.error.message);
    expect(got.find((p) => p.step === 'receive')).toMatchObject({ done: 0, total: 1 });
    expect(got.filter((p) => p.step === 'files').at(-1)).toMatchObject({ done: 1, total: 1 });
    expect(got.filter((p) => p.step === 'files').at(-1)!.bytes).toBe(20);

    // Nothing new: only the look, no steps that would show a bar for nothing.
    const quiet: SyncProgress[] = [];
    await sync(desktop, remote(), { passphrase: PASS, onProgress: (p) => quiet.push(p) });
    expect(quiet.map((p) => p.step)).toEqual(['look']);
  });

  it('is not stopped by a screen that throws', async () => {
    addCourse(laptop, 'Calculus I', 'MATH101');
    const push = await sync(laptop, remote(), { passphrase: PASS, onProgress: () => { throw new Error('screen gone'); } });
    expect(push.ok).toBe(true);
  });
});

describe('two groups on one shared folder', () => {
  it('stay apart: each passphrase syncs only its own computers', async () => {
    const neighbourDir = join(root, 'neighbour');
    const n = Store.open({ dataDir: neighbourDir, wal: false, skipGuard: true });
    if (isErr(n)) throw new Error(n.error.message);
    const neighbour = n.value;
    try {
      addCourse(laptop, 'Calculus I', 'MATH101');
      addCourse(neighbour, 'Anayasa Hukuku', 'LAW101');
      expect((await sync(laptop, remote(), { passphrase: PASS })).ok).toBe(true);
      expect((await sync(neighbour, remote(), { passphrase: 'another-groups-passphrase' })).ok).toBe(true);

      const mine = await sync(desktop, remote(), { passphrase: PASS });
      expect(mine.ok).toBe(true);
      expect(desktop.repo('course').findOrThrow({ code: 'MATH101' })).toHaveLength(1);
      expect(desktop.repo('course').findOrThrow({ code: 'LAW101' })).toHaveLength(0);

      const theirs = await sync(neighbour, remote(), { passphrase: 'another-groups-passphrase' });
      expect(theirs.ok).toBe(true);
      expect(neighbour.repo('course').findOrThrow({ code: 'MATH101' })).toHaveLength(0);
    } finally {
      neighbour.close();
    }
  });
});

describe('one device to another', () => {
  it('carries a course across', async () => {
    addCourse(laptop, 'Calculus I', 'MATH101');

    const push = await sync(laptop, remote(), { passphrase: PASS });
    expect(push.ok).toBe(true);
    if (push.ok) {
      expect(push.value.pushed.batches).toBe(1);
      expect(push.value.pushed.events).toBeGreaterThan(0);
    }

    expect(desktop.repo('course').count()).toBe(0);

    const pull = await sync(desktop, remote(), { passphrase: PASS });
    expect(pull.ok).toBe(true);
    if (pull.ok) {
      expect(pull.value.pulled.batches).toBe(1);
      expect(pull.value.pulled.rows).toBeGreaterThan(0);
    }

    const courses = desktop.repo('course').findOrThrow({ code: 'MATH101' });
    expect(courses).toHaveLength(1);
    expect(String(courses[0]!.title)).toBe('Calculus I');
  });

  it('carries the audit trail, not just the current state', async () => {
    const courseId = addCourse(laptop, 'Calculus I', 'MATH101');
    laptop.repo('course').update(CTX, courseId, { instructor: 'Dr. Riemann' } as never);

    await sync(laptop, remote(), { passphrase: PASS });
    await sync(desktop, remote(), { passphrase: PASS });

    // History has to survive the hop or "why did this change?" stops working on the other device.
    const history = desktop.events.forEntity('course', courseId);
    expect(history.map((e) => e.eventKind)).toEqual(['course.created', 'course.updated']);
    expect(history[1]!.payload).toMatchObject({ after: { instructor: 'Dr. Riemann' } });
  });

  it('merges work done independently on both devices', async () => {
    addCourse(laptop, 'Calculus I', 'MATH101');
    addCourse(desktop, 'Physics I', 'PHYS101');

    // Each publishes, then each collects the other's work.
    await sync(laptop, remote(), { passphrase: PASS });
    await sync(desktop, remote(), { passphrase: PASS });
    await sync(laptop, remote(), { passphrase: PASS });

    for (const store of [laptop, desktop]) {
      expect(store.repo('course').findOrThrow({ code: 'MATH101' })).toHaveLength(1);
      expect(store.repo('course').findOrThrow({ code: 'PHYS101' })).toHaveLength(1);
    }
  });

  it('is idempotent — syncing repeatedly changes nothing', async () => {
    addCourse(laptop, 'Calculus I', 'MATH101');
    await sync(laptop, remote(), { passphrase: PASS });
    await sync(desktop, remote(), { passphrase: PASS });

    const courses = desktop.repo('course').count();
    const events = desktop.events.count();

    for (let i = 0; i < 3; i++) {
      const again = await sync(desktop, remote(), { passphrase: PASS });
      expect(again.ok).toBe(true);
      if (again.ok) expect(again.value.pulled.batches).toBe(0); // nothing new to take
    }

    expect(desktop.repo('course').count()).toBe(courses);
    expect(desktop.events.count()).toBe(events);
  });

  it('does not send a device its own batches back', async () => {
    addCourse(laptop, 'Calculus I', 'MATH101');
    await sync(laptop, remote(), { passphrase: PASS });
    const events = laptop.events.count();

    const again = await sync(laptop, remote(), { passphrase: PASS });
    expect(again.ok).toBe(true);
    if (again.ok) expect(again.value.pulled.batches).toBe(0);
    expect(laptop.events.count()).toBe(events);
  });
});

describe('conflicts', () => {
  it('keeps both versions and records which one won', async () => {
    const courseId = addCourse(laptop, 'Calculus I', 'MATH101');
    await sync(laptop, remote(), { passphrase: PASS });
    await sync(desktop, remote(), { passphrase: PASS });

    // Both edit the same row while apart. The later edit should win.
    laptop.repo('course').update(studentContext(instant('2026-09-04T10:00:00.000Z')), courseId, {
      instructor: 'From laptop',
    } as never);
    desktop.repo('course').update(studentContext(instant('2026-09-04T11:00:00.000Z')), courseId, {
      instructor: 'From desktop',
    } as never);

    await sync(desktop, remote(), { passphrase: PASS });
    const merged = await sync(laptop, remote(), { passphrase: PASS });

    expect(merged.ok).toBe(true);
    if (merged.ok) expect(merged.value.conflicts).toBe(1);

    expect(String(laptop.repo('course').findById(courseId)!.instructor)).toBe('From desktop');

    // The losing version is not thrown away — that is the only reason last-writer-wins is
    // acceptable here.
    const conflict = laptop.db.get<{ local_json: string; remote_json: string; chosen: string }>(
      'SELECT local_json, remote_json, chosen FROM sync_conflict LIMIT 1',
    );
    expect(conflict).toBeDefined();
    expect(conflict!.chosen).toBe('remote');
    expect(conflict!.local_json).toContain('From laptop');
    expect(conflict!.remote_json).toContain('From desktop');
  });

  it('resolves a timestamp tie the same way on both sides', () => {
    const local = { id: 'x', updated_at: '2026-09-04T10:00:00.000Z', title: 'A' };
    const remoteRow = { id: 'x', updated_at: '2026-09-04T10:00:00.000Z', title: 'B' };
    // Device id breaks the tie deterministically, so neither side needs to ask the other.
    expect(pickWinner(local, remoteRow, 'zzz')).toBe('conflict-remote');
    expect(pickWinner(local, remoteRow, '')).toBe('conflict-local');
  });

  it('does not call identical rows a conflict', () => {
    const row = { id: 'x', updated_at: '2026-09-04T10:00:00.000Z', title: 'A' };
    expect(pickWinner(row, { ...row }, 'zzz')).toBe('local');
  });
});

describe('the remote is never trusted', () => {
  it('writes only ciphertext', async () => {
    addCourse(laptop, 'Calculus I', 'MATH101');
    await sync(laptop, remote(), { passphrase: PASS });

    const files = readdirSync(remoteDir);
    expect(files).toHaveLength(1);

    const bytes = readFileSync(join(remoteDir, files[0]!));
    expect(bytes.subarray(0, 8).toString('ascii')).toBe('ATLASENC');
    // The transport learns the device id and a sequence range from the filename, nothing more.
    expect(bytes.toString('latin1')).not.toContain('MATH101');
    expect(bytes.toString('latin1')).not.toContain('Calculus');
  });

  it('refuses a batch encrypted with a different passphrase', async () => {
    addCourse(laptop, 'Calculus I', 'MATH101');
    await sync(laptop, remote(), { passphrase: PASS });

    const wrong = await sync(desktop, remote(), { passphrase: 'a-different-passphrase' });
    expect(wrong.ok).toBe(true);
    if (wrong.ok) {
      expect(wrong.value.pulled.batches).toBe(0);
      expect(wrong.value.warnings.join(' ')).toMatch(/passphrase is wrong|could not open/);
    }
    expect(desktop.repo('course').count()).toBe(0);
  });

  it('refuses an unencrypted batch planted on the remote', async () => {
    const batch = buildBatch(laptop, deviceId(laptop), 0, 100);
    // Nothing to send yet is fine; plant a plaintext file regardless.
    const name = batchFileName('otherdevice', 1, 5);
    writeFileSync(join(remoteDir, name), Buffer.from(JSON.stringify(batch ?? {})), {
      flag: 'w',
    });

    const r = await sync(desktop, remote(), { passphrase: PASS });
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.value.pulled.batches).toBe(0);
      expect(r.value.warnings.join(' ')).toMatch(/not encrypted/);
    }
  });

  it('ignores files that are not batches', async () => {
    writeFileSync(join(remoteDir, 'README.md'), '# not a batch');
    writeFileSync(join(remoteDir, '.hidden'), 'x');
    const r = await sync(desktop, remote(), { passphrase: PASS });
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.value.warnings).toEqual([]);
  });

  it('rejects a filename that would escape the remote directory', () => {
    for (const bad of ['../evil', 'a/b', '..', '']) {
      expect(parseBatchName(bad)).toBeNull();
    }
    const good = parseBatchName(batchFileName('dev1', 1, 500));
    expect(good).toMatchObject({ deviceId: 'dev1', fromSeq: 1, toSeq: 500 });
  });
});

describe('batch encoding', () => {
  it('round-trips through encryption and compression', async () => {
    addCourse(laptop, 'Calculus I', 'MATH101');
    const batch = buildBatch(laptop, deviceId(laptop), 0, 1000);
    expect(batch).not.toBeNull();

    const encoded = encodeBatch(batch!, PASS);
    expect(encoded.ok).toBe(true);
    if (!encoded.ok) return;

    const decoded = await decodeBatch(encoded.value, PASS);
    expect(decoded.ok).toBe(true);
    if (decoded.ok) {
      expect(decoded.value.events.length).toBe(batch!.events.length);
      expect(decoded.value.rows.length).toBe(batch!.rows.length);
    }
  });

  it('rejects a tampered batch rather than merging it', async () => {
    addCourse(laptop, 'Calculus I', 'MATH101');
    const batch = buildBatch(laptop, deviceId(laptop), 0, 1000)!;
    const encoded = encodeBatch(batch, PASS);
    if (!encoded.ok) throw new Error('encode failed');

    const bytes = Buffer.from(encoded.value);
    const at = Math.floor(bytes.length / 2);
    bytes.writeUInt8(bytes.readUInt8(at) ^ 0xff, at);

    expect((await decodeBatch(new Uint8Array(bytes), PASS)).ok).toBe(false);
  });

  it('splits a long history into bounded batches', async () => {
    addCourse(laptop, 'Calculus I', 'MATH101');
    for (let i = 0; i < 20; i++) {
      laptop.repo('institution').insert(CTX, { kind: 'faculty', name: `Faculty ${i}` });
    }

    const r = await sync(laptop, remote(), { passphrase: PASS, maxEventsPerBatch: 5 });
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.value.pushed.batches).toBeGreaterThan(1);

    // And the other device reassembles all of it.
    await sync(desktop, remote(), { passphrase: PASS });
    expect(desktop.repo('institution').count()).toBe(laptop.repo('institution').count());
  });
});

describe('what does not travel', () => {
  it('leaves provider config and local-only tables behind', async () => {
    laptop.db.run(
      `INSERT INTO provider_config (id, provider, api_key_ref, enabled, priority, created_at, updated_at)
       VALUES (?, 'openai', 'OPENAI_API_KEY', 1, 100, ?, ?)`,
      ['11111111-1111-7111-8111-111111111111', CTX.now, CTX.now],
    );
    addCourse(laptop, 'Calculus I', 'MATH101');

    await sync(laptop, remote(), { passphrase: PASS });
    await sync(desktop, remote(), { passphrase: PASS });

    // api_key_ref names a local env var; syncing it would point the other device at nothing.
    expect(desktop.repo('provider_config').count()).toBe(0);
    expect(desktop.repo('course').count()).toBe(1);
  });

  it('never puts a settings row on the wire', () => {
    addCourse(laptop, 'Calculus I', 'MATH101');
    const device = deviceId(laptop);
    laptop.db.run(
      `INSERT INTO event_log (id, actor, event_kind, entity_kind, entity_id, payload_json, occurred_at, device_id)
       VALUES ('setting-event', 'student', 'setting.updated', 'setting', 'network.phone', '{}', ?, ?)`,
      [CTX.now, device],
    );
    const batch = buildBatch(laptop, device, 0, 1000);
    expect(batch).not.toBeNull();
    expect(batch!.rows.some((r) => r.table === 'setting')).toBe(false);
  });
});

describe('a batch from a compromised peer', () => {
  const crafted = (rows: Batch['rows'], events: Batch['events'] = []): Batch => ({
    format: BATCH_FORMAT,
    deviceId: 'otherdevice',
    createdAt: '2026-09-04T09:00:00.000Z',
    fromSeq: 1,
    toSeq: 1,
    schemaVersion: SCHEMA_VERSION,
    events,
    rows,
    blobHashes: [],
  });

  it('rolls back a merge whose rows reference missing parents — nothing stays behind', () => {
    const batch = crafted(
      [{
        table: 'course',
        row: {
          id: 'orphan-course', term_id: 'no-such-term', title: 'Orphan', code: 'ORPH101',
          created_at: '2026-09-04T09:00:00.000Z', updated_at: '2026-09-04T09:00:00.000Z',
        },
      }],
      [{
        id: 'orphan-event', seq: 1, actor: 'student', eventKind: 'course.created',
        entityKind: 'course', entityId: 'orphan-course', payload: {},
        occurredAt: '2026-09-04T09:00:00.000Z', deviceId: 'otherdevice',
      }],
    );
    const r = applyBatch(desktop, batch, 'test-remote');
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error.kind).toBe('corrupt_data');
    // A returned error must mean nothing was written — otherwise the same bad batch is
    // re-merged on every sync tick, forever.
    expect(desktop.db.get('SELECT id FROM course WHERE id = ?', ['orphan-course'])).toBeUndefined();
    expect(desktop.db.get('SELECT id FROM event_log WHERE id = ?', ['orphan-event'])).toBeUndefined();
  });

  it('skips a settings row instead of aborting the whole batch', () => {
    const before = deviceId(desktop);
    const batch = crafted([
      { table: 'setting', row: { key: 'device_id', value_json: '"planted"', scope: 'device', updated_at: '2030-01-01T00:00:00.000Z' } },
      { table: 'course', row: { id: 'fine-course', title: 'Fine', code: 'FINE101', created_at: '2026-09-04T09:00:00.000Z', updated_at: '2026-09-04T09:00:00.000Z' } },
    ]);
    const r = applyBatch(desktop, batch, 'test-remote');
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.value.rowsApplied).toBe(1); // the course, not the setting
    expect(deviceId(desktop)).toBe(before);
    expect(desktop.repo('course').findById('fine-course')).toBeDefined();
  });
});

describe('a remote full of garbage', () => {
  it('bounds how many unreadable batches one run will try', async () => {
    for (let i = 0; i < MAX_DECODE_FAILURES_PER_RUN + 8; i++) {
      // One device each: a device's later batches wait behind its first unreadable one anyway.
      writeFileSync(join(remoteDir, batchFileName(`evildevice${i}`, 1, 1)), `not a bundle ${i}`);
    }
    const r = await sync(desktop, remote(), { passphrase: PASS });
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.value.warnings.filter((w) => w.startsWith('could not open')).length).toBe(MAX_DECODE_FAILURES_PER_RUN);
      expect(r.value.warnings.join(' ')).toMatch(/left for a later run/);
    }
  });

  it('merges a device in order: a later batch waits behind one that is missing or unreadable', async () => {
    // Batch 1-3 is not there; 4-6 is. Merging 4-6 would move the cursor past 1-3 for good.
    writeFileSync(join(remoteDir, batchFileName('otherdevice', 4, 6)), 'never read');
    // Batch 1-1 cannot be opened; 2-2 behind it must not be tried in the same run.
    writeFileSync(join(remoteDir, batchFileName('thirddevice', 1, 1)), 'not a bundle');
    writeFileSync(join(remoteDir, batchFileName('thirddevice', 2, 2)), 'not a bundle either');
    const r = await sync(desktop, remote(), { passphrase: PASS });
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.value.warnings.join(' ')).toMatch(/waiting for an earlier batch from otherdevice/);
      expect(r.value.warnings.filter((w) => w.includes('thirddevice')).length).toBe(1);
      expect(r.value.pulled.batches).toBe(0);
    }
  });

  it('tries another batch that starts at the same place when the first cannot be opened', async () => {
    // A batch sealed under an old passphrase, left in the folder beside the new one: it must not
    // hold the device back for good.
    addCourse(laptop, 'Calculus I', 'MATH101');
    const pushed = await sync(laptop, remote(), { passphrase: PASS });
    expect(pushed.ok).toBe(true);
    const real = readdirSync(remoteDir).map(parseBatchName).find((r) => r !== null);
    if (!real) throw new Error('no batch pushed');
    const old = Buffer.concat([Buffer.from('ATLASENC'), Buffer.from([1]), randomBytes(80)]);
    writeFileSync(join(remoteDir, batchFileName(real.deviceId, real.fromSeq, real.toSeq + 50)), old);

    const pulled = await sync(desktop, remote(), { passphrase: PASS });
    expect(pulled.ok).toBe(true);
    if (pulled.ok) expect(pulled.value.pulled.batches).toBe(1);
    expect(desktop.repo('course').count()).toBe(1);
  });

  it('does not pay for the same unreadable batch twice', async () => {
    // Well-named, magic header, garbage body: exactly what forces a key derivation.
    const garbage = Buffer.concat([Buffer.from('ATLASENC'), Buffer.from([1]), randomBytes(80)]);
    writeFileSync(join(remoteDir, batchFileName('evildevice', 1, 1)), garbage);

    const first = await sync(desktop, remote(), { passphrase: PASS });
    expect(first.ok).toBe(true);
    if (first.ok) expect(first.value.warnings.join(' ')).toMatch(/could not open/);

    const second = await sync(desktop, remote(), { passphrase: PASS });
    expect(second.ok).toBe(true);
    // Refused from the failure cache, without another scrypt derivation.
    if (second.ok) expect(second.value.warnings.join(' ')).toMatch(/already failed/);
  });

  it('does not even read an unreadable batch again while it is unchanged', async () => {
    const garbage = Buffer.concat([Buffer.from('ATLASENC'), Buffer.from([1]), randomBytes(80)]);
    writeFileSync(join(remoteDir, batchFileName('evildevice', 1, 1)), garbage);
    const base = remote();
    let reads = 0;
    const counting = {
      name: base.name,
      list: () => base.list(),
      get: (file: string) => {
        reads++;
        return base.get(file);
      },
      put: (file: string, data: Uint8Array) => base.put(file, data),
      stamp: (file: string) => base.stamp(file),
    };
    await sync(desktop, counting, { passphrase: PASS });
    const afterFirst = reads;
    const second = await sync(desktop, counting, { passphrase: PASS });
    expect(reads).toBe(afterFirst);
    if (second.ok) expect(second.value.warnings.join(' ')).toMatch(/already failed/);
  });
});

describe('the original files', () => {
  function addDocument(store: Store, bytes: Uint8Array): string {
    const blob = store.blobs.put(bytes);
    if (isErr(blob)) throw new Error(blob.error.message);
    const courseId = addCourse(store, 'Analysis I', 'MAT2051');
    const doc = store.repo('document').insert(CTX, {
      course_id: courseId, filename: 'notes.pdf', mime: 'application/pdf', byte_size: bytes.byteLength,
      blob_hash: blob.value.hash, page_count: 1, ingest_state: 'complete',
    } as never);
    if (isErr(doc)) throw new Error(doc.error.message);
    return blob.value.hash;
  }

  it('travel sealed, under names that do not give the file away, and arrive checked', async () => {
    const bytes = new TextEncoder().encode('%PDF-1.4 the lecturer’s notes, page one');
    const hash = addDocument(laptop, bytes);

    const sent = await sync(laptop, remote(), { passphrase: PASS });
    if (isErr(sent)) throw new Error(sent.error.message);
    expect(sent.value.files.uploaded).toBe(1);
    const stored = readdirSync(join(remoteDir, 'files')).filter((f) => f.endsWith('.atlasblob'));
    expect(stored).toHaveLength(1);
    // The repository's own salt sits beside it, so its key is not the one every repository shares.
    expect(readdirSync(join(remoteDir, 'files')).filter((f) => /^salt-[0-9a-f]{32}\.atlassalt$/.test(f))).toHaveLength(1);
    expect(stored[0]).not.toContain(hash.slice(0, 16));
    expect(readFileSync(join(remoteDir, 'files', stored[0]!)).includes(Buffer.from('lecturer'))).toBe(false);

    const received = await sync(desktop, remote(), { passphrase: PASS });
    if (isErr(received)) throw new Error(received.error.message);
    expect(received.value.files.downloaded).toBe(1);
    const back = desktop.blobs.get(hash);
    expect(back.ok && Buffer.from(back.value).equals(Buffer.from(bytes))).toBe(true);

    // Nothing to do the second time, either way.
    const again = await sync(desktop, remote(), { passphrase: PASS });
    expect(again.ok && again.value.files).toEqual({ uploaded: 0, downloaded: 0, waiting: 0, missing: 0 });
  });

  it('refuses a file that is not the one the row asked for', async () => {
    const hash = addDocument(laptop, new TextEncoder().encode('the real file'));
    await sync(laptop, remote(), { passphrase: PASS });
    const [name] = readdirSync(join(remoteDir, 'files')).filter((f) => f.endsWith('.atlasblob'));
    const [salt] = readdirSync(join(remoteDir, 'files')).filter((f) => f.endsWith('.atlassalt'));
    // Someone with the remote swaps in a file sealed for another hash: decrypts fine, wrong content.
    const other = mkdtempSync(join(tmpdir(), 'atlas-other-'));
    const otherStore = Store.open({ dataDir: other, wal: false, skipGuard: true });
    if (isErr(otherStore)) throw new Error(otherStore.error.message);
    addDocument(otherStore.value, new TextEncoder().encode('a planted file'));
    // Sealed by someone who has the passphrase and this repository's salt.
    mkdirSync(join(other, 'r', 'files'), { recursive: true });
    writeFileSync(join(other, 'r', 'files', salt!), readFileSync(join(remoteDir, 'files', salt!)));
    await sync(otherStore.value, new FolderRemote(join(other, 'r'), 'x'), { passphrase: PASS });
    const [planted] = readdirSync(join(other, 'r', 'files')).filter((f) => f.endsWith('.atlasblob'));
    writeFileSync(join(remoteDir, 'files', name!), readFileSync(join(other, 'r', 'files', planted!)));
    otherStore.value.close();
    rmSync(other, { recursive: true, force: true });

    const received = await sync(desktop, remote(), { passphrase: PASS });
    if (isErr(received)) throw new Error(received.error.message);
    expect(received.value.files.downloaded).toBe(0);
    expect(desktop.blobs.has(hash)).toBe(false);
    expect(received.value.warnings.join(' ')).toMatch(/did not match its hash/);
  });

  it('still reads a file sealed under the old fixed salt, and seals new ones under the repository’s own', async () => {
    const bytes = new TextEncoder().encode('%PDF-1.4 written before repositories had a salt');
    const hash = addDocument(laptop, bytes);
    // As an older ATLAS left it: under the fixed salt's key and name, version 1, no salt file.
    const legacy = blobKey(PASS);
    mkdirSync(join(remoteDir, 'files'), { recursive: true });
    writeFileSync(join(remoteDir, 'files', blobName(legacy, hash)), sealBlob(legacy, bytes, 1));
    await sync(laptop, remote(), { passphrase: PASS });

    // The laptop found it on the remote under the old name and did not send it again.
    expect(readdirSync(join(remoteDir, 'files')).filter((f) => f.endsWith('.atlasblob'))).toHaveLength(1);
    const received = await sync(desktop, remote(), { passphrase: PASS });
    if (isErr(received)) throw new Error(received.error.message);
    expect(received.value.files.downloaded).toBe(1);
    const back = desktop.blobs.get(hash);
    expect(back.ok && Buffer.from(back.value).equals(Buffer.from(bytes))).toBe(true);

    // A new file goes up under the repository's salt: a name the fixed salt does not give.
    const next = addDocument(desktop, new TextEncoder().encode('%PDF-1.4 a new file'));
    await sync(desktop, remote(), { passphrase: PASS });
    const [salt] = remoteSalts(readdirSync(join(remoteDir, 'files')));
    const names = readdirSync(join(remoteDir, 'files'));
    expect(names).toContain(blobName(blobKey(PASS, salt!), next));
    expect(names).not.toContain(blobName(legacy, next));
  });

  it('reads files sealed under another machine’s salt when two started at once', async () => {
    const first = addDocument(laptop, new TextEncoder().encode('from the laptop'));
    const second = addDocument(desktop, new TextEncoder().encode('from the desktop'));
    // Each writes its own salt before seeing the other's: two folders, then put together.
    const other = mkdtempSync(join(tmpdir(), 'atlas-race-'));
    await sync(laptop, remote(), { passphrase: PASS });
    await sync(desktop, new FolderRemote(other, 'race'), { passphrase: PASS });
    for (const f of readdirSync(other, { withFileTypes: true })) if (f.isFile()) writeFileSync(join(remoteDir, f.name), readFileSync(join(other, f.name)));
    for (const f of readdirSync(join(other, 'files'))) writeFileSync(join(remoteDir, 'files', f), readFileSync(join(other, 'files', f)));
    rmSync(other, { recursive: true, force: true });
    expect(remoteSalts(readdirSync(join(remoteDir, 'files')))).toHaveLength(2);

    const toDesktop = await sync(desktop, remote(), { passphrase: PASS });
    const toLaptop = await sync(laptop, remote(), { passphrase: PASS });
    if (isErr(toDesktop) || isErr(toLaptop)) throw new Error('sync failed');
    expect(desktop.blobs.has(first)).toBe(true);
    expect(laptop.blobs.has(second)).toBe(true);
  });
});

describe('a publish that fails', () => {
  it('leaves the cursor where it was, so the same events go out on the next run', async () => {
    addCourse(laptop, 'Linear Algebra', 'MAT2061');
    let fail = true;
    const base = remote();
    const flaky = {
      name: base.name,
      list: () => base.list(),
      get: (f: string) => base.get(f),
      put: (f: string, d: Uint8Array) => base.put(f, d),
      publish: async () => (fail ? { ok: false as const, error: { kind: 'provider_unavailable', message: 'rejected' } as never } : { ok: true as const, value: true as const }),
    };
    expect((await sync(laptop, flaky, { passphrase: PASS })).ok).toBe(false);
    fail = false;
    const retried = await sync(laptop, flaky, { passphrase: PASS });
    expect(retried.ok && retried.value.pushed.events).toBeGreaterThan(0);
  });
});

describe('two machines pushing to one git repository', () => {
  it('lets the second one take the first one’s commit and push again, losing nothing', async () => {
    const origin = join(root, 'origin.git');
    execFileSync('git', ['init', '-q', '--bare', '-b', 'main', origin]);
    const git = (name: string) => new GitRemote({ url: origin, workDir: join(root, `${name}-clone`), branch: 'main', name: 'git' });

    // The desktop looks at the remote, then the laptop pushes before the desktop does.
    const desktopRemote = git('desktop');
    expect((await desktopRemote.refresh()).ok).toBe(true);
    addCourse(laptop, 'Calculus I', 'MAT1011');
    const first = await sync(laptop, git('laptop'), { passphrase: PASS });
    if (isErr(first)) throw new Error(first.error.message);

    addCourse(desktop, 'Linear Algebra I', 'MAT2061');
    const stale: Remote = {
      name: desktopRemote.name,
      list: () => desktopRemote.list(),
      get: (f) => desktopRemote.get(f),
      put: (f, d) => desktopRemote.put(f, d),
      publish: (m) => desktopRemote.publish(m),
    };
    const second = await sync(desktop, stale, { passphrase: PASS });
    if (isErr(second)) throw new Error(second.error.message);
    expect(second.value.pushed.batches).toBe(1);

    // The laptop now receives the desktop's course; both batches are on the remote.
    const back = await sync(laptop, git('laptop'), { passphrase: PASS });
    if (isErr(back)) throw new Error(back.error.message);
    expect(back.value.pulled.batches).toBe(1);
    expect(laptop.repo('course').findAll().map((c) => c.code).sort()).toEqual(['MAT1011', 'MAT2061']);
  }, 30_000);
});
