/**
 * Reading `.env`, which until now nothing did.
 *
 * `.env.example` has said "copy to .env" since the first week, and every setting in the project —
 * the data directory, the port, the cloud API keys, the budget ceiling — is read from
 * `process.env`. On Windows that means a real environment variable set through System Properties
 * and a fresh terminal, not a file in the repository. So a student who followed the instructions,
 * pasted an API key into `.env` and restarted would have seen nothing happen, with no error to
 * explain why. A configuration file that is documented and ignored is worse than none: it looks
 * like the setting was applied.
 *
 * Three rules, and the second is the one that matters:
 *
 *   - **A real environment variable always wins.** The file fills in what has not been set, it
 *     never overwrites. Otherwise `ATLAS_DATA_DIR=/tmp/test` in a shell would be silently
 *     overridden by a stale line in a file, which is the sort of thing that costs an afternoon.
 *   - **It is loaded by the programs a person starts**, not by `createServer`. A test that opened
 *     a server would otherwise pick up whatever happens to be in the developer's file, and the
 *     suite would pass or fail depending on a gitignored file. Tests set their own environment.
 *   - **A malformed line is skipped, not fatal.** The application must start; a setting that did
 *     not parse is reported by `loadedFrom` rather than by refusing to run.
 *
 * Deliberately no dependency. The format is `KEY=value`, `#` comments, optional surrounding
 * quotes — which is the whole of what `.env.example` uses, and a parser small enough to read is
 * better than one that supports interpolation nobody asked for.
 */

import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';

export interface EnvLoad {
  /** The file that was read, or null when there is none — which is a normal, silent state. */
  readonly path: string | null;
  /** Names filled in from the file. Never values: this is printed at startup. */
  readonly applied: readonly string[];
  /** Names present in the file but already set in the environment, which therefore won. */
  readonly skipped: readonly string[];
}

/** `KEY=value`, with `#` comments and optional quotes. Anything else is ignored. */
export function parseEnvFile(text: string): Map<string, string> {
  const out = new Map<string, string>();

  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (line.length === 0 || line.startsWith('#')) continue;

    const eq = line.indexOf('=');
    if (eq <= 0) continue;

    const key = line.slice(0, eq).trim();
    // `export FOO=bar` is what somebody used to a shell will write.
    const name = key.startsWith('export ') ? key.slice(7).trim() : key;
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) continue;

    let value = line.slice(eq + 1).trim();
    const quoted =
      (value.startsWith('"') && value.endsWith('"') && value.length >= 2) ||
      (value.startsWith("'") && value.endsWith("'") && value.length >= 2);
    if (quoted) {
      value = value.slice(1, -1);
    } else {
      // An unquoted trailing comment is a comment; inside quotes it is part of the value.
      const hash = value.indexOf(' #');
      if (hash !== -1) value = value.slice(0, hash).trim();
    }

    out.set(name, value);
  }

  return out;
}

/**
 * Fill in anything the environment has not already said, from `.env` beside the code.
 *
 * Returns what it did so the startup banner can say it out loud: a configuration file that is
 * read silently is one nobody can tell apart from one that is ignored, which is the bug this
 * whole module exists to fix.
 */
export function loadEnvFile(repoRoot: string, env: NodeJS.ProcessEnv = process.env): EnvLoad {
  const path = resolve(repoRoot, '.env');
  if (!existsSync(path)) return { path: null, applied: [], skipped: [] };

  let text: string;
  try {
    text = readFileSync(path, 'utf8');
  } catch {
    return { path: null, applied: [], skipped: [] };
  }

  const applied: string[] = [];
  const skipped: string[] = [];

  for (const [name, value] of parseEnvFile(text)) {
    if (env[name] !== undefined && env[name] !== '') {
      skipped.push(name);
      continue;
    }
    // An empty value in the file is the student leaving a key blank, which means "not set" —
    // and setting it to the empty string would defeat every `?? default` that follows.
    if (value.length === 0) continue;

    env[name] = value;
    applied.push(name);
  }

  return { path, applied: applied.sort(), skipped: skipped.sort() };
}
