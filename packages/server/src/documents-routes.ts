/**
 * Document routes.
 *
 * Upload is multipart because a syllabus is a file, and base64 in JSON would inflate a 20 MB
 * PDF past any sane body limit. The limits below are enforced by the parser itself, so an
 * oversized upload is refused while it streams rather than after it has been buffered.
 */

import { readFile } from 'node:fs/promises';
import type { FastifyInstance, FastifyReply } from 'fastify';
import { z } from 'zod';
import { isErr, type AtlasError } from '@atlas/contracts';
import { pdfjsAssetDirs } from '@atlas/ingestion';
import {
  AtlasApp,
  importDocument,
  listDocuments,
  courseWeeks,
  listConflicts,
  resolveConflict,
  ocrStatus,
  runOcr,
  aiStatus,
  discoverModels,
  aiChoice,
  youtubeKeyState,
  setYoutubeKey,
  loadYoutubeKey,
  addEndpoint,
  spendLimit,
  setSpendLimit,
  applySpendLimit,
  removeEndpoint,
  testEndpoint,
  setAiDeclined,
  confirmDocument,
  pageImage,
  documentFile,
  removeDocument,
  moveDocument,
  setDocumentRole,
  setHandwritten,
} from '@atlas/services';

const MAX_UPLOAD_BYTES = 64 * 1024 * 1024;

const idPattern = /^[0-9a-fA-F-]{36}$/;

export function registerDocumentRoutes(
  server: FastifyInstance,
  app: AtlasApp,
  send: <T>(reply: FastifyReply, result: { ok: true; value: T } | { ok: false; error: AtlasError }) => FastifyReply,
): void {
  // The YouTube key kept on this computer, read once now and again whenever it changes.
  loadYoutubeKey(app);
  server.get('/api/documents/weeks', async () => courseWeeks(app));

  server.get('/api/documents', async (request) => {
    const query = z.object({ courseId: z.string().regex(idPattern).optional() }).safeParse(request.query);
    return listDocuments(app, query.success ? query.data.courseId : undefined);
  });

  server.post('/api/documents', async (request, reply) => {
    if (!request.isMultipart()) {
      return reply
        .code(400)
        .send({ error: 'validation_failed', message: 'upload the file as multipart/form-data' });
    }

    const file = await request.file({ limits: { fileSize: MAX_UPLOAD_BYTES, files: 1 } });
    if (!file) {
      return reply.code(400).send({ error: 'validation_failed', message: 'no file was uploaded' });
    }

    let data: Buffer;
    try {
      data = await file.toBuffer();
    } catch {
      // Thrown by the parser when the stream passes the limit, so the file was never fully
      // buffered in memory.
      return reply.code(413).send({
        error: 'validation_failed',
        message: `file is larger than the ${MAX_UPLOAD_BYTES / 1024 / 1024} MB limit`,
      });
    }

    // Field values arrive as strings from a form; treat them as untrusted like any other input.
    const fields = file.fields as Record<string, { value?: unknown } | undefined>;
    const rawCourseId = fields.courseId?.value;
    const courseId = typeof rawCourseId === 'string' && idPattern.test(rawCourseId) ? rawCourseId : null;
    const rawExtract = fields.extract?.value;
    const extract = rawExtract !== 'false';

    // The filename comes from the client and is only ever stored and displayed — never used
    // to build a path, and never trusted for format detection.
    const filename = sanitiseFilename(file.filename);

    return send(
      reply,
      await importDocument(app, {
        data: new Uint8Array(data),
        filename,
        courseId,
        extract,
      }),
    );
  });

  /** What a document is to its course: the book, the lecturer's notes, a past paper, the student's notes. */
  server.post('/api/documents/:id/role', async (request, reply) => {
    const params = z.object({ id: z.string().regex(idPattern) }).safeParse(request.params);
    if (!params.success) return reply.code(400).send({ error: 'validation_failed', message: 'invalid id' });
    return send(reply, setDocumentRole(app, params.data.id, request.body));
  });

  /** Notes written by hand: every page is read from its picture. */
  server.post('/api/documents/:id/handwritten', async (request, reply) => {
    const params = z.object({ id: z.string().regex(idPattern) }).safeParse(request.params);
    if (!params.success) return reply.code(400).send({ error: 'validation_failed', message: 'invalid id' });
    return send(reply, setHandwritten(app, params.data.id, request.body));
  });

  // --- OCR -----------------------------------------------------------------
  //
  // Driven one page at a time from the client rather than as a single long request. A local
  // vision model can take a minute a page, and a forty-page book read in one call would be a
  // request no browser keeps open — with every page lost when it dropped. Page by page, each
  // committed as it lands, the work survives a closed laptop.

  server.get('/api/documents/:id/ocr', async (request, reply) => {
    const params = z.object({ id: z.string().regex(idPattern) }).safeParse(request.params);
    if (!params.success) {
      return reply.code(400).send({ error: 'validation_failed', message: 'invalid id' });
    }
    return send(reply, ocrStatus(app, params.data.id));
  });

  server.post('/api/documents/:id/ocr', async (request, reply) => {
    const params = z.object({ id: z.string().regex(idPattern) }).safeParse(request.params);
    if (!params.success) {
      return reply.code(400).send({ error: 'validation_failed', message: 'invalid id' });
    }
    const body = z
      .object({ limit: z.number().int().min(1).max(10).optional() })
      .safeParse(request.body ?? {});
    if (!body.success) {
      return reply.code(400).send({ error: 'validation_failed', message: 'limit must be 1-10' });
    }
    return send(
      reply,
      await runOcr(app, {
        documentId: params.data.id,
        ...(body.data.limit !== undefined ? { limit: body.data.limit } : {}),
      }),
    );
  });

  server.post('/api/documents/:id/confirm', async (request, reply) => {
    const params = z.object({ id: z.string().regex(idPattern) }).safeParse(request.params);
    if (!params.success) {
      return reply.code(400).send({ error: 'validation_failed', message: 'invalid id' });
    }
    return send(reply, await confirmDocument(app, params.data.id));
  });

  /**
   * The font and CMap data pdf.js needs to draw a page properly.
   *
   * Without these, a PDF whose fonts are not embedded — which is a great many textbooks, and
   * nearly every set of lecture slides exported from Word — renders with the wrong glyphs or
   * none at all, and maths renders as boxes. The files ship inside the installed `pdfjs-dist`,
   * so they are served off disk rather than fetched from the CDN pdf.js would otherwise reach
   * for: this application does not talk to the internet to draw a page of the student's own book.
   *
   * One flat filename from one of two known directories, and nothing else. The regex is the whole
   * guard: no slashes, no dots in sequence, no traversal. A path assembled from a request is the
   * classic way to serve `../../../.ssh/id_rsa`, and the way not to is to refuse anything that is
   * not a plain name.
   */
  server.get('/api/pdf-assets/:kind/:file', async (request, reply) => {
    const params = z
      .object({
        kind: z.enum(['standard_fonts', 'cmaps']),
        file: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,80}$/),
      })
      .safeParse(request.params);
    if (!params.success) {
      return reply.code(400).send({ error: 'validation_failed', message: 'no such asset' });
    }
    if (params.data.file.includes('..') || /^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(params.data.file)) {
      return reply.code(400).send({ error: 'validation_failed', message: 'no such asset' });
    }

    const dirs = pdfjsAssetDirs();
    if (dirs === null) {
      return reply.code(404).send({ error: 'not_found', message: 'pdf.js assets are not installed' });
    }

    const base = params.data.kind === 'cmaps' ? dirs.cmaps : dirs.fonts;
    let bytes: Buffer;
    try {
      bytes = await readFile(`${base}${params.data.file}`);
    } catch {
      return reply.code(404).send({ error: 'not_found', message: 'no such asset' });
    }

    return reply
      .header('content-type', 'application/octet-stream')
      // Static, versioned with the installed package, and read on every page turn.
      .header('cache-control', 'private, max-age=86400')
      .header('x-content-type-options', 'nosniff')
      .send(bytes);
  });

  /** Take a document out of the library. What was already read out of it stays on its course. */
  server.post('/api/documents/:id/course', async (request, reply) => {
    const params = z.object({ id: z.string().regex(idPattern) }).safeParse(request.params);
    if (!params.success) return reply.code(400).send({ error: 'validation_failed', message: 'invalid id' });
    const body = z.object({ courseId: z.string().regex(idPattern).nullable() }).safeParse(request.body);
    if (!body.success) return reply.code(400).send({ error: 'validation_failed', message: 'pick a course, or none' });
    return send(reply, moveDocument(app, params.data.id, body.data.courseId));
  });

  server.delete('/api/documents/:id', async (request, reply) => {
    const params = z.object({ id: z.string().regex(idPattern) }).safeParse(request.params);
    if (!params.success) {
      return reply.code(400).send({ error: 'validation_failed', message: 'invalid id' });
    }
    return send(reply, removeDocument(app, params.data.id));
  });

  /**
   * The original file, for the reader to render.
   *
   * A GET, so the client can fetch it the same way it fetches a page image, and same-origin only
   * because the security layer refuses every cross-origin preflight. Never cached: it is the
   * student's own material.
   *
   * Rendering happens in the client rather than here. Rasterising every page on import would mean
   * hours of work on a 900-page book, a gigabyte of PNGs beside the file they came from, and a
   * page the student cannot select text out of.
   *
   * `nosniff` alongside the declared type, because these bytes came from a file somebody
   * downloaded off the internet and the browser must not go looking for a more interesting
   * interpretation of them.
   */
  server.get('/api/documents/:id/file', async (request, reply) => {
    const params = z.object({ id: z.string().regex(idPattern) }).safeParse(request.params);
    if (!params.success) {
      return reply.code(400).send({ error: 'validation_failed', message: 'invalid id' });
    }

    const file = documentFile(app, params.data.id);
    if (isErr(file)) return send(reply, file);

    // A page fetched from the web is served back on this origin. Sandboxed, it runs in an origin
    // of its own and cannot script the application that stored it, whatever it contains.
    const mime = file.value.mime;
    const shown = /^(image\/(png|jpeg)|application\/pdf)$/i.test(mime);
    if (!shown) reply.header('content-security-policy', "sandbox; default-src 'none'; img-src data:; style-src 'unsafe-inline'");
    // Anything that is not one of those, a web page or plain text (an SVG, an XML file, a type
    // nobody checked) is handed over as bytes to save, never as something to render here.
    const readable = shown || /^text\/(html|plain)$/i.test(mime);

    return reply
      .header('content-type', readable ? mime : 'application/octet-stream')
      .header('content-disposition', readable ? 'inline' : 'attachment')
      .header('cache-control', 'private, no-store')
      .header('x-content-type-options', 'nosniff')
      .send(Buffer.from(file.value.bytes));
  });

  // The image a page was read from. Served so the student can hold the transcription against
  // the original — the whole review flow is meaningless without it.
  server.get('/api/documents/:id/pages/:pageNo/image', async (request, reply) => {
    const params = z
      .object({ id: z.string().regex(idPattern), pageNo: z.coerce.number().int().min(1).max(10_000) })
      .safeParse(request.params);
    if (!params.success) {
      return reply.code(400).send({ error: 'validation_failed', message: 'invalid page' });
    }

    const image = pageImage(app, params.data.id, params.data.pageNo);
    if (isErr(image)) return send(reply, image);

    return reply
      .header('content-type', 'image/png')
      // Never rendered as a document in its own right, and never cached beyond this session:
      // it is a page of the student's own material.
      .header('content-disposition', 'inline')
      .header('cache-control', 'private, no-store')
      .send(Buffer.from(image.value));
  });

  // What the machine can currently do. The interface needs this to say "no vision model
  // installed" instead of showing a Read button that fails a minute later.
  server.get('/api/ai', async () => aiStatus(app));

  server.post('/api/ai/refresh', async (_request, reply) => send(reply, await discoverModels(app)));

  // --- the AI the student connects (keys go to the sealed secrets file, never back out) --------
  const endpointBody = z.object({
    kind: z.enum(['openai_compatible', 'openrouter']),
    label: z.string().max(80).optional(),
    baseUrl: z.string().max(300).optional(),
    apiKey: z.string().max(4096).optional(),
    models: z.array(z.string().max(200)).max(20).optional(),
  });
  server.get('/api/ai/choice', async () => aiChoice(app));
  /** The YouTube key: whether there is one (never the key), set it, remove it. Desk only. */
  server.get('/api/youtube-key', async () => youtubeKeyState(app));
  server.post('/api/youtube-key', async (request, reply) => send(reply, setYoutubeKey(app, (request.body as { key?: unknown } | null)?.key ?? '')));
  server.delete('/api/youtube-key', async (_request, reply) => send(reply, setYoutubeKey(app, null)));
  server.post('/api/ai/endpoints/test', async (request, reply) => {
    const parsed = endpointBody.safeParse(request.body ?? {});
    if (!parsed.success) return reply.code(400).send({ error: 'validation_failed', message: 'not an endpoint' });
    return send(reply, await testEndpoint(parsed.data));
  });
  server.post('/api/ai/endpoints', async (request, reply) => {
    const parsed = endpointBody.safeParse(request.body ?? {});
    if (!parsed.success) return reply.code(400).send({ error: 'validation_failed', message: 'not an endpoint' });
    const added = await addEndpoint(app, parsed.data);
    // A new OpenRouter key follows the spending limit already set (paid models only above zero).
    if (added.ok) applySpendLimit(app);
    return send(reply, added);
  });

  /** The month's spending limit for cloud models, in lira (0: free models only). */
  server.get('/api/ai/spend-limit', async () => spendLimit(app));
  server.post('/api/ai/spend-limit', async (request, reply) => send(reply, setSpendLimit(app, request.body ?? {})));
  server.delete('/api/ai/endpoints/:id', async (request, reply) => {
    const id = String((request.params as { id?: string }).id ?? '');
    if (!/^(endpoint:[0-9a-f]{8}|openrouter)$/.test(id)) return reply.code(400).send({ error: 'validation_failed', message: 'not an endpoint id' });
    return send(reply, await removeEndpoint(app, id));
  });
  server.post('/api/ai/decline', async (request, reply) => {
    const parsed = z.object({ declined: z.boolean() }).safeParse(request.body ?? {});
    if (!parsed.success) return reply.code(400).send({ error: 'validation_failed', message: 'declined is true or false' });
    return setAiDeclined(app, parsed.data.declined);
  });

  server.get('/api/conflicts', async () => listConflicts(app));

  server.post('/api/conflicts/:id/resolve', async (request, reply) => {
    const params = z.object({ id: z.string().regex(idPattern) }).safeParse(request.params);
    if (!params.success) {
      return reply.code(400).send({ error: 'validation_failed', message: 'invalid id' });
    }
    const body = z.object({ factId: z.string().regex(idPattern) }).safeParse(request.body);
    if (!body.success) {
      return reply.code(400).send({ error: 'validation_failed', message: 'factId is required' });
    }
    const resolved = resolveConflict(app, params.data.id, body.data.factId);
    return isErr(resolved) ? send(reply, resolved) : reply.send({ ok: true });
  });
}

/**
 * Keep a readable name, drop anything path-like.
 *
 * The name is only ever stored and shown, but a value that looks like a path invites a future
 * change to join it onto a directory — so it is neutralised at the boundary rather than
 * depended on to stay unused.
 */
export function sanitiseFilename(raw: string | undefined): string {
  const base = (raw ?? 'upload').split(/[/\\]/).pop() ?? 'upload';
  // Stripping control characters is the point: they are part of what makes a filename
  // dangerous. Written as escapes rather than literal bytes so the file stays readable to every
  // text tool that touches it — a lesson from the time the literal version made this source
  // read as binary.
  // eslint-disable-next-line no-control-regex
  const cleaned = base.replace(/[\x00-\x1f<>:"|?*]/g, '').trim();
  return cleaned.length > 0 ? cleaned.slice(0, 180) : 'upload';
}

export { MAX_UPLOAD_BYTES };
