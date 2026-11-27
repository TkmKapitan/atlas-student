/**
 * Provider and model registry.
 *
 * Nothing above `@atlas/ai` names a provider or a model — callers name a *task*. This is the
 * table the router resolves that task against. Registering a provider is one call plus a
 * config row, which is what makes §69 ("build for evolution") cheap rather than aspirational.
 */

import type {
  Provider,
  ModelDescriptor,
  ModelRole,
  Capability,
  HealthState,
  IsoInstant,
} from '@atlas/contracts';
import { instant } from '@atlas/contracts';
import { type DataPolicy, DEFAULT_CLOUD_POLICY, LOCAL_POLICY } from './redaction.ts';

export interface RegisteredProvider {
  readonly provider: Provider;
  readonly policy: DataPolicy;
  /** Lower runs first. Local providers should sit below cloud ones. */
  readonly priority: number;
  readonly enabled: boolean;
}

export interface ModelEntry extends ModelDescriptor {
  /** Measured quality 0..1 from `hw-probe`, per role. Absent until benchmarked. */
  readonly quality?: Partial<Record<ModelRole, number>>;
  readonly tokensPerSec?: number;
  readonly enabled: boolean;
}

interface HealthCacheEntry {
  readonly state: HealthState;
  readonly at: number;
}

export class ProviderRegistry {
  #providers = new Map<string, RegisteredProvider>();
  #models: ModelEntry[] = [];
  #health = new Map<string, HealthCacheEntry>();
  #healthTtlMs: number;

  constructor(healthTtlMs = 15_000) {
    this.#healthTtlMs = healthTtlMs;
  }

  register(
    provider: Provider,
    options: { policy?: DataPolicy; priority?: number; enabled?: boolean } = {},
  ): this {
    this.#providers.set(provider.id, {
      provider,
      // Local providers see everything — the data never leaves the device.
      policy: options.policy ?? (provider.local ? LOCAL_POLICY : DEFAULT_CLOUD_POLICY),
      priority: options.priority ?? (provider.local ? 10 : 100),
      enabled: options.enabled ?? true,
    });
    return this;
  }

  /** A provider the student removed: gone, with every model it offered. */
  unregister(providerId: string): this {
    this.#providers.delete(providerId);
    this.#models = this.#models.filter((m) => m.provider !== providerId);
    this.#health.delete(providerId);
    return this;
  }

  addModels(...models: ModelEntry[]): this {
    for (const m of models) {
      const i = this.#models.findIndex((x) => x.provider === m.provider && x.model === m.model);
      if (i >= 0) this.#models[i] = m;
      else this.#models.push(m);
    }
    return this;
  }

  get(providerId: string): RegisteredProvider | undefined {
    return this.#providers.get(providerId);
  }

  providers(): RegisteredProvider[] {
    return [...this.#providers.values()]
      .filter((p) => p.enabled)
      .sort((a, b) => a.priority - b.priority);
  }

  models(): readonly ModelEntry[] {
    return this.#models.filter((m) => m.enabled);
  }

  /**
   * Candidate models for a role, best first.
   *
   * Ranking prefers measured quality where `hw-probe` has produced it, then local over cloud,
   * then throughput. Falling back to declared order only when nothing has been benchmarked is
   * deliberate: a training-cutoff guess about which model is best must never outrank a real
   * measurement on this GPU.
   */
  candidatesFor(role: ModelRole, requires: readonly Capability[] = []): ModelEntry[] {
    return this.models()
      .filter((m) => m.roles.includes(role))
      .filter((m) => requires.every((c) => m.capabilities.includes(c)))
      .filter((m) => this.#providers.get(m.provider)?.enabled)
      .sort((a, b) => {
        const qa = a.quality?.[role] ?? -1;
        const qb = b.quality?.[role] ?? -1;
        if (qa !== qb) return qb - qa;
        if (a.local !== b.local) return a.local ? -1 : 1;
        return (b.tokensPerSec ?? 0) - (a.tokensPerSec ?? 0);
      });
  }

  #resting = new Map<string, { until: number; reason: string }>();

  /** A provider that refused for its allowance rests until then: down to the router, skipped by the orchestrator. */
  coolDown(providerId: string, untilMs: number, reason: string): void {
    this.#resting.set(providerId, { until: untilMs, reason });
  }

  isResting(providerId: string, nowMs: number = Date.now()): boolean {
    const rest = this.#resting.get(providerId);
    if (!rest) return false;
    if (nowMs >= rest.until) {
      this.#resting.delete(providerId);
      return false;
    }
    return true;
  }

  /** Health with a short TTL, so a routing decision does not ping every provider every time. */
  async healthOf(providerId: string, now: IsoInstant = instant(Date.now())): Promise<HealthState> {
    const nowMs = Date.parse(now);
    const rest = this.#resting.get(providerId);
    if (rest && this.isResting(providerId, nowMs)) {
      return { status: 'down', reason: `resting after a refused allowance until ${new Date(rest.until).toISOString()}: ${rest.reason}`, checkedAt: now };
    }
    const cached = this.#health.get(providerId);
    if (cached && nowMs - cached.at < this.#healthTtlMs) return cached.state;

    const registered = this.#providers.get(providerId);
    if (!registered) {
      return { status: 'down', reason: 'provider not registered', checkedAt: now };
    }
    const state = await registered.provider.health();
    this.#health.set(providerId, { state, at: nowMs });
    return state;
  }

  invalidateHealth(providerId?: string): void {
    if (providerId) this.#health.delete(providerId);
    else this.#health.clear();
  }

  clear(): void {
    this.#providers.clear();
    this.#models = [];
    this.#health.clear();
  }
}
