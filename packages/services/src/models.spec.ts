/**
 * Model discovery.
 *
 * Until this existed the router had an empty registry, so every AI task failed with "no route
 * available" whether a model was installed or not — and the application could not tell those
 * two states apart to say so. These tests pin the behaviour that fixes it, including the part
 * that matters on a laptop: what happens when the model server is not running.
 */

import { describe, it, expect, afterEach } from 'vitest';
import {
  ok,
  err,
  isErr,
  atlasError,
  instant,
  fixedClock,
  type Result,
  type AtlasError,
  type Provider,
  type Capability,
  type CompletionResponse,
  type EmbedResponse,
  type HealthState,
  type ModelDescriptor,
} from '@atlas/contracts';
import { ProviderRegistry } from '@atlas/ai';
import { AtlasApp } from './app.ts';
import { discoverModels, aiStatus } from './models.ts';

const NOW = instant('2026-10-19T09:00:00.000Z');

const descriptor = (model: string, roles: ModelDescriptor['roles']): ModelDescriptor => ({
  provider: 'fake',
  model,
  roles,
  capabilities: roles.includes('vision_ocr')
    ? (['text', 'structured', 'vision'] as Capability[])
    : (['text', 'structured', 'long_context'] as Capability[]),
  contextTokens: 32_768,
  local: true,
  costInPerMTok: 0,
  costOutPerMTok: 0,
});

class FakeServer implements Provider {
  readonly id = 'fake';
  readonly local = true;
  readonly capabilities: ReadonlySet<Capability> = new Set(['text', 'structured', 'vision']);
  #up: boolean;
  #models: ModelDescriptor[];

  constructor(models: ModelDescriptor[], up = true) {
    this.#models = models;
    this.#up = up;
  }

  stop(): void {
    this.#up = false;
  }

  async health(): Promise<HealthState> {
    return this.#up
      ? { status: 'up', models: this.#models.map((m) => m.model), checkedAt: instant(Date.now()) }
      : { status: 'down', reason: 'not running', checkedAt: instant(Date.now()) };
  }

  async listModels(): Promise<Result<readonly ModelDescriptor[], AtlasError>> {
    return this.#up ? ok(this.#models) : err(atlasError('provider_unavailable', 'not running'));
  }

  async complete(): Promise<Result<CompletionResponse, AtlasError>> {
    return err(atlasError('provider_unavailable', 'not used in these tests'));
  }

  async embed(): Promise<Result<EmbedResponse, AtlasError>> {
    return err(atlasError('provider_unavailable', 'not used in these tests'));
  }
}

let app: AtlasApp;

function open(provider?: Provider, dbPath = ':memory:'): AtlasApp {
  const registry = new ProviderRegistry(0);
  if (provider) registry.register(provider);

  const opened = AtlasApp.open({
    dbPath,
    skipGuard: true,
    autoBackup: false,
    clock: fixedClock(NOW, 'UTC'),
    registry,
  });
  if (isErr(opened)) throw new Error(opened.error.message);
  return opened.value;
}

afterEach(() => {
  app?.close();
});

describe('finding out what this machine has', () => {
  it('loads what the provider reports into the router', async () => {
    app = open(new FakeServer([descriptor('big-model', ['reasoning']), descriptor('vl-model', ['vision_ocr'])]));

    const report = await discoverModels(app);
    if (isErr(report)) throw new Error(report.error.message);

    expect(report.value.models.map((m) => m.model).sort()).toEqual(['big-model', 'vl-model']);
    expect(report.value.missingRoles).toEqual([]);
    expect(report.value.note).toBeNull();

    // And the router can actually resolve against it now.
    expect(app.registry.candidatesFor('vision_ocr', ['vision'])).toHaveLength(1);
    expect(app.registry.candidatesFor('reasoning')).toHaveLength(1);
  });

  it('names the role that is missing rather than failing vaguely later', async () => {
    app = open(new FakeServer([descriptor('big-model', ['reasoning'])]));

    const report = await discoverModels(app);
    if (isErr(report)) throw new Error(report.error.message);

    expect(report.value.missingRoles).toEqual(['vision_ocr']);
    expect(report.value.note).toMatch(/vision model/i);
    expect(aiStatus(app).canRead).toBe(false);
    expect(aiStatus(app).canReason).toBe(true);
  });

  it('lets a single small model do the text work, and says it can make mistakes', async () => {
    app = open(new FakeServer([descriptor('tiny-model', ['light'])]));

    const report = await discoverModels(app);
    if (isErr(report)) throw new Error(report.error.message);

    expect(report.value.missingRoles).toEqual(['vision_ocr']);
    expect(aiStatus(app).canReason).toBe(true);
    expect(aiStatus(app).smallOnly).toBe(true);
  });

  it('says the provider is not running instead of pretending nothing is installed', async () => {
    app = open(new FakeServer([], false));

    const report = await discoverModels(app);
    if (isErr(report)) throw new Error(report.error.message);

    expect(report.value.providers[0]!.status).toBe('down');
    expect(report.value.note).toMatch(/not reachable|Install Ollama/i);
  });

  it('remembers what it found, so a provider being down does not erase it', async () => {
    const server = new FakeServer([descriptor('vl-model', ['vision_ocr'])]);
    app = open(server);
    await discoverModels(app);

    expect(app.store.repo('model_registry').findAll()).toHaveLength(1);

    // The model server stops — the model is still installed, and the application should still
    // know that. Forgetting it would turn a restart into a reconfiguration.
    server.stop();
    const second = await discoverModels(app);
    if (isErr(second)) throw new Error(second.error.message);

    expect(second.value.models.map((m) => m.model)).toEqual(['vl-model']);
    expect(second.value.providers[0]!.status).toBe('down');
  });

  it('does not duplicate a model when run twice', async () => {
    app = open(new FakeServer([descriptor('vl-model', ['vision_ocr'])]));
    await discoverModels(app);
    await discoverModels(app);

    expect(app.store.repo('model_registry').findAll()).toHaveLength(1);
    expect(app.registry.models()).toHaveLength(1);
  });

  it('lets a measurement on this GPU outrank the provider’s own description', async () => {
    app = open(new FakeServer([descriptor('slow-vl', ['vision_ocr']), descriptor('fast-vl', ['vision_ocr'])]));
    await discoverModels(app);

    const rows = app.store.repo('model_registry').findAll();
    const fast = rows.find((r) => String(r.model) === 'fast-vl')!;
    app.store.db.run(
      `INSERT INTO benchmark_result (id, model_registry_id, task_kind, tokens_per_sec, quality_score, ran_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
      [crypto.randomUUID(), String(fast.id), 'ocr_handwriting', 40, 0.91, NOW],
    );

    await discoverModels(app);

    // Benchmarked first, whatever order the provider listed them in.
    expect(app.registry.candidatesFor('vision_ocr')[0]!.model).toBe('fast-vl');
  });

  it('reports nothing at all when there is no provider', async () => {
    app = open();
    const report = await discoverModels(app);
    if (isErr(report)) throw new Error(report.error.message);

    expect(report.value.models).toEqual([]);
    expect(report.value.note).toMatch(/No AI provider is configured/);
    expect(aiStatus(app).canRead).toBe(false);
  });
});
