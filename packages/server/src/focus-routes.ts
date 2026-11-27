/**
 * Focus-session routes (§35, §45).
 *
 * Notice what is missing: there is no endpoint that sets a duration, and none that reports
 * progress against one. A session ends when the work does. Adding a countdown here would make
 * the clock the goal, which is the behaviour §35 exists to prevent — and an API that offered it
 * would get one built on top of it within a week.
 */

import type { FastifyInstance, FastifyReply } from 'fastify';
import { z } from 'zod';
import { type AtlasError } from '@atlas/contracts';
import {
  AtlasApp,
  startFocusInput,
  overrideInput,
  startFocus,
  focusStatus,
  recordOverride,
  endFocus,
  paceCalibration,
} from '@atlas/services';

type Res<T> = { ok: true; value: T } | { ok: false; error: AtlasError };
type Send = <T>(reply: FastifyReply, result: Res<T>) => FastifyReply;

export function registerFocusRoutes(server: FastifyInstance, app: AtlasApp, send: Send): void {
  const invalid = (reply: FastifyReply, message: string): FastifyReply =>
    reply.code(400).send({ error: 'validation_failed', message });

  server.get('/api/focus', async () => ({ session: focusStatus(app), pace: paceCalibration(app) }));

  server.post('/api/focus', async (request, reply) => {
    const parsed = startFocusInput.safeParse(request.body);
    if (!parsed.success) return invalid(reply, 'pick at least one task to focus on');
    return send(reply, startFocus(app, parsed.data));
  });

  server.post('/api/focus/override', async (request, reply) => {
    const parsed = overrideInput.safeParse(request.body ?? {});
    if (!parsed.success) return invalid(reply, 'invalid override');
    return send(reply, recordOverride(app, parsed.data));
  });

  server.post('/api/focus/end', async (request, reply) => {
    const parsed = z
      .object({ reason: z.string().max(400).nullable().default(null) })
      .safeParse(request.body ?? {});
    if (!parsed.success) return invalid(reply, 'invalid reason');
    return send(reply, endFocus(app, parsed.data.reason));
  });
}
