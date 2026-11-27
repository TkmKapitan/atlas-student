/**
 * The scheduler's own screen.
 *
 * Exists because software that acts on its own behalf in the background and does not say so is
 * the kind people stop trusting. Every job, when it last ran, whether it worked, and when it
 * runs next — plus the two things a student may legitimately want to do about it: run one now,
 * and restart one that has given up.
 */

import type { FastifyInstance, FastifyReply } from 'fastify';
import { z } from 'zod';
import type { AtlasError } from '@atlas/contracts';
import { AtlasApp, taskRegister, reviveTask, runTaskNow, readFeedStatus } from '@atlas/services';

type Res<T> = { ok: true; value: T } | { ok: false; error: AtlasError };
type Send = <T>(reply: FastifyReply, result: Res<T>) => FastifyReply;

const taskKey = z.object({ key: z.string().min(1).max(80).regex(/^[a-z0-9.]+$/) });

export function registerSchedulerRoutes(server: FastifyInstance, app: AtlasApp, send: Send): void {
  server.get('/api/tasks', async () => ({
    tasks: taskRegister(app),
    feed: readFeedStatus(app),
  }));

  server.post('/api/tasks/:key/run', async (request, reply) => {
    const params = taskKey.safeParse(request.params);
    if (!params.success) return reply.code(400).send({ error: 'validation_failed', message: 'invalid task key' });
    return send(reply, runTaskNow(app, params.data.key));
  });

  server.post('/api/tasks/:key/revive', async (request, reply) => {
    const params = taskKey.safeParse(request.params);
    if (!params.success) return reply.code(400).send({ error: 'validation_failed', message: 'invalid task key' });
    return send(reply, reviveTask(app, params.data.key));
  });
}
