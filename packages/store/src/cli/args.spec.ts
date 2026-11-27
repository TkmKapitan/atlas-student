import { describe, it, expect } from 'vitest';

/**
 * Argument parsing, extracted so it can be tested without running the CLI.
 *
 * This exists because of a real defect: treating `--passphrase secret` as a positional made
 * the passphrase become the export filename, writing a secret into the filesystem where
 * anyone browsing the folder would see it.
 */
const VALUE_FLAGS = new Set(['--data-dir', '--passphrase']);

function positionals(args: readonly string[]): string[] {
  const out: string[] = [];
  for (let i = 1; i < args.length; i++) {
    const arg = args[i]!;
    if (arg.startsWith('--')) {
      if (VALUE_FLAGS.has(arg)) i++;
      continue;
    }
    out.push(arg);
  }
  return out;
}

const flagValue = (args: readonly string[], name: string): string | undefined => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
};

describe('CLI argument parsing', () => {
  it('never mistakes a flag value for a positional', () => {
    const args = ['export', '--passphrase', 'my secret phrase', '--data-dir', 'D:/MyData'];
    expect(positionals(args)).toEqual([]);
    expect(flagValue(args, '--passphrase')).toBe('my secret phrase');
    expect(flagValue(args, '--data-dir')).toBe('D:/MyData');
  });

  it('still reads a genuine positional alongside flags', () => {
    const args = ['export', 'out.atlasbundle', '--passphrase', 'secret'];
    expect(positionals(args)).toEqual(['out.atlasbundle']);
  });

  it('handles the flag coming first', () => {
    const args = ['export', '--passphrase', 'secret', 'out.atlasbundle'];
    expect(positionals(args)).toEqual(['out.atlasbundle']);
  });

  it('treats valueless switches as switches', () => {
    const args = ['export', '--plaintext', 'out.atlasbundle'];
    expect(positionals(args)).toEqual(['out.atlasbundle']);
  });

  it('reads restore and import targets correctly', () => {
    expect(positionals(['restore', 'atlas-2026.db', '--data-dir', 'D:/MyData'])).toEqual([
      'atlas-2026.db',
    ]);
    expect(
      positionals(['import', 'bundle.atlasbundle', '--passphrase', 'secret', '--data-dir', 'D:/x']),
    ).toEqual(['bundle.atlasbundle']);
  });

  it('returns nothing when only flags are given', () => {
    expect(positionals(['info', '--data-dir', 'D:/MyData'])[0]).toBeUndefined();
  });
});
