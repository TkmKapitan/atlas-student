/**
 * The AI on the phone, away from the desk.
 *
 * When the student lets a key travel (the desk's AI screen, "The phone on its own"), the desk hands
 * it over sealed, with the month's money left under the spending limit. The phone then runs the
 * desk's own AI layer — the same orchestrator, router, budget and providers (packages/ai) — with
 * every request sent through the app's native side (VaultPlugin.java), so a provider's web rules
 * (CORS) do not stand in the way and nothing but the provider sees it. The prompts are the desk's
 * too (services/away-tasks.ts).
 *
 * The key itself never stays in this page. It is handed straight to the vault, which locks it with
 * a key from Android's key store and adds it to a request itself — only to the provider's own
 * address. The page keeps the list of endpoints without their keys, and has no way to read one back.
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
const READ_MS = 180_000;
/** What the page hands a provider in place of a key: the vault puts the real one in. */
const IN_THE_VAULT = 'atlas-vault';

interface Vault {
  keep(options: { id: string; baseUrl: string; key: string }): Promise<void>;
  keepOnly(options: { ids: string[] }): Promise<void>;
  held(): Promise<{ ids: string[] }>;
  request(options: {
    id: string;
    url: string;
    method: string;
    headers: Record<string, string>;
    body?: string;
    timeoutMs: number;
  }): Promise<{ status: number; data: string; headers?: Record<string, string> }>;
}

function vault(): Vault | null {
  const capacitor = (globalThis as { Capacitor?: { isNativePlatform?: () => boolean; Plugins?: { AtlasVault?: Vault } } }).Capacitor;
  if (!capacitor?.isNativePlatform?.()) return null;
  return capacitor.Plugins?.AtlasVault ?? null;
}

/**
 * `fetch` for one endpoint, through the vault: what its provider is given. The vault adds the key
 * and refuses any address but the provider's own; redirects are refused; an abort ends the wait.
 */
const vaultFetch =
  (endpointId: string): typeof fetch =>
  async (input, init) => {
  const box = vault();
  if (!box) throw new Error('the phone app is needed for this');
  const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
  if (!url.startsWith('https://')) throw new Error('the phone sends a key over https only');
  const headers: Record<string, string> = {};
  new Headers(init?.headers).forEach((value, key) => {
    if (key.toLowerCase() !== 'authorization') headers[key] = value;
  });
  const method = (init?.method ?? 'GET').toUpperCase();
  const signal = init?.signal ?? null;
  const asked = box.request({
    id: endpointId,
    url,
    method,
    headers,
    ...(typeof init?.body === 'string' ? { body: init.body } : {}),
    timeoutMs: READ_MS,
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
    // A key written here by an earlier version is not trusted to the page: the list is dropped and
    // comes back, keys in the vault, the next time the phone is home.
    if (config?.endpoints.some((e) => e.apiKey && e.apiKey !== IN_THE_VAULT)) {
      localStorage.removeItem(CONFIG_KEY);
      return { config: null, fetchedAt: null };
    }
    return { config, fetchedAt: parsed?.fetchedAt ?? null };
  } catch {
    return { config: null, fetchedAt: null };
  }
}

let built: { at: string | null; ai: Orchestrator } | null = null;

/** Whether the phone can ask a model by itself: the app with its vault, and a key the desk let it carry. */
export function aiOnPhone(): boolean {
  return vault() !== null && readConfig().config !== null;
}

/**
 * At home: the keys the desk lets the phone carry now — and none, if it took them back. Each key
 * goes straight into the vault; the page keeps the list without them.
 */
export async function refreshAi(): Promise<void> {
  const box = vault();
  if (!box) return;
  const got = await deskGet<PhoneAiConfigView>('/api/mobile/ai');
  if (!got.ok || !got.value) return;
  const kept: PhoneAiConfigView['endpoints'] = [];
  for (const e of got.value.endpoints) {
    try {
      await box.keep({ id: e.id, baseUrl: e.baseUrl, key: e.apiKey });
      kept.push({ ...e, apiKey: IN_THE_VAULT });
    } catch {
      // A key the vault would not take (not https) is simply not carried.
    }
  }
  await box.keepOnly({ ids: kept.map((e) => e.id) }).catch(() => undefined);
  const config = kept.length > 0 ? { ...got.value, endpoints: kept } : null;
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
  void vault()?.keepOnly({ ids: [] }).catch(() => undefined);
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
  if (!config || vault() === null) return null;
  if (built && built.at === fetchedAt) return built.ai;
  const registry = new ProviderRegistry();
  for (const e of config.endpoints) {
    const provider =
      e.kind === 'openrouter'
        ? new OpenRouterProvider({ id: e.id, apiKey: IN_THE_VAULT, allowPaid: config.allowPaid, fetchImpl: vaultFetch(e.id) })
        : new OpenAICompatibleProvider({ id: e.id, baseUrl: e.baseUrl, apiKey: IN_THE_VAULT, models: e.models, fetchImpl: vaultFetch(e.id) });
    registry.register(provider, { priority: 5 });
  }
  // Free models only, unless the desk's limit allows paid ones — and then only what is left of it.
  const left = config.allowPaid ? Math.max(0, config.monthlyUsdLeft - unreported()) : 0;
  // The student's name, e-mails, phone and ID numbers are taken out here, on the phone, before a request leaves it.
  const names = (config.personalNames ?? []).filter((n): n is string => typeof n === 'string').slice(0, 4);
  const ai = new Orchestrator({ registry, budget: new BudgetGovernor({ monthlyUsd: left, dailyUsd: left }), cache: new MemoryCache(50), onCall: noteCall, personalNames: () => names });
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
