/**
 * OpenRouter — a great many models behind one OpenAI-shaped endpoint.
 *
 * Registered only when a key is present, and written under one instruction that shapes every
 * decision in it: **it may only ever use models that cost nothing.**
 *
 * "Only free models" is easy to say and easy to implement badly. The obvious version filters the
 * catalogue by the `:free` suffix in a model id and trusts it, which is a naming convention rather
 * than a guarantee — a renamed model, a promotional tier that ends, or a router that remembers a
 * model id from yesterday all defeat it. So the rule is enforced three times, at three different
 * moments, because the cost of being wrong is real money leaving the student's account:
 *
 *   1. **On listing.** A model is only offered if OpenRouter's own pricing says every metered
 *      field is zero. Pricing is the fact; the suffix is a hint, and this does not read the hint.
 *   2. **On dispatch.** The model named in a request is checked against that set again before the
 *      request is built. A model that has left the free tier since the catalogue was fetched is
 *      refused here, with the price quoted back.
 *   3. **On the way out.** OpenRouter reports what a call actually cost. Anything above zero
 *      **latches the provider off** for the rest of the process and says so. That should be
 *      unreachable; it exists because "should be unreachable" is where the surprises live.
 *
 * The budget governor sits above all of this and is a fourth layer, not the first. A cap that
 * catches spending after the fact is the wrong place to put a promise of zero: the right place is
 * never sending the request.
 */

import {
  ok,
  err,
  atlasError,
  instant,
  type Result,
  type AtlasError,
  type Provider,
  type Capability,
  type CompletionRequest,
  type CompletionResponse,
  type EmbedRequest,
  type EmbedResponse,
  type HealthState,
  type ModelDescriptor,
  type ModelRole,
} from '@atlas/contracts';
import { readJsonCapped, readJsonObjectCapped } from './read-capped.ts';
import { withoutKeys } from './no-keys.ts';
import { tokenCount } from './usage.ts';

/** Without its trailing slashes — a loop, as /\/+$/ is quadratic on a long run of them. */
function withoutTrailingSlashes(s: string): string {
  let end = s.length;
  while (end > 0 && s.charCodeAt(end - 1) === 47) end--;
  return s.slice(0, end);
}

export interface OpenRouterOptions {
  readonly apiKey: string;
  readonly baseUrl?: string;
  readonly id?: string;
  readonly timeoutMs?: number;
  /**
   * Allow models that cost money.
   *
   * Exists so the switch is visible rather than implied, and defaults to false. Nothing in ATLAS
   * sets it true today.
   */
  readonly allowPaid?: boolean;
  /** Injected for tests. */
  readonly fetchImpl?: typeof fetch;
}

const DEFAULT_BASE = 'https://openrouter.ai/api/v1';

/** A free model is still a shared one; the queue for them can be long. */
const DEFAULT_TIMEOUT_MS = 120_000;

/** The catalogue is a few hundred entries and changes slowly. */
const CATALOGUE_TTL_MS = 30 * 60_000;

interface OpenRouterModel {
  id: string;
  name?: string;
  context_length?: number;
  architecture?: { modality?: string; input_modalities?: string[] };
  pricing?: Record<string, string | undefined>;
}

/**
 * Is every metered field on this model zero?
 *
 * Deliberately reads *all* of them rather than `prompt` and `completion`: OpenRouter has added
 * `request`, `image`, `web_search`, `internal_reasoning` and others over time, and a model that is
 * free per token but charges per request is not free. An unparseable price is treated as
 * non-zero — an unknown price is exactly the case where guessing costs money.
 */
/** A price per token from the catalogue as a price per million tokens; an unreadable one as dear. */
function perMillion(value: string | undefined): number {
  const price = Number(value ?? '');
  // Unreadable is not free: priced high enough that any limit refuses it.
  return Number.isFinite(price) && price >= 0 ? price * 1_000_000 : 1_000_000;
}

export function isFreeModel(model: OpenRouterModel): boolean {
  const pricing = model.pricing;
  // typeof as well: a catalogue can carry `pricing: null`, and Object.keys(null) throws.
  if (typeof pricing !== 'object' || pricing === null || Object.keys(pricing).length === 0) return false;

  for (const value of Object.values(pricing)) {
    if (value === undefined || value === null || value === '') continue;
    const price = Number(value);
    // NaN is not zero, and neither is a negative number somebody typed by accident.
    if (!Number.isFinite(price) || price !== 0) return false;
  }
  return true;
}

/** What the model can be asked to do, from what OpenRouter says it accepts. */
function capabilitiesOf(model: OpenRouterModel): Capability[] {
  const out: Capability[] = ['text', 'structured'];
  // A catalogue is untrusted: a list that is not a list, or text that is not text, means nothing.
  const listed: unknown = model.architecture?.input_modalities;
  const modalities = Array.isArray(listed) ? listed : [];
  const named: unknown = model.architecture?.modality;
  const modality = typeof named === 'string' ? named : '';
  if (modalities.includes('image') || modality.includes('image')) out.push('vision');
  if ((model.context_length ?? 0) >= 60_000) out.push('long_context');
  return out;
}

function rolesOf(model: OpenRouterModel): ModelRole[] {
  const capabilities = capabilitiesOf(model);
  const out: ModelRole[] = ['reasoning', 'light'];
  if (capabilities.includes('vision')) out.push('vision_ocr');
  return out;
}

export class OpenRouterProvider implements Provider {
  readonly id: string;
  readonly local = false;
  readonly capabilities: ReadonlySet<Capability> = new Set(['text', 'structured', 'vision', 'long_context']);

  readonly #apiKey: string;
  readonly #baseUrl: string;
  readonly #timeoutMs: number;
  readonly #allowPaid: boolean;
  readonly #fetch: typeof fetch;

  /** The free set, and when it was last read. Re-read rather than trusted indefinitely. */
  #free = new Map<string, ModelDescriptor>();
  #fetchedAt = 0;

  /**
   * Set when a call came back with a non-zero cost.
   *
   * Latched, not counted: one unexpected charge means the assumption this provider is built on is
   * wrong, and the safe response to that is to stop, not to keep going more carefully.
   */
  #stopped: string | null = null;

  constructor(options: OpenRouterOptions) {
    this.id = options.id ?? 'openrouter';
    this.#apiKey = options.apiKey;
    this.#baseUrl = withoutTrailingSlashes(options.baseUrl ?? DEFAULT_BASE);
    this.#timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.#allowPaid = options.allowPaid ?? false;
    this.#fetch = options.fetchImpl ?? fetch;
  }

  /** Why the provider stopped itself, if it did. Surfaced so it is not a silent outage. */
  get stoppedReason(): string | null {
    return this.#stopped;
  }

  async health(): Promise<HealthState> {
    if (this.#stopped !== null) {
      return { status: 'down', reason: this.#stopped, checkedAt: instant(Date.now()) };
    }

    const listed = await this.listModels();
    if (!listed.ok) {
      return { status: 'down', reason: listed.error.message, checkedAt: instant(Date.now()) };
    }
    if (listed.value.length === 0) {
      return {
        status: 'down',
        reason: 'OpenRouter answered, but no model on it is currently free',
        checkedAt: instant(Date.now()),
      };
    }
    return { status: 'up', models: listed.value.map((m) => m.model), checkedAt: instant(Date.now()) };
  }

  async listModels(): Promise<Result<readonly ModelDescriptor[], AtlasError>> {
    if (this.#stopped !== null) return err(atlasError('forbidden', this.#stopped));

    const fresh = Date.now() - this.#fetchedAt < CATALOGUE_TTL_MS;
    if (fresh && this.#free.size > 0) return ok([...this.#free.values()]);

    const response = await this.#get('/models');
    if (!response.ok) return response;

    const body = response.value as { data?: OpenRouterModel[] };
    const models = Array.isArray(body.data) ? body.data : [];

    const free = new Map<string, ModelDescriptor>();
    for (const model of models) {
      if (typeof model.id !== 'string' || model.id.length === 0) continue;
      if (!this.#allowPaid && !isFreeModel(model)) continue;

      free.set(model.id, {
        provider: this.id,
        model: model.id,
        roles: rolesOf(model),
        capabilities: capabilitiesOf(model),
        contextTokens: model.context_length ?? 8192,
        local: false,
        // Zero for a free model; with paid models allowed, the catalogue's price per token as a
        // price per million, so the budget governor can refuse a call before it is sent.
        costInPerMTok: this.#allowPaid ? perMillion(model.pricing?.prompt) : 0,
        costOutPerMTok: this.#allowPaid ? perMillion(model.pricing?.completion) : 0,
      });
    }

    this.#free = free;
    this.#fetchedAt = Date.now();
    return ok([...free.values()]);
  }

  async complete(req: CompletionRequest): Promise<Result<CompletionResponse, AtlasError>> {
    if (this.#stopped !== null) return err(atlasError('forbidden', this.#stopped));

    // Second gate. The catalogue may have been read half an hour ago, and a model can leave the
    // free tier between then and now.
    const listed = await this.listModels();
    if (!listed.ok) return listed;
    if (!this.#free.has(req.model)) {
      return err(
        atlasError(
          'data_policy_blocked',
          this.#allowPaid
            ? `${req.model} is not in OpenRouter's catalogue`
            : `${req.model} is not on OpenRouter's free tier, and ATLAS is configured to use only free models`,
          { details: { model: req.model, provider: this.id } },
        ),
      );
    }

    const started = Date.now();
    const body: Record<string, unknown> = {
      model: req.model,
      messages: req.messages.map((message) => ({
        role: message.role,
        content:
          message.images && message.images.length > 0
            ? [
                { type: 'text', text: message.content },
                ...message.images.map((image) => ({
                  type: 'image_url',
                  image_url: { url: image.startsWith('data:') ? image : `data:image/png;base64,${image}` },
                })),
              ]
            : message.content,
      })),
      /*
       * No `data_collection: 'deny'` here, and its absence is the whole trade.
       *
       * Free endpoints on OpenRouter are free *because* the prompt may be logged and used for
       * training. Denying data collection excludes every one of them — the request comes back
       * 404 "no endpoints match your data policy" — so "only free models" and "nothing is
       * logged" are mutually exclusive and the student has to pick one knowingly.
       *
       * What still holds regardless: the redaction pass runs before anything is sent, and
       * `personal_identity` data never leaves this machine whatever a provider config says
       * (ARCHITECTURE §7). What can reach a free model is coursework and questions.
       */
      // `usage` back on the response is what the third gate reads.
      usage: { include: true },
    };
    if (req.maxTokens !== undefined) body.max_tokens = req.maxTokens;
    if (req.temperature !== undefined) body.temperature = req.temperature;
    if (req.jsonSchema !== undefined) {
      body.response_format = {
        type: 'json_schema',
        json_schema: { name: 'atlas', strict: true, schema: req.jsonSchema },
      };
    }

    const response = await this.#post('/chat/completions', body);
    if (!response.ok) return response;

    const answer = response.value as {
      choices?: { message?: { content?: string | null; reasoning?: string | null } }[];
      usage?: { prompt_tokens?: number; completion_tokens?: number; cost?: number };
      model?: string;
    };

    // Third gate, and the one that latches. OpenRouter reports what the call actually cost.
    // A cost that is present but not a finite non-negative number is not a zero: the latch
    // fails closed on an unreadable bill rather than letting it through.
    // Only a number, or a string that reads as one: Number(null), Number('') and Number([]) are 0,
    // which would let an unreadable bill through as free.
    const rawCost: unknown = answer.usage?.cost;
    const cost =
      rawCost === undefined ? 0
      : typeof rawCost === 'number' ? rawCost
      : typeof rawCost === 'string' && rawCost.trim() !== '' ? Number(rawCost)
      : NaN;
    if (rawCost !== undefined && !(Number.isFinite(cost) && cost >= 0)) {
      this.#stopped =
        `a call to ${answer.model ?? req.model} reported a cost that is not a usable number — ` +
        'OpenRouter is switched off for the rest of this session';
      return err(atlasError('budget_exceeded', this.#stopped));
    }
    if (cost > 0 && !this.#allowPaid) {
      this.#stopped =
        `a call to ${answer.model ?? req.model} was charged $${cost}, which should not happen on the free tier — ` +
        'OpenRouter is switched off for the rest of this session';
      return err(atlasError('budget_exceeded', this.#stopped));
    }

    /*
     * Some models put everything in `reasoning` and leave `content` null.
     *
     * Found on the free tier, where several of the models are reasoning builds that answer into
     * the thinking channel. Treating that as an empty response would silently rule out a third of
     * what is available, so the reasoning text is used when there is nothing else — an answer in
     * the wrong field is still an answer.
     */
    const message = answer.choices?.[0]?.message;
    // typeof, not just ??: a hostile server can send content as an object, and .trim() on it throws.
    const content = message?.content;
    const reasoning = message?.reasoning;
    const text = (typeof content === 'string' ? content : '').trim() || (typeof reasoning === 'string' ? reasoning : '').trim();
    if (text.length === 0) {
      return err(
        atlasError('provider_error', 'OpenRouter returned an empty answer', { retryable: true }),
      );
    }

    return ok({
      text,
      model: answer.model ?? req.model,
      promptTokens: tokenCount(answer.usage?.prompt_tokens),
      completionTokens: tokenCount(answer.usage?.completion_tokens),
      latencyMs: Date.now() - started,
      finishReason: 'stop',
    });
  }

  /**
   * Embeddings are not offered.
   *
   * OpenRouter's free tier does not cover them, and quietly falling back to a paid embedding model
   * is exactly the thing this provider exists to prevent. Ollama does embeddings locally.
   */
  async embed(_req: EmbedRequest): Promise<Result<EmbedResponse, AtlasError>> {
    await Promise.resolve();
    return err(
      atlasError('unsupported', 'OpenRouter is configured for free models only, which excludes embeddings'),
    );
  }

  // --- transport ------------------------------------------------------------------

  get #headers(): Record<string, string> {
    return {
      authorization: `Bearer ${this.#apiKey}`,
      'content-type': 'application/json',
      // OpenRouter asks callers to identify themselves; these appear on the account's activity
      // page, which is how a student tells ATLAS's calls apart from anything else using the key.
      'http-referer': 'https://github.com/TkmKapitan/atlas-student',
      'x-title': 'ATLAS',
    };
  }

  async #get(path: string): Promise<Result<unknown, AtlasError>> {
    return this.#request(path, { method: 'GET', headers: this.#headers });
  }

  async #post(path: string, body: unknown): Promise<Result<unknown, AtlasError>> {
    return this.#request(path, {
      method: 'POST',
      headers: this.#headers,
      body: JSON.stringify(body),
    });
  }

  /** What OpenRouter said went wrong, when it says anything. */
  async #reason(response: Response): Promise<string> {
    try {
      const body = (await readJsonCapped(response)) as { error?: { message?: string } };
      // A host may echo the key back in its error: never kept or shown.
      return withoutKeys(String(body.error?.message ?? ''), this.#apiKey);
    } catch {
      return '';
    }
  }

  async #request(path: string, init: RequestInit): Promise<Result<unknown, AtlasError>> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.#timeoutMs);

    try {
      // A redirect would carry the key to wherever it points.
      const response = await this.#fetch(`${this.#baseUrl}${path}`, { ...init, redirect: 'error', signal: controller.signal });

      if (response.status === 429) {
        const detail = await this.#reason(response);
        // Two different refusals share the status. One model busy at its host ("rate-limited
        // upstream") says nothing about the account — the next model may well answer. Only the
        // account's own allowance being spent means every model here would refuse.
        if (/upstream|temporarily|provider/i.test(detail) && !/free-models-per|per-day|per-min|credits/i.test(detail)) {
          return err(
            atlasError('provider_unavailable', `this model is busy at its host: ${detail.slice(0, 200)}`, { retryable: true }),
          );
        }
        return err(
          atlasError(
            'provider_rate_limited',
            `OpenRouter is rate limiting the free tier; try again later${detail ? ` (${detail.slice(0, 200)})` : ''}`,
            { retryable: true },
          ),
        );
      }
      if (response.status === 401 || response.status === 403) {
        return err(atlasError('forbidden', 'OpenRouter rejected the API key'));
      }
      if (!response.ok) {
        const detail = await this.#reason(response);

        // The one failure that is a setting rather than an outage. Said in full, because as a
        // bare "OpenRouter answered 404" it reads as something broken and is not.
        if (/data policy|data collection|free model training/i.test(detail)) {
          return err(
            atlasError(
              'data_policy_blocked',
              'OpenRouter will not run free models for this account until prompt logging is allowed. ' +
                'Free models are free because the prompt may be logged and trained on. Turn it on at ' +
                'openrouter.ai/settings/privacy, or leave it off and use local models only.',
            ),
          );
        }
        if (/agentic harness/i.test(detail)) {
          return err(
            atlasError('unsupported', 'that model is only offered to registered coding agents', { retryable: false }),
          );
        }

        return err(
          atlasError('provider_error', `OpenRouter answered ${response.status}: ${detail}`.trim(), {
            retryable: response.status >= 500,
          }),
        );
      }

      return ok(await readJsonObjectCapped(response));
    } catch (e) {
      const aborted = e instanceof DOMException && e.name === 'AbortError';
      return err(
        atlasError(aborted ? 'provider_timeout' : 'provider_unavailable', aborted ? 'OpenRouter did not answer in time' : 'could not reach OpenRouter', {
          retryable: true,
          cause: e,
        }),
      );
    } finally {
      clearTimeout(timer);
    }
  }
}
