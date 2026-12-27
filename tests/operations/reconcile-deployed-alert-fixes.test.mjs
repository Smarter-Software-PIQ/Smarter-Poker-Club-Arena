import test from 'node:test';
import assert from 'node:assert/strict';
import {
  parseFixesAlertTrailers,
  collectAlertFixesFromLog,
  buildAlertVerificationPlan,
  buildIdempotentUpdateQueries,
  reconcileDeployedAlertFixes,
} from '../../scripts/ci/reconcile-deployed-alert-fixes.mjs';

const SHA_PREV = '1111111111111111111111111111111111111111';
const SHA_FIX_A = '2222222222222222222222222222222222222222';
const SHA_FIX_B = '3333333333333333333333333333333333333333';
const SHA_LIVE = '4444444444444444444444444444444444444444';

test('parseFixesAlertTrailers parses single, comma-separated, hash-prefixed, and UUID IDs', () => {
  const msg = [
    'fix: stabilize add-on timeout replay',
    '',
    'Fixes-Alert: 464032, #464033',
    'fixes-alert: 464032 123e4567-e89b-12d3-a456-426614174000',
    'Fixes-Alert: not-an-id',
  ].join('\n');

  assert.deepEqual(parseFixesAlertTrailers(msg), [
    '464032',
    '464033',
    '123e4567-e89b-12d3-a456-426614174000',
  ]);
  assert.deepEqual(parseFixesAlertTrailers('chore: unrelated commit'), []);
  assert.deepEqual(parseFixesAlertTrailers(''), []);
});

test('collectAlertFixesFromLog groups fixing commit SHAs per alert deterministically', () => {
  const grouped = collectAlertFixesFromLog([
    { sha: SHA_FIX_A, message: 'fix: part 1\n\nFixes-Alert: 100, 101' },
    { sha: SHA_FIX_B, message: 'fix: part 2\n\nFixes-Alert: 101' },
  ]);
  assert.deepEqual(grouped, [
    { alertId: '100', commitShas: [SHA_FIX_A] },
    { alertId: '101', commitShas: [SHA_FIX_A, SHA_FIX_B] },
  ]);
});

test('buildAlertVerificationPlan requires git ancestry under newLiveSha', () => {
  const plan = buildAlertVerificationPlan({
    prevLiveSha: SHA_PREV,
    newLiveSha: SHA_LIVE,
    commits: [
      { sha: SHA_FIX_A, message: 'fix: merged\n\nFixes-Alert: 5001' },
      { sha: SHA_FIX_B, message: 'fix: unmerged\n\nFixes-Alert: 5002' },
    ],
    isAncestor: (sha, live) => sha === SHA_FIX_A && live === SHA_LIVE,
  });

  assert.equal(plan.updates.length, 1);
  assert.equal(plan.updates[0].alertId, '5001');
  assert.equal(plan.updates[0].fixedBySha, SHA_FIX_A);
  assert.equal(plan.updates[0].investigationStatus, 'verified_fixed');
  assert.equal(plan.skippedUnverifiedAncestry.length, 1);
  assert.equal(plan.skippedUnverifiedAncestry[0].alertId, '5002');
});

test('buildIdempotentUpdateQueries guards against duplicate updates with IS DISTINCT FROM', () => {
  const plan = buildAlertVerificationPlan({
    prevLiveSha: SHA_PREV,
    newLiveSha: SHA_LIVE,
    commits: [
      { sha: SHA_FIX_A, message: 'fix\n\nFixes-Alert: 464032, 123e4567-e89b-12d3-a456-426614174000' },
    ],
    isAncestor: () => true,
  });
  const queries = buildIdempotentUpdateQueries(plan, '2026-12-27T00:00:00Z');
  assert.equal(queries.length, 2);
  assert.match(queries[0].sql, /WHERE id = \$1::bigint/);
  assert.match(queries[0].sql, /investigation_status IS DISTINCT FROM 'verified_fixed'/);
  assert.match(queries[1].sql, /WHERE \(event_key = \$1 OR id::text = \$1\)/);
  const meta = JSON.parse(queries[0].params[1]);
  assert.equal(meta.verified_live_sha, SHA_LIVE);
  assert.equal(meta.fixed_by_sha, SHA_FIX_A);
});

test('reconcileDeployedAlertFixes applies idempotent updates through dbClient', async () => {
  const executed = [];
  const execGit = (args) => {
    if (args[0] === 'log') {
      return `${SHA_FIX_A}\x1ffix: alert\n\nFixes-Alert: 777, 888\x1e`;
    }
    if (args[0] === 'merge-base' && args[1] === '--is-ancestor') {
      return '';
    }
    throw new Error(`unexpected git args: ${args.join(' ')}`);
  };
  const dbClient = {
    async query(sql, params) {
      executed.push({ sql, params });
      // Simulate 777 updated, 888 already verified_fixed (0 rows returned)
      return params[0] === '777' ? { rows: [{ id: 777, investigation_status: 'verified_fixed' }] } : { rows: [] };
    },
  };

  const result = await reconcileDeployedAlertFixes({
    prevLiveSha: SHA_PREV,
    newLiveSha: SHA_LIVE,
    execGit,
    dbClient,
    dryRun: false,
    verifiedAtIso: '2026-12-27T00:00:00Z',
  });

  assert.equal(result.dryRun, false);
  assert.equal(executed.length, 2);
  assert.deepEqual(
    result.applied.map((a) => a.alertId),
    ['777']
  );
  assert.deepEqual(result.alreadyVerifiedOrMissing, ['888']);
});
