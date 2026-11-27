/**
 * Everything ATLAS knows, as one web — the picture Obsidian's graph view draws for notes, for the
 * whole of a term.
 *
 * Nodes: each course (a hub), each topic of it, each note. Lines: a topic to its course, a topic to
 * the topics it needs (prerequisites), a note to the topic it is about, a note to the notes it
 * links. The layout is not decided here: the screen runs the physics, so the web moves and can be
 * pulled about, the way the student knows it from Obsidian. What each node is — learned, started,
 * untouched; how many cards it has — comes from the same record as everything else.
 */

import type { AtlasApp } from './app.ts';
import { runwayView } from './runway.ts';
import { listTopics } from './setup.ts';
import { num } from './util.ts';

export type WebNodeKind = 'course' | 'topic' | 'note';
export type WebEdgeKind = 'course' | 'prerequisite' | 'note-topic' | 'note-note';

export interface WebNode {
  readonly id: string;
  readonly kind: WebNodeKind;
  readonly label: string;
  /** The course a topic or note belongs to: its colour on the graph. */
  readonly courseId: string | null;
  readonly course: string | null;
  readonly weekNo: number | null;
  /** For a topic: where its work stands. */
  readonly state: 'learned' | 'started' | 'untouched' | null;
  readonly cards: number;
}

export interface WebEdge {
  readonly from: string;
  readonly to: string;
  readonly kind: WebEdgeKind;
}

export interface WebGraph {
  readonly nodes: readonly WebNode[];
  readonly edges: readonly WebEdge[];
  readonly courses: readonly { readonly id: string; readonly label: string; readonly title: string }[];
}

export function webGraph(app: AtlasApp): WebGraph {
  const nodes: WebNode[] = [];
  const edges: WebEdge[] = [];
  const seen = new Set<string>();

  // Where each topic stands, from the runway's own reading of the record.
  const state = new Map<string, WebNode['state']>();
  for (const course of runwayView(app).courses) {
    for (const week of course.weeks) {
      for (const t of week.topics) state.set(t.nodeId, t.state === 'learned' ? 'learned' : t.state === 'untouched' ? 'untouched' : 'started');
    }
  }
  const cards = new Map(
    app.store.db
      .all<{ node_id: string; n: number }>(`SELECT node_id, COUNT(*) AS n FROM card WHERE deleted_at IS NULL AND node_id IS NOT NULL GROUP BY node_id`)
      .map((r) => [r.node_id, num(r.n)]),
  );

  const courses = app.store
    .repo('course')
    .findAll({ orderBy: [{ column: 'code' }, { column: 'title' }] })
    .filter((c) => num(c.archived) !== 1);
  const courseOfNode = new Map<string, { id: string; label: string }>();

  for (const course of courses) {
    const id = String(course.id);
    const label = String(course.code ?? course.title);
    nodes.push({ id: `course:${id}`, kind: 'course', label, courseId: id, course: label, weekNo: null, state: null, cards: 0 });
    for (const t of listTopics(app, id)) {
      if (t.nodeId === null) continue;
      const nodeId = String(t.nodeId);
      if (seen.has(nodeId)) continue;
      seen.add(nodeId);
      courseOfNode.set(nodeId, { id, label });
      nodes.push({ id: nodeId, kind: 'topic', label: t.title, courseId: id, course: label, weekNo: t.weekNo, state: state.get(nodeId) ?? 'untouched', cards: cards.get(nodeId) ?? 0 });
      edges.push({ from: nodeId, to: `course:${id}`, kind: 'course' });
    }
  }

  for (const e of app.store.db.all<{ from_node_id: string; to_node_id: string }>(
    `SELECT from_node_id, to_node_id FROM kg_edge WHERE deleted_at IS NULL AND kind = 'prerequisite_of'`,
  )) {
    if (seen.has(e.from_node_id) && seen.has(e.to_node_id)) edges.push({ from: e.from_node_id, to: e.to_node_id, kind: 'prerequisite' });
  }

  const notes = app.store.db.all<{ id: string; title: string; node_id: string | null; course_id: string | null }>(
    `SELECT id, title, node_id, course_id FROM note WHERE deleted_at IS NULL`,
  );
  const noteIds = new Set(notes.map((n) => `note:${n.id}`));
  for (const note of notes) {
    const course = note.node_id ? courseOfNode.get(note.node_id) : note.course_id ? { id: note.course_id, label: String(courses.find((c) => String(c.id) === note.course_id)?.code ?? '') } : null;
    nodes.push({ id: `note:${note.id}`, kind: 'note', label: note.title, courseId: course?.id ?? null, course: course?.label ?? null, weekNo: null, state: null, cards: 0 });
    if (note.node_id && seen.has(note.node_id)) edges.push({ from: `note:${note.id}`, to: note.node_id, kind: 'note-topic' });
    else if (note.course_id && courses.some((c) => String(c.id) === note.course_id)) edges.push({ from: `note:${note.id}`, to: `course:${note.course_id}`, kind: 'note-topic' });
  }
  for (const link of app.store.db.all<{ from_note_id: string; to_note_id: string | null }>(`SELECT from_note_id, to_note_id FROM note_link WHERE to_note_id IS NOT NULL`)) {
    const from = `note:${link.from_note_id}`;
    const to = `note:${link.to_note_id}`;
    if (from !== to && noteIds.has(from) && noteIds.has(to)) edges.push({ from, to, kind: 'note-note' });
  }

  return {
    nodes,
    edges,
    courses: courses.map((c) => ({ id: String(c.id), label: String(c.code ?? c.title), title: String(c.title) })),
  };
}
