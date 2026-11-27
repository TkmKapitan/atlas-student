/**
 * The "put anything here" routes.
 *
 * Two ways in — a file or an address — and one way to answer the question they may come back with.
 * Deliberately separate from `/api/documents`, which still exists and still takes a course: this
 * is the flow where the course is *not* known, and merging the two would have made the course
 * optional on an endpoint whose whole contract is that it fills in a course you named.
 *
 * The address form is the only place in ATLAS that fetches something the student typed. It is a
 * session-token write, never reachable by a device token, and the service refuses anything that
 * resolves inside this network — the core listens on every interface so a phone can find it, which
 * makes an unguarded fetcher a way to ask this machine to read its own private services aloud.
 */

import type { FastifyInstance, FastifyReply } from 'fastify';
import { z } from 'zod';
import type { AtlasError } from '@atlas/contracts';
import {
  AtlasApp,
  assignIntake,
  intakeFile,
  intakeUrl,
  rerouteIntake,
  adoptAndFile,
  courseFromDocument,
} from '@atlas/services';
import { sanitiseFilename } from './documents-routes.ts';

type Res<T> = { ok: true; value: T } | { ok: false; error: AtlasError };
type Send = <T>(reply: FastifyReply, result: Res<T>) => FastifyReply;

/** The same ceiling the document upload uses; a syllabus is not a video. */
const MAX_UPLOAD_BYTES = 50 * 1024 * 1024;

const idPattern = /^[0-9a-fA-F-]{36}$/;

export function registerIntakeRoutes(server: FastifyInstance, app: AtlasApp, send: Send): void {
  /** A file, with no course named. */
  server.post('/api/intake/file', async (request, reply) => {
    if (!request.isMultipart()) {
      return reply
        .code(400)
        .send({ error: 'validation_failed', message: 'upload the file as multipart/form-data' });
    }

    const file = await request.file({ limits: { fileSize: MAX_UPLOAD_BYTES, files: 1 } });
    if (!file) return reply.code(400).send({ error: 'validation_failed', message: 'no file was uploaded' });

    let data: Buffer;
    try {
      data = await file.toBuffer();
    } catch {
      return reply.code(413).send({
        error: 'validation_failed',
        message: `file is larger than the ${MAX_UPLOAD_BYTES / 1024 / 1024} MB limit`,
      });
    }

    return send(
      reply,
      await intakeFile(app, { data: new Uint8Array(data), filename: sanitiseFilename(file.filename) }),
    );
  });

  /** An address. */
  server.post('/api/intake/url', async (request, reply) => send(reply, await intakeUrl(app, request.body)));

  /** The student answering "which course is this?". */
  server.post('/api/intake/assign', async (request, reply) =>
    send(reply, await assignIntake(app, request.body)),
  );

  /** The document names a course in the catalogue: add that course and file the document under it. */
  server.post('/api/intake/adopt-and-file', async (request, reply) =>
    send(reply, await adoptAndFile(app, request.body)),
  );

  /** Last resort: read a course out of the document itself and create it. Needs a model. */
  server.post('/api/intake/course-from-document', async (request, reply) =>
    send(reply, await courseFromDocument(app, request.body)),
  );

  /** Try the routing decision again, now that a scan or a photo has actually been read. */
  server.post('/api/intake/:id/reroute', async (request, reply) => {
    const params = z.object({ id: z.string().regex(idPattern) }).safeParse(request.params);
    if (!params.success) {
      return reply.code(400).send({ error: 'validation_failed', message: 'invalid id' });
    }
    return send(reply, await rerouteIntake(app, params.data.id));
  });
}
