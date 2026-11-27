/**
 * Mock provider.
 *
 * This is not a test fixture bolted on afterwards — it is the reason the whole system can be
 * developed and verified without a model, a GPU, or a token. Every service-level test runs
 * against it, which is also how the "no AI provider available" synthetic student (§58) gets
 * exercised as a first-class path rather than an untested edge case.
 *
 * It can be scripted to fail in the specific ways real providers fail: down, timing out, rate
 * limited, or — the nastiest and most common — returning confident prose where JSON was
 * required.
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
} from '@atlas/contracts';

/** A behaviour that resolves directly to a response or an error. */
export type TerminalBehaviour =
  | { kind: 'reply'; text: string }
  | { kind: 'json'; value: unknown }
  /** Returns prose where a schema was demanded — the most common real-world failure. */
  | { kind: 'malformed'; text?: string }
  | { kind: 'down'; reason?: string }
  | { kind: 'timeout' }
  | { kind: 'rate_limited' };

export type MockBehaviour =
  | TerminalBehaviour
  /** Fails `times` times, then succeeds with `then`. Used to test the retry ladder. */
  | { kind: 'flaky'; times: number; then: TerminalBehaviour };

export interface MockOptions {
  readonly id?: string;
  readonly local?: boolean;
  readonly models?: readonly ModelDescriptor[];
  readonly capabilities?: readonly Capability[];
  readonly latencyMs?: number;
}

export class MockProvider implements Provider {
  readonly id: string;
  readonly local: boolean;
  readonly capabilities: ReadonlySet<Capability>;

  #models: ModelDescriptor[];
  #default: MockBehaviour = { kind: 'reply', text: 'ok' };
  #byTask = new Map<string, MockBehaviour>();
  #flakyCounters = new Map<string, number>();
  #latencyMs: number;
  #healthy = true;

  /** Every request that reached this provider, for assertions about routing. */
  readonly calls: CompletionRequest[] = [];
  readonly embedCalls: EmbedRequest[] = [];

  constructor(options: MockOptions = {}) {
    this.id = options.id ?? 'mock';
    this.local = options.local ?? true;
    this.capabilities = new Set(
      options.capabilities ?? ['text', 'structured', 'vision', 'embedding', 'long_context'],
    );
    this.#latencyMs = options.latencyMs ?? 1;
    this.#models = [...(options.models ?? [defaultModel(this.id, this.local)])];
  }

  // --- scripting ----------------------------------------------------------

  always(behaviour: MockBehaviour): this {
    this.#default = behaviour;
    return this;
  }

  /** Script a behaviour keyed by any substring of the prompt — usually the task kind. */
  when(promptContains: string, behaviour: MockBehaviour): this {
    this.#byTask.set(promptContains, behaviour);
    return this;
  }

  setHealthy(healthy: boolean): this {
    this.#healthy = healthy;
    return this;
  }

  reset(): this {
    this.calls.length = 0;
    this.embedCalls.length = 0;
    this.#flakyCounters.clear();
    return this;
  }

  // --- Provider -----------------------------------------------------------

  async listModels(): Promise<Result<readonly ModelDescriptor[], AtlasError>> {
    if (!this.#healthy) return err(atlasError('provider_unavailable', `${this.id} is down`));
    return ok(this.#models);
  }

  async health(): Promise<HealthState> {
    const checkedAt = instant(Date.now());
    return this.#healthy
      ? { status: 'up', models: this.#models.map((m) => m.model), checkedAt }
      : { status: 'down', reason: 'mock set to unhealthy', checkedAt };
  }

  async complete(req: CompletionRequest): Promise<Result<CompletionResponse, AtlasError>> {
    this.calls.push(req);
    if (!this.#healthy) {
      return err(
        atlasError('provider_unavailable', `${this.id} is down`, { retryable: true }),
      );
    }

    const behaviour = this.#resolve(req);
    switch (behaviour.kind) {
      case 'down':
        return err(
          atlasError('provider_unavailable', behaviour.reason ?? `${this.id} is down`, {
            retryable: true,
          }),
        );
      case 'timeout':
        return err(
          atlasError('provider_timeout', `${this.id} timed out`, { retryable: true }),
        );
      case 'rate_limited':
        return err(
          atlasError('provider_rate_limited', `${this.id} rate limited`, { retryable: true }),
        );
      case 'malformed':
        return ok(
          this.#response(
            req,
            behaviour.text ??
              "Certainly! Here's the analysis you asked for: the student appears to have made a small error.",
          ),
        );
      case 'json':
        return ok(this.#response(req, JSON.stringify(behaviour.value)));
      case 'reply':
        return ok(this.#response(req, behaviour.text));
      default: {
        const exhaustive: never = behaviour;
        return exhaustive;
      }
    }
  }

  async embed(req: EmbedRequest): Promise<Result<EmbedResponse, AtlasError>> {
    this.embedCalls.push(req);
    if (!this.#healthy) {
      return err(atlasError('provider_unavailable', `${this.id} is down`, { retryable: true }));
    }
    // Deterministic pseudo-embeddings: same text always yields the same vector, so retrieval
    // tests are reproducible without a model.
    const dimensions = 8;
    const vectors = req.inputs.map((text) => {
      const v = new Array<number>(dimensions).fill(0);
      for (let i = 0; i < text.length; i++) {
        v[i % dimensions] = (v[i % dimensions] ?? 0) + text.charCodeAt(i);
      }
      const norm = Math.hypot(...v) || 1;
      return v.map((x) => x / norm);
    });
    return ok({ vectors, dimensions, model: req.model, latencyMs: this.#latencyMs });
  }

  // --- internals ----------------------------------------------------------

  /** Resolves `flaky` into a concrete behaviour, so the caller never sees it. */
  #resolve(req: CompletionRequest): TerminalBehaviour {
    const haystack = req.messages.map((m) => m.content).join('\n');
    let behaviour = this.#default;
    for (const [needle, b] of this.#byTask) {
      if (haystack.includes(needle)) {
        behaviour = b;
        break;
      }
    }
    if (behaviour.kind === 'flaky') {
      const key = JSON.stringify(behaviour);
      const seen = this.#flakyCounters.get(key) ?? 0;
      this.#flakyCounters.set(key, seen + 1);
      return seen < behaviour.times ? { kind: 'down', reason: 'flaky' } : behaviour.then;
    }
    return behaviour;
  }

  #response(req: CompletionRequest, text: string): CompletionResponse {
    return {
      text,
      promptTokens: estimateTokens(req.messages.map((m) => m.content).join(' ')),
      completionTokens: estimateTokens(text),
      latencyMs: this.#latencyMs,
      model: req.model,
      finishReason: 'stop',
    };
  }
}

/** Rough token estimate: ~4 characters per token. Good enough for budgeting. */
export const estimateTokens = (text: string): number => Math.ceil(text.length / 4);

function defaultModel(provider: string, local: boolean): ModelDescriptor {
  return {
    provider,
    model: 'mock-model',
    roles: ['reasoning', 'light', 'vision_ocr', 'embedding'],
    capabilities: ['text', 'structured', 'vision', 'embedding', 'long_context'],
    contextTokens: 32_768,
    local,
    costInPerMTok: local ? 0 : 1,
    costOutPerMTok: local ? 0 : 3,
  };
}
