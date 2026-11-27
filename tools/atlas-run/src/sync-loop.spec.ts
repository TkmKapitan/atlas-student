/**
 * Tests for the sync that nobody asks for.
 *
 * Two properties, and both are about a machine that is often not connected to anything:
 *
 *   - a push that works says what it did, and a push that fails says so **once** — a line every
 *     quarter of an hour while the router is off is a console nobody reads any more;
 *   - a failing remote never becomes a failing application, because the data is on this disk and
 *     the remote is the copy.
 */

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { err, ok, isErr, atlasError, type Result, type AtlasError } from '@atlas/contracts';
import { Store } from '@atlas/store';
import { FolderRemote, type Remote } from '@atlas/sync';
import { everyInterval, remoteFor, syncOnce } from './sync-loop.ts';

const PASSPHRASE = 'a-passphrase-long-enough-to-count';

let dir: string;
let store: Store;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'atlas-sync-'));
  const opened = Store.open({ dataDir: join(dir, 'data'), wal: false });
  if (isErr(opened)) throw new Error(opened.error.message);
  store = opened.value;
});

afterEach(() => {
  store?.close();
  rmSync(dir, { recursive: true, force: true });
});

/** A remote that is simply not there, which is the ordinary case for a laptop in a bag. */
class DeadRemote implements Remote {
  readonly name = 'dead';
  #fail<T>(): Result<T, AtlasError> {
    return err(atlasError('provider_unavailable', 'could not reach the remote', { retryable: true }));
  }
  async list(): Promise<Result<string[], AtlasError>> {
    return this.#fail();
  }
  async get(): Promise<Result<Uint8Array, AtlasError>> {
    return this.#fail();
  }
  async put(): Promise<Result<true, AtlasError>> {
    return this.#fail();
  }
  async refresh(): Promise<Result<true, AtlasError>> {
    return this.#fail();
  }
}

describe('one exchange', () => {
  it('says what it sent', async () => {
    const remote = new FolderRemote(join(dir, 'remote'), 'folder');

    const first = await syncOnce(store, remote, PASSPHRASE);
    expect(first.ok).toBe(true);

    // A fresh store has a little history of its own; whatever it is, it goes and is reported.
    const second = await syncOnce(store, remote, PASSPHRASE);
    expect(second.ok).toBe(true);
    expect(second.line).toBe('already up to date');
  });

  it('reports a remote that is not there without throwing', async () => {
    const report = await syncOnce(store, new DeadRemote(), PASSPHRASE);
    expect(report.ok).toBe(false);
    expect(report.line).toContain('could not reach the remote');
  });
});

describe('the loop', () => {
  it('says a failure once, not every time', async () => {
    const lines: string[] = [];
    const loop = everyInterval({
      store,
      remote: new DeadRemote(),
      passphrase: PASSPHRASE,
      minutes: 60,
      log: (line) => lines.push(line),
    });

    await loop.now();
    await loop.now();
    await loop.now();
    loop.stop();

    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain('could not reach the remote');
  });

  it('says so when it recovers', async () => {
    const lines: string[] = [];
    const dead = new DeadRemote();
    const alive = new FolderRemote(join(dir, 'remote'), 'folder');

    let current: Remote = dead;
    const loop = everyInterval({
      store,
      // A remote whose behaviour changes under it, which is what a network does.
      remote: {
        name: 'switching',
        list: () => current.list(),
        get: (file) => current.get(file),
        put: (file, data) => current.put(file, data),
        refresh: () => (current.refresh ? current.refresh() : Promise.resolve(ok(true))),
        publish: (message) => (current.publish ? current.publish(message) : Promise.resolve(ok(true))),
      },
      passphrase: PASSPHRASE,
      minutes: 60,
      log: (line) => lines.push(line),
    });

    await loop.now();
    current = alive;
    await loop.now();
    loop.stop();

    expect(lines).toHaveLength(2);
    expect(lines[1]).toContain('back to normal');
  });
});

describe('choosing a remote', () => {
  it('makes a folder remote from a folder setting', () => {
    const remote = remoteFor({ remote: 'folder', dir: join(dir, 'x'), everyMinutes: 10 }, dir);
    expect(remote.name).toBe('folder');
  });

  it('makes a git remote from a url', () => {
    const remote = remoteFor(
      { remote: 'git', url: 'https://example.com/x.git', everyMinutes: 10 },
      dir,
    );
    expect(remote.name).toBe('git');
  });
});
