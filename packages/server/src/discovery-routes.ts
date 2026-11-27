/**
 * Discovery routes.
 *
 * Three reads and one write, and the shape is the point: the reads fetch and show, the write is
 * the student saying "these are mine". There is no endpoint that turns a page into courses in one
 * step, because that step is the approval and the approval is the student's (§16).
 *
 * All four are session-token routes. The phone has no business starting outbound requests from
 * this machine, and a device token deliberately does not open them.
 */

import type { FastifyInstance, FastifyReply } from 'fastify';
import { z } from 'zod';
import type { AtlasError } from '@atlas/contracts';
import {
  AtlasApp,
  adoptCourses,
  discoverCourses,
  listProgrammes,
  refreshCatalogue,
  listSources,
  listFinds,
  refreshFinds,
  saveFind,
  hideFind,
  searchCatalogue,
  addFromCatalogue,
} from '@atlas/services';

type Res<T> = { ok: true; value: T } | { ok: false; error: AtlasError };
type Send = <T>(reply: FastifyReply, result: Res<T>) => FastifyReply;

export function registerDiscoveryRoutes(server: FastifyInstance, app: AtlasApp, send: Send): void {
  const invalid = (reply: FastifyReply, message: string): FastifyReply =>
    reply.code(400).send({ error: 'validation_failed', message });

  /**
   * Every degree programme the catalogue publishes. Cached after the first call.
   *
   * No year and no level any more: the live information package publishes one current version of
   * each programme, across every faculty and level at once, so there is nothing to choose between.
   */
  server.get('/api/discovery/programmes', async (_request, reply) =>
    send(reply, await listProgrammes(app)),
  );

  /** "Refresh from Bologna": everything the catalogue publishes, read again now. */
  server.post('/api/discovery/refresh', async (_request, reply) => send(reply, await refreshCatalogue(app)));

  /**
   * What one programme offers.
   *
   * A POST rather than a GET even though it reads: it makes an outbound request and writes a
   * `source` row, and neither belongs behind a verb the browser is free to retry or prefetch.
   */
  server.post('/api/discovery/courses', async (request, reply) =>
    send(reply, await discoverCourses(app, request.body)),
  );

  /** The student's answer: these are the ones I am taking. */
  server.post('/api/discovery/adopt', async (request, reply) =>
    send(reply, await adoptCourses(app, request.body)),
  );

  /**
   * The feed of one kind of thing the hourly sweep has found.
   *
   * A GET, unlike `/courses` above, because it reads the database and nothing else — the fetching
   * happened in the background long before the student opened the screen.
   */
  server.get('/api/discovery/finds', async (request, reply) => {
    const query = z
      .object({
        kind: z.enum(['reading', 'video', 'course', 'event']),
        courseId: z.string().max(64).optional(),
        includeHidden: z.enum(['true', 'false']).optional(),
      })
      .safeParse(request.query);
    if (!query.success) return invalid(reply, 'expected a kind of find');

    return send(
      reply,
      listFinds(app, { ...query.data, includeHidden: query.data.includeHidden === 'true' }),
    );
  });

  /** Sweep now rather than waiting for the hour. */
  server.post('/api/discovery/finds/refresh', async (_request, reply) =>
    send(reply, await refreshFinds(app)),
  );

  /** The §16 gate: this one is mine, put it on the course. */
  server.post('/api/discovery/finds/save', async (request, reply) =>
    send(reply, saveFind(app, request.body)),
  );

  /** And its opposite, which is kept rather than forgotten so the sweep stops proposing it. */
  server.post('/api/discovery/finds/hide', async (request, reply) =>
    send(reply, hideFind(app, request.body)),
  );

  /**
   * A course by its code or its name, out of every course the university publishes.
   *
   * A GET because it only reads — the first call downloads the index and holds it in memory, which
   * is a cache, not a record of anything.
   */
  server.get('/api/discovery/catalogue', async (request, reply) => {
    const query = z.object({ query: z.string().min(1).max(120) }).safeParse(request.query);
    if (!query.success) return invalid(reply, 'type a course code or name');
    return send(reply, await searchCatalogue(app, query.data));
  });

  /** One course, straight from the catalogue, with everything it publishes. */
  server.post('/api/discovery/catalogue/add', async (request, reply) =>
    send(reply, await addFromCatalogue(app, request.body)),
  );

  /** Everything ATLAS has read, and what it was told to do about each one. */
  server.get('/api/sources', async () => ({ sources: listSources(app) }));
}
