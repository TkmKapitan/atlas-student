/**
 * The application context.
 *
 * Everything a use-case needs, assembled once: the store, the AI orchestrator, and a clock.
 * The clock is injected rather than read ambiently so that "student with an exam tomorrow" is
 * a fixture rather than a test that only passes on the right day.
 */

import {
  systemClock,
  instant,
  type Clock,
  type IsoInstant,
  type CalendarDate,
  toCalendarDate,
  isErr,
  type Result,
  type AtlasError,
  ok,
} from '@atlas/contracts';
import { Store, openAtlas, type OpenOptions, type BackupInfo } from '@atlas/store';
import { registerEndpoints } from './ai-endpoints.ts';
import { applySpendLimit } from './ai-spend.ts';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import {
  Orchestrator,
  ProviderRegistry,
  BudgetGovernor,
  OllamaProvider,
  OpenRouterProvider,
  MemoryCache,
} from '@atlas/ai';

export interface AppOptions extends OpenOptions {
  readonly clock?: Clock;
  /** Skip provider registration entirely — used by tests that must not touch the network. */
  readonly noProviders?: boolean;
  readonly registry?: ProviderRegistry;
}

export class AtlasApp {
  readonly store: Store;
  readonly clock: Clock;
  readonly ai: Orchestrator;
  readonly registry: ProviderRegistry;
  readonly startupBackup: BackupInfo | null;
  readonly warnings: readonly string[];

  private constructor(
    store: Store,
    clock: Clock,
    registry: ProviderRegistry,
    ai: Orchestrator,
    startupBackup: BackupInfo | null,
    warnings: readonly string[],
  ) {
    this.store = store;
    this.clock = clock;
    this.registry = registry;
    this.ai = ai;
    this.startupBackup = startupBackup;
    this.warnings = warnings;
  }

  static open(options: AppOptions = {}): Result<AtlasApp, AtlasError> {
    const opened = openAtlas(options);
    if (isErr(opened)) return opened;

    const { store, backup, warnings: openWarnings } = opened.value;
    const clock = options.clock ?? systemClock(profileTimeZone(store));

    const registry = options.registry ?? new ProviderRegistry();
    const warnings: string[] = [...openWarnings];
    // A sync key left in the data folder makes a copy of the folder a copy of everything synced.
    if (store.dataDir && existsSync(join(store.dataDir, 'SYNC-RECOVERY-KEY.txt'))) {
      warnings.push(
        'SYNC-RECOVERY-KEY.txt is in the data folder. Keep the key in a password manager or somewhere off this computer, then delete the file: anyone with a copy of the folder could open your synced history with it.',
      );
    }

    if (!options.noProviders && !options.registry) {
      // Local first, and always first: a model on this machine costs nothing, leaks nothing and
      // works on a train. Cloud is a fallback for what local cannot do.
      registry.register(new OllamaProvider(), { priority: 10 });

      /*
       * OpenRouter, on two conditions and one restriction.
       *
       * The key alone is not consent — `ATLAS_CLOUD_ENABLED` is, and it defaults to off, so a key
       * left in a file from a previous experiment does not quietly start making requests. The
       * provider itself is built to use only models that cost nothing; see its own file for the
       * three places that is enforced. Lower priority than Ollama, so it is what happens when
       * local cannot answer rather than the first thing tried.
       */
      const openRouterKey = process.env.OPENROUTER_API_KEY?.trim() ?? '';
      const cloudEnabled = process.env.ATLAS_CLOUD_ENABLED === '1';

      if (openRouterKey.length > 0 && cloudEnabled) {
        registry.register(new OpenRouterProvider({ apiKey: openRouterKey }), { priority: 5 });
      } else if (openRouterKey.length > 0) {
        warnings.push(
          'An OpenRouter key is set but ATLAS_CLOUD_ENABLED is not 1, so no cloud model is registered.',
        );
      }

      // Whatever the student connected on the AI screen: a local server, OpenRouter, an API.
      registerEndpoints(store, registry);
    }

    // A malformed budget must fail closed. `Number('abc')` is NaN, and every comparison
    // against NaN is false — which would have made the "is this within budget?" check pass
    // trivially and disabled the spending cap entirely.
    const monthlyBudget = safeBudget(process.env.ATLAS_MONTHLY_BUDGET_USD);

    const ai = new Orchestrator({
      registry,
      budget: new BudgetGovernor({
        monthlyUsd: monthlyBudget,
        dailyUsd: monthlyBudget / 30,
      }),
      cache: new MemoryCache(),
      now: () => clock.now(),
      // The student's own name, taken out before anything goes to a cloud model (@atlas/ai personal.ts).
      personalNames: () =>
        store.db
          .all<{ display_name: string }>('SELECT display_name FROM student_profile WHERE deleted_at IS NULL')
          .map((r) => String(r.display_name))
          .filter((n) => n.trim().length >= 3 && !/^(student|test student|öğrenci|ogrenci)$/i.test(n.trim())),
      onCall: (record) => {
        // Every call is recorded, local ones included: volume and latency matter even at £0.
        try {
          store.db.run(
            `INSERT INTO ai_call (id, provider, model, task_kind, prompt_tokens, completion_tokens,
               latency_ms, cost_estimate_usd, cached, success, error, called_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            [
              crypto.randomUUID(),
              record.providerId,
              record.model,
              record.taskKind,
              record.promptTokens,
              record.completionTokens,
              record.latencyMs,
              record.costUsd,
              record.cached ? 1 : 0,
              record.success ? 1 : 0,
              record.error ?? null,
              record.at,
            ],
          );
        } catch {
          // Audit must never break the operation it is auditing.
        }
      },
    });

    const app = new AtlasApp(store, clock, registry, ai, backup, warnings);
    // The spending limit the student set on the AI screen (none set: free models only).
    if (!options.noProviders && !options.registry) applySpendLimit(app);
    return ok(app);
  }

  get now(): IsoInstant {
    return this.clock.now();
  }

  get today(): CalendarDate {
    return this.clock.today();
  }

  toLocalDate(at: IsoInstant): CalendarDate {
    return toCalendarDate(at, this.clock.timeZone());
  }

  close(): void {
    this.store.close();
  }
}

/** Any value that is not a finite, non-negative number means "no cloud spending". */
export function safeBudget(raw: string | undefined): number {
  if (raw === undefined || raw.trim() === '') return 0;
  const value = Number(raw);
  return Number.isFinite(value) && value > 0 ? value : 0;
}

function profileTimeZone(store: Store): string {
  try {
    const row = store.repo('student_profile').findAll({ limit: 1 })[0];
    return (row?.time_zone as string | undefined) ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
  } catch {
    return 'UTC';
  }
}

export const nowInstant = (): IsoInstant => instant(Date.now());
