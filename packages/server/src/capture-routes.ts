/**
 * The daily pile: photos and PDFs, many at once, from the desk or straight from the phone.
 *
 * Two doors with different keys. `/api/captures` is the desktop's, behind the session token like
 * everything else, and takes archives and PDFs as well as photos. `/api/mobile/captures` is the
 * phone's, behind its sealed ticket, and takes photos only, one sealed photo per request: a stolen phone
 * should be able to add a picture to the pile, and nothing more — it cannot list the pile, read a
 * document, or move anything between courses.
 *
 * Both stop at storing and queueing. The reading happens in the background (`captures.read`), and
 * is nudged to start at once so a photo sent after a lecture is filed before the student is home.
 */

import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { AtlasError } from '@atlas/contracts';
import {
  AtlasApp,
  receiveCaptures,
  processCaptures,
  listCaptures,
  captureCounts,
  assignCapture,
  retryCapture,
  removeCapture,
  applyTimetable,
  type IncomingFile,
  type CaptureOrigin,
} from '@atlas/services';
import { sanitiseFilename } from './documents-routes.ts';
import { sealedCaller } from './link-seal.ts';

type Res<T> = { ok: true; value: T } | { ok: false; error: AtlasError };
type Send = <T>(reply: FastifyReply, result: Res<T>) => FastifyReply;

const id = z.string().regex(/^[0-9a-fA-F-]{36}$/);

const LIMITS: Record<CaptureOrigin, { fileBytes: number; files: number; totalBytes: number }> = {
  // An archive of a term's photos is the largest thing that comes through here.
  desk: { fileBytes: 64 * 1024 * 1024, files: 300, totalBytes: 400 * 1024 * 1024 },
  // A few photos just taken. Anything bigger from a phone is not a photo of a board.
  phone: { fileBytes: 15 * 1024 * 1024, files: 10, totalBytes: 60 * 1024 * 1024 },
};

const PHOTO = /\.(jpe?g|png)$/i;
/** From the phone: photos, and PDFs — a tablet's notes, shared to ATLAS from the note app. */
const PHONE_FILE = /\.(jpe?g|png|pdf)$/i;
export const PHONE_PDF_BYTES = 50 * 1024 * 1024;

async function readFiles(
  request: FastifyRequest,
  origin: CaptureOrigin,
): Promise<{ files: IncomingFile[]; tooLarge: string[] } | { error: string }> {
  if (!request.isMultipart()) return { error: 'upload the files as multipart/form-data' };
  const limit = LIMITS[origin];
  const files: IncomingFile[] = [];
  const tooLarge: string[] = [];
  let total = 0;

  try {
    for await (const part of request.files({ limits: { fileSize: limit.fileBytes, files: limit.files } })) {
      const filename = sanitiseFilename(part.filename);
      if (origin === 'phone' && !PHOTO.test(filename)) {
        // Drain and drop: the phone's door is for photos.
        await part.toBuffer().catch(() => undefined);
        tooLarge.push(`${filename} (only photos from the phone)`);
        continue;
      }
      let data: Buffer;
      try {
        data = await part.toBuffer();
      } catch {
        tooLarge.push(`${filename} (larger than ${limit.fileBytes / 1024 / 1024} MB)`);
        continue;
      }
      total += data.byteLength;
      if (total > limit.totalBytes) {
        tooLarge.push(`${filename} (the upload as a whole is too large)`);
        continue;
      }
      files.push({ data: new Uint8Array(data), filename });
    }
  } catch (e) {
    return { error: e instanceof Error ? e.message : 'the upload could not be read' };
  }
  return { files, tooLarge };
}

/**
 * A photo from the phone: one per request, sealed like everything else the phone sends (see
 * link-seal.ts). Multipart would cross the Wi-Fi in the clear, and a photo of a board is as much
 * the student's as their notes are.
 */
function sealedPhoto(request: FastifyRequest): { files: IncomingFile[]; tooLarge: string[] } | { error: string } {
  const ticket = sealedCaller(request);
  if (!ticket || ticket.kind !== 'bytes' || !Buffer.isBuffer(request.body)) {
    return { error: 'send each photo sealed, one at a time' };
  }
  const filename = sanitiseFilename(ticket.name ?? 'photo.jpg');
  if (!PHONE_FILE.test(filename)) return { files: [], tooLarge: [`${filename} (only photos and PDFs from the phone)`] };
  const cap = /\.pdf$/i.test(filename) ? PHONE_PDF_BYTES : LIMITS.phone.fileBytes;
  if (request.body.byteLength > cap) {
    return { files: [], tooLarge: [`${filename} (larger than ${cap / 1024 / 1024} MB)`] };
  }
  return { files: [{ data: new Uint8Array(request.body), filename }], tooLarge: [] };
}

export function registerCaptureRoutes(server: FastifyInstance, app: AtlasApp, send: Send): void {
  const upload = (origin: CaptureOrigin) => async (request: FastifyRequest, reply: FastifyReply) => {
    const read = origin === 'phone' ? sealedPhoto(request) : await readFiles(request, origin);
    if ('error' in read) return reply.code(400).send({ error: 'validation_failed', message: read.error });
    if (read.files.length === 0) {
      return reply.code(400).send({
        error: 'validation_failed',
        message: read.tooLarge.length > 0 ? `Nothing could be taken: ${read.tooLarge.join(', ')}.` : 'no file was uploaded',
      });
    }

    // `?as=timetable` from the day screen: the student says what the picture is. Only from the desk.
    // `&cloud=1` with it: the student ticked, for this picture, that a cloud model may read it.
    const asked = z.object({ as: z.literal('timetable'), cloud: z.literal('1').optional() }).safeParse(request.query);
    const asTimetable = origin === 'desk' && asked.success;
    const received = await receiveCaptures(
      app,
      read.files,
      asTimetable ? { origin, expect: 'timetable', cloudOk: asked.data.cloud === '1' } : { origin },
    );
    if (received.ok) {
      // Start reading now rather than at the next tick; the run guards itself against overlap.
      void processCaptures(app).catch(() => undefined);
      if (read.tooLarge.length > 0) {
        return send(reply, {
          ok: true,
          value: {
            ...received.value,
            refused: received.value.refused + read.tooLarge.length,
            files: [
              ...received.value.files,
              ...read.tooLarge.map((f) => ({ filename: f, outcome: 'refused' as const, captureId: null, documentId: null, why: 'Not taken.' })),
            ],
          },
        });
      }
    }
    // The phone is told how many were taken and nothing about the pile itself.
    if (origin === 'phone' && received.ok) {
      return send(reply, { ok: true, value: { queued: received.value.queued, line: received.value.line } });
    }
    return send(reply, received);
  };

  server.post('/api/captures', upload('desk'));
  // A tablet's notes as a PDF can be far larger than a photo: the route takes up to 50 MB sealed.
  server.post('/api/mobile/captures', { bodyLimit: PHONE_PDF_BYTES + 64 * 1024 }, upload('phone'));

  server.get('/api/captures', async (request, reply) => {
    const query = z
      .object({
        courseId: id.optional(),
        state: z.enum(['queued', 'reading', 'sorted', 'needs_you', 'failed']).optional(),
        limit: z.coerce.number().int().min(1).max(500).optional(),
      })
      .safeParse(request.query);
    if (!query.success) return reply.code(400).send({ error: 'validation_failed', message: 'invalid filter' });
    const options: Parameters<typeof listCaptures>[1] = {};
    if (query.data.courseId) options.courseId = query.data.courseId;
    if (query.data.state) options.state = query.data.state;
    if (query.data.limit) options.limit = query.data.limit;
    return { items: listCaptures(app, options), counts: captureCounts(app) };
  });

  server.post('/api/captures/:id/assign', async (request, reply) => {
    const params = z.object({ id }).safeParse(request.params);
    if (!params.success) return reply.code(400).send({ error: 'validation_failed', message: 'invalid id' });
    return send(reply, await assignCapture(app, params.data.id, request.body));
  });

  server.post('/api/captures/:id/retry', async (request, reply) => {
    const params = z.object({ id }).safeParse(request.params);
    if (!params.success) return reply.code(400).send({ error: 'validation_failed', message: 'invalid id' });
    const r = retryCapture(app, params.data.id);
    if (r.ok) void processCaptures(app).catch(() => undefined);
    return send(reply, r);
  });

  server.post('/api/captures/:id/apply-timetable', async (request, reply) => {
    const params = z.object({ id }).safeParse(request.params);
    if (!params.success) return reply.code(400).send({ error: 'validation_failed', message: 'invalid id' });
    return send(reply, applyTimetable(app, params.data.id));
  });

  server.delete('/api/captures/:id', async (request, reply) => {
    const params = z.object({ id }).safeParse(request.params);
    if (!params.success) return reply.code(400).send({ error: 'validation_failed', message: 'invalid id' });
    return send(reply, removeCapture(app, params.data.id));
  });
}
