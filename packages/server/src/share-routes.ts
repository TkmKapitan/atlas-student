/**
 * Sharing with a friend (see services/share.ts). Desk only: like every route outside the phone's
 * own, these answer nobody but this computer.
 *
 *   GET  /api/share/catalog   what can be shared, for one course or all
 *   POST /api/share/export    the picked things, as one `.atlas` file
 *   POST /api/share/open      a friend's file: checked, unpacked, previewed — nothing added yet
 *   POST /api/share/accept    take it in, each course where the student said
 *   POST /api/share/close     let an opened file go without taking anything
 *   GET  /api/share/history   what was sent and received
 */

import type { FastifyInstance, FastifyReply } from 'fastify';
import { z } from 'zod';
import type { AtlasError } from '@atlas/contracts';
import { AtlasApp, MAX_SHARE_BYTES, acceptShare, closeShare, exportShare, openShare, shareCatalog, shareHistory } from '@atlas/services';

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

  server.get('/api/share/history', async () => shareHistory(app));
}
