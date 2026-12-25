/**
 * Any server that speaks the OpenAI chat API: LM Studio, llama.cpp's server, vLLM, Jan, LocalAI —
 * on this machine — or a hosted one (OpenAI, Groq, Together, Mistral, …) with the student's own key.
 *
 * One provider for all of them because they share one shape: `GET /models`, `POST /chat/completions`
 * and, sometimes, `POST /embeddings`. What differs is handled where it differs:
 *
 *   - **Structured output.** Not every server takes `response_format: json_schema`. A refusal of it
 *     is retried once with `json_object`, then once with nothing — the prompt already asks for JSON,
 *     and the orchestrator validates whatever comes back against the schema either way.
 *   - **The model list.** Some servers list hundreds of models (a hosted API); some list one (a
 *     local server). When the student named models, only those are offered; otherwise whatever the
 *     server lists, with roles guessed from the names as for Ollama.
 *   - **Local or not.** Decided from the address alone: a loopback host is this machine. That is
 *     what the router's data policy reads, so a hosted API is never mistaken for a local one.
 *
 * Cost is reported as zero: the price of a hosted model is not something the API says, and the
 * student pays it on their own account. The settings screen says so before a hosted endpoint is
 * added; the redaction pass and the data policy apply to it exactly as to any cloud provider.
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
import { runsElsewhere } from './elsewhere.ts';
import { isChatOrEmbeddingModel, strengthTier } from '../model-strength.ts';

/** Without its trailing slashes — a loop, as /\/+$/ is quadratic on a long run of them. */
function withoutTrailingSlashes(s: string): string {
  let end = s.length;
  while (end > 0 && s.charCodeAt(end - 1) === 47) end--;
  return s.slice(0, end);
}

export interface OpenAICompatibleOptions {
  /** Stable id for the registry, e.g. `endpoint:lm-studio`. */
  readonly id: string;
  /** Up to and including the version segment: `http://127.0.0.1:1234/v1`, `https://api.openai.com/v1`. */
  readonly baseUrl: string;
  readonly apiKey?: string | null;
  /** Only these models, when the student named some. */
  readonly models?: readonly string[];
  readonly timeoutMs?: number;
  /** Injected for tests. */
  readonly fetchImpl?: typeof fetch;
}

const DEFAULT_TIMEOUT_MS = 180_000;
const LIST_TTL_MS = 10 * 60_000;

/**
 * 4 for an IPv4 literal, 6 for an IPv6 one, 0 for anything else — node:net's isIP, written out so
 * this package also runs in the phone's web view, where there is no Node.
 */
function ipFamily(host: string): 0 | 4 | 6 {
  if (/^(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)(\.(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)){3}$/.test(host)) return 4;
  if (host.includes(':') && /^[0-9a-f:.]+$/i.test(host) && (host.match(/::/g) ?? []).length <= 1) return 6;
  return 0;
}

/**
 * Whether an address is this machine: the name `localhost`, or an IP literal in 127/8 or ::1.
 * Nothing that needs a name looked up counts — "127.example.com", "127.0.0.1.nip.io" and
 * "x.localhost" all resolve through DNS, which a hostile network answers as it likes, and a server
 * taken for local sees everything unredacted.
 */
export function isLoopbackUrl(url: string): boolean {
  try {
    const host = new URL(url).hostname.replace(/^\[|\]$/g, '').toLowerCase();
    if (host === 'localhost') return true;
    if (ipFamily(host) === 4) return host.startsWith('127.');
    if (ipFamily(host) === 6) return host === '::1';
    return false;
  } catch {
    return false;
  }
}

/** Roles and capabilities from a model's name: a modest guess, the same one Ollama's models get. */
export function describeEndpointModel(provider: string, model: string, local: boolean): ModelDescriptor {
  const lower = model.toLowerCase();
  const isEmbedding = /embed|bge|nomic|minilm|gte|e5-/.test(lower);
  // The big hosted families read pictures too (Gemini, Claude 3+, the full o1/o3 and o4-mini, Grok 4),
  // so a photo of the board can go to the strongest model connected rather than only to a local one.
  const isVision =
    /vl\b|-vl|vision|llava|minicpm-v|moondream|gemma-?3|gpt-4o|gpt-4\.1|gpt-5|pixtral|llama-?4|gemini|claude-(3|opus|sonnet|haiku)|grok-4|(^|\/)o4-mini/.test(lower) ||
    /(^|\/)o[13](-pro)?($|-\d{4})/.test(lower);
  const roles: ModelRole[] = isEmbedding ? ['embedding'] : isVision ? ['vision_ocr', 'reasoning', 'light'] : ['reasoning', 'light'];
  const capabilities: Capability[] = isEmbedding
    ? ['embedding']
    : isVision
      ? ['text', 'structured', 'vision', 'long_context']
      : ['text', 'structured', 'long_context'];
  // Ollama's own /v1 lists its cloud models ("…-cloud") too: answered elsewhere, so not local.
  return { provider, model, roles, capabilities, contextTokens: 32_768, local: local && !runsElsewhere({ name: model }), costInPerMTok: 0, costOutPerMTok: 0 };
}

/**
 * Quick background work (tagging, titles, scoring) goes to the small models of a list when it has
 * any: on a paid API every page tagged by the strongest model is paid for at its price.
 */
function withLightWork(models: ModelDescriptor[]): ModelDescriptor[] {
  const chat = models.filter((m) => m.roles.includes('reasoning'));
  if (!chat.some((m) => strengthTier(m.model) === 1)) return models;
  return models.map((m) => (m.roles.includes('reasoning') && strengthTier(m.model) !== 1 ? { ...m, roles: m.roles.filter((r) => r !== 'light') } : m));
}

/**
 * OpenAI's reasoning models (the o-series, GPT-5) refuse `max_tokens` and any temperature but the
 * default, and count their thinking against the token limit. Known by name so the first request is
 * already right; anything else a server refuses is learned from its answer (see `complete`).
 */
const REASONING_NAME = /(^|\/)(o\d+(-mini)?|gpt-5(\.\d+)?)(?![\w.]*-chat)([-.:]|$)/;

/** Thinking room added on top of a reasoning model's answer limit, so the thinking cannot eat the answer. */
const REASONING_ALLOWANCE = 16_000;

interface ModelParams {
  tokens: 'max_tokens' | 'max_completion_tokens';
  temperature: boolean;
  stop: boolean;
}

export class OpenAICompatibleProvider implements Provider {
  readonly id: string;
  readonly local: boolean;
  readonly capabilities: ReadonlySet<Capability> = new Set(['text', 'structured', 'vision', 'embedding', 'long_context']);

  readonly #baseUrl: string;
  readonly #apiKey: string | null;
  readonly #only: readonly string[];
  readonly #timeoutMs: number;
  readonly #fetch: typeof fetch;

  #models: ModelDescriptor[] = [];
  #listedAt = 0;
  /** What this server accepted for structured output, once learned. */
  #format: 'json_schema' | 'json_object' | 'none' = 'json_schema';
  /** Per model: which token-limit name, and whether temperature and stop may be sent — guessed, then learned. */
  #params = new Map<string, ModelParams>();

  #paramsFor(model: string): ModelParams {
    let known = this.#params.get(model);
    if (!known) {
      const reasoning = REASONING_NAME.test(model.toLowerCase());
      known = { tokens: reasoning ? 'max_completion_tokens' : 'max_tokens', temperature: !reasoning, stop: true };
      this.#params.set(model, known);
    }
    return known;
  }

  constructor(options: OpenAICompatibleOptions) {
    this.id = options.id;
    this.#baseUrl = withoutTrailingSlashes(options.baseUrl);
    this.#apiKey = options.apiKey?.trim() ? options.apiKey.trim() : null;
    this.#only = (options.models ?? []).map((m) => m.trim()).filter((m) => m.length > 0);
    this.#timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.#fetch = options.fetchImpl ?? fetch;
    this.local = isLoopbackUrl(this.#baseUrl);
  }

  async health(): Promise<HealthState> {
    const listed = await this.listModels();
    if (!listed.ok) return { status: 'down', reason: listed.error.message, checkedAt: instant(Date.now()) };
    if (listed.value.length === 0) return { status: 'down', reason: 'the server answered, but offers no model', checkedAt: instant(Date.now()) };
    return { status: 'up', models: listed.value.map((m) => m.model), checkedAt: instant(Date.now()) };
  }

  async listModels(): Promise<Result<readonly ModelDescriptor[], AtlasError>> {
    if (this.#models.length > 0 && Date.now() - this.#listedAt < LIST_TTL_MS) return ok(this.#models);
    const response = await this.#request('/models', { method: 'GET' });
    let ids: string[] = [];
    if (response.ok) {
      const data = (response.value as { data?: { id?: unknown }[] }).data;
      ids = Array.isArray(data)
        ? data.map((m) => (m !== null && typeof m === 'object' && typeof m.id === 'string' ? m.id : '')).filter((id) => id.length > 0)
        : [];
    } else if (this.#only.length === 0) {
      return response;
    }
    // Named models are offered even when the server will not list them (some hosted APIs do not).
    // A whole list is cut to what can hold a conversation: speech, image and completion-only models
    // would only fail. A model the student named is theirs to choose and is kept as named.
    const chosen = this.#only.length > 0 ? this.#only : ids.filter(isChatOrEmbeddingModel);
    this.#models = withLightWork(chosen.slice(0, 200).map((model) => describeEndpointModel(this.id, model, this.local)));
    this.#listedAt = Date.now();
    return ok(this.#models);
  }

  async complete(req: CompletionRequest): Promise<Result<CompletionResponse, AtlasError>> {
    const started = Date.now();
    const base: Record<string, unknown> = {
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
    };
    const params = this.#paramsFor(req.model);

    // Structured output, stepped down once per refusal and remembered for this server; a refused
    // parameter (a token-limit name, a temperature, stop sequences) dropped or renamed for this
    // model and remembered. Each can change only once, so this ends.
    for (;;) {
      const body = { ...base };
      if (req.maxTokens !== undefined) {
        body[params.tokens] = params.tokens === 'max_completion_tokens' ? req.maxTokens + REASONING_ALLOWANCE : req.maxTokens;
      }
      if (req.temperature !== undefined && params.temperature) body.temperature = req.temperature;
      if (req.stopSequences !== undefined && req.stopSequences.length > 0 && params.stop) body.stop = [...req.stopSequences];
      if (req.jsonSchema !== undefined && this.#format === 'json_schema') {
        body.response_format = { type: 'json_schema', json_schema: { name: 'atlas', strict: true, schema: req.jsonSchema } };
      } else if (req.jsonSchema !== undefined && this.#format === 'json_object') {
        body.response_format = { type: 'json_object' };
      }
      const response = await this.#request('/chat/completions', { method: 'POST', body: JSON.stringify(body) }, req.signal);
      if (!response.ok) {
        const refusedFormat =
          req.jsonSchema !== undefined && this.#format !== 'none' && response.error.kind === 'validation_failed' && /response_format|json_schema|json_object|schema/i.test(response.error.message);
        if (refusedFormat) {
          this.#format = this.#format === 'json_schema' ? 'json_object' : 'none';
          continue;
        }
        if (response.error.kind === 'validation_failed') {
          const said = response.error.message;
          if (req.maxTokens !== undefined && params.tokens === 'max_tokens' && /max_tokens/.test(said) && /max_completion_tokens/.test(said)) {
            params.tokens = 'max_completion_tokens';
            continue;
          }
          if (req.temperature !== undefined && params.temperature && /temperature/i.test(said)) {
            params.temperature = false;
            continue;
          }
          if (body.stop !== undefined && params.stop && /\bstop\b/i.test(said)) {
            params.stop = false;
            continue;
          }
        }
        return response;
      }
      const answer = response.value as {
        choices?: { message?: { content?: string | null; reasoning_content?: string | null; reasoning?: string | null }; finish_reason?: string }[];
        usage?: { prompt_tokens?: number; completion_tokens?: number };
        model?: string;
      };
      const choice = answer.choices?.[0];
      const message = choice?.message;
      // typeof, not just ??: a hostile server can send content as an object, and .trim() on it throws.
      const content = message?.content;
      const reasoning = message?.reasoning_content ?? message?.reasoning;
      const text = (typeof content === 'string' ? content : '').trim() || (typeof reasoning === 'string' ? reasoning : '').trim();
      if (text.length === 0) return err(atlasError('provider_error', 'the server returned an empty answer', { retryable: true }));
      return ok({
        text,
        model: answer.model ?? req.model,
        promptTokens: tokenCount(answer.usage?.prompt_tokens),
        completionTokens: tokenCount(answer.usage?.completion_tokens),
        latencyMs: Date.now() - started,
        finishReason: choice?.finish_reason === 'length' ? 'length' : 'stop',
      });
    }
  }

  async embed(req: EmbedRequest): Promise<Result<EmbedResponse, AtlasError>> {
    const started = Date.now();
    const response = await this.#request('/embeddings', { method: 'POST', body: JSON.stringify({ model: req.model, input: [...req.inputs] }) });
    if (!response.ok) return response;
    const data = (response.value as { data?: { embedding?: number[]; index?: number }[] } | null)?.data;
    // [...data] throws when data is a non-array truthy value, and a null entry throws in the
    // sort; a hostile reply must fail through Result like every other bad answer.
    if (!Array.isArray(data)) {
      return err(atlasError('provider_error', 'the server returned an embeddings reply that is not a list', { retryable: false }));
    }
    const vectors = data
      .filter((d) => d !== null && typeof d === 'object')
      .sort((a, b) => (a.index ?? 0) - (b.index ?? 0))
      .map((d) => d.embedding ?? []);
    if (vectors.length !== req.inputs.length || vectors.some((v) => !Array.isArray(v) || v.length === 0)) {
      return err(atlasError('provider_error', 'the server returned a different number of embeddings than inputs', { retryable: false }));
    }
    if (vectors.some((v) => v.some((x) => typeof x !== 'number' || !Number.isFinite(x)))) {
      return err(atlasError('provider_error', 'the server returned an embedding that is not a list of numbers', { retryable: false }));
    }
    return ok({ vectors, dimensions: vectors[0]?.length ?? 0, model: req.model, latencyMs: Date.now() - started });
  }

  // --- transport ------------------------------------------------------------------

  async #request(path: string, init: RequestInit, signal?: AbortSignal): Promise<Result<unknown, AtlasError>> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.#timeoutMs);
    const onAbort = () => controller.abort();
    signal?.addEventListener('abort', onAbort, { once: true });
    const headers: Record<string, string> = { 'content-type': 'application/json' };
    if (this.#apiKey) headers.authorization = `Bearer ${this.#apiKey}`;
    try {
      // No redirects: a key is never carried to an address the student did not give.
      const response = await this.#fetch(`${this.#baseUrl}${path}`, { ...init, headers, redirect: 'error', signal: controller.signal });
      if (response.status === 401 || response.status === 403) return err(atlasError('forbidden', 'the server rejected the API key'));
      if (response.status === 429) return err(atlasError('provider_rate_limited', 'the server is rate limiting; try again later', { retryable: true }));
      if (!response.ok) {
        const detail = await readJsonCapped(response)
          .then((raw: unknown) => {
            const b = raw as { error?: { message?: string } | string };
            return typeof b.error === 'string' ? b.error : b.error?.message ?? '';
          })
          .then((text) => withoutKeys(String(text), this.#apiKey))
          .catch(() => '');
        const kind = response.status === 400 || response.status === 422 ? 'validation_failed' : 'provider_error';
        return err(atlasError(kind, `the server answered ${response.status}${detail ? `: ${String(detail).slice(0, 300)}` : ''}`, { retryable: response.status >= 500 }));
      }
      return ok(await readJsonObjectCapped(response));
    } catch (e) {
      const aborted = e instanceof DOMException && e.name === 'AbortError';
      return err(
        atlasError(aborted ? 'provider_timeout' : 'provider_unavailable', aborted ? 'the server did not answer in time' : `could not reach ${this.#baseUrl}`, {
          retryable: true,
          cause: e,
        }),
      );
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
    }
  }
}
