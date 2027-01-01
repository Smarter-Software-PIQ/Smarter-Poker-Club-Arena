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
 *
 * CLOSED-LOOP POST-@live-proof ALERT ATTRIBUTION (2026-12-29):
 * Optional `-- @fixes-alert: <event_id> [pr=<fixing_pr>]` headers are attributed
 * via `public.fn_mark_operational_alert_verified_fixed(bigint, text, jsonb)`
 * ONLY AFTER at least one `-- @live-proof:` expression has executed and every
 * declared `-- @live-proof:` expression has passed (`proofs.length > 0` and
 * `failures.length === 0`). Attribution errors (e.g. an ephemeral rehearsal DB
 * without that alert ID) log non-fatal warnings and never fail a proved apply.
 */
import { inlineDeclaredProofs, proofIsRunnable } from './check-migrations-are-live.mjs';

const FIXES_ALERT_HEADER_RE = /^-- @fixes-alert:[ \t]*(.+)$/;
const POSITIVE_EVENT_ID_RE = /^#?([1-9][0-9]*)$/;

/**
 * Extract `-- @live-proof:` lines from migration SQL using the canonical
 * line-anchored parser shared with `check-migrations-are-live.mjs`.
 */
export function parseLiveProofs(sql) {
  return inlineDeclaredProofs(String(sql ?? ''));
}

/**
 * Parse column-0 `-- @fixes-alert: <event_id> [pr=<fixing_pr>]` headers from
 * migration SQL (ignoring indented comments and prose mentions).
 * Returns deduplicated `{ eventId, fixingPr }` descriptors in declaration order.
 */
export function inlineDeclaredAlertFixes(sql) {
  const byId = new Map();
  for (const line of String(sql ?? '').split(/\r?\n/)) {
    const match = FIXES_ALERT_HEADER_RE.exec(line);
    if (!match) continue;
    const tokens = match[1]
      .split(/[,\s]+/)
      .map((tok) => tok.trim())
      .filter(Boolean);
    let fixingPr = null;
    const ids = [];
    for (const tok of tokens) {
      const prMatch = /^pr=(.+)$/i.exec(tok);
      if (prMatch) {
        const cleaned = prMatch[1].trim();
        if (cleaned) fixingPr = cleaned;
        continue;
      }
      const idMatch = POSITIVE_EVENT_ID_RE.exec(tok);
      if (idMatch) {
        ids.push(idMatch[1]);
      }
    }
    for (const eventId of ids) {
      const existing = byId.get(eventId);
      if (!existing) {
        byId.set(eventId, { eventId, fixingPr });
      } else if (!existing.fixingPr && fixingPr) {
        existing.fixingPr = fixingPr;
      }
    }
  }
  return [...byId.values()];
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
  {
    log = (msg) => console.log(msg),
    errorLog = (msg) => console.error(msg),
    fixingPr: defaultFixingPr = process.env.FIXING_PR || null,
  } = {}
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

  const fixes = inlineDeclaredAlertFixes(sql);
  if (failures.length === 0 && proofs.length > 0 && fixes.length > 0) {
    try {
      const probe = await client.query(
        "SELECT to_regprocedure('public.fn_mark_operational_alert_verified_fixed(bigint, text, jsonb)') IS NOT NULL AS installed"
      );
      const installed = probe?.rows?.[0]?.installed === true || probe?.rows?.[0]?.installed === 't';
      if (installed) {
        const proofMeta = JSON.stringify({
          kind: 'post_commit_live_proof',
          live_proof_count: proofs.length,
        });
        for (const fix of fixes) {
          const prValue = fix.fixingPr ?? defaultFixingPr ?? null;
          try {
            await client.query(
              'SELECT public.fn_mark_operational_alert_verified_fixed($1::bigint, $2::text, $3::jsonb)',
              [fix.eventId, prValue, proofMeta]
            );
            log(`[live-proof] ATTRIBUTED alert ${fix.eventId}${prValue ? ` (pr=${prValue})` : ''}`);
          } catch (err) {
            log(
              `[live-proof] WARN: could not attribute alert ${fix.eventId}: ${err?.message || String(err)}`
            );
          }
        }
      }
    } catch (err) {
      log(`[live-proof] WARN: alert attribution check skipped: ${err?.message || String(err)}`);
    }
  }

  return {
    ok: failures.length === 0,
    count: proofs.length,
    passed,
    failures,
  };
}
