/**
 * Journey routes.
 *
 * Mostly for the phone: the plan is read at a bus stop and the trip is logged at one. The
 * desktop can see the register and the week, but the two endpoints that matter here are
 * "when do I leave and where do I change" and "here is what actually happened".
 */

import type { FastifyInstance, FastifyReply } from 'fastify';
import { z } from 'zod';
import { calendarDateSchema, type AtlasError } from '@atlas/contracts';
import {
  AtlasApp,
  planCommute,
  judgeBoarding,
  watchInput,
  watchStop,
  unwatchStop,
  watchedStops,
  timetableCoverage,
} from '@atlas/services';

type Res<T> = { ok: true; value: T } | { ok: false; error: AtlasError };
type Send = <T>(reply: FastifyReply, result: Res<T>) => FastifyReply;

const stopId = z.string().min(1).max(40).regex(/^[A-Za-z0-9_-]+$/);

export function registerJourneyRoutes(server: FastifyInstance, app: AtlasApp, send: Send): void {
  const invalid = (reply: FastifyReply, message: string): FastifyReply =>
    reply.code(400).send({ error: 'validation_failed', message });

  server.get('/api/journey/plan', async (request, reply) => {
    const query = z
      .object({
        date: calendarDateSchema.optional(),
        arriveBy: z.coerce.number().int().min(0).max(1439),
      })
      .safeParse(request.query);
    if (!query.success) return invalid(reply, 'give arriveBy as a minute of the day');

    return send(
      reply,
      planCommute(app, {
        date: query.data.date ?? app.today,
        arriveByMinute: query.data.arriveBy,
      }),
    );
  });

  server.get('/api/journey/boarding', async (request, reply) => {
    const query = z
      .object({
        date: calendarDateSchema.optional(),
        stop: stopId,
        reached: z.coerce.number().int().min(0).max(1439),
        boarded: z.coerce.number().int().min(0).max(1439),
        line: z.string().max(40).optional(),
      })
      .safeParse(request.query);
    if (!query.success) return invalid(reply, 'give stop, reached and boarded');

    return reply.send(
      judgeBoarding(app, {
        date: query.data.date ?? app.today,
        stopExternalId: query.data.stop,
        reachedStopMinute: query.data.reached,
        boardedMinute: query.data.boarded,
        ...(query.data.line ? { line: query.data.line } : {}),
      }),
    );
  });

  server.get('/api/journey/stops', async () => ({
    stops: watchedStops(app),
    timetable: timetableCoverage(app),
  }));

  server.post('/api/journey/stops', async (request, reply) => {
    const body = watchInput.safeParse(request.body);
    if (!body.success) return invalid(reply, 'invalid stop');
    return send(reply, watchStop(app, body.data));
  });

  server.delete('/api/journey/stops/:externalId', async (request, reply) => {
    const params = z.object({ externalId: stopId }).safeParse(request.params);
    if (!params.success) return invalid(reply, 'invalid stop id');
    return send(reply, unwatchStop(app, params.data.externalId));
  });
}
