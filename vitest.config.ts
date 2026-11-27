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
    testTimeout: 30_000,
    coverage: {
      provider: 'v8',
      include: ['packages/*/src/**/*.ts'],
      exclude: ['**/*.spec.ts', '**/index.ts', '**/cli/**'],
    },
  },
});
