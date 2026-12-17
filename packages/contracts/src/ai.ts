/**
 * AI contracts.
 *
 * Nothing above `@atlas/ai` may name a provider or a model. Callers name a *task*; the router
 * resolves it against health, benchmarks, budget and data policy. That indirection is what
 * makes §2 ("do not hardcode the application around one AI provider") structural rather than
 * aspirational — and what lets the whole test suite run against a mock without a token spent.
 */

import { z } from 'zod';
import type { Result, AtlasError } from './result.ts';
import type { SourceId } from './ids.ts';
import { isoInstantSchema, type IsoInstant } from './time.ts';

// --- capabilities & tasks --------------------------------------------------

export const Capabilities = [
  'text',
  'structured',
  'vision',
  'embedding',
  'long_context',
  'web_search',
] as const;
export type Capability = (typeof Capabilities)[number];

export const AiTaskKinds = [
  'classify_error',
  'extract_syllabus',
  'extract_document_structure',
  'ocr_handwriting',
  'grade_steps',
  'generate_question',
  'score_question_quality',
  'explain_concept',
  'evaluate_teach_back',
  'tag_chunk',
  'summarise_source',
  'discover_academic_info',
  'recommend_resource',
  'embed_chunk',
  'build_knowledge_edges',
] as const;
export type AiTaskKind = (typeof AiTaskKinds)[number];

/** Which persona the orchestrator applies. Enforced by task kind, never by the caller. */
export const TASK_PERSONA: Readonly<Record<AiTaskKind, 'tutor' | 'author' | 'analyst'>> = {
  classify_error: 'analyst',
  extract_syllabus: 'analyst',
  extract_document_structure: 'analyst',
  ocr_handwriting: 'analyst',
  grade_steps: 'analyst',
  generate_question: 'author',
  score_question_quality: 'analyst',
  explain_concept: 'tutor',
  evaluate_teach_back: 'tutor',
  tag_chunk: 'analyst',
  summarise_source: 'analyst',
  discover_academic_info: 'analyst',
  recommend_resource: 'analyst',
  embed_chunk: 'analyst',
  build_knowledge_edges: 'analyst',
};

/** Roles the router maps to concrete models via `model_registry`. */
export const ModelRoles = ['reasoning', 'vision_ocr', 'light', 'embedding', 'deep_reasoning', 'deep_vision'] as const;
export type ModelRole = (typeof ModelRoles)[number];

// --- uncertainty -----------------------------------------------------------

export const UncertaintyReasons = [
  'low_ocr_confidence',
  'ambiguous_handwriting',
  'source_conflict',
  'out_of_scope',
  'cannot_verify',
  'insufficient_context',
  'model_declined',
] as const;
export type UncertaintyReason = (typeof UncertaintyReasons)[number];

export interface Confidence {
  readonly value: number;
  /** Plain-language basis, shown to the student when confidence is low. */
  readonly basis: string;
}

/**
 * Every AI result is one of four shapes. "Uncertain" is a value the caller must handle, not
 * a phrase a model may or may not remember to emit — spec §60 as a type.
 */
export type AiOutcome<T> =
  | { readonly kind: 'ok'; readonly data: T; readonly confidence: Confidence }
  | {
      readonly kind: 'uncertain';
      readonly partial: Partial<T>;
      readonly reason: UncertaintyReason;
      readonly detail: string;
      readonly needsStudentReview: true;
    }
  | { readonly kind: 'insufficient_evidence'; readonly missing: readonly string[] }
  | {
      readonly kind: 'conflict';
      readonly candidates: readonly T[];
      readonly sources: readonly SourceId[];
    };

export const isUsable = <T>(o: AiOutcome<T>): o is Extract<AiOutcome<T>, { kind: 'ok' }> =>
  o.kind === 'ok';

// --- provider interface ----------------------------------------------------

export interface ModelDescriptor {
  readonly provider: string;
  readonly model: string;
  readonly roles: readonly ModelRole[];
  readonly capabilities: readonly Capability[];
  readonly contextTokens: number;
  readonly local: boolean;
  /** USD per 1M tokens. Zero for local models — latency still matters and is tracked. */
  readonly costInPerMTok: number;
  readonly costOutPerMTok: number;
}

export interface Message {
  readonly role: 'system' | 'user' | 'assistant';
  readonly content: string;
  /** Base64 images for vision tasks. */
  readonly images?: readonly string[];
}

export interface CompletionRequest {
  readonly model: string;
  readonly messages: readonly Message[];
  readonly temperature?: number;
  readonly maxTokens?: number;
  /** When present the provider must return JSON conforming to this JSON Schema. */
  readonly jsonSchema?: Record<string, unknown>;
  readonly stopSequences?: readonly string[];
  readonly timeoutMs?: number;
  readonly signal?: AbortSignal;
}

export interface CompletionResponse {
  readonly text: string;
  readonly promptTokens: number;
  readonly completionTokens: number;
  readonly latencyMs: number;
  readonly model: string;
  readonly finishReason: 'stop' | 'length' | 'tool' | 'content_filter' | 'error';
}

export interface EmbedRequest {
  readonly model: string;
  readonly inputs: readonly string[];
}

export interface EmbedResponse {
  readonly vectors: readonly (readonly number[])[];
  readonly dimensions: number;
  readonly model: string;
  readonly latencyMs: number;
}

export type HealthState =
  | { readonly status: 'up'; readonly models: readonly string[]; readonly checkedAt: IsoInstant }
  | { readonly status: 'degraded'; readonly reason: string; readonly checkedAt: IsoInstant }
  | { readonly status: 'down'; readonly reason: string; readonly checkedAt: IsoInstant };

export interface Provider {
  readonly id: string;
  readonly local: boolean;
  readonly capabilities: ReadonlySet<Capability>;
  listModels(): Promise<Result<readonly ModelDescriptor[], AtlasError>>;
  health(): Promise<HealthState>;
  complete(req: CompletionRequest): Promise<Result<CompletionResponse, AtlasError>>;
  embed(req: EmbedRequest): Promise<Result<EmbedResponse, AtlasError>>;
}

// --- routing ---------------------------------------------------------------

/** Data classes that may or may not leave the machine (ARCHITECTURE §7). */
export const DataSensitivities = [
  'coursework',
  'student_response',
  'personal_identity',
  'schedule_location',
  'learning_history',
] as const;
export type DataSensitivity = (typeof DataSensitivities)[number];

export interface RouteHints {
  readonly requires: readonly Capability[];
  readonly sensitivity: readonly DataSensitivity[];
  /** Minimum acceptable benchmark quality, 0..1. Escalates past local models when high. */
  readonly minQuality?: number;
  /**
   * Only models measured below this, 0..1: a second try after the models at or above it (and the
   * unmeasured ones) were just asked and failed, so none of them is asked twice.
   */
  readonly belowQuality?: number;
  readonly preferLocal?: boolean;
  readonly estimatedTokens?: number;
  readonly deadline?: IsoInstant;
  /**
   * Data classes in `sensitivity` the student agreed, for this one payload, may go to a cloud
   * model. Asked each time and never remembered; only `personal_identity` and
   * `schedule_location` can be agreed to this way, and only for work the student started.
   */
  readonly consented?: readonly DataSensitivity[];
}

export interface Route {
  readonly provider: Provider;
  readonly model: string;
  readonly role: ModelRole;
  readonly why: string;
  readonly estimatedCostUsd: number;
  readonly fallbacks: readonly { provider: string; model: string }[];
}

// --- audit -----------------------------------------------------------------

export const aiDecisionSchema = z.object({
  decisionKind: z.string(),
  entityKind: z.string(),
  entityId: z.string(),
  before: z.unknown(),
  after: z.unknown(),
  reason: z.string(),
  evidence: z.array(z.unknown()),
  model: z.string().nullable(),
  confidence: z.number().min(0).max(1).nullable(),
  createdAt: isoInstantSchema,
});
export type AiDecisionRecord = z.infer<typeof aiDecisionSchema>;

/** A task envelope: what to run, what shape the answer must have, and what it may see. */
export interface AiTask<T> {
  readonly kind: AiTaskKind;
  readonly schema: z.ZodType<T>;
  readonly messages: readonly Message[];
  readonly hints: RouteHints;
  /** Stable across identical inputs — the cache key. */
  readonly cacheKey?: string;
  readonly priority?: number;
}
