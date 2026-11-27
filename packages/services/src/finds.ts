/**
 * Looking for material without being asked.
 *
 * `discovery.ts` reads the university's catalogue when the student presses a button, and that is a
 * different thing from this. This runs on a timer against the places that publish teaching
 * material for the subjects they are actually enrolled in, and puts what it finds in a list.
 *
 * Four rules, and each of them is load-bearing rather than decorative.
 *
 * **Nothing found is a fact.** A find is a row saying "this exists, and here is the phrase from
 * your own syllabus that matched it". It becomes a reading on a course only when the student says
 * so, at which point a `source` is written and §16 has been satisfied by a person. Automatically
 * attaching found links to a course would make every reading list in the system unciteable.
 *
 * **Fetching and linking are different permissions.** ATLAS fetches from a fixed list of hosts —
 * named in the kernel's `discover.ts`, all built into addresses from a search term rather than
 * followed out of a page. What those hosts *return* may point anywhere, and a returned link is stored and shown
 * but never fetched, exactly as a feed reader treats a link. So the dangerous verb is locked down
 * and the harmless one is not, which is the opposite of the usual mistake.
 *
 * **A link is checked before it is kept.** `https:` and nothing else. Not because a catalogue is
 * expected to serve `javascript:` — because a screen that renders whatever a remote document put
 * in a field is one bad upstream day away from being an XSS hole, and the check costs one line.
 *
 * **The student can see it running.** What was swept, when, how many requests it made. Software
 * that reaches the network on its own behalf and does not say so is the kind people stop trusting,
 * and this system's whole argument is that it can be checked (§63).
 */

import { z } from 'zod';
import { ok, err, isErr, atlasError, type Result, type AtlasError } from '@atlas/contracts';
import { readCapped } from './safe-fetch.ts';
import { studentContext, systemContext } from '@atlas/store';
import {
  admit,
  cleanText,
  fetchable,
  CHANNELS,
  safeLink,
  sweep,
  sweepCourse,
  FETCH_TIMEOUT_MS,
  MAX_BODY_BYTES,
  PROVIDERS,
  PROVIDER_KIND,
  type FindKind,
  type ProviderId,
  type RawFind,
  type SweepCourse,
} from '@atlas/kernel';
import type { AtlasApp } from './app.ts';
import { num, parseJson } from './util.ts';

// --- what a find is ------------------------------------------------------------------
//
// The rules — hosts, readers, scoring, the ceiling — are in the kernel, because the phone runs them
// too when it looks on its own away from home. What is here is the desk's half: its HTTP, its
// database, and the student's decisions.

export { FIND_KINDS, type FindKind, type ProviderId } from '@atlas/kernel';

// --- the network, narrowly ------------------------------------------------------------

/**
 * One request on the desk's behalf.
 *
 * The kernel only ever asks for addresses on its own list, and this checks again rather than
 * trusting that: a redirect is refused (it is a host nobody allowed), the body has a ceiling, and
 * a slow host is cut off.
 */
async function deskGet(url: string): Promise<string | null> {
  const parsed = fetchable(url);
  if (parsed === null) return null;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
  try {
    const response = await fetch(parsed.href, {
      signal: controller.signal,
      // A redirect is a host we did not allow. Following one would make the allowlist advisory.
      redirect: 'error',
      headers: { accept: 'application/json, application/xml, text/xml, */*' },
    });
    if (!response.ok) return null;
    const body = await readCapped(response, MAX_BODY_BYTES);
    return body === null ? null : new TextDecoder('utf-8').decode(body);
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

const pause = (ms: number): Promise<void> => new Promise((done) => setTimeout(done, ms));

/** Courses swept, newest first. The searches rotate by the hour, so a full term's load fits. */
const MAX_COURSES = 8;

/** Long enough that two results sharing one is the same document, not a coincidence. */
const DISTINCTIVE_TITLE_CHARS = 25;

// --- the sweep --------------------------------------------------------------------------

export interface DiscoverySweep {
  readonly fetched: number;
  readonly found: number;
  readonly added: number;
  readonly courses: readonly string[];
  readonly problems: readonly string[];
  readonly line: string;
}

const SWEEP_SETTING = 'discovery.lastSweep';

/** What to look for: each current course with its terms, nearest week first. */
export function sweepPlan(app: AtlasApp): SweepCourse[] {
  const courses = app.store.db.all<Record<string, unknown>>(
    `SELECT id, code, title FROM course
      WHERE deleted_at IS NULL AND archived = 0
   ORDER BY created_at DESC LIMIT ?`,
    [MAX_COURSES],
  );
  return courses.map((course) =>
    sweepCourse({
      courseId: String(course.id),
      code: course.code === null || course.code === undefined ? null : String(course.code),
      title: String(course.title ?? ''),
      topics: weeksAroundNow(app, String(course.id)),
    }),
  );
}

/**
 * Look once, everywhere, for everything currently being studied.
 *
 * Runs to completion even when a provider is down: failures are counted and reported, not thrown.
 */
export async function refreshFinds(app: AtlasApp): Promise<Result<DiscoverySweep, AtlasError>> {
  const plan = sweepPlan(app);
  const result = await sweep(plan, { get: deskGet, pause }, {
    now: app.now,
    // The hour: each sweep starts its searches from the next course along.
    rotate: Math.floor(Date.parse(app.now) / 3_600_000),
  });

  let added = 0;
  for (const find of result.finds) {
    if (store(app, find, find.courseId, find.relevance, find.matched)) added++;
  }

  const problems: string[] = [];
  if (result.ceiling) problems.push('the request ceiling for one sweep was reached — the rest will be picked up next hour');
  if (plan.length === 0) problems.push('no courses to look for material about');

  const report: DiscoverySweep = {
    fetched: result.fetched,
    found: result.found,
    added,
    courses: plan.map((c) => c.title),
    problems,
    line:
      added === 0
        ? `Looked in ${result.fetched} place${result.fetched === 1 ? '' : 's'}, nothing new.`
        : `${added} new thing${added === 1 ? '' : 's'} worth a look.`,
  };

  writeSetting(app, SWEEP_SETTING, { at: app.now, ...report });
  return ok(report);
}

// --- the phone, looking on its own ---------------------------------------------------------

/** What the phone needs to sweep away from home, and to tell what the desk already has. */
export interface PhoneSweepPlan {
  readonly courses: readonly SweepCourse[];
  /** `provider|externalId` and the address of every find on file, hidden ones included. */
  readonly known: readonly string[];
  readonly at: string;
}

/** Enough to recognise a term's finds; far more than a term produces. */
const MAX_KNOWN = 4000;

export function phoneSweepPlan(app: AtlasApp): PhoneSweepPlan {
  const rows = app.store.db.all<{ provider: unknown; external_id: unknown; url: unknown }>(
    `SELECT provider, external_id, url FROM discovery_find
      WHERE deleted_at IS NULL ORDER BY found_at DESC LIMIT ?`,
    [MAX_KNOWN],
  );
  const known = rows.flatMap((r) => [`${String(r.provider)}|${String(r.external_id)}`, String(r.url)]);
  return { courses: sweepPlan(app), known, at: app.now };
}

const importedFind = z.object({
  provider: z.enum(PROVIDERS as [ProviderId, ...ProviderId[]]),
  externalId: z.string().min(1).max(320),
  url: z.string().min(8).max(500),
  title: z.string().min(1).max(300),
  author: z.string().max(120).nullable(),
  summary: z.string().max(1200).nullable(),
  published: z.string().max(60).nullable(),
  decision: z.enum(['saved', 'hidden']).optional(),
});

export const findsImport = z.object({
  finds: z.array(importedFind).max(150).default([]),
  /** Keep / Not this, decided on the phone while the desk was out of reach, for finds it already had. */
  decisions: z
    .array(z.object({ id: z.string().regex(/^[0-9a-fA-F-]{36}$/), decision: z.enum(['saved', 'hidden']) }))
    .max(300)
    .default([]),
});

export interface FindsImported {
  readonly added: number;
  readonly kept: number;
  readonly hidden: number;
  readonly refused: number;
}

/**
 * What the phone found away from home, and what the student decided there.
 *
 * Nothing the phone says about a find is taken on trust except that it exists: the kind comes from
 * the provider, the link must fit the provider, the text is cleaned again, and whether it belongs
 * to a course — and how well it matched — is worked out here from the desk's own syllabus. A find
 * the desk would not have kept from its own sweep is refused, so a phone (or whoever holds it)
 * cannot fill Discover with anything the sweep would not have proposed.
 */
export function importFinds(app: AtlasApp, input: unknown): Result<FindsImported, AtlasError> {
  const parsed = findsImport.safeParse(input);
  if (!parsed.success) return err(atlasError('validation_failed', 'that is not a batch of finds', { cause: parsed.error }));

  const plan = sweepPlan(app);
  let added = 0;
  let kept = 0;
  let hidden = 0;
  let refused = 0;

  const decide = (id: string, decision: 'saved' | 'hidden'): void => {
    const done = decision === 'saved' ? saveFind(app, { id }) : hideFind(app, { id });
    if (!done.ok) return;
    if (decision === 'saved') kept++;
    else hidden++;
  };

  for (const incoming of parsed.data.finds) {
    const url = safeLink(incoming.url);
    const title = cleanText(incoming.title, 300);
    if (url === null || title === null) {
      refused++;
      continue;
    }
    const raw: RawFind = {
      kind: PROVIDER_KIND[incoming.provider],
      provider: incoming.provider,
      externalId: incoming.externalId,
      url,
      title,
      author: cleanText(incoming.author, 120),
      summary: cleanText(incoming.summary, 1000),
      published: cleanText(incoming.published, 60),
    };
    const verdict = admit(raw, plan, app.now);
    if (verdict === null) {
      refused++;
      continue;
    }
    if (store(app, raw, verdict.courseId, verdict.relevance, verdict.matched)) added++;

    if (incoming.decision) {
      const row =
        app.store.repo('discovery_find').findOne({ provider: raw.provider, external_id: raw.externalId }) ??
        app.store.repo('discovery_find').findOne({ url: raw.url });
      if (row) decide(String(row.id), incoming.decision);
    }
  }

  for (const { id, decision } of parsed.data.decisions) decide(id, decision);

  return ok({ added, kept, hidden, refused });
}


/**
 * This course's weekly topics, nearest week first.
 *
 * The order is the whole point, and the first live run is what made that obvious. A fourteen-week
 * analysis course starts with the real line and reaches continuity weeks later; a
 * sweep that always queries from the top of the syllabus spends every hour of the term looking for
 * material on week one. Since only the first few terms are actually sent to a provider, "nearest
 * week first" is what makes the feed be about now.
 *
 * Outward from the current week rather than forward from it, because the weeks just gone are the
 * ones a student is still catching up on, and by the same argument they beat week fourteen.
 *
 * With no active term — or a term with no week-1 anchor — the syllabus order is returned unchanged,
 * which is the old behaviour and the right fallback: an unknown week is not week one.
 */
function weeksAroundNow(app: AtlasApp, courseId: string): string[] {
  const rows = app.store.db.all<{ title: unknown; week_no: unknown }>(
    `SELECT title, week_no FROM syllabus_topic
      WHERE course_id = ? AND deleted_at IS NULL
   ORDER BY week_no, ord`,
    [courseId],
  );

  const inOrder = (): string[] => rows.map((row) => String(row.title ?? ''));

  const term = app.store.repo('academic_term').findOne({ is_active: 1 });
  const anchor = term?.week1_starts_on;
  if (anchor === null || anchor === undefined) return inOrder();

  const from = Date.parse(`${String(anchor)}T00:00:00Z`);
  const today = Date.parse(`${app.clock.today()}T00:00:00Z`);
  if (!Number.isFinite(from) || !Number.isFinite(today)) return inOrder();

  const week = Math.max(1, Math.floor((today - from) / (7 * 86_400_000)) + 1);

  return rows
    .map((row) => ({ title: String(row.title ?? ''), week: num(row.week_no) }))
    .sort((a, b) => Math.abs(a.week - week) - Math.abs(b.week - week))
    .map((row) => row.title);
}

/**
 * Write one find, or leave the existing row alone.
 *
 * Deliberately not an upsert of everything: a row the student has saved or hidden must not be
 * reset to `new` by the next sweep, and a title that a provider has since edited is not worth
 * losing that decision over. Only the relevance is topped up, and only upward, so a find that
 * matches better once a later week's topics are on the syllabus rises rather than sticking.
 */
function store(
  app: AtlasApp,
  raw: RawFind,
  courseId: string | null,
  relevance: number,
  matched: readonly string[],
): boolean {
  const ctx = systemContext(app.now);
  const repo = app.store.repo('discovery_find');
  /*
   * Three ways of being the same thing, in order of how sure each one is.
   *
   * The publisher's id is the real key and is what survives a re-titling. The other two exist
   * because the first live sweep produced the same lecture twice: OCW had reindexed one PDF under
   * a new address *and* a new id, so by every stable identifier they were two things, and on
   * screen they were one card printed twice.
   *
   * The title check is limited to titles long enough to be distinctive, because "Problem Set 1"
   * belongs to a hundred different courses and collapsing those would lose real finds — where
   * "Lecture 19: The Central Limit Theorem (CLT)" appearing twice under one publisher is a
   * duplicate every time.
   */
  const existing =
    repo.findOne({ provider: raw.provider, external_id: raw.externalId }) ??
    repo.findOne({ url: raw.url }) ??
    (raw.title.length >= DISTINCTIVE_TITLE_CHARS
      ? repo.findOne({ provider: raw.provider, title: raw.title })
      : undefined);

  if (existing) {
    if (num(existing.relevance) < relevance) {
      repo.update(ctx, String(existing.id), {
        relevance,
        matched_json: JSON.stringify(matched),
      } as never);
    }
    return false;
  }

  const made = repo.insert(ctx, {
    kind: raw.kind,
    provider: raw.provider,
    external_id: raw.externalId,
    url: raw.url,
    title: raw.title,
    author: raw.author,
    summary: raw.summary,
    published_at: raw.published,
    course_id: courseId,
    matched_json: JSON.stringify(matched),
    relevance,
    state: 'new',
    found_at: app.now,
  } as never);

  return !isErr(made);
}

// --- reading the feed back -------------------------------------------------------------

export interface FindView {
  readonly id: string;
  readonly kind: FindKind;
  readonly provider: ProviderId;
  readonly title: string;
  readonly url: string;
  readonly author: string | null;
  readonly summary: string | null;
  readonly publishedAt: string | null;
  readonly courseId: string | null;
  readonly courseTitle: string | null;
  /** The phrases out of the student's own syllabus that put this on screen (§63). */
  readonly matched: readonly string[];
  readonly relevance: number;
  readonly state: 'new' | 'saved' | 'hidden';
  readonly foundAt: string;
}

export interface Feed {
  readonly kind: FindKind;
  readonly finds: readonly FindView[];
  /** When the sweep last ran, and what it did. Null before it has ever run. */
  readonly lastSweep: { at: string; fetched: number; added: number; line: string } | null;
  readonly note: string;
  /**
   * Courses being matched on their name alone, because they have no weekly topics.
   *
   * The difference this makes is not small. With a syllabus, a sweep asks for "Heine-Borel
   * Theorem" and gets the lecture that proves it; without one, all it has is the course's own name
   * — so a course called Analiz pulls back anything with the word *analysis* in it, including data
   * analysis and transport phenomena. That is worth saying out loud on the screen rather than
   * letting the student conclude the feature is bad at its job (§60).
   */
  readonly coarse: readonly string[];
}

export const feedQuery = z.object({
  kind: z.enum(['reading', 'video', 'course', 'event']),
  courseId: z.string().max(64).optional(),
  includeHidden: z.boolean().default(false),
});

const NOTE: Readonly<Record<FindKind, string>> = {
  reading:
    'Lecture notes and free textbooks, matched against the topics on your own syllabus. Nothing here ' +
    'is attached to a course until you say so.',
  video:
    'What is new from channels that make your subjects interesting. Lectures for your courses are ' +
    'in Lessons. ATLAS does not search YouTube — it reads a fixed list of channels.',
  course: 'Whole courses, free, for when a subject needs starting again rather than topping up.',
  event: 'What your university is announcing. Read from its own news feed, nothing else.',
};

export function listFinds(app: AtlasApp, input: unknown): Result<Feed, AtlasError> {
  const parsed = feedQuery.safeParse(input);
  if (!parsed.success) {
    return err(atlasError('validation_failed', 'that is not a kind of find', { cause: parsed.error }));
  }
  const { kind, courseId, includeHidden } = parsed.data;

  const where: string[] = ['f.deleted_at IS NULL', 'f.kind = ?'];
  const args: (string | number | null)[] = [kind];
  if (kind === 'video') {
    // The video feed is Edutainment: the edutainment channels' own videos. Lectures — MIT's, and
    // the teaching channels' — are Lessons, placed week by week (lessons.ts).
    where.push(`f.provider = 'youtube' AND f.author IN (${CHANNELS.map(() => '?').join(', ')})`);
    args.push(...CHANNELS.map((c) => c.name));
  }
  if (!includeHidden) where.push("f.state <> 'hidden'");
  if (courseId !== undefined) {
    where.push('f.course_id = ?');
    args.push(courseId);
  }

  const rows = app.store.db.all<Record<string, unknown>>(
    `SELECT f.*, c.title AS course_title
       FROM discovery_find f
  LEFT JOIN course c ON c.id = f.course_id AND c.deleted_at IS NULL
      WHERE ${where.join(' AND ')}
   ORDER BY f.relevance DESC, f.found_at DESC
      LIMIT 60`,
    args,
  );

  const sweep = readSetting<{ at: string; fetched: number; added: number; line: string }>(app, SWEEP_SETTING);

  const coarse = app.store.db
    .all<{ title: unknown }>(
      `SELECT c.title FROM course c
        WHERE c.deleted_at IS NULL AND c.archived = 0
          AND NOT EXISTS (
                SELECT 1 FROM syllabus_topic t
                 WHERE t.course_id = c.id AND t.deleted_at IS NULL)
     ORDER BY c.created_at DESC LIMIT 6`,
    )
    .map((row) => String(row.title ?? ''));

  return ok({
    kind,
    finds: rows.map(toView),
    lastSweep: sweep,
    note: NOTE[kind],
    coarse,
  });
}

function toView(row: Record<string, unknown>): FindView {
  const text = (key: string): string | null =>
    row[key] === null || row[key] === undefined ? null : String(row[key]);

  return {
    id: String(row.id),
    kind: String(row.kind) as FindKind,
    provider: String(row.provider) as ProviderId,
    title: String(row.title),
    url: String(row.url),
    author: text('author'),
    summary: text('summary'),
    publishedAt: text('published_at'),
    courseId: text('course_id'),
    courseTitle: text('course_title'),
    matched: parseJson<string[]>(text('matched_json') ?? '[]', []),
    relevance: num(row.relevance),
    state: String(row.state) as 'new' | 'saved' | 'hidden',
    foundAt: String(row.found_at),
  };
}

// --- the student's decision --------------------------------------------------------------

export const decideInput = z.object({
  id: z.string().min(1).max(64),
  courseId: z.string().max(64).optional(),
});

/**
 * Keep it: write the source, attach it to the course, and record that a person decided to.
 *
 * This is the §16 gate. Everything up to here was a proposal with a provenance note; this is the
 * moment a found link becomes something the rest of ATLAS may cite, so it writes a real `source`
 * with a real approval rather than quietly inserting a `course_resource` out of nowhere.
 */
export function saveFind(app: AtlasApp, input: unknown): Result<FindView, AtlasError> {
  const parsed = decideInput.safeParse(input);
  if (!parsed.success) {
    return err(atlasError('validation_failed', 'that is not a find', { cause: parsed.error }));
  }

  const ctx = studentContext(app.now);
  const repo = app.store.repo('discovery_find');
  const row = repo.findById(parsed.data.id);
  if (!row || row.deleted_at !== null) return err(atlasError('not_found', 'that find is no longer on file'));

  const courseId = parsed.data.courseId ?? (row.course_id === null ? null : String(row.course_id));
  if (courseId !== null && !app.store.repo('course').findById(courseId)) {
    return err(atlasError('not_found', 'that course no longer exists'));
  }

  const url = String(row.url);
  let host: string;
  try {
    host = new URL(url).hostname;
  } catch {
    return err(atlasError('corrupt_data', 'that find has no usable address'));
  }

  return app.store.transaction(() => {
    const existingSource = app.store.repo('source').findOne({ uri: url });
    let sourceId: string;
    if (existingSource) {
      sourceId = String(existingSource.id);
    } else {
      const made = app.store.repo('source').insert(ctx, {
        kind: 'url',
        uri: url,
        domain: host,
        title: String(row.title).slice(0, 200),
        retrieved_at: String(row.found_at),
        /*
         * Middling, and deliberately below the university's own catalogue at 0.95. These are good
         * publishers, but "MIT teaches it this way" is not the same claim as "this is what your
         * course covers", and a disagreement between the two should not be settled in favour of
         * the one the student did not enrol in.
         */
        trust_score: 0.6,
        is_official: 0,
        notes: 'Found by ATLAS and kept by the student.',
      } as never);
      if (isErr(made)) return made;
      sourceId = String(made.value.id);
    }

    if (!app.store.repo('source_approval').findOne({ source_id: sourceId })) {
      app.store.repo('source_approval').insert(ctx, {
        source_id: sourceId,
        state: 'approved',
        decided_by: 'student',
        decided_at: app.now,
        reason: 'kept from Discover',
      } as never);
    }

    if (courseId !== null) {
      const already = app.store.repo('course_resource').findOne({ course_id: courseId, url });
      if (!already) {
        const kind = String(row.kind);
        const made = app.store.repo('course_resource').insert(ctx, {
          course_id: courseId,
          kind: kind === 'event' ? 'link' : kind,
          title: String(row.title).slice(0, 300),
          author: row.author,
          url,
          is_required: 0,
          source_id: sourceId,
        } as never);
        if (isErr(made)) return made;
      }
    }

    const updated = repo.update(ctx, String(row.id), {
      state: 'saved',
      course_id: courseId,
      seen_at: app.now,
    } as never);
    if (isErr(updated)) return updated;

    const back = app.store.db.get<Record<string, unknown>>(
      `SELECT f.*, c.title AS course_title
         FROM discovery_find f
    LEFT JOIN course c ON c.id = f.course_id AND c.deleted_at IS NULL
        WHERE f.id = ?`,
      [String(row.id)],
    );
    return back ? ok(toView(back)) : err(atlasError('not_found', 'that find vanished while being saved'));
  });
}

/**
 * Not this one.
 *
 * Kept rather than deleted, because "no" is information: without it the next sweep finds the same
 * thing an hour later and proposes it again, which is how a feed becomes something people stop
 * opening.
 */
export function hideFind(app: AtlasApp, input: unknown): Result<{ id: string }, AtlasError> {
  const parsed = decideInput.safeParse(input);
  if (!parsed.success) {
    return err(atlasError('validation_failed', 'that is not a find', { cause: parsed.error }));
  }

  const repo = app.store.repo('discovery_find');
  const row = repo.findById(parsed.data.id);
  if (!row || row.deleted_at !== null) return err(atlasError('not_found', 'that find is no longer on file'));

  const updated = repo.update(studentContext(app.now), String(row.id), {
    state: 'hidden',
    seen_at: app.now,
  } as never);
  if (isErr(updated)) return updated;

  return ok({ id: String(row.id) });
}

// --- settings -----------------------------------------------------------------------------

function readSetting<T>(app: AtlasApp, key: string): T | null {
  const row = app.store.db.get<{ value_json: string }>('SELECT value_json FROM setting WHERE key = ?', [key]);
  return parseJson<T | null>(row?.value_json, null);
}

function writeSetting(app: AtlasApp, key: string, value: unknown): void {
  app.store.db.run(
    `INSERT INTO setting (key, value_json, updated_at) VALUES (?, ?, ?)
       ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`,
    [key, JSON.stringify(value), app.now],
  );
}
