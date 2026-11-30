/**
 * Lessons: the student's teachers, their videos, placed week by week on each course.
 *
 * Discover's video feed was a list of whatever a channel uploaded last. A student who follows a
 * course with a favourite teacher wants something else: for this week's topic, *that teacher's*
 * lecture on it — and for a course they do not teach, the next best teacher, with a number that says how much of
 * the course that teacher covers. The rules for placing a video are the kernel's (`lessons.ts`);
 * this is the reading of channels, the student's choices, and the screen.
 *
 * **Favourites are global.** A favourite comes first in every course it teaches.
 *
 * **One video per topic.** A second teacher is offered for a topic only when the first did not
 * land (a one-tap "partly" or "not"), so the same topic is not watched twice by default and no
 * test is set per teacher. Those taps, over weeks, are what rank the teachers who are not
 * favourites.
 *
 * **Reading channels.** Without a key, a channel's feed gives its latest fifteen uploads — a start,
 * not a catalogue. With the student's own YouTube Data API key (`YOUTUBE_API_KEY` in `.env`), ATLAS
 * reads the playlists that belong to the student's courses, every video in them, and their
 * lengths — a few dozen quota units a channel. The matching happens here: YouTube is asked for a
 * channel's playlists, never told which topic the student is on.
 *
 * Fetching is as narrow as Discover's: two hosts, https, no redirects, a size cap, a timeout. The
 * key is sent only to Google's API host and never appears in a message, a log or a screen.
 */

import { z } from 'zod';
import { ok, err, isErr, atlasError, type Result, type AtlasError } from '@atlas/contracts';
import { readCapped } from './safe-fetch.ts';
import { studentContext, systemContext } from '@atlas/store';
import {
  courseModel,
  coverageOf,
  inCourse,
  lineup,
  parseChannelRef,
  parseFeed,
  placeVideos,
  topicOf,
  CHANNEL_ID,
  TEACHERS,
  type CatalogueVideo,
  type CourseModel,
  type Placed,
  type Standing,
  type Verdict,
} from '@atlas/kernel';
import type { AtlasApp } from './app.ts';
import { classPace } from './pace.ts';
import { listTopics } from './setup.ts';
import { loadMastery } from './learning.ts';
import { num, parseJson } from './util.ts';

// --- the network, narrowly ---------------------------------------------------------------------

const HOSTS = ['www.youtube.com', 'www.googleapis.com'];
const TIMEOUT_MS = 15_000;
const MAX_BODY_BYTES = 8 * 1024 * 1024;

async function fetchText(url: string, extraHeaders: Record<string, string> = {}): Promise<string | null> {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  if (parsed.protocol !== 'https:' || !HOSTS.includes(parsed.hostname)) return null;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    const response = await fetch(parsed.href, {
      signal: controller.signal,
      redirect: 'error',
      headers: { accept: 'application/json, application/xml, text/xml, text/html', 'accept-language': 'en', ...extraHeaders },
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

const YOUTUBE_KEY_FORM = /^[A-Za-z0-9_-]{20,80}$/;
const YOUTUBE_SECRET = 'youtube.key';
/** The key from the secret store, read when the application opens and whenever it is changed. */
let savedKey: string | null = null;

/** The student's YouTube Data API key, if they have given one. Never shown anywhere. */
function apiKey(): string | null {
  const env = process.env.YOUTUBE_API_KEY?.trim() ?? '';
  if (YOUTUBE_KEY_FORM.test(env)) return env;
  return savedKey;
}

/** Read the saved key again (at start, and after it is set or removed). */
export function loadYoutubeKey(app: AtlasApp): void {
  const saved = app.store.secrets.get(YOUTUBE_SECRET)?.trim() ?? '';
  savedKey = YOUTUBE_KEY_FORM.test(saved) ? saved : null;
}

/** Whether there is a key, and where it comes from — never the key. */
export function youtubeKeyState(app: AtlasApp): { set: boolean; source: 'saved' | 'environment' | null } {
  const env = process.env.YOUTUBE_API_KEY?.trim() ?? '';
  if (YOUTUBE_KEY_FORM.test(env)) return { set: true, source: 'environment' };
  return app.store.secrets.has(YOUTUBE_SECRET) ? { set: true, source: 'saved' } : { set: false, source: null };
}

/** Keep the key (sealed in the secret store, like the AI keys), or remove it with null. */
export function setYoutubeKey(app: AtlasApp, raw: unknown): Result<{ set: boolean; source: 'saved' | 'environment' | null }, AtlasError> {
  if (raw === null) {
    app.store.secrets.delete(YOUTUBE_SECRET);
  } else {
    const key = typeof raw === 'string' ? raw.trim() : '';
    if (!YOUTUBE_KEY_FORM.test(key)) return err(atlasError('validation_failed', 'that does not look like a YouTube Data API key'));
    const saved = app.store.secrets.set(YOUTUBE_SECRET, key);
    if (isErr(saved)) return saved;
  }
  loadYoutubeKey(app);
  return ok(youtubeKeyState(app));
}

export const youtubeKeyReady = (): boolean => apiKey() !== null;

/** One call to the YouTube Data API, counted against the run's budget. */
async function youtube(path: string, params: Record<string, string>, budget: { left: number }): Promise<Record<string, unknown> | null> {
  const key = apiKey();
  if (key === null || budget.left <= 0) return null;
  budget.left--;
  // The key in a header, not the address: addresses end up in logs and error messages.
  const body = await fetchText(`https://www.googleapis.com/youtube/v3/${path}?${new URLSearchParams(params)}`, { 'x-goog-api-key': key });
  if (body === null) return null;
  const parsed = parseJson<unknown>(body, null);
  return typeof parsed === 'object' && parsed !== null ? (parsed as Record<string, unknown>) : null;
}

const itemsOf = (body: Record<string, unknown> | null): Record<string, unknown>[] =>
  Array.isArray(body?.items) ? (body.items as unknown[]).filter((i): i is Record<string, unknown> => typeof i === 'object' && i !== null) : [];

const str = (v: unknown, max = 300): string | null => (typeof v === 'string' && v.length > 0 ? v.slice(0, max) : null);

/** ISO 8601 duration (PT1H2M3S) in seconds. */
function seconds(iso: unknown): number | null {
  const m = typeof iso === 'string' ? /^PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?$/.exec(iso) : null;
  return m ? Number(m[1] ?? 0) * 3600 + Number(m[2] ?? 0) * 60 + Number(m[3] ?? 0) : null;
}

// --- channels ----------------------------------------------------------------------------------

type ChannelState = 'favourite' | 'suggested' | 'known' | 'rejected';

interface ChannelRow {
  id: string;
  channelId: string;
  name: string;
  state: ChannelState;
  rejectReason: string | null;
  source: string;
  syncedAt: string | null;
  syncMode: 'rss' | 'api' | null;
}

function channels(app: AtlasApp): ChannelRow[] {
  return app.store.repo('lesson_channel').findAll().map((r) => ({
    id: String(r.id),
    channelId: String(r.channel_id),
    name: String(r.name),
    state: String(r.state) as ChannelState,
    rejectReason: r.reject_reason === null || r.reject_reason === undefined ? null : String(r.reject_reason),
    source: String(r.source),
    syncedAt: r.synced_at === null || r.synced_at === undefined ? null : String(r.synced_at),
    syncMode: (r.sync_mode ?? null) as 'rss' | 'api' | null,
  }));
}

/** ATLAS's own teachers, known from the start; nothing is a favourite until the student says so. */
function ensureCurated(app: AtlasApp): void {
  const repo = app.store.repo('lesson_channel');
  for (const t of TEACHERS) {
    if (repo.findOne({ channel_id: t.id })) continue;
    repo.insert(systemContext(app.now), { channel_id: t.id, name: t.name, state: 'known', source: 'curated' } as never);
  }
}

/** A channel's own name, from its feed. Also proves the channel exists. */
async function channelName(channelId: string): Promise<string | null> {
  const feed = await fetchText(`https://www.youtube.com/feeds/videos.xml?channel_id=${encodeURIComponent(channelId)}`);
  const title = feed === null ? null : /<title>([^<]{1,120})<\/title>/.exec(feed)?.[1];
  return title ? title.replace(/&amp;/g, '&').replace(/&#39;|&apos;/g, "'").replace(/&quot;/g, '"').trim() : null;
}

/** An @handle to a channel id: with the key, by asking; without, by the channel page's canonical link. */
async function resolveHandle(handle: string): Promise<string | null> {
  if (apiKey()) {
    const found = itemsOf(await youtube('channels', { part: 'id', forHandle: handle }, { left: 1 }))[0];
    const id = str(found?.id, 40);
    if (id && CHANNEL_ID.test(id)) return id;
  }
  const page = await fetchText(`https://www.youtube.com/${encodeURIComponent(handle).replace(/^%40/, '@')}`);
  const id = page === null ? null : /<link rel="canonical" href="https:\/\/www\.youtube\.com\/channel\/(UC[A-Za-z0-9_-]{22})"/.exec(page)?.[1];
  return id ?? null;
}

// --- reading a channel's videos -------------------------------------------------------------------

interface IncomingVideo {
  videoId: string;
  title: string;
  context?: string;
  seconds?: number | null;
  published?: string | null;
}

const VIDEO_ID = /^[A-Za-z0-9_-]{11}$/;
const UNAVAILABLE = /^(private|deleted) video$/i;

function storeVideos(app: AtlasApp, channelId: string, videos: readonly IncomingVideo[]): number {
  const repo = app.store.repo('lesson_video');
  const ctx = systemContext(app.now);
  let added = 0;
  for (const v of videos) {
    if (!VIDEO_ID.test(v.videoId) || UNAVAILABLE.test(v.title)) continue;
    const existing = repo.findOne({ video_id: v.videoId });
    if (existing) {
      const lines = new Set(String(existing.context ?? '').split('\n').filter(Boolean));
      if (v.context) lines.add(v.context.slice(0, 200));
      repo.update(ctx, String(existing.id), {
        title: v.title.slice(0, 300),
        context: [...lines].slice(0, 8).join('\n'),
        ...(v.seconds != null ? { seconds: v.seconds } : {}),
        ...(v.published ? { published_at: v.published } : {}),
      } as never);
    } else {
      const made = repo.insert(ctx, {
        video_id: v.videoId,
        channel_id: channelId,
        title: v.title.slice(0, 300),
        context: (v.context ?? '').slice(0, 200),
        seconds: v.seconds ?? null,
        published_at: v.published ?? null,
      } as never);
      if (!isErr(made)) added++;
    }
  }
  return added;
}

/** The latest fifteen uploads, from the channel's own feed. No key needed. */
async function readFeed(app: AtlasApp, channelId: string): Promise<number> {
  const feed = await fetchText(`https://www.youtube.com/feeds/videos.xml?channel_id=${encodeURIComponent(channelId)}`);
  if (feed === null) return 0;
  const videos = parseFeed(feed).flatMap((item): IncomingVideo[] => {
    const id = /(?:yt:video:|[?&]v=)([A-Za-z0-9_-]{11})/.exec(`${item.id} ${item.link ?? ''}`)?.[1];
    return id ? [{ videoId: id, title: item.title, published: item.published }] : [];
  });
  return storeVideos(app, channelId, videos);
}

/** Calls one channel may cost per sync: playlists, their items, and lengths. A few dozen units. */
const API_CALLS_PER_CHANNEL = 60;
const MAX_PLAYLISTS = 12;
const PAGES_PER_PLAYLIST = 8;

/**
 * The playlists that belong to the student's courses, every video in them, and their lengths —
 * with the student's key. A channel's playlists name the course ("Differential Equations",
 * "MIT 18.06 Linear Algebra"), which is what places a video in a course rather than its title
 * alone.
 */
async function readCatalogue(app: AtlasApp, channelId: string, models: readonly CourseModel[]): Promise<number> {
  const budget = { left: API_CALLS_PER_CHANNEL };
  const playlists: { id: string; title: string }[] = [];
  let page: string | null = null;
  for (let i = 0; i < 6; i++) {
    const body = await youtube('playlists', { part: 'snippet', channelId, maxResults: '50', ...(page ? { pageToken: page } : {}) }, budget);
    for (const p of itemsOf(body)) {
      const id = str(p.id, 64);
      const title = str((p.snippet as { title?: unknown } | undefined)?.title, 200);
      if (id && title && models.some((m) => inCourse(m.domain, title))) playlists.push({ id, title });
    }
    page = str(body?.nextPageToken, 200);
    if (!page) break;
  }

  let added = 0;
  const needLength: string[] = [];
  for (const playlist of playlists.slice(0, MAX_PLAYLISTS)) {
    let token: string | null = null;
    for (let i = 0; i < PAGES_PER_PLAYLIST; i++) {
      const body = await youtube('playlistItems', {
        part: 'snippet,contentDetails',
        playlistId: playlist.id,
        maxResults: '50',
        ...(token ? { pageToken: token } : {}),
      }, budget);
      const videos = itemsOf(body).flatMap((item): IncomingVideo[] => {
        const details = item.contentDetails as { videoId?: unknown; videoPublishedAt?: unknown } | undefined;
        const snippet = item.snippet as { title?: unknown } | undefined;
        const videoId = str(details?.videoId, 20);
        const title = str(snippet?.title);
        return videoId && title ? [{ videoId, title, context: playlist.title, published: str(details?.videoPublishedAt, 40) }] : [];
      });
      added += storeVideos(app, channelId, videos);
      needLength.push(...videos.map((v) => v.videoId));
      token = str(body?.nextPageToken, 200);
      if (!token) break;
    }
  }

  // Lengths, fifty at a time, for videos that do not have one yet.
  const missing = needLength.filter((id) => {
    const row = app.store.repo('lesson_video').findOne({ video_id: id });
    return row !== undefined && (row.seconds === null || row.seconds === undefined);
  });
  for (let i = 0; i < missing.length && budget.left > 0; i += 50) {
    const body = await youtube('videos', { part: 'contentDetails', id: missing.slice(i, i + 50).join(',') }, budget);
    for (const v of itemsOf(body)) {
      const id = str(v.id, 20);
      const length = seconds((v.contentDetails as { duration?: unknown } | undefined)?.duration);
      const row = id ? app.store.repo('lesson_video').findOne({ video_id: id }) : undefined;
      if (row && length !== null) app.store.repo('lesson_video').update(systemContext(app.now), String(row.id), { seconds: length } as never);
    }
  }
  return added;
}

/** Read a channel now: its feed always, its course playlists when there is a key. */
async function syncChannel(app: AtlasApp, row: ChannelRow, models: readonly CourseModel[]): Promise<number> {
  let added = await readFeed(app, row.channelId);
  const mode = apiKey() ? 'api' : 'rss';
  if (mode === 'api') added += await readCatalogue(app, row.channelId, models);
  app.store.repo('lesson_channel').update(systemContext(app.now), row.id, { synced_at: app.now, sync_mode: mode } as never);
  return added;
}

// --- the courses -----------------------------------------------------------------------------------

function models(app: AtlasApp): { model: CourseModel | null; course: Record<string, unknown> }[] {
  return app.store
    .repo('course')
    .findAll({ orderBy: [{ column: 'code' }, { column: 'title' }] })
    .filter((c) => num(c.archived) !== 1)
    .map((course) => ({
      course,
      model: courseModel({
        id: String(course.id),
        title: String(course.title),
        code: course.code === null || course.code === undefined ? null : String(course.code),
        topics: listTopics(app, String(course.id)).map((t) => ({ id: t.id, title: t.title, weekNo: t.weekNo })),
      }),
    }));
}

const SETTING = 'lessons.lastSync';

/** How often a channel is read again: the feed daily, the catalogue weekly. */
const STALE_MS = { rss: 20 * 3_600_000, api: 7 * 86_400_000 } as const;
const CHANNELS_PER_RUN = 12;

/**
 * Read the channels that matter: favourites, suggestions, and ATLAS's own teachers. Run every few
 * hours; each channel only when it is stale, or when a key has arrived since it was last read.
 */
export async function syncLessons(app: AtlasApp, options: { force?: boolean } = {}): Promise<Result<{ line: string; channels: number; added: number }, AtlasError>> {
  ensureCurated(app);
  const courseModels = models(app).flatMap((m) => (m.model ? [m.model] : []));
  const mode = apiKey() ? 'api' : 'rss';
  const order: ChannelState[] = ['favourite', 'suggested', 'known'];
  const due = channels(app)
    .filter((c) => c.state !== 'rejected')
    .filter((c) => options.force || c.syncedAt === null || c.syncMode !== mode || Date.parse(app.now) - Date.parse(c.syncedAt) > STALE_MS[mode])
    .sort((a, b) => order.indexOf(a.state) - order.indexOf(b.state))
    .slice(0, CHANNELS_PER_RUN);

  let added = 0;
  for (const row of due) added += await syncChannel(app, row, courseModels);
  const line = due.length === 0 ? 'Every channel is up to date.' : `Read ${due.length} channel${due.length === 1 ? '' : 's'}${mode === 'rss' ? ' (latest uploads only — no YouTube key)' : ''}; ${added} new video${added === 1 ? '' : 's'}.`;
  app.store.db.run(
    `INSERT INTO setting (key, value_json, updated_at) VALUES (?, ?, ?)
       ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`,
    [SETTING, JSON.stringify({ at: app.now, line }), app.now],
  );
  return ok({ line, channels: due.length, added });
}

// --- the screen ------------------------------------------------------------------------------------

export interface LessonVideoView {
  readonly videoId: string;
  readonly channelId: string;
  readonly channel: string;
  readonly title: string;
  readonly url: string;
  readonly minutes: number | null;
  readonly favourite: boolean;
  readonly verdict: Verdict | null;
}

/** One teacher's videos on one topic, in lecture order. */
export interface LessonTeacherView {
  readonly channelId: string;
  readonly channel: string;
  readonly favourite: boolean;
  readonly videos: readonly LessonVideoView[];
}

export interface LessonTopicView {
  readonly topicId: string;
  readonly title: string;
  readonly weekNo: number | null;
  /** Why it is on top: the class is on it, it is next, or it is weak. */
  readonly why: 'now' | 'next' | 'weak' | null;
  /**
   * Best first, each with every video they have on the topic. The screen shows the first teacher,
   * and the next only when asked or when the first did not land.
   */
  readonly teachers: readonly LessonTeacherView[];
}

export interface LessonCoverageView {
  readonly channelId: string;
  readonly name: string;
  readonly favourite: boolean;
  readonly covered: number;
  readonly total: number;
}

export interface LessonSuggestionView {
  readonly channelId: string;
  readonly name: string;
  readonly covered: number;
  readonly total: number;
  /** How much the student's favourites cover of the same course, for comparison. */
  readonly favouritesCover: number;
  /** Weeks this teacher has a video for and no favourite does. */
  readonly fills: readonly string[];
}

export interface CourseLessonsView {
  readonly courseId: string;
  readonly code: string | null;
  readonly title: string;
  /** False when no teaching channel teaches a course of this kind (a language course, say). */
  readonly teachable: boolean;
  readonly now: readonly LessonTopicView[];
  readonly topics: readonly LessonTopicView[];
  readonly coverage: readonly LessonCoverageView[];
  readonly suggestions: readonly LessonSuggestionView[];
  /** Teachers set aside for one topic or for this whole course — each can be brought back. */
  readonly setAside: readonly { channelId: string; name: string; topicId: string | null; topic: string | null; reason: string | null }[];
}

export interface LessonsView {
  readonly keyReady: boolean;
  readonly favourites: readonly { channelId: string; name: string; videos: number; syncedAt: string | null; mode: 'rss' | 'api' | null }[];
  readonly rejected: readonly { channelId: string; name: string; reason: string | null }[];
  readonly courses: readonly CourseLessonsView[];
  /** Courses the student took out of Lessons. */
  readonly hiddenCourses: readonly { courseId: string; title: string }[];
  readonly lastSync: { at: string; line: string } | null;
}

const HIDDEN = 'lessons.hiddenCourses';

function hiddenCourseIds(app: AtlasApp): Set<string> {
  const row = app.store.db.get<{ value_json: string }>('SELECT value_json FROM setting WHERE key = ?', [HIDDEN]);
  return new Set(parseJson<string[]>(row?.value_json, []).filter((x) => typeof x === 'string'));
}

const shortTitle = (title: string): string => (title.split(/[:.]/)[0] ?? title).trim().slice(0, 90);

/** Lectures MIT publishes on its own site, already matched to a course by Discover. */
function mitLectures(app: AtlasApp, courseId: string): CatalogueVideo[] {
  return app.store.db
    .all<{ external_id: string; title: string; url: string }>(
      `SELECT external_id, title, url FROM discovery_find
        WHERE deleted_at IS NULL AND state <> 'hidden' AND provider = 'mit_video' AND course_id = ?`,
      [courseId],
    )
    // Shown as a lesson link, so only MIT's own site or the video's YouTube page — a find stored
    // from a tampered feed (or a phone's import) cannot make it a link to anywhere else.
    .filter((r) => MIT_LINK.test(r.url))
    .map((r) => ({ videoId: r.external_id, channelId: 'mit-ocw-web', title: r.title, context: '', seconds: null, published: null, url: r.url }));
}

const MIT_LINK = /^https:\/\/(ocw\.mit\.edu|www\.youtube\.com|youtu\.be)\//;

export function lessonsView(app: AtlasApp): LessonsView {
  ensureCurated(app);
  const all = channels(app);
  const byChannel = new Map(all.map((c) => [c.channelId, c]));
  const live = new Set(all.filter((c) => c.state !== 'rejected').map((c) => c.channelId));
  const names = new Map(all.map((c) => [c.channelId, c.name]));
  names.set('mit-ocw-web', 'MIT OpenCourseWare (site)');

  const tally = app.store.db.all<{ channel_id: string; verdict: string; n: number }>(
    `SELECT channel_id, verdict, COUNT(*) AS n FROM lesson_feedback WHERE deleted_at IS NULL GROUP BY channel_id, verdict`,
  );
  const standings = new Map<string, Standing>();
  for (const c of all) standings.set(c.channelId, { channelId: c.channelId, favourite: c.state === 'favourite', gotIt: 0, partly: 0, not: 0 });
  for (const t of tally) {
    const s = standings.get(t.channel_id);
    if (!s) continue;
    standings.set(t.channel_id, {
      ...s,
      gotIt: s.gotIt + (t.verdict === 'got_it' ? num(t.n) : 0),
      partly: s.partly + (t.verdict === 'partly' ? num(t.n) : 0),
      not: s.not + (t.verdict === 'not' ? num(t.n) : 0),
    });
  }

  const verdicts = new Map<string, Verdict>();
  for (const f of app.store.db.all<{ video_id: string; topic_id: string | null; verdict: string }>(
    `SELECT video_id, topic_id, verdict FROM lesson_feedback WHERE deleted_at IS NULL ORDER BY updated_at`,
  )) verdicts.set(`${f.video_id}|${f.topic_id ?? ''}`, f.verdict as Verdict);

  const catalogue: CatalogueVideo[] = app.store.db
    .all<{ video_id: string; channel_id: string; title: string; context: string; seconds: number | null; published_at: string | null }>(
      `SELECT video_id, channel_id, title, context, seconds, published_at FROM lesson_video WHERE deleted_at IS NULL`,
    )
    .filter((v) => live.has(v.channel_id))
    .map((v) => ({
      videoId: v.video_id,
      channelId: v.channel_id,
      title: v.title,
      context: v.context,
      seconds: v.seconds,
      published: v.published_at,
      url: `https://www.youtube.com/watch?v=${v.video_id}`,
    }));

  const pace = new Map(classPace(app).map((p) => [p.courseId, p]));
  const hidden = hiddenCourseIds(app);
  const blocks = app.store.repo('lesson_block').findAll().map((b) => ({
    channelId: String(b.channel_id),
    courseId: b.course_id === null || b.course_id === undefined ? null : String(b.course_id),
    topicId: b.topic_id === null || b.topic_id === undefined ? null : String(b.topic_id),
    reason: b.reason === null || b.reason === undefined ? null : String(b.reason),
  }));
  const allModels = models(app);

  const courses = allModels.filter(({ course }) => !hidden.has(String(course.id))).map(({ course, model }): CourseLessonsView => {
    const courseId = String(course.id);
    const base = { courseId, code: course.code ? String(course.code) : null, title: String(course.title) };
    if (!model) return { ...base, teachable: false, now: [], topics: [], coverage: [], suggestions: [], setAside: [] };
    const courseBlocks = blocks.filter((b) => b.courseId === courseId || (b.topicId !== null && model.topics.some((t) => t.id === b.topicId)));
    const blockedForCourse = new Set(courseBlocks.filter((b) => b.topicId === null).map((b) => b.channelId));
    const blockedForTopic = new Set(courseBlocks.filter((b) => b.topicId !== null).map((b) => `${b.channelId}|${b.topicId}`));

    const placed: Placed[] = [
      ...placeVideos(model, catalogue),
      ...mitLectures(app, courseId).flatMap((v) => {
        const topic = topicOf(model, v.title);
        return topic ? [{ ...v, ...topic }] : [];
      }),
    ];
    const channelIds = [...new Set(placed.map((p) => p.channelId))];
    const cover = new Map(channelIds.map((id) => [id, coverageOf(model, placed, id)]));
    const coverCount = new Map([...cover].map(([id, c]) => [id, c.covered]));

    const view = (topicId: string, why: LessonTopicView['why']): LessonTopicView => {
      const topic = model.topics.find((t) => t.id === topicId)!;
      return {
        topicId,
        title: shortTitle(topic.title),
        weekNo: topic.weekNo,
        why,
        teachers: lineup(topicId, placed, standings, coverCount, (channelId) => blockedForCourse.has(channelId) || blockedForTopic.has(`${channelId}|${topicId}`))
          .slice(0, 3)
          .map((group) => ({
            channelId: group.channelId,
            channel: names.get(group.channelId) ?? group.channelId,
            favourite: byChannel.get(group.channelId)?.state === 'favourite',
            videos: group.videos.slice(0, 8).map((p) => ({
              videoId: p.videoId,
              channelId: p.channelId,
              channel: names.get(p.channelId) ?? p.channelId,
              title: p.title,
              url: p.url,
              minutes: p.seconds === null ? null : Math.max(1, Math.round(p.seconds / 60)),
              favourite: byChannel.get(p.channelId)?.state === 'favourite',
              verdict: verdicts.get(`${p.videoId}|${topicId}`) ?? null,
            })),
          })),
      };
    };

    // What the student needs now: the class's week, the next topic, and the weakest taught so far.
    const p = pace.get(courseId);
    const now: LessonTopicView[] = [];
    const seen = new Set<string>();
    const push = (topicId: string | undefined, why: LessonTopicView['why']) => {
      if (!topicId || seen.has(topicId) || !model.topics.some((t) => t.id === topicId)) return;
      seen.add(topicId);
      now.push(view(topicId, why));
    };
    const reach = Math.max(p?.classWeek ?? 0, p?.nextTopic?.weekNo ?? 0);
    push(model.topics.find((t) => t.weekNo !== null && t.weekNo === p?.classWeek)?.id, 'now');
    push(p?.nextTopic?.id, 'next');
    const topics = listTopics(app, courseId);
    const weak = topics
      .filter((t) => t.nodeId !== null && t.weekNo !== null && t.weekNo <= reach)
      .map((t) => ({ t, m: loadMastery(app.store, t.nodeId!) }))
      .filter(({ m }) => m.evidenceCount > 0 && m.composite < 0.5)
      .sort((a, b) => a.m.composite - b.m.composite)
      .slice(0, 2);
    for (const { t } of weak) push(t.id, 'weak');

    const favouriteTopics = new Set(
      [...cover].filter(([id]) => byChannel.get(id)?.state === 'favourite').flatMap(([, c]) => [...c.topicIds]),
    );
    const suggestions = [...cover]
      .filter(([id]) => {
        const state = byChannel.get(id)?.state;
        return (state === 'known' || state === 'suggested') && !blockedForCourse.has(id);
      })
      .map(([id, c]): LessonSuggestionView => ({
        channelId: id,
        name: names.get(id) ?? id,
        covered: c.covered,
        total: c.total,
        favouritesCover: favouriteTopics.size,
        fills: model.topics.filter((t) => c.topicIds.has(t.id) && !favouriteTopics.has(t.id)).map((t) => shortTitle(t.title)),
      }))
      .filter((s) => s.fills.length > 0 || s.covered > s.favouritesCover)
      .sort((a, b) => b.fills.length - a.fills.length || b.covered - a.covered)
      .slice(0, 2);

    return {
      ...base,
      teachable: true,
      now,
      topics: model.topics.map((t) => view(t.id, null)),
      coverage: [...cover]
        .map(([id, c]) => ({ channelId: id, name: names.get(id) ?? id, favourite: byChannel.get(id)?.state === 'favourite', covered: c.covered, total: c.total }))
        .sort((a, b) => Number(b.favourite) - Number(a.favourite) || b.covered - a.covered),
      suggestions,
      setAside: courseBlocks.map((b) => ({
        channelId: b.channelId,
        name: names.get(b.channelId) ?? b.channelId,
        topicId: b.topicId,
        topic: b.topicId === null ? null : shortTitle(model.topics.find((t) => t.id === b.topicId)?.title ?? ''),
        reason: b.reason,
      })),
    };
  });

  const counts = new Map(
    app.store.db
      .all<{ channel_id: string; n: number }>(`SELECT channel_id, COUNT(*) AS n FROM lesson_video WHERE deleted_at IS NULL GROUP BY channel_id`)
      .map((r) => [r.channel_id, num(r.n)]),
  );
  const last = app.store.db.get<{ value_json: string }>('SELECT value_json FROM setting WHERE key = ?', [SETTING]);

  return {
    keyReady: youtubeKeyReady(),
    favourites: all
      .filter((c) => c.state === 'favourite')
      .map((c) => ({ channelId: c.channelId, name: c.name, videos: counts.get(c.channelId) ?? 0, syncedAt: c.syncedAt, mode: c.syncMode })),
    rejected: all.filter((c) => c.state === 'rejected').map((c) => ({ channelId: c.channelId, name: c.name, reason: c.rejectReason })),
    courses,
    hiddenCourses: allModels
      .filter(({ course }) => hidden.has(String(course.id)))
      .map(({ course }) => ({ courseId: String(course.id), title: String(course.title) })),
    lastSync: parseJson<{ at: string; line: string } | null>(last?.value_json, null),
  };
}

// --- the student's choices -------------------------------------------------------------------------

export const addTeacherInput = z.object({ ref: z.string().min(2).max(200) });

/** A favourite, named by link, @handle or id. Read straight away, so it is placed at once. */
export async function addFavouriteTeacher(app: AtlasApp, input: unknown): Promise<Result<LessonsView, AtlasError>> {
  const parsed = addTeacherInput.safeParse(input);
  if (!parsed.success) return err(atlasError('validation_failed', 'give a YouTube channel link or @handle'));
  const ref = parseChannelRef(parsed.data.ref);
  if (!ref) return err(atlasError('validation_failed', 'that is not a YouTube channel link or @handle'));

  const channelId = 'channelId' in ref ? ref.channelId : await resolveHandle(ref.handle);
  if (!channelId) return err(atlasError('not_found', 'YouTube did not recognise that channel'));
  const name = await channelName(channelId);
  if (!name) return err(atlasError('not_found', 'that channel has no public videos'));

  ensureCurated(app);
  const repo = app.store.repo('lesson_channel');
  const existing = repo.findOne({ channel_id: channelId });
  const ctx = studentContext(app.now);
  if (existing) repo.update(ctx, String(existing.id), { state: 'favourite', reject_reason: null, name } as never);
  else repo.insert(ctx, { channel_id: channelId, name, state: 'favourite', source: 'student' } as never);

  const row = channels(app).find((c) => c.channelId === channelId)!;
  await syncChannel(app, row, models(app).flatMap((m) => (m.model ? [m.model] : [])));
  return ok(lessonsView(app));
}

const uuid = z.string().regex(/^[0-9a-fA-F-]{36}$/);

export const teacherStateInput = z.object({
  channelId: z.string().regex(CHANNEL_ID),
  state: z.enum(['favourite', 'known', 'rejected']),
  /**
   * How far a "not for me" reaches: this topic, this course, or everywhere. A teacher can be wrong
   * for one topic and right for the rest, so the narrowest is the default. With 'known', the same
   * scope brings a teacher set aside there back.
   */
  scope: z.enum(['topic', 'course', 'everywhere']).default('everywhere'),
  courseId: uuid.optional(),
  topicId: uuid.optional(),
  reason: z.enum(['too_slow', 'too_fast', 'too_basic', 'too_advanced', 'not_my_style', 'other']).optional(),
});

/** Keep as a favourite, stop being one, or set a teacher aside — for a topic, a course, or everywhere. */
export function setTeacherState(app: AtlasApp, input: unknown): Result<LessonsView, AtlasError> {
  const parsed = teacherStateInput.safeParse(input);
  if (!parsed.success) return err(atlasError('validation_failed', 'that is not a channel and a choice'));
  const { channelId, state, scope, courseId, topicId, reason } = parsed.data;
  const row = app.store.repo('lesson_channel').findOne({ channel_id: channelId });
  if (!row) return err(atlasError('not_found', 'ATLAS does not know that channel'));
  const ctx = studentContext(app.now);

  if (scope !== 'everywhere' && state !== 'favourite') {
    if (scope === 'topic' && (!topicId || !app.store.repo('syllabus_topic').findById(topicId))) return err(atlasError('validation_failed', 'which topic?'));
    if (scope === 'course' && (!courseId || !app.store.repo('course').findById(courseId))) return err(atlasError('validation_failed', 'which course?'));
    const where = scope === 'topic' ? { channel_id: channelId, topic_id: topicId! } : { channel_id: channelId, course_id: courseId! };
    const existing = app.store.repo('lesson_block').findAll().find(
      (b) => String(b.channel_id) === channelId && (scope === 'topic' ? String(b.topic_id ?? '') === topicId : String(b.course_id ?? '') === courseId && (b.topic_id === null || b.topic_id === undefined)),
    );
    if (state === 'rejected' && !existing) {
      app.store.repo('lesson_block').insert(ctx, { ...where, reason: reason ?? 'other' } as never);
    } else if (state === 'known' && existing) {
      app.store.repo('lesson_block').softDelete(ctx, String(existing.id));
    }
    return ok(lessonsView(app));
  }

  app.store.repo('lesson_channel').update(ctx, String(row.id), {
    state,
    reject_reason: state === 'rejected' ? reason ?? 'other' : null,
  } as never);
  return ok(lessonsView(app));
}

export const lessonCourseInput = z.object({ courseId: uuid, hidden: z.boolean() });

/** Take a course out of Lessons (a language course, say), or bring it back. */
export function setLessonCourseHidden(app: AtlasApp, input: unknown): Result<LessonsView, AtlasError> {
  const parsed = lessonCourseInput.safeParse(input);
  if (!parsed.success) return err(atlasError('validation_failed', 'which course, and hidden or not?'));
  if (!app.store.repo('course').findById(parsed.data.courseId)) return err(atlasError('not_found', 'no such course'));
  const ids = hiddenCourseIds(app);
  if (parsed.data.hidden) ids.add(parsed.data.courseId);
  else ids.delete(parsed.data.courseId);
  app.store.db.run(
    `INSERT INTO setting (key, value_json, updated_at) VALUES (?, ?, ?)
       ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`,
    [HIDDEN, JSON.stringify([...ids]), app.now],
  );
  return ok(lessonsView(app));
}

export const lessonVerdictInput = z.object({
  videoId: z.string().min(6).max(80),
  topicId: z.string().regex(/^[0-9a-fA-F-]{36}$/).optional(),
  courseId: z.string().regex(/^[0-9a-fA-F-]{36}$/).optional(),
  verdict: z.enum(['got_it', 'partly', 'not']),
});

/** One tap after a video. "Partly" or "not" opens the next teacher's video for that topic. */
export function recordLessonVerdict(app: AtlasApp, input: unknown): Result<{ verdict: Verdict }, AtlasError> {
  const parsed = lessonVerdictInput.safeParse(input);
  if (!parsed.success) return err(atlasError('validation_failed', 'that is not a verdict on a video'));
  const { videoId, topicId, courseId, verdict } = parsed.data;

  const video = app.store.repo('lesson_video').findOne({ video_id: videoId });
  const mit = video ? null : app.store.repo('discovery_find').findOne({ provider: 'mit_video', external_id: videoId });
  if (!video && !mit) return err(atlasError('not_found', 'ATLAS does not know that video'));
  const channelId = video ? String(video.channel_id) : 'mit-ocw-web';
  if (topicId && !app.store.repo('syllabus_topic').findById(topicId)) return err(atlasError('not_found', 'no such topic'));
  if (courseId && !app.store.repo('course').findById(courseId)) return err(atlasError('not_found', 'no such course'));

  const repo = app.store.repo('lesson_feedback');
  const existing = app.store.db.get<{ id: string }>(
    `SELECT id FROM lesson_feedback WHERE deleted_at IS NULL AND video_id = ? AND IFNULL(topic_id, '') = ?`,
    [videoId, topicId ?? ''],
  );
  const ctx = studentContext(app.now);
  if (existing) repo.update(ctx, existing.id, { verdict } as never);
  else repo.insert(ctx, { video_id: videoId, channel_id: channelId, course_id: courseId ?? null, topic_id: topicId ?? null, verdict } as never);
  return ok({ verdict });
}

export const findTeachersInput = z.object({ courseId: z.string().regex(/^[0-9a-fA-F-]{36}$/) });

/**
 * "Look for more": with the key, ask YouTube for full-course playlists on this course's subject —
 * the course's name, never a topic or anything about the student — and read the channels that
 * publish them, so their coverage can be compared. Rejected channels stay rejected.
 */
export async function findMoreTeachers(app: AtlasApp, input: unknown): Promise<Result<LessonsView, AtlasError>> {
  const parsed = findTeachersInput.safeParse(input);
  if (!parsed.success) return err(atlasError('validation_failed', 'which course?'));
  if (!apiKey()) return err(atlasError('validation_failed', 'looking for new teachers needs your YouTube key — add it on the AI screen'));
  const entry = models(app).find((m) => String(m.course.id) === parsed.data.courseId);
  if (!entry?.model) return err(atlasError('not_found', 'no teaching channel covers a course like that'));

  const phrase = entry.model.domain.label;
  const level = entry.model.domain.levelled && entry.model.domain.level ? ` ${entry.model.domain.level}` : '';
  const budget = { left: 1 };
  const found = itemsOf(await youtube('search', { part: 'snippet', type: 'playlist', q: `${phrase}${level} full course lectures`, maxResults: '15' }, budget));

  const repo = app.store.repo('lesson_channel');
  const fresh: ChannelRow[] = [];
  for (const item of found) {
    const snippet = item.snippet as { channelId?: unknown; channelTitle?: unknown } | undefined;
    const channelId = str(snippet?.channelId, 40);
    const name = str(snippet?.channelTitle, 120);
    if (!channelId || !name || !CHANNEL_ID.test(channelId) || repo.findOne({ channel_id: channelId })) continue;
    repo.insert(systemContext(app.now), { channel_id: channelId, name, state: 'suggested', source: 'search' } as never);
    fresh.push(channels(app).find((c) => c.channelId === channelId)!);
    if (fresh.length >= 4) break;
  }
  const courseModels = models(app).flatMap((m) => (m.model ? [m.model] : []));
  for (const row of fresh) await syncChannel(app, row, courseModels);
  return ok(lessonsView(app));
}

/** For Prepare: the lesson videos for one topic, best first. */
export function lessonVideosFor(app: AtlasApp, topicId: string, limit = 2): LessonVideoView[] {
  const topic = app.store.repo('syllabus_topic').findById(topicId);
  if (!topic) return [];
  const course = lessonsView(app).courses.find((c) => c.courseId === String(topic.course_id));
  return course?.topics.find((t) => t.topicId === topicId)?.teachers[0]?.videos.slice(0, limit) ?? [];
}
