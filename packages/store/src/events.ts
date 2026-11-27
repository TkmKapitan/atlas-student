/**
 * The event log — the append-only spine of the student model.
 *
 * The invariant this file exists to guarantee: **no student-data write happens without an
 * event**. That is not achieved by asking developers to remember; it is achieved by making
 * the event emitter the write path. Repositories cannot insert, update or delete except
 * through `EventWriter.mutate`, which writes the row and the event in one transaction.
 *
 * `repository.spec.ts` proves it empirically by exercising every repository and asserting the
 * event count moves in lockstep.
 */

import {
  newId,
  instant,
  type Actor,
  type IsoInstant,
  type EventId,
} from '@atlas/contracts';
import type { Db, SqlValue } from './db.ts';
import { DATA_CLASS, NEVER_EXPORTED } from './schema/data-class.ts';

export interface AtlasEvent {
  readonly seq: number;
  readonly id: EventId;
  readonly actor: Actor;
  readonly eventKind: string;
  readonly entityKind: string;
  readonly entityId: string;
  readonly payload: Record<string, unknown>;
  readonly occurredAt: IsoInstant;
}

export interface MutationContext {
  readonly actor: Actor;
  readonly now: IsoInstant;
  /** Set when an AI task caused this change; links the event to its `ai_decision`. */
  readonly aiDecisionId?: string;
}

export class EventWriter {
  readonly #db: Db;

  constructor(db: Db) {
    this.#db = db;
  }

  private get db(): Db {
    return this.#db;
  }

  /**
   * Perform a mutation and record it atomically.
   *
   * `write` returns the payload describing what changed. If it throws, the transaction rolls
   * back and no event is recorded — so the log can never claim a change that did not happen,
   * and a change can never happen without the log.
   */
  mutate<T>(
    ctx: MutationContext,
    spec: {
      eventKind: string;
      entityKind: string;
      entityId: string;
      payload?: Record<string, unknown>;
      /** Full row snapshot, stored for identity-class tables so nothing is unrecoverable. */
      snapshot?: Record<string, unknown>;
      version?: number;
    },
    write: () => T,
  ): T {
    return this.db.transaction(() => {
      const result = write();
      const seq = this.append(ctx, spec);
      // Never for a table that must not leave the machine: a paired phone's row is the link's key,
      // and a snapshot of it in the history would travel wherever the history does.
      if (spec.snapshot && DATA_CLASS[spec.entityKind] === 'identity' && !NEVER_EXPORTED.has(spec.entityKind)) {
        this.snapshot(spec.entityKind, spec.entityId, spec.version ?? 1, spec.snapshot, seq, ctx.now);
      }
      return result;
    });
  }

  append(
    ctx: MutationContext,
    spec: {
      eventKind: string;
      entityKind: string;
      entityId: string;
      payload?: Record<string, unknown>;
    },
  ): number {
    const payload = ctx.aiDecisionId
      ? { ...(spec.payload ?? {}), aiDecisionId: ctx.aiDecisionId }
      : (spec.payload ?? {});
    const r = this.db.run(
      `INSERT INTO event_log (id, actor, event_kind, entity_kind, entity_id, payload_json, occurred_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      [
        newId<'EventId'>(),
        ctx.actor,
        spec.eventKind,
        spec.entityKind,
        spec.entityId,
        JSON.stringify(payload),
        ctx.now,
      ],
    );
    return r.lastInsertRowid;
  }

  private snapshot(
    entityKind: string,
    entityId: string,
    version: number,
    snapshot: Record<string, unknown>,
    eventSeq: number,
    now: IsoInstant,
  ): void {
    this.db.run(
      `INSERT OR REPLACE INTO entity_version
         (id, entity_kind, entity_id, version, snapshot_json, event_seq, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      [
        newId<'VersionId'>(),
        entityKind,
        entityId,
        version,
        JSON.stringify(snapshot),
        eventSeq,
        now,
      ],
    );
  }

  // --- reading -------------------------------------------------------------

  head(): number {
    return this.db.pluck<number>('SELECT COALESCE(MAX(seq), 0) AS s FROM event_log') ?? 0;
  }

  count(): number {
    return this.db.pluck<number>('SELECT COUNT(*) AS c FROM event_log') ?? 0;
  }

  forEntity(entityKind: string, entityId: string): AtlasEvent[] {
    return this.db
      .all<Record<string, SqlValue>>(
        `SELECT * FROM event_log WHERE entity_kind = ? AND entity_id = ? ORDER BY seq`,
        [entityKind, entityId],
      )
      .map(toEvent);
  }

  since(seq: number, limit = 500): AtlasEvent[] {
    return this.db
      .all<Record<string, SqlValue>>(
        `SELECT * FROM event_log WHERE seq > ? ORDER BY seq LIMIT ?`,
        [seq, limit],
      )
      .map(toEvent);
  }

  /** Previous versions of an identity-class row, newest first. */
  versions(entityKind: string, entityId: string): { version: number; snapshot: unknown }[] {
    return this.db
      .all<{ version: number; snapshot_json: string }>(
        `SELECT version, snapshot_json FROM entity_version
          WHERE entity_kind = ? AND entity_id = ? ORDER BY version DESC`,
        [entityKind, entityId],
      )
      .map((r) => ({ version: r.version, snapshot: JSON.parse(r.snapshot_json) as unknown }));
  }
}

function toEvent(r: Record<string, SqlValue>): AtlasEvent {
  return {
    seq: Number(r.seq),
    id: String(r.id) as EventId,
    actor: String(r.actor) as Actor,
    eventKind: String(r.event_kind),
    entityKind: String(r.entity_kind),
    entityId: String(r.entity_id),
    payload: JSON.parse(String(r.payload_json)) as Record<string, unknown>,
    occurredAt: String(r.occurred_at) as IsoInstant,
  };
}

export const systemContext = (now?: IsoInstant): MutationContext => ({
  actor: 'system',
  now: now ?? instant(Date.now()),
});

export const studentContext = (now?: IsoInstant): MutationContext => ({
  actor: 'student',
  now: now ?? instant(Date.now()),
});

export const aiContext = (aiDecisionId: string, now?: IsoInstant): MutationContext => ({
  actor: 'ai',
  now: now ?? instant(Date.now()),
  aiDecisionId,
});
