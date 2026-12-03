/**
 * The AI on the phone, away from the desk.
 *
 * When the student lets a key travel (the desk's AI screen, "The phone on its own"), the desk hands
 * it over sealed, with the month's money left under the spending limit. The phone then runs the
 * desk's own AI layer — the same orchestrator, router, budget and providers (packages/ai) — with
 * every request sent through the app's native HTTP, so a provider's web rules (CORS) do not stand
 * in the way and nothing but the provider sees it. The prompts are the desk's too
 * (services/away-tasks.ts).
 *
 * Every call is noted here and handed to the desk when the phone is home, where it is counted
 * against the same monthly limit. A key the desk no longer lists is forgotten at the next visit.
 */

import { Orchestrator, MemoryCache, type CallRecord } from '../../../packages/ai/src/orchestrator.ts';
import { ProviderRegistry } from '../../../packages/ai/src/registry.ts';
import { BudgetGovernor } from '../../../packages/ai/src/budget.ts';
import { OpenRouterProvider } from '../../../packages/ai/src/providers/openrouter.ts';
import { OpenAICompatibleProvider } from '../../../packages/ai/src/providers/openai-compatible.ts';
import type { AiTask } from '../../../packages/contracts/src/index.ts';
import type { PhoneAiConfigView } from '../../desktop/src/api.ts';
import { deskGet, deskPost } from './link.ts';

const CONFIG_KEY = 'atlas.phone.ai.v1';
const USAGE_KEY = 'atlas.phone.ai.usage.v1';
/** The phone keeps at most this many unreported calls; past it, the oldest go (they cost nothing more). */
const MAX_USAGE = 2000;
const CONNECT_MS = 20_000;
const READ_MS = 180_000;

interface NativeHttp {
  request(options: {
    url: string;
    method: string;
    headers?: Record<string, string>;
    data?: unknown;
    responseType?: 'text';
    connectTimeout?: number;
    readTimeout?: number;
    disableRedirects?: boolean;
  }): Promise<{ status: number; data: unknown; headers?: Record<string, string> }>;
}

function nativeHttp(): NativeHttp | null {
  const capacitor = (globalThis as { Capacitor?: { isNativePlatform?: () => boolean; Plugins?: { CapacitorHttp?: NativeHttp } } }).Capacitor;
  if (!capacitor?.isNativePlatform?.()) return null;
  return capacitor.Plugins?.CapacitorHttp ?? null;
}

/**
 * `fetch`, through the app's native HTTP: what the providers are given. Redirects are refused (a
 * key is sent to the address the student named and nowhere else), and an abort ends the wait.
 */
const nativeFetch: typeof fetch = async (input, init) => {
  const http = nativeHttp();
  if (!http) throw new Error('the phone app is needed for this');
  const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
  if (!url.startsWith('https://')) throw new Error('the phone sends a key over https only');
  const headers: Record<string, string> = {};
  new Headers(init?.headers).forEach((value, key) => {
    headers[key] = value;
  });
  let data: unknown;
  if (typeof init?.body === 'string') {
    try {
      data = JSON.parse(init.body);
    } catch {
      data = init.body;
    }
  }
  const signal = init?.signal ?? null;
  const asked = http.request({
    url,
    method: init?.method ?? 'GET',
    headers,
    ...(data !== undefined ? { data } : {}),
    responseType: 'text',
    connectTimeout: CONNECT_MS,
    readTimeout: READ_MS,
    disableRedirects: true,
  });
  const res = signal
    ? await Promise.race([
        asked,
        new Promise<never>((_, reject) => {
          const stop = () => reject(new DOMException('the request was stopped', 'AbortError'));
          if (signal.aborted) stop();
          else signal.addEventListener('abort', stop, { once: true });
        }),
      ])
    : await asked;
  const text = typeof res.data === 'string' ? res.data : JSON.stringify(res.data ?? null);
  const status = res.status >= 200 && res.status <= 599 ? res.status : 502;
  const noBody = status === 204 || status === 205 || status === 304;
  const replyHeaders = new Headers();
  for (const [k, v] of Object.entries(res.headers ?? {})) {
    try {
      replyHeaders.set(k, String(v));
    } catch {
      // A header the web view will not hold is not needed to read the answer.
    }
  }
  return new Response(noBody ? null : text, { status, headers: replyHeaders });
};

// --- what the desk handed over ------------------------------------------------------------------

interface Stored {
  config: PhoneAiConfigView | null;
  fetchedAt: string | null;
}

function readConfig(): Stored {
  try {
    const raw = localStorage.getItem(CONFIG_KEY);
    const parsed = raw ? (JSON.parse(raw) as Partial<Stored>) : null;
    const config = parsed?.config && Array.isArray(parsed.config.endpoints) && parsed.config.endpoints.length > 0 ? parsed.config : null;
    return { config, fetchedAt: parsed?.fetchedAt ?? null };
  } catch {
    return { config: null, fetchedAt: null };
  }
}

let built: { at: string | null; ai: Orchestrator } | null = null;

/** Whether the phone can ask a model by itself: the app, and a key the desk let it carry. */
export function aiOnPhone(): boolean {
  return nativeHttp() !== null && readConfig().config !== null;
}

/** At home: the keys the desk lets the phone carry now — and none, if it took them back. */
export async function refreshAi(): Promise<void> {
  const got = await deskGet<PhoneAiConfigView>('/api/mobile/ai');
  if (!got.ok || !got.value) return;
  const config = got.value.endpoints.length > 0 ? got.value : null;
  try {
    localStorage.setItem(CONFIG_KEY, JSON.stringify({ config, fetchedAt: new Date().toISOString() } satisfies Stored));
  } catch {
    // No room: the phone simply goes on without its own AI.
  }
  built = null;
}

/** Forget every key (the phone was unpaired). */
export function forgetAi(): void {
  localStorage.removeItem(CONFIG_KEY);
  built = null;
}

// --- the calls it made --------------------------------------------------------------------------

interface UsageEntry {
  id: string;
  providerId: string;
  model: string;
  taskKind: string;
  promptTokens: number;
  completionTokens: number;
  latencyMs: number;
  costUsd: number;
  success: boolean;
  at: string;
}

function readUsage(): UsageEntry[] {
  try {
    const parsed = JSON.parse(localStorage.getItem(USAGE_KEY) ?? '[]') as unknown;
    return Array.isArray(parsed) ? (parsed as UsageEntry[]) : [];
  } catch {
    return [];
  }
}

function writeUsage(entries: UsageEntry[]): void {
  try {
    localStorage.setItem(USAGE_KEY, JSON.stringify(entries.slice(-MAX_USAGE)));
  } catch {
    // Full: the next report is smaller, nothing else breaks.
  }
}

const whole = (n: number, max: number): number => (Number.isFinite(n) ? Math.min(max, Math.max(0, Math.round(n))) : 0);

function noteCall(record: CallRecord): void {
  if (record.cached) return;
  writeUsage([
    ...readUsage(),
    {
      id: crypto.randomUUID(),
      providerId: record.providerId,
      model: record.model.slice(0, 200),
      taskKind: record.taskKind,
      promptTokens: whole(record.promptTokens, 10_000_000),
      completionTokens: whole(record.completionTokens, 10_000_000),
      latencyMs: whole(record.latencyMs, 3_600_000),
      // A cost that cannot be read counts as the most a call may: never as free.
      costUsd: Number.isFinite(record.costUsd) && record.costUsd >= 0 ? Math.min(record.costUsd, 50) : 50,
      success: record.success,
      at: new Date(Date.parse(record.at) || Date.now()).toISOString(),
    },
  ]);
}

/** Spent on the phone and not yet told to the desk: it comes off what the desk said is left. */
const unreported = (): number => readUsage().reduce((sum, u) => sum + u.costUsd, 0);

/** At home: the calls made away go to the desk, which counts them against the month. */
export async function flushAiUsage(): Promise<void> {
  for (;;) {
    const queued = readUsage();
    if (queued.length === 0) return;
    const batch = queued.slice(0, 500);
    const sent = await deskPost<{ recorded: number }>('/api/mobile/ai/usage', { calls: batch });
    if (!sent.ok) return;
    const ids = new Set(batch.map((b) => b.id));
    writeUsage(readUsage().filter((u) => !ids.has(u.id)));
  }
}

// --- asking -------------------------------------------------------------------------------------

function orchestrator(): Orchestrator | null {
  const { config, fetchedAt } = readConfig();
  if (!config || nativeHttp() === null) return null;
  if (built && built.at === fetchedAt) return built.ai;
  const registry = new ProviderRegistry();
  for (const e of config.endpoints) {
    const provider =
      e.kind === 'openrouter'
        ? new OpenRouterProvider({ id: e.id, apiKey: e.apiKey, allowPaid: config.allowPaid, fetchImpl: nativeFetch })
        : new OpenAICompatibleProvider({ id: e.id, baseUrl: e.baseUrl, apiKey: e.apiKey, models: e.models, fetchImpl: nativeFetch });
    registry.register(provider, { priority: 5 });
  }
  // Free models only, unless the desk's limit allows paid ones — and then only what is left of it.
  const left = config.allowPaid ? Math.max(0, config.monthlyUsdLeft - unreported()) : 0;
  const ai = new Orchestrator({ registry, budget: new BudgetGovernor({ monthlyUsd: left, dailyUsd: left }), cache: new MemoryCache(50), onCall: noteCall });
  built = { at: fetchedAt, ai };
  return ai;
}

export type Asked<T> = { ok: true; data: T } | { ok: false; message: string };

/** Run one of the desk's tasks with the phone's own AI. */
export async function ask<T>(task: AiTask<T>): Promise<Asked<T>> {
  const ai = orchestrator();
  if (!ai) return { ok: false, message: 'no AI on this phone yet' };
  try {
    const r = await ai.run(task);
    return r.ok ? { ok: true, data: r.value.data } : { ok: false, message: r.error.message };
  } catch (e) {
    return { ok: false, message: e instanceof Error ? e.message : String(e) };
  }
}
