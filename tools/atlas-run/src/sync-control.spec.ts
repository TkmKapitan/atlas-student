/**
 * Syncing with the other computers, as the Data screen drives it: what may be typed in, the
 * settings file old and new, and two computers meeting through a shared folder.
 */

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, existsSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { instant, isErr } from '@atlas/contracts';
import { Store, studentContext } from '@atlas/store';
import type { AtlasApp } from '@atlas/services';
import { configPath } from './config.ts';
import { SyncControl, checkFolder, checkGitUrl, checkPassphrase, readSyncSettings, writeSyncSettings, FOLDER_NAME } from './sync-control.ts';

const CTX = studentContext(instant('2026-09-04T09:00:00.000Z'));
const PASS = 'correct-horse-battery-staple';

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'atlas-sync-control-'));
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe('what may be typed in', () => {
  it('a repository address: https, ssh or git@ — never a local path, another transport, or a password', () => {
    for (const good of [
      'https://github.com/you/atlas-sync.git',
      'https://gitlab.example.edu/group/repo',
      'git@github.com:you/atlas-sync.git',
      'ssh://git@github.com/you/atlas-sync.git',
    ]) {
      expect(isErr(checkGitUrl(good)), good).toBe(false);
    }
    for (const bad of [
      'file:///home/you/repo',
      'C:\\repos\\atlas',
      '/home/you/repo',
      'ext::sh -c touch% /tmp/pwned',
      'http://github.com/you/repo.git',
      'https://you:token@github.com/you/repo.git',
      'https://token@github.com/you/repo.git',
      'ssh://git:pw@github.com/you/repo.git',
      '-uhttps://github.com/you/repo.git',
      'git@-oProxyCommand=calc:x/y',
      'git@github.com:../../etc',
      'https://github.com/you/repo.git?x=1',
      'https://github.com/you/repo .git',
      '',
    ]) {
      expect(isErr(checkGitUrl(bad)), bad).toBe(true);
    }
  });

  it('a folder: a whole path outside the data folder, with a folder of ATLAS’s own inside', () => {
    const data = join(dir, 'ATLAS-data');
    const shared = join(dir, 'Shared');
    const picked = checkFolder(shared, data);
    expect(!isErr(picked) && picked.value).toBe(join(shared, FOLDER_NAME));
    const already = checkFolder(join(shared, FOLDER_NAME), data);
    expect(!isErr(already) && already.value).toBe(join(shared, FOLDER_NAME));
    expect(isErr(checkFolder('relative/folder', data))).toBe(true);
    expect(isErr(checkFolder(join(data, 'inside'), data))).toBe(true);
    expect(isErr(checkFolder(dir, join(dir, FOLDER_NAME, 'data')))).toBe(true);
  });

  it('a passphrase of twelve characters or more', () => {
    expect(isErr(checkPassphrase('short'))).toBe(true);
    expect(isErr(checkPassphrase('  eleven-chr '))).toBe(true);
    expect(!isErr(checkPassphrase(`  ${PASS}  `)) && checkPassphrase(`  ${PASS}  `)).toEqual({ ok: true, value: PASS });
  });
});

describe('the settings file', () => {
  it('reads the older one-remote form under the names its cursors were kept by', () => {
    mkdirSync(join(dir, 'sync'), { recursive: true });
    writeFileSync(configPath(dir), JSON.stringify({ remote: 'folder', dir: join(dir, 'usb'), everyMinutes: 15 }));
    expect(readSyncSettings(dir)).toEqual({ v: 2, folder: { dir: join(dir, 'usb'), name: 'folder' }, git: null, nearby: null, everyMinutes: 15 });
    writeFileSync(configPath(dir), JSON.stringify({ remote: 'git', url: 'git@github.com:you/r.git', branch: 'main', everyMinutes: 5 }));
    expect(readSyncSettings(dir)?.git).toEqual({ url: 'git@github.com:you/r.git', branch: 'main', name: 'git' });
  });

  it('round-trips, and a broken one is no settings rather than a crash', () => {
    const settings = {
      v: 2 as const,
      folder: { dir: join(dir, 'Shared', FOLDER_NAME), name: 'folder-0a1b2c3d' },
      git: null,
      nearby: { peers: ['192.168.1.50:4317'], name: 'nearby-0a1b2c3d' },
      everyMinutes: 10,
    };
    writeSyncSettings(dir, settings);
    expect(readSyncSettings(dir)).toEqual(settings);
    writeFileSync(configPath(dir), '{ not json');
    expect(readSyncSettings(dir)).toBeNull();
    // A name that is not one ATLAS makes (it becomes part of a folder path) is not taken.
    writeFileSync(configPath(dir), JSON.stringify({ ...settings, folder: { ...settings.folder, name: '../../x' }, nearby: null }));
    expect(readSyncSettings(dir)).toBeNull();
  });
});

describe('two computers and a shared folder', () => {
  function computer(name: string): { store: Store; control: SyncControl } {
    const opened = Store.open({ dataDir: join(dir, name), wal: false, skipGuard: true });
    if (isErr(opened)) throw new Error(opened.error.message);
    const store = opened.value;
    const control = new SyncControl({ app: { store } as unknown as AtlasApp, port: 4317, exposed: false, announce: false });
    return { store, control };
  }

  function addCourse(store: Store, title: string, code: string): void {
    const inst = store.repo('institution').insert(CTX, { kind: 'university', name: 'Test U' });
    if (isErr(inst)) throw new Error(inst.error.message);
    const term = store.repo('academic_term').insert(CTX, {
      institution_id: inst.value.id, name: 'Fall 2026', kind: 'fall',
      starts_on: '2026-09-21', ends_on: '2027-01-15', week1_starts_on: '2026-09-21', is_active: 1,
    });
    if (isErr(term)) throw new Error(term.error.message);
    const course = store.repo('course').insert(CTX, { term_id: term.value.id, title, code, ects: 6 });
    if (isErr(course)) throw new Error(course.error.message);
  }

  it('keep each other in step, and a wrong passphrase is told before anything is kept', async () => {
    const shared = join(dir, 'Shared');
    mkdirSync(shared);
    const a = computer('windows');
    const b = computer('linux');
    try {
      addCourse(a.store, 'Calculus I', 'MATH101');
      const set = await a.control.setup({ passphrase: PASS, folder: shared, git: null, nearby: false, peers: [] });
      if (isErr(set)) throw new Error(set.error.message);
      expect(set.value.folder?.dir).toBe(join(shared, FOLDER_NAME));
      await a.control.now();
      expect(a.control.view().folder?.last?.ok).toBe(true);
      // The passphrase is not in the settings file beside the data.
      expect(JSON.stringify(readSyncSettings(join(dir, 'windows')))).not.toContain(PASS);

      const wrong = await b.control.setup({ passphrase: 'not-the-same-passphrase', folder: shared, git: null, nearby: false, peers: [] });
      expect(isErr(wrong)).toBe(true);
      expect(existsSync(configPath(join(dir, 'linux')))).toBe(false);


      const joined = await b.control.setup({ passphrase: PASS, folder: join(shared, FOLDER_NAME), git: null, nearby: false, peers: [] });
      if (isErr(joined)) throw new Error(joined.error.message);
      await b.control.now();
      expect(b.store.repo('course').count()).toBe(1);

      addCourse(b.store, 'Linear Algebra', 'MATH102');
      await b.control.now();
      await a.control.now();
      expect(a.store.repo('course').count()).toBe(2);

      // A computer that set up a semester of its own is told first: joined, two of each.
      const c = computer('mac');
      try {
        addCourse(c.store, 'Calculus I', 'MATH101');
        const both = await c.control.setup({ passphrase: PASS, folder: shared, git: null, nearby: false, peers: [] });
        expect(isErr(both) && both.error.kind).toBe('conflict');
        expect(existsSync(configPath(join(dir, 'mac')))).toBe(false);
        const kept = await c.control.setup({ passphrase: PASS, folder: shared, git: null, nearby: false, peers: [], together: true });
        expect(isErr(kept)).toBe(false);
      } finally {
        await c.control.close();
        c.store.close();
      }

      // Or it leaves its own semester (kept as deleted, so it can be brought back) and uses the others’.
      const d = computer('arch');
      try {
        addCourse(d.store, 'Physics I', 'PHYS101');
        const physics = String(d.store.repo('course').findAll()[0]!.id);
        const note = d.store.repo('note').insert(CTX, { title: 'Kinematics', slug: 'kinematics', body: 'v = dx/dt', course_id: physics });
        if (isErr(note)) throw new Error(note.error.message);
        const left = await d.control.setup({ passphrase: PASS, folder: shared, git: null, nearby: false, peers: [], replace: true });
        if (isErr(left)) throw new Error(left.error.message);
        await d.control.now();
        const titles = d.store.repo('course').findAll().map((r) => String(r.title)).sort();
        // The others' courses (the mac kept its own Calculus beside the first one's), not this one's.
        expect(titles).toEqual(['Calculus I', 'Calculus I', 'Linear Algebra']);
        expect(d.store.repo('course').findAll({ includeDeleted: true }).some((r) => r.title === 'Physics I' && r.deleted_at !== null)).toBe(true);
        // What was kept under it is left with it (and comes back with it), not left beside the others'.
        expect(d.store.repo('note').findAll().some((r) => r.title === 'Kinematics')).toBe(false);
      } finally {
        await d.control.close();
        d.store.close();
      }
    } finally {
      await a.control.close();
      await b.control.close();
      a.store.close();
      b.store.close();
    }
  }, 240_000);

  it('does not write into a folder that is not there (a disk not mounted), and says so', async () => {
    const shared = join(dir, 'Stick');
    mkdirSync(shared);
    const a = computer('laptop');
    try {
      const set = await a.control.setup({ passphrase: PASS, folder: shared, git: null, nearby: false, peers: [] });
      if (isErr(set)) throw new Error(set.error.message);
      await a.control.now();
      rmSync(shared, { recursive: true, force: true });
      addCourse(a.store, 'Calculus I', 'MATH101');
      await a.control.now();
      expect(a.control.view().folder?.last?.ok).toBe(false);
      expect(existsSync(shared)).toBe(false);
    } finally {
      await a.control.close();
      a.store.close();
    }
  });

  it('forgets the passphrase and its settings when turned off', async () => {
    const shared = join(dir, 'Shared');
    mkdirSync(shared);
    const a = computer('laptop');
    try {
      addCourse(a.store, 'Calculus I', 'MATH101');
      // A typed-in computer that does not answer: whether it has a semester is not known, so it is said.
      const unsure = await a.control.setup({ passphrase: PASS, folder: shared, git: null, nearby: true, peers: ['192.168.1.50'] });
      expect(isErr(unsure) && unsure.error.message).toMatch(/one did not answer/);
      // The typed-in computer is not there: "join anyway" (together), as the card offers when it does not answer.
      const set = await a.control.setup({ passphrase: PASS, folder: shared, git: null, nearby: true, peers: ['192.168.1.50'], together: true });
      if (isErr(set)) throw new Error(set.error.message);
      expect(set.value.nearby?.peers.map((p) => p.address)).toEqual(['192.168.1.50']);
      // Setting up again does not wait out a run still asking a computer that is not there.
      const again = await a.control.setup({ folder: shared, git: null, nearby: true, peers: [] });
      if (isErr(again)) throw new Error(again.error.message);
      await a.control.now();
      expect(existsSync(join(dir, 'laptop', 'sync', 'nearby'))).toBe(true);
      const off = a.control.off();
      expect(off.on).toBe(false);
      expect(a.store.secrets.get('sync.passphrase')).toBeNull();
      expect(existsSync(configPath(join(dir, 'laptop')))).toBe(false);
      expect(existsSync(join(dir, 'laptop', 'sync', 'nearby'))).toBe(false);
      // What was synced stays where it was.
      expect(readdirSync(join(shared, FOLDER_NAME)).length).toBeGreaterThan(0);
    } finally {
      await a.control.close();
      a.store.close();
    }
  });
});
