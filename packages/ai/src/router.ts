/**
 * Capability router.
 *
 * Resolves a *task* to a concrete (provider, model) using health, benchmarks, data policy and
 * budget — in that order of veto power. Data policy is checked before budget deliberately: a
 * payload that may not leave the machine must be refused even if there is money to spend.
 */

import {
  ok,
  err,
  atlasError,
  instant,
  type Result,
  type AtlasError,
  type AiTaskKind,
  type ModelRole,
  type RouteHints,
  type IsoInstant,
  type Capability,
} from '@atlas/contracts';
import { ProviderRegistry, type ModelEntry } from './registry.ts';
import { checkPolicy, DEFAULT_CLOUD_POLICY } from './redaction.ts';
import { BudgetGovernor } from './budget.ts';

/** Which model role each task wants by default, and what it fundamentally requires. */
export const TASK_ROUTING: Readonly<
  Record<AiTaskKind, { role: ModelRole; requires: readonly Capability[] }>
> = {
  classify_error: { role: 'reasoning', requires: ['structured'] },
  extract_syllabus: { role: 'reasoning', requires: ['structured', 'long_context'] },
  extract_document_structure: { role: 'reasoning', requires: ['structured', 'long_context'] },
  ocr_handwriting: { role: 'vision_ocr', requires: ['vision'] },
  grade_steps: { role: 'reasoning', requires: ['structured'] },
  generate_question: { role: 'reasoning', requires: ['structured'] },
  score_question_quality: { role: 'light', requires: ['structured'] },
  explain_concept: { role: 'reasoning', requires: ['text'] },
  evaluate_teach_back: { role: 'reasoning', requires: ['structured'] },
  tag_chunk: { role: 'light', requires: ['structured'] },
  summarise_source: { role: 'light', requires: ['text'] },
  discover_academic_info: { role: 'deep_reasoning', requires: ['text', 'web_search'] },
  recommend_resource: { role: 'reasoning', requires: ['structured'] },
  embed_chunk: { role: 'embedding', requires: ['embedding'] },
  build_knowledge_edges: { role: 'reasoning', requires: ['structured'] },
};

export interface ResolvedRoute {
  readonly providerId: string;
  readonly model: string;
  readonly role: ModelRole;
  readonly local: boolean;
  readonly why: string;
  readonly estimatedCostUsd: number;
  readonly entry: ModelEntry;
}

export interface RoutePlan {
  readonly primary: ResolvedRoute;
  /** Tried in order if the primary fails. Ends the ladder; after this, the job is queued. */
  readonly fallbacks: readonly ResolvedRoute[];
  readonly rejected: readonly { model: string; reason: string }[];
}

export class Router {
  readonly #registry: ProviderRegistry;
  readonly #budget: BudgetGovernor;

  constructor(registry: ProviderRegistry, budget: BudgetGovernor) {
    this.#registry = registry;
    this.#budget = budget;
  }

  async route(
    task: AiTaskKind,
    hints: RouteHints,
    now: IsoInstant = instant(Date.now()),
  ): Promise<Result<RoutePlan, AtlasError>> {
    const routing = TASK_ROUTING[task];
    const requires = [...new Set([...routing.requires, ...hints.requires])];

    // Roles are tried in order: the task's own role first, then a stronger one if quality
    // demands it. `deep_*` roles are cloud-only escalations.
    let roles = rolesFor(routing.role, hints);
    // A setup with no model for this role at all — only a small model on a laptop, only one big
    // model, only a model that also reads pictures — lets the nearest model it has stand in,
    // rather than leaving the feature dead. Only when nothing holds the role, so a model that does
    // is always preferred.
    if (roles.every((role) => this.#registry.candidatesFor(role, requires).length === 0)) {
      roles = [...roles, ...(STAND_INS[routing.role] ?? [])];
    }
    const rejected: { model: string; reason: string }[] = [];
    const viable: ResolvedRoute[] = [];

    /** Every model of these roles, checked: viable ones kept, the others with why. */
    const consider = async (list: readonly ModelRole[], standingIn: boolean): Promise<void> => {
      for (const role of list) {
        for (const entry of this.#registry.candidatesFor(role, requires)) {
          const label = `${entry.provider}/${entry.model}`;
          // One model, one place in the plan: a model holding several roles is asked once.
          if (viable.some((v) => v.providerId === entry.provider && v.model === entry.model)) continue;
          const registered = this.#registry.get(entry.provider);
          if (!registered) {
            rejected.push({ model: label, reason: 'provider not registered' });
            continue;
          }

          // 1. Data policy — the hardest veto. A payload that may not leave the machine is
          //    refused regardless of health, budget or quality.
          // A model that runs elsewhere is a cloud model even when the provider that lists it is on
          // this computer (Ollama's cloud models): the cloud policy, not the provider's local one.
          const policy = checkPolicy(!entry.local && registered.provider.local ? DEFAULT_CLOUD_POLICY : registered.policy, stillGuarded(hints));
          if (!policy.allowed) {
            rejected.push({ model: label, reason: policy.reason });
            continue;
          }

          // 2. Health.
          const health = await this.#registry.healthOf(entry.provider, now);
          if (health.status === 'down') {
            rejected.push({ model: label, reason: `provider down: ${health.reason}` });
            continue;
          }

          // 3. Quality bar, where one was measured. A model standing in is judged by what it
          //    measured for the task's own role (or for anything), not for the role it stands in.
          const quality = standingIn ? (entry.quality?.[routing.role] ?? entry.quality?.[role] ?? measuredAny(entry)) : entry.quality?.[role];
          if (hints.minQuality !== undefined && quality !== undefined && quality < hints.minQuality) {
            rejected.push({
              model: label,
              reason: `benchmark quality ${quality.toFixed(2)} below required ${hints.minQuality}`,
            });
            continue;
          }
          // A stand-in nobody measured does not pass a bar: it is asked on the retry below the bar,
          // where the answer is marked as from a weaker model.
          if (standingIn && hints.minQuality !== undefined && quality === undefined) {
            rejected.push({ model: label, reason: `not measured, so below required ${hints.minQuality} until it is` });
            continue;
          }
          if (hints.belowQuality !== undefined && !(quality !== undefined && quality < hints.belowQuality) && !(standingIn && quality === undefined)) {
            rejected.push({ model: label, reason: `asked already (not measured below ${hints.belowQuality})` });
            continue;
          }

          // 4. Budget.
          const tokens = hints.estimatedTokens ?? 2000;
          const estimate = BudgetGovernor.estimate(
            tokens,
            Math.ceil(tokens / 3),
            entry.costInPerMTok,
            entry.costOutPerMTok,
          );
          const verdict = this.#budget.check(estimate, now, entry.local);
          if (!verdict.allowed) {
            rejected.push({ model: label, reason: verdict.reason });
            continue;
          }

          viable.push({
            providerId: entry.provider,
            model: entry.model,
            role,
            local: entry.local,
            estimatedCostUsd: estimate,
            entry,
            why: describe(entry, role, quality, hints),
          });
        }
      }
    };
    await consider(roles, false);
    // None of the role's own models can take it now — the cloud resting or down, or not allowed
    // this data — while a small model on this computer could: a nearby role stands in, as when
    // nothing holds the role at all.
    // Only the bar turned them down: that is for the caller's retry below the bar, not for a
    // stand-in that would answer unmarked.
    const onlyTheBar = rejected.length > 0 && rejected.every((r) => /below required/.test(r.reason));
    if (viable.length === 0 && !onlyTheBar) {
      const more = (STAND_INS[routing.role] ?? []).filter((role) => !roles.includes(role));
      if (more.length > 0) await consider(more, true);
    }

    if (viable.length === 0) {
      return err(
        atlasError(
          'no_route_available',
          `no provider can serve "${task}"` +
            (rejected.length ? `: ${rejected.map((r) => `${r.model} (${r.reason})`).join('; ')}` : ''),
          { details: { task, rejected }, retryable: true },
        ),
      );
    }

    const [primary, ...fallbacks] = orderPreference(viable, hints);
    return ok({ primary: primary!, fallbacks, rejected });
  }
}

/**
 * A task may escalate from its default role to a stronger one when the caller demands quality
 * the local models cannot meet — hardcore exam generation and ambiguous handwriting are the
 * two cases where an 8 GB ceiling genuinely bites (AI_ARCHITECTURE §2).
 */
/** Who may do a role's work when no model holds the role. Reading a picture has no stand-in: it needs eyes. */
/** The best a model measured, for any role: what a model standing in is judged by when its own role has no measure. */
function measuredAny(entry: ModelEntry): number | undefined {
  const values = Object.values(entry.quality ?? {}).filter((q): q is number => typeof q === 'number' && Number.isFinite(q));
  return values.length > 0 ? Math.max(...values) : undefined;
}

const STAND_INS: Partial<Record<ModelRole, readonly ModelRole[]>> = {
  light: ['reasoning', 'vision_ocr'],
  reasoning: ['light', 'vision_ocr'],
  deep_reasoning: ['reasoning', 'light'],
};

function rolesFor(role: ModelRole, hints: RouteHints): ModelRole[] {
  if (hints.preferLocal && agreed(hints).size === 0) return [role];
  if (role === 'reasoning') return ['reasoning', 'deep_reasoning'];
  if (role === 'vision_ocr') return ['vision_ocr', 'deep_vision'];
  return [role];
}

/** The only data classes a student can agree, one payload at a time, to send to a cloud model. */
const CONSENTABLE: ReadonlySet<string> = new Set(['personal_identity', 'schedule_location']);

function agreed(hints: RouteHints): ReadonlySet<string> {
  return new Set((hints.consented ?? []).filter((s) => CONSENTABLE.has(s) && hints.sensitivity.includes(s)));
}

/** What the data policy still has to allow once the student's agreement for this payload is set aside. */
function stillGuarded(hints: RouteHints): RouteHints['sensitivity'] {
  const ok = agreed(hints);
  return hints.sensitivity.filter((s) => !ok.has(s));
}

/** What a payload may carry and still be called public: the course's material and the student's answers to it. */
const PUBLIC_SENSITIVITY: ReadonlySet<string> = new Set(['coursework', 'student_response']);

/**
 * Whether a payload is public work: it declares what it carries, and all of it is coursework or
 * the student's answers to it — nothing about who they are, where they are or how they learn.
 */
export function isPublicWork(hints: RouteHints): boolean {
  return hints.sensitivity.length > 0 && hints.sensitivity.every((s) => PUBLIC_SENSITIVITY.has(s));
}

/**
 * Local first, unless the work is public: then the best *measured* model, wherever it runs. An
 * unmeasured model ranks below every measured one, and on a tie the local model goes first — so
 * until the benchmark has spoken, public work stays on this computer exactly as before. Private
 * work never reaches this question: the data policy has already removed every cloud route.
 */
/**
 * Below this a measurement says the model is poor, and it ranks as if unmeasured: a cloud model
 * that got half the mathematics wrong must not take public work from the model on this computer.
 */
export const MIN_TRUSTED_QUALITY = 0.6;

function trusted(route: ResolvedRoute): number {
  const q = route.entry.quality?.[route.role];
  return q === undefined || q < MIN_TRUSTED_QUALITY ? -1 : q;
}

function orderPreference(routes: ResolvedRoute[], hints: RouteHints): ResolvedRoute[] {
  const preferLocal = hints.preferLocal ?? !isPublicWork(hints);
  return [...routes].sort((a, b) => {
    if (preferLocal && a.local !== b.local) return a.local ? -1 : 1;
    const qa = trusted(a);
    const qb = trusted(b);
    if (qa !== qb) return qb - qa;
    if (a.local !== b.local) return a.local ? -1 : 1;
    return a.estimatedCostUsd - b.estimatedCostUsd;
  });
}

function describe(
  entry: ModelEntry,
  role: ModelRole,
  quality: number | undefined,
  hints: RouteHints,
): string {
  const bits = [`${entry.local ? 'local' : 'cloud'} model for role "${role}"`];
  if (quality !== undefined) bits.push(`benchmarked quality ${quality.toFixed(2)}`);
  else bits.push('not yet benchmarked on this machine');
  if (!entry.local) bits.push(`sensitivity: ${hints.sensitivity.join(', ') || 'none declared'}`);
  const ok = [...agreed(hints)];
  if (!entry.local && ok.length > 0) bits.push(`sent with the student's consent for this one: ${ok.join(', ')}`);
  return bits.join('; ');
}
