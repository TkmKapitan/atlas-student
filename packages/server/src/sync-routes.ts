/**
 * Syncing with the student's other computers.
 *
 * Two kinds of route, behind two different doors (security.ts):
 *
 *   - `/api/sync…` is the desk's own: what is set up and how the last runs went, setting it up,
 *     syncing now, turning it off. Like every desk route, reachable only from this computer, and
 *     every change needs the session token.
 *   - `/api/nearby/…` is where the student's other computers on the same network read this one's
 *     outbox: GET only, and only with a mark made from the sync passphrase. What it hands out is
 *     sealed under that passphrase already.
 *
 * The work itself is done by the launcher, through `SyncPort`; this file only passes things on.
 */

import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { isErr } from '@atlas/contracts';
import { NEARBY_ANSWER_HEADER, NEARBY_REQUEST_HEADER, type SyncPort } from './sync-port.ts';
import { loginStart, setLoginStart } from './login-start.ts';

const NAME = /^[A-Za-z0-9._-]{1,128}$/;

const setupSchema = z
  .object({
    passphrase: z.string().min(1).max(1024).optional(),
    folder: z.string().max(1024).nullable(),
    git: z.string().max(512).nullable(),
    nearby: z.boolean(),
    peers: z.array(z.string().max(64)).max(8),
    everyMinutes: z.number().int().min(1).max(1440).optional(),
    together: z.boolean().optional(),
    replace: z.boolean().optional(),
  })
  .strict();

export function registerSyncRoutes(server: FastifyInstance, port: SyncPort | null): void {
  const unavailable = (reply: FastifyReply): FastifyReply =>
    reply.code(404).send({ error: 'not_found', message: 'syncing is not available in this copy of ATLAS' });

  server.get('/api/sync', async (_request, reply) => {
    if (!port) return reply.send({ available: false });
    return reply.send({ available: true, ...port.view() });
  });

  server.post('/api/sync/setup', async (request, reply) => {
    if (!port) return unavailable(reply);
    const parsed = setupSchema.safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ error: 'validation_failed', message: 'those sync settings are not complete' });
    const { passphrase, everyMinutes, together, replace, ...rest } = parsed.data;
    const result = await port.setup({
      ...rest,
      ...(passphrase === undefined ? {} : { passphrase }),
      ...(everyMinutes === undefined ? {} : { everyMinutes }),
      ...(together === undefined ? {} : { together }),
      ...(replace === undefined ? {} : { replace }),
    });
    if (isErr(result)) return reply.code(400).send({ error: result.error.kind, message: result.error.message });
    return reply.send({ available: true, ...result.value });
  });

  server.post('/api/sync/now', async (_request, reply) => {
    if (!port) return unavailable(reply);
    return reply.send({ available: true, ...(await port.now()) });
  });

  server.delete('/api/sync', async (_request, reply) => {
    if (!port) return unavailable(reply);
    return reply.send({ available: true, ...port.off() });
  });

  // --- starting when the student signs in (login-start.ts) ---

  server.get('/api/login-start', async (_request, reply) => reply.send(loginStart()));

  server.post('/api/login-start', async (request, reply) => {
    const parsed = z.object({ mode: z.enum(['off', 'background', 'window']) }).strict().safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ error: 'validation_failed', message: 'choose off, background or window' });
    if (!loginStart().available) return reply.code(404).send({ error: 'not_found', message: 'only the installed ATLAS can start itself when you sign in' });
    return reply.send(setLoginStart(parsed.data.mode));
  });

  // --- the other computers of the group (authorised by the guard) ---

  /** Sent as exact bytes, with this computer's mark over them and the request's own mark. */
  const marked = (request: FastifyRequest, reply: FastifyReply, type: string, data: Uint8Array | null): FastifyReply => {
    if (!port || data === null) return reply.code(404).send({ error: 'not_found', message: 'not here' });
    const asked = request.headers[NEARBY_REQUEST_HEADER];
    const mark = typeof asked === 'string' ? port.nearby.answer(asked, data) : null;
    if (mark === null) return reply.code(404).send({ error: 'not_found', message: 'not here' });
    return reply
      .type(type)
      .header(NEARBY_ANSWER_HEADER, mark)
      .send(Buffer.from(data.buffer, data.byteOffset, data.byteLength));
  };

  server.get('/api/nearby/batches', async (request, reply) => {
    if (!port) return unavailable(reply);
    const listing = Buffer.from(JSON.stringify({ files: await port.nearby.batchNames() }), 'utf8');
    return marked(request, reply, 'application/json', listing);
  });

  server.get<{ Params: { name: string } }>('/api/nearby/batches/:name', async (request, reply) => {
    if (!port) return unavailable(reply);
    if (!NAME.test(request.params.name)) return reply.code(400).send({ error: 'validation_failed', message: 'invalid name' });
    return marked(request, reply, 'application/octet-stream', await port.nearby.batch(request.params.name));
  });

  server.get<{ Params: { name: string } }>('/api/nearby/files/:name', async (request, reply) => {
    if (!port) return unavailable(reply);
    if (!NAME.test(request.params.name)) return reply.code(400).send({ error: 'validation_failed', message: 'invalid name' });
    return marked(request, reply, 'application/octet-stream', await port.nearby.file(request.params.name));
  });
}
