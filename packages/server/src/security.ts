/**
 * Local-server security.
 *
 * A server on localhost is not automatically safe. Any web page the student visits can issue
 * requests to `http://127.0.0.1:4317`, and without defences those requests would arrive with
 * full authority over their academic history. Three layers stop that:
 *
 *   1. **Host allowlist** — blocks DNS rebinding, where an attacker's domain resolves to
 *      127.0.0.1 so their page becomes same-origin with us.
 *   2. **Origin check** — a cross-site page cannot forge `Origin`, and we send no CORS headers,
 *      so a browser will not expose our responses to it anyway.
 *   3. **Session token** — a per-run secret in a custom header. A browser will not attach a
 *      custom header cross-origin without a successful preflight, which we always refuse.
 *
 * Any one of these would stop the common case. Together they also cover the awkward ones —
 * simple form posts, which skip preflight entirely, and `<img>`/`<script>` probes.
 */

import { randomBytes, timingSafeEqual } from 'node:crypto';
import type { FastifyReply, FastifyRequest } from 'fastify';

export const SESSION_TOKEN_HEADER = 'x-atlas-token';

/**
 * The paired phone's credential, which is a different thing from the browser's.
 *
 * The session token below is regenerated on every start and handed to anything that can reach
 * the port — sound for a page served from this machine, useless for a phone that has to work
 * tomorrow morning. A phone sends a sealed ticket instead (see `@atlas/services` `seal.ts`): it
 * proves the phone holds its key without sending the key, and opens only the phone's own routes.
 */
export const SEAL_TICKET_HEADER = 'x-atlas-seal';

/** Regenerated on every start: a token that leaks is useless after a restart. */
export const sessionToken = randomBytes(32).toString('base64url');

/**
 * Origins a packaged phone app runs under.
 *
 * A web page cannot borrow these: they are what Android and iOS give a WebView serving local
 * files. They are allowed to *ask*, and nothing more — every mobile route still requires a sealed
 * ticket, which only a paired phone can make.
 */
export const APP_ORIGINS: readonly string[] = [
  'capacitor://localhost',
  'ionic://localhost',
  'http://localhost',
  'https://localhost',
];

export interface SecurityOptions {
  readonly port: number;
  /** Extra hosts to accept, for the paired-phone case. */
  readonly allowLanHosts?: readonly string[];
  /**
   * Whether the request carries a ticket sealed by a phone that is still paired — and, when it
   * does, remembering that for the body parser and the answer.
   *
   * Passed in rather than done here, because this module knows about requests and not about the
   * database — and because a guard that could read the store would be tempted to do more than
   * decide yes or no.
   */
  readonly openSeal?: (request: FastifyRequest) => boolean;
  /**
   * Whether anything from another machine is answered at all (the phone switch, see
   * `phone-access.ts` in services). Absent means yes, as before.
   */
  readonly phoneAllowed?: () => boolean;
  /**
   * Whether this computer answers its other computers on the network at all (Nearby sync on, and a
   * passphrase here). Absent means no.
   */
  readonly nearbyAllowed?: () => boolean;
  /** Whether a request carries a fresh mark made with the group's key (see sync's nearby.ts). */
  readonly nearbyAuthorize?: (request: FastifyRequest) => boolean;
}

/** Routes the phone uses. Everything under here is authenticated by a sealed ticket. */
export const isMobilePath = (url: string): boolean => path(url).startsWith('/api/mobile/');

/**
 * The one route that cannot require a credential, because it is where a credential comes from.
 *
 * Protected by the pairing code itself — sixteen characters from a thirty-two symbol alphabet,
 * single use, ten minutes — and by a limiter of its own, because this is the only unauthenticated
 * write in the application.
 */
export const isPairingPath = (url: string): boolean => path(url) === '/api/pair';

/**
 * Where a phone whose desk changed address asks "is this my desk?". Unauthenticated and read-only;
 * it answers only with proofs a stranger cannot use (see `deskProofs`).
 */
export const isHelloPath = (url: string): boolean => path(url) === '/api/pair/hello';

/**
 * Where the student's other computers read this one's sealed outbox (Nearby sync). Read-only, and
 * answered only to a request marked with the key every computer of the group derives from the
 * sync passphrase — from this machine as much as from the network.
 */
export const isNearbyPath = (url: string): boolean => path(url).startsWith('/api/nearby/');

/**
 * The path as the router reads it. Fastify decodes percent-escapes before it matches a route, so
 * "/%61pi/courses" reaches "/api/courses"; a guard that classified the raw string would wave it
 * through as "not the API". Decoded once, as the router does; a path that will not decode is kept
 * raw (the router refuses it too).
 */
const decodes = (raw: string): boolean => {
  try {
    decodeURIComponent(raw);
    return true;
  } catch {
    return false;
  }
};

const path = (url: string): string => {
  const raw = url.split('?')[0] ?? '';
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
};

/** The same reading, for the server's other decisions about a path (caching, for one). */
export const routePath = path;

/**
 * Whether a peer address is this machine. Read from the socket (`trustProxy` is off), so a
 * forwarded-for header cannot claim it.
 */
export function isLoopbackAddress(ip: string | undefined): boolean {
  if (!ip) return false;
  const bare = ip.startsWith('::ffff:') ? ip.slice(7) : ip;
  return bare === '::1' || /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(bare);
}

/**
 * A home or campus network address: 10/8, 172.16/12, 192.168/16, link-local, or IPv6 unique-local
 * and link-local. The phone on the same Wi-Fi always has one of these; an address from the open
 * internet never should reach the core at all, and is turned away before anything else is asked.
 */
export function isPrivateAddress(ip: string | undefined): boolean {
  if (!ip) return false;
  const bare = (ip.startsWith('::ffff:') ? ip.slice(7) : ip).toLowerCase();
  const v4 = /^(\d{1,3})\.(\d{1,3})\.\d{1,3}\.\d{1,3}$/.exec(bare);
  if (v4) {
    const a = Number(v4[1]);
    const b = Number(v4[2]);
    return a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 169 && b === 254);
  }
  return /^f[cd][0-9a-f]{2}:/.test(bare) || /^fe[89ab][0-9a-f]:/.test(bare);
}

const LOCAL_HOSTS = ['localhost', '127.0.0.1', '[::1]', '::1'];

export function isAllowedHost(host: string | undefined, options: SecurityOptions): boolean {
  if (!host) return false;
  const bare = host.replace(/:\d+$/, '').toLowerCase();
  if (LOCAL_HOSTS.includes(bare)) return true;
  return (options.allowLanHosts ?? []).some((h) => h.toLowerCase() === bare);
}

export function isAllowedOrigin(origin: string | undefined, options: SecurityOptions): boolean {
  // Same-origin fetches from our own page send no Origin header on GET, which is fine.
  if (!origin) return true;
  try {
    const url = new URL(origin);
    if (!isAllowedHost(url.hostname, options)) return false;
    // An origin names no port only when it is the scheme's default: "http://localhost" is a page
    // on port 80 — some other local server's, never this one's unless this one is on 80.
    const port = url.port === '' ? (url.protocol === 'https:' ? '443' : url.protocol === 'http:' ? '80' : '') : url.port;
    return port === String(options.port);
  } catch {
    return false;
  }
}

export function tokenMatches(provided: unknown): boolean {
  if (typeof provided !== 'string' || provided.length !== sessionToken.length) return false;
  // Constant-time compare so a wrong token cannot be discovered by measuring response times.
  return timingSafeEqual(Buffer.from(provided), Buffer.from(sessionToken));
}

/**
 * CORS, for the packaged phone app and nothing else.
 *
 * Returns true when it applied headers, which is the caller's signal that a preflight may be
 * answered instead of refused. Three conditions, all required: the path is a mobile route, the
 * origin is one a WebView serving local files reports, and the header allowed is the sealed
 * ticket. Nothing here loosens the rest of the application — every other route still answers no
 * CORS headers at all, which is what makes the token header a real barrier.
 */
export function applyAppCors(request: FastifyRequest, reply: FastifyReply): boolean {
  const origin = request.headers.origin;
  if (typeof origin !== 'string' || !APP_ORIGINS.includes(origin)) return false;
  if (!isMobilePath(request.url) && !isPairingPath(request.url) && !isHelloPath(request.url)) return false;

  reply.header('access-control-allow-origin', origin);
  reply.header('access-control-allow-headers', `content-type, ${SEAL_TICKET_HEADER}`);
  reply.header('access-control-allow-methods', 'GET, POST');
  reply.header('access-control-max-age', '600');
  // Never credentials: the phone authenticates with a header it attaches on purpose, and cookies
  // would reintroduce exactly the ambient authority the rest of this file is built to refuse.
  reply.header('vary', 'origin');
  return true;
}

/** Applied to every response, including errors. */
export function securityHeaders(reply: FastifyReply): void {
  reply.header('x-content-type-options', 'nosniff');
  reply.header('x-frame-options', 'DENY');
  reply.header('referrer-policy', 'no-referrer');
  reply.header('cross-origin-opener-policy', 'same-origin');
  reply.header('cross-origin-resource-policy', 'same-origin');
  reply.header('permissions-policy', 'geolocation=(), camera=(), microphone=()');
  // No inline scripts, no external anything: the client is a local bundle and nothing else.
  reply.header(
    'content-security-policy',
    [
      "default-src 'self'",
      "script-src 'self'",
      "style-src 'self' 'unsafe-inline'",
      // Video thumbnails on the Prepare screen.
      "img-src 'self' data: blob: https://i.ytimg.com",
      // The study music player: YouTube's privacy-enhanced embed, and nothing else may be framed.
      "frame-src https://www.youtube-nocookie.com",
      "connect-src 'self'",
      "font-src 'self'",
      "object-src 'none'",
      "base-uri 'none'",
      "form-action 'none'",
      "frame-ancestors 'none'",
    ].join('; '),
  );
}

/** Simple fixed-window limiter. Ample for one student, enough to blunt a runaway loop. */
export class RateLimiter {
  readonly #hits = new Map<string, { count: number; resetAt: number }>();
  readonly #limit: number;
  readonly #windowMs: number;

  constructor(limit = 600, windowMs = 60_000) {
    this.#limit = limit;
    this.#windowMs = windowMs;
  }

  check(key: string, now = Date.now()): { allowed: boolean; retryAfterSec: number } {
    const entry = this.#hits.get(key);
    if (!entry || now >= entry.resetAt) {
      this.#hits.set(key, { count: 1, resetAt: now + this.#windowMs });
      return { allowed: true, retryAfterSec: 0 };
    }
    entry.count++;
    if (entry.count > this.#limit) {
      return { allowed: false, retryAfterSec: Math.ceil((entry.resetAt - now) / 1000) };
    }
    return { allowed: true, retryAfterSec: 0 };
  }

  /** Called periodically so the map cannot grow without bound. */
  sweep(now = Date.now()): void {
    for (const [key, entry] of this.#hits) if (now >= entry.resetAt) this.#hits.delete(key);
  }
}

const MUTATING = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

export interface GuardResult {
  readonly ok: boolean;
  readonly status?: number;
  readonly message?: string;
}

/** The single gate every request passes through. */
export function guard(
  request: FastifyRequest,
  options: SecurityOptions,
  limiter: RateLimiter,
  pairingLimiter?: RateLimiter,
): GuardResult {
  /*
   * Only a plain path: "/…", no fragment, escapes that decode. The router rewrites an absolute
   * target ("http://host/api/…") and cuts at "#", and a guard reading the raw string differently
   * from the router is a guard that can be walked past. No browser sends anything else.
   */
  const target = request.url;
  if (!target.startsWith('/') || target.startsWith('//') || target.includes('#') || !decodes(target.split('?')[0] ?? '')) {
    return { ok: false, status: 400, message: 'that is not a path this server answers' };
  }

  if (!isAllowedHost(request.headers.host, options)) {
    // Checked before anything else, phone or not: DNS rebinding turns an attacker's domain into
    // 127.0.0.1, and the Host header is the only thing that still distinguishes their page.
    return { ok: false, status: 403, message: 'host not allowed' };
  }

  /*
   * The student's other computers, reading this one's outbox. Their own door: GET only, from this
   * machine or a private network, at a pace of its own, and only with the group's mark — which no
   * page in a browser can make, since it never has the passphrase. The phone switch does not open
   * or close it; the Nearby switch does.
   */
  if (isNearbyPath(request.url)) {
    if (/\.\.|%2e/i.test(path(request.url))) return { ok: false, status: 400, message: 'that is not a path this server answers' };
    if (!isLoopbackAddress(request.ip) && !isPrivateAddress(request.ip)) return { ok: false, status: 403, message: 'only this computer can open the desk' };
    if (!options.nearbyAllowed?.()) return { ok: false, status: 403, message: 'nearby sync is off on this computer' };
    if (request.method !== 'GET') return { ok: false, status: 405, message: 'GET only' };
    const rate = limiter.check(`nearby:${request.ip}`);
    if (!rate.allowed) return { ok: false, status: 429, message: `rate limited; retry in ${rate.retryAfterSec}s` };
    if (!options.nearbyAuthorize?.(request)) return { ok: false, status: 403, message: 'not a computer of this group' };
    return { ok: true };
  }

  /*
   * Off this machine, only the phone's door is open.
   *
   * The core listens on the home network so a paired phone can reach it, and that used to mean
   * the whole application could be reached from there: every read needs no token (the desk's own
   * page reads without one), and `/api/session` hands the session token to whoever asks — which
   * is sound on loopback, where only this machine can ask, and a skeleton key on a dormitory's
   * Wi-Fi. So a request that did not come from this computer may use the phone's routes, redeem a
   * pairing code, and load the phone's own page, and nothing else.
   */
  if (!isLoopbackAddress(request.ip)) {
    if (!isPrivateAddress(request.ip)) return { ok: false, status: 403, message: 'only this computer can open the desk' };
    // The phone switch is off: on this network, this computer answers nobody but itself.
    if (options.phoneAllowed && !options.phoneAllowed()) return { ok: false, status: 403, message: 'phone access is off on this computer' };
    const url = path(request.url);
    // Dot segments are refused outright rather than trusted to be normalised the same way twice.
    // The raw URL to the path checks, which decode it themselves: decoding twice would let
    // `%2565` become `e` here while the router still sees `%65`.
    const phoneOnly =
      !/\.\.|%2e/i.test(url) &&
      (isMobilePath(request.url) || isPairingPath(request.url) || isHelloPath(request.url) || url === '/mobile' || url.startsWith('/mobile/'));
    if (!phoneOnly) return { ok: false, status: 403, message: 'only this computer can open the desk' };
  }

  /*
   * The phone's routes are gated by a sealed ticket instead of by origin.
   *
   * Origin and fetch-metadata checks defend *ambient* authority — a request a browser makes on
   * the student's behalf because it happens to be on the right machine. A ticket is not ambient:
   * it is made for one request, under a key only the paired phone holds, and attached
   * deliberately in a custom header. So these routes drop the origin checks and require a ticket
   * on every request, read or write — from this machine as much as from the network. The bundle
   * is the student's day and their notes; nothing on the same Wi-Fi may fetch it, or read it on
   * the way.
   */
  if (isMobilePath(request.url)) {
    const rate = limiter.check(request.ip);
    if (!rate.allowed) {
      return { ok: false, status: 429, message: `rate limited; retry in ${rate.retryAfterSec}s` };
    }
    if (!options.openSeal?.(request)) {
      return { ok: false, status: 403, message: 'this device is not paired' };
    }
    return { ok: true };
  }

  // A phone looking for its moved desk asks before it has proved anything, from an app origin.
  if (isHelloPath(request.url)) {
    if (request.method !== 'GET') return { ok: false, status: 405, message: 'GET only' };
    const rate = (pairingLimiter ?? limiter).check(`hello:${request.ip}`);
    if (!rate.allowed) {
      return { ok: false, status: 429, message: `too many attempts; retry in ${rate.retryAfterSec}s` };
    }
    return { ok: true };
  }

  // Redeeming a pairing code is the only write with no credential behind it, so it gets a
  // limiter of its own — tight enough that guessing is pointless even before the arithmetic.
  if (isPairingPath(request.url) && request.method === 'POST') {
    const rate = (pairingLimiter ?? limiter).check(`pair:${request.ip}`);
    if (!rate.allowed) {
      return { ok: false, status: 429, message: `too many attempts; retry in ${rate.retryAfterSec}s` };
    }
    return { ok: true };
  }

  if (!isAllowedOrigin(request.headers.origin, options)) {
    return { ok: false, status: 403, message: 'origin not allowed' };
  }

  // Fetch metadata closes the gap the Origin check leaves: a `<script src>` or `<img src>`
  // pointed at us carries no Origin at all, but browsers still label it `cross-site`.
  const fetchSite = request.headers['sec-fetch-site'];
  if (typeof fetchSite === 'string' && fetchSite !== 'same-origin' && fetchSite !== 'none') {
    return { ok: false, status: 403, message: 'cross-site request refused' };
  }

  const rate = limiter.check(request.ip);
  if (!rate.allowed) {
    return { ok: false, status: 429, message: `rate limited; retry in ${rate.retryAfterSec}s` };
  }

  const isApi = path(request.url).startsWith('/api/');
  if (isApi && MUTATING.has(request.method) && !tokenMatches(request.headers[SESSION_TOKEN_HEADER])) {
    return { ok: false, status: 403, message: 'missing or invalid session token' };
  }

  return { ok: true };
}
