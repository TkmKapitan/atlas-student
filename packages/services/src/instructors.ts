/**
 * Who teaches what, and what is known about how they set papers.
 *
 * A lecturer is not a field on a course. The person who set this term's quizzes in one course will
 * set next year's papers in the next, and "always a short proof, always the definition asked
 * before the theorem" is worth more then than anything a syllabus says. So lecturers are
 * rows of their own, found from the timetable and the catalogue, linked to the courses they teach
 * each term, and every observation about them — the student's own, or one a prediction drew from
 * past papers — hangs off the lecturer and is used again whenever they teach.
 */

import { z } from 'zod';
import { ok, err, isErr, atlasError, type Result, type AtlasError } from '@atlas/contracts';
import { fold } from '@atlas/kernel';
import { studentContext, systemContext } from '@atlas/store';
import type { AtlasApp } from './app.ts';
import { activeTerm, listClassMeetings } from './setup.ts';
import { num } from './util.ts';

/** Academic titles in both languages, removed before names are compared. */
const TITLES =
  /\b(prof|professor|doc|docent|assoc|assist|asst|dr|ogr|ogretim|uyesi|gorevlisi|gor|ars|arastirma|okt|ogretmen|lecturer|instructor|phd|ms|msc)\b\.?/g;

/** "Doç. Dr. Ayşe Nur YILMAZ" → "ayse nur yilmaz". */
export function instructorKey(name: string): string {
  return fold(name)
    .replace(/[.,;:()]/g, ' ')
    .replace(TITLES, ' ')
    .replace(/[^a-z\s-]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function upsertInstructor(app: AtlasApp, name: string): string | null {
  const key = instructorKey(name);
  if (key.length < 3) return null;
  const existing = app.store.repo('instructor').findOne({ name_key: key });
  if (existing) return String(existing.id);
  const made = app.store.repo('instructor').insert(systemContext(app.now), { name: name.trim(), name_key: key } as never);
  return isErr(made) ? null : String(made.value.id);
}

function link(app: AtlasApp, courseId: string, instructorId: string, role: 'lecturer' | 'practice' | 'coordinator'): void {
  const repo = app.store.repo('course_instructor');
  if (repo.findOne({ course_id: courseId, instructor_id: instructorId, role })) return;
  repo.insert(systemContext(app.now), {
    course_id: courseId,
    instructor_id: instructorId,
    role,
    term_id: activeTerm(app)?.id ?? null,
  } as never);
}

/**
 * Read the lecturers off the timetable and the catalogue. Cheap and idempotent: run it whenever
 * the answer is needed rather than keeping it in step by hand.
 */
export function syncInstructors(app: AtlasApp): number {
  let linked = 0;
  for (const meeting of listClassMeetings(app)) {
    if (!meeting.instructor) continue;
    const id = upsertInstructor(app, meeting.instructor);
    if (!id) continue;
    link(app, meeting.courseId, id, meeting.kind === 'lab' || meeting.kind === 'tutorial' ? 'practice' : 'lecturer');
    linked++;
  }
  for (const course of app.store.repo('course').findAll()) {
    if (!course.instructor) continue;
    // The catalogue's coordinator field sometimes carries several names; the first is the one.
    const first = String(course.instructor).split(/[,;\n]| - /)[0] ?? '';
    const id = upsertInstructor(app, first);
    if (!id) continue;
    link(app, String(course.id), id, 'coordinator');
    linked++;
  }
  return linked;
}

export interface InsightView {
  readonly id: string;
  readonly instructorId: string;
  readonly courseCode: string | null;
  readonly kind: string;
  readonly text: string;
  readonly origin: 'student' | 'ai';
  readonly confidence: number;
  readonly createdAt: string;
}

export interface InstructorView {
  readonly id: string;
  readonly name: string;
  /** The student's own name for them ("Volkan Hoca"), shown instead of "course · role". */
  readonly nickname: string | null;
  readonly courses: readonly { courseId: string; code: string | null; title: string; role: string }[];
  readonly insights: readonly InsightView[];
}

const toInsight = (row: Record<string, unknown>): InsightView => ({
  id: String(row.id),
  instructorId: String(row.instructor_id),
  courseCode: row.course_code === null ? null : String(row.course_code),
  kind: String(row.kind),
  text: String(row.text),
  origin: String(row.origin) as 'student' | 'ai',
  confidence: num(row.confidence, 0.5),
  createdAt: String(row.created_at),
});

export function listInstructors(app: AtlasApp, courseId?: string): InstructorView[] {
  syncInstructors(app);
  const courses = new Map(app.store.repo('course').findAll().map((c) => [String(c.id), c]));
  const links = app.store.repo('course_instructor').findAll();
  const wanted = courseId
    ? new Set(links.filter((l) => String(l.course_id) === courseId).map((l) => String(l.instructor_id)))
    : null;

  return app.store
    .repo('instructor')
    .findAll({ orderBy: { column: 'name' } })
    .filter((i) => wanted === null || wanted.has(String(i.id)))
    .map((i) => ({
      id: String(i.id),
      name: String(i.name),
      nickname: i.nickname ? String(i.nickname) : null,
      courses: links
        .filter((l) => String(l.instructor_id) === String(i.id))
        .flatMap((l) => {
          const c = courses.get(String(l.course_id));
          return c
            ? [{ courseId: String(c.id), code: c.code ? String(c.code) : null, title: String(c.title), role: String(l.role) }]
            : [];
        }),
      insights: app.store
        .repo('instructor_insight')
        .findOrThrow({ instructor_id: String(i.id) }, { orderBy: { column: 'created_at', direction: 'desc' } })
        .map(toInsight),
    }));
}

/** What is known about the people who teach this course — from this course and every other one. */
export function insightsForCourse(app: AtlasApp, courseId: string): { instructor: string; insights: InsightView[] }[] {
  return listInstructors(app, courseId)
    .filter((i) => i.courses.some((c) => c.courseId === courseId && c.role !== 'coordinator') || i.insights.length > 0)
    .map((i) => ({ instructor: i.name, insights: [...i.insights] }));
}

/** Letters of any alphabet, digits, spaces and a few marks: a name, not markup. */
const NICKNAME = /^[\p{L}\p{M}\p{N}][\p{L}\p{M}\p{N} .'’-]{0,59}$/u;

const nicknameInput = z.object({ nickname: z.string().trim().max(60).nullable() });

/**
 * The student's own name for a lecturer — "Volkan Hoca" instead of "MAT 2051 · teaching". It is
 * kept on the lecturer, so it follows them to every course they teach. Empty takes it away.
 */
export function setNickname(app: AtlasApp, instructorId: string, raw: unknown): Result<InstructorView, AtlasError> {
  const parsed = nicknameInput.safeParse(raw);
  if (!parsed.success) return err(atlasError('validation_failed', 'a lecturer name is at most 60 characters'));
  const given = parsed.data.nickname === null ? '' : parsed.data.nickname.replace(/\s+/g, ' ');
  if (given !== '' && !NICKNAME.test(given)) return err(atlasError('validation_failed', 'use letters, numbers and spaces for a lecturer name'));
  if (!app.store.repo('instructor').findById(instructorId)) return err(atlasError('not_found', 'no such lecturer'));
  const r = app.store.repo('instructor').update(studentContext(app.now), instructorId, { nickname: given === '' ? null : given } as never);
  if (isErr(r)) return r;
  const view = listInstructors(app).find((i) => i.id === instructorId);
  return view ? ok(view) : err(atlasError('not_found', 'no such lecturer'));
}

/**
 * The words of the student's name for a lecturer that are a name, for the scrubber: not "Hoca",
 * "Bey" or "Hanım", and not a word of one of the courses ("Analiz hocası" leaves "analiz" alone —
 * taking the course's own name out of every prompt would cost more than it hides).
 */
export function nicknameWords(app: AtlasApp, instructorId: string): string[] {
  const person = app.store.repo('instructor').findById(instructorId);
  const given = person?.nickname ? instructorKey(String(person.nickname)) : '';
  if (given === '') return [];
  const courseWords = new Set(
    app.store.repo('course').findAll().flatMap((c) => instructorKey(`${String(c.title ?? '')} ${String(c.code ?? '')}`).split(' ')),
  );
  return given.split(' ').filter((w) => w.length >= 3 && !HONORIFIC.test(w) && !courseWords.has(w));
}

/** "hoca", "hocam", "hocası", "bey", "hanım", "teacher"… — folded. */
const HONORIFIC = /^(hoca\w*|hanim\w*|bey\w*|teacher|sir|madam|miss|mister|mrs?)$/;

export const insightInput = z.object({
  instructorId: z.string().min(1).max(64),
  courseCode: z.string().max(40).nullable().default(null),
  kind: z.enum(['style', 'format', 'topics', 'difficulty', 'timing', 'other']).default('style'),
  text: z.string().trim().min(3).max(600),
});

export function addInsight(
  app: AtlasApp,
  raw: unknown,
  origin: 'student' | 'ai' = 'student',
  extra: { confidence?: number; evidence?: readonly string[] } = {},
): Result<InsightView, AtlasError> {
  const parsed = insightInput.safeParse(raw);
  if (!parsed.success) return err(atlasError('validation_failed', 'that is not an observation about a lecturer'));
  const input = parsed.data;
  if (!app.store.repo('instructor').findById(input.instructorId)) return err(atlasError('not_found', 'no such lecturer'));

  // The same observation twice is one observation; a model repeating itself is not corroboration.
  const key = fold(input.text).replace(/\W+/g, ' ').trim();
  const twin = app.store
    .repo('instructor_insight')
    .findOrThrow({ instructor_id: input.instructorId })
    .find((r) => fold(String(r.text)).replace(/\W+/g, ' ').trim() === key);
  if (twin) return ok(toInsight(twin));

  const made = app.store.repo('instructor_insight').insert(
    (origin === 'student' ? studentContext : systemContext)(app.now),
    {
      instructor_id: input.instructorId,
      course_code: input.courseCode,
      kind: input.kind,
      text: input.text,
      origin,
      confidence: Math.max(0, Math.min(1, extra.confidence ?? (origin === 'student' ? 0.9 : 0.5))),
      evidence_json: JSON.stringify(extra.evidence ?? []),
    } as never,
  );
  return isErr(made) ? made : ok(toInsight(made.value as Record<string, unknown>));
}

export function removeInsight(app: AtlasApp, id: string): Result<true, AtlasError> {
  const r = app.store.repo('instructor_insight').softDelete(studentContext(app.now), id, 'removed by student');
  return isErr(r) ? r : ok(true as const);
}

/** The lecturers who actually stand in front of this course (not the catalogue's coordinator alone). */
/**
 * The course a page belongs to by the lecturer it names. An announcement from the department's
 * system is signed "AYSE KAYA" and says nothing else about which course it is; the lecturer is
 * known from the timetable, and if they teach only one of the student's courses that settles it.
 * Two of a name's words must appear together — a first name alone is not a person.
 */
export function courseByLecturer(app: AtlasApp, text: string): { courseId: string; name: string } | null {
  syncInstructors(app);
  const folded = ` ${fold(text).replace(/[^a-z\s]/g, ' ').replace(/\s+/g, ' ')} `;
  const live = new Set(app.store.repo('course').findAll().filter((c) => num(c.archived) !== 1).map((c) => String(c.id)));
  const hits = new Map<string, string>();
  for (const person of app.store.repo('instructor').findAll()) {
    const parts = String(person.name_key).split(' ').filter((p) => p.length >= 2);
    if (parts.length < 2 && !person.nickname) continue;
    const pairs = [`${parts[0]} ${parts[1]}`, `${parts[0]} ${parts[parts.length - 1]}`];
    // The student's own name for them, written whole: "Volkan Hoca" in their notes is a person.
    const given = person.nickname ? instructorKey(String(person.nickname)) : '';
    const byGiven = given.length >= 5 && folded.includes(` ${given} `);
    if (!byGiven && !pairs.some((p) => folded.includes(` ${p} `))) continue;
    for (const l of app.store.repo('course_instructor').findOrThrow({ instructor_id: String(person.id) })) {
      if (live.has(String(l.course_id))) hits.set(String(l.course_id), String(person.name));
    }
  }
  if (hits.size !== 1) return null;
  const [courseId, name] = [...hits.entries()][0]!;
  return { courseId, name };
}

export function lecturersOf(app: AtlasApp, courseId: string): string[] {
  syncInstructors(app);
  const links = app.store.repo('course_instructor').findOrThrow({ course_id: courseId });
  const teaching = links.filter((l) => String(l.role) !== 'coordinator');
  return [...new Set((teaching.length > 0 ? teaching : links).map((l) => String(l.instructor_id)))];
}
