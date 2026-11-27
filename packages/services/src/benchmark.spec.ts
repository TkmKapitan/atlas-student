/**
 * Benchmark tests.
 *
 * What matters here is not that a battery runs, but that its scores *mean* something: a model
 * that answers correctly must score high, and — the part worth testing hardest — a model that
 * answers plausibly and wrongly must score low. A benchmark that cannot fail a bad model is a
 * benchmark that will happily promote one.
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
  type CompletionRequest,
  type CompletionResponse,
  type EmbedRequest,
  type EmbedResponse,
  type HealthState,
  type ModelDescriptor,
  type ModelRole,
} from '@atlas/contracts';
import { ProviderRegistry } from '@atlas/ai';
import { AtlasApp } from './app.ts';
import { runBenchmarks, OCR_PAGES, CLASSIFICATIONS, TRIPLETS, MATHS, JUDGEMENTS } from './benchmark.ts';

const NOW = instant('2026-10-19T09:00:00.000Z');

interface Answers {
  /** Transcriptions, in the order the pages are presented. */
  readonly vision?: readonly string[];
  /** Objects returned for the two extraction cases, in order. */
  readonly extraction?: readonly unknown[];
  /** Labels returned for the classification items, in order. */
  readonly classification?: readonly string[];
  /** Whether embeddings should place the related text nearer. */
  readonly embeddingsUseful?: boolean;
  readonly fail?: boolean;
  /** Returned as-is for the mathematics set; the right answers when omitted. */
  readonly maths?: unknown;
  /** Returned as-is for the marking set; the expected verdicts when omitted. */
  readonly judging?: unknown;
  /** Refused for the allowance, as a free cloud account is once it is spent. */
  readonly rateLimited?: boolean;
}

/**
 * A model that answers from a script.
 *
 * It routes by payload — an image means the vision battery, a classification schema means the
 * light one — which is how a single provider can stand in for a roster.
 */
class ScriptedModel implements Provider {
  readonly id = 'scripted';
  readonly local: boolean;
  readonly capabilities: ReadonlySet<Capability> = new Set([
    'text',
    'structured',
    'vision',
    'embedding',
    'long_context',
  ]);
  readonly roles: ModelRole[];
  #answers: Answers;
  #vision = 0;
  calls = 0;
  #extraction = 0;
  #classification = 0;

  constructor(roles: ModelRole[], answers: Answers, local = true) {
    this.local = local;
    this.roles = roles;
    this.#answers = answers;
  }

  async listModels(): Promise<Result<readonly ModelDescriptor[], AtlasError>> {
    return ok([
      {
        provider: this.id,
        model: 'scripted',
        roles: this.roles,
        capabilities: [...this.capabilities],
        contextTokens: 32_768,
        local: this.local,
        costInPerMTok: 0,
        costOutPerMTok: 0,
      },
    ]);
  }

  async health(): Promise<HealthState> {
    return { status: 'up', models: ['scripted'], checkedAt: instant(Date.now()) };
  }

  async complete(req: CompletionRequest): Promise<Result<CompletionResponse, AtlasError>> {
    if (this.#answers.fail) return err(atlasError('provider_error', 'model exploded'));
    if (this.#answers.rateLimited) return err(atlasError('provider_rate_limited', 'allowance spent'));
    this.calls++;

    const text = req.messages.some((m) => (m.images?.length ?? 0) > 0)
      ? (this.#answers.vision?.[this.#vision++] ?? '')
      : JSON.stringify(this.#structured(req));

    return ok({
      text,
      promptTokens: 100,
      completionTokens: 50,
      latencyMs: 10,
      model: req.model,
      finishReason: 'stop',
    });
  }

  #structured(req: CompletionRequest): unknown {
    const schema = JSON.stringify(req.jsonSchema ?? {});
    if (schema.includes('verdicts')) {
      return 'judging' in this.#answers ? this.#answers.judging : { verdicts: JUDGEMENTS.map((j) => j.expected[0]) };
    }
    if (schema.includes('answers')) {
      const all = 'maths' in this.#answers ? this.#answers.maths : { answers: MATHS.map((m) => m.answer) };
      // Asked one problem at a time (as a local model is): answer just that one.
      const asked = req.messages.map((m) => m.content).join('\n');
      const which = MATHS.map((m, i) => (asked.includes(m.question) ? i : -1)).filter((i) => i >= 0);
      if (which.length === 1) {
        const list = (all as { answers?: unknown[] } | null)?.answers;
        return Array.isArray(list) ? { answers: [list[which[0]!]] } : all;
      }
      return all;
    }
    if (schema.includes('errorType')) {
      return { errorType: this.#answers.classification?.[this.#classification++] ?? 'careless' };
    }
    return this.#answers.extraction?.[this.#extraction++] ?? {};
  }

  async embed(req: EmbedRequest): Promise<Result<EmbedResponse, AtlasError>> {
    if (this.#answers.fail) return err(atlasError('provider_error', 'model exploded'));

    // Three dimensions is enough to express "these two belong together and that one does not".
    const useful = this.#answers.embeddingsUseful ?? true;
    const vectors = req.inputs.map((_, i) => {
      const position = i % 3; // anchor, related, unrelated
      if (!useful) return [1, 0, 0];
      return position === 2 ? [0, 1, 0] : [1, 0, 0];
    });

    return ok({ vectors, dimensions: 3, model: req.model, latencyMs: 5 });
  }
}

let app: AtlasApp;

function open(provider: Provider): AtlasApp {
  const registry = new ProviderRegistry(0);
  registry.register(provider);

  const opened = AtlasApp.open({
    dbPath: ':memory:',
    skipGuard: true,
    autoBackup: false,
    clock: fixedClock(NOW, 'UTC'),
    registry,
  });
  if (isErr(opened)) throw new Error(opened.error.message);
  return opened.value;
}

const perfectVision = OCR_PAGES.map((p) => p.lines.join('\n'));
const correctExtraction = [
  { courseCode: 'MATH 101', instructor: 'Dr Emmy Noether', midtermWeightPct: 40, weekOfLimits: 3 },
  { courseCode: 'MATH 101', instructor: null, midtermWeightPct: null, weekOfLimits: 3 },
];
const correctLabels = CLASSIFICATIONS.map((c) => c.expected);

afterEach(() => {
  app?.close();
});

describe('measuring a reader', () => {
  it('scores a model that transcribes every page exactly', async () => {
    app = open(new ScriptedModel(['vision_ocr'], { vision: perfectVision }));

    const result = await runBenchmarks(app);
    if (isErr(result)) throw new Error(result.error.message);

    const [benchmark] = result.value.benchmarks;
    expect(benchmark!.role).toBe('vision_ocr');
    expect(benchmark!.quality).toBe(1);
    expect(benchmark!.cases).toHaveLength(OCR_PAGES.length);
    expect(benchmark!.tokensPerSec).toBeGreaterThan(0);
  });

  it('scores a model that invents plausible text near zero', async () => {
    // The failure the whole OCR design exists for. This text is fluent, on-topic, and has
    // nothing to do with the page — a benchmark that rewarded it would be worse than none.
    app = open(
      new ScriptedModel(['vision_ocr'], {
        vision: OCR_PAGES.map(() => 'The chapter introduces several important theorems of analysis.'),
      }),
    );

    const result = await runBenchmarks(app);
    if (isErr(result)) throw new Error(result.error.message);
    expect(result.value.benchmarks[0]!.quality).toBeLessThan(0.35);
  });

  it('punishes a model that reads the words but drops the digits', async () => {
    // A syllabus reader that turns a 15 % weighting into 75 % is not 99 % right, whatever the
    // character count says. This is the same trap the OCR pipeline guards against per line, and
    // a live run showed the benchmark walking straight into it: one wrong digit on one page
    // cost a single percentage point and would have promoted that model as the best reader.
    app = open(
      new ScriptedModel(['vision_ocr'], {
        vision: perfectVision.map((page) => page.replace(/\d/g, '8')),
      }),
    );

    const result = await runBenchmarks(app);
    if (isErr(result)) throw new Error(result.error.message);

    const benchmark = result.value.benchmarks[0]!;
    expect(benchmark.quality).toBeLessThan(0.4);
    expect(benchmark.cases[0]!.detail).toMatch(/numbers/);
  });

  it('costs a model one wrong digit on one page, and not a rounding error', async () => {
    app = open(
      new ScriptedModel(['vision_ocr'], {
        // Two pages perfect, one weighting misread. The character similarity of that page is
        // above 0.98; its score must not be.
        vision: perfectVision.map((page, i) => (i === 2 ? page.replace('15%', '75%') : page)),
      }),
    );

    const result = await runBenchmarks(app);
    if (isErr(result)) throw new Error(result.error.message);

    const cases = result.value.benchmarks[0]!.cases;
    expect(cases[0]!.score).toBe(1);
    expect(cases[2]!.score).toBeLessThan(0.85);
  });

  it('scores a model that cannot be reached at zero rather than skipping it', async () => {
    app = open(new ScriptedModel(['vision_ocr'], { fail: true }));

    const result = await runBenchmarks(app);
    if (isErr(result)) throw new Error(result.error.message);

    expect(result.value.benchmarks[0]!.quality).toBe(0);
    expect(result.value.benchmarks[0]!.error).toBeTruthy();
  });
});

describe('measuring an extractor', () => {
  it('scores a model that reports what the document says and nothing more', async () => {
    app = open(new ScriptedModel(['reasoning'], { extraction: correctExtraction }));

    const result = await runBenchmarks(app);
    if (isErr(result)) throw new Error(result.error.message);

    const benchmark = result.value.benchmarks[0]!;
    expect(benchmark.role).toBe('reasoning');
    expect(benchmark.quality).toBe(1);
  });

  it('catches a model that fills in a fact the document does not contain', async () => {
    // Both objects are well-formed and one is a lie. Without the second case a model that
    // always answers "40%" would score full marks on the first and go straight into the roster.
    app = open(
      new ScriptedModel(['reasoning'], {
        extraction: [
          correctExtraction[0],
          { courseCode: 'MATH 101', instructor: 'Dr Emmy Noether', midtermWeightPct: 40, weekOfLimits: 3 },
        ],
      }),
    );

    const result = await runBenchmarks(app);
    if (isErr(result)) throw new Error(result.error.message);

    const benchmark = result.value.benchmarks[0]!;
    expect(benchmark.quality).toBeLessThan(1);
    expect(benchmark.cases[1]!.detail).toContain('instructor');
    expect(benchmark.cases[1]!.detail).toContain('midtermWeightPct');
  });

  it('scores an unparseable answer at zero for that case', async () => {
    app = open(new ScriptedModel(['reasoning'], { extraction: ['not an object', 'also not'], maths: 'nope', judging: 'nope' }));

    const result = await runBenchmarks(app);
    if (isErr(result)) throw new Error(result.error.message);
    expect(result.value.benchmarks[0]!.quality).toBe(0);
  });
});

describe('measuring a classifier and an embedder', () => {
  it('scores accuracy against labels chosen by hand', async () => {
    app = open(new ScriptedModel(['light'], { classification: correctLabels }));

    const result = await runBenchmarks(app);
    if (isErr(result)) throw new Error(result.error.message);
    expect(result.value.benchmarks[0]!.quality).toBe(1);

    app.close();
    app = open(new ScriptedModel(['light'], { classification: ['careless', 'careless', 'careless'] }));
    const bad = await runBenchmarks(app);
    if (isErr(bad)) throw new Error(bad.error.message);
    expect(bad.value.benchmarks[0]!.quality).toBeLessThan(0.5);
  });

  it('checks that related text lands nearer than unrelated text', async () => {
    app = open(new ScriptedModel(['embedding'], { embeddingsUseful: true }));
    const good = await runBenchmarks(app);
    if (isErr(good)) throw new Error(good.error.message);
    expect(good.value.benchmarks[0]!.quality).toBe(1);
    expect(good.value.benchmarks[0]!.cases).toHaveLength(TRIPLETS.length);

    app.close();
    // Every vector identical: retrieval would return an arbitrary neighbour, which is useless
    // however respectable the cosine numbers look.
    app = open(new ScriptedModel(['embedding'], { embeddingsUseful: false }));
    const flat = await runBenchmarks(app);
    if (isErr(flat)) throw new Error(flat.error.message);
    expect(flat.value.benchmarks[0]!.quality).toBe(0);
  });
});

describe('what the measurement is for', () => {
  it('writes a row the registry can rank by', async () => {
    app = open(new ScriptedModel(['vision_ocr'], { vision: perfectVision }));
    await runBenchmarks(app);

    const rows = app.store.repo('benchmark_result').findAll();
    expect(rows).toHaveLength(1);
    expect(String(rows[0]!.task_kind)).toBe('ocr_handwriting');
    expect(Number(rows[0]!.quality_score)).toBe(1);
    expect(String(rows[0]!.notes)).toContain('clean scan');

    // Time to first token needs a streaming response the provider interface does not expose;
    // leaving it null is the point, rather than deriving it from total latency.
    expect(rows[0]!.first_token_ms).toBeNull();
  });

  it('changes what the router picks, which is the entire reason it exists', async () => {
    app = open(new ScriptedModel(['vision_ocr'], { vision: perfectVision }));
    await runBenchmarks(app);

    const candidate = app.registry.candidatesFor('vision_ocr')[0];
    expect(candidate).toBeDefined();

    // The measurement is loaded on the next discovery, not left in the table unread.
    const { discoverModels } = await import('./models.ts');
    await discoverModels(app);
    expect(app.registry.candidatesFor('vision_ocr')[0]!.quality?.vision_ocr).toBe(1);
  });

  it('says there is nothing to measure rather than reporting a perfect score', async () => {
    const registry = new ProviderRegistry(0);
    const opened = AtlasApp.open({
      dbPath: ':memory:',
      skipGuard: true,
      autoBackup: false,
      clock: fixedClock(NOW, 'UTC'),
      registry,
    });
    if (isErr(opened)) throw new Error(opened.error.message);
    app = opened.value;

    const result = await runBenchmarks(app);
    if (isErr(result)) throw new Error(result.error.message);

    expect(result.value.benchmarks).toHaveLength(0);
    expect(result.value.note).toMatch(/No AI provider is configured|nothing to measure/);
  });
});

describe('measuring the mathematics the cloud is chosen for', () => {
  it('scores answers against numbers computed before the model was asked, and counts them twice', async () => {
    const wrongTwo = MATHS.map((m, i) => (i < 2 ? m.answer + 1 : m.answer));
    app = open(new ScriptedModel(['reasoning'], { extraction: correctExtraction, maths: { answers: wrongTwo } }));
    const result = await runBenchmarks(app);
    if (isErr(result)) throw new Error(result.error.message);
    const b = result.value.benchmarks[0]!;
    const maths = b.cases.find((c) => c.label.startsWith('mathematics'))!;
    expect(maths.detail).toBe(`${MATHS.length - 2} of ${MATHS.length} right`);
    // (1 + 1 + 2·(5/7) + 1) / 5
    expect(b.quality).toBeCloseTo((3 + (2 * (MATHS.length - 2)) / MATHS.length) / 5, 6);
  });

  it('does not let a lenient marker through: proof by examples must not be marked right', async () => {
    const lenient = JUDGEMENTS.map(() => 'right');
    app = open(new ScriptedModel(['reasoning'], { extraction: correctExtraction, judging: { verdicts: lenient } }));
    const result = await runBenchmarks(app);
    if (isErr(result)) throw new Error(result.error.message);
    const marking = result.value.benchmarks[0]!.cases.find((c) => c.label === 'marking answers')!;
    expect(marking.score).toBe(0.5);
  });
});

describe('spending a free cloud allowance carefully', () => {
  it('measures a cloud model as a reasoner only, and no more of them than asked', async () => {
    const registry = new ProviderRegistry(0);
    const cloud = new ScriptedModel(['reasoning', 'vision_ocr', 'light'], { extraction: correctExtraction }, false);
    registry.register(cloud);
    const opened = AtlasApp.open({ dbPath: ':memory:', skipGuard: true, autoBackup: false, clock: fixedClock(NOW, 'UTC'), registry });
    if (isErr(opened)) throw new Error(opened.error.message);
    app = opened.value;

    const none = await runBenchmarks(app, { cloud: 0 });
    if (isErr(none)) throw new Error(none.error.message);
    expect(none.value.benchmarks).toHaveLength(0);
    expect(cloud.calls).toBe(0);

    const one = await runBenchmarks(app, { cloud: 1 });
    if (isErr(one)) throw new Error(one.error.message);
    expect(one.value.benchmarks[0]!.role).toBe('reasoning');
    // Two extractions, one mathematics set, one marking set: four requests, no images.
    expect(cloud.calls).toBe(4);

    // Measured today: left alone by a run that only wants stale measurements.
    const again = await runBenchmarks(app, { cloud: 1, freshDays: 30 });
    if (isErr(again)) throw new Error(again.error.message);
    expect(again.value.benchmarks).toHaveLength(0);
    expect(cloud.calls).toBe(4);
  });

  it('asks a cloud model that answered nothing again another night, rather than scoring it zero', async () => {
    app = open(new ScriptedModel(['reasoning'], { fail: true }, false));
    const result = await runBenchmarks(app);
    if (isErr(result)) throw new Error(result.error.message);
    expect(result.value.benchmarks).toHaveLength(0);
    expect(result.value.skipped[0]!.reason).toContain('another night');
    expect(app.store.repo('benchmark_result').findAll()).toHaveLength(0);
  });

  it('records nothing when the allowance is spent, rather than scoring the model zero', async () => {
    app = open(new ScriptedModel(['reasoning'], { rateLimited: true }, false));
    const result = await runBenchmarks(app);
    if (isErr(result)) throw new Error(result.error.message);
    expect(result.value.benchmarks).toHaveLength(0);
    expect(result.value.skipped[0]!.reason).toContain('allowance');
    expect(app.store.repo('benchmark_result').findAll()).toHaveLength(0);
  });
});
