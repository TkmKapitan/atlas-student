/**
 * Migration 021 — Lessons: the teachers, their videos, and how each one landed.
 *
 * **Channels.** `lesson_channel` is every teaching channel ATLAS knows of and what the student
 * made of it: a favourite (first in every course it teaches), one suggested to them, one they
 * turned down — with the reason, so the next suggestion can take it into account — or merely known.
 *
 * **Videos.** `lesson_video` is a channel's catalogue as far as ATLAS has read it: titles, the
 * playlists a video sits in (which say which course it belongs to), and its length. Public
 * metadata, rebuildable from YouTube — derived.
 *
 * **Verdicts.** `lesson_feedback` is the student's one tap after a video: got it, partly, not. It is
 * how ATLAS learns whose explanations work for them without setting a test per teacher.
 *
 * The teaching channels' videos that the hourly sweep used to drop into the video feed are
 * retired from it here: the feed is Edutainment now, and those videos are Lessons.
 */

export const MIGRATION_021 = {
  version: 21,
  name: 'lessons',
  sql: /* sql */ `
CREATE TABLE lesson_channel (
  id            TEXT PRIMARY KEY,
  channel_id    TEXT NOT NULL,
  name          TEXT NOT NULL,
  state         TEXT NOT NULL DEFAULT 'known'
                CHECK (state IN ('favourite', 'suggested', 'known', 'rejected')),
  reject_reason TEXT,
  -- curated: ATLAS's own list. student: added by name. search: found by "look for more".
  source        TEXT NOT NULL DEFAULT 'curated' CHECK (source IN ('curated', 'student', 'search')),
  synced_at     TEXT,
  -- rss: the latest fifteen uploads. api: the course playlists, read with the student's YouTube key.
  sync_mode     TEXT CHECK (sync_mode IN ('rss', 'api')),
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1, deleted_at TEXT
);
CREATE UNIQUE INDEX ux_lesson_channel ON lesson_channel (channel_id) WHERE deleted_at IS NULL;

CREATE TABLE lesson_video (
  id            TEXT PRIMARY KEY,
  video_id      TEXT NOT NULL,
  channel_id    TEXT NOT NULL,
  title         TEXT NOT NULL,
  -- The playlists it sits in, one per line: what says which course it is for.
  context       TEXT NOT NULL DEFAULT '',
  seconds       INTEGER,
  published_at  TEXT,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1, deleted_at TEXT
);
CREATE UNIQUE INDEX ux_lesson_video ON lesson_video (video_id) WHERE deleted_at IS NULL;
CREATE INDEX ix_lesson_video_channel ON lesson_video (channel_id) WHERE deleted_at IS NULL;

CREATE TABLE lesson_feedback (
  id            TEXT PRIMARY KEY,
  video_id      TEXT NOT NULL,
  channel_id    TEXT NOT NULL,
  course_id     TEXT REFERENCES course(id) ON DELETE SET NULL,
  topic_id      TEXT REFERENCES syllabus_topic(id) ON DELETE SET NULL,
  verdict       TEXT NOT NULL CHECK (verdict IN ('got_it', 'partly', 'not')),
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1, deleted_at TEXT
);
CREATE INDEX ix_lesson_feedback_channel ON lesson_feedback (channel_id) WHERE deleted_at IS NULL;
CREATE UNIQUE INDEX ux_lesson_feedback ON lesson_feedback (video_id, IFNULL(topic_id, '')) WHERE deleted_at IS NULL;

UPDATE discovery_find
   SET deleted_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
 WHERE deleted_at IS NULL AND state = 'new' AND provider = 'youtube'
   AND author IN ('Professor Leonard', 'MIT OpenCourseWare', 'Khan Academy', 'freeCodeCamp.org',
                  'Stanford Online', 'Steve Brunton', 'The Organic Chemistry Tutor');
`,
} as const;
