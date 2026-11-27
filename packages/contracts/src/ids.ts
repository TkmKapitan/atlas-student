/**
 * Branded identifiers.
 *
 * A `QuestionId` must never be silently accepted where a `NodeId` belongs. In a domain with
 * 82 entity types and dense cross-references, that mistake is inevitable with bare strings —
 * and it is the kind of bug that corrupts a student's mastery history quietly.
 *
 * IDs are UUIDv7: time-sortable (so `ORDER BY id` is chronological), generated without
 * coordination, and safe to merge across installs during import (DATA_MODEL §1).
 */

import { z } from 'zod';
// Web Crypto: the same in Node and in the phone's browser, so the kernel's code can run on both.
const webCrypto = globalThis.crypto;

declare const brandSymbol: unique symbol;
export type Brand<T, B extends string> = T & { readonly [brandSymbol]: B };

// --- generation ------------------------------------------------------------

const UUID_V7_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
/** Accepts any RFC-4122 UUID so that imported data from other versions still validates. */
const UUID_ANY_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

const scratch = new Uint8Array(16);

/**
 * UUIDv7: 48-bit big-endian millisecond timestamp, 4-bit version, 74 bits of randomness.
 * `crypto.randomUUID()` is v4, which sorts randomly and fragments the SQLite B-tree on insert;
 * for append-heavy tables like `attempt` and `event_log` that matters.
 */
export function newUuidV7(nowMs: number = Date.now()): string {
  webCrypto.getRandomValues(scratch);
  const ts = BigInt(nowMs);
  scratch[0] = Number((ts >> 40n) & 0xffn);
  scratch[1] = Number((ts >> 32n) & 0xffn);
  scratch[2] = Number((ts >> 24n) & 0xffn);
  scratch[3] = Number((ts >> 16n) & 0xffn);
  scratch[4] = Number((ts >> 8n) & 0xffn);
  scratch[5] = Number(ts & 0xffn);
  scratch[6] = (scratch[6]! & 0x0f) | 0x70; // version 7
  scratch[8] = (scratch[8]! & 0x3f) | 0x80; // variant 10
  const hex = Buffer.from(scratch).toString('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/** Extract the millisecond timestamp embedded in a UUIDv7, or null if it is not a v7. */
export function uuidV7Timestamp(id: string): number | null {
  if (!UUID_V7_RE.test(id)) return null;
  return Number(BigInt(`0x${id.replace(/-/g, '').slice(0, 12)}`));
}

export function newId<B extends string>(nowMs?: number): Brand<string, B> {
  return newUuidV7(nowMs) as Brand<string, B>;
}

/** Escape hatch for adapting external strings; use only at trust boundaries. */
export function asId<B extends string>(raw: string): Brand<string, B> {
  return raw as Brand<string, B>;
}

export function idSchema<B extends string>(): z.ZodType<Brand<string, B>> {
  return z.string().regex(UUID_ANY_RE, 'must be a UUID') as unknown as z.ZodType<Brand<string, B>>;
}

export const isUuid = (v: string): boolean => UUID_ANY_RE.test(v);
export const randomUUID = (): string => webCrypto.randomUUID();

// --- the identifier set ----------------------------------------------------

export type StudentId = Brand<string, 'StudentId'>;
export type InstitutionId = Brand<string, 'InstitutionId'>;
export type TermId = Brand<string, 'TermId'>;
export type CalendarEventId = Brand<string, 'CalendarEventId'>;
export type LocationId = Brand<string, 'LocationId'>;

export type CourseId = Brand<string, 'CourseId'>;
export type OutcomeId = Brand<string, 'OutcomeId'>;
export type SyllabusTopicId = Brand<string, 'SyllabusTopicId'>;
export type AssessmentId = Brand<string, 'AssessmentId'>;
export type GradeId = Brand<string, 'GradeId'>;
export type ClassMeetingId = Brand<string, 'ClassMeetingId'>;
export type ResourceId = Brand<string, 'ResourceId'>;

export type SourceId = Brand<string, 'SourceId'>;
export type TrustSignalId = Brand<string, 'TrustSignalId'>;
export type ApprovalId = Brand<string, 'ApprovalId'>;
export type DocumentId = Brand<string, 'DocumentId'>;
export type PageId = Brand<string, 'PageId'>;
export type ChunkId = Brand<string, 'ChunkId'>;
export type OcrResultId = Brand<string, 'OcrResultId'>;
export type MediaAssetId = Brand<string, 'MediaAssetId'>;
export type EmbeddingId = Brand<string, 'EmbeddingId'>;
export type FactId = Brand<string, 'FactId'>;
export type ConflictId = Brand<string, 'ConflictId'>;

export type NodeId = Brand<string, 'NodeId'>;
export type EdgeId = Brand<string, 'EdgeId'>;

export type MasteryId = Brand<string, 'MasteryId'>;
export type SnapshotId = Brand<string, 'SnapshotId'>;
export type TierId = Brand<string, 'TierId'>;
export type ErrorRecordId = Brand<string, 'ErrorRecordId'>;
export type ErrorPatternId = Brand<string, 'ErrorPatternId'>;
export type RepairPlanId = Brand<string, 'RepairPlanId'>;
export type RepairStepId = Brand<string, 'RepairStepId'>;

export type QuestionId = Brand<string, 'QuestionId'>;
export type OptionId = Brand<string, 'OptionId'>;
export type AttemptId = Brand<string, 'AttemptId'>;
export type AttemptStepId = Brand<string, 'AttemptStepId'>;
export type SraItemId = Brand<string, 'SraItemId'>;
export type SraReviewId = Brand<string, 'SraReviewId'>;

export type TaskId = Brand<string, 'TaskId'>;
export type MissionId = Brand<string, 'MissionId'>;
export type AcademicStateId = Brand<string, 'AcademicStateId'>;

export type BlueprintId = Brand<string, 'BlueprintId'>;
export type ExamSessionId = Brand<string, 'ExamSessionId'>;
export type ExamQuestionId = Brand<string, 'ExamQuestionId'>;
export type ExamAnalysisId = Brand<string, 'ExamAnalysisId'>;
export type ReadinessId = Brand<string, 'ReadinessId'>;

export type MethodId = Brand<string, 'MethodId'>;
export type TrialId = Brand<string, 'TrialId'>;
export type EffectivenessId = Brand<string, 'EffectivenessId'>;

export type XpEntryId = Brand<string, 'XpEntryId'>;
export type AchievementId = Brand<string, 'AchievementId'>;
export type AchievementStateId = Brand<string, 'AchievementStateId'>;
export type StreakId = Brand<string, 'StreakId'>;
export type QuestId = Brand<string, 'QuestId'>;
export type BossId = Brand<string, 'BossId'>;
export type BossPhaseId = Brand<string, 'BossPhaseId'>;
export type UnlockableId = Brand<string, 'UnlockableId'>;
export type CompanionId = Brand<string, 'CompanionId'>;

export type NotificationId = Brand<string, 'NotificationId'>;
export type ReminderId = Brand<string, 'ReminderId'>;
export type AlarmId = Brand<string, 'AlarmId'>;
export type TravelPlanId = Brand<string, 'TravelPlanId'>;
export type FocusSessionId = Brand<string, 'FocusSessionId'>;

export type HardwareProfileId = Brand<string, 'HardwareProfileId'>;
export type ModelId = Brand<string, 'ModelId'>;
export type BenchmarkId = Brand<string, 'BenchmarkId'>;
export type ProviderConfigId = Brand<string, 'ProviderConfigId'>;
export type AiJobId = Brand<string, 'AiJobId'>;
export type AiCallId = Brand<string, 'AiCallId'>;
export type AiDecisionId = Brand<string, 'AiDecisionId'>;
export type EventId = Brand<string, 'EventId'>;
export type VersionId = Brand<string, 'VersionId'>;
export type BackupId = Brand<string, 'BackupId'>;
