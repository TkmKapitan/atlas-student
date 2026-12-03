/**
 * Secrets the application has to keep and the database must not: API keys for AI endpoints.
 *
 * A table holds a reference ("secret:ai.endpoint.…"), never the secret itself (§57). The secrets
 * live in one file beside the database, sealed under the data key with AES-256-GCM, so:
 *
 *   - a copied data folder without its key gives nothing, as for the database;
 *   - an export, a sync batch or a backup of the database never carries a key, because none of
 *     them reads this file;
 *   - a key is never shown again once saved — the screens learn only whether one is set.
 *
 * In memory (tests, a database at `:memory:`) the secrets are kept in memory and vanish with it.
 */

import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { existsSync, readFileSync, renameSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { ok, err, atlasError, type Result, type AtlasError } from '@atlas/contracts';

export const SECRETS_FILE = 'secrets.enc';
const MAGIC = Buffer.from('ATLS\u0001', 'latin1');
const AAD = Buffer.from('atlas-secrets-v1', 'utf8');
const MAX_SECRETS = 64;
const MAX_VALUE = 4096;
const NAME = /^[a-z0-9][a-z0-9._-]{0,80}$/;

export class SecretStore {
  readonly #path: string | null;
  readonly #key: Buffer | null;
  #memory = new Map<string, string>();
  #loaded = false;

  constructor(dataDir: string | null, key: Buffer | null) {
    this.#path = dataDir !== null && key !== null ? join(dataDir, SECRETS_FILE) : null;
    this.#key = key;
  }

  #load(): Map<string, string> {
    if (this.#loaded || this.#path === null || this.#key === null) return this.#memory;
    this.#loaded = true;
    if (!existsSync(this.#path)) return this.#memory;
    const stored = readFileSync(this.#path);
    if (stored.length < MAGIC.length + 28 || !stored.subarray(0, MAGIC.length).equals(MAGIC)) {
      throw new Error('the secrets file is not one ATLAS wrote');
    }
    const iv = stored.subarray(MAGIC.length, MAGIC.length + 12);
    const tag = stored.subarray(stored.length - 16);
    const decipher = createDecipheriv('aes-256-gcm', this.#key, iv, { authTagLength: 16 });
    decipher.setAAD(AAD);
    decipher.setAuthTag(tag);
    const plain = Buffer.concat([decipher.update(stored.subarray(MAGIC.length + 12, stored.length - 16)), decipher.final()]);
    const parsed = JSON.parse(plain.toString('utf8')) as Record<string, unknown>;
    for (const [name, value] of Object.entries(parsed)) if (typeof value === 'string') this.#memory.set(name, value);
    return this.#memory;
  }

  #save(): void {
    if (this.#path === null || this.#key === null) return;
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', this.#key, iv, { authTagLength: 16 });
    cipher.setAAD(AAD);
    const body = Buffer.concat([cipher.update(JSON.stringify(Object.fromEntries(this.#memory)), 'utf8'), cipher.final()]);
    // Written beside, then moved over: a crash mid-write leaves the old file, never half a file.
    const temp = `${this.#path}.tmp`;
    writeFileSync(temp, Buffer.concat([MAGIC, iv, body, cipher.getAuthTag()]), { mode: 0o600 });
    renameSync(temp, this.#path);
  }

  get(name: string): string | null {
    try {
      return this.#load().get(name) ?? null;
    } catch {
      return null;
    }
  }

  has(name: string): boolean {
    return this.get(name) !== null;
  }

  set(name: string, value: string): Result<true, AtlasError> {
    if (!NAME.test(name)) return err(atlasError('validation_failed', 'that is not a secret name ATLAS uses'));
    if (value.length === 0 || value.length > MAX_VALUE) return err(atlasError('validation_failed', 'the secret is empty or too long'));
    try {
      const all = this.#load();
      if (!all.has(name) && all.size >= MAX_SECRETS) return err(atlasError('validation_failed', 'too many secrets are stored'));
      all.set(name, value);
      this.#save();
      return ok(true);
    } catch (e) {
      return err(atlasError('storage_failure', 'could not keep the secret', { cause: e }));
    }
  }

  delete(name: string): void {
    try {
      const all = this.#load();
      if (!all.delete(name)) return;
      if (all.size === 0 && this.#path !== null && existsSync(this.#path)) rmSync(this.#path, { force: true });
      else this.#save();
    } catch {
      /* a secret that cannot be read cannot be leaked either; the next save rewrites the file */
    }
  }
}
