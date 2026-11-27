import { describe, it, expect } from 'vitest';
import { newUuidV7, uuidV7Timestamp, isUuid, idSchema, newId } from './ids.ts';

describe('UUIDv7 identifiers', () => {
  it('produces valid, well-formed UUIDs', () => {
    for (let i = 0; i < 200; i++) {
      const id = newUuidV7();
      expect(isUuid(id)).toBe(true);
      expect(id[14]).toBe('7'); // version nibble
      expect('89ab').toContain(id[19]); // variant nibble
    }
  });

  it('embeds the creation timestamp', () => {
    const at = Date.parse('2026-09-03T10:00:00.000Z');
    expect(uuidV7Timestamp(newUuidV7(at))).toBe(at);
  });

  it('sorts lexicographically in chronological order', () => {
    // This is why v7 and not v4: `ORDER BY id` on event_log and attempt must be chronological,
    // and random keys fragment the SQLite B-tree on append-heavy tables.
    const base = Date.parse('2026-09-03T10:00:00.000Z');
    const ids = [0, 1, 50, 1000, 86_400_000].map((d) => newUuidV7(base + d));
    expect([...ids].sort()).toEqual(ids);
  });

  it('is collision-free across a large batch at the same millisecond', () => {
    const at = Date.now();
    const ids = new Set(Array.from({ length: 20_000 }, () => newUuidV7(at)));
    expect(ids.size).toBe(20_000);
  });

  it('validates through the schema and rejects non-UUIDs', () => {
    const schema = idSchema<'CourseId'>();
    expect(schema.safeParse(newId<'CourseId'>()).success).toBe(true);
    for (const bad of ['', 'course-1', '123', 'not-a-uuid', `${newUuidV7()}x`]) {
      expect(schema.safeParse(bad).success).toBe(false);
    }
  });
});
