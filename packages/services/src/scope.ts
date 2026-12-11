/**
 * One course or all of them: every practice screen can be narrowed to a single course ("only
 * Physics today") or show everything the student takes. The narrowing arrives as `?course=<id>` and
 * is read here, the same way everywhere, so an id that is not an id is simply "every course".
 */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The course a request is narrowed to, or null for every course. */
export function scopeOf(query: unknown): string | null {
  const raw = query !== null && typeof query === 'object' ? (query as { course?: unknown }).course : undefined;
  return typeof raw === 'string' && UUID.test(raw) ? raw : null;
}

/**
 * SQL for the course a topic node belongs to: its own, or the syllabus topic it is linked to.
 * `column` is a column name written in code (such as `l.node_id`), never anything a request sent.
 */
export function nodeCourseSql(column: string): string {
  if (!/^[a-z_]+(\.[a-z_]+)?$/.test(column)) throw new Error('nodeCourseSql takes a column name');
  return `COALESCE((SELECT kn.course_id FROM kg_node kn WHERE kn.id = ${column}),
    (SELECT st.course_id FROM node_topic_link ntl JOIN syllabus_topic st ON st.id = ntl.topic_id WHERE ntl.node_id = ${column} LIMIT 1))`;
}
