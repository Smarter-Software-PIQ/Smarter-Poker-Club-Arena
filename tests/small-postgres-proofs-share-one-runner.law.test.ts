/**
 * SMALL POSTGRESQL PROOFS SHARE ONE RUNNER (2026-12-25).
 *
 * Fifteen workflows each took a runner of their own on every migration pull
 * request, spent about a minute on the checkout and the PostgreSQL install, and
 * 1 to 5 seconds on the proof. On the evening of 2026-12-24 that was 381 runs in
 * four hours while publish jobs waited 16 to 40 minutes for a runner. They are now steps of migration-pg17-proofs.yml.
 *
 * This pins:
 *   1. every proof the fifteen ran is still run, by the same command;
 *   2. every path that started one of them still starts it;
 *   3. a red proof stays red and hides no other;
 *   4. the next small proof is a step there, not a sixteenth workflow.
 *
 * Registry: docs/laws.d/small-postgres-proofs-share-one-runner.md
 */
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';

type Any = Record<string, any>;
const ROOT = resolve(__dirname, '..');
const DIR = resolve(ROOT, '.github/workflows');
const FILE = 'migration-pg17-proofs.yml';
const load = (file: string): Any => parse(readFileSync(resolve(DIR, file), 'utf8'));
const workflow = load(FILE);
const job: Any = workflow.jobs.proofs;
const INSTALL = './.github/actions/install-postgres-17';

/** The commands of the fifteen workflows, as they stood on main at f29e354f40f. */
const PROOFS = [
  'python3 scripts/ci/test-informational-alert-state.py --output artifacts/informational-alert-state',
  'python3 scripts/ci/test-alert-ledger-roots.py',
  'python3 scripts/ci/test-explicit-incident-resolution.py',
  'python3 scripts/ci/test-post-commit-handoff-classification.py',
  'python3 scripts/ci/test-an-alert-resolution-reaches-its-incident-once-per-statement.py',
  'python3 scripts/ci/test-digest-cash-residual-alerts-and-cron-freeze.py',
  'python3 scripts/ci/test-reliability-alert-classification-hardening.py',
  'python3 scripts/ci/test-a-check-that-found-a-problem-is-not-silent.py',
  'bash tests/sql/security-decoys-2026-12-11/run.sh',
  'bash tests/sql/provider-account-watch-2026-12-11/run.sh',
  'python3 -B scripts/ci/test-hand-number-batch-lock-postgres.py',
  'python3 scripts/ci/test-a-pool-certified-lightning-hand-ages-out-postgres.py',
  'python3 -B scripts/ci/test-whole-hand-attribution-cover-postgres.py --pg-bin "$PG_BIN" --scratch "${{ runner.temp }}"',
  'python3 -B scripts/ci/test-rathole-floor-per-game-postgres.py',
  'python3 scripts/ci/test-achievement-diamonds-postgres.py',
  'python3 scripts/ci/test-mutual-friends-unique-postgres.py',
  'python3 scripts/ci/test-retired-wallet-transfer-postgres.py',
  'python3 scripts/ci/test-cashier-value-tickets.py',
  'python3 scripts/ci/test-satellite-entry-prices.py',
  'python3 -B scripts/ci/test-satellite-projection-postgres.py',
  'python3 -B scripts/ci/test-a-kept-notice-can-be-cleared-postgres.py',
  // The sixteenth, moved here the day this law landed.
  'bash tests/sql/money-tripwire-2026-12-11/run.sh',
];
/** Their triggers, less each file's own name. */
const PATHS = [
  'supabase/migrations/**',
  'scripts/ci/fixtures/alert-ledger-roots/**',
  'scripts/ci/test-alert-ledger-roots.py',
  'scripts/ci/test-explicit-incident-resolution.py',
  'scripts/ci/test-post-commit-handoff-classification.py',
  'scripts/ci/test-native-alert-event.py',
  'tools/production-alerts-native-wakeup/**',
  'tests/nativeAlertEvent.test.ts',
  'tests/fixtures/native-alert-event/**',
  'scripts/ci/fixtures/informational-alert-state/**',
  'scripts/ci/test-informational-alert-state.py',
  'scripts/ci/fixtures/an-alert-resolution-reaches-its-incident-once-per-statement/**',
  'scripts/ci/test-an-alert-resolution-reaches-its-incident-once-per-statement.py',
  'scripts/ci/test-digest-cash-residual-alerts-and-cron-freeze.py',
  'scripts/ci/test-reliability-alert-classification-hardening.py',
  'scripts/ci/fixtures/reliability-controller-production-objects.sql',
  'infra/monitoring/*.yml',
  'tests/digest-cash-residual-alert-proofs-and-cron-freeze.law.test.ts',
  'tests/every-emitted-alert-has-a-reliability-class.law.test.ts',
  'scripts/ci/fixtures/a-check-that-found-a-problem-is-not-silent/**',
  'scripts/ci/test-a-check-that-found-a-problem-is-not-silent.py',
  'tests/sql/security-decoys-2026-12-11/**',
  'tests/sql/provider-account-watch-2026-12-11/**',
  'scripts/ci/test-hand-number-batch-lock-postgres.py',
  'scripts/ci/test-a-pool-certified-lightning-hand-ages-out-postgres.py',
  'scripts/ci/fixtures/lightning-horse-retention/**',
  'scripts/ci/fixtures/whole-hand-attribution-cover/**',
  'scripts/ci/test-whole-hand-attribution-cover-postgres.py',
  'tests/whole-hand-quality-reads-the-attribution-cover.law.test.ts',
  'scripts/ci/test-rathole-floor-per-game-postgres.py',
  'scripts/ci/test-achievement-diamonds-postgres.py',
  'scripts/ci/probes/bbj-bank-replay/funded/source/internal-ledger-native-fixture-0006/build/10-historical-schema.sql',
  'scripts/ci/fixtures/mutual-friends-baseline.sql',
  'scripts/ci/test-mutual-friends-unique-postgres.py',
  'scripts/ci/test-retired-wallet-transfer-postgres.py',
  'src/pages/CashierTradePage.tsx',
  'scripts/ci/test-cashier-value-tickets.py',
  'tests/fixtures/cashier-value-tickets/**',
  'server/src/services/ScheduledTournamentService.ts',
  'scripts/ci/test-satellite-entry-prices.py',
  'server/src/services/satelliteEntryValue*',
  'tests/sql/satellite-projection-*.sql',
  'scripts/ci/test-satellite-projection-postgres.py',
  'tests/sql/money-tripwire-2026-12-11/**',
];

describe('1. every proof still runs, by the same command', () => {
  it.each(PROOFS)('%s', (command) => {
    const steps = job.steps.filter((step: Any) => step.run === command);
    expect(steps).toHaveLength(1);
    expect(steps[0].env?.PG_BIN).toBe('/usr/lib/postgresql/17/bin');
    const script = /(?:python3(?: -B)?|bash) (\S+)/.exec(command)![1];
    expect(existsSync(resolve(ROOT, script)), script).toBe(true);
  });
});

describe('2. every path that started one still starts it', () => {
  it('a migration, and each proof’s own files', () => {
    expect(workflow.on.pull_request.branches).toEqual(['main']);
    expect(workflow.on.pull_request.paths).toEqual(
      expect.arrayContaining([...PATHS, `.github/workflows/${FILE}`])
    );
    expect(Object.keys(workflow.on)).toEqual(['pull_request']);
  });
});

describe('3. a red proof stays red and hides no other', () => {
  it('each runs whatever the one before it did, and none may fail quietly', () => {
    expect(job['continue-on-error']).toBeUndefined();
    const install = job.steps.findIndex((step: Any) => step.uses === INSTALL);
    expect(job.steps[install].id).toBe('postgres');
    for (const step of job.steps) {
      expect(step['continue-on-error']).toBeUndefined();
      if (!step.run) continue;
      expect(job.steps.indexOf(step)).toBeGreaterThan(install);
      expect(step.if).toBe("${{ !cancelled() && steps.postgres.outcome == 'success' }}");
      // A hung proof ends on its own and leaves the others their time.
      expect(step['timeout-minutes']).toBeLessThan(job['timeout-minutes']);
      expect(step.run).not.toMatch(/\|\||;|\n/);
    }
  });

  it('reads only, holds no secret, and gives way to a newer push', () => {
    expect(workflow.permissions).toEqual({ contents: 'read' });
    expect(readFileSync(resolve(DIR, FILE), 'utf8')).not.toContain('secrets.');
    expect(workflow.concurrency).toEqual({
      group: 'migration-pg17-proofs-${{ github.ref }}',
      'cancel-in-progress': true,
    });
  });
});

describe('4. the next small proof is a step, not a workflow', () => {
  /** Workflows of the same shape that keep a runner of their own, and why. */
  const ALONE: Record<string, string> = {
    'approved-agent-adjustment.yml':
      'its bytes are pinned by scripts/qualification/approved-agent-adjustment/source-binding.json',
    'weekly-close-hour-guard.yml':
      'its bytes are pinned by scripts/ci/fixtures/weekly-quality-typed-source-maps/source-binding.json',
    'unpaid-lightning-funding-contracts.yml':
      'over seven minutes of proofs: in one job it would hold every other answer back',
  };

  it('no other workflow installs PostgreSQL for every migration only to run a proof or two', () => {
    const same = readdirSync(DIR)
      .filter((file) => /\.ya?ml$/.test(file) && file !== FILE)
      .filter((file) => {
        const wf = load(file);
        const jobs = Object.values(wf.jobs ?? {}) as Any[];
        return (
          Object.keys(wf.on ?? {}).join() === 'pull_request' &&
          (wf.on.pull_request?.paths ?? []).includes('supabase/migrations/**') &&
          jobs.length === 1 &&
          (jobs[0].steps ?? []).some((step: Any) => step.uses === INSTALL) &&
          jobs[0].steps.every(
            (step: Any) => step.run || /^actions\/(checkout|upload-artifact)@|^\.\//.test(step.uses)
          )
        );
      });
    expect(same.sort(), `add the proof as a step of ${FILE}`).toEqual(Object.keys(ALONE).sort());
  });
});
