/**
 * The local server.
 *
 * Binds to 127.0.0.1 by default and serves both the API and the desktop client bundle from
 * one origin, which is what makes the same-origin defences in `security.ts` meaningful.
 */

import Fastify, { type FastifyInstance, type FastifyError } from 'fastify';
import fastifyStatic from '@fastify/static';
import fastifyMultipart from '@fastify/multipart';
import { existsSync } from 'node:fs';
import { setLanExposure, lanAddresses } from './lan.ts';
import { fileURLToPath } from 'node:url';
import { dirname, join, resolve } from 'node:path';
import { isErr, type Result, type AtlasError } from '@atlas/contracts';
import { AtlasApp, repairTopicNodes, type AppOptions,
  phoneAccess,
} from '@atlas/services';
import { discoverModels, defineStandardJobs, registerTasks, Scheduler } from '@atlas/services';
import { openSeal, registerSeal } from './link-seal.ts';
import { registerRoutes } from './routes.ts';
import { registerSyncRoutes } from './sync-routes.ts';
import type { SyncPort, SyncPortFactory } from './sync-port.ts';
import { NEARBY_REQUEST_HEADER } from './sync-port.ts';
import {
  guard,
  applyAppCors,
  securityHeaders,
  routePath,
  sessionToken,
  RateLimiter,
  SESSION_TOKEN_HEADER,
  type SecurityOptions,
} from './security.ts';

export interface ServerOptions extends AppOptions {
  readonly port?: number;
  readonly host?: string;
  /** Directory holding the built client. Omitted in tests. */
  readonly clientDir?: string;
  /** Directory holding the built phone client, served under /mobile/. */
  readonly phoneDir?: string;
  readonly logger?: boolean;
  /** Syncing with the student's other computers, made once the application is open. */
  readonly sync?: SyncPortFactory;
}

export interface RunningServer {
  readonly server: FastifyInstance;
  readonly app: AtlasApp;
  readonly url: string;
  readonly token: string;
  readonly sync: SyncPort | null;
  close(): Promise<void>;
}

export async function createServer(
  options: ServerOptions = {},
): Promise<Result<RunningServer, AtlasError>> {
  const port = options.port ?? Number(process.env.ATLAS_PORT ?? 4317);
  const host = options.host ?? process.env.ATLAS_BIND ?? '127.0.0.1';

  const opened = AtlasApp.open(options);
  if (isErr(opened)) return opened;
  const app = opened.value;

  // Topics written without their knowledge-graph node (the catalogue importer once did) get one.
  repairTopicNodes(app);

  // Ask the local model server what it has before serving a request. Without this the router
  // has an empty registry and every AI task fails with "no route available" — which is what a
  // missing model and a working one both looked like until now.
  //
  // Failure here is not fatal: Ollama may simply not be running yet, and the application is
  // designed to work without it.
  await discoverModels(app).catch(() => undefined);

  // The background scheduler. Until now `notification`, `reminder` and `ai_job` were tables with
  // nothing behind them, so no alarm ever rang and nothing was ever refreshed on its own
  // schedule. Registration is idempotent, so this re-registers on every start rather than
  // accumulating a second copy of every job.
  defineStandardJobs();
  registerTasks(app);
  const scheduler = new Scheduler(app);
  scheduler.start();

  /*
   * Binding beyond loopback is a deliberate act, and it is what a phone needs.
   *
   * The default is 127.0.0.1: nothing outside this machine can reach the application at all,
   * which is the strongest thing that can be said about a local server. Setting `ATLAS_BIND` to
   * the LAN (or `0.0.0.0`) opens it to the home network so a paired phone can fetch the day and
   * report a trip — and at that moment the addresses of this machine become legitimate `Host`
   * values, which is why they are added here rather than left for the guard to guess.
   *
   * What that exposure buys an attacker on the same network is still nothing: from anywhere but
   * this machine the guard opens only the phone's routes (sealed ticket), the pairing redemption
   * (single-use code) and the phone's own page — never the desk, whose reads carry no token and
   * whose /api/session would otherwise hand the session token to anyone who asked.
   */
  setLanExposure(host, port);

  // Made now, started only once this copy holds the port: a second copy that cannot bind must
  // not sync, push or announce anything.
  const syncPort = options.sync ? options.sync(app) : null;

  const security: SecurityOptions = {
    nearbyAllowed: () => syncPort?.nearby.allowed() ?? false,
    nearbyAuthorize: (request) => {
      const mark = request.headers[NEARBY_REQUEST_HEADER];
      return syncPort?.nearby.authorize(request.method, request.url, typeof mark === 'string' ? mark : undefined) ?? false;
    },
    port,
    // Read at request time: the machine's address can change under a running server.
    get allowLanHosts() {
      return lanAddresses();
    },
    openSeal: (request) => openSeal(app, request),
    // Read at most every few seconds: it is a setting, and every request from the network asks.
    phoneAllowed: (() => {
      let cached: { at: number; allowed: boolean } | null = null;
      return () => {
        if (cached === null || Date.now() - cached.at > 3000) cached = { at: Date.now(), allowed: phoneAccess(app).allowed };
        return cached.allowed;
      };
    })(),
  };

  const limiter = new RateLimiter();
  // Redeeming a pairing code is the only unauthenticated write there is, so it answers to a
  // limiter of its own rather than sharing the general one with every page load.
  const pairingLimiter = new RateLimiter(10, 60_000);
  const sweeper = setInterval(() => {
    limiter.sweep();
    pairingLimiter.sweep();
  }, 60_000);
  sweeper.unref();

  const server = Fastify({
    logger: options.logger ?? false,
    // A study app has no reason to accept megabytes of JSON; a smaller cap is a smaller target.
    bodyLimit: 2 * 1024 * 1024,
    trustProxy: false,
  });

  /*
   * Raw bytes, for one endpoint: a region clipped out of a page.
   *
   * Fastify parses JSON and nothing else by default, so without this the clip body arrives empty.
   * Base64 inside JSON would have been a third larger, would have to be decoded before it could
   * be checked, and would push image data through the body limit set for ordinary requests.
   *
   * The limit here is the server-wide one; the clip route lowers it to a page-sized image, and
   * the service checks the bytes really are a PNG rather than trusting the content type — a
   * client that can post arbitrary bytes under an image type has turned the notes into a file
   * drop.
   */
  server.addContentTypeParser(
    ['image/png', 'image/jpeg', 'application/octet-stream'],
    { parseAs: 'buffer', bodyLimit: 8 * 1024 * 1024 },
    (_request, body, done) => done(null, body),
  );

  // The phone's sealed bodies and answers (see link-seal.ts).
  registerSeal(server);

  server.addHook('onRequest', async (request, reply) => {
    securityHeaders(reply);

    // CORS preflight is refused here, before routing or body parsing, so it can never succeed by
    // accident — with one exception, answered by `applyAppCors`: a packaged phone app asking to
    // use its own routes with its own token. Everything else still gets no CORS headers at all,
    // which is what makes the custom-header token a real barrier.
    if (request.method === 'OPTIONS') {
      return applyAppCors(request, reply)
        ? reply.code(204).send()
        : reply.code(405).header('allow', 'GET, POST, PATCH, DELETE').send();
    }
    applyAppCors(request, reply);

    const verdict = guard(request, security, limiter, pairingLimiter);
    if (!verdict.ok) {
      return reply.code(verdict.status ?? 403).send({ error: 'forbidden', message: verdict.message });
    }
    // The term's notes, grades and files: never into the browser's disk cache, which sits
    // unencrypted in the profile folder whatever the data folder is.
    // Classified as the router reads the path, so "/%61pi/…" is no exception.
    const target = routePath(request.url);
    if (target.startsWith('/api/') || target.startsWith('/mobile/')) reply.header('cache-control', 'no-store');
    return undefined;
  });

  server.setErrorHandler((error: FastifyError, _request, reply) => {
    securityHeaders(reply);
    const status = error.statusCode && error.statusCode >= 400 ? error.statusCode : 500;
    // Internal messages can carry paths and SQL; only echo them for client errors.
    reply.code(status).send({
      error: status >= 500 ? 'internal' : 'bad_request',
      message: status >= 500 ? 'internal error' : error.message,
    });
  });

  server.setNotFoundHandler(async (request, reply) => {
    if (request.url.startsWith('/api/')) {
      return reply.code(404).send({ error: 'not_found', message: 'no such endpoint' });
    }
    // SPA fallback: any non-API path renders the client.
    const clientDir = resolveClientDir(options.clientDir);
    if (clientDir && existsSync(join(clientDir, 'index.html'))) {
      return reply.type('text/html').sendFile('index.html');
    }
    return reply
      .code(404)
      .type('text/html')
      .send(placeholderPage(port));
  });

  // Registered before the routes so the upload endpoint can read a stream. Limits are enforced
  // by the parser, so an oversized upload is refused while it streams rather than after it has
  // been buffered into memory.
  await server.register(fastifyMultipart, {
    limits: { fileSize: 64 * 1024 * 1024, files: 1, fields: 8, fieldSize: 4096 },
  });

  registerRoutes(server, app);
  registerSyncRoutes(server, syncPort);

  const clientDir = resolveClientDir(options.clientDir);
  if (clientDir && existsSync(clientDir)) {
    await server.register(fastifyStatic, { root: clientDir, index: false, wildcard: false });
  }

  /*
   * The phone client, under `/mobile/`.
   *
   * Served from the same machine so that installing it is a matter of opening a link on the home
   * network rather than a store listing, and so the desk and the phone are the same version of
   * the same application. `decorateReply: false` because the desktop's static plugin already
   * added `sendFile` and Fastify refuses the second one.
   */
  const phoneDir = resolvePhoneDir(options.phoneDir);
  if (phoneDir && existsSync(phoneDir)) {
    await server.register(fastifyStatic, {
      root: phoneDir,
      prefix: '/mobile/',
      index: 'index.html',
      decorateReply: false,
      wildcard: false,
    });
  }

  try {
    await server.listen({ port, host });
  } catch (e) {
    app.close();
    return {
      ok: false,
      error: {
        kind: 'storage_failure',
        message: `could not bind ${host}:${port} — is ATLAS already running?`,
        cause: e,
      },
    };
  }

  syncPort?.start();

  return {
    ok: true,
    value: {
      server,
      app,
      url: `http://${host === '0.0.0.0' ? '127.0.0.1' : host}:${port}`,
      token: sessionToken,
      sync: syncPort,
      close: async () => {
        clearInterval(sweeper);
        scheduler.stop();
        await server.close();
        // The last changes go out before the database closes.
        await syncPort?.close().catch(() => undefined);
        app.close();
      },
    },
  };
}

/**
 * Where the built pages are. In the repository they sit beside the source; installed, the core is
 * one bundled file and the window that starts it says where the pages went.
 */
function resolveClientDir(explicit?: string): string | null {
  if (explicit) return resolve(explicit);
  const installed = process.env.ATLAS_CLIENT_DIR?.trim();
  if (installed) return existsSync(installed) ? resolve(installed) : null;
  const here = dirname(fileURLToPath(import.meta.url));
  const candidate = resolve(here, '../../../apps/desktop/dist');
  return existsSync(candidate) ? candidate : null;
}

function resolvePhoneDir(explicit?: string): string | null {
  if (explicit) return resolve(explicit);
  const installed = process.env.ATLAS_PHONE_DIR?.trim();
  if (installed) return existsSync(installed) ? resolve(installed) : null;
  const here = dirname(fileURLToPath(import.meta.url));
  const candidate = resolve(here, '../../../apps/mobile/dist');
  return existsSync(candidate) ? candidate : null;
}

function placeholderPage(port: number): string {
  return `<!doctype html><meta charset="utf-8"><title>ATLAS</title>
<style>body{font:16px system-ui;margin:0;display:grid;place-items:center;height:100vh;background:#0f1115;color:#e6e8ee}
div{max-width:36rem;padding:2rem}code{background:#1a1d26;padding:.2em .45em;border-radius:4px}</style>
<div><h1>ATLAS is running</h1>
<p>The API is live on port ${port}, but the desktop client has not been built yet.</p>
<p>Build it with <code>pnpm ui:build</code>, then reload this page.</p></div>`;
}

export { sessionToken, SESSION_TOKEN_HEADER };
export { bannerLines } from './banner.ts';
export { unlockFromTerminal } from './unlock.ts';
export type { SecurityOptions };
export type { SyncPort, SyncPortFactory, SyncView, SyncSetup, SyncRunView } from './sync-port.ts';
export { NEARBY_REQUEST_HEADER, NEARBY_ANSWER_HEADER } from './sync-port.ts';
