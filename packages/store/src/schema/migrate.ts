/**
 * Migration runner.
 *
 * Migrations are append-only and never edited after release: the checksum of an applied
 * migration is verified on every boot, so an edited migration is detected rather than
 * silently producing two divergent schemas on two machines.
 */

import { createHash } from 'node:crypto';
import { type Result, ok, err, atlasError, type AtlasError, instant } from '@atlas/contracts';
import type { Db } from '../db.ts';
import { MIGRATION_001 } from './001_initial.ts';
import { MIGRATION_002 } from './002_mastery_speed.ts';
import { MIGRATION_003 } from './003_sync.ts';
import { MIGRATION_004 } from './004_exam_answers.ts';
import { MIGRATION_005 } from './005_difficulty_state.ts';
import { MIGRATION_006 } from './006_focus.ts';
import { MIGRATION_007 } from './007_commute.ts';
import { MIGRATION_008 } from './008_scheduler.ts';
import { MIGRATION_009 } from './009_timetable.ts';
import { MIGRATION_010 } from './010_boarding.ts';
import { MIGRATION_011 } from './011_notes.ts';
import { MIGRATION_012 } from './012_note_tags.ts';
import { MIGRATION_013 } from './013_paired_device.ts';
import { MIGRATION_014 } from './014_notifications.ts';
import { MIGRATION_015 } from './015_study.ts';
import { MIGRATION_016 } from './016_question_origin.ts';
import { MIGRATION_017 } from './017_discovery_find.ts';
import { MIGRATION_018 } from './018_daily_capture.ts';
import { MIGRATION_019 } from './019_lecturers_and_predictions.ts';
import { MIGRATION_020 } from './020_intel_concepts_books.ts';
import { MIGRATION_021 } from './021_lessons.ts';
import { MIGRATION_022 } from './022_coach_and_gym.ts';
import { MIGRATION_023 } from './023_puzzle_feed.ts';
import { MIGRATION_024 } from './024_document_role.ts';
import { MIGRATION_025 } from './025_device_presence.ts';
import { MIGRATION_026 } from './026_reading_plan.ts';
import { MIGRATION_027 } from './027_cards.ts';
import { MIGRATION_028 } from './028_card_masks.ts';
import { MIGRATION_029 } from './029_grades_recall.ts';
import { MIGRATION_030 } from './030_daily_quests.ts';
import { MIGRATION_031 } from './031_card_harvest.ts';
import { MIGRATION_032 } from './032_bites.ts';
import { MIGRATION_033 } from './033_check_note.ts';
import { MIGRATION_034 } from './034_paths.ts';
import { MIGRATION_035 } from './035_trip_legs.ts';
import { MIGRATION_036 } from './036_seal_nonce.ts';
import { MIGRATION_037 } from './037_forget_never_exported_history.ts';
import { MIGRATION_038 } from './038_card_source_rect.ts';
import { MIGRATION_039 } from './039_topic_summary.ts';
import { MIGRATION_040 } from './040_share.ts';
import { MIGRATION_041 } from './041_lecturer_name.ts';
import { MIGRATION_042 } from './042_handwritten.ts';
import { MIGRATION_043 } from './043_event_colour.ts';

export interface Migration {
  readonly version: number;
  readonly name: string;
  readonly sql: string;
}

export const MIGRATIONS: readonly Migration[] = [MIGRATION_001, MIGRATION_002, MIGRATION_003, MIGRATION_004, MIGRATION_005, MIGRATION_006, MIGRATION_007, MIGRATION_008, MIGRATION_009, MIGRATION_010, MIGRATION_011, MIGRATION_012, MIGRATION_013, MIGRATION_014, MIGRATION_015, MIGRATION_016, MIGRATION_017, MIGRATION_018, MIGRATION_019, MIGRATION_020, MIGRATION_021, MIGRATION_022, MIGRATION_023, MIGRATION_024, MIGRATION_025, MIGRATION_026, MIGRATION_027, MIGRATION_028, MIGRATION_029, MIGRATION_030, MIGRATION_031, MIGRATION_032, MIGRATION_033, MIGRATION_034, MIGRATION_035, MIGRATION_036, MIGRATION_037, MIGRATION_038, MIGRATION_039, MIGRATION_040, MIGRATION_041, MIGRATION_042, MIGRATION_043];

const checksum = (sql: string): string =>
  createHash('sha256').update(sql.replace(/\s+/g, ' ').trim()).digest('hex').slice(0, 32);

export const SCHEMA_VERSION = MIGRATIONS.reduce((m, x) => Math.max(m, x.version), 0);

function migrationTableExists(db: Db): boolean {
  return (
    db.get("SELECT name FROM sqlite_master WHERE type='table' AND name='migration'") !== undefined
  );
}

export function currentVersion(db: Db): number {
  if (!migrationTableExists(db)) return 0;
  return db.pluck<number>('SELECT COALESCE(MAX(version), 0) AS v FROM migration') ?? 0;
}

/**
 * Apply every pending migration. Idempotent: running twice is a no-op.
 * Each migration plus its bookkeeping row commits in one transaction, so a failure halfway
 * cannot leave a schema that claims to be a version it is not.
 */
export function migrate(db: Db): Result<{ from: number; to: number; applied: number[] }, AtlasError> {
  const from = currentVersion(db);
  const pending = MIGRATIONS.filter((m) => m.version > from).sort((a, b) => a.version - b.version);

  const verify = verifyApplied(db, from);
  if (!verify.ok) return verify;

  const applied: number[] = [];
  for (const m of pending) {
    try {
      db.transaction(() => {
        db.exec(m.sql);
        db.run('INSERT INTO migration (version, name, checksum, applied_at) VALUES (?, ?, ?, ?)', [
          m.version,
          m.name,
          checksum(m.sql),
          instant(Date.now()),
        ]);
      });
      applied.push(m.version);
    } catch (e) {
      return err(
        atlasError('migration_failure', `migration ${m.version} (${m.name}) failed`, {
          details: { version: m.version },
          cause: e,
        }),
      );
    }
  }
  return ok({ from, to: currentVersion(db), applied });
}

/** Detect a migration that was edited after being applied — a silent schema-divergence bug. */
function verifyApplied(db: Db, from: number): Result<{ from: number; to: number; applied: number[] }, AtlasError> {
  if (from === 0) return ok({ from, to: from, applied: [] });
  for (const m of MIGRATIONS.filter((x) => x.version <= from)) {
    const row = db.get<{ checksum: string }>('SELECT checksum FROM migration WHERE version = ?', [
      m.version,
    ]);
    if (row && row.checksum !== checksum(m.sql)) {
      return err(
        atlasError(
          'migration_failure',
          `migration ${m.version} (${m.name}) was modified after it was applied`,
          { details: { version: m.version, expected: row.checksum, actual: checksum(m.sql) } },
        ),
      );
    }
  }
  return ok({ from, to: from, applied: [] });
}
