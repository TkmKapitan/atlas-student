/**
 * The orchestrator — the only thing services call.
 *
 * It turns "run this task and give me a validated `T`" into routing, prompting, calling,
 * parsing, validating, repairing, falling back, and recording. The guarantee it offers
 * upward is narrow and absolute: **no unvalidated model output ever escapes this module**.
 *
 * The failure ladder (AI_ARCHITECTURE §5):
 *
 *   call -> parse -> validate
 *     |ok    -> typed result
 *     |fail  -> repair prompt (once, same model)
 *              |fail -> next model in the fallback chain
 *                       |exhausted -> AtlasError, which the caller may queue as an ai_job
 */

import { repairLatexDeep } from './latex-repair.ts';
import { z } from 'zod';
import {
  ok,
  err,
  atlasError,
  isErr,
  instant,
  type Result,
  type AtlasError,
  type AiTask,
  type AiTaskKind,
  type Message,
  type IsoInstant,
  type CompletionRequest,
} from '@atlas/contracts';
import { ProviderRegistry } from './registry.ts';
import { Router, type ResolvedRoute } from './router.ts';
import { BudgetGovernor, type Spend } from './budget.ts';
import { systemPromptFor, schemaInstruction, repairInstruction } from './prompts.ts';
import { estimateTokens } from './providers/mock.ts';
import { withoutKeys } from './providers/no-keys.ts';
import { scrubPersonal, restorePersonal } from './personal.ts';

export interface CallRecord {
  readonly providerId: string;
  readonly model: string;
  readonly taskKind: AiTaskKind;
  readonly promptTokens: number;
  readonly completionTokens: number;
  readonly latencyMs: number;
  readonly costUsd: number;
  readonly cached: boolean;
  readonly success: boolean;
  readonly error?: string;
  readonly at: IsoInstant;
}

export interface OrchestratorOptions {
  readonly registry: ProviderRegistry;
  readonly budget?: BudgetGovernor;
  /** Persists an `ai_call` row. Injected so this package never touches SQL. */
  readonly onCall?: (record: CallRecord) => void;
  readonly cache?: ResponseCache;
  readonly now?: () => IsoInstant;
  readonly maxAttemptsPerRoute?: number;
  /**
   * Names that are personal (the student's own): taken out, with e-mails, phone and ID numbers,
   * before any request goes to a model that is not on this computer (personal.ts). Read per call.
   */
  readonly personalNames?: () => readonly string[];
}

/**
 * Per-call decoding overrides.
 *
 * Deliberately narrow. These exist because OCR reads every page twice under different
 * sampling to measure how sure the model actually is, and that is impossible if every call is
 * forced through one fixed temperature. Nothing here can choose a provider or a model — that
 * stays the router's decision alone.
 */
export interface CallOptions {
  readonly temperature?: number;
  readonly maxTokens?: number;
  readonly timeoutMs?: number;
}

export interface ResponseCache {
  get(key: string): string | undefined;
  set(key: string, value: string): void;
}

/** Ceiling on total cached characters (~32 MB as JS strings). A dense OCR page is a few tens of kilobytes, so this holds hundreds of real answers. */
export const MAX_CACHE_CHARS = 16_000_000;

/** Simple bounded in-memory cache. Regenerating the same explanation twice costs nothing. */
export class MemoryCache implements ResponseCache {
  #map = new Map<string, string>();
  #chars = 0;
  readonly #max: number;
  readonly #maxChars: number;

  constructor(max = 500, maxChars = MAX_CACHE_CHARS) {
    this.#max = max;
    this.#maxChars = maxChars;
  }
  get(key: string): string | undefined {
    const v = this.#map.get(key);
    if (v !== undefined) {
      this.#map.delete(key); // LRU touch
      this.#map.set(key, v);
    }
    return v;
  }
  set(key: string, value: string): void {
    // A value larger than the whole ceiling would evict everything and still not fit.
    if (value.length > this.#maxChars) return;
    const held = this.#map.get(key);
    if (held !== undefined) {
      this.#chars -= held.length;
      this.#map.delete(key);
    }
    // Evict by total characters too, not just entry count: a hostile model can answer every
    // cacheable task with a MAX_TEXT_CHARS reply, and 500 of those are a gigabyte of heap.
    while (this.#map.size >= this.#max || this.#chars + value.length > this.#maxChars) {
      const oldest = this.#map.keys().next().value;
      if (oldest === undefined) break;
      this.#chars -= this.#map.get(oldest)!.length;
      this.#map.delete(oldest);
    }
    this.#map.set(key, value);
    this.#chars += value.length;
  }
  get size(): number {
    return this.#map.size;
  }
}

export interface RunReport {
  readonly route: ResolvedRoute;
  readonly attempts: number;
  readonly repaired: boolean;
  readonly cached: boolean;
  readonly fellBack: boolean;
}

export class Orchestrator {
  readonly #registry: ProviderRegistry;
  readonly #router: Router;
  readonly #budget: BudgetGovernor;
  readonly #onCall: (record: CallRecord) => void;
  readonly #cache: ResponseCache;
  readonly #now: () => IsoInstant;
  readonly #personalNames: () => readonly string[];

  constructor(options: OrchestratorOptions) {
    this.#registry = options.registry;
    this.#budget = options.budget ?? new BudgetGovernor();
    this.#router = new Router(this.#registry, this.#budget);
    this.#onCall = options.onCall ?? (() => {});
    this.#cache = options.cache ?? new MemoryCache();
    this.#now = options.now ?? (() => instant(Date.now()));
    this.#personalNames = options.personalNames ?? (() => []);
  }

  get budget(): BudgetGovernor {
    return this.#budget;
  }

  /** Free-text task. Still routed, budgeted and recorded — just not schema-validated. */
  async text(
    kind: AiTaskKind,
    messages: readonly Message[],
    hints: AiTask<unknown>['hints'],
    options: CallOptions = {},
  ): Promise<Result<{ text: string; report: RunReport }, AtlasError>> {
    const plan = await this.#router.route(kind, hints, this.#now());
    if (isErr(plan)) return plan;

    const chain = [plan.value.primary, ...plan.value.fallbacks];
    let lastError: AtlasError | null = null;

    for (const [i, route] of chain.entries()) {
      if (this.#registry.isResting(route.providerId, Date.parse(this.#now()))) continue;
      const built = [
        { role: 'system' as const, content: systemPromptFor(kind) },
        ...messages,
      ];
      const result = await this.#call(route, kind, built, undefined, options);
      if (result.ok) {
        return ok({
          text: result.value.text,
          report: { route, attempts: 1, repaired: false, cached: false, fellBack: i > 0 },
        });
      }
      lastError = result.error;
    }
    return err(lastError ?? atlasError('provider_error', 'all providers failed'));
  }

  /**
   * Structured task. The result is parsed and validated against the task's zod schema before
   * it is returned; callers receive `T`, never a string they must trust.
   */
  async run<T>(task: AiTask<T>): Promise<Result<{ data: T; report: RunReport }, AtlasError>> {
    const jsonSchema = z.toJSONSchema(task.schema, { io: 'output' });

    // Cache hit short-circuits everything, including the budget check.
    const cacheKey = task.cacheKey;
    if (cacheKey) {
      const hit = this.#cache.get(cacheKey);
      if (hit !== undefined) {
        const parsed = this.#validate(task.schema, hit);
        if (parsed.ok) {
          this.#record({
            providerId: 'cache',
            model: 'cache',
            taskKind: task.kind,
            promptTokens: 0,
            completionTokens: 0,
            latencyMs: 0,
            costUsd: 0,
            cached: true,
            success: true,
            at: this.#now(),
          });
          return ok({
            data: parsed.value,
            report: {
              route: CACHE_ROUTE,
              attempts: 0,
              repaired: false,
              cached: true,
              fellBack: false,
            },
          });
        }
      }
    }

    const plan = await this.#router.route(task.kind, task.hints, this.#now());
    if (isErr(plan)) return plan;

    const chain = [plan.value.primary, ...plan.value.fallbacks];
    let lastError: AtlasError | null = null;

    for (const [routeIndex, route] of chain.entries()) {
      // A provider refused earlier in this chain (or recently) is not asked again for each of its models.
      if (this.#registry.isResting(route.providerId, Date.parse(this.#now()))) continue;
      const base: Message[] = [
        { role: 'system', content: systemPromptFor(task.kind) },
        ...task.messages,
        { role: 'user', content: schemaInstruction(jsonSchema) },
      ];

      let attempts = 0;
      let messages = base;

      // Two attempts per route: the original, then one repair. More than one repair on the
      // same model is almost always wasted — if it cannot produce the shape twice, a
      // different model is the better move.
      while (attempts < 2) {
        attempts++;
        const response = await this.#call(route, task.kind, messages, jsonSchema);
        if (isErr(response)) {
          lastError = response.error;
          break; // transport failure — no point repairing, move to the next route
        }

        const parsed = this.#validate(task.schema, response.value.text);
        if (parsed.ok) {
          if (cacheKey) this.#cache.set(cacheKey, response.value.text);
          return ok({
            data: parsed.value,
            report: {
              route,
              attempts,
              repaired: attempts > 1,
              cached: false,
              fellBack: routeIndex > 0,
            },
          });
        }

        lastError = parsed.error;
        messages = [
          ...base,
          { role: 'assistant', content: response.value.text },
          {
            role: 'user',
            content: repairInstruction(parsed.error.message, response.value.text),
          },
        ];
      }
    }

    return err(
      lastError ??
        atlasError('provider_error', `task "${task.kind}" failed on every available route`),
    );
  }

  // --- internals ----------------------------------------------------------

  async #call(
    route: ResolvedRoute,
    kind: AiTaskKind,
    messages: readonly Message[],
    jsonSchema: Record<string, unknown> | undefined,
    options: CallOptions = {},
  ): Promise<Result<{ text: string }, AtlasError>> {
    const registered = this.#registry.get(route.providerId);
    if (!registered) {
      return err(atlasError('provider_unavailable', `${route.providerId} is not registered`));
    }

    /*
     * Off this computer, nothing personal: the student's name, e-mails, phone and ID numbers are
     * replaced here, by rules, before the request is built. A model on this computer gets the text
     * as it is. Names come back into the answer from their stand-ins.
     */
    let back: ReadonlyMap<string, string> = new Map();
    let sent = messages;
    if (!route.local) {
      let names: readonly string[] = [];
      try {
        names = this.#personalNames();
      } catch {
        names = [];
      }
      const stands = new Map<string, string>();
      sent = messages.map((m) => {
        const cleaned = scrubPersonal(m.content, names);
        for (const [token, original] of cleaned.back) if (!stands.has(token)) stands.set(token, original);
        return cleaned.replaced > 0 ? { ...m, content: cleaned.text } : m;
      });
      back = stands;
    }

    const req: CompletionRequest = {
      model: route.model,
      messages: sent,
      ...(jsonSchema ? { jsonSchema } : {}),
      ...(options.temperature !== undefined ? { temperature: options.temperature } : {}),
      ...(options.maxTokens !== undefined ? { maxTokens: options.maxTokens } : {}),
      ...(options.timeoutMs !== undefined ? { timeoutMs: options.timeoutMs } : {}),
    };

    const at = this.#now();
    const response = await registered.provider.complete(req);

    if (isErr(response)) {
      // A transport failure invalidates our cached health for that provider, so the next
      // route decision re-checks rather than trusting a stale "up".
      this.#registry.invalidateHealth(route.providerId);
      // A refused allowance is the account's, not the model's: every model behind that provider
      // would be refused too, so the provider rests rather than being asked once per model.
      if (response.error.kind === 'provider_rate_limited') {
        this.#registry.coolDown(route.providerId, Date.parse(at) + RATE_LIMIT_REST_MS, response.error.message);
      }
      this.#record({
        providerId: route.providerId,
        model: route.model,
        taskKind: kind,
        promptTokens: estimateTokens(messages.map((m) => m.content).join(' ')),
        completionTokens: 0,
        latencyMs: 0,
        costUsd: 0,
        cached: false,
        success: false,
        // Kept in the AI log, which travels: nothing key-shaped, whatever a host wrote.
        error: withoutKeys(response.error.message),
        at,
      });
      return response;
    }

    const { promptTokens, completionTokens, latencyMs } = response.value;
    // A hostile endpoint can ignore max_tokens; nothing downstream is handed an unbounded string.
    const text = restorePersonal(response.value.text.slice(0, MAX_TEXT_CHARS), back);
    const costUsd = BudgetGovernor.estimate(
      promptTokens,
      completionTokens,
      route.entry.costInPerMTok,
      route.entry.costOutPerMTok,
    );

    const spend: Spend = {
      at,
      usd: route.local ? 0 : costUsd,
      provider: route.providerId,
      model: route.model,
      taskKind: kind,
      local: route.local,
      promptTokens,
      completionTokens,
      latencyMs,
    };
    this.#budget.record(spend);
    this.#record({
      providerId: route.providerId,
      model: route.model,
      taskKind: kind,
      promptTokens,
      completionTokens,
      latencyMs,
      costUsd: spend.usd,
      cached: false,
      success: true,
      at,
    });

    return ok({ text });
  }

  #validate<T>(schema: z.ZodType<T>, raw: string): Result<T, AtlasError> {
    // A crafted answer (nesting deeper than the call stack, a shape that trips the repair walk)
    // must fail through the Result channel like every other bad answer, never throw past it.
    try {
      const extracted = extractJson(raw);
      if (extracted === null) {
        return err(
          atlasError('schema_violation', 'response contained no JSON object', {
            details: { preview: raw.slice(0, 200) },
          }),
        );
      }

      let value: unknown;
      try {
        value = JSON.parse(extracted);
      } catch (e) {
        return err(
          atlasError('schema_violation', `response was not valid JSON: ${(e as Error).message}`, {
            details: { preview: extracted.slice(0, 200) },
          }),
        );
      }

      // LaTeX whose backslashes a JSON grammar made the model drop is put right before anything reads it.
      value = repairLatexDeep(value);

      const parsed = schema.safeParse(value);
      if (!parsed.success) {
        return err(
          atlasError('schema_violation', formatIssues(parsed.error), {
            details: { issues: parsed.error.issues },
          }),
        );
      }
      return ok(parsed.data);
    } catch (e) {
      return err(
        atlasError('schema_violation', `response could not be read: ${(e as Error).message}`),
      );
    }
  }

  #record(record: CallRecord): void {
    try {
      this.#onCall(record);
    } catch {
      // Audit must never break the operation it is auditing.
    }
  }
}

/** How long a provider rests after refusing for its allowance (a free cloud tier's per-minute or daily cap). */
export const RATE_LIMIT_REST_MS = 30 * 60_000;

/** No real completion approaches this; it exists so a hostile answer cannot hand downstream an unbounded string. */
export const MAX_TEXT_CHARS = 1_000_000;

const CACHE_ROUTE = {
  providerId: 'cache',
  model: 'cache',
  role: 'light',
  local: true,
  why: 'served from the response cache',
  estimatedCostUsd: 0,
} as unknown as ResolvedRoute;

/**
 * Pull a JSON object out of a response that may be wrapped in prose or markdown fences.
 * Local models fenced-code far more often than hosted ones, so this is a routine case and
 * not worth burning a repair round-trip on.
 */
export function extractJson(raw: string): string | null {
  const text = raw.trim();
  if (!text) return null;

  // Two indexOf calls, not a regex: `\s*` beside a lazy `[\s\S]*?` overlaps, so a fence followed
  // by a long whitespace run (cheap for a hostile model to send) backtracks quadratically and
  // freezes the event loop. The bracket search below skips any language tag the fence carries.
  const fenceStart = text.indexOf('```');
  const fenceEnd = fenceStart === -1 ? -1 : text.indexOf('```', fenceStart + 3);
  const candidate = (fenceEnd === -1 ? text : text.slice(fenceStart + 3, fenceEnd)).trim();

  const start = candidate.search(/[{[]/);
  if (start === -1) return null;

  // Walk to the matching bracket, respecting strings and escapes.
  const open = candidate[start]!;
  const close = open === '{' ? '}' : ']';
  let depth = 0;
  let inString = false;
  let escaped = false;

  for (let i = start; i < candidate.length; i++) {
    const c = candidate[i]!;
    if (escaped) {
      escaped = false;
      continue;
    }
    if (c === '\\') {
      escaped = true;
      continue;
    }
    if (c === '"') {
      inString = !inString;
      continue;
    }
    if (inString) continue;
    if (c === open) depth++;
    else if (c === close) {
      depth--;
      if (depth === 0) return candidate.slice(start, i + 1);
    }
  }
  return null;
}

function formatIssues(error: z.ZodError): string {
  return error.issues
    .map((i) => `${i.path.join('.') || '(root)'}: ${i.message}`)
    .join('; ');
}
