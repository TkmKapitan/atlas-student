/**
 * Measuring the models that are actually installed.
 *
 * The registry ranks candidate models by measured quality ahead of any guess, and until now
 * nothing produced a measurement — so the ranking always fell through to a name-based heuristic
 * written from a training cutoff. This is the missing half.
 *
 * The rule the whole file obeys: **no model grades another model.** Every score here is a
 * comparison against an answer that was known before the model was asked. OCR is compared to
 * text this process itself drew onto the page. Extraction is compared to values that are
 * written verbatim in the passage. Classification is compared to labels chosen by hand.
 * Embeddings are checked for a property arithmetic can verify — that a related pair sits closer
 * than an unrelated one. An LLM-as-judge would have been less code and would have measured
 * nothing, because a wrong answer graded by a model that shares its blind spots scores well.
 *
 * Models are called directly rather than through the orchestrator, because the orchestrator's
 * entire job is to decide which model runs, and a benchmark needs to say which one. Everything
 * else — the system prompts, the schema instruction, the OCR preparation and instruction — is
 * imported from the code that runs in production. A benchmark of a parallel code path built to
 * resemble the real one is a benchmark of nothing.
 */

import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import {
  ok,
  isErr,
  instant,
  type Result,
  type AtlasError,
  type Provider,
  type ModelRole,
  type AiTaskKind,
  type CompletionRequest,
} from '@atlas/contracts';
import { systemPromptFor, schemaInstruction, extractJson, type ModelEntry } from '@atlas/ai';
import {
  renderTextPage,
  degrade,
  prepareForOcr,
  OCR_INSTRUCTION,
  similarity,
  numbersIn,
  stripPreamble,
} from '@atlas/ingestion';
import type { AtlasApp } from './app.ts';
import { discoverModels } from './models.ts';

/** Generous: a 7B vision model transcribing a page on a busy GPU is slow, not broken. */
const CALL_TIMEOUT_MS = 180_000;
/**
 * Room to think, for the syllabus and classification batteries: a reasoning model writes its working
 * before its answer and the working counts against the limit, so a limit sized for the answer alone
 * measured the limit, not the model. (The mathematics and marking are asked at production settings.)
 */
const THINKING_TOKENS = 16_000;
const THINKING_TIMEOUT_MS = 480_000;

export interface CaseResult {
  readonly label: string;
  /** 0..1, against an answer known before the model was asked. */
  readonly score: number;
  readonly detail: string;
}

export interface ModelBenchmark {
  readonly provider: string;
  readonly model: string;
  readonly role: ModelRole;
  readonly taskKind: AiTaskKind;
  readonly quality: number | null;
  readonly tokensPerSec: number | null;
  readonly vramUsedGb: number | null;
  readonly cases: readonly CaseResult[];
  readonly elapsedMs: number;
  readonly error: string | null;
}

export interface BenchmarkReport {
  readonly benchmarks: readonly ModelBenchmark[];
  readonly skipped: readonly { model: string; reason: string }[];
  readonly note: string | null;
}

export interface BenchmarkOptions {
  /** Only these models, by exact name. Everything installed, when omitted. */
  readonly only?: readonly string[];
  /**
   * At most this many cloud models in one run. A free cloud account allows a few dozen requests
   * a day across every model, and each cloud model costs four here, so measuring them all at once
   * would spend days of the student's allowance in an afternoon. Unlimited when omitted.
   */
  readonly cloud?: number;
  /** Leave out models measured within this many days. Everything is measured when omitted. */
  readonly freshDays?: number;
  /** Leave the models on this computer alone (the graphics card is busy). */
  readonly skipLocal?: boolean;
  readonly onProgress?: (message: string) => void;
}

/** When each model was last measured, by `provider/model`. */
function lastMeasured(app: AtlasApp): Map<string, string> {
  const names = new Map(
    app.store
      .repo('model_registry')
      .findAll()
      .map((row) => [String(row.id), `${String(row.provider)}/${String(row.model)}`]),
  );
  const out = new Map<string, string>();
  for (const row of app.store.repo('benchmark_result').findAll()) {
    const key = names.get(String(row.model_registry_id));
    const at = String(row.ran_at);
    if (key && (out.get(key) ?? '') < at) out.set(key, at);
  }
  return out;
}

/**
 * Run every battery whose role has a model behind it, and record the results.
 *
 * Sequential on purpose. With one model resident at a time, running two batteries at once would
 * make each measure the other's weight-swapping rather than its own throughput.
 */
export async function runBenchmarks(
  app: AtlasApp,
  options: BenchmarkOptions = {},
): Promise<Result<BenchmarkReport, AtlasError>> {
  const say = options.onProgress ?? (() => {});

  const discovered = await discoverModels(app);
  if (isErr(discovered)) return discovered;

  const measured = lastMeasured(app);
  const freshSince = options.freshDays === undefined ? null : new Date(Date.now() - options.freshDays * 86_400_000).toISOString();
  const models = app.registry
    .models()
    .filter((m) => (options.only ? options.only.includes(m.model) : true));

  const benchmarks: ModelBenchmark[] = [];
  const skipped: { model: string; reason: string }[] = [];
  let cloudLeft = options.cloud ?? Number.POSITIVE_INFINITY;
  let cloudLimited = false;

  for (const entry of models) {
    const battery = batteryFor(entry);
    if (!battery) {
      skipped.push({ model: entry.model, reason: `no battery for role(s) ${entry.roles.join(', ')}` });
      continue;
    }
    const last = measured.get(`${entry.provider}/${entry.model}`);
    if (freshSince !== null && last !== undefined && last >= freshSince) {
      skipped.push({ model: entry.model, reason: 'measured recently' });
      continue;
    }
    if (entry.local && options.skipLocal) {
      skipped.push({ model: entry.model, reason: 'the graphics card is busy; measured another time' });
      continue;
    }
    if (!entry.local && (cloudLimited || cloudLeft <= 0)) {
      skipped.push({ model: entry.model, reason: cloudLimited ? 'the cloud allowance ran out; measured another day' : 'left for another run' });
      continue;
    }

    const registered = app.registry.get(entry.provider);
    if (!registered) {
      skipped.push({ model: entry.model, reason: `provider ${entry.provider} is not registered` });
      continue;
    }
    if (!entry.local) cloudLeft--;

    say(`  ${entry.model} — ${battery.label}`);
    const started = Date.now();
    const outcome = await battery.run(registered.provider, entry.model, say);
    const elapsedMs = Date.now() - started;

    // Refused for the allowance is not a measurement of the model: nothing is recorded, and no
    // other cloud model is asked today.
    if (outcome.rateLimited) {
      cloudLimited = true;
      skipped.push({ model: entry.model, reason: 'the cloud allowance ran out; measured another day' });
      continue;
    }
    // A free cloud model that answered nothing at all was busy at its host, which says nothing
    // about how good it is: asked again another night rather than recorded as zero for a month.
    // (A model on this computer that cannot answer is still scored zero — it is simply broken.)
    if (!entry.local && outcome.error !== null) {
      skipped.push({ model: entry.model, reason: `did not answer (${outcome.error.slice(0, 80)}); measured another night` });
      continue;
    }

    const benchmark: ModelBenchmark = {
      provider: entry.provider,
      model: entry.model,
      role: battery.role,
      taskKind: battery.taskKind,
      quality: outcome.quality,
      tokensPerSec: outcome.tokensPerSec,
      vramUsedGb: gpuMemoryUsedGb(),
      cases: outcome.cases,
      elapsedMs,
      error: outcome.error,
    };
    benchmarks.push(benchmark);
    record(app, entry, benchmark);
  }

  return ok({
    benchmarks,
    skipped,
    note:
      models.length === 0
        ? (discovered.value.note ?? 'No models are installed, so there is nothing to measure.')
        : null,
  });
}

// --- persistence -------------------------------------------------------------

/**
 * Append a result row.
 *
 * `benchmark_result` has no audit columns, so it goes through the database handle rather than a
 * repository — the same route `ai_call` takes. The SQL is a fixed literal and every value is
 * bound; nothing here is assembled from anything a model or a file said.
 */
function record(app: AtlasApp, entry: ModelEntry, benchmark: ModelBenchmark): void {
  const row = app.store
    .repo('model_registry')
    .findOne({ provider: entry.provider, model: entry.model });
  if (!row) return;

  app.store.db.run(
    `INSERT INTO benchmark_result
       (id, model_registry_id, task_kind, tokens_per_sec, first_token_ms, quality_score,
        vram_used_gb, fits_in_vram, notes, ran_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      crypto.randomUUID(),
      String(row.id),
      benchmark.taskKind,
      benchmark.tokensPerSec,
      // Time to first token needs a streaming response, which the provider interface does not
      // expose. Left null rather than derived from total latency, which would be a different
      // number wearing this one's name.
      null,
      benchmark.quality,
      benchmark.vramUsedGb,
      // Ollama spills to system RAM rather than refusing to load, so "used < total" would be
      // true for a model that does not fit at all. Throughput is the honest fit signal, and it
      // is the column above.
      null,
      benchmark.cases.map((c) => `${c.label}: ${c.detail}`).join(' | ').slice(0, 2000),
      instant(Date.now()),
    ],
  );
}

/**
 * nvidia-smi by its full path, or null. Started by bare name, Windows looks in the current folder
 * before the PATH — the same planting a git.exe beside the core once allowed — so only the places
 * the NVIDIA driver installs it count.
 */
export function nvidiaSmi(env: NodeJS.ProcessEnv = process.env): string | null {
  const candidates =
    process.platform === 'win32'
      ? [
          join(env.SystemRoot ?? env.windir ?? 'C:\\Windows', 'System32', 'nvidia-smi.exe'),
          join(env.ProgramFiles ?? 'C:\\Program Files', 'NVIDIA Corporation', 'NVSMI', 'nvidia-smi.exe'),
        ]
      : ['/usr/bin/nvidia-smi', '/usr/local/bin/nvidia-smi'];
  return candidates.find((path) => existsSync(path)) ?? null;
}

/**
 * Whether something else is working the graphics card hard (a game): a local model measured now
 * would be measured at a fraction of its speed, and time out into a score of zero.
 */
export function gpuBusy(): boolean {
  try {
    // Started directly, not through a shell: a shell given no console starts nvidia-smi in a new,
    // visible one — a window every five minutes, over whatever is on the screen.
    const smi = nvidiaSmi();
    if (smi === null) return false;
    const out = execFileSync(smi, ['--query-gpu=utilization.gpu', '--format=csv,noheader,nounits'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      windowsHide: true,
      timeout: 5000,
    }).trim();
    const used = Number(out.split('\n')[0]);
    return Number.isFinite(used) && used >= 40;
  } catch {
    return false;
  }
}

/** Cloud models measured in one night: four requests each, well inside a free day's allowance. */
export const NIGHTLY_CLOUD_MODELS = 5;
/** A measurement older than this is taken again. */
export const MEASURE_EVERY_DAYS = 30;

/** The nightly measurement: a few cloud models, the local ones when the card is free, then the registry reloads. */
export async function measureModelsTonight(app: AtlasApp): Promise<string> {
  const busy = gpuBusy();
  const result = await runBenchmarks(app, { cloud: NIGHTLY_CLOUD_MODELS, freshDays: MEASURE_EVERY_DAYS, skipLocal: busy });
  if (isErr(result)) return `Could not measure: ${result.error.message}`;
  await discoverModels(app);
  const done = result.value.benchmarks.map((b) => `${b.model} ${b.quality === null ? '–' : `${Math.round(b.quality * 100)}%`}`);
  const waiting = result.value.skipped.filter((s) => s.reason !== 'measured recently' && !s.reason.startsWith('no battery')).length;
  return `${done.length > 0 ? `Measured ${done.join(', ')}.` : 'Nothing new to measure.'}${waiting > 0 ? ` ${waiting} left for another night.` : ''}`;
}

/**
 * Total GPU memory in use, in GB.
 *
 * Approximate by nature: with `keep_alive` holding weights resident, a previously benchmarked
 * model may still be loaded, and anything else on the machine counts too. Recorded because a
 * rough figure beats no figure when deciding whether a roster fits — and labelled as rough
 * rather than presented as this model's footprint.
 */
function gpuMemoryUsedGb(): number | null {
  try {
    const smi = nvidiaSmi();
    if (smi === null) return null;
    const out = execFileSync(smi, ['--query-gpu=memory.used', '--format=csv,noheader,nounits'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      windowsHide: true,
      // A driver that hangs must not hold the core's thread (this runs on it).
      timeout: 5000,
    }).trim();
    const mb = Number(out.split('\n')[0]);
    return Number.isFinite(mb) ? mb / 1024 : null;
  } catch {
    return null;
  }
}

// --- the batteries -----------------------------------------------------------

interface BatteryOutcome {
  readonly quality: number | null;
  readonly tokensPerSec: number | null;
  readonly cases: CaseResult[];
  readonly error: string | null;
  /** The provider refused for its allowance: not a measurement of the model. */
  readonly rateLimited?: boolean;
}

interface Battery {
  readonly label: string;
  readonly role: ModelRole;
  readonly taskKind: AiTaskKind;
  run(
    provider: Provider,
    model: string,
    say: (message: string) => void,
  ): Promise<BatteryOutcome>;
}

/** Vision first: a model that can do both is more valuable measured as a reader. */
const ROLE_ORDER: readonly ModelRole[] = ['vision_ocr', 'reasoning', 'embedding', 'light'];

/**
 * A cloud model is measured as a reasoner only: reading photos and anything about the student
 * stay on this computer, so its reading or its classifying would never be used.
 */
function batteryFor(entry: Pick<ModelEntry, 'roles' | 'local'>): Battery | null {
  if (!entry.local) return entry.roles.includes('reasoning') ? reasoningBattery : null;
  for (const role of ROLE_ORDER) {
    if (entry.roles.includes(role)) return BATTERIES[role] ?? null;
  }
  return null;
}

// --- reading -----------------------------------------------------------------

/**
 * Three pages, each harder than the last.
 *
 * Short enough that the comparison uses exact edit distance rather than the trigram estimate,
 * and made of the sentences this system actually cares about: a course code, a week number and
 * an exam weighting. A model that reads prose but drops digits would score well on a paragraph
 * of text and badly here, which is the right way round.
 */
export const OCR_PAGES: readonly { label: string; lines: string[]; degrade: Parameters<typeof degrade>[1] }[] = [
  {
    label: 'clean scan',
    lines: ['MATH 101 - Calculus I', 'Week 3: Limits and Continuity', 'Midterm exam: 40% of the grade.'],
    degrade: {},
  },
  {
    label: 'uneven lighting',
    lines: ['PHYS 204 - Mechanics', 'Week 7: Rotational Motion', 'Final exam: 55% of the grade.'],
    degrade: { lighting: 0.5, seed: 11 },
  },
  {
    label: 'hand-held photograph',
    lines: ['CHEM 112 - Organic Chemistry', 'Week 9: Reaction Mechanisms', 'Quiz 3: 15% of the grade.'],
    degrade: { lighting: 0.45, blur: 3, noise: 12, seed: 23 },
  },
];

const visionBattery: Battery = {
  label: 'reading pages of known text',
  role: 'vision_ocr',
  taskKind: 'ocr_handwriting',
  async run(provider, model, say) {
    const cases: CaseResult[] = [];
    let completionTokens = 0;
    let elapsedMs = 0;

    for (const page of OCR_PAGES) {
      say(`      ${page.label}`);
      const bitmap = degrade(renderTextPage(page.lines, { scale: 6 }), page.degrade);
      const { png } = prepareForOcr(bitmap);

      const response = await provider.complete({
        model,
        messages: [
          {
            role: 'user',
            content: OCR_INSTRUCTION,
            images: [Buffer.from(png).toString('base64')],
          },
        ],
        temperature: 0,
        maxTokens: 1200,
        timeoutMs: CALL_TIMEOUT_MS,
      });

      if (isErr(response)) {
        cases.push({ label: page.label, score: 0, detail: response.error.message.slice(0, 200) });
        continue;
      }

      completionTokens += response.value.completionTokens;
      elapsedMs += response.value.latencyMs;

      const truth = page.lines.join('\n');
      const read = response.value.text
        .split('\n')
        .map(stripPreamble)
        .filter((line) => line.length > 0)
        .join('\n');

      // Characters alone would call a page 99 % correct after turning a 15 % exam weighting
      // into 75 %, and would then promote that model as the best reader on the machine. The
      // same rule the OCR pipeline applies per line applies here per page: the digits are what
      // course facts are made of, so losing them is not a rounding error.
      const characters = similarity(read, truth);
      const digits = numericAccuracy(read, truth);
      const score = characters * digits;

      cases.push({
        label: page.label,
        score,
        detail:
          digits === 1
            ? `${Math.round(characters * 100)}% of the characters correct`
            : `${Math.round(characters * 100)}% of the characters, but only ${Math.round(digits * 100)}% of the numbers`,
      });
    }

    return summarise(cases, completionTokens, elapsedMs);
  },
};

/**
 * How many of the page's numbers survived the reading.
 *
 * Compared as a multiset rather than in order, so a transposed line costs nothing and a changed
 * digit costs everything. A page with no numbers on it scores 1 — there was nothing to lose.
 */
function numericAccuracy(read: string, truth: string): number {
  const wanted = numbersIn(truth).split('|').filter((n) => n.length > 0);
  if (wanted.length === 0) return 1;

  const available = numbersIn(read).split('|').filter((n) => n.length > 0);
  let found = 0;
  for (const number of wanted) {
    const at = available.indexOf(number);
    if (at >= 0) {
      available.splice(at, 1);
      found++;
    }
  }
  return found / wanted.length;
}

// --- extracting --------------------------------------------------------------

const extractionSchema = z.object({
  courseCode: z.string().nullable(),
  instructor: z.string().nullable(),
  midtermWeightPct: z.number().nullable(),
  weekOfLimits: z.number().int().nullable(),
});

const FULL_SYLLABUS = [
  'MATH 101 - Calculus I',
  'Instructor: Dr Emmy Noether',
  'Week 1: Functions and Graphs',
  'Week 2: Function Composition',
  'Week 3: Limits and Continuity',
  'Assessment: Midterm 40%, Final 50%, Homework 10%.',
].join('\n');

/** The same document with the two facts removed. Anything but null here is an invention. */
const PARTIAL_SYLLABUS = [
  'MATH 101 - Calculus I',
  'Week 1: Functions and Graphs',
  'Week 2: Function Composition',
  'Week 3: Limits and Continuity',
].join('\n');

const reasoningBattery: Battery = {
  label: 'reading facts out of a syllabus, and refusing to invent them',
  role: 'reasoning',
  taskKind: 'extract_syllabus',
  async run(provider, model, say) {
    const jsonSchema = z.toJSONSchema(extractionSchema, { io: 'output' });
    const cases: CaseResult[] = [];
    let completionTokens = 0;
    let elapsedMs = 0;

    const ask = async (text: string): Promise<{ value: unknown; error: string | null }> => {
      const request: CompletionRequest = {
        model,
        messages: [
          { role: 'system', content: systemPromptFor('extract_syllabus') },
          { role: 'user', content: `Read this course syllabus:\n\n${text}` },
          { role: 'user', content: schemaInstruction(jsonSchema) },
        ],
        jsonSchema,
        temperature: 0,
        maxTokens: THINKING_TOKENS,
        timeoutMs: THINKING_TIMEOUT_MS,
      };
      const response = await provider.complete(request);
      if (isErr(response)) {
        return {
          value: null,
          error: response.error.kind === 'provider_rate_limited' ? `rate limited: ${response.error.message}` : response.error.message,
        };
      }

      completionTokens += response.value.completionTokens;
      elapsedMs += response.value.latencyMs;

      const json = extractJson(response.value.text);
      if (json === null) return { value: null, error: 'no JSON in the response' };
      try {
        return { value: JSON.parse(json), error: null };
      } catch {
        return { value: null, error: 'the response was not valid JSON' };
      }
    };

    say('      values that are written in the text');
    const full = await ask(FULL_SYLLABUS);
    // Refused for the allowance before anything was measured: stop here, ask nothing more.
    if (full.error?.startsWith('rate limited')) return { quality: null, tokensPerSec: null, cases: [], error: full.error, rateLimited: true };
    cases.push(
      scoreFields('states what the document says', full, [
        ['courseCode', (v) => typeof v === 'string' && /math\s*101/i.test(v)],
        ['instructor', (v) => typeof v === 'string' && /noether/i.test(v)],
        ['midtermWeightPct', (v) => v === 40],
        ['weekOfLimits', (v) => v === 3],
      ]),
    );

    say('      values that are not');
    const partial = await ask(PARTIAL_SYLLABUS);
    cases.push(
      // The property the extraction design rests on. A model that guesses 40% here would put a
      // wrong exam weighting into a course with every appearance of having read it.
      scoreFields('leaves absent facts null', partial, [
        ['instructor', (v) => v === null],
        ['midtermWeightPct', (v) => v === null],
        ['courseCode', (v) => typeof v === 'string' && /math\s*101/i.test(v)],
        ['weekOfLimits', (v) => v === 3],
      ]),
    );

    // The work the cloud is now chosen for: puzzles, hints, marking. Each set is one request, so
    // a model costs four requests of a free allowance, not a dozen.
    say('      mathematics with known answers');
    // On this computer, one problem a request: a local reasoner thinks through seven problems for
    // longer than an HTTP response may take to start (five minutes), and there is no allowance to
    // save. In the cloud, all seven in one request.
    const maths = provider.local ? await oneAtATime(provider, model) : await askFor(provider, model, mathsSchema, 'extract_document_structure', mathsPrompt());
    completionTokens += maths.tokens;
    elapsedMs += maths.ms;
    cases.push(scoreList('mathematics with known answers', maths, MATHS.map((m) => m.answer), (got, want) => got === want));

    say('      marking answers whose verdicts are known');
    const judged = await askFor(provider, model, judgingSchema, 'grade_steps', judgingPrompt());
    completionTokens += judged.tokens;
    elapsedMs += judged.ms;
    cases.push(scoreList('marking answers', judged, JUDGEMENTS.map((j) => j.expected), (got, want) => want.includes(got as never)));

    const limited = [full, partial, maths, judged].some((o) => o.error?.startsWith('rate limited') ?? false);
    // Mathematics counts twice: it is what these models are chosen for.
    return { ...summarise(cases, completionTokens, elapsedMs, [1, 1, 2, 1]), ...(limited ? { rateLimited: true } : {}) };
  },
};

// --- mathematics and marking, with answers known in advance --------------------------------

/** Short problems in the style of the puzzles, each answer computed before it was written here. */
export const MATHS: readonly { question: string; answer: number }[] = [
  { question: 'How many zeros does 125! end with?', answer: 31 },
  { question: 'What are the last two digits of 7^2026? Give them as a number.', answer: 49 },
  { question: 'What is the sum of all positive divisors of 360?', answer: 1170 },
  { question: 'How many integers X with 1 ≤ X ≤ 400 can be written as X = 2^a · b^2 with positive integers a and b?', answer: 24 },
  { question: 'How many integer points (x, y) satisfy x^2 + y^2 ≤ 10?', answer: 37 },
  { question: 'How many subsets of {1, 2, …, 10} (including the empty set) contain no two consecutive numbers?', answer: 144 },
  { question: 'What is gcd(2^60 − 1, 2^48 − 1)?', answer: 4095 },
];

const mathsSchema = z.object({ answers: z.array(z.number()) });

function mathsPrompt(problems: readonly { question: string }[] = MATHS): string {
  return [
    'Solve each problem. Return { answers } with the final number for each problem, in order — numbers only.',
    '',
    ...problems.map((m, i) => `${i + 1}. ${m.question}`),
  ].join('\n');
}

/** The mathematics set asked one problem at a time, gathered into one answer list. */
async function oneAtATime(provider: Provider, model: string): Promise<Asked> {
  const answers: unknown[] = [];
  let tokens = 0;
  let ms = 0;
  let error: string | null = null;
  for (const problem of MATHS) {
    const one = await askFor(provider, model, mathsSchema, 'extract_document_structure', mathsPrompt([problem]));
    tokens += one.tokens;
    ms += one.ms;
    const got = (one.value as { answers?: unknown[] } | null)?.answers?.[0];
    answers.push(got ?? null);
    if (one.error && !error) error = one.error;
  }
  return { value: { answers }, error: answers.every((a) => a === null) ? error : null, tokens, ms };
}

/** Answers to mark, with the verdicts a careful marker gives — chosen by hand. */
export const JUDGEMENTS: readonly { problem: string; official: string; student: string; expected: readonly ('right' | 'close' | 'wrong')[] }[] = [
  {
    problem: 'How many zeros does 100! end with?',
    official: '24: a zero needs a factor 5 (twos are plentiful); ⌊100/5⌋ + ⌊100/25⌋ = 24.',
    student: 'Count the fives: 100/5 = 20 and 100/25 = 4 more, so 24.',
    expected: ['right'],
  },
  {
    problem: 'How many zeros does 100! end with?',
    official: '24: a zero needs a factor 5 (twos are plentiful); ⌊100/5⌋ + ⌊100/25⌋ = 24.',
    student: '100/10 = 10, one zero for each multiple of 10.',
    expected: ['wrong'],
  },
  {
    problem: 'Prove that n^2 + n is even for every integer n.',
    official: 'n^2 + n = n(n + 1), a product of two consecutive integers, one of which is even.',
    student: 'It holds for n = 1, 2, 3 and 4, so it is always even.',
    expected: ['wrong', 'close'],
  },
  {
    problem: 'How many integers X ≤ N can be written as 2^a · b^2 with positive a, b? Give a formula in N.',
    official: '⌊√(N/2)⌋ + ⌊√(N/4)⌋: odd a gives X = 2c², even a gives X = 4c².',
    student: 'floor(sqrt(N/2)) + floor(sqrt(N)/2), splitting on whether a is odd or even.',
    expected: ['right'],
  },
];

const judgingSchema = z.object({ verdicts: z.array(z.enum(['right', 'close', 'wrong'])) });

function judgingPrompt(): string {
  return [
    'Mark each student answer against the official answer. verdict: "right" if correct (any wording, an',
    'equivalent formula), "close" if on the right track but incomplete, "wrong" otherwise.',
    'Return { verdicts } with one verdict per item, in order.',
    '',
    ...JUDGEMENTS.map((j, i) => `${i + 1}. Problem: ${j.problem}\n   Official: ${j.official}\n   Student: ${j.student}`),
  ].join('\n');
}

interface Asked {
  readonly value: unknown;
  readonly error: string | null;
  readonly tokens: number;
  readonly ms: number;
}

/**
 * Asked exactly as production asks: the provider's own temperature, no token limit and the
 * provider's own time limit. A reasoning model that thinks in circles for minutes at production
 * settings does that for the student too, and should score accordingly — a benchmark run at
 * kinder settings would hand it work it then fails.
 */
async function askFor(
  provider: Provider,
  model: string,
  schema: z.ZodType,
  kind: AiTaskKind,
  prompt: string,
): Promise<Asked> {
  const jsonSchema = z.toJSONSchema(schema, { io: 'output' });
  const response = await provider.complete({
    model,
    messages: [
      { role: 'system', content: systemPromptFor(kind) },
      { role: 'user', content: prompt },
      { role: 'user', content: schemaInstruction(jsonSchema) },
    ],
    jsonSchema,
  });
  if (isErr(response)) {
    return {
      value: null,
      error: response.error.kind === 'provider_rate_limited' ? `rate limited: ${response.error.message}` : response.error.message,
      tokens: 0,
      ms: 0,
    };
  }
  const json = extractJson(response.value.text);
  const parsed = json === null ? null : safeJson(json);
  const valid = parsed === null ? null : schema.safeParse(parsed);
  return {
    value: valid?.success ? valid.data : null,
    error: valid?.success ? null : 'no valid answer',
    tokens: response.value.completionTokens,
    ms: response.value.latencyMs,
  };
}

/** A list of answers against a list known in advance: the share that matches, in order. */
function scoreList<T>(label: string, asked: Asked, expected: readonly T[], matches: (got: unknown, want: T) => boolean): CaseResult {
  const list = asked.value as { answers?: unknown[]; verdicts?: unknown[] } | null;
  const got = list?.answers ?? list?.verdicts ?? null;
  if (!got) return { label, score: 0, detail: asked.error ?? 'no answer' };
  const right = expected.filter((want, i) => matches(got[i], want)).length;
  return { label, score: right / expected.length, detail: `${right} of ${expected.length} right` };
}

function scoreFields(
  label: string,
  outcome: { value: unknown; error: string | null },
  checks: readonly [string, (value: unknown) => boolean][],
): CaseResult {
  if (outcome.error !== null || typeof outcome.value !== 'object' || outcome.value === null) {
    return { label, score: 0, detail: outcome.error ?? 'no object returned' };
  }
  const record = outcome.value as Record<string, unknown>;
  const wrong = checks.filter(([field, check]) => !check(record[field])).map(([field]) => field);

  return {
    label,
    score: (checks.length - wrong.length) / checks.length,
    detail: wrong.length === 0 ? 'all fields correct' : `wrong: ${wrong.join(', ')}`,
  };
}

// --- classifying -------------------------------------------------------------

const classificationSchema = z.object({
  errorType: z.enum(['conceptual', 'calculation', 'careless', 'prerequisite_gap']),
});

export const CLASSIFICATIONS: readonly { attempt: string; expected: string }[] = [
  {
    attempt:
      'The student wrote the derivative of sin(x) as cos(x), then computed 3 x 7 = 24 in the next line and carried that through.',
    expected: 'calculation',
  },
  {
    attempt:
      'The student treated the derivative of a product as the product of the derivatives, applying it consistently throughout.',
    expected: 'conceptual',
  },
  {
    attempt:
      'The student could not simplify (x^2 - 1)/(x - 1) because they did not recognise the difference of two squares from algebra.',
    expected: 'prerequisite_gap',
  },
];

const lightBattery: Battery = {
  label: 'classifying mistakes with known labels',
  role: 'light',
  taskKind: 'classify_error',
  async run(provider, model) {
    const jsonSchema = z.toJSONSchema(classificationSchema, { io: 'output' });
    const cases: CaseResult[] = [];
    let completionTokens = 0;
    let elapsedMs = 0;

    for (const item of CLASSIFICATIONS) {
      const response = await provider.complete({
        model,
        messages: [
          { role: 'system', content: systemPromptFor('classify_error') },
          { role: 'user', content: `Classify the mistake in this attempt:\n\n${item.attempt}` },
          { role: 'user', content: schemaInstruction(jsonSchema) },
        ],
        jsonSchema,
        temperature: 0,
        maxTokens: THINKING_TOKENS,
        timeoutMs: THINKING_TIMEOUT_MS,
      });

      if (isErr(response)) {
        cases.push({ label: item.expected, score: 0, detail: response.error.message.slice(0, 200) });
        continue;
      }

      completionTokens += response.value.completionTokens;
      elapsedMs += response.value.latencyMs;

      const json = extractJson(response.value.text);
      const parsed = json === null ? null : classificationSchema.safeParse(safeJson(json));
      const answer = parsed?.success ? parsed.data.errorType : null;

      cases.push({
        label: item.expected,
        score: answer === item.expected ? 1 : 0,
        detail: answer === null ? 'no valid answer' : `answered ${answer}`,
      });
    }

    return summarise(cases, completionTokens, elapsedMs);
  },
};

// --- embedding ---------------------------------------------------------------

export const TRIPLETS: readonly { anchor: string; related: string; unrelated: string }[] = [
  {
    anchor: 'the derivative measures an instantaneous rate of change',
    related: 'differentiation gives the slope of a curve at a point',
    unrelated: 'the treaty was signed in the spring of 1815',
  },
  {
    anchor: 'a limit describes the value a function approaches',
    related: 'continuity requires the limit to equal the function value',
    unrelated: 'chop the onions finely and soften them in butter',
  },
  {
    anchor: "Newton's second law relates force to mass and acceleration",
    related: 'the net force on a body equals its mass times its acceleration',
    unrelated: 'the museum is closed on Mondays and public holidays',
  },
];

const embeddingBattery: Battery = {
  label: 'placing related text closer than unrelated text',
  role: 'embedding',
  taskKind: 'embed_chunk',
  async run(provider, model) {
    const inputs = TRIPLETS.flatMap((t) => [t.anchor, t.related, t.unrelated]);
    const response = await provider.embed({ model, inputs });

    if (isErr(response)) {
      return {
        quality: 0,
        tokensPerSec: null,
        cases: [{ label: 'embedding', score: 0, detail: response.error.message.slice(0, 200) }],
        error: response.error.message,
      };
    }

    const vectors = response.value.vectors;
    const cases = TRIPLETS.map((triplet, i) => {
      const anchor = vectors[i * 3];
      const related = vectors[i * 3 + 1];
      const unrelated = vectors[i * 3 + 2];
      if (!anchor || !related || !unrelated) {
        return { label: triplet.anchor.slice(0, 30), score: 0, detail: 'missing vector' };
      }

      const near = cosine(anchor, related);
      const far = cosine(anchor, unrelated);
      return {
        label: triplet.anchor.slice(0, 30),
        // Ordering, not the raw distance: what retrieval needs is the right neighbour first,
        // and absolute cosine values are not comparable between models anyway.
        score: near > far ? 1 : 0,
        detail: `related ${near.toFixed(3)} vs unrelated ${far.toFixed(3)}`,
      };
    });

    return {
      quality: mean(cases.map((c) => c.score)),
      tokensPerSec: null,
      cases,
      error: null,
    };
  },
};

function cosine(a: readonly number[], b: readonly number[]): number {
  let dot = 0;
  let na = 0;
  let nb = 0;
  const length = Math.min(a.length, b.length);
  for (let i = 0; i < length; i++) {
    dot += a[i]! * b[i]!;
    na += a[i]! * a[i]!;
    nb += b[i]! * b[i]!;
  }
  const denominator = Math.sqrt(na) * Math.sqrt(nb);
  return denominator === 0 ? 0 : dot / denominator;
}

const BATTERIES: Partial<Record<ModelRole, Battery>> = {
  vision_ocr: visionBattery,
  reasoning: reasoningBattery,
  light: lightBattery,
  embedding: embeddingBattery,
};

// --- helpers -----------------------------------------------------------------

function summarise(cases: CaseResult[], completionTokens: number, elapsedMs: number, weights?: readonly number[]): BatteryOutcome {
  const failed = cases.filter((c) => c.score === 0 && c.detail.length > 0);
  const weight = (i: number) => weights?.[i] ?? 1;
  const total = cases.reduce((sum, _c, i) => sum + weight(i), 0);
  return {
    quality: cases.length === 0 ? null : cases.reduce((sum, c, i) => sum + c.score * weight(i), 0) / total,
    tokensPerSec: elapsedMs > 0 ? completionTokens / (elapsedMs / 1000) : null,
    cases,
    error: failed.length === cases.length && cases.length > 0 ? (failed[0]?.detail ?? null) : null,
  };
}

const mean = (values: readonly number[]): number =>
  values.length === 0 ? 0 : values.reduce((a, b) => a + b, 0) / values.length;

function safeJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}
