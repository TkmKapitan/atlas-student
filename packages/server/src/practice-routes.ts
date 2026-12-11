/**
 * The mistakes notebook and the mixed set. Desk only: both are worked at a desk, with paper.
 */

import type { FastifyInstance, FastifyReply } from 'fastify';
import { z } from 'zod';
import type { AtlasError } from '@atlas/contracts';
import { AtlasApp, practiceView, scopeOf, startMixedSet, tagMistake, writeVariant } from '@atlas/services';

const idParam = z.object({ id: z.string().regex(/^[0-9a-fA-F-]{36}$/) });

type Res<T> = { ok: true; value: T } | { ok: false; error: AtlasError };
type Send = <T>(reply: FastifyReply, result: Res<T>) => FastifyReply;

export function registerPracticeRoutes(server: FastifyInstance, app: AtlasApp, send: Send): void {
  const badId = (reply: FastifyReply): FastifyReply => reply.code(400).send({ error: 'validation_failed', message: 'invalid id' });

  server.get('/api/practice', async (request) => practiceView(app, scopeOf(request.query)));

  server.post('/api/practice/mixed', async (request, reply) => send(reply, startMixedSet(app, request.body)));

  server.post('/api/practice/mistakes/:id/cause', async (request, reply) => {
    const params = idParam.safeParse(request.params);
    if (!params.success) return badId(reply);
    return send(reply, tagMistake(app, params.data.id, request.body));
  });

  server.post('/api/practice/mistakes/:id/variant', async (request, reply) => {
    const params = idParam.safeParse(request.params);
    if (!params.success) return badId(reply);
    return send(reply, await writeVariant(app, params.data.id));
  });
}
