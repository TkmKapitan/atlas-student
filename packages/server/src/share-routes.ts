/**
 * Sharing with a friend (see services/share.ts). Desk only: like every route outside the phone's
 * own, these answer nobody but this computer.
 *
 *   GET  /api/share/catalog   what can be shared, for one course or all
 *   POST /api/share/export    the picked things, as one `.atlas` file
 *   POST /api/share/open      a friend's file: checked, unpacked, previewed — nothing added yet
 *   POST /api/share/accept    take it in, each course where the student said
 *   POST /api/share/close     let an opened file go without taking anything
 *   GET  /api/share/pending   a file opened already, shown again (the window opened a double-clicked one)
 *   GET  /api/share/history   what was sent and received
 *
 * And the phone's own, under /api/mobile/share/ — sealed like every phone route, and at most
 * PHONE_SHARE_BYTES either way. The file goes back to the phone inside the sealed answer (base64),
 * and comes from it as one sealed body.
 */

import type { FastifyInstance, FastifyReply } from 'fastify';
import { z } from 'zod';
import type { AtlasError } from '@atlas/contracts';
import {
  AtlasApp,
  MAX_SHARE_BYTES,
  PHONE_SHARE_BYTES,
  acceptShare,
  closeShare,
  exportShare,
  openShare,
  previewShare,
  shareCatalog,
  shareHistory,
  phoneAiChoice,
  setPhoneAi,
  phoneAiConfig,
  recordPhoneUsage,
  awayPack,
  recordAwayCheck,
} from '@atlas/services';
import { sealedCaller } from './link-seal.ts';

type Res<T> = { ok: true; value: T } | { ok: false; error: AtlasError };
type Send = <T>(reply: FastifyReply, result: Res<T>) => FastifyReply;

const idPattern = /^[0-9a-fA-F-]{36}$/;

export function registerShareRoutes(server: FastifyInstance, app: AtlasApp, send: Send): void {
  const invalid = (reply: FastifyReply, message: string): FastifyReply => reply.code(400).send({ error: 'validation_failed', message });

  server.get('/api/share/catalog', async (request, reply) => {
    const query = z.object({ courseId: z.string().regex(idPattern).optional() }).safeParse(request.query);
    if (!query.success) return invalid(reply, 'invalid course');
    return shareCatalog(app, query.data.courseId ?? null);
  });

  server.post('/api/share/export', async (request, reply) => {
    const made = await exportShare(app, request.body);
    if (!made.ok) return send(reply, made);
    return reply
      .header('content-type', 'application/octet-stream')
      // The name is built from letters, digits and dashes only, so it needs no quoting rules.
      .header('content-disposition', `attachment; filename="${made.value.filename}"`)
      .header('x-atlas-share-items', String(made.value.items))
      .header('cache-control', 'private, no-store')
      .send(Buffer.from(made.value.bytes));
  });

  server.post('/api/share/open', async (request, reply) => {
    if (!request.isMultipart()) return invalid(reply, 'send the file as multipart/form-data');
    const file = await request.file({ limits: { fileSize: MAX_SHARE_BYTES, files: 1 } });
    if (!file) return invalid(reply, 'no file was sent');
    let data: Buffer;
    try {
      data = await file.toBuffer();
    } catch {
      return reply.code(413).send({ error: 'validation_failed', message: `a share file is at most ${MAX_SHARE_BYTES / 1024 / 1024} MB` });
    }
    return send(reply, openShare(app, new Uint8Array(data.buffer, data.byteOffset, data.byteLength)));
  });

  server.post('/api/share/accept', async (request, reply) => send(reply, await acceptShare(app, request.body)));

  server.post('/api/share/close', async (request, reply) => {
    const body = z.object({ pendingId: z.string().uuid() }).strict().safeParse(request.body);
    if (!body.success) return invalid(reply, 'invalid share');
    closeShare(body.data.pendingId);
    return { ok: true };
  });

  server.get('/api/share/pending', async (request, reply) => {
    const query = z.object({ id: z.string().uuid() }).strict().safeParse(request.query);
    if (!query.success) return invalid(reply, 'invalid share');
    return send(reply, previewShare(app, query.data.id));
  });

  server.get('/api/share/history', async () => shareHistory(app));

  // --- the phone ---------------------------------------------------------------------------------

  server.get('/api/mobile/share/catalog', async (request, reply) => {
    const query = z.object({ courseId: z.string().regex(idPattern).optional() }).safeParse(request.query);
    if (!query.success) return invalid(reply, 'invalid course');
    return shareCatalog(app, query.data.courseId ?? null);
  });

  server.post('/api/mobile/share/export', async (request, reply) => {
    const made = await exportShare(app, request.body, PHONE_SHARE_BYTES);
    if (!made.ok) return send(reply, made);
    return { filename: made.value.filename, items: made.value.items, base64: Buffer.from(made.value.bytes).toString('base64') };
  });

  // One sealed body, the file itself; the seal adds a few bytes around it.
  server.post('/api/mobile/share/open', { bodyLimit: PHONE_SHARE_BYTES + 64 * 1024 }, async (request, reply) => {
    const ticket = sealedCaller(request);
    if (!ticket || ticket.kind !== 'bytes' || !Buffer.isBuffer(request.body)) return invalid(reply, 'send the file sealed');
    const data = request.body;
    if (data.byteLength > PHONE_SHARE_BYTES) {
      return reply.code(413).send({ error: 'validation_failed', message: `a share file opened on the phone is at most ${PHONE_SHARE_BYTES / 1024 / 1024} MB — open it on the computer` });
    }
    return send(reply, openShare(app, new Uint8Array(data.buffer, data.byteOffset, data.byteLength)));
  });

  server.post('/api/mobile/share/accept', async (request, reply) => send(reply, await acceptShare(app, request.body)));

  // --- the phone on its own (phone-ai.ts) -------------------------------------------------------

  server.get('/api/ai/phone', async () => phoneAiChoice(app));
  server.post('/api/ai/phone', async (request, reply) => send(reply, setPhoneAi(app, request.body ?? {})));

  // The keys themselves: only to a paired phone over its sealed link, never in the clear — not even
  // to this computer's own window, which has no use for them.
  server.get('/api/mobile/ai', async (request, reply) => {
    if (!sealedCaller(request)) return reply.code(403).send({ error: 'forbidden', message: 'only the paired phone gets the keys' });
    return phoneAiConfig(app);
  });
  server.post('/api/mobile/ai/usage', async (request, reply) => send(reply, recordPhoneUsage(app, request.body)));
  server.get('/api/mobile/away/pack', async () => awayPack(app));
  server.post('/api/mobile/away/check', async (request, reply) => send(reply, recordAwayCheck(app, request.body)));

  server.post('/api/mobile/share/close', async (request, reply) => {
    const body = z.object({ pendingId: z.string().uuid() }).strict().safeParse(request.body);
    if (!body.success) return invalid(reply, 'invalid share');
    closeShare(body.data.pendingId);
    return { ok: true };
  });
}
