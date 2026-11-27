import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { instant } from '@atlas/contracts';
import { Store } from './store.ts';
import { studentContext } from './events.ts';
import { compile, checkIdentifier, MAX_LIMIT } from './query.ts';

const ctx = studentContext(instant('2026-09-04T09:00:00.000Z'));
let store: Store;

function seed() {
  const inst = store.repo('institution').insert(ctx, { kind: 'university', name: 'Test U' });
  if (!inst.ok) throw new Error(inst.error.message);
  const term = store.repo('academic_term').insert(ctx, {
    institution_id: inst.value.id, name: 'Fall 2026', kind: 'fall',
    starts_on: '2026-09-21', ends_on: '2027-01-15', week1_starts_on: '2026-09-21', is_active: 1,
  });
  if (!term.ok) throw new Error(term.error.message);
  for (const [code, title, ects] of [
    ['MATH101', 'Calculus I', 6],
    ['PHYS101', 'Physics I', 5],
    ['CMPE150', 'Programming', 8],
  ] as const) {
    store.repo('course').insert(ctx, { term_id: term.value.id, code, title, ects });
  }
  return String(term.value.id);
}

beforeEach(() => {
  store = Store.memory();
});
afterEach(() => {
  store.close();
});

const COLUMNS = new Set(['id', 'title', 'code', 'ects', 'deleted_at']);

describe('identifier validation', () => {
  it('accepts only known, well-formed identifiers', () => {
    expect(checkIdentifier('title', COLUMNS, 'column').ok).toBe(true);
    expect(checkIdentifier('unknown_col', COLUMNS, 'column').ok).toBe(false);
  });

  it('rejects every shape an injection attempt takes', () => {
    const attacks = [
      'title; DROP TABLE course',
      'title--',
      'title/*',
      "title' OR '1'='1",
      'title)',
      'title UNION SELECT',
      '1=1',
      '*',
      '',
      ' title',
      'title ',
      'ta ble',
      'x'.repeat(200),
    ];
    for (const a of attacks) {
      const r = checkIdentifier(a, COLUMNS, 'column');
      expect(r.ok, `should reject: ${JSON.stringify(a)}`).toBe(false);
    }
  });
});

describe('compiled queries bind values and never interpolate them', () => {
  it('puts every value in the parameter list', () => {
    const r = compile(
      [
        { column: 'code', op: 'eq', value: "'; DROP TABLE course; --" },
        { column: 'ects', op: 'gte', value: 5 },
      ],
      {},
      COLUMNS,
      true,
    );
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value.whereSql).toBe(' WHERE code = ? AND ects >= ? AND deleted_at IS NULL');
    // The dangerous string is data, not SQL.
    expect(r.value.params).toEqual(["'; DROP TABLE course; --", 5]);
    expect(r.value.whereSql).not.toContain('DROP');
  });

  it('refuses a malicious ORDER BY', () => {
    const r = compile({}, { orderBy: { column: 'title; DELETE FROM course' } }, COLUMNS, true);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error.kind).toBe('validation_failed');
  });

  it('refuses a malicious sort direction', () => {
    const r = compile(
      {},
      { orderBy: { column: 'title', direction: 'asc; DROP TABLE course' as never } },
      COLUMNS,
      true,
    );
    expect(r.ok).toBe(false);
  });

  it('refuses non-integer or negative limits', () => {
    for (const limit of [-1, 1.5, NaN, Infinity, MAX_LIMIT + 1]) {
      expect(compile({}, { limit }, COLUMNS, true).ok, `limit ${limit}`).toBe(false);
    }
    expect(compile({}, { limit: 0 }, COLUMNS, true).ok).toBe(true);
    expect(compile({}, { limit: MAX_LIMIT }, COLUMNS, true).ok).toBe(true);
  });

  it('handles an empty IN list without producing invalid SQL', () => {
    const inEmpty = compile([{ column: 'code', op: 'in', value: [] }], {}, COLUMNS, false);
    expect(inEmpty.ok).toBe(true);
    if (inEmpty.ok) expect(inEmpty.value.whereSql).toBe(' WHERE 0'); // matches nothing

    const notInEmpty = compile([{ column: 'code', op: 'notIn', value: [] }], {}, COLUMNS, false);
    expect(notInEmpty.ok).toBe(true);
    if (notInEmpty.ok) expect(notInEmpty.value.whereSql).toBe(' WHERE 1'); // matches everything
  });

  it('caps the size of an IN list', () => {
    const huge = Array.from({ length: 1001 }, (_, i) => String(i));
    expect(compile([{ column: 'code', op: 'in', value: huge }], {}, COLUMNS, false).ok).toBe(false);
  });

  it('requires a scalar for scalar operators', () => {
    expect(compile([{ column: 'code', op: 'eq' }], {}, COLUMNS, false).ok).toBe(false);
    expect(compile([{ column: 'code', op: 'eq', value: ['a'] as never }], {}, COLUMNS, false).ok).toBe(false);
  });

  it('always applies the soft-delete filter unless explicitly waived', () => {
    const on = compile({}, {}, COLUMNS, true);
    const off = compile({}, { includeDeleted: true }, COLUMNS, true);
    expect(on.ok && on.value.whereSql).toContain('deleted_at IS NULL');
    expect(off.ok && off.value.whereSql).toBe('');
  });
});

describe('repository query surface', () => {
  it('has no method that accepts a SQL string', () => {
    // The strongest guarantee is structural: a caller cannot pass a WHERE clause even if they
    // want to, so no future code path can forward user input into one.
    const repo = store.repo('course') as unknown as Record<string, unknown>;
    for (const name of ['findWhere', 'query', 'raw', 'sql', 'execute']) {
      expect(repo[name], `repository must not expose ${name}`).toBeUndefined();
    }
  });

  it('finds by criteria and orders safely', () => {
    seed();
    const courses = store.repo('course');
    const byEcts = courses.findOrThrow({}, { orderBy: { column: 'ects', direction: 'desc' } });
    expect(byEcts.map((c) => c.code)).toEqual(['CMPE150', 'MATH101', 'PHYS101']);

    const found = courses.findOne({ code: 'MATH101' });
    expect(found?.title).toBe('Calculus I');
  });

  it('returns a handled error for an unknown column rather than throwing', () => {
    seed();
    const r = store.repo('course').find({ not_a_column: 'x' });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error.kind).toBe('validation_failed');
  });

  it('treats a hostile value as data, leaving the table intact', () => {
    seed();
    const before = store.repo('course').count();
    const r = store.repo('course').find({ code: "x'; DROP TABLE course; --" });
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.value).toEqual([]);
    expect(store.repo('course').count()).toBe(before);
    expect(store.db.tableNames()).toContain('course');
  });

  it('supports comparison, range and set operators', () => {
    seed();
    const courses = store.repo('course');
    expect(courses.count([{ column: 'ects', op: 'gte', value: 6 }])).toBe(2);
    expect(courses.count([{ column: 'code', op: 'in', value: ['MATH101', 'PHYS101'] }])).toBe(2);
    expect(courses.count([{ column: 'code', op: 'like', value: '%101' }])).toBe(2);
    expect(courses.count([{ column: 'instructor', op: 'isNull' }])).toBe(3);
  });

  it('paginates deterministically', () => {
    seed();
    const courses = store.repo('course');
    const page = (offset: number) =>
      courses.findOrThrow({}, { orderBy: { column: 'code' }, limit: 2, offset });
    expect(page(0).map((c) => c.code)).toEqual(['CMPE150', 'MATH101']);
    expect(page(2).map((c) => c.code)).toEqual(['PHYS101']);
  });

  it('validates the key column in upsertBy', () => {
    const r = store.repo('mastery').upsertBy(ctx, 'node_id; DROP TABLE mastery', 'x', {});
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error.kind).toBe('validation_failed');
    expect(store.db.tableNames()).toContain('mastery');
  });
});
