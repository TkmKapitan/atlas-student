/**
 * @atlas/kernel — pure deterministic learning engines.
 *
 * Nothing in this package performs IO, calls a model, or reads the clock. Every engine is
 * `(state, evidence, now) => newState + rationale`. That is what makes the audit log honest:
 * we can show the student the actual arithmetic that moved their mastery, rather than asking
 * a model to rationalise a number it did not produce.
 */

export * as constants from './constants.ts';
export * from './math.ts';
export * from './mastery.ts';
export * from './sra.ts';
export * from './cards.ts';
export * from './cloze.ts';
export * from './tier.ts';
export * from './academic-state.ts';
export * from './error-analysis.ts';
export * from './repair.ts';
export * from './planner.ts';
export * from './readiness.ts';
export * from './exam-blueprint.ts';
export * from './graph.ts';
export * from './method-selection.ts';
export * from './achievements.ts';
export * from './travel.ts';
export * from './focus.ts';
export * from './commute.ts';
export * from './schedule.ts';
export * from './journey.ts';
export * from './markdown.ts';
export * from './layout.ts';
export * from './notes.ts';
export * from './notify.ts';
export * from './routing.ts';
export * from './reading.ts';
export * from './xp.ts';
export * from './subjects.ts';
export * from './topic-match.ts';
export * from './capture-kind.ts';
export * from './exam-intel.ts';
export * from './concepts.ts';
export * from './book-text.ts';
export * from './feeds.ts';
export * from './discover.ts';
export * from './lessons.ts';
export * from './puzzles.ts';
export * from './puzzle-feed.ts';
export * from './scope.ts';
export * from './reflex.ts';
export * from './exam-strategy.ts';
