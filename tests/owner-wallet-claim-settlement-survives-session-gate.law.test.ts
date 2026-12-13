/**
 * LAW: OWNER WALLET CLAIM SETTLEMENT SURVIVES THE LIVE-SESSION GATE, CLAIMS
 * 100% OF WALLET CHIPS REGARDLESS OF PROMO LOCKS, AND HARDENS CACHE / FIFO /
 * CANCEL / CUMULATIVE RECEIPT INVARIANTS (2026-12-11 / 2026-12-12).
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
 *   3. Post-deploy hardening audit (2026-12-12) found four additional root-cause
 *      risks fixed permanently in 20261212052543:
 *      - collect_owner_wallet_claim called fn_ca_promo_restricted_at before switching
 *        app.ca_promo_fee_state = 'live', allowing a stale 'met_pending' entry in
 *        ca_promo_fee_state_cache to skip promo release and abort at commit;
 *      - collect_owner_wallet_claim overwrote c.last_receipt on later partial
 *        installments, losing cumulative promo_locks_released;
 *      - settle_due_owner_wallet_claims ordered by (q.next_attempt, q.opened_at)
 *        instead of strict FIFO (q.opened_at, q.op_id);
 *      - public.fn_cancel_owner_wallet_claim lacked fn_ca_require_second_factor()
 *        and fn_caller_session_is_live() and left stale pending_reason keys on
 *        cancelled claims.
 *
 * No later migration may regress any of these invariants.
 */
import { describe, expect, it } from 'vitest';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const DIR = resolve(process.cwd(), 'supabase/migrations');
const FILE = '20261212010840_owner_wallet_claim_settlement_survives_session_gate_and_expl.sql';
const HARDENING_FILE =
  '20261212052543_owner_wallet_claim_live_promo_check_and_strict_fifo_settleme.sql';
const ALL = readdirSync(DIR)
  .filter((f) => /^\d{14}_.*\.sql$/.test(f))
  .sort();
const read = (f: string) => readFileSync(resolve(DIR, f), 'utf8');
const stripComments = (sql: string) => sql.replace(/--[^\n]*/g, (m) => ' '.repeat(m.length));

const SETTLE_RE =
  /CREATE\s+(?:OR\s+REPLACE\s+)?FUNCTION\s+smarter_private\.settle_due_owner_wallet_claims\s*\([\s\S]*?\$(\w*)\$([\s\S]*?)\$\1\$/gi;
const COLLECT_RE =
  /CREATE\s+(?:OR\s+REPLACE\s+)?FUNCTION\s+smarter_private\.collect_owner_wallet_claim\s*\([\s\S]*?\$(\w*)\$([\s\S]*?)\$\1\$/gi;
const CANCEL_RE =
  /CREATE\s+(?:OR\s+REPLACE\s+)?FUNCTION\s+public\.fn_cancel_owner_wallet_claim\s*\([\s\S]*?\$(\w*)\$([\s\S]*?)\$\1\$/gi;

function checkSettleBody(body: string, requireStrictFifo = false): string[] {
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
  if (requireStrictFifo) {
    if (/ORDER\s+BY\s+q\.next_attempt/i.test(body)) {
      issues.push('orders due claims by next_attempt instead of fair per-wallet FIFO');
    }
    if (
      !/PARTITION\s+BY\s+q\.club_id\s*,\s*q\.holder_id\s*,\s*q\.source_wallet\s+ORDER\s+BY\s+q\.opened_at\s*,\s*q\.op_id/i.test(
        body
      )
    ) {
      issues.push(
        'must partition due claims by (club_id, holder_id, source_wallet) ordered FIFO by (opened_at, op_id)'
      );
    }
    if (
      !/ORDER\s+BY\s+r\.wallet_rank\s*,\s*r\.head_due\s*,\s*q\.opened_at\s*,\s*q\.op_id/i.test(body)
    ) {
      issues.push(
        'must order waves by (wallet_rank, head_due, opened_at, op_id) to prevent cross-tenant starvation'
      );
    }
  }
  return issues;
}

function checkCollectBody(body: string, requireHardening = false): string[] {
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
  if (requireHardening) {
    const liveSwitch = body.search(
      /set_config\(\s*'app\.ca_promo_fee_state'\s*,\s*'live'\s*,\s*true\s*\)/i
    );
    const firstRestricted = body.indexOf('fn_ca_promo_restricted_at(');
    if (liveSwitch === -1) {
      issues.push("missing set_config('app.ca_promo_fee_state','live',true)");
    } else if (firstRestricted !== -1 && firstRestricted < liveSwitch) {
      issues.push(
        'calls fn_ca_promo_restricted_at before switching app.ca_promo_fee_state to live'
      );
    }
    if (!body.includes('ca_promo_principal_custody')) {
      issues.push('missing cache-free open principal custody upper-bound check');
    }
    if (!/EXCEPTION\s+WHEN\s+OTHERS\s+THEN[\s\S]*?app\.ca_promo_fee_state/i.test(body)) {
      issues.push('must restore app.ca_promo_fee_state in an EXCEPTION handler');
    }
    if (!/c\.last_receipt->>'promo_locks_released'/.test(body)) {
      issues.push('must preserve cumulative promo_locks_released across installments');
    }
  }
  return issues;
}

function checkCancelBody(body: string): string[] {
  const issues: string[] = [];
  if (!body.includes('PERFORM public.fn_ca_require_second_factor();')) {
    issues.push('missing fn_ca_require_second_factor() guard');
  }
  if (!body.includes('IF NOT public.fn_caller_session_is_live() THEN')) {
    issues.push('missing fn_caller_session_is_live() guard');
  }
  if (!body.includes("'pending_reason'")) {
    issues.push('must clear stale pending_reason keys on cancellation');
  }
  return issues;
}

describe('owner wallet claim settlement survives the live-session gate and claims 100% of promo-locked chips', () => {
  const sql = existsSync(resolve(DIR, FILE)) ? read(FILE) : '';
  const body = stripComments(sql);
  const hardSql = existsSync(resolve(DIR, HARDENING_FILE)) ? read(HARDENING_FILE) : '';
  const hardBody = stripComments(hardSql);

  it('installs the 20261212010840 repair in a single transaction with pre-image, post-image and probe guards', () => {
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

  it('installs the 20261212052543 hardening migration in a single transaction with pre-images, post-images, probes and ACLs', () => {
    expect(hardSql).not.toBe('');
    expect(hardBody.match(/^BEGIN;$/gm)).toHaveLength(1);
    expect(hardBody.match(/^COMMIT;$/gm)).toHaveLength(1);
    expect(hardBody).toContain('d342085a658d816a37ee4e966e669b2e');
    expect(hardBody).toContain('5fca7f1d52b87452faecff73bf04d1a6');
    expect(hardBody).toContain('442b3f33cba65cd523de02658013be87');
    expect(hardBody).toContain('DO $post_images$');
    expect(hardSql).toContain('-- @probe-for: smarter_private.settle_due_owner_wallet_claims');
    expect(hardSql).toContain('-- @probe-for: smarter_private.collect_owner_wallet_claim');
    expect(hardSql).toContain('-- @probe-for: public.fn_cancel_owner_wallet_claim');
    expect(hardBody).toContain(
      'REVOKE ALL ON FUNCTION smarter_private.settle_due_owner_wallet_claims(integer) FROM PUBLIC,anon,authenticated,service_role;'
    );
    expect(hardBody).toContain(
      'REVOKE ALL ON FUNCTION smarter_private.collect_owner_wallet_claim(uuid) FROM PUBLIC,anon,authenticated,service_role;'
    );
    expect(hardBody).toContain(
      'REVOKE ALL ON FUNCTION public.fn_cancel_owner_wallet_claim(uuid) FROM PUBLIC,anon,authenticated,service_role;'
    );
    expect(hardBody).toContain(
      'GRANT EXECUTE ON FUNCTION public.fn_cancel_owner_wallet_claim(uuid) TO authenticated;'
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

  it('catches regressions in settle, collect and cancel functions', () => {
    const brokenAuth =
      "PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', c.actor_id, 'role', 'authenticated')::text, true);";
    const brokenService =
      "IF NOT public.fn_caller_is_engine() THEN RAISE; END IF; PERFORM set_config('request.jwt.claim.role', 'service_role', true);";
    const brokenFifo =
      "IF NOT public.fn_caller_is_engine() THEN RAISE; END IF; PERFORM set_config('request.jwt.claim.role', '', true); ORDER BY q.next_attempt, q.opened_at;";
    const brokenStarvation =
      "IF NOT public.fn_caller_is_engine() THEN RAISE; END IF; PERFORM set_config('request.jwt.claim.role', '', true); ORDER BY q.opened_at, q.op_id;";
    const brokenPromoCap = 'available:=greatest(0,available-restricted);';
    const brokenCachedPrecheck =
      "owner_claim_authorized(c); fn_ca_promo_restricted_at(a); set_config('app.ca_promo_fee_state','live',true); fn_ca_promo_profit_move_grant(); fn_ca_promo_move_custody(); fn_ca_promo_integrity_move(); Owner claim promo restriction release incomplete";
    const brokenCancel = 'UPDATE smarter_private.owner_wallet_claims SET cancelled_at=now();';
    expect(checkSettleBody(brokenAuth).length).toBeGreaterThan(0);
    expect(checkSettleBody(brokenService).length).toBeGreaterThan(0);
    expect(checkSettleBody(brokenFifo, true).length).toBeGreaterThan(0);
    expect(checkSettleBody(brokenStarvation, true).length).toBeGreaterThan(0);
    expect(checkCollectBody(brokenPromoCap).length).toBeGreaterThan(0);
    expect(checkCollectBody(brokenCachedPrecheck, true).length).toBeGreaterThan(0);
    expect(checkCancelBody(brokenCancel).length).toBeGreaterThan(0);
  });

  it('every migration from 20261212010840 onward preserves safe settle context, 100% promo claim-back, and post-20261212052543 hardening invariants', () => {
    const violations: string[] = [];
    let checkedSettle = 0;
    let checkedCollect = 0;
    let checkedCancel = 0;
    for (const file of ALL.filter((f) => f >= FILE)) {
      const code = stripComments(read(file));
      const requireHard = file >= HARDENING_FILE;
      for (const match of code.matchAll(SETTLE_RE)) {
        checkedSettle += 1;
        for (const issue of checkSettleBody(match[2], requireHard)) {
          violations.push(`${file} (settle): ${issue}`);
        }
      }
      for (const match of code.matchAll(COLLECT_RE)) {
        checkedCollect += 1;
        for (const issue of checkCollectBody(match[2], requireHard)) {
          violations.push(`${file} (collect): ${issue}`);
        }
      }
      if (requireHard) {
        for (const match of code.matchAll(CANCEL_RE)) {
          checkedCancel += 1;
          for (const issue of checkCancelBody(match[2])) {
            violations.push(`${file} (cancel): ${issue}`);
          }
        }
      }
    }
    expect(checkedSettle).toBeGreaterThanOrEqual(2);
    expect(checkedCollect).toBeGreaterThanOrEqual(2);
    expect(checkedCancel).toBeGreaterThanOrEqual(1);
    expect(violations).toEqual([]);
  });

  it('retains both native PostgreSQL before/after proof scripts', () => {
    const proof = readFileSync(
      resolve(process.cwd(), 'tests/sql/owner-wallet-claim-settlement-session-gate/run.sh'),
      'utf8'
    );
    expect(proof).toContain(FILE);
    expect(proof).toContain('SESSION_REVOKED');
    expect(proof).toContain('zz_freeze_guard');
    expect(proof).toContain('zz_ca_promo_play_through_exit');
    expect(proof).toContain('promo_locks_released');

    const hardProof = readFileSync(
      resolve(process.cwd(), 'tests/sql/owner-wallet-claim-hardening/run.sh'),
      'utf8'
    );
    expect(hardProof).toContain(HARDENING_FILE);
    expect(hardProof).toContain('ca_promo_fee_state_cache');
    expect(hardProof).toContain('earlier_claim_queued');
    expect(hardProof).toContain('fn_ca_promo_move_owned_wallet');
    expect(hardProof).toContain('fn_cancel_owner_wallet_claim');
    expect(hardProof).toContain('Cross-tenant starvation detected');

    const contract = readFileSync(
      resolve(process.cwd(), 'scripts/verification-harness/cashier-release-contract.sql'),
      'utf8'
    );
    expect(contract).toContain('20261212052543');
    expect(contract).toContain('86a28d197c8f1abceaf16cdad5d01915');
  });
});
