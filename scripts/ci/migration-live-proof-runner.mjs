/**
 * ===========================================================================
 *  POST-COMMIT @live-proof: VERIFICATION FOR APPLIED MIGRATIONS
 * ===========================================================================
 *
 * WHY THIS EXISTS (2026-12-12, audits #346 & #348 P3)
 *
 * Migrations routinely declare `-- @live-proof: <boolean SQL expression>` lines
 * to prove their live database state. `check-migrations-are-live.mjs` skips
 * `@live-proof:` evaluation whenever a migration is already matched by name in
 * `supabase_migrations.schema_migrations` (deliberately, because later
 * migrations can legitimately replace function bodies). Without an apply-time
 * check, broken `-- @live-proof:` expressions went completely unexecuted on
 * ordinary applies.
 *
 * Reuses `inlineDeclaredProofs` and `proofIsRunnable` from
 * `scripts/ci/check-migrations-are-live.mjs` so there is ONE canonical parser
 * across both the applier and the live-migration audit.
 *
 * Each declared expression runs on the same `pg` connection inside its own
 * `BEGIN READ ONLY` ... `ROLLBACK` transaction immediately after `COMMIT` and
 * atomic history readback succeed. Any non-true result (`false`, `null`,
 * non-boolean), unrunnable syntax, or SQL error fails loudly so the applier
 * exits 1.
 */
import { inlineDeclaredProofs, proofIsRunnable } from './check-migrations-are-live.mjs';

/**
 * Extract `-- @live-proof:` lines from migration SQL using the canonical
 * line-anchored parser shared with `check-migrations-are-live.mjs`.
 */
export function parseLiveProofs(sql) {
  return inlineDeclaredProofs(String(sql ?? ''));
}

/**
 * Wrap a single `-- @live-proof:` boolean SQL expression in the exact scalar
 * evaluation shape used by `check-migrations-are-live.mjs`.
 */
export function buildLiveProofQuery(expr) {
  return `SELECT coalesce((SELECT (${expr}))::text, 'null') AS answer`;
}

/**
 * Evaluate every `-- @live-proof:` expression declared in `sql` read-only
 * against `client` after COMMIT.
 *
 * Returns `{ ok, count, passed, failures }`. When `sql` declares zero proofs,
 * sends no queries and returns `{ ok: true, count: 0, passed: 0, failures: [] }`.
 */
export async function runPostCommitLiveProofs(
  client,
  sql,
  { log = (msg) => console.log(msg), errorLog = (msg) => console.error(msg) } = {}
) {
  const proofs = parseLiveProofs(sql);
  if (proofs.length === 0) {
    return { ok: true, count: 0, passed: 0, failures: [] };
  }

  let passed = 0;
  const failures = [];

  for (let i = 0; i < proofs.length; i += 1) {
    const expr = proofs[i];
    const label = `(${i + 1}/${proofs.length})`;

    if (!proofIsRunnable(expr)) {
      const reason =
        'unrunnable expression (unbalanced parentheses, empty expression, or unterminated literal)';
      failures.push({ index: i + 1, expr, reason });
      errorLog(`[live-proof] FAIL ${label}: ${reason}: ${expr}`);
      continue;
    }

    let inTx = false;
    try {
      await client.query('BEGIN READ ONLY');
      inTx = true;
      const res = await client.query(buildLiveProofQuery(expr));
      const raw = res?.rows?.[0]?.answer;
      const answer = raw === undefined || raw === null ? 'null' : String(raw);
      if (answer === 'true') {
        passed += 1;
        log(`[live-proof] PASS ${label}: ${expr}`);
      } else {
        const reason = `returned ${answer}`;
        failures.push({ index: i + 1, expr, reason });
        errorLog(`[live-proof] FAIL ${label}: ${reason}: ${expr}`);
      }
    } catch (err) {
      const code = err?.code ? `${err.code} ` : '';
      const message = err?.message || String(err);
      const reason = `error: ${code}${message}`;
      failures.push({ index: i + 1, expr, reason });
      errorLog(`[live-proof] FAIL ${label}: ${reason}: ${expr}`);
    } finally {
      if (inTx) {
        await client.query('ROLLBACK').catch(() => {});
      }
    }
  }

  return {
    ok: failures.length === 0,
    count: proofs.length,
    passed,
    failures,
  };
}
