/**
 * The AI the student connects: a local server, OpenRouter's free models, or any API with their own
 * key — or the deliberate choice to go without.
 *
 * Ollama on this machine is found by itself. Everything else is added here, from the setup
 * wizard or the settings, and kept as a `provider_config` row that names the server and holds only
 * a *reference* to its key (§57). The key itself goes to the secrets file, sealed under the data
 * key (`store.secrets`): never in a table, never in an export, never shown again.
 *
 * What an endpoint may receive is decided by where it is, not by what it is called: an address on
 * this machine is local and sees everything; anything else is a cloud provider under the cloud
 * data policy — redaction first, and nothing marked personal leaves the machine.
 */

import { randomBytes } from 'node:crypto';
import { ok, err, atlasError, isErr, type Result, type AtlasError } from '@atlas/contracts';
import { OpenAICompatibleProvider, OpenRouterProvider, isLoopbackUrl, type ProviderRegistry } from '@atlas/ai';
import type { Store } from '@atlas/store';
import type { AtlasApp } from './app.ts';
import { discoverModels } from './models.ts';

/** Without its trailing slashes — a loop, as /\/+$/ is quadratic on a long run of them. */
function withoutTrailingSlashes(s: string): string {
  let end = s.length;
  while (end > 0 && s.charCodeAt(end - 1) === 47) end--;
  return s.slice(0, end);
}

export type EndpointKind = 'openai_compatible' | 'openrouter';

export interface EndpointInput {
  readonly kind: EndpointKind;
  readonly label?: string | undefined;
  readonly baseUrl?: string | undefined;
  readonly apiKey?: string | undefined;
  readonly models?: readonly string[] | undefined;
}

export interface EndpointView {
  readonly id: string;
  readonly kind: EndpointKind;
  readonly label: string;
  readonly baseUrl: string;
  readonly local: boolean;
  readonly hasKey: boolean;
  readonly models: readonly string[];
}

export interface AiChoice {
  /** Some model is registered and can be asked. */
  readonly ready: boolean;
  /** The student chose, knowingly, to go on without AI. */
  readonly declined: boolean;
  readonly endpoints: readonly EndpointView[];
}

const OPENROUTER_BASE = 'https://openrouter.ai/api/v1';
const DECLINED_KEY = 'ai.declined';
const secretName = (id: string) => `ai.${id.replace(/[^a-z0-9]/gi, '-').toLowerCase()}`;

interface Row {
  provider: string;
  base_url: string | null;
  api_key_ref: string | null;
  enabled: number;
  data_policy_json: string;
}

interface Meta {
  kind: EndpointKind;
  label: string;
  models: string[];
}

function metaOf(row: Row): Meta | null {
  try {
    const parsed = JSON.parse(row.data_policy_json) as Partial<Meta>;
    if (parsed.kind !== 'openai_compatible' && parsed.kind !== 'openrouter') return null;
    return { kind: parsed.kind, label: String(parsed.label ?? row.provider), models: Array.isArray(parsed.models) ? parsed.models.map(String) : [] };
  } catch {
    return null;
  }
}

function rows(store: Store): Row[] {
  return store.db.all<Row>(
    `SELECT provider, base_url, api_key_ref, enabled, data_policy_json FROM provider_config
      WHERE deleted_at IS NULL AND (provider LIKE 'endpoint:%' OR provider = 'openrouter')`,
  );
}

function viewOf(store: Store, row: Row): EndpointView | null {
  const meta = metaOf(row);
  if (!meta) return null;
  const baseUrl = row.base_url ?? (meta.kind === 'openrouter' ? OPENROUTER_BASE : '');
  return {
    id: row.provider,
    kind: meta.kind,
    label: meta.label,
    baseUrl,
    local: meta.kind === 'openai_compatible' && isLoopbackUrl(baseUrl),
    hasKey: row.api_key_ref !== null && store.secrets.has(row.api_key_ref.replace(/^secret:/, '')),
    models: meta.models,
  };
}

function keyOf(store: Store, row: Row): string | null {
  return row.api_key_ref ? store.secrets.get(row.api_key_ref.replace(/^secret:/, '')) : null;
}

function build(id: string, kind: EndpointKind, baseUrl: string, apiKey: string | null, models: readonly string[], allowPaid = false) {
  if (kind === 'openrouter') return new OpenRouterProvider({ id, apiKey: apiKey ?? '', allowPaid });
  return new OpenAICompatibleProvider({ id, baseUrl, apiKey, models });
}

/** Every endpoint the student added, registered with the AI layer. Called once, as the app opens. */
export function registerEndpoints(store: Store, registry: ProviderRegistry, options: { allowPaid?: boolean } = {}): void {
  for (const row of rows(store)) {
    if (!row.enabled) continue;
    const view = viewOf(store, row);
    if (!view) continue;
    const key = keyOf(store, row);
    if (view.kind === 'openrouter' && !key) continue;
    // Paid OpenRouter models only when the student set a spending limit above zero (ai-spend.ts).
    const provider = build(view.id, view.kind, view.baseUrl, key, view.models, options.allowPaid ?? false);
    registry.register(provider, { priority: provider.local ? 10 : 5 });
  }
}

/** Every endpoint with its key, for the one caller that may hand a key on: the phone's (phone-ai.ts). */
export function endpointsWithKeys(app: AtlasApp): { view: EndpointView; key: string | null }[] {
  const out: { view: EndpointView; key: string | null }[] = [];
  for (const row of rows(app.store)) {
    if (!row.enabled) continue;
    const view = viewOf(app.store, row);
    if (view) out.push({ view, key: keyOf(app.store, row) });
  }
  return out;
}

export function listEndpoints(app: AtlasApp): EndpointView[] {
  return rows(app.store)
    .map((row) => viewOf(app.store, row))
    .filter((v): v is EndpointView => v !== null);
}

/** What an input names, checked: an address that is a web address, a key that can be sent to it. */
function checked(input: EndpointInput): Result<{ kind: EndpointKind; label: string; baseUrl: string; apiKey: string | null; models: string[] }, AtlasError> {
  const kind = input.kind;
  const apiKey = input.apiKey?.trim() ? input.apiKey.trim() : null;
  const models = [...new Set((input.models ?? []).map((m) => m.trim()).filter((m) => m.length > 0 && m.length <= 200))].slice(0, 20);
  if (kind === 'openrouter') {
    if (!apiKey) return err(atlasError('validation_failed', 'OpenRouter needs an API key'));
    return ok({ kind, label: 'OpenRouter (free models)', baseUrl: OPENROUTER_BASE, apiKey, models: [] });
  }
  const raw = withoutTrailingSlashes((input.baseUrl ?? '').trim());
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return err(atlasError('validation_failed', 'that is not a web address (it should look like http://127.0.0.1:1234/v1)'));
  }
  if (raw.length > 300 || (url.protocol !== 'http:' && url.protocol !== 'https:')) {
    return err(atlasError('validation_failed', 'the address must start with http:// or https://'));
  }
  if (url.username || url.password) return err(atlasError('validation_failed', 'put the key in the key field, not in the address'));
  const local = isLoopbackUrl(raw);
  // A key over plain HTTP to another machine is a key handed to anyone on the network.
  if (apiKey && url.protocol === 'http:' && !local) {
    return err(atlasError('validation_failed', 'a key is only sent over https:// (or to this computer)'));
  }
  const label = (input.label ?? '').trim().slice(0, 80) || url.host;
  return ok({ kind, label, baseUrl: raw, apiKey, models });
}

/** Ask an endpoint what it offers, without keeping it. */
export async function testEndpoint(input: EndpointInput): Promise<Result<{ models: string[]; local: boolean }, AtlasError>> {
  const c = checked(input);
  if (isErr(c)) return c;
  const provider = build('endpoint:test', c.value.kind, c.value.baseUrl, c.value.apiKey, c.value.models);
  const listed = await provider.listModels();
  if (isErr(listed)) return listed;
  if (listed.value.length === 0) return err(atlasError('not_found', 'the server answered, but offers no model ATLAS can use'));
  return ok({ models: listed.value.map((m) => m.model).slice(0, 50), local: provider.local });
}

export async function addEndpoint(app: AtlasApp, input: EndpointInput): Promise<Result<EndpointView, AtlasError>> {
  const c = checked(input);
  if (isErr(c)) return c;
  const { kind, label, baseUrl, apiKey, models } = c.value;
  const id = kind === 'openrouter' ? 'openrouter' : `endpoint:${randomBytes(4).toString('hex')}`;
  const ref = apiKey ? `secret:${secretName(id)}` : null;
  if (apiKey) {
    const saved = app.store.secrets.set(secretName(id), apiKey);
    if (isErr(saved)) return saved;
  }
  const meta = JSON.stringify({ kind, label, models });
  const now = app.now;
  app.store.db.run(
    `INSERT INTO provider_config (id, provider, base_url, api_key_ref, enabled, priority, data_policy_json, created_at, updated_at)
       VALUES (?, ?, ?, ?, 1, ?, ?, ?, ?)
     ON CONFLICT(provider) DO UPDATE SET base_url = excluded.base_url, api_key_ref = excluded.api_key_ref, enabled = 1,
       data_policy_json = excluded.data_policy_json, updated_at = excluded.updated_at, deleted_at = NULL`,
    [crypto.randomUUID(), id, kind === 'openrouter' ? null : baseUrl, ref, isLoopbackUrl(baseUrl) ? 10 : 5, meta, now, now],
  );
  const provider = build(id, kind, baseUrl, apiKey, models);
  app.registry.register(provider, { priority: provider.local ? 10 : 5 });
  // Choosing an AI is the opposite of declining one.
  app.store.db.run('DELETE FROM setting WHERE key = ?', [DECLINED_KEY]);
  await discoverModels(app);
  const view = listEndpoints(app).find((v) => v.id === id);
  return view ? ok(view) : err(atlasError('storage_failure', 'the endpoint was not kept'));
}

export async function removeEndpoint(app: AtlasApp, id: string): Promise<Result<true, AtlasError>> {
  const row = rows(app.store).find((r) => r.provider === id);
  if (!row) return err(atlasError('not_found', 'no such endpoint'));
  if (row.api_key_ref) app.store.secrets.delete(row.api_key_ref.replace(/^secret:/, ''));
  app.store.db.run('UPDATE provider_config SET deleted_at = ?, enabled = 0, api_key_ref = NULL, updated_at = ? WHERE provider = ?', [app.now, app.now, id]);
  app.store.db.run('DELETE FROM model_registry WHERE provider = ?', [id]);
  app.registry.unregister(id);
  await discoverModels(app);
  return ok(true);
}

export function aiChoice(app: AtlasApp): AiChoice {
  const row = app.store.db.get<{ value_json: string }>('SELECT value_json FROM setting WHERE key = ?', [DECLINED_KEY]);
  return { ready: app.registry.models().length > 0, declined: row?.value_json === 'true', endpoints: listEndpoints(app) };
}

/** Going on without AI, chosen after seeing what that costs; or taking that back. */
export function setAiDeclined(app: AtlasApp, declined: boolean): AiChoice {
  if (declined) {
    app.store.db.run(
      `INSERT INTO setting (key, value_json, scope, updated_at) VALUES (?, 'true', 'device', ?)
         ON CONFLICT(key) DO UPDATE SET value_json = 'true', updated_at = excluded.updated_at`,
      [DECLINED_KEY, app.now],
    );
  } else {
    app.store.db.run('DELETE FROM setting WHERE key = ?', [DECLINED_KEY]);
  }
  return aiChoice(app);
}
