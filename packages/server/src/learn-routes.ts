/**
 * Real marks, the blank page, and what the phone carries for practice.
 *
 * The phone's routes sit under `/api/mobile`, behind its sealed ticket like every other. What it
 * may do there is what a student does on a bus: read where the courses stand, enter a mark that was
 * just announced, write a page from memory, look at the open mistakes and work a set on paper,
 * marking it themselves. Writing variants and sitting marked papers stay on the desk.
 */

import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { isErr, ok, type AtlasError } from '@atlas/contracts';
import {
  gamePack,
  studyInsights,
  useTerm,
  AtlasApp,
  standingView,
  recordGrade,
  recallView,
  saveRecall,
  markRecall,
  phonePractice,
  selfMark,
  paperTally,
  paperToday,
  tagMistake,
  searchAll,
  questBoard,
  weekRace,
  courage,
  webGraph,
  bitePack,
  bitesToday,
  answerBite,
  pathsView,
  lessonFor,
  allLessons,
  finishLesson,
  writeLesson,
  documentFile,
  phoneTripShelf,
  feynmanTopics,
  teachBack,
  setPhoneTrip,
  phoneTripUntil,
} from '@atlas/services';
import { sealedCaller } from './link-seal.ts';

const idParam = z.object({ id: z.string().regex(/^[0-9a-fA-F-]{36}$/) });

type Res<T> = { ok: true; value: T } | { ok: false; error: AtlasError };
type Send = <T>(reply: FastifyReply, result: Res<T>) => FastifyReply;

export function registerLearnRoutes(server: FastifyInstance, app: AtlasApp, send: Send): void {
  const badId = (reply: FastifyReply): FastifyReply => reply.code(400).send({ error: 'validation_failed', message: 'invalid id' });
  const device = (request: FastifyRequest): string | null => sealedCaller(request)?.device?.name ?? null;

  for (const api of ['/api', '/api/mobile'] as const) {
    /** Where each course stands on real marks, and what the rest must be. */
    server.get(`${api}/grades`, async () => standingView(app));

    /** The mark a paper got; `{ clear: true }` takes it away. */
    server.post(`${api}/grades/:id`, async (request, reply) => {
      const params = idParam.safeParse(request.params);
      if (!params.success) return badId(reply);
      return send(reply, recordGrade(app, params.data.id, request.body));
    });

    /** Topics worth a page from memory, and the pages written lately with what was found in them. */
    server.get(`${api}/recall`, async () => recallView(app));

    /** The day's quests, done or not as the record says, and the boss. */
    server.get(`${api}/quests`, async () => questBoard(app));
    server.get(`${api}/week-race`, async () => weekRace(app));
    server.get(`${api}/courage`, async () => courage(app));

    /** Every course, topic and note, and what connects them: the knowledge web. */
    server.get(`${api}/web-graph`, async () => webGraph(app));

    /** A run's worth of bites: cards due, statements, the reflexes reached; and the day so far. */
    server.get(`${api}/bites`, async () => bitePack(app));
    server.get(`${api}/bites/today`, async () => bitesToday(app));
    /** The last weeks of work, day by day: the grid, the curve and the ranking on Progress. */
    server.get(`${api}/insights`, async (request) => {
      const query = z.object({ days: z.coerce.number().int().min(7).max(182).optional() }).safeParse(request.query);
      return studyInsights(app, query.success ? (query.data.days ?? 35) : 35);
    });
    /** Games built from the student's own cards: pairs to match, statements to blitz, terms in context. */
    server.get(`${api}/games`, async (request) => {
      const query = z.object({ course: z.string().regex(/^[0-9a-fA-F-]{36}$/).optional() }).safeParse(request.query);
      return gamePack(app, query.success ? (query.data.course ?? null) : null);
    });
    /** A sentence of the student's own with a term in it, read by the AI as a guide. */
    server.post(`${api}/games/use-term`, async (request, reply) => send(reply, await useTerm(app, request.body)));
    server.post(`${api}/bites/answer`, async (request, reply) => send(reply, answerBite(app, request.body, api === '/api' ? 'desk' : device(request))));

    /** Paths: a lesson per topic reached, where each stands, and a lesson finished. */
    server.get(`${api}/paths`, async () => pathsView(app));
    server.get(`${api}/paths/lesson/:id`, async (request, reply) => {
      const params = idParam.safeParse(request.params);
      if (!params.success) return badId(reply);
      const lesson = lessonFor(app, params.data.id);
      return lesson ?? reply.code(404).send({ error: 'not_found', message: 'no lesson for this topic yet' });
    });
    server.post(`${api}/paths/done`, async (request, reply) => send(reply, finishLesson(app, request.body, api === '/api' ? 'desk' : device(request))));
  }

  /**
   * A PDF of the student's own material, for the phone to read a study session's pages (and keep, to
   * read offline). Base64 inside the sealed reply, like everything else the phone gets; PDFs only,
   * and not past a size a phone can hold and decrypt in one piece.
   */
  /** Teach it back (Feynman): the topics there are to explain, and the AI listening to an explanation. */
  server.get('/api/feynman/topics', async () => ({ topics: feynmanTopics(app) }));
  server.post('/api/feynman', async (request, reply) => send(reply, await teachBack(app, request.body ?? {})));

  /** Every PDF of the current courses, listed for the phone to keep before a trip; and the trip's end. */
  server.get('/api/mobile/trip', async () => ({ until: phoneTripUntil(app), courses: phoneTripShelf(app) }));

  /** The phone is leaving for some days (0 ends the trip): card packs cover them until then. */
  server.post('/api/mobile/trip', async (request, reply) => {
    const body = z.object({ days: z.number().int().min(0).max(14) }).safeParse(request.body);
    if (!body.success) return reply.code(400).send({ error: 'validation_failed', message: 'days must be 0 to 14' });
    const trip = setPhoneTrip(app, body.data.days);
    return { ...trip, courses: phoneTripShelf(app) };
  });

  server.get('/api/mobile/documents/:id/file', async (request, reply) => {
    const params = idParam.safeParse(request.params);
    if (!params.success) return badId(reply);
    const file = documentFile(app, params.data.id);
    if (!file.ok) return send(reply, file);
    if (!/^application\/pdf$/i.test(file.value.mime)) return reply.code(415).send({ error: 'validation_failed', message: 'only PDFs are read on the phone' });
    if (file.value.bytes.byteLength > 40 * 1024 * 1024) return reply.code(413).send({ error: 'too_large', message: 'this file is too big for the phone; read it at the desk' });
    return { filename: file.value.filename, size: file.value.bytes.byteLength, base64: Buffer.from(file.value.bytes).toString('base64') };
  });

  /** Every lesson, for the phone to carry and play offline. */
  server.get('/api/mobile/paths/all', async () => ({ lessons: allLessons(app) }));

  /** Write (or write again) the lesson for a topic now, at the desk. */
  server.post('/api/paths/lesson/:id/write', async (request, reply) => {
    const params = idParam.safeParse(request.params);
    if (!params.success) return badId(reply);
    return send(reply, await writeLesson(app, params.data.id));
  });

  /** A page written at the desk: kept, then read against the pages it is about. */
  server.post('/api/recall', async (request, reply) => {
    const saved = saveRecall(app, request.body, 'desk');
    if (isErr(saved)) return send(reply, saved);
    const marked = await markRecall(app, saved.value.id);
    // Not marked is not lost: the page is kept, and says it is waiting.
    return send(reply, isErr(marked) ? ok(saved.value) : marked);
  });

  server.post('/api/recall/:id/mark', async (request, reply) => {
    const params = idParam.safeParse(request.params);
    if (!params.success) return badId(reply);
    return send(reply, await markRecall(app, params.data.id));
  });

  /** A page from the phone's queue: kept at once, marked behind the answer so the queue moves on. */
  server.post('/api/mobile/recall', async (request, reply) => {
    const saved = saveRecall(app, request.body, device(request));
    if (isErr(saved)) return send(reply, saved);
    if (!saved.value.marked) void markRecall(app, saved.value.id).catch(() => undefined);
    return send(reply, saved);
  });

  /** The open mistakes and a set per course to work on paper. */
  server.get('/api/mobile/practice', async () => phonePractice(app));

  server.post('/api/mobile/practice/cause', async (request, reply) => {
    const body = z.object({ attemptId: z.string().uuid(), cause: z.unknown() }).safeParse(request.body);
    if (!body.success) return badId(reply);
    return send(reply, tagMistake(app, body.data.attemptId, { cause: body.data.cause }));
  });

  server.post('/api/mobile/practice/self-mark', async (request, reply) => send(reply, selfMark(app, request.body)));
  server.get('/api/paper-tally', async () => paperToday(app));
  server.post('/api/paper-tally', async (request, reply) => send(reply, paperTally(app, request.body)));

  /** The same search as Ctrl+K on the desk. */
  server.get('/api/mobile/search', async (request) => searchAll(app, (request.query as { q?: unknown }).q));
}
