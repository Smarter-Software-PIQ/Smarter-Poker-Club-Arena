import test from 'node:test';
import assert from 'node:assert/strict';
import {
  parseFixesAlertTrailers,
  parseFixingPrFromCommitMessage,
  collectAlertFixesFromLog,
  buildAlertVerificationPlan,
  buildAppendOnlyResolvePlans,
  reconcileDeployedAlertFixes,
} from '../../scripts/ci/reconcile-deployed-alert-fixes.mjs';

const SHA_PREV = '1111111111111111111111111111111111111111';
const SHA_FIX_A = '2222222222222222222222222222222222222222';
const SHA_FIX_B = '3333333333333333333333333333333333333333';
const SHA_LIVE = '4444444444444444444444444444444444444444';

test('parseFixesAlertTrailers parses single, comma-separated, hash-prefixed, and UUID IDs', () => {
  const msg = [
    'fix: stabilize add-on timeout replay (#15070)',
    '',
    'Fixes-Alert: 464032, #464033 pr=#15070',
    'fixes-alert: 464032 123e4567-e89b-12d3-a456-426614174000',
    'Fixes-Alert: not-an-id',
  ].join('\n');

  assert.deepEqual(parseFixesAlertTrailers(msg), [
    '464032',
    '464033',
    '123e4567-e89b-12d3-a456-426614174000',
  ]);
  assert.equal(parseFixingPrFromCommitMessage(msg), '#15070');
  assert.equal(
    parseFixingPrFromCommitMessage('fix: squash title (#14999)\n\nFixes-Alert: 100'),
    '#14999'
  );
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
      { sha: SHA_FIX_A, message: 'fix: merged (#15072)\n\nFixes-Alert: 5001' },
      { sha: SHA_FIX_B, message: 'fix: unmerged\n\nFixes-Alert: 5002' },
    ],
    isAncestor: (sha, live) => sha === SHA_FIX_A && live === SHA_LIVE,
  });

  assert.equal(plan.updates.length, 1);
  assert.equal(plan.updates[0].alertId, '5001');
  assert.equal(plan.updates[0].fixedBySha, SHA_FIX_A);
  assert.equal(plan.updates[0].fixingPr, '#15072');
  assert.equal(plan.updates[0].investigationStatus, 'verified_fixed');
  assert.equal(plan.skippedUnverifiedAncestry.length, 1);
  assert.equal(plan.skippedUnverifiedAncestry[0].alertId, '5002');
});

test('buildAppendOnlyResolvePlans uses SELECT + fn_record_operational_alert + fn_mark_operational_alert_verified_fixed (never UPDATE/DELETE)', () => {
  const plan = buildAlertVerificationPlan({
    prevLiveSha: SHA_PREV,
    newLiveSha: SHA_LIVE,
    commits: [
      {
        sha: SHA_FIX_A,
        message: 'fix (#15080)\n\nFixes-Alert: 464032, 123e4567-e89b-12d3-a456-426614174000',
      },
    ],
    isAncestor: () => true,
  });
  const resolvePlans = buildAppendOnlyResolvePlans(plan, '2026-12-27T00:00:00Z');
  assert.equal(resolvePlans.length, 2);
  assert.match(resolvePlans[0].lookupSql, /WHERE id = \$1::bigint/);
  assert.match(resolvePlans[0].lookupSql, /investigation_status IS DISTINCT FROM 'verified_fixed'/);
  assert.match(resolvePlans[1].lookupSql, /WHERE \(event_key = \$1 OR id::text = \$1\)/);
  assert.match(resolvePlans[0].recordSql, /public\.fn_record_operational_alert/);
  assert.match(
    resolvePlans[0].markVerifiedFixedSql,
    /public\.fn_mark_operational_alert_verified_fixed/
  );
  assert.doesNotMatch(resolvePlans[0].lookupSql, /\b(UPDATE|DELETE)\b/i);
  assert.doesNotMatch(resolvePlans[0].markVerifiedFixedSql, /\b(UPDATE|DELETE)\b/i);
  assert.equal(resolvePlans[0].metadata.verified_live_sha, SHA_LIVE);
  assert.equal(resolvePlans[0].metadata.fixed_by_sha, SHA_FIX_A);
  assert.equal(resolvePlans[0].metadata.fixing_pr, '#15080');
});

test('reconcileDeployedAlertFixes appends :resolved receipts and calls supabase.rpc(fn_mark_operational_alert_verified_fixed) when available', async () => {
  const executed = [];
  const rpcCalls = [];
  const execGit = (args) => {
    if (args[0] === 'log') {
      return `${SHA_FIX_A}\x1ffix: alert (#15088)\n\nFixes-Alert: 777, 888\x1e`;
    }
    if (args[0] === 'merge-base' && args[1] === '--is-ancestor') {
      return '';
    }
    throw new Error(`unexpected git args: ${args.join(' ')}`);
  };
  const dbClient = {
    async query(sql, params) {
      executed.push({ sql, params });
      if (sql.includes('FROM public.operational_alert_events')) {
        return params[0] === '777'
          ? {
              rows: [
                {
                  id: 777,
                  source: 'post-deploy-e2e',
                  event_key: 'post-deploy:777',
                  alertname: 'PostDeployFailed',
                  status: 'firing',
                  severity: 'critical',
                  investigation_status: 'open',
                },
              ],
            }
          : { rows: [] };
      }
      if (sql.includes('fn_record_operational_alert')) {
        return { rows: [{ id: 9001 }] };
      }
      throw new Error(`unexpected sql: ${sql}`);
    },
  };
  const supabase = {
    async rpc(fnName, args) {
      rpcCalls.push({ fnName, args });
      return { data: { ok: true }, error: null };
    },
  };

  const result = await reconcileDeployedAlertFixes({
    prevLiveSha: SHA_PREV,
    newLiveSha: SHA_LIVE,
    execGit,
    dbClient,
    supabase,
    dryRun: false,
    verifiedAtIso: '2026-12-27T00:00:00Z',
  });

  assert.equal(result.dryRun, false);
  assert.equal(executed.length, 3); // 2 lookups + 1 append-only resolve
  assert.equal(rpcCalls.length, 1);
  assert.equal(rpcCalls[0].fnName, 'fn_mark_operational_alert_verified_fixed');
  assert.equal(rpcCalls[0].args.p_event_id, 777);
  assert.equal(rpcCalls[0].args.p_fixing_pr, '#15088');
  assert.equal(rpcCalls[0].args.p_proof.resolved_receipt_id, 9001);
  assert.deepEqual(
    result.applied.map((a) => ({
      alertId: a.alertId,
      resolvedEventKey: a.resolvedEventKey,
      receiptId: a.receiptId,
      fixingPr: a.fixingPr,
      verifiedFixedMarked: a.verifiedFixedMarked,
    })),
    [
      {
        alertId: '777',
        resolvedEventKey: 'post-deploy:777:resolved',
        receiptId: 9001,
        fixingPr: '#15088',
        verifiedFixedMarked: true,
      },
    ]
  );
  assert.deepEqual(result.alreadyVerifiedOrMissing, ['888']);
});

test('reconcileDeployedAlertFixes falls back to dbClient fn_mark_operational_alert_verified_fixed when supabase client is absent', async () => {
  const executed = [];
  const execGit = (args) => {
    if (args[0] === 'log') return `${SHA_FIX_A}\x1ffix: alert (#15089)\n\nFixes-Alert: 778\x1e`;
    if (args[0] === 'merge-base' && args[1] === '--is-ancestor') return '';
    throw new Error(`unexpected git args: ${args.join(' ')}`);
  };
  const dbClient = {
    async query(sql, params) {
      executed.push({ sql, params });
      if (sql.includes('FROM public.operational_alert_events')) {
        return {
          rows: [
            {
              id: 778,
              source: 'engine-alerts',
              event_key: 'engine:778',
              alertname: 'EngineAlert',
              status: 'firing',
              severity: 'warning',
              investigation_status: 'open',
            },
          ],
        };
      }
      if (sql.includes('fn_record_operational_alert')) return { rows: [{ id: 9002 }] };
      if (sql.includes('to_regprocedure')) return { rows: [{ installed: true }] };
      if (sql.includes('fn_mark_operational_alert_verified_fixed')) {
        return { rows: [{ verified: true }] };
      }
      throw new Error(`unexpected sql: ${sql}`);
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
  assert.equal(result.applied.length, 1);
  assert.equal(result.applied[0].verifiedFixedMarked, true);
  assert.equal(result.applied[0].fixingPr, '#15089');
});
