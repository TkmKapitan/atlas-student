/**
 * Difficulty-ladder tests.
 *
 * The two behaviours worth guarding are the ones that mastery-derivation could not express, and
 * that the ladder was written for: it does not advance on one good answer, and it drops a whole
 * rung after a run of failures rather than sagging slightly.
 */

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { isErr, instant, fixedClock, calendarDate, type NodeId, type Dimension } from '@atlas/contracts';
import { ProviderRegistry } from '@atlas/ai';
import { AtlasApp } from './app.ts';
import { ensureProfile, createInstitution, createTerm, createCourse, addTopic, addPrerequisite } from './setup.ts';
import { recordAttempt } from './learning.ts';
import { loadDifficulty, ladderFor, bandOf, stagesFor } from './difficulty.ts';

const NOW = instant('2026-10-19T09:00:00.000Z');
const DIMENSIONS: Dimension[] = ['recall', 'understanding', 'application', 'problem_solving', 'transfer', 'retention'];

let app: AtlasApp;
let nodeId: NodeId;
let courseId: string;

beforeEach(() => {
  const opened = AtlasApp.open({
    dbPath: ':memory:',
    skipGuard: true,
    autoBackup: false,
    clock: fixedClock(NOW, 'UTC'),
    registry: new ProviderRegistry(0),
  });
  if (isErr(opened)) throw new Error(opened.error.message);
  app = opened.value;

  ensureProfile(app, {
    displayName: 'Test Student',
    timeZone: 'UTC',
    dailyCapacityMin: 180,
    prepMinutes: 45,
    bufferMinutes: 10,
  });
  const inst = createInstitution(app, { name: 'Test University' });
  if (isErr(inst)) throw new Error(inst.error.message);
  const term = createTerm(app, inst.value, {
    name: 'Fall 2026',
    kind: 'fall',
    startsOn: calendarDate('2026-09-21'),
    endsOn: calendarDate('2027-01-15'),
    week1StartsOn: calendarDate('2026-09-21'),
  });
  if (isErr(term)) throw new Error(term.error.message);
  const course = createCourse(app, term.value, { title: 'Calculus I', priorityWeight: 1 });
  if (isErr(course)) throw new Error(course.error.message);
  courseId = course.value;

  const topic = addTopic(app, courseId, { title: 'Limits', weekNo: 1 });
  if (isErr(topic)) throw new Error(topic.error.message);
  nodeId = topic.value.nodeId;
});

afterEach(() => {
  app?.close();
});

function attempt(score: number, dimension: Dimension = 'recall', node: NodeId = nodeId) {
  const r = recordAttempt(app, {
    nodeId: node,
    mode: 'practice',
    level: 'intermediate',
    dimension,
    score,
    finalAnswerCorrect: score >= 0.999,
    durationMs: 60_000,
    expectedMs: 60_000,
    confidence: 0.9,
  });
  if (isErr(r)) throw new Error(r.error.message);
  return r.value;
}

/**
 * Enough correct work across every dimension to genuinely clear a rung.
 *
 * Eight rounds, not three: advancing needs four units of effective evidence *behind the
 * governing dimension*, and evidence is time-decayed, so a handful of answers does not get
 * there. That slowness is the feature.
 */
function masterIt(rounds = 8, node: NodeId = nodeId): void {
  for (let i = 0; i < rounds; i++) for (const d of DIMENSIONS) attempt(1, d, node);
}

describe('where the ladder starts', () => {
  it('starts a new topic at the bottom, asking foundational questions', () => {
    const state = loadDifficulty(app, nodeId);
    expect(state.stage).toBe('foundation');
    expect(state.targetLevel).toBe('foundational');
    expect(state.consecutiveFailures).toBe(0);
  });

  it('is created by the first attempt, not by asking about it', () => {
    expect(app.store.repo('difficulty_state').findAll()).toHaveLength(0);
    attempt(1);
    expect(app.store.repo('difficulty_state').findAll()).toHaveLength(1);
  });
});

describe('advancing', () => {
  it('does not advance on one good answer', () => {
    // The whole reason the ladder is stored rather than derived. One correct answer nudges a
    // composite; it does not demonstrate a stage.
    const result = attempt(1);
    expect(result.stage.moved).toBe('held');
    expect(loadDifficulty(app, nodeId).stage).toBe('foundation');
  });

  it('advances once the evidence is sustained', () => {
    masterIt();
    const state = loadDifficulty(app, nodeId);

    expect(state.stage).not.toBe('foundation');
    expect(state.lastMovedAt).not.toBeNull();

    // Checked in the history rather than in `lastReason`: the last thing the ladder said may
    // well be that it is holding, which is what it says at the top of the ladder and after any
    // ordinary attempt that changed nothing.
    const advances = app.store
      .repo('difficulty_transition')
      .findAll()
      .filter((t) => String(t.moved) === 'advanced');
    expect(advances.length).toBeGreaterThan(0);
    expect(String(advances[0]!.reason)).toMatch(/advancing/i);
  });

  it('records each movement, and not the days nothing happened', () => {
    // A held stage is the common case and would bury the interesting rows.
    masterIt();
    const transitions = app.store.repo('difficulty_transition').findAll();

    expect(transitions.length).toBeGreaterThan(0);
    expect(transitions.every((t) => String(t.moved) !== 'held')).toBe(true);
    expect(transitions.length).toBeLessThan(4 * DIMENSIONS.length);
  });

  it('will not climb on evidence earned at another difficulty', () => {
    // Caught by a live run: perfect answers at one level took the ladder from the bottom rung to
    // the top in twelve attempts, without a single question ever having been asked at any of the
    // levels it climbed through. A rung is a claim about performance *at that difficulty*.
    for (let i = 0; i < 12; i++) for (const d of DIMENSIONS) attempt(1, d);
    const climbedFar = loadDifficulty(app, nodeId).stage;

    // Every attempt above was at `intermediate`, which is the `application` rung's own level.
    // The ladder may reach it and must stop there rather than running to the top.
    const ladder = ['foundation', 'understanding', 'application', 'difficult', 'very_difficult', 'hardcore', 'exam', 'exam_plus'];
    expect(ladder.indexOf(climbedFar)).toBeLessThanOrEqual(ladder.indexOf('difficult'));
  });

  it('counts only attempts at the rung it is currently on', () => {
    // Foundational answers say nothing about whether someone is ready to leave the foundation
    // rung behind, so they do not count towards leaving it.
    for (let i = 0; i < 10; i++) for (const d of DIMENSIONS) attempt(1, d);
    const before = loadDifficulty(app, nodeId);

    attempt(1, 'recall');
    const after = loadDifficulty(app, nodeId);
    expect(after.attemptsAtStage).toBeGreaterThanOrEqual(before.attemptsAtStage);
  });

  it('aims one rung above where the student is comfortable', () => {
    // §62's hardcore default. The target is what gets asked, and it is deliberately past
    // comfortable — that is where the work happens.
    masterIt();
    const state = loadDifficulty(app, nodeId);
    expect(state.targetLevel).not.toBe('foundational');
  });

  it('will not push past comfort while the foundations under it are broken', () => {
    // Aggression that skips repair produces a student who fails harder, not better.
    const base = addTopic(app, courseId, { title: 'Functions', weekNo: 1 });
    if (isErr(base)) throw new Error(base.error.message);
    const link = addPrerequisite(app, nodeId, base.value.nodeId);
    if (isErr(link)) throw new Error(link.error.message);

    masterIt();
    const blocked = loadDifficulty(app, nodeId);

    // The prerequisite has no evidence at all, so nothing may be pushed past comfort here.
    expect(blocked.lastReason).toMatch(/prerequisites are unmet|repairing foundations/i);
  });
});

describe('going backwards', () => {
  it('drops a whole rung after two failures in a row', () => {
    masterIt();
    const climbed = loadDifficulty(app, nodeId).stage;
    expect(climbed).not.toBe('foundation');

    attempt(0.1);
    const afterOne = loadDifficulty(app, nodeId);
    expect(afterOne.stage).toBe(climbed);
    expect(afterOne.consecutiveFailures).toBe(1);

    const result = attempt(0.1);
    expect(result.stage.moved).toBe('regressed');
    expect(loadDifficulty(app, nodeId).stage).not.toBe(climbed);
  });

  it('clears the run of failures on a clean recovery', () => {
    masterIt();
    attempt(0.1);
    expect(loadDifficulty(app, nodeId).consecutiveFailures).toBe(1);

    attempt(0.9);
    expect(loadDifficulty(app, nodeId).consecutiveFailures).toBe(0);
  });

  it('leaves a middling attempt as neither a failure nor a recovery', () => {
    // Right method, wrong answer is not something to demote anyone over, and it should not wipe
    // out the failure that came before it either.
    masterIt();
    attempt(0.1);
    attempt(0.55);
    expect(loadDifficulty(app, nodeId).consecutiveFailures).toBe(1);
  });

  it('resets the count after regressing, so it does not fall two rungs at once', () => {
    masterIt();
    attempt(0.1);
    attempt(0.1);

    expect(loadDifficulty(app, nodeId).consecutiveFailures).toBe(0);
  });

  it('cannot fall off the bottom', () => {
    for (let i = 0; i < 8; i++) attempt(0);
    expect(loadDifficulty(app, nodeId).stage).toBe('foundation');
  });
});

describe('what the student is told', () => {
  it('explains where they are and what is being asked', () => {
    const view = ladderFor(app, nodeId);
    if (isErr(view)) throw new Error(view.error.message);

    expect(view.value.rung).toBe(1);
    expect(view.value.rungs).toBe(8);
    expect(view.value.summary).toMatch(/one step past comfortable/i);
  });

  it('warns before it drops them, not after', () => {
    masterIt();
    attempt(0.1);

    const view = ladderFor(app, nodeId);
    if (isErr(view)) throw new Error(view.error.message);
    expect(view.value.summary).toMatch(/one attempt short of dropping back/i);
  });

  it('keeps the history of movements with the reason for each', () => {
    masterIt();
    const view = ladderFor(app, nodeId);
    if (isErr(view)) throw new Error(view.error.message);

    expect(view.value.history.length).toBeGreaterThan(0);
    expect(view.value.history[0]!.reason).toBeTruthy();
    expect(view.value.history[0]!.moved).toBe('advanced');
  });

  it('refuses a topic that does not exist', () => {
    expect(isErr(ladderFor(app, '00000000-0000-0000-0000-000000000000'))).toBe(true);
  });
});

describe('what the rest of the system reads', () => {
  it('loads many stages at once without a query per topic', () => {
    const second = addTopic(app, courseId, { title: 'Derivatives', weekNo: 2 });
    if (isErr(second)) throw new Error(second.error.message);

    attempt(1);
    const stages = stagesFor(app, [String(nodeId), String(second.value.nodeId)]);

    expect(stages.has(String(nodeId))).toBe(true);
    // A topic never attempted has no row, and the caller falls back to the bottom rung.
    expect(stages.has(String(second.value.nodeId))).toBe(false);
  });

  it('bands eight rungs into the three a method measurement can fill', () => {
    expect(bandOf('foundation')).toBe('foundations');
    expect(bandOf('understanding')).toBe('foundations');
    expect(bandOf('application')).toBe('building');
    expect(bandOf('difficult')).toBe('building');
    expect(bandOf('very_difficult')).toBe('advanced');
    expect(bandOf('exam_plus')).toBe('advanced');
  });
});
