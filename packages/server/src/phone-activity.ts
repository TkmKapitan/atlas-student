/**
 * What the phone has handed over lately, so the desk's screens can catch up on their own.
 *
 * The phone comes home and, with nobody touching it, sends what it did while away: card answers,
 * answers worked on paper, a page from memory, a mark, a trip. Each of those is a POST to one of
 * its sealed routes. This keeps the last few hundred of them — kinds only, in memory, nothing
 * stored — and the desktop asks every few seconds what has come since the last thing it saw: when
 * something has, it refreshes what it shows and says in a line what arrived.
 *
 * Desk-only: the route sits outside `/api/mobile`, behind the session token like the rest.
 */

import type { FastifyInstance } from 'fastify';

/** What each of the phone's writes is, in the words the desktop says it in. */
const KINDS: readonly (readonly [RegExp, string])[] = [
  [/^\/api\/mobile\/cards\/review$/, 'card answers'],
  [/^\/api\/mobile\/cards$/, 'new cards'],
  [/^\/api\/mobile\/cards\/delete$/, 'deleted cards'],
  [/^\/api\/mobile\/practice\/self-mark$/, 'answers on paper'],
  [/^\/api\/mobile\/practice\/cause$/, 'mistake causes'],
  [/^\/api\/mobile\/recall$/, 'pages from memory'],
  [/^\/api\/mobile\/grades\//, 'marks'],
  [/^\/api\/mobile\/reports$/, 'trips'],
  [/^\/api\/mobile\/reflex\/record$/, 'reflex drills'],
  [/^\/api\/mobile\/bites\/answer$/, 'bites'],
  [/^\/api\/mobile\/paths\/done$/, 'lessons'],
  [/^\/api\/mobile\/lessons\/verdict$/, 'lesson verdicts'],
  [/^\/api\/mobile\/snap$/, 'photos'],
  [/^\/api\/mobile\/finds\/(import|save|hide)$/, 'Discover finds'],
  [/^\/api\/mobile\/calendar\/events/, 'calendar events'],
];

const KEEP = 500;
let seq = 0;
const recent: { seq: number; kind: string }[] = [];

export function registerPhoneActivity(server: FastifyInstance): void {
  server.addHook('onResponse', async (request, reply) => {
    if (request.method !== 'POST' || reply.statusCode >= 300) return;
    const path = request.url.split('?')[0] ?? '';
    const kind = KINDS.find(([pattern]) => pattern.test(path))?.[1];
    if (!kind) return;
    recent.push({ seq: ++seq, kind });
    if (recent.length > KEEP) recent.splice(0, recent.length - KEEP);
  });

  /**
   * `since`: the last seq the desktop saw. The answer is the current seq and, by kind, what came
   * after `since`. Without `since` (the desktop's first look) nothing is counted: what came before
   * the window was open is already in what it loaded.
   */
  server.get('/api/phone/activity', async (request) => {
    const raw = (request.query as { since?: unknown }).since;
    const since = raw === undefined ? seq : Number(raw);
    const counts: Record<string, number> = {};
    if (Number.isFinite(since)) {
      for (const event of recent) if (event.seq > since) counts[event.kind] = (counts[event.kind] ?? 0) + 1;
    }
    return { seq, counts };
  });
}
