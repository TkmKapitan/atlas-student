/**
 * Notification routes.
 *
 * A desktop surface for reading and settling what the system has said, plus the standing rules
 * that decide what it says next. The phone does not use these: it receives its notices inside the
 * day's bundle and reports back through `/api/mobile`, because at the moment the phone is being
 * read it is usually not on the same network as this machine.
 *
 * There is deliberately no route that *raises* a notification. Every notice in this system is
 * raised by a condition the machine itself observed — a review falling due, a job that has given
 * up, an achievement earned — and an endpoint that lets a client post arbitrary text into the
 * student's inbox would be a way to put words in the system's mouth, over a port that a phone,
 * an extension, or anything else on the machine can reach.
 */

import type { FastifyInstance, FastifyReply } from 'fastify';
import { z } from 'zod';
import type { AtlasError } from '@atlas/contracts';
import {
  AtlasApp,
  inbox,
  markAllRead,
  markNoticesRead,
  listReminders,
  saveReminder,
  deleteReminder,
  quietHours,
  setQuietHours,
  sweepNotices,
  standardReminders,
  setStandardReminders,
} from '@atlas/services';

type Res<T> = { ok: true; value: T } | { ok: false; error: AtlasError };
type Send = <T>(reply: FastifyReply, result: Res<T>) => FastifyReply;

const idPattern = /^[0-9a-fA-F-]{36}$/;

export function registerNotificationRoutes(
  server: FastifyInstance,
  app: AtlasApp,
  send: Send,
): void {
  const invalid = (reply: FastifyReply, message: string): FastifyReply =>
    reply.code(400).send({ error: 'validation_failed', message });

  server.get('/api/notifications', async (request, reply) => {
    const query = z
      .object({
        unreadOnly: z.enum(['true', 'false']).optional(),
        limit: z.coerce.number().int().min(1).max(200).optional(),
      })
      .safeParse(request.query);
    if (!query.success) return invalid(reply, 'invalid filter');

    return reply.send(
      inbox(app, {
        ...(query.data.unreadOnly === 'true' ? { unreadOnly: true } : {}),
        ...(query.data.limit === undefined ? {} : { limit: query.data.limit }),
      }),
    );
  });

  server.post('/api/notifications/read', async (request, reply) => {
    const body = z
      .object({ ids: z.array(z.string().regex(idPattern)).max(200).optional(), all: z.boolean().optional() })
      .safeParse(request.body);
    if (!body.success) return invalid(reply, 'expected a list of ids');

    const changed = body.data.all === true ? markAllRead(app) : markNoticesRead(app, body.data.ids ?? []);
    return reply.send({ changed });
  });

  /**
   * Run the sweep now.
   *
   * The timer does this every quarter of an hour; the button exists because a student who has
   * just set a reminder for a class in forty minutes should not have to wonder whether it took.
   */
  server.post('/api/notifications/sweep', async (_request, reply) => reply.send(sweepNotices(app)));

  server.get('/api/reminders', async (_request, reply) =>
    reply.send({ reminders: listReminders(app), quiet: quietHours(app) }),
  );

  server.post('/api/reminders', async (request, reply) => send(reply, saveReminder(app, request.body)));

  server.delete('/api/reminders/:id', async (request, reply) => {
    const params = z.object({ id: z.string().regex(idPattern) }).safeParse(request.params);
    if (!params.success) return invalid(reply, 'invalid id');
    return send(reply, deleteReminder(app, params.data.id));
  });

  for (const base of ['/api/reminders/standard', '/api/mobile/reminders/standard']) {
    server.get(base, async () => standardReminders(app));
    server.post(base, async (request, reply) => send(reply, setStandardReminders(app, request.body)));
  }

  server.put('/api/reminders/quiet', async (request, reply) =>
    send(reply, setQuietHours(app, request.body)),
  );
}
