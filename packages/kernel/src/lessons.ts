/**
 * Lessons: whose video to watch for a topic, and how much of a course each teacher covers.
 *
 * A student has teachers they like — one channel may cover two of their courses — and a
 * favourite comes first in every course they teach. Everything else here is
 * about doing that honestly:
 *
 *   **Which course a video belongs to** is read from the video and its playlist, not guessed from
 *   one word: "Bernoulli Equations Made Easy (Differential Equations 24.5)" is a Differential
 *   Equations video; "Calculus 3 Lecture 13.1" is not a Calculus I video, however many of its words
 *   look like Calculus I.
 *
 *   **Which topic** is decided by the words that set a topic apart from the rest of its course. In
 *   a Differential Equations syllabus every week says "differential equations", so those words
 *   say nothing; "Bernoulli" appears in one week and says everything. Words are weighted by how
 *   rare they are among the course's own weeks.
 *
 *   **Coverage** is the share of a course's weeks a teacher has a video for — the number that tells
 *   a student, before watching anything, whether a channel can carry the course.
 *
 *   **Order** puts favourites first, then the teachers the student's one-tap verdicts say work for
 *   them, then the ones that cover the most. A second teacher is offered for a topic only when the
 *   first did not land — the same topic is not watched twice by default.
 */

import type { Subject } from './subjects.ts';

// --- teachers ----------------------------------------------------------------------------------

export interface Teacher {
  readonly id: string;
  readonly name: string;
  readonly subjects: readonly Subject[];
}

/**
 * Channels that teach whole courses, lecture by lecture. Ids checked against each channel's own
 * feed on 2026-10-03; the health, social-science, statistics and Turkish ones on 2026-12-10. A
 * starting list only: a student adds any channel they like by its link or @handle. Distinct from Discover's edutainment channels: these are what a student
 * watches *instead of* missing a class, not as well as it.
 */
export const TEACHERS: readonly Teacher[] = [
  { id: 'UCoHhuummRZaIVX7bD4t2czg', name: 'Professor Leonard', subjects: ['mathematics'] },
  { id: 'UC9rTsvTxJnx1DNrDA3Rqa6A', name: 'Dr. Trefor Bazett', subjects: ['mathematics'] },
  { id: 'UCEWpbFLzoYGPfuWUMFPSaoA', name: 'The Organic Chemistry Tutor', subjects: ['mathematics', 'chemistry', 'physics'] },
  { id: 'UC4a-Gbdw7vOaccHmFo40b9g', name: 'Khan Academy', subjects: ['mathematics', 'physics', 'chemistry', 'biology', 'economics'] },
  { id: 'UC8hgx5hCiyDmO3UeBl95_1Q', name: 'Khan Academy Türkçe', subjects: ['mathematics', 'physics', 'chemistry', 'biology', 'economics'] },
  { id: 'UCEBb1b_L6zDS3xTUrIALZOw', name: 'MIT OpenCourseWare', subjects: ['mathematics', 'computer-science', 'physics', 'engineering', 'chemistry', 'biology', 'economics'] },
  { id: 'UC0cd_-e49hZpWLH3UIwoWRA', name: 'Professor Dave Explains', subjects: ['chemistry', 'biology', 'physics', 'mathematics'] },
  { id: 'UC6QYFutt9cluQ3uSM963_KQ', name: 'Ninja Nerd', subjects: ['biology'] },
  { id: 'UCesNt4_Z-Pm41RzpAClfVcg', name: 'Armando Hasudungan', subjects: ['biology'] },
  { id: 'UCNI0qOojpkhsUtaQ4_2NUhQ', name: 'Osmosis from Elsevier', subjects: ['biology'] },
  { id: 'UCtYLUTtgS3k1Fg4y5tAhLbw', name: 'StatQuest with Josh Starmer', subjects: ['mathematics', 'computer-science'] },
  { id: 'UCiHi6xXLzi9FMr9B0zgoHqA', name: 'jbstatistics', subjects: ['mathematics'] },
  { id: 'UCJlxVgf3-tkoJZa8-1toUXg', name: 'Ben Lambert', subjects: ['economics', 'mathematics'] },
  { id: 'UCnkEhPBMZcEO0QGu51fDFDg', name: 'Marginal Revolution University', subjects: ['economics'] },
  { id: 'UC4EY_qnSeAP1xGsh61eOoJA', name: 'Yale Courses', subjects: ['humanities', 'economics'] },
  { id: 'UC74qnYewxicwys2e4BJfhSA', name: 'Wireless Philosophy', subjects: ['humanities'] },
  { id: 'UCdksaQxXH13BMeHo09MorBg', name: 'Edutopia', subjects: ['humanities'] },
  { id: 'UCm5mt-A4w61lknZ9lCsZtBw', name: 'Steve Brunton', subjects: ['engineering', 'mathematics'] },
  { id: 'UCZCFT11CWBi3MHNlGf019nw', name: 'Abdul Bari', subjects: ['computer-science'] },
  { id: 'UC8butISFwT-Wl7EV0hUK0BQ', name: 'freeCodeCamp.org', subjects: ['computer-science'] },
  { id: 'UCBa5G_ESCn8Yd4vw5U-gIcg', name: 'Stanford Online', subjects: ['computer-science', 'engineering'] },
];

export const CHANNEL_ID = /^UC[A-Za-z0-9_-]{22}$/;
const HANDLE = /^@[A-Za-z0-9._-]{3,30}$/;
const YOUTUBE_HOSTS = new Set(['www.youtube.com', 'youtube.com', 'm.youtube.com']);

/** What the student typed: a channel id, a /channel/ link, or an @handle (as a link or bare). */
export function parseChannelRef(raw: string): { channelId: string } | { handle: string } | null {
  const text = raw.trim();
  if (CHANNEL_ID.test(text)) return { channelId: text };
  if (HANDLE.test(text)) return { handle: text };
  let url: URL;
  try {
    url = new URL(/^https?:\/\//i.test(text) ? text : `https://${text}`);
  } catch {
    return null;
  }
  if (!YOUTUBE_HOSTS.has(url.hostname.toLowerCase())) return null;
  const [first, second] = url.pathname.split('/').filter(Boolean);
  if (first === 'channel' && second && CHANNEL_ID.test(second)) return { channelId: second };
  if (first) {
    let decoded: string;
    try {
      decoded = decodeURIComponent(first);
    } catch {
      return null; // a malformed percent escape is not a handle
    }
    if (HANDLE.test(decoded)) return { handle: decoded };
  }
  return null;
}

// --- words -------------------------------------------------------------------------------------

const fold = (text: string): string =>
  text
    .replace(/ı/g, 'i')
    .replace(/İ/g, 'I')
    .normalize('NFD')
    .replace(/\p{Diacritic}/gu, '')
    .toLowerCase();

/** Words that name no topic: filler in video titles and syllabus rows alike. */
const STOP = new Set([
  'the', 'and', 'for', 'with', 'from', 'that', 'this', 'its', 'are', 'into', 'how', 'what', 'why', 'when',
  'about', 'using', 'use', 'via', 'part', 'lecture', 'lesson', 'video', 'class', 'chapter', 'section',
  'example', 'examples', 'problem', 'problems', 'practice', 'exercise', 'exercises', 'solution', 'solutions',
  'introduction', 'intro', 'definition', 'definitions', 'theory', 'method', 'methods', 'application',
  'applications', 'basic', 'basics', 'made', 'easy', 'full', 'course', 'review', 'midterm', 'final', 'exam',
  'quiz', 'test', 'tutorial', 'explained', 'explanation', 'lecture', 'week', 'more', 'some', 'other', 'their',
  'properties', 'property', 'case', 'cases', 'general', 'special', 'new', 'one', 'two', 'three', 'first',
  'second', 'its', 'your', 'you', 'all', 'way', 'ways', 'than', 'then', 'there', 'over', 'under', 'between',
  'mit', 'ocw', 'spring', 'fall', 'summer', 'winter', 'khan', 'academy', 'professor', 'leonard',
]);

function stem(word: string): string {
  if (word.length > 5 && word.endsWith('ies')) return `${word.slice(0, -3)}y`;
  if (/(ss|x|ch|sh)es$/.test(word)) return word.slice(0, -2);
  if (word.length > 4 && word.endsWith('s') && !word.endsWith('ss')) return word.slice(0, -1);
  return word;
}

export function lessonWords(text: string): string[] {
  return fold(text)
    .split(/[^a-z0-9]+/)
    .filter((w) => w.length >= 3 && !/^\d+$/.test(w) && !STOP.has(w))
    .map(stem);
}

// --- which course ------------------------------------------------------------------------------

export interface CourseDomain {
  /** The course as a video catalogue names it: what a search for its lectures says. */
  readonly label: string;
  /** Phrases that mark a video as this course's (folded, singular). */
  readonly phrases: readonly string[];
  /** Words every video of the course carries, so they say nothing about the topic. */
  readonly shared: ReadonlySet<string>;
  /** For levelled subjects (Calculus I/II/III): the course's level, when its title has one. */
  readonly level: number | null;
  readonly levelled: boolean;
  /** Videos this matches are another subject that shares the course's words ("complex analysis"). */
  readonly not: RegExp | null;
}

const DOMAINS: readonly { match: RegExp; label: string; phrases: readonly string[]; levelled?: boolean; not?: RegExp }[] = [
  { match: /\b(kalkulus|calculus)\b/, label: 'calculus', phrases: ['calculus'], levelled: true },
  { match: /diferansiyel|differential/, label: 'differential equations', phrases: ['differential equation', 'diff eq', 'ode'] },
  { match: /lineer cebir|linear algebra/, label: 'linear algebra', phrases: ['linear algebra'] },
  {
    match: /\banaliz\b|\banalysis\b/,
    label: 'real analysis',
    phrases: ['real analysis', 'analysis'],
    // Other subjects called "analysis" are not this course.
    not: /\b(complex|numerical|functional|harmonic|fourier|data|statistical|regression|dimensional|vector|tensor|algorithm|network|circuit|structural|survival|time series)\s+analysis/,
  },
  { match: /algoritma|programlama|algorithm|programming/, label: 'python programming', phrases: ['python', 'programming', 'algorithm', 'flowchart'] },
  { match: /olasilik|probability/, label: 'probability', phrases: ['probability'] },
  { match: /istatistik|statistic/, label: 'statistics', phrases: ['statistic'] },
  { match: /fizik|physics/, label: 'physics', phrases: ['physics'] },
];

const ROMAN: Readonly<Record<string, number>> = { i: 1, ii: 2, iii: 3, iv: 4 };

/** The course a title names, as video titles name it — or null when no teacher channel teaches it. */
export function courseDomain(title: string, code: string | null): CourseDomain | null {
  const folded = fold(`${title} ${code ?? ''}`);
  const found = DOMAINS.find((d) => d.match.test(folded));
  if (!found) return null;
  const levelText = /\b(i{1,3}|iv|[1-4])\s*$/.exec(fold(title).trim())?.[1];
  const level = levelText === undefined ? null : ROMAN[levelText] ?? Number(levelText);
  return {
    label: found.label,
    phrases: found.phrases,
    shared: new Set(found.phrases.flatMap((p) => lessonWords(p))),
    level,
    levelled: found.levelled === true,
    not: found.not ?? null,
  };
}

/** Whether a video (its title and the playlists it sits in) belongs to this course. */
export function inCourse(domain: CourseDomain, context: string): boolean {
  const text = fold(context);
  const hit = domain.phrases.some((p) => new RegExp(`\\b${p.replace(/ /g, '\\s+')}`).test(text));
  if (!hit) return false;
  if (domain.not?.test(text)) return false;
  if (domain.levelled && domain.level !== null) {
    const stated = /calculus\s*(1|2|3|i{1,3})\b/.exec(text)?.[1];
    if (stated !== undefined && (ROMAN[stated] ?? Number(stated)) !== domain.level) return false;
  }
  return true;
}

// --- which topic --------------------------------------------------------------------------------

export interface LessonTopic {
  readonly id: string;
  readonly title: string;
  readonly weekNo: number | null;
}

export interface CourseModel {
  readonly courseId: string;
  readonly domain: CourseDomain;
  readonly topics: readonly (LessonTopic & { readonly weights: ReadonlyMap<string, number> })[];
}

/**
 * How clearly a title must name a week, as a share of the weight of a word only one week uses: one
 * word two weeks share is enough in a fourteen-week course, one most weeks share is not.
 */
export const MIN_TOPIC_SHARE = 0.6;

export function courseModel(course: { id: string; title: string; code: string | null; topics: readonly LessonTopic[] }): CourseModel | null {
  const domain = courseDomain(course.title, course.code);
  if (!domain || course.topics.length === 0) return null;

  const own = course.topics.map((t) => new Set(lessonWords(t.title).filter((w) => !domain.shared.has(w))));
  const df = new Map<string, number>();
  for (const words of own) for (const w of words) df.set(w, (df.get(w) ?? 0) + 1);
  const n = course.topics.length;

  return {
    courseId: course.id,
    domain,
    topics: course.topics.map((t, i) => ({
      ...t,
      weights: new Map([...own[i]!].map((w) => [w, Math.log((n + 1) / (df.get(w) ?? 1))])),
    })),
  };
}

/**
 * How much of a title must be the topic's words: "Lines, Angle of Inclination, and the Distance
 * Formula" shares one word of five with "Tangent lines and slopes…" and is about something else.
 */
export const MIN_TITLE_SHARE = 0.3;

/** The topic a video teaches, by its title, or null when it names none of them clearly. */
export function topicOf(model: CourseModel, title: string): { topicId: string; score: number } | null {
  const said = new Set(lessonWords(title).filter((w) => !model.domain.shared.has(w)));
  let best: { topicId: string; score: number; week: number; hits: number } | null = null;
  for (const topic of model.topics) {
    let score = 0;
    let hits = 0;
    for (const w of said) {
      const weight = topic.weights.get(w) ?? 0;
      score += weight;
      if (weight > 0) hits++;
    }
    const week = topic.weekNo ?? 99;
    if (score > 0 && (best === null || score > best.score || (score === best.score && week < best.week))) {
      best = { topicId: topic.id, score, week, hits };
    }
  }
  const enough = MIN_TOPIC_SHARE * Math.log(model.topics.length + 1);
  if (best === null || best.score < enough || best.hits / said.size < MIN_TITLE_SHARE) return null;
  return { topicId: best.topicId, score: Math.round(best.score * 100) / 100 };
}

// --- coverage and order --------------------------------------------------------------------------

export interface CatalogueVideo {
  readonly videoId: string;
  readonly channelId: string;
  readonly title: string;
  /** Playlist titles and the like: what says which course the video belongs to. */
  readonly context: string;
  readonly seconds: number | null;
  readonly published: string | null;
  readonly url: string;
}

export interface Placed extends CatalogueVideo {
  readonly topicId: string;
  readonly score: number;
}

/** Every video of the catalogue that belongs to this course, with the topic it teaches. */
export function placeVideos(model: CourseModel, videos: readonly CatalogueVideo[]): Placed[] {
  const out: Placed[] = [];
  for (const v of videos) {
    if (!inCourse(model.domain, `${v.title}\n${v.context}`)) continue;
    const topic = topicOf(model, v.title);
    if (topic) out.push({ ...v, ...topic });
  }
  return out;
}

export interface Coverage {
  readonly channelId: string;
  readonly covered: number;
  readonly total: number;
  readonly topicIds: ReadonlySet<string>;
}

export function coverageOf(model: CourseModel, placed: readonly Placed[], channelId: string): Coverage {
  const topicIds = new Set(placed.filter((p) => p.channelId === channelId).map((p) => p.topicId));
  return { channelId, covered: topicIds.size, total: model.topics.length, topicIds };
}

export type Verdict = 'got_it' | 'partly' | 'not';

export interface Standing {
  readonly channelId: string;
  readonly favourite: boolean;
  /** One-tap verdicts on this channel's videos, all courses. */
  readonly gotIt: number;
  readonly partly: number;
  readonly not: number;
}

/** How well a channel's videos land for this student: −1 … 1, 0 with nothing to go on. */
export function landing(s: Standing): number {
  const total = s.gotIt + s.partly + s.not;
  return total === 0 ? 0 : (s.gotIt + 0.5 * s.partly - s.not) / (total + 1);
}

/** One teacher's videos on one topic, in the order they are meant to be watched. */
export interface TeacherGroup {
  readonly channelId: string;
  readonly videos: readonly Placed[];
}

/** The number a teacher gave a video: "Lecture 2.1:", "(Differential Equations 24.5)", "Part 2". */
function lectureNumber(raw: string): number[] | null {
  // A real title is a line; a feed's is untrusted. The end-anchored search below is quadratic in a
  // run of digits, so it never sees more than a title's worth.
  const title = raw.slice(0, 300);
  const said =
    /\b(?:lecture|lec|ders)\s*(\d+(?:\.\d+)*)/i.exec(title)?.[1] ??
    /(\d+(?:\.\d+)*)\s*\)?\s*$/.exec(title)?.[1] ??
    /\bpart\s*(\d+)/i.exec(title)?.[1];
  return said === undefined ? null : said.split('.').map(Number);
}

/** Lecture order: "Lecture 2.1" before "Lecture 2.10", "Part 1" before "Part 2", then by date. */
function lectureOrder(a: Placed, b: Placed): number {
  const na = lectureNumber(a.title);
  const nb = lectureNumber(b.title);
  if (na !== null && nb !== null) {
    for (let i = 0; i < Math.max(na.length, nb.length); i++) {
      const d = (na[i] ?? 0) - (nb[i] ?? 0);
      if (d !== 0) return d;
    }
  }
  return (a.published ?? '').localeCompare(b.published ?? '') || a.title.localeCompare(b.title);
}

/**
 * The teachers for one topic, best first, each with every video they have on it — a topic taught
 * across three lectures is three videos under one teacher, not three teachers. A favourite comes
 * before anyone else; then the order the student's verdicts and each teacher's coverage of this
 * course put them in. A teacher the student set aside for this topic or course is left out.
 */
export function lineup(
  topicId: string,
  placed: readonly Placed[],
  standings: ReadonlyMap<string, Standing>,
  coverage: ReadonlyMap<string, number>,
  setAside: (channelId: string) => boolean = () => false,
): TeacherGroup[] {
  const groups = new Map<string, Placed[]>();
  for (const p of placed) {
    if (p.topicId !== topicId || setAside(p.channelId)) continue;
    const list = groups.get(p.channelId) ?? [];
    list.push(p);
    groups.set(p.channelId, list);
  }
  const rank = (channelId: string, videos: readonly Placed[]): number[] => {
    const s = standings.get(channelId);
    return [s?.favourite ? 1 : 0, s ? landing(s) : 0, coverage.get(channelId) ?? 0, Math.max(...videos.map((v) => v.score))];
  };
  return [...groups.entries()]
    .map(([channelId, videos]) => ({ channelId, videos: [...videos].sort(lectureOrder) }))
    .sort((a, b) => {
      const ra = rank(a.channelId, a.videos);
      const rb = rank(b.channelId, b.videos);
      for (let i = 0; i < ra.length; i++) if (ra[i] !== rb[i]) return rb[i]! - ra[i]!;
      return 0;
    });
}
