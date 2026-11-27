/**
 * Setup and course management.
 *
 * Two spec requirements shape this file:
 *
 *   §34 — exam dates are optional from the start. A course is fully usable with none, and
 *         adding one later must trigger recomputation, not a migration.
 *   §6  — extraction never writes to a course directly. Anything derived from a document goes
 *         through `extracted_fact` so conflicting sources surface instead of one silently winning.
 */

import { z } from 'zod';
import {
  ok,
  err,
  isErr,
  atlasError,
  newId,
  calendarDateSchema,
  isoInstantSchema,
  AssessmentKinds,
  TermKinds,
  type Result,
  type AtlasError,
  type CourseId,
  type TermId,
  type NodeId,
} from '@atlas/contracts';
import { studentContext, systemContext } from '@atlas/store';
import type { AtlasApp } from './app.ts';
import { slugify, txResult } from './util.ts';

// --- schemas (also used by the HTTP layer for request validation) ------------

export const profileInput = z.object({
  displayName: z.string().min(1).max(120),
  timeZone: z.string().min(1).max(64).default('UTC'),
  dailyCapacityMin: z.number().int().min(15).max(960).default(180),
  prepMinutes: z.number().int().min(0).max(300).default(45),
  bufferMinutes: z.number().int().min(0).max(120).default(10),
});
export type ProfileInput = z.infer<typeof profileInput>;

export const institutionInput = z.object({
  name: z.string().min(1).max(200),
  officialDomain: z.string().max(200).optional(),
});

export const termInput = z.object({
  name: z.string().min(1).max(120),
  kind: TermKinds.schema,
  startsOn: calendarDateSchema,
  endsOn: calendarDateSchema,
  week1StartsOn: calendarDateSchema.optional(),
});
export type TermInput = z.infer<typeof termInput>;

const courseFields = {
  title: z.string().min(1).max(200),
  code: z.string().max(40).optional(),
  instructor: z.string().max(200).optional(),
  ects: z.number().min(0).max(60).optional(),
  description: z.string().max(5000).optional(),
  priorityWeight: z.number().min(0).max(5),
  color: z.string().regex(/^#[0-9a-fA-F]{6}$/).optional(),
  /**
   * False for a course the student is exempt from attending. Still drawn in the week; on a clash
   * the class that takes a register gets the slot, the journey and the alarm.
   */
  attendanceRequired: z.boolean().optional(),
};

export const courseInput = z.object({
  ...courseFields,
  priorityWeight: courseFields.priorityWeight.default(1),
});
export type CourseInput = z.infer<typeof courseInput>;

/**
 * A change to a course: any subset, and nothing filled in.
 *
 * Not `courseInput.partial()`. Making a key optional does not remove its default, so parsing
 * `{ title }` also returns `priorityWeight: 1` — and renaming a course silently resets how much
 * of the student's week it is entitled to. The same mistake wiped a note's body once; both are
 * fixed the same way.
 */
export const coursePatchInput = z.object(courseFields).partial();
export type CoursePatch = z.infer<typeof coursePatchInput>;

export const topicInput = z.object({
  title: z.string().min(1).max(200),
  weekNo: z.number().int().min(1).max(30).nullable().default(null),
  description: z.string().max(2000).optional(),
});

export const assessmentInput = z.object({
  title: z.string().min(1).max(200),
  kind: AssessmentKinds.schema,
  weightPct: z.number().min(0).max(100).nullable().default(null),
  // Nullable by design (§34).
  scheduledAt: isoInstantSchema.nullable().default(null),
  durationMin: z.number().int().min(1).max(600).nullable().default(null),
  /**
   * False when the date was read out of a document or a photo rather than given by the student:
   * planned around, but shown as unconfirmed until they say it is right (§16, §34).
   */
  dateConfirmed: z.boolean().optional(),
});
export type AssessmentInput = z.infer<typeof assessmentInput>;

// --- profile & term ----------------------------------------------------------

export function ensureProfile(app: AtlasApp, input: ProfileInput): Result<string, AtlasError> {
  const ctx = studentContext(app.now);
  const repo = app.store.repo('student_profile');
  const existing = repo.findAll({ limit: 1 })[0];

  const values = {
    display_name: input.displayName,
    time_zone: input.timeZone,
    daily_capacity_min: input.dailyCapacityMin,
    prep_minutes_default: input.prepMinutes,
    buffer_minutes_default: input.bufferMinutes,
  };

  const r = existing
    ? repo.update(ctx, String(existing.id), values as never)
    : repo.insert(ctx, values as never);
  return isErr(r) ? r : ok(String(r.value.id));
}

export function getProfile(app: AtlasApp) {
  const row = app.store.repo('student_profile').findAll({ limit: 1 })[0];
  if (!row) return null;
  return {
    id: String(row.id),
    displayName: String(row.display_name),
    timeZone: String(row.time_zone),
    dailyCapacityMin: Number(row.daily_capacity_min),
    prepMinutes: Number(row.prep_minutes_default),
    bufferMinutes: Number(row.buffer_minutes_default),
  };
}

export function createInstitution(
  app: AtlasApp,
  input: z.infer<typeof institutionInput>,
): Result<string, AtlasError> {
  const r = app.store.repo('institution').insert(studentContext(app.now), {
    kind: 'university',
    name: input.name,
    official_domain: input.officialDomain ?? null,
  } as never);
  return isErr(r) ? r : ok(String(r.value.id));
}

export function createTerm(
  app: AtlasApp,
  institutionId: string | null,
  input: TermInput,
): Result<TermId, AtlasError> {
  if (input.endsOn < input.startsOn) {
    return err(atlasError('validation_failed', 'term ends before it starts'));
  }

  const ctx = studentContext(app.now);
  return txResult(app.store, () => {
    // Only one active term at a time — the academic-state engine counts from exactly one anchor.
    for (const row of app.store.repo('academic_term').findOrThrow({ is_active: 1 })) {
      app.store.repo('academic_term').update(ctx, String(row.id), { is_active: 0 } as never);
    }
    const r = app.store.repo('academic_term').insert(ctx, {
      institution_id: institutionId,
      name: input.name,
      kind: input.kind,
      starts_on: input.startsOn,
      ends_on: input.endsOn,
      week1_starts_on: input.week1StartsOn ?? input.startsOn,
      is_active: 1,
    } as never);
    return isErr(r) ? r : ok(String(r.value.id) as TermId);
  });
}

export function activeTerm(app: AtlasApp) {
  const row = app.store.repo('academic_term').findOne({ is_active: 1 });
  if (!row) return null;
  return {
    id: String(row.id) as TermId,
    name: String(row.name),
    kind: String(row.kind),
    startsOn: String(row.starts_on),
    endsOn: String(row.ends_on),
    week1StartsOn: String(row.week1_starts_on),
  };
}

// --- courses -----------------------------------------------------------------

export function createCourse(
  app: AtlasApp,
  termId: string | null,
  input: CourseInput,
): Result<CourseId, AtlasError> {
  const r = app.store.repo('course').insert(studentContext(app.now), {
    term_id: termId,
    title: input.title,
    code: input.code ?? null,
    instructor: input.instructor ?? null,
    ects: input.ects ?? null,
    description: input.description ?? null,
    priority_weight: input.priorityWeight,
    color: input.color ?? null,
    attendance_required: input.attendanceRequired === false ? 0 : 1,
  } as never);
  return isErr(r) ? r : ok(String(r.value.id) as CourseId);
}

export function updateCourse(
  app: AtlasApp,
  courseId: string,
  input: CoursePatch,
): Result<true, AtlasError> {
  const patch: Record<string, unknown> = {};
  if (input.title !== undefined) patch.title = input.title;
  if (input.code !== undefined) patch.code = input.code;
  if (input.instructor !== undefined) patch.instructor = input.instructor;
  if (input.ects !== undefined) patch.ects = input.ects;
  if (input.description !== undefined) patch.description = input.description;
  if (input.priorityWeight !== undefined) patch.priority_weight = input.priorityWeight;
  if (input.color !== undefined) patch.color = input.color;
  if (input.attendanceRequired !== undefined) patch.attendance_required = input.attendanceRequired ? 1 : 0;

  const r = app.store.repo('course').update(studentContext(app.now), courseId, patch as never);
  return isErr(r) ? r : ok(true);
}

export function deleteCourse(app: AtlasApp, courseId: string): Result<true, AtlasError> {
  // Soft delete only. §59 requires "deleted course / course reinstated" to work, and the
  // student's attempts and mastery history remain theirs regardless.
  return app.store.repo('course').softDelete(studentContext(app.now), courseId, 'removed by student');
}

export function listCourses(app: AtlasApp) {
  return app.store
    .repo('course')
    .findAll({ orderBy: [{ column: 'code' }, { column: 'title' }] })
    .map((row) => ({
      id: String(row.id) as CourseId,
      code: row.code ? String(row.code) : null,
      title: String(row.title),
      instructor: row.instructor ? String(row.instructor) : null,
      ects: row.ects === null ? null : Number(row.ects),
      color: row.color ? String(row.color) : null,
      priorityWeight: Number(row.priority_weight),
      attendanceRequired: Number(row.attendance_required ?? 1) === 1,
      archived: Number(row.archived) === 1,
    }));
}

// --- topics ------------------------------------------------------------------

/**
 * Add a syllabus topic and its knowledge-graph node together.
 *
 * They are created as a pair because a topic with no node cannot carry mastery, and mastery is
 * the only thing that makes the topic useful to the planner. Splitting the two would let a
 * course exist in a state where it looks populated and measures nothing.
 */
export function addTopic(
  app: AtlasApp,
  courseId: string,
  input: z.infer<typeof topicInput>,
): Result<{ topicId: string; nodeId: NodeId }, AtlasError> {
  const ctx = studentContext(app.now);

  return txResult(app.store, () => {
    const topic = app.store.repo('syllabus_topic').insert(ctx, {
      course_id: courseId,
      title: input.title,
      week_no: input.weekNo,
      description: input.description ?? null,
      ord: app.store.repo('syllabus_topic').count({ course_id: courseId }),
    } as never);
    if (isErr(topic)) return topic;

    const node = app.store.repo('kg_node').insert(ctx, {
      course_id: courseId,
      kind: 'topic',
      label: input.title,
      slug: uniqueSlug(app, courseId, input.title),
      description: input.description ?? null,
    } as never);
    if (isErr(node)) return node;

    const link = app.store.repo('node_topic_link').insert(ctx, {
      node_id: node.value.id,
      topic_id: topic.value.id,
    } as never);
    if (isErr(link)) return link;

    return ok({ topicId: String(topic.value.id), nodeId: String(node.value.id) as NodeId });
  });
}

/**
 * Give a syllabus topic its knowledge-graph node, when it has none.
 *
 * A topic with no node carries no mastery, cannot be studied from, cannot be put on a practice
 * paper and cannot have a past question filed under it — it is a line of text. The catalogue
 * importer wrote its topics that way for a while, so this is also the repair for what it wrote.
 */
export function ensureTopicNode(app: AtlasApp, topicId: string): Result<NodeId, AtlasError> {
  const existing = app.store.repo('node_topic_link').findOne({ topic_id: topicId });
  if (existing) return ok(String(existing.node_id) as NodeId);

  const topic = app.store.repo('syllabus_topic').findById(topicId);
  if (!topic) return err(atlasError('not_found', 'no such topic'));
  const courseId = String(topic.course_id);
  const title = String(topic.title);
  const ctx = systemContext(app.now);

  return txResult(app.store, () => {
    const node = app.store.repo('kg_node').insert(ctx, {
      course_id: courseId,
      kind: 'topic',
      label: title,
      slug: uniqueSlug(app, courseId, title),
      description: topic.description ?? null,
    } as never);
    if (isErr(node)) return node;
    const link = app.store.repo('node_topic_link').insert(ctx, { node_id: node.value.id, topic_id: topicId } as never);
    if (isErr(link)) return link;
    return ok(String(node.value.id) as NodeId);
  });
}

/** Every topic that is still missing its node. Cheap when there are none; run at startup. */
export function repairTopicNodes(app: AtlasApp): number {
  const orphans = app.store.db.all(
    `SELECT t.id FROM syllabus_topic t
       WHERE t.deleted_at IS NULL
         AND NOT EXISTS (SELECT 1 FROM node_topic_link l WHERE l.topic_id = t.id)`,
  ) as { id: string }[];
  let fixed = 0;
  for (const { id } of orphans) if (!isErr(ensureTopicNode(app, id))) fixed++;
  return fixed;
}

function uniqueSlug(app: AtlasApp, courseId: string, title: string): string {
  const base = slugify(title);
  const repo = app.store.repo('kg_node');
  let slug = base;
  let n = 2;
  while (repo.findOne({ course_id: courseId, slug })) slug = `${base}-${n++}`;
  return slug;
}

export function listTopics(app: AtlasApp, courseId: string) {
  const links = app.store.repo('node_topic_link').findAll();
  const nodeByTopic = new Map(links.map((l) => [String(l.topic_id), String(l.node_id) as NodeId]));

  return app.store
    .repo('syllabus_topic')
    .findOrThrow({ course_id: courseId }, { orderBy: [{ column: 'week_no' }, { column: 'ord' }] })
    .map((row) => ({
      id: String(row.id),
      title: String(row.title),
      weekNo: row.week_no === null ? null : Number(row.week_no),
      nodeId: nodeByTopic.get(String(row.id)) ?? null,
    }));
}

/** Add a prerequisite edge, refusing to create a cycle. */
export function addPrerequisite(
  app: AtlasApp,
  nodeId: string,
  prerequisiteNodeId: string,
): Result<true, AtlasError> {
  if (nodeId === prerequisiteNodeId) {
    return err(atlasError('validation_failed', 'a topic cannot be its own prerequisite'));
  }
  if (reachable(app, nodeId, prerequisiteNodeId)) {
    // A cycle here would make the repair engine loop forever looking for a foundation.
    return err(
      atlasError('validation_failed', 'that would create a circular prerequisite chain', {
        details: { nodeId, prerequisiteNodeId },
      }),
    );
  }
  const r = app.store.repo('kg_edge').insert(studentContext(app.now), {
    from_node_id: prerequisiteNodeId,
    to_node_id: nodeId,
    kind: 'prerequisite_of',
  } as never);
  return isErr(r) ? r : ok(true);
}

/** Is `to` reachable from `from` by following prerequisite_of edges? */
function reachable(app: AtlasApp, from: string, to: string): boolean {
  const edges = app.store.repo('kg_edge').findOrThrow({ kind: 'prerequisite_of' });
  const out = new Map<string, string[]>();
  for (const e of edges) {
    const k = String(e.from_node_id);
    const list = out.get(k);
    if (list) list.push(String(e.to_node_id));
    else out.set(k, [String(e.to_node_id)]);
  }
  const seen = new Set<string>();
  const stack = [from];
  while (stack.length) {
    const n = stack.pop()!;
    if (n === to) return true;
    if (seen.has(n)) continue;
    seen.add(n);
    stack.push(...(out.get(n) ?? []));
  }
  return false;
}

// --- assessments -------------------------------------------------------------

export function addAssessment(
  app: AtlasApp,
  courseId: string,
  input: AssessmentInput,
): Result<string, AtlasError> {
  const r = app.store.repo('assessment').insert(studentContext(app.now), {
    course_id: courseId,
    title: input.title,
    kind: input.kind,
    weight_pct: input.weightPct,
    scheduled_at: input.scheduledAt,
    is_date_confirmed: input.scheduledAt && input.dateConfirmed !== false ? 1 : 0,
    duration_min: input.durationMin,
  } as never);
  return isErr(r) ? r : ok(String(r.value.id));
}

/**
 * Set or change an exam date after the fact (§34).
 *
 * This is a high-consequence edit: every SRA interval, tier and priority downstream of it was
 * computed against the old date (or against no date at all), so the caller is told explicitly
 * that a recomputation is owed rather than being left to guess.
 */
export function setAssessmentDate(
  app: AtlasApp,
  assessmentId: string,
  scheduledAt: string | null,
): Result<{ recomputeRequired: true }, AtlasError> {
  const r = app.store.repo('assessment').update(studentContext(app.now), assessmentId, {
    scheduled_at: scheduledAt,
    is_date_confirmed: scheduledAt ? 1 : 0,
  } as never);
  return isErr(r) ? r : ok({ recomputeRequired: true });
}

/**
 * Rename, reweigh or re-time an assessment. Any subset, nothing filled in — the same reason as
 * `coursePatchInput`: a default here would silently reset a weight the student set.
 */
export const assessmentPatchInput = z
  .object({
    title: z.string().min(1).max(200),
    kind: AssessmentKinds.schema,
    weightPct: z.number().min(0).max(100).nullable(),
    durationMin: z.number().int().min(1).max(600).nullable(),
  })
  .partial();
export type AssessmentPatch = z.infer<typeof assessmentPatchInput>;

export function updateAssessment(app: AtlasApp, id: string, input: AssessmentPatch): Result<true, AtlasError> {
  const patch: Record<string, unknown> = {};
  if (input.title !== undefined) patch.title = input.title;
  if (input.kind !== undefined) patch.kind = input.kind;
  if (input.weightPct !== undefined) patch.weight_pct = input.weightPct;
  if (input.durationMin !== undefined) patch.duration_min = input.durationMin;
  const r = app.store.repo('assessment').update(studentContext(app.now), id, patch as never);
  return isErr(r) ? r : ok(true);
}

/** Hidden, not destroyed: a grade recorded against it stays the student's. */
export function deleteAssessment(app: AtlasApp, id: string): Result<true, AtlasError> {
  const r = app.store.repo('assessment').softDelete(studentContext(app.now), id, 'removed by student');
  return isErr(r) ? r : ok(true);
}

export function listAssessments(app: AtlasApp, courseId?: string) {
  const repo = app.store.repo('assessment');
  const rows = courseId ? repo.findOrThrow({ course_id: courseId }) : repo.findAll();
  return rows
    .map((row) => ({
      id: String(row.id),
      courseId: String(row.course_id) as CourseId,
      title: String(row.title),
      kind: String(row.kind),
      weightPct: row.weight_pct === null ? null : Number(row.weight_pct),
      scheduledAt: row.scheduled_at ? String(row.scheduled_at) : null,
      isDateConfirmed: Number(row.is_date_confirmed) === 1,
      durationMin: row.duration_min === null ? null : Number(row.duration_min),
    }))
    .sort((a, b) => {
      // Undated assessments sort last, but they are still listed — an unscheduled final is
      // not the same as no final (§34).
      if (a.scheduledAt === b.scheduledAt) return 0;
      if (a.scheduledAt === null) return 1;
      if (b.scheduledAt === null) return -1;
      return a.scheduledAt < b.scheduledAt ? -1 : 1;
    });
}

export const newNodeId = (): NodeId => newId<'NodeId'>();

// --- places and the timetable (§13, §14) -------------------------------------

export const locationInput = z.object({
  name: z.string().min(1).max(200),
  building: z.string().max(200).optional(),
  room: z.string().max(60).optional(),
  address: z.string().max(400).optional(),
  // Optional by design: a student who never enters coordinates still gets a usable timetable,
  // and every journey involving this place is honestly reported as unmeasurable rather than
  // silently costed at zero.
  latitude: z.number().min(-90).max(90).nullable().default(null),
  longitude: z.number().min(-180).max(180).nullable().default(null),
});
export type LocationInput = z.infer<typeof locationInput>;

export function addLocation(
  app: AtlasApp,
  institutionId: string | null,
  input: LocationInput,
): Result<string, AtlasError> {
  const r = app.store.repo('campus_location').insert(studentContext(app.now), {
    institution_id: institutionId,
    name: input.name,
    building: input.building ?? null,
    room: input.room ?? null,
    address: input.address ?? null,
    latitude: input.latitude,
    longitude: input.longitude,
  } as never);
  return isErr(r) ? r : ok(String(r.value.id));
}

export interface CampusLocation {
  readonly id: string;
  readonly name: string;
  readonly building: string | null;
  readonly room: string | null;
  readonly address: string | null;
  readonly latitude: number | null;
  readonly longitude: number | null;
}

const toLocation = (row: Record<string, unknown>): CampusLocation => ({
  id: String(row.id),
  name: String(row.name),
  building: row.building === null || row.building === undefined ? null : String(row.building),
  room: row.room === null || row.room === undefined ? null : String(row.room),
  address: row.address === null || row.address === undefined ? null : String(row.address),
  latitude: row.latitude === null || row.latitude === undefined ? null : Number(row.latitude),
  longitude: row.longitude === null || row.longitude === undefined ? null : Number(row.longitude),
});

export function listLocations(app: AtlasApp): CampusLocation[] {
  return app.store
    .repo('campus_location')
    .findAll()
    .map((row) => toLocation(row as Record<string, unknown>))
    .sort((a, b) => a.name.localeCompare(b.name));
}

export function getLocation(app: AtlasApp, id: string): CampusLocation | null {
  const row = app.store.repo('campus_location').findById(id);
  return row ? toLocation(row as Record<string, unknown>) : null;
}

export function deleteLocation(app: AtlasApp, id: string): Result<true, AtlasError> {
  const r = app.store.repo('campus_location').softDelete(studentContext(app.now), id);
  return isErr(r) ? r : ok(true);
}

export const meetingInput = z.object({
  kind: z.enum(['lecture', 'lab', 'seminar', 'tutorial', 'other']).default('lecture'),
  /** 0 = Sunday, matching `CalendarDate`'s own weekday numbering. */
  weekday: z.number().int().min(0).max(6),
  startMinute: z.number().int().min(0).max(1439),
  endMinute: z.number().int().min(1).max(1439),
  locationId: z.string().min(1).nullable().default(null),
  instructor: z.string().max(200).optional(),
  /** Bounds for a meeting that does not run the whole term. Both optional. */
  startsOn: calendarDateSchema.nullable().default(null),
  endsOn: calendarDateSchema.nullable().default(null),
  /** Held on a screen: no room, no journey. */
  online: z.boolean().optional(),
});
export type MeetingInput = z.infer<typeof meetingInput>;

/**
 * A recurring class in the week.
 *
 * The timetable exists for the travel engine rather than for its own sake: without it, "how
 * much study does today actually hold" has no answer, and the planner sizes every day as if
 * the student were at home with nothing on.
 */
export function addClassMeeting(
  app: AtlasApp,
  courseId: string,
  input: MeetingInput,
): Result<string, AtlasError> {
  if (input.endMinute <= input.startMinute) {
    return err(atlasError('validation_failed', 'a class must end after it starts'));
  }
  const r = app.store.repo('class_meeting').insert(studentContext(app.now), {
    course_id: courseId,
    kind: input.kind,
    weekday: input.weekday,
    start_minute: input.startMinute,
    end_minute: input.endMinute,
    location_id: input.locationId,
    instructor: input.instructor ?? null,
    starts_on: input.startsOn,
    ends_on: input.endsOn,
    online: input.online === true ? 1 : 0,
    recurrence: 'weekly',
  } as never);
  return isErr(r) ? r : ok(String(r.value.id));
}

export interface ClassMeeting {
  readonly id: string;
  readonly courseId: CourseId;
  readonly kind: string;
  readonly weekday: number;
  readonly startMinute: number;
  readonly endMinute: number;
  readonly locationId: string | null;
  readonly instructor: string | null;
  readonly startsOn: string | null;
  readonly endsOn: string | null;
  readonly online: boolean;
}

export function listClassMeetings(app: AtlasApp, courseId?: string): ClassMeeting[] {
  const repo = app.store.repo('class_meeting');
  const rows = courseId ? repo.findOrThrow({ course_id: courseId }) : repo.findAll();
  return rows
    .map((row) => ({
      id: String(row.id),
      courseId: String(row.course_id) as CourseId,
      kind: String(row.kind),
      weekday: Number(row.weekday),
      startMinute: Number(row.start_minute),
      endMinute: Number(row.end_minute),
      locationId: row.location_id === null ? null : String(row.location_id),
      instructor: row.instructor === null ? null : String(row.instructor),
      startsOn: row.starts_on === null ? null : String(row.starts_on),
      endsOn: row.ends_on === null ? null : String(row.ends_on),
      online: Number(row.online ?? 0) === 1,
    }))
    .sort((a, b) => a.weekday - b.weekday || a.startMinute - b.startMinute);
}

export function deleteClassMeeting(app: AtlasApp, id: string): Result<true, AtlasError> {
  const r = app.store.repo('class_meeting').softDelete(studentContext(app.now), id);
  return isErr(r) ? r : ok(true);
}
