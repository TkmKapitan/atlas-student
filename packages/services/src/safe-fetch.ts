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
    const v6 = ip.toLowerCase();
    if (v6 === '::1' || v6 === '::') return true;
    if (v6.startsWith('fe80') || v6.startsWith('fc') || v6.startsWith('fd')) return true;
    // IPv4 written inside IPv6, which is how a guard gets walked past.
    const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(v6);
    return mapped ? isPrivateAddress(mapped[1] ?? '') : false;
  }
  const parts = ip.split('.').map((p) => Number.parseInt(p, 10));
  if (parts.length !== 4 || parts.some((p) => !Number.isInteger(p))) return true;
  const [a = 0, b = 0] = parts;
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 100 && b >= 64 && b <= 127) return true;
  if (a >= 224) return true;
  return false;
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
  readonly timeoutMs: number;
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

function once(url: URL, options: SafeFetchOptions): Promise<IncomingMessage> {
  return new Promise((resolve, reject) => {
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
    req.on('timeout', () => req.destroy(new FetchRefused('that address did not answer in time', 'timeout')));
    req.on('error', (e: NodeJS.ErrnoException) => {
      if (e instanceof FetchRefused) return reject(e);
      if (e.code === 'EPRIVATE') return reject(new FetchRefused('that address is inside this network, and ATLAS will not fetch it for you', 'private'));
      reject(new FetchRefused('could not reach that address', 'network'));
    });
    req.end();
  });
}

function readBody(res: IncomingMessage, maxBytes: number): Promise<Uint8Array> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    res.on('data', (chunk: Buffer) => {
      total += chunk.length;
      if (total > maxBytes) {
        res.destroy();
        reject(new FetchRefused('that page is too large to read', 'too_large'));
        return;
      }
      chunks.push(chunk);
    });
    res.on('end', () => resolve(new Uint8Array(Buffer.concat(chunks))));
    res.on('error', () => reject(new FetchRefused('could not reach that address', 'network')));
  });
}

/** GET an address chosen by someone else, following redirects one checked hop at a time. Throws `FetchRefused`. */
export async function safeFetch(raw: string, options: SafeFetchOptions): Promise<Fetched> {
  let url = checkUrl(raw);
  const max = options.maxRedirects ?? 5;
  for (let hop = 0; ; hop += 1) {
    const res = await once(url, options);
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
    const bytes = await readBody(res, options.maxBytes);
    const contentType = String(res.headers['content-type'] ?? '').split(';')[0]!.trim();
    return { url: url.href, bytes, contentType };
  }
}
