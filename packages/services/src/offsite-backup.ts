/**
 * A copy outside this computer.
 *
 * The backups the core takes sit beside the database: they guard against a mistake or a damaged
 * file, not against a stolen laptop or a dead disk. This keeps an encrypted bundle of everything —
 * the same file the setup wizard can bring back on a new computer — in a folder the student picks:
 * OneDrive, Google Drive, Dropbox, a USB stick. Once a week, the newest three kept.
 *
 * - **Encrypted with the student's own password**, and that password kept in the data folder's
 *   secret store (itself encrypted under the data key Windows holds for this user), so the weekly
 *   copy needs nobody at the keyboard. The bundle opens anywhere with the password alone.
 * - **Written whole or not at all**: to a `.partial` name first, renamed when complete, so a
 *   cloud folder never uploads half a backup.
 * - **Only its own files are ever removed**: names of the form `atlas-YYYY-MM-DD.atlasbundle`
 *   in the `ATLAS Backups` folder it made.
 * - **Said out loud when missing**: no copy outside the computer, or none for a month, is a notice
 *   in the inbox, once a month.
 */

import { existsSync, mkdirSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { isAbsolute, join, resolve, sep } from 'node:path';
import { z } from 'zod';
import { ok, err, isErr, atlasError, type Result, type AtlasError } from '@atlas/contracts';
import { exportBundle, MIN_PASSPHRASE_LENGTH } from '@atlas/store';
import type { AtlasApp } from './app.ts';
import { raiseNotice } from './notifications.ts';

const KEY = 'backup.offsite';
const SECRET = 'backup.offsite.passphrase';
const SUBFOLDER = 'ATLAS Backups';
const KEEP = 3;
const EVERY_DAYS = 7;
const REMIND_AFTER_DAYS = 30;
const DAY_MS = 86_400_000;
const OWN_FILE = /^atlas-\d{4}-\d{2}-\d{2}\.atlasbundle$/;

interface Stored {
  folder: string;
  lastAt: string | null;
  lastBytes: number | null;
  lastFile: string | null;
  lastError: string | null;
}

export interface OffsiteSuggestion {
  readonly label: string;
  readonly path: string;
}

export interface OffsiteStatus {
  readonly folder: string | null;
  /** Where the files go: `<folder>/ATLAS Backups`. */
  readonly target: string | null;
  readonly hasPassword: boolean;
  readonly lastAt: string | null;
  readonly lastBytes: number | null;
  readonly lastFile: string | null;
  readonly lastError: string | null;
  readonly daysSince: number | null;
  /** No copy yet, or none for a month. */
  readonly overdue: boolean;
  readonly suggestions: readonly OffsiteSuggestion[];
}

function stored(app: AtlasApp): Stored | null {
  const row = app.store.db.get<{ value_json: string }>('SELECT value_json FROM setting WHERE key = ?', [KEY]);
  if (!row) return null;
  try {
    const v = JSON.parse(row.value_json) as Partial<Stored>;
    if (typeof v.folder !== 'string' || v.folder.length === 0) return null;
    return {
      folder: v.folder,
      lastAt: typeof v.lastAt === 'string' ? v.lastAt : null,
      lastBytes: typeof v.lastBytes === 'number' ? v.lastBytes : null,
      lastFile: typeof v.lastFile === 'string' ? v.lastFile : null,
      lastError: typeof v.lastError === 'string' ? v.lastError : null,
    };
  } catch {
    return null;
  }
}

function save(app: AtlasApp, value: Stored): void {
  // A device setting: the folder is this computer's, and is never exported or synced.
  app.store.db.run(
    `INSERT INTO setting (key, value_json, scope, updated_at) VALUES (?, ?, 'device', ?)
       ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, scope = 'device', updated_at = excluded.updated_at`,
    [KEY, JSON.stringify(value), app.now],
  );
}

/** Cloud folders found on this computer, to pick with one tap. */
export function offsiteSuggestions(env: NodeJS.ProcessEnv = process.env, home: string = homedir()): OffsiteSuggestion[] {
  const out: OffsiteSuggestion[] = [];
  const add = (label: string, path: string | undefined) => {
    const p = path?.trim();
    if (!p || !isAbsolute(p) || out.some((s) => s.path.toLowerCase() === p.toLowerCase())) return;
    try {
      if (statSync(p).isDirectory()) out.push({ label, path: p });
    } catch {
      /* not on this computer */
    }
  };
  add('OneDrive', env.OneDriveConsumer);
  add('OneDrive', env.OneDrive);
  add('OneDrive', env.OneDriveCommercial);
  add('Google Drive', 'G:\\My Drive');
  add('Google Drive', join(home, 'Google Drive'));
  add('Google Drive', join(home, 'My Drive'));
  add('Dropbox', join(home, 'Dropbox'));
  return out;
}

export function offsiteStatus(app: AtlasApp): OffsiteStatus {
  const s = stored(app);
  const now = Date.parse(app.now);
  const daysSince = s?.lastAt ? Math.max(0, Math.floor((now - Date.parse(s.lastAt)) / DAY_MS)) : null;
  return {
    folder: s?.folder ?? null,
    target: s ? join(s.folder, SUBFOLDER) : null,
    hasPassword: app.store.secrets.has(SECRET),
    lastAt: s?.lastAt ?? null,
    lastBytes: s?.lastBytes ?? null,
    lastFile: s?.lastFile ?? null,
    lastError: s?.lastError ?? null,
    daysSince,
    overdue: daysSince === null || daysSince >= REMIND_AFTER_DAYS,
    suggestions: offsiteSuggestions(),
  };
}

const input = z.object({
  folder: z.string().min(3).max(400),
  password: z.string().max(512).optional(),
});

/** Inside (or equal to) `parent`, compared without case, as Windows paths are. */
function within(child: string, parent: string): boolean {
  const c = resolve(child).toLowerCase();
  const p = resolve(parent).toLowerCase();
  return c === p || c.startsWith(p.endsWith(sep) ? p : p + sep);
}

/**
 * Choose the folder (and, the first time, the password), then take the first copy at once — so a
 * folder that cannot be written is found now, with the student looking, not in a week.
 */
export function setOffsite(app: AtlasApp, raw: unknown): Result<OffsiteStatus, AtlasError> {
  const parsed = input.safeParse(raw);
  if (!parsed.success) return err(atlasError('validation_failed', 'choose a folder'));
  const folder = parsed.data.folder.trim();
  if (!isAbsolute(folder)) return err(atlasError('validation_failed', 'the backup folder must be a full path, from its drive letter on'));
  let isDir = false;
  try {
    isDir = statSync(folder).isDirectory();
  } catch {
    isDir = false;
  }
  if (!isDir) return err(atlasError('not_found', 'that folder does not exist on this computer'));
  if (within(folder, app.store.dataDir) || within(app.store.dataDir, folder)) {
    return err(atlasError('validation_failed', 'the copy has to be outside the data folder, or losing one loses both'));
  }

  const password = parsed.data.password ?? '';
  if (password.length > 0) {
    if (password.length < MIN_PASSPHRASE_LENGTH) {
      return err(atlasError('validation_failed', `the backup password needs at least ${MIN_PASSPHRASE_LENGTH} characters`));
    }
    const kept = app.store.secrets.set(SECRET, password);
    if (isErr(kept)) return kept;
  } else if (!app.store.secrets.has(SECRET)) {
    return err(atlasError('validation_failed', `choose a backup password of at least ${MIN_PASSPHRASE_LENGTH} characters`));
  }

  // Can it be written? A test file, removed again.
  const target = join(folder, SUBFOLDER);
  try {
    mkdirSync(target, { recursive: true });
    const probe = join(target, '.atlas-write-test');
    writeFileSync(probe, 'ok');
    rmSync(probe, { force: true });
  } catch (e) {
    return err(atlasError('storage_failure', 'ATLAS cannot write to that folder', { cause: e }));
  }

  const before = stored(app);
  save(app, { folder, lastAt: before?.folder === folder ? before.lastAt : null, lastBytes: null, lastFile: null, lastError: null });
  const first = copyNow(app);
  if (isErr(first)) return first;
  return ok(offsiteStatus(app));
}

export function stopOffsite(app: AtlasApp): OffsiteStatus {
  app.store.db.run('DELETE FROM setting WHERE key = ?', [KEY]);
  app.store.secrets.delete(SECRET);
  return offsiteStatus(app);
}

/** Write the bundle now: whole, under a `.partial` name first; then keep the newest three. */
export function copyNow(app: AtlasApp): Result<OffsiteStatus, AtlasError> {
  const s = stored(app);
  if (!s) return err(atlasError('not_found', 'no backup folder is chosen'));
  const password = app.store.secrets.get(SECRET);
  if (!password) return err(atlasError('not_found', 'the backup password is missing — choose the folder again'));

  const target = join(s.folder, SUBFOLDER);
  const name = `atlas-${app.today}.atlasbundle`;
  const partial = join(target, `${name}.partial`);
  const fail = (message: string, cause?: unknown): Result<OffsiteStatus, AtlasError> => {
    rmSync(partial, { force: true });
    save(app, { ...s, lastError: message });
    return err(atlasError('storage_failure', message, cause === undefined ? {} : { cause }));
  };
  if (!existsSync(s.folder)) return fail('the backup folder is not there — is the drive connected?');
  try {
    mkdirSync(target, { recursive: true });
  } catch (e) {
    return fail('ATLAS cannot write to the backup folder', e);
  }
  const written = exportBundle(app.store, partial, { passphrase: password });
  if (isErr(written)) return fail('the backup could not be written', written.error);
  try {
    renameSync(partial, join(target, name));
  } catch (e) {
    return fail('the backup could not be put in place', e);
  }

  // The newest three of its own files stay; nothing else in the folder is touched.
  try {
    const own = readdirSync(target).filter((f) => OWN_FILE.test(f)).sort().reverse();
    for (const old of own.slice(KEEP)) rmSync(join(target, old), { force: true });
  } catch {
    /* pruning is a nicety; the copy itself is made */
  }
  save(app, { folder: s.folder, lastAt: app.now, lastBytes: written.value.byteSize, lastFile: name, lastError: null });
  return ok(offsiteStatus(app));
}

/**
 * The scheduled part: a copy when a week has passed; a notice in the inbox when there is no copy
 * outside the computer at all, or none for a month (once a month, not every run).
 */
export function offsiteIfDue(app: AtlasApp): string {
  const status = offsiteStatus(app);
  if (status.folder && status.hasPassword && (status.daysSince === null || status.daysSince >= EVERY_DAYS)) {
    const made = copyNow(app);
    if (!made.ok) {
      remind(app, 'Copying the backup outside this computer failed', `${made.error.message}. Open Data to check the folder.`);
      return `copy failed: ${made.error.message}`;
    }
    return `copied ${made.value.lastFile ?? ''} (${Math.round((made.value.lastBytes ?? 0) / 1_048_576)} MB)`;
  }
  if (!status.folder) {
    remind(
      app,
      'Your work is only on this computer',
      'Choose a folder on OneDrive, Google Drive or a USB stick on the Data page, and ATLAS keeps an encrypted copy there every week.',
    );
    return 'no backup folder chosen';
  }
  if (status.overdue) {
    remind(app, 'No copy outside this computer for a month', 'Open Data and press Copy now, or check that the backup folder is still there.');
  }
  return 'nothing due';
}

function remind(app: AtlasApp, title: string, body: string): void {
  // Once a month: the month is part of the key, so the same reminder is not raised twice in it.
  const month = app.today.slice(0, 7);
  raiseNotice(app, {
    kind: 'backup.offsite',
    title,
    body,
    severity: 'warning',
    dedupeKey: `backup.offsite:${title}:${month}`,
    action: { view: 'data', id: null },
  });
}
