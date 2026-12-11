/**
 * The gym and the coach: puzzles, reflex drills, fast comprehension, a problem the student is stuck
 * on, the gap panel and the coach — for the desk, and for the phone under `/api/mobile/`.
 *
 * Same answers on both: what the phone may do here is what the student may do at the desk. Writes
 * are POSTs because the phone's CORS allows GET and POST only.
 */

import type { FastifyInstance, FastifyReply } from 'fastify';
import type { AtlasError } from '@atlas/contracts';
import { z } from 'zod';
import { AtlasApp, puzzlesView, checkPuzzle, puzzleHint, revealPuzzle, checkPuzzleCase, dropPuzzle, refreshPuzzles, proposeTopicsFromNotes, adoptNotesTopics, gapsView, coachView, writeWeeklyReview, askCoach, reflexView, recordReflex, comprehensionView, nextComprehension, answerComprehension, recentProblems, problemFromText, problemFromPhoto, problemHint, problemSolution, scopeOf } from '@atlas/services';

const courseParam = z.object({ id: z.string().regex(/^[0-9a-fA-F-]{36}$/) });

type Res<T> = { ok: true; value: T } | { ok: false; error: AtlasError };
type Send = <T>(reply: FastifyReply, result: Res<T>) => FastifyReply;

export function registerGymRoutes(server: FastifyInstance, app: AtlasApp, send: Send): void {
  for (const api of ['/api', '/api/mobile']) {
    // --- puzzles -------------------------------------------------------------------------
    server.get(`${api}/puzzles`, async () => puzzlesView(app));
    server.post(`${api}/puzzles/check`, async (request, reply) => send(reply, await checkPuzzle(app, request.body)));
    server.post(`${api}/puzzles/hint`, async (request, reply) => send(reply, puzzleHint(app, request.body)));
    server.post(`${api}/puzzles/reveal`, async (request, reply) => send(reply, revealPuzzle(app, request.body)));
    server.post(`${api}/puzzles/case`, async (request, reply) => send(reply, checkPuzzleCase(app, request.body)));
    server.post(`${api}/puzzles/drop`, async (request, reply) => send(reply, dropPuzzle(app, request.body)));

    // --- the gap panel and the coach ------------------------------------------------------
    server.get(`${api}/gaps`, async () => gapsView(app));
    server.get(`${api}/coach`, async (request) => coachView(app, scopeOf(request.query)));
    server.post(`${api}/coach/review`, async (_request, reply) => send(reply, await writeWeeklyReview(app)));
    server.post(`${api}/coach/ask`, async (request, reply) => send(reply, await askCoach(app, request.body)));

    // --- reflex drills (the items are generated where they are answered; answers are checked here) ---
    server.get(`${api}/reflex`, async (request) => reflexView(app, scopeOf(request.query)));
    server.post(`${api}/reflex/record`, async (request, reply) => send(reply, recordReflex(app, request.body)));

    // --- fast comprehension ---------------------------------------------------------------
    server.get(`${api}/comprehension`, async (request) => comprehensionView(app, scopeOf(request.query)));
    server.post(`${api}/comprehension/next`, async (request, reply) => send(reply, await nextComprehension(app, request.body)));
    server.post(`${api}/comprehension/answer`, async (request, reply) => send(reply, await answerComprehension(app, request.body)));

    // --- stuck on a problem ---------------------------------------------------------------
    server.get(`${api}/problems`, async () => ({ problems: recentProblems(app) }));
    server.post(`${api}/problems`, async (request, reply) => send(reply, await problemFromText(app, request.body)));
    /** A photo: raw JPEG/PNG from the desk, a sealed photo from the phone. Read on this computer. */
    server.post(`${api}/problems/photo`, async (request, reply) => {
      if (!Buffer.isBuffer(request.body)) return reply.code(400).send({ error: 'validation_failed', message: 'send the photo as the body' });
      return send(reply, await problemFromPhoto(app, new Uint8Array(request.body)));
    });
    server.post(`${api}/problems/hint`, async (request, reply) => send(reply, problemHint(app, request.body)));
    server.post(`${api}/problems/solution`, async (request, reply) => send(reply, problemSolution(app, request.body)));
  }

  // --- looking for new puzzles now (desk only: it reaches out to the sources) --------------
  server.post('/api/puzzles/refresh', async (request, reply) => send(reply, await refreshPuzzles(app, request.body ?? undefined)));

  // --- weekly topics from notes (desk only) ------------------------------------------------
  server.post('/api/courses/:id/topics-from-notes', async (request, reply) => {
    const params = courseParam.safeParse(request.params);
    if (!params.success) return reply.code(400).send({ error: 'validation_failed', message: 'invalid id' });
    return send(reply, await proposeTopicsFromNotes(app, params.data.id));
  });
  server.post('/api/courses/topics-from-notes/adopt', async (request, reply) => send(reply, adoptNotesTopics(app, request.body)));
}
