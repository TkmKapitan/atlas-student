/**
 * Talking to the desk, when the desk is there.
 *
 * Every call here can fail, and failing is normal rather than exceptional: the machine is at home
 * and the phone is on a bus. So nothing throws into the interface — each function returns what
 * happened, the store records it, and the screen says when it last managed to speak to the desk
 * instead of pretending the plan on it is fresh.
 *
 * Every call to a paired desk is sealed (see `seal.ts`): a ticket made for that one request, the
 * body sealed to it, and an answer that opens only if the paired desk wrote it. The token itself
 * never leaves the phone.
 */

import { phone, type Bundle, type PairedDesk, type QueuedTrip } from './store.ts';
import { canSeal, hmacHex, linkKeys, newNonce, openReply, sealRequest, sha256Hex, startPairing, SEAL_HEADER, SEALED_TYPE } from './seal.ts';
import { readCapped } from './read-capped.ts';

/** Long enough for a slow home network, short enough that a dead desk is not a hung screen. */
const TIMEOUT_MS = 8000;

/** The seal is checked after the bytes arrive, so the bytes themselves need a limit (see read-capped.ts). */
const MAX_REPLY_BYTES = 32 * 1024 * 1024;
/** The PDF route brings whole files back; large, but not without end. */
const MAX_LARGE_REPLY_BYTES = 200 * 1024 * 1024;

export interface Outcome<T> {
  readonly ok: boolean;
  readonly value: T | null;
  readonly message: string;
}

export const unreachable = (message: string): boolean => /could not reach|did not answer/.test(message);

/**
 * On mobile data the desk is not there — it is on the home Wi-Fi — so nothing is tried: a request
 * to a home address over mobile data only hangs until it times out. Chrome's WebView says which
 * network is in use; where it does not, the phone simply tries.
 */
export function onMobileData(): boolean {
  const connection = (navigator as { connection?: { type?: string } }).connection;
  return connection?.type === 'cellular';
}

export interface CallInit {
  readonly method?: 'GET' | 'POST';
  readonly json?: unknown;
  readonly bytes?: Uint8Array<ArrayBuffer>;
  /** A photo's file name, sealed inside the ticket. */
  readonly name?: string;
  readonly timeoutMs?: number;
  /** The most of a reply kept in memory; past it the call fails like a network error. */
  readonly maxBytes?: number;
}

/** The last search for a moved desk. Searching is a sweep of the network; once in a while is enough. */
let lastSearch = 0;
const SEARCH_EVERY_MS = 10 * 60_000;

/**
 * One call to the desk, and — when a paired desk does not answer at its address — one search for
 * where it went (`findDesk`) and one retry there. The desk's address changes whenever the router
 * hands the computer a new one; the phone should not stop working because of that.
 */
async function call<T>(desk: { url: string; token?: string }, path: string, init: CallInit = {}): Promise<Outcome<T>> {
  if (onMobileData()) {
    if (desk.token) phone.setLink('away', 'on mobile data');
    return { ok: false, value: null, message: 'could not reach the desk — on mobile data' };
  }
  const first = await callOnce<T>(desk, path, init);
  if (desk.token) noteLink(first);
  if (first.ok || !desk.token || !unreachable(first.message)) return first;
  if (Date.now() - lastSearch < SEARCH_EVERY_MS) return first;
  lastSearch = Date.now();
  const moved = await findDesk(desk.url, desk.token);
  if (!moved || moved === desk.url.replace(/\/+$/, '')) return first;
  const stored = phone.get().desk;
  if (stored && stored.token === desk.token) phone.setDesk({ ...stored, url: moved });
  const again = await callOnce<T>({ ...desk, url: moved }, path, init);
  noteLink(again);
  return again;
}

/** The connected light follows every answer from the desk. */
function noteLink(outcome: Outcome<unknown>): void {
  if (outcome.ok) phone.setLink('home');
  else if (unreachable(outcome.message)) phone.setLink('away', outcome.message);
  else if (/not paired|from your desk|without sealing|cannot encrypt/.test(outcome.message)) phone.setLink('trouble', outcome.message);
}

async function callOnce<T>(desk: { url: string; token?: string }, path: string, init: CallInit = {}): Promise<Outcome<T>> {
  const method = init.method ?? (init.json !== undefined || init.bytes ? 'POST' : 'GET');
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), init.timeoutMs ?? TIMEOUT_MS);

  try {
    const headers: Record<string, string> = {};
    let body: Uint8Array<ArrayBuffer> | string | undefined;
    let open: ((status: number, bytes: Uint8Array<ArrayBuffer>) => Promise<string | null>) | null = null;

    if (desk.token) {
      if (!canSeal()) {
        return { ok: false, value: null, message: 'this page cannot encrypt — use the ATLAS app on the phone' };
      }
      const keys = await linkKeys(desk.token);
      const sealed = await sealRequest(keys, method, path, {
        ...(init.json !== undefined ? { json: init.json } : {}),
        ...(init.bytes ? { bytes: init.bytes } : {}),
        ...(init.name ? { name: init.name } : {}),
      });
      headers[SEAL_HEADER] = sealed.header;
      if (sealed.body) {
        headers['content-type'] = SEALED_TYPE;
        body = sealed.body;
      }
      open = (status, bytes) => openReply(keys, sealed.nonce, status, bytes);
    } else if (init.json !== undefined) {
      headers['content-type'] = 'application/json';
      body = JSON.stringify(init.json);
    }

    const response = await fetch(`${desk.url.replace(/\/+$/, '')}${path}`, {
      method,
      signal: controller.signal,
      headers,
      ...(body !== undefined ? { body } : {}),
    });

    const bytes = await readCapped(response, init.maxBytes ?? MAX_REPLY_BYTES);
    const sealedAnswer = (response.headers.get('content-type') ?? '').startsWith(SEALED_TYPE);
    let text: string;
    if (open && sealedAnswer) {
      const opened = await open(response.status, bytes);
      // Something answered at the desk's address, but not the desk this phone paired with.
      if (opened === null) return { ok: false, value: null, message: 'that answer did not come from your desk' };
      text = opened;
    } else if (open && response.ok) {
      return { ok: false, value: null, message: 'the desk answered without sealing — update ATLAS on the computer' };
    } else {
      text = new TextDecoder().decode(bytes);
    }

    let parsed: unknown = null;
    try {
      parsed = text.length > 0 ? JSON.parse(text) : null;
    } catch {
      parsed = null;
    }

    if (!response.ok) {
      const message =
        typeof parsed === 'object' && parsed !== null && 'message' in parsed
          ? String((parsed as { message: unknown }).message)
          : `the desk said ${response.status}`;
      return { ok: false, value: null, message };
    }

    return { ok: true, value: parsed as T, message: 'ok' };
  } catch (error) {
    // Offline, wrong address, desk asleep — all the same thing from here, and all worth saying
    // plainly rather than as a stack trace.
    const message =
      error instanceof DOMException && error.name === 'AbortError'
        ? 'the desk did not answer in time'
        : 'could not reach the desk';
    return { ok: false, value: null, message };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * What the student typed, as an address the phone can fetch: "192.168.1.50" and
 * "192.168.1.50:4317/mobile/" both become "http://192.168.1.50:4317". Without a scheme, fetch
 * treats the address as a path inside the app itself and never leaves the phone.
 */
export function normaliseDeskUrl(raw: string): string {
  let text = raw.trim().replace(/\s+/g, '');
  if (text.length === 0) return text;
  if (!/^https?:\/\//i.test(text)) text = `http://${text}`;
  try {
    const url = new URL(text);
    const port = url.port || (url.protocol === 'http:' ? '4317' : '');
    return `${url.protocol}//${url.hostname}${port ? `:${port}` : ''}`;
  } catch {
    return text;
  }
}

// --- finding a desk that moved ------------------------------------------------------------

const DESK_PORT = '4317';
const HELLO_TIMEOUT_MS = 1500;
/** A hello is a few hundred bytes. This one goes to strangers, so its reply is capped like every other (see read-capped.ts). */
const HELLO_MAX_BYTES = 64 * 1024;
const SCAN_WORKERS = 24;

/** Ask one address whether it is an ATLAS desk; its proofs if so. */
async function hello(base: string, nonce: string, signal: AbortSignal): Promise<string[] | null> {
  try {
    const response = await fetch(`${base}/api/pair/hello?nonce=${nonce}`, { signal });
    if (!response.ok) return null;
    const bytes = await readCapped(response, HELLO_MAX_BYTES);
    const body = JSON.parse(new TextDecoder().decode(bytes)) as { atlas?: unknown; proofs?: unknown };
    return body.atlas === 1 && Array.isArray(body.proofs) ? body.proofs.map(String) : null;
  } catch {
    return null;
  }
}

/**
 * Find the desk on the network it was last seen on: every address of that /24, nearest the old
 * one first, asked "is this ATLAS?". With a token, only the desk that proves it holds this
 * phone's token (HMAC of its hash under a fresh nonce) counts — nothing secret is sent to find
 * it. Without one (pairing), the first ATLAS that answers.
 */
export async function findDesk(lastUrl: string, token: string | null): Promise<string | null> {
  let url: URL;
  try {
    url = new URL(normaliseDeskUrl(lastUrl));
  } catch {
    return null;
  }
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(url.hostname);
  if (!m) return null;
  const prefix = `${m[1]}.${m[2]}.${m[3]}.`;
  const last = Number(m[4]);
  const port = url.port || DESK_PORT;
  const order = Array.from({ length: 254 }, (_, i) => i + 1).sort((a, b) => Math.abs(a - last) - Math.abs(b - last));

  const nonce = newNonce();
  const mine = token ? await hmacHex(await sha256Hex(token), nonce) : null;
  const stop = new AbortController();
  let found: string | null = null;
  let next = 0;

  const worker = async (): Promise<void> => {
    while (found === null && next < order.length) {
      const base = `${url.protocol}//${prefix}${order[next++]}:${port}`;
      const attempt = new AbortController();
      const timer = setTimeout(() => attempt.abort(), HELLO_TIMEOUT_MS);
      const onStop = () => attempt.abort();
      stop.signal.addEventListener('abort', onStop);
      const proofs = await hello(base, nonce, attempt.signal);
      clearTimeout(timer);
      stop.signal.removeEventListener('abort', onStop);
      if (proofs && (mine === null || proofs.includes(mine)) && found === null) {
        found = base;
        stop.abort();
      }
    }
  };
  await Promise.all(Array.from({ length: SCAN_WORKERS }, worker));
  return found;
}

/** Redeem a pairing code shown on the desktop. */
export async function pair(
  rawUrl: string,
  code: string,
  name: string,
): Promise<Outcome<PairedDesk>> {
  let url = normaliseDeskUrl(rawUrl);
  if (/^https?:\/\/(127\.|localhost)/i.test(url)) {
    return {
      ok: false,
      value: null,
      message: `${url} is this phone itself, not the computer. Use the address the desktop's Phone screen shows (http://192.168.…:4317).`,
    };
  }
  if (!canSeal()) {
    return { ok: false, value: null, message: 'Pairing needs the ATLAS app on the phone: this page cannot encrypt.' };
  }
  // A key pair for this pairing alone, and a proof of the code — the code itself is not sent.
  const exchange = await startPairing(code);
  type Granted = { deskPub: string; confirm: string; device: { name: string }; serverTime: string };
  const redeem = (at: string) =>
    call<Granted>({ url: at }, '/api/pair', { method: 'POST', json: { proof: exchange.proof, pub: exchange.pub, name } });
  let result = await redeem(url);
  // The address was typed from somewhere that may be out of date: look for the desk nearby.
  if (!result.ok && unreachable(result.message)) {
    const found = await findDesk(url, null);
    if (found && found !== url) {
      url = found;
      result = await redeem(url);
    }
  }
  if (!result.ok || !result.value) {
    return {
      ok: false,
      value: null,
      message: unreachable(result.message)
        ? `${result.message} at ${url}, and no ATLAS answered anywhere else on that network. Check that the phone is on the same Wi-Fi as the computer (not mobile data), that ATLAS is running there, and the address on the desktop's Phone screen.`
        : result.message,
    };
  }

  // Each side works the token out; the desk's confirmation proves it knew the code too.
  const token = await exchange.finish(result.value.deskPub, result.value.confirm);
  if (token === null) {
    return {
      ok: false,
      value: null,
      message: 'Something answered, but it could not prove it is the desk showing that code. Show a new code on the computer and pair again.',
    };
  }

  const desk: PairedDesk = {
    url: url.replace(/\/+$/, ''),
    token,
    deviceName: result.value.device.name,
    pairedAt: new Date().toISOString(),
  };
  phone.setDesk(desk);
  return { ok: true, value: desk, message: 'paired' };
}

/**
 * Fetch the day, and hand over anything queued in the same trip to the desk.
 *
 * One exchange rather than two, because the phone is often reachable for a few seconds — walking
 * past the front door, the moment Wi-Fi connects — and two round trips is one more chance to be cut off
 * between them. When there is nothing queued it is a plain fetch.
 */
export async function sync(): Promise<Outcome<Bundle>> {
  const state = phone.get();
  const desk = state.desk;
  const at = new Date().toISOString();

  if (!desk) {
    phone.noteSync(false, 'not paired with a desk yet', at);
    return { ok: false, value: null, message: 'not paired with a desk yet' };
  }

  const queued = state.queue;

  const result = queued.length
    ? await call<{ outcomes: { clientRef: string; state: string; message: string | null }[]; bundle: Bundle }>(
        desk,
        '/api/mobile/reports',
        { method: 'POST', json: { reports: queued.map(toReport) } },
      )
    : await call<Bundle>(desk, '/api/mobile/bundle');

  if (!result.ok || !result.value) {
    phone.noteSync(false, result.message, at);
    return { ok: false, value: null, message: result.message };
  }

  let bundle: Bundle;
  let message = 'up to date';

  if ('bundle' in result.value) {
    const { outcomes, bundle: fresh } = result.value as {
      outcomes: { clientRef: string; state: string; message: string | null }[];
      bundle: Bundle;
    };
    bundle = fresh;

    // Recorded and duplicate both mean the desk has it. Refused means it never will: the trip is
    // malformed, and keeping it in the queue would mean retrying it every morning forever.
    phone.settle(outcomes.map((outcome) => outcome.clientRef));

    const refused = outcomes.filter((outcome) => outcome.state === 'refused');
    const sent = outcomes.length - refused.length;
    message = refused.length
      ? `${sent} sent, ${refused.length} refused: ${refused[0]?.message ?? 'no reason given'}`
      : `${sent} trip${sent === 1 ? '' : 's'} sent`;
  } else {
    bundle = result.value;
  }

  phone.setBundle(bundle, at);

  // Notices dismissed while away from the network. Sent after the bundle rather than before,
  // because the bundle is the thing the morning depends on: if only one of the two exchanges
  // gets through, it should be the one that matters. A repeat costs nothing — marking something
  // read twice is the same as marking it read once, which is what makes this safe on a queue.
  await flushRead(desk);

  phone.noteSync(true, message, at);
  return { ok: true, value: bundle, message };
}

/** Tell the desk what has already been dealt with here. Silent on failure: it will keep. */
async function flushRead(desk: PairedDesk): Promise<void> {
  const ids = phone.get().readQueue.slice(0, 100);
  if (ids.length === 0) return;

  const result = await call<{ changed: number }>(desk, '/api/mobile/notifications/read', { method: 'POST', json: { ids } });
  if (result.ok) phone.settleNotices(ids);
}

/**
 * One of the desk's screens, live: the calendar, the courses, Discover. Each answer is also kept
 * on the phone under `cacheKey`, so the screen still shows the last thing heard when the desk is
 * out of reach — with how old it is.
 */
export async function deskGet<T>(path: string, cacheKey?: string): Promise<Outcome<T>> {
  const desk = phone.get().desk;
  if (!desk) return { ok: false, value: null, message: 'not paired with a desk yet' };
  const result = await call<T>(desk, path);
  if (result.ok && result.value !== null && cacheKey) phone.setCache(cacheKey, result.value);
  return result;
}

/** A photo (or a friend's share file) to one of the desk's routes, sealed like everything else. */
export async function deskBytes<T>(path: string, bytes: Uint8Array<ArrayBuffer>, name: string, timeoutMs: number = UPLOAD_TIMEOUT_MS): Promise<Outcome<T>> {
  const desk = phone.get().desk;
  if (!desk) return { ok: false, value: null, message: 'not paired with a desk yet' };
  return call<T>(desk, path, { method: 'POST', bytes, name, timeoutMs });
}

/** A GET that may bring a whole file back (a PDF to read): given longer than the usual answer. */
export async function deskGetLarge<T>(path: string): Promise<Outcome<T>> {
  const desk = phone.get().desk;
  if (!desk) return { ok: false, value: null, message: 'not paired with a desk yet' };
  return call<T>(desk, path, { method: 'GET', timeoutMs: 180_000, maxBytes: MAX_LARGE_REPLY_BYTES });
}

/** A POST whose answer may carry a whole file (a share made for a friend): given longer, and more room. */
export async function deskPostLarge<T>(path: string, body: unknown = {}): Promise<Outcome<T>> {
  const desk = phone.get().desk;
  if (!desk) return { ok: false, value: null, message: 'not paired with a desk yet' };
  return call<T>(desk, path, { method: 'POST', json: body, timeoutMs: 180_000, maxBytes: MAX_LARGE_REPLY_BYTES });
}

export async function deskPost<T>(path: string, body: unknown = {}): Promise<Outcome<T>> {
  const desk = phone.get().desk;
  if (!desk) return { ok: false, value: null, message: 'not paired with a desk yet' };
  return call<T>(desk, path, { method: 'POST', json: body });
}

/** Is the desk answering at all? Used by the setup screen, where the answer is the whole point. */
export async function ping(url: string, token: string, timeoutMs = TIMEOUT_MS): Promise<Outcome<{ device: string | null }>> {
  const result = await call<{ device: string | null; serverTime: string }>({ url, token }, '/api/mobile/ping', { timeoutMs });
  return {
    ok: result.ok,
    value: result.value ? { device: result.value.device } : null,
    message: result.ok ? 'the desk is there' : result.message,
  };
}

export function toReport(trip: QueuedTrip) {
  return {
    clientRef: trip.clientRef,
    travelledOn: trip.travelledOn,
    direction: trip.direction,
    leftAtMinute: trip.leftAtMinute,
    arrivedAtMinute: trip.arrivedAtMinute,
    reachedStopMinute: trip.reachedStopMinute,
    boardedMinute: trip.boardedMinute,
    boardedStopId: trip.boardedStopId,
    boardedLine: trip.boardedLine,
    transferStopId: trip.transferStopId,
    alightedStopId: trip.alightedStopId,
    transfers: trip.transfers,
    firstAlightMinute: trip.firstAlightMinute ?? null,
    firstAlightStopId: trip.firstAlightStopId ?? null,
    secondReachedMinute: trip.secondReachedMinute ?? null,
    secondBoardedMinute: trip.secondBoardedMinute ?? null,
    secondBoardedStopId: trip.secondBoardedStopId ?? null,
    secondLine: trip.secondLine ?? null,
    finalAlightMinute: trip.finalAlightMinute ?? null,
    note: trip.note,
  };
}

/** Long enough to push a few full-size photos over home Wi-Fi. */
const UPLOAD_TIMEOUT_MS = 90_000;

/**
 * Send photos just taken to the desk's pile.
 *
 * The desk reads them in the background, works out which lecture they came from by the time on
 * the photo, and files them by course and week — so all the phone does is hand them over, one
 * sealed photo at a time. The answer says how many were taken and nothing else; the phone has no
 * business reading the pile.
 */
export async function snap(files: readonly File[]): Promise<Outcome<{ queued: number; line: string }>> {
  const paired = phone.get().desk;
  if (!paired) return { ok: false, value: null, message: 'not paired with a desk yet' };
  // Find the desk first — it may have moved to a new address — rather than time out mid-upload.
  const there = await call(paired, '/api/mobile/ping');
  if (!there.ok && unreachable(there.message)) {
    return { ok: false, value: null, message: 'could not reach the desk — send them when you are home' };
  }
  const desk = phone.get().desk ?? paired;

  let queued = 0;
  const problems: string[] = [];
  for (const file of files) {
    const bytes = new Uint8Array(await file.arrayBuffer());
    const result = await callOnce<{ queued: number; line: string }>(desk, '/api/mobile/captures', {
      method: 'POST',
      bytes,
      name: file.name || 'photo.jpg',
      timeoutMs: UPLOAD_TIMEOUT_MS,
    });
    if (result.ok && result.value) {
      queued += result.value.queued;
    } else {
      problems.push(`${file.name || 'photo'}: ${result.message}`);
      if (unreachable(result.message)) break;
    }
  }

  if (queued === 0) return { ok: false, value: null, message: problems[0] ?? 'nothing was sent' };
  const line = problems.length > 0 ? `${queued} sent; not sent — ${problems.join('; ')}` : `${queued} sent.`;
  return { ok: true, value: { queued, line }, message: 'sent' };
}
