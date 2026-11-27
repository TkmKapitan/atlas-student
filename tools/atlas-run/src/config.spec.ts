/**
 * Tests for the unattended sync's settings and key.
 *
 * The one that matters is the last group: the passphrase has to survive being written down and
 * read back by a machine that has just been switched on, and it has to be unreadable to anything
 * that copies the file elsewhere. Everything else here is the dull half — a corrupt settings file
 * must not stop ATLAS from starting, because sync is a copy and the database is the original.
 */

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync, readFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import {
  DEFAULT_EVERY_MINUTES,
  canStoreKey,
  configPath,
  keyPath,
  readConfig,
  readPassphrase,
  storePassphrase,
  writeConfig,
} from './config.ts';

let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'atlas-cfg-'));
  delete process.env.ATLAS_SYNC_PASSPHRASE;
});

afterEach(() => {
  delete process.env.ATLAS_SYNC_PASSPHRASE;
  rmSync(dir, { recursive: true, force: true });
});

describe('settings', () => {
  it('round-trips a git remote', () => {
    writeConfig(dir, { remote: 'git', url: 'https://example.com/backup.git', everyMinutes: 20 });
    expect(readConfig(dir)).toEqual({
      remote: 'git',
      url: 'https://example.com/backup.git',
      everyMinutes: 20,
    });
  });

  it('round-trips a folder remote', () => {
    writeConfig(dir, { remote: 'folder', dir: 'D:/backups', everyMinutes: 5 });
    expect(readConfig(dir)?.dir).toBe('D:/backups');
  });

  it('is nothing at all before it is configured', () => {
    expect(readConfig(dir)).toBeNull();
  });

  it('refuses a configuration that names no destination', () => {
    mkdirSync(dirname(configPath(dir)), { recursive: true });
    writeFileSync(configPath(dir), JSON.stringify({ remote: 'git', everyMinutes: 10 }), 'utf8');
    expect(readConfig(dir)).toBeNull();
  });

  it('survives a corrupt file rather than taking ATLAS down with it', () => {
    mkdirSync(dirname(configPath(dir)), { recursive: true });
    writeFileSync(configPath(dir), 'not json at all', 'utf8');
    expect(readConfig(dir)).toBeNull();
  });

  it('falls back to a sane interval, and refuses a silly one', () => {
    mkdirSync(dirname(configPath(dir)), { recursive: true });
    writeFileSync(configPath(dir), JSON.stringify({ remote: 'folder', dir: 'x' }), 'utf8');
    expect(readConfig(dir)?.everyMinutes).toBe(DEFAULT_EVERY_MINUTES);

    writeConfig(dir, { remote: 'folder', dir: 'x', everyMinutes: 99_999 });
    expect(readConfig(dir)?.everyMinutes).toBe(24 * 60);
  });
});

describe('the passphrase', () => {
  it('comes from the environment when one is set', () => {
    process.env.ATLAS_SYNC_PASSPHRASE = 'a-long-enough-passphrase';
    expect(readPassphrase(dir)).toBe('a-long-enough-passphrase');
  });

  it('ignores an environment value too short to be a passphrase', () => {
    process.env.ATLAS_SYNC_PASSPHRASE = 'short';
    expect(readPassphrase(dir)).toBeNull();
  });

  it('is nothing when nothing has been stored', () => {
    expect(readPassphrase(dir)).toBeNull();
  });

  it.skipIf(!canStoreKey())('survives being sealed and read back', () => {
    // The whole point: a machine that has just been switched on reads this without being asked.
    const secret = 'correct-horse-battery-staple-42';
    expect(storePassphrase(dir, secret)).toBe(true);
    expect(readPassphrase(dir)).toBe(secret);
  });

  it.skipIf(!canStoreKey())('does not leave the passphrase lying in the file', () => {
    const secret = 'correct-horse-battery-staple-42';
    storePassphrase(dir, secret);

    const sealed = readFileSync(keyPath(dir), 'utf8');
    expect(sealed).not.toContain(secret);
    expect(sealed.length).toBeGreaterThan(secret.length);
  });

  it.skipIf(!canStoreKey())('lets the environment override what is sealed', () => {
    storePassphrase(dir, 'the-sealed-passphrase');
    process.env.ATLAS_SYNC_PASSPHRASE = 'the-environment-passphrase';
    expect(readPassphrase(dir)).toBe('the-environment-passphrase');
  });
});
