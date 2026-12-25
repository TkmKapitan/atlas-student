/**
 * Ollama provider — local inference.
 *
 * This is the default path for everything: local first, cloud only when local genuinely
 * cannot do the job (AI_ARCHITECTURE §2.2). It talks the native `/api/chat` surface rather
 * than the OpenAI-compatible shim, because the native one exposes `format` (JSON-schema
 * constrained decoding) and `keep_alive`, and both matter here.
 *
 * `keep_alive` matters more than it looks: with an 8 GB card (for example) only one model fits at a time,
 * so a naive caller alternating between the reasoning and vision models evicts and reloads
 * weights on every single call — turning a quick grade into a long wait.
 */

import { isLoopbackUrl } from './openai-compatible.ts';
import { readJsonObjectCapped, readTextCapped } from './read-capped.ts';
import { tokenCount } from './usage.ts';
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

export interface OllamaOptions {
  readonly baseUrl?: string;
  readonly id?: string;
  /** How long a model stays resident after a call. Longer avoids reload thrash. */
  readonly keepAlive?: string;
  readonly timeoutMs?: number;
  /** Injected for tests. */
  readonly fetchImpl?: typeof fetch;
}

interface OllamaTag {
  name: string;
  size?: number;
  details?: { parameter_size?: string; quantization_level?: string; family?: string };
  /** Set for Ollama's cloud models: listed by this daemon, run on another machine (ollama.com). */
  remote_host?: string;
  remote_model?: string;
}

/**
 * Whether a listed model runs somewhere else: Ollama's cloud models ("gpt-oss:120b-cloud") are
 * listed by the daemon on this computer but answered on ollama.com, so what is sent leaves it.
 */
export function runsElsewhere(tag: OllamaTag): boolean {
  return (
    (typeof tag.remote_host === 'string' && tag.remote_host.trim() !== '') ||
    (typeof tag.remote_model === 'string' && tag.remote_model.trim() !== '') ||
    /[-:]cloud$/i.test(tag.name)
  );
}

export class OllamaProvider implements Provider {
  readonly id: string;
  /** Local when its address is this machine; an Ollama elsewhere is a cloud provider like any other. */
  readonly local: boolean;
  readonly capabilities: ReadonlySet<Capability> = new Set([
    'text',
    'structured',
    'vision',
    'embedding',
    'long_context',
  ]);

  readonly #baseUrl: string;
  readonly #keepAlive: string;
  readonly #timeoutMs: number;
  readonly #fetch: typeof fetch;

  constructor(options: OllamaOptions = {}) {
    this.id = options.id ?? 'ollama';
    this.#baseUrl = (
      options.baseUrl ??
      process.env.OLLAMA_BASE_URL ??
      'http://127.0.0.1:11434'
    ).replace(/\/$/, '');
    this.local = isLoopbackUrl(this.#baseUrl);
    this.#keepAlive = options.keepAlive ?? '10m';
    this.#timeoutMs = options.timeoutMs ?? 120_000;
    this.#fetch = options.fetchImpl ?? globalThis.fetch;
  }

  async health(): Promise<HealthState> {
    const checkedAt = instant(Date.now());
    const models = await this.listModels();
    if (!models.ok) {
      return {
        status: 'down',
        // The overwhelmingly common cause, and worth naming rather than making the student guess.
        reason: `${models.error.message} — is Ollama running? (${this.#baseUrl})`,
        checkedAt,
      };
    }
    if (models.value.length === 0) {
      return {
        status: 'degraded',
        reason: 'Ollama is running but no models are installed — run: pnpm ai:setup',
        checkedAt,
      };
    }
    return { status: 'up', models: models.value.map((m) => m.model), checkedAt };
  }

  async listModels(): Promise<Result<readonly ModelDescriptor[], AtlasError>> {
    // A list of what is installed answers in milliseconds or not at all. With the two minutes a
    // generation may take, "Check again" sat on "…" so long it looked as if it did nothing.
    const res = await this.#request<{ models?: OllamaTag[] }>('GET', '/api/tags', undefined, undefined, 8_000);
    if (!res.ok) return res;
    // A broken or hostile server can answer with models as an object, or entries without a
    // name; .map and describeModel would throw on either, past the Result channel.
    const tags = res.value?.models;
    if (!Array.isArray(tags)) {
      return err(atlasError('provider_error', 'Ollama returned a model list that is not a list'));
    }
    const models = tags.filter((t) => typeof t?.name === 'string').map((t) => describeModel(this.id, t, this.local));
    return ok(models);
  }

  async complete(req: CompletionRequest): Promise<Result<CompletionResponse, AtlasError>> {
    const started = Date.now();

    const body: Record<string, unknown> = {
      model: req.model,
      stream: false,
      keep_alive: this.#keepAlive,
      messages: req.messages.map((m) => ({
        role: m.role,
        content: m.content,
        ...(m.images?.length ? { images: m.images } : {}),
      })),
      options: {
        temperature: req.temperature ?? 0.2,
        num_ctx: contextFor(req),
        ...(req.maxTokens ? { num_predict: req.maxTokens } : {}),
        ...(req.stopSequences?.length ? { stop: [...req.stopSequences] } : {}),
      },
    };

    // Constrained decoding: Ollama accepts a JSON Schema directly and enforces it during
    // sampling, which is far more reliable than asking politely in the prompt.
    if (req.jsonSchema) body.format = req.jsonSchema;

    // Transcribing a dense page can legitimately run for minutes on a local GPU, so a task
    // that knows it needs longer may say so. The default stays short.
    const res = await this.#request<OllamaChatResponse>(
      'POST',
      '/api/chat',
      body,
      req.signal,
      req.timeoutMs,
    );
    if (!res.ok) return res;

    const data = res.value;
    return ok({
      // typeof, not just ??: a hostile server can send content as an object, and the
      // orchestrator's raw.trim() would throw on it.
      text: typeof data.message?.content === 'string' ? data.message.content : '',
      promptTokens: tokenCount(data.prompt_eval_count),
      completionTokens: tokenCount(data.eval_count),
      latencyMs: Date.now() - started,
      model: data.model ?? req.model,
      finishReason: data.done_reason === 'length' ? 'length' : 'stop',
    });
  }

  async embed(req: EmbedRequest): Promise<Result<EmbedResponse, AtlasError>> {
    const started = Date.now();
    const res = await this.#request<{ embeddings?: number[][] }>('POST', '/api/embed', {
      model: req.model,
      input: [...req.inputs],
      keep_alive: this.#keepAlive,
    });
    if (!res.ok) return res;

    const vectors = res.value?.embeddings;
    if (!Array.isArray(vectors) || vectors.length !== req.inputs.length) {
      return err(
        atlasError('provider_error', 'Ollama returned a different number of embeddings than inputs', {
          details: { expected: req.inputs.length, actual: Array.isArray(vectors) ? vectors.length : 0 },
        }),
      );
    }
    // String elements used to pass the count check and yield a bogus dimension.
    if (vectors.some((v) => !Array.isArray(v) || v.length === 0 || v.some((x) => typeof x !== 'number' || !Number.isFinite(x)))) {
      return err(atlasError('provider_error', 'Ollama returned an embedding that is not a list of numbers'));
    }
    return ok({
      vectors,
      dimensions: vectors[0]?.length ?? 0,
      model: req.model,
      latencyMs: Date.now() - started,
    });
  }

  // --- transport ----------------------------------------------------------

  async #request<T>(
    method: 'GET' | 'POST',
    path: string,
    body?: unknown,
    signal?: AbortSignal,
    timeoutMs?: number,
  ): Promise<Result<T, AtlasError>> {
    const budget = timeoutMs && timeoutMs > 0 ? timeoutMs : this.#timeoutMs;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), budget);
    if (signal) signal.addEventListener('abort', () => controller.abort(), { once: true });

    try {
      const response = await this.#fetch(`${this.#baseUrl}${path}`, {
        // A local model gets everything unredacted; a redirect must not carry that elsewhere.
        redirect: 'error',
        method,
        signal: controller.signal,
        ...(body !== undefined
          ? { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }
          : {}),
      });

      if (!response.ok) {
        const text = await readTextCapped(response);
        return err(
          atlasError(
            response.status === 404 ? 'not_found' : 'provider_error',
            `Ollama ${method} ${path} failed: ${response.status} ${text.slice(0, 300)}`,
            {
              details: { status: response.status, path },
              // 404 usually means the model is not pulled — retrying will not fix that.
              retryable: response.status >= 500,
            },
          ),
        );
      }

      return ok((await readJsonObjectCapped(response)) as T);
    } catch (e) {
      const aborted = e instanceof Error && e.name === 'AbortError';
      return err(
        atlasError(
          aborted ? 'provider_timeout' : 'provider_unavailable',
          aborted
            ? `Ollama timed out after ${budget}ms`
            : `cannot reach Ollama at ${this.#baseUrl}`,
          { retryable: true, cause: e },
        ),
      );
    } finally {
      clearTimeout(timer);
    }
  }
}

interface OllamaChatResponse {
  model?: string;
  message?: { content?: string };
  prompt_eval_count?: number;
  eval_count?: number;
  done_reason?: string;
}

/**
 * Infer roles and capabilities from a model name. A heuristic, and deliberately a modest one:
 * `hw-probe` overwrites these with measured values, and a guess must never outrank a
 * measurement taken on the actual GPU.
 */
export function describeModel(provider: string, tag: OllamaTag, local = true): ModelDescriptor {
  const name = tag.name;
  const lower = name.toLowerCase();

  const isEmbedding = /embed|bge|nomic|minilm|gte/.test(lower);
  const isVision = /vl|vision|llava|minicpm-v|moondream|gemma3/.test(lower);
  const params = parseParams(tag.details?.parameter_size) ?? parseParams(lower);
  const isSmall = params !== undefined && params <= 4;

  const roles: ModelRole[] = isEmbedding
    ? ['embedding']
    : isVision
      ? ['vision_ocr']
      : isSmall
        ? ['light']
        : ['reasoning'];

  const capabilities: Capability[] = isEmbedding
    ? ['embedding']
    : isVision
      ? ['text', 'structured', 'vision']
      : ['text', 'structured', 'long_context'];

  return {
    provider,
    model: name,
    roles,
    capabilities,
    contextTokens: 32_768,
    local: local && !runsElsewhere(tag),
    costInPerMTok: 0,
    costOutPerMTok: 0,
  };
}

function parseParams(text: string | undefined): number | undefined {
  // typeof too: a hostile tags reply can carry parameter_size as a number, and .match throws.
  if (!text || typeof text !== 'string') return undefined;
  // "7B", "70.6B": a short field — cut short, so a hostile long run of digits costs nothing.
  const m = text.slice(0, 64).match(/(\d+(?:\.\d+)?)\s*b/i);
  return m ? Number(m[1]) : undefined;
}

/**
 * The context window to ask Ollama for.
 *
 * Ollama's default is 4096 tokens, and a picture of a page alone takes most of that: a tall page
 * of handwritten notes at 2000 px is three to four thousand image tokens for a Qwen-VL model. The
 * answer then has no room left and stops mid-line — a page read as far as "e^{y^2} \\" and no
 * further. So the window is sized for what is sent plus what may come back, in powers of two,
 * and capped where a 7B model still fits beside its cache on an 8 GB card.
 */
export function contextFor(req: CompletionRequest): number {
  const textTokens = Math.ceil(req.messages.reduce((n, m) => n + m.content.length, 0) / 3);
  const imageTokens = req.messages.reduce((n, m) => n + (m.images?.length ?? 0), 0) * 5000;
  const wanted = textTokens + imageTokens + (req.maxTokens ?? 2048) + 256;
  // Two sizes only, and the smaller is big enough for almost everything. Ollama reloads a model
  // whenever the context size changes — a new helper process, seconds of loading — so asking for
  // 4k, then 16k, then 8k in turn reloaded it on nearly every call.
  return wanted <= 8192 ? 8192 : 16_384;
}
