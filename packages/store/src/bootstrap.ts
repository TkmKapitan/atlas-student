/**
 * Store startup.
 *
 * `Store.open` is deliberately narrow — it opens and migrates. This is the layer that adds the
 * operational behaviour a real launch needs: take today's automatic backup, prune old ones,
 * and report what happened.
 *
 * It lives in its own module so `store.ts` never imports `backup.ts`, which would be a cycle
 * (backup needs the Store type). The application calls `openAtlas`; tests that want a bare
 * store still call `Store.open` directly.
 */

import { isErr, ok, type Result, type AtlasError } from '@atlas/contracts';
import { Store, type StoreOptions } from './store.ts';
import { maybeAutoBackup, type BackupInfo } from './backup.ts';

export interface OpenOptions extends StoreOptions {
  /** Set false for short-lived tooling that should not touch the backup rotation. */
  readonly autoBackup?: boolean;
}

export interface OpenResult {
  readonly store: Store;
  /** The snapshot taken on this launch, if one was due. */
  readonly backup: BackupInfo | null;
  /** Non-fatal problems worth surfacing — a failed backup must not block studying. */
  readonly warnings: readonly string[];
}

export function openAtlas(options: OpenOptions = {}): Result<OpenResult, AtlasError> {
  const opened = Store.open(options);
  if (isErr(opened)) return opened;

  const store = opened.value;
  const warnings: string[] = [];
  let backup: BackupInfo | null = null;

  if (options.autoBackup !== false && options.dbPath !== ':memory:') {
    const result = maybeAutoBackup(store);
    if (isErr(result)) {
      // A failed backup is a warning, not a failure. Refusing to let the student study
      // because a snapshot could not be written would be the wrong trade — but saying
      // nothing would be worse, because they would assume they are protected.
      warnings.push(`automatic backup failed: ${result.error.message}`);
    } else {
      backup = result.value;
    }
  }

  return ok({ store, backup, warnings });
}
