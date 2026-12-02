/**
 * Data classification (DATA_MODEL §1).
 *
 * Drives three policies at once:
 *   deletion  — `identity` can only ever be soft-deleted, including by the student
 *   export    — `identity` and `material` are always exported; `derived` is rebuildable
 *   egress    — `identity` never leaves the machine, whatever a provider config says
 *
 * `schema.spec.ts` asserts that every table created by a migration appears here. Adding a
 * table without classifying it fails the build — which is the point: an unclassified table
 * would silently default to "deletable and uploadable", and that is exactly the mistake that
 * loses a student's history.
 */

import type { DataClass } from '@atlas/contracts';

export const DATA_CLASS: Readonly<Record<string, DataClass>> = {
  // system
  migration: 'derived',
  event_log: 'identity',
  entity_version: 'identity',
  setting: 'identity',
  backup_manifest: 'derived',

  // identity & global academic
  student_profile: 'identity',
  institution: 'material',
  academic_term: 'material',
  academic_calendar_event: 'material',
  campus_location: 'material',

  // courses
  course: 'material',
  course_outcome: 'material',
  course_prerequisite: 'material',
  syllabus_topic: 'material',
  assessment: 'material',
  grade: 'identity',
  class_meeting: 'material',
  course_resource: 'material',

  // sources & ingestion
  source: 'material',
  // What a background sweep found: a proposal, not a fact. Classified as material rather than
  // derived because a restore must not re-propose everything the student has already dismissed —
  // "no, not this one" is their work, and rebuilding the table would throw it away.
  discovery_find: 'material',
  source_trust_signal: 'derived',
  source_approval: 'identity',
  document: 'material',
  document_page: 'material',
  // How a photo was filed, and why. Kept so a restore does not re-file a week of photos.
  capture: 'material',
  document_chunk: 'derived',
  media_asset: 'identity',
  ocr_result: 'derived',
  embedding: 'derived',
  extracted_fact: 'material',
  fact_conflict: 'material',
  fact_conflict_candidate: 'material',

  // knowledge graph
  kg_node: 'material',
  kg_edge: 'material',
  kg_node_source: 'material',
  node_topic_link: 'material',

  // mastery, tier, errors
  mastery: 'identity',
  mastery_snapshot: 'identity',
  tier_assignment: 'derived',
  tier_history: 'identity',
  error_record: 'identity',
  error_pattern: 'identity',
  repair_plan: 'identity',
  repair_step: 'identity',

  // questions, attempts, SRA
  question: 'material',
  question_option: 'material',
  // A question that was really set. The student typed or photographed it; it cannot be rebuilt.
  past_question: 'material',
  // Who teaches what, and what has been learned about how they set papers. Carried across terms.
  instructor: 'material',
  course_instructor: 'material',
  instructor_insight: 'material',
  // A predicted paper and its questions: kept so the guess can be judged against the real one.
  exam_prediction: 'material',
  prediction_question: 'material',
  // Where a topic is taught: pages and links, found or added by hand.
  topic_material: 'material',
  // Whether a topic's check was passed — the student's own evidence.
  study_gate: 'identity',
  // What the sources said about the exams, and what ATLAS did with it — reversible, so material.
  intel_item: 'material',
  // What the student knows of each idea: their own evidence.
  concept_state: 'identity',
  // The book's problems, ranked against what the lecturer asks.
  book_exercise: 'material',
  // Lessons: the student's teachers and verdicts are theirs; a channel's video list is public and refetched.
  lesson_channel: 'identity',
  lesson_video: 'derived',
  lesson_feedback: 'identity',
  lesson_block: 'identity',
  // The gym and the coach: the student's own attempts and what was said to them.
  puzzle_state: 'identity',
  // Puzzles found at public sources: refetchable, but the student's set-asides are kept with them.
  puzzle_item: 'material',
  // Which machines ran lately, so shared jobs run on one of them at a time.
  device_presence: 'derived',
  problem_snap: 'identity',
  reflex_attempt: 'identity',
  comprehension_item: 'material',
  comprehension_attempt: 'identity',
  coach_note: 'identity',
  attempt: 'identity',
  attempt_step: 'identity',
  sra_item: 'identity',
  sra_review: 'identity',
  card: 'identity',
  card_review: 'identity',
  recall: 'identity',
  daily_quest: 'identity',
  card_harvest: 'identity',
  topic_summary: 'derived',
  share_log: 'material',
  bite_item: 'identity',
  bite_log: 'identity',
  lesson_path: 'identity',
  lesson_run: 'identity',

  // planning
  study_task: 'identity',
  daily_mission: 'identity',
  mission_task: 'identity',
  academic_state_snapshot: 'derived',

  // exams
  exam_blueprint: 'material',
  exam_session: 'identity',
  exam_session_question: 'identity',
  exam_result_analysis: 'identity',
  readiness_snapshot: 'derived',

  // learning methods
  learning_method: 'material',
  method_trial: 'identity',
  method_effectiveness: 'identity',

  // gamification
  xp_ledger: 'identity',
  level_state: 'identity',
  achievement: 'material',
  achievement_state: 'identity',
  streak: 'identity',
  quest: 'identity',
  boss: 'identity',
  boss_phase_progress: 'identity',
  unlockable: 'identity',
  companion: 'material',

  // notifications, travel, focus
  notification: 'derived',
  reminder: 'identity',
  // Operator reference data: imported, re-importable, and nothing personal in it.
  transit_stop: 'material',
  // The operator’s published timetable for the stops this student watches. Reference data,
  // re-importable from the feed, and nothing personal in it — the *choice* of stops is the
  // personal part, and that is why the watch list is classified separately.
  transit_service: 'material',
  transit_departure: 'material',
  transit_stop_watch: 'identity',

  // The student’s own writing. Identity: it is the most personal thing in the database, it
  // can only ever be soft-deleted, and it never leaves the machine whatever a provider config
  // says. note_link is a rebuilt index of the bodies, so it is derived.
  note: 'identity',
  note_anchor: 'identity',
  note_link: 'derived',
  note_tag: 'derived',
  // A phone's credential. Identity because it names a device the student paired, and it never
  // travels: see NON_SYNCED_TABLES, where syncing it would let one machine impersonate another.
  paired_device: 'identity',
  // The phone tickets already seen (migration 036). Derived, and as local as the link itself.
  seal_nonce: 'derived',
  // What the system does on its own behalf, and whether it worked. Derived: rebuildable from
  // the registration code, and nothing in it is the student’s own work.
  scheduled_task: 'derived',
  task_run: 'derived',
  // Where this student actually goes, and when. Identity: it is a movement history, and the
  // one category of data that must never leave the machine under any provider config.
  commute_route: 'identity',
  journey_observation: 'identity',
  travel_plan: 'derived',
  alarm: 'identity',
  // Every break in focus, with the reason the student gave. Identity: it is a record of what
  // they were doing and struggling with, and it never leaves the machine.
  focus_override: 'identity',
  focus_session: 'identity',

  // sync
  sync_state: 'derived',
  sync_conflict: 'identity',

  // ai & hardware
  hardware_profile: 'derived',
  model_registry: 'derived',
  benchmark_result: 'derived',
  difficulty_state: 'derived',
  difficulty_transition: 'derived',
  provider_config: 'identity',
  ai_job: 'derived',
  ai_call: 'derived',
  ai_decision: 'identity',

  // A study session, and what was written during it. Identity on both counts: which pages
  // someone opened and how long they stayed on them is a record of how this person works, and
  // the answers are their own writing. Neither is rebuildable, so neither is hard-deletable,
  // and neither goes into a cloud payload wholesale — marking sends one answer at a time,
  // under the routing policy, and never the session around it.
  study_session: 'identity',
  study_check: 'identity',
};

/** Tables the student may hard-delete. Everything else soft-deletes at most. */
export const isHardDeletable = (table: string): boolean => DATA_CLASS[table] === 'derived';

/** Tables whose contents must never be included in a cloud payload. */
export const isEgressForbidden = (table: string): boolean => DATA_CLASS[table] === 'identity';

/**
 * Tables that never leave in an export, and are never taken from a bundle, whatever their class.
 * `paired_device` holds what the sealed link's key is derived from: an export carrying it would
 * let whoever holds the file speak to this desk as the phone, and a crafted bundle carrying one
 * would pair a stranger's phone. `provider_config` names where AI requests go: a bundle must not
 * point this desk at someone else's server. A restored machine pairs its phone and connects its
 * AI again instead.
 */
export const NEVER_EXPORTED: ReadonlySet<string> = new Set(['paired_device', 'seal_nonce', 'provider_config']);

/** Tables included in a portable export. `derived` is rebuildable and omitted by default. */
export const isExported = (table: string): boolean => DATA_CLASS[table] !== 'derived' && !NEVER_EXPORTED.has(table);
