# ATLAS — DATA MODEL

The local database is the student's permanent identity and memory (§1, §48). This document
defines its shape and the invariants that protect it.

**Location:** `%USERPROFILE%\ATLAS-data\` (override with `ATLAS_DATA_DIR`)
```
atlas.db            SQLite, WAL mode, the source of truth
blobs/<aa>/<hash>   content-addressed originals (PDFs, photos, slides) — never mutated
backups/            timestamped snapshots + manifest
export/             portable bundles
```

Not `%APPDATA%` (cleaning tools wipe it), and not anywhere under OneDrive — Desktop and
Documents are often redirected there, and OneDrive sync on top of SQLite WAL is a documented
corruption path.

A guard registry lives separately at `~/.atlas/registry.json`, deliberately under a **different
root**, recording the last known event-log head. If the data directory is wiped, ATLAS refuses
to start with an empty database rather than silently reporting a fresh install — see
`paths.ts` and `paths.spec.ts`.

---

## 1. Universal conventions

| Rule | Detail |
|---|---|
| Primary keys | `TEXT` UUIDv7 — time-sortable, no coordination, safe to merge across installs |
| Timestamps | `TEXT` ISO-8601 **UTC** (`2026-09-03T07:15:00.000Z`). Local time is a *presentation* concern |
| Dates | `TEXT` `YYYY-MM-DD` for calendar days that must not shift with timezone (`planned_for`, `starts_on`) |
| Money/scores | `REAL` 0–1 for normalised scores; percentages only at the UI boundary |
| JSON columns | `TEXT` holding JSON, always validated by a zod schema on read **and** write |
| Soft delete | `deleted_at TEXT NULL` on every student-owned table; repositories filter it by default |
| Optimistic lock | `version INTEGER NOT NULL DEFAULT 1`, bumped per write |
| Audit | every mutation writes `event_log` in the **same transaction** as the change |
| Foreign keys | `PRAGMA foreign_keys = ON`; student data uses `ON DELETE RESTRICT`, derived data `CASCADE` |

### The three data classes

Every table is tagged with a class, which drives deletion, export and cloud-egress policy:

- **`identity`** — irreplaceable student history. Never hard-deleted. Always exported. Never sent to cloud providers.
  *(mastery history, attempts, errors, exam sessions, event log, XP, achievements)*
- **`derived`** — recomputable from identity data. Hard-deletable, rebuildable.
  *(tier assignments, readiness snapshots, academic state snapshots, embeddings, plans)*
- **`material`** — course content and provenance. Exported; cloud-eligible per-chunk under the redaction policy.
  *(documents, chunks, questions, KG nodes, sources)*

---

## 2. Table map (84 tables, 12 groups)

### A · Identity & global academic context (§4)
`student_profile` · `institution` · `academic_term` · `academic_calendar_event` · `campus_location`

`institution` is self-referential (`parent_id`) so university → faculty → department → campus is
one tree rather than four flat tables. `academic_term` carries `week1_starts_on`, which is the
anchor the entire Academic State Engine counts from.

`academic_calendar_event.approved` — discovered calendar facts are **not** authoritative until
the student approves them (§16).

### B · Courses (§5, §6)
`course` · `course_outcome` · `course_prerequisite` · `syllabus_topic` · `assessment` · `grade` ·
`class_meeting` · `course_resource`

`assessment.scheduled_at` is **nullable** and paired with `is_date_confirmed`. This is the §34
requirement expressed in the schema: a course is fully usable with no exam date, and supplying
one later triggers recomputation rather than a migration.

`syllabus_topic.week_no` links the syllabus to the academic calendar, making "expected topic for
week N" a join, not a guess.

### C · Sources, provenance & ingestion (§7, §16, §17)
`source` · `source_trust_signal` · `source_approval` · `document` · `document_page` ·
`document_chunk` · `ocr_result` · `media_asset` · `embedding` · `extracted_fact` ·
`fact_conflict` · `fact_conflict_candidate`

This is where §6's conflict requirement becomes concrete. Extraction never writes to `course`
directly. It writes `extracted_fact` rows:

```
extracted_fact(subject_kind='assessment', subject_id=X, field='weight_pct',
               value_json='40', source_id=A, confidence=0.91)
extracted_fact(subject_kind='assessment', subject_id=X, field='weight_pct',
               value_json='50', source_id=B, confidence=0.88)
```

Two accepted facts for the same `(subject, field)` with different values create a
`fact_conflict` with both candidates attached. The course row keeps its old value and the UI
raises the conflict. **Nothing is silently chosen.**

`source_approval.state` is the §16 pipeline as an enum: `discovered → analyzed → pending →
approved | rejected | superseded`.

`ocr_result.needs_review` + `confidence` implement §60: low-confidence transcription is surfaced,
never quietly trusted.

### D · Knowledge graph (§9)
`kg_node` · `kg_edge` · `kg_node_source` · `node_topic_link`

`kg_node.course_id` is nullable — a null course means a *global* concept, which is how
cross-course edges (Calculus/Derivatives → Physics/Kinematics) exist without duplication.
`kg_edge.kind` covers all eight relation types from §9. Every edge keeps `confidence` and
`source_id`, so an AI-proposed edge is distinguishable from a syllabus-derived one.

### E · Mastery, tier, errors (§20, §21, §22, §23)
`mastery` · `mastery_snapshot` · `tier_assignment` · `tier_history` · `error_record` ·
`error_pattern` · `repair_plan` · `repair_step`

`mastery` stores **seven separate dimensions** plus `evidence_count` and `effective_evidence`
(evidence discounted by age and difficulty). A single correct answer cannot yield mastery
because the composite is gated by `effective_evidence` — this is arithmetic in the kernel, not
a prompt instruction (§20).

`error_record.first_wrong_step` points into `attempt_step`, so "where did the reasoning first
break" is stored data, not a re-derivation.

`repair_plan` / `repair_step` are the §22 backward-repair machine: a plan targets the failed node,
names the weak prerequisite, and its steps run `diagnose → teach → practice → retest → return`.

### F · Questions, attempts, spaced repetition (§24, §29)
`question` · `question_option` · `attempt` · `attempt_step` · `sra_item` · `sra_review`

`attempt.media_asset_id` links a photographed handwritten solution; `attempt_step` holds the
reconstructed reasoning chain with `is_valid` and `invalidates_from` so partial credit and root
cause are both derivable (§8).

`sra_item` carries FSRS state (`stability`, `difficulty`, `reps`, `lapses`, `state`,
`retrievability_target`) — a real scheduler, not an Anki clone (§24).

`study_session` · `study_check` hold one act of studying: which pages were opened and for how
long, what was asked afterwards, what was written in answer, how sure the student said they were
*before* the mark, and what the marking said. `study_check` is separate from `attempt` for the
same reason exam answers are: an answer is not evidence until something has marked it, and
merging the two lets an unmarked answer count as a zero. Both are `identity` — the pages someone
opened is a record of how they work, and the answers are their own writing.

`study_session.pages_seen_json` is the one measure of effort in the system that the student cannot
simply assert. It is accumulated per page and clamped per visit, so a laptop left open over lunch
does not become two hours of reading.

### G · Planning, tasks, missions (§25, §26, §27, §10)
`study_task` · `daily_mission` · `mission_task` · `academic_state_snapshot`

`study_task.definition_of_done` is a text column and it is **required**. That is §25 in the
schema: a task is an outcome, never a duration.

`carried_from_task_id` + `carry_count` make §26 structural — an unfinished task is re-emitted as
a new task pointing at its ancestor, so overdue work is never lost *and* the planner can see how
many times something has been dodged and escalate rather than blindly stack it.

`academic_state_snapshot` is the §10 output: current week, expected topics, actual progress,
`status`, `delta_weeks`.

### H · Exams (§30–§33)
`exam_blueprint` · `exam_session` · `exam_session_question` · `exam_result_analysis` ·
`readiness_snapshot`

`readiness_snapshot` stores the six §33 sub-scores separately plus `rationale` — the system is
required to explain *why*, so the explanation is persisted alongside the number.

`exam_blueprint.rules_json` encodes §32 restrictions (no hints, no AI, navigation policy,
scoring, duration) so "hardcore mode" is configuration, not a code path.

### I · Learning methods (§19)
`learning_method` · `method_trial` · `method_effectiveness`

`method_trial` records `pre_mastery`, `post_mastery` and `retention_at_7d` per method per node.
`method_effectiveness` aggregates into `mean_gain`, `mean_retention` and a confidence interval.
This is what replaces "visual learner" — a measured effect size for *this* student, with the
honesty to say "not enough trials yet".

### J · Gamification (§36–§46)
`xp_ledger` · `level_state` · `achievement` · `achievement_state` · `streak` · `quest` · `boss` ·
`boss_phase_progress` · `unlockable` · `companion`

`achievement.kind` distinguishes `permanent | maintainable | hidden`, and `achievement_state`
keeps `best_value` alongside `current_value` — so a broken 47-day streak still records
`best = 47, current = 12` (§37, §38). A lost achievement changes `state`, never deletes history.

### K · Notifications, travel, focus (§13, §14, §35, §45)
`notification` · `reminder` · `alarm` · `travel_plan` · `focus_session`

`travel_plan.data_freshness` is an enum: `live | scheduled | estimated | unknown`. §13 forbids
pretending live data exists — so the honesty is a required column, and the UI renders it.

A `travel_plan` row is **not a cache**. A straight-line estimate is cheap to recompute and a
stale one is a missed lecture, so nothing reads these rows back to save work; the row exists
because `alarm.travel_plan_id` points at it, and an alarm whose reasoning cannot be
reconstructed is one the student is entitled to ignore. It records what was believed about the
journey at the moment the alarm was set, including how good that belief was.

Home is **not** a `campus_location`. It is identity-class data that must never leave the machine,
and `travel_plan.origin_json` already models an origin as free-form JSON rather than a location
reference — so it lives in `student_profile.preferences_json`, which the schema was evidently
expecting.

`focus_session.outcome_pct` is learning-outcome completion, not elapsed time (§35).

Migration 006 gives it the commitment that number is a fraction *of* — `task_ids_json`,
`committed_outcomes` — because a session with nothing committed can only be measured by the
clock, which is the thing §35 rules out. `held_json` keeps what was withheld mid-session until
the debrief: §45 protects flow, and suppressing a notification and losing it are different
promises.

`focus_override` is a table rather than the `override_count` column beside it, because the
reasons are the data. A count knows focus broke nine times and has discarded the only part that
could be acted on — nine breaks that all say "phone" and nine that all say "stuck" call for
opposite responses.

`study_task.actual_minutes` closes a loop open since the planner was written: every plan was
sized by estimates nothing ever checked. It is NULL for work no session timed, and that NULL is
load-bearing — a stored zero would mean "took no time" and would be indistinguishable from
"nobody measured it".

### L · AI & system (§48–§51, §56, §57)
`hardware_profile` · `model_registry` · `benchmark_result` · `provider_config` · `ai_job` ·
`ai_call` · `ai_decision` · `event_log` · `entity_version` · `setting` · `backup_manifest` ·
`migration`

`provider_config.api_key_ref` stores a **reference** (env var name / credential-store key),
never a secret (§57).

`ai_decision` is the §50 audit record — `before_json`, `after_json`, `reason`, `evidence_json`,
`confidence`. This is what powers "Chain Rule mastery 64% → 57%, because 3 consecutive
application failures".

---

## 3. Append-only history

```
event_log(seq INTEGER PRIMARY KEY AUTOINCREMENT, actor, event_kind,
          entity_kind, entity_id, payload_json, occurred_at)
```

`seq` is a monotonic logical clock for the whole student model. Two guarantees:

1. **No write without an event.** Repositories take a transaction and emit the event inside it.
   A code path that forgets is impossible, because the event emitter *is* the write path.
2. **Replay.** Given a backup plus the event log, any state is reconstructible, which is what
   makes "restore" and "undo an AI decision" real features rather than aspirations.

`entity_version` snapshots the full row on each mutation of `identity`-class tables. Storage cost
is trivial for a single student and it makes §49's "delete only where appropriate" enforceable:
the delete API on identity data can only soft-delete, and the previous version is always there.

---

## 4. Deletion policy (§49)

| Action | `identity` | `derived` | `material` |
|---|---|---|---|
| Student deletes | soft-delete, recoverable | hard delete allowed | soft-delete, blob retained |
| AI requests delete | **refused** | allowed | refused; may propose |
| Cascade from parent | never | yes | never (orphan is re-parentable) |

Deleting a course soft-deletes it and hides its content. Its attempts, errors and mastery history
remain — because §59 explicitly requires "deleted course / course reinstated" to work, and because
the student's learning history is theirs regardless of whether they still take the course.

---

## 5. Indexing

Hot paths, all covered by explicit indexes:

```
sra_item(due_at) WHERE deleted_at IS NULL AND state != 'suspended'   -- due sweep
study_task(planned_for, state)                                        -- daily mission
attempt(question_id, submitted_at)                                    -- performance history
mastery(node_id)                                                      -- unique
kg_edge(from_node_id, kind) / kg_edge(to_node_id, kind)               -- graph traversal
error_record(node_id, created_at)                                     -- pattern detection
event_log(entity_kind, entity_id, seq)                                -- audit lookup
document_chunk(document_id, ord)                                      -- reading order
assessment(course_id, scheduled_at)                                   -- exam proximity
```

Embeddings use a flat `BLOB` with in-process cosine scan. For a single student's corpus
(order 10⁴–10⁵ chunks) that is milliseconds, and it avoids a vector-DB dependency. If the corpus
outgrows it, `embedding` is the only table that changes.

---

## 6. Portability (§54)

`atlas export` produces a single `.atlasbundle` (zip):

```
manifest.json      schema version, checksums, counts, created_at, app version
data.jsonl         every table, streamed, one JSON object per row, dependency-ordered
blobs/             all referenced originals, content-addressed
event_log.jsonl    the full history
```

`atlas import` restores onto a clean install and must produce an identical `event_log` head hash.
This round-trip is a **test**, not a promise — `store/export.spec.ts` asserts it.
