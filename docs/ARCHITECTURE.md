# ATLAS — Personal Academic Intelligence System
## ARCHITECTURE

> **Mission:** systematically make the student measurably better prepared than they would have
> been without the system. Not "help the student study."

Codename **ATLAS**. Package scope `@atlas/*`. Single student, local-first, multi-course.

---

## 1. The one rule everything else derives from

```
        THE LOCAL STUDENT MODEL IS THE ONLY SOURCE OF TRUTH.
        AI PROVIDERS ARE INTERCHANGEABLE, STATELESS WORKERS.
```

Every fact about the student lives in one local SQLite database plus a local blob store.
No AI provider holds authoritative state. Swapping every model in the system must leave the
student's identity, history and academic model byte-for-byte intact.

Consequences enforced structurally, not by convention:

| Consequence | Enforcement |
|---|---|
| AI cannot invent scores | `@atlas/kernel` is pure and deterministic; AI output enters it only as typed *evidence* |
| AI cannot silently mutate state | all writes go through repositories that append to `event_log` in the same transaction |
| AI cannot destroy history | no hard deletes on student data; soft-delete + `entity_version` |
| Provider outage cannot lose work | AI work is a durable `ai_job` queue with retry and fallback |
| Student can leave | full export reconstructs the model on another install |

---

## 2. Layering

Dependencies point **downward only**. A layer may never import from a layer above it, and no
package may import a sibling on its own row.

This is checked by a lint rule in `eslint.config.js` rather than trusted to discipline —
belatedly. The claim stood in this document for months while `pnpm lint` failed for want of any
config at all. Writing the rule immediately found that the diagram itself was wrong: it drew
`@atlas/ingestion` beside `store` and `ai`, and ingestion has always imported both. Reading a
photographed page needs a vision model and somewhere to put the result, so ingestion is a
capability built on two others rather than a third one alongside them. The diagram below is the
corrected one.

TypeScript project references catch a package importing one it does not depend on, which is a
weaker claim than this: a package can legitimately depend on something two rows down and still
be reaching sideways.

```
+------------------------------------------------------------------+
|  apps/desktop (React)        apps/mobile (PWA -> Capacitor)      |  presentation
|  HTTP consumers. They import no @atlas package at all.           |
+------------------------------------------------------------------+
|  @atlas/server  - local HTTP API, scheduler, notification fanout |  process host
|  @atlas/sync    - encrypted event-log replication                |
+------------------------------------------------------------------+
|  @atlas/services - use-cases; the ONLY place that combines       |  orchestration
|  kernel + store + ai + ingestion                                 |
+------------------------------------------------------------------+
|  @atlas/ingestion - OCR / parse / chunk / extract                |  document capability
|  built on a model and a database, so it sits above both          |
+---------------------------------+--------------------------------+
| @atlas/ai                       | @atlas/store                   |  capability
| orchestrator + router           | source of truth, SQLite+blobs  |
+---------------------------------+--------------------------------+
|  @atlas/kernel - PURE deterministic engines. No IO. No AI.       |  decision core
|  academic-state . mastery . tier . sra . error . repair          |
|  planner . readiness . graph . exam-blueprint . method-selection |
|  difficulty . achievements . travel . focus . xp                 |
+------------------------------------------------------------------+
|  @atlas/contracts - types, zod schemas, branded IDs, Result      |  vocabulary
+------------------------------------------------------------------+
```

The kernel's purity is linted too, not merely documented: inside `packages/kernel` a `node:*`
import, a bare `new Date()`, `Date.now()`, `Math.random()`, `fetch` and `process` are all
errors. One clock read slipped into an engine turns "a student with an exam tomorrow" from a
fixture into a test that only passes on the right day, and until now nothing would have caught
it.

### Why the kernel is pure

Spec §20/§23/§24 demand that mastery, tier and scheduling never be "an arbitrary AI number".
Purity makes that testable: every engine is `(state, evidence, now) => newState + explanation`.
Same inputs, same outputs, forever. That is also what makes §50 (AI audit log) honest — we can
show the student the *actual* arithmetic that moved their mastery, not a model's post-hoc story.

AI contributes exactly three things to the kernel:

1. **Evidence extraction** — "this handwritten step applied the chain rule incorrectly"
2. **Classification** — "error type = prerequisite gap, target = function composition"
3. **Interpretation for the human** — natural-language explanation of a decision already made

AI never contributes a number the kernel then trusts blindly. Confidence-weighted, yes;
authoritative, no.

---

## 3. Runtime topology

ATLAS runs as a **local service plus local clients** — not a cloud app with a local cache.

```
  +--------------------------------------------------------+
  |  atlas-core  (Node process, localhost only)            |
  |                                                        |
  |   Fastify API --+-- services -- kernel (pure)          |
  |                 +-- store   --> %USERPROFILE%\ATLAS-data\             |
  |                 |                 atlas.db  (SQLite)   |
  |                 |                 blobs/    (originals)|
  |                 |                 backups/             |
  |                 +-- job runner (ai_job, cron, SRA due) |
  |                 +-- ai orchestrator --+-- Ollama :11434 (local)
  |                                       +-- cloud fallback (opt-in)
  +--------------------------------------------------------+
             ^                          ^
             | HTTP + SSE               | HTTP + SSE (LAN, paired)
  +----------+-----------+   +----------+---------------+
  | desktop client       |   | mobile client (PWA)      |
  | study . KG . exams   |   | capture . notify . travel|
  +----------------------+   +--------------------------+
```

**Why a service rather than an Electron monolith:** a typical student machine has 16 GB RAM and an
8 GB GPU that must also host a local LLM. A separate headless core lets the UI be a browser tab (cheap)
while the model gets the memory. It also makes the mobile client a first-class LAN citizen
instead of a bolted-on afterthought, and makes the whole system scriptable and testable without
a UI. Electron/Tauri packaging becomes a thin shell over the same core (Stage 9), not a rewrite.

Binding is `127.0.0.1` by default; LAN exposure for the phone is explicit opt-in with a paired
device token (§7).

---

## 4. Module responsibilities

### `@atlas/contracts`
Zod schemas and inferred TS types for every persisted entity and every AI task envelope.
Branded ID types (`CourseId`, `NodeId`, …) so a `QuestionId` can never be passed where a
`TopicId` belongs. One `Result<T, E>` type; no exceptions across module boundaries.

### `@atlas/store`
Owns schema, migrations, repositories, blob store, event log, versioning, soft delete,
backup/restore, export/import. **The only module that may touch SQL.** Exposes repositories,
never rows. Every mutation emits an `event_log` row inside the same transaction — audit is not
optional and cannot be forgotten.

### `@atlas/kernel`
Pure engines, one directory each, each with unit and property tests:
`academic-state` · `mastery` · `tier` · `sra` · `error-analysis` · `repair` · `planner` ·
`priority` · `readiness` · `difficulty` · `xp` · `achievements` · `travel-math` · `calendar-math`.

### `@atlas/ai`
Provider interface, capability router, cost/budget governor, response cache, durable job queue,
schema-validated structured output, uncertainty propagation. Detail in `AI_ARCHITECTURE.md`.

### `@atlas/ingestion`
`source → parse → OCR/vision → structure → semantics → provenance → knowledge → graph → store`.
Originals are always preserved; every extracted fact keeps a pointer back to its page and region.

### `@atlas/graph`
Knowledge graph construction, prerequisite closure, gap detection, cross-course linking, layout
for visualisation, and "what must I fix first" traversal.

### `@atlas/services`
Use-cases: `createCourse`, `importSyllabus`, `gradeHandwrittenAnswer`, `buildDailyMission`,
`runExamSimulation`, `approveSource`, `recomputeAcademicState`, … Transaction boundaries live here.

### `@atlas/server`
HTTP + SSE, the scheduler (SRA due sweeps, daily mission generation, discovery crawls, travel
recomputation), notification fan-out, focus-mode control.

---

## 5. Data flow — the two loops

**Ingest loop** (knowledge in):

```
file/URL -> provenance record -> parse -> OCR/vision -> chunks -> concept extraction
         -> conflict detection against existing facts -> [approval gate if discovered]
         -> knowledge graph nodes/edges -> SRA seeding -> store
```

**Learning loop** (the one that actually raises grades):

```
academic state  --+
mastery + tiers --+--> planner --> daily mission --> student works
SRA due queue   --+                                       |
exam proximity  --+                                       v
       ^                                     answer / photo / exam
       |                                              |
       |                                              v
       |                              AI: extract steps, find FIRST error,
       |                                  classify root cause   (evidence)
       |                                              |
       |                                              v
       +----- kernel: mastery delta, tier delta, SRA reschedule, repair plan,
              XP, achievements --> event_log (auditable) --> store
```

The feedback edge is the product. Everything else is plumbing around it.

---

## 6. Failure philosophy

| Failure | Behaviour |
|---|---|
| Local model missing | route to cloud if enabled, else queue job and degrade to deterministic-only features |
| All AI unavailable | system stays fully usable: calendar, SRA, existing questions, exams, analytics |
| Network down | offline mode; discovery and recommendation suspend, everything else works |
| OCR low confidence | do **not** guess — mark `needs_review` and ask the student to confirm the transcription |
| Sources conflict | surface both with provenance; never silently pick one |
| Malformed model JSON | schema validation fails → repair prompt → fallback model → queue → give up loudly |
| Corrupt DB | WAL + nightly backup + integrity check on boot; restore is a first-class command |

Rule: **a failure may degrade capability, never corrupt or lose the student model.**

---

## 7. Security and privacy

- Secrets never in source. `.env` plus OS credential store; `.env` gitignored from commit #1.
- Local-only bind by default. LAN pairing uses a device token shown on the desktop, stored hashed.
- Cloud calls send the *minimum* payload for the task — never the student model, never a full
  document when a chunk suffices. Every outbound payload passes a redaction pass that strips
  personal identifiers unless the task genuinely requires them.
- A per-provider allowlist controls which data classes may leave the machine. Default: coursework
  content yes; personal identity, schedule and location no.
- All AI calls recorded in `ai_call` with token counts and estimated cost.

---

## 8. Testing posture

"Screens render" is not done (§58). Every deterministic engine ships with unit and property tests.
Eleven **synthetic students** (strong, weak, inconsistent, far-behind, single prerequisite gap,
exam-tomorrow, multi-exam, no-exam-dates, conflicting-sources, local-AI-only, no-AI) run as
scenario fixtures against the full service layer with a mock provider — so behaviour is asserted
end to end without spending a token.

---

## 9. Technology choices and their justification

| Choice | Why | Alternative rejected because |
|---|---|---|
| TypeScript everywhere | one language across kernel, server and both clients; strong types match a dense domain | Python: better ML libs, but splits the codebase, and model execution is delegated to a runtime anyway |
| SQLite via `node:sqlite` | single-file truth, transactional, trivially backed up, **zero native build toolchain** on machines without a C++ build toolchain | `better-sqlite3` needs a native compile; Postgres is a server the student must operate |
| pnpm workspaces | strict dependency isolation enforces the layering | npm workspaces hoist, letting layer violations compile |
| Fastify | fast, schema-first, small | Express: no first-class schema validation |
| React + Vite | mature ecosystem for a dense dashboard, instant HMR | — |
| PWA-first mobile | ships now, one codebase; Capacitor wrapper adds true alarms and background later | React Native: a second codebase before the core exists |
| Ollama | best local-model UX on Windows + CUDA, OpenAI-compatible surface | llama.cpp direct: more control, far more setup |
| Vitest | fast, native ESM and TS | Jest: slower, more configuration |

See `docs/ASSUMPTIONS.md` for decisions made without asking, per spec §67.
