/**
 * Finding out which models this machine actually has.
 *
 * The router resolves a task against the model registry. Nothing was ever putting anything in
 * it, which meant every AI task failed with "no route available" no matter what was installed —
 * the syllabus reader, the error classifier and OCR alike. This is the missing step.
 *
 * Discovery is deliberately a *startup* action rather than something the router does lazily:
 * asking a provider what it has costs a round trip, and a routing decision must not be able to
 * block on a model server that is starting up, swapping weights, or gone.
 *
 * The order of authority, once discovered:
 *
 *   measured benchmark  >  what the provider reports  >  a name-based guess
 *
 * `hw-probe` writes benchmarks against this machine's GPU; a guess from a training cutoff about
 * which model is best must never outrank one.
 */

import { ok, isErr, type Result, type AtlasError, type ModelRole, type Capability } from '@atlas/contracts';
import { systemContext } from '@atlas/store';
import { strengthScore, runsElsewhere, type ModelEntry } from '@atlas/ai';
import type { AtlasApp } from './app.ts';
import { num, parseJson } from './util.ts';

export interface DiscoveredModel {
  readonly provider: string;
  readonly model: string;
  readonly roles: readonly ModelRole[];
  readonly local: boolean;
  readonly benchmarked: boolean;
}

export interface DiscoveryReport {
  readonly providers: readonly { id: string; status: string; detail: string | null }[];
  readonly models: readonly DiscoveredModel[];
  /** Roles with nothing behind them. Each one is a feature that cannot run. */
  readonly missingRoles: readonly ModelRole[];
  readonly note: string | null;
}

/** Roles the application actually needs before it can do its job. */
const REQUIRED_ROLES: readonly ModelRole[] = ['reasoning', 'vision_ocr'];

/**
 * Ask every registered provider what it has, remember it, and load it into the router.
 *
 * Safe to call repeatedly. A provider that is down contributes nothing and is reported as down
 * rather than throwing — a laptop with Ollama not yet started must still open.
 */
export async function discoverModels(app: AtlasApp): Promise<Result<DiscoveryReport, AtlasError>> {
  const providers: { id: string; status: string; detail: string | null }[] = [];
  const entries = new Map<string, ModelEntry>();
  const listedBy = new Set<string>();
  const fresh = new Set<string>();

  // Whatever was found on a previous run comes back first, so a provider that happens to be
  // down right now does not make the application forget what is installed.
  for (const remembered of rememberedModels(app)) {
    entries.set(`${remembered.provider}/${remembered.model}`, remembered);
  }

  for (const registered of app.registry.providers()) {
    const provider = registered.provider;
    const health = await provider.health();
    providers.push({
      id: provider.id,
      status: health.status,
      detail: health.status === 'up' ? null : health.reason,
    });
    if (health.status === 'down') continue;

    const listed = await provider.listModels();
    if (isErr(listed)) continue;
    listedBy.add(provider.id);

    for (const descriptor of listed.value) {
      fresh.add(`${descriptor.provider}/${descriptor.model}`);
      entries.set(`${descriptor.provider}/${descriptor.model}`, {
        ...descriptor,
        enabled: true,
      });
    }
  }

  // A model its provider no longer lists — uninstalled, no longer free, not a chat model — is put
  // away, or the router would keep sending work to it. A provider that is down keeps what it had.
  for (const [key, entry] of entries) {
    if (listedBy.has(entry.provider) && !fresh.has(key)) entries.set(key, { ...entry, enabled: false });
  }

  const quality = benchmarks(app);
  const measuredAll = [...entries.values()].map((entry) => {
    const measured = quality.get(`${entry.provider}/${entry.model}`);
    return measured ? { ...entry, ...measured } : entry;
  });
  // Hosted models nothing has measured yet are tried strongest first (a name-based guess that only
  // breaks ties: a benchmark always outranks it). Local models keep their order — their roles
  // already come from their size.
  const withQuality = [
    ...measuredAll.filter((m) => m.local),
    ...measuredAll.filter((m) => !m.local).sort((a, b) => strengthScore(b.model) - strengthScore(a.model)),
  ];

  remember(app, withQuality);
  app.registry.addModels(...withQuality);
  app.registry.invalidateHealth();

  const inUse = withQuality.filter((m) => m.enabled);
  const available = new Set(inUse.flatMap((m) => m.roles));
  // Text work has stand-ins (the router lets the nearest model do it); reading a photo has none.
  const covered = (role: ModelRole): boolean =>
    available.has(role) || (role === 'reasoning' && (available.has('light') || available.has('vision_ocr')));
  const missingRoles = REQUIRED_ROLES.filter((role) => !covered(role));

  return ok({
    providers,
    models: inUse.map((m) => ({
      provider: m.provider,
      model: m.model,
      roles: m.roles,
      local: m.local,
      benchmarked: m.quality !== undefined,
    })),
    missingRoles,
    note: noteFor(providers, inUse.length, missingRoles),
  });
}

function noteFor(
  providers: readonly { status: string }[],
  modelCount: number,
  missingRoles: readonly ModelRole[],
): string | null {
  if (providers.length === 0) return 'No AI provider is configured.';
  if (modelCount === 0) {
    return providers.every((p) => p.status === 'down')
      ? 'No AI provider is reachable. Install Ollama and run "pnpm ai:setup".'
      : 'A provider is running but has no models installed. Run "pnpm ai:setup".';
  }
  if (missingRoles.includes('vision_ocr')) {
    return 'No vision model is installed, so photographed pages cannot be read. Run "pnpm ai:setup".';
  }
  if (missingRoles.length > 0) {
    return `Nothing installed can do: ${missingRoles.join(', ')}. Run "pnpm ai:setup".`;
  }
  return null;
}

// --- persistence -------------------------------------------------------------

function rememberedModels(app: AtlasApp): ModelEntry[] {
  return app.store
    .repo('model_registry')
    .findOrThrow({ enabled: 1 })
    .map((row) => ({
      provider: String(row.provider),
      model: String(row.model),
      roles: parseJson<ModelRole[]>(row.roles_json, []),
      capabilities: parseJson<Capability[]>(row.capabilities_json, []),
      contextTokens: num(row.context_tokens, 8192),
      // Not taken on trust: 0.1.7 and 0.1.8 kept Ollama's cloud models ("…-cloud") as local, and a
      // remembered row is all there is while Ollama is not up yet.
      local: num(row.local, 1) === 1 && !runsElsewhere({ name: String(row.model) }),
      costInPerMTok: num(row.cost_in_per_mtok, 0),
      costOutPerMTok: num(row.cost_out_per_mtok, 0),
      enabled: true,
    }));
}

function remember(app: AtlasApp, models: readonly ModelEntry[]): void {
  const ctx = systemContext(app.now);
  const repo = app.store.repo('model_registry');

  app.store.transaction(() => {
    for (const model of models) {
      const fields = {
        roles_json: JSON.stringify(model.roles),
        capabilities_json: JSON.stringify(model.capabilities),
        context_tokens: model.contextTokens,
        local: model.local ? 1 : 0,
        cost_in_per_mtok: model.costInPerMTok,
        cost_out_per_mtok: model.costOutPerMTok,
        enabled: model.enabled ? 1 : 0,
      };
      // Identity here is the (provider, model) pair, which `upsertBy` cannot express — it
      // takes one key column. Look up the pair and branch, rather than reaching for raw SQL.
      const existing = repo.findOne({ provider: model.provider, model: model.model });
      if (existing) repo.update(ctx, String(existing.id), fields as never);
      else repo.insert(ctx, { ...fields, provider: model.provider, model: model.model } as never);
    }
  });
}

/**
 * Measured quality and throughput, keyed by model.
 *
 * The most recent benchmark per (model, task) wins. An older measurement is not evidence about
 * a model that has since been re-quantised or run on a different GPU.
 */
function benchmarks(app: AtlasApp): Map<string, Pick<ModelEntry, 'quality' | 'tokensPerSec'>> {
  const registry = new Map(
    app.store
      .repo('model_registry')
      .findAll()
      .map((row) => [String(row.id), `${String(row.provider)}/${String(row.model)}`]),
  );

  const out = new Map<string, { quality: Partial<Record<ModelRole, number>>; tokensPerSec?: number }>();
  const seen = new Map<string, string>();

  for (const row of app.store.repo('benchmark_result').findAll()) {
    const key = registry.get(String(row.model_registry_id));
    if (!key) continue;

    const role = roleForTask(String(row.task_kind));
    if (!role) continue;

    const stamp = String(row.ran_at);
    const seenKey = `${key}/${role}`;
    if ((seen.get(seenKey) ?? '') > stamp) continue;
    seen.set(seenKey, stamp);

    const existing = out.get(key) ?? { quality: {} };
    if (row.quality_score !== null && row.quality_score !== undefined) {
      existing.quality[role] = num(row.quality_score);
    }
    if (row.tokens_per_sec !== null && row.tokens_per_sec !== undefined) {
      existing.tokensPerSec = num(row.tokens_per_sec);
    }
    out.set(key, existing);
  }

  return new Map(
    [...out.entries()].map(([key, value]) => [
      key,
      {
        quality: value.quality,
        ...(value.tokensPerSec !== undefined ? { tokensPerSec: value.tokensPerSec } : {}),
      },
    ]),
  );
}

/** Benchmarks are recorded per task; the registry ranks per role. */
function roleForTask(taskKind: string): ModelRole | null {
  if (taskKind === 'ocr_handwriting' || taskKind.startsWith('vision')) return 'vision_ocr';
  if (taskKind === 'embed_chunk' || taskKind.startsWith('embed')) return 'embedding';
  if (taskKind === 'tag_chunk' || taskKind === 'summarise_source') return 'light';
  return 'reasoning';
}

// --- reading it back ---------------------------------------------------------

export interface AiStatus {
  readonly providers: readonly { id: string; local: boolean }[];
  readonly models: readonly { provider: string; model: string; roles: readonly string[] }[];
  readonly canRead: boolean;
  readonly canReason: boolean;
  /** Text work is done only by a stand-in (a small or a vision model): it works, with more mistakes. */
  readonly smallOnly: boolean;
  readonly note: string | null;
}

/** What the interface needs to tell the student which features are live. */
export function aiStatus(app: AtlasApp): AiStatus {
  const models = app.registry.models();
  const roles = new Set(models.flatMap((m) => m.roles));

  return {
    providers: app.registry.providers().map((p) => ({ id: p.provider.id, local: p.provider.local })),
    models: models.map((m) => ({ provider: m.provider, model: m.model, roles: m.roles })),
    canRead: roles.has('vision_ocr'),
    // The router lets the nearest model stand in for reasoning work, so any text model can.
    canReason: roles.has('reasoning') || roles.has('deep_reasoning') || roles.has('light') || roles.has('vision_ocr'),
    smallOnly: !roles.has('reasoning') && !roles.has('deep_reasoning') && (roles.has('light') || roles.has('vision_ocr')),
    note: roles.has('vision_ocr')
      ? null
      : 'No vision model is installed, so photographed pages cannot be read yet. Run "pnpm ai:setup".',
  };
}
