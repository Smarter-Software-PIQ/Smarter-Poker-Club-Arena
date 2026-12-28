import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { parse } from 'yaml';
import { checkedOutOnce } from '../support/checkoutTwice';
import { describe, expect, it } from 'vitest';
import { unpinUses } from '../support/pinnedActions';

// 2026-12-11: every uses: is pinned to a commit SHA (check-actions-pinned.mjs
// enforces it). The fingerprints below were reviewed against tags, so the
// parsed ci.yml reads each pin back as its tag before it is compared.
const ci = unpinUses(checkedOutOnce(parse(readFileSync('.github/workflows/ci.yml', 'utf8'))));
// component-fixture-native-smoke.yml was already SHA-pinned; only comments were added.
const native = parse(readFileSync('.github/workflows/component-fixture-native-smoke.yml', 'utf8'));
const trusted =
  "github.repository_owner == 'Smarter-Software-PIQ' && github.repository_id == '1132369872'";
const recovery = " && vars.CA_REQUIRED_NATIVE_PROFILE == 'large'";
const expression = (standard: string) =>
  '$' + '{{ ' + trusted + recovery + " && 'ca-linux-8core' || '" + standard + "' }}";
const accountingRoute = '$' + "{{ matrix.shard == 2 && 'ubuntu-24.04' || 'ubuntu-latest' }}";
const jobs = [
  ['accounting_postgres', ci.jobs.accounting_postgres, accountingRoute],
  ['server_shards', ci.jobs.server_shards, 'ubuntu-latest'],
  ['native-smoke', native.jobs['native-smoke'], 'ubuntu-24.04'],
] as const;

const domainRegistrationStep = {
  name: 'Domain registration digest preserves expiry and DNS uncertainty',
  run: 'node --test tests/operations/domain-registration-readiness.test.mjs',
};
const normalizeDomainRegistrationAddition = (job: { steps: Array<Record<string, unknown>> }) => {
  const index = job.steps.findIndex((step) => step.name === domainRegistrationStep.name);
  expect(job.steps.filter((step) => step.name === domainRegistrationStep.name)).toHaveLength(1);
  expect(job.steps[index]).toStrictEqual(domainRegistrationStep);
  expect(job.steps[index - 1]?.name).toBe('Native fixture gate rejects missing and skipped proof');
  expect(job.steps[index + 1]?.name).toBe('Owner maintenance bookings are valid before they merge');
  // Validate the exact added check before retaining every historical workflow fingerprint.
  job.steps.splice(index, 1);
};

const retainedWrapper = 'src/engine/RetainedHistoricalCheckpointQualification.test.ts';
const retainedStep = {
  name: 'Exact retained historical owners qualify before competing workloads',
  if: 'matrix.shard == 2',
  run: `npm test -- ${retainedWrapper}`,
};
// 2026-11-29: the loaded census proof (35,000,000 objects against an unchanged
// 30-second production deadline) runs alone on the same shard, directly before
// the retained owners, and is left out of the sharded run by name.
const censusWrapper = 'src/maintenance/legacyCensusNativeQualification.test.ts';
const censusStep = {
  name: 'Loaded legacy census qualifies before competing workloads',
  if: 'matrix.shard == 2',
  run: `npm test -- ${censusWrapper}`,
};
const hudWrapper = 'src/handlers/playerHudLoad.test.ts';
const normalizeServer8ShardExpansion = (job: {
  name?: string;
  strategy?: { 'max-parallel'?: number; matrix?: { shard?: number[] } };
  steps: Array<Record<string, unknown>>;
}) => {
  // Wave B-1 (2026-11-28): Server Engine expands from 4 -> 8 shards in lockstep
  // with engine-release-prequalification.yml, and on 2026-12-25 from 8 -> 14 on pull requests
  // only; normalize only the shard count back
  // to 4 so every other server_shards field stays fingerprinted.
  expect(job.name).toBe('Server Engine shard ${{ matrix.shard }}/14');
  expect(job.strategy?.['max-parallel']).toBe(14);
  expect(job.strategy?.matrix?.shard).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14]);
  job.name = 'Server Engine shard ${{ matrix.shard }}/4';
  job.strategy!['max-parallel'] = 4;
  job.strategy!.matrix!.shard = [1, 2, 3, 4];
};
const normalizeRetainedOwnerScheduling = (job: { steps: Array<Record<string, unknown>> }) => {
  const index = job.steps.findIndex((step) => step.name === retainedStep.name);
  expect(job.steps.filter((step) => step.name === retainedStep.name)).toHaveLength(1);
  expect(job.steps[index]).toStrictEqual(retainedStep);
  expect(job.steps.filter((step) => step.name === censusStep.name)).toHaveLength(1);
  expect(job.steps[index - 1]).toStrictEqual(censusStep);
  const full = job.steps[index + 1];
  expect(full?.name).toBe('Full server test suite');
  // Pin the exact isolated HUD run and exclusion before retaining every
  // historical job fingerprint. The executable HUD law also checks failure.
  expect(full.run).toBe(
    `[[ "$SERVER_TEST_SHARD" =~ ^([1-9]|1[0-4])$ ]]\n` +
      '# Match release qualification: measure all HUD CPU and payload budgets\n' +
      '# before the shared suite starts competing workers on this runner.\n' +
      'if [ "$SERVER_TEST_SHARD" = 8 ]; then\n' +
      `  npm test -- ${hudWrapper}\n` +
      'fi\n' +
      // 2026-12-11: the shard's timing laws are measured alone, in their own sharded run, before the
      // parallel run, which leaves them out (tests/a-timing-law-is-measured-alone.law.test.ts runs both).
      "# Match release qualification: this shard's timing laws (server/src/testing/timingLaws.ts) are\n" +
      '# measured first, one file at a time in one worker, and left out of the parallel run that follows.\n' +
      'export SERVER_TIMING_LAWS=alone\n' +
      'npm test -- --shard="$SERVER_TEST_SHARD/14"\n' +
      'export SERVER_TIMING_LAWS=apart\n' +
      `npm test -- --exclude ${retainedWrapper} --shard="$SERVER_TEST_SHARD/14" --exclude ${censusWrapper} --exclude ${hudWrapper}\n`
  );
  full.run = '[[ "$SERVER_TEST_SHARD" =~ ^[1-4]$ ]]\nnpm test -- --shard="$SERVER_TEST_SHARD/4"\n';
  job.steps.splice(index - 1, 2);
};

const hourlyCashStep = {
  name: 'Hourly cash caps preserve humans and pace starts and closures',
  if: 'matrix.shard == 2',
  'working-directory': '.',
  run: 'python3 -B scripts/ci/test-hourly-cash-caps-postgres.py',
};
const calledNameStep = {
  name: 'A called name keeps its place under the hourly cap',
  if: 'matrix.shard == 2',
  'working-directory': '.',
  run: 'python3 -B scripts/ci/test-a-called-name-keeps-its-place-postgres.py',
};
const demandHoldStep = {
  name: 'A held guaranteed MTT is not a late start and a stuck one still pages',
  if: 'matrix.shard == 2',
  'working-directory': '.',
  run: 'python3 -B scripts/ci/test-demand-hold-launch-health-postgres.py',
};
const owedMainStep = {
  name: 'An owed Main starts before an extra table',
  if: 'matrix.shard == 2',
  'working-directory': '.',
  run: 'python3 -B scripts/ci/test-an-owed-main-starts-before-an-extra-table-postgres.py',
};
const promoLightningStep = {
  name: "A promo player's Lightning hand settles",
  if: 'matrix.shard == 2',
  'working-directory': '.',
  run: 'python3 -B scripts/ci/test-a-promo-player-lightning-hand-settles-postgres.py',
};
const doubleDealStep = {
  name: 'A double deal is found inside Lightning and an ordinary evening is silent',
  if: 'matrix.shard == 2',
  'working-directory': '.',
  run: 'python3 -B scripts/ci/test-double-deal-detector-postgres.py',
};
const exactServerBuildStep = {
  name: 'Build the exact server tree (as engine prequalification does)',
  if: 'matrix.shard == 2',
  env: { NODE_OPTIONS: '--max-old-space-size=6144' },
  run: 'npm run build',
};
const SHARD2_REBALANCED_STEPS = [
  { name: 'TypeScript Check (server scripts)', restoreIf: undefined },
  { name: 'Freeze + watchdog + restart-gate regression suite', restoreIf: undefined },
  {
    name: 'V31 public feature and final model-index controller contracts',
    restoreIf: 'matrix.shard == 1',
  },
] as const;
const normalizeShard2Rebalance = (job: { steps: Array<Record<string, unknown>> }) => {
  // 2026-11-28: deterministic single-run server gates ride lightweight shard 2
  // instead of overloading shard 1 (~22.7m Vitest) or running redundantly 4x.
  for (const { name, restoreIf } of SHARD2_REBALANCED_STEPS) {
    const matches = job.steps.filter((step) => step.name === name);
    expect(matches, name).toHaveLength(1);
    const step = matches[0];
    expect(step.if, name).toBe('matrix.shard == 2');
    expect(step['continue-on-error'], name).toBeUndefined();
    if (restoreIf === undefined) delete step.if;
    else step.if = restoreIf;
  }
};
const normalizeHourlyCashAddition = (job: { steps: Array<Record<string, unknown>> }) => {
  const index = job.steps.findIndex((step) => step.name === hourlyCashStep.name);
  expect(job.steps.filter((step) => step.name === hourlyCashStep.name)).toHaveLength(1);
  expect(job.steps[index]).toStrictEqual(hourlyCashStep);
  // The exact server build (2026-11-27, tests/the-pull-request-builds-what-ships.law.test.ts) runs
  // right before TypeScript Check (server scripts) on Shard 2 (2026-12-02 Wave G dropped the
  // duplicate `npx tsc --noEmit` because `npm run build` compiles the exact same server/tsconfig.json).
  expect(job.steps[index - 2]).toStrictEqual(exactServerBuildStep);
  expect(job.steps.filter((step) => step.name === exactServerBuildStep.name)).toHaveLength(1);
  expect(job.steps[index - 1]?.name).toBe('TypeScript Check (server scripts)');
  // The seat-call proof rides directly behind it (20261123013241): pinned
  // exactly, then removed with it so every original field stays fingerprinted.
  expect(job.steps[index + 1]).toStrictEqual(calledNameStep);
  expect(job.steps.filter((step) => step.name === calledNameStep.name)).toHaveLength(1);
  // The demand-hold launch-health proof rides directly behind the seat-call proof
  // (20261207163937): pinned exactly, then removed with the others.
  expect(job.steps[index + 2]).toStrictEqual(demandHoldStep);
  expect(job.steps.filter((step) => step.name === demandHoldStep.name)).toHaveLength(1);
  // The owed-Main proof rides directly behind the demand-hold proof (20261124072701): pinned
  // exactly, then removed with the others so every original field stays fingerprinted.
  expect(job.steps[index + 3]).toStrictEqual(owedMainStep);
  expect(job.steps.filter((step) => step.name === owedMainStep.name)).toHaveLength(1);
  // The promo Lightning settlement proof rides directly behind the owed-Main proof
  // (20261124162105): pinned exactly, then removed with the other four.
  expect(job.steps[index + 4]).toStrictEqual(promoLightningStep);
  expect(job.steps.filter((step) => step.name === promoLightningStep.name)).toHaveLength(1);
  // The double deal detector proof rides directly behind it (20261219003146): pinned
  // exactly, then removed with the others.
  expect(job.steps[index + 5]).toStrictEqual(doubleDealStep);
  expect(job.steps.filter((step) => step.name === doubleDealStep.name)).toHaveLength(1);
  expect(job.steps[index + 6]?.name).toBe('Freeze + watchdog + restart-gate regression suite');
  // Pin these exact added proofs; remove hourly/called/demand-hold/owed/promo/double-deal and
  // exactServerBuildStep while preserving TypeScript Check (server scripts) for normalizeShard2Rebalance.
  job.steps.splice(index, 6);
  job.steps.splice(index - 2, 1);
};

const backupSequenceStep = {
  name: 'Backup restore aligns standalone sequence owners',
  if: 'matrix.shard == 4',
  run: 'python3 -B scripts/verification-harness/standby-sequence-owners.py --pg-bin /usr/lib/postgresql/17/bin --scratch-root "${{ runner.temp }}"',
};
const rootCacheStep = {
  name: 'Restore root node_modules',
  id: 'nm-root-cache',
  uses: 'actions/cache@v4',
  with: {
    path: 'node_modules',
    key: "nm-lite-${{ runner.os }}-node22-${{ hashFiles('package-lock.json') }}",
  },
};
const rootInstallStep = {
  name: 'Install root test dependencies',
  if: "steps.nm-root-cache.outputs.cache-hit != 'true'",
  run: 'npm ci --ignore-scripts',
};
const normalizeRootInstallAddition = (job: { steps: Array<Record<string, unknown>> }) => {
  const index = job.steps.findIndex((step) => step.name === rootInstallStep.name);
  expect(job.steps.filter((step) => step.name === rootInstallStep.name)).toHaveLength(1);
  expect(job.steps[index]).toStrictEqual(rootInstallStep);
  expect(job.steps[index - 1]).toStrictEqual(rootCacheStep);
  expect(job.steps[index - 2]?.name).toBe('Install server test dependencies');
  // Common setup since 2026-11-07 (cached 2026-12-02 Wave G); every other command stays fingerprinted.
  job.steps.splice(index - 1, 2);
};
const normalizeBackupSequenceAddition = (job: { steps: Array<Record<string, unknown>> }) => {
  const index = job.steps.findIndex((step) => step.name === backupSequenceStep.name);
  expect(job.steps.filter((step) => step.name === backupSequenceStep.name)).toHaveLength(1);
  expect(job.steps[index]).toStrictEqual(backupSequenceStep);
  expect(job.steps[index + 1]?.name).toBe(
    'Runtime privilege changes preserve the schema DDL boundary'
  );
  // Pin the complete new gate while retaining every prior job fingerprint.
  job.steps.splice(index, 1);
};

const cashQueueFeedbackStep = {
  name: 'Cash queues explain their authoritative admission state',
  if: 'matrix.shard == 1',
  env: { PG_BIN: '/usr/lib/postgresql/17/bin', TMPDIR: '${{ runner.temp }}' },
  run: 'python3 -B scripts/ci/test-cash-queue-feedback-postgres.py',
};
const normalizeCashQueueFeedbackAddition = (job: { steps: Array<Record<string, unknown>> }) => {
  const index = job.steps.findIndex((step) => step.name === cashQueueFeedbackStep.name);
  expect(job.steps.filter((step) => step.name === cashQueueFeedbackStep.name)).toHaveLength(1);
  expect(job.steps[index]).toStrictEqual(cashQueueFeedbackStep);
  expect(job.steps[index + 1]?.name).toBe('Cash top-up retries read their original receipt');
  // Enforce the exact added regression, retaining every prior job fingerprint.
  job.steps.splice(index, 1);
};

const dailyMissionReceiptStep = {
  name: 'Daily Missions preserve accepted answers and reconcile verified Staff Desk corrections',
  if: 'matrix.shard == 3',
  shell: 'bash',
  run: `set -euo pipefail
export PATH="/usr/lib/postgresql/17/bin:$PATH"
export PGHOST="$(mktemp -d "$RUNNER_TEMP/mission-rewards.XXXXXX")" PGPORT=55321 PGUSER=postgres
initdb -D "$PGHOST/data" -U "$PGUSER" --auth-local=trust --auth-host=reject --no-locale --encoding=UTF8 >/dev/null
pg_ctl -D "$PGHOST/data" -l "$PGHOST/pg.log" -o "-k $PGHOST -p $PGPORT -c listen_addresses=''" -w start
trap 'pg_ctl -D "$PGHOST/data" -m fast -w stop' EXIT
node scripts/ci/test-member-daily-rewards-postgres.mjs
`,
};
const normalizeDailyMissionReceiptAddition = (job: { steps: Array<Record<string, unknown>> }) => {
  const index = job.steps.findIndex((step) => step.name === dailyMissionReceiptStep.name);
  expect(job.steps.filter((step) => step.name === dailyMissionReceiptStep.name)).toHaveLength(1);
  expect(job.steps[index]).toStrictEqual(dailyMissionReceiptStep);
  expect(job.steps[index - 1]?.name).toBe('Diamond health requires complete known comparisons');
  expect(job.steps[index + 1]?.name).toBe(
    'Diamond own hand history admits automatic membership and stays private'
  );
  // Pin the exact isolated receipt proof, then retain every historical workflow hash.
  job.steps.splice(index, 1);
};

const promoRetryKeyRaceStep = {
  name: 'Promo disbursement pays once per retry key under a race',
  if: 'matrix.shard == 4',
  'timeout-minutes': 5,
  env: { PG_BIN: '/usr/lib/postgresql/17/bin' },
  run: 'bash tests/sql/money-races-2026-12-10/run.sh',
};
const normalizePromoRetryKeyRaceAddition = (job: { steps: Array<Record<string, unknown>> }) => {
  const index = job.steps.findIndex((step) => step.name === promoRetryKeyRaceStep.name);
  expect(job.steps.filter((step) => step.name === promoRetryKeyRaceStep.name)).toHaveLength(1);
  expect(job.steps[index]).toStrictEqual(promoRetryKeyRaceStep);
  expect(job.steps[index - 1]?.name).toBe(backupSequenceStep.name);
  expect(job.steps[index + 1]?.name).toBe(
    'Runtime privilege changes preserve the schema DDL boundary'
  );
  // Security lane W1-C (2026-12-10): pin the exact two-session proof, then
  // retain every historical workflow hash.
  job.steps.splice(index, 1);
};

const frameCoverSteps = [
  {
    name: 'Weekly cash boundaries keep original rows and use the frame cover',
    if: 'matrix.shard == 2',
    env: { PG_BIN: '/usr/lib/postgresql/17/bin' },
    run: 'python3 -B scripts/ci/test-weekly-pending-funding-index-postgres.py --pg-bin "$PG_BIN" --scratch "${{ runner.temp }}" --candidate supabase/migrations/20261031081522_cover_original_cash_boundary_transaction_frames.sql --output "${{ runner.temp }}/weekly-pending-funding-index.json"',
  },
  {
    name: 'Retain weekly pending funding index qualification',
    if: 'always() && matrix.shard == 2',
    uses: 'actions/upload-artifact@v4',
    with: {
      name: 'weekly-pending-funding-index-${{ github.run_id }}-${{ github.run_attempt }}',
      path: '${{ runner.temp }}/weekly-pending-funding-index.json',
      'if-no-files-found': 'error',
    },
  },
];

const nov3AttendanceStep = {
  name: 'November 3 zero guarantees preserve separate Horse attendance',
  if: 'matrix.shard == 2',
  env: { PG_BIN: '/usr/lib/postgresql/17/bin' },
  run: 'python3 -B scripts/ci/test-nov3-zero-guarantee-postgres.py --pg-bin "$PG_BIN" --scratch "${{ runner.temp }}"',
};
const normalizeNov3AttendanceAddition = (job: { steps: Array<Record<string, unknown>> }) => {
  const index = job.steps.findIndex((step) => step.name === nov3AttendanceStep.name);
  expect(job.steps.filter((step) => step.name === nov3AttendanceStep.name)).toHaveLength(1);
  expect(job.steps[index]).toStrictEqual(nov3AttendanceStep);
  expect(job.steps[index - 1]?.name).toBe(frameCoverSteps[0].name);
  expect(job.steps[index + 1]?.name).toBe(frameCoverSteps[1].name);
  job.steps.splice(index, 1);
};

const normalizeFrameCoverAddition = (job: { steps: Array<Record<string, unknown>> }) => {
  const start = job.steps.findIndex((step) => step.name === frameCoverSteps[0].name);
  for (const step of frameCoverSteps) {
    expect(job.steps.filter((actual) => actual.name === step.name)).toHaveLength(1);
  }
  expect(job.steps[start - 1]?.name).toBe(
    'Weekly linked proofs preserve original windows and paid books'
  );
  expect(job.steps.slice(start, start + 2)).toStrictEqual(frameCoverSteps);
  expect(job.steps[start + 2]?.name).toBe(
    'Cash horses use bankroll eligibility and table closure preserves seats'
  );
  // Strip only the exact, separately enforced addition; retain every prior pin.
  job.steps.splice(start, 2);
};

const postpaidQualityStep = {
  name: 'Paid weekly books qualify statements before replaying cash checks',
  if: 'matrix.shard == 1',
  run: 'set -o pipefail\nmkdir -p artifacts/weekly-payout-owned-pause\npython3 -B scripts/ci/test-weekly-postpaid-quality-postgres.py --repo . --candidate-source scripts/ci/fixtures/weekly-postpaid-quality/after-scope.json --before-source scripts/ci/fixtures/weekly-postpaid-quality/before-scope.json --prepare-source scripts/ci/fixtures/weekly-postpaid-quality/prepare.sql --catalog scripts/ci/fixtures/weekly-postpaid-quality/actual-owners.json --pg-bin /usr/lib/postgresql/17/bin --scratch "$RUNNER_TEMP" --output artifacts/weekly-payout-owned-pause/postpaid-quality.json\npython3 -B scripts/ci/test-weekly-postpaid-discovery-postgres.py --repo . --before-scope scripts/ci/fixtures/weekly-postpaid-quality/before-scope.json --after-scope scripts/ci/fixtures/weekly-postpaid-quality/after-scope.json --before-eligible scripts/ci/fixtures/weekly-postpaid-quality/before-discovery.sql --after-eligible scripts/ci/fixtures/weekly-postpaid-quality/after-discovery.sql --pg-bin /usr/lib/postgresql/17/bin --scratch "$RUNNER_TEMP" --output artifacts/weekly-payout-owned-pause/postpaid-discovery.json\npython3 -B scripts/ci/test-weekly-postpaid-migration-postgres.py --candidate supabase/migrations/20261031162838_qualify_paid_weekly_statement_evidence_before_replaying_cash.sql --owners scripts/ci/fixtures/weekly-postpaid-quality/actual-owners.json --discovery scripts/ci/fixtures/weekly-postpaid-quality/actual-discovery-owners.json --pg-bin /usr/lib/postgresql/17/bin --scratch "$RUNNER_TEMP" --output artifacts/weekly-payout-owned-pause/postpaid-migration.json\n',
};

const normalizePostpaidQualityAddition = (job: { steps: Array<Record<string, unknown>> }) => {
  const start = job.steps.findIndex((step) => step.name === postpaidQualityStep.name);
  expect(job.steps.filter((step) => step.name === postpaidQualityStep.name)).toHaveLength(1);
  expect(job.steps[start - 1]?.name).toBe(
    'Original weekly financial rounds wait for the concurrent physical fleet ACK'
  );
  // Exact shape rejects added env/continue-on-error as well as changed commands.
  expect(job.steps[start]).toStrictEqual(postpaidQualityStep);
  expect(job.steps[start + 1]?.name).toBe('Preserve original weekly payout qualification evidence');
  job.steps.splice(start, 1);
};

const mysteryAwardOrderStep = {
  name: 'Mystery award pages retain every tied reveal exactly once',
  if: 'matrix.shard == 2',
  env: { PG_BIN: '/usr/lib/postgresql/17/bin' },
  run: 'python3 -B scripts/ci/test-mystery-award-page-order.py --pg-bin "$PG_BIN" --scratch "${{ runner.temp }}"',
};

const normalizeMysteryAwardOrderAddition = (job: { steps: Array<Record<string, unknown>> }) => {
  const start = job.steps.findIndex((step) => step.name === mysteryAwardOrderStep.name);
  expect(job.steps.filter((step) => step.name === mysteryAwardOrderStep.name)).toHaveLength(1);
  expect(job.steps[start]).toStrictEqual(mysteryAwardOrderStep);
  expect(job.steps[start + 1]?.name).toBe(
    'Weekly linked proofs preserve original windows and paid books'
  );
  // Enforce the exact new gate before retaining all historical workflow pins.
  job.steps.splice(start, 1);
};

const freeBuyCutoffStep = {
  name: 'Free Buy promo money moves at the cutoff, never at sign-up',
  if: 'matrix.shard == 2',
  env: {
    PG17_BINDIR: '/usr/lib/postgresql/17/bin',
    FREE_BUY_CUTOFF_PG_SCRATCH_PARENT: '${{ runner.temp }}',
  },
  run: 'bash scripts/dev/test-free-buy-cutoff-postgres.sh',
};

const normalizeFreeBuyCutoffAddition = (job: { steps: Array<Record<string, unknown>> }) => {
  const start = job.steps.findIndex((step) => step.name === freeBuyCutoffStep.name);
  expect(job.steps.filter((step) => step.name === freeBuyCutoffStep.name)).toHaveLength(1);
  expect(job.steps[start - 1]?.name).toBe(
    'Retired VIP points cannot earn, spend, or mutate historical balances'
  );
  expect(job.steps[start]).toStrictEqual(freeBuyCutoffStep);
  expect(job.steps[start + 1]?.name).toBe(
    'Digest Lightning Funding And Ticket Bounty Native PostgreSQL'
  );
  // Enforce the exact owner acceptance gate before retaining every prior job hash.
  job.steps.splice(start, 1);
};

const scheduleRequestStep = {
  name: 'Schedule creates retain their original request receipt',
  if: 'matrix.shard == 3',
  env: { PG_BIN: '/usr/lib/postgresql/17/bin' },
  run: 'python3 -B scripts/ci/test-schedule-request.py --work-root "${{ runner.temp }}" --output artifacts/schedule-request',
};
const normalizeScheduleRequestAddition = (job: { steps: Array<Record<string, unknown>> }) => {
  const index = job.steps.findIndex((step) => step.name === scheduleRequestStep.name);
  expect(job.steps.filter((step) => step.name === scheduleRequestStep.name)).toHaveLength(1);
  expect(job.steps[index - 1]?.name).toBe('A schedule keeps its time zone across daylight saving');
  expect(job.steps[index]).toStrictEqual(scheduleRequestStep);
  expect(job.steps[index + 1]?.name).toBe('Every Diamond SQL acceptance runner is listed');
  job.steps.splice(index, 1);
};

const tournamentCreateRequestStep = {
  name: 'Tournament creates retain their original request receipt',
  if: 'matrix.shard == 3',
  env: { PG_BIN: '/usr/lib/postgresql/17/bin' },
  run: 'python3 -B scripts/ci/test-tournament-create-request.py --work-root "${{ runner.temp }}" --output artifacts/tournament-create-request',
};
const normalizeTournamentCreateRequest = (job: { steps: Array<Record<string, unknown>> }) => {
  const index = job.steps.findIndex((step) => step.name === tournamentCreateRequestStep.name);
  expect(job.steps.filter((step) => step.name === tournamentCreateRequestStep.name)).toHaveLength(
    1
  );
  expect(job.steps[index - 1]?.name).toBe(
    'Diamond own hand history admits automatic membership and stays private'
  );
  expect(job.steps[index]).toStrictEqual(tournamentCreateRequestStep);
  expect(job.steps[index + 1]?.name).toBe('A schedule keeps its time zone across daylight saving');
  job.steps.splice(index, 1);
};

const cashDecisionGate = {
  name: 'Cash street decision and board image gate',
  if: 'matrix.shard == 2',
  env: { LIVE_TURN_DIST: 'dist' },
  run: 'npx playwright test -c playwright.live-turn.config.ts tests/live-turn/cash-street-decision.pw.ts',
};

const lightningHeroCardsGate = {
  name: 'Lightning hero cards gate',
  if: 'matrix.shard == 1',
  env: { LIVE_TURN_DIST: 'dist' },
  run: 'npx playwright test -c playwright.live-turn.config.ts tests/live-turn/lightning-hero-cards.pw.ts',
};

const normalizeLightningHeroCardsAddition = (job: { steps: Array<Record<string, unknown>> }) => {
  const start = job.steps.findIndex((step) => step.name === lightningHeroCardsGate.name);
  expect(job.steps.filter((step) => step.name === lightningHeroCardsGate.name)).toHaveLength(1);
  expect(job.steps[start - 1]?.name).toBe(cashDecisionGate.name);
  expect(job.steps[start]).toStrictEqual(lightningHeroCardsGate);
  expect(job.steps[start + 1]?.name).toBe('Stop the shared preview');
  // Enforce the exact added browser gate (2026-11-09, a Lightning hero always
  // holds the cards they were dealt), retaining every historical job hash.
  job.steps.splice(start, 1);
};

const tournamentRebuyHeroCardsGate = {
  name: 'Tournament rebuy hero cards gate',
  if: 'matrix.shard == 1',
  env: { LIVE_TURN_DIST: 'dist' },
  run: 'npx playwright test -c playwright.live-turn.config.ts tests/live-turn/tournament-rebuy-hero-cards.pw.ts --project=chromium',
};

const normalizeTournamentRebuyHeroCardsAddition = (job: {
  steps: Array<Record<string, unknown>>;
}) => {
  const start = job.steps.findIndex((step) => step.name === tournamentRebuyHeroCardsGate.name);
  expect(job.steps.filter((step) => step.name === tournamentRebuyHeroCardsGate.name)).toHaveLength(
    1
  );
  expect(job.steps[start - 1]?.name).toBe(lightningHeroCardsGate.name);
  expect(job.steps[start]).toStrictEqual(tournamentRebuyHeroCardsGate);
  expect(job.steps[start + 1]?.name).toBe('Stop the shared preview');
  // Enforce the exact added browser gate (2026-11-10, a tournament rebuy is
  // taking a seat again), retaining every historical job hash.
  job.steps.splice(start, 1);
};

/**
 * The step limits of 2026-12-26 (tests/a-stalled-step-stops-and-says-its-name),
 * judged here exactly and taken off, so every historical job hash still holds.
 */
const STEP_LIMITS: Array<[string, string, number]> = [
  ['typecheck_chip_journal', 'Chip journal transactions survive failures and replays', 18],
  ['typecheck_fleet_throughput', 'Evaluate fleet throughput against live dealing capacity', 20],
  ['unit_shards', 'Run Test Suite', 15],
  ['server_shards', 'Build the exact server tree (as engine prequalification does)', 9],
  ['server_shards', 'Full server test suite', 27],
  ['server_repository_readers', 'Every engine test that reads the repository outside server/', 25],
  ['build', 'Build', 6],
  ['css-beats-build', 'Build this commit', 6],
  ['css-beats-e2e', 'Build this commit', 6],
  ['css-beats-e2e', "Run the beats against this commit's CSS", 18],
  ['css-beats-e2e', 'Phone table bottom row, hero seat and notch gate', 15],
  ['css-beats-e2e', 'Phone table dealer button gate', 12],
  ['css-beats-components', "Run the beats against this commit's CSS", 18],
  ['diamond-playfield-e2e', 'Run the Diamond playfields', 18],
];
type Jobs = Record<string, { steps: Array<Record<string, any>> }>;
const takeOffStepLimits = (jobs: Jobs) => {
  for (const [job, name, minutes] of STEP_LIMITS) {
    const found = jobs[job].steps.filter((step) => step.name === name);
    expect(found, `${job}: ${name}`).toHaveLength(1);
    expect(found[0]['timeout-minutes'], `${job}: ${name}`).toBe(minutes);
    delete found[0]['timeout-minutes'];
  }
  // The build download that is asked for twice.
  const steps = jobs['css-beats-e2e'].steps;
  const at = steps.findIndex((step) => step.name === "Download this run's browser build");
  const [first, second] = [steps[at], steps[at + 1]];
  expect(second.name).toBe(
    'Download the browser build once more when the first try did not finish'
  );
  expect(second.if).toBe(`steps.browser_build_load.outcome == 'failure' && ${first.if}`);
  expect([second.uses, second.with]).toEqual([first.uses, first.with]);
  expect([first.id, first['continue-on-error'], first['timeout-minutes']]).toEqual([
    'browser_build_load',
    true,
    2,
  ]);
  for (const key of ['id', 'continue-on-error', 'timeout-minutes']) delete first[key];
  steps.splice(at + 1, 1);
  // The tests that read the clock run in the unit job (2026-12-26); their law:
  // a-test-that-reads-the-clock-runs-at-the-hours-that-break-it.
  const unit = jobs.unit_shards.steps;
  const clock = unit.findIndex((step) => String(step.run).includes('scripts/ci/clock-tests.mjs'));
  expect(unit[clock - 1].name).toBe('Run Test Suite');
  unit.splice(clock, 1);
};
takeOffStepLimits(ci.jobs);

const phoneTableLayoutGate = {
  name: 'Phone table bottom row, hero seat and notch gate',
  if: 'matrix.shard == 3',
  env: { LIVE_TURN_DIST: 'dist' },
  run: 'npx playwright test -c playwright.live-turn.config.ts tests/live-turn/phone-table-layout.pw.ts --project=chromium --grep-invert "the dealer button never hides a bet"',
};

const normalizePhoneTableLayoutAddition = (job: { steps: Array<Record<string, unknown>> }) => {
  const start = job.steps.findIndex((step) => step.name === phoneTableLayoutGate.name);
  expect(job.steps.filter((step) => step.name === phoneTableLayoutGate.name)).toHaveLength(1);
  expect(job.steps[start - 1]?.name).toBe(tournamentRebuyHeroCardsGate.name);
  expect(job.steps[start]).toStrictEqual(phoneTableLayoutGate);
  expect(job.steps[start + 1]?.name).toBe('Stop the shared preview');
  // Enforce the exact added browser gate (2026-11-11, the phone table's
  // bottom row, hero seat, action pill and notch), retaining every
  // historical job hash.
  job.steps.splice(start, 1);
};

const phoneTableDealerGate = {
  name: 'Phone table dealer button gate',
  if: 'matrix.shard == 5',
  env: { LIVE_TURN_DIST: 'dist' },
  run: 'npx playwright test -c playwright.live-turn.config.ts tests/live-turn/phone-table-layout.pw.ts --project=chromium --grep "the dealer button never hides a bet"',
};

const normalizePhoneTableDealerAddition = (job: { steps: Array<Record<string, unknown>> }) => {
  const start = job.steps.findIndex((step) => step.name === phoneTableDealerGate.name);
  expect(job.steps.filter((step) => step.name === phoneTableDealerGate.name)).toHaveLength(1);
  expect(job.steps[start - 1]?.name).toBe(phoneTableLayoutGate.name);
  expect(job.steps[start]).toStrictEqual(phoneTableDealerGate);
  expect(job.steps[start + 1]?.name).toBe('Stop the shared preview');
  // Enforce the exact added browser gate (2026-12-26, the phone table's spec
  // cut in two by one phrase), retaining every historical job hash.
  job.steps.splice(start, 1);
};

const movedSeatGate = {
  name: 'Moved seat never flashes gate',
  if: 'matrix.shard == 2',
  env: { LIVE_TURN_DIST: 'dist' },
  run: 'npx playwright test -c playwright.live-turn.config.ts tests/live-turn/moved-seat.pw.ts tests/live-turn/arriving-at-a-table.pw.ts --project=chromium',
};

const normalizeMovedSeatAddition = (job: { steps: Array<Record<string, unknown>> }) => {
  const start = job.steps.findIndex((step) => step.name === movedSeatGate.name);
  expect(job.steps.filter((step) => step.name === movedSeatGate.name)).toHaveLength(1);
  expect(job.steps[start - 1]?.name).toBe(phoneTableDealerGate.name);
  expect(job.steps[start]).toStrictEqual(movedSeatGate);
  expect(job.steps[start + 1]?.name).toBe('Stop the shared preview');
  // Enforce the exact added browser gate (2026-12-22, a moved seat changes
  // tables once), retaining every historical job hash.
  job.steps.splice(start, 1);
};

const normalizeCashDecisionAddition = (job: { steps: Array<Record<string, unknown>> }) => {
  const start = job.steps.findIndex((step) => step.name === cashDecisionGate.name);
  expect(job.steps.filter((step) => step.name === cashDecisionGate.name)).toHaveLength(1);
  expect(job.steps[start - 1]?.name).toBe('Push enrollment opt-in browser gate');
  expect(job.steps[start]).toStrictEqual(cashDecisionGate);
  expect(job.steps[start + 1]?.name).toBe('Stop the shared preview');
  // Validate the exact new browser gate, retaining every historical job hash.
  job.steps.splice(start, 1);
};

const tournamentLockSteps = [
  {
    name: 'Receipt replay releases locks and player statistics keep key order',
    id: 'replay_locks_and_player_stats_keys',
    if: 'matrix.shard == 7',
    env: {
      PG_BIN: '/usr/lib/postgresql/17/bin',
    },
    run: 'mkdir -p "$RUNNER_TEMP/replay_locks_and_player_stats_keys"\npython3 -B scripts/qualification/replay-locks-and-player-stats-keys.py \\\n  --work "$RUNNER_TEMP/replay_locks_and_player_stats_keys/cluster" \\\n  --out "$RUNNER_TEMP/replay_locks_and_player_stats_keys/result.json" \\\n  > "$RUNNER_TEMP/replay_locks_and_player_stats_keys/run.log" 2>&1\n',
  },
  {
    name: 'Retain Receipt replay releases locks and player statistics keep key order',
    if: 'always() && matrix.shard == 7 && contains(fromJSON(\'["success", "failure", "cancelled"]\'), steps.replay_locks_and_player_stats_keys.outcome)',
    uses: 'actions/upload-artifact@v4',
    with: {
      name: 'replay_locks_and_player_stats_keys-${{ github.run_id }}-${{ github.run_attempt }}',
      path: '${{ runner.temp }}/replay_locks_and_player_stats_keys/result.json\n${{ runner.temp }}/replay_locks_and_player_stats_keys/run.log\n${{ runner.temp }}/replay_locks_and_player_stats_keys/cluster/pg/postgres.log\n',
      'if-no-files-found': 'error',
      'retention-days': 7,
    },
  },
  {
    name: 'Commission and tournament writers preserve measured lock order',
    id: 'chip_deadlocks',
    if: 'matrix.shard == 9',
    env: {
      PG_BIN: '/usr/lib/postgresql/17/bin',
    },
    run: 'mkdir -p "$RUNNER_TEMP/chip_deadlocks"\npython3 -B scripts/qualification/chip-deadlocks.py \\\n  --work "$RUNNER_TEMP/chip_deadlocks/cluster" \\\n  --out "$RUNNER_TEMP/chip_deadlocks/result.json" \\\n  > "$RUNNER_TEMP/chip_deadlocks/run.log" 2>&1\n',
  },
  {
    name: 'Retain Commission and tournament writers preserve measured lock order',
    if: 'always() && matrix.shard == 9 && contains(fromJSON(\'["success", "failure", "cancelled"]\'), steps.chip_deadlocks.outcome)',
    uses: 'actions/upload-artifact@v4',
    with: {
      name: 'chip_deadlocks-${{ github.run_id }}-${{ github.run_attempt }}',
      path: '${{ runner.temp }}/chip_deadlocks/result.json\n${{ runner.temp }}/chip_deadlocks/run.log\n${{ runner.temp }}/chip_deadlocks/cluster/pg/postgres.log\n',
      'if-no-files-found': 'error',
      'retention-days': 7,
    },
  },
];
const normalizeTournamentLockAddition = (job: { steps: Array<Record<string, unknown>> }) => {
  const start = job.steps.findIndex((step) => step.name === tournamentLockSteps[0].name);
  for (const step of tournamentLockSteps)
    expect(job.steps.filter((actual) => actual.name === step.name)).toHaveLength(1);
  expect(job.steps[start - 1]?.name).toBe('Retain original Breakfast witness qualification');
  expect(job.steps.slice(start, start + 4)).toStrictEqual(tournamentLockSteps);
  expect(job.steps[start + 4]?.name).toBe('Stall closure requires an exact recorded hand');
  // Validate only this exact addition before preserving every existing workflow fingerprint.
  job.steps.splice(start, 4);
};

const stallProgressStep = {
  name: 'Stall closure requires an exact recorded hand',
  if: 'matrix.shard == 7',
  env: { PG_BIN: '/usr/lib/postgresql/17/bin' },
  run: 'python3 -B scripts/ci/test-stall-progress-proof.py',
};
const nov30IncidentSteps = [
  {
    name: 'November incident cleanup and financial continuations preserve readers and receipts',
    id: 'nov30_incident_recovery',
    if: 'matrix.shard == 7',
    env: { PG_BIN: '/usr/lib/postgresql/17/bin', TMPDIR: '${{ runner.temp }}' },
    run:
      'mkdir -p "$RUNNER_TEMP/nov30-incident-recovery"\n' +
      'python3 -B scripts/ci/test-nov30-incident-recovery-postgres.py \\\n' +
      '  --output "$RUNNER_TEMP/nov30-incident-recovery" \\\n' +
      '  > "$RUNNER_TEMP/nov30-incident-recovery/run.log" 2>&1\n',
  },
  {
    name: 'Retain November incident native behavior proof',
    if: 'always() && matrix.shard == 7 && contains(fromJSON(\'["success", "failure", "cancelled"]\'), steps.nov30_incident_recovery.outcome)',
    uses: 'actions/upload-artifact@v4',
    with: {
      name: 'nov30-incident-recovery-${{ github.run_id }}-${{ github.run_attempt }}',
      path:
        '${{ runner.temp }}/nov30-incident-recovery/result.json\n' +
        '${{ runner.temp }}/nov30-incident-recovery/run.log\n' +
        '${{ runner.temp }}/nov30-incident-recovery/postgres.log\n',
      'if-no-files-found': 'error',
      'retention-days': 7,
    },
  },
];
const normalizeNov30IncidentAddition = (job: { steps: Array<Record<string, unknown>> }) => {
  const start = job.steps.findIndex((step) => step.name === nov30IncidentSteps[0].name);
  for (const step of nov30IncidentSteps)
    expect(job.steps.filter((actual) => actual.name === step.name)).toHaveLength(1);
  expect(job.steps[start - 1]?.name).toBe(
    'Retain Commission and tournament writers preserve measured lock order'
  );
  expect(job.steps.slice(start, start + 2)).toStrictEqual(nov30IncidentSteps);
  expect(job.steps[start + 2]?.name).toBe(stallProgressStep.name);
  // Pin the complete proof and retained evidence before preserving every prior job hash.
  job.steps.splice(start, 2);
};
const normalizeStallProgressAddition = (job: { steps: Array<Record<string, unknown>> }) => {
  const index = job.steps.findIndex((step) => step.name === stallProgressStep.name);
  expect(job.steps.filter((step) => step.name === stallProgressStep.name)).toHaveLength(1);
  expect(job.steps[index - 1]?.name).toBe('Retain original Breakfast witness qualification');
  expect(job.steps[index]).toStrictEqual(stallProgressStep);
  expect(job.steps[index + 1]?.name).toBe('Certified V31 PostgreSQL 17 behavior gate');
  // Enforce the exact additional gate, preserving every historical job fingerprint.
  job.steps.splice(index, 1);
};

// HA-10878-1 (#10878): the Horse option switch evidence guard, proven on a throwaway PostgreSQL 17 beside the stall
// proof on shard 7.
const horseOptionSwitchEvidenceStep = {
  name: 'The Horse option switch writes on only with its authority, and keeps off and clear',
  if: 'matrix.shard == 8',
  env: { PG_BIN: '/usr/lib/postgresql/17/bin', TMPDIR: '${{ runner.temp }}' },
  run: 'bash scripts/ci/test-horse-option-switch-evidence-postgres.sh',
};
// Signup notification repair (PR #13109): the club join receipt proof runs on accounting shard 8
// directly after the Horse option switch evidence proof and before the V31 behavior gate.
const clubJoinNotificationStep = {
  name: 'A club join persists its inviter notification receipt',
  if: 'matrix.shard == 8',
  'timeout-minutes': 15,
  env: { PG_BIN: '/usr/lib/postgresql/17/bin', TMPDIR: '${{ runner.temp }}' },
  run: 'python3 -B scripts/ci/test-recorded-referral-placement.py',
};
const normalizeClubJoinNotificationAddition = (job: { steps: Array<Record<string, unknown>> }) => {
  const index = job.steps.findIndex((step) => step.name === clubJoinNotificationStep.name);
  expect(job.steps.filter((step) => step.name === clubJoinNotificationStep.name)).toHaveLength(1);
  expect(job.steps[index - 1]?.name).toBe(horseOptionSwitchEvidenceStep.name);
  expect(job.steps[index]).toStrictEqual(clubJoinNotificationStep);
  expect(job.steps[index + 1]?.name).toBe('Certified V31 PostgreSQL 17 behavior gate');
  // Enforce the exact added native gate, preserving every historical job fingerprint.
  job.steps.splice(index, 1);
};

// Message notification repair (PR #13111): the send intent proof runs on accounting shard 8
// directly after the shared PostgreSQL 17 installation and before the MTT lobby entries proof.
const messageNotificationIntentStep = {
  name: 'A message commits notification intent before returning success',
  if: 'matrix.shard == 8',
  'timeout-minutes': 15,
  env: { PG_BIN: '/usr/lib/postgresql/17/bin', TMPDIR: '${{ runner.temp }}' },
  run: 'python3 -B scripts/ci/test-message-notification-intent.py',
};
const normalizeMessageNotificationIntentAddition = (job: {
  steps: Array<Record<string, unknown>>;
}) => {
  const index = job.steps.findIndex((step) => step.name === messageNotificationIntentStep.name);
  expect(job.steps.filter((step) => step.name === messageNotificationIntentStep.name)).toHaveLength(
    1
  );
  expect(job.steps[index - 1]?.name).toBe(
    'Install PostgreSQL 17 tools without a default database service'
  );
  expect(job.steps[index]).toStrictEqual(messageNotificationIntentStep);
  expect(job.steps[index + 1]?.name).toBe(
    'MTT lobby entries count committed registrations and rebuys'
  );
  // Enforce the exact added native gate, preserving every historical job fingerprint.
  job.steps.splice(index, 1);
};

const normalizeHorseOptionSwitchEvidenceAddition = (job: {
  steps: Array<Record<string, unknown>>;
}) => {
  const index = job.steps.findIndex((step) => step.name === horseOptionSwitchEvidenceStep.name);
  expect(job.steps.filter((step) => step.name === horseOptionSwitchEvidenceStep.name)).toHaveLength(
    1
  );
  expect(job.steps[index - 1]?.name).toBe('Stall closure requires an exact recorded hand');
  expect(job.steps[index]).toStrictEqual(horseOptionSwitchEvidenceStep);
  expect(job.steps[index + 1]?.name).toBe('Certified V31 PostgreSQL 17 behavior gate');
  // Enforce the exact additional gate, preserving every historical job fingerprint.
  job.steps.splice(index, 1);
};

const undrawnSpinSteps = [
  {
    name: 'Undrawn Spin cancellation returns exact gross entries atomically',
    if: 'matrix.shard == 4',
    run: 'python3 -B scripts/ci/test-undrawn-spin-cancellation.py \\\n  --evidence artifacts/undrawn-spin-cancellation \\\n  --work-root "$RUNNER_TEMP/undrawn-spin-work" \\\n  --socket-root "$RUNNER_TEMP/undrawn-spin-socket" \\\n  --pg-bin /usr/lib/postgresql/17/bin\n',
  },
  {
    name: 'Retain undrawn Spin cancellation evidence',
    if: 'always() && matrix.shard == 4',
    uses: 'actions/upload-artifact@v4',
    with: {
      name: 'undrawn-spin-cancellation-${{ github.run_id }}-${{ github.run_attempt }}',
      path: 'artifacts/undrawn-spin-cancellation/',
      'retention-days': 7,
      'if-no-files-found': 'error',
    },
  },
];
const normalizeUndrawnSpinAddition = (job: { steps: Array<Record<string, unknown>> }) => {
  const start = job.steps.findIndex((step) => step.name === undrawnSpinSteps[0].name);
  for (const step of undrawnSpinSteps)
    expect(job.steps.filter((actual) => actual.name === step.name)).toHaveLength(1);
  expect(job.steps[start - 1]?.name).toBe(
    'Cancellation admission cannot queue ahead of unrelated hands'
  );
  expect(job.steps.slice(start, start + 2)).toStrictEqual(undrawnSpinSteps);
  expect(job.steps[start + 2]?.name).toBe(
    'Retain cancellation admission and funded rollback evidence'
  );
  job.steps.splice(start, 2);
};

// Incident 7e8dce13 (2026-11-24): a Spin's third paid seat is proven net of refunds, on a throwaway
// PostgreSQL 17 directly after the undrawn Spin cancellation proof on shard 4.
const spinNetOfRefundsSteps = [
  {
    name: "A Spin's third paid seat is proven net of refunds",
    if: 'matrix.shard == 4',
    run: 'python3 -B scripts/ci/test-spin-books-net-of-refunds.py \\\n  --evidence artifacts/spin-books-net-of-refunds \\\n  --work-root "$RUNNER_TEMP/spin-net-refund-work" \\\n  --socket-root "$RUNNER_TEMP/spin-net-refund-socket" \\\n  --pg-bin /usr/lib/postgresql/17/bin\n',
  },
  {
    name: 'Retain Spin net-of-refunds booking evidence',
    if: 'always() && matrix.shard == 4',
    uses: 'actions/upload-artifact@v4',
    with: {
      name: 'spin-books-net-of-refunds-${{ github.run_id }}-${{ github.run_attempt }}',
      path: 'artifacts/spin-books-net-of-refunds/',
      'retention-days': 7,
      'if-no-files-found': 'error',
    },
  },
];
const normalizeSpinNetOfRefundsAddition = (job: { steps: Array<Record<string, unknown>> }) => {
  const start = job.steps.findIndex((step) => step.name === spinNetOfRefundsSteps[0].name);
  for (const step of spinNetOfRefundsSteps)
    expect(job.steps.filter((actual) => actual.name === step.name)).toHaveLength(1);
  expect(job.steps[start - 1]?.name).toBe('Retain undrawn Spin cancellation evidence');
  expect(job.steps.slice(start, start + 2)).toStrictEqual(spinNetOfRefundsSteps);
  // Enforce the exact additional gate, preserving every historical job fingerprint.
  job.steps.splice(start, 2);
};

const finishUnionSteps = [
  {
    name: 'Tournament finish leaves the union cash-hand wallet available',
    id: 'finish_union_wallet',
    if: 'matrix.shard == 3',
    env: { PG_BIN: '/usr/lib/postgresql/17/bin' },
    run: 'python3 scripts/ci/test-a-finish-does-not-hold-the-union-wallet.py',
  },
  {
    name: 'Retain finish and cash-hand lock evidence',
    if: 'always() && matrix.shard == 3 && contains(fromJSON(\'["success", "failure", "cancelled"]\'), steps.finish_union_wallet.outcome)',
    uses: 'actions/upload-artifact@v4',
    with: {
      name: 'finish-union-wallet-${{ github.run_id }}-${{ github.run_attempt }}',
      path: 'artifacts/finish-union-wallet-lock/',
      'if-no-files-found': 'error',
      'retention-days': 7,
    },
  },
];
const normalizeFinishUnionAddition = (job: { steps: Array<Record<string, unknown>> }) => {
  const start = job.steps.findIndex((step) => step.name === finishUnionSteps[0].name);
  for (const step of finishUnionSteps)
    expect(job.steps.filter((actual) => actual.name === step.name)).toHaveLength(1);
  expect(job.steps[start - 1]?.name).toBe('Atomic departures, ownership, rollback and concurrency');
  expect(job.steps.slice(start, start + 2)).toStrictEqual(finishUnionSteps);
  expect(job.steps[start + 2]?.name).toBe('Accepted eliminations preserve parked source custody');
  job.steps.splice(start, 2);
};

const guaranteeFundingWatchStep = {
  name: "Guarantee funding is watched both ways on production's definitions",
  if: 'matrix.shard == 1',
  env: { PG_BIN: '/usr/lib/postgresql/17/bin', TMPDIR: '${{ runner.temp }}' },
  run: 'python3 -B scripts/ci/test-guarantee-funding-watch.py',
};
const normalizeGuaranteeFundingWatchAddition = (job: { steps: Array<Record<string, unknown>> }) => {
  const index = job.steps.findIndex((step) => step.name === guaranteeFundingWatchStep.name);
  expect(job.steps.filter((step) => step.name === guaranteeFundingWatchStep.name)).toHaveLength(1);
  expect(job.steps[index - 1]?.name).toBe(
    'Midway daily bounty freezeout preserves the owner contract'
  );
  expect(job.steps[index]).toStrictEqual(guaranteeFundingWatchStep);
  expect(job.steps[index + 1]?.name).toBe(
    'Owner alerts preserve the actual finding through the real PostgreSQL trigger'
  );
  // Enforce the exact added native gate (owner's full-buy-in guarantee rule,
  // 2026-11-05), preserving every historical job fingerprint.
  job.steps.splice(index, 1);
};

const bountyOnlyFinalTwoStep = {
  name: 'A bounty only PKO ends with two players on native PostgreSQL',
  if: 'matrix.shard == 1',
  env: { PG_BIN: '/usr/lib/postgresql/17/bin', TMPDIR: '${{ runner.temp }}' },
  run: 'python3 -B scripts/ci/test-bounty-only-pko-final-two.py',
};
const normalizeBountyOnlyFinalTwoAddition = (job: { steps: Array<Record<string, unknown>> }) => {
  const index = job.steps.findIndex((step) => step.name === bountyOnlyFinalTwoStep.name);
  expect(job.steps.filter((step) => step.name === bountyOnlyFinalTwoStep.name)).toHaveLength(1);
  expect(job.steps[index - 1]?.name).toBe(guaranteeFundingWatchStep.name);
  expect(job.steps[index]).toStrictEqual(bountyOnlyFinalTwoStep);
  expect(job.steps[index + 1]?.name).toBe(
    'Owner alerts preserve the actual finding through the real PostgreSQL trigger'
  );
  // Enforce the exact added native gate (owner rule 2026-11-05: a bounty only
  // PKO ends with two players), preserving every historical job fingerprint.
  job.steps.splice(index, 1);
};

const bountyOnlyFinalTwoWatchStep = {
  name: 'A bounty only final two payout is watched on native PostgreSQL',
  if: 'matrix.shard == 1',
  env: { PG_BIN: '/usr/lib/postgresql/17/bin', TMPDIR: '${{ runner.temp }}' },
  run: 'python3 -B scripts/ci/test-bounty-only-final-two-watch.py',
};
const normalizeBountyOnlyFinalTwoWatchAddition = (job: {
  steps: Array<Record<string, unknown>>;
}) => {
  const index = job.steps.findIndex((step) => step.name === bountyOnlyFinalTwoWatchStep.name);
  expect(job.steps.filter((step) => step.name === bountyOnlyFinalTwoWatchStep.name)).toHaveLength(
    1
  );
  expect(job.steps[index - 1]?.name).toBe(bountyOnlyFinalTwoStep.name);
  expect(job.steps[index]).toStrictEqual(bountyOnlyFinalTwoWatchStep);
  expect(job.steps[index + 1]?.name).toBe(
    'Owner alerts preserve the actual finding through the real PostgreSQL trigger'
  );
  // Enforce the exact added native gate (owner rule 2026-11-05: both final
  // two heads are proven paid), preserving every historical job fingerprint.
  job.steps.splice(index, 1);
};

const sweepGatePendingWorkStep = {
  name: 'The sweep gate reads pending bounty work on native PostgreSQL',
  if: 'matrix.shard == 1',
  env: { PG_BIN: '/usr/lib/postgresql/17/bin', TMPDIR: '${{ runner.temp }}' },
  run: 'python3 -B scripts/ci/test-sweep-gate-pending-bounty-work.py',
};
const normalizeSweepGatePendingWorkAddition = (job: { steps: Array<Record<string, unknown>> }) => {
  const index = job.steps.findIndex((step) => step.name === sweepGatePendingWorkStep.name);
  expect(job.steps.filter((step) => step.name === sweepGatePendingWorkStep.name)).toHaveLength(1);
  expect(job.steps[index - 1]?.name).toBe(bountyOnlyFinalTwoWatchStep.name);
  expect(job.steps[index]).toStrictEqual(sweepGatePendingWorkStep);
  expect(job.steps[index + 1]?.name).toBe(
    'Owner alerts preserve the actual finding through the real PostgreSQL trigger'
  );
  // Enforce the exact added native gate (2026-11-06: the per-sweep bounty gate
  // reads pending work, not every marker), preserving every historical job
  // fingerprint.
  job.steps.splice(index, 1);
};

const realtimeReviveRecordedStep = {
  name: 'A realtime revive is recorded on native PostgreSQL',
  if: 'matrix.shard == 1',
  env: { PG_BIN: '/usr/lib/postgresql/17/bin', TMPDIR: '${{ runner.temp }}' },
  run: 'python3 -B scripts/ci/test-realtime-revive-is-recorded.py',
};
const normalizeRealtimeReviveRecordedAddition = (job: {
  steps: Array<Record<string, unknown>>;
}) => {
  const index = job.steps.findIndex((step) => step.name === realtimeReviveRecordedStep.name);
  expect(job.steps.filter((step) => step.name === realtimeReviveRecordedStep.name)).toHaveLength(1);
  expect(job.steps[index - 1]?.name).toBe(sweepGatePendingWorkStep.name);
  expect(job.steps[index]).toStrictEqual(realtimeReviveRecordedStep);
  expect(job.steps[index + 1]?.name).toBe(
    'Owner alerts preserve the actual finding through the real PostgreSQL trigger'
  );
  // Enforce the exact added native gate (2026-11-06: a forced realtime revive
  // is recorded durably), preserving every historical job fingerprint.
  job.steps.splice(index, 1);
};

const heldPlaceTwoStep = {
  name: 'The final two close never dies on a held place two on native PostgreSQL',
  if: 'matrix.shard == 1',
  env: { PG_BIN: '/usr/lib/postgresql/17/bin', TMPDIR: '${{ runner.temp }}' },
  run: 'python3 -B scripts/ci/test-final-two-close-held-place-two.py',
};
const normalizeHeldPlaceTwoAddition = (job: { steps: Array<Record<string, unknown>> }) => {
  const index = job.steps.findIndex((step) => step.name === heldPlaceTwoStep.name);
  expect(job.steps.filter((step) => step.name === heldPlaceTwoStep.name)).toHaveLength(1);
  expect(job.steps[index - 1]?.name).toBe(realtimeReviveRecordedStep.name);
  expect(job.steps[index]).toStrictEqual(heldPlaceTwoStep);
  expect(job.steps[index + 1]?.name).toBe(
    'Owner alerts preserve the actual finding through the real PostgreSQL trigger'
  );
  // Enforce the exact added native gate (2026-11-07: a transiently held
  // finishing place 2 is answered, not raised as 23505, so a bounty only PKO
  // really ends at two), preserving every historical job fingerprint.
  job.steps.splice(index, 1);
};

describe('required CI uses a closed standard hosted capacity recovery', () => {
  for (const [name, job, standard] of jobs) {
    it(name + ' permits only its fixed standard hosted OS', () => {
      expect(job['runs-on']).toBe(standard);
      expect(job['runs-on']).not.toMatch(/ca-linux|self-hosted|vars\./);
    });
  }

  it.each([
    'missing',
    'duplicate',
    'reordered',
    'skip',
    'continue',
    'command',
    'shell',
    'environment',
    'database-version',
    'cleanup',
  ])('refuses a %s Daily Mission receipt qualification mutation', (mutation) => {
    const job = structuredClone(ci.jobs.accounting_postgres);
    expect(() => normalizeDailyMissionReceiptAddition(structuredClone(job))).not.toThrow();
    const index = job.steps.findIndex(
      (step: { name?: string }) => step.name === dailyMissionReceiptStep.name
    );
    if (mutation === 'missing') job.steps.splice(index, 1);
    if (mutation === 'duplicate') job.steps.splice(index, 0, structuredClone(job.steps[index]));
    if (mutation === 'reordered')
      [job.steps[index - 1], job.steps[index]] = [job.steps[index], job.steps[index - 1]];
    if (mutation === 'skip') job.steps[index].if = 'false';
    if (mutation === 'continue') job.steps[index]['continue-on-error'] = true;
    if (mutation === 'command') job.steps[index].run += ' || true';
    if (mutation === 'shell') job.steps[index].shell = 'sh';
    if (mutation === 'environment') job.steps[index].env = { PGHOST: 'outside-fixture' };
    if (mutation === 'database-version')
      job.steps[index].run = job.steps[index].run.replace('/postgresql/17/', '/postgresql/16/');
    if (mutation === 'cleanup')
      job.steps[index].run = job.steps[index].run.replace(
        'trap \'pg_ctl -D "$PGHOST/data" -m fast -w stop\' EXIT\n',
        ''
      );
    expect(() => normalizeDailyMissionReceiptAddition(job)).toThrow();
  });

  it.each(['missing', 'duplicate', 'reordered', 'skip', 'continue', 'command', 'artifact'])(
    'refuses a %s tournament lock qualification mutation',
    (mutation) => {
      const job = structuredClone(ci.jobs.accounting_postgres);
      normalizeNov30IncidentAddition(job);
      expect(() => normalizeTournamentLockAddition(structuredClone(job))).not.toThrow();
      const index = job.steps.findIndex(
        (step: { id?: string }) => step.id === 'replay_locks_and_player_stats_keys'
      );
      if (mutation === 'missing') job.steps.splice(index, 1);
      if (mutation === 'duplicate') job.steps.splice(index, 0, structuredClone(job.steps[index]));
      if (mutation === 'reordered')
        [job.steps[index], job.steps[index + 2]] = [job.steps[index + 2], job.steps[index]];
      if (mutation === 'skip') job.steps[index].if = 'false';
      if (mutation === 'continue') job.steps[index]['continue-on-error'] = true;
      if (mutation === 'command') job.steps[index].run = 'true';
      if (mutation === 'artifact') job.steps[index + 1].with['if-no-files-found'] = 'ignore';
      expect(() => normalizeTournamentLockAddition(job)).toThrow();
    }
  );

  it.each([
    'missing-proof',
    'missing-artifact',
    'duplicate-proof',
    'duplicate-artifact',
    'reordered',
    'skip-proof',
    'continue-proof',
    'command',
    'environment',
    'skip-artifact',
    'artifact-policy',
    'artifact-path',
    'artifact-retention',
  ])('refuses a %s November incident qualification mutation', (mutation) => {
    const job = structuredClone(ci.jobs.accounting_postgres);
    expect(() => normalizeNov30IncidentAddition(structuredClone(job))).not.toThrow();
    const start = job.steps.findIndex(
      (step: { id?: string }) => step.id === 'nov30_incident_recovery'
    );
    if (mutation === 'missing-proof') job.steps.splice(start, 1);
    if (mutation === 'missing-artifact') job.steps.splice(start + 1, 1);
    if (mutation === 'duplicate-proof') job.steps.push(structuredClone(job.steps[start]));
    if (mutation === 'duplicate-artifact') job.steps.push(structuredClone(job.steps[start + 1]));
    if (mutation === 'reordered')
      [job.steps[start], job.steps[start + 1]] = [job.steps[start + 1], job.steps[start]];
    if (mutation === 'skip-proof') job.steps[start].if = 'false';
    if (mutation === 'continue-proof') job.steps[start]['continue-on-error'] = true;
    if (mutation === 'command') job.steps[start].run += ' || true';
    if (mutation === 'environment') job.steps[start].env.PG_BIN = '/wrong';
    if (mutation === 'skip-artifact') job.steps[start + 1].if = 'success()';
    if (mutation === 'artifact-policy') job.steps[start + 1].with['if-no-files-found'] = 'ignore';
    if (mutation === 'artifact-path') job.steps[start + 1].with.path = 'other-result.json';
    if (mutation === 'artifact-retention') job.steps[start + 1].with['retention-days'] = 1;
    expect(() => normalizeNov30IncidentAddition(job)).toThrow();
  });
  it('rejects missing, duplicate, displaced or weakened cash decision browser qualification', () => {
    const mutations = [
      (steps: Array<Record<string, unknown>>, start: number) => steps.splice(start, 1),
      (steps: Array<Record<string, unknown>>, start: number) =>
        steps.push(structuredClone(steps[start])),
      (steps: Array<Record<string, unknown>>, start: number) => {
        [steps[start - 1], steps[start]] = [steps[start], steps[start - 1]];
      },
      (steps: Array<Record<string, unknown>>, start: number) => {
        steps[start].if = 'matrix.shard == 1';
      },
      (steps: Array<Record<string, unknown>>, start: number) => {
        steps[start].env = { LIVE_TURN_DIST: 'other-dist' };
      },
      (steps: Array<Record<string, unknown>>, start: number) => {
        steps[start].run = String(steps[start].run) + ' || true';
      },
      (steps: Array<Record<string, unknown>>, start: number) => {
        steps[start]['continue-on-error'] = true;
      },
    ];
    for (const mutate of mutations) {
      const job = structuredClone(ci.jobs['css-beats-e2e']);
      const start = job.steps.findIndex(
        (step: Record<string, unknown>) => step.name === cashDecisionGate.name
      );
      mutate(job.steps, start);
      expect(() => normalizeCashDecisionAddition(job)).toThrow();
    }
  });

  it('rejects missing, duplicate, displaced or weakened stall progress qualification', () => {
    const mutations = [
      (steps: Array<Record<string, unknown>>, index: number) => steps.splice(index, 1),
      (steps: Array<Record<string, unknown>>, index: number) =>
        steps.push(structuredClone(steps[index])),
      (steps: Array<Record<string, unknown>>, index: number) => {
        [steps[index], steps[index + 1]] = [steps[index + 1], steps[index]];
      },
      (steps: Array<Record<string, unknown>>, index: number) => {
        steps[index].if = 'false';
      },
      (steps: Array<Record<string, unknown>>, index: number) => {
        steps[index].run = String(steps[index].run) + ' || true';
      },
      (steps: Array<Record<string, unknown>>, index: number) => {
        steps[index]['continue-on-error'] = true;
      },
      (steps: Array<Record<string, unknown>>, index: number) => {
        steps[index].env = { PG_BIN: '/wrong' };
      },
    ];
    for (const mutate of mutations) {
      const job = structuredClone(ci.jobs.accounting_postgres);
      const index = job.steps.findIndex(
        (step: Record<string, unknown>) => step.name === stallProgressStep.name
      );
      mutate(job.steps, index);
      expect(() => normalizeStallProgressAddition(job)).toThrow();
    }
  });

  it('rejects a missing, duplicate, displaced or weakened Horse option switch evidence proof', () => {
    const mutations = [
      (steps: Array<Record<string, unknown>>, index: number) => steps.splice(index, 1),
      (steps: Array<Record<string, unknown>>, index: number) =>
        steps.push(structuredClone(steps[index])),
      (steps: Array<Record<string, unknown>>, index: number) => {
        [steps[index], steps[index + 1]] = [steps[index + 1], steps[index]];
      },
      (steps: Array<Record<string, unknown>>, index: number) => {
        steps[index].if = 'false';
      },
      (steps: Array<Record<string, unknown>>, index: number) => {
        steps[index].run = String(steps[index].run) + ' || true';
      },
      (steps: Array<Record<string, unknown>>, index: number) => {
        steps[index]['continue-on-error'] = true;
      },
      (steps: Array<Record<string, unknown>>, index: number) => {
        steps[index].env = { PG_BIN: '/usr/lib/postgresql/17/bin' };
      },
    ];
    const pristine = structuredClone(ci.jobs.accounting_postgres);
    normalizeClubJoinNotificationAddition(pristine);
    expect(() =>
      normalizeHorseOptionSwitchEvidenceAddition(structuredClone(pristine))
    ).not.toThrow();
    for (const mutate of mutations) {
      const job = structuredClone(pristine);
      const index = job.steps.findIndex(
        (step: Record<string, unknown>) => step.name === horseOptionSwitchEvidenceStep.name
      );
      mutate(job.steps, index);
      expect(() => normalizeHorseOptionSwitchEvidenceAddition(job)).toThrow();
    }
  });

  it('rejects missing, duplicate, displaced or weakened notification receipt proofs', () => {
    const cases: Array<[(job: { steps: Array<Record<string, unknown>> }) => void, string]> = [
      [normalizeClubJoinNotificationAddition, clubJoinNotificationStep.name],
      [normalizeMessageNotificationIntentAddition, messageNotificationIntentStep.name],
    ];
    const mutations = [
      (steps: Array<Record<string, unknown>>, index: number) => steps.splice(index, 1),
      (steps: Array<Record<string, unknown>>, index: number) =>
        steps.splice(index, 0, structuredClone(steps[index])),
      (steps: Array<Record<string, unknown>>, index: number) => {
        [steps[index], steps[index + 1]] = [steps[index + 1], steps[index]];
      },
      (steps: Array<Record<string, unknown>>, index: number) => {
        steps[index].if = 'false';
      },
      (steps: Array<Record<string, unknown>>, index: number) => {
        steps[index].run = String(steps[index].run) + ' || true';
      },
      (steps: Array<Record<string, unknown>>, index: number) => {
        steps[index]['continue-on-error'] = true;
      },
      (steps: Array<Record<string, unknown>>, index: number) => {
        delete steps[index]['timeout-minutes'];
      },
    ];
    for (const [normalize, name] of cases) {
      const pristine = structuredClone(ci.jobs.accounting_postgres);
      expect(() => normalize(structuredClone(pristine))).not.toThrow();
      for (const mutate of mutations) {
        const job = structuredClone(pristine);
        const index = job.steps.findIndex((step: Record<string, unknown>) => step.name === name);
        mutate(job.steps, index);
        expect(() => normalize(job)).toThrow();
      }
    }
  });

  it('rejects missing, duplicate, displaced or weakened frame cover qualification steps', () => {
    const mutations = [
      (steps: Array<Record<string, unknown>>, start: number) => steps.splice(start, 1),
      (steps: Array<Record<string, unknown>>, start: number) =>
        steps.push(structuredClone(steps[start])),
      (steps: Array<Record<string, unknown>>, start: number) => {
        [steps[start - 1], steps[start]] = [steps[start], steps[start - 1]];
      },
      (steps: Array<Record<string, unknown>>, start: number) => {
        steps[start].if = 'matrix.shard == 1';
      },
      (steps: Array<Record<string, unknown>>, start: number) => {
        steps[start].run = String(steps[start].run) + ' || true';
      },
      (steps: Array<Record<string, unknown>>, start: number) => {
        (steps[start + 1].with as Record<string, unknown>)['if-no-files-found'] = 'ignore';
      },
    ];
    for (const mutate of mutations) {
      const job = structuredClone(ci.jobs.accounting_postgres);
      normalizeNov3AttendanceAddition(job);
      const start = job.steps.findIndex(
        (step: Record<string, unknown>) => step.name === frameCoverSteps[0].name
      );
      mutate(job.steps, start);
      expect(() => normalizeFrameCoverAddition(job)).toThrow();
    }
  });
  it('rejects missing, duplicate, displaced or weakened dated attendance qualification', () => {
    const mutations = [
      (steps: Array<Record<string, unknown>>, index: number) => steps.splice(index, 1),
      (steps: Array<Record<string, unknown>>, index: number) =>
        steps.push(structuredClone(steps[index])),
      (steps: Array<Record<string, unknown>>, index: number) => {
        [steps[index], steps[index + 1]] = [steps[index + 1], steps[index]];
      },
      (steps: Array<Record<string, unknown>>, index: number) => {
        steps[index].if = 'false';
      },
      (steps: Array<Record<string, unknown>>, index: number) => {
        steps[index].run += ' || true';
      },
      (steps: Array<Record<string, unknown>>, index: number) => {
        steps[index]['continue-on-error'] = true;
      },
      (steps: Array<Record<string, unknown>>, index: number) => {
        steps[index].env = { PG_BIN: '/wrong' };
      },
    ];
    for (const mutate of mutations) {
      const job = structuredClone(ci.jobs.accounting_postgres);
      const index = job.steps.findIndex(
        (step: Record<string, unknown>) => step.name === nov3AttendanceStep.name
      );
      mutate(job.steps, index);
      expect(() => normalizeNov3AttendanceAddition(job)).toThrow();
    }
  });
  it('rejects missing, duplicate, displaced or weakened paid-book qualification', () => {
    const mutations = [
      (steps: Array<Record<string, unknown>>, start: number) => steps.splice(start, 1),
      (steps: Array<Record<string, unknown>>, start: number) =>
        steps.push(structuredClone(steps[start])),
      (steps: Array<Record<string, unknown>>, start: number) => {
        [steps[start - 1], steps[start]] = [steps[start], steps[start - 1]];
      },
      (steps: Array<Record<string, unknown>>, start: number) => {
        steps[start].if = 'false';
      },
      (steps: Array<Record<string, unknown>>, start: number) => {
        steps[start].env = { SKIP: 'true' };
      },
      (steps: Array<Record<string, unknown>>, start: number) => {
        steps[start]['continue-on-error'] = true;
      },
      (steps: Array<Record<string, unknown>>, start: number) => {
        steps[start].run = String(steps[start].run).replace(
          'postpaid-discovery-postgres.py',
          'wrong.py'
        );
      },
      (steps: Array<Record<string, unknown>>, start: number) => {
        steps[start].run = String(steps[start].run) + 'true\n';
      },
    ];
    for (const mutate of mutations) {
      const job = structuredClone(ci.jobs.accounting_postgres);
      const start = job.steps.findIndex(
        (step: Record<string, unknown>) => step.name === postpaidQualityStep.name
      );
      mutate(job.steps, start);
      expect(() => normalizePostpaidQualityAddition(job)).toThrow();
    }
  });
  it('rejects missing, duplicate, displaced or weakened mystery award qualification', () => {
    const mutations = [
      (steps: Array<Record<string, unknown>>, start: number) => steps.splice(start, 1),
      (steps: Array<Record<string, unknown>>, start: number) =>
        steps.push(structuredClone(steps[start])),
      (steps: Array<Record<string, unknown>>, start: number) => {
        [steps[start], steps[start + 1]] = [steps[start + 1], steps[start]];
      },
      (steps: Array<Record<string, unknown>>, start: number) => {
        steps[start].if = 'false';
      },
      (steps: Array<Record<string, unknown>>, start: number) => {
        steps[start].run = String(steps[start].run) + ' || true';
      },
      (steps: Array<Record<string, unknown>>, start: number) => {
        steps[start]['continue-on-error'] = true;
      },
      (steps: Array<Record<string, unknown>>, start: number) => {
        steps[start].env = { PG_BIN: '/wrong' };
      },
    ];
    for (const mutate of mutations) {
      const job = structuredClone(ci.jobs.accounting_postgres);
      const start = job.steps.findIndex(
        (step: Record<string, unknown>) => step.name === mysteryAwardOrderStep.name
      );
      mutate(job.steps, start);
      expect(() => normalizeMysteryAwardOrderAddition(job)).toThrow();
    }
  });
  it('rejects missing, duplicate, moved or weakened tournament request qualification', () => {
    const mutations = [
      (steps: Array<Record<string, unknown>>, index: number) => steps.splice(index, 1),
      (steps: Array<Record<string, unknown>>, index: number) =>
        steps.push(structuredClone(steps[index])),
      (steps: Array<Record<string, unknown>>, index: number) => {
        steps[index].if = 'false';
      },
      (steps: Array<Record<string, unknown>>, index: number) => {
        steps[index]['continue-on-error'] = true;
      },
      (steps: Array<Record<string, unknown>>, index: number) => {
        steps[index].run = String(steps[index].run) + ' || true';
      },
      (steps: Array<Record<string, unknown>>, index: number) => {
        [steps[index], steps[index + 1]] = [steps[index + 1], steps[index]];
      },
    ];
    for (const mutate of mutations) {
      const job = structuredClone(ci.jobs.accounting_postgres);
      const index = job.steps.findIndex(
        (step: Record<string, unknown>) => step.name === tournamentCreateRequestStep.name
      );
      mutate(job.steps, index);
      expect(() => normalizeTournamentCreateRequest(job)).toThrow();
    }
  });
  it('rejects a missing, duplicate, moved or weakened schedule request qualification', () => {
    const mutations = [
      (steps: Array<Record<string, unknown>>, index: number) => steps.splice(index, 1),
      (steps: Array<Record<string, unknown>>, index: number) =>
        steps.push(structuredClone(steps[index])),
      (steps: Array<Record<string, unknown>>, index: number) => {
        [steps[index - 1], steps[index]] = [steps[index], steps[index - 1]];
      },
      (steps: Array<Record<string, unknown>>, index: number) => {
        steps[index].if = 'false';
      },
      (steps: Array<Record<string, unknown>>, index: number) => {
        steps[index].run = String(steps[index].run) + ' || true';
      },
      (steps: Array<Record<string, unknown>>, index: number) => {
        steps[index]['continue-on-error'] = true;
      },
    ];
    for (const mutate of mutations) {
      const job = structuredClone(ci.jobs.accounting_postgres);
      const index = job.steps.findIndex(
        (step: Record<string, unknown>) => step.name === scheduleRequestStep.name
      );
      mutate(job.steps, index);
      expect(() => normalizeScheduleRequestAddition(job)).toThrow();
    }
  });
  it('rejects missing, duplicate or weakened union-finish qualification', () => {
    for (const mutate of [
      (steps: Array<Record<string, unknown>>, start: number) => steps.splice(start, 1),
      (steps: Array<Record<string, unknown>>, start: number) =>
        steps.push(structuredClone(steps[start])),
      (steps: Array<Record<string, unknown>>, start: number) => {
        steps[start].if = 'false';
      },
      (steps: Array<Record<string, unknown>>, start: number) => {
        steps[start]['continue-on-error'] = true;
      },
      (steps: Array<Record<string, unknown>>, start: number) => {
        steps[start].run = String(steps[start].run) + ' || true';
      },
      (steps: Array<Record<string, unknown>>, start: number) => {
        (steps[start + 1].with as Record<string, unknown>)['if-no-files-found'] = 'ignore';
      },
    ]) {
      const job = structuredClone(ci.jobs.accounting_postgres);
      const start = job.steps.findIndex(
        (step: Record<string, unknown>) => step.name === finishUnionSteps[0].name
      );
      mutate(job.steps, start);
      expect(() => normalizeFinishUnionAddition(job)).toThrow();
    }
  });

  it('preserves every native qualification stage and cleanup requirement', () => {
    const normalized = structuredClone(native);
    {
      // Moved 2026-11-11 (merge queue, review finding 2): the ordinary mode also
      // admits a main merge group. Normalize that clause back to the reviewed form.
      const groupClause =
        "(!inputs.connected_ui_observations && github.event_name == 'merge_group' && " +
        "github.event.merge_group.base_ref == 'refs/heads/main' && " +
        "github.repository == 'Smarter-Software-PIQ/Smarter-Poker-Club-Arena' && " +
        'inputs.source_sha == github.event.merge_group.head_sha) || ';
      const job = normalized.jobs['native-smoke'];
      expect(job.if.split(groupClause)).toHaveLength(2);
      job.if = job.if.replace(groupClause, '');
      // Moved 2026-11-11 (secrets leave repository scope): only the connected
      // mode reads DATABASE_URL, from the main-only ci-main environment; the
      // ordinary and merge-group modes name no environment.
      expect(job.environment).toBe("${{ inputs.connected_ui_observations && 'ci-main' || '' }}");
      delete job.environment;
    }
    expect(normalized.jobs['native-smoke']['runs-on']).toBe('ubuntu-24.04');
    expect(normalized.on.workflow_call.inputs.connected_ui_observations.default).toBe(false);
    expect(ci.jobs.fixture_native.permissions).toEqual({ contents: 'read', actions: 'read' });
    expect(ci.jobs.fixture_native.secrets).toBeUndefined();
    const job = normalized.jobs['native-smoke'];
    const alertInstall = job.steps.findIndex(
      (step: { name?: string }) =>
        step.name === 'Install locked native alert transport dependencies'
    );
    expect(job.steps[alertInstall]).toStrictEqual({
      name: 'Install locked native alert transport dependencies',
      if: '${{ !inputs.connected_ui_observations }}',
      run: 'npm ci --prefix tools/production-alerts-native-wakeup --ignore-scripts --no-audit --no-fund',
    });
    const alertGate = job.steps[alertInstall + 1];
    expect(alertGate).toStrictEqual({
      name: 'Native alert intake survives actual process death without duplicate queue submission',
      if: '${{ !inputs.connected_ui_observations }}',
      env: { TMPDIR: '${{ runner.temp }}' },
      run: 'node --test tools/production-alerts-native-wakeup/state.test.mjs tools/production-alerts-native-wakeup/lifecycle.test.mjs tools/production-alerts-native-wakeup/native-turn.test.mjs',
    });
    // Qualify the exact additive transport gate, then retain every historical stage/hash.
    alertGate.run = 'node --test tools/production-alerts-native-wakeup/state.test.mjs';
    job.steps.splice(alertInstall, 1);
    expect(job['timeout-minutes']).toBe('${{ inputs.connected_ui_observations && 120 || 55 }}');
    const budget = new Function('inputs', `return (${job['timeout-minutes'].slice(3, -2)});`);
    expect(budget({ connected_ui_observations: false })).toBe(55);
    expect(budget({})).toBe(55);
    expect(budget({ connected_ui_observations: true })).toBe(120);
    expect(job.steps[1].name).toBe('Prepare the current-run original-input transfer directory');
    expect(job.steps[1].if).toBe('inputs.connected_ui_observations');
    expect(job.steps[1].env).toEqual({ RETAINED_ID: '${{ inputs.retained_web_artifact_id }}' });
    expect(job.steps[1].run).toContain('[[ "$RETAINED_ID" =~ ^[1-9][0-9]*$ ]]');
    expect(job.steps[2]).toStrictEqual({
      name: "Receive only the protected caller's current-run original ZIP",
      if: 'inputs.connected_ui_observations',
      uses: 'actions/download-artifact@d3f86a106a0bac45b974a628896c90dbdf5c8093',
      with: {
        'artifact-ids': '${{ inputs.retained_web_artifact_id }}',
        path: '${{ runner.temp }}/original-web-retention',
        'merge-multiple': true,
      },
    });
    expect(job.steps[3]).toStrictEqual({
      name: 'Admit the fixed original ZIP before private capture or native build',
      if: 'inputs.connected_ui_observations',
      run: 'python3 -B operations/release/native/original-web-retention.py --admit-staged',
    });
    const defaultSteps = job.steps.filter(
      (step: { if?: string }) =>
        !step.if ||
        new Function(
          'inputs',
          'always',
          `return (${step.if.replace(/^\$\{\{\s*|\s*\}\}$/g, '')});`
        )({ connected_ui_observations: false }, () => true)
    );
    expect(defaultSteps).toHaveLength(10);
    expect(defaultSteps.slice(2).map((step: { name: string }) => step.name)).toEqual([
      'Native alert intake survives actual process death without duplicate queue submission',
      'Install locked fixture test dependencies on the disposable CI runner',
      'Compile the actual engine for isolated EV actors',
      'Build and qualify logging-only native schema export diagnostics',
      'Check financial route and fixture ownership boundaries',
      'Build exact committed fixture and smoke native services',
      'Preserve sanitized native smoke and cleanup observations',
      "Remove only this job's qualified native diagnostic tool",
    ]);
    // Whole reviewed native workflow identity now includes the guarded manual
    // private-capture branch; every default stage and55m budget is asserted above.
    normalized.jobs['native-smoke']['runs-on'] = expression('ubuntu-24.04');
    // The signing key is installed from the checkout (2026-11-07, pinned by
    // tests/the-postgres-signing-key-comes-from-the-checkout.law.test.ts).
    // Normalize exactly that one line back to the reviewed download; every
    // other byte of the workflow stays fingerprinted.
    // The one shared Ubuntu apt entry point (2026-11-19): normalize its single
    // line back to the reviewed inline apt-get install so every other byte of
    // the workflow stays fingerprinted.
    const sharedAptInstall =
      '  bash scripts/ci/ubuntu-apt.sh install build-essential bison flex pkg-config curl libssl-dev';
    const sharedAptSteps = normalized.jobs['native-smoke'].steps.filter((step: { run?: string }) =>
      step.run?.includes(sharedAptInstall)
    );
    expect(sharedAptSteps).toHaveLength(1);
    sharedAptSteps[0].run = sharedAptSteps[0].run.replace(
      sharedAptInstall,
      [
        '  sudo python3 scripts/ci/ubuntu-apt-mirror.py',
        '  sudo apt-get update',
        '  sudo apt-get install -y --no-install-recommends build-essential bison flex pkg-config curl libssl-dev',
      ].join('\n')
    );
    // The one shared installer (2026-11-07): normalize its two lines back to
    // the reviewed inline install before the key normalization below.
    const nativeShared = [
      '  # The one shared install (signed sources, checkout key, bounded retries).',
      '  PG_UBUNTU_MIRROR=true PG_PACKAGES=postgresql-client-17 bash .github/actions/install-postgres-17/install.sh',
    ].join('\n');
    const nativeSharedSteps = normalized.jobs['native-smoke'].steps.filter(
      (step: { run?: string }) => step.run?.includes(nativeShared)
    );
    expect(nativeSharedSteps).toHaveLength(1);
    nativeSharedSteps[0].run = nativeSharedSteps[0].run.replace(
      nativeShared,
      [
        '  sudo python3 scripts/ci/ubuntu-apt-mirror.py',
        '  pg_sources="$(mktemp -d "$RUNNER_TEMP/isolated-export-apt.XXXXXX")"',
        '  chmod 755 "$pg_sources"',
        '  cp /etc/apt/sources.list.d/ubuntu.sources "$pg_sources/ubuntu.sources"',
        '  apt_options=(-o "Dir::Etc::sourcelist=/dev/null" -o "Dir::Etc::sourceparts=$pg_sources")',
        '  sudo apt-get "${apt_options[@]}" update',
        '  sudo apt-get "${apt_options[@]}" install -y --no-install-recommends postgresql-common curl ca-certificates',
        '  sudo install -d /usr/share/postgresql-common/pgdg',
        '  sudo install -m 0644 "$GITHUB_WORKSPACE/.github/pgdg/apt.postgresql.org.asc" /usr/share/postgresql-common/pgdg/apt.postgresql.org.asc',
        '  pg_codename="$(. /etc/os-release && printf \'%s\' "$VERSION_CODENAME")"',
        '  printf \'Types: deb\\nURIs: https://apt.postgresql.org/pub/repos/apt\\nSuites: %s-pgdg\\nComponents: main\\nSigned-By: /usr/share/postgresql-common/pgdg/apt.postgresql.org.asc\\n\' "$pg_codename" > "$pg_sources/pgdg.sources"',
        '  sudo apt-get "${apt_options[@]}" update',
        '  sudo apt-get "${apt_options[@]}" install -y --no-install-recommends postgresql-client-17',
      ].join('\n')
    );
    const keyFromCheckout =
      'sudo install -m 0644 "$GITHUB_WORKSPACE/.github/pgdg/apt.postgresql.org.asc" /usr/share/postgresql-common/pgdg/apt.postgresql.org.asc';
    const keySteps = normalized.jobs['native-smoke'].steps.filter((step: { run?: string }) =>
      step.run?.includes(keyFromCheckout)
    );
    expect(keySteps).toHaveLength(1);
    expect(keySteps[0].run.split(keyFromCheckout)).toHaveLength(2);
    keySteps[0].run = keySteps[0].run.replace(
      keyFromCheckout,
      'sudo curl --fail --silent --show-error --location --output /usr/share/postgresql-common/pgdg/apt.postgresql.org.asc https://www.postgresql.org/media/keys/ACCC4CF8.asc'
    );
    expect(createHash('sha256').update(JSON.stringify(normalized)).digest('hex')).toBe(
      'f0a8e794c100e158747f1a54c08e3936f1551209bdfb1116c5cf345f504022ee'
    );
  });
});

it('refuses missing, duplicated, moved or broadened retained-owner scheduling', () => {
  for (const mutation of [
    (job: any, index: number) => job.steps.splice(index, 1),
    (job: any, index: number) => job.steps.push(structuredClone(job.steps[index])),
    (job: any, index: number) => {
      job.steps[index].if = 'matrix.shard == 1';
    },
    (job: any, index: number) => {
      job.steps[index + 1].run += '--exclude src/other.test.ts';
    },
    (job: any, index: number) => {
      [job.steps[index], job.steps[index + 1]] = [job.steps[index + 1], job.steps[index]];
    },
    // The census proof: removed, repeated, moved off the shard, left in the
    // sharded run, or forgiven.
    (job: any, index: number) => job.steps.splice(index - 1, 1),
    (job: any, index: number) => job.steps.push(structuredClone(job.steps[index - 1])),
    (job: any, index: number) => {
      job.steps[index - 1].if = 'matrix.shard == 5';
    },
    (job: any, index: number) => {
      job.steps[index + 1].run = job.steps[index + 1].run.replace(
        ` --exclude ${censusWrapper}`,
        ''
      );
    },
    (job: any, index: number) => {
      job.steps[index - 1]['continue-on-error'] = true;
    },
    // HUD isolation cannot move shards, disappear, or run twice.
    (job: any, index: number) => {
      job.steps[index + 1].run = job.steps[index + 1].run.replace(
        '[ "$SERVER_TEST_SHARD" = 8 ]',
        '[ "$SERVER_TEST_SHARD" = 7 ]'
      );
    },
    (job: any, index: number) => {
      job.steps[index + 1].run = job.steps[index + 1].run.replace(
        `  npm test -- ${hudWrapper}\n`,
        ''
      );
    },
    (job: any, index: number) => {
      job.steps[index + 1].run += `npm test -- ${hudWrapper}\n`;
    },
    (job: any, index: number) => {
      job.steps[index + 1].run = job.steps[index + 1].run.replace(` --exclude ${hudWrapper}`, '');
    },
  ]) {
    const job = structuredClone(ci.jobs.server_shards);
    mutation(
      job,
      job.steps.findIndex((step: any) => step.name === retainedStep.name)
    );
    expect(() => normalizeRetainedOwnerScheduling(job)).toThrow();
  }
});

it('refuses missing, skipped, weakened or off-shard single-run server gates', () => {
  for (const { name } of SHARD2_REBALANCED_STEPS) {
    for (const mutate of [
      (job: any, index: number) => job.steps.splice(index, 1),
      (job: any, index: number) => {
        job.steps[index].if = 'false';
      },
      (job: any, index: number) => {
        job.steps[index].if = 'matrix.shard == 1';
      },
      (job: any, index: number) => {
        job.steps[index]['continue-on-error'] = true;
      },
    ]) {
      const job = structuredClone(ci.jobs.server_shards);
      const idx = job.steps.findIndex((step: any) => step.name === name);
      expect(idx, name).toBeGreaterThan(-1);
      mutate(job, idx);
      expect(() => normalizeShard2Rebalance(job), name).toThrow();
    }
  }
});

it.each([
  [
    'domain registration',
    ci.jobs.typecheck_compile,
    domainRegistrationStep,
    normalizeDomainRegistrationAddition,
  ],
  [
    'cash queue',
    ci.jobs.accounting_postgres,
    cashQueueFeedbackStep,
    normalizeCashQueueFeedbackAddition,
  ],
  ['hourly cash cap', ci.jobs.server_shards, hourlyCashStep, normalizeHourlyCashAddition],
  ['exact server build', ci.jobs.server_shards, exactServerBuildStep, normalizeHourlyCashAddition],
] as const)(
  'refuses a missing, duplicated, moved or weakened %s regression',
  (_name, original, step, normalize) => {
    for (const mutate of [
      (job: any, index: number) => job.steps.splice(index, 1),
      (job: any, index: number) => job.steps.push(structuredClone(job.steps[index])),
      (job: any, index: number) => {
        job.steps[index].if = 'false';
      },
      (job: any, index: number) => {
        job.steps[index]['continue-on-error'] = true;
      },
      (job: any, index: number) => {
        job.steps[index].run += ' || true';
      },
      (job: any, index: number) => {
        [job.steps[index], job.steps[index + 1]] = [job.steps[index + 1], job.steps[index]];
      },
    ]) {
      const job = structuredClone(original);
      mutate(
        job,
        job.steps.findIndex((actual: any) => actual.name === step.name)
      );
      expect(() => normalize(job)).toThrow();
    }
  }
);
