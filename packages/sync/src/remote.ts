/**
 * Remotes.
 *
 * A remote is a dumb, untrusted key-value store for encrypted blobs. It cannot read anything it
 * holds, so the interface deliberately offers nothing but list / get / put — no queries, no
 * server-side logic, nothing that would tempt a future change into trusting it.
 *
 * That narrowness is what lets the transport be a private GitHub repo, a OneDrive folder, a USB
 * stick or an S3 bucket without any of them being a security decision.
 */

import { mkdirSync, readdirSync, renameSync, writeFileSync, existsSync, rmSync, statSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { execFileSync, spawn } from 'node:child_process';
import { open } from 'node:fs/promises';
import { delimiter, isAbsolute } from 'node:path';

/*
 * Never start a program from the current directory by its bare name.
 *
 * On Windows a child started as "git" is looked for in its working directory before the PATH,
 * and the sync clone's working directory is filled from the remote. A git.exe committed to the
 * remote would then run as the student on the next sync. Two defences: git is found once, by its
 * absolute path, from the PATH's absolute entries only; and the lookup of the current directory is
 * switched off for this process and everything it starts.
 */
process.env.NoDefaultCurrentDirectoryInExePath = '1';

let gitExe: string | null = null;

/** git's absolute path: ATLAS_GIT if set, else the first git on the PATH's absolute entries. */
export function resolveGit(env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform): string {
  const configured = env.ATLAS_GIT?.trim();
  if (configured && isAbsolute(configured) && existsSync(configured)) return configured;
  const names = platform === 'win32' ? ['git.exe'] : ['git'];
  const dirs = (env.PATH ?? env.Path ?? '').split(delimiter).filter((d) => d.length > 0 && isAbsolute(d));
  if (platform === 'win32') dirs.push('C:\\Program Files\\Git\\cmd', 'C:\\Program Files\\Git\\bin');
  for (const dir of dirs) {
    for (const name of names) {
      const candidate = join(dir, name);
      try {
        if (statSync(candidate).isFile()) return candidate;
      } catch {
        /* not here */
      }
    }
  }
  throw new Error('git was not found on the PATH; install Git, or set ATLAS_GIT to git.exe');
}

const git = (): string => (gitExe ??= resolveGit());

/**
 * Ceilings on what an untrusted remote may hand over, refused before anything is read into
 * memory or written to disk. The per-file ceiling sits above the 95 MB blob limit with room
 * for a batch's own overhead; the tree ceilings bound what a checkout may cost in total,
 * because many mid-sized files exhaust a disk as surely as one huge one.
 */
export const MAX_REMOTE_FILE_BYTES = 128 * 1024 * 1024;
// A student's sync gathers about a hundred batches a day and never sheds them: years of them must
// still fit. These bound a hostile listing, not a real one.
export const MAX_TREE_ENTRIES = 1_000_000;
export const MAX_TREE_BYTES = 20 * 1024 * 1024 * 1024;

/**
 * What a sync repository may hold: the README, sealed batches and sealed files — plain files, no
 * links, no submodules, nothing else, and nothing oversized. Anything more did not come from
 * ATLAS, and the tree is not written out.
 */
/** The ceilings a listing is held to; tests pass small ones so they need not build a huge listing. */
export interface TreeLimits {
  readonly entries: number;
  readonly bytes: number;
}

export function unexpectedEntries(
  lsTree: string,
  limits: TreeLimits = { entries: MAX_TREE_ENTRIES, bytes: MAX_TREE_BYTES },
): string[] {
  const bad: string[] = [];
  let entries = 0;
  let totalBytes = 0;
  for (const line of lsTree.split('\n')) {
    if (line.trim() === '') continue;
    entries++;
    // `ls-tree -l` puts the blob's size between the hash and the tab; without -l there is none.
    const m = /^(\d{6}) (\w+) [0-9a-f]+(?: +(\d+|-))?\t(.+)$/.exec(line);
    if (!m) {
      bad.push(line.slice(0, 120));
      continue;
    }
    const [, mode, type, size, path] = m as unknown as [string, string, string, string | undefined, string];
    const bytes = size === undefined || size === '-' ? 0 : Number(size);
    totalBytes += bytes;
    const fine =
      (mode === '100644' || mode === '100755') &&
      type === 'blob' &&
      bytes <= MAX_REMOTE_FILE_BYTES &&
      (path === 'README.md' || /^(batches|files)\/[A-Za-z0-9._-]{1,200}$/.test(path)) &&
      !/\.(exe|com|bat|cmd|ps1|dll|scr|lnk|vbs|js)$/i.test(path);
    if (!fine) bad.push(path);
  }
  if (entries > limits.entries) {
    bad.push(`the tree holds ${entries} files, more than the ${limits.entries} a sync repository should`);
  }
  if (totalBytes > limits.bytes) {
    bad.push(`the tree holds ${totalBytes} bytes, more than the ${limits.bytes} a sync repository should`);
  }
  return bad;
}

/**
 * How git is started so that no window ever appears — not git's, and not its helpers'.
 *
 * `windowsHide` alone is not enough. When none of a child's standard streams is inherited, Node
 * starts it with no console at all; git then starts `git-remote-https` and the credential helper,
 * which are console programs, and with no console to share each one opens a new, visible one —
 * for as long as a push takes, in front of whatever the student is doing, a game included.
 * Inheriting stdin changes that: git is given a hidden console of its own (or shares the core's
 * hidden one), and everything it starts shares that console instead of opening another.
 */
const GIT_ENV = {
  GIT_TERMINAL_PROMPT: '0',
  GCM_INTERACTIVE: 'never',
  GIT_ASKPASS: '',
  // Sync commits are made by ATLAS, not signed with the student's own git name and email: a
  // computer where git was never given an identity would otherwise refuse every commit (and the
  // backup with it), and one where it was would write the student's name and email into every
  // commit on the remote, beside the ciphertext that was meant to say nothing about them.
  GIT_AUTHOR_NAME: 'ATLAS',
  GIT_AUTHOR_EMAIL: 'noreply@atlas.invalid',
  GIT_COMMITTER_NAME: 'ATLAS',
  GIT_COMMITTER_EMAIL: 'noreply@atlas.invalid',
  // A global "sign every commit" would make each sync commit wait, unseen, for a signing key's
  // passphrase until the timeout. These commits carry ciphertext only and are not the student's.
  GIT_CONFIG_COUNT: '1',
  GIT_CONFIG_KEY_0: 'commit.gpgsign',
  GIT_CONFIG_VALUE_0: 'false',
};
export const HIDDEN_STDIO: ['inherit', 'pipe', 'pipe'] = ['inherit', 'pipe', 'pipe'];

/**
 * How long one git call may take. A remote that accepts the connection and then stalls would
 * otherwise hold the start-up pull, or every later sync tick ("already syncing"), for ever —
 * and the backups would stop without a word. A push may carry a term's files, so it gets longer.
 */
export const GIT_TIMEOUT_MS = 3 * 60_000;
export const GIT_PUSH_TIMEOUT_MS = 15 * 60_000;

/** git, asynchronously, with its helpers' consoles hidden too; killed when it outlives its time. */
export function gitAsync(cwd: string, args: readonly string[], timeoutMs = args[0] === 'push' ? GIT_PUSH_TIMEOUT_MS : GIT_TIMEOUT_MS): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn(git(), [...args], { cwd, env: { ...process.env, ...GIT_ENV }, windowsHide: true, stdio: HIDDEN_STDIO });
    const timer = setTimeout(() => {
      child.kill();
      reject(new Error(`git ${args[0]} took longer than ${Math.round(timeoutMs / 60_000)} min and was stopped`));
    }, timeoutMs);
    child.on('close', () => clearTimeout(timer));
    let out = '';
    let errText = '';
    child.stdout.on('data', (chunk: Buffer) => {
      if (out.length < 16 * 1024 * 1024) out += chunk.toString('utf8');
    });
    child.stderr.on('data', (chunk: Buffer) => {
      if (errText.length < 64 * 1024) errText += chunk.toString('utf8');
    });
    child.on('error', reject);
    child.on('close', (code) => (code === 0 ? resolve(out.trim()) : reject(new Error(`git ${args[0]} failed (${code}): ${errText.trim().slice(0, 400)}`))));
  });
}
import { join, resolve, sep } from 'node:path';
import { ok, err, atlasError, type Result, type AtlasError } from '@atlas/contracts';

export interface Remote {
  readonly name: string;
  /** Filenames currently present. */
  list(): Promise<Result<string[], AtlasError>>;
  get(file: string): Promise<Result<Uint8Array, AtlasError>>;
  /** A cheap mark that changes when the file does (size and time), if the transport can give one. */
  stamp?(file: string): Promise<string | null>;
  put(file: string, data: Uint8Array): Promise<Result<true, AtlasError>>;
  /** Called after a push so a transport with its own commit step can finish. */
  publish?(message: string): Promise<Result<true, AtlasError>>;
  /** Called before a pull so a transport that fetches can refresh. */
  refresh?(): Promise<Result<true, AtlasError>>;
  /** Where the original files go, sealed, beside the batches. Published with them. */
  readonly files?: Remote;
}

/** Filenames are attacker-influenced once a remote is shared. Treat them as path segments. */
const SAFE_NAME = /^[A-Za-z0-9._-]{1,128}$/;

function safeJoin(root: string, file: string): string | null {
  if (!SAFE_NAME.test(file) || file === '.' || file === '..') return null;
  const base = resolve(root);
  const target = resolve(base, file);
  return target.startsWith(base + sep) ? target : null;
}

// --- filesystem -------------------------------------------------------------

/**
 * A plain directory. Works for a USB stick, a network share, or a synced folder such as
 * OneDrive — the batches are already encrypted, so a syncing folder is a perfectly good
 * transport even though it would be a terrible place for the live database.
 */
export class FolderRemote implements Remote {
  readonly name: string;
  readonly #root: string;

  constructor(root: string, name = 'folder') {
    this.#root = resolve(root);
    this.name = name;
  }

  get files(): Remote {
    return new FolderRemote(join(this.#root, 'files'), `${this.name} files`);
  }

  async list(): Promise<Result<string[], AtlasError>> {
    try {
      if (!existsSync(this.#root)) return ok([]);
      return ok(readdirSync(this.#root).filter((f) => SAFE_NAME.test(f)));
    } catch (e) {
      return err(atlasError('storage_failure', `could not list ${this.name}`, { cause: e }));
    }
  }

  async get(file: string): Promise<Result<Uint8Array, AtlasError>> {
    const path = safeJoin(this.#root, file);
    if (!path) return err(atlasError('validation_failed', `unsafe remote filename: ${file.slice(0, 64)}`));
    try {
      // Sized before it is read: a multi-gigabyte file planted on a shared remote must not
      // become a multi-gigabyte allocation in the core.
      // Sized and read through one handle, so the file measured is the file read, and read
      // without holding the core's thread.
      const handle = await open(path, 'r');
      try {
        const size = (await handle.stat()).size;
        if (size > MAX_REMOTE_FILE_BYTES) {
          return err(atlasError('validation_failed', `${file} is too large to take from ${this.name}`));
        }
        const data = Buffer.alloc(size);
        let at = 0;
        while (at < size) {
          const { bytesRead } = await handle.read(data, at, size - at, at);
          if (bytesRead === 0) break;
          at += bytesRead;
        }
        return ok(at === size ? data : data.subarray(0, at));
      } finally {
        await handle.close();
      }
    } catch (e) {
      return err(atlasError('not_found', `${file} not found on ${this.name}`, { cause: e }));
    }
  }

  /** Size and change time of a file, read without opening it: enough to know it is unchanged. */
  async stamp(file: string): Promise<string | null> {
    const path = safeJoin(this.#root, file);
    if (!path) return null;
    try {
      const s = statSync(path);
      return `${s.size}:${s.mtimeMs}`;
    } catch {
      return null;
    }
  }

  async put(file: string, data: Uint8Array): Promise<Result<true, AtlasError>> {
    const path = safeJoin(this.#root, file);
    if (!path) return err(atlasError('validation_failed', `unsafe remote filename: ${file.slice(0, 64)}`));
    // Written whole, under a name no reader takes, then renamed: another computer reading the
    // folder (the other system of a dual boot, a cloud client uploading it, a computer nearby
    // asking for it) never sees half a batch.
    const partial = `${path}.${randomBytes(6).toString('hex')}.partial`;
    try {
      mkdirSync(this.#root, { recursive: true });
      writeFileSync(partial, data, { flag: 'wx' });
      renameSync(partial, path);
      return ok(true);
    } catch (e) {
      rmSync(partial, { force: true });
      return err(atlasError('storage_failure', `could not write ${file} to ${this.name}`, { cause: e }));
    }
  }
}

// --- git --------------------------------------------------------------------

export interface GitRemoteOptions {
  /** Local clone directory. Created and cloned on first use. */
  readonly workDir: string;
  readonly url: string;
  readonly branch?: string;
  readonly name?: string;
}

/**
 * A git repository — a private GitHub repo being the intended case.
 *
 * Git is used as a versioned blob store, not as a merge engine: batches are immutable,
 * uniquely named files that are only ever added. Nothing is ever edited in place, so there is
 * nothing for git to conflict over — which is exactly what goes wrong when people try to sync
 * the database file itself.
 */
export class GitRemote implements Remote {
  readonly name: string;
  readonly #workDir: string;
  readonly #url: string;
  readonly #branch: string;
  readonly #dataDir: string;
  readonly #filesDir: string;

  constructor(options: GitRemoteOptions) {
    this.#workDir = resolve(options.workDir);
    this.#url = options.url;
    this.#branch = options.branch ?? 'main';
    // Passed to git as a word of its own: one that starts with "-" would be read as an option.
    if (!/^[A-Za-z0-9][A-Za-z0-9._/-]{0,100}$/.test(this.#branch) || this.#branch.includes('..')) {
      throw new Error('the backup branch name is not one git accepts');
    }
    this.name = options.name ?? 'git';
    this.#dataDir = join(this.#workDir, 'batches');
    this.#filesDir = join(this.#workDir, 'files');
  }

  /** The sealed originals, in the same clone, published in the same commit as the batches. */
  get files(): Remote {
    const ensure = (): Result<true, AtlasError> => this.#ensureClone();
    const folder = new FolderRemote(this.#filesDir, `${this.name} files`);
    return {
      name: folder.name,
      list: async () => {
        const cloned = ensure();
        return cloned.ok ? folder.list() : cloned;
      },
      get: (file) => folder.get(file),
      put: async (file, data) => {
        const cloned = ensure();
        return cloned.ok ? folder.put(file, data) : cloned;
      },
    };
  }

  /**
   * The network half of git — fetch and push — without holding the process. The core serves the
   * application from the same thread, and a push carrying a term's worth of scanned notes takes
   * minutes on a home connection; run synchronously, the window would freeze for all of it.
   */
  async #gitNet(args: string[]): Promise<void> {
    await gitAsync(this.#workDir, args);
  }

  #git(args: string[]): string {
    return execFileSync(git(), args, {
      cwd: this.#workDir,
      encoding: 'utf8',
      timeout: args[0] === 'push' ? GIT_PUSH_TIMEOUT_MS : GIT_TIMEOUT_MS,
      // stdin inherited so git's own helpers share a hidden console (see HIDDEN_STDIO).
      stdio: HIDDEN_STDIO,
      // Never let git stop and wait for a password inside an automated sync.
      env: { ...process.env, ...GIT_ENV },
      // Node hides no console window unless it is told to, and this runs on a timer inside a
      // process the student cannot see. Without it the backup announces itself four times every
      // ten minutes as a black rectangle that steals focus — which reads as something being
      // wrong with the machine, and is the sort of thing that gets a program uninstalled.
      windowsHide: true,
      // A large repository's listing must not overflow execFileSync's 1 MB default and break
      // every refresh from then on; the tree's own ceilings are checked in `#checkTree`.
      maxBuffer: 16 * 1024 * 1024,
    }).trim();
  }

  #ensureClone(): Result<true, AtlasError> {
    try {
      if (!existsSync(join(this.#workDir, '.git'))) {
        mkdirSync(this.#workDir, { recursive: true });
        try {
          // Cloned without writing anything out: the tree is checked first (see `#checkTree`).
          execFileSync(git(), ['clone', '--no-checkout', '--depth', '50', '-b', this.#branch, '--', this.#url, '.'], {
            cwd: this.#workDir,
            timeout: GIT_PUSH_TIMEOUT_MS,
            stdio: HIDDEN_STDIO,
            env: { ...process.env, ...GIT_ENV },
            windowsHide: true,
          });
          this.#checkTree('HEAD');
          this.#git(['reset', '-q', '--hard', 'HEAD']);
        } catch {
          // A freshly created repository has no branches, so `clone -b main` fails. That is the
          // normal state on first use, not an error — start a local history and point it at the
          // remote instead. If the URL or credentials were genuinely wrong, the first fetch or
          // push says so with a real message.
          this.#initFresh();
        }
      }
      mkdirSync(this.#dataDir, { recursive: true });
      return ok(true);
    } catch (e) {
      return err(
        atlasError('provider_unavailable', `could not prepare the git remote (${this.name})`, {
          details: { hint: 'check the URL, the branch, and that git credentials are configured' },
          cause: e,
          retryable: true,
        }),
      );
    }
  }

  #initFresh(): void {
    this.#git(['init', '-q', '-b', this.#branch]);
    this.#git(['remote', 'add', 'origin', this.#url]);
    // A .gitkeep gives the first commit something to contain, so `publish` has a parent.
    mkdirSync(this.#dataDir, { recursive: true });
    writeFileSync(
      join(this.#workDir, 'README.md'),
      '# ATLAS sync\n\nEncrypted sync batches. Every file here is AES-256-GCM ciphertext;\n' +
        'this repository cannot be read without the passphrase held on your devices.\n',
    );
    writeFileSync(join(this.#dataDir, '.gitkeep'), '');
  }

  async refresh(): Promise<Result<true, AtlasError>> {
    const cloned = this.#ensureClone();
    if (!cloned.ok) return cloned;
    try {
      await this.#gitNet(['fetch', '--depth', '50', 'origin', this.#branch]);
      this.#checkTree(`origin/${this.#branch}`);
      // Batches are append-only, so a hard reset to the remote head can never lose local work:
      // anything of ours is already in the local database and will simply be re-published.
      this.#git(['reset', '--hard', `origin/${this.#branch}`]);
      return ok(true);
    } catch (e) {
      // A brand-new sync repository has no commits to fetch. That is the expected first-use
      // state, not a failure, and it must not block the first push.
      if (this.#remoteHasNoCommits()) return ok(true);
      return err(
        atlasError('provider_unavailable', `could not fetch from ${this.name}`, {
          details: { hint: 'check the URL and that git credentials are configured' },
          cause: e,
          retryable: true,
        }),
      );
    }
  }

  /** Refuse a remote tree holding anything ATLAS never writes, before any of it reaches the disk. */
  #checkTree(ref: string): void {
    // -l so the sizes are checked too: names and types alone let a tree of huge files through.
    const bad = unexpectedEntries(this.#git(['ls-tree', '-r', '-l', ref]));
    if (bad.length > 0) {
      throw new Error(`the sync repository holds files ATLAS never writes, so nothing was taken from it: ${bad.slice(0, 5).join(', ')}`);
    }
  }

  #remoteHasNoCommits(): boolean {
    try {
      return this.#git(['ls-remote', '--heads', 'origin']).length === 0;
    } catch {
      // Cannot reach it at all — that is a real failure, not an empty repository.
      return false;
    }
  }

  async list(): Promise<Result<string[], AtlasError>> {
    const cloned = this.#ensureClone();
    if (!cloned.ok) return cloned;
    return new FolderRemote(this.#dataDir, this.name).list();
  }

  async get(file: string): Promise<Result<Uint8Array, AtlasError>> {
    return new FolderRemote(this.#dataDir, this.name).get(file);
  }

  async stamp(file: string): Promise<string | null> {
    return new FolderRemote(this.#dataDir, this.name).stamp(file);
  }

  async put(file: string, data: Uint8Array): Promise<Result<true, AtlasError>> {
    const cloned = this.#ensureClone();
    if (!cloned.ok) return cloned;
    return new FolderRemote(this.#dataDir, this.name).put(file, data);
  }

  /**
   * Commit what this device added and push it — and when another device pushed first, take theirs
   * and push again. Nothing here edits a file anyone else wrote (batches and sealed files are new,
   * uniquely named files), so the retry is a replay, never a merge: move onto their head, put back
   * the files their head has and this working tree lacks, add ours on top.
   */
  async publish(message: string): Promise<Result<true, AtlasError>> {
    try {
      this.#git(['add', '-A', '--', '.']);
      const staged = this.#git(['diff', '--cached', '--name-only']);
      if (staged.length === 0) return ok(true); // nothing new to publish
      this.#git(['commit', '-q', '-m', message]);
      for (let attempt = 1; ; attempt++) {
        try {
          await this.#gitNet(['push', '-q', 'origin', `HEAD:${this.#branch}`]);
          return ok(true);
        } catch (pushError) {
          if (attempt >= 4) throw pushError;
          await this.#gitNet(['fetch', '-q', '--depth', '50', 'origin', this.#branch]);
          // What another device pushed meanwhile is checked like any fetch before it is written out.
          this.#checkTree(`origin/${this.#branch}`);
          this.#git(['reset', '-q', '--mixed', `origin/${this.#branch}`]);
          this.#git(['checkout', '--', '.']);
          this.#git(['add', '-A', '--', '.']);
          this.#git(['commit', '-q', '-m', message]);
        }
      }
    } catch (e) {
      return err(
        atlasError('provider_unavailable', `could not push to ${this.name}`, {
          details: { hint: 'another device may have pushed first — sync again to merge' },
          cause: e,
          retryable: true,
        }),
      );
    }
  }

  /** Remove the local clone. The remote is untouched. */
  discardClone(): void {
    rmSync(this.#workDir, { recursive: true, force: true });
  }
}
