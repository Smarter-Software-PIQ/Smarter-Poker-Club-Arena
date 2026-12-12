/**
 * LAW: OWNER WALLET CLAIM SETTLEMENT SURVIVES THE LIVE-SESSION GATE (2026-12-11).
 *
 * Incident: 20261211015845 gated public.fn_club_wallet_claim_back,
 * public.fn_union_clawback_from_club and public.fn_union_clawback_promo_from_club
 * with public.fn_caller_session_is_live(). Because
 * smarter_private.settle_due_owner_wallet_claims (created in 20261206045003)
 * impersonated the owner with role = 'authenticated' and no session_id, every
 * queued settlement raised SQLSTATE 28000 (SESSION_REVOKED), deadlocking the
 * head-of-line claim and causing every subsequent claim on the same wallet to
 * return collected = 0.
 *
 * 20261212010840 repairs smarter_private.settle_due_owner_wallet_claims so it:
 *   1. requires public.fn_caller_is_engine() at entry (defense-in-depth on top
 *      of REVOKE ALL);
 *   2. binds only auth.uid() via request.jwt.claims = {"sub": c.actor_id} and
 *      request.jwt.claim.role = '' — never 'authenticated' (which trips
 *      fn_caller_session_is_live) and never 'service_role' (which would bypass
 *      zz_freeze_guard during a maintenance break);
 *   3. keeps smarter_private.collect_owner_wallet_claim reporting structured
 *      pending_reason diagnostics whenever collected < requested.
 *
 * No later migration may reintroduce role='authenticated' or role='service_role'
 * in smarter_private.settle_due_owner_wallet_claims, or drop its trusted-caller
 * entry guard.
 */
import { describe, expect, it } from 'vitest';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const DIR = resolve(process.cwd(), 'supabase/migrations');
const FILE = '20261212010840_owner_wallet_claim_settlement_survives_session_gate_and_expl.sql';
const ALL = readdirSync(DIR)
  .filter((f) => /^\d{14}_.*\.sql$/.test(f))
  .sort();
const read = (f: string) => readFileSync(resolve(DIR, f), 'utf8');
const stripComments = (sql: string) => sql.replace(/--[^\n]*/g, (m) => ' '.repeat(m.length));

const SETTLE_RE =
  /CREATE\s+(?:OR\s+REPLACE\s+)?FUNCTION\s+smarter_private\.settle_due_owner_wallet_claims\s*\([\s\S]*?\$(\w*)\$([\s\S]*?)\$\1\$/gi;

function checkSettleBody(body: string): string[] {
  const issues: string[] = [];
  if (!body.includes('fn_caller_is_engine()')) {
    issues.push('missing fn_caller_is_engine() entry guard');
  }
  if (
    /'role'\s*,\s*'authenticated'/i.test(body) ||
    /request\.jwt\.claim\.role'\s*,\s*'authenticated'/i.test(body)
  ) {
    issues.push(
      "sets role='authenticated' without a browser session (breaks fn_caller_session_is_live)"
    );
  }
  if (
    /'role'\s*,\s*'service_role'/i.test(body) ||
    /request\.jwt\.claim\.role'\s*,\s*'service_role'/i.test(body)
  ) {
    issues.push("sets role='service_role' in JWT claims (would bypass zz_freeze_guard)");
  }
  if (!/set_config\(\s*'request\.jwt\.claim\.role'\s*,\s*''\s*,\s*true\s*\)/i.test(body)) {
    issues.push("must clear request.jwt.claim.role to ''");
  }
  return issues;
}

describe('owner wallet claim settlement survives the live-session gate', () => {
  const sql = existsSync(resolve(DIR, FILE)) ? read(FILE) : '';
  const body = stripComments(sql);

  it('installs the repair in a single transaction with pre-image, post-image and probe guards', () => {
    expect(sql).not.toBe('');
    expect(body.match(/^BEGIN;$/gm)).toHaveLength(1);
    expect(body.match(/^COMMIT;$/gm)).toHaveLength(1);
    expect(body).toContain('fc56fd57243031e761399b195245c360');
    expect(body).toContain('0033f071f1923352b9df90d2ba0b261b');
    expect(body).toContain('DO $post_images$');
    expect(sql).toContain('-- @probe-for: smarter_private.settle_due_owner_wallet_claims');
    expect(sql).toContain('-- @probe-for: smarter_private.collect_owner_wallet_claim');
    expect(body).toContain(
      'REVOKE ALL ON FUNCTION smarter_private.settle_due_owner_wallet_claims(integer) FROM PUBLIC,anon,authenticated,service_role;'
    );
    expect(body).toContain(
      'REVOKE ALL ON FUNCTION smarter_private.collect_owner_wallet_claim(uuid) FROM PUBLIC,anon,authenticated,service_role;'
    );
  });

  it('keeps structured pending_reason diagnostics in collect_owner_wallet_claim', () => {
    expect(body).toContain("'pending_reason'");
    expect(body).toContain("'promo_restricted'");
    expect(body).toContain("'earlier_claim_queued'");
    expect(body).toContain("'platform_frozen'");
    expect(body).toContain("'insufficient_balance'");
    expect(body).toContain("'promo_restricted_amount'");
    expect(body).toContain("'earlier_open_claims'");
    expect(body).toContain("'earlier_open_outstanding'");
  });

  it('catches any redefinition of settle_due_owner_wallet_claims that reintroduces a broken role', () => {
    const brokenAuth =
      "PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', c.actor_id, 'role', 'authenticated')::text, true);";
    const brokenService =
      "IF NOT public.fn_caller_is_engine() THEN RAISE; END IF; PERFORM set_config('request.jwt.claim.role', 'service_role', true);";
    expect(checkSettleBody(brokenAuth).length).toBeGreaterThan(0);
    expect(checkSettleBody(brokenService).length).toBeGreaterThan(0);
  });

  it('every migration from 20261212010840 onward preserves safe settle_due_owner_wallet_claims context', () => {
    const violations: string[] = [];
    let checked = 0;
    for (const file of ALL.filter((f) => f >= FILE)) {
      const code = stripComments(read(file));
      for (const match of code.matchAll(SETTLE_RE)) {
        checked += 1;
        for (const issue of checkSettleBody(match[2])) {
          violations.push(`${file}: ${issue}`);
        }
      }
    }
    expect(checked).toBeGreaterThanOrEqual(1);
    expect(violations).toEqual([]);
  });

  it('retains the native PostgreSQL before/after proof script', () => {
    const proof = readFileSync(
      resolve(process.cwd(), 'tests/sql/owner-wallet-claim-settlement-session-gate/run.sh'),
      'utf8'
    );
    expect(proof).toContain(FILE);
    expect(proof).toContain('SESSION_REVOKED');
    expect(proof).toContain('zz_freeze_guard');
  });
});
