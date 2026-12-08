import { describe, it, expect } from 'vitest';
import { openDb } from '../db.ts';
import { migrate, currentVersion, MIGRATIONS, SCHEMA_VERSION } from './migrate.ts';
import { DATA_CLASS } from './data-class.ts';
import { Store } from '../store.ts';

const fresh = () => openDb({ path: ':memory:' });

describe('migrations', () => {
  it('applies from zero and reports what it did', () => {
    const db = fresh();
    expect(currentVersion(db)).toBe(0);
    const r = migrate(db);
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.value.from).toBe(0);
      expect(r.value.to).toBe(SCHEMA_VERSION);
      expect(r.value.applied).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24, 25, 26, 27, 28, 29, 30, 31, 32, 33, 34, 35, 36, 37, 38, 39, 40, 41, 42, 43]);
    }
    db.close();
  });

  it('is idempotent — running twice changes nothing', () => {
    const db = fresh();
    migrate(db);
    const tablesAfterFirst = db.tableNames();
    const second = migrate(db);
    expect(second.ok).toBe(true);
    if (second.ok) expect(second.value.applied).toEqual([]);
    expect(db.tableNames()).toEqual(tablesAfterFirst);
    db.close();
  });

  it('detects a migration edited after it was applied', () => {
    const db = fresh();
    migrate(db);
    // Simulate a developer editing 001 after release.
    db.run("UPDATE migration SET checksum = 'tampered' WHERE version = 1");
    const r = migrate(db);
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.error.kind).toBe('migration_failure');
      expect(r.error.message).toMatch(/modified after it was applied/);
    }
    db.close();
  });

  it('creates the full table set', () => {
    const db = fresh();
    migrate(db);
    const tables = db.tableNames();
    // Spot-check one table from every group in DATA_MODEL §2.
    for (const t of [
      'student_profile',
      'academic_term',
      'course',
      'assessment',
      'source',
      'document',
      'extracted_fact',
      'fact_conflict',
      'kg_node',
      'kg_edge',
      'mastery',
      'tier_assignment',
      'error_record',
      'repair_plan',
      'question',
      'attempt',
      'sra_item',
      'study_task',
      'daily_mission',
      'exam_session',
      'readiness_snapshot',
      'learning_method',
      'xp_ledger',
      'achievement_state',
      'notification',
      'travel_plan',
      'ai_job',
      'ai_decision',
      'event_log',
      'entity_version',
    ]) {
      expect(tables, `missing table ${t}`).toContain(t);
    }
    expect(tables.length).toBeGreaterThanOrEqual(75);
    db.close();
  });
});

describe('data classification', () => {
  it('classifies every table in the schema', () => {
    const db = fresh();
    migrate(db);
    const unclassified = db.tableNames().filter((t) => !DATA_CLASS[t] && t !== 'sqlite_sequence');
    // An unclassified table would default to "deletable and uploadable" — the exact mistake
    // that loses a student's history. Fail loudly instead.
    expect(unclassified).toEqual([]);
    db.close();
  });

  it('does not classify tables that do not exist', () => {
    const db = fresh();
    migrate(db);
    const real = new Set([...db.tableNames(), 'sqlite_sequence']);
    const phantom = Object.keys(DATA_CLASS).filter((t) => !real.has(t));
    expect(phantom).toEqual([]);
    db.close();
  });

  it('protects student history from hard deletion', () => {
    for (const t of ['attempt', 'error_record', 'mastery_snapshot', 'event_log', 'xp_ledger']) {
      expect(DATA_CLASS[t], `${t} must be identity-class`).toBe('identity');
    }
  });
});

describe('store lifecycle', () => {
  it('opens in memory, migrates, and passes its health check', () => {
    const store = Store.memory();
    const health = store.healthCheck();
    expect(health.ok).toBe(true);
    if (health.ok) {
      expect(health.value.schemaVersion).toBe(SCHEMA_VERSION);
      expect(health.value.tables).toBeGreaterThanOrEqual(75);
      expect(health.value.events).toBe(0);
    }
    store.close();
  });

  it('enforces foreign keys', () => {
    const store = Store.memory();
    // course.term_id references a term that does not exist.
    const r = store.repo('course').insert(
      { actor: 'student', now: new Date().toISOString() as never },
      { title: 'Orphan', term_id: '00000000-0000-7000-8000-000000000000' } as never,
    );
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error.kind).toBe('constraint_violation');
    store.close();
  });

  it('refuses a repository for an unknown table', () => {
    const store = Store.memory();
    expect(() => store.repo('not_a_table')).toThrow(/unknown table/);
    store.close();
  });

  it('exposes exactly the migrations it knows about', () => {
    expect(MIGRATIONS.map((m) => m.version)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24, 25, 26, 27, 28, 29, 30, 31, 32, 33, 34, 35, 36, 37, 38, 39, 40, 41, 42, 43]);
  });
});

describe('what an export may carry', () => {
  it('never a paired phone: its row is what the sealed link key is derived from', async () => {
    const { isExported } = await import('./data-class.ts');
    expect(isExported('paired_device')).toBe(false);
    expect(isExported('seal_nonce')).toBe(false);
    expect(isExported('note')).toBe(true);
  });
});
