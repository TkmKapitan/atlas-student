import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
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
