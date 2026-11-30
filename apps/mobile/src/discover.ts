/**
 * Discover, away from home.
 *
 * At home the desk sweeps every hour and the phone shows what it found. Away from home — on the
 * phone's own mobile data, the desk out of reach — "Look now" runs the same sweep here: the same
 * hosts, the same questions, the same rules for what is kept (they are the kernel's, shared with
 * the desk), using the terms the desk handed over the last time the phone was home. What it finds
 * waits on the phone, with any Keep or Not this decided here, and goes to the desk the next time
 * the phone is home — where it is checked again before anything is written.
 *
 * The requests go through the app's native HTTP rather than the page's `fetch`, because a page
 * may only read answers from sites that allow it (CORS) and a YouTube feed does not. That native
 * door is opened only for the kernel's own list of hosts, over https, without following redirects.
 */

import { fetchable, sweep, FETCH_TIMEOUT_MS, MAX_BODY_BYTES } from '@atlas/kernel/discover';
import { findKey, phone, type DiscoverPlan, type PhoneFind } from './store.ts';
import { deskGet, deskPost } from './link.ts';

interface NativeHttp {
  request(options: {
    url: string;
    method: string;
    headers?: Record<string, string>;
    responseType?: 'text';
    connectTimeout?: number;
    readTimeout?: number;
    disableRedirects?: boolean;
  }): Promise<{ status: number; data: unknown; url?: string }>;
}

function nativeHttp(): NativeHttp | null {
  const capacitor = (globalThis as {
    Capacitor?: { isNativePlatform?: () => boolean; Plugins?: { CapacitorHttp?: NativeHttp } };
  }).Capacitor;
  if (!capacitor?.isNativePlatform?.()) return null;
  return capacitor.Plugins?.CapacitorHttp ?? null;
}

/** Whether this phone can look on its own: the packaged app can; the desk's page in a browser cannot. */
export const canLookAlone = (): boolean => nativeHttp() !== null;

/**
 * The native readTimeout restarts with every byte that arrives, so a host that trickles bytes
 * has no total deadline. The whole request gets one of its own, and a reply that outlives it
 * is dropped like any other failure — the sweep moves on rather than waiting forever.
 */
const TOTAL_TIMEOUT_MS = 20_000;

/** One request for the sweep, through the app's native HTTP, to an allowed host only. */
export async function phoneGet(url: string): Promise<string | null> {
  if (fetchable(url) === null) return null;
  const http = nativeHttp();
  if (!http) return null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const res = await Promise.race([
      http.request({
        url,
        method: 'GET',
        headers: { accept: 'application/json, application/xml, text/xml, */*' },
        responseType: 'text',
        connectTimeout: FETCH_TIMEOUT_MS,
        readTimeout: FETCH_TIMEOUT_MS,
        // A redirect is a host nobody allowed.
        disableRedirects: true,
      }),
      new Promise<null>((resolve) => {
        timer = setTimeout(() => resolve(null), TOTAL_TIMEOUT_MS);
      }),
    ]);
    if (res === null) return null;
    if (res.status < 200 || res.status >= 300) return null;
    if (res.url && fetchable(res.url) === null) return null;
    // The native door hands over the whole body at once; past the kernel's cap it is dropped,
    // not parsed — the same rule the desk's streaming read enforces.
    const text = typeof res.data === 'string' ? res.data : JSON.stringify(res.data ?? null);
    return text.length > MAX_BODY_BYTES ? null : text;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

const pause = (ms: number): Promise<void> => new Promise((done) => setTimeout(done, ms));

/** The desk's terms and what it already has — fetched whenever the phone is home. */
export async function refreshPlan(): Promise<boolean> {
  const result = await deskGet<DiscoverPlan>('/api/mobile/finds/plan');
  if (result.ok && result.value) phone.setPlan(result.value);
  return result.ok;
}

/** "Look now", away from home. */
export async function lookAlone(): Promise<{ ok: boolean; line: string }> {
  const plan = phone.get().discover.plan;
  if (!plan) {
    return { ok: false, line: 'Open Discover once at home first, so the phone knows what your courses are about.' };
  }
  if (!canLookAlone()) return { ok: false, line: 'Looking without the desk needs the ATLAS app.' };

  const now = new Date().toISOString();
  const result = await sweep(plan.courses, { get: phoneGet, pause }, { now, rotate: Math.floor(Date.now() / 3_600_000) });
  if (result.fetched > 0 && result.found === 0) {
    return { ok: false, line: 'Nothing answered — is the phone online?' };
  }

  const known = new Set(plan.known);
  for (const f of phone.get().discover.finds) {
    known.add(findKey(f));
    known.add(f.url);
  }
  const fresh: PhoneFind[] = [];
  for (const f of result.finds) {
    if (known.has(findKey(f)) || known.has(f.url)) continue;
    known.add(findKey(f));
    known.add(f.url);
    fresh.push({ ...f, summary: f.summary === null ? null : f.summary.slice(0, 400), foundAt: now });
  }

  const line =
    fresh.length === 0
      ? `Looked in ${result.fetched} places from the phone — nothing new.`
      : `${fresh.length} new thing${fresh.length === 1 ? '' : 's'} — looked in ${result.fetched} places from the phone.`;
  phone.addFinds(fresh, line);
  return { ok: true, line };
}

/**
 * Hand the desk what was found and decided away from home, then fetch the terms again. Called
 * whenever the phone reaches the desk; silent when there is nothing to send.
 */
export async function flushDiscover(): Promise<string | null> {
  const { finds, decisions } = phone.get().discover;
  const batch = finds.slice(0, 150);
  const decided = Object.entries(decisions).slice(0, 300);
  let line: string | null = null;

  if (batch.length > 0 || decided.length > 0) {
    const result = await deskPost<{ added: number; kept: number; hidden: number; refused: number }>('/api/mobile/finds/import', {
      finds: batch.map((f) => ({
        provider: f.provider,
        externalId: f.externalId,
        url: f.url,
        title: f.title,
        author: f.author,
        summary: f.summary,
        published: f.published,
        ...(f.decision ? { decision: f.decision } : {}),
      })),
      decisions: decided.map(([id, decision]) => ({ id, decision })),
    });
    if (!result.ok || !result.value) return null;
    phone.settleDiscover(batch.map(findKey), decided.map(([id]) => id));
    const { added, kept, hidden } = result.value;
    line = `Handed to the desk: ${added} found away, ${kept} kept, ${hidden} hidden.`;
  }

  await refreshPlan();
  return line;
}
