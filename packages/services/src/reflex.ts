/**
 * Reflex drills, kept: which skills the student's classes have reached, their level in each, and
 * every answer with its time.
 *
 * The items themselves are the kernel's, generated from a seed — so a drill can run on the phone
 * with no network, and when its answers reach the desk they are checked here against the same
 * items regenerated from the same seed. The desk never takes a "right" on trust.
 */

import { z } from 'zod';
import { ok, err, isErr, atlasError, type Result, type AtlasError } from '@atlas/contracts';
import { studentContext } from '@atlas/store';
import { SKILLS, courseDomain, nextLevel, reflexCorrect, reflexDrill, type ReflexSkill } from '@atlas/kernel';
import type { AtlasApp } from './app.ts';
import { classPace } from './pace.ts';
import { num, parseJson } from './util.ts';

const LEVELS = 'reflex.levels';

function levels(app: AtlasApp): Record<string, 1 | 2 | 3> {
  const row = app.store.db.get<{ value_json: string }>('SELECT value_json FROM setting WHERE key = ?', [LEVELS]);
  return parseJson<Record<string, 1 | 2 | 3>>(row?.value_json, {});
}

function saveLevels(app: AtlasApp, value: Record<string, 1 | 2 | 3>): void {
  app.store.db.run(
    `INSERT INTO setting (key, value_json, updated_at) VALUES (?, ?, ?)
       ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`,
    [LEVELS, JSON.stringify(value), app.now],
  );
}

export interface ReflexSkillView {
  readonly skill: ReflexSkill;
  readonly label: string;
  readonly course: string;
  /** How far the class has reached: only what has been taught is drilled. */
  readonly reach: number;
  readonly level: 1 | 2 | 3;
  readonly answered: number;
  /** Over the last twenty answers. */
  readonly accuracy: number | null;
  readonly medianMs: number | null;
}

export interface ReflexView {
  readonly skills: readonly ReflexSkillView[];
  readonly today: { answered: number; right: number };
}

export function reflexView(app: AtlasApp): ReflexView {
  const current = levels(app);
  const reached = new Map<string, { reach: number; course: string }>();
  for (const p of classPace(app)) {
    const domain = courseDomain(p.title, p.code);
    if (!domain) continue;
    const reach = Math.max(p.classWeek ?? 0, p.nextTopic?.weekNo ?? 0);
    const held = reached.get(domain.label);
    if (!held || reach > held.reach) reached.set(domain.label, { reach, course: p.title });
  }

  const skills = SKILLS.flatMap((s): ReflexSkillView[] => {
    const course = reached.get(s.domain);
    if (!course || course.reach < s.fromWeek) return [];
    const recent = app.store.db.all<{ correct: number; ms: number }>(
      `SELECT correct, ms FROM reflex_attempt WHERE deleted_at IS NULL AND skill = ? ORDER BY answered_at DESC LIMIT 20`,
      [s.skill],
    );
    const times = recent.map((a) => num(a.ms)).sort((a, b) => a - b);
    return [{
      skill: s.skill,
      label: s.label,
      course: course.course,
      reach: course.reach,
      level: current[s.skill] ?? 1,
      answered: num(app.store.db.get<{ n: number }>('SELECT COUNT(*) AS n FROM reflex_attempt WHERE deleted_at IS NULL AND skill = ?', [s.skill])?.n),
      accuracy: recent.length === 0 ? null : Math.round((recent.filter((a) => num(a.correct) === 1).length / recent.length) * 100) / 100,
      medianMs: times.length === 0 ? null : times[Math.floor(times.length / 2)]!,
    }];
  });

  const today = app.store.db.get<{ n: number; right: number }>(
    `SELECT COUNT(*) AS n, SUM(correct) AS right FROM reflex_attempt WHERE deleted_at IS NULL AND answered_at >= ?`,
    [`${app.today}T00:00:00`],
  );
  return { skills, today: { answered: num(today?.n), right: num(today?.right) } };
}

const skillEnum = z.enum(SKILLS.map((s) => s.skill) as [ReflexSkill, ...ReflexSkill[]]);

export const reflexRecordInput = z.object({
  skill: skillEnum,
  level: z.union([z.literal(1), z.literal(2), z.literal(3)]),
  seed: z.number().int().min(0).max(4_294_967_295),
  reach: z.number().int().min(0).max(99),
  count: z.number().int().min(1).max(30).default(10),
  /** When the drill was done — the phone may send it hours later. */
  at: z.string().datetime().optional(),
  answers: z.array(z.object({ index: z.number().int().min(0).max(29), response: z.string().max(80), ms: z.number().int().min(0).max(600_000) })).max(30),
});

export interface ReflexRecorded {
  readonly right: number;
  readonly total: number;
  readonly meanMs: number;
  readonly level: 1 | 2 | 3;
  readonly change: 'up' | 'down' | 'same';
}

/** A finished drill: each answer checked against the item regenerated from its seed. */
export function recordReflex(app: AtlasApp, input: unknown): Result<ReflexRecorded, AtlasError> {
  const parsed = reflexRecordInput.safeParse(input);
  if (!parsed.success) return err(atlasError('validation_failed', 'that is not a drill'));
  const { skill, level, seed, reach, count, answers } = parsed.data;
  const at = parsed.data.at && Date.parse(parsed.data.at) <= Date.parse(app.now) + 60_000 ? parsed.data.at : app.now;
  const items = reflexDrill(skill, level, seed, count, reach);

  let right = 0;
  let totalMs = 0;
  const ctx = studentContext(app.now);
  const recent: { correct: boolean; ms: number; targetMs: number }[] = [];
  for (const a of answers) {
    const item = items[a.index];
    if (!item) continue;
    const correct = reflexCorrect(item, a.response);
    if (correct) right++;
    totalMs += a.ms;
    recent.push({ correct, ms: a.ms, targetMs: item.targetMs });
    const made = app.store.repo('reflex_attempt').insert(ctx, {
      skill,
      level,
      prompt: `${item.prompt} ${item.expression}`.slice(0, 500),
      correct: correct ? 1 : 0,
      ms: a.ms,
      answered_at: at,
    } as never);
    if (isErr(made)) return made;
  }

  const all = levels(app);
  const before = all[skill] ?? 1;
  const after = recent.length >= 8 && before === level ? nextLevel(before, recent) : before;
  if (after !== before) saveLevels(app, { ...all, [skill]: after });
  return ok({
    right,
    total: recent.length,
    meanMs: recent.length === 0 ? 0 : Math.round(totalMs / recent.length),
    level: after,
    change: after > before ? 'up' : after < before ? 'down' : 'same',
  });
}
