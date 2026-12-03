/**
 * Egress policy (ARCHITECTURE §7).
 *
 * Before any payload leaves this machine it passes through here. The rule the whole design
 * rests on: a task that *needs* blocked data to work is simply not cloud-eligible — it runs
 * locally or it does not run. There is no "redact it a bit and send it anyway" path, because
 * that is how a study tool ends up uploading where a student lives.
 *
 * Local providers skip redaction entirely: the data is already on the machine it came from,
 * and stripping the student's own name from a prompt sent to their own GPU would only make
 * the model worse at helping them.
 */

import type { DataSensitivity } from '@atlas/contracts';

export interface DataPolicy {
  /** Sensitivity classes this provider is permitted to receive. */
  readonly allow: readonly DataSensitivity[];
}

/**
 * Default cloud policy. Coursework and the student's own answers may go out — that is the
 * actual academic material a model needs to be useful. Identity, schedule/location and the
 * learning history stay home.
 */
export const DEFAULT_CLOUD_POLICY: DataPolicy = {
  allow: ['coursework', 'student_response'],
};

/** Local providers may see everything; it never leaves the device. */
export const LOCAL_POLICY: DataPolicy = {
  allow: [
    'coursework',
    'student_response',
    'personal_identity',
    'schedule_location',
    'learning_history',
  ],
};

export interface PolicyDecision {
  readonly allowed: boolean;
  readonly blocked: readonly DataSensitivity[];
  readonly reason: string;
}

export function checkPolicy(
  policy: DataPolicy,
  required: readonly DataSensitivity[],
): PolicyDecision {
  const allow = new Set(policy.allow);
  const blocked = required.filter((s) => !allow.has(s));
  return {
    allowed: blocked.length === 0,
    blocked,
    reason: blocked.length
      ? `payload contains ${blocked.join(', ')}, which this provider may not receive`
      : 'payload is within the provider data policy',
  };
}

// --- text scrubbing ---------------------------------------------------------

export interface Pseudonyms {
  /** Stable per-session mapping, so the model still sees a consistent "person". */
  readonly map: ReadonlyMap<string, string>;
}

/**
 * Replace known identifying strings with stable pseudonyms.
 *
 * This is defence in depth, not the primary control — the primary control is `checkPolicy`
 * refusing the dispatch. Scrubbing exists because a student's name can leak incidentally into
 * coursework text (a header on a scanned assignment, say) that is otherwise perfectly fine
 * to send.
 */
export function scrub(
  text: string,
  identifiers: readonly string[],
): { text: string; pseudonyms: Pseudonyms; replaced: number } {
  const map = new Map<string, string>();
  let out = text;
  let replaced = 0;

  // Longest first, so "Ada Lovelace" is replaced before "Ada".
  const sorted = [...new Set(identifiers.filter((s) => s.trim().length >= 3))].sort(
    (a, b) => b.length - a.length,
  );

  sorted.forEach((id, i) => {
    const token = `[PERSON_${i + 1}]`;
    const pattern = new RegExp(escapeRegExp(id), 'gi');
    const before = out;
    out = out.replace(pattern, token);
    if (out !== before) {
      map.set(id, token);
      replaced++;
    }
  });

  const emails = out.match(EMAIL_RE)?.length ?? 0;
  out = out.replace(EMAIL_RE, '[EMAIL]');

  return { text: out, pseudonyms: { map }, replaced: replaced + emails };
}

// Bounded (a local part is at most 64 characters, a label 63): unbounded, a long run of "+" or
// "." with no "@" — dot leaders in a contents page — took quadratic time.
const EMAIL_RE = /[\w.+-]{1,64}@[\w-]{1,63}\.[\w.-]{1,190}/g;

const escapeRegExp = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
