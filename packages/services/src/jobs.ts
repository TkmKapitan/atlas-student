/**
 * The jobs the system runs on its own behalf.
 *
 * Every one of these is declared here rather than anywhere near the code it serves, so that the
 * complete list of things ATLAS does without being asked is one file a person can read. That is
 * a deliberate constraint: background work that is scattered across the codebase is background
 * work nobody can audit, and this system's entire claim is that its behaviour can be checked.
 *
 * A handler returns a line for the log and throws to fail. It must be safe to run late, twice,
 * or after a fortnight of not running at all — the scheduler guarantees it will not be started
 * concurrently, and guarantees nothing else.
 */

import { z } from 'zod';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { err, isErr, atlasError, type Result, type AtlasError } from '@atlas/contracts';
import { readZipFile, isZip } from '@atlas/ingestion';
import type { AtlasApp } from './app.ts';
import { notePresence } from './presence.ts';
import { defineTask } from './scheduler.ts';
import { importStops } from './commute.ts';
import { readCapped, safeFetch } from './safe-fetch.ts';

/** A city's whole timetable is tens of megabytes; ten times that is not a timetable. */
const GTFS_MAX_BYTES = 300 * 1024 * 1024;
import { evaluateAchievements } from './achievements.ts';
import { buildMission } from './mission.ts';
import { syncAlarms } from './travel.ts';
import { raiseNotice, sweepNotices, clearNotice } from './notifications.ts';
import { importTimetable, type TimetableImport } from './timetable.ts';
import { refreshFinds } from './finds.ts';
import { syncLessons } from './lessons.ts';
import { weeklyReviewIfDue } from './coach.ts';
import { markWaitingRecalls } from './recall.ts';
import { harvestPending } from './card-harvest.ts';
import { makeStatements } from './bites.ts';
import { makeGaps } from './games.ts';
import { writePendingLessons } from './paths.ts';
import { keepLocalModelsUp } from './local-models.ts';
import { refreshPuzzles } from './puzzle-feed.ts';
import { measureModelsTonight } from './benchmark.ts';
import { readScansInBackground } from './document-reading.ts';
import { processCaptures, retryCapture } from './captures.ts';
import { courseByLecturer } from './instructors.ts';
import { documentText } from './intake.ts';
import { gatherIntel, tidyAssessments } from './intel.ts';
import { harvestBookExercises } from './book-practice.ts';
import { parseJson } from './util.ts';
import { offsiteIfDue } from './offsite-backup.ts';
import { checkForUpdate } from './updates.ts';

/**
 * Where the operator publishes its feeds.
 *
 * The portal is a CKAN instance, so the dataset is discoverable through its API rather than by
 * scraping a page — which means a redesigned website does not silently stop the refresh.
 */
const PORTAL_SEARCH =
  'https://acikveri.bizizmir.com/api/3/action/package_search?q=gtfs&rows=10';

/** How long to wait on the portal before deciding it is not answering today. */
const PORTAL_TIMEOUT_MS = 60_000;

const packageSearch = z.object({
  result: z.object({
    results: z
      .array(
        z.object({
          name: z.string(),
          title: z.string().optional(),
          metadata_modified: z.string().optional(),
          resources: z
            .array(
              z.object({
                name: z.string().optional(),
                format: z.string().optional(),
                url: z.string().url(),
                last_modified: z.string().nullish(),
                created: z.string().nullish(),
              }),
            )
            .default([]),
        }),
      )
      .default([]),
  }),
});

export interface FeedStatus {
  readonly checkedAt: string | null;
  readonly publishedAt: string | null;
  readonly url: string | null;
  /** What the feed itself says it covers. Null until a feed has been parsed. */
  readonly validUntil: string | null;
  readonly stale: boolean;
  readonly note: string;
}

const FEED_SETTING = 'transit.feed';

/**
 * Ask the portal whether a newer feed has been published.
 *
 * Deliberately does *not* download and import here. Checking is cheap, safe to do daily and
 * cannot corrupt anything; importing two million timetable rows is none of those, and the
 * decision to spend that belongs to the student — the whole point of §16 is that discovered
 * facts are not authoritative until somebody approves them.
 *
 * So the job records what is available and marks the local feed stale. Importing is a separate,
 * explicit action.
 */
export async function checkTransitFeed(app: AtlasApp): Promise<string> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), PORTAL_TIMEOUT_MS);

  let body: unknown;
  try {
    const response = await fetch(PORTAL_SEARCH, {
      signal: controller.signal,
      // A redirect is an address nobody chose; a listing is small.
      redirect: 'error',
      headers: { accept: 'application/json' },
    });
    if (!response.ok) throw new Error(`portal answered ${response.status}`);
    const bytes = await readCapped(response, 4 * 1024 * 1024);
    if (bytes === null) throw new Error('the portal answered with far more than a dataset listing');
    body = JSON.parse(new TextDecoder('utf-8').decode(bytes));
  } finally {
    clearTimeout(timer);
  }

  const parsed = packageSearch.safeParse(body);
  if (!parsed.success) throw new Error('the portal answered with something that is not a dataset listing');

  const dataset = parsed.data.result.results[0];
  if (!dataset) throw new Error('the portal listed no GTFS dataset');

  // The bus feed specifically: the same dataset also carries metro, tram, ferry and commuter
  // rail, and picking the first resource would quietly subscribe a bus commuter to ferry times.
  const bus =
    dataset.resources.find((r) => /bus|otob/i.test(`${r.name ?? ''} ${r.url}`)) ?? dataset.resources[0];
  if (!bus) throw new Error('the dataset listed no downloadable feed');

  const publishedAt = bus.last_modified ?? dataset.metadata_modified ?? null;
  const previous = readFeedStatus(app);
  const isNew = publishedAt !== null && publishedAt !== previous.publishedAt;

  // Said here, where the staleness is discovered, and keyed on the published date so it is
  // stated once per feed rather than once per morning. Importing is the student's decision
  // (§16) and a decision nobody is told about is one that never gets made.
  if (isNew) {
    raiseNotice(app, {
      kind: 'timetable_stale',
      title: 'A newer bus timetable has been published',
      body: 'The departures being used are from the previous feed. Importing replaces them entirely.',
      severity: 'warning',
      channel: 'in_app',
      dedupeKey: `timetable:${publishedAt}`,
      action: { view: 'import', id: null },
    });
  }

  writeFeedStatus(app, {
    checkedAt: app.now,
    publishedAt,
    url: bus.url,
    validUntil: previous.validUntil,
    stale: isNew || previous.stale,
    note: isNew
      ? `A newer feed was published ${publishedAt}. It is not imported yet — that is a decision, not a download.`
      : 'The published feed is the one already known about.',
  });

  return isNew
    ? `New feed available (${publishedAt}). Marked for import.`
    : `No change; the portal still offers ${publishedAt ?? 'an undated feed'}.`;
}

export function readFeedStatus(app: AtlasApp): FeedStatus {
  // `setting` is keyed on `key` itself and has no id or audit columns, so it is read and
  // written directly rather than through the repository.
  const row = app.store.db.get<{ value_json: string }>(
    'SELECT value_json FROM setting WHERE key = ?',
    [FEED_SETTING],
  );
  return parseJson<FeedStatus>(row?.value_json, {
    checkedAt: null,
    publishedAt: null,
    url: null,
    validUntil: null,
    stale: false,
    note: 'The timetable has never been checked.',
  });
}

/**
 * The four GTFS files `readFilteredFeed` needs, by their standard names.
 *
 * A real operator's zip sometimes nests these inside a folder rather than at the archive root;
 * both are checked because rejecting the folder form for a portal that happens to publish it that
 * way is not a distinction the student asked to care about.
 */
const GTFS_FILES = {
  stopTimes: 'stop_times.txt',
  trips: 'trips.txt',
  routes: 'routes.txt',
  calendar: 'calendar.txt',
} as const;

/**
 * Download the feed the last check found, and actually import it.
 *
 * Split from `checkTransitFeed` on purpose (see its own comment): checking is free and safe to
 * run on a timer, downloading and replacing two million departure rows is neither, and §16 makes
 * that the student's decision. This is what "Open import" on the notice it raises is for.
 *
 * The files are extracted to a real temporary directory rather than passed as bytes, because
 * `readFilteredFeed` streams the stop-times file rather than holding an 80+ MB CSV in memory, and
 * streaming needs a path.
 */
/**
 * The city's whole timetable unpacks to a stop_times.txt of about two million rows — far past the
 * ceiling a student's own archive is held to, and the reason the first real import failed. This
 * ceiling applies to that one known download only.
 */
const GTFS_MAX_ENTRY_BYTES = 512 * 1024 * 1024;

/** The portal's download, fetched like a pasted link: never inside this network, size capped. */
export async function downloadFeed(url: string): Promise<Uint8Array> {
  return (await safeFetch(url, { maxBytes: GTFS_MAX_BYTES, timeoutMs: 120_000, deadlineMs: 15 * 60_000 })).bytes;
}

export async function syncTransitFeed(
  app: AtlasApp,
  download: (url: string) => Promise<Uint8Array> = downloadFeed,
): Promise<Result<TimetableImport, AtlasError>> {
  const status = readFeedStatus(app);
  if (status.url === null) {
    return err(
      atlasError(
        'not_found',
        'no feed has been found to import yet — check for a new timetable first',
      ),
    );
  }

  let archive: Uint8Array;
  try {
    // The address comes from the portal's search results, so it is somebody else's choice.
    archive = await download(status.url);
  } catch (e) {
    return err(
      atlasError('provider_unavailable', `could not download the feed: ${(e as Error).message}`, {
        retryable: true,
      }),
    );
  }

  if (!isZip(archive)) {
    return err(atlasError('schema_violation', 'the feed the portal offered is not a zip archive'));
  }

  const dir = await mkdtemp(join(tmpdir(), 'atlas-gtfs-'));
  try {
    const paths: Record<keyof typeof GTFS_FILES, string> = {} as never;
    for (const [key, name] of Object.entries(GTFS_FILES)) {
      let bytes: Uint8Array | null;
      try {
        bytes = readZipFile(archive, name, GTFS_MAX_ENTRY_BYTES) ?? readZipFile(archive, `gtfs/${name}`, GTFS_MAX_ENTRY_BYTES);
      } catch (e) {
        return err(atlasError('schema_violation', `the feed's ${name} could not be read: ${(e as Error).message}`));
      }
      if (bytes === null) {
        return err(atlasError('schema_violation', `the feed has no ${name}`));
      }
      const path = join(dir, name);
      await writeFile(path, bytes);
      paths[key as keyof typeof GTFS_FILES] = path;
    }

    const imported = await importTimetable(app, paths);
    if (isErr(imported)) return imported;

    writeFeedStatus(app, {
      checkedAt: app.now,
      publishedAt: status.publishedAt,
      url: status.url,
      validUntil: imported.value.validUntil,
      stale: false,
      note: `Imported ${imported.value.departures} departures, valid through ${imported.value.validUntil ?? 'an unstated date'}.`,
    });

    if (status.publishedAt !== null) clearNotice(app, `timetable:${status.publishedAt}`);

    return imported;
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

function writeFeedStatus(app: AtlasApp, status: FeedStatus): void {
  app.store.db.run(
    `INSERT INTO setting (key, value_json, scope, updated_at) VALUES (?, ?, 'app', ?)
       ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`,
    [FEED_SETTING, JSON.stringify(status), app.now],
  );
}

/**
 * Register everything the system does on its own.
 *
 * Called once at startup.
 *
 * The three nightly jobs all run at midnight and are **chained**, because their order matters:
 * the day is planned against a fresh timetable, and the wake-up time is worked out from the
 * finished plan. Staggering them by five minutes each would be a guess about how long a download
 * takes, and wrong the first time the network is slow.
 */
export function defineStandardJobs(): void {
  defineTask({
    key: 'device.presence',
    label: 'Tell the other machines this one is running',
    description:
      'Notes this machine in the synced list of running machines, so that the jobs everyone shares run on ' +
      'one of them at a time.',
    schedule: { kind: 'interval', everyMinutes: 30 },
    handler: (app) => notePresence(app),
  });

  defineTask({
    key: 'transit.feed.check',
    shared: true,
    label: 'Check for a new bus timetable',
    description:
      'Asks the İzmir open-data portal each morning whether a newer GTFS feed has been published. ' +
      'It records what it finds and does not import anything on its own.',
    schedule: { kind: 'daily', atMinute: 0 },
    handler: (app) => checkTransitFeed(app),
  });

  defineTask({
    key: 'mission.build',
    shared: true,
    label: 'Plan the day',
    description:
      "Builds the day's mission before the student opens the app, so the first screen is a plan " +
      'rather than a spinner.',
    schedule: { kind: 'daily', atMinute: 0 },
    dependsOn: 'transit.feed.check',
    handler: (app) => {
      const built = buildMission(app, false);
      if (!built.ok) throw new Error(built.error.message);
      return `${built.value.tasks.length} outcomes planned for ${built.value.date}.`;
    },
  });

  defineTask({
    key: 'travel.alarms',
    shared: true,
    label: 'Work out when to get up',
    description:
      "Recomputes the day's departure and wake-up time from the timetable and the student's own " +
      'commute history. Delivery is the phone’s job; this only decides the time.',
    schedule: { kind: 'daily', atMinute: 0 },
    dependsOn: 'mission.build',
    handler: (app) => {
      const synced = syncAlarms(app);
      if (!synced.ok) throw new Error(synced.error.message);
      const first = synced.value[0];
      return first ? `Wake at ${first.wakeAt} for ${first.title}.` : 'Nowhere to be today.';
    },
  });

  defineTask({
    key: 'notifications.sweep',
    shared: true,
    label: 'Decide whether there is anything to say',
    description:
      'Looks at the conditions worth mentioning unprompted — reviews falling due, an exam close ' +
      'enough to act on, a reminder about to come round — states each one at most once, and ' +
      'delivers what may be delivered. Quiet hours, focus sessions and expiry are all applied here.',
    // A quarter of an hour: fine enough that a reminder set for a specific minute is not
    // materially late, coarse enough that this is not a busy loop on a laptop's battery.
    schedule: { kind: 'interval', everyMinutes: 15 },
    handler: (app) => sweepNotices(app).line,
  });

  defineTask({
    key: 'discovery.sweep',
    shared: true,
    label: 'Look for material on what you are studying',
    description:
      "Asks MIT's open course library, a free-textbook library, a fixed list of teaching channels " +
      "and the university's own news feed whether anything new covers a topic on your syllabus. " +
      'It proposes; nothing is attached to a course until you keep it.',
    /*
     * Hourly, which is what was asked for and is also about right for what is on the other end:
     * a university publishes a lecture note or an announcement a few times a week, so anything
     * finer would be asking the same four servers the same question to be told "no" again. The
     * first run happens on the hour after startup rather than at startup, which keeps a restart
     * from being a reason to make twenty outbound requests.
     */
    schedule: { kind: 'interval', everyMinutes: 60 },
    handler: async (app) => {
      const swept = await refreshFinds(app);
      if (!swept.ok) throw new Error(swept.error.message);
      return `${swept.value.line} ${swept.value.fetched} requests.`;
    },
  });

  defineTask({
    key: 'lessons.sync',
    shared: true,
    label: 'Read your teachers’ channels',
    description:
      'Reads the YouTube channels of your favourite teachers and the ones ATLAS suggests: their latest ' +
      'uploads, and — with your YouTube key — the playlists for your courses, so each video can be ' +
      'placed on the week it teaches. YouTube is asked for a channel’s playlists, never for a topic.',
    // Every six hours; each channel is read only when stale (the feed daily, the catalogue weekly).
    schedule: { kind: 'interval', everyMinutes: 360 },
    handler: async (app) => {
      const synced = await syncLessons(app);
      if (!synced.ok) throw new Error(synced.error.message);
      return synced.value.line;
    },
  });

  defineTask({
    key: 'coach.weekly',
    shared: true,
    label: 'Write the week’s review',
    description:
      'On Sunday evening the coach looks at how the week went — missions, practice, lessons, the gaps ' +
      'and the exams coming — and writes what matters most next week. It runs on a model on this ' +
      'computer only; without one, the review is written by rule from the same facts.',
    // Checked every three hours; it writes once, on Sunday after six in the evening.
    schedule: { kind: 'interval', everyMinutes: 180 },
    handler: (app) => weeklyReviewIfDue(app),
  });

  defineTask({
    key: 'cards.harvest',
    shared: true,
    label: 'Make cards from the week’s material',
    description:
      'Reads, topic by topic, the pages of the lecturer’s notes each week covers, the class photos and your notes, ' +
      'and writes flashcards from them — definitions, theorems with their conditions, formulas, methods. The current ' +
      'week first, then back through the term; a topic is read again only when something was added to it.',
    schedule: { kind: 'interval', everyMinutes: 120 },
    handler: (app) => harvestPending(app, { budgetMs: 25 * 60_000 }),
  });

  defineTask({
    key: 'app.updates',
    shared: false,
    label: 'See whether a newer ATLAS is out',
    description:
      'Once a week the installed app asks GitHub for the latest release of ATLAS (one request, nothing about you in it) ' +
      'and says so in the inbox when it is newer. Nothing is downloaded by itself. It can be turned off on the Data page.',
    schedule: { kind: 'interval', everyMinutes: 720 },
    handler: (app) => checkForUpdate(app),
  });

  defineTask({
    key: 'backup.offsite',
    shared: false,
    label: 'Copy the backup outside this computer',
    description:
      'Once a week, an encrypted bundle of everything goes to the folder chosen on the Data page (OneDrive, Google ' +
      'Drive, a USB stick); the newest three are kept. With no folder chosen, or no copy for a month, the inbox says so.',
    schedule: { kind: 'interval', everyMinutes: 360 },
    handler: async (app) => offsiteIfDue(app),
  });

  defineTask({
    key: 'store.encrypt-files',
    shared: false,
    label: 'Encrypt files stored before encryption',
    description:
      'PDFs, photos and clips saved before the data folder was encrypted are encrypted in place, a few at a ' +
      'time, so no file in the folder is left readable without its key. Nothing to do once all are done.',
    schedule: { kind: 'interval', everyMinutes: 30 },
    handler: async (app) => {
      const r = app.store.blobs.encryptLegacy(20_000);
      return r.encrypted === 0 && r.done ? 'every file is encrypted' : `${r.encrypted} file(s) encrypted${r.done ? '; all done' : '; more next run'}`;
    },
  });

  defineTask({
    key: 'paths.lessons',
    shared: true,
    label: 'Write interactive lessons for the topics reached',
    description:
      'For every topic the class has reached that has no lesson yet (this week first), writes a short lesson that ' +
      'asks before it tells, from the pages the lecturer gave for it. A few topics per run.',
    schedule: { kind: 'interval', everyMinutes: 180 },
    handler: (app) => writePendingLessons(app, { budgetMs: 15 * 60_000 }),
  });

  defineTask({
    key: 'bites.statements',
    shared: true,
    label: 'Write true-or-false bites from the cards',
    description:
      'For cards that have none yet, writes two one-line statements — the card’s fact, and the fact bent the way it ' +
      'is usually got wrong, with why — for the quick true-or-false bites. A few cards at a time.',
    schedule: { kind: 'interval', everyMinutes: 120 },
    handler: (app) => makeStatements(app, { budgetMs: 15 * 60_000 }),
  });

  defineTask({
    key: 'games.gaps',
    shared: true,
    label: 'Write in-context sentences for the games',
    description:
      'For cards that have none yet, writes a real sentence of the subject with the card’s key term left out, the ' +
      'term and three it is easily confused with — the “In context” game. A few cards at a time.',
    schedule: { kind: 'interval', everyMinutes: 120 },
    handler: (app) => makeGaps(app, { budgetMs: 15 * 60_000 }),
  });

  defineTask({
    key: 'recall.mark',
    shared: true,
    label: 'Read the pages written from memory',
    description:
      'A page written from memory on the phone, or while no model was awake, is read here against the ' +
      'pages it is about: which ideas are there, which are missing, what was stated wrongly.',
    schedule: { kind: 'interval', everyMinutes: 30 },
    handler: async (app) => {
      const done = await markWaitingRecalls(app);
      return done === 0 ? 'nothing waiting' : done + ' page(s) read';
    },
  });

  defineTask({
    key: 'puzzles.refresh',
    shared: true,
    label: 'Look for new puzzles',
    description:
      'Finds new problems in the style of Codeforces 800–1400 — AtCoder contest tasks with their official ' +
      'editorials, and Stack Exchange puzzles with an accepted answer — keeps the ones that are mathematics ' +
      'at heart and puts them as mathematics questions. Nothing is fetched while a dozen are waiting.',
    schedule: { kind: 'interval', everyMinutes: 6 * 60 },
    handler: async (app) => {
      const found = await refreshPuzzles(app);
      if (!found.ok) throw new Error(found.error.message);
      return found.value.line;
    },
  });

  defineTask({
    key: 'ai.benchmark',
    label: 'Measure the models',
    description:
      'Each night, gives a few of the free cloud models and the models on this computer the same test — ' +
      'mathematics, marking and reading facts out of a syllabus, every answer known in advance — so ' +
      'puzzles, hints and marking go to the model that measured best. Five cloud models a night at most, ' +
      'to leave the free daily allowance for the day; the local ones wait while a game is using the card.',
    schedule: { kind: 'daily', atMinute: 3 * 60 },
    handler: (app) => measureModelsTonight(app),
  });

  defineTask({
    key: 'documents.read',
    shared: true,
    label: 'Read scanned notes',
    description:
      'Reads scanned documents — a lecturer’s photographed notes, a past paper — a page at a time on the ' +
      'model on this computer, smallest first, so they can be studied from and searched. At most four ' +
      'minutes a run, never while a game is using the graphics card, and nothing is built from them.',
    schedule: { kind: 'interval', everyMinutes: 5 },
    handler: (app) => readScansInBackground(app),
  });

  defineTask({
    key: 'ai.local.keep',
    label: 'Keep the models on this computer running',
    description:
      'Photo reading and the coach run on Ollama, on this computer. Its tray app sometimes quits on its ' +
      'own (a failed self-update does it); when nothing answers, this starts Ollama’s server again.',
    schedule: { kind: 'interval', everyMinutes: 10 },
    handler: () => keepLocalModelsUp(),
  });

  defineTask({
    key: 'captures.read',
    shared: true,
    label: 'Read and file new photos',
    description:
      'Reads the photos of boards and notes that came in, works out which course and week each ' +
      'belongs to, and puts any exam date it finds in the calendar as unconfirmed. At most four ' +
      'minutes a run, so the other jobs are never kept waiting behind a long batch.',
    schedule: { kind: 'interval', everyMinutes: 5 },
    handler: async (app) => (await processCaptures(app)).line,
  });

  defineTask({
    key: 'exams.sources',
    shared: true,
    label: 'Put what the sources say about the exams where it belongs',
    description:
      'Removes assessment rows that are not exams (a "Quiz 20%" beside Quiz 1–4 counts the quizzes ' +
      'twice), reads every filed photo again for key points, homework, scope and format, and ranks ' +
      "the course books' exercises against the questions each lecturer really set. Every change is " +
      'listed under Possible exam → What the sources say, and can be taken back there.',
    schedule: { kind: 'interval', everyMinutes: 6 * 60 },
    handler: (app) => refreshExamSources(app),
  });

  defineTask({
    key: 'achievements.evaluate',
    shared: true,
    label: 'Re-check achievements',
    description:
      'Re-evaluates what has been earned and what is no longer true, so a maintainable achievement ' +
      'is lost when the state behind it changes rather than when the student next opens the page.',
    schedule: { kind: 'interval', everyMinutes: 6 * 60 },
    handler: (app) => {
      const result = evaluateAchievements(app);
      return result.xpAwarded > 0
        ? `${result.earned.length} earned, ${result.xpAwarded} XP awarded.`
        : `${result.earned.length} earned, nothing new.`;
    },
  });
}

/**
 * The exam sources, all at once: tidy the assessments, read the filed photos for intel (each
 * finding is recorded once, so this is cheap to repeat and never re-applies what the student took
 * back), and re-rank the books' exercises against the past questions as they stand now.
 */
export function refreshExamSources(app: AtlasApp): string {
  const tidied = tidyAssessments(app);
  let found = 0;
  for (const capture of app.store.repo('capture').findOrThrow({ state: 'sorted' })) {
    if (capture.course_id === null) continue;
    const text = documentText(app, String(capture.document_id));
    if (text.trim().length === 0) continue;
    const before = app.store.repo('intel_item').count({ capture_id: String(capture.id) });
    gatherIntel(app, {
      courseId: String(capture.course_id),
      text,
      captureId: String(capture.id),
      documentId: String(capture.document_id),
      topicId: capture.topic_id === null ? null : String(capture.topic_id),
      weekNo: capture.week_no === null ? null : Number(capture.week_no),
      takenAt: capture.captured_at === null || String(capture.capture_basis) === 'uploaded' ? null : String(capture.captured_at),
    });
    found += app.store.repo('intel_item').count({ capture_id: String(capture.id) }) - before;
  }
  // A photo that waited for its course because it named none may name its lecturer: put it back in
  // the queue now that lecturers are known, and the pile files it on its next run.
  let requeued = 0;
  for (const capture of app.store.repo('capture').findOrThrow({ state: 'needs_you' })) {
    if (capture.course_id !== null || String(capture.kind) === 'timetable') continue;
    const text = documentText(app, String(capture.document_id));
    if (text.trim().length > 0 && courseByLecturer(app, text) && !isErr(retryCapture(app, String(capture.id)))) requeued++;
  }
  let kept = 0;
  for (const course of app.store.repo('course').findAll()) {
    if (Number(course.archived) === 1) continue;
    kept += harvestBookExercises(app, String(course.id)).kept;
  }
  return (
    `${tidied.length} assessment row${tidied.length === 1 ? '' : 's'} tidied, ${found} new finding${found === 1 ? '' : 's'} from photos, ` +
    `${kept} book exercise${kept === 1 ? '' : 's'} ranked${requeued > 0 ? `, ${requeued} photo${requeued === 1 ? '' : 's'} sent back to be filed by the lecturer named on ${requeued === 1 ? 'it' : 'them'}` : ''}.`
  );
}

/**
 * Import a stop catalogue that has already been downloaded.
 *
 * Separate from the check on purpose: this is the expensive, explicit half, and §16 says a
 * discovered fact is not authoritative until it is approved.
 */
export function importStopCatalogue(app: AtlasApp, csv: string): ReturnType<typeof importStops> {
  const result = importStops(app, csv);
  if (result.ok) {
    const status = readFeedStatus(app);
    writeFeedStatus(app, {
      ...status,
      stale: false,
      validUntil: status.publishedAt,
      note: `Imported ${result.value.imported + result.value.updated} stops on ${app.today}.`,
    });
  }
  return result;
}
