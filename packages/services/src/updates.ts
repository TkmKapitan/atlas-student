/**
 * Is there a newer ATLAS?
 *
 * Once a week the installed app asks GitHub for the project's latest release — one request, to one
 * address, carrying nothing about the student — and when the version there is newer than this one,
 * the inbox says so, and the Data page links to the release page. Nothing is downloaded or run by
 * itself: the student installs the new Setup, as they installed this one. It can be turned off.
 *
 * A copy run from its source code has no version to compare (that is `git pull`), so it never asks.
 */

import { z } from 'zod';
import { ok, err, atlasError, type Result, type AtlasError } from '@atlas/contracts';
import type { AtlasApp } from './app.ts';
import { safeFetch, type Fetched, type SafeFetchOptions } from './safe-fetch.ts';
import { raiseNotice } from './notifications.ts';

const KEY = 'updates.check';
const RELEASES_PAGE = 'https://github.com/TkmKapitan/atlas-student/releases/';
/** The same project, asked through GitHub's API: one place names it. */
const LATEST = `https://api.github.com/repos${new URL(RELEASES_PAGE).pathname.replace(/\/releases\/$/, '')}/releases/latest`;
const EVERY_MS = 7 * 86_400_000;
const VERSION = /^v?(\d{1,4})\.(\d{1,4})\.(\d{1,4})$/;

export interface UpdateRelease {
  readonly version: string;
  readonly url: string;
  readonly publishedAt: string | null;
}

interface Stored {
  enabled: boolean;
  checkedAt: string | null;
  latest: UpdateRelease | null;
}

export interface UpdateStatus {
  readonly enabled: boolean;
  /** This copy's version; null when it runs from source. */
  readonly current: string | null;
  readonly latest: UpdateRelease | null;
  readonly available: boolean;
  readonly checkedAt: string | null;
}

/** Written into the bundled core by the packaging step (an esbuild define); undefined from source. */
const BUILT_VERSION: string | undefined = process.env.ATLAS_APP_VERSION;

/** This copy's version; a copy run from source has none. Tests pass an environment of their own. */
export function appVersion(env?: NodeJS.ProcessEnv): string | null {
  const v = (env ? env.ATLAS_APP_VERSION : BUILT_VERSION)?.trim();
  return v && VERSION.test(v) ? v.replace(/^v/, '') : null;
}

/** Whether `candidate` is a later version than `current` (both x.y.z). */
export function isNewer(candidate: string, current: string): boolean {
  const a = VERSION.exec(candidate);
  const b = VERSION.exec(current);
  if (!a || !b) return false;
  for (let i = 1; i <= 3; i++) {
    const d = Number(a[i]) - Number(b[i]);
    if (d !== 0) return d > 0;
  }
  return false;
}

function stored(app: AtlasApp): Stored {
  const row = app.store.db.get<{ value_json: string }>('SELECT value_json FROM setting WHERE key = ?', [KEY]);
  const fallback: Stored = { enabled: true, checkedAt: null, latest: null };
  if (!row) return fallback;
  try {
    const v = JSON.parse(row.value_json) as Partial<Stored>;
    const latest = v.latest && typeof v.latest.version === 'string' && typeof v.latest.url === 'string' && v.latest.url.startsWith(RELEASES_PAGE) ? v.latest : null;
    return { enabled: v.enabled !== false, checkedAt: typeof v.checkedAt === 'string' ? v.checkedAt : null, latest };
  } catch {
    return fallback;
  }
}

function save(app: AtlasApp, value: Stored): void {
  app.store.db.run(
    `INSERT INTO setting (key, value_json, scope, updated_at) VALUES (?, ?, 'device', ?)
       ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, scope = 'device', updated_at = excluded.updated_at`,
    [KEY, JSON.stringify(value), app.now],
  );
}

export function updateStatus(app: AtlasApp, env?: NodeJS.ProcessEnv): UpdateStatus {
  const s = stored(app);
  const current = appVersion(env);
  return {
    enabled: s.enabled,
    current,
    latest: s.latest,
    available: current !== null && s.latest !== null && isNewer(s.latest.version, current),
    checkedAt: s.checkedAt,
  };
}

export function setUpdateCheck(app: AtlasApp, raw: unknown): Result<UpdateStatus, AtlasError> {
  const parsed = z.object({ enabled: z.boolean() }).safeParse(raw);
  if (!parsed.success) return err(atlasError('validation_failed', 'enabled is true or false'));
  save(app, { ...stored(app), enabled: parsed.data.enabled });
  return ok(updateStatus(app));
}

type Fetcher = (url: string, options: SafeFetchOptions) => Promise<Fetched>;

/** The scheduled part: ask at most once a week, and say so in the inbox when there is a newer one. */
export async function checkForUpdate(
  app: AtlasApp,
  options: { env?: NodeJS.ProcessEnv; fetcher?: Fetcher; force?: boolean } = {},
): Promise<string> {
  const env = options.env;
  const s = stored(app);
  if (!s.enabled) return 'update check is off';
  const current = appVersion(env);
  if (current === null) return 'running from source: nothing to compare';
  if (!options.force && s.checkedAt !== null && Date.parse(app.now) - Date.parse(s.checkedAt) < EVERY_MS) return 'checked this week';

  let latest: UpdateRelease | null = null;
  try {
    const got = await (options.fetcher ?? safeFetch)(LATEST, { maxBytes: 512 * 1024, timeoutMs: 10_000, accept: 'application/vnd.github+json' });
    const body = JSON.parse(new TextDecoder().decode(got.bytes)) as Record<string, unknown>;
    const tag = typeof body.tag_name === 'string' ? body.tag_name.trim() : '';
    const url = typeof body.html_url === 'string' ? body.html_url : '';
    // Only a published, final release of this project, linked on its own releases page.
    if (VERSION.test(tag) && url.startsWith(RELEASES_PAGE) && body.draft !== true && body.prerelease !== true) {
      latest = { version: tag.replace(/^v/, ''), url, publishedAt: typeof body.published_at === 'string' ? body.published_at : null };
    }
  } catch {
    // Offline, or nothing published yet: asked again next week.
    save(app, { ...s, checkedAt: app.now });
    return 'could not ask: offline, or no release yet';
  }

  save(app, { enabled: s.enabled, checkedAt: app.now, latest });
  if (latest && isNewer(latest.version, current)) {
    raiseNotice(app, {
      kind: 'app.update',
      title: `ATLAS ${latest.version} is out`,
      body: 'Open Data to download it. Your data stays where it is; install the new version over this one.',
      severity: 'info',
      dedupeKey: `app.update:${latest.version}`,
      action: { view: 'data', id: null },
    });
    return `ATLAS ${latest.version} is out (this is ${current})`;
  }
  return `up to date (${current})`;
}
