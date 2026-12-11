/**
 * Discover's rules: where to look, what to ask, and what is worth keeping.
 *
 * Two machines run them. The desk sweeps every hour from home; the phone sweeps when the student
 * presses "Look now" away from home, on its own mobile data, with the desk out of reach. Both must
 * ask the same hosts the same questions and keep the same things, or the phone would propose what
 * the desk would have refused — so the rules live here, once, and each side brings only its own
 * way of making an HTTP request (`SweepIO.get`).
 *
 * Four rules, unchanged from when this ran on the desk alone:
 *
 * **Nothing found is a fact.** A find says "this exists, and here is the phrase from your own
 * syllabus that matched it". It becomes a reading on a course only when the student keeps it.
 *
 * **Fetching and linking are different permissions.** Requests go to a fixed list of hosts, built
 * into addresses here from a search term rather than followed out of a page. What those hosts
 * return may point anywhere, and a returned link is shown but never fetched.
 *
 * **A link is checked before it is kept.** `https:` and nothing else, and for the sources whose
 * links always live on their own site, that site.
 *
 * **The request count has a ceiling.** Not a performance number — a blast radius.
 */

import { stripTags } from '@atlas/contracts';
import { parseFeed } from './feeds.ts';
import { guessSubject, scoreFind, searchTerms, type Subject } from './subjects.ts';

// --- what a find is ------------------------------------------------------------------

export type FindKind = 'reading' | 'video' | 'course' | 'event';

export const FIND_KINDS: readonly FindKind[] = ['reading', 'video', 'course', 'event'];

export type ProviderId =
  | 'mit_notes'
  | 'mit_video'
  | 'mit_course'
  | 'open_textbooks'
  | 'youtube'
  | 'deu_news'
  | 'quanta'
  | 'plus_maths';

export const PROVIDERS: readonly ProviderId[] = [
  'mit_notes',
  'mit_video',
  'mit_course',
  'open_textbooks',
  'youtube',
  'deu_news',
  'quanta',
  'plus_maths',
];

/** Which feed each source belongs on. A source never decides this for itself. */
export const PROVIDER_KIND: Readonly<Record<ProviderId, FindKind>> = {
  mit_notes: 'reading',
  mit_video: 'video',
  mit_course: 'course',
  open_textbooks: 'reading',
  youtube: 'video',
  deu_news: 'event',
  quanta: 'reading',
  plus_maths: 'reading',
};

export interface RawFind {
  readonly kind: FindKind;
  readonly provider: ProviderId;
  readonly externalId: string;
  readonly url: string;
  readonly title: string;
  readonly author: string | null;
  readonly summary: string | null;
  readonly published: string | null;
}

/** A find worth keeping, and why: the course it is about, how well it matched, and on what. */
export interface Found extends RawFind {
  readonly courseId: string | null;
  readonly relevance: number;
  readonly matched: readonly string[];
}

// --- the network, narrowly ------------------------------------------------------------

/**
 * Every host a sweep may ask for anything, and nothing else may be added at a call site.
 *
 * An allowlist by hostname rather than a scheme check: `https://` only says the connection is
 * encrypted, not that the other end is a library.
 */
export const FETCH_HOSTS: readonly string[] = [
  'api.learn.mit.edu',
  'open.umn.edu',
  'www.youtube.com',
  'haber.deu.edu.tr',
  'www.quantamagazine.org',
  'plus.maths.org',
];

/** A feed or a page of results. Anything far larger is not what was asked for. */
export const MAX_BODY_BYTES = 8 * 1024 * 1024;
export const FETCH_TIMEOUT_MS = 15_000;
/** Between requests: invisible to a sweep, and unmistakably a reader rather than a scraper. */
export const BETWEEN_FETCHES_MS = 250;
/** The ceiling on one sweep, whichever machine runs it. */
export const MAX_FETCHES_PER_SWEEP = 40;
/** Terms actually sent to a provider per course. The rest of the list is for scoring what returns. */
export const TERMS_PER_QUERY = 4;
/** Below this a result matched nothing from the student's syllabus and is not theirs. */
export const MIN_RELEVANCE = 0.2;
/**
 * How new a video or an article must be to be shown for its subject alone. A channel that teaches
 * mathematics is worth hearing from when it has something new; its back catalogue is not a feed.
 */
export const NEW_FOR_DAYS = 60;

/** The address, if a sweep may fetch it: https, on a declared host. */
export function fetchable(url: string): URL | null {
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'https:' && FETCH_HOSTS.includes(parsed.hostname) ? parsed : null;
  } catch {
    return null;
  }
}

/**
 * A link worth keeping: `https:` and nothing else. Applied to every address that arrives inside
 * somebody else's document, so "a stored link is an https URL" holds for every reader of it.
 */
export function safeLink(raw: unknown): string | null {
  if (typeof raw !== 'string' || raw.length === 0 || raw.length > 500) return null;
  try {
    const parsed = new URL(raw);
    return parsed.protocol === 'https:' ? parsed.href : null;
  } catch {
    return null;
  }
}

/**
 * Where a source's links may point. YouTube's are on YouTube, the university's on the university's
 * site, a magazine's on the magazine's — so a link anywhere else did not come from that source,
 * whatever the record claims. MIT and the textbook library link out to many publishers and are
 * held to https alone.
 */
const LINK_HOSTS: Partial<Readonly<Record<ProviderId, readonly string[]>>> = {
  youtube: ['youtube.com', 'youtu.be'],
  deu_news: ['deu.edu.tr'],
  quanta: ['quantamagazine.org'],
  plus_maths: ['maths.org'],
};

export function linkFits(provider: ProviderId, url: string): boolean {
  if (safeLink(url) === null) return false;
  const hosts = LINK_HOSTS[provider];
  if (!hosts) return true;
  const host = new URL(url).hostname.toLowerCase();
  return hosts.some((h) => host === h || host.endsWith(`.${h}`));
}

/** Provider text, at a length a card can show. Markup — including markup a feed escaped — removed. */
export function cleanText(raw: unknown, max: number): string | null {
  if (typeof raw !== 'string') return null;
  const text = stripTags(raw, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/\s+/g, ' ')
    .trim();
  return text.length === 0 ? null : text.slice(0, max);
}

// --- the shelves ----------------------------------------------------------------------

/** Where an open textbook library files each subject — their vocabulary, not ours. */
const OTL_SHELF: Readonly<Record<Subject, string>> = {
  mathematics: 'mathematics',
  'computer-science': 'computer-science',
  physics: 'natural-sciences',
  chemistry: 'natural-sciences',
  biology: 'natural-sciences',
  engineering: 'engineering-technology',
  economics: 'business',
  humanities: 'humanities',
};

/**
 * Edutainment: channels that make a subject interesting, with the subjects they cover — the
 * Edutainment feed. Channels that teach a course lecture by lecture (Professor Leonard, MIT
 * OpenCourseWare, Khan Academy…) are Lessons, in `lessons.ts`, matched to the syllabus week by
 * week rather than shown for being new.
 *
 * Every id was verified against the live feed before being written down. A curated list rather
 * than a search: YouTube search returns whatever is currently promoted, and a study feed that
 * ranks by engagement eventually recommends something other than studying.
 */
export const CHANNELS: readonly { id: string; name: string; subjects: readonly Subject[] }[] = [
  { id: 'UCYO_jab_esuFRV4b17AJtAw', name: '3Blue1Brown', subjects: ['mathematics'] },
  { id: 'UCoxcjq-8xIDTYp3uz647V5A', name: 'Numberphile', subjects: ['mathematics'] },
  { id: 'UC6jM0RFkr4eSkzT5Gx0HOAw', name: 'Michael Penn', subjects: ['mathematics'] },
  { id: 'UC9rTsvTxJnx1DNrDA3Rqa6A', name: 'Dr. Trefor Bazett', subjects: ['mathematics'] },
  { id: 'UC1_uAIS3r8Vu6JjXWvastJg', name: 'Mathologer', subjects: ['mathematics'] },
  { id: 'UCq0EGvLTyy-LLT1oUSO_0FQ', name: 'Eddie Woo', subjects: ['mathematics'] },
  { id: 'UC9-y-6csu5WGm29I7JiwpnA', name: 'Computerphile', subjects: ['computer-science'] },
  { id: 'UCsBjURrPoezykLs9EqgamOA', name: 'Fireship', subjects: ['computer-science'] },
  { id: 'UCHnyfMqiRRG1u-2MsSQLbXA', name: 'Veritasium', subjects: ['physics', 'engineering'] },
  { id: 'UCUHW94eEFW7hkUMVaZz4eDg', name: 'minutephysics', subjects: ['physics'] },
  { id: 'UC7_gcs09iThXybpVgjHZ_7g', name: 'PBS Space Time', subjects: ['physics'] },
  { id: 'UCX6b17PVsYBQ0ip5gyeme-Q', name: 'CrashCourse', subjects: ['biology', 'chemistry', 'economics', 'humanities'] },
  // Verified live on 2026-12-10.
  { id: 'UCb2GCoLSBXjmI_Qj1vk-44g', name: 'Amoeba Sisters', subjects: ['biology'] },
  { id: 'UCLv7Gzc3VTO6ggFlXY0sOyw', name: 'Harvard University', subjects: ['humanities'] },
];

/** How many channels one subject may pull per sweep. The ceiling still applies over all. */
const CHANNELS_PER_SUBJECT = 4;

/**
 * Short articles: magazines that write about the subject for people learning it, each read from
 * its own feed. Verified live on 2026-10-03. Quanta's sections are separate feeds, so a student of
 * mathematics is not sent biology.
 */
const MAGAZINES: readonly { id: string; provider: ProviderId; name: string; url: string; subjects: readonly Subject[] }[] = [
  { id: 'quanta-mathematics', provider: 'quanta', name: 'Quanta Magazine', url: 'https://www.quantamagazine.org/mathematics/feed/', subjects: ['mathematics'] },
  { id: 'quanta-computer-science', provider: 'quanta', name: 'Quanta Magazine', url: 'https://www.quantamagazine.org/computer-science/feed/', subjects: ['computer-science'] },
  { id: 'quanta-physics', provider: 'quanta', name: 'Quanta Magazine', url: 'https://www.quantamagazine.org/physics/feed/', subjects: ['physics'] },
  { id: 'quanta-biology', provider: 'quanta', name: 'Quanta Magazine', url: 'https://www.quantamagazine.org/biology/feed/', subjects: ['biology'] },
  { id: 'plus', provider: 'plus_maths', name: 'Plus Magazine', url: 'https://plus.maths.org/rss.xml', subjects: ['mathematics'] },
];

/**
 * The subjects a source teaches, read from the source itself: a channel by its own name, a
 * magazine by what it covers. What a record *claims* about its subject is never asked.
 */
function curatedSubjects(raw: RawFind): readonly Subject[] {
  if (raw.provider === 'youtube') return CHANNELS.find((c) => c.name === raw.author)?.subjects ?? [];
  const subjects = new Set<Subject>();
  for (const m of MAGAZINES) if (m.provider === raw.provider) for (const s of m.subjects) subjects.add(s);
  return [...subjects];
}

// --- readers ---------------------------------------------------------------------------

/** Body text for a fetchable address, or null when it failed — whoever made the request. */
export type Get = (url: string) => Promise<string | null>;

const q = (text: string): string => encodeURIComponent(text);

function parseJsonObject(body: string): Record<string, unknown> {
  try {
    const parsed: unknown = JSON.parse(body);
    return typeof parsed === 'object' && parsed !== null ? (parsed as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

function resultsOf(body: string): Record<string, unknown>[] {
  const rows = parseJsonObject(body).results;
  if (!Array.isArray(rows)) return [];
  return rows.filter((row): row is Record<string, unknown> => typeof row === 'object' && row !== null);
}

/**
 * MIT's own lecture notes and problem sets, as PDFs, matched to a phrase from the syllabus. It
 * indexes the *files* inside a course, so asking about "uniform continuity" returns the lecture
 * that covers it rather than a semester of real analysis.
 */
async function mitNotes(term: string, get: Get): Promise<RawFind[]> {
  const body = await get(`https://api.learn.mit.edu/api/v1/content_file_search/?q=${q(term)}&limit=8`);
  if (body === null) return [];

  return resultsOf(body).flatMap((row): RawFind[] => {
    const url = safeLink(row.url);
    const title = fileTitle(row);
    // Only what a student can open and read; a courseware block with no address is not a document.
    if (url === null || title === null || row.file_type !== 'application/pdf') return [];
    return [{
      kind: 'reading',
      provider: 'mit_notes',
      externalId: `mit-file:${String(row.id ?? url)}`,
      url,
      title,
      author: cleanText((row.offered_by as { name?: unknown } | undefined)?.name ?? (row.platform as { name?: unknown } | undefined)?.name, 120),
      summary: cleanText(row.description, 1000) ?? cleanText(row.run_title, 200),
      published: typeof row.year === 'number' ? String(row.year) : null,
    }];
  });
}

/**
 * What to call a file MIT indexed. Usually its title; when that is only the filename a professor
 * saved it under (`lect1.pdf`), the course and the kind of document say more, with the filename
 * kept in brackets so two files from one course do not arrive as two identical cards.
 */
function fileTitle(row: Record<string, unknown>): string | null {
  const raw = cleanText(row.title ?? row.content_title, 300);
  const isFilename = raw !== null && !raw.includes(' ') && /\.[a-z0-9]{2,4}$/i.test(raw);
  if (raw !== null && !isFilename) return raw;

  const number = Array.isArray(row.course_number) ? cleanText(row.course_number[0], 20) : null;
  const run = cleanText(row.run_title, 120);
  const feature = Array.isArray(row.content_feature_type) ? cleanText(row.content_feature_type[0], 60) : null;

  const named = [number, run].filter((part): part is string => part !== null).join(' ');
  if (named.length === 0) return raw;

  const kind = feature === null ? '' : ` — ${feature}`;
  const file = raw === null ? '' : ` (${raw})`;
  return `${named}${kind}${file}`.slice(0, 300);
}

/** MIT OpenCourseWare lecture recordings, matched the same way. */
async function mitVideos(term: string, get: Get): Promise<RawFind[]> {
  const body = await get(`https://api.learn.mit.edu/api/v1/learning_resources_search/?q=${q(term)}&limit=8&resource_type=video&free=true`);
  if (body === null) return [];
  return resultsOf(body).flatMap((row) => oneResource(row, 'video', 'mit_video'));
}

/** Whole free courses — for when a subject needs restarting, not topping up. */
async function mitCourses(term: string, get: Get): Promise<RawFind[]> {
  const body = await get(`https://api.learn.mit.edu/api/v1/learning_resources_search/?q=${q(term)}&limit=6&resource_type=course&free=true`);
  if (body === null) return [];
  return resultsOf(body).flatMap((row) => oneResource(row, 'course', 'mit_course'));
}

function oneResource(row: Record<string, unknown>, kind: FindKind, provider: ProviderId): RawFind[] {
  const url = safeLink(row.url);
  const title = cleanText(row.title, 300);
  if (url === null || title === null) return [];
  return [{
    kind,
    provider,
    externalId: `mit:${String(row.id ?? url)}`,
    url,
    title,
    author: cleanText((row.offered_by as { name?: unknown } | undefined)?.name, 120),
    summary: cleanText(row.description, 1000),
    published: cleanText(row.last_modified, 40),
  }];
}

/** Free textbooks for a subject, with a direct link to the PDF where the library lists one. */
async function openTextbooks(subject: Subject, get: Get): Promise<RawFind[]> {
  const body = await get(`https://open.umn.edu/opentextbooks/subjects/${OTL_SHELF[subject]}.json`);
  if (body === null) return [];

  const data = parseJsonObject(body).data;
  const rows = Array.isArray(data) ? data : [];

  return rows.flatMap((raw): RawFind[] => {
    if (typeof raw !== 'object' || raw === null) return [];
    const row = raw as Record<string, unknown>;

    const title = cleanText(row.title, 300);
    if (title === null) return [];

    // The library's own page is the fallback; a listed PDF is better, and is what was asked for.
    const formats = Array.isArray(row.formats) ? row.formats : [];
    const pdf = formats.find(
      (f): f is { url: unknown } => typeof f === 'object' && f !== null && (f as { type?: unknown }).type === 'PDF',
    );
    const url = safeLink(pdf?.url) ?? safeLink(row.url);
    if (url === null) return [];

    const contributors = Array.isArray(row.contributors) ? row.contributors : [];
    const author = contributors
      .map((c) => (typeof c === 'object' && c !== null ? cleanText((c as { name?: unknown }).name, 60) : null))
      .filter((name): name is string => name !== null)
      .slice(0, 3)
      .join(', ');

    return [{
      kind: 'reading',
      provider: 'open_textbooks',
      externalId: `otl:${String(row.id ?? title)}`,
      url,
      title,
      author: author.length > 0 ? author : null,
      summary: cleanText(row.description, 1000),
      published: typeof row.copyright_year === 'number' ? String(row.copyright_year) : null,
    }];
  });
}

/** The latest from a channel that teaches this subject. */
async function channelVideos(channel: { id: string; name: string }, get: Get): Promise<RawFind[]> {
  const body = await get(`https://www.youtube.com/feeds/videos.xml?channel_id=${q(channel.id)}`);
  if (body === null) return [];

  return parseFeed(body).flatMap((item): RawFind[] => {
    const url = safeLink(item.link);
    if (url === null || item.title.length === 0) return [];
    return [{
      kind: 'video',
      provider: 'youtube',
      externalId: `yt:${item.id}`,
      url,
      title: item.title,
      author: channel.name,
      summary: cleanText(item.summary, 1000),
      published: item.published,
    }];
  });
}

/** A magazine's latest articles. */
async function magazineArticles(magazine: (typeof MAGAZINES)[number], get: Get): Promise<RawFind[]> {
  const body = await get(magazine.url);
  if (body === null) return [];

  return parseFeed(body).flatMap((item): RawFind[] => {
    const url = safeLink(item.link);
    if (url === null || item.title.length === 0) return [];
    return [{
      kind: 'reading',
      provider: magazine.provider,
      externalId: `${magazine.provider}:${item.id}`,
      url,
      title: item.title,
      author: magazine.name,
      summary: cleanText(item.summary, 1000),
      published: item.published,
    }];
  });
}

/** What the university itself is announcing. Not about a course, so never matched against one. */
async function campusNews(get: Get): Promise<RawFind[]> {
  const body = await get('https://haber.deu.edu.tr/feed/');
  if (body === null) return [];

  return parseFeed(body).flatMap((item): RawFind[] => {
    const url = safeLink(item.link);
    if (url === null || item.title.length === 0) return [];
    return [{
      kind: 'event',
      provider: 'deu_news',
      externalId: `deu:${item.id}`,
      url,
      title: item.title,
      author: 'Dokuz Eylül Üniversitesi',
      summary: cleanText(item.summary, 1000),
      published: item.published,
    }];
  });
}

// --- what to look for ------------------------------------------------------------------

/** One course, as a sweep needs it: what to ask about, and what to score the answers against. */
export interface SweepCourse {
  readonly courseId: string;
  readonly title: string;
  readonly subject: Subject;
  readonly querying: readonly string[];
  readonly scoring: readonly string[];
}

/**
 * A course's terms, from its title and its weekly topics (nearest week first — only the first few
 * are sent, so the order decides what the feed is about).
 *
 * A course with no syllabus and an untranslatable name would otherwise produce no terms and an
 * empty feed; the subject is always *something* to ask for.
 */
export function sweepCourse(input: {
  courseId: string;
  code: string | null;
  title: string;
  topics: readonly string[];
}): SweepCourse {
  const { subject } = guessSubject(input.code, input.title);
  const terms = searchTerms({ courseTitle: input.title, topicTitles: [...input.topics] });
  const fallback = subject.replace('-', ' ');
  return {
    courseId: input.courseId,
    title: input.title,
    subject,
    querying: terms.length > 0 ? terms.slice(0, TERMS_PER_QUERY) : [fallback],
    scoring: terms.length > 0 ? terms : [fallback],
  };
}

/**
 * Whether a find is the student's, and why.
 *
 * Campus news belongs to the student rather than a course and is kept as it is. Everything else is
 * scored against every course's own phrases and goes to the course it matches best. A video or an
 * article from a source that teaches one of the student's subjects is kept for its subject alone
 * while it is new — that is what an edutainment feed is — ranked below anything that matched the
 * syllabus, and attached to no course.
 */
export function admit(
  raw: RawFind,
  courses: readonly SweepCourse[],
  now: string,
): { courseId: string | null; relevance: number; matched: readonly string[] } | null {
  if (PROVIDER_KIND[raw.provider] !== raw.kind || !linkFits(raw.provider, raw.url)) return null;
  if (raw.provider === 'deu_news') return { courseId: null, relevance: 0, matched: [] };

  let best: { courseId: string; relevance: number; matched: readonly string[] } | null = null;
  for (const course of courses) {
    const scored = scoreFind({ title: raw.title, summary: raw.summary }, course.scoring);
    if (scored.score > (best?.relevance ?? 0)) best = { courseId: course.courseId, relevance: scored.score, matched: scored.matched };
  }
  if (best !== null && best.relevance >= MIN_RELEVANCE) return best;

  const subjects = curatedSubjects(raw);
  if (subjects.length === 0 || !courses.some((c) => subjects.includes(c.subject))) return null;
  const published = raw.published === null ? Number.NaN : Date.parse(raw.published);
  const age = Date.parse(now) - published;
  if (!Number.isFinite(age) || age > NEW_FOR_DAYS * 86_400_000) return null;
  return { courseId: null, relevance: 0.1, matched: [] };
}

// --- the sweep --------------------------------------------------------------------------

export interface SweepIO {
  /** One request. Only ever called with an address `fetchable` accepts. */
  readonly get: Get;
  /** The pause between requests; omitted in tests. */
  readonly pause?: (ms: number) => Promise<void>;
}

export interface SweepOptions {
  readonly now: string;
  readonly maxFetches?: number;
  /**
   * Which course's queries go first. The ceiling rarely covers every course in one sweep, so the
   * starting point moves (the desk passes the hour) and each course gets its turn.
   */
  readonly rotate?: number;
}

export interface SweepResult {
  readonly finds: readonly Found[];
  readonly fetched: number;
  readonly found: number;
  /** True when the ceiling stopped the sweep before it had asked everything. */
  readonly ceiling: boolean;
}

/**
 * Look once, everywhere, for everything currently being studied.
 *
 * In order of how cheap and how wanted each answer is: the university's news (one request), then
 * the channels and magazines for the student's subjects (one request each, shared by every course
 * on that subject), then the per-course searches, starting from a different course each time. The
 * order is the fix for a sweep that once spent its whole ceiling on the first three courses'
 * searches and never reached the campus or a single channel.
 *
 * Runs to completion when a provider is down: failures cost that provider's answers, not the sweep.
 */
export async function sweep(courses: readonly SweepCourse[], io: SweepIO, options: SweepOptions): Promise<SweepResult> {
  const max = options.maxFetches ?? MAX_FETCHES_PER_SWEEP;
  let spent = 0;

  const get: Get = async (url) => {
    if (spent >= max || fetchable(url) === null) return null;
    if (spent > 0) await io.pause?.(BETWEEN_FETCHES_MS);
    spent++;
    try {
      return await io.get(url);
    } catch {
      return null;
    }
  };

  const finds: Found[] = [];
  let found = 0;
  const keep = (raws: readonly RawFind[]): void => {
    for (const raw of raws) {
      found++;
      const verdict = admit(raw, courses, options.now);
      if (verdict !== null) finds.push({ ...raw, ...verdict });
    }
  };

  keep(await campusNews(get));
  if (courses.length === 0) return { finds, fetched: spent, found, ceiling: spent >= max };

  const subjects = [...new Set(courses.map((c) => c.subject))];
  const asked = new Set<string>();
  for (const subject of subjects) {
    for (const magazine of MAGAZINES.filter((m) => m.subjects.includes(subject))) {
      if (asked.has(magazine.id)) continue;
      asked.add(magazine.id);
      keep(await magazineArticles(magazine, get));
    }
    for (const channel of CHANNELS.filter((c) => c.subjects.includes(subject)).slice(0, CHANNELS_PER_SUBJECT)) {
      if (asked.has(channel.id)) continue;
      asked.add(channel.id);
      keep(await channelVideos(channel, get));
    }
  }

  const start = Math.abs(Math.trunc(options.rotate ?? 0)) % courses.length;
  const order = [...courses.slice(start), ...courses.slice(0, start)];
  const shelves = new Set<Subject>();
  for (const course of order) {
    if (spent >= max) break;
    for (const term of course.querying) {
      keep(await mitNotes(term, get));
      keep(await mitVideos(term, get));
    }
    keep(await mitCourses(course.querying[0] ?? course.title, get));
    if (!shelves.has(course.subject)) {
      shelves.add(course.subject);
      keep(await openTextbooks(course.subject, get));
    }
  }

  return { finds, fetched: spent, found, ceiling: spent >= max };
}
