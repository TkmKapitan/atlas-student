/**
 * How much money ATLAS may spend on cloud models in a month, in Turkish lira — set by the student
 * on the AI screen.
 *
 * The default is 0: no paid model is ever offered (OpenRouter lists only its free models) and the
 * budget governor refuses any call that would cost anything. A student who raises the limit lets
 * OpenRouter list its paid models at their real prices; the governor estimates every call before it
 * is sent and refuses the one that would pass the month's limit. Providers bill in dollars, so the
 * limit is turned into dollars at a rate the student sets beside it (rates move; the screen asks for
 * today's). A key on OpenRouter can carry a credit limit of its own — the guide suggests one too.
 */

import { z } from 'zod';
import { ok, err, atlasError, type Result, type AtlasError } from '@atlas/contracts';
import type { AtlasApp } from './app.ts';
import { registerEndpoints } from './ai-endpoints.ts';

const KEY = 'ai.spend_limit';
/** A starting rate only; the student is asked to put in the day's. */
export const DEFAULT_USD_TRY = 45;
export const MAX_MONTHLY_TRY = 100_000;

export interface SpendLimit {
  /** The month's limit in lira; 0 means free models only. */
  readonly monthlyTry: number;
  /** Lira to one dollar, as the student set it. */
  readonly usdTry: number;
  /** Spent over the last thirty days, in dollars as billed and in lira at that rate. */
  readonly spentUsd: number;
  readonly spentTry: number;
}

const input = z.object({
  monthlyTry: z.number().finite().min(0).max(MAX_MONTHLY_TRY),
  usdTry: z.number().finite().min(1).max(10_000),
});

function stored(app: AtlasApp): { monthlyTry: number; usdTry: number } | null {
  const row = app.store.db.get<{ value_json: string }>('SELECT value_json FROM setting WHERE key = ?', [KEY]);
  if (!row) return null;
  try {
    const parsed = input.safeParse(JSON.parse(row.value_json));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

export function spendLimit(app: AtlasApp): SpendLimit {
  const s = stored(app) ?? { monthlyTry: 0, usdTry: DEFAULT_USD_TRY };
  const spentUsd = app.ai.budget.usage(app.now).monthlyUsd;
  return { ...s, spentUsd, spentTry: Math.round(spentUsd * s.usdTry * 100) / 100 };
}

export function setSpendLimit(app: AtlasApp, raw: unknown): Result<SpendLimit, AtlasError> {
  const parsed = input.safeParse(raw);
  if (!parsed.success) {
    return err(atlasError('validation_failed', `the limit must be 0 to ${MAX_MONTHLY_TRY} lira and the rate 1 to 10000 lira to a dollar`));
  }
  app.store.db.run(
    `INSERT INTO setting (key, value_json, updated_at) VALUES (?, ?, ?)
       ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`,
    [KEY, JSON.stringify(parsed.data), app.now],
  );
  applySpendLimit(app);
  return ok(spendLimit(app));
}

/**
 * The stored limit, put to work: the governor's month (and day — the month's whole allowance may
 * be used in one day), and OpenRouter registered again with paid models allowed or not.
 * Nothing stored leaves things as the app opened them (free only, unless the environment says).
 */
export function applySpendLimit(app: AtlasApp): void {
  const s = stored(app);
  if (!s) return;
  const monthlyUsd = s.monthlyTry / s.usdTry;
  app.ai.budget.setLimits({ monthlyUsd, dailyUsd: monthlyUsd });
  registerEndpoints(app.store, app.registry, { allowPaid: s.monthlyTry > 0 });
}
