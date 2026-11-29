import { describe, it, expect, afterEach } from 'vitest';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, truncateSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import {
  resolveGit,
  unexpectedEntries,
  FolderRemote,
  MAX_REMOTE_FILE_BYTES,
  MAX_TREE_ENTRIES,
  MAX_TREE_BYTES,
} from './remote.ts';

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

describe('an untrusted remote may not spend the core’s memory or disk', () => {
  it('refuses an oversized file before reading a byte of it', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'atlas-remote-'));
    dirs.push(dir);
    const remote = new FolderRemote(dir);
    const name = 'batch-evil-000000000001-000000000002.atlasbatch';
    writeFileSync(join(dir, name), 'x');
    // Extended on disk, never held in memory — the point is the refusal, not the bytes.
    truncateSync(join(dir, name), MAX_REMOTE_FILE_BYTES + 1);
    expect((await remote.get(name)).ok).toBe(false);

    writeFileSync(join(dir, 'small.atlasbatch'), 'still fine');
    const small = await remote.get('small.atlasbatch');
    expect(small.ok && Buffer.from(small.value).toString()).toBe('still fine');
  });

  it('reads the sized listing and refuses a blob beyond the per-file ceiling', () => {
    const hash = '1'.repeat(40);
    const good = [
      `100644 blob ${hash}      120\tREADME.md`,
      `100644 blob ${hash}  4096000\tbatches/b.atlasbatch`,
      `100644 blob ${hash} 99614720\tfiles/f.atlasblob`,
    ].join('\n');
    expect(unexpectedEntries(good)).toEqual([]);
    const huge = `100644 blob ${hash} ${MAX_REMOTE_FILE_BYTES + 1}\tfiles/huge.atlasblob`;
    expect(unexpectedEntries(huge)).toEqual(['files/huge.atlasblob']);
  });

  it('refuses a tree whose total size or file count is past the ceiling', () => {
    const hash = '2'.repeat(40);
    const line = (i: number, size: number) => `100644 blob ${hash} ${size}\tfiles/f${i}.atlasblob`;
    // Each file under the per-file ceiling, the sum over the total one.
    const heavy = Array.from(
      { length: Math.ceil(MAX_TREE_BYTES / (100 * 1024 * 1024)) + 1 },
      (_, i) => line(i, 100 * 1024 * 1024),
    ).join('\n');
    expect(unexpectedEntries(heavy).join(' ')).toMatch(/bytes/);
    // The real ceiling is a million files; a small one shows the count is checked.
    const small = { entries: 50, bytes: MAX_TREE_BYTES };
    const many = Array.from({ length: 51 }, (_, i) => line(i, 1)).join('\n');
    expect(unexpectedEntries(many, small).join(' ')).toMatch(/files/);
    // Years of a real student's batches stay inside the real ceilings.
    const years = Array.from({ length: 100_000 }, (_, i) => line(i, 4096)).join('\n');
    expect(unexpectedEntries(years)).toEqual([]);
    expect(MAX_TREE_ENTRIES).toBeGreaterThanOrEqual(100_000);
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
