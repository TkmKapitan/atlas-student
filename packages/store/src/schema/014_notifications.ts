/**
 * Migration 014 — the two columns that make a notification safe to raise twice.
 *
 * `notification` and `reminder` have been tables since migration 001 and nothing has ever written
 * to either. That is not an oversight worth quietly fixing: until now the system only ever spoke
 * when it was looked at, which means every piece of advice it produced — a review that is due, an
 * exam eight days out with the prerequisites still unmet — was worth exactly as much as the
 * student's habit of opening the application. The whole claim of the system is that it notices
 * things the student would not, and a thing noticed silently was not noticed.
 *
 * Two columns are needed before anything may write here, and both exist to stop the same failure.
 *
 * **`dedupe_key`.** The rules that raise notifications run on a timer, and they are *standing*
 * conditions rather than events: "there are reviews due today" is true at 07:00 and still true at
 * 07:15. A sweep that raised a row each time it looked would produce ninety-six identical lines a
 * day, and an inbox that cries wolf is one nobody opens — at which point the feature is worse than
 * not having it, because it also buries the one alert that mattered. The key is the *identity of
 * the condition* ("reviews due on 2026-09-06"), not of the moment, so the second sweep recognises
 * what the first one said. It is unique only among live rows, so a cleaned-up notification does
 * not silence the same condition forever.
 *
 * **`expires_at`.** A notification is not a letter; most of them are only true for a while. "Leave
 * in ten minutes" delivered at midnight because the laptop was shut is not a late reminder, it is
 * a false statement, and delivering it teaches the student that the times in this application are
 * decoration. Anything past its expiry is dropped with the reason recorded rather than sent late.
 *
 * The index on `(read_at, created_at)` is for the one query the interface runs constantly — the
 * unread count in the header — and it is worth an index precisely because it is asked on every
 * poll rather than when somebody opens a screen.
 */

export const MIGRATION_014 = {
  version: 14,
  name: 'notifications',
  sql: /* sql */ `
-- The identity of the condition that raised this, so the same condition is stated once.
ALTER TABLE notification ADD COLUMN dedupe_key TEXT;

-- After this, the statement is no longer true and must not be delivered.
ALTER TABLE notification ADD COLUMN expires_at TEXT;

CREATE UNIQUE INDEX ux_notification_dedupe ON notification (dedupe_key)
  WHERE dedupe_key IS NOT NULL AND deleted_at IS NULL;

CREATE INDEX ix_notification_unread ON notification (read_at, created_at);
CREATE INDEX ix_notification_expiry ON notification (expires_at) WHERE sent_at IS NULL;
`,
} as const;
