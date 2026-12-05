import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { defineConfig } from 'vitest/config';

/*
 * Every run gets a data folder and a guard registry of its own, under the system's temporary
 * folder. Without them a test that opens the default store (Store.memory() keeps its blobs beside
 * the default data folder) writes into the real ATLAS-data and the real ~/.atlas registry of
 * whoever runs the tests — on a maintainer's machine, a student's actual data.
 */
const scratch = mkdtempSync(join(tmpdir(), 'atlas-test-run-'));

export default defineConfig({
  test: {
    env: {
      ATLAS_DATA_DIR: join(scratch, 'data'),
      ATLAS_REGISTRY_DIR: join(scratch, 'registry'),
    },
    include: [
      'packages/*/src/**/*.spec.ts',
      'tools/*/src/**/*.spec.ts',
      // The clients are mostly interface, which is not what tests are for here. What is here
      // is the desktop shell’s navigation policy: a window with no address bar showing a
      // page from somewhere else is the one way this application could lie about what it is.
      'apps/*/src/**/*.spec.ts',
    ],
    environment: 'node',
    pool: 'threads',
    /*
     * Above vitest's 5s default, because several suites here do real work rather than mocked
     * work: parsing an actual PDF spins up pdf.js's worker, and the sync suite encrypts and
     * compresses real batches. Under a full parallel run on a busy machine those genuinely take
     * longer than five seconds, and the failures that produced were always timeouts — never a
     * wrong answer. A suite that cries wolf is one people stop reading, which costs more than
     * the extra seconds ever would.
     */
    // On a shared CI runner (two cores, scrypt at N=2^17 in every suite at once) the same work is
    // several times slower than on a laptop, and hooks open and encrypt real stores too: there they
    // get more room. A timeout there is still only ever slowness, never a wrong answer.
    testTimeout: process.env.CI ? 240_000 : 30_000,
    hookTimeout: process.env.CI ? 180_000 : 20_000,
    coverage: {
      provider: 'v8',
      include: ['packages/*/src/**/*.ts'],
      exclude: ['**/*.spec.ts', '**/index.ts', '**/cli/**'],
    },
  },
});
