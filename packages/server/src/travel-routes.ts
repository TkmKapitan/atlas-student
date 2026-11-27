/**
 * Travel, timetable and alarm routes (§13, §14).
 *
 * One thing here is deliberately not offered: an endpoint that accepts a travel time from the
 * client. Every figure the system holds must carry the provenance it was computed with, and a
 * number posted in from anywhere would arrive without one — which is precisely the state §13
 * forbids. When a routing provider is added, it will be called from the service and its
 * freshness recorded there.
 */

import type { FastifyInstance, FastifyReply } from 'fastify';
import { z } from 'zod';
import { isErr, calendarDateSchema, type AtlasError } from '@atlas/contracts';
import {
  AtlasApp,
  homeInput,
  locationInput,
  meetingInput,
  setHome,
  getHome,
  addLocation,
  listLocations,
  deleteLocation,
  addClassMeeting,
  listClassMeetings,
  deleteClassMeeting,
  dayView,
  dayCapacity,
  calendarRange,
  createEvent,
  updateEvent,
  deleteEvent,
  syncAlarms,
  weekAhead,
  readFeedStatus,
  syncTransitFeed,
} from '@atlas/services';

type Res<T> = { ok: true; value: T } | { ok: false; error: AtlasError };
type Send = <T>(reply: FastifyReply, result: Res<T>) => FastifyReply;

const UUID = /^[0-9a-fA-F-]{36}$/;
const idParam = z.object({ id: z.string().regex(UUID, 'invalid id') });
const dateQuery = z.object({ date: calendarDateSchema.optional() });

export function registerTravelRoutes(server: FastifyInstance, app: AtlasApp, send: Send): void {
  const invalid = (reply: FastifyReply, message: string): FastifyReply =>
    reply.code(400).send({ error: 'validation_failed', message });

  // --- home ------------------------------------------------------------------

  server.get('/api/travel/home', async () => ({ home: getHome(app) }));

  server.put('/api/travel/home', async (request, reply) => {
    const parsed = homeInput.safeParse(request.body);
    if (!parsed.success) return invalid(reply, 'invalid home address');
    return send(reply, setHome(app, parsed.data));
  });

  // --- places ----------------------------------------------------------------

  server.get('/api/locations', async () => listLocations(app));

  server.post('/api/locations', async (request, reply) => {
    const parsed = z
      .object({ institutionId: z.string().regex(UUID).nullable().default(null) })
      .and(locationInput)
      .safeParse(request.body);
    if (!parsed.success) return invalid(reply, 'invalid location');

    const { institutionId, ...location } = parsed.data;
    const created = addLocation(app, institutionId, location);
    return isErr(created) ? send(reply, created) : reply.send({ id: created.value });
  });

  server.delete('/api/locations/:id', async (request, reply) => {
    const params = idParam.safeParse(request.params);
    if (!params.success) return invalid(reply, 'invalid id');
    const deleted = deleteLocation(app, params.data.id);
    return isErr(deleted) ? send(reply, deleted) : reply.send({ ok: true });
  });

  // --- the timetable ---------------------------------------------------------

  /** What the last check found, and whether it has been imported yet. */
  server.get('/api/travel/timetable/feed', async () => readFeedStatus(app));

  /**
   * Download and import the feed the last check found.
   *
   * Checking for a newer feed is cheap and runs on a timer; this is neither, and §16 makes
   * replacing two million departure rows the student's decision rather than an automatic one.
   * This is the route the "newer timetable" notice's "Open import" sends the student to act on.
   */
  server.post('/api/travel/timetable/sync', async (_request, reply) => send(reply, await syncTransitFeed(app)));

  server.get('/api/meetings', async (request) => {
    const query = z.object({ courseId: z.string().regex(UUID).optional() }).safeParse(request.query);
    return listClassMeetings(app, query.success ? query.data.courseId : undefined);
  });

  server.post('/api/courses/:id/meetings', async (request, reply) => {
    const params = idParam.safeParse(request.params);
    if (!params.success) return invalid(reply, 'invalid id');
    const parsed = meetingInput.safeParse(request.body);
    if (!parsed.success) return invalid(reply, 'invalid class time');

    const created = addClassMeeting(app, params.data.id, parsed.data);
    return isErr(created) ? send(reply, created) : reply.send({ id: created.value });
  });

  server.delete('/api/meetings/:id', async (request, reply) => {
    const params = idParam.safeParse(request.params);
    if (!params.success) return invalid(reply, 'invalid id');
    const deleted = deleteClassMeeting(app, params.data.id);
    return isErr(deleted) ? send(reply, deleted) : reply.send({ ok: true });
  });

  // --- the calendar ----------------------------------------------------------

  /** Several days, each exactly as Day shows it, plus the events that touch them. */
  server.get('/api/calendar', async (request, reply) => send(reply, calendarRange(app, request.query)));

  /** Something the student has to be at, or a day off. Either one changes the plan. */
  server.post('/api/calendar/events', async (request, reply) => send(reply, createEvent(app, request.body)));

  server.patch('/api/calendar/events/:id', async (request, reply) => {
    const params = idParam.safeParse(request.params);
    if (!params.success) return invalid(reply, 'invalid id');
    return send(reply, updateEvent(app, params.data.id, request.body));
  });

  server.delete('/api/calendar/events/:id', async (request, reply) => {
    const params = idParam.safeParse(request.params);
    if (!params.success) return invalid(reply, 'invalid id');
    return send(reply, deleteEvent(app, params.data.id));
  });

  // --- the day ---------------------------------------------------------------

  server.get('/api/day', async (request, reply) => {
    const query = dateQuery.safeParse(request.query);
    if (!query.success) return invalid(reply, 'invalid date');
    return reply.send(dayView(app, query.data.date));
  });

  server.get('/api/day/capacity', async (request, reply) => {
    const query = dateQuery.safeParse(request.query);
    if (!query.success) return invalid(reply, 'invalid date');
    return reply.send(dayCapacity(app, query.data.date));
  });

  server.get('/api/week', async (request, reply) => {
    const query = z.object({ from: calendarDateSchema.optional() }).safeParse(request.query);
    if (!query.success) return invalid(reply, 'invalid date');
    return reply.send(weekAhead(app, query.data.from));
  });

  // A write, because it persists the alarm and the journey it was reasoned from — so it is a
  // POST even though the client thinks of it as "show me my alarm".
  server.post('/api/day/alarms', async (request, reply) => {
    const parsed = dateQuery.safeParse(request.body ?? {});
    if (!parsed.success) return invalid(reply, 'invalid date');
    return send(reply, syncAlarms(app, parsed.data.date));
  });
}
