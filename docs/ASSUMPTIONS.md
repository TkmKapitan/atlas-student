# ATLAS — ASSUMPTIONS & DEFAULT DECISIONS

Per spec §67, unspecified details were decided rather than escalated. Each entry says what was
chosen, why, and how to change it. Everything here is intended to be overridden freely.

---

## Platform & stack

| # | Decision | Reasoning | To change |
|---|---|---|---|
| 1 | TypeScript / Node 24 monorepo | one language across kernel, server and both clients; `node:sqlite` removes the native build toolchain problem on machines without a C++ build toolchain | large; decide now if at all |
| 2 | SQLite single file as source of truth | transactional, trivially backed up, portable, zero admin | `@atlas/store` is the only module touching SQL — swappable in isolation |
| 3 | Local HTTP service + browser clients, **not** Electron initially | a typical 16 GB RAM / 8 GB GPU machine must host a local LLM; a headless core keeps the UI cheap and makes the phone a first-class client | Stage 9 adds a Tauri/Electron shell over the same core |
| 4 | Mobile = PWA first, Capacitor-ready | ships now, one codebase. **Honest limitation:** a PWA cannot fire true OS alarms or reliable background geolocation — those need the Capacitor wrapper in Stage 9 | Stage 9 |
| 5 | Vitest, ESLint, Prettier | fast, standard, low ceremony | — |

---

## Data & privacy

| # | Decision | Reasoning |
|---|---|---|
| 6 | Data lives in **`%USERPROFILE%\ATLAS-data\`** — not `%APPDATA%`, not OneDrive | Cleaning tools and "free up space" habits wipe `%APPDATA%` wholesale, so it would lose everything. Desktop and Documents are often OneDrive-redirected, and OneDrive sync on top of SQLite WAL is a documented corruption path. `%USERPROFILE%\ATLAS-data` is visible, unsynced, needs no elevation, and no cleaning tool targets it. Override with `ATLAS_DATA_DIR` |
| 6b | A **missing-data guard** refuses to start with an empty database | If the folder is ever wiped, a naive app creates a fresh database and reports "0 courses" as though that were the truth. A registry under `~/.atlas/` (a *different* root, so one wipe cannot destroy both) records the last known event count; a mismatch halts startup with the backup list and a recovery command. `ATLAS_ALLOW_EMPTY=1` is the deliberate opt-out |
| 6c | UI in **English and Turkish** | DEÜ teaches in both; the interface follows the student's choice |
| 6d | Backups via `VACUUM INTO`, verified by reopening before being reported as successful | A filesystem copy of a WAL-mode database can silently omit committed pages. An unverified backup is a guess, and a guess is worse than nothing because it stops you looking for a real one |
| 6e | Automatic backup once per day on launch; generational retention (7 daily / 4 weekly / 6 monthly); manual backups never pruned | The only backup policy that survives contact with a real person is one they never have to remember. Someone who notices a problem three weeks late is exactly who backups are for |
| 6f | Portable exports default **outside** the data directory — OneDrive when present | An export inside the folder it protects dies with it. OneDrive's sync risk applies to a live WAL database, not to a write-once archive — there, syncing is the feature, since it becomes an off-machine copy for free |
| 6g | Export excludes `derived` tables | They are recomputable by definition; shipping them risks a stale tier assignment silently contradicting the mastery it came from |
| 6h | Exports are **encrypted by default** (AES-256-GCM, scrypt-derived key); plaintext requires an explicit `--plaintext` | The default export target is OneDrive, so an unencrypted bundle would sync a complete academic history to a third party. GCM also detects tampering, which a plain checksum would not |
| 6i | Backups are **not** encrypted | They sit beside the database they copy; encrypting them would add a passphrase that, if forgotten, destroys the recovery path the backup exists to provide. The threat model differs: backups guard against corruption, exports against the file leaving the machine |
| 6j | GitHub as a backup target: viable, but **encrypted bundles only, weekly** | Private is not the same as confidential, and git stores every binary revision in full — daily pushes would bloat the repository for no recovery benefit. Not implemented yet; the encrypted bundle is the prerequisite and it now exists |
| 7 | Cloud AI **disabled by default**, budget ceiling `$0` | privacy default should be the safe one; the student opts in per provider and per data class |
| 8 | Personal identity, schedule and location never leave the machine | §57; a study tool has no reason to upload where the student lives |
| 9 | Soft delete on all student-owned data | §49; history is the product |
| 10 | UUIDv7 keys, UTC ISO-8601 timestamps | merge-safe, time-sortable, timezone bugs are the most common class of academic-calendar defect |

---

## Learning-engine constants

All live in one `kernel/constants.ts` and are tunable without touching logic.

| # | Constant | Default | Reasoning |
|---|---|---|---|
| 11 | Evidence recency half-life | 45 days | roughly a third of a semester; recent work should dominate without erasing history |
| 12 | Reliability constant *k* | 3 | makes one perfect attempt cap composite at 0.25 (§20) |
| 13 | Minimum grading confidence | 0.45 | below this, evidence is stored and flagged but does not move mastery |
| 14 | Default SRA target retention | 0.90 | FSRS convention; raised to 0.94/0.97 under exam pressure |
| 15 | Tier hysteresis | 0.03 | prevents tier flapping on single attempts |
| 16 | D-tier gate | composite ≥ 0.85 **and** N ≥ 8 | "unknown" must not be reported as "mastered" |
| 17 | Repair trigger | 2 errors in 14 days, or 1 severe conceptual error with mastery < 0.5 | one careless slip is not a foundations crisis |
| 18 | Max repair depth | 3 prerequisite levels, then escalate | deeper is a conversation, not an automated 40-hour detour |
| 19 | Daily capacity default | 180 min | sizing only — the mission is outcome-based, never time-based (§25) |
| 20 | Overdue carry cap | 40 % of daily capacity | §26 requires nothing be lost *and* no infinite stacking |
| 21 | Carry escalation | split at 3 carries, ask the student at 5 | avoidance is information, not a scheduling failure |
| 22 | Course allocation floor / ceiling | ≥ 1 touch per 3 days / ≤ 60 % of a day | §28 anti-starvation and anti-domination |
| 23 | Difficulty advance gate | dimension ≥ 0.75 with N ≥ 4 | hardcore default targets one stage above comfort (§62) |
| 24 | Method-effectiveness minimum | 5 trials per context | below this the system says "not enough evidence" rather than faking personalisation |

---

## Academic defaults

| # | Decision | Reasoning |
|---|---|---|
| 25 | Academic week counts from `term.week1_starts_on`, minus full holiday weeks | §10; a mid-semester break must not falsely mark the student behind |
| 26 | Exam dates are nullable from the start | §34 forbids requiring them at course creation |
| 27 | Default prep 45 min, buffer 10 min | §13's worked example; per-student configurable |
| 28 | Travel data freshness is a required field | §13 forbids pretending live data exists when the provider gave none |
| 28a | Travel slack scales with freshness: 5 / 12 / 25 / 40 % of the journey for live / scheduled / estimated / unknown, with a floor of 2 / 4 / 6 / 10 min and a 30 min cap | §13 is usually read as a labelling rule. The behaviour is what makes it real — a live figure and a straight-line guess must not produce the same alarm. Proportional alone gives a five-minute walk a one-minute margin; a floor alone gives a two-hour train the same margin as the walk. Capped because past half an hour the fix is a real timetable, not an earlier alarm |
| 28b | The margin is reported **beside** the travel time, never folded into it | "22 minutes, plus 6 because this is a guess" is a statement a student can check. An invented 28 is not |
| 28c | Fallback estimator: haversine × 1.3 detour, deliberately pessimistic speeds (walk 4.5, transit 18, drive 28 km/h) plus a fixed per-mode overhead, always labelled `estimated` | With no routing provider — the normal state of a local-first system — this is what runs. The error costs are asymmetric: arriving early wastes minutes, arriving late costs the lecture. No model is asked, because "how far apart are these coordinates" has an answer (§56) |
| 28d | Study window 08:00–23:00; gaps under 25 min are not study time; an on-campus gap is charged 5 min of settling | Eleven minutes between lectures is a walk to the next room. Counting it inflates the day by exactly the minutes the student cannot use |
| 28e | Time away costs capacity: the first 4 h free, then 12 min of study capacity per further hour, capped at 40 % | Clock time alone almost never binds — a fifteen-hour window minus even a long day on campus leaves more hours than anyone studies — so a purely time-based model would call an eleven-hour day with two commutes identical to a Sunday at home. Not a claim about neuroscience: the same person at 20:00 is not the same after eleven hours out. Capped so a punishing timetable shortens the plan and never empties it |
| 28f | A hop between two campus places is walked when it is under 1.5 km, otherwise the student's usual mode | A student who buses in from home does not board a bus to cross to the science block, and a transit estimate would charge that hop a waiting overhead it never pays. But a satellite campus five kilometres off is not a walk either |
| 28g | An unmeasurable journey is counted and named, never costed at zero | A day that looks free and an alarm that is quietly wrong are worse than an admission of ignorance (§60) |
| 28h | Commute legs where hands and eyes are free are offered for review but never added to capacity | A bus is a poor desk. The minutes are real and the quality is not |
| 29 | Discovered academic facts are never authoritative until approved | §16 |
| 30 | Official university domains outrank all other sources for academic facts | §17 |

---

## AI defaults

| # | Decision | Reasoning |
|---|---|---|
| 31 | Local-first: `qwen3:8b` reasoning, `qwen2.5vl:7b` vision, `qwen3:1.7b` light, `nomic-embed-text` | fits 8 GB VRAM *with* KV cache; a 14B would spill to RAM and drop ~10× in speed |
| 32 | Model choices are **seed data in `model_registry`**, never hardcoded | `hw-probe` benchmarks and re-ranks from measurement; my training cutoff must not be the system's ceiling |
| 33 | Ollama not auto-installed | ~13 GB of downloads is the student's decision; `pnpm ai:setup` does it on request |
| 34 | Deterministic tasks are never AI tasks | §56; comparing two numbers does not need a language model |
| 35 | Structured output is schema-validated with a repair retry, then fallback, then fail loudly | unvalidated model prose must never reach the kernel |
| 36 | Tutor persona withholds solutions during live attempts | §61; the biggest failure mode of an AI study tool is being too helpful |

---

## Gamification defaults

| # | Decision | Reasoning |
|---|---|---|
| 37 | XP scales with mastery gain and difficulty, with per-node daily diminishing returns | §39; grinding easy items must be near-worthless |
| 38 | Permanent achievements never lost; maintainable ones keep `best` alongside `current` | §37/§38 |
| 39 | No lootboxes, no streak-shaming, no daily-login bait | §44 explicitly forbids the addictive pattern set |
| 40 | Achievement toasts are queued and shown *after* a study block, not during | §45 flow protection |
| 41 | A focus session has no duration, and no endpoint accepts one | §35 measures outcome completion, not elapsed time. An API that offered a countdown would have one built on top of it within a week, and the clock would become the goal |
| 42 | Every break in focus is a row with the reason given, not an increment | Nine breaks that all say "phone" and nine that all say "stuck" are different findings with opposite responses, and a counter cannot tell them apart |
| 43 | A break rate is only diagnosed above 3 breaks and 15 minutes | One break in a forty-second session is sixty an hour. Reading that as "the material is too hard" is a confident claim from one data point (§60) |
| 44 | Distraction blocking is advisory and says so | A local web application cannot prevent anyone opening another tab. Claiming to would be the first lie the system told |
| 45 | Held interruptions are replayed in the debrief, never dropped | §45 protects flow; suppressing a notification and losing it are different promises |
| 46 | Planner estimates are calibrated against measured task time: median ratio, n/(n+6) gate, bounded to [0.6, 2.0], and 8 measurements before it applies | Every plan has been sized by estimates nothing ever checked. Median because one abandoned task is a 40× outlier; bounded because outside that range the conclusion is not "slow" but "something else happened"; gated because a personalisation touching every task in every plan should not turn on three data points |
| 47 | Only work a focus session actually timed becomes a calibration sample, and only under 8 hours | Guessing at untimed work would put noise into the one number that decides how big every future day is |

---

## Known limitations, stated plainly

1. **PWA alarms are not OS alarms.** Until the Capacitor wrapper lands, mobile "alarms" are
   notifications and can be suppressed by the OS. The UI will not claim otherwise.
2. **Live transit data requires a provider.** Without one, travel estimates are marked
   `estimated` or `unknown`, never `live`.
3. **Local model quality is bounded by the graphics card (8 GB on the reference machine).** For the hardest exam generation and
   ambiguous handwriting, cloud escalation genuinely helps — it stays opt-in, and the system
   states when it would have helped rather than silently degrading.
4. **The model roster reflects a knowledge cutoff.** `hw-probe` measures reality; its output
   supersedes the defaults in `AI_ARCHITECTURE.md`.
