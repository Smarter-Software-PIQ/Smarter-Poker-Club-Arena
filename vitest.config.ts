import { defineConfig } from 'vitest/config';
import { availableParallelism } from 'node:os';
import { clientVitestWorkerBudget } from './scripts/ci/client-vitest-worker-budget.mjs';
import { loadAwareTestTimeout } from './scripts/ci/load-aware-test-timeout.mjs';
import react from '@vitejs/plugin-react';
import path from 'path';
import { sayEvidenceNotice } from './server/src/testing/evidenceNotCheckedOut';
import {
  commandLineExcludes,
  refuseAppSource,
  testsWithoutAPage,
} from './scripts/ci/tests-without-a-page.mjs';

sayEvidenceNotice(__dirname);
const withoutAPage = testsWithoutAPage(__dirname);
const everyTest = ['tests/**/*.test.ts', 'tests/**/*.test.tsx'];
const notATest = ['node_modules', 'dist', 'e2e', 'tests/_archive/**', ...commandLineExcludes()];

export default defineConfig({
  plugins: [react({ jsxImportSource: '@arena-display' })],
  test: {
    globals: true,
    // Complete-corpus source scans take up to20.1s on the shared SSD.
    // The harness needs finite headroom; assertions, product deadlines and
    // the separate server suite's timeout remain unchanged.
    // Load-aware since 2026-11-20 (scripts/ci/load-aware-test-timeout.mjs):
    // 30 s exactly on hosted CI and on an idle machine; on the shared Mac it
    // stretches with load (cap 4x), after three pre-push runs failed three
    // different scan tests at 48-64 s while the load was 23-53.
    testTimeout: loadAwareTestTimeout(30_000),
    // Hooks too (2026-12-26): a file that starts its own PostgreSQL in beforeAll
    // had vitest's 10 s default, and a different one failed on each busy push.
    hookTimeout: loadAwareTestTimeout(30_000),
    // happy-dom, NOT jsdom. Changed 2026-08-23 for cost.
    //
    // vitest's own breakdown named the problem: `environment 290.94s` against
    // `tests 19.11s`. The suite spends almost none of its time testing - it
    // spends it CONSTRUCTING A DOM, once per test file, 264 times over. On a
    // many-core laptop that hides behind parallelism and the whole run takes
    // about seventeen seconds. The CI runner has TWO cores and cannot hide it,
    // so that number IS the wall time: the unit job took 295 seconds and billed
    // six minutes, on every push to every open pull request - roughly 96 billed
    // minutes an hour, the largest single line on a $315 Actions week.
    //
    // happy-dom is the same API and about half the construction cost. Measured
    // here, same machine, same suite: environment 170.68s -> 85.39s, wall
    // 11.45s -> 7.58s, with all 3,258 tests passing.
    //
    // Per-file environments were tried first and abandoned: switching the
    // default to `node` and opting in only where a DOM is used broke 180 of 259
    // files, because the SOURCE they import touches `window` transitively. That
    // is a fix in src/, not in the tests, and it is not worth it now.
    //
    // Since 2026-12-25 the files that provably use no page do not build one
    // (scripts/ci/tests-without-a-page.mjs). That is a list of tests, not a new
    // default: everything it does not recognise is in the first project, which
    // is this suite as it always was.
    projects: [
      {
        extends: true,
        test: {
          name: 'page',
          environment: './tests/environment/page.ts',
          include: everyTest,
          exclude: [...notATest, ...withoutAPage],
          setupFiles: ['tests/setup.ts'],
        },
      },
      {
        extends: true,
        plugins: [refuseAppSource(__dirname)],
        test: {
          name: 'no-page',
          environment: './tests/environment/noPage.ts',
          include: withoutAPage,
          exclude: notATest,
          setupFiles: ['tests/setupNoPage.ts'],
        },
      },
    ],
    // Each hosted job owns its VM. Honor its requested width without claiming
    // more CPUs than the process can actually use; local uncapped runs remain
    // unchanged. Vitest 4 reads this top-level option, not poolOptions.
    maxWorkers: clientVitestWorkerBudget({
      requested: process.env.VITEST_MAX_WORKERS || process.env.VITEST_MAX_THREADS,
      ci: Boolean(process.env.CI),
      availableCpus: availableParallelism(),
    }),
    // Says once, before any file, when a local run has no owned SSD TMPDIR
    // (tests/helpers/ownedScratch.ts).
    // The second reads the migrations from a cold drive before any test's limit starts.
    globalSetup: ['tests/helpers/ownedScratch.ts', 'tests/helpers/migrationDiskWarm.ts'],
    coverage: {
      provider: 'v8',
      reporter: ['text', 'html', 'lcov'],
      include: ['src/**/*.{ts,tsx}'],
      exclude: ['src/**/*.d.ts', 'src/**/*.test.{ts,tsx}', 'src/vite-env.d.ts'],
    },
  },
  resolve: {
    alias: {
      '@arena-display': path.resolve(__dirname, './src/lib/arenaDisplay'),
      // Server-only dep — stubbed so client suites can import server services
      // See tests/stubs/canvas-confetti.ts — the real library's rAF loop
      // outlives jsdom's canvas and fails the whole run, which blocks the
      // bundle publish. The import is dynamic, so only an alias catches it.
      'canvas-confetti': path.resolve(__dirname, './tests/stubs/canvas-confetti.ts'),
      '@': path.resolve(__dirname, './src'),
      '@components': path.resolve(__dirname, './src/components'),
      '@lib': path.resolve(__dirname, './src/lib'),
      '@hooks': path.resolve(__dirname, './src/hooks'),
      '@stores': path.resolve(__dirname, './src/stores'),
      '@types': path.resolve(__dirname, './src/types'),
      '@services': path.resolve(__dirname, './src/services'),
    },
  },
});
