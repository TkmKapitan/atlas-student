/**
 * Preparing for the next class and the next paper.
 *
 * Desk-only routes, behind the session token like the rest of /api; a paired phone cannot reach
 * any of them, and from another machine on the network none of them answer at all.
 */

import type { FastifyInstance, FastifyReply } from 'fastify';
import { z } from 'zod';
import type { AtlasError } from '@atlas/contracts';
import {
  AtlasApp,
  classPace,
  listInstructors,
  addInsight,
  removeInsight,
  setNickname,
  topicOfNode,
  topicMaterials,
  topicNotes,
  topicSummary,
  makeTopicSummary,
  summaryLang,
  addTopicMaterial,
  removeTopicMaterial,
  chosenPages,
  predictExam,
  freshTypeCourses,
  setFreshTypes,
  listPredictions,
  predictionView,
  removePrediction,
  sitPrediction,
  videosFor,
  focusMusic,
  setFocusMusic,
  retagCapture,
  gateOf,
  keyPoints,
} from '@atlas/services';

type Res<T> = { ok: true; value: T } | { ok: false; error: AtlasError };
type Send = <T>(reply: FastifyReply, result: Res<T>) => FastifyReply;

const id = z.string().regex(/^[0-9a-fA-F-]{36}$/);

export function registerPrepareRoutes(server: FastifyInstance, app: AtlasApp, send: Send): void {
  const invalid = (reply: FastifyReply, message: string): FastifyReply =>
    reply.code(400).send({ error: 'validation_failed', message });

  /** Every course: where the class is, and what its next lecture most likely covers. */
  server.get('/api/pace', async () => classPace(app));

  /**
   * The Prepare screen in one request: for each course, the next class and its predicted topic,
   * with what teaches that topic — book pages, the last class's photos, videos — and whether it
   * has been learned.
   */
  server.get('/api/prepare', async () =>
    classPace(app).map((pace) => {
      const topicId = pace.nextTopic?.id ?? null;
      return {
        pace,
        pages: topicId ? chosenPages(app, topicId) : null,
        materials: topicId ? topicMaterials(app, topicId) : [],
        notes: topicId ? topicNotes(app, topicId, 6).map(({ text, ...n }) => ({ ...n, excerpt: text.slice(0, 280) })) : [],
        videos: topicId ? videosFor(app, { topicId, limit: 3 }) : [],
        gate: pace.nextTopic?.nodeId ? gateOf(app, pace.nextTopic.nodeId) : null,
        keyPoints: topicId ? keyPoints(app, pace.courseId, topicId).filter((k) => k.topic !== null).map((k) => ({ id: k.id, text: k.text })) : [],
      };
    }),
  );

  // --- what teaches a topic --------------------------------------------------------------

  const keyPointsFor = (topicId: string) => {
    const topic = app.store.repo('syllabus_topic').findById(topicId);
    return topic ? keyPoints(app, String(topic.course_id), topicId).map((k) => ({ id: k.id, text: k.text, quote: k.quote })) : [];
  };

  /** A topic's summary, written from its own material, in the student's language. */
  const nodeParam = z.object({ nodeId: z.string().regex(/^[0-9a-fA-F-]{36}$/) });
  server.get('/api/nodes/:nodeId/summary', async (request, reply) => {
    const params = nodeParam.safeParse(request.params);
    if (!params.success) return invalid(reply, 'invalid topic');
    return topicSummary(app, params.data.nodeId, summaryLang.parse((request.query as { lang?: unknown } | null)?.lang));
  });
  server.post('/api/nodes/:nodeId/summary', async (request, reply) => {
    const params = nodeParam.safeParse(request.params);
    if (!params.success) return invalid(reply, 'invalid topic');
    return send(reply, await makeTopicSummary(app, params.data.nodeId, summaryLang.parse((request.body as { lang?: unknown } | null)?.lang)));
  });

  /** By knowledge-graph node, which is what Study holds. */
  server.get('/api/nodes/:nodeId/materials', async (request, reply) => {
    const params = z.object({ nodeId: z.string().min(1).max(64) }).safeParse(request.params);
    if (!params.success) return invalid(reply, 'invalid topic');
    const topicId = topicOfNode(app, params.data.nodeId);
    return {
      topicId,
      materials: topicId ? topicMaterials(app, topicId) : [],
      notes: topicId ? topicNotes(app, topicId, 12) : [],
      videos: topicId ? videosFor(app, { topicId, limit: 4 }) : [],
      keyPoints: topicId ? keyPointsFor(topicId) : [],
    };
  });

  server.post('/api/topics/materials', async (request, reply) => send(reply, addTopicMaterial(app, request.body)));

  server.delete('/api/topics/materials/:id', async (request, reply) => {
    const params = z.object({ id }).safeParse(request.params);
    if (!params.success) return invalid(reply, 'invalid id');
    return send(reply, removeTopicMaterial(app, params.data.id));
  });

  // --- lecturers --------------------------------------------------------------------------

  server.get('/api/instructors', async (request, reply) => {
    const query = z.object({ courseId: id.optional() }).safeParse(request.query);
    if (!query.success) return invalid(reply, 'invalid course');
    return listInstructors(app, query.data.courseId);
  });

  server.post('/api/instructors/insights', async (request, reply) => send(reply, addInsight(app, request.body, 'student')));

  server.post('/api/instructors/:id/nickname', async (request, reply) => {
    const params = z.object({ id }).safeParse(request.params);
    if (!params.success) return invalid(reply, 'invalid id');
    return send(reply, setNickname(app, params.data.id, request.body));
  });

  server.delete('/api/instructors/insights/:id', async (request, reply) => {
    const params = z.object({ id }).safeParse(request.params);
    if (!params.success) return invalid(reply, 'invalid id');
    return send(reply, removeInsight(app, params.data.id));
  });

  // --- the predicted paper ----------------------------------------------------------------

  server.get('/api/predictions', async (request, reply) => {
    const query = z.object({ courseId: id.optional() }).safeParse(request.query);
    if (!query.success) return invalid(reply, 'invalid course');
    return listPredictions(app, query.data.courseId);
  });

  server.post('/api/predictions', async (request, reply) => send(reply, await predictExam(app, request.body)));

  // Whether this course's lecturer changes the kinds of question every year.
  server.get('/api/courses/:id/exam-habits', async (request, reply) => {
    const params = z.object({ id }).safeParse(request.params);
    if (!params.success) return invalid(reply, 'invalid course');
    return { freshTypes: freshTypeCourses(app).has(params.data.id) };
  });
  server.post('/api/courses/:id/exam-habits', async (request, reply) => {
    const params = z.object({ id }).safeParse(request.params);
    if (!params.success) return invalid(reply, 'invalid course');
    return send(reply, setFreshTypes(app, params.data.id, request.body));
  });

  server.get('/api/predictions/:id', async (request, reply) => {
    const params = z.object({ id }).safeParse(request.params);
    if (!params.success) return invalid(reply, 'invalid id');
    const view = predictionView(app, params.data.id);
    return view ?? reply.code(404).send({ error: 'not_found', message: 'no such prediction' });
  });

  server.delete('/api/predictions/:id', async (request, reply) => {
    const params = z.object({ id }).safeParse(request.params);
    if (!params.success) return invalid(reply, 'invalid id');
    return send(reply, removePrediction(app, params.data.id));
  });

  server.post('/api/predictions/:id/sit', async (request, reply) => {
    const params = z.object({ id }).safeParse(request.params);
    const body = z.object({ mode: z.enum(['simulation', 'hardcore']).default('simulation') }).safeParse(request.body ?? {});
    if (!params.success || !body.success) return invalid(reply, 'invalid request');
    return send(reply, sitPrediction(app, params.data.id, body.data.mode));
  });

  // --- videos and music ------------------------------------------------------------------------

  server.get('/api/videos', async (request, reply) => {
    const query = z
      .object({ courseId: id.optional(), topicId: id.optional(), limit: z.coerce.number().int().min(1).max(12).optional() })
      .safeParse(request.query);
    if (!query.success) return invalid(reply, 'invalid filter');
    const scope: Parameters<typeof videosFor>[1] = {};
    if (query.data.courseId) scope.courseId = query.data.courseId;
    if (query.data.topicId) scope.topicId = query.data.topicId;
    if (query.data.limit) scope.limit = query.data.limit;
    return videosFor(app, scope);
  });

  server.get('/api/focus-music', async () => focusMusic(app));
  server.put('/api/focus-music', async (request, reply) => send(reply, setFocusMusic(app, request.body)));

  // --- the week a photo belongs to -----------------------------------------------------------

  server.patch('/api/captures/:id', async (request, reply) => {
    const params = z.object({ id }).safeParse(request.params);
    if (!params.success) return invalid(reply, 'invalid id');
    return send(reply, retagCapture(app, params.data.id, request.body));
  });
}
