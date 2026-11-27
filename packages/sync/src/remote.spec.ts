import { describe, it, expect, afterEach } from 'vitest';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { resolveGit, unexpectedEntries } from './remote.ts';

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

describe('the sync repository, as the remote hands it over', () => {
  it('takes only what ATLAS writes there', () => {
    const tree = [
      '100644 blob 1111111111111111111111111111111111111111\tREADME.md',
      '100644 blob 2222222222222222222222222222222222222222\tbatches/0001-abc.atlasbatch',
      '100644 blob 3333333333333333333333333333333333333333\tfiles/9f86d081884c7d65.atlasblob',
    ].join('\n');
    expect(unexpectedEntries(tree)).toEqual([]);
  });

  it('refuses a program, a link, a submodule, or a file anywhere else', () => {
    const tree = [
      '100755 blob 1111111111111111111111111111111111111111\tgit.exe',
      '100644 blob 2222222222222222222222222222222222222222\tbatches/run.cmd',
      '120000 blob 3333333333333333333333333333333333333333\tfiles/link',
      '160000 commit 4444444444444444444444444444444444444444\tbatches/sub',
      '100644 blob 5555555555555555555555555555555555555555\t.gitattributes',
    ].join('\n');
    expect(unexpectedEntries(tree)).toEqual(['git.exe', 'batches/run.cmd', 'files/link', 'batches/sub', '.gitattributes']);
  });
});

describe('finding git', () => {
  it('uses only the absolute entries of the PATH, never the current directory', () => {
    const home = mkdtempSync(join(tmpdir(), 'atlas-git-'));
    dirs.push(home);
    const bin = join(home, 'bin');
    mkdirSync(bin);
    const name = process.platform === 'win32' ? 'git.exe' : 'git';
    writeFileSync(join(bin, name), '');
    // A relative entry (where a planted git would sit) is skipped; the absolute one is used.
    const found = resolveGit({ PATH: ['.', 'relative\\dir', bin].join(process.platform === 'win32' ? ';' : ':') }, process.platform);
    expect(found).toBe(join(bin, name));
  });

  it('takes ATLAS_GIT when it names a file', () => {
    const home = mkdtempSync(join(tmpdir(), 'atlas-git-'));
    dirs.push(home);
    const exe = join(home, 'my-git.exe');
    writeFileSync(exe, '');
    expect(resolveGit({ ATLAS_GIT: exe, PATH: '' }, 'linux')).toBe(exe);
  });
});
