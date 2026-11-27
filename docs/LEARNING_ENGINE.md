# ATLAS — LEARNING ENGINE

Every engine here is a **pure function** in `@atlas/kernel`. No IO, no AI, no clock access
(time is always an argument). AI supplies *evidence*; these functions supply *decisions*.
That separation is what makes §20 ("mastery must not be a single arbitrary AI number"),
§23 ("never make Tier solely an LLM opinion") and §50 (auditable decisions) enforceable.

---

## 1. Evidence

Everything the learning system knows arrives as one type:

```ts
type Evidence = {
  nodeId: NodeId;
  dimension: Dimension;          // recall | understanding | application |
                                 // problem_solving | transfer | retention
  score: number;                 // 0..1 outcome
  level: QuestionLevel;          // foundational .. extreme
  mode: AttemptMode;             // practice | sra | exam | repair | diagnostic
  confidence: number;            // 0..1 — grader confidence (AI or deterministic)
  observedAt: IsoInstant;
  durationMs: number;
  expectedMs: number;
  selfConfidence?: number;       // student's stated confidence, for calibration
};
```

### Evidence weight

```
w = confidence · levelWeight(level) · modeWeight(mode) · recency(age)

levelWeight  foundational 0.6 · basic 0.8 · intermediate 1.0 · difficult 1.25
             very_difficult 1.45 · exam 1.5 · extreme 1.6 · transfer 1.5
modeWeight   diagnostic 1.0 · practice 1.0 · sra 0.9 · repair 0.85 · exam 1.4
recency(age) 0.5 ^ (ageDays / 45)          half-life 45 days
```

Exam evidence counts most because it is collected under the conditions we are optimising for.
Repair-mode evidence counts least because the student has just been taught the answer.

**Evidence below `confidence < 0.45` does not update mastery at all.** It is stored, flagged
`needs_review`, and shown to the student. Guessing from a blurry photo must not move the model.

---

## 2. Mastery engine (§20)

Seven dimensions, each maintained as a confidence-weighted running estimate with its own
effective evidence count.

```
per dimension d, on new evidence e:
    n'  = n·recencyDecaySinceLastUpdate + w
    m'  = (m·n·recencyDecay + score·w) / n'

composite:
    base   = 0.15·recall + 0.18·understanding + 0.20·application
           + 0.20·problem_solving + 0.15·transfer + 0.12·retention
    consistencyFactor = 0.85 + 0.15·consistency
    reliability       = N / (N + 3)          where N = total effective evidence
    composite         = base · consistencyFactor · reliability
```

### Why `reliability` exists

It is the arithmetic answer to *"one correct answer must never be enough to declare mastery"*.

| Effective evidence N | reliability | max attainable composite |
|---|---|---|
| 1 | 0.25 | 0.25 |
| 3 | 0.50 | 0.50 |
| 8 | 0.73 | 0.73 |
| 20 | 0.87 | 0.87 |
| 50 | 0.94 | 0.94 |

A perfect student needs sustained, varied, difficult evidence to reach high mastery. No prompt
can shortcut it, and no model can assert around it.

### Consistency

Standard deviation of the last 10 outcome scores, inverted:
`consistency = clamp(1 - 2·stdev, 0, 1)`. A student who scores 1,0,1,0,1 is *not* at 0.6 mastery
— they are unreliable, and the factor says so.

### Retention decays with time

Retention is not stored as a static number; it is projected from the SRA state whenever read:

```
retention(t) = (1 + (19/81)·(t − lastReview)/stability) ^ −0.5
```

So mastery **falls on its own** if a topic is not revisited. That is what makes the "Comeback"
achievement (§46) and retention risk (§23) mean something.

### Suspiciously perfect performance (§59)

If ≥ 8 consecutive attempts are perfect *and* median duration < 35 % of expected, the engine sets
`integrity_flag = 'anomalous'`, caps the reliability contribution of that run, and schedules an
unannounced verification item at a higher level. It does not accuse; it *tests*.

---

## 3. Tier engine (§23)

```
tierScore = 0.26·masteryDeficit
          + 0.20·examPressure
          + 0.14·retentionRisk
          + 0.12·errorRate
          + 0.12·prerequisiteCentrality
          + 0.08·difficulty
          + 0.08·negativeTrend

masteryDeficit         1 − composite
examPressure           examRelevance · proximity(daysToExam)
                       proximity = 1 (≤3d) · 0.85 (≤7d) · 0.65 (≤14d)
                                 · 0.45 (≤30d) · 0.25 (≤60d) · 0.1 (>60d or unknown)
retentionRisk          1 − retrievability(now + 3 days)
errorRate              recent errors / recent attempts, EWMA over 20
prerequisiteCentrality normalised count of downstream dependents in the KG
difficulty             node difficulty 0..1
negativeTrend          clamp(mastery 14 days ago − mastery now, 0, 1)
```

| Tier | Band | Meaning |
|---|---|---|
| **S** | ≥ 0.78 | Critical — foundations broken or exam imminent |
| **A** | ≥ 0.60 | High priority |
| **B** | ≥ 0.42 | Important |
| **C** | ≥ 0.25 | Maintenance |
| **D** | < 0.25 | Mastered — **and** requires `composite ≥ 0.85` and `N ≥ 8` |

Two guards:

- **Hysteresis 0.03.** A tier changes only when the score crosses the boundary by more than the
  margin, so a node does not flap between A and B on every attempt.
- **D is gated on evidence, not just on a low score.** A node with no exam pressure and no data
  would otherwise score low and be declared "Mastered". Unknown is not mastered.

Every recomputation writes `tier_history` with the full factor vector, so "why is this S-tier?"
is answered with the actual arithmetic.

---

## 4. Spaced repetition (§24)

FSRS-style, three state variables per item: **stability** `S` (days until retrievability falls to
90 %), **difficulty** `D` (1–10), **retrievability** `R`.

```
R(t)      = (1 + F·t/S) ^ C            F = 19/81, C = −0.5
interval  = (S/F)·(Rtarget ^ (1/C) − 1)

on success (grade g ∈ hard|good|easy):
  S' = S·(1 + e^w8·(11−D)·S^−w9·(e^(w10·(1−R))−1)·penalty(g))
on lapse (again):
  S' = w11·D^−w12·((S+1)^w13 − 1)·e^(w14·(1−R))

D' = D − w6·(g − 3);   D'' = w7·D0 + (1−w7)·D'        (mean reversion)
```

Two ATLAS-specific departures from stock FSRS:

1. **Target retention is dynamic, not fixed at 0.90.**
   ```
   Rtarget = 0.90  default
           = 0.94  node is S/A tier
           = 0.97  exam within 7 days and node is exam-relevant
           = 0.85  node is D tier (pure maintenance — stop wasting the student's time)
   ```
   Cramming and long-term retention need different curves; one constant cannot serve both.

2. **Intervals are clamped by the exam date.** An item scheduled to reappear *after* the exam
   it matters for is rescheduled to land before it. A scheduler that is optimal in the abstract
   and useless for Thursday's midterm has failed the mission.

Items are seeded for flashcards, concepts, formulas, problem types **and whole topics** — a topic
item schedules a mixed retrieval set rather than a single card.

---

## 5. Error engine (§21)

Grading yields a step chain. The engine finds the **first invalid step** — not the wrong final
answer — and classifies it:

| Category | Signal |
|---|---|
| `conceptual` | valid arithmetic, wrong principle applied |
| `recall_failure` | required formula/definition absent or wrong |
| `calculation` | correct method, arithmetic slip |
| `careless` | correct method and correct value, transcription/sign error, fast duration |
| `misread_question` | solved a different, internally consistent problem |
| `prerequisite_gap` | first invalid step lives on a node that is a prerequisite of the target |
| `strategy` | valid steps that cannot reach the goal |
| `transfer_failure` | mastered in familiar framing, fails in novel framing |
| `time_pressure` | correct in practice, incorrect only under exam timing |
| `partial_understanding` | correct on sub-case, fails on the general case |
| `unknown` | evidence insufficient — explicitly allowed (§60) |

Classification is deterministic where it can be (duration, step validity, node identity) and AI
only where it cannot (which *principle* was misapplied). `unknown` is a legitimate terminal
state; the engine never forces a category to look decisive.

`error_pattern` aggregates by `(node, error_type)`. Two occurrences within 14 days, or one severe
conceptual error on a node whose mastery is below 0.5, opens a repair plan.

---

## 6. Repair engine (§22) — going backwards on purpose

```
derivative problem fails
        |
        v
first invalid step is on node "function composition"
        |
        v
is composition a prerequisite of derivatives?   yes
        |
        v
open repair_plan(target = chain rule, prerequisite = composition)
        |
        +-- diagnose   3 targeted items at the prerequisite's own level
        +-- teach      explanation + required teach-back
        +-- practice   until composition mastery >= 0.70 AND N >= 4
        +-- retest     the prerequisite, unaided
        +-- return     re-attempt the original target problem
```

While a repair plan is `active`, the planner **suspends new learning on the target node**. This
is the explicit §22 requirement to temporarily abandon the current topic. Descending more than
three prerequisite levels in one plan escalates to the student rather than silently rebuilding
half a curriculum — a student failing derivatives because of arithmetic needs a conversation,
not an automated 40-hour detour.

Repair depth is bounded by the KG prerequisite closure, and cycles are impossible because edge
insertion rejects cycles on `prerequisite_of`.

---

## 7. Planner and the daily mission (§25–§28)

The mission is a set of **outcomes**, never a duration.

```
1. state      = academicState(now, term, syllabi, progress)
2. candidates = sraDue ∪ activeRepairSteps ∪ tierTasks ∪ syllabusCatchUp
                ∪ examSimulation? ∪ overdueCarried
3. score each candidate
4. allocate across courses
5. order for learning efficacy
6. emit mission with an explicit definition-of-done per task
```

### Candidate score

```
priority = 0.30·tierWeight(S=1, A=.75, B=.5, C=.3, D=.1)
         + 0.22·examPressure
         + 0.16·blockingFactor        (how many nodes this unblocks)
         + 0.14·overdueEscalation
         + 0.10·retentionRisk
         + 0.08·courseWeight          (ECTS × student-set priority)

overdueEscalation = min(1, 0.25·carryCount + 0.05·daysOverdue)
```

### Ordering (this matters more than it looks)

```
1. repair steps        broken foundations first, always
2. SRA due             retrieval while fresh, before fatigue
3. new learning        highest cognitive demand goes early
4. targeted practice   interleaved across courses, never 3 in a row from one course
5. exam simulation     only when an exam is near or a boss phase is unlocked
6. reflection          teach-back / self-explanation to close the loop
```

Interleaving is not cosmetic — it is the documented retrieval benefit from §19, applied by the
scheduler rather than left to the student's willpower.

### Overdue handling (§26)

Unfinished tasks are **never deleted and never silently dropped**. They are re-emitted as new
tasks carrying `carried_from_task_id`, with escalating priority. But stacking is bounded:

- carried work may occupy at most **40 %** of a day's capacity
- `carryCount ≥ 3` → the task is split into a smaller, concretely achievable unit
- `carryCount ≥ 5` → surfaced to the student as a decision: *reschedule, shrink, or drop* —
  with the honest note that it has been avoided five times

That is the difference between a system that respects the student and one that buries them.

### Multi-course allocation (§28)

Greedy allocation by `priority / estimatedMinutes`, with two constraints:

- **Floor:** every active course gets at least one touch every 3 days (prevents starvation)
- **Ceiling:** no course exceeds 60 % of a day's capacity — lifted only when its exam is ≤ 3 days

List order is never an input. Course A does not win because it was created first.

---

## 8. Academic state engine (§10)

The student never tells the system what week it is.

```
currentWeek  = floor(daysBetween(term.week1_starts_on, today)/7) + 1
               minus weeks fully covered by holidays in academic_calendar_event
expectedTopics = syllabus_topic where week_no <= currentWeek
actualProgress = highest week_no whose topics all have composite >= 0.60
delta          = actualProgress − currentWeek

status:  delta >= +1  ahead
         delta ==  0  on_track
         delta == −1  slightly_behind
         delta <= −2  behind
         delta <= −4 or any S-tier prerequisite unmet  critical
```

Computed per course *and* aggregated. Recomputed on every mission build, on any syllabus or
calendar change, and nightly. Holidays and suspended weeks shift the expectation automatically,
so a mid-semester break does not falsely mark the student as behind.

---

## 9. Exam readiness (§33)

Readiness is never a single number, and never "you are ready".

```
per assessment, over its topic weights w_i:

conceptual    = Σ w_i · understanding_i
recall        = Σ w_i · recall_i
application   = Σ w_i · application_i
hard_problems = weighted success on level >= difficult, last 30 days
transfer      = Σ w_i · transfer_i
retention     = Σ w_i · retrievability_i(AT THE EXAM DATE, not today)

overall = 0.20·conceptual + 0.15·recall + 0.22·application
        + 0.20·hard_problems + 0.13·transfer + 0.10·retention

risk:  overall >= 0.85 low · >= 0.70 moderate · >= 0.50 high · else critical
       upgraded one level if any S-tier exam-relevant node is unmastered
       upgraded one level if coverage < 0.8 (topics with no evidence at all)
```

Projecting retention **forward to the exam date** is the point. Knowing something perfectly today
and having it decay by the 14th is not readiness, and a system that reports today's number is
lying by omission.

`coverage` is reported separately and prominently: readiness computed over 40 % of the syllabus
is not readiness, it is a sampling error, and the UI says so.

---

## 10. Difficulty progression and hardcore default (§30, §62)

```
FOUNDATION -> UNDERSTANDING -> APPLICATION -> DIFFICULT -> VERY_DIFFICULT
           -> HARDCORE -> EXAM -> EXAM+/TRANSFER
```

Advance when the stage's governing dimension ≥ 0.75 with ≥ 4 effective evidence.
Drop back a stage on two consecutive failures at the current stage.

**Hardcore default (§62):** target one stage *above* demonstrated comfort, but never above a
stage whose prerequisites are unmet. Foundations are repaired first, then difficulty is pushed.
Aggression that skips repair produces a student who fails harder, not better.

Legitimate hardness (§30) — multi-step reasoning, hidden prerequisites, combined topics, transfer
framing, misleading given data, non-obvious solution paths, time pressure. Illegitimate hardness —
bigger numbers, more algebra, obscure trivia. The question generator carries this distinction as
an explicit rubric and the generated question is scored against it before being stored;
questions that are merely tedious are rejected.

---

## 9b. The knowledge graph (§9, §22)

Edges run *prerequisite -> dependent*. Everything else follows from that direction.

```
unblocks(n)    |descendants(n)|        transitive, not one hop
ready          prerequisites all >= 0.6 and the topic itself below it
route(target)  unmet ancestors, ordered by depth, ties broken by leverage
layout         longest-path layers, barycentre ordering within them
```

**Why transitive.** The one-hop count this replaces valued a topic that unblocks one dead end
exactly as highly as one that unblocks a node with ten waiting behind it. In the engine whose
whole job is choosing what to study first, that is the difference between clearing the road and
polishing a cul-de-sac.

**Why the planner now consults it.** New learning is offered only for topics whose prerequisites
are met. Proposing one whose foundations are missing is not a bad ordering, it is an instruction
that cannot be followed. A broken foundation is what repairs exist for (§22), and repairs run
first. A topic already begun stays on offer either way — the student may be mid-topic, and the
graph does not get to overrule that.

**Why cycles are hunted rather than assumed away.** `addPrerequisite` refuses to create one, but
edges also arrive from sync and from AI edge-building, where nothing checked. The repair engine
walking a cycle looking for a foundation does not fail, it hangs — on the student's machine.
Every traversal is cycle-safe, and the cycles are reported so they can be cut.

**Why layout is deterministic.** A map that rearranges itself between visits is a map nobody
learns to read. Layers come from the longest path, so an arrow never points backwards; ordering
within a layer is the barycentre heuristic, which does not minimise crossings optimally and does
give the same answer every time.

---

## 10b. Exam blueprints (§30-§32)

Building the paper is arithmetic, and one rule decides everything else:

> **A simulation mirrors the exam. Practice mirrors the student.**

A paper allocated by weakness returns a score that under-predicts the real exam; one allocated
by strength over-predicts. Either way the number stops being a prediction, which is the only
reason to sit a mock at all. So `simulation` and `hardcore` allocate strictly by the exam's own
topic weighting and ignore mastery entirely; only `practice` skews toward what is weak, and only
by a bounded factor so the rest of the syllabus is not abandoned.

```
count(topic)   largest-remainder over the exam's topic weights, so the counts sum to
               exactly the paper length and the same syllabus always gives the same paper
practice pull  weight x (1 + 0.6 x (1 - mastery))            bounded, never unbounded
floor          a topic worth >= 10% of the exam takes a question from the largest holder
               rather than being rounded out of a short paper
levels         a distribution per mode, not a single difficulty
stage cap      practice only, capped at the stage the student has reached
ordering       easiest band first, topics rotated within each band
```

The stage cap is deliberately one-sided. A transfer question posed to someone still at the
foundation stage measures nothing but their frustration — but the real exam will not lower
itself to meet them, so a rehearsal of it does not either.

Marks and minutes are non-decreasing along the level ladder. That sounds like bookkeeping and is
not: an earlier version had `exam` above `very_difficult` on a ladder that calls its own order
meaningful, and below it on marks, which produced papers whose difficulty curve and mark scheme
pointed in opposite directions.

A paper that will not fit its own time limit is **reported, never trimmed**. That is a fact the
student is entitled to before they sit it rather than a discovery at minute eighty-five. So is a
topic left out as marginal, and so is a question substituted from a neighbouring difficulty —
which is marked at what it is actually worth, not at what the slot it filled was planned for.

---

## 10c. The difficulty ladder, kept (§62)

The ladder engine existed from the first week and nothing called it, because there was nowhere
to keep a stage. Two other engines worked around that by deriving one from mastery — close, and
it loses both things the ladder is for.

```
advance   governing dimension >= 0.75
          AND >= 4 effective evidence *behind that dimension*
          AND >= 2 attempts at this rung's own level
          AND prerequisites met
regress   2 consecutive failures  ->  down one rung, count reset
target    one rung above the current one, where prerequisites allow
```

Three conditions on advancing, and each one was added because the version without it was wrong:

**Evidence behind the governing dimension, not the total.** A dimension reads 1.0 after three
correct answers while the composite is still capped at a quarter by the reliability gate. A
ladder reading the raw value climbs on evidence the mastery model has explicitly declined to
trust — the same failure the gate exists to prevent, arriving through a side door.

**Attempts at this rung's own level.** A rung is a claim about performance *at that difficulty*.
Without this condition a live run climbed seven rungs on twelve intermediate answers, having
never been asked a question at any of the levels it passed through.

**Prerequisites met.** §62's hardcore default aims one rung past comfortable — but aggression
that skips repair produces a student who fails harder, not better.

Regression drops a whole rung rather than sagging, and resets the failure count so a bad session
cannot fall two rungs at once. A middling attempt — right method, wrong answer — is neither a
failure nor a recovery: it is not worth demoting anyone over and it should not wipe out the
failure before it either.

---

## 11. Learning-method engine (§19)

No "visual learner" labels. Methods are **A/B tested on this student**.

Registered methods: Feynman · Sherlock (evidence-first diagnosis) · active recall · spaced
retrieval · interleaving · elaborative interrogation · teach-back · problem-first · worked-example
fading · dual coding.

```
trial:   method M assigned to node n
         pre  = composite(n) before
         post = composite(n) after the study block
         r7   = retrievability(n) measured at +7 days
         gain = post − pre ;  outcome = 0.6·gain + 0.4·r7
```

Selection is a contextual multi-armed bandit (Thompson sampling over a Beta posterior per
`(method, context)`). Early on it explores; as evidence accumulates it exploits.

**Context is node kind × a coarse difficulty *band*, not the eight-rung ladder.** Three bands —
foundations, building, advanced. The ladder's fine gradations are right for picking the next
question and wrong here: ten methods across eight stages means five trials in one bucket never
happens inside a term, and a context finer than the evidence can fill stays permanently "not yet
measured", which is the same as not having the feature.

**Gain is normalised against the room available** — the normalised gain of the education
literature, not a raw delta. Going 0.85 to 0.95 closes two thirds of what was left; going 0.1 to
0.5 closes under half. A raw delta rates the second four times better and gets the difficulty
backwards: the last points on a topic are the expensive ones.

**A trial is scored twice.** Provisionally when the study block ends, on gain alone, because
retention is not knowable yet and inventing it would let a method look good on a number nobody
measured. Then properly a week later, when the provisional score is *undone* and the corrected
one applied — otherwise one study block would count as two trials and the threshold would be
reached in half the work.

The seven-day check settles lazily, the first time anything asks. A background job would have to
survive the machine being switched off, which for a study application it usually is.

**Randomness is injected, never ambient**, and seeded from the topic and the date — so a
suggestion holds for the day and is free to change tomorrow. One that changed on every screen
refresh would be unusable; one that never changed would stop the bandit exploring.

**Below 5 trials in a context the system reports "not enough evidence yet"** and follows the
literature-default ordering rather than pretending it has personalised anything. This is §60
applied to pedagogy, and it is the honest version of a feature that most study apps fake.

---

## 12. XP and anti-grind (§39)

```
xp = base(kind) · levelMultiplier · gainMultiplier · noveltyFactor

base            review 5 · practice 10 · learn 20 · repair 35 · exam_sim 80 · boss_phase 150
levelMultiplier foundational 0.5 … exam 2.0 … extreme 2.5
gainMultiplier  1 + 4·max(0, masteryDelta)          real improvement is the point
noveltyFactor   1/(1 + 0.6·tasksOnThisNodeToday)    diminishing returns
trivialityGuard ×0.1 if composite >= 0.9 and level <= basic
breakthrough    +250 flat for closing an error pattern open >= 7 days
```

Grinding twenty easy questions on a mastered node earns roughly the XP of getting a single
genuinely hard problem right after failing it twice. That ratio is deliberate — XP must track
academic value or gamification starts corrupting study behaviour (§36).

---

## 12b. Achievements (§36-§38)

Criteria are pure functions of measured facts, gathered in one pass. No model decides whether
something was achieved, because "did this happen?" has an answer and asking is how it stops
having one.

**Nothing rewards attendance.** The usual way gamification corrupts study behaviour is by paying
for time spent, so "opened the app seven days running" is not in the catalogue. Every criterion
attaches to capability: a foundation repaired, an entrenched error pattern closed, retention that
survived, a rung cleared at its own difficulty, a paper sat, a method that turned out to work.
The one exception is the study streak, which §37 asks for by name and which at least requires the
day's work to have been *finished*.

**Three kinds, and the middle one is the interesting one.**

```
permanent      records something that happened. Cannot be lost, because it did happen.
maintainable   describes a state. Lost when the state stops being true; can be earned back.
hidden         not shown until earned.
```

A lost achievement changes state and keeps `bestValue` — a broken 47-day streak still records
47. Deleting it would erase something that was true; leaving it lit would assert something that
is not. Re-earning pays again, because recovering retention after it slipped is real work;
*holding* pays nothing, or standing still would be a source of income.

`comeback` is hidden for a reason worth stating: telling a student in advance that falling and
recovering is worth 350 XP is an incentive to fail on purpose, which is exactly the shape of
corruption §36 warns against.

**The streak has two rules the naive version lacked.** A day with no mission at all is a rest day
rather than a failure — a term has weekends in it, and punishing a day nothing was asked of them
measures guilt rather than work. But that forgiveness is bounded at two days, because without a
limit a run that ended two months ago still counts, every day since having had no mission to
break it. And the streak has to reach back from today or yesterday: it is a claim about now, and
history lives in `bestValue`.

---

## 12c. Travel and the shape of a day (§13, §14)

The engine exists because of one arithmetic mistake every student makes and no calendar
corrects: **a 09:00 lecture is not a 09:00 commitment.** It is a 07:35 commitment, and the day
that contains it does not hold three hours of study however much the profile says it does.

### Uncertainty is priced, not hidden

§13 forbids presenting an estimate as live data. The obvious reading is about labels; the
load-bearing one is about behaviour. A live transit figure and a straight-line guess off two
sets of coordinates must not produce the same alarm, so the slack is a function of freshness:

| freshness | share | floor |
|---|---|---|
| `live` | 5 % | 2 min |
| `scheduled` | 12 % | 4 min |
| `estimated` | 25 % | 6 min |
| `unknown` | 40 % | 10 min |

Proportional *with* a floor because both failure modes are real: a percentage alone gives a
five-minute walk a one-minute margin, and a floor alone gives a two-hour train the same margin
as the walk. Capped at 30 minutes, because past that the honest answer is that the estimate is
not good enough and an earlier alarm does not fix a missing timetable — a student told to get up
forty-eight minutes early for a number nobody knows will stop believing the alarms.

The margin is reported **beside** the travel time, never folded into it: *"22 minutes, plus 6
because this is a guess"*, never an invented 28.

With no routing provider configured — the normal state of a local-first system, not a degraded
one — every journey is a haversine distance times a 1.3 detour factor over a deliberately
pessimistic speed, plus a fixed per-mode overhead for waiting and parking. It is labelled
`estimated` all the way to the screen. No model is asked, because "how far apart are these two
coordinates" has an answer, and asking is how it stops having one (§56).

### Working backwards to the alarm

    arrive ← buffer ← margin ← travel ← prep

Every link is named in the rationale, because a student told to get up at 06:40 and not told why
will override it once and stop trusting it thereafter. Lateness is graded rather than boolean:
`ok`, then `prep_squeezed` once the getting-ready time has been eaten into, then `leave_now`,
then `late` with the minutes. The warning arrives before the failure.

### Two limits on a day, and the smaller one wins

The day's shape is computed by **subtraction, not addition**. Take the waking window (08:00 to
23:00), black out everything the day already owes — getting ready, every journey, every
commitment, the trip home — merge what overlaps, and see what survives. Addition ("three
lectures, so five hours free") is how a plan ends up containing eleven-minute study blocks in a
corridor. Gaps under 25 minutes are not study blocks at all, and a gap with a commitment on
either side is charged five minutes of settling: finding somewhere to sit, getting the book out,
packing up in time to move.

That gives **available minutes**. But clock time alone almost never binds — fifteen hours minus
even a long day on campus still leaves more than anyone studies — so a purely time-based model
would report that an eleven-hour day with two commutes holds exactly as much study as a Sunday
at home. It does not. So time away also costs capacity: the first four hours free, then twelve
minutes of study capacity per further hour, capped at 40 %.

This is not a claim about neuroscience. It is the observation that the same person at 20:00 is
not the same after eleven hours out as after none, and that a planner which ignores that
produces a plan the student fails and then feels bad about — the failure mode §26 and §36 both
care about. The cap is what keeps it honest in the other direction: a punishing timetable
shortens the day and can never empty it.

    effective capacity = min(what you can sustain − fatigue, hours the day actually contains)

The planner reads this instead of the profile figure, and the mission summary leads with the
reduction: a shorter plan with no explanation reads as the system losing interest.

### What it refuses to do

**It does not resolve a clash.** Two lectures the student cannot physically make are reported
with the shortfall in minutes and left alone. The system does not know which one matters more,
and a planner that silently drops one has made an academic decision it has no standing to make.

**It does not treat an unmeasurable journey as a free one.** A home nobody has entered, a room
with no coordinates: those are counted as `unknownJourneys` and named on the screen. A day that
looks free and an alarm that is quietly wrong are worse than an admission of ignorance (§60).

**It does not count the commute as study time.** Legs where the student's hands and eyes are
free are reported separately so the planner can offer something small there — a bus is a poor
desk, and the minutes are real while the quality is not.

---

## 12d. Focus sessions, and how long things really take (§35, §45)

§35 says a focus session is measured by **outcome completion, not elapsed time**, and that one
sentence rules out almost every focus feature ever shipped. A Pomodoro timer measures endurance.
A "you focused for 47 minutes" badge measures attendance. Both reward sitting still, and
rewarding it is how a study tool quietly teaches someone that being busy is the same as getting
better — the exact corruption §36 warns about, wearing a different hat.

So a session is started against **specific outcomes** and ends when they are done or when the
student says so. There is no duration to set, no countdown, and no endpoint that would accept
one. Elapsed minutes are recorded — they are needed for the calibration below — shown small, and
given a weight of zero in the rationale.

### What breaks it is more useful than how often

`focus_override` is a table rather than a counter, because the reasons are the data. A count of
nine tells you focus broke nine times and has thrown away the only part that could be acted on.
Nine breaks that all say *phone* is a finding about the student's environment; nine that say
*stuck* is a finding about the material — and the right response to each is completely
different. So the session names the dominant kind and, when a high rate of it is genuinely
established, says which of the two it looks like.

"Genuinely established" is doing real work there. One break in a forty-second session is sixty
an hour, and reading that as *the material is above where you are* would be a confident
diagnosis from one data point. The rate has to clear both a minimum count and a minimum duration
before the session says anything about **why**; the count itself is always reported.

Blocking is advisory and honest about it. A local web application cannot stop anyone opening
another tab, and pretending otherwise would be the first lie the system told. It records what
the student said they would stay off, and counts the breaks.

### Interruptions are held, not discarded

§45 protects flow, and the cheap way to do that is to suppress notifications — which silently
loses them. Instead, anything worth announcing that happens mid-session (XP, a level, a tier
change, a rung on the ladder, a repair opened) is written into the session by the learning loop
and replayed in the debrief. Held in the *service*, not in the HTTP layer, so a level-up cannot
reach the screen by a route that forgot to check. The client suppresses its own toasts to match
— except errors, because a failure someone needs to act on is not a distraction.

### The loop this closes

Every daily plan ATLAS has ever produced was sized by estimates ATLAS made up, and nothing
checked one. A student who reliably takes half again as long as predicted was handed an
impossible day, every day, and then told they underachieved — a failure of the planner presented
to them as a failure of theirs.

Sessions measure it. Only tasks the system actually timed count, and only plausible ones: a task
started before lunch and ticked off the next morning records someone walking away, not how long
the work takes. From those samples:

    observed = median(actual / estimated)
    factor   = clamp(1 + (observed − 1) · n/(n+6), 0.6, 2.0)

**Median**, because one abandoned task is a 40× outlier that would drag a mean into nonsense.
**The same n/(n+k) gate the mastery engine uses**, so early evidence nudges the plan rather than
rewriting it. **Bounded**, because outside that range the honest conclusion is not "this student
is slow" but "something other than pace is happening", and a multiplier is the wrong instrument
for it. **And below eight measurements it reports `measured: false` and a factor of exactly 1** —
saying "not enough evidence" is the point (§60).

The planner multiplies every candidate estimate by the factor, so the correction reaches
packing, totals and what the student sees, all at once. On a fresh install it is a no-op.

---

## 13. What the student is owed

Every engine output carries a `rationale` — the factor vector that produced it, in plain
language. §63 asks that the student can always answer "why is the system asking me to do this?"
That is only possible if the answer is computed alongside the decision rather than reconstructed
afterwards by asking a model to rationalise a number it did not produce.
