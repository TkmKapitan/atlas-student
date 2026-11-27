/**
 * Commute routes (§13, §14).
 *
 * Most of this exists for the phone. The observation log is written from wherever the student
 * is standing when the bus arrives, and that is not at a desk — a form filled in later records
 * a memory rather than a measurement, so the desktop client deliberately has no entry screen
 * for it. The endpoints are here because the phone will talk to this same core.
 */

import type { FastifyInstance, FastifyReply } from 'fastify';
import { z } from 'zod';
import { calendarDateSchema, type AtlasError } from '@atlas/contracts';
import {
  AtlasApp,
  observationInput,
  routeInput,
  importStops,
  nearestStops,
  stopCount,
  recordObservation,
  deleteObservation,
  commuteFor,
  createRoute,
  listRoutes,
} from '@atlas/services';

type Res<T> = { ok: true; value: T } | { ok: false; error: AtlasError };
type Send = <T>(reply: FastifyReply, result: Res<T>) => FastifyReply;

/** The operator file is eleven thousand rows; the body limit has to admit it. */
const MAX_STOP_FILE_BYTES = 8 * 1024 * 1024;

export function registerCommuteRoutes(server: FastifyInstance, app: AtlasApp, send: Send): void {
  const invalid = (reply: FastifyReply, message: string): FastifyReply =>
    reply.code(400).send({ error: 'validation_failed', message });

  server.get('/api/stops', async (request, reply) => {
    const query = z
      .object({
        latitude: z.coerce.number().min(-90).max(90),
        longitude: z.coerce.number().min(-180).max(180),
        limit: z.coerce.number().int().min(1).max(30).default(8),
      })
      .safeParse(request.query);
    if (!query.success) return invalid(reply, 'give a latitude and a longitude');
    return reply.send(nearestStops(app, query.data, query.data.limit));
  });

  server.get('/api/stops/count', async () => ({ stops: stopCount(app) }));

  server.post(
    '/api/stops/import',
    { bodyLimit: MAX_STOP_FILE_BYTES, config: { rawBody: true } },
    async (request, reply) => {
      const body = z
        .object({ csv: z.string().min(10).max(MAX_STOP_FILE_BYTES), operator: z.string().max(40).default('eshot') })
        .safeParse(request.body);
      if (!body.success) return invalid(reply, 'send the operator CSV as { csv }');
      return send(reply, importStops(app, body.data.csv, body.data.operator));
    },
  );

  server.get('/api/commute', async (request, reply) => {
    const query = z
      .object({
        direction: z.enum(['to_campus', 'to_home']).default('to_campus'),
        date: calendarDateSchema.optional(),
      })
      .safeParse(request.query);
    if (!query.success) return invalid(reply, 'invalid direction or date');
    return reply.send(
      commuteFor(app, {
        direction: query.data.direction,
        ...(query.data.date ? { on: query.data.date } : {}),
      }),
    );
  });

  server.post('/api/commute/observations', async (request, reply) => {
    const body = observationInput.safeParse(request.body);
    if (!body.success) return invalid(reply, 'invalid trip');
    return send(reply, recordObservation(app, body.data));
  });

  server.delete('/api/commute/observations/:id', async (request, reply) => {
    const params = z.object({ id: z.string().regex(/^[0-9a-fA-F-]{36}$/) }).safeParse(request.params);
    if (!params.success) return invalid(reply, 'invalid id');
    return send(reply, deleteObservation(app, params.data.id));
  });

  server.get('/api/commute/routes', async () => listRoutes(app));

  server.post('/api/commute/routes', async (request, reply) => {
    const body = routeInput.safeParse(request.body);
    if (!body.success) return invalid(reply, 'invalid route');
    return send(reply, createRoute(app, body.data));
  });
}
