/**
 * The phone's routes, and the pairing that opens them.
 *
 * Three groups, with different rules, and the difference is the point:
 *
 *   `/api/pair`            — no credential, because this is where a credential comes from. The
 *                            pairing code is the credential, it is single use, and it expires.
 *   `/api/mobile/*`        — a paired phone's sealed ticket, on every request including reads,
 *                            and every answer sealed back (see link-seal.ts). The bundle is the
 *                            student's day and their notes; nothing else on the Wi-Fi may fetch
 *                            it, or read it on the way.
 *   `/api/devices*`        — the desktop's own: offer a code, list what is paired, revoke one.
 *                            Session token, like the rest of the application.
 *
 * The phone reads its bundle, the notes it mirrors, the library's PDFs and search, and posts what
 * it recorded. There is deliberately no way for it to export anything, reach the backup, or touch
 * the provider settings and keys. A lost phone still carries the student's material until it is
 * revoked on the desk — which is why revoking takes effect on the next request.
 */

import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { AtlasError } from '@atlas/contracts';
import {
  AtlasApp,
  offerPairing,
  cancelPairing,
  completePairing,
  pairingRequest,
  listDevices,
  revokeDevice,
  deskProofs,
  phoneBundle,
  phoneReports,
  receiveReports,
  markNoticesRead,
  reportsFromPhone,
  phoneCalendar,
  phoneCourses,
  createEvent,
  deleteEvent,
  listFinds,
  saveFind,
  hideFind,
  refreshFinds,
  phoneSweepPlan,
  importFinds,
  phoneAccess,
  setPhoneAccess,
} from '@atlas/services';
import { sealedCaller } from './link-seal.ts';
import { phoneAddresses } from './lan.ts';

type Res<T> = { ok: true; value: T } | { ok: false; error: AtlasError };
type Send = <T>(reply: FastifyReply, result: Res<T>) => FastifyReply;

const idParam = z.object({ id: z.string().regex(/^[0-9a-fA-F-]{36}$/) });

export function registerMobileRoutes(server: FastifyInstance, app: AtlasApp, send: Send): void {
  const invalid = (reply: FastifyReply, message: string): FastifyReply =>
    reply.code(400).send({ error: 'validation_failed', message });

  /** The phone behind this request. The guard has already opened its ticket (and noted it alive). */
  const caller = (request: FastifyRequest) => sealedCaller(request)?.device ?? null;

  // --- pairing ---------------------------------------------------------------

  /** Redeem a code. The only unauthenticated write in the application. */
  server.post('/api/pair', async (request, reply) => {
    const body = pairingRequest.safeParse(request.body);
    if (!body.success) return invalid(reply, 'that is not a pairing code');

    const granted = completePairing(app, body.data);
    if (!granted.ok) return send(reply, granted);

    return reply.send({
      // No token: each side works it out from the exchange. The phone checks `confirm` before it
      // trusts the pairing.
      deskPub: granted.value.deskPub,
      confirm: granted.value.confirm,
      device: granted.value.device,
      serverTime: app.now,
      timeZone: app.clock.timeZone(),
    });
  });

  /**
   * "Is this ATLAS, and is it mine?" — asked of every nearby address by a phone whose desk has
   * moved. Unauthenticated by design (the phone must not send its token to a stranger to find out),
   * so it says nothing a stranger can use: that this is an ATLAS desk, and HMACs under the
   * phone's own nonce (see `deskProofs`).
   */
  server.get('/api/pair/hello', async (request, reply) => {
    const query = z.object({ nonce: z.string().regex(/^[A-Za-z0-9_-]{16,64}$/) }).safeParse(request.query);
    if (!query.success) return invalid(reply, 'a nonce is required');
    return reply.send({ atlas: 1, proofs: deskProofs(app, query.data.nonce) });
  });

  // --- what the desktop does about phones ------------------------------------

  server.post('/api/devices/pair-code', async (_request, reply) => {
    // Showing a code is the moment a phone is meant to reach this desk: the door opens with it.
    setPhoneAccess(app, true);
    const offer = offerPairing(app);
    return reply.send(offer);
  });

  /** The phone switch: whether anything from another machine is answered at all. */
  server.get('/api/devices/phone-access', async () => phoneAccess(app));
  server.post('/api/devices/phone-access', async (request, reply) => {
    const body = z.object({ allowed: z.boolean() }).safeParse(request.body);
    if (!body.success) return invalid(reply, 'allowed is true or false');
    return reply.send(setPhoneAccess(app, body.data.allowed));
  });

  server.delete('/api/devices/pair-code', async (_request, reply) => {
    cancelPairing(app);
    return reply.send({ ok: true });
  });

  // Desk-only (off this machine only the phone's own routes answer), so the addresses are safe
  // to state: they are what the student types into the phone.
  server.get('/api/devices', async () => ({
    devices: listDevices(app),
    tripsFromPhone: reportsFromPhone(app),
    ...phoneAddresses(),
  }));

  server.delete('/api/devices/:id', async (request, reply) => {
    const params = idParam.safeParse(request.params);
    if (!params.success) return invalid(reply, 'invalid id');
    return send(reply, revokeDevice(app, params.data.id));
  });

  // --- what the phone asks for ------------------------------------------------

  /** Cheap, so the phone can check whether the desk is reachable before trying to sync. */
  server.get('/api/mobile/ping', async (request, reply) => {
    const device = caller(request);
    return reply.send({ ok: true, serverTime: app.now, date: app.today, device: device?.name ?? null });
  });

  server.get('/api/mobile/bundle', async (_request, reply) => reply.send(phoneBundle(app)));

  server.post('/api/mobile/reports', async (request, reply) => {
    const body = phoneReports.safeParse(request.body);
    if (!body.success) return invalid(reply, 'that is not a batch of trips');

    const outcomes = receiveReports(app, body.data);
    if (!outcomes.ok) return send(reply, outcomes);

    // The bundle comes back with the answer, so a phone that has just reported a trip is holding
    // the plan that trip changed rather than yesterday's.
    return reply.send({ outcomes: outcomes.value, bundle: phoneBundle(app) });
  });

  /**
   * A notice the student has already dealt with on the phone.
   *
   * Without this, reading something on the way to the stop leaves it unread on the desk, and an
   * inbox that shows things already handled is one that gets cleared without being read. Marking
   * read is idempotent by nature, which is what makes it safe on the end of an offline queue that
   * will eventually send the same id twice.
   */
  server.post('/api/mobile/notifications/read', async (request, reply) => {
    const body = z
      .object({ ids: z.array(z.string().regex(/^[0-9a-fA-F-]{36}$/)).min(1).max(100) })
      .safeParse(request.body);
    if (!body.success) return invalid(reply, 'expected a list of notification ids');

    return reply.send({ changed: markNoticesRead(app, body.data.ids) });
  });

  // --- the desk's screens, for the phone -------------------------------------------
  //
  // All behind the device token (the guard checks it for every /api/mobile/ path). Writes are
  // POSTs because the phone's CORS allows GET and POST only; a delete is a POST to its own path.

  /** The week: classes, exams and the student's own events, day by day. */
  server.get('/api/mobile/calendar', async (request, reply) => send(reply, phoneCalendar(app, request.query)));

  /** An event the student adds on the phone — the same rules as the desk's calendar. */
  server.post('/api/mobile/calendar/events', async (request, reply) => send(reply, createEvent(app, request.body)));

  /** Only an event the student made can go; a class or an exam is not an event and is refused. */
  server.post('/api/mobile/calendar/events/:id/delete', async (request, reply) => {
    const params = idParam.safeParse(request.params);
    if (!params.success) return invalid(reply, 'invalid id');
    return send(reply, deleteEvent(app, params.data.id));
  });

  /** Every course, and where the student stands in it. */
  server.get('/api/mobile/courses', async () => phoneCourses(app));

  /** Discover's feeds, as on the desk. */
  server.get('/api/mobile/finds', async (request, reply) => {
    const query = z.object({ kind: z.enum(['reading', 'video', 'course', 'event']) }).safeParse(request.query);
    if (!query.success) return invalid(reply, 'expected a kind of find');
    return send(reply, listFinds(app, { kind: query.data.kind, includeHidden: false }));
  });

  server.post('/api/mobile/finds/save', async (request, reply) => send(reply, saveFind(app, request.body)));
  server.post('/api/mobile/finds/hide', async (request, reply) => send(reply, hideFind(app, request.body)));
  server.post('/api/mobile/finds/refresh', async (_request, reply) => send(reply, await refreshFinds(app)));

  /**
   * What the phone needs to look on its own away from home: each course's terms, and what the
   * desk already has (so the phone shows only what is new, and never what was hidden).
   */
  server.get('/api/mobile/finds/plan', async () => phoneSweepPlan(app));

  /** What the phone found away from home, and the Keep / Not this decided there. Rechecked here. */
  server.post('/api/mobile/finds/import', async (request, reply) => send(reply, importFinds(app, request.body)));
}
