/**
 * Cost governance (§56).
 *
 * The default posture is `$0` — cloud is off until the student turns it on. When it is on,
 * the governor sits above the router and can veto a dispatch *before* it happens, because a
 * budget that is only checked after the money is spent is not a budget.
 *
 * Local calls are recorded too, with cost 0. Latency and volume still matter: an 8 GB GPU
 * has a real throughput ceiling, and knowing the system fired 400 local calls to grade one
 * exam is exactly as useful as knowing it spent a dollar.
 */

import { type IsoInstant, epochMs } from '@atlas/contracts';

export interface Spend {
  readonly at: IsoInstant;
  readonly usd: number;
  readonly provider: string;
  readonly model: string;
  readonly taskKind: string;
  readonly local: boolean;
  readonly promptTokens: number;
  readonly completionTokens: number;
  readonly latencyMs: number;
}

export interface BudgetLimits {
  readonly monthlyUsd: number;
  readonly dailyUsd: number;
  /** A single call that would cost more than this is refused outright. */
  readonly perCallUsd: number;
}

export const DEFAULT_LIMITS: BudgetLimits = {
  monthlyUsd: 0,
  dailyUsd: 0,
  perCallUsd: 0.5,
};

export interface BudgetVerdict {
  readonly allowed: boolean;
  readonly reason: string;
  readonly estimateUsd: number;
  readonly remainingDailyUsd: number;
  readonly remainingMonthlyUsd: number;
}

const DAY_MS = 86_400_000;

export class BudgetGovernor {
  #limits: BudgetLimits;
  #history: Spend[] = [];

  constructor(limits: Partial<BudgetLimits> = {}) {
    this.#limits = { ...DEFAULT_LIMITS, ...limits };
  }

  get limits(): BudgetLimits {
    return this.#limits;
  }

  /** New limits from now on (the spending so far still counts against them). */
  setLimits(limits: Partial<BudgetLimits>): void {
    this.#limits = { ...this.#limits, ...limits };
  }

  /** Estimated cost of a call, in USD, from token counts and per-MTok pricing. */
  static estimate(
    promptTokens: number,
    completionTokens: number,
    costInPerMTok: number,
    costOutPerMTok: number,
  ): number {
    return (
      (promptTokens / 1_000_000) * costInPerMTok +
      (completionTokens / 1_000_000) * costOutPerMTok
    );
  }

  /**
   * Ask permission before dispatching. Local calls always pass — there is no meter to run
   * down, and refusing them would disable the system's offline mode for no benefit.
   */
  check(estimateUsd: number, now: IsoInstant, local: boolean): BudgetVerdict {
    const daily = this.spentSince(now, DAY_MS);
    const monthly = this.spentSince(now, 30 * DAY_MS);
    const remainingDailyUsd = Math.max(0, this.#limits.dailyUsd - daily);
    const remainingMonthlyUsd = Math.max(0, this.#limits.monthlyUsd - monthly);

    if (local) {
      return {
        allowed: true,
        reason: 'local inference is not metered',
        estimateUsd: 0,
        remainingDailyUsd,
        remainingMonthlyUsd,
      };
    }

    const base = { estimateUsd, remainingDailyUsd, remainingMonthlyUsd };

    if (this.#limits.monthlyUsd <= 0) {
      // "Free models only" (0 TL): a model that costs nothing is still asked; nothing is spent.
      if (estimateUsd === 0) return { ...base, allowed: true, reason: 'a free model — nothing is spent' };
      return {
        ...base,
        allowed: false,
        reason: 'cloud spending is disabled (monthly budget is $0) — enable it in settings',
      };
    }
    // A cost that is not a finite non-negative number is a lying endpoint, not a free call.
    // Refuse it: NaN would make every comparison below false and silently disable the caps.
    if (!Number.isFinite(estimateUsd) || estimateUsd < 0) {
      return {
        ...base,
        allowed: false,
        reason: 'the cost estimate is not a usable number — refused rather than guessed',
      };
    }
    if (!Number.isFinite(daily) || !Number.isFinite(monthly)) {
      return {
        ...base,
        allowed: false,
        reason: 'a recorded call reported an unusable cost — cloud spending is halted until it leaves the window',
      };
    }
    if (estimateUsd > this.#limits.perCallUsd) {
      return {
        ...base,
        allowed: false,
        reason: `single call estimate $${estimateUsd.toFixed(4)} exceeds the per-call cap $${this.#limits.perCallUsd}`,
      };
    }
    if (estimateUsd > remainingDailyUsd) {
      return { ...base, allowed: false, reason: `daily budget exhausted ($${daily.toFixed(4)} spent)` };
    }
    if (estimateUsd > remainingMonthlyUsd) {
      return {
        ...base,
        allowed: false,
        reason: `monthly budget exhausted ($${monthly.toFixed(4)} spent)`,
      };
    }
    return { ...base, allowed: true, reason: 'within budget' };
  }

  record(spend: Spend): void {
    // An unusable cost counts as the whole budget spent, so every later cloud check fails
    // closed — never as zero (a free call) and never as NaN (which disables the caps).
    this.#history.push(Number.isFinite(spend.usd) && spend.usd >= 0 ? spend : { ...spend, usd: Infinity });
  }

  spentSince(now: IsoInstant, windowMs: number): number {
    const cutoff = epochMs(now) - windowMs;
    return this.#history
      .filter((s) => epochMs(s.at) >= cutoff)
      // Hydrated rows may carry an unusable cost too; the same fail-closed rule applies.
      .reduce((a, s) => a + (Number.isFinite(s.usd) && s.usd >= 0 ? s.usd : Infinity), 0);
  }

  /** Usage summary for the settings screen — cloud cost *and* local volume. */
  usage(now: IsoInstant): {
    dailyUsd: number;
    monthlyUsd: number;
    callsToday: number;
    localCallsToday: number;
    avgLatencyMs: number;
  } {
    const cutoff = epochMs(now) - DAY_MS;
    const today = this.#history.filter((s) => epochMs(s.at) >= cutoff);
    return {
      dailyUsd: this.spentSince(now, DAY_MS),
      monthlyUsd: this.spentSince(now, 30 * DAY_MS),
      callsToday: today.length,
      localCallsToday: today.filter((s) => s.local).length,
      avgLatencyMs:
        today.length === 0 ? 0 : today.reduce((a, s) => a + s.latencyMs, 0) / today.length,
    };
  }

  /** Restore history from `ai_call` rows on startup. */
  hydrate(history: readonly Spend[]): void {
    this.#history = [...history];
  }
}
