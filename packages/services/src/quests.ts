/**
 * Daily quests, and the boss.
 *
 * The game layer, kept honest. A quest is a piece of the work that actually moves the student
 * toward the next paper — the cards due today, the next reading or check of the nearest course, a
 * page written from memory, a few practice questions — never "open the app" or "study 30 minutes".
 * Nothing is ticked by hand: each quest is done when the record shows the work (a review, a check,
 * a page, an answer), so the only way to finish one is to do it.
 *
 * Issued once a day, on the first look, and fixed for the day. Done quests pay XP once, through the
 * same ledger as everything else; all of them done opens the day's chest.
 *
 * The boss is the nearest dated paper. Its hit points are the weeks taught for that course and not
 * learned yet (a week is learned when every topic in it has passed its check), so it loses one each
 * time a week falls — the same numbers as Today's runway, drawn as a fight.
 */

import { pathsView } from './paths.ts';
import { bitePack } from './bites.ts';
import { startOfDayInstant, type IsoInstant } from '@atlas/contracts';
import { studentContext } from '@atlas/store';
import type { AtlasApp } from './app.ts';
import { runwayView, type RunwayView } from './runway.ts';
import { recallView } from './recall.ts';
import { practiceView } from './practice.ts';
import { grantXp } from './learning.ts';
import { num } from './util.ts';

export type QuestKind = 'cards' | 'step' | 'recall' | 'practice' | 'gym' | 'lesson' | 'bites' | 'chest';

export interface QuestView {
  readonly id: string;
  readonly key: string;
  readonly kind: QuestKind;
  readonly title: string;
  readonly detail: string | null;
  readonly target: number;
  readonly progress: number;
  readonly done: boolean;
  readonly xp: number;
  /** Where the quest is done: a screen, and for a topic which one and how. */
  readonly action: { readonly view: string; readonly nodeId: string | null; readonly mode: 'read' | 'test' | null };
}

export interface BossView {
  readonly course: string;
  readonly title: string;
  readonly at: string;
  readonly daysAway: number;
  /** Weeks taught and not learned yet. */
  readonly hp: number;
  /** Weeks taught. */
  readonly maxHp: number;
  readonly minutesPerDay: number | null;
}

export interface QuestBoard {
  readonly date: string;
  readonly quests: readonly QuestView[];
  readonly done: number;
  readonly total: number;
  /** XP the day's quests have paid so far, the chest included. */
  readonly xpToday: number;
  readonly chest: { readonly xp: number; readonly opened: boolean };
  readonly streakDays: number;
  readonly boss: BossView | null;
  /** Quests that were finished since the board was last read — worth a word on screen. */
  readonly justDone: readonly string[];
}

const XP: Record<Exclude<QuestKind, 'chest'>, number> = { cards: 20, step: 40, recall: 25, practice: 30, gym: 15, lesson: 30, bites: 15 };
const BITES_TARGET = 12;
const CHEST_XP = 30;
const PRACTICE_TARGET = 3;
const CARDS_CAP = 40;

interface QuestRow {
  id: string;
  key: string;
  kind: string;
  title: string;
  detail: string | null;
  target: number;
  node_id: string | null;
  course_id: string | null;
  mode: string | null;
  xp: number;
  done_at: string | null;
}

/** The day's quests: issued if this is the first look today, progress read from the record, XP paid once. */
export function questBoard(app: AtlasApp, runway: RunwayView = runwayView(app)): QuestBoard {
  const day = app.today;
  issue(app, day, runway);

  const rows = app.store.db.all<QuestRow>(
    `SELECT id, key, kind, title, detail, target, node_id, course_id, mode, xp, done_at
       FROM daily_quest WHERE day = ? AND deleted_at IS NULL ORDER BY created_at, key`,
    [day],
  );
  const since = startOfDayInstant(day, app.clock.timeZone());
  const justDone: string[] = [];

  // In the order they are worth doing: the cards (quick, and today is when they count), the next step, the page, practice.
  const ORDER = ['cards', 'step', 'lesson', 'recall', 'practice', 'bites', 'gym'];
  const work = rows.filter((r) => r.kind !== 'chest').sort((a, b) => ORDER.indexOf(a.kind) - ORDER.indexOf(b.kind));
  const views: QuestView[] = work.map((row) => {
    const progress = Math.min(num(row.target), progressOf(app, row, since));
    const done = row.done_at !== null || progress >= num(row.target);
    if (done && row.done_at === null) {
      app.store.repo('daily_quest').update(studentContext(app.now), row.id, { done_at: app.now } as never);
      grantXp(app, num(row.xp), 'quest', row.id, `Quest: ${row.title}`);
      justDone.push(row.title);
    }
    return {
      id: row.id,
      key: row.key,
      kind: row.kind as QuestKind,
      title: row.title,
      detail: row.detail,
      target: num(row.target),
      progress: done ? num(row.target) : progress,
      done,
      xp: num(row.xp),
      action: actionOf(row),
    };
  });

  const chestRow = rows.find((r) => r.kind === 'chest');
  const allDone = views.length > 0 && views.every((q) => q.done);
  let opened = chestRow?.done_at != null;
  if (chestRow && allDone && !opened) {
    app.store.repo('daily_quest').update(studentContext(app.now), chestRow.id, { done_at: app.now } as never);
    grantXp(app, CHEST_XP, 'quest', chestRow.id, 'Every quest of the day');
    justDone.push('The day’s chest');
    opened = true;
  }

  const xpToday = views.filter((q) => q.done).reduce((sum, q) => sum + q.xp, 0) + (opened ? CHEST_XP : 0);

  return {
    date: day,
    quests: views,
    done: views.filter((q) => q.done).length,
    total: views.length,
    xpToday,
    chest: { xp: CHEST_XP, opened },
    streakDays: runway.streakDays,
    boss: bossOf(runway),
    justDone,
  };
}

// --- issuing -------------------------------------------------------------------------------------

function issue(app: AtlasApp, day: string, runway: RunwayView): void {
  const existing = app.store.db.get<{ n: number }>(`SELECT COUNT(*) AS n FROM daily_quest WHERE day = ? AND deleted_at IS NULL`, [day]);
  if (num(existing?.n) > 0) return;

  const quests: Omit<QuestRow, 'id' | 'done_at'>[] = [];

  const cards = runway.cards.due + runway.cards.fresh;
  if (cards > 0) {
    const n = Math.min(cards, CARDS_CAP);
    quests.push({ key: 'cards', kind: 'cards', title: `Review ${n} card${n === 1 ? '' : 's'}`, detail: 'Space to turn, 1–4 to rate. What you recall today is what you keep.', target: n, node_id: null, course_id: null, mode: null, xp: XP.cards });
  }

  const step = runway.steps.find((s) => s.kind !== 'cards' && s.nodeId !== null);
  if (step && step.nodeId) {
    const test = step.mode === 'test';
    const topic = step.title.replace(/^.*? — /, '');
    quests.push({
      key: 'step',
      kind: 'step',
      title: test ? `Take the check: ${topic}` : step.title,
      detail: step.course && !step.detail.includes(step.course) ? `${step.course} · ${step.detail}` : step.detail || null,
      target: 1,
      node_id: step.nodeId,
      course_id: null,
      mode: test ? 'test' : 'read',
      xp: XP.step,
    });
  }

  const recall = recallView(app).topics[0];
  if (recall) {
    quests.push({ key: 'recall', kind: 'recall', title: 'Write one page from memory', detail: `Notes closed. ${recall.course}: ${recall.title}`, target: 1, node_id: recall.nodeId, course_id: recall.courseId, mode: null, xp: XP.recall });
  }

  const practice = practiceView(app);
  if (practice.courses.some((c) => c.ready >= 2) || practice.open > 0) {
    quests.push({ key: 'practice', kind: 'practice', title: `Answer ${PRACTICE_TARGET} practice questions`, detail: practice.open > 0 ? `A mixed set, or ${practice.open} open mistake${practice.open === 1 ? '' : 's'} tried again on paper.` : 'A mixed set: the topic is hidden, so the method is yours to find.', target: PRACTICE_TARGET, node_id: null, course_id: null, mode: null, xp: XP.practice });
  }

  // Play: a lesson in Paths when one is ready and not yet finished, and one run of Bites.
  const paths = pathsView(app);
  if (paths.next) {
    quests.push({ key: 'lesson', kind: 'lesson', title: 'Finish a lesson in Paths', detail: `Next up: ${paths.next.course} — ${paths.next.title}`, target: 1, node_id: paths.next.nodeId, course_id: null, mode: null, xp: XP.lesson });
  }
  const bites = bitePack(app, 12);
  if (bites.statements.length + bites.cards.length >= 6) {
    quests.push({ key: 'bites', kind: 'bites', title: `One run of Bites (${BITES_TARGET})`, detail: 'Twelve quick ones from your own cards and notes.', target: BITES_TARGET, node_id: null, course_id: null, mode: null, xp: XP.bites });
  }

  if (quests.length < 3) {
    quests.push({ key: 'gym', kind: 'gym', title: 'One reflex drill', detail: 'Ten quick recognitions in the Gym — derivatives, limits, which method.', target: 10, node_id: null, course_id: null, mode: null, xp: XP.gym });
  }

  const ctx = studentContext(app.now);
  const repo = app.store.repo('daily_quest');
  for (const q of quests) repo.insert(ctx, { day, ...q } as never);
  repo.insert(ctx, { day, key: 'chest', kind: 'chest', title: 'The day’s chest', detail: null, target: 1, node_id: null, course_id: null, mode: null, xp: CHEST_XP } as never);
}

// --- progress, from the record ---------------------------------------------------------------------

function progressOf(app: AtlasApp, row: QuestRow, since: IsoInstant): number {
  const db = app.store.db;
  switch (row.kind) {
    case 'cards':
      return num(db.get<{ n: number }>(`SELECT COUNT(DISTINCT card_id) AS n FROM card_review WHERE deleted_at IS NULL AND reviewed_at >= ?`, [since])?.n);
    case 'step': {
      if (!row.node_id) return 0;
      const checked = db.get<{ n: number }>(`SELECT COUNT(*) AS n FROM study_gate WHERE node_id = ? AND deleted_at IS NULL AND updated_at >= ?`, [row.node_id, since]);
      if (num(checked?.n) > 0) return 1;
      if (row.mode === 'test') return 0;
      const read = db.get<{ n: number }>(
        `SELECT COUNT(*) AS n FROM study_session WHERE node_id = ? AND deleted_at IS NULL AND state <> 'abandoned' AND read_ended_at IS NOT NULL AND read_ended_at >= ?`,
        [row.node_id, since],
      );
      return num(read?.n) > 0 ? 1 : 0;
    }
    case 'recall':
      return num(db.get<{ n: number }>(`SELECT COUNT(*) AS n FROM recall WHERE deleted_at IS NULL AND written_at >= ?`, [since])?.n);
    case 'practice':
      // A paper (a mixed set, a mock) or a question worked on paper and marked by the student.
      return num(
        db.get<{ n: number }>(
          `SELECT COUNT(*) AS n FROM attempt WHERE deleted_at IS NULL AND submitted_at >= ? AND (mode = 'exam' OR graded_by = 'student')`,
          [since],
        )?.n,
      );
    case 'gym':
      return num(db.get<{ n: number }>(`SELECT COUNT(*) AS n FROM reflex_attempt WHERE deleted_at IS NULL AND answered_at >= ?`, [since])?.n);
    case 'lesson':
      return num(db.get<{ n: number }>(`SELECT COUNT(*) AS n FROM lesson_run WHERE deleted_at IS NULL AND finished_at >= ?`, [since])?.n);
    case 'bites':
      return num(db.get<{ n: number }>(`SELECT COUNT(*) AS n FROM bite_log WHERE deleted_at IS NULL AND answered_at >= ?`, [since])?.n);
    default:
      return 0;
  }
}

function actionOf(row: QuestRow): QuestView['action'] {
  switch (row.kind) {
    case 'cards':
      return { view: 'cards', nodeId: null, mode: null };
    case 'step':
      return { view: 'study', nodeId: row.node_id, mode: row.mode === 'test' ? 'test' : 'read' };
    case 'recall':
    case 'practice':
      return { view: 'practice', nodeId: null, mode: null };
    case 'gym':
      return { view: 'gym', nodeId: null, mode: null };
    case 'lesson':
      return { view: 'paths', nodeId: row.node_id, mode: null };
    case 'bites':
      return { view: 'bites', nodeId: null, mode: null };
    default:
      return { view: 'today', nodeId: null, mode: null };
  }
}

function bossOf(runway: RunwayView): BossView | null {
  const course = runway.courses
    .filter((c) => c.nextExam !== null && !c.exempt && c.weeks.length > 0)
    .sort((a, b) => a.nextExam!.daysAway - b.nextExam!.daysAway)[0];
  if (!course || !course.nextExam) return null;
  return {
    course: course.code ?? course.title,
    title: course.nextExam.title,
    at: course.nextExam.at,
    daysAway: course.nextExam.daysAway,
    hp: course.weeks.filter((w) => w.state !== 'learned').length,
    maxHp: course.weeks.length,
    minutesPerDay: course.minutesPerDay,
  };
}

