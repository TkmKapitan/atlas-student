/**
 * The desk's own screens, for the phone — a short, fixed list of them.
 *
 * Rather than write each desk feature twice, the phone reaches a named few of the desk's routes
 * through its own sealed door: `/api/mobile/desk/<route>` is opened like every other phone request
 * (a ticket under the paired phone's key, the answer sealed back), and then handed to the desk's
 * route inside the server, with the desk's own checks — the same validation, the same Result, the
 * same refusal messages. Nothing reaches a route that is not in the list below, and nothing can be
 * reached by a crafted path: each entry is matched whole, its parameters against a pattern.
 *
 * What is on the list is what a student does with a phone: read the inbox, see progress and what
 * to prepare, enter an exam date, look at a predicted paper, write a note, ask the tutor about a
 * topic and be checked on it. Deleting things, settings, imports, backups and model keys are not.
 */

import type { FastifyInstance, FastifyRequest } from 'fastify';
import { sessionToken, SESSION_TOKEN_HEADER } from './security.ts';

type Method = 'GET' | 'POST' | 'PATCH';

/** [the phone's method, the path after /api/mobile/desk, the desk's method]. `:id` is a UUID, `:n` a small number. */
const ROUTES: readonly (readonly [Method, string, Method])[] = [
  ['GET', '/notifications', 'GET'],
  ['POST', '/notifications/read', 'POST'],
  ['GET', '/achievements', 'GET'],
  ['GET', '/dashboard', 'GET'],
  ['GET', '/prepare', 'GET'],
  ['GET', '/assessments', 'GET'],
  ['POST', '/assessments/:id/date', 'PATCH'],
  ['GET', '/assessments/:id/readiness', 'GET'],
  ['GET', '/predictions', 'GET'],
  ['GET', '/predictions/:id', 'GET'],
  ['GET', '/notes', 'GET'],
  ['POST', '/notes', 'POST'],
  ['GET', '/notes/:id', 'GET'],
  ['POST', '/notes/:id', 'PATCH'],
  ['GET', '/courses', 'GET'],
  ['GET', '/study/open/:id', 'GET'],
  ['POST', '/study/start', 'POST'],
  ['GET', '/study/:id', 'GET'],
  ['GET', '/study/:id/readings', 'GET'],
  ['POST', '/study/:id/page', 'POST'],
  ['POST', '/study/:id/tutor', 'POST'],
  ['POST', '/study/:id/check', 'POST'],
  ['POST', '/study/:id/answer', 'POST'],
  ['POST', '/study/:id/submit', 'POST'],
  ['GET', '/web-graph', 'GET'],
];

const UUID = '[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}';

const MATCHERS = ROUTES.map(([method, pattern, deskMethod]) => ({
  method,
  deskMethod,
  regex: new RegExp(`^${pattern.replace(/:id/g, `(${UUID})`).replace(/:n/g, '(\\d{1,4})')}$`),
}));

/** The query string, kept only if it is plain: letters, digits and a few separators. */
function safeQuery(url: string): string {
  const at = url.indexOf('?');
  if (at < 0) return '';
  const query = url.slice(at + 1);
  return /^[A-Za-z0-9_=&%.\-]{0,400}$/.test(query) ? `?${query}` : '';
}

export function registerMobileMirror(server: FastifyInstance): void {
  const handle = async (request: FastifyRequest, method: Method) => {
    const full = request.url.split('?')[0] ?? '';
    const rest = full.slice('/api/mobile/desk'.length);
    if (/\.\.|%2e|\/\//i.test(rest)) return { status: 400, body: { error: 'validation_failed', message: 'not a desk route' } };
    const route = MATCHERS.find((m) => m.method === method && m.regex.test(rest));
    if (!route) return { status: 404, body: { error: 'not_found', message: 'the phone cannot use that desk route' } };

    const answer = await server.inject({
      method: route.deskMethod,
      url: `/api${rest}${safeQuery(request.url)}`,
      headers: {
        host: request.headers.host ?? '127.0.0.1',
        [SESSION_TOKEN_HEADER]: sessionToken,
        ...(method !== 'GET' ? { 'content-type': 'application/json' } : {}),
      },
      ...(method !== 'GET' ? { payload: JSON.stringify(request.body ?? {}) } : {}),
      remoteAddress: '127.0.0.1',
    });
    let body: unknown = null;
    try {
      body = answer.body.length > 0 ? JSON.parse(answer.body) : null;
    } catch {
      body = { error: 'internal', message: 'the desk answered with something that is not JSON' };
    }
    return { status: answer.statusCode, body };
  };

  server.get('/api/mobile/desk/*', async (request, reply) => {
    const { status, body } = await handle(request, 'GET');
    return reply.code(status).send(body);
  });
  server.post('/api/mobile/desk/*', async (request, reply) => {
    const { status, body } = await handle(request, 'POST');
    return reply.code(status).send(body);
  });
}
