/**
 * The runway: for each course, the weeks taught so far and which of them are really learned, the
 * next paper, how much work stands between the two — and the one thing to do next.
 *
 * The mission is a list of outcomes for a day. This is the map it is cut from, and the answer to a
 * student who opens ATLAS weeks behind and needs to see, at a glance, where each course stands and
 * where to put their hands first. Nothing here is stored: every number is read from what was
 * actually studied (reading sessions, passed checks, marked answers), so it cannot drift from it.
 *
 * "Learned" is the study gate's word: a check passed at 70% or more. "Started" is any evidence at
 * all — pages read, a check begun, an answer marked. Everything else is untouched.
 */

import { epochMs } from '@atlas/contracts';
import type { AtlasApp } from './app.ts';
import { classPace } from './pace.ts';
import { listTopics } from './setup.ts';
import { cardDecks } from './cards.ts';
import { paceCalibration } from './focus.ts';
import { num } from './util.ts';

const DAY_MS = 86_400_000;

export type RunwayTopicState = 'learned' | 'reread' | 'checking' | 'reading' | 'practised' | 'untouched';

export interface RunwayTopic {
  readonly nodeId: string;
  readonly title: string;
  readonly weekNo: number | null;
  readonly state: RunwayTopicState;
  readonly scorePct: number | null;
}

export interface RunwayWeek {
  readonly weekNo: number;
  /** learned: every topic passed; started: something done; untouched: nothing. */
  readonly state: 'learned' | 'started' | 'untouched';
  readonly topics: readonly RunwayTopic[];
}

export interface RunwayStep {
  readonly kind: 'cards' | 'check' | 'continue' | 'reread' | 'start' | 'task';
  readonly title: string;
  readonly detail: string;
  readonly nodeId: string | null;
  readonly taskId: string | null;
  readonly course: string | null;
  /** How the screen opens it: the reader, or straight into the check. */
  readonly mode: 'read' | 'test' | 'cards';
}

export interface RunwayCourse {
  readonly courseId: string;
  readonly code: string | null;
  readonly title: string;
  readonly exempt: boolean;
  /** The week the class has reached. */
  readonly classWeek: number | null;
  readonly weeks: readonly RunwayWeek[];
  readonly taughtTopics: number;
  readonly learnedTopics: number;
  readonly startedTopics: number;
  /** Taught weeks not yet learned. */
  readonly weeksOpen: number;
  readonly nextExam: { readonly title: string; readonly at: string; readonly daysAway: number } | null;
  readonly undatedExams: readonly string[];
  /** Minutes of reading and checking between here and "every taught week learned". */
  readonly minutesNeeded: number;
  /** That, spread over the days to the next paper; null with no dated paper. */
  readonly minutesPerDay: number | null;
  readonly next: RunwayStep | null;
}

export interface RunwayView {
  readonly courses: readonly RunwayCourse[];
  /** The first thing to do, and what follows it. */
  readonly steps: readonly RunwayStep[];
  readonly cards: { readonly due: number; readonly fresh: number };
  readonly minutesNeeded: number;
  /** The student's own planned minutes a day. */
  readonly minutesPlanned: number;
  /** Days of full study the open work comes to, at the planned minutes a day. */
  readonly daysOfWork: number | null;
  readonly undated: readonly { readonly course: string; readonly title: string }[];
  /** Real work done today: cards answered, questions answered, readings opened, pages written from memory. */
  readonly today: { readonly cards: number; readonly answers: number; readonly readings: number; readonly recalls: number };
  /** Days in a row with any of that. Today not done yet does not break a run that reached yesterday. */
  readonly streakDays: number;
}

/** What a topic costs from each state: the reading, then the check. */
const COST: Record<RunwayTopicState, number> = {
  untouched: 45,
  reading: 30,
  checking: 12,
  reread: 30,
  practised: 20,
  learned: 0,
};

const shortTitle = (title: string): string => {
  const first = (title.split(/[:.;]/)[0] ?? title).trim();
  return first.length > 70 ? `${first.slice(0, 67)}…` : first;
};

export function runwayView(app: AtlasApp): RunwayView {
  const now = epochMs(app.now);
  const pace = new Map(classPace(app).map((p) => [p.courseId, p]));
  const factor = paceCalibration(app).factor;

  const gates = new Map(app.store.repo('study_gate').findAll().map((g) => [String(g.node_id), g]));
  // The latest live session of each topic says where its reading stands.
  const sessions = new Map<string, Record<string, unknown>>();
  for (const s of app.store.repo('study_session').findAll({ orderBy: { column: 'updated_at' } })) {
    if (String(s.state) === 'abandoned') continue;
    sessions.set(String(s.node_id), s);
  }
  const evidence = new Map(app.store.repo('mastery').findAll().map((m) => [String(m.node_id), num(m.evidence_count)]));

  const stateOf = (nodeId: string): { state: RunwayTopicState; scorePct: number | null } => {
    const gate = gates.get(nodeId);
    const session = sessions.get(nodeId);
    const live = session ? String(session.state) : null;
    if (gate && String(gate.state) === 'learned') return { state: 'learned', scorePct: gate.score_pct === null ? null : num(gate.score_pct) };
    if (live === 'checking') return { state: 'checking', scorePct: null };
    if (live === 'reading' && pagesSeen(session!) > 0) return { state: 'reading', scorePct: null };
    if (gate && String(gate.state) === 'reread') return { state: 'reread', scorePct: gate.score_pct === null ? null : num(gate.score_pct) };
    if ((evidence.get(nodeId) ?? 0) > 0 || live === 'done') return { state: 'practised', scorePct: null };
    return { state: 'untouched', scorePct: null };
  };

  const assessments = app.store.repo('assessment').findAll();
  const undated: { course: string; title: string }[] = [];

  const courses: RunwayCourse[] = app.store
    .repo('course')
    .findAll({ orderBy: [{ column: 'code' }, { column: 'title' }] })
    .filter((c) => num(c.archived) !== 1)
    .map((course): RunwayCourse => {
      const courseId = String(course.id);
      const label = course.code ? String(course.code) : String(course.title);
      const p = pace.get(courseId);
      const reach = Math.max(p?.classWeek ?? 0, 0);

      const topics: RunwayTopic[] = listTopics(app, courseId)
        .filter((t) => t.nodeId !== null && t.weekNo !== null && t.weekNo <= reach)
        .map((t) => ({ nodeId: String(t.nodeId), title: shortTitle(t.title), weekNo: t.weekNo, ...stateOf(String(t.nodeId)) }));

      const byWeek = new Map<number, RunwayTopic[]>();
      for (const t of topics) byWeek.set(t.weekNo!, [...(byWeek.get(t.weekNo!) ?? []), t]);
      const weeks: RunwayWeek[] = [...byWeek.entries()]
        .sort((a, b) => a[0] - b[0])
        .map(([weekNo, list]) => ({
          weekNo,
          state: list.every((t) => t.state === 'learned') ? 'learned' : list.some((t) => t.state !== 'untouched') ? 'started' : 'untouched',
          topics: list,
        }));

      const mine = assessments.filter((a) => String(a.course_id) === courseId);
      const dated = mine
        .filter((a) => a.scheduled_at !== null && Date.parse(String(a.scheduled_at)) >= now)
        .sort((a, b) => String(a.scheduled_at).localeCompare(String(b.scheduled_at)))[0];
      const undatedExams = mine.filter((a) => a.scheduled_at === null).map((a) => String(a.title));
      for (const title of undatedExams) undated.push({ course: label, title });
      const daysAway = dated ? Math.max(1, Math.ceil((Date.parse(String(dated.scheduled_at)) - now) / DAY_MS)) : null;

      const minutesNeeded = Math.round(topics.reduce((sum, t) => sum + COST[t.state], 0) * factor);

      // What to do in this course: finish what is open, then the earliest week not yet learned —
      // a later week read on top of an unread earlier one is the order that does not hold.
      const order: RunwayTopicState[] = ['checking', 'reading', 'reread'];
      const open = order.map((s) => topics.find((t) => t.state === s)).find((t) => t !== undefined);
      const earliest = topics.find((t) => t.state === 'untouched' || t.state === 'practised');
      const target = open ?? earliest ?? null;
      const next: RunwayStep | null = target
        ? {
            kind: target.state === 'checking' ? 'check' : target.state === 'reading' ? 'continue' : target.state === 'reread' ? 'reread' : 'start',
            title:
              target.state === 'checking' ? `Finish the check — ${target.title}`
              : target.state === 'reading' ? `Continue reading — ${target.title}`
              : target.state === 'reread' ? `Read again, then the check — ${target.title}`
              : `Start week ${target.weekNo} — ${target.title}`,
            detail: `${label} · week ${target.weekNo}`,
            nodeId: target.nodeId,
            taskId: null,
            course: label,
            mode: 'read',
          }
        : null;

      return {
        courseId,
        code: course.code ? String(course.code) : null,
        title: String(course.title),
        exempt: num(course.attendance_required, 1) !== 1,
        classWeek: p?.classWeek ?? null,
        weeks,
        taughtTopics: topics.length,
        learnedTopics: topics.filter((t) => t.state === 'learned').length,
        startedTopics: topics.filter((t) => t.state !== 'untouched' && t.state !== 'learned').length,
        weeksOpen: weeks.filter((w) => w.state !== 'learned').length,
        nextExam: dated && daysAway !== null ? { title: String(dated.title), at: String(dated.scheduled_at), daysAway } : null,
        undatedExams,
        minutesNeeded,
        minutesPerDay: daysAway !== null && minutesNeeded > 0 ? Math.max(1, Math.round(minutesNeeded / daysAway)) : null,
        next,
      };
    });

  // Nearest paper first; a course with no dated paper after those, by how much is open.
  const ranked = [...courses].sort((a, b) => {
    const da = a.nextExam?.daysAway ?? 10_000;
    const db = b.nextExam?.daysAway ?? 10_000;
    return da - db || b.minutesNeeded - a.minutesNeeded;
  });

  const decks = cardDecks(app);
  const fresh = Math.min(decks.newLeft, decks.decks.reduce((n, d) => n + d.fresh, 0));
  const steps: RunwayStep[] = [];
  if (decks.dueNow + fresh > 0) {
    const n = decks.dueNow + fresh;
    steps.push({
      kind: 'cards',
      title: `Review ${n} card${n === 1 ? '' : 's'}`,
      detail: `about ${Math.max(1, Math.round(n * 0.4))} min · what you remember today is what you keep`,
      nodeId: null,
      taskId: null,
      course: null,
      mode: 'cards',
    });
  }
  // Anything open comes before anything new, whichever course it is in.
  const rank: Record<RunwayStep['kind'], number> = { cards: 0, check: 1, continue: 2, reread: 3, start: 4, task: 5 };
  const perCourse = ranked
    .filter((c) => c.next !== null && !c.exempt)
    .map((c) => c.next!)
    .sort((a, b) => rank[a.kind] - rank[b.kind]);
  steps.push(...perCourse);

  const minutesNeeded = courses.reduce((sum, c) => sum + c.minutesNeeded, 0);
  const profile = app.store.repo('student_profile').findAll()[0];
  const minutesPlanned = Math.max(0, num(profile?.daily_capacity_min, 180));

  return {
    courses: ranked,
    steps: steps.slice(0, 5),
    cards: { due: decks.dueNow, fresh },
    minutesNeeded,
    minutesPlanned,
    daysOfWork: minutesPlanned > 0 ? Math.round((minutesNeeded / minutesPlanned) * 10) / 10 : null,
    undated,
    ...activity(app),
  };
}



/** What counts as a day of study: something answered, reviewed, read or written — not the app opened. */
function activity(app: AtlasApp): Pick<RunwayView, 'today' | 'streakDays'> {
  const format = new Intl.DateTimeFormat('en-CA', { timeZone: app.clock.timeZone() });
  const dayOf = (iso: string): string => format.format(new Date(iso));
  const now = epochMs(app.now);
  const today = dayOf(app.now);
  const since = new Date(now - 200 * DAY_MS).toISOString();
  const days = new Set<string>();
  const count = (sql: string): number => {
    let n = 0;
    for (const row of app.store.db.all<{ at: string | null }>(sql, [since])) {
      if (!row.at) continue;
      const day = dayOf(row.at);
      days.add(day);
      if (day === today) n++;
    }
    return n;
  };
  const cards = count(`SELECT reviewed_at AS at FROM card_review WHERE deleted_at IS NULL AND reviewed_at >= ?`);
  const answers = count(`SELECT submitted_at AS at FROM attempt WHERE deleted_at IS NULL AND submitted_at >= ?`);
  const readings = count(`SELECT started_at AS at FROM study_session WHERE deleted_at IS NULL AND state <> 'abandoned' AND started_at >= ?`);
  const recalls = count(`SELECT written_at AS at FROM recall WHERE deleted_at IS NULL AND written_at >= ?`);

  let streakDays = 0;
  let cursor = days.has(today) ? now : now - DAY_MS;
  while (days.has(dayOf(new Date(cursor).toISOString()))) {
    streakDays++;
    cursor -= DAY_MS;
  }
  return { today: { cards, answers, readings, recalls }, streakDays };
}

function pagesSeen(session: Record<string, unknown>): number {
  try {
    const seen = JSON.parse(String(session.pages_seen_json ?? '[]')) as unknown;
    return Array.isArray(seen) ? seen.length : typeof seen === 'object' && seen !== null ? Object.keys(seen).length : 0;
  } catch {
    return 0;
  }
}
