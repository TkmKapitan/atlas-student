/**
 * Syncing without being asked.
 *
 * Two moments matter, and they are different moments.
 *
 * **Before serving.** The machine has just been switched on. Whatever happened elsewhere while it
 * was off — another install, a restore onto a new disk — is on the remote and not here yet. So the
 * pull happens with its own connection, before the server opens its, and the application starts
 * with everything already present rather than filling in underneath somebody's screen.
 *
 * **While running.** Pushing is what makes the backup worth having, and it cannot wait for a
 * clean shutdown: the machine gets closed and unplugged and carried off. So a push goes out on a
 * timer, and again on the way down if there is a way down. The most that can be lost to a pulled
 * plug is one interval.
 *
 * Nothing here is allowed to stop ATLAS. A remote that is unreachable, a repository that has
 * moved, credentials that have expired — all of it is a line on the console and a working
 * application, because the data is on this disk and the remote is a copy of it.
 */

import { isErr, type AtlasError } from '@atlas/contracts';
import { Store } from '@atlas/store';
import { sync, FolderRemote, GitRemote, type Remote, type SyncProgress } from '@atlas/sync';
import { join } from 'node:path';
import type { SyncConfig } from './config.ts';

export function remoteFor(config: SyncConfig, dataDir: string): Remote {
  if (config.remote === 'folder') {
    return new FolderRemote(config.dir ?? join(dataDir, 'sync', 'batches'), 'folder');
  }
  return new GitRemote({
    url: config.url ?? '',
    workDir: join(dataDir, 'sync', 'git'),
    ...(config.branch ? { branch: config.branch } : {}),
    name: 'git',
  });
}

export interface SyncReport {
  readonly ok: boolean;
  readonly line: string;
}

/** One exchange, described in a single line, whatever happened. */
export async function syncOnce(
  store: Store,
  remote: Remote,
  passphrase: string,
  onProgress?: (progress: SyncProgress) => void,
): Promise<SyncReport> {
  const result = await sync(store, remote, { passphrase, ...(onProgress ? { onProgress } : {}) });

  if (isErr(result)) {
    return { ok: false, line: describe(result.error) };
  }

  const r = result.value;
  const parts: string[] = [];
  if (r.pushed.events > 0) parts.push(`sent ${r.pushed.events}`);
  if (r.pulled.events > 0) parts.push(`received ${r.pulled.events}`);
  if (r.files.uploaded > 0) parts.push(`${r.files.uploaded} file${r.files.uploaded === 1 ? '' : 's'} sent`);
  if (r.files.downloaded > 0) parts.push(`${r.files.downloaded} file${r.files.downloaded === 1 ? '' : 's'} received`);
  if (r.files.waiting > 0) parts.push(`${r.files.waiting} file${r.files.waiting === 1 ? '' : 's'} next time`);
  if (r.conflicts > 0) parts.push(`${r.conflicts} conflict${r.conflicts === 1 ? '' : 's'} kept`);

  return {
    ok: true,
    line: parts.length > 0 ? parts.join(', ') : 'already up to date',
  };
}

function describe(error: AtlasError): string {
  const hint =
    typeof error.details === 'object' && error.details !== null && 'hint' in error.details
      ? ` (${String((error.details as { hint: unknown }).hint)})`
      : '';
  return `${error.message}${hint}`;
}

/**
 * The pull that happens before anything is served, on a connection of its own.
 *
 * Opened without WAL because this is a short-lived exchange that finishes before the server
 * starts — the same thing `pnpm sync` does, for the same reason.
 */
export async function pullBeforeServing(
  dataDir: string,
  config: SyncConfig,
  passphrase: string,
): Promise<SyncReport> {
  const opened = Store.open({ dataDir, wal: false });
  if (isErr(opened)) return { ok: false, line: opened.error.message };

  const store = opened.value;
  try {
    return await syncOnce(store, remoteFor(config, dataDir), passphrase);
  } finally {
    store.close();
  }
}

/**
 * Keep pushing while ATLAS runs.
 *
 * Repeated failures are said once. A remote that is unreachable because the home router is off
 * would otherwise write the same line every quarter of an hour, and a console that repeats itself
 * is a console nobody reads.
 */
export function everyInterval(options: {
  readonly store: Store;
  readonly remote: Remote;
  readonly passphrase: string;
  readonly minutes: number;
  readonly log: (line: string) => void;
}): { stop(): void; now(): Promise<SyncReport> } {
  let lastFailure: string | null = null;
  let running = false;

  const once = async (): Promise<SyncReport> => {
    if (running) return { ok: true, line: 'already syncing' };
    running = true;
    try {
      const report = await syncOnce(options.store, options.remote, options.passphrase);

      if (report.ok) {
        if (lastFailure !== null) {
          options.log(`  Sync      back to normal — ${report.line}`);
          lastFailure = null;
        } else if (report.line !== 'already up to date') {
          options.log(`  Sync      ${report.line}`);
        }
      } else if (report.line !== lastFailure) {
        options.log(`  Sync      ${report.line}`);
        lastFailure = report.line;
      }

      return report;
    } finally {
      running = false;
    }
  };

  const timer = setInterval(() => void once(), Math.max(1, options.minutes) * 60_000);
  timer.unref();

  return {
    stop: () => clearInterval(timer),
    now: once,
  };
}
