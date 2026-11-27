/**
 * Note routes.
 *
 * A desktop surface: this is where reading happens, and a clip is a rectangle dragged over a
 * page with a mouse. The phone gets the notes to read, but the reader lives here.
 *
 * The clip endpoint takes raw PNG bytes rather than JSON with base64 in it. Base64 is a third
 * larger, has to be decoded before it can be checked, and would put a megabyte of image data
 * through the JSON body parser — which has a limit set for a study app's ordinary requests.
 */

import type { FastifyInstance, FastifyReply } from 'fastify';
import { z } from 'zod';
import type { AtlasError } from '@atlas/contracts';
import {
  AtlasApp,
  noteInput,
  notePatchInput,
  anchorInput,
  createNote,
  updateNote,
  deleteNote,
  restoreNote,
  listNotes,
  noteDetail,
  noteBySlug,
  noteGraph,
  noteTags,
  createFromLink,
  linkMention,
  anchorNote,
  removeAnchor,
  notesOnPage,
  noteCoverage,
  storeClip,
  clipImage,
} from '@atlas/services';

type Res<T> = { ok: true; value: T } | { ok: false; error: AtlasError };
type Send = <T>(reply: FastifyReply, result: Res<T>) => FastifyReply;

const idPattern = /^[0-9a-fA-F-]{36}$/;
const idParam = z.object({ id: z.string().regex(idPattern) });
const slugParam = z.object({ slug: z.string().min(1).max(120).regex(/^[a-z0-9-]+$/) });

/** Room for a page-sized clip and nothing like a file upload. */
const MAX_CLIP_BYTES = 8 * 1024 * 1024;

export function registerNoteRoutes(server: FastifyInstance, app: AtlasApp, send: Send): void {
  const invalid = (reply: FastifyReply, message: string): FastifyReply =>
    reply.code(400).send({ error: 'validation_failed', message });

  server.get('/api/notes', async (request, reply) => {
    const query = z
      .object({
        courseId: z.string().regex(idPattern).optional(),
        nodeId: z.string().min(1).max(64).optional(),
        search: z.string().max(200).optional(),
        tag: z.string().max(64).optional(),
        limit: z.coerce.number().int().min(1).max(500).optional(),
      })
      .safeParse(request.query);
    if (!query.success) return invalid(reply, 'invalid filter');
    return reply.send(listNotes(app, query.data));
  });

  server.post('/api/notes', async (request, reply) => {
    const body = noteInput.safeParse(request.body);
    if (!body.success) return invalid(reply, 'a note needs a title');
    return send(reply, createNote(app, body.data));
  });

  server.get('/api/notes/graph', async () => noteGraph(app));

  server.get('/api/notes/coverage', async () => noteCoverage(app));

  server.get('/api/notes/tags', async () => noteTags(app));

  server.get('/api/notes/by-slug/:slug', async (request, reply) => {
    const params = slugParam.safeParse(request.params);
    if (!params.success) return invalid(reply, 'invalid slug');
    const note = noteBySlug(app, params.data.slug);
    return note
      ? reply.send(note)
      : reply.code(404).send({ error: 'not_found', message: 'no note with that name' });
  });

  /** Write the note a link was asking for, without retyping the title. */
  server.post('/api/notes/by-slug/:slug', async (request, reply) => {
    const params = slugParam.safeParse(request.params);
    if (!params.success) return invalid(reply, 'invalid slug');
    return send(reply, createFromLink(app, params.data.slug));
  });

  server.get('/api/notes/:id', async (request, reply) => {
    const params = idParam.safeParse(request.params);
    if (!params.success) return invalid(reply, 'invalid id');
    return send(reply, noteDetail(app, params.data.id));
  });

  server.patch('/api/notes/:id', async (request, reply) => {
    const params = idParam.safeParse(request.params);
    if (!params.success) return invalid(reply, 'invalid id');

    const body = notePatchInput.safeParse(request.body);
    if (!body.success) return invalid(reply, 'invalid change');
    return send(reply, updateNote(app, params.data.id, body.data));
  });

  server.delete('/api/notes/:id', async (request, reply) => {
    const params = idParam.safeParse(request.params);
    if (!params.success) return invalid(reply, 'invalid id');
    return send(reply, deleteNote(app, params.data.id));
  });

  server.post('/api/notes/:id/restore', async (request, reply) => {
    const params = idParam.safeParse(request.params);
    if (!params.success) return invalid(reply, 'invalid id');
    return send(reply, restoreNote(app, params.data.id));
  });

  /**
   * Turn a mention of this note in another one into a link.
   *
   * One at a time, on the student's say-so. A button that linked every mention at once would
   * fill the graph with connections nobody chose, and what makes the graph worth looking at is
   * that somebody chose every line in it.
   */
  server.post('/api/notes/:id/link-mention', async (request, reply) => {
    const params = idParam.safeParse(request.params);
    if (!params.success) return invalid(reply, 'invalid id');

    const body = z.object({ mentionNoteId: z.string().regex(idPattern) }).safeParse(request.body);
    if (!body.success) return invalid(reply, 'say which note mentions it');

    return send(reply, linkMention(app, body.data.mentionNoteId, params.data.id));
  });

  // --- where a note came from ------------------------------------------------

  server.post('/api/notes/anchors', async (request, reply) => {
    const body = anchorInput.safeParse(request.body);
    if (!body.success) return invalid(reply, 'invalid anchor');
    return send(reply, anchorNote(app, body.data));
  });

  server.delete('/api/notes/anchors/:id', async (request, reply) => {
    const params = idParam.safeParse(request.params);
    if (!params.success) return invalid(reply, 'invalid id');
    return send(reply, removeAnchor(app, params.data.id));
  });

  /** What the reader shows in the margin of a page. */
  server.get('/api/documents/:id/pages/:pageNo/notes', async (request, reply) => {
    const params = z
      .object({
        id: z.string().regex(idPattern),
        pageNo: z.coerce.number().int().min(1).max(20_000),
      })
      .safeParse(request.params);
    if (!params.success) return invalid(reply, 'invalid page');
    return reply.send(notesOnPage(app, params.data.id, params.data.pageNo));
  });

  // --- clips -----------------------------------------------------------------

  server.post(
    '/api/notes/clips',
    { bodyLimit: MAX_CLIP_BYTES },
    async (request, reply) => {
      const query = z
        .object({
          width: z.coerce.number().int().min(1).max(20_000),
          height: z.coerce.number().int().min(1).max(20_000),
        })
        .safeParse(request.query);
      if (!query.success) return invalid(reply, 'give the clip width and height');

      const body = request.body;
      if (!Buffer.isBuffer(body)) return invalid(reply, 'send the PNG bytes as the body');

      return send(reply, storeClip(app, new Uint8Array(body), query.data));
    },
  );

  server.get('/api/notes/clips/:id', async (request, reply) => {
    const params = idParam.safeParse(request.params);
    if (!params.success) return invalid(reply, 'invalid id');

    const image = clipImage(app, params.data.id);
    if (!image.ok) return send(reply, image);

    return reply
      .header('content-type', 'image/png')
      // Never a document in its own right, and never cached: it is part of the student's notes.
      .header('content-disposition', 'inline')
      .header('cache-control', 'private, no-store')
      .send(Buffer.from(image.value));
  });
}
