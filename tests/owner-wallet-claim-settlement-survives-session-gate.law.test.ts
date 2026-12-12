/**
 * LAW: OWNER WALLET CLAIM SETTLEMENT SURVIVES THE LIVE-SESSION GATE AND CLAIMS
 * 100% OF WALLET CHIPS REGARDLESS OF PROMO LOCKS (2026-12-11).
 *
 * Incident & owner direction:
 *   1. 20261211015845 gated public.fn_club_wallet_claim_back,
 *      public.fn_union_clawback_from_club and public.fn_union_clawback_promo_from_club
 *      with public.fn_caller_session_is_live(). Because
 *      smarter_private.settle_due_owner_wallet_claims (created in 20261206045003)
 *      impersonated the owner with role = 'authenticated' and no session_id, every
 *      queued settlement raised SQLSTATE 28000 (SESSION_REVOKED), deadlocking the
 *      head-of-line claim and causing every subsequent claim on the same wallet to
 *      return collected = 0.
 *   2. smarter_private.collect_owner_wallet_claim subtracted fn_ca_promo_restricted_at
 *      from available, preventing club/union owners from claiming back promo-locked
 *      chips. Owner direction (2026-12-11): owners MUST be able to claim back 100%
 *      of wallet chips regardless of whether they are promo locked.
 *
 * 20261212010840 repairs smarter_private.settle_due_owner_wallet_claims and
 * smarter_private.collect_owner_wallet_claim so:
 *   1. settle_due_owner_wallet_claims requires public.fn_caller_is_engine() at entry
 *      and binds only auth.uid() via request.jwt.claims = {"sub": c.actor_id} with
 *      request.jwt.claim.role = '' (never 'authenticated' and never 'service_role');
 *   2. collect_owner_wallet_claim computes installment from full wallet balance
 *      without subtracting fn_ca_promo_restricted_at, and (strictly after verifying
 *      owner_claim_authorized under club/union locks) releases only the exact excess
 *      promo custody (winnings, principal FIFO, integrity + overlapped winnings) via
 *      the canonical helpers, failing closed if any restriction exceeds post-claim
 *      balance;
 *   3. collect_owner_wallet_claim records structured pending_reason diagnostics
 *      whenever collected < requested.
 *
 * No later migration may reintroduce role='authenticated' or role='service_role'
 * in smarter_private.settle_due_owner_wallet_claims, drop its trusted-caller entry
 * guard, or re-cap owner claims in collect_owner_wallet_claim by promo locks.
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
const COLLECT_RE =
  /CREATE\s+(?:OR\s+REPLACE\s+)?FUNCTION\s+smarter_private\.collect_owner_wallet_claim\s*\([\s\S]*?\$(\w*)\$([\s\S]*?)\$\1\$/gi;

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

function checkCollectBody(body: string): string[] {
  const issues: string[] = [];
  if (
    /available\s*:=\s*greatest\(\s*0\s*,\s*available\s*-\s*(?:restricted|public\.fn_ca_promo_restricted_at)/i.test(
      body
    )
  ) {
    issues.push('caps owner claim available balance by promo restrictions');
  }
  if (!body.includes('owner_claim_authorized(')) {
    issues.push('missing owner_claim_authorized check');
  }
  if (!body.includes('fn_ca_promo_profit_move_grant(')) {
    issues.push('missing canonical promo winnings release helper');
  }
  if (!body.includes('fn_ca_promo_move_custody(')) {
    issues.push('missing canonical promo principal release helper');
  }
  if (!body.includes('fn_ca_promo_integrity_move(')) {
    issues.push('missing canonical promo integrity release helper');
  }
  if (!body.includes('Owner claim promo restriction release incomplete')) {
    issues.push('missing fail-closed post-release conservation assertion');
  }
  return issues;
}

describe('owner wallet claim settlement survives the live-session gate and claims 100% of promo-locked chips', () => {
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

  it('keeps structured pending_reason diagnostics and promo_locks_released audit field in collect_owner_wallet_claim', () => {
    expect(body).toContain("'pending_reason'");
    expect(body).toContain("'earlier_claim_queued'");
    expect(body).toContain("'platform_frozen'");
    expect(body).toContain("'insufficient_balance'");
    expect(body).toContain("'promo_locks_released'");
    expect(body).toContain("'earlier_open_claims'");
    expect(body).toContain("'earlier_open_outstanding'");
  });

  it('catches regressions in settle_due_owner_wallet_claims and collect_owner_wallet_claim', () => {
    const brokenAuth =
      "PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', c.actor_id, 'role', 'authenticated')::text, true);";
    const brokenService =
      "IF NOT public.fn_caller_is_engine() THEN RAISE; END IF; PERFORM set_config('request.jwt.claim.role', 'service_role', true);";
    const brokenPromoCap = 'available:=greatest(0,available-restricted);';
    expect(checkSettleBody(brokenAuth).length).toBeGreaterThan(0);
    expect(checkSettleBody(brokenService).length).toBeGreaterThan(0);
    expect(checkCollectBody(brokenPromoCap).length).toBeGreaterThan(0);
  });

  it('every migration from 20261212010840 onward preserves safe settle context and 100% owner promo claim-back', () => {
    const violations: string[] = [];
    let checkedSettle = 0;
    let checkedCollect = 0;
    for (const file of ALL.filter((f) => f >= FILE)) {
      const code = stripComments(read(file));
      for (const match of code.matchAll(SETTLE_RE)) {
        checkedSettle += 1;
        for (const issue of checkSettleBody(match[2])) {
          violations.push(`${file} (settle): ${issue}`);
        }
      }
      for (const match of code.matchAll(COLLECT_RE)) {
        checkedCollect += 1;
        for (const issue of checkCollectBody(match[2])) {
          violations.push(`${file} (collect): ${issue}`);
        }
      }
    }
    expect(checkedSettle).toBeGreaterThanOrEqual(1);
    expect(checkedCollect).toBeGreaterThanOrEqual(1);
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
    expect(proof).toContain('zz_ca_promo_play_through_exit');
    expect(proof).toContain('promo_locks_released');
  });
});
