/**
 * Recently deleted: whatever the student removed, brought back.
 *
 * Nothing the student removes is erased: a course, a file, a note or a card is marked deleted and
 * kept (the store's soft delete), and the change is written to the event log. This reads that log
 * back as a list of removals the student made, newest first, and undoes one on request.
 *
 * One removal can take several rows with it — a file and the topic links that pointed at it, a
 * capture and its page — and they were all written at the same instant by the same request. They
 * are one entry here and come back together.
 *
 * Only what the student deletes from the screens is listed. A paired phone, an AI key, a
 * notification or a row ATLAS replaced on its own is not: bringing a revoked phone back would
 * undo a security decision, and a replaced row would come back as a duplicate.
 */

import { atlasError, err, ok, type AtlasError, type Result } from '@atlas/contracts';
import { studentContext } from '@atlas/store';
import type { AtlasApp } from './app.ts';

/** Tables whose removal is the student's own, from a screen, and safe to undo. */
const RESTORABLE: Readonly<Record<string, string>> = {
  course: 'course',
  academic_term: 'semester',
  institution: 'university',
  document: 'file',
  capture: 'photo',
  note: 'note',
  note_anchor: 'note link',
  card: 'card',
  assessment: 'exam',
  class_meeting: 'class',
  academic_calendar_event: 'calendar day',
  reminder: 'reminder',
  past_question: 'past question',
  campus_location: 'place',
  topic_material: 'topic material',
  instructor_insight: 'note on the lecturer',
  exam_prediction: 'exam guess',
  transit_stop_watch: 'stop',
};

/** Removals ATLAS made on its own, tidying or replacing: not the student's, not listed. */
const NOT_THE_STUDENTS = /tidied|written again|read from an upload|replaced/i;

/** How far back the list reaches. Older removals are still kept; they are just not offered. */
export const TRASH_DAYS = 60;
const MAX_ENTRIES = 200;

export interface DeletedItem {
  readonly kind: string;
  readonly id: string;
  readonly label: string;
}

export interface DeletedEntry {
  /** The instant of the removal: what restoring it names. */
  readonly key: string;
  readonly at: string;
  /** What was removed first, by the request: the thing the student pressed Delete on. */
  readonly head: DeletedItem;
  /** How many rows came with it (a file's topic links, a capture's page). */
  readonly more: number;
}

const LABEL_FIELDS = ['title', 'name', 'filename', 'front', 'label', 'question_text', 'text', 'body_md', 'note', 'code', 'kind'];

function labelOf(row: Record<string, unknown> | null, kind: string): string {
  if (!row) return RESTORABLE[kind] ?? kind;
  for (const field of LABEL_FIELDS) {
    const value = row[field];
    if (typeof value === 'string' && value.trim().length > 0) {
      const flat = value.replace(/[#*_`>]+/g, ' ').replace(/\s+/g, ' ').trim();
      return flat.length > 80 ? `${flat.slice(0, 79)}…` : flat;
    }
  }
  return RESTORABLE[kind] ?? kind;
}

interface RemovalRow {
  readonly seq: number;
  readonly entity_kind: string;
  readonly entity_id: string;
  readonly payload_json: string;
  readonly occurred_at: string;
}

function removals(app: AtlasApp, sinceIso: string, at?: string): RemovalRow[] {
  const kinds = Object.keys(RESTORABLE);
  const marks = kinds.map(() => '?').join(', ');
  const rows = app.store.db.all<RemovalRow>(
    `SELECT seq, entity_kind, entity_id, payload_json, occurred_at FROM event_log
      WHERE actor = 'student' AND entity_kind IN (${marks})
        AND event_kind = entity_kind || '.soft_deleted'
        AND occurred_at >= ? ${at ? 'AND occurred_at = ?' : ''}
      ORDER BY seq DESC LIMIT 2000`,
    [...kinds, sinceIso, ...(at ? [at] : [])],
  );
  return rows.filter((r) => {
    try {
      const reason = (JSON.parse(r.payload_json) as { reason?: unknown }).reason;
      return typeof reason !== 'string' || !NOT_THE_STUDENTS.test(reason);
    } catch {
      return true;
    }
  });
}

/**
 * The row, when it is still deleted by this removal: restored since, gone, or deleted again later
 * (removed, brought back, removed again — the later removal is the one that holds it now) is not
 * offered or brought back under this one.
 */
function stillDeleted(app: AtlasApp, r: RemovalRow): Record<string, unknown> | null {
  const row = app.store.repo(r.entity_kind).findById(r.entity_id, { includeDeleted: true }) as Record<string, unknown> | null | undefined;
  if (!row || row.deleted_at === null || row.deleted_at === undefined) return null;
  const later = app.store.db.all<{ seq: number }>(
    `SELECT seq FROM event_log WHERE entity_kind = ? AND entity_id = ? AND event_kind = ? AND seq > ? LIMIT 1`,
    [r.entity_kind, r.entity_id, `${r.entity_kind}.soft_deleted`, r.seq],
  );
  return later.length > 0 ? null : row;
}

/** What the student removed lately, newest first. `since` narrows it (to show an Undo for one just made). */
export function listDeleted(app: AtlasApp, options: { since?: string } = {}): DeletedEntry[] {
  const floor = new Date(Date.parse(app.now) - TRASH_DAYS * 86_400_000).toISOString();
  const since = options.since && Number.isFinite(Date.parse(options.since)) && options.since > floor ? options.since : floor;
  const groups = new Map<string, RemovalRow[]>();
  for (const row of removals(app, since)) {
    const group = groups.get(row.occurred_at);
    if (group) group.push(row);
    else groups.set(row.occurred_at, [row]);
  }
  const out: DeletedEntry[] = [];
  for (const [at, rows] of groups) {
    const live = rows
      .map((r) => ({ r, row: stillDeleted(app, r) }))
      .filter((x) => x.row !== null)
      .sort((a, b) => a.r.seq - b.r.seq);
    const first = live[0];
    if (!first) continue;
    out.push({
      key: at,
      at,
      head: { kind: first.r.entity_kind, id: first.r.entity_id, label: labelOf(first.row, first.r.entity_kind) },
      more: live.length - 1,
    });
    if (out.length >= MAX_ENTRIES) break;
  }
  return out;
}

/** Bring one removal back: every row it took that is still deleted. */
export function restoreDeleted(app: AtlasApp, key: string): Result<{ restored: number; head: DeletedItem | null }, AtlasError> {
  if (typeof key !== 'string' || !Number.isFinite(Date.parse(key))) return err(atlasError('validation_failed', 'invalid removal'));
  const rows = removals(app, key, key).sort((a, b) => a.seq - b.seq);
  if (rows.length === 0) return err(atlasError('not_found', 'nothing removed then to bring back'));
  const ctx = studentContext(app.now);
  let restored = 0;
  let head: DeletedItem | null = null;
  const failed: string[] = [];
  for (const r of rows) {
    const row = stillDeleted(app, r);
    if (!row) continue;
    const back = app.store.repo(r.entity_kind).restore(ctx, r.entity_id);
    if (back.ok) {
      restored += 1;
      head ??= { kind: r.entity_kind, id: r.entity_id, label: labelOf(row, r.entity_kind) };
    } else {
      failed.push(back.error.message);
    }
  }
  if (restored === 0) {
    return failed.length > 0
      ? err(atlasError('conflict', 'it could not be brought back: something in its place has the same name'))
      : err(atlasError('not_found', 'already brought back'));
  }
  return ok({ restored, head });
}
