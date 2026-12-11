import { describe, it, expect, beforeAll, beforeEach, afterEach } from 'vitest';
import { createServer, type Server } from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { instant, isErr } from '@atlas/contracts';
import { Store, studentContext } from '@atlas/store';
import { sync } from './engine.ts';
import { FolderRemote } from './remote.ts';
import { parseBatchName } from './batch.ts';
import {
  NearbyRemote,
  NonceMemory,
  nearbyKeys,
  markRequest,
  checkRequest,
  markAnswer,
  checkAnswer,
  parsePeerAddress,
  nearbyFileNames,
  sealNearbyFile,
  fetchNearbyFiles,
  NEARBY_HEADER,
  NEARBY_ANSWER_HEADER,
  type NearbyKeys,
} from './nearby.ts';
import { syncableTables } from './engine.ts';

const PASS = 'a-long-shared-passphrase';
const CTX = studentContext(instant('2026-09-04T09:00:00.000Z'));

let keys: NearbyKeys;
beforeAll(() => {
  keys = nearbyKeys(PASS);
});

describe('the group’s keys', () => {
  it('are the same from the same passphrase and different from another', () => {
    const again = nearbyKeys(PASS);
    expect(again.tag).toBe(keys.tag);
    expect(again.auth.equals(keys.auth)).toBe(true);
    const other = nearbyKeys('another-long-passphrase');
    expect(other.tag).not.toBe(keys.tag);
    expect(other.auth.equals(keys.auth)).toBe(false);
    // The tag says nothing of the device, and the device mark nothing of the passphrase.
    expect(keys.device('abc')).not.toBe(keys.device('abd'));
  });
});

describe('a marked request', () => {
  it('is taken once, for its own method and path, and only while fresh', () => {
    const nonces = new NonceMemory();
    const mark = markRequest(keys.auth, 'GET', '/api/nearby/batches');
    expect(checkRequest(keys.auth, 'GET', '/api/nearby/batches/other', mark, nonces)).toBe(false);
    expect(checkRequest(keys.auth, 'POST', '/api/nearby/batches', mark, nonces)).toBe(false);
    expect(checkRequest(keys.auth, 'GET', '/api/nearby/batches', mark, nonces)).toBe(true);
    // Overheard and sent again: refused.
    expect(checkRequest(keys.auth, 'GET', '/api/nearby/batches', mark, nonces)).toBe(false);
    const old = markRequest(keys.auth, 'GET', '/api/nearby/batches', Date.now() - 10 * 60_000);
    expect(checkRequest(keys.auth, 'GET', '/api/nearby/batches', old, nonces)).toBe(false);
    const stranger = markRequest(nearbyKeys('another-long-passphrase').auth, 'GET', '/api/nearby/batches');
    expect(checkRequest(keys.auth, 'GET', '/api/nearby/batches', stranger, nonces)).toBe(false);
    for (const garbage of [undefined, '', 'x', '1.2.3', `${Date.now()}.${'0'.repeat(32)}.${'z'.repeat(64)}`]) {
      expect(checkRequest(keys.auth, 'GET', '/api/nearby/batches', garbage, nonces)).toBe(false);
    }
  });

  it('spends a nonce only when everything else is right', () => {
    const nonces = new NonceMemory();
    const mark = markRequest(keys.auth, 'GET', '/a');
    expect(checkRequest(keys.auth, 'GET', '/b', mark, nonces)).toBe(false);
    expect(checkRequest(keys.auth, 'GET', '/a', mark, nonces)).toBe(true);
  });

  it('has its answer marked over the request and the bytes', () => {
    const mark = markRequest(keys.auth, 'GET', '/a');
    const body = Buffer.from('{"files":[]}');
    const answer = markAnswer(keys.auth, mark, body);
    expect(checkAnswer(keys.auth, mark, body, answer)).toBe(true);
    expect(checkAnswer(keys.auth, mark, Buffer.from('{"files":["x"]}'), answer)).toBe(false);
    expect(checkAnswer(keys.auth, markRequest(keys.auth, 'GET', '/a'), body, answer)).toBe(false);
    expect(checkAnswer(keys.auth, mark, body, null)).toBe(false);
  });
});

describe('an address typed in', () => {
  it('is a private IPv4 address with a sensible port', () => {
    expect(parsePeerAddress('192.168.1.50', 4317)).toEqual({ host: '192.168.1.50', port: 4317 });
    expect(parsePeerAddress(' 10.0.0.7:5000 ', 4317)).toEqual({ host: '10.0.0.7', port: 5000 });
    expect(parsePeerAddress('172.20.3.4', 4317)).toEqual({ host: '172.20.3.4', port: 4317 });
    for (const bad of ['8.8.8.8', '172.32.0.1', '127.0.0.1', 'example.com', '192.168.1.50:80', '192.168.1.50:99999', '192.168.1.300', 'http://192.168.1.50']) {
      expect(parsePeerAddress(bad, 4317), bad).toBeNull();
    }
  });
});

// --- two computers, one of them answering as the core does -------------------------------------

let root: string;
let laptop: Store;
let desktop: Store;
let servers: Server[] = [];

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'atlas-nearby-'));
  const open = (name: string) => {
    const r = Store.open({ dataDir: join(root, name), wal: false, skipGuard: true });
    if (isErr(r)) throw new Error(r.error.message);
    return r.value;
  };
  laptop = open('laptop');
  desktop = open('desktop');
});

afterEach(async () => {
  for (const s of servers) await new Promise((done) => s.close(() => done(undefined)));
  servers = [];
  laptop.close();
  desktop.close();
  rmSync(root, { recursive: true, force: true });
});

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

/** The laptop's core, answering its outbox and files the way sync-control.ts does. */
async function serve(store: Store, outbox: FolderRemote, answerAs: NearbyKeys | null): Promise<{ host: string; port: number }> {
  const nonces = new NonceMemory();
  const server = createServer((req, res) => {
    void (async () => {
      const url = req.url ?? '';
      const mark = req.headers[NEARBY_HEADER];
      if (!checkRequest(keys.auth, 'GET', url, typeof mark === 'string' ? mark : undefined, nonces)) {
        res.writeHead(403).end();
        return;
      }
      let body: Uint8Array | null = null;
      if (url === '/api/nearby/batches') {
        const listed = await outbox.list();
        body = Buffer.from(JSON.stringify({ files: isErr(listed) ? [] : listed.value.filter((n) => parseBatchName(n) !== null) }));
      } else if (url.startsWith('/api/nearby/batches/')) {
        const got = await outbox.get(decodeURIComponent(url.slice('/api/nearby/batches/'.length)));
        body = isErr(got) ? null : got.value;
      } else if (url.startsWith('/api/nearby/files/')) {
        body = sealNearbyFile(store, keys, nearbyFileNames(store, keys, syncableTables(store)), url.slice('/api/nearby/files/'.length));
      }
      if (!body) {
        res.writeHead(404).end();
        return;
      }
      const headers: Record<string, string> = { 'content-type': 'application/octet-stream' };
      // An impostor repeating an overheard announcement has no key to mark its answer with.
      if (answerAs) headers[NEARBY_ANSWER_HEADER] = markAnswer(answerAs.auth, String(mark), body);
      res.writeHead(200, headers).end(Buffer.from(body));
    })();
  });
  await new Promise((done) => server.listen(0, '127.0.0.1', () => done(undefined)));
  servers.push(server);
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('no port');
  return { host: '127.0.0.1', port: address.port };
}

describe('two computers on the same network', () => {
  it('carry work across directly, and the files it names', async () => {
    const laptopOutbox = new FolderRemote(join(root, 'laptop-outbox'), 'nearby outbox');
    const courseId = addCourse(laptop, 'Calculus I', 'MATH101');
    const blob = laptop.blobs.put(new TextEncoder().encode('%PDF-1.4 lecture one'));
    if (isErr(blob)) throw new Error(blob.error.message);
    const doc = laptop.repo('document').insert(CTX, {
      course_id: courseId, filename: 'notes.pdf', mime: 'application/pdf', byte_size: 20,
      blob_hash: blob.value.hash, page_count: 1, ingest_state: 'complete',
    } as never);
    if (isErr(doc)) throw new Error(doc.error.message);

    // The laptop writes into its own outbox, with nobody around.
    const alone = await sync(laptop, new NearbyRemote({ outbox: laptopOutbox, peers: () => [], auth: keys.auth }), { passphrase: PASS });
    expect(alone.ok).toBe(true);

    const peer = await serve(laptop, laptopOutbox, keys);
    const desktopOutbox = new FolderRemote(join(root, 'desktop-outbox'), 'nearby outbox');
    const remote = new NearbyRemote({ outbox: desktopOutbox, peers: () => [peer], auth: keys.auth });
    const pulled = await sync(desktop, remote, { passphrase: PASS });
    if (isErr(pulled)) throw new Error(pulled.error.message);
    expect(pulled.value.pulled.batches).toBeGreaterThan(0);
    expect(remote.reached).toEqual({ asked: 1, answered: 1 });
    expect(desktop.repo('course').count()).toBe(1);
    // What it fetched it keeps, to pass on to the next computer.
    const kept = await desktopOutbox.list();
    expect(!isErr(kept) && kept.value.some((n) => { const r = parseBatchName(n); return r !== null && r.deviceId !== pulled.value.deviceId; })).toBe(true);

    expect(desktop.blobs.has(blob.value.hash)).toBe(false);
    const told: [number, number, number][] = [];
    const files = await fetchNearbyFiles(desktop, keys, [peer], syncableTables(desktop), undefined, undefined, (done, total, bytes) => told.push([done, total, bytes]));
    expect(files.downloaded).toBe(1);
    expect(files.waiting).toBe(0);
    expect(told[0]).toEqual([0, 1, 0]);
    expect(told.at(-1)).toEqual([1, 1, 20]);
    expect(desktop.blobs.has(blob.value.hash)).toBe(true);
  });

  it('do not listen to a computer that answers without the group’s mark', async () => {
    const laptopOutbox = new FolderRemote(join(root, 'laptop-outbox'), 'nearby outbox');
    addCourse(laptop, 'Calculus I', 'MATH101');
    await sync(laptop, new NearbyRemote({ outbox: laptopOutbox, peers: () => [], auth: keys.auth }), { passphrase: PASS });

    const impostor = await serve(laptop, laptopOutbox, null);
    const distrusted: string[] = [];
    const remote = new NearbyRemote({
      outbox: new FolderRemote(join(root, 'desktop-outbox'), 'nearby outbox'),
      peers: () => [impostor],
      auth: keys.auth,
      distrust: (p) => distrusted.push(`${p.host}:${p.port}`),
    });
    const pulled = await sync(desktop, remote, { passphrase: PASS });
    if (isErr(pulled)) throw new Error(pulled.error.message);
    expect(pulled.value.pulled.batches).toBe(0);
    expect(remote.reached).toEqual({ asked: 1, answered: 0 });
    expect(distrusted).toEqual([`${impostor.host}:${impostor.port}`]);
    expect(desktop.repo('course').count()).toBe(0);
  });

  it('are not answered without the passphrase', async () => {
    const laptopOutbox = new FolderRemote(join(root, 'laptop-outbox'), 'nearby outbox');
    addCourse(laptop, 'Calculus I', 'MATH101');
    await sync(laptop, new NearbyRemote({ outbox: laptopOutbox, peers: () => [], auth: keys.auth }), { passphrase: PASS });
    const peer = await serve(laptop, laptopOutbox, keys);
    const stranger = new NearbyRemote({
      outbox: new FolderRemote(join(root, 'stranger-outbox'), 'nearby outbox'),
      peers: () => [peer],
      auth: nearbyKeys('another-long-passphrase').auth,
    });
    const listed = await stranger.list();
    expect(!isErr(listed) && listed.value.length).toBe(0);
    expect(stranger.reached.answered).toBe(0);
  });
});
