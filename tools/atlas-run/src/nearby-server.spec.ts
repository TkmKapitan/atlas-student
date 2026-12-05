/**
 * Nearby through the real core: the guard, the routes, the controller's answers and their marks —
 * one computer's core serving, another reading it the way NearbyRemote does. On loopback, so no
 * firewall is asked; the network's own rules (private addresses only) are the guard's, tested in
 * the server's security spec.
 */

import { describe, it, expect, afterEach } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { instant, isErr } from '@atlas/contracts';
import { Store, studentContext } from '@atlas/store';
import { createServer, type RunningServer } from '@atlas/server';
import { sync, FolderRemote, NearbyRemote, nearbyKeys, fetchNearbyFiles, syncableTables, NEARBY_HEADER, markRequest } from '@atlas/sync';
import { syncControl } from './sync-control.ts';

const CTX = studentContext(instant('2026-09-04T09:00:00.000Z'));
const PASS = 'correct-horse-battery-staple';
const PORT = 47_391;

let dir = '';
let running: RunningServer | null = null;
let reader: Store | null = null;

afterEach(async () => {
  await running?.close();
  running = null;
  reader?.close();
  reader = null;
  if (dir) rmSync(dir, { recursive: true, force: true });
});

describe('Nearby through the real core', () => {
  it('serves its outbox and files only to the group, marked, and they arrive', async () => {
    dir = mkdtempSync(join(tmpdir(), 'atlas-nearby-core-'));
    const started = await createServer({
      port: PORT,
      host: '127.0.0.1',
      dataDir: join(dir, 'desk'),
      skipGuard: true,
      autoBackup: false,
      noProviders: true,
      sync: syncControl({ port: PORT, exposed: false, announce: false }),
    });
    if (isErr(started)) throw new Error(started.error.message);
    running = started.value;
    const { app, url, token } = running;

    // Work on the desk: a course and a file.
    const inst = app.store.repo('institution').insert(CTX, { kind: 'university', name: 'Test U' });
    if (isErr(inst)) throw new Error(inst.error.message);
    const term = app.store.repo('academic_term').insert(CTX, {
      institution_id: inst.value.id, name: 'Fall 2026', kind: 'fall',
      starts_on: '2026-09-21', ends_on: '2027-01-15', week1_starts_on: '2026-09-21', is_active: 1,
    });
    if (isErr(term)) throw new Error(term.error.message);
    const course = app.store.repo('course').insert(CTX, { term_id: term.value.id, title: 'Calculus I', code: 'MATH101', ects: 6 });
    if (isErr(course)) throw new Error(course.error.message);
    const blob = app.store.blobs.put(new TextEncoder().encode('%PDF-1.4 lecture one'));
    if (isErr(blob)) throw new Error(blob.error.message);
    const doc = app.store.repo('document').insert(CTX, {
      course_id: course.value.id, filename: 'notes.pdf', mime: 'application/pdf', byte_size: 20,
      blob_hash: blob.value.hash, page_count: 1, ingest_state: 'complete',
    } as never);
    if (isErr(doc)) throw new Error(doc.error.message);

    // Off: the door is shut, even with a good mark.
    const keys = nearbyKeys(PASS);
    const shut = await fetch(`${url}/api/nearby/batches`, { headers: { [NEARBY_HEADER]: markRequest(keys.auth, 'GET', '/api/nearby/batches') } });
    expect(shut.status).toBe(403);

    // Set up from the desk's own page: needs the session token like any change.
    const refused = await fetch(`${url}/api/sync/setup`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ passphrase: PASS, folder: null, git: null, nearby: true, peers: [] }),
    });
    expect(refused.status).toBe(403);
    const set = await fetch(`${url}/api/sync/setup`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-atlas-token': token },
      body: JSON.stringify({ passphrase: PASS, folder: null, git: null, nearby: true, peers: [] }),
    });
    expect(set.status).toBe(200);
    const now = await fetch(`${url}/api/sync/now`, { method: 'POST', headers: { 'x-atlas-token': token } });
    expect(now.status).toBe(200);
    const view = (await now.json()) as { on: boolean; nearby: { last: { ok: boolean } | null } };
    expect(view.on).toBe(true);
    // The passphrase is never handed back.
    expect(JSON.stringify(view)).not.toContain(PASS);

    // Without the mark, with a stranger's, or sent twice: no.
    expect((await fetch(`${url}/api/nearby/batches`)).status).toBe(403);
    const stranger = markRequest(nearbyKeys('another-long-passphrase').auth, 'GET', '/api/nearby/batches');
    expect((await fetch(`${url}/api/nearby/batches`, { headers: { [NEARBY_HEADER]: stranger } })).status).toBe(403);
    const once = markRequest(keys.auth, 'GET', '/api/nearby/batches');
    expect((await fetch(`${url}/api/nearby/batches`, { headers: { [NEARBY_HEADER]: once } })).status).toBe(200);
    expect((await fetch(`${url}/api/nearby/batches`, { headers: { [NEARBY_HEADER]: once } })).status).toBe(403);

    // Another computer of the group reads it all.
    const opened = Store.open({ dataDir: join(dir, 'laptop'), wal: false, skipGuard: true });
    if (isErr(opened)) throw new Error(opened.error.message);
    reader = opened.value;
    const peer = { host: '127.0.0.1', port: PORT };
    const remote = new NearbyRemote({ outbox: new FolderRemote(join(dir, 'laptop-outbox'), 'nearby outbox'), peers: () => [peer], auth: keys.auth });
    const pulled = await sync(reader, remote, { passphrase: PASS });
    if (isErr(pulled)) throw new Error(pulled.error.message);
    expect(remote.reached).toEqual({ asked: 1, answered: 1 });
    expect(reader.repo('course').count()).toBe(1);
    const files = await fetchNearbyFiles(reader, keys, [peer], syncableTables(reader));
    expect(files.downloaded).toBe(1);
    expect(reader.blobs.has(blob.value.hash)).toBe(true);
  });
});
