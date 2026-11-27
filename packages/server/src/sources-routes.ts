/**
 * What the sources say about the exams, the book's exam-like problems, and the ideas a question
 * needs before it is asked.
 *
 * Desk-only routes, behind the session token like the rest of /api; a paired phone cannot reach
 * any of them, and from another machine on the network none of them answer at all.
 */

import type { FastifyInstance, FastifyReply } from 'fastify';
import { z } from 'zod';
import type { AtlasError } from '@atlas/contracts';
import {
  AtlasApp,
  listIntel,
  dismissIntel,
  confirmIntel,
  refreshExamSources,
  notesModeOf,
  setNotesMode,
  bookShelf,
  bookExercises,
  harvestBookExercises,
  paperScope,
  primerFor,
  checkConcept,
  setConceptVerdict,
  teachConcept,
  answerPractice,
} from '@atlas/services';

type Res<T> = { ok: true; value: T } | { ok: false; error: AtlasError };
type Send = <T>(reply: FastifyReply, result: Res<T>) => FastifyReply;

const id = z.string().regex(/^[0-9a-fA-F-]{36}$/);

export function registerSourcesRoutes(server: FastifyInstance, app: AtlasApp, send: Send): void {
  const invalid = (reply: FastifyReply, message: string): FastifyReply =>
    reply.code(400).send({ error: 'validation_failed', message });

  // --- what the sources say ----------------------------------------------------------------

  server.get('/api/intel', async (request, reply) => {
    const query = z.object({ courseId: id.optional() }).safeParse(request.query);
    if (!query.success) return invalid(reply, 'invalid course');
    return listIntel(app, query.data.courseId);
  });

  server.post('/api/intel/:id/dismiss', async (request, reply) => {
    const params = z.object({ id }).safeParse(request.params);
    if (!params.success) return invalid(reply, 'invalid id');
    return send(reply, dismissIntel(app, params.data.id));
  });

  server.post('/api/intel/:id/confirm', async (request, reply) => {
    const params = z.object({ id }).safeParse(request.params);
    if (!params.success) return invalid(reply, 'invalid id');
    return send(reply, confirmIntel(app, params.data.id));
  });

  /** Run the sources job now rather than at its next turn. */
  server.post('/api/intel/refresh', async () => ({ line: refreshExamSources(app) }));

  // --- notes or the catalogue ------------------------------------------------------------------

  server.get('/api/courses/:courseId/notes-mode', async (request, reply) => {
    const params = z.object({ courseId: id }).safeParse(request.params);
    if (!params.success) return invalid(reply, 'invalid course');
    return notesModeOf(app, params.data.courseId);
  });

  server.put('/api/courses/:courseId/notes-mode', async (request, reply) => {
    const params = z.object({ courseId: id }).safeParse(request.params);
    if (!params.success) return invalid(reply, 'invalid course');
    return send(reply, setNotesMode(app, params.data.courseId, request.body));
  });

  // --- the books ---------------------------------------------------------------------------------

  /** The course's books, the catalogue's reading list, and the exam-like problems for a paper's scope. */
  server.get('/api/books', async (request, reply) => {
    const query = z.object({ courseId: id, assessmentId: id.optional() }).safeParse(request.query);
    if (!query.success) return invalid(reply, 'pick a course');
    const scope = paperScope(app, query.data.courseId, query.data.assessmentId ?? null);
    return {
      shelf: bookShelf(app, query.data.courseId),
      scope: {
        assessment: scope.assessment ? { id: String(scope.assessment.id), title: String(scope.assessment.title) } : null,
        reason: scope.reason,
        topics: scope.topics.map((t) => ({ id: t.id, title: t.title, weekNo: t.weekNo })),
      },
      exercises: bookExercises(app, query.data.courseId, { topicIds: new Set(scope.topics.map((t) => t.id)), limit: 30 }),
    };
  });

  server.post('/api/books/harvest', async (request, reply) => {
    const body = z.object({ courseId: id }).safeParse(request.body);
    if (!body.success) return invalid(reply, 'pick a course');
    return harvestBookExercises(app, body.data.courseId);
  });

  // --- the ideas before a question -----------------------------------------------------------------

  server.post('/api/concepts/primer', async (request, reply) => {
    const body = z.object({ courseId: id, questionIds: z.array(id).max(20) }).safeParse(request.body);
    if (!body.success) return invalid(reply, 'pick the questions');
    return primerFor(app, body.data.courseId, body.data.questionIds);
  });

  server.post('/api/concepts/check', async (request, reply) => send(reply, await checkConcept(app, request.body)));

  server.post('/api/concepts/verdict', async (request, reply) => send(reply, setConceptVerdict(app, request.body)));

  server.post('/api/concepts/teach', async (request, reply) => {
    const body = z.object({ courseId: id, key: z.string().min(1).max(80) }).safeParse(request.body);
    if (!body.success) return invalid(reply, 'pick an idea');
    return send(reply, await teachConcept(app, body.data.courseId, body.data.key));
  });

  server.post('/api/practice/answer', async (request, reply) => send(reply, await answerPractice(app, request.body)));
}
