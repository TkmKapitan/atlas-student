/**
 * Fetching an address someone else chose — a pasted link, a feed's enclosure, a portal's download.
 *
 * Checking the address before the request is not enough, for two reasons this file exists to
 * close. A public page can **redirect** to `http://127.0.0.1:4317/…` or to the router, and a
 * platform fetch follows it without asking again. And a name can **resolve twice**: public when
 * checked, private a second later when the request connects (DNS rebinding). So here:
 *
 * - every hop of a redirect is a new address, checked again (scheme, credentials, where it points);
 * - the check runs *inside the connection*: the request's own name lookup refuses a private
 *   address, so what was checked is what is connected to;
 * - the body is read as it arrives and abandoned past the byte limit, rather than read whole and
 *   measured afterwards.
 */

import { request as httpRequest, type IncomingMessage } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { lookup as dnsLookup, type LookupAddress } from 'node:dns';
import { isIP } from 'node:net';

/** Addresses that must never be fetched on the student's behalf: loopback, private ranges, link-local (cloud metadata), CGNAT, multicast. */
export function isPrivateAddress(ip: string): boolean {
  if (isIP(ip) === 6) {
    const bytes = ipv6Bytes(ip);
    if (!bytes) return true;
    const zero = (from: number, to: number) => bytes.slice(from, to).every((x) => x === 0);
    // IPv4 inside IPv6 — mapped (::ffff:a.b.c.d), compatible (::a.b.c.d) and NAT64 (64:ff9b::a.b.c.d),
    // in whatever notation the URL parser rewrote it to — is judged as the IPv4 it carries.
    const embedded =
      (zero(0, 10) && bytes[10] === 0xff && bytes[11] === 0xff) ||
      (zero(0, 8) && bytes[8] === 0xff && bytes[9] === 0xff && zero(10, 12)) || // ::ffff:0:0/96, IPv4-translated
      (zero(0, 12) && !zero(12, 16)) ||
      (bytes[0] === 0x00 && bytes[1] === 0x64 && bytes[2] === 0xff && bytes[3] === 0x9b && (zero(4, 12) || (bytes[4] === 0x00 && bytes[5] === 0x01)));
    if (embedded) return isPrivateAddress(bytes.slice(12, 16).join('.'));
    // 6to4 (2002::/16) carries an IPv4 in its next four bytes.
    if (bytes[0] === 0x20 && bytes[1] === 0x02) return isPrivateAddress(bytes.slice(2, 6).join('.'));
    if (zero(0, 15) && (bytes[15] === 0 || bytes[15] === 1)) return true; // :: and ::1
    const first = bytes[0]!;
    const second = bytes[1]!;
    if (first === 0xfe && (second & 0xc0) === 0x80) return true; // fe80::/10 link-local
    if (first === 0xfe && (second & 0xc0) === 0xc0) return true; // fec0::/10 site-local
    if ((first & 0xfe) === 0xfc) return true; // fc00::/7 unique local
    if (first === 0xff) return true; // ff00::/8 multicast
    return false;
  }
  const parts = ip.split('.').map((p) => Number.parseInt(p, 10));
  if (parts.length !== 4 || parts.some((p) => !Number.isInteger(p))) return true;
  const [a = 0, b = 0] = parts;
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 100 && b >= 64 && b <= 127) return true;
  if (a === 198 && (b === 18 || b === 19)) return true; // benchmarking
  if (a === 192 && b === 0 && parts[2] === 0) return true; // IETF protocol assignments
  if (a >= 224) return true;
  return false;
}

/** An IPv6 address as its sixteen bytes, or null when it is not one. */
function ipv6Bytes(ip: string): number[] | null {
  let text = ip.toLowerCase().replace(/^\[|\]$/g, '');
  const zone = text.indexOf('%');
  if (zone >= 0) text = text.slice(0, zone);
  // A trailing dotted IPv4 counts as the last two groups.
  const dotted = /(\d+)\.(\d+)\.(\d+)\.(\d+)$/.exec(text);
  if (dotted) {
    const parts = dotted.slice(1).map(Number);
    if (parts.some((n) => n > 255)) return null;
    text = text.slice(0, dotted.index) + ((parts[0]! << 8) | parts[1]!).toString(16) + ':' + ((parts[2]! << 8) | parts[3]!).toString(16);
  }
  const halves = text.split('::');
  if (halves.length > 2) return null;
  const head = halves[0] ? halves[0].split(':') : [];
  const tail = halves.length === 2 && halves[1] ? halves[1].split(':') : [];
  const missing = 8 - head.length - tail.length;
  if (halves.length === 1 ? missing !== 0 : missing < 1) return null;
  const groups = [...head, ...Array<string>(halves.length === 2 ? missing : 0).fill('0'), ...tail];
  const bytes: number[] = [];
  for (const g of groups) {
    if (!/^[0-9a-f]{1,4}$/.test(g)) return null;
    const v = Number.parseInt(g, 16);
    bytes.push(v >> 8, v & 0xff);
  }
  return bytes.length === 16 ? bytes : null;
}

export type RefusalReason = 'private' | 'scheme' | 'credentials' | 'redirects' | 'too_large' | 'status' | 'timeout' | 'network';

export class FetchRefused extends Error {
  readonly reason: RefusalReason;
  readonly status: number | undefined;
  constructor(message: string, reason: RefusalReason, status?: number) {
    super(message);
    this.reason = reason;
    this.status = status;
  }
}

/** The connection's own name lookup, refusing a private answer — so the address checked is the one connected to. */
function guardedLookup(
  hostname: string,
  options: { all?: boolean; family?: number } | number,
  callback: (error: NodeJS.ErrnoException | null, address?: string | LookupAddress[], family?: number) => void,
): void {
  const opts = typeof options === 'number' ? { family: options } : options;
  dnsLookup(hostname, { family: opts.family ?? 0, all: true }, (error, addresses) => {
    if (error) return callback(error);
    const list = addresses as LookupAddress[];
    if (list.length === 0) return callback(Object.assign(new Error('that address does not resolve'), { code: 'ENOTFOUND' }));
    if (list.some((a) => isPrivateAddress(a.address))) {
      return callback(Object.assign(new Error('private address'), { code: 'EPRIVATE' }));
    }
    if (opts.all) return callback(null, list);
    return callback(null, list[0]!.address, list[0]!.family);
  });
}

export interface Fetched {
  readonly url: string;
  readonly bytes: Uint8Array;
  readonly contentType: string;
}

export interface SafeFetchOptions {
  readonly maxBytes: number;
  /** How long the other end may stay silent. */
  readonly timeoutMs: number;
  /** How long the whole fetch may take, redirects and body included. Five silences by default. */
  readonly deadlineMs?: number;
  readonly accept?: string;
  readonly maxRedirects?: number;
}

function checkUrl(raw: string): URL {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new FetchRefused('that is not an address', 'scheme');
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') throw new FetchRefused('only http and https addresses can be read', 'scheme');
  if (url.username.length > 0 || url.password.length > 0) throw new FetchRefused('an address with credentials in it will not be fetched', 'credentials');
  const host = url.hostname.replace(/^\[|\]$/g, '');
  if (isIP(host) !== 0 && isPrivateAddress(host)) {
    throw new FetchRefused('that address is inside this network, and ATLAS will not fetch it for you', 'private');
  }
  return url;
}

const tooSlow = (): FetchRefused => new FetchRefused('that address did not answer in time', 'timeout');

function once(url: URL, options: SafeFetchOptions, deadline: AbortSignal): Promise<IncomingMessage> {
  return new Promise((resolve, reject) => {
    if (deadline.aborted) return reject(tooSlow());
    const send = url.protocol === 'https:' ? httpsRequest : httpRequest;
    const req = send(
      url,
      {
        method: 'GET',
        lookup: guardedLookup as never,
        headers: { accept: options.accept ?? '*/*', 'user-agent': 'ATLAS (study assistant)' },
        timeout: options.timeoutMs,
      },
      resolve,
    );
    const onDeadline = (): void => {
      req.destroy(tooSlow());
    };
    deadline.addEventListener('abort', onDeadline, { once: true });
    req.on('close', () => deadline.removeEventListener('abort', onDeadline));
    req.on('timeout', () => req.destroy(tooSlow()));
    req.on('error', (e: NodeJS.ErrnoException) => {
      if (e instanceof FetchRefused) return reject(e);
      if (e.code === 'EPRIVATE') return reject(new FetchRefused('that address is inside this network, and ATLAS will not fetch it for you', 'private'));
      reject(new FetchRefused('could not reach that address', 'network'));
    });
    req.end();
  });
}

function readBody(res: IncomingMessage, maxBytes: number, deadline: AbortSignal): Promise<Uint8Array> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    let settled = false;
    const fail = (e: FetchRefused): void => {
      if (settled) return;
      settled = true;
      deadline.removeEventListener('abort', onDeadline);
      res.destroy();
      reject(e);
    };
    const onDeadline = (): void => fail(tooSlow());
    if (deadline.aborted) return fail(tooSlow());
    deadline.addEventListener('abort', onDeadline, { once: true });
    res.on('data', (chunk: Buffer) => {
      total += chunk.length;
      if (total > maxBytes) return fail(new FetchRefused('that page is too large to read', 'too_large'));
      chunks.push(chunk);
    });
    res.on('end', () => {
      if (settled) return;
      settled = true;
      deadline.removeEventListener('abort', onDeadline);
      resolve(new Uint8Array(Buffer.concat(chunks)));
    });
    res.on('error', () => fail(new FetchRefused('could not reach that address', 'network')));
    // Cut off without an error (the socket simply closed): not a page, and not a wait forever.
    res.on('close', () => fail(new FetchRefused('could not reach that address', 'network')));
  });
}

/**
 * A fetch() answer's body, read with a ceiling as it arrives: past `maxBytes` the stream is
 * cancelled and null is returned. `arrayBuffer()` and then a size check would already have read
 * whatever a host chose to send.
 */
export async function readCapped(response: Response, maxBytes: number): Promise<Uint8Array | null> {
  const declared = Number(response.headers.get('content-length') ?? NaN);
  if (Number.isFinite(declared) && declared > maxBytes) {
    await response.body?.cancel().catch(() => undefined);
    return null;
  }
  if (response.body === null) return new Uint8Array(0);
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel().catch(() => undefined);
      return null;
    }
    chunks.push(value);
  }
  const out = new Uint8Array(total);
  let at = 0;
  for (const chunk of chunks) {
    out.set(chunk, at);
    at += chunk.byteLength;
  }
  return out;
}

/** GET an address chosen by someone else, following redirects one checked hop at a time. Throws `FetchRefused`. */
export async function safeFetch(raw: string, options: SafeFetchOptions): Promise<Fetched> {
  let url = checkUrl(raw);
  const max = options.maxRedirects ?? 5;
  const clock = new AbortController();
  const timer = setTimeout(() => clock.abort(), options.deadlineMs ?? options.timeoutMs * 5);
  timer.unref?.();
  try {
    return await follow(url, options, max, clock.signal);
  } finally {
    clearTimeout(timer);
  }
}

async function follow(start: URL, options: SafeFetchOptions, max: number, deadline: AbortSignal): Promise<Fetched> {
  let url = start;
  for (let hop = 0; ; hop += 1) {
    const res = await once(url, options, deadline);
    const status = res.statusCode ?? 0;
    if (status >= 300 && status < 400 && res.headers.location) {
      res.resume();
      if (hop >= max) throw new FetchRefused('that address redirects too many times', 'redirects');
      url = checkUrl(new URL(res.headers.location, url).href);
      continue;
    }
    if (status < 200 || status >= 300) {
      res.resume();
      throw new FetchRefused(`that address answered ${status}`, 'status', status);
    }
    const declared = Number(res.headers['content-length'] ?? NaN);
    if (Number.isFinite(declared) && declared > options.maxBytes) {
      res.destroy();
      throw new FetchRefused('that page is too large to read', 'too_large');
    }
    const bytes = await readBody(res, options.maxBytes, deadline);
    const contentType = String(res.headers['content-type'] ?? '').split(';')[0]!.trim();
    return { url: url.href, bytes, contentType };
  }
}
