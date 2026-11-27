/**
 * Study session routes.
 *
 * A desktop surface throughout: this is a reader, a notebook and a check, none of which belong on
 * a phone screen on a bus. The phone still sees what came out of it — mastery moved, the task is
 * done — because that reaches it through the ordinary mission endpoints.
 *
 * Everything that changes a session is a POST, so the session-token check in `security.ts` covers
 * it without anything here having to remember. The page-turn endpoint is the odd one: it is a
 * write, it fires often, and it is deliberately cheap — one number added to one JSON column, with
 * the clamping done in the service rather than trusted from the client.
 */

import type { FastifyInstance, FastifyReply } from 'fastify';
import { z } from 'zod';
import type { AtlasError } from '@atlas/contracts';
import {
  AtlasApp,
  startStudy,
  studyView,
  openStudy,
  studyHistory,
  chooseReading,
  readingOptions,
  readPageImage,
  gpuBusy,
  readingSources,
  pageTurned,
  askTutor,
  beginCheck,
  answerCheck,
  submitCheck,
  abandonStudy,
} from '@atlas/services';

type Res<T> = { ok: true; value: T } | { ok: false; error: AtlasError };
type Send = <T>(reply: FastifyReply, result: Res<T>) => FastifyReply;

const idPattern = /^[0-9a-fA-F-]{36}$/;
const idParam = z.object({ id: z.string().regex(idPattern) });
const nodeParam = z.object({ nodeId: z.string().min(1).max(64) });

export function registerStudyRoutes(server: FastifyInstance, app: AtlasApp, send: Send): void {
  const invalid = (reply: FastifyReply, message: string): FastifyReply =>
    reply.code(400).send({ error: 'validation_failed', message });

  const missing = (reply: FastifyReply): FastifyReply =>
    reply.code(404).send({ error: 'not_found', message: 'no such study session' });

  /** Open a session on a topic, or resume the one already open. */
  server.post('/api/study/start', async (request, reply) => {
    const body = z
      .object({
        nodeId: z.string().min(1).max(64),
        taskId: z.string().regex(idPattern).nullish(),
        // 'test': "I studied it already — check me". Refused while the topic is waiting to be re-read.
        mode: z.enum(['read', 'test']).optional(),
        count: z.number().int().min(1).max(8).optional(),
      })
      .safeParse(request.body);
    if (!body.success) return invalid(reply, 'a study session needs a topic');

    return send(reply, await startStudy(app, {
      nodeId: body.data.nodeId,
      taskId: body.data.taskId ?? null,
      ...(body.data.mode ? { mode: body.data.mode } : {}),
      ...(body.data.count ? { count: body.data.count } : {}),
    }));
  });

  server.get('/api/study/:id', async (request, reply) => {
    const params = idParam.safeParse(request.params);
    if (!params.success) return invalid(reply, 'that is not a session id');

    const view = studyView(app, params.data.id);
    return view === null ? missing(reply) : reply.send(view);
  });

  /** What is open on this topic right now, if anything. What "resume" reads. */
  server.get('/api/study/open/:nodeId', async (request, reply) => {
    const params = nodeParam.safeParse(request.params);
    if (!params.success) return invalid(reply, 'that is not a topic id');

    return reply.send(openStudy(app, params.data.nodeId));
  });

  server.get('/api/study/history/:nodeId', async (request, reply) => {
    const params = nodeParam.safeParse(request.params);
    if (!params.success) return invalid(reply, 'that is not a topic id');

    const limit = z.coerce.number().int().min(1).max(50).safeParse((request.query as { limit?: unknown })?.limit);
    return reply.send(studyHistory(app, params.data.nodeId, limit.success ? limit.data : 10));
  });

  /** Every reading this session could have opened. What "wrong book?" offers. */
  server.get('/api/study/:id/readings', async (request, reply) => {
    const params = idParam.safeParse(request.params);
    if (!params.success) return invalid(reply, 'that is not a session id');

    return reply.send(readingOptions(app, params.data.id));
  });

  /** The course's documents that cover this session's topic — the lecturer's notes, the book … */
  server.get('/api/study/:id/sources', async (request, reply) => {
    const params = idParam.safeParse(request.params);
    if (!params.success) return invalid(reply, 'that is not a session id');

    return reply.send(readingSources(app, params.data.id));
  });

  server.post('/api/study/:id/reading', async (request, reply) => {
    const params = idParam.safeParse(request.params);
    if (!params.success) return invalid(reply, 'that is not a session id');

    const body = z
      .object({
        documentId: z.string().regex(idPattern),
        firstPage: z.number().int().min(1).max(100_000),
        lastPage: z.number().int().min(1).max(100_000),
      })
      .safeParse(request.body);
    if (!body.success) return invalid(reply, 'a reading is a document and a page range');

    return send(reply, chooseReading(app, { sessionId: params.data.id, ...body.data }));
  });

  /** A page was on screen for this long. Clamped in the service, never trusted as sent. */
  server.post('/api/study/:id/page', async (request, reply) => {
    const params = idParam.safeParse(request.params);
    if (!params.success) return invalid(reply, 'that is not a session id');

    const body = z
      .object({ pageNo: z.number().int().min(1).max(100_000), ms: z.number().int().min(0).max(24 * 3_600_000) })
      .safeParse(request.body);
    if (!body.success) return invalid(reply, 'a page turn is a page and a duration');

    return send(reply, pageTurned(app, { sessionId: params.data.id, ...body.data }));
  });

  server.post('/api/study/:id/tutor', async (request, reply) => {
    const params = idParam.safeParse(request.params);
    if (!params.success) return invalid(reply, 'that is not a session id');

    const body = z
      .object({
        question: z.string().min(1).max(2000),
        pageNo: z.number().int().min(1).max(100_000).nullish(),
        history: z.array(z.object({ q: z.string().max(2000), a: z.string().max(12_000) })).max(6).optional(),
      })
      .safeParse(request.body);
    if (!body.success) return invalid(reply, 'ask a question');

    return send(reply, await askTutor(app, { sessionId: params.data.id, ...body.data }));
  });

  /**
   * The page as the reader drew it, to be read from its image (see readPageImage). Answered at once:
   * the reading happens in the background, and only while the graphics card is free.
   */
  server.post('/api/study/:id/page-image', { bodyLimit: 16 * 1024 * 1024 }, async (request, reply) => {
    const params = idParam.safeParse(request.params);
    if (!params.success) return invalid(reply, 'that is not a session id');
    const body = z
      .object({ pageNo: z.number().int().min(1).max(100_000), png: z.string().min(100).max(15_000_000).regex(/^[A-Za-z0-9+/=]+$/) })
      .safeParse(request.body);
    if (!body.success) return invalid(reply, 'expected a page number and a PNG');
    const session = app.store.repo('study_session').findById(params.data.id);
    if (!session || session.document_id === null || session.document_id === undefined) return invalid(reply, 'no reading open');
    const png = Buffer.from(body.data.png, 'base64');
    // Only a PNG: anything else is refused before it reaches a decoder.
    if (png.length < 8 || png.readUInt32BE(0) !== 0x89504e47) return invalid(reply, 'not a PNG');
    if (gpuBusy()) return reply.send({ reading: false, why: 'the graphics card is busy' });
    void readPageImage(app, String(session.document_id), body.data.pageNo, new Uint8Array(png)).catch(() => undefined);
    return reply.send({ reading: true });
  });

  server.post('/api/study/:id/check', async (request, reply) => {
    const params = idParam.safeParse(request.params);
    if (!params.success) return invalid(reply, 'that is not a session id');

    const body = z.object({ count: z.number().int().min(1).max(8).optional() }).safeParse(request.body ?? {});
    if (!body.success) return invalid(reply, 'a check is between one and eight questions');

    return send(reply, await beginCheck(app, { sessionId: params.data.id, ...body.data }));
  });

  server.post('/api/study/:id/answer', async (request, reply) => {
    const params = idParam.safeParse(request.params);
    if (!params.success) return invalid(reply, 'that is not a session id');

    const body = z
      .object({
        ord: z.number().int().min(1).max(64),
        responseText: z.string().max(20_000).nullish(),
        optionId: z.string().regex(idPattern).nullish(),
        optionIds: z.array(z.string().regex(idPattern)).max(12).nullish(),
        verdicts: z
          .record(z.string().regex(idPattern), z.boolean())
          .refine((v) => Object.keys(v).length <= 12, 'too many statements')
          .nullish(),
        selfConfidence: z.number().min(0).max(1).nullish(),
      })
      .safeParse(request.body);
    if (!body.success) return invalid(reply, 'that is not an answer');

    return send(reply, answerCheck(app, { sessionId: params.data.id, ...body.data }));
  });

  server.post('/api/study/:id/submit', async (request, reply) => {
    const params = idParam.safeParse(request.params);
    if (!params.success) return invalid(reply, 'that is not a session id');

    return send(reply, await submitCheck(app, params.data.id));
  });

  server.post('/api/study/:id/abandon', async (request, reply) => {
    const params = idParam.safeParse(request.params);
    if (!params.success) return invalid(reply, 'that is not a session id');

    return send(reply, abandonStudy(app, params.data.id));
  });
}
