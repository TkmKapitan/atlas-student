/**
 * Tests for the configuration file that was documented for weeks and read by nothing.
 *
 * The important one is precedence: a file must never overrule a variable somebody set on purpose,
 * because the moment it does, a stale line in a gitignored file starts deciding where the database
 * lives.
 */

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadEnvFile, parseEnvFile } from './env.ts';

let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'atlas-env-'));
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

const write = (text: string): void => writeFileSync(join(dir, '.env'), text, 'utf8');

describe('parsing', () => {
  it('reads plain assignments', () => {
    const parsed = parseEnvFile('ATLAS_PORT=4317\nATLAS_BIND=0.0.0.0');
    expect(parsed.get('ATLAS_PORT')).toBe('4317');
    expect(parsed.get('ATLAS_BIND')).toBe('0.0.0.0');
  });

  it('ignores comments and blank lines', () => {
    const parsed = parseEnvFile('# a comment\n\n  # indented\nA=1\n');
    expect([...parsed.keys()]).toEqual(['A']);
  });

  it('strips a trailing comment but keeps a hash inside a value', () => {
    const parsed = parseEnvFile('A=1 # why\nB="pass#word"');
    expect(parsed.get('A')).toBe('1');
    expect(parsed.get('B')).toBe('pass#word');
  });

  it('keeps whitespace and equals signs inside a quoted value', () => {
    // Base64 and API keys both end in `=`, and a naive split would lose it.
    const parsed = parseEnvFile('KEY="sk-abc=="\nPATH_LIKE="C:\\Program Files\\x"');
    expect(parsed.get('KEY')).toBe('sk-abc==');
    expect(parsed.get('PATH_LIKE')).toBe('C:\\Program Files\\x');
  });

  it('accepts a line written the way a shell would', () => {
    expect(parseEnvFile('export ATLAS_PORT=5000').get('ATLAS_PORT')).toBe('5000');
  });

  it('skips a malformed line rather than throwing', () => {
    const parsed = parseEnvFile('this is not a setting\n=novalue\n1BAD=x\nGOOD=y');
    expect([...parsed.keys()]).toEqual(['GOOD']);
  });
});

describe('applying it', () => {
  it('fills in what the environment has not said', () => {
    write('ATLAS_PORT=4400\nOPENAI_API_KEY=sk-test');
    const env: NodeJS.ProcessEnv = {};

    const result = loadEnvFile(dir, env);

    expect(env.ATLAS_PORT).toBe('4400');
    expect(env.OPENAI_API_KEY).toBe('sk-test');
    expect(result.applied).toEqual(['ATLAS_PORT', 'OPENAI_API_KEY']);
    expect(result.path).toContain('.env');
  });

  it('never overrules a variable that was already set', () => {
    // The whole reason this is not a one-line `process.loadEnvFile()`.
    write('ATLAS_DATA_DIR=C:/from-the-file');
    const env: NodeJS.ProcessEnv = { ATLAS_DATA_DIR: 'C:/from-the-shell' };

    const result = loadEnvFile(dir, env);

    expect(env.ATLAS_DATA_DIR).toBe('C:/from-the-shell');
    expect(result.skipped).toEqual(['ATLAS_DATA_DIR']);
    expect(result.applied).toEqual([]);
  });

  it('treats a blank value as "not set" rather than as the empty string', () => {
    // `.env.example` ships `OPENAI_API_KEY=` blank. Setting it to '' would make every
    // `?? fallback` downstream see a value that is present and useless.
    write('OPENAI_API_KEY=\nANTHROPIC_API_KEY=');
    const env: NodeJS.ProcessEnv = {};

    loadEnvFile(dir, env);

    expect(env.OPENAI_API_KEY).toBeUndefined();
    expect(env.ANTHROPIC_API_KEY).toBeUndefined();
  });

  it('says nothing at all when there is no file, which is the normal case', () => {
    const result = loadEnvFile(dir, {});
    expect(result).toEqual({ path: null, applied: [], skipped: [] });
  });

  it('reports names, never values', () => {
    // This is printed at startup, and a key echoed to a console ends up in a screenshot.
    write('OPENAI_API_KEY=sk-secret-value');
    const result = loadEnvFile(dir, {});
    expect(JSON.stringify(result)).not.toContain('sk-secret-value');
  });
});
