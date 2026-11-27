/**
 * @atlas/services — use-cases.
 *
 * The only layer permitted to combine kernel + store + ai. Transaction boundaries live here,
 * and every fallible operation returns a Result so the HTTP layer never has to catch.
 */

export { AtlasApp, type AppOptions } from './app.ts';
export * from './setup.ts';
export * from './learning.ts';
export * from './mission.ts';
export * from './documents.ts';
export * from './cards.ts';
export * from './runway.ts';
export * from './practice.ts';
export * from './search.ts';
export * from './ocr.ts';
export * from './models.ts';
export * from './questions.ts';
export * from './exercises.ts';
export * from './marking.ts';
export * from './exam.ts';
export * from './graph.ts';
export * from './methods.ts';
export * from './difficulty.ts';
export * from './achievements.ts';
export * from './travel.ts';
export * from './focus.ts';
export * from './commute.ts';
export * from './scheduler.ts';
export * from './timetable.ts';
export * from './journey.ts';
export * from './notes.ts';
export * from './past-questions.ts';
export * from './captures.ts';
export * from './instructors.ts';
export * from './pace.ts';
export * from './materials.ts';
export * from './prediction.ts';
export * from './edutainment.ts';
export * from './pairing.ts';
export * from './seal.ts';
export * from './discovery.ts';
export * from './finds.ts';
export * from './lessons.ts';
export * from './puzzles.ts';
export * from './puzzle-feed.ts';
export * from './local-models.ts';
export * from './benchmark.ts';
export * from './document-reading.ts';
export * from './lecturer-style.ts';
export * from './notes-topics.ts';
export * from './gaps.ts';
export * from './coach.ts';
export * from './reflex.ts';
export * from './comprehension.ts';
export * from './problems.ts';
export * from './calendar.ts';
export * from './env.ts';
export * from './presence.ts';
export * from './intake.ts';
export * from './notifications.ts';
export * from './study.ts';
export * from './mobile.ts';
export * from './intel.ts';
export * from './concepts.ts';
export * from './book-practice.ts';
export * from './phone-views.ts';
export * from './jobs.ts';
export * from './grades.ts';
export * from './recall.ts';
export * from './quests.ts';
export * from './card-harvest.ts';
export * from './web-graph.ts';
export * from './bites.ts';
export * from './paths.ts';
export * from './phone-access.ts';
export { txResult, slugify, groupBy } from './util.ts';
