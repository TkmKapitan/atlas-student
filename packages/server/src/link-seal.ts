/**
 * The sealed link, wired into the server.
 *
 * The cryptography is in `@atlas/services` (`seal.ts`); this is where it meets a request. Three
 * places, in the order a request passes them:
 *
 *   1. the guard opens the ticket (`openSeal`) — before routing, before the body is read;
 *   2. a sealed body is opened by its own content-type parser, with the ticket's key and nonce —
 *      and a request whose ticket opened may carry no other body: the ticket says whether there is
 *      one and of what kind, and a plain body in its place (somebody on the Wi-Fi keeping a real
 *      ticket and swapping what it carries) is refused before any route sees it;
 *   3. the answer — whatever it is, an error included — is sealed on its way out (`onSend`).
 *
 * A request whose ticket did not open never reaches step 2 or 3: the guard has already refused it,
 * and that refusal is the only thing this server ever says in the clear to a phone.
 */

import type { FastifyInstance, FastifyRequest } from 'fastify';
import {
  openTicket,
  openBody,
  sealReply,
  touchDevice,
  persistentReplayGuard,
  type ReplayGuard,
  SEAL_HEADER,
  SEALED_TYPE,
  type AtlasApp,
  type Opened,
} from '@atlas/services';

const opened = new WeakMap<FastifyRequest, Opened>();
/** One guard per running app, remembering through the database what it has already taken. */
const guards = new WeakMap<AtlasApp, ReplayGuard>();
const replayFor = (app: AtlasApp): ReplayGuard => {
  let guard = guards.get(app);
  if (!guard) {
    guard = persistentReplayGuard(app);
    guards.set(app, guard);
  }
  return guard;
};

/** A photo (15 MB, the phone's limit) and the seal around it. */
const SEALED_BODY_LIMIT = 16 * 1024 * 1024;

/** Open the request's ticket. True when it opened; the request is then the phone's. */
export function openSeal(app: AtlasApp, request: FastifyRequest): boolean {
  const ticket = openTicket(app, request.headers[SEAL_HEADER], request.method, request.url, Date.now(), replayFor(app));
  if (ticket === null) return false;
  opened.set(request, ticket);
  touchDevice(app, ticket.device.id);
  return true;
}

/** The phone behind a request whose ticket opened. */
export function sealedCaller(request: FastifyRequest): Opened | undefined {
  return opened.get(request);
}

/** Whether a request carries a body at all, by its headers (before anything is read). */
function hasBody(request: FastifyRequest): boolean {
  const length = request.headers['content-length'];
  return request.headers['transfer-encoding'] !== undefined || (length !== undefined && length !== '0');
}

export function registerSeal(server: FastifyInstance): void {
  /*
   * The body must be what the ticket says: sealed when the ticket names a body, absent when it
   * names none. Checked as soon as the ticket is open (the guard runs in onRequest), so a plain
   * JSON or image body never reaches its parser, let alone a route.
   */
  server.addHook('preParsing', async (request, reply) => {
    const ticket = opened.get(request);
    if (!ticket) return;
    const type = String(request.headers['content-type'] ?? '').split(';')[0]!.trim().toLowerCase();
    const body = hasBody(request);
    const fits = ticket.kind === 'none' ? !body : body && type === SEALED_TYPE;
    if (!fits) {
      return reply.code(400).send({ error: 'validation_failed', message: 'that body is not the one the ticket was made for' });
    }
  });

  server.addContentTypeParser(SEALED_TYPE, { parseAs: 'buffer', bodyLimit: SEALED_BODY_LIMIT }, (request, body, done) => {
    const ticket = opened.get(request);
    const plain = ticket && Buffer.isBuffer(body) ? openBody(ticket, body) : null;
    if (!ticket || plain === null) {
      done(Object.assign(new Error('that body could not be opened'), { statusCode: 400 }), undefined);
      return;
    }
    if (ticket.kind === 'bytes') {
      done(null, plain);
      return;
    }
    try {
      done(null, plain.length === 0 ? {} : JSON.parse(plain.toString('utf8')));
    } catch {
      done(Object.assign(new Error('that body is not JSON'), { statusCode: 400 }), undefined);
    }
  });

  server.addHook('onSend', async (request, reply, payload) => {
    const ticket = opened.get(request);
    if (!ticket) return payload;

    let bytes: Buffer;
    if (payload === null || payload === undefined) bytes = Buffer.alloc(0);
    else if (typeof payload === 'string') bytes = Buffer.from(payload, 'utf8');
    else if (Buffer.isBuffer(payload)) bytes = payload;
    else {
      // A stream cannot be sealed after the fact, and must not leave unsealed. No phone route
      // streams; one that started to would fail here, loudly, rather than leak.
      reply.code(500);
      bytes = Buffer.from(JSON.stringify({ error: 'internal', message: 'that answer could not be sealed' }), 'utf8');
    }

    reply.header('content-type', SEALED_TYPE);
    reply.removeHeader('content-length');
    return sealReply(ticket, reply.statusCode, bytes);
  });
}
