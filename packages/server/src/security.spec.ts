import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { request as httpRequest } from 'node:http';
import { createCipheriv, createDecipheriv, createECDH, createHash, createHmac, hkdfSync, randomBytes } from 'node:crypto';
import { ProviderRegistry } from '@atlas/ai';
import { createServer, type RunningServer } from './index.ts';
import { isAllowedHost, isAllowedOrigin, tokenMatches, RateLimiter, sessionToken, guard, isLoopbackAddress } from './security.ts';
import type { FastifyRequest } from 'fastify';

let running: RunningServer;
let base: string;
let token: string;

beforeAll(async () => {
  const r = await createServer({
    port: 47_317,
    dbPath: ':memory:',
    skipGuard: true,
    autoBackup: false,
    registry: new ProviderRegistry(),
  });
  if (!r.ok) throw new Error(r.error.message);
  running = r.value;
  base = running.url;
  token = running.token;
});

afterAll(async () => {
  await running.close();
});

/** Raw HTTP client: fetch refuses to send a spoofed Host header, an attacker's tooling would not. */
function rawGet(path: string, headers: Record<string, string>): Promise<number> {
  return new Promise((resolve, reject) => {
    const req = httpRequest(
      { hostname: '127.0.0.1', port: 47_317, path, method: 'GET', headers },
      (res) => {
        res.resume();
        res.on('end', () => resolve(res.statusCode ?? 0));
      },
    );
    req.on('error', reject);
    req.end();
  });
}

/** Mirrors the real client: a JSON content-type is only declared when a body is sent. */
const api = (path: string, init: RequestInit = {}) =>
  fetch(`${base}${path}`, {
    ...init,
    headers: {
      ...(init.body !== undefined ? { 'content-type': 'application/json' } : {}),
      ...(init.headers ?? {}),
    },
  });

/**
 * The core listens on the home network for the phone's sake. From there, only the phone's door
 * may open: a laptop on a dormitory's Wi-Fi must not hand its session token to the next room.
 */
describe('a request from another machine on the network', () => {
  const options = { port: 4317, allowLanHosts: ['192.168.1.5'], openSeal: (r: FastifyRequest) => r.headers['x-atlas-seal'] === 'ticket' };
  const from = (url: string, extra: Record<string, string> = {}, ip = '192.168.1.50') =>
    guard(
      { ip, url, method: 'GET', headers: { host: '192.168.1.5:4317', ...extra } } as unknown as FastifyRequest,
      options,
      new RateLimiter(),
    );

  it('cannot reach the desk, least of all the session token', () => {
    for (const url of ['/api/session', '/api/notes', '/api/documents', '/api/captures', '/', '/index.html', '/assets/app.js']) {
      expect(from(url).ok, url).toBe(false);
    }
  });

  it('cannot walk out of the phone’s folder', () => {
    expect(from('/mobile/../api/session').ok).toBe(false);
    expect(from('/mobile/%2e%2e/api/session').ok).toBe(false);
    expect(from('/api/mobile/../session', { 'x-atlas-seal': 'ticket' }).ok).toBe(false);
  });

  it('answers nobody on the network when the phone switch is off — not even a ticket or a pairing', () => {
    const closed = { ...options, phoneAllowed: () => false };
    const ask = (url: string, extra: Record<string, string> = {}) =>
      guard({ ip: '192.168.1.50', url, method: 'GET', headers: { host: '192.168.1.5:4317', ...extra } } as unknown as FastifyRequest, closed, new RateLimiter());
    expect(ask('/api/mobile/bundle', { 'x-atlas-seal': 'ticket' }).ok).toBe(false);
    expect(ask('/api/pair/hello?nonce=abcdefghijklmnopqrstuv').ok).toBe(false);
    expect(ask('/mobile/').ok).toBe(false);
    // This computer itself is not the network.
    const local = guard({ ip: '127.0.0.1', url: '/api/mobile/bundle', method: 'GET', headers: { host: '127.0.0.1:4317', 'x-atlas-seal': 'ticket' } } as unknown as FastifyRequest, closed, new RateLimiter());
    expect(local.ok).toBe(true);
  });

  it('lets the student’s other computers read the outbox — GET only, with the group’s mark, when Nearby is on', () => {
    const marked = (r: FastifyRequest) => r.headers['x-atlas-nearby'] === 'good-mark';
    const ask = (url: string, opts: { allowed?: boolean; mark?: string; method?: string; ip?: string } = {}) =>
      guard(
        {
          ip: opts.ip ?? '192.168.1.50',
          url,
          method: opts.method ?? 'GET',
          headers: { host: '192.168.1.5:4317', ...(opts.mark ? { 'x-atlas-nearby': opts.mark } : {}) },
        } as unknown as FastifyRequest,
        { ...options, nearbyAllowed: () => opts.allowed ?? true, nearbyAuthorize: marked, phoneAllowed: () => false },
        new RateLimiter(),
      );
    // With the mark, even with the phone switch off: the switches are separate.
    expect(ask('/api/nearby/batches', { mark: 'good-mark' }).ok).toBe(true);
    // Without it, with a wrong one, or with Nearby off: no.
    expect(ask('/api/nearby/batches').ok).toBe(false);
    expect(ask('/api/nearby/batches', { mark: 'guess' }).ok).toBe(false);
    expect(ask('/api/nearby/batches', { mark: 'good-mark', allowed: false }).ok).toBe(false);
    // Read-only, and never from the open internet, and no walking out of the path.
    expect(ask('/api/nearby/batches', { mark: 'good-mark', method: 'POST' }).ok).toBe(false);
    expect(ask('/api/nearby/batches', { mark: 'good-mark', ip: '8.8.8.8' }).ok).toBe(false);
    expect(ask('/api/nearby/../session', { mark: 'good-mark' }).ok).toBe(false);
    expect(ask('/api/nearby/%2e%2e/session', { mark: 'good-mark' }).ok).toBe(false);
    // Absent options mean off.
    const bare = guard(
      { ip: '192.168.1.50', url: '/api/nearby/batches', method: 'GET', headers: { host: '192.168.1.5:4317', 'x-atlas-nearby': 'good-mark' } } as unknown as FastifyRequest,
      options,
      new RateLimiter(),
    );
    expect(bare.ok).toBe(false);
  });

  it('may load the phone’s page, redeem a code, and use the phone’s routes with a ticket', () => {
    expect(from('/mobile/').ok).toBe(true);
    expect(from('/mobile/index.html').ok).toBe(true);
    expect(from('/api/mobile/bundle', { 'x-atlas-seal': 'ticket' }).ok).toBe(true);
    expect(from('/api/mobile/bundle').ok).toBe(false);
  });

  it('lets a phone whose desk moved ask "is this ATLAS?" — read-only, and rate-limited', () => {
    expect(from('/api/pair/hello?nonce=abcdefghijklmnopqrstuv').ok).toBe(true);
    const post = guard(
      { ip: '192.168.1.50', url: '/api/pair/hello', method: 'POST', headers: { host: '192.168.1.5:4317' } } as unknown as FastifyRequest,
      options,
      new RateLimiter(),
    );
    expect(post.ok).toBe(false);
    const limiter = new RateLimiter(10, 60_000);
    const ask = () =>
      guard({ ip: '192.168.1.50', url: '/api/pair/hello', method: 'GET', headers: { host: '192.168.1.5:4317' } } as unknown as FastifyRequest, options, new RateLimiter(), limiter);
    for (let i = 0; i < 10; i++) expect(ask().ok).toBe(true);
    expect(ask().status).toBe(429);
  });

  it('knows this machine when it sees it, and nothing else', () => {
    expect(from('/api/session', {}, '127.0.0.1').ok).toBe(true);
    for (const ip of ['127.0.0.1', '::1', '::ffff:127.0.0.1']) expect(isLoopbackAddress(ip), ip).toBe(true);
    for (const ip of ['192.168.1.50', '10.0.0.1', '::ffff:192.168.1.50', '', undefined]) {
      expect(isLoopbackAddress(ip), String(ip)).toBe(false);
    }
  });
});

describe('host and origin defences', () => {
  it('accepts only loopback hosts', () => {
    const opts = { port: 4317 };
    for (const host of ['localhost:4317', '127.0.0.1:4317', '[::1]:4317', 'localhost']) {
      expect(isAllowedHost(host, opts), host).toBe(true);
    }
    // DNS rebinding: an attacker's domain resolving to 127.0.0.1 still fails the Host check.
    for (const host of ['evil.com', 'attacker.localhost.evil.com', '127.0.0.1.evil.com', '', undefined]) {
      expect(isAllowedHost(host as string, opts), String(host)).toBe(false);
    }
  });

  it('rejects a cross-site Origin', () => {
    const opts = { port: 4317 };
    expect(isAllowedOrigin(undefined, opts)).toBe(true); // same-origin GET sends none
    expect(isAllowedOrigin('http://localhost:4317', opts)).toBe(true);
    expect(isAllowedOrigin('http://evil.com', opts)).toBe(false);
    expect(isAllowedOrigin('https://evil.com', opts)).toBe(false);
    expect(isAllowedOrigin('null', opts)).toBe(false);
    expect(isAllowedOrigin('http://localhost:9999', opts)).toBe(false);
    // No port is the default port: another local server's page, not this one's.
    expect(isAllowedOrigin('http://localhost', opts)).toBe(false);
    expect(isAllowedOrigin('http://127.0.0.1', opts)).toBe(false);
    expect(isAllowedOrigin('http://localhost', { ...opts, port: 80 })).toBe(true);
  });

  it('refuses a request forged from another site', async () => {
    const res = await api('/api/courses', {
      method: 'POST',
      headers: { origin: 'http://evil.example', [`x-atlas-token`]: token },
      body: JSON.stringify({ title: 'Injected' }),
    });
    expect(res.status).toBe(403);
  });

  it('refuses a spoofed Host header', async () => {
    // `fetch` treats Host as a forbidden header and will not send an override, so this has to
    // go through the raw HTTP client — which is exactly what an attacker's tooling would use.
    const status = await rawGet('/api/dashboard', { host: 'evil.example' });
    expect(status).toBe(403);

    const ok = await rawGet('/api/dashboard', { host: `127.0.0.1:47317` });
    expect(ok).toBe(200);
  });
});

describe('session token', () => {
  it('compares in constant time and rejects near-misses', () => {
    expect(tokenMatches(sessionToken)).toBe(true);
    expect(tokenMatches(`${sessionToken}x`)).toBe(false);
    expect(tokenMatches(sessionToken.slice(0, -1))).toBe(false);
    expect(tokenMatches('')).toBe(false);
    expect(tokenMatches(null)).toBe(false);
    expect(tokenMatches(123)).toBe(false);
  });

  it('lets reads through but blocks writes without the token', async () => {
    // A cross-origin form post cannot set a custom header, and preflight is refused.
    expect((await api('/api/dashboard')).status).toBe(200);

    const noToken = await api('/api/courses', {
      method: 'POST',
      body: JSON.stringify({ title: 'No token' }),
    });
    expect(noToken.status).toBe(403);

    // The same path percent-encoded is the same route, and needs the same token.
    const encoded = await api('/%61pi/courses', { method: 'POST', body: JSON.stringify({ title: 'Encoded' }) });
    expect(encoded.status).toBe(403);
    // Targets the router reads differently from a plain path are not answered at all.
    const limiter = new RateLimiter();
    const opts = { port: 47_317, allowLanHosts: [] } as never;
    for (const url of ['http://127.0.0.1:47317/api/courses', '/%61pi/courses#%ZZ', '/api/x%ZZ', '//api/courses']) {
      const verdict = guard({ ip: '127.0.0.1', url, method: 'POST', headers: { host: '127.0.0.1:47317' } } as unknown as FastifyRequest, opts, limiter);
      expect(verdict.ok, url).toBe(false);
    }

    const withToken = await api('/api/courses', {
      method: 'POST',
      headers: { 'x-atlas-token': token },
      body: JSON.stringify({ title: 'With token', priorityWeight: 1 }),
    });
    expect(withToken.status).toBe(200);
  });

  it('refuses CORS preflight outright', async () => {
    const res = await api('/api/courses', { method: 'OPTIONS' });
    expect(res.status).toBe(405);
    expect(res.headers.get('access-control-allow-origin')).toBeNull();
  });

  it('never sends CORS headers', async () => {
    const res = await api('/api/dashboard');
    expect(res.headers.get('access-control-allow-origin')).toBeNull();
    expect(res.headers.get('access-control-allow-credentials')).toBeNull();
  });
});

describe('response hardening', () => {
  it('sets the security headers on every response', async () => {
    const res = await api('/api/dashboard');
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
    expect(res.headers.get('x-frame-options')).toBe('DENY');
    expect(res.headers.get('content-security-policy')).toContain("default-src 'self'");
    expect(res.headers.get('content-security-policy')).toContain("object-src 'none'");
    expect(res.headers.get('referrer-policy')).toBe('no-referrer');
  });

  it('sets them on errors too', async () => {
    const res = await api('/api/nope');
    expect(res.status).toBe(404);
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
  });

  it('does not leak internals in a 500', async () => {
    const res = await api('/api/topics/not-a-uuid/mastery');
    expect(res.status).toBe(400);
    const bodyText = await res.text();
    expect(bodyText).not.toMatch(/C:\\|\/Users\/|SELECT |sqlite/i);
  });
});

describe('input validation', () => {
  it('rejects a body that fails its schema', async () => {
    const res = await api('/api/courses', {
      method: 'POST',
      headers: { 'x-atlas-token': token },
      body: JSON.stringify({ title: '' }),
    });
    expect(res.status).toBe(400);
    const json = (await res.json()) as { error: string };
    expect(json.error).toBe('validation_failed');
  });

  it('rejects an out-of-range score rather than storing it', async () => {
    const res = await api('/api/attempts', {
      method: 'POST',
      headers: { 'x-atlas-token': token },
      body: JSON.stringify({
        nodeId: '00000000-0000-7000-8000-000000000001',
        score: 42, finalAnswerCorrect: true, durationMs: 1000,
      }),
    });
    expect(res.status).toBe(400);
  });

  it('rejects a malformed id in the path', async () => {
    const res = await api('/api/courses/..%2F..%2Fetc%2Fpasswd', {
      method: 'DELETE',
      headers: { 'x-atlas-token': token },
    });
    expect([400, 404]).toContain(res.status);
  });

  it('treats SQL-looking input as ordinary text', async () => {
    const res = await api('/api/courses', {
      method: 'POST',
      headers: { 'x-atlas-token': token },
      body: JSON.stringify({ title: "Robert'); DROP TABLE course;--", priorityWeight: 1 }),
    });
    expect(res.status).toBe(200);

    const courses = (await (await api('/api/courses')).json()) as { title: string }[];
    expect(courses.some((c) => c.title === "Robert'); DROP TABLE course;--")).toBe(true);
    // Still there, and the row was stored verbatim as data.
    expect(running.app.store.db.tableNames()).toContain('course');
  });

  it('caps the request body size', async () => {
    // Fastify aborts the connection once the limit is passed, so either a 413 or a transport
    // error is a pass — what must not happen is the oversized body being accepted.
    let outcome: number | 'connection-closed';
    try {
      const res = await api('/api/courses', {
        method: 'POST',
        headers: { 'x-atlas-token': token },
        body: JSON.stringify({ title: 'x'.repeat(3 * 1024 * 1024) }),
      });
      outcome = res.status;
    } catch {
      outcome = 'connection-closed';
    }
    expect([400, 413, 'connection-closed']).toContain(outcome);
  });
});

describe('rate limiting', () => {
  it('allows normal use and blocks a flood', () => {
    const limiter = new RateLimiter(5, 60_000);
    for (let i = 0; i < 5; i++) expect(limiter.check('1.2.3.4').allowed).toBe(true);
    const blocked = limiter.check('1.2.3.4');
    expect(blocked.allowed).toBe(false);
    expect(blocked.retryAfterSec).toBeGreaterThan(0);
    // A different client is unaffected.
    expect(limiter.check('5.6.7.8').allowed).toBe(true);
  });

  it('resets after the window and sweeps stale entries', () => {
    const limiter = new RateLimiter(2, 1000);
    limiter.check('a', 0);
    limiter.check('a', 0);
    expect(limiter.check('a', 0).allowed).toBe(false);
    expect(limiter.check('a', 2000).allowed).toBe(true);
    limiter.sweep(10_000);
    expect(limiter.check('a', 10_001).allowed).toBe(true);
  });
});

describe('the API actually works', () => {
  it('serves a dashboard and a session', async () => {
    const session = (await (await api('/api/session')).json()) as { token: string; dataDir: string };
    expect(session.token).toBe(token);

    const dash = (await (await api('/api/dashboard')).json()) as { today: string; level: { level: number } };
    expect(dash.today).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(dash.level.level).toBeGreaterThanOrEqual(1);
  });

  it('reports health including the data-safety state', async () => {
    const health = (await (await api('/api/health')).json()) as { ok: boolean; dataState: string };
    expect(health.ok).toBe(true);
    expect(typeof health.dataState).toBe('string');
  });
});

describe('response shape', () => {
  it('never returns a bare string body', async () => {
    // A bare string is serialised as text/plain, so a client calling response.json() throws.
    // That failed silently in the setup wizard once; it must not be possible again.
    const created = await api('/api/courses', {
      method: 'POST',
      headers: { 'x-atlas-token': token },
      body: JSON.stringify({ title: 'Shape check', priorityWeight: 1 }),
    });
    expect(created.headers.get('content-type')).toMatch(/application\/json/);
    const json = (await created.json()) as { id: string };
    expect(typeof json).toBe('object');
    expect(json.id).toMatch(/^[0-9a-f-]{36}$/);
  });

  it('returns JSON objects or arrays from every GET endpoint', async () => {
    const paths = [
      '/api/session', '/api/health', '/api/profile', '/api/term', '/api/courses',
      '/api/assessments', '/api/dashboard', '/api/academic-state', '/api/mission',
      '/api/audit', '/api/events', '/api/backups',
    ];
    for (const path of paths) {
      const res = await api(path);
      expect(res.status, path).toBe(200);
      expect(res.headers.get('content-type'), path).toMatch(/application\/json/);
      const value: unknown = await res.json();
      expect(typeof value, path).toBe('object');
      expect(value, path).not.toBeNull();
    }
  });

  it('returns an object from mutating endpoints too', async () => {
    const created = (await (
      await api('/api/courses', {
        method: 'POST',
        headers: { 'x-atlas-token': token },
        body: JSON.stringify({ title: 'To delete', priorityWeight: 1 }),
      })
    ).json()) as { id: string };

    const deleted = await api(`/api/courses/${created.id}`, {
      method: 'DELETE',
      headers: { 'x-atlas-token': token },
    });
    expect(deleted.status).toBe(200);
    expect(await deleted.json()).toEqual({ ok: true });
  });
});

describe('fetch metadata', () => {
  it('refuses a cross-site request even when it carries no Origin', async () => {
    // A `<script src>` or `<img src>` aimed at us sends no Origin at all, but the browser
    // still labels it cross-site. Without this check, the Origin test alone lets it through.
    const res = await api('/api/session', { headers: { 'sec-fetch-site': 'cross-site' } });
    expect(res.status).toBe(403);
  });

  it('allows same-origin and direct navigation', async () => {
    expect((await api('/api/session', { headers: { 'sec-fetch-site': 'same-origin' } })).status).toBe(200);
    expect((await api('/api/session', { headers: { 'sec-fetch-site': 'none' } })).status).toBe(200);
  });
});

describe('server errors do not describe the machine', () => {
  it('replaces a 5xx message rather than echoing paths or SQL', async () => {
    // `could not open database at C:\Users\...` is a map of the machine handed to the caller.
    const res = await api('/api/assessments/00000000-0000-7000-8000-000000000099/readiness');
    expect([404, 500]).toContain(res.status);
    const text = await res.text();
    expect(text).not.toMatch(/C:\|\/Users\/|SELECT |INSERT |sqlite/i);
  });
});

/** TS narrows BlobPart to ArrayBuffer, so hand Blob a copy with a concrete buffer type. */
const blobOf = (data: Uint8Array, type: string): Blob =>
  new Blob([new Uint8Array(data).buffer as ArrayBuffer], { type });

describe('document upload', () => {
  it('imports a real PDF and reads it', async () => {
    const { makePdf, SYLLABUS_TEXT } = await import('@atlas/ingestion/fixtures');
    const pdf = makePdf([SYLLABUS_TEXT], 'Calculus I Syllabus');

    const form = new FormData();
    form.append('extract', 'false'); // no AI provider in tests
    form.append('file', blobOf(pdf, 'application/pdf'), 'syllabus.pdf');

    const res = await fetch(`${base}/api/documents`, {
      method: 'POST',
      headers: { 'x-atlas-token': token },
      body: form,
    });
    expect(res.status).toBe(200);

    const body = (await res.json()) as {
      ingest: { kind: string; pageCount: number; chunkCount: number; state: string; title: string | null };
    };
    expect(body.ingest.kind).toBe('pdf');
    expect(body.ingest.pageCount).toBe(1);
    expect(body.ingest.chunkCount).toBeGreaterThan(0);
    expect(body.ingest.state).toBe('complete');
    expect(body.ingest.title).toBe('Calculus I Syllabus');

    const listed = (await (await api('/api/documents')).json()) as { filename: string }[];
    expect(listed.some((d) => d.filename === 'syllabus.pdf')).toBe(true);
  });

  it('requires the session token to upload', async () => {
    const form = new FormData();
    form.append('file', blobOf(new Uint8Array([1, 2, 3]), 'application/pdf'), 'x.pdf');
    const res = await fetch(`${base}/api/documents`, { method: 'POST', body: form });
    expect(res.status).toBe(403);
  });

  it('neutralises a path-shaped filename', async () => {
    const { makePdf } = await import('@atlas/ingestion/fixtures');
    const form = new FormData();
    form.append('extract', 'false');
    form.append(
      'file',
      blobOf(makePdf(['hello']), 'application/pdf'),
      '../../evil.pdf',
    );
    const res = await fetch(`${base}/api/documents`, {
      method: 'POST',
      headers: { 'x-atlas-token': token },
      body: form,
    });
    expect(res.status).toBe(200);

    const listed = (await (await api('/api/documents')).json()) as { filename: string }[];
    // Stored as a plain name — nothing path-like survives the boundary.
    expect(listed.some((d) => d.filename === 'evil.pdf')).toBe(true);
    expect(listed.every((d) => !d.filename.includes('..'))).toBe(true);
  });

  it('rejects a non-multipart body', async () => {
    const res = await api('/api/documents', {
      method: 'POST',
      headers: { 'x-atlas-token': token },
      body: JSON.stringify({ file: 'nope' }),
    });
    expect(res.status).toBe(400);
  });
});

/**
 * The phone's routes.
 *
 * A second credential means a second way in, so what these check is that it is *only* a way into
 * the phone's own routes, and that nothing on the Wi-Fi can read or replay it: pairing sends no
 * secret, every request carries a sealed ticket made for it alone, every answer comes back sealed,
 * the session token does not open the phone's routes nor a ticket the desk's, and a revoked phone
 * stops on its next request.
 *
 * The phone side below is what the app does with WebCrypto, written with node:crypto.
 */
const sha256Hex = (text: string): string => createHash('sha256').update(text, 'utf8').digest('hex');
const hmacHex = (key: string, text: string): string => createHmac('sha256', key).update(text, 'utf8').digest('hex');
const hkdf = (ikm: Buffer, salt: string, info: string): Buffer =>
  Buffer.from(hkdfSync('sha256', ikm, Buffer.from(salt, 'utf8'), Buffer.from(info, 'utf8'), 32));

function sealBytes(key: Buffer, plain: Buffer, aad: string): Buffer {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(Buffer.from(aad, 'utf8'));
  const body = Buffer.concat([cipher.update(plain), cipher.final()]);
  return Buffer.concat([iv, body, cipher.getAuthTag()]);
}

function openBytes(key: Buffer, sealed: Buffer, aad: string): Buffer | null {
  try {
    const decipher = createDecipheriv('aes-256-gcm', key, sealed.subarray(0, 12));
    decipher.setAAD(Buffer.from(aad, 'utf8'));
    decipher.setAuthTag(sealed.subarray(sealed.length - 16));
    return Buffer.concat([decipher.update(sealed.subarray(12, sealed.length - 16)), decipher.final()]);
  } catch {
    return null;
  }
}

interface PhoneAnswer {
  status: number;
  sealed: boolean;
  raw: Buffer;
  header: string;
  body: Record<string, unknown> | null;
}

/** One request as the paired phone makes it: a sealed ticket, a sealed body, a sealed answer. */
async function phoneCall(
  phoneToken: string,
  path: string,
  init: { method?: string; json?: unknown; bytes?: Uint8Array; name?: string; ticket?: string; plainBody?: { type: string; body: string } } = {},
): Promise<PhoneAnswer> {
  const kind = init.json !== undefined ? 'json' : init.bytes ? 'bytes' : 'none';
  const method = init.method ?? (kind === 'none' ? 'GET' : 'POST');
  const tokenHash = sha256Hex(phoneToken);
  const key = hkdf(Buffer.from(tokenHash, 'utf8'), 'atlas-link-v1', 'seal');
  const keyId = sha256Hex(`atlas-key-id|${tokenHash}`).slice(0, 32);
  const nonce = randomBytes(18).toString('base64url');
  const plainTicket = { m: method, p: path, t: Date.now(), n: nonce, c: kind, ...(init.name ? { f: init.name } : {}) };
  const t = sealBytes(key, Buffer.from(JSON.stringify(plainTicket), 'utf8'), `atlas-ticket|${keyId}`);
  const header = init.ticket ?? `${keyId}.${t.subarray(0, 12).toString('base64url')}.${t.subarray(12).toString('base64url')}`;
  const plainBody = kind === 'json' ? Buffer.from(JSON.stringify(init.json), 'utf8') : kind === 'bytes' ? Buffer.from(init.bytes!) : null;
  const body = plainBody === null ? undefined : sealBytes(key, plainBody, `atlas-body|${nonce}`);

  // `plainBody`: what somebody on the Wi-Fi would do — keep the real ticket, swap the body for their own.
  const res = init.plainBody
    ? await fetch(`${base}${path}`, { method, headers: { 'x-atlas-seal': header, 'content-type': init.plainBody.type }, body: init.plainBody.body })
    : await fetch(`${base}${path}`, {
        method,
        headers: { 'x-atlas-seal': header, ...(body ? { 'content-type': 'application/x-atlas-sealed' } : {}) },
        ...(body ? { body: new Uint8Array(body) } : {}),
      });
  const raw = Buffer.from(await res.arrayBuffer());
  const sealed = (res.headers.get('content-type') ?? '').startsWith('application/x-atlas-sealed');
  const plain = sealed ? openBytes(key, raw, `atlas-reply|${nonce}|${res.status}`) : raw;
  return {
    status: res.status,
    sealed,
    raw,
    header,
    body: plain && plain.length > 0 ? (JSON.parse(plain.toString('utf8')) as Record<string, unknown>) : null,
  };
}

describe('a paired phone', () => {
  /** Pair as the app does: an ECDH key pair and a proof of the code; the token is worked out, not sent. */
  const pair = async (name = 'Test phone'): Promise<string> => {
    const offer = await api('/api/devices/pair-code', {
      method: 'POST',
      headers: { 'x-atlas-token': token },
      body: JSON.stringify({}),
    });
    const { code } = (await offer.json()) as { code: string };

    const ecdh = createECDH('prime256v1');
    ecdh.generateKeys();
    const pub = ecdh.getPublicKey().toString('base64url');
    const codeHash = sha256Hex(code.trim().toUpperCase().replace(/[^A-Z0-9]/g, ''));
    const granted = await api('/api/pair', {
      method: 'POST',
      body: JSON.stringify({ proof: hmacHex(codeHash, `atlas-pair|${pub}`), pub, name }),
    });
    expect(granted.status).toBe(200);
    const answer = (await granted.json()) as { deskPub: string; confirm: string; token?: unknown };
    // Nothing secret came back: no token in the answer.
    expect(answer.token).toBeUndefined();

    const phoneToken = hkdf(ecdh.computeSecret(Buffer.from(answer.deskPub, 'base64url')), codeHash, 'atlas-device-token').toString('base64url');
    // The desk proved it knew the code and did the exchange.
    expect(hmacHex(phoneToken, `atlas-pair-confirm|${pub}|${answer.deskPub}`)).toBe(answer.confirm);
    return phoneToken;
  };

  // Pairing has a limiter of its own (ten a minute), so most tests share one phone.
  let shared: string | null = null;
  const phone = async (): Promise<string> => (shared ??= await pair());

  it('refuses the phone routes with no ticket at all', async () => {
    expect((await api('/api/mobile/bundle')).status).toBe(403);
    expect((await api('/api/mobile/ping')).status).toBe(403);
  });

  it('refuses them with the desktop session token, which is a different credential', async () => {
    const res = await api('/api/mobile/bundle', { headers: { 'x-atlas-token': token } });
    expect(res.status).toBe(403);
  });

  it('refuses the phone token itself in the clear — it never crosses the network now', async () => {
    const device = await phone();
    expect((await api('/api/mobile/bundle', { headers: { 'x-atlas-device': device } })).status).toBe(403);
  });

  it('opens them with a sealed ticket, and answers sealed', async () => {
    const device = await phone();
    const res = await phoneCall(device, '/api/mobile/bundle');
    expect(res.status).toBe(200);
    expect(res.sealed).toBe(true);
    // What crossed the network is not the plan.
    expect(res.raw.toString('latin1')).not.toContain('"date"');

    const bundle = res.body as { date: string; stops: unknown[] };
    expect(bundle.date).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(Array.isArray(bundle.stops)).toBe(true);
  });

  it('opens a ticket once, and only for the route it was made for', async () => {
    const device = await phone();
    const first = await phoneCall(device, '/api/mobile/ping');
    expect(first.status).toBe(200);
    // The same ticket again — somebody who recorded it on the Wi-Fi playing it back.
    expect((await phoneCall(device, '/api/mobile/ping', { ticket: first.header })).status).toBe(403);
    // A ticket made for one route, presented at another.
    const res = await fetch(`${base}/api/mobile/bundle`, { headers: { 'x-atlas-seal': (await phoneCall(device, '/api/mobile/ping')).header } });
    expect(res.status).toBe(403);
  });

  it('refuses a real ticket carrying a body that is not sealed', async () => {
    const device = await phone();
    // The ticket names a sealed JSON body; the body that arrives is somebody else's, in the clear.
    const swapped = await phoneCall(device, '/api/mobile/cards/delete', {
      json: { cardId: '00000000-0000-4000-8000-000000000000' },
      plainBody: { type: 'application/json', body: JSON.stringify({ cardId: '00000000-0000-4000-8000-000000000001' }) },
    });
    expect(swapped.status).toBe(400);
    // A ticket that names no body, with a body behind it.
    const extra = await phoneCall(device, '/api/mobile/ping', { method: 'POST', plainBody: { type: 'application/json', body: '{"x":1}' } });
    expect(extra.status).toBe(400);
    // The refusal is sealed like every other answer to a phone.
    expect(swapped.sealed).toBe(true);
  });

  it('edits the words of a card from the phone, sealed', async () => {
    const device = await phone();
    const made = await phoneCall(device, '/api/mobile/cards', { json: { front: 'What is a limit?', back: 'The value approached.' } });
    expect(made.status).toBe(200);
    const cardId = String(made.body?.id);
    const edited = await phoneCall(device, '/api/mobile/cards/edit', { json: { cardId, front: 'Define a limit.' } });
    expect(edited.status).toBe(200);
    expect(edited.body?.front).toBe('Define a limit.');
    expect(edited.body?.back).toBe('The value approached.');
    expect((await phoneCall(device, '/api/mobile/cards/edit', { json: { cardId, front: '' } })).status).toBe(400);
  });

  it('does not open anything else', async () => {
    const device = await phone();
    // The rest of the application still wants the session token, and a phone does not have one.
    expect((await phoneCall(device, '/api/courses', { json: { title: 'Nope' } })).status).toBe(403);
    expect((await phoneCall(device, '/api/export', { json: {} })).status).toBe(403);
  });

  it('can add a photo to the pile, sealed, and cannot read the pile or use the desk’s door', async () => {
    const device = await phone();
    // The smallest JPEG header the sniffer accepts: SOI, then a frame header.
    const jpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xc0, 0x00, 0x11, 0x08, 0x00, 0x10, 0x00, 0x10, 0x03, 1, 0x22, 0, 2, 0x11, 1, 3, 0x11, 1, 0xff, 0xd9]);

    const sent = await phoneCall(device, '/api/mobile/captures', { bytes: jpeg, name: 'board.jpg' });
    expect(sent.status).toBe(200);
    // Told how many were taken, and nothing about the rest of the pile.
    expect(Object.keys(sent.body ?? {}).sort()).toEqual(['line', 'queued']);

    // Multipart would cross the Wi-Fi in the clear, so the phone's door does not take it.
    const form = new FormData();
    form.append('file', new Blob([jpeg], { type: 'image/jpeg' }), 'board.jpg');
    const plain = await phoneCall(device, '/api/mobile/captures', { method: 'POST' });
    expect(plain.status).toBe(400);
    expect((await fetch(`${base}/api/captures`, { method: 'POST', headers: { 'x-atlas-seal': plain.header }, body: form })).status).toBe(403);

    // A tablet's notes come as a PDF, shared to ATLAS from the note app; anything else is not taken.
    const { makePdf } = await import('@atlas/ingestion/fixtures');
    expect((await phoneCall(device, '/api/mobile/captures', { bytes: makePdf(['Week 3: sequences, written on the tablet']), name: 'notes.pdf' })).status).toBe(200);
    expect((await phoneCall(device, '/api/mobile/captures', { bytes: new TextEncoder().encode('MZ'), name: 'notes.exe' })).status).toBe(400);
  });

  it('shares from the phone, sealed: a file made, and a file opened that is bigger than a photo', async () => {
    const device = await phone();
    const made = await phoneCall(device, '/api/mobile/cards', { json: { front: 'Shared from the phone?', back: 'Yes.' } });
    expect(made.status).toBe(200);
    const out = await phoneCall(device, '/api/mobile/share/export', { json: { from: 'Phone', cards: [String(made.body?.id)] } });
    expect(out.status).toBe(200);
    expect(String(out.body?.filename)).toMatch(/\.atlas$/);
    // The file itself is inside the sealed answer: nothing of it in the clear.
    expect(out.raw.toString('latin1')).not.toContain('Shared from the phone');
    const bytes = new Uint8Array(Buffer.from(String(out.body?.base64), 'base64'));

    const opened = await phoneCall(device, '/api/mobile/share/open', { bytes, name: String(out.body?.filename) });
    expect(opened.status).toBe(200);
    const items = opened.body?.items as { type: string; have: boolean }[];
    expect(items).toHaveLength(1);
    // The card is the phone's own, so it is already here.
    expect(items[0]).toMatchObject({ type: 'card', have: true });
    expect((await phoneCall(device, '/api/mobile/share/close', { json: { pendingId: opened.body?.pendingId } })).status).toBe(200);

    // More than a photo's 16 MB gets through to be read (and refused for what it is, not its size).
    const big = new Uint8Array(17 * 1024 * 1024);
    big.set([0x1f, 0x8b]);
    const refused = await phoneCall(device, '/api/mobile/share/open', { bytes: big, name: 'big.atlas' });
    expect(refused.status).toBe(400);
    expect(String(refused.body?.message)).toMatch(/not an ATLAS share file/);
  });

  it('stops a revoked phone on its next request', async () => {
    // A name of its own: every test in this block pairs a phone, and revoking the first one
    // found by name would revoke somebody else's.
    const device = await pair('Phone to revoke');
    expect((await phoneCall(device, '/api/mobile/ping')).status).toBe(200);

    const listed = (await (await api('/api/devices', { headers: { 'x-atlas-token': token } })).json()) as {
      devices: { id: string; name: string }[];
    };
    const mine = listed.devices.find((d) => d.name === 'Phone to revoke');
    expect(mine).toBeTruthy();

    const revoked = await api(`/api/devices/${mine!.id}`, {
      method: 'DELETE',
      headers: { 'x-atlas-token': token },
    });
    expect(revoked.status).toBe(200);

    expect((await phoneCall(device, '/api/mobile/ping')).status).toBe(403);
  });

  it('refuses a pairing proof for a code that was never offered', async () => {
    const ecdh = createECDH('prime256v1');
    ecdh.generateKeys();
    const pub = ecdh.getPublicKey().toString('base64url');
    const res = await api('/api/pair', {
      method: 'POST',
      body: JSON.stringify({ proof: hmacHex(sha256Hex('ZZZZZZZZ'), `atlas-pair|${pub}`), pub, name: 'Impostor' }),
    });
    expect(res.status).toBe(400);
    // The old way — the code itself, in the clear — is not accepted at all.
    expect((await api('/api/pair', { method: 'POST', body: JSON.stringify({ code: 'ZZZZZZZZ', name: 'Old' }) })).status).toBe(400);
  });

  it('takes a trip report and answers with the plan it changed', async () => {
    const device = await phone();
    const report = {
      reports: [
        {
          clientRef: 'drill-report-0001',
          travelledOn: new Date().toISOString().slice(0, 10),
          direction: 'to_campus',
          leftAtMinute: 430,
          arrivedAtMinute: 485,
        },
      ],
    };
    const res = await phoneCall(device, '/api/mobile/reports', { json: report });
    expect(res.status).toBe(200);

    const body = res.body as { outcomes: { state: string }[]; bundle: { date: string } };
    expect(body.outcomes[0]?.state).toBe('recorded');
    expect(body.bundle.date).toMatch(/^\d{4}-\d{2}-\d{2}$/);

    // The same report again is recognised rather than recorded twice.
    const repeat = (await phoneCall(device, '/api/mobile/reports', { json: report })).body as { outcomes: { state: string }[] };
    expect(repeat.outcomes[0]?.state).toBe('duplicate');
  });

  it('may settle a notice it was shown, and nothing more', async () => {
    const device = await phone();

    // Marking read is the only thing the phone may do to the inbox. It cannot list what is
    // there, and it certainly cannot raise one.
    const settled = await phoneCall(device, '/api/mobile/notifications/read', { json: { ids: [crypto.randomUUID()] } });
    expect(settled.status).toBe(200);

    // And it buys nothing beyond that: a ticket is not a session token.
    expect((await phoneCall(device, '/api/notifications/read', { json: { all: true } })).status).toBe(403);
    expect((await phoneCall(device, '/api/reminders', { json: { entityKind: 'class_meeting', offsetMinutes: 30 } })).status).toBe(403);
  });

  it('refuses ids that are not ids, rather than putting them in a query', async () => {
    const device = await phone();
    const res = await phoneCall(device, '/api/mobile/notifications/read', { json: { ids: ["' OR 1=1 --"] } });
    expect(res.status).toBe(400);
    // Even a refusal is sealed once the ticket opened.
    expect(res.sealed).toBe(true);
  });

  it('gives the phone what it needs to look on its own, and rechecks what it brings back', async () => {
    const device = await phone();
    const plan = await phoneCall(device, '/api/mobile/finds/plan');
    expect(plan.status).toBe(200);
    expect(Array.isArray(plan.body?.courses)).toBe(true);
    expect(Array.isArray(plan.body?.known)).toBe(true);

    const back = await phoneCall(device, '/api/mobile/finds/import', {
      json: {
        finds: [{
          provider: 'youtube',
          externalId: 'yt:pretend',
          url: 'https://phishing.example/watch',
          title: 'Not a YouTube link',
          author: '3Blue1Brown',
          summary: null,
          published: null,
        }],
      },
    });
    expect(back.status).toBe(200);
    expect(back.body).toMatchObject({ added: 0, refused: 1 });
  });

  it('reaches the desk routes on its list through its own door, sealed, and no others', async () => {
    const device = await phone();
    // On the list: answered, and sealed.
    const courses = await phoneCall(device, '/api/mobile/desk/courses');
    expect(courses.status).toBe(200);
    expect(courses.sealed).toBe(true);
    expect(Array.isArray(courses.body)).toBe(true);
    // A write on the list goes through the desk's own validation.
    const note = await phoneCall(device, '/api/mobile/desk/notes', { json: { title: '' } });
    expect(note.status).toBe(400);
    // Not on the list: settings, backups, deleting, the session.
    for (const path of ['/api/mobile/desk/session', '/api/mobile/desk/backup', '/api/mobile/desk/models', '/api/mobile/desk/notes/../session']) {
      const res = await phoneCall(device, path);
      expect([400, 403, 404]).toContain(res.status);
    }
    // Without a ticket the door stays shut, from this machine too.
    expect((await api('/api/mobile/desk/courses')).status).toBe(403);
  });
});


describe('the inbox', () => {
  it('needs the session token to change anything, like the rest of the desktop', async () => {
    // Reads are open to this machine's own origin by design and defended by the host, Origin
    // and fetch-metadata checks; what the token protects is writing.
    expect((await api('/api/notifications')).status).toBe(200);

    const cleared = await api('/api/notifications/read', {
      method: 'POST',
      body: JSON.stringify({ all: true }),
    });
    expect(cleared.status).toBe(403);
  });

  it('answers with a count and a list', async () => {
    const res = await api('/api/notifications', { headers: { 'x-atlas-token': token } });
    expect(res.status).toBe(200);

    const body = (await res.json()) as { notices: unknown[]; unread: number };
    expect(Array.isArray(body.notices)).toBe(true);
    expect(typeof body.unread).toBe('number');
  });

  it('refuses a reminder rule for a table it does not remind about', async () => {
    const res = await api('/api/reminders', {
      method: 'POST',
      headers: { 'x-atlas-token': token },
      body: JSON.stringify({ entityKind: 'student_profile', offsetMinutes: 30 }),
    });
    expect(res.status).toBe(400);
  });

  it('refuses quiet hours that are not hours', async () => {
    const res = await api('/api/reminders/quiet', {
      method: 'PUT',
      headers: { 'x-atlas-token': token },
      body: JSON.stringify({ fromMinute: 1500, toMinute: -3 }),
    });
    expect(res.status).toBe(400);
  });
});

describe('addresses from outside the home network', () => {
  it('are told apart from the phone on the same Wi-Fi', async () => {
    const { isPrivateAddress } = await import('./security.ts');
    for (const ip of ['192.168.1.50', '10.0.0.5', '172.20.1.1', '::ffff:192.168.0.9', 'fd12:3456::1']) expect(isPrivateAddress(ip)).toBe(true);
    for (const ip of ['8.8.8.8', '172.32.0.1', '85.105.1.2', '2a00:1450::1', undefined]) expect(isPrivateAddress(ip)).toBe(false);
  });
});
