/**
 * The week against yourself — what a game does to keep someone playing for hours, borrowed for the
 * work, and a mirror of how the week was studied.
 *
 * Why a game holds people and a textbook does not: games feed competence (a challenge just past
 * what you can do, with feedback at once), autonomy (your own choices) and relatedness, and those
 * needs predict both enjoyment and coming back to play (Ryan, Rigby & Przybylski 2006). A game also
 * always shows the next target and how you stand. Studying usually has none of that: the exam is
 * weeks away, progress is invisible, and the only number in sight is hours.
 *
 * So the week gets a score made only of what was **shown** — answers right from memory: questions
 * and checks (a part-right answer is half), cards remembered, bites right, lesson questions right
 * first time, and a page written from memory counting one for each tenth of the topic it got
 * back. Never minutes. And a rival who is always exactly your level: you. Last week's you at this
 * same moment of the week (the ghost), your best week (the record) and your usual week.
 *
 * There is deliberately no ranking against other students. ATLAS keeps the record on your own
 * computer and sends it nowhere; and rankings have a measured cost — over a semester, the class
 * given a leaderboard and badges ended less motivated and did worse on the final exam than the
 * same course without them (Hanus & Fox 2015), the students near the bottom giving up on catching
 * the top. The one outside bar is the exam's own, and the boss already stands for it.
 *
 * The second half is a mirror of method, not of effort. Of the minutes the record can measure,
 * how many went to taking in (reading) and how many to getting it back out (checks, questions,
 * cards, bites)? Practice testing and spaced practice are the two techniques rated high utility in
 * Dunlosky et al. (2013); rereading and highlighting are rated low. Pages written from memory have
 * no clock, so they are not guessed into the minutes; each one is counted beside them, and they
 * lift the verdict a step (one page from "mostly reading" to "close", two from "close" to "good").
 *
 * Gym drills (reflexes) are left out of the score: they are speed work with their own measure, and
 * a few minutes of them would outweigh a week of real questions.
 */

import { addDays, startOfDayInstant, weekday, type CalendarDate } from '@atlas/contracts';
import type { AtlasApp } from './app.ts';
import { num } from './util.ts';

export interface WeekScoreParts {
  readonly answers: number;
  readonly cards: number;
  readonly bites: number;
  readonly lessons: number;
  readonly pages: number;
}

export type MethodVerdict = 'early' | 'reading' | 'close' | 'good';

export interface WeekRace {
  /** The Monday the week began. */
  readonly weekStart: CalendarDate;
  readonly score: number;
  readonly parts: WeekScoreParts;
  /** Last week's score up to this same moment of the week. */
  readonly ghost: number;
  readonly lastWeek: number;
  /** The best full week of the last twelve (0 when there is none). */
  readonly best: number;
  /** The middle of the last eight weeks that had any work in them; null before there are any. */
  readonly usual: number | null;
  /** The last eight full weeks, oldest first. */
  readonly weeks: readonly number[];
  readonly method: {
    readonly readMinutes: number;
    readonly recallMinutes: number;
    /** Pages written from memory this week (no clock on those). */
    readonly pages: number;
    /** recall ÷ (read + recall), or null with too little measured to say. */
    readonly share: number | null;
    readonly verdict: MethodVerdict;
  };
}

const WEEKS_BACK = 12;
const SHOWN_WEEKS = 8;
/** Below this many measured minutes, the mirror says it is early rather than draw a ratio from crumbs. */
const MIN_MEASURED = 15;
const MINUTE = 60_000;

interface Hit {
  readonly at: number;
  readonly part: keyof WeekScoreParts;
  readonly points: number;
}

export function weekRace(app: AtlasApp): WeekRace {
  const tz = app.clock.timeZone();
  const today = app.today;
  const monday = addDays(today, -((weekday(today) + 6) % 7));
  const nowMs = Date.parse(app.now);

  // bounds[k] is the start of the week k weeks back; bounds[0] is this Monday.
  const bounds: number[] = [];
  for (let k = 0; k <= WEEKS_BACK; k++) bounds.push(Date.parse(startOfDayInstant(addDays(monday, -7 * k), tz)));
  const since = new Date(bounds[WEEKS_BACK]!).toISOString();

  const hits = scoreHits(app, since);

  const empty = (): Record<keyof WeekScoreParts, number> => ({ answers: 0, cards: 0, bites: 0, lessons: 0, pages: 0 });
  const thisParts = empty();
  const full = new Array<number>(WEEKS_BACK + 1).fill(0);
  const ghostEnd = bounds[1]! + (nowMs - bounds[0]!);
  let ghost = 0;

  for (const h of hits) {
    if (!Number.isFinite(h.at) || h.at > nowMs) continue;
    if (h.at >= bounds[0]!) {
      thisParts[h.part] += h.points;
      full[0] = (full[0] ?? 0) + h.points;
      continue;
    }
    for (let k = 1; k <= WEEKS_BACK; k++) {
      if (h.at >= bounds[k]!) {
        full[k] = (full[k] ?? 0) + h.points;
        if (k === 1 && h.at < ghostEnd) ghost += h.points;
        break;
      }
    }
  }

  const past = full.slice(1).map((n) => Math.round(n));
  const worked = past.slice(0, SHOWN_WEEKS).filter((n) => n > 0).sort((a, b) => a - b);
  const usual = worked.length === 0 ? null : worked.length % 2 === 1
    ? worked[(worked.length - 1) / 2]!
    : Math.round((worked[worked.length / 2 - 1]! + worked[worked.length / 2]!) / 2);

  const parts: WeekScoreParts = {
    answers: Math.round(thisParts.answers),
    cards: Math.round(thisParts.cards),
    bites: Math.round(thisParts.bites),
    lessons: Math.round(thisParts.lessons),
    pages: Math.round(thisParts.pages),
  };

  return {
    weekStart: monday,
    score: Math.round(full[0]!),
    parts,
    ghost: Math.round(ghost),
    lastWeek: past[0] ?? 0,
    best: Math.max(0, ...past),
    usual,
    weeks: past.slice(0, SHOWN_WEEKS).reverse(),
    method: methodMirror(app, new Date(bounds[0]!).toISOString()),
  };
}

/** Every right answer since `since`, with when and what kind. Read-only, all parameters bound. */
function scoreHits(app: AtlasApp, since: string): Hit[] {
  const db = app.store.db;
  const hits: Hit[] = [];

  for (const r of db.all<{ at: string; correctness: string | null }>(
    `SELECT COALESCE(submitted_at, created_at) AS at, correctness FROM attempt
      WHERE deleted_at IS NULL AND correctness IN ('correct', 'partial') AND COALESCE(submitted_at, created_at) >= ?`,
    [since],
  )) hits.push({ at: Date.parse(r.at), part: 'answers', points: r.correctness === 'correct' ? 1 : 0.5 });

  for (const r of db.all<{ at: string }>(
    `SELECT reviewed_at AS at FROM card_review WHERE deleted_at IS NULL AND rating <> 'again' AND reviewed_at >= ?`,
    [since],
  )) hits.push({ at: Date.parse(r.at), part: 'cards', points: 1 });

  for (const r of db.all<{ at: string }>(
    `SELECT answered_at AS at FROM bite_log WHERE deleted_at IS NULL AND correct = 1 AND answered_at >= ?`,
    [since],
  )) hits.push({ at: Date.parse(r.at), part: 'bites', points: 1 });

  for (const r of db.all<{ at: string; first_try: number | null }>(
    `SELECT finished_at AS at, first_try FROM lesson_run WHERE deleted_at IS NULL AND finished_at >= ?`,
    [since],
  )) hits.push({ at: Date.parse(r.at), part: 'lessons', points: Math.max(0, Math.min(50, num(r.first_try, 0))) });

  for (const r of db.all<{ at: string; covered_pct: number | null }>(
    `SELECT written_at AS at, covered_pct FROM recall WHERE deleted_at IS NULL AND written_at >= ?`,
    [since],
  )) hits.push({ at: Date.parse(r.at), part: 'pages', points: Math.round(Math.max(0, Math.min(100, num(r.covered_pct, 0))) / 10) });

  return hits;
}

const span = (from: string | null, to: string | null, capMinutes: number): number => {
  if (!from || !to) return 0;
  const ms = Date.parse(to) - Date.parse(from);
  return Number.isFinite(ms) && ms > 0 ? Math.min(ms, capMinutes * MINUTE) : 0;
};
const capped = (ms: number | null, capMinutes: number): number => {
  const n = num(ms, 0);
  return n > 0 ? Math.min(n, capMinutes * MINUTE) : 0;
};

/** The milliseconds a session's pages were looked at, from its {"page": ms} record; 0 if unreadable. */
function pagesSeenMs(json: string | null): number {
  if (!json || json.length > 200_000) return 0;
  try {
    const seen: unknown = JSON.parse(json);
    if (!seen || typeof seen !== 'object' || Array.isArray(seen)) return 0;
    let total = 0;
    for (const v of Object.values(seen as Record<string, unknown>)) if (typeof v === 'number' && Number.isFinite(v) && v > 0) total += v;
    return total;
  } catch {
    return 0;
  }
}

/** This week's measured minutes of taking in against getting back out. */
function methodMirror(app: AtlasApp, since: string): WeekRace['method'] {
  const db = app.store.db;
  let readMs = 0;
  let recallMs = 0;

  // A study session reads first, then checks (read ended → ended). The reading is the time the
  // pages were really looked at, when the reader kept it (capped per visit there, so a page left
  // open is not an hour of reading); otherwise start → read ended.
  for (const r of db.all<{ started_at: string | null; read_ended_at: string | null; ended_at: string | null; pages_seen_json: string | null }>(
    `SELECT started_at, read_ended_at, ended_at, pages_seen_json FROM study_session
      WHERE deleted_at IS NULL AND read_ended_at IS NOT NULL AND read_ended_at >= ?`,
    [since],
  )) {
    const seen = pagesSeenMs(r.pages_seen_json);
    readMs += seen > 0 ? Math.min(seen, 120 * MINUTE) : span(r.started_at, r.read_ended_at, 120);
    recallMs += span(r.read_ended_at, r.ended_at, 90);
  }

  // Questions answered outside a topic's check (those are timed by the session above).
  for (const r of db.all<{ duration_ms: number | null }>(
    `SELECT a.duration_ms FROM attempt a
      WHERE a.deleted_at IS NULL AND a.duration_ms IS NOT NULL AND COALESCE(a.submitted_at, a.created_at) >= ?
        AND NOT EXISTS (SELECT 1 FROM study_check c WHERE c.attempt_id = a.id)`,
    [since],
  )) recallMs += capped(r.duration_ms, 20);

  for (const r of db.all<{ answer_ms: number | null }>(
    `SELECT answer_ms FROM card_review WHERE deleted_at IS NULL AND answer_ms IS NOT NULL AND reviewed_at >= ?`,
    [since],
  )) recallMs += capped(r.answer_ms, 3);

  for (const r of db.all<{ ms: number | null }>(
    `SELECT ms FROM bite_log WHERE deleted_at IS NULL AND ms IS NOT NULL AND answered_at >= ?`,
    [since],
  )) recallMs += capped(r.ms, 3);

  const pages = num(db.get<{ n: number }>(`SELECT COUNT(*) AS n FROM recall WHERE deleted_at IS NULL AND written_at >= ?`, [since])?.n, 0);

  const readMinutes = Math.round(readMs / MINUTE);
  const recallMinutes = Math.round(recallMs / MINUTE);
  const measured = readMinutes + recallMinutes;
  if (measured < MIN_MEASURED) return { readMinutes, recallMinutes, pages, share: null, verdict: 'early' };
  const share = recallMinutes / measured;
  let verdict: MethodVerdict = share >= 0.5 ? 'good' : share >= 0.3 ? 'close' : 'reading';
  if (verdict === 'close' && pages >= 2) verdict = 'good';
  else if (verdict === 'reading' && pages >= 1) verdict = 'close';
  return { readMinutes, recallMinutes, pages, share: Math.round(share * 100) / 100, verdict };
}
