/**
 * Lessons, for the desk and the phone.
 *
 * The desk's routes sit behind the session token like the rest of the desk; the phone's under
 * `/api/mobile/`, behind its sealed ticket, with the same answers — a favourite added on the phone
 * is the same favourite. Writes are POSTs because the phone's CORS allows GET and POST only.
 */

import type { FastifyInstance, FastifyReply } from 'fastify';
import type { AtlasError } from '@atlas/contracts';
import {
  AtlasApp,
  lessonsView,
  addFavouriteTeacher,
  setTeacherState,
  recordLessonVerdict,
  findMoreTeachers,
  syncLessons,
  setLessonCourseHidden,
} from '@atlas/services';

type Res<T> = { ok: true; value: T } | { ok: false; error: AtlasError };
type Send = <T>(reply: FastifyReply, result: Res<T>) => FastifyReply;

export function registerLessonRoutes(server: FastifyInstance, app: AtlasApp, send: Send): void {
  for (const base of ['/api/lessons', '/api/mobile/lessons']) {
    /** Every course: what to watch now, every week's lesson, who covers how much, who to try. */
    server.get(base, async () => lessonsView(app));

    /** A favourite teacher, by channel link or @handle. Read straight away. */
    server.post(`${base}/favourite`, async (request, reply) => send(reply, await addFavouriteTeacher(app, request.body)));

    /** Keep a suggestion, stop a favourite, or set a teacher aside — for a topic, a course, or everywhere. */
    server.post(`${base}/teacher`, async (request, reply) => send(reply, setTeacherState(app, request.body)));

    /** Got it / partly / not, after a video. */
    server.post(`${base}/verdict`, async (request, reply) => send(reply, recordLessonVerdict(app, request.body)));

    /** Take a course out of Lessons, or bring it back. */
    server.post(`${base}/course`, async (request, reply) => send(reply, setLessonCourseHidden(app, request.body)));

    /** Look for more teachers for a course (needs the YouTube key). */
    server.post(`${base}/find`, async (request, reply) => send(reply, await findMoreTeachers(app, request.body)));
  }

  /** Read the channels now, rather than at the next six-hourly run. Desk only. */
  server.post('/api/lessons/sync', async (_request, reply) => {
    const synced = await syncLessons(app, { force: true });
    if (!synced.ok) return send(reply, synced);
    return reply.send({ ...synced.value, view: lessonsView(app) });
  });
}
