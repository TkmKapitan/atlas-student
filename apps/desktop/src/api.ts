import { serverText } from './i18n.ts';
import type { ReflexSkill } from '@atlas/kernel/reflex';
/**
 * API client.
 *
 * Every mutating call carries the session token in a custom header. That is not decoration:
 * it is half the CSRF defence, because a browser will not attach a custom header to a
 * cross-origin request without a preflight, and the server refuses every preflight.
 */

let sessionToken = '';

export interface Session {
  token: string;
  dataDir: string;
  today: string;
  timeZone: string;
  schemaVersion: number;
  warnings: string[];
  startupBackup: string | null;
}

/** This copy's version and the newest published one. */
export interface UpdateView {
  enabled: boolean;
  current: string | null;
  latest: { version: string; url: string; publishedAt: string | null } | null;
  available: boolean;
  checkedAt: string | null;
}

/** The two everyday reminders: minutes before every class (null: off), and before every exam. */
export interface StandardRemindersView {
  classes: number | null;
  exams: boolean;
}

export interface SyncRun {
  at: string;
  ok: boolean;
  line: string;
}

/** Syncing with the student's other computers (see the core's sync-control.ts). */
export interface SyncView {
  available: boolean;
  on?: boolean;
  needsPassphrase?: boolean;
  folder?: { dir: string; last: SyncRun | null } | null;
  git?: { url: string; last: SyncRun | null } | null;
  nearby?: { last: SyncRun | null; peers: { address: string; manual: boolean; seenSecondsAgo: number | null }[]; listening: boolean; otherGroups?: number } | null;
  everyMinutes?: number;
  running?: boolean;
  /** How far the run going now is (see the core's SyncProgressView). */
  progress?: { way: 'folder' | 'git' | 'nearby'; step: 'look' | 'receive' | 'send' | 'files'; done: number; total: number | null; bytes: number; seconds: number } | null;
  /** The other computers fetching from this one, while they are. */
  serving?: { batches: number; files: number; bytes: number; seconds: number } | null;
  gitFound?: boolean;
  here?: { addresses: string[]; port: number };
  conflicts?: number;
}

export interface SyncSetupBody {
  passphrase?: string;
  folder: string | null;
  git: string | null;
  nearby: boolean;
  peers: string[];
  /** Join although both computers set up a semester of their own: both kept, two of each. */
  together?: boolean;
}

/** The copy kept outside this computer: where, when last, and the cloud folders found. */
export interface OffsiteView {
  folder: string | null;
  target: string | null;
  hasPassword: boolean;
  lastAt: string | null;
  lastBytes: number | null;
  lastFile: string | null;
  lastError: string | null;
  daysSince: number | null;
  overdue: boolean;
  suggestions: { label: string; path: string }[];
}

/** A topic the class has reached, to teach back. */
export interface FeynmanTopicView {
  nodeId: string;
  title: string;
  course: string;
  weekNo: number | null;
}

/** What the AI heard in an explanation: a child's questions, a tutor's gaps, ways to simplify. */
export interface FeynmanFeedbackView {
  topic: string;
  course: string | null;
  sourced: boolean;
  childQuestions: string[];
  gaps: { what: string; kind: 'skipped' | 'unclear' | 'wrong' | 'jargon'; reread: string }[];
  simplify: string[];
  verdict: 'clear' | 'almost' | 'not_yet';
  encouragement: string;
}

/** The month's limit for cloud models, in lira, and what was spent over thirty days. */
export interface SpendLimitView {
  monthlyTry: number;
  usdTry: number;
  spentUsd: number;
  spentTry: number;
}

export class ApiError extends Error {
  readonly status: number;
  readonly kind: string;
  /** What the core said, in its own words — for anything that has to read it, not show it. */
  readonly raw: string;
  constructor(status: number, kind: string, message: string) {
    super(serverText(message));
    this.raw = message;
    this.name = 'ApiError';
    this.status = status;
    this.kind = kind;
  }
}

/** The core restarted and issued a new token: the one this window holds is no longer it. */
const staleToken = (status: number, message: string): boolean => status === 403 && /session token/i.test(message);

/**
 * Fetch a fresh token once, however many calls noticed at the same moment that theirs went stale.
 * Only ever from the core's own `/api/session`, which answers same-origin requests alone.
 */
let reconnecting: Promise<void> | null = null;
function reconnect(): Promise<void> {
  reconnecting ??= connect()
    .then(() => undefined)
    .finally(() => {
      reconnecting = null;
    });
  return reconnecting;
}

async function call<T>(path: string, init: RequestInit = {}, retried = false): Promise<T> {
  const method = init.method ?? 'GET';
  const headers: Record<string, string> = {
    ...(init.headers as Record<string, string> | undefined),
  };
  // Declaring a JSON content-type with no body makes Fastify reject the request outright,
  // which is how DELETE quietly broke. Only announce a body when one is actually sent.
  if (init.body !== undefined) headers['content-type'] = 'application/json';
  if (method !== 'GET' && sessionToken) headers['x-atlas-token'] = sessionToken;

  const response = await fetch(path, { ...init, method, headers });

  if (!response.ok) {
    let kind = 'error';
    let message = `${response.status} ${response.statusText}`;
    try {
      const body = (await response.json()) as { error?: string; message?: string };
      kind = body.error ?? kind;
      message = body.message ?? message;
    } catch {
      // Non-JSON error body; the status line is all we have.
    }
    // A restarted core (an update, a crash, the night's restart) hands out a new token; the open
    // window picks it up and tries once more instead of failing every click until reloaded.
    if (!retried && staleToken(response.status, message)) {
      await reconnect();
      return call<T>(path, init, true);
    }
    throw new ApiError(response.status, kind, message);
  }

  if (response.status === 204) return undefined as T;
  return (await response.json()) as T;
}

/**
 * A request with a body that is not JSON (a file, a picture): the token added here, and the same
 * one retry after a restarted core as `call` makes.
 */
async function sendRaw(path: string, init: { method: string; headers?: Record<string, string>; body: BodyInit }): Promise<Response> {
  const attempt = () => fetch(path, { ...init, headers: { ...(init.headers ?? {}), 'x-atlas-token': sessionToken } });
  const response = await attempt();
  if (response.status !== 403) return response;
  const body = (await response.clone().json().catch(() => ({}))) as { message?: string };
  if (!staleToken(403, body.message ?? '')) return response;
  await reconnect();
  return attempt();
}

export async function connect(): Promise<Session> {
  const session = await call<Session>('/api/session');
  sessionToken = session.token;
  return session;
}

const get = <T>(path: string): Promise<T> => call<T>(path);
const post = <T>(path: string, body?: unknown): Promise<T> =>
  call<T>(path, { method: 'POST', ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
const patch = <T>(path: string, body: unknown): Promise<T> =>
  call<T>(path, { method: 'PATCH', body: JSON.stringify(body) });
/**
 * A deletion says so afterwards, with the moment just before it: the desk then offers Undo for
 * whatever the student removed in that request (nothing is erased; see views/Trash.tsx).
 */
const del = <T>(path: string): Promise<T> => {
  const since = new Date(Date.now() - 1500).toISOString();
  return call<T>(path, { method: 'DELETE' }).then((value) => {
    if (typeof window !== 'undefined') window.dispatchEvent(new CustomEvent('atlas:deleted', { detail: since }));
    return value;
  });
};
const put = <T>(path: string, body: unknown): Promise<T> =>
  call<T>(path, { method: 'PUT', body: JSON.stringify(body) });

// --- types -------------------------------------------------------------------

export interface IntakeCandidateView {
  courseId: string;
  code: string | null;
  title: string;
  score: number;
  why: string[];
}

export interface IntakeProgrammeView {
  sourceId: string;
  programmeId: string;
  programmeName: string | null;
  courses: {
    code: string;
    name: string;
    semester: 'fall' | 'spring' | null;
    compulsory: boolean;
    ects: number | null;
    ogrBirimKod: number;
    dersKod: number;
    alreadyAdded: boolean;
  }[];
}

export interface IntakeResultView {
  /** Null when the address was a programme: nothing was stored, courses were offered instead. */
  documentId: string | null;
  filename: string;
  source: 'file' | 'url';
  url: string | null;
  state: 'filed' | 'needs_course' | 'stored' | 'needs_ocr' | 'catalogue';
  courseId: string | null;
  courseTitle: string | null;
  reason: string;
  candidates: IntakeCandidateView[];
  summary: {
    topicsCreated: number;
    assessmentsCreated: number;
    appliedFacts: number;
    proposedFacts: number;
    conflicts: unknown[];
  } | null;
  programme: IntakeProgrammeView | null;
  /** Catalogue courses the document names that are not in ATLAS yet. */
  catalogueMatches: {
    ogrBirimKod: number;
    dersKod: number;
    code: string;
    name: string;
    programme: string | null;
  }[];
  followUp: string[];
}

/** One course in the university-wide catalogue, as a search found it. */
export interface CatalogueHitView {
  ogrBirimKod: number;
  dersKod: number;
  code: string;
  name: string;
  nameEn: string | null;
  programme: string | null;
  path: string | null;
  alreadyAdded: boolean;
}

export interface DiscoveredCourseRow {
  code: string;
  name: string;
  semester: 'fall' | 'spring' | null;
  compulsory: boolean;
  ects: number | null;
  hours: { lecture: number; practice: number; lab: number };
  href: string | null;
  /** How the information package addresses this course: two of its own numbers. */
  ogrBirimKod: number;
  dersKod: number;
  alreadyAdded: boolean;
  /** "1. Yarıyıl", or the elective pool a course sits in. */
  group?: string;
}

export interface DiscoveryResult {
  sourceId: string;
  url: string;
  programmeId: string;
  programmeName: string | null;
  courses: DiscoveredCourseRow[];
  note: string;
}

/** One thing the hourly sweep turned up. `matched` is why it is on screen, in the syllabus's words. */
export interface FindView {
  id: string;
  kind: 'reading' | 'video' | 'course' | 'event';
  provider: string;
  title: string;
  url: string;
  author: string | null;
  summary: string | null;
  publishedAt: string | null;
  courseId: string | null;
  courseTitle: string | null;
  matched: string[];
  relevance: number;
  state: 'new' | 'saved' | 'hidden';
  foundAt: string;
}

export interface FeedView {
  kind: 'reading' | 'video' | 'course' | 'event';
  finds: FindView[];
  lastSweep: { at: string; fetched: number; added: number; line: string } | null;
  note: string;
  /** Courses with no weekly topics, which are matched on their name alone and say so. */
  coarse: string[];
}

export type LessonVerdict = 'got_it' | 'partly' | 'not';

export interface LessonVideoView {
  videoId: string;
  channelId: string;
  channel: string;
  title: string;
  url: string;
  minutes: number | null;
  favourite: boolean;
  verdict: LessonVerdict | null;
}

export interface LessonTeacherView {
  channelId: string;
  channel: string;
  favourite: boolean;
  videos: LessonVideoView[];
}

export interface LessonTopicView {
  topicId: string;
  title: string;
  weekNo: number | null;
  why: 'now' | 'next' | 'weak' | null;
  /** Best first, each with every video they have on the topic. */
  teachers: LessonTeacherView[];
}

export interface CourseLessonsView {
  courseId: string;
  code: string | null;
  title: string;
  teachable: boolean;
  now: LessonTopicView[];
  topics: LessonTopicView[];
  coverage: { channelId: string; name: string; favourite: boolean; covered: number; total: number }[];
  suggestions: { channelId: string; name: string; covered: number; total: number; favouritesCover: number; fills: string[] }[];
  setAside: { channelId: string; name: string; topicId: string | null; topic: string | null; reason: string | null }[];
}

export interface LessonsView {
  keyReady: boolean;
  favourites: { channelId: string; name: string; videos: number; syncedAt: string | null; mode: 'rss' | 'api' | null }[];
  rejected: { channelId: string; name: string; reason: string | null }[];
  courses: CourseLessonsView[];
  hiddenCourses: { courseId: string; title: string }[];
  lastSync: { at: string; line: string } | null;
}

export interface GapView {
  courseId: string;
  courseTitle: string;
  topicId: string;
  nodeId: string;
  title: string;
  weekNo: number | null;
  kind: 'untested' | 'weak' | 'slipping' | 'shaky';
  severity: number;
  mastery: number | null;
  evidence: string[];
  actions: { kind: 'test' | 'lesson' | 'concept' | 'book'; label: string; nodeId?: string; topicId?: string; url?: string; conceptKey?: string }[];
}

export interface CourseGapsView {
  courseId: string;
  code: string | null;
  title: string;
  taught: number;
  measured: number;
  nextExam: { title: string; at: string; weightPct: number | null; readiness: number | null; inScope: number } | null;
  gaps: GapView[];
  summary: string;
}

export interface CoachReview {
  headline: string;
  assessment: string;
  priorities: { what: string; why: string }[];
  today: string;
  encouragement: string;
  byRule: boolean;
}

export interface CoachNoteView {
  id: string;
  kind: 'weekly' | 'answer';
  at: string;
  question: string | null;
  review: CoachReview | null;
  answer: string | null;
  model: string | null;
}

export interface CoachView {
  review: CoachNoteView | null;
  answers: CoachNoteView[];
  gaps: { top: GapView[]; courses: CourseGapsView[] };
  week: {
    missionsDone: number;
    missionDays: number;
    meanCompletion: number | null;
    answers: number;
    answersRight: number;
    lessonTaps: { gotIt: number; partly: number; not: number };
    reflexAnswers: number;
    reflexRight: number;
    puzzlesSolved: number;
  };
  examsSoon: { course: string; title: string; at: string; weightPct: number | null; readiness: number | null }[];
}

export interface PathsView {
  courses: {
    courseId: string;
    course: string;
    classWeek: number;
    topics: { nodeId: string; title: string; weekNo: number | null; pathId: string | null; lessonTitle: string | null; steps: number; stars: number; plays: number; hasMaterial: boolean }[];
  }[];
  next: { nodeId: string; title: string; course: string } | null;
  ready: number;
  finished: number;
}

export interface LessonData {
  id: string;
  nodeId: string;
  title: string;
  hook: string;
  topic: string;
  course: string | null;
  stars: number;
  steps: import('@atlas/kernel/lesson-steps').LessonStep[];
}

export interface StatementBite {
  id: string;
  statement: string;
  truth: boolean;
  why: string | null;
  nodeId: string | null;
  topic: string | null;
  course: string | null;
}

export interface BitesToday {
  count: number;
  right: number;
  goal: number;
  entries: { kind: string; label: string; course: string | null; correct: boolean; at: string }[];
}

export interface BitePack {
  cards: CardRow[];
  statements: StatementBite[];
  reflex: ReflexSkillView[];
  today: BitesToday;
}

export interface ReflexSkillView {
  skill: ReflexSkill;
  courseId: string;
  label: string;
  course: string;
  reach: number;
  level: 1 | 2 | 3;
  answered: number;
  accuracy: number | null;
  medianMs: number | null;
}

export interface ComprehensionItemView {
  id: string;
  course: string;
  topic: string | null;
  title: string;
  statement: string;
  source: 'book' | 'notes' | 'ai';
  questions: { prompt: string }[];
}

export interface ProblemView {
  id: string;
  text: string;
  course: { id: string; title: string } | null;
  topic: { id: string; title: string; weekNo: number | null; nodeId: string | null } | null;
  method: string | null;
  hints: string[];
  hintsLeft: number;
  solution: string | null;
  lesson: { title: string; url: string; channel: string } | null;
  exercises: { label: string | null; page: number | null }[];
  note: string | null;
}

export interface NotesTopicProposal {
  weekNo: number | null;
  date: string;
  title: string;
  from: string;
  photos: number;
  named: boolean;
}

export type PuzzleSource = 'atlas' | 'atcoder' | 'puzzling' | 'math_se';
export type PuzzleDropReason = 'too_easy' | 'too_hard' | 'programming' | 'not_my_kind';

export interface PuzzleView {
  id: string;
  title: string;
  category: string;
  /** ATLAS's own puzzles: 1–3 stars. */
  difficulty: 1 | 2 | 3 | null;
  /** Found puzzles: on the Codeforces scale. */
  rating: number | null;
  ratingBasis: 'measured' | 'estimated' | null;
  source: PuzzleSource;
  sourceLabel: string;
  url: string | null;
  credit: string | null;
  text: string;
  original: string | null;
  cases: { ask: string; answer: string | null }[];
  state: 'open' | 'solved' | 'revealed';
  attempts: number;
  hints: string[];
  hintsLeft: number;
  lastAnswer: string | null;
  lastFeedback: string | null;
  answer: string | null;
  solution: string | null;
}

export interface PuzzlesView {
  today: PuzzleView | null;
  fresh: PuzzleView[];
  yours: PuzzleView[];
  classics: PuzzleView[];
  puzzles: PuzzleView[];
  solved: number;
  revealed: number;
  total: number;
  level: number;
  band: { min: number; max: number };
  feed: { at: string | null; line: string };
}

export type RejectReason = 'too_slow' | 'too_fast' | 'too_basic' | 'too_advanced' | 'not_my_style' | 'other';

export interface SweepView {
  fetched: number;
  found: number;
  added: number;
  courses: string[];
  problems: string[];
  line: string;
}

export interface AdoptionReportView {
  adopted: {
    code: string;
    courseId: string | null;
    topics: number;
    outcomes: number;
    resources: number;
    assessments: number;
    prerequisites: number;
    note: string;
  }[];
  line: string;
}

/** The term proposed from the university's academic calendar. */
export interface TermProposalView {
  university: string;
  name: string;
  kind: 'fall' | 'spring';
  startsOn: string;
  endsOn: string;
  week1StartsOn: string;
  classesEnd: string;
  examsStart: string;
  examsEnd: string;
  source: { title: string; url: string; scope: string };
}

export interface TermSourceView {
  termId: string;
  title: string;
  url: string;
  examsStart: string;
  examsEnd: string;
  confirmed: boolean;
}

export interface EndpointView {
  id: string;
  kind: 'openai_compatible' | 'openrouter';
  label: string;
  baseUrl: string;
  local: boolean;
  hasKey: boolean;
  models: string[];
}

export interface AiChoiceView {
  ready: boolean;
  declined: boolean;
  endpoints: EndpointView[];
}

export interface EndpointInput {
  kind: 'openai_compatible' | 'openrouter';
  label?: string;
  baseUrl?: string;
  apiKey?: string;
  models?: string[];
}

export interface AiStatusView {
  providers: { id: string; local: boolean }[];
  models: { provider: string; model: string; roles: string[] }[];
  canRead: boolean;
  canReason: boolean;
  smallOnly?: boolean;
  note: string | null;
}

export interface NoticeRow {
  id: string;
  kind: string;
  title: string;
  body: string | null;
  severity: 'info' | 'warning' | 'urgent';
  channel: 'in_app' | 'push';
  createdAt: string;
  sentAt: string | null;
  readAt: string | null;
  action: { view: string; id: string | null } | null;
  entityKind: string | null;
  entityId: string | null;
}

export interface InboxView {
  notices: NoticeRow[];
  unread: number;
}

export interface ReminderRow {
  id: string;
  entityKind: string;
  entityId: string;
  offsetMinutes: number;
  channel: 'in_app' | 'push';
  enabled: boolean;
}

export interface QuietHours {
  fromMinute: number;
  toMinute: number;
}

export interface RunwayStep {
  kind: 'cards' | 'check' | 'continue' | 'reread' | 'start' | 'task';
  title: string;
  detail: string;
  nodeId: string | null;
  taskId: string | null;
  course: string | null;
  mode: 'read' | 'test' | 'cards';
}

export interface RunwayTopic {
  nodeId: string;
  title: string;
  weekNo: number | null;
  state: 'learned' | 'reread' | 'checking' | 'reading' | 'practised' | 'untouched';
  scorePct: number | null;
}

export interface RunwayCourse {
  courseId: string;
  code: string | null;
  title: string;
  exempt: boolean;
  classWeek: number | null;
  weeks: { weekNo: number; state: 'learned' | 'started' | 'untouched'; topics: RunwayTopic[] }[];
  taughtTopics: number;
  learnedTopics: number;
  startedTopics: number;
  weeksOpen: number;
  nextExam: { title: string; at: string; daysAway: number } | null;
  undatedExams: string[];
  minutesNeeded: number;
  minutesPerDay: number | null;
  next: RunwayStep | null;
}

export interface Runway {
  courses: RunwayCourse[];
  steps: RunwayStep[];
  cards: { due: number; fresh: number };
  minutesNeeded: number;
  minutesPlanned: number;
  daysOfWork: number | null;
  undated: { course: string; title: string }[];
  today: { cards: number; answers: number; readings: number; recalls: number };
  streakDays: number;
}

export interface MissionTask {
  id: string;
  taskId: string | null;
  kind: string;
  title: string;
  objective: string;
  definitionOfDone: string;
  estMinutes: number;
  courseId: string | null;
  nodeId: string | null;
  tier: 'S' | 'A' | 'B' | 'C' | 'D';
  priority: number;
  why: string;
  isRepairStep: boolean;
  carryCount: number;
  state: string;
}

export interface Mission {
  date: string;
  tasks: MissionTask[];
  totalEstMinutes: number;
  capacityMinutes: number;
  completedCount: number;
  completionPct: number;
  needsDecision: { id: string; title: string; carryCount: number; reason: string }[];
  summary: string;
}

export interface MatchPair { id: string; prompt: string; answer: string; nodeId: string | null; course: string | null }
export interface GapItem { id: string; sentence: string; term: string; choices: string[]; why: string | null; nodeId: string | null; topic: string | null; course: string | null }
export interface BlitzItem { id: string; statement: string; truth: boolean; why: string | null; nodeId: string | null; course: string | null }
export interface GamePack { courses: { id: string; name: string }[]; pairs: MatchPair[]; gaps: GapItem[]; blitz: BlitzItem[] }
export interface UseTermAnswer { verdict: 'right' | 'almost' | 'wrong'; note: string; example: string | null }
export type HabitKey = 'read' | 'cards' | 'lesson' | 'play' | 'gym' | 'practice' | 'recall';
export interface HabitRow { key: HabitKey; counts: number[]; consistency: number; streak: number; best: number; total: number }
export interface StudyInsights { days: string[]; habits: HabitRow[]; daily: number[]; consistency: number; before: number; after: number; streak: number; best: number }

export interface Dashboard {
  today: string;
  academicState: {
    currentWeek: number;
    actualProgressWeek: number;
    deltaWeeks: number;
    status: string;
    coverage: number;
    weeksRemaining: number;
    summary: string;
  } | null;
  mission: Mission | null;
  courseCount: number;
  criticalWeaknesses: { nodeId: string; label: string; courseId: string | null; tier: string; score: number; reason: string }[];
  upcomingAssessments: { id: string; title: string; courseId: string; course: string | null; scheduledAt: string; daysAway: number }[];
  undatedAssessments: { id: string; title: string; courseId: string; course: string | null }[];
  reviewsDue: number;
  openRepairs: { id: string; targetLabel: string; prerequisiteLabel: string; state: string }[];
  level: { level: number; xpTotal: number; xpIntoLevel: number; xpToNext: number; title: string };
  trend: { deltaAvg: number; samples: number };
  warnings: string[];
}

export interface Course {
  id: string;
  code: string | null;
  title: string;
  instructor: string | null;
  ects: number | null;
  color: string | null;
  priorityWeight: number;
  /** False for a course the student is exempt from attending: shown, but gives way on a clash. */
  attendanceRequired: boolean;
  archived: boolean;
}

// --- flashcards --------------------------------------------------------------

export type CardRating = 'again' | 'hard' | 'good' | 'easy';
export type CardOrigin = 'clip' | 'quote' | 'image' | 'note' | 'manual';

export interface CardMask {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface CardStats {
  total: number;
  byState: Record<string, number>;
  forecast: { date: string; due: number }[];
  retention: { remembered: number; answers: number; pct: number | null };
  reviewedToday: number;
  streakDays: number;
  leeches: { id: string; front: string; lapses: number; courseLabel: string | null }[];
}

export interface CardRow {
  id: string;
  front: string;
  back: string;
  origin: CardOrigin;
  courseId: string | null;
  courseLabel: string | null;
  nodeId: string | null;
  nodeLabel: string | null;
  sourceDocumentId: string | null;
  sourceFilename: string | null;
  sourcePage: number | null;
  state: string;
  dueAt: string | null;
  reps: number;
  lapses: number;
  intervalDays: number;
  createdAt: string;
  masks: CardMask[];
  /** Where on its source page it came from, as fractions of the page. */
  sourceRect: CardMask | null;
  preview: Record<CardRating, string>;
}

/** A box on a page that is already a card. */
export interface CardMark {
  cardId: string;
  page: number;
  rect: CardMask;
  front: string;
  origin: CardOrigin;
}

export interface TopicSummaryView {
  nodeId: string;
  title: string | null;
  course: string | null;
  text: string | null;
  madeAt: string | null;
  stale: boolean;
  hasMaterial: boolean;
}

export interface CardDeck {
  courseId: string | null;
  courseLabel: string;
  nodeId: string | null;
  nodeLabel: string | null;
  total: number;
  due: number;
  fresh: number;
  suspended: number;
}

/** What a new card is made from, before its front is written. */
export interface SearchHit {
  kind: 'topic' | 'note' | 'file' | 'page' | 'card';
  id: string;
  title: string;
  detail: string;
  nodeId: string | null;
  documentId: string | null;
  page: number | null;
}

export type MistakeCause = 'strategy' | 'recall_failure' | 'calculation' | 'conceptual' | 'misread_question' | 'time_pressure' | 'careless';

export interface Mistake {
  attemptId: string;
  questionId: string;
  nodeId: string;
  topic: string;
  courseId: string | null;
  course: string | null;
  at: string;
  prompt: string;
  kind: string;
  response: string | null;
  scorePct: number;
  note: string | null;
  answerKey: string | null;
  past: string | null;
  cause: MistakeCause | null;
  status: 'open' | 'fixed';
  variantWaiting: boolean;
}

export interface PracticeData {
  mistakes: Mistake[];
  open: number;
  fixed: number;
  byCause: Record<string, number>;
  courses: { courseId: string; label: string; title: string; weeks: number; topics: number; ready: number; openMistakes: number }[];
  /** Expected − got, in points, over the last papers where a mark was guessed first. */
  calibration: { papers: number; gap: number } | null;
}

export interface WebGraphData {
  nodes: { id: string; kind: 'course' | 'topic' | 'note'; label: string; courseId: string | null; course: string | null; weekNo: number | null; state: 'learned' | 'started' | 'untouched' | null; cards: number }[];
  edges: { from: string; to: string; kind: 'course' | 'prerequisite' | 'note-topic' | 'note-note' }[];
  courses: { id: string; label: string; title: string }[];
}

export interface HarvestView {
  topics: { nodeId: string; title: string; courseId: string; course: string; weekNo: number | null; pending: boolean; cards: number; lastAt: string | null; lastOutcome: string | null }[];
  pending: number;
  made: number;
  inDeck: number;
  thisWeek: { course: string; weekNo: number }[];
}

export interface Quest {
  id: string;
  key: string;
  kind: 'cards' | 'step' | 'recall' | 'practice' | 'gym' | 'lesson' | 'bites';
  title: string;
  detail: string | null;
  target: number;
  progress: number;
  done: boolean;
  xp: number;
  action: { view: string; nodeId: string | null; mode: 'read' | 'test' | null };
}

/** The record set against the fear of failing (services/courage.ts). */
export interface Courage {
  comebacks: number;
  recent: { topic: string; course: string | null; tries: number; learnedAt: string }[];
  checksPassed: number;
  rightAnswers: number;
}

/** The week against yourself, and how it was studied (services/week-race.ts). */
export interface WeekRace {
  weekStart: string;
  score: number;
  parts: { answers: number; cards: number; bites: number; lessons: number; pages: number };
  ghost: number;
  lastWeek: number;
  best: number;
  usual: number | null;
  weeks: number[];
  method: {
    readMinutes: number;
    recallMinutes: number;
    pages: number;
    share: number | null;
    verdict: 'early' | 'reading' | 'close' | 'good';
  };
}

export interface QuestBoard {
  date: string;
  quests: Quest[];
  done: number;
  total: number;
  xpToday: number;
  chest: { xp: number; opened: boolean };
  streakDays: number;
  boss: { course: string; title: string; at: string; daysAway: number; hp: number; maxHp: number; minutesPerDay: number | null } | null;
  justDone: string[];
}

export interface GradeLine {
  assessmentId: string;
  title: string;
  kind: string;
  weightPct: number | null;
  scheduledAt: string | null;
  points: number | null;
  maxPoints: number | null;
  pct: number | null;
}

export interface CourseStanding {
  courseId: string;
  code: string | null;
  title: string;
  lines: GradeLine[];
  weightTotal: number;
  weightGraded: number;
  weightLeft: number;
  earned: number;
  averagePct: number | null;
  needs: { target: number; needPct: number | null; state: 'secured' | 'possible' | 'out_of_reach' | 'unknown' }[];
  note: string | null;
}

export interface RecallEntry {
  id: string;
  nodeId: string;
  topic: string;
  course: string | null;
  written: string;
  writtenAt: string;
  coveredPct: number | null;
  ideas: { idea: string; state: 'have' | 'partly' | 'missing' }[];
  wrong: string[];
  grounded: boolean;
  marked: boolean;
}

export interface RecallTopic {
  nodeId: string;
  title: string;
  courseId: string;
  course: string;
  weekNo: number | null;
  daysSince: number;
  lastRecallAt: string | null;
  lastCoveredPct: number | null;
}

export interface RecallData {
  topics: RecallTopic[];
  recent: RecallEntry[];
}

export interface CardDraft {
  /** A front already known — a missed question's own words. */
  front?: string;
  back: string;
  backText?: string | null;
  origin: CardOrigin;
  courseId?: string | null;
  nodeId?: string | null;
  sourceDocumentId?: string | null;
  sourcePage?: number | null;
  /** The box on that page, as fractions of it. */
  sourceRect?: CardMask | null;
}

export interface Topic {
  id: string;
  title: string;
  weekNo: number | null;
  nodeId: string | null;
}

export interface Assessment {
  id: string;
  courseId: string;
  title: string;
  kind: string;
  weightPct: number | null;
  scheduledAt: string | null;
  isDateConfirmed: boolean;
  durationMin: number | null;
}

export interface Readiness {
  assessmentId: string;
  assessmentTitle: string;
  conceptual: number;
  recall: number;
  application: number;
  hardProblems: number;
  transfer: number;
  retention: number;
  overall: number;
  coverage: number;
  risk: 'low' | 'moderate' | 'high' | 'critical';
  daysRemaining: number | null;
  weakest: { nodeId: string; label: string; score: number }[];
  summary: string;
}

export interface AttemptResult {
  attemptId: string;
  masteryBefore: number;
  masteryAfter: number;
  masteryApplied: boolean;
  tier: string;
  tierChanged: boolean;
  nextReviewInDays: number | null;
  errorType: string | null;
  repairOpened: { targetNodeId: string; prerequisiteNodeId: string } | null;
  repairEscalation: string | null;
  xpAwarded: number;
  level: number;
  explanation: string;
}

export interface BackupList {
  dataDir: string;
  exportDir: string;
  backups: { file: string; createdAt: string; byteSize: number; kind: string; eventHead: number }[];
}

export interface ImportResult {
  ingest: {
    documentId: string;
    kind: string;
    title: string | null;
    pageCount: number;
    chunkCount: number;
    characters: number;
    pagesNeedingOcr: number[];
    state: string;
    note: string | null;
  };
  extracted: boolean;
  extractionNote: string | null;
  proposedFacts: number;
  appliedFacts: number;
  topicsCreated: number;
  assessmentsCreated: number;
  conflicts: { field: string; summary: string; candidates: { value: unknown; source: string | null }[] }[];
  uncertainties: string[];
}

export interface OcrUncertainLine {
  text: string;
  alternative: string | null;
  agreement: number;
}

export interface OcrPageStatus {
  pageNo: number;
  state: 'has_text' | 'transcribed' | 'unreadable' | 'pending';
  confidence: number | null;
  trusted: boolean;
  characters: number;
  problems: string[];
  notes: string[];
  uncertainLines: OcrUncertainLine[];
  extraLines: string[];
  hasImage: boolean;
  model: string | null;
}

export interface OcrProgress {
  documentId: string;
  filename: string;
  documentState: string;
  totalPages: number;
  pagesDone: number;
  pagesPending: number;
  pages: OcrPageStatus[];
  more: boolean;
  extraction: {
    extracted: boolean;
    extractionNote: string | null;
    proposedFacts: number;
    appliedFacts: number;
    topicsCreated: number;
    assessmentsCreated: number;
    uncertainties: string[];
  } | null;
  note: string | null;
}

export interface Achievement {
  key: string;
  name: string;
  description: string;
  kind: 'permanent' | 'maintainable' | 'hidden';
  xp: number;
  value: number;
  target: number;
  progress: number;
  state: 'locked' | 'earned' | 'lost';
  change: 'earned' | 'lost' | 'held' | 'none';
  bestValue: number;
  timesEarned: number;
  rationale: { summary: string; factors: { name: string; value: number; weight: number; contribution: number }[] };
}

export interface AchievementView {
  earned: Achievement[];
  lost: Achievement[];
  inProgress: Achievement[];
  xpAwarded: number;
  note: string;
}

export interface Ladder {
  nodeId: string;
  label: string;
  stage: string;
  targetLevel: string;
  consecutiveFailures: number;
  lastReason: string | null;
  lastMovedAt: string | null;
  rung: number;
  rungs: number;
  history: { from: string; to: string; moved: string; reason: string; at: string }[];
  summary: string;
}

export interface MethodSuggestion {
  nodeId: string;
  label: string;
  method: string;
  name: string;
  description: string;
  basis: 'measured' | 'default' | 'exploring';
  trials: number;
  expected: number | null;
  interval: [number, number] | null;
  context: string;
  names: Record<string, string>;
  ranking: { method: string; trials: number; expected: number; interval: [number, number]; measured: boolean }[];
  rationale: { summary: string; factors: { name: string; value: number; weight: number; contribution: number }[] };
}

export interface MethodTrial {
  id: string;
  method: string;
  nodeId: string;
  context: string;
  preMastery: number;
  postMastery: number | null;
  retentionAt7d: number | null;
  outcome: number | null;
  startedAt: string;
  endedAt: string | null;
}

export interface MethodReport {
  rows: {
    method: string;
    name: string;
    context: string;
    trials: number;
    expected: number;
    interval: [number, number];
    meanGain: number;
    meanRetention: number;
    measured: boolean;
  }[];
  totalTrials: number;
  measuredContexts: number;
  note: string;
}

export interface GraphNode {
  id: string;
  label: string;
  courseId: string | null;
  mastery: number;
  hasEvidence: boolean;
  tier: string | null;
  layer: number;
  row: number;
  unblocks: number;
  state: 'mastered' | 'ready' | 'blocked' | 'untouched';
}

export interface GraphView {
  nodes: GraphNode[];
  edges: { from: string; to: string; met: boolean }[];
  layerCount: number;
  widest: number;
  ready: { nodeId: string; label: string; mastery: number; unblocks: number }[];
  isolated: string[];
  cycles: string[][];
  depth: number;
  note: string | null;
}

export interface TopicRoute {
  nodeId: string;
  label: string;
  mastery: number;
  blockers: { nodeId: string; label: string; mastery: number; distance: number }[];
  route: { nodeId: string; label: string; mastery: number }[];
  unblocks: { nodeId: string; label: string }[];
  summary: string;
}

export interface ExamRules {
  timed: boolean;
  allowNavigation: boolean;
  allowFlagging: boolean;
  allowHints: boolean;
  allowAiHelp: boolean;
  revealAnswers: 'never' | 'after_submit';
}

export type CaptureStateView = 'queued' | 'reading' | 'sorted' | 'needs_you' | 'failed';

export interface CaptureView {
  id: string;
  batchId: string;
  documentId: string;
  filename: string;
  origin: 'desk' | 'phone';
  state: CaptureStateView;
  kind: 'notes' | 'announcement' | 'timetable' | 'exam_paper' | 'book_page' | 'other' | null;
  capturedAt: string | null;
  captureBasis: 'camera' | 'photo_data' | 'filename' | 'uploaded' | null;
  courseId: string | null;
  courseTitle: string | null;
  courseBasis: string | null;
  weekNo: number | null;
  topicTitle: string | null;
  reason: string | null;
  error: string | null;
  proposal: {
    meetings: {
      code: string;
      courseId: string | null;
      courseTitle: string | null;
      weekday: number;
      startMinute: number;
      endMinute: number;
      room: string | null;
      kind: string;
      online: boolean;
    }[];
    note: string | null;
  } | null;
  receivedAt: string;
}

export interface CaptureBatchView {
  batchId: string;
  files: { filename: string; outcome: 'queued' | 'duplicate' | 'refused'; captureId: string | null; why: string | null }[];
  queued: number;
  duplicates: number;
  refused: number;
  line: string;
}

export interface PastQuestionView {
  id: string;
  questionId: string;
  courseId: string;
  nodeId: string | null;
  topicTitle: string | null;
  weekNo: number | null;
  prompt: string;
  answerKey: string | null;
  kind: string;
  level: string;
  assessmentLabel: string;
  assessmentKind: string | null;
  askedYear: number | null;
  askedOn: string | null;
  scope: string | null;
  documentId: string | null;
  pageNo: number | null;
  sourceKind: 'exam' | 'practice' | 'homework' | 'example';
  attempts: number;
}

export interface PastQuestionInput {
  courseId: string;
  nodeId?: string | null;
  prompt: string;
  answerKey?: string | null;
  assessmentLabel: string;
  assessmentKind?: string | null;
  askedYear?: number | null;
  scope?: string | null;
  sourceKind?: 'exam' | 'practice' | 'homework' | 'example';
}

export interface ExamQuestion {
  ord: number;
  questionId: string;
  topic: string;
  nodeId: string;
  kind: string;
  level: string;
  points: number;
  prompt: string;
  options: { id: string; ord: number; text: string }[];
  responseText: string | null;
  responseOptionId: string | null;
  flagged: boolean;
  answered: boolean;
  score: number | null;
  gradedBy: string | null;
  graderNote: string | null;
  answerKey: string | null;
  expectedSteps: string[];
  /** Set when the statement is the book's own exercise, with the page it is printed on. */
  fromBook: { documentId: string; page: number } | null;
  /** "Quiz 1 2029" when this question was really set before. */
  past?: string | null;
}

export interface ExamAnalysis {
  topics: { nodeId: string; label: string; earned: number; possible: number; pct: number }[];
  levels: { level: string; earned: number; possible: number; pct: number }[];
  time: { totalMin: number; allowedMin: number; overranOn: number; unansweredAtEnd: number };
  weakest: { nodeId: string; label: string; pct: number }[];
  verdict: string;
  strategy: {
    perQuestion: { ord: number; points: number; minutes: number; budgetMin: number; pct: number | null; answered: boolean; pace: 'quick' | 'on_time' | 'slow' | 'stuck' | 'blank' }[];
    minutesPerPoint: number | null;
    advice: string[];
    order: number[];
  };
}

export interface ExamSession {
  id: string;
  courseId: string;
  courseTitle: string;
  mode: string;
  state: string;
  startedAt: string;
  deadlineAt: string | null;
  secondsRemaining: number | null;
  durationMin: number;
  rules: ExamRules;
  questions: ExamQuestion[];
  totalPoints: number;
  answeredCount: number;
  plannedCount: number;
  coverage: number;
  note: string | null;
  /** The mark guessed before marking, out of a hundred. */
  expectedPct?: number | null;
  /** Present once the paper has been handed in. */
  scored?: number;
  outOf?: number;
  pct?: number | null;
  unmarked?: number;
  analysis?: ExamAnalysis;
}

export interface ExamSummary {
  id: string;
  courseId: string;
  mode: string;
  state: string;
  startedAt: string;
  endedAt: string | null;
  pct: number | null;
  questionCount: number;
}

export interface DocumentRow {
  id: string;
  filename: string;
  mime: string;
  byteSize: number;
  pageCount: number | null;
  state: string;
  error: string | null;
  courseId: string | null;
  uri: string | null;
  /** What the document is to its course; null until said. */
  role: DocumentRole | null;
  createdAt: string;
  /** Came in with the class photos (it is under Class notes too). */
  fromPhotos?: boolean;
  /** Notes written by hand: every page is read from its picture. */
  handwritten?: boolean;
  /** Another document holds exactly the same file: its id. */
  sameFileAs?: string | null;
}

export type DocumentRole = 'book' | 'lecturer_notes' | 'past_paper' | 'student_notes' | 'other';

/** Each course's weeks and what is filed under them (services/file-coverage.ts). */
export interface CourseWeeks {
  courseId: string;
  classWeek: number;
  weeks: { weekNo: number; topics: number; photos: number; notes: number; reached: boolean }[];
}

// --- studying ----------------------------------------------------------------

export interface StudyReadingRow {
  documentId: string;
  filename: string;
  pageCount: number;
  firstPage: number;
  lastPage: number;
  bestPage: number;
  chosenBy: 'atlas' | 'student';
  why: string;
  role: DocumentRole | null;
  /** The whole reading in order, when it runs across files; one part otherwise. */
  parts?: { documentId: string; filename: string; firstPage: number; lastPage: number }[];
}

export interface ReadingSourceRow {
  documentId: string;
  filename: string;
  role: DocumentRole | null;
  firstPage: number;
  lastPage: number;
  why: string;
  current: boolean;
}

export interface StudyCheckRow {
  ord: number;
  questionId: string;
  prompt: string;
  kind: string;
  level: string;
  estMinutes: number;
  options: { id: string; ord: number; text: string }[];
  /** The options chosen: any number of them. */
  optionIds: string[];
  /** A true-or-false block: the verdict given on each statement, by its id. */
  verdicts: Record<string, boolean>;
  responseText: string | null;
  selfConfidence: number | null;
  answered: boolean;
  score: number | null;
  gradedBy: string | null;
  graderNote: string | null;
  missedStep: number | null;
  answerKey: string | null;
  expectedSteps: string[];
  /** A textbook exercise: the page it is printed on, to look at while answering. */
  fromBook: { documentId: string; page: number } | null;
}

export interface StudySession {
  id: string;
  nodeId: string;
  label: string;
  courseId: string | null;
  courseTitle: string | null;
  taskId: string | null;
  state: 'reading' | 'checking' | 'done' | 'abandoned';
  reading: StudyReadingRow | null;
  readingNote: string | null;
  minutesRead: number;
  pagesRead: number;
  level: string;
  ladderReason: string;
  checks: StudyCheckRow[];
  score: number | null;
  outOf: number | null;
  verdict: string | null;
  startedAt: string;
  /** How many of the check's questions were met before it. */
  repeats: number;
  /** What the check could not get: fewer questions than asked, and why. */
  checkNote?: string | null;
  /** Whether the topic's last check was passed; `reread` means the reading comes first. */
  gate: { state: 'learned' | 'reread'; scorePct: number | null; reason: string | null } | null;
}

export interface StudyResultView {
  session: StudySession;
  evidence: {
    ord: number;
    score: number;
    masteryBefore: number;
    masteryAfter: number;
    applied: boolean;
    explanation: string;
  }[];
  masteryBefore: number;
  masteryAfter: number;
  xpAwarded: number;
  stage: { stage: string; previous: string; moved: string; targetLevel: string; reason: string } | null;
  repairOpened: boolean;
  gate: { passed: boolean; scorePct: number; reason: string } | null;
}

export interface PaceTopicView {
  id: string;
  nodeId: string | null;
  title: string;
  weekNo: number | null;
}

export interface CoursePaceView {
  courseId: string;
  code: string | null;
  title: string;
  calendarWeek: number | null;
  catalogueTopic: PaceTopicView | null;
  notesTopic: PaceTopicView | null;
  lastNotesAt: string | null;
  classWeek: number | null;
  behindBy: number | null;
  nextClass: { startsAt: string; title: string; location: string | null } | null;
  nextTopic: (PaceTopicView & { why: string }) | null;
  notesMode: NotesModeView;
  line: string;
}

export interface NotesModeView {
  setting: 'auto' | 'notes' | 'catalogue';
  mode: 'notes' | 'catalogue';
  why: string;
}

export interface KeyPointView {
  id: string;
  text: string;
  quote?: string | null;
}

export interface IntelView {
  id: string;
  courseId: string;
  courseTitle: string;
  kind: 'must_know' | 'homework' | 'scope' | 'excludes' | 'format' | 'weight' | 'cancelled' | 'date' | 'cleanup';
  text: string;
  quote: string | null;
  state: 'applied' | 'proposed' | 'dismissed' | 'noted';
  origin: 'rule' | 'ai' | 'student';
  assessment: { id: string; title: string } | null;
  topic: { id: string; title: string; weekNo: number | null } | null;
  source: { captureId: string | null; documentId: string | null; filename: string | null } | null;
  effect: string;
  createdAt: string;
}

export interface ConceptDefinitionView {
  text: string;
  label: string | null;
  origin: 'book' | 'notes';
  documentId: string | null;
  filename: string | null;
  page: number | null;
}

export interface ConceptView {
  key: string;
  name: string;
  state: 'unchecked' | 'known' | 'unknown' | 'taught';
  why: string;
  definitions: ConceptDefinitionView[];
  examples: string[];
  lesson: { plain: string | null; example: string | null; check: { prompt: string; answer: string } | null; model: string | null } | null;
}

export interface PrimerView {
  courseId: string;
  concepts: ConceptView[];
  ready: boolean;
}

export interface ConceptCheckView {
  concept: ConceptView;
  correct: boolean | null;
  feedback: string | null;
}

export interface BookExerciseView {
  id: string;
  questionId: string;
  label: string | null;
  section: string | null;
  page: number | null;
  documentId: string;
  filename: string;
  prompt: string;
  topic: { id: string; title: string; weekNo: number | null } | null;
  likeness: number;
  why: string | null;
  form: string | null;
  concepts: { key: string; name: string; state: string }[];
}

export interface BooksView {
  shelf: {
    uploaded: { documentId: string; filename: string; pages: number; inCatalogue: boolean }[];
    recommended: { title: string; documentId: string | null }[];
  };
  scope: { assessment: { id: string; title: string } | null; reason: string; topics: { id: string; title: string; weekNo: number | null }[] };
  exercises: BookExerciseView[];
}

export interface PracticeMarkedView {
  score: number | null;
  note: string | null;
  gradedBy: string;
  answerKey: string | null;
  masteryAfter: number | null;
}

export interface TopicMaterialView {
  id: string;
  kind: 'book_pages' | 'link' | 'document';
  documentId: string | null;
  filename: string | null;
  pageFrom: number | null;
  pageTo: number | null;
  url: string | null;
  title: string;
  origin: 'student' | 'atlas';
  why: string | null;
}

export interface TopicNoteView {
  captureId: string;
  documentId: string;
  filename: string;
  weekNo: number | null;
  capturedAt: string | null;
  kind: string | null;
  match: 'topic' | 'week';
  text: string;
}

export interface VideoPickView {
  videoId: string;
  url: string;
  title: string;
  channel: string;
  why: string;
  score: number;
}

export interface NodeMaterialsView {
  topicId: string | null;
  materials: TopicMaterialView[];
  notes: TopicNoteView[];
  videos: VideoPickView[];
  keyPoints: KeyPointView[];
}

export interface PrepareItemView {
  pace: CoursePaceView;
  pages: { documentId: string; firstPage: number; lastPage: number; origin: 'student' | 'atlas'; why: string | null } | null;
  materials: TopicMaterialView[];
  notes: (Omit<TopicNoteView, 'text'> & { excerpt: string })[];
  videos: VideoPickView[];
  gate: { state: 'learned' | 'reread'; scorePct: number | null; reason: string | null } | null;
  keyPoints: KeyPointView[];
}

export interface InsightView {
  id: string;
  instructorId: string;
  courseCode: string | null;
  kind: string;
  text: string;
  origin: 'student' | 'ai';
  confidence: number;
  createdAt: string;
}

/** Which of the student's cloud keys the phone may carry, to use away from home. */
export interface PhoneAiChoiceView {
  endpoints: { id: string; label: string; kind: string; onPhone: boolean }[];
}

/** What the phone gets, sealed, to use the AI on its own (phone-ai.ts). */
export interface PhoneAiConfigView {
  endpoints: { id: string; kind: 'openai_compatible' | 'openrouter'; label: string; baseUrl: string; apiKey: string; models: string[] }[];
  allowPaid: boolean;
  monthlyUsdLeft: number;
  /** The student's own name, taken out on the phone before a request leaves it. */
  personalNames?: string[];
}

/** A topic the phone studies away from home, with its sources (names taken out). */
export interface AwayTopicView {
  nodeId: string;
  title: string;
  courseId: string;
  course: string;
  weekNo: number | null;
  material: string | null;
}

export interface AwayPackView {
  generatedAt: string;
  topics: AwayTopicView[];
  scrub: Record<string, string[]>;
}

export interface InstructorView {
  id: string;
  name: string;
  nickname: string | null;
  courses: { courseId: string; code: string | null; title: string; role: string }[];
  insights: InsightView[];
}

export interface PredictedQuestionView {
  id: string;
  questionId: string;
  ord: number;
  prompt: string;
  answerKey: string | null;
  topic: string;
  weekNo: number | null;
  level: string;
  estMinutes: number;
  likelihood: number;
  why: string | null;
  basedOn: string[];
}

export interface PredictionView {
  id: string;
  courseId: string;
  courseTitle: string;
  assessment: { id: string; title: string; scheduledAt: string | null } | null;
  scope: { title: string; weekNo: number | null }[];
  summary: string | null;
  basis: 'ai' | 'bank';
  model: string | null;
  durationMin: number;
  createdAt: string;
  questions: PredictedQuestionView[];
}

export interface FocusMusicView {
  embedUrl: string;
  openUrl: string;
  title: string;
  mine: boolean;
  weekly: { embedUrl: string; openUrl: string; title: string };
}

export interface DeletedEntry {
  key: string;
  at: string;
  head: { kind: string; id: string; label: string };
  more: number;
}

export interface TutorReply {
  answer: string;
  pointsAt: string | null;
  groundedOnPage: number | null;
  model: string | null;
  ranLocally: boolean;
  /** Answered by the best model free, not one that measured well: to be checked against the notes. */
  weaker?: boolean;
}

export interface ReadingOption {
  documentId: string;
  filename: string;
  firstPage: number;
  lastPage: number;
  why: string;
}

export interface NoteRow {
  id: string;
  title: string;
  slug: string;
  body: string;
  courseId: string | null;
  nodeId: string | null;
  pinned: boolean;
  stub: string;
  tags: string[];
  /** The line a search matched on, when this note came back from a search. */
  match: string | null;
  updatedAt: string;
}

export interface NoteAnchorRow {
  id: string;
  noteId: string;
  documentId: string;
  pageNo: number;
  kind: 'quote' | 'clip' | 'page';
  quote: string | null;
  rect: { x: number; y: number; width: number; height: number } | null;
  mediaAssetId: string | null;
}

export interface NoteDetailRow extends NoteRow {
  backlinks: { id: string; title: string; label: string; context: string | null }[];
  outbound: { slug: string; id: string | null; label: string }[];
  /** Notes that talk about this one without linking to it. */
  unlinked: { id: string; title: string; context: string }[];
  anchors: NoteAnchorRow[];
}

export interface SavedNoteRow extends NoteRow {
  /** How many other notes had their links rewritten because this one was renamed. */
  relinked: number;
}

export interface NoteGraphView {
  nodes: {
    id: string;
    slug: string;
    title: string;
    existing: boolean;
    tags: string[];
    degree: number;
  }[];
  edges: { fromId: string; fromSlug: string; toSlug: string; toId: string | null; label: string }[];
  orphans: { id: string; title: string; slug: string }[];
  wanted: { slug: string; label: string; referencedBy: string[] }[];
  rationale: { summary: string };
}

export interface PairedDeviceRow {
  id: string;
  name: string;
  platform: string;
  lastSeenAt: string | null;
  createdAt: string;
}

export interface TagCountRow {
  tag: string;
  label: string;
  count: number;
}

export interface NoteCoverage {
  readNotPractised: { nodeId: string; notes: number; mastery: number }[];
  practisedNotWritten: { nodeId: string; notes: number; mastery: number }[];
  rationale: { summary: string };
}

export interface ConflictRow {
  id: string;
  field: string;
  subjectKind: string;
  candidates: {
    factId: string;
    value: unknown;
    source: string | null;
    pageNo: number | null;
    confidence: number;
  }[];
}

/**
 * Upload as multipart rather than base64 JSON: a 20 MB PDF becomes 27 MB of base64 and would
 * blow any sane request-body limit. The browser sets its own multipart boundary, so the
 * content-type header must be left alone here.
 */
async function upload<T>(path: string, form: FormData): Promise<T> {
  const response = await sendRaw(path, { method: 'POST', body: form });
  if (!response.ok) {
    let kind = 'error';
    let message = `${response.status} ${response.statusText}`;
    try {
      const body = (await response.json()) as { error?: string; message?: string };
      kind = body.error ?? kind;
      message = body.message ?? message;
    } catch {
      // Non-JSON error body; the status line is all we have.
    }
    throw new ApiError(response.status, kind, message);
  }
  return (await response.json()) as T;
}

// --- endpoints ---------------------------------------------------------------


// --- travel, timetable and the shape of a day (§13, §14) ---------------------

export interface Home {
  label: string;
  address: string | null;
  latitude: number | null;
  longitude: number | null;
  mode: 'walk' | 'cycle' | 'drive' | 'transit' | 'rideshare';
  hasCoordinates: boolean;
}

export interface CampusLocation {
  id: string;
  name: string;
  building: string | null;
  room: string | null;
  address: string | null;
  latitude: number | null;
  longitude: number | null;
}

export interface ClassMeeting {
  id: string;
  courseId: string;
  kind: string;
  weekday: number;
  startMinute: number;
  endMinute: number;
  locationId: string | null;
  instructor: string | null;
  startsOn: string | null;
  endsOn: string | null;
  online: boolean;
}

/** Freshness is carried all the way to the screen on purpose (§13). */
export type Freshness = 'live' | 'scheduled' | 'estimated' | 'unknown';

export interface Departure {
  arriveBy: string;
  targetArrivalAt: string;
  departAt: string;
  wakeAt: string;
  travel: { minutes: number; marginMinutes: number; allowMinutes: number; freshness: Freshness };
  bufferMinutes: number;
  prepMinutes: number;
  totalMinutes: number;
  freshness: Freshness;
  status: 'ok' | 'prep_squeezed' | 'leave_now' | 'late';
  lateByMinutes: number;
  rationale: { summary: string };
}

export interface DayView {
  date: string;
  home: Home | null;
  commitments: {
    id: string;
    kind: 'class' | 'exam' | 'other';
    title: string;
    courseId: string | null;
    startsAt: string;
    endsAt: string;
    locationId: string | null;
    locationLabel: string | null;
    /** Where it is defined: a timetable row, an assessment, or an event put in the calendar. */
    origin: 'meeting' | 'assessment' | 'event';
    /** The colour the student painted an event of their own. */
    colour?: EventColour | null;
    attendanceRequired: boolean;
    online: boolean;
    /** An optional class that clashes with something that is not: what gets the slot. */
    yieldsTo: string | null;
  }[];
  shape: {
    trips: {
      toCommitmentId: string | null;
      title: string;
      departAt: string;
      arriveAt: string;
      travel: { minutes: number; marginMinutes: number; allowMinutes: number; freshness: Freshness };
    }[];
    conflicts: { kind: string; firstId: string; secondId: string; shortByMinutes: number; detail: string }[];
    studyWindows: { startsAt: string; endsAt: string; minutes: number; place: 'home' | 'campus' }[];
    committedMinutes: number;
    travelMinutes: number;
    prepMinutes: number;
    awayMinutes: number;
    availableMinutes: number;
    capacityMinutes: number;
    fatigueMinutes: number;
    effectiveCapacityMinutes: number;
    reviewableMinutes: number;
    unknownJourneys: number;
    worstFreshness: Freshness;
    rationale: { summary: string };
  };
  departure: Departure | null;
  note: string;
}

/** The colours an event of the student's own may be painted (named; the calendar picks the shade). */
export const EVENT_COLOURS = ['red', 'orange', 'yellow', 'green', 'teal', 'blue', 'purple', 'pink', 'grey'] as const;
export type EventColour = (typeof EVENT_COLOURS)[number];

export interface CalendarEventView {
  id: string;
  kind: 'personal' | 'holiday';
  title: string;
  startsAt: string;
  endsAt: string | null;
  allDay: boolean;
  locationId: string | null;
  courseId: string | null;
  description: string | null;
  colour?: EventColour | null;
}

export interface CalendarEventInput {
  title: string;
  kind: 'personal' | 'holiday';
  startsAt: string;
  endsAt: string | null;
  allDay: boolean;
  locationId: string | null;
  courseId: string | null;
  description: string | null;
  colour?: EventColour | null;
}

export interface CalendarRangeView {
  from: string;
  days: DayView[];
  events: CalendarEventView[];
  today: string;
}

export interface WeekDay {
  date: string;
  commitments: number;
  committedMinutes: number;
  travelMinutes: number;
  effectiveMinutes: number;
  conflicts: number;
  wakeAt: string | null;
}

export interface AlarmView {
  id: string;
  commitmentId: string;
  title: string;
  targetAt: string;
  wakeAt: string;
  departAt: string;
  travelMinutes: number;
  marginMinutes: number;
  freshness: Freshness;
  status: Departure['status'];
  why: string;
}


// --- focus sessions (§35, §45) -----------------------------------------------

export interface HeldItem {
  kind: 'xp' | 'level' | 'tier' | 'repair' | 'stage' | 'achievement';
  text: string;
  at: string;
}

export interface FocusSession {
  id: string;
  startedAt: string;
  elapsedMinutes: number;
  tasks: { id: string; title: string; definitionOfDone: string; estMinutes: number; done: boolean; nodeId: string | null }[];
  committed: number;
  completed: number;
  outcomePct: number;
  overrides: number;
  heldCount: number;
  blocked: string[];
  note: string;
}

export interface PaceCalibration {
  factor: number;
  observed: number;
  samples: number;
  measured: boolean;
  rationale: { summary: string };
}

export interface FocusReport {
  id: string;
  summary: {
    elapsedMinutes: number;
    committed: number;
    completed: number;
    outcomePct: number;
    overrides: number;
    overridesPerHour: number;
    dominantOverride: string | null;
    heldCount: number;
    estimatedMinutes: number;
    measuredMinutes: number;
    rationale: { summary: string };
  };
  held: HeldItem[];
  calibration: PaceCalibration;
  note: string;
}

/** A path narrowed to one course (`?course=`), or left for every course. */
const scoped = (path: string, course: string | null): string =>
  course ? `${path}${path.includes('?') ? '&' : '?'}course=${encodeURIComponent(course)}` : path;

export const api = {
  dashboard: () => get<Dashboard>('/api/dashboard'),
  mission: () => get<Mission>('/api/mission'),
  rebuildMission: () => post<Mission>('/api/mission/rebuild'),
  completeTask: (id: string) => post<Mission>(`/api/tasks/${id}/complete`),
  decideTask: (id: string, decision: 'again' | 'drop') => post<true>(`/api/tasks/${id}/decide`, { decision }),
  runway: () => get<Runway>('/api/runway'),
  search: (q: string) => get<{ query: string; hits: SearchHit[] }>(`/api/search?q=${encodeURIComponent(q)}`),
  practice: (course: string | null = null) => get<PracticeData>(scoped('/api/practice', course)),
  phoneActivity: (since: number | null) =>
    get<{ seq: number; counts: Record<string, number> }>(`/api/phone/activity${since === null ? '' : `?since=${since}`}`),
  quests: () => get<QuestBoard>('/api/quests'),
  weekRace: () => get<WeekRace>('/api/week-race'),
  courage: () => get<Courage>('/api/courage'),
  paperTally: (body: { verdict: 'right' | 'partly' | 'wrong'; clientRef: string; nodeId?: string | null }) =>
    post<{ right: number; partly: number; wrong: number }>('/api/paper-tally', body),
  paths: (course: string | null = null) => get<PathsView>(scoped('/api/paths', course)),
  lesson: (nodeId: string) => get<LessonData>(`/api/paths/lesson/${nodeId}`),
  writeLesson: (nodeId: string) => post<LessonData>(`/api/paths/lesson/${nodeId}/write`, {}),
  finishLesson: (input: { pathId: string; firstTry: number; asked: number; clientRef: string }) =>
    post<{ stars: number; xp: number; best: number }>('/api/paths/done', input),
  bites: (course: string | null = null) => get<BitePack>(scoped('/api/bites', course)),
  games: (course: string | null = null) => get<GamePack>(scoped('/api/games', course)),
  useTerm: (input: { term: string; sentence: string; context?: string | null }) => post<UseTermAnswer>('/api/games/use-term', input),
  insights: (days = 35, course: string | null = null) => get<StudyInsights>(scoped(`/api/insights?days=${days}`, course)),
  bitesToday: () => get<BitesToday>('/api/bites/today'),
  answerBite: (input: { kind: 'card' | 'statement' | 'reflex' | 'recap' | 'gap' | 'match' | 'use'; ref?: string | null; nodeId?: string | null; label: string; course?: string | null; correct: boolean; ms?: number; clientRef: string }) =>
    post<{ xp: number; today: BitesToday }>('/api/bites/answer', input),
  webGraph: () => get<WebGraphData>('/api/web-graph'),
  grades: () => get<{ courses: CourseStanding[] }>('/api/grades'),
  recordGrade: (assessmentId: string, body: { points: number; maxPoints: number } | { clear: true }) =>
    post<CourseStanding>(`/api/grades/${assessmentId}`, body),
  recall: () => get<RecallData>('/api/recall'),
  saveRecall: (body: { nodeId: string; written: string }) => post<RecallEntry>('/api/recall', body),
  markRecall: (id: string) => post<RecallEntry>(`/api/recall/${id}/mark`),
  startMixedSet: (courseId: string, count: number) => post<ExamSession>('/api/practice/mixed', { courseId, count }),
  tagMistake: (attemptId: string, cause: MistakeCause | null) => post<true>(`/api/practice/mistakes/${attemptId}/cause`, { cause }),
  mistakeVariant: (attemptId: string) => post<{ questionId: string; prompt: string }>(`/api/practice/mistakes/${attemptId}/variant`),

  profile: () => get<Record<string, unknown>>('/api/profile'),
  saveProfile: (body: unknown) => post<{ id: string }>('/api/profile', body),
  term: () => get<Record<string, unknown>>('/api/term'),
  saveTerm: (body: unknown) => post<{ id: string }>('/api/term', body),

  courses: () => get<Course[]>('/api/courses'),
  createCourse: (body: unknown) => post<{ id: string }>('/api/courses', body),
  updateCourse: (id: string, body: { attendanceRequired?: boolean; title?: string }) =>
    patch<{ ok: true }>(`/api/courses/${id}`, body),
  deleteCourse: (id: string) => del<{ ok: true }>(`/api/courses/${id}`),
  trash: (since?: string) => get<DeletedEntry[]>(`/api/trash${since ? `?since=${encodeURIComponent(since)}` : ''}`),
  restoreDeleted: (key: string) => post<{ restored: number }>('/api/trash/restore', { key }),
  topics: (courseId: string) => get<Topic[]>(`/api/courses/${courseId}/topics`),
  addTopic: (courseId: string, body: unknown) =>
    post<{ topicId: string; nodeId: string }>(`/api/courses/${courseId}/topics`, body),
  addPrerequisite: (nodeId: string, prerequisiteNodeId: string) =>
    post<{ ok: true }>('/api/prerequisites', { nodeId, prerequisiteNodeId }),

  assessments: (courseId?: string) =>
    get<Assessment[]>(`/api/assessments${courseId ? `?courseId=${encodeURIComponent(courseId)}` : ''}`),
  addAssessment: (courseId: string, body: unknown) =>
    post<{ id: string }>(`/api/courses/${courseId}/assessments`, body),
  updateAssessment: (id: string, body: { title?: string; weightPct?: number | null; durationMin?: number | null }) =>
    patch<{ ok: true }>(`/api/assessments/${id}`, body),
  deleteAssessment: (id: string) => del<{ ok: true }>(`/api/assessments/${id}`),
  setAssessmentDate: (id: string, scheduledAt: string | null) =>
    patch<{ recomputeRequired: boolean }>(`/api/assessments/${id}/date`, { scheduledAt }),
  readiness: (id: string) => get<Readiness>(`/api/assessments/${id}/readiness`),

  recordAttempt: (body: unknown) => post<AttemptResult>('/api/attempts', body),
  mastery: (nodeId: string) =>
    get<{ composite: number; dimensions: Record<string, number>; evidenceCount: number; effectiveEvidence: number; consistency: number; integrityFlag: string }>(
      `/api/topics/${nodeId}/mastery`,
    ),

  backups: () => get<BackupList>('/api/backups'),
  encryption: () => get<{ encrypted: boolean; holder: 'dpapi' | 'keychain' | 'secret-service' | 'file' | 'test' | null; recovery: boolean }>('/api/data/encryption'),
  setRecoveryPassword: (password: string) => post<{ recovery: boolean }>('/api/data/recovery-password', { password }),
  createBackup: () => post<{ file: string; byteSize: number }>('/api/backups'),
  offsite: () => get<OffsiteView>('/api/backup/offsite'),
  setOffsite: (folder: string, password: string | null) => post<OffsiteView>('/api/backup/offsite', { folder, ...(password ? { password } : {}) }),
  offsiteCopy: () => post<OffsiteView>('/api/backup/offsite/copy'),
  offsiteStop: () => del<OffsiteView>('/api/backup/offsite'),
  sync: () => get<SyncView>('/api/sync'),
  setSync: (body: SyncSetupBody) => post<SyncView>('/api/sync/setup', body),
  syncNow: () => post<SyncView>('/api/sync/now'),
  syncOff: () => del<SyncView>('/api/sync'),
  loginStart: () => get<{ available: boolean; mode: 'off' | 'background' | 'window' }>('/api/login-start'),
  setLoginStart: (mode: 'off' | 'background' | 'window') => post<{ available: boolean; mode: 'off' | 'background' | 'window' }>('/api/login-start', { mode }),
  updates: () => get<UpdateView>('/api/updates'),
  standardReminders: () => get<StandardRemindersView>('/api/reminders/standard'),
  setStandardReminders: (body: StandardRemindersView) => post<StandardRemindersView>('/api/reminders/standard', body),
  setUiLang: (lang: 'en' | 'tr') => post<{ lang: string }>('/api/ui/lang', { lang }),
  setUpdates: (enabled: boolean) => post<UpdateView>('/api/updates', { enabled }),
  exportBundle: (passphrase: string) =>
    post<{ path: string; byteSize: number; encrypted: boolean }>('/api/export', { passphrase }),
  courseWeeks: () => get<CourseWeeks[]>('/api/documents/weeks'),
  documents: (courseId?: string) =>
    get<DocumentRow[]>(
      `/api/documents${courseId ? `?courseId=${encodeURIComponent(courseId)}` : ''}`,
    ),
  examHabits: (courseId: string) => get<{ freshTypes: boolean }>(`/api/courses/${encodeURIComponent(courseId)}/exam-habits`),
  setExamHabits: (courseId: string, freshTypes: boolean) =>
    post<{ freshTypes: boolean }>(`/api/courses/${encodeURIComponent(courseId)}/exam-habits`, { freshTypes }),
  importDocument: (file: File, courseId: string | null, extract = true) => {
    const form = new FormData();
    if (courseId) form.append('courseId', courseId);
    form.append('extract', String(extract));
    form.append('file', file, file.name);
    return upload<ImportResult>('/api/documents', form);
  },
  ocrStatus: (documentId: string) => get<OcrProgress>(`/api/documents/${documentId}/ocr`),
  setHandwritten: (documentId: string, handwritten: boolean) =>
    post<{ handwritten: boolean }>(`/api/documents/${encodeURIComponent(documentId)}/handwritten`, { handwritten }),
  setDocumentRole: (documentId: string, role: DocumentRole | null) =>
    post<{ role: DocumentRole | null }>(`/api/documents/${encodeURIComponent(documentId)}/role`, { role }),
  readPages: (documentId: string, limit = 1) =>
    post<OcrProgress>(`/api/documents/${documentId}/ocr`, { limit }),
  confirmDocument: (documentId: string) =>
    post<OcrProgress>(`/api/documents/${documentId}/confirm`),
  /**
   * A plain same-origin URL rather than a fetched blob. GET carries no session token by
   * design, so an <img> works — and keeping the bytes out of JavaScript means the browser
   * streams the page image straight to the screen.
   */
  pageImageUrl: (documentId: string, pageNo: number) =>
    `/api/documents/${encodeURIComponent(documentId)}/pages/${pageNo}/image`,

  // Travel and the shape of the day. The freshness label travels with every figure (§13).
  home: () => get<{ home: Home | null }>('/api/travel/home'),
  setHome: (body: unknown) => put<Home>('/api/travel/home', body),
  locations: () => get<CampusLocation[]>('/api/locations'),
  addLocation: (body: unknown) => post<{ id: string }>('/api/locations', body),
  deleteLocation: (id: string) => del<{ ok: true }>(`/api/locations/${id}`),
  meetings: (courseId?: string) =>
    get<ClassMeeting[]>(`/api/meetings${courseId ? `?courseId=${encodeURIComponent(courseId)}` : ''}`),
  addMeeting: (courseId: string, body: unknown) =>
    post<{ id: string }>(`/api/courses/${courseId}/meetings`, body),
  deleteMeeting: (id: string) => del<{ ok: true }>(`/api/meetings/${id}`),
  day: (date?: string) => get<DayView>(`/api/day${date ? `?date=${date}` : ''}`),
  week: (from?: string) => get<WeekDay[]>(`/api/week${from ? `?from=${from}` : ''}`),
  /** Several days, each as Day shows it, plus the events that touch them. */
  calendar: (from: string, days: number) =>
    get<CalendarRangeView>(`/api/calendar?from=${encodeURIComponent(from)}&days=${days}`),
  createEvent: (body: CalendarEventInput) => post<CalendarEventView>('/api/calendar/events', body),
  updateEvent: (id: string, body: Partial<CalendarEventInput>) =>
    patch<CalendarEventView>(`/api/calendar/events/${encodeURIComponent(id)}`, body),
  deleteEvent: (id: string) => del<{ id: string }>(`/api/calendar/events/${encodeURIComponent(id)}`),
  syncAlarms: (date?: string) => post<AlarmView[]>('/api/day/alarms', date ? { date } : {}),

  /** What the last check for a newer bus timetable found, and whether it is imported yet. */
  timetableFeed: () =>
    get<{
      checkedAt: string | null;
      publishedAt: string | null;
      url: string | null;
      validUntil: string | null;
      stale: boolean;
      note: string;
    }>('/api/travel/timetable/feed'),
  /** Download and import it. Not automatic: replacing the timetable is the student's call. */
  syncTimetable: () =>
    post<{ departures: number; lines: string[]; services: number; validFrom: string | null; validUntil: string | null; note: string }>(
      '/api/travel/timetable/sync',
    ),

  // Focus. There is deliberately no duration to set: a session ends when the work does (§35).
  focus: () => get<{ session: FocusSession | null; pace: PaceCalibration }>('/api/focus'),
  startFocus: (taskIds: string[], blocked: string[]) =>
    post<FocusSession>('/api/focus', { taskIds, blocked }),
  focusOverride: (kind: string, reason: string | null) =>
    post<FocusSession>('/api/focus/override', { kind, reason }),
  endFocus: (reason: string | null) => post<FocusReport>('/api/focus/end', { reason }),

  achievements: () => get<AchievementView>('/api/achievements'),
  methodReport: () => get<MethodReport>('/api/methods'),
  ladder: (nodeId: string) => get<Ladder>(`/api/ladder/${encodeURIComponent(nodeId)}`),
  suggestMethod: (nodeId: string) => get<MethodSuggestion>(`/api/methods/${encodeURIComponent(nodeId)}`),
  startTrial: (nodeId: string, method: string, taskId: string | null) =>
    post<MethodTrial>('/api/methods/trials', { nodeId, method, taskId }),
  completeTrial: (id: string) => post<MethodTrial>(`/api/methods/trials/${id}/complete`),

  graph: (courseId?: string) =>
    get<GraphView>(`/api/graph${courseId ? `?courseId=${encodeURIComponent(courseId)}` : ''}`),
  topicRoute: (nodeId: string) => get<TopicRoute>(`/api/graph/${encodeURIComponent(nodeId)}`),

  exams: (courseId?: string) =>
    get<ExamSummary[]>(`/api/exams${courseId ? `?courseId=${encodeURIComponent(courseId)}` : ''}`),
  startExam: (body: unknown) => post<ExamSession>('/api/exams', body),
  pastQuestions: (courseId?: string) =>
    get<PastQuestionView[]>(`/api/past-questions${courseId ? `?courseId=${encodeURIComponent(courseId)}` : ''}`),
  addPastQuestion: (body: PastQuestionInput) =>
    post<{ pastQuestion: PastQuestionView; filing: string }>('/api/past-questions', body),
  movePastQuestion: (id: string, nodeId: string) => patch<PastQuestionView>(`/api/past-questions/${id}`, { nodeId }),
  removePastQuestion: (id: string) => del<{ ok: true }>(`/api/past-questions/${id}`),
  exam: (id: string) => get<ExamSession>(`/api/exams/${id}`),
  answerExam: (id: string, body: unknown) => post<ExamSession>(`/api/exams/${id}/answer`, body),
  submitExam: (id: string, expectedPct: number | null = null) => post<ExamSession>(`/api/exams/${id}/submit`, { expectedPct }),
  markExamAnswer: (id: string, ord: number, score: number) =>
    post<ExamSession>(`/api/exams/${id}/mark`, { ord, score }),
  abandonExam: (id: string) => post<{ ok: true }>(`/api/exams/${id}/abandon`),
  generateQuestions: (courseId: string, body: unknown) =>
    post<{ created: { id: string; prompt: string }[]; rejected: { prompt: string; reason: string }[]; note: string | null }>(
      `/api/courses/${courseId}/questions`,
      body,
    ),

  conflicts: () => get<ConflictRow[]>('/api/conflicts'),
  resolveConflict: (id: string, factId: string) =>
    post<{ ok: true }>(`/api/conflicts/${id}/resolve`, { factId }),

  audit: () => get<{ decision_kind: string; entity_kind: string; reason: string; created_at: string }[]>('/api/audit'),

  /**
   * A file with no course named.
   *
   * Sent as multipart rather than JSON for the same reason the document upload is: base64 is a
   * third larger and has to be decoded before it can be checked.
   */
  intakeFile: async (file: File) => {
    const form = new FormData();
    form.append('file', file, file.name);
    const response = await sendRaw('/api/intake/file', {
      method: 'POST',
      headers: {},
      body: form,
    });
    if (!response.ok) {
      const body = (await response.json().catch(() => ({}))) as { error?: string; message?: string };
      throw new ApiError(response.status, body.error ?? 'error', body.message ?? 'that could not be read');
    }
    return (await response.json()) as IntakeResultView;
  },
  intakeUrl: (url: string) => post<IntakeResultView>('/api/intake/url', { url }),
  /** Many photos, PDFs or a zip at once: stored now, read and filed in the background. */
  /** `cloud`: for a timetable only, the student's yes for this one picture to a cloud model reading it. */
  uploadCaptures: async (files: File[], as?: 'timetable', cloud = false) => {
    const form = new FormData();
    for (const file of files) form.append('file', file, file.name);
    const path = as === 'timetable' ? (cloud ? '/api/captures?as=timetable&cloud=1' : '/api/captures?as=timetable') : '/api/captures';
    const response = await sendRaw(path, {
      method: 'POST',
      headers: {},
      body: form,
    });
    if (!response.ok) {
      const body = (await response.json().catch(() => ({}))) as { error?: string; message?: string };
      throw new ApiError(response.status, body.error ?? 'error', body.message ?? 'those could not be taken');
    }
    return (await response.json()) as CaptureBatchView;
  },
  captures: (filter: { courseId?: string; state?: CaptureStateView; limit?: number } = {}) => {
    const q = new URLSearchParams();
    if (filter.courseId) q.set('courseId', filter.courseId);
    if (filter.state) q.set('state', filter.state);
    if (filter.limit) q.set('limit', String(filter.limit));
    const qs = q.toString();
    return get<{ items: CaptureView[]; counts: Record<CaptureStateView, number> }>(`/api/captures${qs ? `?${qs}` : ''}`);
  },
  assignCapture: (id: string, courseId: string) => post<CaptureView>(`/api/captures/${id}/assign`, { courseId }),
  retryCapture: (id: string) => post<{ ok: true }>(`/api/captures/${id}/retry`),
  applyTimetable: (id: string) => post<{ added: number; skipped: string[] }>(`/api/captures/${id}/apply-timetable`),
  removeCapture: (id: string) => del<{ ok: true }>(`/api/captures/${id}`),
  documentFileUrl: (id: string) => `/api/documents/${encodeURIComponent(id)}/file`,
  /** Take a document out of the library; what was read out of it stays on its course. */
  removeDocument: (id: string) => del<{ id: string }>(`/api/documents/${encodeURIComponent(id)}`),
  cardDecks: () => get<{ decks: CardDeck[]; dueNow: number; newToday: number; newLeft: number }>('/api/cards/decks'),
  cardQueue: (scope: { courseId?: string | null; nodeId?: string | null } = {}) => {
    const q = new URLSearchParams();
    if (scope.courseId) q.set('courseId', scope.courseId);
    if (scope.nodeId) q.set('nodeId', scope.nodeId);
    return get<{ cards: CardRow[]; newLeft: number }>(`/api/cards/queue?${q.toString()}`);
  },
  cards: (filter: { courseId?: string; q?: string } = {}) => {
    const q = new URLSearchParams();
    if (filter.courseId) q.set('courseId', filter.courseId);
    if (filter.q) q.set('q', filter.q);
    return get<{ cards: CardRow[] }>(`/api/cards?${q.toString()}`);
  },
  createCard: (card: CardDraft & { front: string; masks?: CardMask[] | null }) => post<CardRow>('/api/cards', card),
  undoCardReview: (cardId: string) => post<CardRow>('/api/cards/undo', { cardId }),
  cardStats: (course: string | null = null) => get<CardStats>(scoped('/api/cards/stats', course)),
  harvest: () => get<HarvestView>('/api/cards/harvest'),
  runHarvest: (scope: 'week' | 'all') => post<{ line: string }>('/api/cards/harvest', { scope }),
  harvestTopic: (nodeId: string) => post<{ made: number; outcome: string }>(`/api/cards/harvest/${nodeId}`),
  card: (id: string) => get<CardRow>(`/api/cards/${encodeURIComponent(id)}`),
  cardMarks: (documentId: string) => get<{ marks: CardMark[] }>(`/api/documents/${encodeURIComponent(documentId)}/card-marks`).then((r) => r.marks),
  updateCard: (id: string, patch: { front?: string; back?: string; courseId?: string | null; nodeId?: string | null; suspended?: boolean; masks?: CardMask[] | null; sourceRect?: CardMask | null; sourcePage?: number }) =>
    post<CardRow>(`/api/cards/${encodeURIComponent(id)}`, patch),
  deleteCard: (id: string) => del<{ id: string }>(`/api/cards/${encodeURIComponent(id)}`),
  reviewCard: (cardId: string, rating: CardRating, answerMs: number) => post<CardRow | null>('/api/cards/review', { cardId, rating, answerMs }),
  suggestFront: (draft: CardDraft & { avoid?: string[] }) => post<{ front: string; backText: string | null }>('/api/cards/suggest', draft),
  moveDocument: (id: string, courseId: string | null) =>
    post<{ id: string; courseId: string | null }>(`/api/documents/${encodeURIComponent(id)}/course`, { courseId }),
  assignIntake: (documentId: string, courseId: string) =>
    post<IntakeResultView>('/api/intake/assign', { documentId, courseId }),
  /** Try the routing decision again, now that a scan or a photo has been read. */
  intakeReroute: (documentId: string) =>
    post<IntakeResultView>(`/api/intake/${encodeURIComponent(documentId)}/reroute`),
  /** The document names a catalogue course: add it, and file the document under it. */
  adoptAndFile: (documentId: string, ogrBirimKod: number, dersKod: number) =>
    post<IntakeResultView>('/api/intake/adopt-and-file', { documentId, ogrBirimKod, dersKod }),
  /** Last resort: read a course out of the document with a model, and create it. */
  courseFromDocument: (documentId: string) =>
    post<IntakeResultView>('/api/intake/course-from-document', { documentId }),

  /** A course by code or name, out of every course the university publishes. */
  searchCatalogue: (query: string) =>
    get<CatalogueHitView[]>(`/api/discovery/catalogue?query=${encodeURIComponent(query)}`),
  addFromCatalogue: (ogrBirimKod: number, dersKod: number) =>
    post<AdoptionReportView>('/api/discovery/catalogue/add', { ogrBirimKod, dersKod }),

  refreshCatalogue: () => post<{ programmes: number; courses: number }>('/api/discovery/refresh', {}),
  programmes: () =>
    get<{ programmes: { id: string; name: string; path: string | null }[]; cached: boolean }>(
      '/api/discovery/programmes',
    ),
  discoverCourses: (body: { programmeId: string; programmeName?: string }) =>
    post<DiscoveryResult>('/api/discovery/courses', body),
  adoptCourses: (body: {
    sourceId: string;
    courses: { code: string; name: string; ects: number | null; ogrBirimKod: number; dersKod: number }[];
  }) => post<AdoptionReportView>('/api/discovery/adopt', body),
  finds: (kind: string, courseId?: string) =>
    get<FeedView>(
      `/api/discovery/finds?kind=${encodeURIComponent(kind)}` +
        (courseId === undefined ? '' : `&courseId=${encodeURIComponent(courseId)}`),
    ),
  refreshFinds: () => post<SweepView>('/api/discovery/finds/refresh'),
  saveFind: (id: string, courseId?: string) =>
    post<FindView>('/api/discovery/finds/save', courseId === undefined ? { id } : { id, courseId }),
  hideFind: (id: string) => post<{ id: string }>('/api/discovery/finds/hide', { id }),

  topicsFromNotes: (courseId: string) =>
    post<{ courseId: string; proposals: NotesTopicProposal[]; existingWeeks: number[]; line: string }>(`/api/courses/${courseId}/topics-from-notes`),
  adoptNotesTopics: (courseId: string, topics: { weekNo: number | null; title: string }[]) =>
    post<{ added: number; placed: number }>('/api/courses/topics-from-notes/adopt', { courseId, topics }),

  reflex: (course: string | null = null) => get<{ skills: ReflexSkillView[]; today: { answered: number; right: number } }>(scoped('/api/reflex', course)),
  recordReflex: (input: { skill: string; level: number; seed: number; reach: number; count: number; answers: { index: number; response: string; ms: number }[] }) =>
    post<{ right: number; total: number; meanMs: number; level: 1 | 2 | 3; change: 'up' | 'down' | 'same' }>('/api/reflex/record', input),
  comprehension: (course: string | null = null) =>
    get<{ recent: { title: string; course: string; readMs: number | null; score: number | null; at: string }[]; medianReadMs: number | null; meanScore: number | null }>(scoped('/api/comprehension', course)),
  nextComprehension: (courseId?: string) => post<ComprehensionItemView>('/api/comprehension/next', courseId ? { courseId } : {}),
  answerComprehension: (itemId: string, readMs: number, answers: string[]) =>
    post<{ marks: { correct: boolean | null; feedback: string; answer: string }[]; score: number | null; readMs: number }>('/api/comprehension/answer', { itemId, readMs, answers }),
  problems: () => get<{ problems: ProblemView[] }>('/api/problems'),
  problemText: (text: string) => post<ProblemView>('/api/problems', { text }),
  /** A photo of the problem, posted as raw bytes and read on this computer. */
  problemPhoto: async (photo: Blob) => {
    const response = await sendRaw('/api/problems/photo', {
      method: 'POST',
      headers: { 'content-type': photo.type === 'image/png' ? 'image/png' : 'image/jpeg' },
      body: photo,
    });
    if (!response.ok) {
      const body = (await response.json().catch(() => ({}))) as { error?: string; message?: string };
      throw new ApiError(response.status, body.error ?? 'error', body.message ?? 'the photo could not be read');
    }
    return (await response.json()) as ProblemView;
  },
  problemHint: (id: string) => post<ProblemView>('/api/problems/hint', { id }),
  problemSolution: (id: string) => post<ProblemView>('/api/problems/solution', { id }),

  coach: (course: string | null = null) => get<CoachView>(scoped('/api/coach', course)),
  coachReview: () => post<CoachNoteView>('/api/coach/review'),
  askCoach: (question: string) => post<CoachNoteView>('/api/coach/ask', { question }),

  puzzles: () => get<PuzzlesView>('/api/puzzles'),
  checkPuzzle: (id: string, answer: string) =>
    post<{ verdict: 'right' | 'close' | 'wrong' | 'unmarked'; feedback: string; puzzle: PuzzleView }>('/api/puzzles/check', { id, answer }),
  puzzleHint: (id: string) => post<PuzzleView>('/api/puzzles/hint', { id }),
  revealPuzzle: (id: string) => post<PuzzleView>('/api/puzzles/reveal', { id }),
  checkPuzzleCase: (id: string, index: number, answer: string) =>
    post<{ right: boolean; puzzle: PuzzleView }>('/api/puzzles/case', { id, index, answer }),
  dropPuzzle: (id: string, reason: PuzzleDropReason) => post<{ level: number }>('/api/puzzles/drop', { id, reason }),
  refreshPuzzles: () => post<{ line: string; added: number }>('/api/puzzles/refresh', { force: true }),

  lessons: () => get<LessonsView>('/api/lessons'),
  addFavouriteTeacher: (ref: string) => post<LessonsView>('/api/lessons/favourite', { ref }),
  setTeacher: (input: {
    channelId: string;
    state: 'favourite' | 'known' | 'rejected';
    scope?: 'topic' | 'course' | 'everywhere';
    courseId?: string;
    topicId?: string;
    reason?: RejectReason;
  }) => post<LessonsView>('/api/lessons/teacher', input),
  hideLessonCourse: (courseId: string, hidden: boolean) => post<LessonsView>('/api/lessons/course', { courseId, hidden }),
  lessonVerdict: (input: { videoId: string; topicId: string; courseId: string; verdict: LessonVerdict }) =>
    post<{ verdict: LessonVerdict }>('/api/lessons/verdict', input),
  findTeachers: (courseId: string) => post<LessonsView>('/api/lessons/find', { courseId }),
  syncLessons: () => post<{ line: string; channels: number; added: number; view: LessonsView }>('/api/lessons/sync'),

  sources: () => get<{ sources: { id: string; title: string; uri: string | null; domain: string | null; retrievedAt: string | null; official: boolean; trust: number | null; state: string }[] }>('/api/sources'),

  ai: () => get<AiStatusView>('/api/ai'),
  aiChoice: () => get<AiChoiceView>('/api/ai/choice'),
  testEndpoint: (body: EndpointInput) => post<{ models: string[]; local: boolean }>('/api/ai/endpoints/test', body),
  addEndpoint: (body: EndpointInput) => post<EndpointView>('/api/ai/endpoints', body),
  removeEndpoint: (id: string) => del<true>(`/api/ai/endpoints/${encodeURIComponent(id)}`),
  declineAi: (declined: boolean) => post<AiChoiceView>('/api/ai/decline', { declined }),
  termProposal: (university: string) => get<{ proposal: TermProposalView | null }>(`/api/term/proposal?university=${encodeURIComponent(university)}`),
  adoptTerm: (university: string) => post<{ termId: string; proposal: TermProposalView }>('/api/term/adopt', { university }),
  termSource: () => get<{ source: TermSourceView | null }>('/api/term/source'),
  confirmTermSource: () => post<TermSourceView>('/api/term/source/confirm'),
  refreshAi: () =>
    post<{ providers: { id: string; status: string; detail: string | null }[]; models: unknown[]; note: string }>(
      '/api/ai/refresh',
    ),
  notes: (query: { courseId?: string; nodeId?: string; search?: string; tag?: string } = {}) => {
    const params = new URLSearchParams();
    if (query.courseId) params.set('courseId', query.courseId);
    if (query.nodeId) params.set('nodeId', query.nodeId);
    if (query.search) params.set('search', query.search);
    if (query.tag) params.set('tag', query.tag);
    const qs = params.toString();
    return get<NoteRow[]>(`/api/notes${qs ? `?${qs}` : ''}`);
  },
  note: (id: string) => get<NoteDetailRow>(`/api/notes/${id}`),
  noteBySlug: (slug: string) => get<NoteRow>(`/api/notes/by-slug/${encodeURIComponent(slug)}`),
  createNote: (body: { title: string; body?: string; courseId?: string | null; nodeId?: string | null }) =>
    post<NoteRow>('/api/notes', body),
  createNoteFromLink: (slug: string) =>
    post<NoteRow>(`/api/notes/by-slug/${encodeURIComponent(slug)}`),
  updateNote: (id: string, body: Record<string, unknown>) =>
    patch<SavedNoteRow>(`/api/notes/${id}`, body),
  deleteNote: (id: string) => del<{ ok: true }>(`/api/notes/${id}`),
  restoreNote: (id: string) => post<NoteRow>(`/api/notes/${id}/restore`),
  noteGraph: () => get<NoteGraphView>('/api/notes/graph'),
  noteCoverage: () => get<NoteCoverage>('/api/notes/coverage'),
  noteTags: () => get<TagCountRow[]>('/api/notes/tags'),

  /** The phone: a code to pair one, the list of them, and taking one away. */
  pairCode: () => post<{ code: string; expiresAt: string }>('/api/devices/pair-code', {}),
  phoneAccess: () => get<{ allowed: boolean; source: string }>('/api/devices/phone-access'),
  setPhoneAccess: (allowed: boolean) => post<{ allowed: boolean; source: string }>('/api/devices/phone-access', { allowed }),
  cancelPairCode: () => del<{ ok: true }>('/api/devices/pair-code'),
  devices: () =>
    get<{ devices: PairedDeviceRow[]; tripsFromPhone: number; open: boolean; addresses: string[] }>('/api/devices'),
  revokeDevice: (id: string) => del<{ ok: true }>(`/api/devices/${encodeURIComponent(id)}`),
  /** Turn a mention of `id` inside `mentionNoteId` into a real link. */
  linkMention: (id: string, mentionNoteId: string) =>
    post<NoteRow>(`/api/notes/${id}/link-mention`, { mentionNoteId }),

  anchorNote: (body: {
    noteId: string;
    documentId: string;
    pageNo: number;
    kind: 'quote' | 'clip' | 'page';
    quote?: string | null;
    rect?: { x: number; y: number; width: number; height: number } | null;
    mediaAssetId?: string | null;
  }) => post<string>('/api/notes/anchors', body),
  removeAnchor: (id: string) => del<{ ok: true }>(`/api/notes/anchors/${id}`),
  pageNotes: (documentId: string, pageNo: number) =>
    get<NoteRow[]>(`/api/documents/${encodeURIComponent(documentId)}/pages/${pageNo}/notes`),

  /**
   * A clipped region, posted as raw PNG bytes.
   *
   * Not base64 in JSON: a third larger, undecodable until parsed, and it would push image data
   * through the body limit set for ordinary requests.
   */
  uploadClip: async (png: Blob, size: { width: number; height: number }) => {
    const response = await sendRaw(`/api/notes/clips?width=${Math.round(size.width)}&height=${Math.round(size.height)}`,
      {
        method: 'POST',
        headers: { 'content-type': 'image/png' },
        body: png,
      },
    );
    if (!response.ok) {
      const body = (await response.json().catch(() => ({}))) as { error?: string; message?: string };
      throw new ApiError(response.status, body.error ?? 'error', body.message ?? 'clip failed');
    }
    return (await response.json()) as { mediaAssetId: string; byteSize: number };
  },
  clipUrl: (mediaAssetId: string) => `/api/notes/clips/${encodeURIComponent(mediaAssetId)}`,


  // --- studying: read the pages, write the notes, then be checked on them ------

  startStudy: (nodeId: string, taskId?: string | null, mode: 'read' | 'test' = 'read') =>
    post<StudySession>('/api/study/start', { nodeId, ...(taskId ? { taskId } : {}), mode }),
  pace: () => get<CoursePaceView[]>('/api/pace'),
  prepare: () => get<PrepareItemView[]>('/api/prepare'),
  nodeMaterials: (nodeId: string) => get<NodeMaterialsView>(`/api/nodes/${encodeURIComponent(nodeId)}/materials`),
  youtubeKey: () => get<{ set: boolean; source: 'saved' | 'environment' | null }>('/api/youtube-key'),
  spendLimit: () => get<SpendLimitView>('/api/ai/spend-limit'),
  feynmanTopics: (course: string | null = null) => get<{ topics: FeynmanTopicView[] }>(scoped('/api/feynman/topics', course)),
  teachBack: (nodeId: string, explanation: string, previous: string | null, lang: 'en' | 'tr') =>
    post<FeynmanFeedbackView>('/api/feynman', { nodeId, explanation, lang, ...(previous ? { previous } : {}) }),
  setSpendLimit: (monthlyTry: number, usdTry: number) => post<SpendLimitView>('/api/ai/spend-limit', { monthlyTry, usdTry }),
  phoneAi: () => get<PhoneAiChoiceView>('/api/ai/phone'),
  setPhoneAi: (endpoints: string[]) => post<PhoneAiChoiceView>('/api/ai/phone', { endpoints }),
  setYoutubeKey: (key: string) => post<{ set: boolean; source: 'saved' | 'environment' | null }>('/api/youtube-key', { key }),
  removeYoutubeKey: () => del<{ set: boolean; source: 'saved' | 'environment' | null }>('/api/youtube-key'),
  /** An exported bundle into this (empty) folder. The passphrase goes first: fields after the file are not read. */
  importBundle: (file: File, passphrase: string) => {
    const form = new FormData();
    form.append('passphrase', passphrase);
    form.append('file', file, file.name);
    return upload<{ rowsImported: number; blobsImported: number; eventHead: number }>('/api/data/import', form);
  },
  topicSummary: (nodeId: string, lang: 'tr' | 'en') => get<TopicSummaryView>(`/api/nodes/${encodeURIComponent(nodeId)}/summary?lang=${lang}`),
  makeTopicSummary: (nodeId: string, lang: 'tr' | 'en') => post<TopicSummaryView>(`/api/nodes/${encodeURIComponent(nodeId)}/summary`, { lang }),
  addTopicMaterial: (body: { topicId: string; kind: 'book_pages' | 'link' | 'document'; documentId?: string | null; pageFrom?: number | null; pageTo?: number | null; url?: string | null; title?: string }) =>
    post<TopicMaterialView>('/api/topics/materials', body),
  removeTopicMaterial: (id: string) => del<{ ok: true }>(`/api/topics/materials/${id}`),
  instructors: (courseId?: string) =>
    get<InstructorView[]>(`/api/instructors${courseId ? `?courseId=${encodeURIComponent(courseId)}` : ''}`),
  addInsight: (body: { instructorId: string; courseCode: string | null; kind: string; text: string }) =>
    post<InsightView>('/api/instructors/insights', body),
  removeInsight: (id: string) => del<{ ok: true }>(`/api/instructors/insights/${id}`),
  nameLecturer: (id: string, nickname: string | null) =>
    post<InstructorView>(`/api/instructors/${encodeURIComponent(id)}/nickname`, { nickname }),
  predictions: (courseId?: string) =>
    get<PredictionView[]>(`/api/predictions${courseId ? `?courseId=${encodeURIComponent(courseId)}` : ''}`),
  predict: (body: { courseId: string; assessmentId?: string | null; count?: number | null; durationMin?: number | null }) =>
    post<PredictionView>('/api/predictions', body),
  removePrediction: (id: string) => del<{ ok: true }>(`/api/predictions/${id}`),
  sitPrediction: (id: string, mode: 'simulation' | 'hardcore' = 'simulation') =>
    post<ExamSession>(`/api/predictions/${id}/sit`, { mode }),
  videos: (scope: { courseId?: string; topicId?: string; limit?: number } = {}) => {
    const q = new URLSearchParams();
    if (scope.courseId) q.set('courseId', scope.courseId);
    if (scope.topicId) q.set('topicId', scope.topicId);
    if (scope.limit) q.set('limit', String(scope.limit));
    return get<VideoPickView[]>(`/api/videos${q.toString() ? `?${q}` : ''}`);
  },
  focusMusic: () => get<FocusMusicView>('/api/focus-music'),
  setFocusMusic: (url: string | null) => put<FocusMusicView>('/api/focus-music', { url }),
  retagCapture: (id: string, body: { weekNo?: number | null; topicId?: string | null }) =>
    patch<CaptureView>(`/api/captures/${id}`, body),
  intel: (courseId?: string) => get<IntelView[]>(`/api/intel${courseId ? `?courseId=${encodeURIComponent(courseId)}` : ''}`),
  dismissIntel: (id: string) => post<IntelView>(`/api/intel/${id}/dismiss`),
  confirmIntel: (id: string) => post<IntelView>(`/api/intel/${id}/confirm`),
  refreshIntel: () => post<{ line: string }>('/api/intel/refresh'),
  setNotesMode: (courseId: string, mode: 'auto' | 'notes' | 'catalogue') =>
    put<NotesModeView>(`/api/courses/${courseId}/notes-mode`, { mode }),
  books: (courseId: string, assessmentId?: string | null) =>
    get<BooksView>(`/api/books?courseId=${encodeURIComponent(courseId)}${assessmentId ? `&assessmentId=${encodeURIComponent(assessmentId)}` : ''}`),
  harvestBooks: (courseId: string) =>
    post<{ books: number; parsed: number; kept: number; added: number; note: string | null }>('/api/books/harvest', { courseId }),
  primer: (courseId: string, questionIds: string[]) => post<PrimerView>('/api/concepts/primer', { courseId, questionIds }),
  checkConcept: (courseId: string, key: string, answer: string | null) =>
    post<ConceptCheckView>('/api/concepts/check', { courseId, key, answer }),
  conceptVerdict: (courseId: string, key: string, verdict: 'known' | 'taught' | 'unknown') =>
    post<ConceptView>('/api/concepts/verdict', { courseId, key, verdict }),
  teachConcept: (courseId: string, key: string) => post<ConceptView>('/api/concepts/teach', { courseId, key }),
  answerPractice: (questionId: string, answer: string, durationMs: number) =>
    post<PracticeMarkedView>('/api/practice/answer', { questionId, answer, durationMs }),
  study: (id: string) => get<StudySession>(`/api/study/${encodeURIComponent(id)}`),
  openStudy: (nodeId: string) => get<StudySession | null>(`/api/study/open/${encodeURIComponent(nodeId)}`),
  studyHistory: (nodeId: string) => get<StudySession[]>(`/api/study/history/${encodeURIComponent(nodeId)}`),
  readingOptions: (id: string) => get<ReadingOption[]>(`/api/study/${encodeURIComponent(id)}/readings`),
  readPageImage: (id: string, pageNo: number, png: string) =>
    post<{ reading: boolean }>(`/api/study/${encodeURIComponent(id)}/page-image`, { pageNo, png }),
  readingSources: (id: string) => get<ReadingSourceRow[]>(`/api/study/${encodeURIComponent(id)}/sources`),
  chooseReading: (id: string, body: { documentId: string; firstPage: number; lastPage: number }) =>
    post<StudySession>(`/api/study/${encodeURIComponent(id)}/reading`, body),
  /** Fire-and-forget: how long a page was on screen. Clamped by the server, never trusted. */
  pageTurned: (id: string, pageNo: number, ms: number) =>
    post<true>(`/api/study/${encodeURIComponent(id)}/page`, { pageNo, ms }),
  askTutor: (id: string, question: string, pageNo?: number | null, history: { q: string; a: string }[] = []) =>
    post<TutorReply>(`/api/study/${encodeURIComponent(id)}/tutor`, { question, pageNo: pageNo ?? null, history }),
  beginCheck: (id: string, count?: number) =>
    post<StudySession>(`/api/study/${encodeURIComponent(id)}/check`, count ? { count } : {}),
  answerCheck: (
    id: string,
    body: {
      ord: number;
      responseText?: string | null;
      optionId?: string | null;
      optionIds?: string[] | null;
      verdicts?: Record<string, boolean> | null;
      selfConfidence?: number | null;
    },
  ) => post<true>(`/api/study/${encodeURIComponent(id)}/answer`, body),
  submitCheck: (id: string) => post<StudyResultView>(`/api/study/${encodeURIComponent(id)}/submit`),
  abandonStudy: (id: string) => post<true>(`/api/study/${encodeURIComponent(id)}/abandon`),

  // --- what the system says on its own initiative ------------------------------

  inbox: (unreadOnly = false) =>
    get<InboxView>(`/api/notifications${unreadOnly ? '?unreadOnly=true' : ''}`),
  readNotices: (ids: string[]) => post<{ changed: number }>('/api/notifications/read', { ids }),
  readAllNotices: () => post<{ changed: number }>('/api/notifications/read', { all: true }),
  sweepNotices: () => post<{ raised: number; sent: number; held: number; expired: number; line: string }>('/api/notifications/sweep'),
  reminders: () => get<{ reminders: ReminderRow[]; quiet: QuietHours }>('/api/reminders'),
  saveReminder: (body: { entityKind: string; entityId?: string; offsetMinutes: number; channel?: string }) =>
    post<ReminderRow>('/api/reminders', body),
  deleteReminder: (id: string) => del<{ ok: true }>(`/api/reminders/${id}`),
  setQuietHours: (body: QuietHours) => put<QuietHours>('/api/reminders/quiet', body),

  health: () => get<{ ok: boolean; events: number; dataState: string; backups: number }>('/api/health'),

  // --- sharing with a friend: one file out, one file in ---------------------------------------

  shareCatalog: (courseId?: string) => get<ShareCatalogView>(`/api/share/catalog${courseId ? `?courseId=${encodeURIComponent(courseId)}` : ''}`),
  exportShare: async (body: ShareExportBody): Promise<{ blob: Blob; filename: string; items: number }> => {
    const response = await sendRaw('/api/share/export', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    if (!response.ok) {
      const err = (await response.json().catch(() => ({}))) as { error?: string; message?: string };
      throw new ApiError(response.status, err.error ?? 'error', err.message ?? 'the file could not be made');
    }
    const named = /filename="([A-Za-z0-9._-]+)"/.exec(response.headers.get('content-disposition') ?? '')?.[1];
    return { blob: await response.blob(), filename: named ?? 'ATLAS.atlas', items: Number(response.headers.get('x-atlas-share-items') ?? 0) };
  },
  openShare: (file: File) => {
    const form = new FormData();
    form.append('file', file, file.name);
    return upload<SharePreviewView>('/api/share/open', form);
  },
  acceptShare: (body: { pendingId: string; courses: Record<string, ShareCourseChoice>; skip: number[]; lang: 'tr' | 'en' }) =>
    post<ShareReceiptView>('/api/share/accept', body),
  closeShare: (pendingId: string) => post<{ ok: true }>('/api/share/close', { pendingId }),
  /** A file the core opened already (double-clicked in Windows), shown again by its id. */
  sharePending: (pendingId: string) => get<SharePreviewView>(`/api/share/pending?id=${encodeURIComponent(pendingId)}`),
  shareHistory: () => get<ShareLogView[]>('/api/share/history'),
};

export interface ShareCatalogView {
  courses: { id: string; label: string }[];
  documents: { id: string; filename: string; role: string | null; pages: number | null; bytes: number; courseId: string | null }[];
  photos: { id: string; filename: string; weekNo: number | null; kind: string | null; bytes: number; courseId: string | null }[];
  notes: { id: string; title: string; topic: string | null; courseId: string | null; updatedAt: string }[];
  cards: { id: string; front: string; topic: string | null; courseId: string | null }[];
  lessons: { nodeId: string; title: string; topic: string | null; courseId: string | null; steps: number }[];
  meetings: { id: string; courseId: string; weekday: number; start: number; end: number; kind: string; room: string | null; online: boolean }[];
}

export interface ShareExportBody {
  from: string;
  message: string;
  documents: { id: string; pages: { from: number; to: number } | null }[];
  photos: string[];
  notes: string[];
  cards: string[];
  lessons: string[];
  meetings: string[];
}

export type ShareItemType = 'document' | 'photo' | 'note' | 'card' | 'lesson' | 'meeting';
export type ShareCourseChoice = { to: 'existing'; courseId: string } | { to: 'new' } | { to: 'none' };

export interface SharePreviewView {
  pendingId: string;
  from: string;
  message: string;
  createdAt: string;
  openedBefore: string | null;
  courses: { key: string; code: string | null; title: string; topics: number; items: number; suggestion: ShareCourseChoice; suggestionLabel: string | null }[];
  items: {
    index: number;
    type: ShareItemType;
    label: string;
    course: string | null;
    weekNo: number | null;
    pages: { from: number; to: number; of: number } | null;
    weekday: number | null;
    start: number | null;
    end: number | null;
    bytes: number | null;
    have: boolean;
    problem: string | null;
  }[];
  bytes: number;
}

export interface ShareReceiptView {
  added: Record<ShareItemType, number>;
  already: number;
  coursesMade: number;
  topicsMade: number;
  skipped: { label: string; why: string }[];
}

export interface ShareLogView {
  id: string;
  direction: 'in' | 'out';
  sender: string | null;
  message: string | null;
  madeAt: string;
  at: string;
  summary: { added?: Partial<Record<ShareItemType, number>>; counts?: Partial<Record<ShareItemType, number>>; courses?: string[]; filename?: string } | null;
}
