/**
 * Exam routes.
 *
 * The one thing this layer must never do is hand the client something the paper's rules do not
 * allow it to have. It does not decide that: the service builds a view that already excludes
 * the marking scheme while a paper is live, and these handlers pass it through unchanged. A
 * route that assembled its own response would be a second place for that rule to be got wrong.
 */

import type { FastifyInstance, FastifyReply } from 'fastify';
import { z } from 'zod';
import { isErr, ExamModes, QuestionLevels, type AtlasError, type NodeId } from '@atlas/contracts';
import {
  AtlasApp,
  startExam,
  answerQuestion,
  submitExam,
  markAnswer,
  abandonExam,
  examSession,
  examResult,
  listExams,
  generateQuestions,
  addPastQuestion,
  listPastQuestions,
  movePastQuestion,
  removePastQuestion,
} from '@atlas/services';

const idPattern = /^[0-9a-fA-F-]{36}$/;
const id = z.string().regex(idPattern);

export function registerExamRoutes(
  server: FastifyInstance,
  app: AtlasApp,
  send: <T>(reply: FastifyReply, result: { ok: true; value: T } | { ok: false; error: AtlasError }) => FastifyReply,
): void {
  /**
   * Questions that were really set. Session-token only, like everything under /api that is not
   * /api/mobile: a phone holding a device token cannot read or write the collection.
   */
  server.get('/api/past-questions', async (request, reply) => {
    const query = z.object({ courseId: id.optional() }).safeParse(request.query);
    if (!query.success) return reply.code(400).send({ error: 'validation_failed', message: 'invalid course' });
    return listPastQuestions(app, query.data.courseId);
  });

  server.post('/api/past-questions', async (request, reply) => send(reply, addPastQuestion(app, request.body)));

  server.patch('/api/past-questions/:id', async (request, reply) => {
    const params = z.object({ id }).safeParse(request.params);
    if (!params.success) return reply.code(400).send({ error: 'validation_failed', message: 'invalid id' });
    return send(reply, movePastQuestion(app, params.data.id, request.body));
  });

  server.delete('/api/past-questions/:id', async (request, reply) => {
    const params = z.object({ id }).safeParse(request.params);
    if (!params.success) return reply.code(400).send({ error: 'validation_failed', message: 'invalid id' });
    return send(reply, removePastQuestion(app, params.data.id));
  });

  server.get('/api/exams', async (request) => {
    const query = z.object({ courseId: id.optional() }).safeParse(request.query);
    return listExams(app, query.success ? query.data.courseId : undefined);
  });

  server.post('/api/exams', async (request, reply) => {
    const body = z
      .object({
        courseId: id,
        assessmentId: id.nullable().optional(),
        mode: z.enum(ExamModes.values),
        questionCount: z.number().int().min(1).max(60).optional(),
        durationMin: z.number().int().min(5).max(300).optional(),
        generateMissing: z.boolean().optional(),
      })
      .safeParse(request.body);
    if (!body.success) {
      return reply.code(400).send({ error: 'validation_failed', message: 'invalid exam request' });
    }
    return send(reply, await startExam(app, body.data));
  });

  // One route for a live paper and a marked one: the service decides which shape to return, so
  // the client never has to know which endpoint applies to the state it is in.
  server.get('/api/exams/:id', async (request, reply) => {
    const params = z.object({ id }).safeParse(request.params);
    if (!params.success) {
      return reply.code(400).send({ error: 'validation_failed', message: 'invalid id' });
    }

    const session = examSession(app, params.data.id);
    if (session === null) {
      return reply.code(404).send({ error: 'not_found', message: 'exam session not found' });
    }
    return session.state === 'in_progress' ? session : (examResult(app, params.data.id) ?? session);
  });

  server.post('/api/exams/:id/answer', async (request, reply) => {
    const params = z.object({ id }).safeParse(request.params);
    if (!params.success) {
      return reply.code(400).send({ error: 'validation_failed', message: 'invalid id' });
    }
    const body = z
      .object({
        ord: z.number().int().min(1).max(60),
        responseText: z.string().max(20_000).nullable().optional(),
        responseOptionId: id.nullable().optional(),
        flagged: z.boolean().optional(),
        timeSpentMs: z.number().int().min(0).max(24 * 60 * 60 * 1000).optional(),
      })
      .safeParse(request.body);
    if (!body.success) {
      return reply.code(400).send({ error: 'validation_failed', message: 'invalid answer' });
    }
    return send(reply, answerQuestion(app, params.data.id, body.data));
  });

  server.post('/api/exams/:id/submit', async (request, reply) => {
    const params = z.object({ id }).safeParse(request.params);
    if (!params.success) {
      return reply.code(400).send({ error: 'validation_failed', message: 'invalid id' });
    }
    const body = z.object({ expectedPct: z.number().min(0).max(100).nullish() }).safeParse(request.body ?? {});
    return send(reply, await submitExam(app, params.data.id, body.success ? (body.data.expectedPct ?? null) : null));
  });

  server.post('/api/exams/:id/mark', async (request, reply) => {
    const params = z.object({ id }).safeParse(request.params);
    if (!params.success) {
      return reply.code(400).send({ error: 'validation_failed', message: 'invalid id' });
    }
    const body = z
      .object({ ord: z.number().int().min(1).max(60), score: z.number().min(0).max(1) })
      .safeParse(request.body);
    if (!body.success) {
      return reply.code(400).send({ error: 'validation_failed', message: 'a mark must be between 0 and 1' });
    }
    return send(reply, markAnswer(app, params.data.id, body.data.ord, body.data.score));
  });

  server.post('/api/exams/:id/abandon', async (request, reply) => {
    const params = z.object({ id }).safeParse(request.params);
    if (!params.success) {
      return reply.code(400).send({ error: 'validation_failed', message: 'invalid id' });
    }
    const abandoned = abandonExam(app, params.data.id);
    return isErr(abandoned) ? send(reply, abandoned) : reply.send({ ok: true });
  });

  server.post('/api/courses/:id/questions', async (request, reply) => {
    const params = z.object({ id }).safeParse(request.params);
    if (!params.success) {
      return reply.code(400).send({ error: 'validation_failed', message: 'invalid id' });
    }
    const body = z
      .object({
        nodeId: id,
        level: z.enum(QuestionLevels.values),
        count: z.number().int().min(1).max(6).optional(),
      })
      .safeParse(request.body);
    if (!body.success) {
      return reply.code(400).send({ error: 'validation_failed', message: 'invalid generation request' });
    }

    return send(
      reply,
      await generateQuestions(app, {
        courseId: params.data.id,
        nodeId: body.data.nodeId as NodeId,
        level: body.data.level,
        count: body.data.count ?? 3,
      }),
    );
  });
}
