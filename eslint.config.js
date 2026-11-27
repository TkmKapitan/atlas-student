/**
 * Lint rules that enforce claims the architecture makes.
 *
 * This file is deliberately not a style configuration. Prettier owns formatting, TypeScript owns
 * types, and neither of them can catch the two things below — both of which are properties the
 * documentation asserts and which were, until now, enforced by nothing but discipline.
 *
 *   **Layering.** ARCHITECTURE §2 says dependencies point downward only and that "this is
 *   checked by a lint rule, not trusted to discipline". It was not. TypeScript project
 *   references catch a package importing one it does not depend on, which is close but not the
 *   same claim: a package can legitimately depend on something two layers down and still be
 *   reaching past its own level. The rules below are the actual claim.
 *
 *   **Kernel purity.** `@atlas/kernel` documents itself as performing no IO, calling no model,
 *   and never reading a clock — and the honesty of every audit record depends on it. One
 *   `Date.now()` slipped into an engine turns "a student with an exam tomorrow" from a fixture
 *   into a test that only passes on the right day, and nothing would have flagged it.
 *
 * The remaining rules are the small set of genuine footguns: constructs that turn a string into
 * executable code, and floating promises, which is how a failed write becomes a silent no-op.
 */

import js from '@eslint/js';
import tseslint from 'typescript-eslint';

/** Layer order, lowest first. A package may import from anything strictly below it. */
const LAYERS = [
  ['@atlas/contracts'],
  ['@atlas/kernel'],
  ['@atlas/store', '@atlas/ai'],
  // Ingestion sits above store and ai rather than beside them, which is what the code has
  // always done and what the architecture diagram used to deny. Reading a photographed page
  // needs a vision model and somewhere to put the result; extracting the facts back out is a
  // capability built on two others, not a third one alongside them. Writing the rule surfaced
  // the discrepancy — the diagram was the thing that was wrong.
  ['@atlas/ingestion'],
  ['@atlas/services'],
  ['@atlas/server', '@atlas/sync'],
];

const ALL = LAYERS.flat();

/** Everything at or above a given layer — what a package at that layer may not import. */
const notBelow = (index) => ALL.filter((name) => !LAYERS.slice(0, index).flat().includes(name));

const forbid = (patterns) => ({
  'no-restricted-imports': ['error', { patterns }],
});

const layerRule = (index, why) =>
  forbid([
    {
      group: notBelow(index).map((name) => `${name}*`),
      message: why,
    },
  ]);

export default tseslint.config(
  {
    ignores: [
      '**/dist/**',
      '**/node_modules/**',
      '**/coverage/**',
      'apps/desktop/dist/**',
      'apps/mobile/dist/**',
      // A service worker, shipped as-is: it is not part of any TypeScript project, and the
      // type-aware rules cannot parse a file the project service has never heard of.
      'apps/mobile/public/sw.js',
      'eslint.config.js',
    ],
  },

  js.configs.recommended,
  ...tseslint.configs.recommended,

  {
    languageOptions: {
      parserOptions: {
        // `allowDefaultProject` covers the handful of root config files that belong to no
        // package tsconfig. Without it the type-aware rules cannot parse them at all, and the
        // run fails on a file that has nothing to do with the codebase's layering.
        projectService: {
          allowDefaultProject: ['vitest.config.ts', 'prettier.config.js', '*.config.ts'],
        },
        tsconfigRootDir: import.meta.dirname,
      },
    },
    rules: {
      // Turning a string into code. There is no legitimate use of any of these here.
      'no-eval': 'error',
      'no-implied-eval': 'error',
      'no-new-func': 'error',
      'no-script-url': 'error',

      // A dropped promise is how a failed write becomes a silent no-op, which is the exact
      // failure mode the Result type exists to prevent.
      '@typescript-eslint/no-floating-promises': 'error',
      '@typescript-eslint/no-misused-promises': 'error',

      // `any` erases the boundary between validated input and whatever arrived over HTTP.
      '@typescript-eslint/no-explicit-any': 'error',

      // The codebase leans on `as never` for repository row writes, which is deliberate and
      // documented; blanket assertion bans would flag hundreds of those without finding a bug.
      '@typescript-eslint/no-unused-vars': [
        'error',
        { argsIgnorePattern: '^_', varsIgnorePattern: '^_' },
      ],
    },
  },

  // --- layering (ARCHITECTURE §2) ---------------------------------------------

  {
    files: ['packages/contracts/**/*.ts'],
    rules: layerRule(0, 'contracts is the bottom layer and may import nothing from ATLAS'),
  },
  {
    files: ['packages/kernel/**/*.ts'],
    rules: layerRule(1, 'the kernel may only import @atlas/contracts — it is pure by contract'),
  },
  {
    files: ['packages/store/**/*.ts', 'packages/ai/**/*.ts'],
    rules: layerRule(
      2,
      'store and ai are siblings and may not import each other, or anything above them',
    ),
  },
  {
    files: ['packages/ingestion/**/*.ts'],
    rules: layerRule(3, 'ingestion may use store and ai, but nothing above it'),
  },
  {
    files: ['packages/services/**/*.ts'],
    rules: layerRule(4, 'services is the orchestration layer and may not import the server or sync'),
  },

  // --- kernel purity ----------------------------------------------------------

  {
    files: ['packages/kernel/**/*.ts'],
    ignores: ['packages/kernel/**/*.spec.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              group: notBelow(1).map((name) => `${name}*`),
              message: 'the kernel may only import @atlas/contracts — it is pure by contract',
            },
            {
              group: ['node:*', 'fs', 'path', 'crypto', 'http', 'https', 'os', 'child_process'],
              message:
                'the kernel performs no IO. Read what you need in @atlas/services and pass it in',
            },
          ],
        },
      ],
      'no-restricted-globals': [
        'error',
        {
          name: 'fetch',
          message: 'the kernel calls nothing. Evidence is passed in, never fetched',
        },
        { name: 'process', message: 'the kernel does not read the environment' },
      ],
      'no-restricted-syntax': [
        'error',
        {
          selector: "CallExpression[callee.object.name='Date'][callee.property.name='now']",
          message:
            'the kernel never reads the clock — take `now` as an argument, which is what makes "a student with an exam tomorrow" a fixture rather than a test that only passes on the right day',
        },
        {
          selector: "NewExpression[callee.name='Date'][arguments.length=0]",
          message: 'the kernel never reads the clock — take `now` as an argument',
        },
        {
          selector: "CallExpression[callee.object.name='Math'][callee.property.name='random']",
          message:
            'the kernel is deterministic — use the seeded generator so the same inputs always produce the same decision',
        },
      ],
    },
  },

  // --- the desktop shell --------------------------------------------------------

  {
    files: ['apps/shell/**/*.js', 'apps/shell/**/*.mjs'],
    languageOptions: {
      // The only JavaScript in the repository, because Electron runs its main process itself
      // and cannot strip types the way Node does. It is type-checked all the same — `checkJs`
      // in `apps/shell/tsconfig.json` — so the discipline is the same even though the syntax
      // is not. These are the runtime globals it is allowed to reach for, listed rather than
      // pulled from a preset so that adding one is a decision.
      globals: {
        process: 'readonly',
        console: 'readonly',
        fetch: 'readonly',
        setTimeout: 'readonly',
        clearTimeout: 'readonly',
        Buffer: 'readonly',
        URL: 'readonly',
        AbortController: 'readonly',
      },
    },
  },

  // --- tests and tools --------------------------------------------------------

  {
    files: ['**/*.spec.ts', 'tools/**/*.ts'],
    rules: {
      // A test may reach across layers to set up a fixture, and a tool is a script.
      'no-restricted-imports': 'off',
      'no-restricted-syntax': 'off',
      '@typescript-eslint/no-explicit-any': 'off',
    },
  },

  {
    files: ['apps/**/*.tsx', 'apps/**/*.ts'],
    languageOptions: {
      parserOptions: { projectService: false },
    },
    rules: {
      /*
       * The client talks to the HTTP API and holds no part of the domain model.
       *
       * Two kernel modules are excepted, and only two. `@atlas/kernel/markdown` and
       * `@atlas/kernel/layout` are pure text and geometry — no domain vocabulary, no contracts
       * import, nothing that could disagree with the server about what a mastery score is. They
       * are excepted because sharing them is what the rest of this rule is trying to protect:
       *
       *   - the reader must render a note as it is typed, so the parse has to happen here; a
       *     second parser in the client would be a second definition of what a link is, and the
       *     link index and the rendering would drift — the exact failure this rule names;
       *   - the graph must be laid out identically wherever it is drawn, and a layout computed
       *     in one place and re-derived in another is two pictures of the same notebook.
       *
       * Anything else from an ATLAS package still belongs behind the API.
       */
      'no-restricted-imports': [
        'error',
        {
          // The barrel by name, because a gitignore-style pattern that excluded it would take
          // the two allowed modules with it: excluding a directory excludes everything under it.
          paths: [
            {
              name: '@atlas/kernel',
              message:
                'import the one module you need (@atlas/kernel/markdown, @atlas/kernel/layout) — the barrel drags the whole domain model into the browser',
            },
          ],
          patterns: [
            {
              // Read in order, last match winning, exactly as a .gitignore is read.
              group: [
                '@atlas/**',
                '!@atlas/kernel',
                '@atlas/kernel/**',
                '!@atlas/kernel/markdown',
                '!@atlas/kernel/layout',
              ],
              message:
                'the client is an HTTP consumer. Importing a package would put the domain model in two places and let them drift',
            },
          ],
        },
      ],
      '@typescript-eslint/no-floating-promises': 'off',
      '@typescript-eslint/no-misused-promises': 'off',
    },
  },
);
