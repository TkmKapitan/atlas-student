/**
 * Syncing with the student's other computers, from inside the running core.
 *
 * Three ways, any of them together, all carrying the same sealed batches:
 *
 *   - **A shared folder** — a USB stick, a network share, a folder a cloud client keeps in step,
 *     or, on a computer that starts either Windows or Linux, a partition both systems can open.
 *   - **A private git repository** — GitHub being the intended case; it only ever holds ciphertext.
 *   - **This network** ("Nearby") — the computers find each other on the home network and read each
 *     other's outbox directly, with nothing in between (see sync's nearby.ts).
 *
 * The passphrase is the group: every computer that knows it can read what the others wrote, and
 * nothing else can — not the folder, not GitHub, not the network. It is kept here in the data
 * folder's own sealed secrets (under the data key the system's key store holds), never in the
 * settings file beside it.
 *
 * Nothing here may stop ATLAS: a folder that is not plugged in, a repository that cannot be
 * reached, a computer that went to sleep — each is a line in the status and a working application.
 */

import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { networkInterfaces } from 'node:os';
import { basename, dirname, isAbsolute, join, resolve, sep } from 'node:path';
import { ok, err, atlasError, isErr, type Result, type AtlasError } from '@atlas/contracts';
import { studentContext, type Store } from '@atlas/store';
import type { AtlasApp } from '@atlas/services';
import {
  deviceId,
  decodeBatch,
  parseBatchName,
  FolderRemote,
  GitRemote,
  NearbyRemote,
  NearbyBeacon,
  NonceMemory,
  nearbyKeys,
  askWhoIsHere,
  checkRequest,
  markAnswer,
  parsePeerAddress,
  isPrivateV4,
  nearbyFileNames,
  sealNearbyFile,
  fetchNearbyFiles,
  syncableTables,
  resolveGit,
  NEARBY_HEADER,
  NEARBY_ANSWER_HEADER,
  type Remote,
  type NearbyKeys,
  type Peer,
  type SyncProgress,
} from '@atlas/sync';
import {
  NEARBY_REQUEST_HEADER,
  NEARBY_ANSWER_HEADER as SERVER_ANSWER_HEADER,
  type SyncPort,
  type SyncRunView,
  type SyncSetup,
  type SyncView,
} from '@atlas/server';
import { configPath, keyPath, readPassphrase as readLegacyPassphrase } from './config.ts';
import { syncOnce } from './sync-loop.ts';

// The server and the sync package name the same headers; a mismatch would fail every request.
if (NEARBY_REQUEST_HEADER !== NEARBY_HEADER || SERVER_ANSWER_HEADER !== NEARBY_ANSWER_HEADER) {
  throw new Error('nearby headers disagree between @atlas/server and @atlas/sync');
}

// --- settings --------------------------------------------------------------------------------

export const DEFAULT_EVERY_MINUTES = 10;
/** The folder ATLAS keeps its batches in, inside the one the student chose. */
export const FOLDER_NAME = 'ATLAS-sync';
const SECRET = 'sync.passphrase';
const MIN_PASSPHRASE = 12;
const MAX_PEERS = 8;
/** How often the folder and the network are looked at; git waits for `everyMinutes`. */
const TICK_MS = 60_000;
/** A computer that answered without the group's mark is not asked again for this long. */
const DISTRUST_MS = 10 * 60_000;
/** Fetching from this computer counts as going on until it has been quiet this long. */
const SERVING_QUIET_MS = 15_000;

export interface FolderTarget {
  readonly dir: string;
  /** The name the cursors are kept under: new for a new folder, so all of it is sent there. */
  readonly name: string;
}
export interface GitTarget {
  readonly url: string;
  readonly branch: string;
  readonly name: string;
}
export interface NearbyTarget {
  /** Typed in as "192.168.1.50:4317": asked even when not heard. */
  readonly peers: readonly string[];
  readonly name: string;
}
export interface SyncSettings {
  readonly v: 2;
  readonly folder: FolderTarget | null;
  readonly git: GitTarget | null;
  readonly nearby: NearbyTarget | null;
  readonly everyMinutes: number;
}

const NAME = (prefix: string): RegExp => new RegExp(`^${prefix}(-[0-9a-f]{8})?$`);
const newName = (prefix: string): string => `${prefix}-${randomBytes(4).toString('hex')}`;
// eslint-disable-next-line no-control-regex -- refusing control characters is the point
const CONTROL = /[\u0000-\u001f\u007f]/;

/**
 * The settings in `sync/sync.json`, or null when there are none (or they are unreadable: sync is
 * a convenience, and a broken file must not stop ATLAS from starting). Reads the older one-remote
 * form too, under the names it always used, so its cursors carry on.
 */
export function readSyncSettings(dataDir: string): SyncSettings | null {
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(configPath(dataDir), 'utf8'));
  } catch {
    return null;
  }
  if (typeof raw !== 'object' || raw === null) return null;
  const o = raw as Record<string, unknown>;
  const every =
    typeof o.everyMinutes === 'number' && Number.isFinite(o.everyMinutes) && o.everyMinutes >= 1
      ? Math.min(Math.round(o.everyMinutes), 24 * 60)
      : DEFAULT_EVERY_MINUTES;
  const text = (value: unknown, max: number): string | null =>
    typeof value === 'string' && value.length > 0 && value.length <= max && !CONTROL.test(value) && !value.startsWith('-') ? value : null;

  if (o.v === undefined) {
    if (o.remote === 'folder') {
      const dir = text(o.dir, 1024);
      return dir && isAbsolute(dir) ? { v: 2, folder: { dir, name: 'folder' }, git: null, nearby: null, everyMinutes: every } : null;
    }
    if (o.remote === 'git') {
      const url = text(o.url, 512);
      const branch = text(o.branch, 100) ?? 'main';
      return url ? { v: 2, folder: null, git: { url, branch, name: 'git' }, nearby: null, everyMinutes: every } : null;
    }
    return null;
  }
  if (o.v !== 2) return null;

  const pick = (value: unknown): Record<string, unknown> | null => (typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : null);
  const f = pick(o.folder);
  const g = pick(o.git);
  const n = pick(o.nearby);
  const folderDir = f ? text(f.dir, 1024) : null;
  const folder: FolderTarget | null =
    f && folderDir && isAbsolute(folderDir) && typeof f.name === 'string' && NAME('folder').test(f.name) ? { dir: folderDir, name: f.name } : null;
  const gitUrl = g ? text(g.url, 512) : null;
  const git: GitTarget | null =
    g && gitUrl && typeof g.name === 'string' && NAME('git').test(g.name)
      ? { url: gitUrl, branch: text(g.branch, 100) ?? 'main', name: g.name }
      : null;
  const nearby: NearbyTarget | null =
    n && typeof n.name === 'string' && NAME('nearby').test(n.name)
      ? {
          peers: (Array.isArray(n.peers) ? n.peers : [])
            .filter((p): p is string => typeof p === 'string' && parsePeerAddress(p, 4317) !== null)
            .slice(0, MAX_PEERS),
          name: n.name,
        }
      : null;
  if (!folder && !git && !nearby) return null;
  return { v: 2, folder, git, nearby, everyMinutes: every };
}

/** Written whole and then renamed into place: a crash half-way leaves the old settings. */
export function writeSyncSettings(dataDir: string, settings: SyncSettings): void {
  const path = configPath(dataDir);
  mkdirSync(dirname(path), { recursive: true });
  const partial = `${path}.${randomBytes(4).toString('hex')}.partial`;
  writeFileSync(partial, `${JSON.stringify(settings, null, 2)}\n`, { encoding: 'utf8', flag: 'wx' });
  renameSync(partial, path);
}

// --- what the student types --------------------------------------------------------------------

const invalid = (message: string): Result<never, AtlasError> => err(atlasError('validation_failed', message));

export function checkPassphrase(text: string): Result<string, AtlasError> {
  const passphrase = text.trim();
  if (passphrase.length < MIN_PASSPHRASE) return invalid(`the sync passphrase must be at least ${MIN_PASSPHRASE} characters`);
  if (passphrase.length > 1024 || CONTROL.test(passphrase)) return invalid('that passphrase cannot be used');
  return ok(passphrase);
}

/**
 * A repository address git may be given: https, ssh, or the short "git@host:owner/repo" form.
 *
 * Never a local path, `file://`, `ext::` or anything else git would run or open on this computer,
 * and never a password or token inside the address — it would sit in the settings file and in the
 * clone's own config; git asks its credential helper instead.
 */
export function checkGitUrl(text: string): Result<string, AtlasError> {
  const url = text.trim();
  const bad = invalid('give the repository address GitHub shows under "Code": https://github.com/you/repo.git or git@github.com:you/repo.git');
  if (url.length === 0 || url.length > 512 || /\s/.test(url) || CONTROL.test(url) || url.startsWith('-')) return bad;
  const scp = /^([A-Za-z0-9_][A-Za-z0-9._-]*)@([A-Za-z0-9][A-Za-z0-9.-]*):([A-Za-z0-9_~][A-Za-z0-9._~/-]*)$/.exec(url);
  if (scp) return scp[3]!.includes('..') ? bad : ok(url);
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return bad;
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'ssh:') return bad;
  if (parsed.password || (parsed.protocol === 'https:' && parsed.username)) {
    return invalid('leave the password or token out of the address: git asks for it itself, and keeps it in your system’s credential store');
  }
  if (!/^[A-Za-z0-9[]/.test(parsed.hostname) || parsed.search || parsed.hash) return bad;
  if (parsed.pathname.length < 2 || parsed.pathname.includes('..')) return bad;
  return ok(url);
}

const onCaseFolding = (): boolean => process.platform === 'win32' || process.platform === 'darwin';
const samePath = (a: string, b: string): boolean =>
  onCaseFolding() ? resolve(a).toLowerCase() === resolve(b).toLowerCase() : resolve(a) === resolve(b);
const within = (inner: string, outer: string): boolean => {
  const i = onCaseFolding() ? resolve(inner).toLowerCase() : resolve(inner);
  const o = onCaseFolding() ? resolve(outer).toLowerCase() : resolve(outer);
  return i === o || i.startsWith(o.endsWith(sep) ? o : o + sep);
};

/** The folder the batches go in: `ATLAS-sync` inside the one chosen, which must be outside the data. */
export function checkFolder(text: string, dataDir: string): Result<string, AtlasError> {
  const raw = text.trim();
  if (raw.length === 0 || raw.length > 1024 || CONTROL.test(raw)) return invalid('that is not a folder path');
  if (!isAbsolute(raw)) return invalid('give the whole path of the folder, such as D:\\Shared or /media/you/Shared');
  let dir = resolve(raw);
  if (basename(dir).toLowerCase() !== FOLDER_NAME.toLowerCase()) dir = join(dir, FOLDER_NAME);
  if (within(dir, dataDir) || within(dataDir, dir)) {
    return invalid('choose a folder outside the ATLAS data folder — the one your other computer can open too');
  }
  return ok(dir);
}

/** Whether ATLAS can write in the folder: made if it is not there, tried with a file of its own. */
function probeFolder(dir: string): Result<true, AtlasError> {
  try {
    mkdirSync(dir, { recursive: true });
    const probe = join(dir, `.atlas-probe-${randomBytes(6).toString('hex')}`);
    writeFileSync(probe, 'atlas', { flag: 'wx' });
    rmSync(probe, { force: true });
    return ok(true);
  } catch {
    return invalid(
      'ATLAS cannot write in that folder. If it is on a Windows disk opened from Linux, Windows may have left the disk locked (Fast Startup) — see "Sync between your computers" in the guide.',
    );
  }
}

const isDirectory = (path: string): boolean => {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
};

let gitPath: string | null | undefined;
function gitFound(): boolean {
  if (gitPath === undefined) {
    try {
      const found = resolveGit();
      gitPath = isAbsolute(found) && existsSync(found) ? found : null;
    } catch {
      gitPath = null;
    }
  }
  return gitPath !== null;
}

/** This computer's addresses on a home network: what to type in on another. */
function localAddresses(): string[] {
  const out: string[] = [];
  for (const list of Object.values(networkInterfaces())) {
    for (const nic of list ?? []) {
      if (!nic.internal && String(nic.family) === 'IPv4' && isPrivateV4(nic.address)) out.push(nic.address);
    }
  }
  return out;
}

/**
 * Whether the passphrase opens what the other computers already left there. Tried on a few of
 * their batches, newest first; a target with none of theirs yet has nothing to say. Answers how
 * many other computers have left work there.
 */
async function opensWhatIsThere(remote: Remote, passphrase: string, me: string): Promise<Result<number, AtlasError>> {
  const listed = await remote.list();
  if (isErr(listed)) return listed;
  const theirs = listed.value
    .map(parseBatchName)
    .filter((r): r is NonNullable<typeof r> => r !== null && r.deviceId !== me)
    .sort((a, b) => b.toSeq - a.toSeq);
  if (theirs.length === 0) return ok(0);
  const devices = new Set(theirs.map((r) => r.deviceId)).size;
  // One per device first: an old batch left by one computer says nothing about the others.
  const tried = new Set<string>();
  const picks = [...theirs.filter((r) => !tried.has(r.deviceId) && tried.add(r.deviceId)), ...theirs].slice(0, 5);
  for (const ref of picks) {
    const raw = await remote.get(ref.file);
    if (isErr(raw)) continue;
    const opened = await decodeBatch(raw.value, passphrase);
    if (!isErr(opened)) return ok(devices);
  }
  return invalid('that passphrase does not open what your other computer left there — it must be exactly the one set on that computer');
}

// --- the controller ----------------------------------------------------------------------------

/** What is kept under a course and brought back from Recently deleted with it. */
const UNDER_A_COURSE = ['card', 'note', 'document', 'capture', 'assessment', 'class_meeting', 'past_question'] as const;

type Way = 'folder' | 'git' | 'nearby';

export interface SyncControlOptions {
  readonly app: AtlasApp;
  /** The port this core answers on; announced to the others. */
  readonly port: number;
  /** Whether the core listens past this computer: only then can the others reach it. */
  readonly exposed: boolean;
  readonly log?: (line: string) => void;
  /** Announce and listen on the network (default). Off in tests: only typed-in computers are asked. */
  readonly announce?: boolean;
}

export class SyncControl implements SyncPort {
  readonly #store: Store;
  readonly #dataDir: string;
  readonly #port: number;
  readonly #exposed: boolean;
  readonly #log: (line: string) => void;
  readonly #announce: boolean;
  #settings: SyncSettings | null;
  #passphrase: string | null;
  #keys: NearbyKeys | null = null;
  #beacon: NearbyBeacon | null = null;
  readonly #nonces = new NonceMemory();
  readonly #distrusted = new Map<string, number>();
  #last: Record<Way, SyncRunView | null> = { folder: null, git: null, nearby: null };
  #said: Record<Way, string | null> = { folder: null, git: null, nearby: null };
  #running: Promise<void> | null = null;
  /** How far the run going now is, for the desk to show. */
  #progress: { way: Way; step: SyncProgress['step']; done: number; total: number | null; bytes: number } | null = null;
  #runSince = 0;
  /** What the group fetched from this computer lately: shown while it goes on. */
  #served: { batches: number; files: number; bytes: number; first: number; last: number } | null = null;
  #timer: NodeJS.Timeout | null = null;
  #soon: NodeJS.Timeout | null = null;
  #lastGitAt = 0;
  #fileNames: { at: number; names: Map<string, string> } | null = null;
  #started = false;
  #closed = false;
  /** Aborts the requests to other computers still waiting: on closing, turning off, a new setup. */
  #stop = new AbortController();

  constructor(options: SyncControlOptions) {
    this.#store = options.app.store;
    this.#dataDir = this.#store.dataDir;
    this.#port = options.port;
    this.#exposed = options.exposed;
    this.#log = options.log ?? (() => undefined);
    this.#announce = options.announce ?? true;
    this.#settings = readSyncSettings(this.#dataDir);
    this.#passphrase = this.#settings ? this.#readPassphrase() : null;
  }

  /** The kept passphrase; one from an older setup (environment, or DPAPI file) is moved in. */
  #readPassphrase(): string | null {
    const kept = this.#store.secrets.get(SECRET);
    if (kept && kept.length >= 10) return kept;
    const legacy = readLegacyPassphrase(this.#dataDir);
    if (legacy) {
      // Kept with the other secrets from now on; the environment's is not copied.
      if (!process.env.ATLAS_SYNC_PASSPHRASE?.trim()) this.#store.secrets.set(SECRET, legacy);
      return legacy;
    }
    return null;
  }

  // --- the loop ---

  start(): void {
    if (this.#started || this.#closed) return;
    this.#started = true;
    this.#arm();
  }

  #disarm(): void {
    this.#stop.abort();
    this.#stop = new AbortController();
    if (this.#timer) clearInterval(this.#timer);
    if (this.#soon) clearTimeout(this.#soon);
    this.#timer = null;
    this.#soon = null;
    this.#beacon?.stop();
    this.#beacon = null;
  }

  #arm(): void {
    this.#disarm();
    const settings = this.#settings;
    if (!this.#started || this.#closed || !settings || !this.#passphrase) return;

    if (settings.nearby) {
      // A key derivation at the batches' own cost, once per passphrase.
      this.#keys ??= nearbyKeys(this.#passphrase);
      if (this.#announce) {
        this.#beacon = new NearbyBeacon(this.#keys, deviceId(this.#store), this.#port, () => this.#nearbySoon());
        this.#beacon.start();
      }
    }
    this.#timer = setInterval(() => {
      const gitDue = Date.now() - this.#lastGitAt >= this.#settings!.everyMinutes * 60_000;
      void this.#runAll({ git: gitDue, peers: true });
    }, TICK_MS);
    this.#timer.unref();
    // The first exchange now rather than in a minute: the most likely moment for a computer to be
    // switched off again is soon after it was switched on.
    void this.#runAll({ git: true, peers: true });
  }

  /** A computer of the group was just heard: ask it soon, once, rather than at the next tick. */
  #nearbySoon(): void {
    if (this.#soon || this.#closed) return;
    this.#soon = setTimeout(() => {
      this.#soon = null;
      void this.#runAll({ git: false, peers: true });
    }, 3000);
    this.#soon.unref();
  }

  #runAll(what: { git: boolean; peers: boolean }): Promise<void> {
    if (this.#running) return this.#running;
    const settings = this.#settings;
    const passphrase = this.#passphrase;
    if (!settings || !passphrase) return Promise.resolve();
    this.#runSince = Date.now();
    this.#progress = null;
    const run = (async () => {
      try {
        if (settings.folder) await this.#runFolder(settings.folder, passphrase);
        if (settings.git && what.git) {
          this.#lastGitAt = Date.now();
          await this.#runGit(settings.git, passphrase);
        }
        if (settings.nearby) await this.#runNearby(settings.nearby, passphrase, what.peers);
      } catch (e) {
        this.#log(`  Sync      stopped: ${e instanceof Error ? e.message : String(e)}`);
      } finally {
        this.#running = null;
        this.#progress = null;
        this.#fileNames = null;
      }
    })();
    this.#running = run;
    return run;
  }

  /** Keeps how far a way's run is, as the engine says. */
  #tell(way: Way): (progress: SyncProgress) => void {
    return (p) => {
      this.#progress = { way, step: p.step, done: p.done, total: p.total, bytes: p.bytes };
    };
  }

  /** A batch or a file handed to a computer of the group. */
  #serve(kind: 'batch' | 'file', bytes: number): void {
    const now = Date.now();
    const s = this.#served && now - this.#served.last < SERVING_QUIET_MS ? this.#served : { batches: 0, files: 0, bytes: 0, first: now, last: now };
    this.#served = {
      batches: s.batches + (kind === 'batch' ? 1 : 0),
      files: s.files + (kind === 'file' ? 1 : 0),
      bytes: s.bytes + bytes,
      first: s.first,
      last: now,
    };
  }

  #record(way: Way, report: { ok: boolean; line: string }): void {
    this.#last[way] = { at: new Date().toISOString(), ok: report.ok, line: report.line };
    // Said once: a disk that is not plugged in would otherwise say so every minute.
    const label = way === 'nearby' ? 'network' : way;
    if (!report.ok) {
      if (this.#said[way] !== report.line) this.#log(`  Sync      ${label}: ${report.line}`);
      this.#said[way] = report.line;
    } else {
      if (this.#said[way] !== null) this.#log(`  Sync      ${label}: back to normal — ${report.line}`);
      else if (report.line !== 'already up to date') this.#log(`  Sync      ${label}: ${report.line}`);
      this.#said[way] = null;
    }
  }

  async #runFolder(target: FolderTarget, passphrase: string): Promise<void> {
    /*
     * Not there: a stick not plugged in, the other system's partition not mounted. Not created
     * either — written into an empty mount point, the batches would sit under the disk once it
     * is mounted, the cursor would say they were sent, and the other computer would never see
     * them. Only setting up makes the folder.
     */
    if (!isDirectory(target.dir)) {
      this.#record('folder', { ok: false, line: 'the shared folder is not there right now (a disk not connected?) — tried again in a minute' });
      return;
    }
    this.#record('folder', await syncOnce(this.#store, new FolderRemote(target.dir, target.name), passphrase, this.#tell('folder')));
  }

  #gitRemote(target: GitTarget): GitRemote {
    return new GitRemote({ url: target.url, workDir: join(this.#dataDir, 'sync', target.name), branch: target.branch, name: target.name });
  }

  async #runGit(target: GitTarget, passphrase: string): Promise<void> {
    let remote: GitRemote;
    try {
      remote = this.#gitRemote(target);
    } catch (e) {
      this.#record('git', { ok: false, line: e instanceof Error ? e.message : 'the repository settings are not usable' });
      return;
    }
    this.#record('git', await syncOnce(this.#store, remote, passphrase, this.#tell('git')));
  }

  #outbox(): FolderRemote {
    return new FolderRemote(join(this.#dataDir, 'sync', 'nearby'), 'nearby outbox');
  }

  #distrust = (peer: Pick<Peer, 'host' | 'port'>): void => {
    this.#distrusted.set(`${peer.host}:${peer.port}`, Date.now());
  };

  /** The computers to ask: heard lately or typed in, less those that answered unmarked. */
  #peers(target: NearbyTarget): { host: string; port: number; manual: boolean; lastSeen: number }[] {
    const now = Date.now();
    for (const [key, at] of this.#distrusted) if (now - at > DISTRUST_MS) this.#distrusted.delete(key);
    const out = new Map<string, { host: string; port: number; manual: boolean; lastSeen: number }>();
    for (const typed of target.peers) {
      const p = parsePeerAddress(typed, this.#port);
      if (p) out.set(`${p.host}:${p.port}`, { ...p, manual: true, lastSeen: 0 });
    }
    for (const heard of this.#beacon?.peers(now) ?? []) {
      const key = `${heard.host}:${heard.port}`;
      out.set(key, { host: heard.host, port: heard.port, manual: out.get(key)?.manual ?? false, lastSeen: heard.lastSeen });
    }
    return [...out.entries()].filter(([key]) => !this.#distrusted.has(key)).map(([, p]) => p);
  }

  async #runNearby(target: NearbyTarget, passphrase: string, askOthers: boolean): Promise<void> {
    this.#keys ??= nearbyKeys(passphrase);
    const keys = this.#keys;
    const peers = askOthers ? this.#peers(target) : [];
    const stop = this.#stop.signal;
    const remote = new NearbyRemote({ outbox: this.#outbox(), peers: () => peers, auth: keys.auth, name: target.name, distrust: this.#distrust, stop });
    // The outbox alone (nobody asked) is not shown: it is this computer writing to itself.
    const report = await syncOnce(this.#store, remote, passphrase, askOthers ? this.#tell('nearby') : undefined);
    if (!askOthers) return;
    if (!report.ok) {
      this.#record('nearby', report);
      return;
    }
    if (peers.length === 0) {
      this.#record('nearby', { ok: true, line: 'no other computer of yours found on this network yet' });
      return;
    }
    if (remote.reached.answered === 0) {
      this.#record('nearby', {
        ok: false,
        line: 'your other computer was found but did not answer — is ATLAS open there, with the same passphrase, and allowed through its firewall?',
      });
      return;
    }
    const tell = this.#tell('nearby');
    const files = await fetchNearbyFiles(this.#store, keys, peers, syncableTables(this.#store), this.#distrust, stop, (done, total, bytes) =>
      tell({ step: 'files', done, total, bytes }),
    );
    const extra = [
      ...(files.downloaded > 0 ? [`${files.downloaded} file${files.downloaded === 1 ? '' : 's'} received`] : []),
      ...(files.waiting > 0 ? [`${files.waiting} file${files.waiting === 1 ? '' : 's'} next time`] : []),
      ...(files.missing > 0 ? [`${files.missing} file${files.missing === 1 ? '' : 's'} not on the others yet`] : []),
    ];
    // More files are waiting and some came: the next part starts in a few seconds, not at the next tick.
    if (files.waiting > 0 && files.downloaded > 0 && !stop.aborted) this.#nearbySoon();
    const line = report.line === 'already up to date' && extra.length > 0 ? extra.join(', ') : [report.line, ...extra].join(', ');
    this.#record('nearby', { ok: true, line });
  }

  // --- what the desk asks ---

  view(): SyncView {
    const settings = this.#settings;
    let conflicts = 0;
    try {
      conflicts = this.#store.db.get<{ n: number }>('SELECT COUNT(*) AS n FROM sync_conflict')?.n ?? 0;
    } catch {
      conflicts = 0;
    }
    const now = Date.now();
    return {
      on: settings !== null,
      needsPassphrase: settings !== null && this.#passphrase === null,
      folder: settings?.folder ? { dir: settings.folder.dir, last: this.#last.folder } : null,
      git: settings?.git ? { url: settings.git.url, last: this.#last.git } : null,
      nearby: settings?.nearby
        ? {
            last: this.#last.nearby,
            peers: this.#peers(settings.nearby).map((p) => ({
              address: p.port === this.#port ? p.host : `${p.host}:${p.port}`,
              manual: p.manual,
              seenSecondsAgo: p.lastSeen > 0 ? Math.max(0, Math.round((now - p.lastSeen) / 1000)) : null,
            })),
            listening: this.#beacon?.listening ?? false,
            otherGroups: this.#beacon?.otherGroups(now) ?? 0,
          }
        : null,
      everyMinutes: settings?.everyMinutes ?? DEFAULT_EVERY_MINUTES,
      running: this.#running !== null,
      progress:
        this.#running !== null && this.#progress
          ? { ...this.#progress, seconds: Math.max(0, Math.round((now - this.#runSince) / 1000)) }
          : null,
      serving:
        this.#served && now - this.#served.last < SERVING_QUIET_MS
          ? {
              batches: this.#served.batches,
              files: this.#served.files,
              bytes: this.#served.bytes,
              seconds: Math.max(0, Math.round((now - this.#served.first) / 1000)),
            }
          : null,
      gitFound: gitFound(),
      here: { addresses: this.#exposed ? localAddresses() : [], port: this.#port },
      conflicts,
    };
  }

  async now(): Promise<SyncView> {
    // A run already going may have left git out; this one includes everything.
    await this.#running?.catch(() => undefined);
    await this.#runAll({ git: true, peers: true });
    return this.view();
  }

  async setup(input: SyncSetup): Promise<Result<SyncView, AtlasError>> {
    if (this.#closed) return err(atlasError('conflict', 'ATLAS is closing'));
    // A run still asking a computer that went to sleep is not waited out.
    this.#stop.abort();
    this.#stop = new AbortController();
    await this.#running?.catch(() => undefined);

    const old = this.#settings;
    let passphrase = this.#passphrase;
    let newGroup = false;
    if (input.passphrase !== undefined) {
      const checked = checkPassphrase(input.passphrase);
      if (isErr(checked)) return checked;
      newGroup = checked.value !== passphrase;
      passphrase = checked.value;
    }
    if (!passphrase) return invalid('enter the sync passphrase — the same one on every computer');

    // A shared folder.
    let folder: FolderTarget | null = null;
    const typedFolder = input.folder?.trim() ?? '';
    if (typedFolder) {
      const checked = checkFolder(typedFolder, this.#dataDir);
      const unchanged = old?.folder && (samePath(typedFolder, old.folder.dir) || (!isErr(checked) && samePath(checked.value, old.folder.dir)));
      if (unchanged && old?.folder) {
        folder = { dir: old.folder.dir, name: newGroup ? newName('folder') : old.folder.name };
      } else {
        if (isErr(checked)) return checked;
        const probe = probeFolder(checked.value);
        if (isErr(probe)) return probe;
        folder = { dir: checked.value, name: newName('folder') };
      }
    }

    // A private repository.
    let git: GitTarget | null = null;
    const typedGit = input.git?.trim() ?? '';
    if (typedGit) {
      if (old?.git && typedGit === old.git.url) {
        git = { ...old.git, name: newGroup ? newName('git') : old.git.name };
      } else {
        const checked = checkGitUrl(typedGit);
        if (isErr(checked)) return checked;
        if (!gitFound()) {
          return invalid(
            'git is not installed on this computer. Install it (git-scm.com on Windows, "xcode-select --install" on a Mac, your package manager on Linux), then try again.',
          );
        }
        git = { url: checked.value, branch: 'main', name: newName('git') };
      }
    }

    // This network.
    let nearby: NearbyTarget | null = null;
    if (input.nearby) {
      const peers: string[] = [];
      for (const typed of input.peers) {
        const t = typed.trim();
        if (!t) continue;
        const parsed = parsePeerAddress(t, this.#port);
        if (!parsed) return invalid(`"${t.slice(0, 40)}" is not an address on a home network, such as 192.168.1.50`);
        peers.push(`${parsed.host}:${parsed.port}`);
      }
      nearby = {
        peers: [...new Set(peers)].slice(0, MAX_PEERS),
        name: !newGroup && old?.nearby ? old.nearby.name : newName('nearby'),
      };
    }

    if (!folder && !git && !nearby) return invalid('choose at least one way: a shared folder, a private repository, or this network');

    // The passphrase must open what is already there, before anything is kept.
    const me = deviceId(this.#store);
    let others = 0;
    if (folder && (newGroup || folder.name !== old?.folder?.name)) {
      const opened = await opensWhatIsThere(new FolderRemote(folder.dir, folder.name), passphrase, me);
      if (isErr(opened)) return opened;
      others = Math.max(others, opened.value);
    }
    if (git && (newGroup || git.name !== old?.git?.name)) {
      let remote: GitRemote;
      try {
        remote = this.#gitRemote(git);
      } catch {
        return invalid('that repository cannot be used');
      }
      const fetched = await remote.refresh();
      if (isErr(fetched)) {
        rmSync(join(this.#dataDir, 'sync', git.name), { recursive: true, force: true });
        return invalid(
          'could not reach that repository. Check the address, and that this computer can sign in to it (GitHub Desktop or the Git Credential Manager does that once).',
        );
      }
      const opened = await opensWhatIsThere(remote, passphrase, me);
      if (isErr(opened)) {
        rmSync(join(this.#dataDir, 'sync', git.name), { recursive: true, force: true });
        return opened;
      }
      others = Math.max(others, opened.value);
    }

    const firstJoin = !old || newGroup;
    const ownSemester = (): boolean => this.#store.repo('academic_term').count() > 0 || this.#store.repo('course').count() > 0;

    /*
     * On the network alone there is no folder to look in: the others are asked. Who of the group is
     * here (they answer a question at once; this computer is not announced before it joins), then
     * what they hold. A computer that is off cannot be asked; with one that is on — and Nearby needs
     * both on to work at all — the two-of-each case is seen before it happens.
     */
    let unsure = false;
    if (nearby && firstJoin && others === 0 && ownSemester() && input.together !== true) {
      const look = await this.#othersNearby(passphrase, me, nearby.peers);
      others = Math.max(others, look.others);
      unsure = look.unsure;
    }

    // Two computers that each set up a semester of their own, joined, hold two of everything: two
    // terms, two of each course. Nothing marks them as the same, so nothing could put them together
    // afterwards. Said before anything is kept, the first time this computer joins a group whose
    // other computers have work of their own; the student chooses: leave this computer's semester
    // (kept as deleted, so it can be brought back) and use the other's, or keep both.
    if (firstJoin && others > 0 && ownSemester() && input.together !== true) {
      if (input.replace === true) {
        const left = this.#leaveOwnSemester();
        if (isErr(left)) return left;
      } else {
        if (git && git.name !== old?.git?.name) this.#removeClone(git.name);
        return err(atlasError('conflict', "this computer already has its own semester, and your other computer has one too: joined, you would have two of each. Leave this computer’s semester and use the other one’s (what is left goes to Recently deleted, and can be brought back), or keep both"));
      }
    }
    // A computer of the group did not answer: whether it has a semester is not known. Said, and
    // joining waits for the student (the card offers "join anyway"), rather than taken for "none".
    if (unsure && others === 0) {
      if (git && git.name !== old?.git?.name) this.#removeClone(git.name);
      return err(atlasError('conflict', 'could not ask every computer of this group on the network whether it already has a semester: one did not answer. If it has one, joining now would give two of each. Make sure ATLAS is open on it and try again, or join anyway'));
    }

    const kept = this.#store.secrets.set(SECRET, passphrase);
    if (isErr(kept)) return kept;
    const settings: SyncSettings = {
      v: 2,
      folder,
      git,
      nearby,
      everyMinutes: input.everyMinutes ?? old?.everyMinutes ?? DEFAULT_EVERY_MINUTES,
    };
    try {
      writeSyncSettings(this.#dataDir, settings);
    } catch {
      return err(atlasError('storage_failure', 'could not save the sync settings in the data folder'));
    }

    // What the old settings left behind that nothing reads any more.
    if (old?.git && old.git.name !== git?.name) this.#removeClone(old.git.name);
    if (old?.nearby && old.nearby.name !== nearby?.name) rmSync(join(this.#dataDir, 'sync', 'nearby'), { recursive: true, force: true });
    if (newGroup) rmSync(keyPath(this.#dataDir), { force: true });

    if (newGroup) this.#keys = null;
    this.#settings = settings;
    this.#passphrase = passphrase;
    this.#last = {
      folder: folder?.name === old?.folder?.name ? this.#last.folder : null,
      git: git?.name === old?.git?.name ? this.#last.git : null,
      nearby: nearby?.name === old?.nearby?.name ? this.#last.nearby : null,
    };
    this.#said = { folder: null, git: null, nearby: null };
    this.#lastGitAt = 0;
    if (!this.#started) this.#started = true;
    this.#arm();
    return ok(this.view());
  }

  /**
   * How many other computers of the group, on this network, have left work; and whether one of
   * them could not be asked (it did not answer), so "none" is not known for sure.
   */
  async #othersNearby(passphrase: string, me: string, typed: readonly string[]): Promise<{ others: number; unsure: boolean }> {
    const keys = nearbyKeys(passphrase);
    const heard = this.#announce ? await askWhoIsHere(keys, me) : [];
    const peers = new Map<string, Pick<Peer, 'host' | 'port'>>();
    for (const p of heard) peers.set(`${p.host}:${p.port}`, p);
    for (const t of typed) {
      const parsed = parsePeerAddress(t, this.#port);
      if (parsed) peers.set(`${parsed.host}:${parsed.port}`, parsed);
    }
    if (peers.size === 0) return { others: 0, unsure: false };
    // Their outboxes only: nothing of this computer's is offered, and nothing is kept.
    const nothing: Remote = {
      name: 'nearby-look',
      list: async () => ok([]),
      get: async () => err(atlasError('not_found', 'not here')),
      put: async () => err(atlasError('unsupported', 'looking only')),
    };
    // Each computer is asked on its own, with its own time: one that never answers (an old
    // address, a stranger that takes the question and says nothing) cannot use up the time of the
    // one that would.
    const looks = await Promise.all(
      [...peers.values()].map(async (peer) => {
        const remote = new NearbyRemote({ outbox: nothing, peers: () => [peer], auth: keys.auth, name: 'nearby-look', stop: AbortSignal.timeout(6000) });
        const opened = await opensWhatIsThere(remote, passphrase, me);
        return { others: isErr(opened) ? 0 : opened.value, answered: remote.reached.answered > 0 };
      }),
    );
    const others = Math.max(0, ...looks.map((l) => l.others));
    return { others, unsure: others === 0 && looks.some((l) => !l.answered) };
  }

  /**
   * This computer's own semester, left for the other computer's: its terms, courses and
   * institutions — and the cards, notes, files and the rest kept under those courses, or they
   * would sit beside the other computer's as two of each — are deleted the way the student deletes
   * one (kept, marked deleted), in one go, so Recently deleted brings them all back with one press.
   */
  #leaveOwnSemester(): Result<true, AtlasError> {
    const ctx = studentContext(new Date().toISOString() as never);
    const courses = new Set(this.#store.repo('course').findAll().map((row) => String(row.id)));
    for (const table of UNDER_A_COURSE) {
      const repo = this.#store.repo(table);
      for (const row of repo.findAll()) {
        if (typeof row.course_id !== 'string' || !courses.has(row.course_id)) continue;
        const gone = repo.softDelete(ctx, String(row.id), 'left for the other computer’s semester');
        if (isErr(gone)) return gone;
      }
    }
    for (const table of ['course', 'academic_term', 'institution']) {
      const repo = this.#store.repo(table);
      for (const row of repo.findAll()) {
        const gone = repo.softDelete(ctx, String(row.id), 'left for the other computer’s semester');
        if (isErr(gone)) return gone;
      }
    }
    return ok(true);
  }

  #removeClone(name: string): void {
    // Only a name this file made: never a path from anywhere else.
    if (NAME('git').test(name)) rmSync(join(this.#dataDir, 'sync', name), { recursive: true, force: true });
  }

  off(): SyncView {
    this.#disarm();
    const old = this.#settings;
    this.#settings = null;
    this.#passphrase = null;
    this.#keys = null;
    this.#last = { folder: null, git: null, nearby: null };
    this.#said = { folder: null, git: null, nearby: null };
    this.#store.secrets.delete(SECRET);
    rmSync(configPath(this.#dataDir), { force: true });
    rmSync(keyPath(this.#dataDir), { force: true });
    // Copies of ciphertext only, removed once a run still going has finished with them.
    const tidy = (): void => {
      if (this.#settings) return;
      if (old?.git) this.#removeClone(old.git.name);
      rmSync(join(this.#dataDir, 'sync', 'nearby'), { recursive: true, force: true });
    };
    if (this.#running) void this.#running.then(tidy, tidy);
    else tidy();
    return this.view();
  }

  async close(): Promise<void> {
    if (this.#closed) return;
    this.#closed = true;
    this.#disarm();
    await this.#running?.catch(() => undefined);
    // The last changes go out: to the folder, the repository, and this computer's outbox — the
    // others are not asked, there is no time to wait for them.
    if (this.#started) await this.#runAll({ git: true, peers: false });
  }

  // --- the other computers of the group ---

  readonly nearby = {
    allowed: (): boolean => !this.#closed && this.#settings?.nearby != null && this.#keys !== null,
    authorize: (method: string, path: string, header: string | undefined): boolean => {
      const keys = this.#keys;
      if (!keys || method !== 'GET') return false;
      return checkRequest(keys.auth, method, path, header, this.#nonces);
    },
    batchNames: async (): Promise<string[]> => {
      const listed = await this.#outbox().list();
      return isErr(listed) ? [] : listed.value.filter((name) => parseBatchName(name) !== null);
    },
    batch: async (name: string): Promise<Uint8Array | null> => {
      if (parseBatchName(name) === null) return null;
      const got = await this.#outbox().get(name);
      if (isErr(got)) return null;
      this.#serve('batch', got.value.length);
      return got.value;
    },
    file: async (name: string): Promise<Uint8Array | null> => {
      const keys = this.#keys;
      if (!keys) return null;
      // Which keyed name is which file: worked out at most every few minutes, not per request.
      if (!this.#fileNames || Date.now() - this.#fileNames.at > 5 * 60_000) {
        this.#fileNames = { at: Date.now(), names: nearbyFileNames(this.#store, keys, syncableTables(this.#store)) };
      }
      const sealed = sealNearbyFile(this.#store, keys, this.#fileNames.names, name);
      if (sealed) this.#serve('file', sealed.length);
      return sealed;
    },
    answer: (requestMark: string, body: Uint8Array): string | null => {
      const keys = this.#keys;
      return keys ? markAnswer(keys.auth, requestMark, body) : null;
    },
  };
}

/** For the server: made once the application is open. */
export const syncControl =
  (options: Omit<SyncControlOptions, 'app'>) =>
  (app: AtlasApp): SyncPort =>
    new SyncControl({ ...options, app });
