import { describe, it, expect, afterEach } from 'vitest';
import { mkdtempSync, rmSync, readFileSync, readdirSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { isErr } from '@atlas/contracts';
import { isEncryptedBundle, decryptBundle } from '@atlas/store';
import { AtlasApp } from './app.ts';
import { setOffsite, copyNow, offsiteStatus, offsiteIfDue, stopOffsite, offsiteSuggestions } from './offsite-backup.ts';

const PASSWORD = 'a-long-backup-password';
const dirs: string[] = [];
const temp = (prefix: string) => {
  const d = mkdtempSync(join(tmpdir(), prefix));
  dirs.push(d);
  return d;
};
const open = (dir: string) => {
  const r = AtlasApp.open({ dataDir: dir, skipGuard: true, autoBackup: false, wal: false, noProviders: true } as never);
  if (isErr(r)) throw new Error(r.error.message);
  return r.value;
};
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

describe('a copy outside this computer', () => {
  it('needs a real folder outside the data folder, and a long enough password', () => {
    const data = temp('atlas-off-data-');
    const app = open(data);
    try {
      const cloud = temp('atlas-off-cloud-');
      expect(isErr(setOffsite(app, { folder: cloud }))).toBe(true); // no password yet
      expect(isErr(setOffsite(app, { folder: cloud, password: 'short' }))).toBe(true);
      expect(isErr(setOffsite(app, { folder: join(cloud, 'not-there'), password: PASSWORD }))).toBe(true);
      expect(isErr(setOffsite(app, { folder: 'relative/path', password: PASSWORD }))).toBe(true);
      const inside = join(data, 'inside');
      mkdirSync(inside);
      const refused = setOffsite(app, { folder: inside, password: PASSWORD });
      expect(isErr(refused) && refused.error.message).toMatch(/outside the data folder/);
      expect(offsiteStatus(app).folder).toBeNull();
    } finally {
      app.close();
    }
  });

  it('writes an encrypted bundle at once, whole, that opens with the password alone', () => {
    const app = open(temp('atlas-off-data-'));
    try {
      const cloud = temp('atlas-off-cloud-');
      const set = setOffsite(app, { folder: cloud, password: PASSWORD });
      if (isErr(set)) throw new Error(set.error.message);
      expect(set.value.hasPassword).toBe(true);
      expect(set.value.lastAt).not.toBeNull();
      const files = readdirSync(join(cloud, 'ATLAS Backups'));
      expect(files).toEqual([`atlas-${app.today}.atlasbundle`]);
      const bytes = new Uint8Array(readFileSync(join(cloud, 'ATLAS Backups', files[0]!)));
      expect(isEncryptedBundle(bytes)).toBe(true);
      expect(isErr(decryptBundle(bytes, PASSWORD))).toBe(false);
      expect(isErr(decryptBundle(bytes, 'another-password-entirely'))).toBe(true);
      // The password is not in the setting, and not in the folder.
      const row = app.store.db.get<{ value_json: string }>("SELECT value_json FROM setting WHERE key = 'backup.offsite'");
      expect(row?.value_json).not.toContain(PASSWORD);
    } finally {
      app.close();
    }
  });

  it('keeps the newest three of its own files and touches nothing else', () => {
    const app = open(temp('atlas-off-data-'));
    try {
      const cloud = temp('atlas-off-cloud-');
      const target = join(cloud, 'ATLAS Backups');
      mkdirSync(target, { recursive: true });
      for (const day of ['2020-01-01', '2020-01-08', '2020-01-15', '2020-01-22']) writeFileSync(join(target, `atlas-${day}.atlasbundle`), 'old');
      writeFileSync(join(target, 'my-own-notes.txt'), 'mine');
      const set = setOffsite(app, { folder: cloud, password: PASSWORD });
      if (isErr(set)) throw new Error(set.error.message);
      const left = readdirSync(target).sort();
      expect(left).toEqual(['atlas-2020-01-15.atlasbundle', 'atlas-2020-01-22.atlasbundle', `atlas-${app.today}.atlasbundle`, 'my-own-notes.txt'].sort());
      expect(left.some((f) => f.endsWith('.partial'))).toBe(false);
    } finally {
      app.close();
    }
  });

  it('copies again when a week has passed, says so once a month when there is no folder, and stops', () => {
    const app = open(temp('atlas-off-data-'));
    try {
      expect(offsiteIfDue(app)).toBe('no backup folder chosen');
      offsiteIfDue(app);
      const notices = app.store.db.all<{ title: string }>("SELECT title FROM notification WHERE kind = 'backup.offsite'");
      expect(notices).toHaveLength(1);

      const cloud = temp('atlas-off-cloud-');
      if (isErr(setOffsite(app, { folder: cloud, password: PASSWORD }))) throw new Error('set failed');
      expect(offsiteIfDue(app)).toBe('nothing due');
      // A week ago, as far as the setting knows.
      const row = app.store.db.get<{ value_json: string }>("SELECT value_json FROM setting WHERE key = 'backup.offsite'");
      const stored = JSON.parse(row!.value_json) as { lastAt: string };
      stored.lastAt = new Date(Date.parse(app.now) - 8 * 86_400_000).toISOString();
      app.store.db.run("UPDATE setting SET value_json = ? WHERE key = 'backup.offsite'", [JSON.stringify(stored)]);
      expect(offsiteIfDue(app)).toMatch(/^copied atlas-/);

      const stopped = stopOffsite(app);
      expect(stopped.folder).toBeNull();
      expect(stopped.hasPassword).toBe(false);
      expect(isErr(copyNow(app))).toBe(true);
      // The copies made stay.
      expect(existsSync(join(cloud, 'ATLAS Backups', `atlas-${app.today}.atlasbundle`))).toBe(true);
    } finally {
      app.close();
    }
  });

  it('offers the cloud folders found on this computer', () => {
    const home = temp('atlas-off-home-');
    const oneDrive = join(home, 'OneDrive');
    mkdirSync(oneDrive);
    mkdirSync(join(home, 'Dropbox'));
    const found = offsiteSuggestions({ OneDrive: oneDrive, OneDriveConsumer: oneDrive }, home);
    expect(found.map((s) => s.label)).toEqual(['OneDrive', 'Dropbox']);
    expect(offsiteSuggestions({}, join(home, 'nobody'))).toEqual(process.platform === 'win32' && existsSync('G:\\My Drive') ? [{ label: 'Google Drive', path: 'G:\\My Drive' }] : []);
  });
});
