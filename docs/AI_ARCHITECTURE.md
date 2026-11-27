# ATLAS — AI ARCHITECTURE

> AI models have no authoritative permanent memory. They read and write through the local
> application data layer. Any provider can be replaced; the new model immediately inherits the
> same student history. (§48)

---

## 1. The hardware it is designed for

Reference target: a typical student desktop or laptop —

| | |
|---|---|
| CPU | a recent 6-core |
| RAM | 16 GB |
| GPU | an **8 GB-class** graphics card (optional: without one, use a cloud or an API model) |
| OS | Windows 10 or 11 |

**On the reference machine the binding constraint is 8 GB of VRAM**, and it decides the entire local strategy.

Practical budget: ~7.2 GB usable after display and driver overhead. A model must fit *with*
its KV cache, and context is expensive.

This rules out the tempting choices. A 14B at Q4_K_M is ~9 GB of weights alone — it will load,
spill to system RAM, and drop to a small fraction of its speed. That is not "a bit slower"; it makes
interactive tutoring unusable. §2.1 is explicit: *choose the strongest model that can actually
run reliably*, not the theoretically strongest.

**Only one model fits in VRAM at a time.** The router therefore treats model residency as a
managed resource, batching same-model work and controlling Ollama's `keep_alive` rather than
thrashing weights on every call.

---

## 2. Model roster (defaults — the benchmark may revise them)

These are starting defaults written into `model_registry` seed data. `tools/hw-probe` measures
the machine and rewrites the ranking from evidence. **The system never hardcodes a model name
outside this registry.**

| Role | Default | Size (Q4_K_M) | Why |
|---|---|---|---|
| `reasoning` | `qwen3:8b` | ~5.2 GB | best reasoning-per-GB in the 8 GB class; strong maths; leaves ~2 GB for KV cache at 16k context |
| `vision_ocr` | `qwen2.5vl:7b` | ~6.0 GB | handwriting + LaTeX + diagram reading; the strongest maths-capable VLM that fits |
| `light` | `qwen3:1.7b` | ~1.4 GB | classification, tagging, routing, short rewrites — resident alongside nothing else |
| `embedding` | `nomic-embed-text` | ~0.3 GB | 768-dim, fast, good retrieval; can stay resident permanently |

Escalation tier (cloud, opt-in, only when local is genuinely insufficient):

| Role | Use |
|---|---|
| `deep_reasoning` | hardcore exam generation, multi-step proof grading, curriculum synthesis |
| `deep_vision` | handwriting the local VLM flagged as low-confidence |

> **Honesty note.** My training has a cutoff and the local-model landscape moves monthly. The
> table above is a *defensible default*, not a benchmark result. `pnpm hw:probe` runs the real
> measurement on this GPU — tokens/sec, first-token latency, VRAM high-water mark, and a small
> task-quality suite — and writes `benchmark_result` rows. Trust that output over this table.

---

## 3. The abstraction

Three interfaces, and nothing above them may know a provider name.

```ts
interface Provider {
  readonly id: string;
  readonly capabilities: Set<Capability>;   // text, structured, vision, embedding, long_context
  health(): Promise<HealthState>;
  complete(req: CompletionRequest): Promise<Result<CompletionResponse, AiError>>;
  embed(req: EmbedRequest): Promise<Result<EmbedResponse, AiError>>;
}

interface Router {
  // picks (provider, model) from task kind + constraints + health + budget + data policy
  route(task: TaskKind, hints: RouteHints): Promise<Route>;
}

interface Orchestrator {
  run<T>(task: AiTask<T>): Promise<Result<T, AiError>>;   // validated, cached, audited, retried
}
```

```
        services  (never names a model)
            |
            v
      Orchestrator ---- cache ---- budget governor ---- audit (ai_call, ai_decision)
            |
            v
         Router  <---- health, model_registry, benchmark_result, data policy
            |
   +--------+--------+--------------+---------------+
   v        v        v              v               v
 Ollama  OpenAI-  Anthropic     Gemini          Mock
 (local) compat                                (tests)
```

Providers are registered, not imported. Adding one is a new file plus a `provider_config` row —
this is §69 ("build for evolution") made cheap.

---

## 4. Task kinds

The router dispatches on *task*, not on model. Each declares its required capability, its
minimum quality bar, its data sensitivity, and whether it may leave the machine.

| Task | Capability | Default route | Cloud-eligible |
|---|---|---|---|
| `classify_error` | structured | local `reasoning` | yes (content only) |
| `extract_syllabus` | structured, long_context | local `reasoning` | yes |
| `ocr_handwriting` | vision | local `vision_ocr` | on low confidence |
| `grade_steps` | structured, vision | local `vision_ocr` → `reasoning` | on low confidence |
| `generate_question` | structured | local `reasoning` | for `extreme`/`exam+` levels |
| `explain_concept` | text | local `reasoning` | no |
| `tag_chunk` | structured | local `light` | no |
| `detect_conflict` | structured | **deterministic first**, AI only to explain | no |
| `embed_chunk` | embedding | local `embedding` | no |
| `discover_academic_info` | text + web | cloud (needs live web) | yes |

Note `detect_conflict`: comparing two extracted values for equality is arithmetic. Sending it to
a language model would be exactly the §56 anti-pattern — "never use an expensive frontier model
to answer trivial deterministic questions". The rule is enforced by task design: if a task can be
decided deterministically, it is not an AI task at all.

---

## 5. Structured output, and refusing to trust prose

Every structured task carries a zod schema. The pipeline is:

```
prompt + schema -> provider (JSON mode / grammar) -> parse -> zod validate
   |ok-> typed result
   |fail-> repair prompt (once) -> validate
        |fail-> fallback model -> validate
             |fail-> AiError.SchemaViolation -> job requeued or surfaced
```

No downstream code ever receives unvalidated model output. A task that cannot produce valid
structure fails loudly; it never degrades into "the model said something roughly like this".

### Uncertainty is a first-class field

Every AI result carries:

```ts
type Confidence = { value: number; basis: string };
type AiOutcome<T> =
  | { kind: 'ok'; data: T; confidence: Confidence }
  | { kind: 'uncertain'; partial: Partial<T>; reason: UncertaintyReason; needsStudentReview: true }
  | { kind: 'insufficient_evidence'; missing: string[] }
  | { kind: 'conflict'; candidates: T[]; sources: SourceId[] };
```

`UncertaintyReason` includes `low_ocr_confidence`, `ambiguous_handwriting`, `source_conflict`,
`out_of_scope`, `cannot_verify`. This is §60 typed into the system: "uncertain" is a value the
code must handle, not a phrase the model may or may not emit.

Confidence propagates into the kernel as an **evidence weight**. A grading result at 0.55
confidence moves mastery less than one at 0.95 — and if it falls below the review threshold it
moves mastery not at all until the student confirms.

---

## 6. Durability (§2.3)

AI work is a **queue**, not a function call. `ai_job` rows survive process restarts.

```
enqueue -> queued -> running -> succeeded
                        |          ^
                        +-> failed +-- retry (exp. backoff, jitter)
                        |
                        +-> after max_attempts -> dead (surfaced, never silent)
```

Fallback ladder per task: preferred local → alternate local → cloud (if permitted) → queue for
later → deterministic degradation.

Concretely: the student photographs a solution while Ollama is not running. The photo is stored,
hashed, and an `ocr_handwriting` job is queued. The attempt exists immediately with
`graded_by = 'pending'`. When a provider becomes available the job runs and the attempt is graded
retroactively. **Nothing is lost, and the student was never blocked.**

---

## 7. Cost & budget governance (§56)

The governor sits above the router:

- monthly and daily cloud spend ceilings (default: `$0` — cloud disabled until enabled)
- per-task cost estimate before dispatch; over-budget tasks downgrade to local or queue
- response cache keyed by `hash(task, prompt, model, schema_version)` — regenerating the same
  explanation twice costs nothing
- `ai_call` records tokens, latency and estimated cost for every call, local calls included
  (cost 0, but latency and volume still matter)

The default posture is **local-only**. Cloud is opt-in per provider *and* per data class.

---

## 8. Data egress policy (§57, §2.2)

Before any cloud dispatch the payload passes a redaction pass driven by
`provider_config.data_policy_json`:

| Class | Default | Note |
|---|---|---|
| coursework content | allowed | the actual academic material |
| question/answer text | allowed | |
| student name, email, institution | **blocked** | replaced with stable pseudonyms |
| schedule, location, travel | **blocked** | never leaves the machine |
| mastery/error history | **blocked** | summarised to an anonymous skill vector when needed |
| full student model | **never** | there is no code path that serialises it outbound |

A task that needs blocked data to work is simply not cloud-eligible. It runs locally or not at all.

---

## 9. Prompt discipline for a *teaching* system (§61)

The orchestrator ships system prompts that encode the pedagogical stance, because the single
biggest failure mode of an AI study tool is being too helpful:

> Optimise for making the student able to answer independently — never for answering quickly.
> Do not supply a full solution to a problem the student is currently attempting. Elicit the next
> step. After explaining, require teach-back. If teach-back fails, do not re-explain the same way
> — identify the specific missing prerequisite and target that.

`explain_concept` and `grade_steps` run under a *tutor* persona with solution-withholding rules;
`generate_question` and `extract_syllabus` run under a neutral *author* persona. The distinction
is enforced by task kind, so no prompt can accidentally leak an answer key into a live attempt.

---

## 10. Reading pages that have no text

OCR is the one task where the model's own account of itself is worth nothing, so the confidence
behind it is computed rather than requested (§20, §60).

    pixels -> shading correction -> downscale -> measure
           -> read twice, at different temperatures
           -> align the two readings, line by line
           -> judge the result against the pixels

**Why two readings.** A single pass yields text and no way to tell whether it came off the page or
out of the model. Two passes do: self-consistency under different sampling is a real uncertainty
estimator, and its output is per line, which is the granularity a student can act on. It costs
twice the inference; on a local GPU that cost is time.

**Why the pixels get a veto.** A model asked to read a blurred or blank page produces fluent,
plausible, entirely invented prose. Nothing in the text gives that away. The ink does: a page
cannot hold more characters than it has dark pixels for, and a page with no sharp edges holds no
glyphs. Both are counted, and a transcription that contradicts the count is thrown away.

**Why numbers are special.** Character similarity prices a changed digit as a rounding error.
40% versus 60% is one character in forty-three, and the difference between two opposite facts.
Numeric disagreement is therefore its own category, and on its own it disqualifies a page from
being used to build a course.

**Two thresholds, not one.** `usable` means the text is worth reading and keeping.
`trusted` means it is solid enough to derive facts from. A photographed page routinely clears the
first and not the second, and collapsing them is how a study system ends up confidently asserting
the wrong exam weighting. A student's confirmation overrules both.

**No binarisation, no sharpening.** Standard OCR preprocessing destroys faint strokes — a comma,
a minus sign, a superscript — whose loss changes what a formula means. Shading correction fixes
the lighting and keeps every grey level; nothing invents an edge.

**No native modules.** Page images come out of pdf.js's own decoder rather than a canvas render,
which also means OCR sees the exact pixels the camera captured instead of a resample onto some
arbitrary chosen resolution. Bare JPEGs and PNGs are re-wrapped byte-for-byte inside a one-page
PDF and read back through the same path.

## 11. Model discovery

The router resolves a task against the model registry, and something has to fill it. At startup
every registered provider is asked what it has; the answers are written to `model_registry` and
loaded into the in-memory registry, then ranked:

    measured benchmark on this GPU  >  what the provider reports  >  a name-based guess

Discovery is a startup action, not something the router does lazily — a routing decision must
never block on a model server that is loading weights or gone. It is also remembered: a provider
that is down right now does not make the application forget what is installed. When a role has
nothing behind it, that fact is reported by name (`GET /api/ai`) so the interface can say "no
vision model installed" rather than offering a button that fails a minute later.

## 12. Measuring the models that are installed

`pnpm hw:probe --benchmark` runs a battery per role and writes `benchmark_result`. One rule
governs the whole thing: **no model grades another model.** Every score is a comparison against
an answer that existed before any model was asked.

| Role | What is measured | Where the answer comes from |
|---|---|---|
| `vision_ocr` | transcription accuracy on three pages, clean to hand-held | the text this process drew onto the page, pixel by pixel |
| `reasoning` | field-by-field extraction, and whether absent facts come back `null` | values written verbatim in the passage, and a second copy with them removed |
| `light` | classification accuracy | labels chosen by hand |
| `embedding` | whether a related pair lands nearer than an unrelated one | ordering, which arithmetic can check |

An LLM-as-judge would have been less code and would have measured nothing: a wrong answer graded
by a model sharing its blind spots scores well.

Two details that carry more weight than they look:

**The invention case.** The extraction battery asks the same question twice, once of a document
that answers it and once of a document that does not. A model that always replies "40%" scores
full marks on the first and zero on the second. Without the second case it would have gone into
the roster as the best extractor on the machine.

**Digits are weighted separately.** A page scored on character similarity alone rates a reading
that turns a 15 % weighting into 75 % at 99 %. A live run did exactly that, and would have
promoted a model that loses numbers as the best reader. The page score is now character accuracy
multiplied by the fraction of its numbers that survived — the same rule the OCR pipeline applies
per line.

The pages are drawn from a 5×7 bitmap font rather than photographed, so the ground truth is
exact and identical on every machine. That makes this a **screening** test, not a simulation: a
model that cannot read a crisp rendering certainly cannot read a photograph of a textbook, while
one that reads it perfectly has not thereby proven it can read handwriting. `degrade` closes
part of the gap by reproducing uneven light, softness and sensor noise, and the honest claim
stops there.

Two columns are deliberately left null. Time to first token needs a streaming response the
provider interface does not expose, and deriving it from total latency would be a different
number wearing this one's name. `fits_in_vram` is null because Ollama spills to system RAM
rather than refusing to load, so "used < total" is true even for a model that does not fit —
throughput is the honest signal, and it is recorded.

## 13. Local runtime setup

Ollama is never installed silently — it plus the model roster is a ~13 GB download that should
be the student's decision, not a side effect. Everything is built and
tested against the provider interface with a mock, so the system is fully functional without it.

```bash
pnpm ai:setup
```

installs Ollama via winget, pulls the roster, runs `hw-probe`, benchmarks each model on this GPU,
and writes `model_registry` + `benchmark_result`. Until then ATLAS runs deterministic-only and
queues AI work — which is exactly the §55 offline behaviour, exercised as the default path rather
than as an untested edge case.
