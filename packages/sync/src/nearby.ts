/**
 * Nearby: two computers on the same network, syncing with each other directly.
 *
 * No folder in between and no internet. Each computer keeps an **outbox** — a folder in its own
 * data folder holding every sealed batch it knows of, its own and those it has fetched from
 * others — and reads the outboxes of the computers around it. Because each also passes on what it
 * fetched, a laptop that only ever meets the desktop still gets what the third computer told the
 * desktop.
 *
 * The original files (PDFs, photographs) are not copied into the outbox — that would keep a second,
 * sealed copy of every file on the disk. A computer asks for the ones its rows name and it lacks,
 * by a keyed name that does not reveal which file it is, and the other seals each one as it sends it.
 *
 * What makes it safe on a café's or a dormitory's network:
 *
 * - **The contents are sealed.** Batches are encrypted under the sync passphrase exactly as on a
 *   shared folder, and files under a key derived from it; a computer that answers with garbage
 *   changes nothing (it cannot open, and a file is kept only if its hash is the one asked for), and
 *   a missing batch only waits (engine.ts merges in order).
 * - **Only the group is answered.** Every request carries a fresh mark made with a key derived
 *   from the passphrase (HMAC-SHA256 over the method, the path, the time and a nonce): a computer
 *   without the passphrase cannot list an outbox, let alone read one, and a mark seen once is
 *   refused the second time.
 * - **Only the group is listened to.** Every answer carries a mark too, over the request's mark
 *   and the answer's own bytes. An announcement can be overheard and repeated from another
 *   address; the computer at that address cannot mark its answers, and is not asked again for a
 *   while (see `distrust`).
 * - **Found by a short announcement.** Every computer with Nearby on says on the local network,
 *   twice a minute, "an ATLAS of group <tag> is here, on port <port>". The tag is a keyed hash
 *   of nothing but the passphrase: it tells a stranger there is an ATLAS group here, and nothing
 *   about who or what. Only private addresses are listened to or asked.
 */

import { createHash, createHmac, randomBytes, scryptSync, timingSafeEqual, hkdfSync } from 'node:crypto';
import { createSocket, type Socket } from 'node:dgram';
import { networkInterfaces } from 'node:os';
import { ok, err, atlasError, isErr, type Result, type AtlasError } from '@atlas/contracts';
import type { Store } from '@atlas/store';
import { MAX_REMOTE_FILE_BYTES, type Remote } from './remote.ts';
import { blobName, openBlob, referencedBlobs, sealBlob } from './blobs.ts';

/** The port the announcements go to and are heard on. */
export const NEARBY_PORT = 4318;
/** How often a computer says it is here, and how long one that has gone quiet is still asked. */
export const ANNOUNCE_EVERY_MS = 30_000;
export const PEER_FORGOTTEN_AFTER_MS = 2 * 60_000;
/** How far a request's clock may be from ours, and how long its nonce is remembered. */
const CLOCK_SLACK_MS = 2 * 60_000;
const NONCES_KEPT = 20_000;
const REQUEST_TIMEOUT_MS = 20_000;
const SAFE_NAME = /^[A-Za-z0-9._-]{1,128}$/;
export const NEARBY_HEADER = 'x-atlas-nearby';
/** The answer's mark: proof that the computer answering holds the group's key too. */
export const NEARBY_ANSWER_HEADER = 'x-atlas-nearby-answer';

// --- the group's keys --------------------------------------------------------------------

export interface NearbyKeys {
  /** Said in every announcement: the same for every computer with this passphrase. */
  readonly tag: string;
  /** Marks requests and checks them. */
  readonly auth: Buffer;
  /** Seals and names the original files sent to another computer. */
  readonly files: Buffer;
  /** This computer in announcements, so it can tell its own from another's without naming itself. */
  device(deviceId: string): string;
}

/** scrypt at the batches' own cost: a guess at the passphrase costs as much here as there. */
const SCRYPT = { N: 1 << 17, r: 8, p: 1, maxmem: 256 * 1024 * 1024 } as const;

export function nearbyKeys(passphrase: string): NearbyKeys {
  const root = scryptSync(passphrase.normalize('NFKC'), 'atlas-nearby-v1', 32, SCRYPT);
  const part = (info: string): Buffer => Buffer.from(hkdfSync('sha256', root, Buffer.alloc(0), info, 32));
  const tagKey = part('atlas-nearby-tag');
  return {
    tag: createHmac('sha256', tagKey).update('group').digest('hex').slice(0, 32),
    auth: part('atlas-nearby-auth'),
    files: part('atlas-nearby-files'),
    device: (deviceId) => createHmac('sha256', tagKey).update(`device:${deviceId}`).digest('hex').slice(0, 24),
  };
}

// --- marking requests ----------------------------------------------------------------------

const macOf = (auth: Buffer, method: string, path: string, at: string, nonce: string): Buffer =>
  createHmac('sha256', auth).update(`${method.toUpperCase()}\n${path}\n${at}\n${nonce}`).digest();

/** The header value for one request: `<time>.<nonce>.<mark>`. */
export function markRequest(auth: Buffer, method: string, path: string, now = Date.now()): string {
  const at = String(now);
  const nonce = randomBytes(16).toString('hex');
  return `${at}.${nonce}.${macOf(auth, method, path, at, nonce).toString('hex')}`;
}

/** The mark on an answer: over the request's own mark (so it is fresh) and the bytes sent. */
export function markAnswer(auth: Buffer, requestMark: string, body: Uint8Array): string {
  const digest = createHash('sha256').update(body).digest('hex');
  return createHmac('sha256', auth).update(`answer\n${requestMark}\n${digest}`).digest('hex');
}

/** Whether an answer was marked by a computer of the group, for this request. */
export function checkAnswer(auth: Buffer, requestMark: string, body: Uint8Array, header: string | null): boolean {
  if (typeof header !== 'string' || !/^[0-9a-f]{64}$/.test(header)) return false;
  const expected = Buffer.from(markAnswer(auth, requestMark, body), 'hex');
  const given = Buffer.from(header, 'hex');
  return given.length === expected.length && timingSafeEqual(given, expected);
}

/** Nonces already used, so a request overheard on the network cannot be sent again. */
export class NonceMemory {
  readonly #seen = new Map<string, number>();

  /** True the first time a nonce is offered within the window, false after. */
  take(nonce: string, now = Date.now()): boolean {
    if (this.#seen.has(nonce)) return false;
    if (this.#seen.size >= NONCES_KEPT) {
      // Oldest first (a Map keeps the order things were added). A nonce older than the clock
      // slack can go: its request is refused by its time anyway. If that is not enough, the
      // oldest half goes — a flood of good requests could only come from the group itself.
      for (const [n, at] of this.#seen) {
        if (now - at <= CLOCK_SLACK_MS * 2 && this.#seen.size < NONCES_KEPT / 2) break;
        this.#seen.delete(n);
        if (now - at <= CLOCK_SLACK_MS * 2 && this.#seen.size <= NONCES_KEPT / 2) break;
      }
    }
    this.#seen.set(nonce, now);
    return true;
  }
}

/** Whether a request was marked by a computer that knows the passphrase, now, and only once. */
export function checkRequest(
  auth: Buffer,
  method: string,
  path: string,
  header: string | undefined,
  nonces: NonceMemory,
  now = Date.now(),
): boolean {
  if (typeof header !== 'string') return false;
  const m = /^(\d{10,16})\.([0-9a-f]{32})\.([0-9a-f]{64})$/.exec(header);
  if (!m) return false;
  const [, at, nonce, mark] = m as unknown as [string, string, string, string];
  if (Math.abs(now - Number(at)) > CLOCK_SLACK_MS) return false;
  const expected = macOf(auth, method, path, at, nonce);
  const given = Buffer.from(mark, 'hex');
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return false;
  // Only a request that is otherwise good spends its nonce: garbage cannot fill the memory.
  return nonces.take(nonce, now);
}

// --- addresses -----------------------------------------------------------------------------

/** A private IPv4 address — the only kind announcements are heard from and requests are sent to. */
export function isPrivateV4(ip: string): boolean {
  const bare = ip.startsWith('::ffff:') ? ip.slice(7) : ip;
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(bare);
  if (!m) return false;
  const [a, b, c, d] = [Number(m[1]), Number(m[2]), Number(m[3]), Number(m[4])];
  if ([a, b, c, d].some((n) => n > 255)) return false;
  return a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168);
}

/** A computer the student typed in: a private IPv4 address, with or without a port. */
export function parsePeerAddress(text: string, defaultPort: number): { host: string; port: number } | null {
  const m = /^\s*(\d{1,3}(?:\.\d{1,3}){3})(?::(\d{2,5}))?\s*$/.exec(text);
  if (!m || !isPrivateV4(m[1]!)) return null;
  const port = m[2] ? Number(m[2]) : defaultPort;
  if (!Number.isInteger(port) || port < 1024 || port > 65535) return null;
  return { host: m[1]!, port };
}

/** The broadcast address of every private IPv4 network this computer is on. */
function broadcastAddresses(): string[] {
  const out = new Set<string>();
  for (const list of Object.values(networkInterfaces())) {
    for (const nic of list ?? []) {
      if (nic.family !== 'IPv4' || nic.internal || !isPrivateV4(nic.address)) continue;
      const ip = nic.address.split('.').map(Number);
      const mask = nic.netmask.split('.').map(Number);
      if (ip.length !== 4 || mask.length !== 4) continue;
      out.add(ip.map((part, i) => (part & mask[i]!) | (~mask[i]! & 255)).join('.'));
    }
  }
  return [...out];
}

// --- finding each other --------------------------------------------------------------------

export interface Peer {
  readonly host: string;
  readonly port: number;
  readonly lastSeen: number;
  /** Typed in by the student rather than heard on the network: asked even when silent. */
  readonly manual: boolean;
}

interface Announcement {
  readonly atlas: 'nearby/1';
  readonly tag: string;
  readonly device: string;
  readonly port: number;
}

/**
 * "Is anyone of this group here?", from a computer about to join it. Answered at once, to the
 * asking port only, by a computer of the group, with its ordinary announcement. The asker does not
 * announce itself: it is not a member yet, and a computer that heard it would ask it for batches it
 * cannot mark yet, and leave it alone for minutes after.
 */
interface Question {
  readonly atlas: 'nearby/1';
  readonly ask: string;
}

/** At most one answer a second to any one address: a question cannot be used to make noise. */
const ANSWER_EVERY_MS = 1000;

/**
 * Says this computer is here, and hears the others. Nothing it hears is trusted beyond "there may
 * be a computer of the group at this address": every request to it is still marked and every
 * answer still sealed.
 */
export class NearbyBeacon {
  readonly #keys: NearbyKeys;
  readonly #me: string;
  readonly #port: number;
  readonly #onNewPeer: (peer: Peer) => void;
  readonly #peers = new Map<string, Peer>();
  /** Other ATLAS groups heard here (another passphrase): when, by their tag. Never asked, never answered. */
  readonly #others = new Map<string, number>();
  #socket: Socket | null = null;
  #timer: NodeJS.Timeout | null = null;
  /** When each address was last answered a question. */
  readonly #answered = new Map<string, number>();

  constructor(keys: NearbyKeys, deviceId: string, port: number, onNewPeer: (peer: Peer) => void) {
    this.#keys = keys;
    this.#me = keys.device(deviceId);
    this.#port = port;
    this.#onNewPeer = onNewPeer;
  }

  start(): void {
    if (this.#socket) return;
    const socket = createSocket({ type: 'udp4', reuseAddr: true });
    socket.on('error', () => {
      // Another program on the port, or a network that went away: Nearby keeps asking the
      // computers it knows and those typed in; it only stops hearing new ones.
      this.#closeSocket();
    });
    socket.on('message', (data, from) => this.#heard(data, from.address, from.port));
    socket.bind(NEARBY_PORT, () => {
      try {
        socket.setBroadcast(true);
      } catch {
        /* heard, not said */
      }
      this.#announce();
    });
    this.#socket = socket;
    this.#timer = setInterval(() => this.#announce(), ANNOUNCE_EVERY_MS);
    this.#timer.unref();
  }

  stop(): void {
    if (this.#timer) clearInterval(this.#timer);
    this.#timer = null;
    this.#closeSocket();
  }

  #closeSocket(): void {
    try {
      this.#socket?.close();
    } catch {
      /* already closed */
    }
    this.#socket = null;
  }

  /** Whether announcements are being heard; false when the port could not be opened. */
  get listening(): boolean {
    return this.#socket !== null;
  }

  /** How many other ATLAS groups (computers set up with another passphrase) were heard lately. */
  otherGroups(now = Date.now()): number {
    for (const [tag, at] of this.#others) if (now - at > PEER_FORGOTTEN_AFTER_MS) this.#others.delete(tag);
    return this.#others.size;
  }

  /** The computers heard from lately. */
  peers(now = Date.now()): Peer[] {
    for (const [key, peer] of this.#peers) if (now - peer.lastSeen > PEER_FORGOTTEN_AFTER_MS) this.#peers.delete(key);
    return [...this.#peers.values()];
  }

  #answer(address: string, port: number): void {
    const socket = this.#socket;
    if (!socket || !Number.isInteger(port) || port < 1 || port > 65535) return;
    const now = Date.now();
    for (const [at, when] of this.#answered) if (now - when > ANSWER_EVERY_MS) this.#answered.delete(at);
    if (this.#answered.has(address) || this.#answered.size >= 64) return;
    this.#answered.set(address, now);
    const message: Announcement = { atlas: 'nearby/1', tag: this.#keys.tag, device: this.#me, port: this.#port };
    socket.send(Buffer.from(JSON.stringify(message)), port, address, () => undefined);
  }

  #announce(): void {
    const socket = this.#socket;
    if (!socket) return;
    const message: Announcement = { atlas: 'nearby/1', tag: this.#keys.tag, device: this.#me, port: this.#port };
    const data = Buffer.from(JSON.stringify(message));
    for (const address of broadcastAddresses()) socket.send(data, NEARBY_PORT, address, () => undefined);
  }

  #heard(data: Buffer, address: string, fromPort = NEARBY_PORT): void {
    if (data.length > 512 || !isPrivateV4(address)) return;
    let message: Partial<Announcement & Question>;
    try {
      message = JSON.parse(data.toString('utf8')) as Partial<Announcement & Question>;
    } catch {
      return;
    }
    if (message.atlas !== 'nearby/1') return;
    if (typeof message.ask === 'string') {
      // A question, not a member: answered when it is this group's, never counted or remembered.
      if (message.ask === this.#keys.tag) this.#answer(address, fromPort);
      return;
    }
    if (message.tag !== this.#keys.tag) {
      // Another group: only counted, so the student can see it is there and kept apart.
      if (typeof message.tag === 'string' && /^[0-9a-f]{32}$/.test(message.tag) && (this.#others.has(message.tag) || this.#others.size < 16)) {
        this.#others.set(message.tag, Date.now());
      }
      return;
    }
    if (message.device === this.#me) return;
    const port = Number(message.port);
    if (!Number.isInteger(port) || port < 1024 || port > 65535) return;
    const host = address.startsWith('::ffff:') ? address.slice(7) : address;
    const key = `${host}:${port}`;
    const known = this.#peers.has(key);
    if (!known && this.#peers.size >= 32) return;
    const peer: Peer = { host, port, lastSeen: Date.now(), manual: false };
    this.#peers.set(key, peer);
    if (!known) this.#onNewPeer(peer);
  }
}

/**
 * The computers of a group on this network, found by asking (see Question) for a moment: before a
 * computer joins, to see whether the others already have work of their own. Not one of them yet,
 * this computer is never announced. Answers with no one when the network cannot be used.
 */
export async function askWhoIsHere(keys: Pick<NearbyKeys, 'tag' | 'device'>, deviceId: string, waitMs = 2500): Promise<Peer[]> {
  const me = keys.device(deviceId);
  const found = new Map<string, Peer>();
  return new Promise((resolve) => {
    let socket: Socket;
    try {
      socket = createSocket({ type: 'udp4' });
    } catch {
      resolve([]);
      return;
    }
    let done = false;
    const timers: NodeJS.Timeout[] = [];
    const finish = () => {
      if (done) return;
      done = true;
      for (const timer of timers) clearTimeout(timer);
      try {
        socket.close();
      } catch {
        /* already closed */
      }
      resolve([...found.values()]);
    };
    socket.on('error', finish);
    socket.on('message', (data, from) => {
      if (data.length > 512 || !isPrivateV4(from.address)) return;
      let message: Partial<Announcement>;
      try {
        message = JSON.parse(data.toString('utf8')) as Partial<Announcement>;
      } catch {
        return;
      }
      if (message.atlas !== 'nearby/1' || message.tag !== keys.tag || message.device === me) return;
      const port = Number(message.port);
      if (!Number.isInteger(port) || port < 1024 || port > 65535 || found.size >= 32) return;
      // One address fills two places at most: one computer answering for many ports would crowd
      // out the others.
      if ([...found.values()].filter((p) => p.host === from.address).length >= 2 && !found.has(`${from.address}:${port}`)) return;
      found.set(`${from.address}:${port}`, { host: from.address, port, lastSeen: Date.now(), manual: false });
    });
    const question = Buffer.from(JSON.stringify({ atlas: 'nearby/1', ask: keys.tag } satisfies Question));
    const ask = () => {
      if (done) return;
      for (const address of broadcastAddresses()) socket.send(question, NEARBY_PORT, address, () => undefined);
    };
    // Any free port: the answers come back to it, and the beacon on this computer (if one runs) is
    // left alone on its own.
    socket.bind(0, () => {
      try {
        socket.setBroadcast(true);
      } catch {
        finish();
        return;
      }
      ask();
      timers.push(setTimeout(ask, Math.min(800, waitMs / 3)));
      timers.push(setTimeout(finish, waitMs));
    });
  });
}

// --- reading another computer's outbox -----------------------------------------------------

/** Told of a computer that answered without the group's mark, so it is left alone for a while. */
export type Distrust = (peer: Pick<Peer, 'host' | 'port'>) => void;

/** The kind an unmarked answer is refused with, as opposed to one that did not come. */
const UNMARKED = 'forbidden';

/** One marked GET to a peer, its body bounded and its mark checked. */
async function askPeer(
  peer: Pick<Peer, 'host' | 'port'>,
  auth: Buffer,
  path: string,
  limit: number,
  stop?: AbortSignal,
): Promise<Result<Uint8Array, AtlasError>> {
  try {
    const mark = markRequest(auth, 'GET', path);
    const response = await fetch(`http://${peer.host}:${peer.port}${path}`, {
      headers: { [NEARBY_HEADER]: mark },
      redirect: 'error',
      // A second for every megabyte that may come, on top: a large file on a slow network. And
      // dropped at once when ATLAS closes or sync is turned off, rather than waiting on a computer
      // that went to sleep.
      signal: (() => {
        const timeout = AbortSignal.timeout(REQUEST_TIMEOUT_MS + Math.ceil(limit / (1024 * 1024)) * 1000);
        return stop ? AbortSignal.any([timeout, stop]) : timeout;
      })(),
    });
    if (!response.ok || !response.body) return err(atlasError('not_found', `${peer.host} answered ${response.status}`));
    // Unmarked: refused before anything is read.
    if (!/^[0-9a-f]{64}$/.test(response.headers.get(NEARBY_ANSWER_HEADER) ?? '')) {
      return err(atlasError(UNMARKED, `${peer.host} answered without the group's mark`));
    }
    const declared = Number(response.headers.get('content-length') ?? '0');
    if (declared > limit) return err(atlasError('validation_failed', `${peer.host} offered more than is taken at once`));
    const parts: Uint8Array[] = [];
    let total = 0;
    for await (const chunk of response.body as unknown as AsyncIterable<Uint8Array>) {
      total += chunk.length;
      if (total > limit) return err(atlasError('validation_failed', `${peer.host} sent more than is taken at once`));
      parts.push(chunk);
    }
    const body = Buffer.concat(parts);
    if (!checkAnswer(auth, mark, body, response.headers.get(NEARBY_ANSWER_HEADER))) {
      return err(atlasError(UNMARKED, `${peer.host} answered without the group's mark`));
    }
    return ok(body);
  } catch (e) {
    return err(atlasError('not_found', `${peer.host} did not answer`, { cause: e }));
  }
}

const LIST_LIMIT = 16 * 1024 * 1024;

/**
 * The engine's view of Nearby: one remote whose batches are this computer's outbox together with
 * the outboxes of every computer around it. What is fetched from another is kept in the outbox, so
 * it is passed on; what this computer writes goes into its outbox, where the others read it.
 */
export class NearbyRemote implements Remote {
  readonly name: string;
  readonly #outbox: Remote;
  readonly #peers: () => readonly Pick<Peer, 'host' | 'port'>[];
  readonly #auth: Buffer;
  readonly #distrust: Distrust;
  readonly #stop: AbortSignal | undefined;
  /** Which peers listed which batch in the last list(). */
  #where = new Map<string, Pick<Peer, 'host' | 'port'>[]>();
  /** How many computers were asked in the last list(), and how many answered as the group does. */
  reached = { asked: 0, answered: 0 };

  constructor(options: {
    readonly outbox: Remote;
    readonly peers: () => readonly Pick<Peer, 'host' | 'port'>[];
    readonly auth: Buffer;
    readonly name?: string;
    readonly distrust?: Distrust;
    /** Aborts every request still waiting. */
    readonly stop?: AbortSignal;
  }) {
    this.#stop = options.stop;
    this.#outbox = options.outbox;
    this.#peers = options.peers;
    this.#auth = options.auth;
    this.name = options.name ?? 'nearby';
    this.#distrust = options.distrust ?? (() => undefined);
  }

  async list(): Promise<Result<string[], AtlasError>> {
    const own = await this.#outbox.list();
    if (isErr(own)) return own;
    const mine = new Set(own.value);
    const names = new Set(own.value);
    const where = new Map<string, Pick<Peer, 'host' | 'port'>[]>();
    const peers = this.#peers();
    let answered = 0;
    await Promise.all(
      peers.map(async (peer) => {
        const got = await askPeer(peer, this.#auth, '/api/nearby/batches', LIST_LIMIT, this.#stop);
        if (isErr(got)) {
          if (got.error.kind === UNMARKED) this.#distrust(peer);
          return;
        }
        let listed: unknown;
        try {
          listed = JSON.parse(Buffer.from(got.value).toString('utf8'));
        } catch {
          return;
        }
        if (typeof listed !== 'object' || listed === null) return;
        const files = (listed as { files?: unknown }).files;
        if (!Array.isArray(files)) return;
        answered++;
        for (const name of files.slice(0, 1_000_000)) {
          if (typeof name !== 'string' || !SAFE_NAME.test(name) || mine.has(name)) continue;
          names.add(name);
          const at = where.get(name);
          if (at) at.push(peer);
          else where.set(name, [peer]);
        }
      }),
    );
    this.#where = where;
    this.reached = { asked: peers.length, answered };
    return ok([...names]);
  }

  async get(file: string): Promise<Result<Uint8Array, AtlasError>> {
    if (!SAFE_NAME.test(file)) return err(atlasError('validation_failed', 'unsafe file name'));
    const local = await this.#outbox.get(file);
    if (!isErr(local)) return local;
    for (const peer of this.#where.get(file) ?? []) {
      const got = await askPeer(peer, this.#auth, `/api/nearby/batches/${encodeURIComponent(file)}`, MAX_REMOTE_FILE_BYTES, this.#stop);
      if (isErr(got)) {
        if (got.error.kind === UNMARKED) this.#distrust(peer);
        continue;
      }
      // Kept, so the next computer that asks this one gets it too. Only sealed bytes are kept, and
      // the engine opens them before it believes anything they say.
      await this.#outbox.put(file, got.value);
      return got;
    }
    return err(atlasError('not_found', `${file} is on no computer nearby right now`));
  }

  async stamp(file: string): Promise<string | null> {
    return this.#outbox.stamp ? this.#outbox.stamp(file) : null;
  }

  async put(file: string, data: Uint8Array): Promise<Result<true, AtlasError>> {
    return this.#outbox.put(file, data);
  }
}

// --- the original files, asked for one by one -------------------------------------------------

/** At most this much is fetched in one run; the rest comes next time. */
export const NEARBY_FILE_BUDGET_BYTES = 512 * 1024 * 1024;
const NEARBY_FILE_LIMIT = 96 * 1024 * 1024;
const HASH = /^[0-9a-f]{64}$/;

/** The name a file is asked for by: keyed, so an onlooker cannot tell which file it is. */
export const nearbyFileName = (keys: Pick<NearbyKeys, 'files'>, hash: string): string => blobName(keys.files, hash);

/**
 * The file a computer of the group asked for, sealed for the way back — or null when this computer
 * does not have it. `names` maps the keyed names of the files this computer has to their hashes.
 */
export function sealNearbyFile(store: Store, keys: Pick<NearbyKeys, 'files'>, names: ReadonlyMap<string, string>, name: string): Uint8Array | null {
  const hash = names.get(name);
  if (!hash || !store.blobs.has(hash)) return null;
  const data = store.blobs.get(hash);
  if (isErr(data) || data.value.length > NEARBY_FILE_LIMIT) return null;
  return sealBlob(keys.files, data.value);
}

/** The keyed names of the files this computer has, for answering requests. */
export function nearbyFileNames(store: Store, keys: Pick<NearbyKeys, 'files'>, tables: readonly string[]): Map<string, string> {
  const names = new Map<string, string>();
  for (const hash of referencedBlobs(store, tables)) if (store.blobs.has(hash)) names.set(nearbyFileName(keys, hash), hash);
  return names;
}

export interface NearbyFilesResult {
  readonly downloaded: number;
  /** Named by a row, here on no computer asked. */
  readonly missing: number;
  /** Not asked for in this run (its budget was spent, or it was stopped): asked for in the next. */
  readonly waiting: number;
  readonly warnings: readonly string[];
}

/** Ask the computers nearby for the files this one's rows name and it does not have. */
export async function fetchNearbyFiles(
  store: Store,
  keys: Pick<NearbyKeys, 'files' | 'auth'>,
  peers: readonly Pick<Peer, 'host' | 'port'>[],
  tables: readonly string[],
  distrust: Distrust = () => undefined,
  stop?: AbortSignal,
  /** Told before each file is asked for and after each arrives: how many of those wanted, and the bytes. */
  onProgress?: (done: number, total: number, bytes: number) => void,
): Promise<NearbyFilesResult> {
  const warnings: string[] = [];
  const refused = new Set<string>();
  let downloaded = 0;
  let missing = 0;
  let waiting = 0;
  let spent = 0;
  let asked = 0;
  const wanted = [...referencedBlobs(store, tables)].filter((hash) => HASH.test(hash) && !store.blobs.has(hash));
  const tell = (): void => {
    try {
      onProgress?.(asked, wanted.length, spent);
    } catch {
      /* only a screen */
    }
  };
  if (wanted.length > 0 && peers.length > 0) tell();
  for (const hash of wanted) {
    if (peers.length === 0) {
      missing++;
      continue;
    }
    if (spent >= NEARBY_FILE_BUDGET_BYTES || stop?.aborted) {
      waiting++;
      continue;
    }
    asked++;
    const name = nearbyFileName(keys, hash);
    let found = false;
    for (const peer of peers) {
      const key = `${peer.host}:${peer.port}`;
      if (refused.has(key)) continue;
      const got = await askPeer(peer, keys.auth, `/api/nearby/files/${name}`, NEARBY_FILE_LIMIT + 64, stop);
      if (isErr(got)) {
        if (got.error.kind === UNMARKED) {
          refused.add(key);
          distrust(peer);
        }
        continue;
      }
      const opened = openBlob(keys.files, got.value);
      // Kept only if it is the file the row asked for.
      if (isErr(opened) || createHash('sha256').update(opened.value).digest('hex') !== hash) {
        warnings.push(`a file from ${peer.host} was not the one asked for and was refused`);
        continue;
      }
      const stored = store.blobs.put(opened.value);
      if (isErr(stored)) {
        warnings.push(stored.error.message);
        break;
      }
      spent += opened.value.length;
      downloaded++;
      found = true;
      break;
    }
    if (!found) missing++;
    tell();
  }
  return { downloaded, missing, waiting, warnings };
}
