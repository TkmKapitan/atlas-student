import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { instant, newId } from '@atlas/contracts';
import { Store } from './store.ts';
import { studentContext, aiContext, systemContext } from './events.ts';

const NOW = instant('2026-09-03T09:00:00.000Z');
const ctx = studentContext(NOW);

let store: Store;

/** A minimal but valid academic context: institution -> term -> course. */
function seedCourse(s: Store) {
  const inst = s.repo('institution').insert(ctx, {
    kind: 'university',
    name: 'Test University',
    official_domain: 'test.edu',
  });
  if (!inst.ok) throw new Error(inst.error.message);

  const term = s.repo('academic_term').insert(ctx, {
    institution_id: inst.value.id,
    name: 'Fall 2026',
    kind: 'fall',
    starts_on: '2026-09-21',
    ends_on: '2027-01-15',
    week1_starts_on: '2026-09-21',
    is_active: 1,
  });
  if (!term.ok) throw new Error(term.error.message);

  const course = s.repo('course').insert(ctx, {
    term_id: term.value.id,
    code: 'MATH101',
    title: 'Calculus I',
    ects: 6,
  });
  if (!course.ok) throw new Error(course.error.message);

  return { institutionId: String(inst.value.id), termId: String(term.value.id), courseId: String(course.value.id) };
}

beforeEach(() => {
  store = Store.memory();
});
afterEach(() => {
  store.close();
});

describe('the event-log invariant', () => {
  it('emits exactly one event per mutation, for every repository', () => {
    // This is the structural guarantee from ARCHITECTURE §1: a write that skips the audit log
    // is impossible, because the event emitter IS the write path. Asserted empirically rather
    // than trusted, because "someone will remember to log it" is how audit trails rot.
    const tables = [
      'institution',
      'academic_term',
      'course',
      'syllabus_topic',
      'assessment',
      'kg_node',
      'question',
      'study_task',
      'source',
    ] as const;

    const seed = seedCourse(store);
    const rows: Record<string, string> = {};
    const minimal: Record<string, Record<string, unknown>> = {
      institution: { kind: 'faculty', name: 'Engineering' },
      academic_term: {
        name: 'Spring 2027',
        kind: 'spring',
        starts_on: '2027-02-01',
        ends_on: '2027-06-01',
        week1_starts_on: '2027-02-01',
      },
      course: { term_id: seed.termId, title: 'Physics I' },
      syllabus_topic: { course_id: seed.courseId, title: 'Limits', week_no: 1 },
      assessment: { course_id: seed.courseId, kind: 'midterm', title: 'Midterm' },
      kg_node: { course_id: seed.courseId, kind: 'concept', label: 'Limits', slug: 'limits' },
      question: { course_id: seed.courseId, kind: 'numeric', level: 'basic', prompt: 'lim x->0?' },
      study_task: {
        course_id: seed.courseId,
        kind: 'learn',
        title: 'Learn limits',
        objective: 'Understand limits',
        definition_of_done: 'Solve 5 limit problems unaided',
      },
      source: { kind: 'manual', title: 'Lecture notes' },
    };

    for (const table of tables) {
      const before = store.events.count();
      const r = store.repo(table).insert(ctx, minimal[table] as never);
      expect(r.ok, `${table} insert: ${r.ok ? '' : r.error.message}`).toBe(true);
      if (!r.ok) continue;
      rows[table] = String(r.value.id);
      expect(store.events.count(), `${table} insert must emit 1 event`).toBe(before + 1);
    }

    for (const table of tables) {
      const before = store.events.count();
      const u = store.repo(table).update(ctx, rows[table]!, { updated_at: NOW } as never);
      expect(u.ok).toBe(true);
      expect(store.events.count(), `${table} update must emit 1 event`).toBe(before + 1);
    }

    for (const table of tables) {
      const before = store.events.count();
      const d = store.repo(table).softDelete(ctx, rows[table]!);
      expect(d.ok, `${table} softDelete`).toBe(true);
      expect(store.events.count(), `${table} softDelete must emit 1 event`).toBe(before + 1);
    }
  });

  it('records no event when the write fails', () => {
    const before = store.events.count();
    const r = store.repo('course').insert(ctx, {
      title: 'Orphan',
      term_id: newId(), // violates the foreign key
    } as never);
    expect(r.ok).toBe(false);
    // The log must never claim a change that did not happen.
    expect(store.events.count()).toBe(before);
  });

  it('keeps a full history per entity', () => {
    const { courseId } = seedCourse(store);
    store.repo('course').update(ctx, courseId, { title: 'Calculus I (revised)' } as never);
    store.repo('course').update(ctx, courseId, { instructor: 'Dr. Riemann' } as never);

    const history = store.events.forEntity('course', courseId);
    expect(history.map((e) => e.eventKind)).toEqual([
      'course.created',
      'course.updated',
      'course.updated',
    ]);
    // Before/after payloads make the audit viewer possible without re-deriving anything.
    expect(history[1]!.payload).toMatchObject({
      before: { title: 'Calculus I' },
      after: { title: 'Calculus I (revised)' },
    });
  });

  it('snapshots identity-class rows but not material-class ones', () => {
    const { courseId } = seedCourse(store);
    const node = store.repo('kg_node').insert(ctx, {
      course_id: courseId,
      kind: 'concept',
      label: 'Chain Rule',
      slug: 'chain-rule',
    });
    expect(node.ok).toBe(true);
    if (!node.ok) return;

    const task = store.repo('study_task').insert(ctx, {
      course_id: courseId,
      node_id: node.value.id,
      kind: 'learn',
      title: 'Learn chain rule',
      objective: 'Apply the chain rule',
      definition_of_done: 'Differentiate 10 composites unaided',
    });
    expect(task.ok).toBe(true);
    if (!task.ok) return;

    // study_task is identity-class: every version is recoverable.
    store.repo('study_task').update(ctx, String(task.value.id), { title: 'v2' } as never);
    const versions = store.events.versions('study_task', String(task.value.id));
    expect(versions.length).toBe(2);
    expect(versions[0]!.version).toBe(2);

    // kg_node is material-class: audited, but not snapshotted row-by-row.
    expect(store.events.versions('kg_node', String(node.value.id))).toEqual([]);
  });

  it('attributes AI-driven changes and links them to a decision', () => {
    const { courseId } = seedCourse(store);
    const decisionId = newId<'AiDecisionId'>();
    store.repo('course').update(aiContext(decisionId, NOW), courseId, {
      description: 'Extracted from syllabus',
    } as never);

    const last = store.events.forEntity('course', courseId).at(-1)!;
    expect(last.actor).toBe('ai');
    expect(last.payload.aiDecisionId).toBe(decisionId);
  });
});

describe('deletion policy', () => {
  it('refuses to hard-delete identity-class data, even for the student', () => {
    const { courseId } = seedCourse(store);
    const task = store.repo('study_task').insert(ctx, {
      course_id: courseId,
      kind: 'learn',
      title: 'T',
      objective: 'O',
      definition_of_done: 'D',
    });
    if (!task.ok) throw new Error(task.error.message);

    const r = store.repo('study_task').hardDelete(ctx, String(task.value.id));
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.error.kind).toBe('protected_history');
      expect(r.error.message).toMatch(/cannot be permanently deleted/);
    }
    // Still there.
    expect(store.repo('study_task').exists(String(task.value.id))).toBe(true);
  });

  it('refuses to hard-delete material-class data', () => {
    const { courseId } = seedCourse(store);
    const r = store.repo('course').hardDelete(ctx, courseId);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error.kind).toBe('protected_history');
  });

  it('allows hard deletion of derived data, which is rebuildable', () => {
    const r = store.repo('notification').insert(ctx, { kind: 'test', title: 'hello' } as never);
    if (!r.ok) throw new Error(r.error.message);
    expect(store.repo('notification').hardDelete(ctx, String(r.value.id)).ok).toBe(true);
  });

  it('never lets an AI worker hard-delete anything, even derived data', () => {
    const r = store.repo('notification').insert(ctx, { kind: 'test', title: 'hello' } as never);
    if (!r.ok) throw new Error(r.error.message);
    const d = store.repo('notification').hardDelete(aiContext(newId(), NOW), String(r.value.id));
    expect(d.ok).toBe(false);
    if (!d.ok) expect(d.error.kind).toBe('forbidden');
  });

  it('hides soft-deleted rows from reads but keeps them recoverable', () => {
    const { courseId } = seedCourse(store);
    const repo = store.repo('course');

    expect(repo.softDelete(ctx, courseId, 'dropped the course').ok).toBe(true);
    expect(repo.findById(courseId)).toBeUndefined();
    expect(repo.findById(courseId, { includeDeleted: true })).toBeDefined();
    expect(repo.findAll().length).toBe(0);

    // §59 requires "deleted course / course reinstated" to work.
    expect(repo.restore(ctx, courseId).ok).toBe(true);
    expect(repo.findById(courseId)).toBeDefined();
  });
});

describe('concurrency and validation', () => {
  it('rejects a stale write via optimistic locking', () => {
    const { courseId } = seedCourse(store);
    const repo = store.repo('course');
    const v1 = repo.findById(courseId)!;

    expect(repo.update(ctx, courseId, { title: 'A' } as never, Number(v1.version)).ok).toBe(true);
    // Second writer still holds version 1 — the desktop, the phone and the job runner all
    // write to the same rows, so this is a real scenario, not a theoretical one.
    const stale = repo.update(ctx, courseId, { title: 'B' } as never, Number(v1.version));
    expect(stale.ok).toBe(false);
    if (!stale.ok) expect(stale.error.kind).toBe('version_mismatch');
    expect(repo.findById(courseId)!.title).toBe('A');
  });

  it('increments version on every write', () => {
    const { courseId } = seedCourse(store);
    const repo = store.repo('course');
    expect(Number(repo.findById(courseId)!.version)).toBe(1);
    repo.update(ctx, courseId, { title: 'x' } as never);
    expect(Number(repo.findById(courseId)!.version)).toBe(2);
    repo.update(ctx, courseId, { title: 'y' } as never);
    expect(Number(repo.findById(courseId)!.version)).toBe(3);
  });

  it('catches a mistyped column instead of silently dropping the value', () => {
    const { termId } = seedCourse(store);
    const r = store.repo('course').insert(ctx, {
      term_id: termId,
      title: 'Typo course',
      instrutcor: 'Dr. Typo', // deliberate typo
    } as never);
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.error.kind).toBe('validation_failed');
      expect(r.error.message).toMatch(/instrutcor/);
    }
  });

  it('rolls back the whole transaction when any step fails', () => {
    const { termId } = seedCourse(store);
    const before = store.events.count();
    const courseCount = store.repo('course').count();

    expect(() =>
      store.transaction(() => {
        const a = store.repo('course').insert(ctx, { term_id: termId, title: 'Ok' } as never);
        expect(a.ok).toBe(true);
        throw new Error('something failed later in the use-case');
      }),
    ).toThrow('something failed later');

    expect(store.repo('course').count()).toBe(courseCount);
    expect(store.events.count()).toBe(before);
  });

  it('supports nested transactions via savepoints', () => {
    const { termId } = seedCourse(store);
    const before = store.repo('course').count();

    store.transaction(() => {
      store.repo('course').insert(ctx, { term_id: termId, title: 'Outer' } as never);
      try {
        store.transaction(() => {
          store.repo('course').insert(ctx, { term_id: termId, title: 'Inner' } as never);
          throw new Error('inner failed');
        });
      } catch {
        // Inner rolls back to its savepoint; the outer transaction survives.
      }
    });

    expect(store.repo('course').count()).toBe(before + 1);
    expect(store.repo('course').findOrThrow({ title: 'Outer' }).length).toBe(1);
    expect(store.repo('course').findOrThrow({ title: 'Inner' }).length).toBe(0);
  });
});

describe('upsert on a natural key', () => {
  it('creates then updates the same row', () => {
    const { courseId } = seedCourse(store);
    const node = store.repo('kg_node').insert(ctx, {
      course_id: courseId,
      kind: 'concept',
      label: 'Limits',
      slug: 'limits',
    });
    if (!node.ok) throw new Error(node.error.message);
    const nodeId = String(node.value.id);

    const first = store.repo('mastery').upsertBy(systemContext(NOW), 'node_id', nodeId, {
      composite: 0.2,
    } as never);
    expect(first.ok).toBe(true);

    const second = store.repo('mastery').upsertBy(systemContext(NOW), 'node_id', nodeId, {
      composite: 0.45,
    } as never);
    expect(second.ok).toBe(true);

    expect(store.repo('mastery').count()).toBe(1);
    if (second.ok) expect(Number(second.value.composite)).toBeCloseTo(0.45);
  });
});
