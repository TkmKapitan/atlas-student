/**
 * Nothing the unattended core runs may show a window.
 *
 * This is a structural test rather than a behavioural one, and deliberately so: the failure it
 * guards against cannot be observed from inside a test process. Node's `child_process` hides no
 * console window unless it is told to, so every `git` the ten-minute backup runs — fetch, reset,
 * add, diff, commit, push — popped a black rectangle onto the taskbar and took it away again.
 * A user would reasonably ask "why does ATLAS keep opening and closing cmd in the background", and
 * the honest reading of that is not "a cosmetic issue": a program that flashes consoles at
 * intervals looks like something that should be removed from the machine.
 *
 * Every test in this suite passed while it was happening, because a hidden window and a visible
 * one behave identically to the process that spawned them. So the check is on the source: any
 * child process started from code that runs unattended has to say `windowsHide`.
 */

import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO = resolve(fileURLToPath(import.meta.url), '..', '..', '..', '..');

/**
 * Where code runs with no console of its own.
 *
 * The CLIs a person types are excluded on purpose — `pnpm sync` already has a terminal, and a
 * child process appearing in it is not a surprise.
 */
const UNATTENDED = [
  'packages/sync/src',
  'tools/atlas-run/src',
  'packages/services/src',
  'packages/server/src',
];

/**
 * Every call that starts a process.
 *
 * The name must not be preceded by a dot, or `NAME_RE.exec(file)` and `store.db.exec(sql)` are
 * reported as spawning processes — which is how a check like this ends up being switched off
 * rather than fixed. Only files that import `node:child_process` are scanned at all.
 */
const SPAWNERS = /(?<![.\w])(execFileSync|execSync|spawnSync|spawn|execFile|exec)\s*\(/g;

const startsProcesses = (source: string): boolean => /from\s+'node:child_process'/.test(source);

function sourceFiles(dir: string): string[] {
  const root = join(REPO, dir);
  const out: string[] = [];
  const walk = (at: string): void => {
    for (const entry of readdirSync(at)) {
      const path = join(at, entry);
      if (statSync(path).isDirectory()) {
        walk(path);
        continue;
      }
      if (!entry.endsWith('.ts') || entry.endsWith('.spec.ts')) continue;
      out.push(path);
    }
  };
  walk(root);
  return out;
}

describe('the unattended core', () => {
  it('starts no child process that could show a console window', () => {
    const offenders: string[] = [];

    for (const dir of UNATTENDED) {
      for (const file of sourceFiles(dir)) {
        const source = readFileSync(file, 'utf8');
        if (!startsProcesses(source)) continue;

        for (const match of source.matchAll(SPAWNERS)) {
          // The call and whatever follows it: enough to contain the options object, and cheap.
          const call = source.slice(match.index, match.index + 900);
          const closed = call.indexOf(');');
          const body = closed === -1 ? call : call.slice(0, closed);

          if (!body.includes('windowsHide')) {
            const line = source.slice(0, match.index).split('\n').length;
            offenders.push(`${file.slice(REPO.length + 1)}:${line} — ${match[1]}`);
          }
        }
      }
    }

    expect(offenders, `these start a process without windowsHide:\n${offenders.join('\n')}`).toEqual(
      [],
    );
  });

  it('is looking at code that actually exists, so a passing run means something', () => {
    // A scanner that silently found no files would pass for ever. This is the check on the check.
    const scanned = UNATTENDED.flatMap((dir) => sourceFiles(dir));
    expect(scanned.length).toBeGreaterThan(20);

    const spawning = scanned.filter((file) => startsProcesses(readFileSync(file, 'utf8')));
    expect(spawning.length).toBeGreaterThan(0);
  });
});
