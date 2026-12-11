/**
 * Recently deleted, on the desk: the list of what the student removed, and bringing one back.
 * Desk only (not under /api/mobile/), like every other route that changes the student's data.
 */

import type { FastifyInstance, FastifyReply } from 'fastify';
import { z } from 'zod';
import type { AtlasError } from '@atlas/contracts';
import { listDeleted, restoreDeleted, type AtlasApp } from '@atlas/services';

type Res<T> = { ok: true; value: T } | { ok: false; error: AtlasError };
type Send = <T>(reply: FastifyReply, result: Res<T>) => FastifyReply;

const instantText = z.string().min(10).max(40).refine((s) => Number.isFinite(Date.parse(s)), 'not a time');

export function registerTrashRoutes(server: FastifyInstance, app: AtlasApp, send: Send): void {
  server.get('/api/trash', async (request, reply) => {
    const query = z.object({ since: instantText.optional() }).safeParse(request.query);
    if (!query.success) return reply.code(400).send({ error: 'validation_failed', message: 'invalid time' });
    return send(reply, { ok: true, value: listDeleted(app, query.data.since ? { since: query.data.since } : {}) });
  });

  server.post('/api/trash/restore', async (request, reply) => {
    const body = z.object({ key: instantText }).safeParse(request.body);
    if (!body.success) return reply.code(400).send({ error: 'validation_failed', message: 'invalid removal' });
    return send(reply, restoreDeleted(app, body.data.key));
  });
}
