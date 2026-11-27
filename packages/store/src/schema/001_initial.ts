/**
 * Migration 001 — the initial schema.
 *
 * Conventions (DATA_MODEL §1):
 *   - `id` is TEXT UUIDv7 everywhere
 *   - instants are TEXT ISO-8601 UTC; civil days are TEXT 'YYYY-MM-DD'
 *   - `deleted_at` present on every student-owned table; repositories filter it by default
 *   - `version` bumped on every write (optimistic concurrency)
 *   - JSON columns hold JSON text, validated by zod on both read and write
 *
 * Each table is tagged with its data class in a comment: identity | derived | material.
 * That tag drives deletion policy, export scope and cloud-egress policy, and is asserted
 * against `DATA_CLASS` in `schema/data-class.ts` by a test — a new table without a class fails.
 */

export const MIGRATION_001 = {
  version: 1,
  name: 'initial',
  sql: /* sql */ `
--------------------------------------------------------------------------------
-- SYSTEM · audit, versioning, settings                                identity
--------------------------------------------------------------------------------

CREATE TABLE migration (
  version     INTEGER PRIMARY KEY,
  name        TEXT NOT NULL,
  checksum    TEXT NOT NULL,
  applied_at  TEXT NOT NULL
);

-- Append-only. "seq" is the logical clock of the entire student model.
CREATE TABLE event_log (
  seq          INTEGER PRIMARY KEY AUTOINCREMENT,
  id           TEXT NOT NULL UNIQUE,
  actor        TEXT NOT NULL CHECK (actor IN ('student','system','ai')),
  event_kind   TEXT NOT NULL,
  entity_kind  TEXT NOT NULL,
  entity_id    TEXT NOT NULL,
  payload_json TEXT NOT NULL DEFAULT '{}',
  occurred_at  TEXT NOT NULL
);
CREATE INDEX ix_event_entity ON event_log (entity_kind, entity_id, seq);
CREATE INDEX ix_event_time   ON event_log (occurred_at);
CREATE INDEX ix_event_kind   ON event_log (event_kind, seq);

-- Full row snapshots for identity-class tables, so nothing is ever unrecoverable.
CREATE TABLE entity_version (
  id           TEXT PRIMARY KEY,
  entity_kind  TEXT NOT NULL,
  entity_id    TEXT NOT NULL,
  version      INTEGER NOT NULL,
  snapshot_json TEXT NOT NULL,
  event_seq    INTEGER REFERENCES event_log(seq),
  created_at   TEXT NOT NULL,
  UNIQUE (entity_kind, entity_id, version)
);
CREATE INDEX ix_version_entity ON entity_version (entity_kind, entity_id, version DESC);

CREATE TABLE setting (
  key        TEXT PRIMARY KEY,
  value_json TEXT NOT NULL,
  scope      TEXT NOT NULL DEFAULT 'app',
  updated_at TEXT NOT NULL
);

CREATE TABLE backup_manifest (
  id         TEXT PRIMARY KEY,
  path       TEXT NOT NULL,
  byte_size  INTEGER NOT NULL,
  db_version INTEGER NOT NULL,
  checksum   TEXT NOT NULL,
  kind       TEXT NOT NULL CHECK (kind IN ('auto','manual','pre_migration')),
  created_at TEXT NOT NULL
);

--------------------------------------------------------------------------------
-- IDENTITY & GLOBAL ACADEMIC CONTEXT (§4)                             identity
--------------------------------------------------------------------------------

CREATE TABLE student_profile (
  id                    TEXT PRIMARY KEY,
  display_name          TEXT NOT NULL,
  time_zone             TEXT NOT NULL DEFAULT 'UTC',
  locale                TEXT NOT NULL DEFAULT 'en',
  daily_capacity_min    INTEGER NOT NULL DEFAULT 180,
  prep_minutes_default  INTEGER NOT NULL DEFAULT 45,
  buffer_minutes_default INTEGER NOT NULL DEFAULT 10,
  wake_routine_json     TEXT NOT NULL DEFAULT '{}',
  preferences_json      TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1, deleted_at TEXT
);

-- Self-referential: university > faculty > department > campus is one tree.
CREATE TABLE institution (
  id              TEXT PRIMARY KEY,
  parent_id       TEXT REFERENCES institution(id) ON DELETE RESTRICT,
  kind            TEXT NOT NULL CHECK (kind IN ('university','faculty','department','campus')),
  name            TEXT NOT NULL,
  official_domain TEXT,
  website         TEXT,
  notes           TEXT,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1, deleted_at TEXT
);
CREATE INDEX ix_institution_parent ON institution (parent_id);

CREATE TABLE academic_term (
  id              TEXT PRIMARY KEY,
  institution_id  TEXT REFERENCES institution(id) ON DELETE RESTRICT,
  name            TEXT NOT NULL,
  kind            TEXT NOT NULL CHECK (kind IN ('fall','spring','summer','winter')),
  starts_on       TEXT NOT NULL,
  ends_on         TEXT NOT NULL,
  -- The anchor the entire Academic State Engine counts weeks from (§10).
  week1_starts_on TEXT NOT NULL,
  is_active       INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1, deleted_at TEXT,
  CHECK (ends_on >= starts_on)
);
CREATE INDEX ix_term_active ON academic_term (is_active, starts_on);

CREATE TABLE academic_calendar_event (
  id          TEXT PRIMARY KEY,
  term_id     TEXT REFERENCES academic_term(id) ON DELETE RESTRICT,
  course_id   TEXT,
  kind        TEXT NOT NULL,
  title       TEXT NOT NULL,
  description TEXT,
  starts_at   TEXT NOT NULL,
  ends_at     TEXT,
  all_day     INTEGER NOT NULL DEFAULT 0,
  location_id TEXT,
  source_id   TEXT,
  confidence  REAL NOT NULL DEFAULT 1.0,
  -- Discovered calendar facts are NOT authoritative until approved (§16).
  approved    INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1, deleted_at TEXT
);
CREATE INDEX ix_calevent_time ON academic_calendar_event (starts_at);
CREATE INDEX ix_calevent_term ON academic_calendar_event (term_id, kind);

CREATE TABLE campus_location (
  id             TEXT PRIMARY KEY,
  institution_id TEXT REFERENCES institution(id) ON DELETE RESTRICT,
  name           TEXT NOT NULL,
  building       TEXT,
  room           TEXT,
  address        TEXT,
  latitude       REAL,
  longitude      REAL,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1, deleted_at TEXT
);

--------------------------------------------------------------------------------
-- COURSES (§5, §6)                                                    material
--------------------------------------------------------------------------------

CREATE TABLE course (
  id              TEXT PRIMARY KEY,
  term_id         TEXT REFERENCES academic_term(id) ON DELETE RESTRICT,
  code            TEXT,
  title           TEXT NOT NULL,
  instructor      TEXT,
  ects            REAL,
  credits         REAL,
  description     TEXT,
  color           TEXT,
  -- Student-set importance, multiplied into planner course weight (§28).
  priority_weight REAL NOT NULL DEFAULT 1.0 CHECK (priority_weight >= 0),
  grading_json    TEXT NOT NULL DEFAULT '{}',
  archived        INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1, deleted_at TEXT
);
CREATE INDEX ix_course_term ON course (term_id, archived);

CREATE TABLE course_outcome (
  id          TEXT PRIMARY KEY,
  course_id   TEXT NOT NULL REFERENCES course(id) ON DELETE RESTRICT,
  ord         INTEGER NOT NULL DEFAULT 0,
  text        TEXT NOT NULL,
  bloom_level TEXT,
  source_id   TEXT,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1, deleted_at TEXT
);
CREATE INDEX ix_outcome_course ON course_outcome (course_id, ord);

CREATE TABLE course_prerequisite (
  id              TEXT PRIMARY KEY,
  course_id       TEXT NOT NULL REFERENCES course(id) ON DELETE RESTRICT,
  prereq_course_id TEXT REFERENCES course(id) ON DELETE RESTRICT,
  prereq_text     TEXT,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1, deleted_at TEXT,
  CHECK (prereq_course_id IS NOT NULL OR prereq_text IS NOT NULL)
);

CREATE TABLE syllabus_topic (
  id            TEXT PRIMARY KEY,
  course_id     TEXT NOT NULL REFERENCES course(id) ON DELETE RESTRICT,
  week_no       INTEGER,
  ord           INTEGER NOT NULL DEFAULT 0,
  title         TEXT NOT NULL,
  description   TEXT,
  planned_start TEXT,
  planned_end   TEXT,
  source_id     TEXT,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1, deleted_at TEXT
);
CREATE INDEX ix_topic_course_week ON syllabus_topic (course_id, week_no, ord);

CREATE TABLE assessment (
  id            TEXT PRIMARY KEY,
  course_id     TEXT NOT NULL REFERENCES course(id) ON DELETE RESTRICT,
  kind          TEXT NOT NULL,
  title         TEXT NOT NULL,
  weight_pct    REAL CHECK (weight_pct IS NULL OR (weight_pct >= 0 AND weight_pct <= 100)),
  -- NULLABLE BY DESIGN (§34): a course is fully usable with no exam date.
  scheduled_at  TEXT,
  is_date_confirmed INTEGER NOT NULL DEFAULT 0,
  duration_min  INTEGER,
  location_id   TEXT REFERENCES campus_location(id) ON DELETE SET NULL,
  topic_weights_json TEXT NOT NULL DEFAULT '{}',
  source_id     TEXT,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1, deleted_at TEXT
);
CREATE INDEX ix_assessment_course ON assessment (course_id, scheduled_at);
CREATE INDEX ix_assessment_upcoming ON assessment (scheduled_at) WHERE deleted_at IS NULL;

CREATE TABLE grade (
  id            TEXT PRIMARY KEY,
  assessment_id TEXT NOT NULL REFERENCES assessment(id) ON DELETE RESTRICT,
  points        REAL NOT NULL,
  max_points    REAL NOT NULL CHECK (max_points > 0),
  pct           REAL NOT NULL,
  recorded_at   TEXT NOT NULL,
  notes         TEXT,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1, deleted_at TEXT
);

CREATE TABLE class_meeting (
  id           TEXT PRIMARY KEY,
  course_id    TEXT NOT NULL REFERENCES course(id) ON DELETE RESTRICT,
  kind         TEXT NOT NULL DEFAULT 'lecture',
  weekday      INTEGER CHECK (weekday BETWEEN 0 AND 6),
  start_minute INTEGER NOT NULL CHECK (start_minute BETWEEN 0 AND 1439),
  end_minute   INTEGER NOT NULL CHECK (end_minute BETWEEN 0 AND 1439),
  location_id  TEXT REFERENCES campus_location(id) ON DELETE SET NULL,
  instructor   TEXT,
  starts_on    TEXT,
  ends_on      TEXT,
  recurrence   TEXT NOT NULL DEFAULT 'weekly',
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1, deleted_at TEXT,
  CHECK (end_minute > start_minute)
);
CREATE INDEX ix_meeting_course ON class_meeting (course_id, weekday, start_minute);

CREATE TABLE course_resource (
  id          TEXT PRIMARY KEY,
  course_id   TEXT NOT NULL REFERENCES course(id) ON DELETE RESTRICT,
  kind        TEXT NOT NULL,
  title       TEXT NOT NULL,
  author      TEXT,
  url         TEXT,
  document_id TEXT,
  is_required INTEGER NOT NULL DEFAULT 0,
  source_id   TEXT,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1, deleted_at TEXT
);
CREATE INDEX ix_resource_course ON course_resource (course_id, kind);

--------------------------------------------------------------------------------
-- SOURCES, PROVENANCE & INGESTION (§7, §16, §17)                      material
--------------------------------------------------------------------------------

CREATE TABLE source (
  id           TEXT PRIMARY KEY,
  kind         TEXT NOT NULL CHECK (kind IN ('url','file','manual','discovery','ai_generated')),
  uri          TEXT,
  domain       TEXT,
  title        TEXT,
  retrieved_at TEXT,
  http_status  INTEGER,
  content_hash TEXT,
  trust_score  REAL,
  is_official  INTEGER NOT NULL DEFAULT 0,
  excerpt      TEXT,
  notes        TEXT,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1, deleted_at TEXT
);
CREATE INDEX ix_source_domain ON source (domain);
CREATE UNIQUE INDEX ux_source_hash ON source (content_hash) WHERE content_hash IS NOT NULL;

CREATE TABLE source_trust_signal (
  id          TEXT PRIMARY KEY,
  source_id   TEXT NOT NULL REFERENCES source(id) ON DELETE CASCADE,
  signal      TEXT NOT NULL,
  value       TEXT NOT NULL,
  weight      REAL NOT NULL DEFAULT 0,
  observed_at TEXT NOT NULL
);
CREATE INDEX ix_trust_source ON source_trust_signal (source_id);

CREATE TABLE source_approval (
  id         TEXT PRIMARY KEY,
  source_id  TEXT NOT NULL REFERENCES source(id) ON DELETE CASCADE,
  state      TEXT NOT NULL CHECK (state IN ('discovered','analyzed','pending','approved','rejected','superseded')),
  decided_by TEXT CHECK (decided_by IN ('student','auto')),
  decided_at TEXT,
  reason     TEXT,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1, deleted_at TEXT
);
CREATE INDEX ix_approval_state ON source_approval (state, created_at);

CREATE TABLE document (
  id          TEXT PRIMARY KEY,
  source_id   TEXT REFERENCES source(id) ON DELETE RESTRICT,
  course_id   TEXT REFERENCES course(id) ON DELETE RESTRICT,
  filename    TEXT NOT NULL,
  mime        TEXT NOT NULL,
  byte_size   INTEGER NOT NULL,
  blob_hash   TEXT NOT NULL,
  page_count  INTEGER,
  ingest_state TEXT NOT NULL DEFAULT 'received',
  ingest_error TEXT,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1, deleted_at TEXT
);
CREATE INDEX ix_document_course ON document (course_id, ingest_state);

CREATE TABLE document_page (
  id          TEXT PRIMARY KEY,
  document_id TEXT NOT NULL REFERENCES document(id) ON DELETE CASCADE,
  page_no     INTEGER NOT NULL,
  width       INTEGER, height INTEGER,
  image_blob_hash TEXT,
  text_layer  TEXT,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1, deleted_at TEXT,
  UNIQUE (document_id, page_no)
);

CREATE TABLE document_chunk (
  id          TEXT PRIMARY KEY,
  document_id TEXT NOT NULL REFERENCES document(id) ON DELETE CASCADE,
  page_no     INTEGER,
  ord         INTEGER NOT NULL,
  text        TEXT NOT NULL,
  token_count INTEGER,
  bbox_json   TEXT,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1, deleted_at TEXT
);
CREATE INDEX ix_chunk_doc ON document_chunk (document_id, ord);

CREATE TABLE media_asset (
  id          TEXT PRIMARY KEY,
  kind        TEXT NOT NULL,
  blob_hash   TEXT NOT NULL,
  mime        TEXT NOT NULL,
  width       INTEGER, height INTEGER,
  captured_at TEXT,
  exif_json   TEXT,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1, deleted_at TEXT
);

CREATE TABLE ocr_result (
  id              TEXT PRIMARY KEY,
  document_page_id TEXT REFERENCES document_page(id) ON DELETE CASCADE,
  media_asset_id  TEXT REFERENCES media_asset(id) ON DELETE CASCADE,
  engine          TEXT NOT NULL,
  model           TEXT,
  text            TEXT,
  latex           TEXT,
  confidence      REAL NOT NULL,
  -- Low confidence is surfaced, never silently trusted (§60).
  needs_review    INTEGER NOT NULL DEFAULT 0,
  regions_json    TEXT,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1, deleted_at TEXT,
  CHECK (document_page_id IS NOT NULL OR media_asset_id IS NOT NULL)
);
CREATE INDEX ix_ocr_review ON ocr_result (needs_review) WHERE needs_review = 1;

CREATE TABLE embedding (
  id         TEXT PRIMARY KEY,
  owner_kind TEXT NOT NULL,
  owner_id   TEXT NOT NULL,
  model      TEXT NOT NULL,
  dim        INTEGER NOT NULL,
  vector     BLOB NOT NULL,
  created_at TEXT NOT NULL,
  UNIQUE (owner_kind, owner_id, model)
);

-- Extraction NEVER writes to course/assessment directly. It proposes facts (§6).
CREATE TABLE extracted_fact (
  id           TEXT PRIMARY KEY,
  source_id    TEXT REFERENCES source(id) ON DELETE RESTRICT,
  document_id  TEXT REFERENCES document(id) ON DELETE RESTRICT,
  page_no      INTEGER,
  subject_kind TEXT NOT NULL,
  subject_id   TEXT,
  field        TEXT NOT NULL,
  value_json   TEXT NOT NULL,
  confidence   REAL NOT NULL,
  status       TEXT NOT NULL DEFAULT 'proposed'
               CHECK (status IN ('proposed','accepted','rejected','conflicted')),
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1, deleted_at TEXT
);
CREATE INDEX ix_fact_subject ON extracted_fact (subject_kind, subject_id, field, status);

CREATE TABLE fact_conflict (
  id           TEXT PRIMARY KEY,
  subject_kind TEXT NOT NULL,
  subject_id   TEXT,
  field        TEXT NOT NULL,
  resolution   TEXT NOT NULL DEFAULT 'unresolved'
               CHECK (resolution IN ('unresolved','resolved','manual','deferred')),
  chosen_fact_id TEXT REFERENCES extracted_fact(id) ON DELETE SET NULL,
  resolved_at  TEXT,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1, deleted_at TEXT
);
CREATE INDEX ix_conflict_open ON fact_conflict (resolution) WHERE resolution = 'unresolved';

CREATE TABLE fact_conflict_candidate (
  id          TEXT PRIMARY KEY,
  conflict_id TEXT NOT NULL REFERENCES fact_conflict(id) ON DELETE CASCADE,
  fact_id     TEXT NOT NULL REFERENCES extracted_fact(id) ON DELETE CASCADE,
  UNIQUE (conflict_id, fact_id)
);

--------------------------------------------------------------------------------
-- KNOWLEDGE GRAPH (§9)                                                material
--------------------------------------------------------------------------------

CREATE TABLE kg_node (
  id             TEXT PRIMARY KEY,
  -- NULL course_id means a GLOBAL concept: this is how cross-course edges exist
  -- without duplicating the node (§9).
  course_id      TEXT REFERENCES course(id) ON DELETE RESTRICT,
  kind           TEXT NOT NULL,
  label          TEXT NOT NULL,
  slug           TEXT NOT NULL,
  description    TEXT,
  difficulty     REAL NOT NULL DEFAULT 0.5 CHECK (difficulty BETWEEN 0 AND 1),
  exam_relevance REAL NOT NULL DEFAULT 0.5 CHECK (exam_relevance BETWEEN 0 AND 1),
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1, deleted_at TEXT
);
CREATE UNIQUE INDEX ux_node_slug ON kg_node (COALESCE(course_id,''), slug) WHERE deleted_at IS NULL;
CREATE INDEX ix_node_course ON kg_node (course_id, kind);

CREATE TABLE kg_edge (
  id           TEXT PRIMARY KEY,
  from_node_id TEXT NOT NULL REFERENCES kg_node(id) ON DELETE CASCADE,
  to_node_id   TEXT NOT NULL REFERENCES kg_node(id) ON DELETE CASCADE,
  kind         TEXT NOT NULL,
  weight       REAL NOT NULL DEFAULT 1.0,
  confidence   REAL NOT NULL DEFAULT 1.0,
  source_id    TEXT REFERENCES source(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1, deleted_at TEXT,
  CHECK (from_node_id <> to_node_id),
  UNIQUE (from_node_id, to_node_id, kind)
);
CREATE INDEX ix_edge_from ON kg_edge (from_node_id, kind);
CREATE INDEX ix_edge_to   ON kg_edge (to_node_id, kind);

CREATE TABLE kg_node_source (
  id       TEXT PRIMARY KEY,
  node_id  TEXT NOT NULL REFERENCES kg_node(id) ON DELETE CASCADE,
  source_id TEXT REFERENCES source(id) ON DELETE CASCADE,
  chunk_id TEXT REFERENCES document_chunk(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL
);
CREATE INDEX ix_nodesource_node ON kg_node_source (node_id);

CREATE TABLE node_topic_link (
  id       TEXT PRIMARY KEY,
  node_id  TEXT NOT NULL REFERENCES kg_node(id) ON DELETE CASCADE,
  topic_id TEXT NOT NULL REFERENCES syllabus_topic(id) ON DELETE CASCADE,
  UNIQUE (node_id, topic_id)
);

--------------------------------------------------------------------------------
-- MASTERY, TIER, ERRORS (§20-§23)                                     identity
--------------------------------------------------------------------------------

CREATE TABLE mastery (
  id                  TEXT PRIMARY KEY,
  node_id             TEXT NOT NULL REFERENCES kg_node(id) ON DELETE RESTRICT,
  -- Seven dimensions stored separately. There is no single AI-supplied number (§20).
  recall              REAL NOT NULL DEFAULT 0,
  understanding       REAL NOT NULL DEFAULT 0,
  application         REAL NOT NULL DEFAULT 0,
  problem_solving     REAL NOT NULL DEFAULT 0,
  transfer            REAL NOT NULL DEFAULT 0,
  retention           REAL NOT NULL DEFAULT 0,
  consistency         REAL NOT NULL DEFAULT 0,
  dimension_evidence_json TEXT NOT NULL DEFAULT '{}',
  recent_scores_json  TEXT NOT NULL DEFAULT '[]',
  evidence_count      INTEGER NOT NULL DEFAULT 0,
  effective_evidence  REAL NOT NULL DEFAULT 0,
  composite           REAL NOT NULL DEFAULT 0,
  integrity_flag      TEXT NOT NULL DEFAULT 'normal',
  last_evidence_at    TEXT,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1, deleted_at TEXT,
  UNIQUE (node_id)
);

CREATE TABLE mastery_snapshot (
  id              TEXT PRIMARY KEY,
  node_id         TEXT NOT NULL REFERENCES kg_node(id) ON DELETE RESTRICT,
  dimensions_json TEXT NOT NULL,
  composite       REAL NOT NULL,
  evidence_count  INTEGER NOT NULL,
  delta           REAL NOT NULL DEFAULT 0,
  reason          TEXT,
  rationale_json  TEXT,
  created_at      TEXT NOT NULL
);
CREATE INDEX ix_msnap_node ON mastery_snapshot (node_id, created_at DESC);

CREATE TABLE tier_assignment (
  id           TEXT PRIMARY KEY,
  node_id      TEXT NOT NULL REFERENCES kg_node(id) ON DELETE RESTRICT,
  tier         TEXT NOT NULL CHECK (tier IN ('S','A','B','C','D')),
  score        REAL NOT NULL,
  factors_json TEXT NOT NULL,
  computed_at  TEXT NOT NULL,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1, deleted_at TEXT,
  UNIQUE (node_id)
);
CREATE INDEX ix_tier_rank ON tier_assignment (tier, score DESC);

CREATE TABLE tier_history (
  id           TEXT PRIMARY KEY,
  node_id      TEXT NOT NULL REFERENCES kg_node(id) ON DELETE RESTRICT,
  from_tier    TEXT,
  to_tier      TEXT NOT NULL,
  score        REAL NOT NULL,
  factors_json TEXT NOT NULL,
  changed_at   TEXT NOT NULL
);
CREATE INDEX ix_tierhist_node ON tier_history (node_id, changed_at DESC);

CREATE TABLE error_record (
  id                   TEXT PRIMARY KEY,
  attempt_id           TEXT,
  node_id              TEXT NOT NULL REFERENCES kg_node(id) ON DELETE RESTRICT,
  prerequisite_node_id TEXT REFERENCES kg_node(id) ON DELETE SET NULL,
  error_type           TEXT NOT NULL,
  severity             TEXT NOT NULL DEFAULT 'moderate',
  description          TEXT,
  root_cause           TEXT,
  confidence           REAL NOT NULL DEFAULT 0.5,
  detected_by          TEXT NOT NULL DEFAULT 'kernel'
                       CHECK (detected_by IN ('kernel','ai','student')),
  first_wrong_step     INTEGER,
  under_time_pressure  INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1, deleted_at TEXT
);
CREATE INDEX ix_error_node ON error_record (node_id, created_at DESC);
CREATE INDEX ix_error_type ON error_record (error_type, created_at DESC);

CREATE TABLE error_pattern (
  id          TEXT PRIMARY KEY,
  node_id     TEXT NOT NULL REFERENCES kg_node(id) ON DELETE RESTRICT,
  error_type  TEXT NOT NULL,
  occurrences INTEGER NOT NULL DEFAULT 1,
  first_seen  TEXT NOT NULL,
  last_seen   TEXT NOT NULL,
  resolved_at TEXT,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1, deleted_at TEXT,
  UNIQUE (node_id, error_type)
);
CREATE INDEX ix_pattern_open ON error_pattern (resolved_at, last_seen);

CREATE TABLE repair_plan (
  id                   TEXT PRIMARY KEY,
  trigger_error_id     TEXT REFERENCES error_record(id) ON DELETE SET NULL,
  target_node_id       TEXT NOT NULL REFERENCES kg_node(id) ON DELETE RESTRICT,
  prerequisite_node_id TEXT NOT NULL REFERENCES kg_node(id) ON DELETE RESTRICT,
  depth                INTEGER NOT NULL DEFAULT 1,
  state                TEXT NOT NULL DEFAULT 'open'
                       CHECK (state IN ('open','active','retesting','closed','abandoned')),
  closed_at            TEXT,
  outcome              TEXT,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1, deleted_at TEXT
);
CREATE INDEX ix_repair_active ON repair_plan (state, created_at);

CREATE TABLE repair_step (
  id             TEXT PRIMARY KEY,
  repair_plan_id TEXT NOT NULL REFERENCES repair_plan(id) ON DELETE CASCADE,
  ord            INTEGER NOT NULL,
  kind           TEXT NOT NULL CHECK (kind IN ('diagnose','teach','practice','retest','return')),
  node_id        TEXT REFERENCES kg_node(id) ON DELETE SET NULL,
  task_id        TEXT,
  state          TEXT NOT NULL DEFAULT 'planned',
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1, deleted_at TEXT,
  UNIQUE (repair_plan_id, ord)
);

--------------------------------------------------------------------------------
-- QUESTIONS, ATTEMPTS, SPACED REPETITION (§24, §29)                   material/identity
--------------------------------------------------------------------------------

CREATE TABLE question (
  id             TEXT PRIMARY KEY,
  course_id      TEXT REFERENCES course(id) ON DELETE RESTRICT,
  node_id        TEXT REFERENCES kg_node(id) ON DELETE RESTRICT,
  kind           TEXT NOT NULL,
  level          TEXT NOT NULL,
  prompt         TEXT NOT NULL,
  prompt_latex   TEXT,
  answer_key     TEXT,
  rubric_json    TEXT,
  expected_steps_json TEXT,
  est_minutes    REAL NOT NULL DEFAULT 5,
  generated_by   TEXT,
  source_id      TEXT REFERENCES source(id) ON DELETE SET NULL,
  -- Questions that are merely tedious rather than genuinely hard are rejected (§30).
  quality_score  REAL,
  quality_notes  TEXT,
  content_hash   TEXT,
  retired        INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1, deleted_at TEXT
);
CREATE INDEX ix_question_node ON question (node_id, level, retired);
CREATE UNIQUE INDEX ux_question_hash ON question (content_hash) WHERE content_hash IS NOT NULL;

CREATE TABLE question_option (
  id          TEXT PRIMARY KEY,
  question_id TEXT NOT NULL REFERENCES question(id) ON DELETE CASCADE,
  ord         INTEGER NOT NULL,
  text        TEXT NOT NULL,
  is_correct  INTEGER NOT NULL DEFAULT 0,
  distractor_rationale TEXT,
  UNIQUE (question_id, ord)
);

CREATE TABLE attempt (
  id              TEXT PRIMARY KEY,
  question_id     TEXT REFERENCES question(id) ON DELETE RESTRICT,
  exam_session_id TEXT,
  task_id         TEXT,
  node_id         TEXT REFERENCES kg_node(id) ON DELETE RESTRICT,
  mode            TEXT NOT NULL CHECK (mode IN ('practice','sra','exam','repair','diagnostic')),
  started_at      TEXT NOT NULL,
  submitted_at    TEXT,
  duration_ms     INTEGER,
  response_text   TEXT,
  response_latex  TEXT,
  media_asset_id  TEXT REFERENCES media_asset(id) ON DELETE SET NULL,
  self_confidence REAL,
  correctness     TEXT NOT NULL DEFAULT 'pending',
  score           REAL,
  max_score       REAL,
  graded_by       TEXT NOT NULL DEFAULT 'pending',
  grader_confidence REAL,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1, deleted_at TEXT
);
CREATE INDEX ix_attempt_question ON attempt (question_id, submitted_at DESC);
CREATE INDEX ix_attempt_node ON attempt (node_id, submitted_at DESC);
CREATE INDEX ix_attempt_pending ON attempt (graded_by) WHERE graded_by = 'pending';

CREATE TABLE attempt_step (
  id               TEXT PRIMARY KEY,
  attempt_id       TEXT NOT NULL REFERENCES attempt(id) ON DELETE CASCADE,
  ord              INTEGER NOT NULL,
  text             TEXT,
  latex            TEXT,
  is_valid         INTEGER,
  invalidates_from INTEGER,
  comment          TEXT,
  node_id          TEXT REFERENCES kg_node(id) ON DELETE SET NULL,
  UNIQUE (attempt_id, ord)
);

CREATE TABLE sra_item (
  id          TEXT PRIMARY KEY,
  node_id     TEXT REFERENCES kg_node(id) ON DELETE RESTRICT,
  question_id TEXT REFERENCES question(id) ON DELETE RESTRICT,
  kind        TEXT NOT NULL DEFAULT 'concept',
  stability   REAL NOT NULL DEFAULT 0,
  difficulty  REAL NOT NULL DEFAULT 5 CHECK (difficulty BETWEEN 1 AND 10),
  reps        INTEGER NOT NULL DEFAULT 0,
  lapses      INTEGER NOT NULL DEFAULT 0,
  state       TEXT NOT NULL DEFAULT 'new'
              CHECK (state IN ('new','learning','review','relearning','suspended')),
  due_at      TEXT,
  last_reviewed_at TEXT,
  interval_days REAL NOT NULL DEFAULT 0,
  target_retention REAL NOT NULL DEFAULT 0.9,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1, deleted_at TEXT
);
CREATE INDEX ix_sra_due ON sra_item (due_at) WHERE deleted_at IS NULL AND state <> 'suspended';
CREATE INDEX ix_sra_node ON sra_item (node_id);

CREATE TABLE sra_review (
  id          TEXT PRIMARY KEY,
  sra_item_id TEXT NOT NULL REFERENCES sra_item(id) ON DELETE CASCADE,
  attempt_id  TEXT REFERENCES attempt(id) ON DELETE SET NULL,
  rating      TEXT NOT NULL CHECK (rating IN ('again','hard','good','easy')),
  reviewed_at TEXT NOT NULL,
  elapsed_days REAL NOT NULL DEFAULT 0,
  scheduled_days REAL NOT NULL DEFAULT 0,
  retrievability_before REAL,
  stability_before REAL,
  stability_after REAL,
  state_before TEXT,
  state_after  TEXT
);
CREATE INDEX ix_srareview_item ON sra_review (sra_item_id, reviewed_at DESC);

--------------------------------------------------------------------------------
-- PLANNING, TASKS, MISSIONS (§10, §25-§28)                            identity
--------------------------------------------------------------------------------

CREATE TABLE study_task (
  id             TEXT PRIMARY KEY,
  course_id      TEXT REFERENCES course(id) ON DELETE RESTRICT,
  node_id        TEXT REFERENCES kg_node(id) ON DELETE RESTRICT,
  repair_plan_id TEXT REFERENCES repair_plan(id) ON DELETE SET NULL,
  sra_item_id    TEXT REFERENCES sra_item(id) ON DELETE SET NULL,
  kind           TEXT NOT NULL,
  title          TEXT NOT NULL,
  objective      TEXT NOT NULL,
  -- REQUIRED: a task is an outcome, never a duration (§25).
  definition_of_done TEXT NOT NULL,
  est_minutes    REAL NOT NULL DEFAULT 15,
  priority_score REAL NOT NULL DEFAULT 0,
  tier           TEXT,
  state          TEXT NOT NULL DEFAULT 'planned'
                 CHECK (state IN ('planned','active','done','overdue','skipped','cancelled')),
  planned_for    TEXT,
  due_at         TEXT,
  completed_at   TEXT,
  -- Overdue work is re-emitted, never deleted (§26).
  carried_from_task_id TEXT REFERENCES study_task(id) ON DELETE SET NULL,
  carry_count    INTEGER NOT NULL DEFAULT 0,
  rationale_json TEXT,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1, deleted_at TEXT
);
CREATE INDEX ix_task_day ON study_task (planned_for, state);
CREATE INDEX ix_task_open ON study_task (state, priority_score DESC) WHERE deleted_at IS NULL;
CREATE INDEX ix_task_carry ON study_task (carried_from_task_id);

CREATE TABLE daily_mission (
  id             TEXT PRIMARY KEY,
  mission_date   TEXT NOT NULL,
  generated_at   TEXT NOT NULL,
  state          TEXT NOT NULL DEFAULT 'active',
  target_outcomes INTEGER NOT NULL DEFAULT 0,
  completed_outcomes INTEGER NOT NULL DEFAULT 0,
  completion_pct REAL NOT NULL DEFAULT 0,
  capacity_min   INTEGER NOT NULL DEFAULT 180,
  notes          TEXT,
  rationale_json TEXT,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1, deleted_at TEXT,
  UNIQUE (mission_date)
);

CREATE TABLE mission_task (
  id         TEXT PRIMARY KEY,
  mission_id TEXT NOT NULL REFERENCES daily_mission(id) ON DELETE CASCADE,
  task_id    TEXT NOT NULL REFERENCES study_task(id) ON DELETE CASCADE,
  ord        INTEGER NOT NULL,
  is_carried INTEGER NOT NULL DEFAULT 0,
  UNIQUE (mission_id, task_id)
);

CREATE TABLE academic_state_snapshot (
  id              TEXT PRIMARY KEY,
  term_id         TEXT REFERENCES academic_term(id) ON DELETE CASCADE,
  course_id       TEXT REFERENCES course(id) ON DELETE CASCADE,
  computed_at     TEXT NOT NULL,
  current_week    INTEGER NOT NULL,
  expected_week   INTEGER NOT NULL,
  actual_progress_week REAL NOT NULL,
  delta_weeks     REAL NOT NULL,
  status          TEXT NOT NULL,
  expected_topics_json TEXT NOT NULL DEFAULT '[]',
  detail_json     TEXT NOT NULL DEFAULT '{}'
);
CREATE INDEX ix_state_recent ON academic_state_snapshot (computed_at DESC);

--------------------------------------------------------------------------------
-- EXAMS (§30-§33)                                                     identity
--------------------------------------------------------------------------------

CREATE TABLE exam_blueprint (
  id             TEXT PRIMARY KEY,
  course_id      TEXT NOT NULL REFERENCES course(id) ON DELETE RESTRICT,
  assessment_id  TEXT REFERENCES assessment(id) ON DELETE SET NULL,
  title          TEXT NOT NULL,
  difficulty_profile TEXT NOT NULL DEFAULT 'hardcore',
  duration_min   INTEGER NOT NULL DEFAULT 90,
  question_count INTEGER NOT NULL DEFAULT 10,
  topic_weights_json TEXT NOT NULL DEFAULT '{}',
  -- §32 restrictions are configuration, not a code path.
  rules_json     TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1, deleted_at TEXT
);

CREATE TABLE exam_session (
  id           TEXT PRIMARY KEY,
  blueprint_id TEXT REFERENCES exam_blueprint(id) ON DELETE SET NULL,
  course_id    TEXT REFERENCES course(id) ON DELETE RESTRICT,
  mode         TEXT NOT NULL CHECK (mode IN ('practice','simulation','hardcore','boss')),
  started_at   TEXT NOT NULL,
  ended_at     TEXT,
  duration_min INTEGER,
  state        TEXT NOT NULL DEFAULT 'in_progress',
  total_score  REAL, max_score REAL, pct REAL,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1, deleted_at TEXT
);
CREATE INDEX ix_exam_course ON exam_session (course_id, started_at DESC);

CREATE TABLE exam_session_question (
  id              TEXT PRIMARY KEY,
  exam_session_id TEXT NOT NULL REFERENCES exam_session(id) ON DELETE CASCADE,
  question_id     TEXT NOT NULL REFERENCES question(id) ON DELETE RESTRICT,
  ord             INTEGER NOT NULL,
  points          REAL NOT NULL DEFAULT 1,
  attempt_id      TEXT REFERENCES attempt(id) ON DELETE SET NULL,
  time_spent_ms   INTEGER,
  flagged         INTEGER NOT NULL DEFAULT 0,
  UNIQUE (exam_session_id, ord)
);

CREATE TABLE exam_result_analysis (
  id              TEXT PRIMARY KEY,
  exam_session_id TEXT NOT NULL REFERENCES exam_session(id) ON DELETE CASCADE,
  topic_breakdown_json TEXT NOT NULL DEFAULT '{}',
  error_breakdown_json TEXT NOT NULL DEFAULT '{}',
  time_analysis_json   TEXT NOT NULL DEFAULT '{}',
  weak_nodes_json      TEXT NOT NULL DEFAULT '[]',
  predicted_risk_json  TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL
);

CREATE TABLE readiness_snapshot (
  id            TEXT PRIMARY KEY,
  course_id     TEXT REFERENCES course(id) ON DELETE CASCADE,
  assessment_id TEXT REFERENCES assessment(id) ON DELETE CASCADE,
  conceptual    REAL NOT NULL,
  recall        REAL NOT NULL,
  application   REAL NOT NULL,
  hard_problems REAL NOT NULL,
  transfer      REAL NOT NULL,
  retention     REAL NOT NULL,
  overall       REAL NOT NULL,
  -- Readiness over 40% of the syllabus is a sampling error, and the UI must say so.
  coverage      REAL NOT NULL DEFAULT 0,
  risk          TEXT NOT NULL CHECK (risk IN ('low','moderate','high','critical')),
  rationale     TEXT,
  rationale_json TEXT,
  computed_at   TEXT NOT NULL
);
CREATE INDEX ix_readiness_recent ON readiness_snapshot (assessment_id, computed_at DESC);

--------------------------------------------------------------------------------
-- LEARNING METHODS (§19)                                              identity
--------------------------------------------------------------------------------

CREATE TABLE learning_method (
  id          TEXT PRIMARY KEY,
  key         TEXT NOT NULL UNIQUE,
  name        TEXT NOT NULL,
  description TEXT,
  applicable_kinds_json TEXT NOT NULL DEFAULT '[]',
  enabled     INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1, deleted_at TEXT
);

CREATE TABLE method_trial (
  id           TEXT PRIMARY KEY,
  method_id    TEXT NOT NULL REFERENCES learning_method(id) ON DELETE RESTRICT,
  node_id      TEXT REFERENCES kg_node(id) ON DELETE SET NULL,
  task_id      TEXT REFERENCES study_task(id) ON DELETE SET NULL,
  context_key  TEXT NOT NULL DEFAULT '',
  started_at   TEXT NOT NULL,
  ended_at     TEXT,
  pre_mastery  REAL,
  post_mastery REAL,
  retention_at_7d REAL,
  outcome_score REAL,
  notes        TEXT,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1, deleted_at TEXT
);
CREATE INDEX ix_trial_method ON method_trial (method_id, context_key);

CREATE TABLE method_effectiveness (
  id            TEXT PRIMARY KEY,
  method_id     TEXT NOT NULL REFERENCES learning_method(id) ON DELETE CASCADE,
  context_key   TEXT NOT NULL,
  trials        INTEGER NOT NULL DEFAULT 0,
  mean_gain     REAL NOT NULL DEFAULT 0,
  mean_retention REAL NOT NULL DEFAULT 0,
  -- Beta posterior for Thompson sampling.
  alpha         REAL NOT NULL DEFAULT 1,
  beta          REAL NOT NULL DEFAULT 1,
  ci_json       TEXT,
  rank          INTEGER,
  updated_at    TEXT NOT NULL,
  UNIQUE (method_id, context_key)
);

--------------------------------------------------------------------------------
-- GAMIFICATION (§36-§46)                                              identity
--------------------------------------------------------------------------------

CREATE TABLE xp_ledger (
  id          TEXT PRIMARY KEY,
  amount      INTEGER NOT NULL,
  reason_kind TEXT NOT NULL,
  reason_id   TEXT,
  multiplier  REAL NOT NULL DEFAULT 1,
  description TEXT,
  awarded_at  TEXT NOT NULL
);
CREATE INDEX ix_xp_time ON xp_ledger (awarded_at DESC);

CREATE TABLE level_state (
  id           TEXT PRIMARY KEY,
  level        INTEGER NOT NULL DEFAULT 1,
  xp_total     INTEGER NOT NULL DEFAULT 0,
  xp_into_level INTEGER NOT NULL DEFAULT 0,
  xp_to_next   INTEGER NOT NULL DEFAULT 100,
  title        TEXT,
  updated_at   TEXT NOT NULL
);

CREATE TABLE achievement (
  id          TEXT PRIMARY KEY,
  key         TEXT NOT NULL UNIQUE,
  name        TEXT NOT NULL,
  description TEXT NOT NULL,
  kind        TEXT NOT NULL CHECK (kind IN ('permanent','maintainable','hidden')),
  criteria_json TEXT NOT NULL DEFAULT '{}',
  xp_reward   INTEGER NOT NULL DEFAULT 0,
  unlock_json TEXT,
  icon        TEXT,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1, deleted_at TEXT
);

CREATE TABLE achievement_state (
  id             TEXT PRIMARY KEY,
  achievement_id TEXT NOT NULL REFERENCES achievement(id) ON DELETE CASCADE,
  state          TEXT NOT NULL DEFAULT 'locked' CHECK (state IN ('locked','earned','lost')),
  earned_at      TEXT,
  lost_at        TEXT,
  -- A broken 47-day streak still records best = 47 (§37, §38).
  best_value     REAL NOT NULL DEFAULT 0,
  current_value  REAL NOT NULL DEFAULT 0,
  times_earned   INTEGER NOT NULL DEFAULT 0,
  updated_at     TEXT NOT NULL,
  UNIQUE (achievement_id)
);

CREATE TABLE streak (
  id      TEXT PRIMARY KEY,
  kind    TEXT NOT NULL UNIQUE,
  current INTEGER NOT NULL DEFAULT 0,
  best    INTEGER NOT NULL DEFAULT 0,
  last_incremented_on TEXT,
  broken_at TEXT,
  updated_at TEXT NOT NULL
);

CREATE TABLE quest (
  id          TEXT PRIMARY KEY,
  kind        TEXT NOT NULL CHECK (kind IN ('main','side','challenge','boss')),
  title       TEXT NOT NULL,
  description TEXT,
  course_id   TEXT REFERENCES course(id) ON DELETE CASCADE,
  node_id     TEXT REFERENCES kg_node(id) ON DELETE CASCADE,
  state       TEXT NOT NULL DEFAULT 'available',
  progress    REAL NOT NULL DEFAULT 0,
  target      REAL NOT NULL DEFAULT 1,
  rewards_json TEXT NOT NULL DEFAULT '{}',
  expires_at  TEXT,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1, deleted_at TEXT
);

CREATE TABLE boss (
  id            TEXT PRIMARY KEY,
  course_id     TEXT REFERENCES course(id) ON DELETE CASCADE,
  assessment_id TEXT REFERENCES assessment(id) ON DELETE SET NULL,
  name          TEXT NOT NULL,
  state         TEXT NOT NULL DEFAULT 'locked',
  defeated_at   TEXT,
  rewards_json  TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1, deleted_at TEXT
);

CREATE TABLE boss_phase_progress (
  id       TEXT PRIMARY KEY,
  boss_id  TEXT NOT NULL REFERENCES boss(id) ON DELETE CASCADE,
  phase_no INTEGER NOT NULL,
  name     TEXT NOT NULL,
  state    TEXT NOT NULL DEFAULT 'locked',
  score    REAL,
  exam_session_id TEXT REFERENCES exam_session(id) ON DELETE SET NULL,
  completed_at TEXT,
  UNIQUE (boss_id, phase_no)
);

CREATE TABLE unlockable (
  id          TEXT PRIMARY KEY,
  kind        TEXT NOT NULL CHECK (kind IN ('theme','companion','environment','cosmetic','effect')),
  key         TEXT NOT NULL UNIQUE,
  name        TEXT NOT NULL,
  description TEXT,
  requirement_json TEXT NOT NULL DEFAULT '{}',
  unlocked_at TEXT,
  is_equipped INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1, deleted_at TEXT
);

CREATE TABLE companion (
  id            TEXT PRIMARY KEY,
  key           TEXT NOT NULL UNIQUE,
  name          TEXT NOT NULL,
  persona       TEXT NOT NULL,
  comment_style TEXT,
  unlockable_id TEXT REFERENCES unlockable(id) ON DELETE SET NULL,
  is_active     INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1, deleted_at TEXT
);

--------------------------------------------------------------------------------
-- NOTIFICATIONS, TRAVEL, FOCUS (§13, §14, §35, §45)                   derived
--------------------------------------------------------------------------------

CREATE TABLE notification (
  id            TEXT PRIMARY KEY,
  kind          TEXT NOT NULL,
  title         TEXT NOT NULL,
  body          TEXT,
  severity      TEXT NOT NULL DEFAULT 'info',
  channel       TEXT NOT NULL DEFAULT 'in_app',
  scheduled_for TEXT,
  sent_at       TEXT,
  read_at       TEXT,
  action_json   TEXT,
  entity_kind   TEXT, entity_id TEXT,
  -- Achievement toasts wait for a natural break rather than interrupting (§45).
  defer_until_break INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1, deleted_at TEXT
);
CREATE INDEX ix_notif_pending ON notification (scheduled_for) WHERE sent_at IS NULL;

CREATE TABLE reminder (
  id             TEXT PRIMARY KEY,
  entity_kind    TEXT NOT NULL,
  entity_id      TEXT NOT NULL,
  offset_minutes INTEGER NOT NULL,
  channel        TEXT NOT NULL DEFAULT 'push',
  enabled        INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1, deleted_at TEXT
);

CREATE TABLE travel_plan (
  id              TEXT PRIMARY KEY,
  origin_json     TEXT NOT NULL,
  destination_location_id TEXT REFERENCES campus_location(id) ON DELETE CASCADE,
  depart_at       TEXT NOT NULL,
  arrive_by       TEXT NOT NULL,
  legs_json       TEXT NOT NULL DEFAULT '[]',
  duration_min    REAL NOT NULL,
  provider        TEXT,
  -- §13: never present estimated data as live. This column makes the honesty structural.
  data_freshness  TEXT NOT NULL DEFAULT 'unknown'
                  CHECK (data_freshness IN ('live','scheduled','estimated','unknown')),
  computed_at     TEXT NOT NULL,
  valid_until     TEXT
);

CREATE TABLE alarm (
  id              TEXT PRIMARY KEY,
  class_meeting_id TEXT REFERENCES class_meeting(id) ON DELETE CASCADE,
  assessment_id   TEXT REFERENCES assessment(id) ON DELETE CASCADE,
  target_at       TEXT NOT NULL,
  wake_at         TEXT NOT NULL,
  prep_minutes    INTEGER NOT NULL DEFAULT 45,
  buffer_minutes  INTEGER NOT NULL DEFAULT 10,
  travel_plan_id  TEXT REFERENCES travel_plan(id) ON DELETE SET NULL,
  state           TEXT NOT NULL DEFAULT 'scheduled',
  platform        TEXT,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1, deleted_at TEXT
);
CREATE INDEX ix_alarm_wake ON alarm (wake_at) WHERE state = 'scheduled';

CREATE TABLE focus_session (
  id           TEXT PRIMARY KEY,
  mission_id   TEXT REFERENCES daily_mission(id) ON DELETE SET NULL,
  started_at   TEXT NOT NULL,
  ended_at     TEXT,
  blocked_json TEXT NOT NULL DEFAULT '[]',
  override_count INTEGER NOT NULL DEFAULT 0,
  override_reason TEXT,
  -- Outcome completion, NOT elapsed time (§35).
  outcome_pct  REAL NOT NULL DEFAULT 0,
  state        TEXT NOT NULL DEFAULT 'active',
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1, deleted_at TEXT
);

--------------------------------------------------------------------------------
-- AI & HARDWARE (§48-§51, §56, §57)                                   derived
--------------------------------------------------------------------------------

CREATE TABLE hardware_profile (
  id            TEXT PRIMARY KEY,
  cpu           TEXT, cores INTEGER, threads INTEGER,
  ram_gb        REAL,
  gpu           TEXT, vram_gb REAL, compute_capability TEXT,
  os            TEXT,
  runtimes_json TEXT NOT NULL DEFAULT '[]',
  probed_at     TEXT NOT NULL
);

CREATE TABLE model_registry (
  id             TEXT PRIMARY KEY,
  provider       TEXT NOT NULL,
  model          TEXT NOT NULL,
  roles_json     TEXT NOT NULL DEFAULT '[]',
  capabilities_json TEXT NOT NULL DEFAULT '[]',
  context_tokens INTEGER,
  params_b       REAL,
  quant          TEXT,
  size_gb        REAL,
  local          INTEGER NOT NULL DEFAULT 1,
  cost_in_per_mtok  REAL NOT NULL DEFAULT 0,
  cost_out_per_mtok REAL NOT NULL DEFAULT 0,
  enabled        INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1, deleted_at TEXT,
  UNIQUE (provider, model)
);

CREATE TABLE benchmark_result (
  id              TEXT PRIMARY KEY,
  model_registry_id TEXT NOT NULL REFERENCES model_registry(id) ON DELETE CASCADE,
  task_kind       TEXT NOT NULL,
  tokens_per_sec  REAL,
  first_token_ms  REAL,
  quality_score   REAL,
  vram_used_gb    REAL,
  fits_in_vram    INTEGER,
  notes           TEXT,
  ran_at          TEXT NOT NULL
);
CREATE INDEX ix_bench_model ON benchmark_result (model_registry_id, task_kind);

CREATE TABLE provider_config (
  id          TEXT PRIMARY KEY,
  provider    TEXT NOT NULL UNIQUE,
  base_url    TEXT,
  -- A REFERENCE (env var name / credential-store key). Never a secret (§57).
  api_key_ref TEXT,
  enabled     INTEGER NOT NULL DEFAULT 0,
  priority    INTEGER NOT NULL DEFAULT 100,
  data_policy_json TEXT NOT NULL DEFAULT '{}',
  rate_limit_json  TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1, deleted_at TEXT
);

CREATE TABLE ai_job (
  id            TEXT PRIMARY KEY,
  task_kind     TEXT NOT NULL,
  payload_json  TEXT NOT NULL,
  state         TEXT NOT NULL DEFAULT 'queued'
                CHECK (state IN ('queued','running','succeeded','failed','dead','cancelled')),
  attempts      INTEGER NOT NULL DEFAULT 0,
  max_attempts  INTEGER NOT NULL DEFAULT 5,
  provider      TEXT, model TEXT,
  priority      INTEGER NOT NULL DEFAULT 100,
  scheduled_for TEXT,
  started_at    TEXT, finished_at TEXT,
  error         TEXT,
  result_json   TEXT,
  entity_kind   TEXT, entity_id TEXT,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1, deleted_at TEXT
);
CREATE INDEX ix_job_runnable ON ai_job (state, priority, scheduled_for);

CREATE TABLE ai_call (
  id                TEXT PRIMARY KEY,
  job_id            TEXT REFERENCES ai_job(id) ON DELETE SET NULL,
  provider          TEXT NOT NULL,
  model             TEXT NOT NULL,
  task_kind         TEXT NOT NULL,
  prompt_tokens     INTEGER NOT NULL DEFAULT 0,
  completion_tokens INTEGER NOT NULL DEFAULT 0,
  latency_ms        INTEGER,
  cost_estimate_usd REAL NOT NULL DEFAULT 0,
  cached            INTEGER NOT NULL DEFAULT 0,
  success           INTEGER NOT NULL DEFAULT 1,
  error             TEXT,
  called_at         TEXT NOT NULL
);
CREATE INDEX ix_call_time ON ai_call (called_at DESC);
CREATE INDEX ix_call_cost ON ai_call (called_at, cost_estimate_usd);

-- The §50 audit record: "Chain Rule 64% -> 57%, because 3 consecutive application failures".
CREATE TABLE ai_decision (
  id            TEXT PRIMARY KEY,
  decision_kind TEXT NOT NULL,
  entity_kind   TEXT NOT NULL,
  entity_id     TEXT NOT NULL,
  before_json   TEXT,
  after_json    TEXT,
  reason        TEXT NOT NULL,
  evidence_json TEXT NOT NULL DEFAULT '[]',
  model         TEXT,
  confidence    REAL,
  reviewed_by_student INTEGER NOT NULL DEFAULT 0,
  reverted      INTEGER NOT NULL DEFAULT 0,
  created_at    TEXT NOT NULL
);
CREATE INDEX ix_decision_entity ON ai_decision (entity_kind, entity_id, created_at DESC);
CREATE INDEX ix_decision_time ON ai_decision (created_at DESC);
`,
} as const;
