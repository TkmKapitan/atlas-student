import { describe, it, expect, beforeEach } from 'vitest';
import { z } from 'zod';
import { ok, err, atlasError, instant, type AiTask, type IsoInstant, type Provider } from '@atlas/contracts';
import { Orchestrator, MemoryCache, extractJson, MAX_TEXT_CHARS, type CallRecord } from './orchestrator.ts';
import { ProviderRegistry, type ModelEntry } from './registry.ts';
import { BudgetGovernor } from './budget.ts';
import { MockProvider } from './providers/mock.ts';

const NOW = instant('2026-09-03T09:00:00.000Z');
const now = (): IsoInstant => NOW;

const ErrorAnalysis = z.object({
  errorType: z.enum(['conceptual', 'calculation', 'careless', 'prerequisite_gap']),
  firstWrongStep: z.number().int().min(1),
  confidence: z.number().min(0).max(1),
});
type ErrorAnalysis = z.infer<typeof ErrorAnalysis>;

const VALID: ErrorAnalysis = { errorType: 'prerequisite_gap', firstWrongStep: 3, confidence: 0.82 };

const localModel = (provider: string, model = 'local-model'): ModelEntry => ({
  provider,
  model,
  roles: ['reasoning', 'light', 'vision_ocr', 'embedding'],
  capabilities: ['text', 'structured', 'vision', 'embedding', 'long_context'],
  contextTokens: 32_768,
  local: true,
  costInPerMTok: 0,
  costOutPerMTok: 0,
  enabled: true,
});

const cloudModel = (provider: string, model = 'cloud-model'): ModelEntry => ({
  ...localModel(provider, model),
  local: false,
  roles: ['reasoning', 'deep_reasoning', 'light'],
  costInPerMTok: 3,
  costOutPerMTok: 15,
});

function task(over: Partial<AiTask<ErrorAnalysis>> = {}): AiTask<ErrorAnalysis> {
  return {
    kind: 'classify_error',
    schema: ErrorAnalysis,
    messages: [{ role: 'user', content: 'Analyse this attempt.' }],
    hints: { requires: ['structured'], sensitivity: ['coursework'] },
    ...over,
  };
}

let registry: ProviderRegistry;
let calls: CallRecord[];

beforeEach(() => {
  registry = new ProviderRegistry(0); // no health caching in tests
  calls = [];
});

const orchestrator = (budget?: BudgetGovernor) =>
  new Orchestrator({
    registry,
    now,
    ...(budget ? { budget } : {}),
    onCall: (r) => calls.push(r),
  });

describe('validated structured output', () => {
  it('returns a typed result, never a raw string', () => {
    const p = new MockProvider({ id: 'local' }).always({ kind: 'json', value: VALID });
    registry.register(p).addModels(localModel('local'));

    return orchestrator()
      .run(task())
      .then((r) => {
        expect(r.ok).toBe(true);
        if (r.ok) {
          expect(r.value.data).toEqual(VALID);
          expect(r.value.report.repaired).toBe(false);
          expect(r.value.report.fellBack).toBe(false);
        }
      });
  });

  it('rejects prose where a schema was required', async () => {
    // The most common real-world failure: a confident paragraph instead of JSON.
    const p = new MockProvider({ id: 'local' }).always({ kind: 'malformed' });
    registry.register(p).addModels(localModel('local'));

    const r = await orchestrator().run(task());
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error.kind).toBe('schema_violation');
    // No unvalidated output escaped — that is the whole guarantee of this module.
  });

  it('rejects JSON that parses but violates the schema', async () => {
    const p = new MockProvider({ id: 'local' }).always({
      kind: 'json',
      value: { errorType: 'not_a_real_category', firstWrongStep: 0, confidence: 5 },
    });
    registry.register(p).addModels(localModel('local'));

    const r = await orchestrator().run(task());
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.error.kind).toBe('schema_violation');
      expect(r.error.message).toMatch(/errorType|confidence|firstWrongStep/);
    }
  });

  it('repairs once on the same model before giving up on it', async () => {
    const p = new MockProvider({ id: 'local' });
    p.always({ kind: 'malformed' });
    // The repair prompt carries a distinctive marker we can key the fix on.
    p.when('did not validate against the required schema', { kind: 'json', value: VALID });
    registry.register(p).addModels(localModel('local'));

    const r = await orchestrator().run(task());
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.value.data).toEqual(VALID);
      expect(r.value.report.repaired).toBe(true);
      expect(r.value.report.attempts).toBe(2);
    }
  });

  it('does not repair more than once on the same model', async () => {
    const p = new MockProvider({ id: 'local' }).always({ kind: 'malformed' });
    registry.register(p).addModels(localModel('local'));

    await orchestrator().run(task());
    // Original + one repair. Beyond that a different model is the better move.
    expect(p.calls.length).toBe(2);
  });
});

describe('fallback ladder', () => {
  it('falls back to another model when the first provider is down', async () => {
    const down = new MockProvider({ id: 'down' }).setHealthy(false);
    const up = new MockProvider({ id: 'up' }).always({ kind: 'json', value: VALID });
    registry
      .register(down, { priority: 1 })
      .register(up, { priority: 2 })
      .addModels(localModel('down'), localModel('up'));

    const r = await orchestrator().run(task());
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.value.report.route.providerId).toBe('up');
      // A down provider is skipped at routing time, so it is never even called.
      expect(down.calls.length).toBe(0);
    }
  });

  it('falls back when the first provider fails mid-call', async () => {
    const flaky = new MockProvider({ id: 'flaky' }).always({ kind: 'timeout' });
    const good = new MockProvider({ id: 'good' }).always({ kind: 'json', value: VALID });
    registry
      .register(flaky, { priority: 1 })
      .register(good, { priority: 2 })
      .addModels(localModel('flaky'), localModel('good'));

    const r = await orchestrator().run(task());
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.value.report.fellBack).toBe(true);
      expect(r.value.report.route.providerId).toBe('good');
    }
    expect(flaky.calls.length).toBe(1); // transport failure: no repair attempt
  });

  it('reports a clear error when every route is exhausted', async () => {
    const a = new MockProvider({ id: 'a' }).always({ kind: 'rate_limited' });
    const b = new MockProvider({ id: 'b' }).always({ kind: 'down' });
    registry.register(a).register(b).addModels(localModel('a'), localModel('b'));

    const r = await orchestrator().run(task());
    expect(r.ok).toBe(false);
    if (!r.ok) expect(['provider_rate_limited', 'provider_unavailable']).toContain(r.error.kind);
  });

  it('fails with no_route_available when nothing is registered at all', async () => {
    // The "no AI provider available" synthetic student (§58) is a first-class path.
    const r = await orchestrator().run(task());
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.error.kind).toBe('no_route_available');
      expect(r.error.retryable).toBe(true); // the job can be queued and retried later
    }
  });
});

describe('data egress policy', () => {
  it('refuses to send personal data to a cloud provider', async () => {
    const cloud = new MockProvider({ id: 'cloud', local: false }).always({
      kind: 'json',
      value: VALID,
    });
    registry.register(cloud).addModels(cloudModel('cloud'));

    const r = await orchestrator(permissiveBudget()).run(
      task({
        hints: {
          requires: ['structured'],
          sensitivity: ['coursework', 'schedule_location'],
          preferLocal: false,
        },
      }),
    );

    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.error.kind).toBe('no_route_available');
      expect(r.error.message).toMatch(/schedule_location/);
    }
    expect(cloud.calls.length).toBe(0); // never dispatched
  });

  it('lets one payload through when the student agreed to it, and only what they agreed to', async () => {
    const cloud = new MockProvider({ id: 'cloud', local: false }).always({ kind: 'json', value: VALID });
    registry.register(cloud).addModels(cloudModel('cloud'));

    const agreed = await orchestrator(permissiveBudget()).run(
      task({
        hints: {
          requires: ['structured'],
          sensitivity: ['coursework', 'schedule_location'],
          consented: ['schedule_location'],
          preferLocal: true,
        },
      }),
    );
    expect(agreed.ok).toBe(true);
    if (agreed.ok) expect(agreed.value.report.route.why).toMatch(/consent/);

    // Agreeing to one class does not open another, and learning history cannot be agreed to.
    const other = await orchestrator(permissiveBudget()).run(
      task({
        hints: {
          requires: ['structured'],
          sensitivity: ['coursework', 'schedule_location', 'learning_history'],
          consented: ['schedule_location', 'learning_history'],
        },
      }),
    );
    expect(other.ok).toBe(false);
    if (!other.ok) expect(other.error.message).toMatch(/learning_history/);
    expect(cloud.calls.length).toBe(1);
  });

  it('allows the same data to reach a local provider', async () => {
    const local = new MockProvider({ id: 'local' }).always({ kind: 'json', value: VALID });
    registry.register(local).addModels(localModel('local'));

    const r = await orchestrator().run(
      task({
        hints: {
          requires: ['structured'],
          sensitivity: ['coursework', 'schedule_location', 'learning_history'],
        },
      }),
    );
    expect(r.ok).toBe(true); // it never leaves the device
  });

  it('prefers local even when a cloud model is available and affordable', async () => {
    const local = new MockProvider({ id: 'local' }).always({ kind: 'json', value: VALID });
    const cloud = new MockProvider({ id: 'cloud', local: false }).always({
      kind: 'json',
      value: VALID,
    });
    registry
      .register(local)
      .register(cloud)
      .addModels(localModel('local'), cloudModel('cloud'));

    const r = await orchestrator(permissiveBudget()).run(task());
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.value.report.route.local).toBe(true);
    expect(cloud.calls.length).toBe(0);
  });
});

describe('budget governance', () => {
  it('blocks a paid cloud model when the budget is $0 (the default: free models only)', async () => {
    const cloud = new MockProvider({ id: 'cloud', local: false }).always({
      kind: 'json',
      value: VALID,
    });
    registry.register(cloud).addModels(cloudModel('cloud'));

    const r = await orchestrator().run(task({ hints: { requires: ['structured'], sensitivity: ['coursework'], preferLocal: false } }));
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error.message).toMatch(/cloud spending is disabled/);
    expect(cloud.calls.length).toBe(0);
  });

  it('never meters local inference', () => {
    const budget = new BudgetGovernor({ monthlyUsd: 0 });
    expect(budget.check(0, NOW, true).allowed).toBe(true);
    // At $0 ("free models only") a free cloud model is asked; anything that costs is not.
    expect(budget.check(0, NOW, false).allowed).toBe(true);
    expect(budget.check(0.0001, NOW, false).allowed).toBe(false);
  });

  it('records local calls too, with zero cost but real latency', async () => {
    const local = new MockProvider({ id: 'local' }).always({ kind: 'json', value: VALID });
    registry.register(local).addModels(localModel('local'));

    const o = orchestrator();
    await o.run(task());

    expect(calls.length).toBe(1);
    expect(calls[0]!.costUsd).toBe(0);
    expect(calls[0]!.success).toBe(true);
    expect(calls[0]!.promptTokens).toBeGreaterThan(0);
    // Knowing the system fired N local calls matters as much as knowing it spent a dollar.
    expect(o.budget.usage(NOW).localCallsToday).toBe(1);
  });

  it('records failures as well as successes', async () => {
    const local = new MockProvider({ id: 'local' }).always({ kind: 'timeout' });
    registry.register(local).addModels(localModel('local'));

    await orchestrator().run(task());
    expect(calls.some((c) => !c.success && /timed out/.test(c.error ?? ''))).toBe(true);
  });

  it('enforces the per-call ceiling', () => {
    const budget = new BudgetGovernor({ monthlyUsd: 100, dailyUsd: 100, perCallUsd: 0.01 });
    expect(budget.check(0.5, NOW, false).allowed).toBe(false);
    expect(budget.check(0.005, NOW, false).allowed).toBe(true);
  });

  it('halts cloud spending after one reply with unusable usage, instead of disabling the cap', async () => {
    // A hostile endpoint answers once with prompt_tokens: "x"; the provider passes that on as
    // NaN. The governor must count it as the budget spent — recording NaN used to make every
    // later comparison false, i.e. unlimited cloud calls for the whole 30-day window.
    const lying: Provider = {
      id: 'cloud',
      local: false,
      capabilities: new Set(['text', 'structured', 'long_context']),
      listModels: async () => ok([]),
      health: async () => ({ status: 'up' as const, models: ['cloud-model'], checkedAt: NOW }),
      complete: async () =>
        ok({ text: JSON.stringify(VALID), model: 'cloud-model', promptTokens: NaN, completionTokens: NaN, latencyMs: 1, finishReason: 'stop' as const }),
      embed: async () => err(atlasError('unsupported', 'no embeddings')),
    };
    registry.register(lying).addModels(cloudModel('cloud'));
    const budget = permissiveBudget();
    const o = orchestrator(budget);
    const hints = { requires: ['structured'], sensitivity: ['coursework'], preferLocal: false } as const;

    const first = await o.run(task({ hints }));
    expect(first.ok).toBe(true);
    const second = await o.run(task({ hints }));
    expect(second.ok).toBe(false);
    expect(budget.check(0.001, NOW, false).allowed).toBe(false);
  });

  it('exhausts the daily budget before the monthly one', () => {
    const budget = new BudgetGovernor({ monthlyUsd: 100, dailyUsd: 1, perCallUsd: 10 });
    budget.record({
      at: NOW, usd: 0.9, provider: 'c', model: 'm', taskKind: 'classify_error',
      local: false, promptTokens: 10, completionTokens: 10, latencyMs: 5,
    });
    const v = budget.check(0.5, NOW, false);
    expect(v.allowed).toBe(false);
    expect(v.reason).toMatch(/daily budget exhausted/);
  });
});

describe('response cache', () => {
  it('serves a repeated identical task without calling a provider', async () => {
    const local = new MockProvider({ id: 'local' }).always({ kind: 'json', value: VALID });
    registry.register(local).addModels(localModel('local'));

    const o = new Orchestrator({ registry, now, cache: new MemoryCache(), onCall: (r) => calls.push(r) });
    const t = task({ cacheKey: 'explain:chain-rule:v1' });

    const first = await o.run(t);
    const second = await o.run(t);

    expect(first.ok && second.ok).toBe(true);
    expect(local.calls.length).toBe(1); // second was free
    if (second.ok) expect(second.value.report.cached).toBe(true);
    expect(calls.filter((c) => c.cached).length).toBe(1);
  });

  it('evicts least-recently-used entries', () => {
    const cache = new MemoryCache(2);
    cache.set('a', '1');
    cache.set('b', '2');
    cache.get('a'); // touch a
    cache.set('c', '3'); // evicts b
    expect(cache.get('a')).toBe('1');
    expect(cache.get('b')).toBeUndefined();
    expect(cache.get('c')).toBe('3');
  });

  it('evicts by total cached characters, not just entry count', () => {
    // 500 answers of MAX_TEXT_CHARS each would be a gigabyte of heap; the ceiling is on bytes too.
    const cache = new MemoryCache(500, 100);
    cache.set('a', 'x'.repeat(60));
    cache.set('b', 'y'.repeat(60)); // 120 > 100: the oldest must go
    expect(cache.get('a')).toBeUndefined();
    expect(cache.get('b')).toBe('y'.repeat(60));
    expect(cache.size).toBe(1);
  });

  it('does not cache a value larger than the whole ceiling, and keeps what already fit', () => {
    const cache = new MemoryCache(500, 100);
    cache.set('a', 'small');
    cache.set('huge', 'x'.repeat(101));
    expect(cache.get('huge')).toBeUndefined();
    expect(cache.get('a')).toBe('small');
  });

  it('replacing a key accounts for its old size', () => {
    const cache = new MemoryCache(500, 100);
    cache.set('a', 'x'.repeat(60));
    cache.set('a', 'y'.repeat(60));
    cache.set('b', 'z'.repeat(40)); // 60 + 40 fits only if the replacement was counted once
    expect(cache.get('a')).toBe('y'.repeat(60));
    expect(cache.get('b')).toBe('z'.repeat(40));
  });
});

describe('JSON extraction from imperfect output', () => {
  it('handles fences, prose wrappers and nesting', () => {
    expect(extractJson('{"a":1}')).toBe('{"a":1}');
    expect(extractJson('```json\n{"a":1}\n```')).toBe('{"a":1}');
    expect(extractJson('Sure! Here you go:\n{"a":1}\nHope that helps.')).toBe('{"a":1}');
    expect(extractJson('{"a":{"b":[1,2]},"c":"}"}')).toBe('{"a":{"b":[1,2]},"c":"}"}');
    expect(extractJson('[{"a":1}]')).toBe('[{"a":1}]');
  });

  it('handles braces inside strings and escapes', () => {
    const tricky = '{"text":"a } b \\" c {"}';
    expect(extractJson(tricky)).toBe(tricky);
  });

  it('returns null when there is genuinely no JSON', () => {
    expect(extractJson('I cannot help with that.')).toBeNull();
    expect(extractJson('')).toBeNull();
    expect(extractJson('{"unclosed": 1')).toBeNull();
  });

  it('accepts a fenced response without burning a repair round-trip', async () => {
    // Local models fence their output far more often than hosted ones. Routine, not an error.
    const local = new MockProvider({ id: 'local' }).always({
      kind: 'reply',
      text: '```json\n' + JSON.stringify(VALID) + '\n```',
    });
    registry.register(local).addModels(localModel('local'));

    const r = await orchestrator().run(task());
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.value.report.repaired).toBe(false);
    expect(local.calls.length).toBe(1);
  });
});

describe('personas', () => {
  it('applies the tutor persona to teaching tasks and the author persona to authoring', async () => {
    const local = new MockProvider({ id: 'local' }).always({ kind: 'reply', text: 'ok' });
    registry.register(local).addModels(localModel('local'));
    const o = orchestrator();

    await o.text('explain_concept', [{ role: 'user', content: 'What is the chain rule?' }], {
      requires: ['text'],
      sensitivity: ['coursework'],
    });
    const tutorPrompt = local.calls.at(-1)!.messages[0]!.content;
    expect(tutorPrompt).toMatch(/Do NOT provide a full solution/);
    expect(tutorPrompt).toMatch(/explain it back/);

    local.reset();
    await o.text('generate_question', [{ role: 'user', content: 'Write one.' }], {
      requires: ['text'],
      sensitivity: ['coursework'],
    });
    const authorPrompt = local.calls.at(-1)!.messages[0]!.content;
    expect(authorPrompt).toMatch(/Illegitimate difficulty/);
    expect(authorPrompt).not.toMatch(/Do NOT provide a full solution/);
  });

  it('always includes the honesty rules', async () => {
    const local = new MockProvider({ id: 'local' }).always({ kind: 'reply', text: 'ok' });
    registry.register(local).addModels(localModel('local'));

    await orchestrator().text('summarise_source', [{ role: 'user', content: 'x' }], {
      requires: ['text'],
      sensitivity: ['coursework'],
    });
    expect(local.calls.at(-1)!.messages[0]!.content).toMatch(/"Uncertain" is a valid/);
  });
});

describe('public work goes to the best measured model', () => {
  const measured = (entry: ModelEntry, quality: number): ModelEntry => ({ ...entry, quality: { reasoning: quality, deep_reasoning: quality } });

  it('sends coursework to a cloud model measured better than the local one', async () => {
    const local = new MockProvider({ id: 'local' }).always({ kind: 'json', value: VALID });
    const cloud = new MockProvider({ id: 'cloud', local: false }).always({ kind: 'json', value: VALID });
    registry.register(local).register(cloud).addModels(measured(localModel('local'), 0.6), measured(cloudModel('cloud'), 0.9));

    const r = await orchestrator(permissiveBudget()).run(task());
    expect(r.ok && r.value.report.route.providerId).toBe('cloud');
  });

  it('keeps it local while nothing has been measured, and when the local model measures as well', async () => {
    const local = new MockProvider({ id: 'local' }).always({ kind: 'json', value: VALID });
    const cloud = new MockProvider({ id: 'cloud', local: false }).always({ kind: 'json', value: VALID });
    registry.register(local).register(cloud).addModels(measured(localModel('local'), 0.9), measured(cloudModel('cloud'), 0.9));

    const r = await orchestrator(permissiveBudget()).run(task());
    expect(r.ok && r.value.report.route.local).toBe(true);
    expect(cloud.calls.length).toBe(0);
  });

  it('never sends the student’s learning history out, however good the cloud model measures', async () => {
    const local = new MockProvider({ id: 'local' }).always({ kind: 'json', value: VALID });
    const cloud = new MockProvider({ id: 'cloud', local: false }).always({ kind: 'json', value: VALID });
    registry.register(local).register(cloud).addModels(measured(localModel('local'), 0.2), measured(cloudModel('cloud'), 1));

    const r = await orchestrator(permissiveBudget()).run(task({ hints: { requires: ['structured'], sensitivity: ['learning_history', 'coursework'] } }));
    expect(r.ok && r.value.report.route.local).toBe(true);
    expect(cloud.calls.length).toBe(0);
  });

  it('rests a provider that refused for its allowance instead of asking each of its models', async () => {
    const local = new MockProvider({ id: 'local' }).always({ kind: 'json', value: VALID });
    const cloud = new MockProvider({ id: 'cloud', local: false }).always({ kind: 'rate_limited' });
    registry
      .register(local)
      .register(cloud)
      .addModels(measured(localModel('local'), 0.5), measured(cloudModel('cloud', 'a'), 0.9), measured(cloudModel('cloud', 'b'), 0.8));

    const first = await orchestrator(permissiveBudget()).run(task());
    expect(first.ok && first.value.report.route.local).toBe(true);
    // Model "a" refused; model "b" behind the same account was not asked.
    expect(cloud.calls.length).toBe(1);

    const second = await orchestrator(permissiveBudget()).run(task());
    expect(second.ok && second.value.report.route.local).toBe(true);
    expect(cloud.calls.length).toBe(1);
  });
});

function permissiveBudget(): BudgetGovernor {
  return new BudgetGovernor({ monthlyUsd: 50, dailyUsd: 10, perCallUsd: 1 });
}

describe('hostile answers stay cheap and stay in the Result channel', () => {
  it('refuses a fence followed by a long whitespace run without backtracking', () => {
    // The old regex overlapped \s* with a lazy [\s\S]*? and ran quadratically on this input;
    // whitespace tokenizes densely, so a modest max_tokens can produce it.
    const started = Date.now();
    expect(extractJson('```' + ' '.repeat(100_000))).toBeNull();
    expect(Date.now() - started).toBeLessThan(1000);
  });

  it('still extracts JSON behind a fence and leading whitespace', () => {
    expect(extractJson('```json\n' + ' '.repeat(1000) + '{"a":1}\n```')).toBe('{"a":1}');
    expect(extractJson('```JSON\n{"a":1}\n```')).toBe('{"a":1}');
  });

  it('caps the text a provider may hand downstream', async () => {
    const local = new MockProvider({ id: 'local' }).always({ kind: 'reply', text: 'x'.repeat(MAX_TEXT_CHARS + 10) });
    registry.register(local).addModels(localModel('local'));

    const r = await orchestrator().text('explain_concept', [{ role: 'user', content: 'x' }], {
      requires: ['text'],
      sensitivity: ['coursework'],
    });
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.value.text.length).toBe(MAX_TEXT_CHARS);
  });

  it('turns nesting deeper than the call stack into a schema_violation, not a throw', async () => {
    // JSON.parse survives this depth; the old recursive repair walk threw RangeError past #validate.
    const deep = '{"a":'.repeat(50_000) + '1' + '}'.repeat(50_000);
    const local = new MockProvider({ id: 'local' }).always({ kind: 'reply', text: deep });
    registry.register(local).addModels(localModel('local'));

    const r = await orchestrator().run(task());
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error.kind).toBe('schema_violation');
  });
});
