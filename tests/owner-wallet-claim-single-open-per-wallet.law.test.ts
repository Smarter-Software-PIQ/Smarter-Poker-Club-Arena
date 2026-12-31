/**
 * LAW: AT MOST ONE ACTIVE OPEN OWNER WALLET CLAIM PER (CLUB, HOLDER, SOURCE WALLET)
 * AND HONEST OWNER CLAIM VISIBILITY ACROSS EVERY CASHIER (2026-12-12).
 *
 * Incident (2026-12-11, Kings Club / Donkey):
 *   1. smarter_private.owner_wallet_claims had no uniqueness constraint on open
 *      claims per (club_id, holder_id, source_wallet), and
 *      public.fn_owner_wallet_claim_back inserted a fresh row on every retry
 *      with a new op_id. Six retries silently stacked 140.69 of open standing
 *      auto-drains (12.79 + 5 x 25.58) on Donkey's player_wallet, which later
 *      auto-drained 140.69 within minutes of stand-up.
 *   2. OwnerWalletClaims stayed collapsed by default and skipped calling
 *      fn_owner_wallet_claims until clicked, hiding active auto-draining claims.
 *   3. All three Cashiers closed the modal on partially_collected claims
 *      (collected > 0 && outstanding > 0), hid active claims on UnionWalletModal's
 *      pull sheet, and allowed queuing a future auto-drain without explicit
 *      confirmation on shortfalls.
 *
 * This law pins the permanent root-cause database constraint, RPC serialization,
 * and UI contracts across all later migrations and all three Cashiers.
 */
import { describe, expect, it } from 'vitest';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
// @ts-expect-error - plain ESM helper shared with scripts/ci/apply-recorded-migration.mjs
import { splitConcurrentPreamble } from '../scripts/ci/migration-concurrent-preamble.mjs';

const ROOT = process.cwd();
const MIG_DIR = resolve(ROOT, 'supabase/migrations');
const FILE = '20261231092317_one_open_owner_claim_for_each_wallet.sql';
const ALL_MIGS = readdirSync(MIG_DIR)
  .filter((f) => /^\d{14}_.*\.sql$/.test(f))
  .sort();

const readRel = (rel: string) => readFileSync(resolve(ROOT, rel), 'utf8');
const stripComments = (sql: string) => sql.replace(/--[^\n]*/g, (m) => ' '.repeat(m.length));

const CLAIM_BACK_RE =
  /CREATE\s+(?:OR\s+REPLACE\s+)?FUNCTION\s+public\.fn_owner_wallet_claim_back\s*\([\s\S]*?\$(\w*)\$([\s\S]*?)\$\1\$/gi;

function checkClaimBackBody(body: string): string[] {
  const issues: string[] = [];
  if (!body.includes('fn_ca_require_second_factor()')) {
    issues.push('missing fn_ca_require_second_factor() entry guard');
  }
  if (!body.includes('fn_caller_session_is_live()')) {
    issues.push('missing fn_caller_session_is_live() entry guard');
  }
  if (!body.includes('fn_cashier_exact_intent_begin(')) {
    issues.push('missing fn_cashier_exact_intent_begin exact-op replay gate');
  }
  if (!/pg_advisory_xact_lock\s*\(/i.test(body)) {
    issues.push('missing per-wallet pg_advisory_xact_lock serialization');
  }
  if (!/FOR\s+UPDATE/i.test(body)) {
    issues.push('missing FOR UPDATE lock when checking existing open claim');
  }
  if (!body.includes("'open_claim_exists'")) {
    issues.push("missing structured 'open_claim_exists' refusal code");
  }
  if (!body.includes('owner_claims_one_open_per_wallet')) {
    issues.push('missing unique_violation handler for owner_claims_one_open_per_wallet');
  }
  const agentLockPos = body.indexOf("'agent-agreement:'");
  const hierarchyLockPos = body.indexOf("'cashier-hierarchy:'");
  const clubsUpdatePos = body.search(
    /FROM\s+public\.clubs\s+WHERE\s+id\s*=\s*p_club_id\s+FOR\s+UPDATE/i
  );
  if (agentLockPos === -1 || hierarchyLockPos === -1 || clubsUpdatePos === -1) {
    issues.push(
      'orphan-cleanup path must lock agent-agreement -> cashier-hierarchy -> clubs FOR UPDATE in canonical order'
    );
  } else if (!(agentLockPos < hierarchyLockPos && hierarchyLockPos < clubsUpdatePos)) {
    issues.push(
      'orphan-cleanup lock order violates agent-agreement -> cashier-hierarchy -> clubs FOR UPDATE'
    );
  }
  if (/FROM\s+public\.clubs\b[^;]*FOR\s+SHARE/i.test(body)) {
    issues.push(
      'must not lock public.clubs FOR SHARE (deadlocks against collect_owner_wallet_claim FOR UPDATE)'
    );
  }
  return issues;
}

describe('owner wallet claims allow at most one open claim per wallet', () => {
  it('installs the partial unique index and serialized refusal in 20261231092317', () => {
    expect(existsSync(resolve(MIG_DIR, FILE)), FILE).toBe(true);
    const rawSql = readRel(`supabase/migrations/${FILE}`);
    const preamble = splitConcurrentPreamble(rawSql);
    expect(preamble.ok).toBe(true);
    if (preamble.ok) {
      expect(preamble.indexes).toHaveLength(1);
      expect(preamble.indexes[0]).toMatchObject({
        name: 'owner_claims_one_open_per_wallet',
        schema: 'smarter_private',
        table: 'owner_wallet_claims',
      });
    }
    const sql = stripComments(rawSql);

    expect(sql).toMatch(
      /CREATE\s+UNIQUE\s+INDEX\s+CONCURRENTLY\s+IF\s+NOT\s+EXISTS\s+owner_claims_one_open_per_wallet\s+ON\s+smarter_private\.owner_wallet_claims\s*\(\s*club_id\s*,\s*holder_id\s*,\s*source_wallet\s*\)\s*WHERE\s+collected\s*<\s*requested\s+AND\s+cancelled_at\s+IS\s+NULL/i
    );
    expect(sql).toMatch(
      /REVOKE\s+ALL\s+ON\s+FUNCTION\s+public\.fn_owner_wallet_claim_back\s*\([^)]*\)\s+FROM\s+PUBLIC\s*,\s*anon\s*,\s*service_role/i
    );
    expect(sql).toMatch(
      /GRANT\s+EXECUTE\s+ON\s+FUNCTION\s+public\.fn_owner_wallet_claim_back\s*\([^)]*\)\s+TO\s+authenticated/i
    );

    const matches = [...sql.matchAll(CLAIM_BACK_RE)];
    expect(matches.length).toBe(1);
    expect(checkClaimBackBody(matches[0][2])).toEqual([]);
  });

  it('prevents any later migration from dropping the unique index or weakening fn_owner_wallet_claim_back', () => {
    const violations: string[] = [];
    for (const file of ALL_MIGS) {
      if (file < FILE) continue;
      const sql = stripComments(readRel(`supabase/migrations/${file}`));
      if (/DROP\s+INDEX\b[\s\S]{0,80}\bowner_claims_one_open_per_wallet\b/i.test(sql)) {
        violations.push(`${file}: drops owner_claims_one_open_per_wallet`);
      }
      for (const m of sql.matchAll(CLAIM_BACK_RE)) {
        for (const issue of checkClaimBackBody(m[2])) {
          violations.push(`${file} [fn_owner_wallet_claim_back]: ${issue}`);
        }
      }
    }
    expect(violations).toEqual([]);
  });

  it('keeps native PostgreSQL before/after proof and contract hash pin intact', () => {
    expect(
      existsSync(resolve(ROOT, 'tests/sql/owner-wallet-claim-single-open-per-wallet/run.sh'))
    ).toBe(true);
    const contract = readRel('scripts/verification-harness/cashier-release-contract.sql');
    expect(contract).toContain('20261231092317');
    expect(contract).toContain('owner_claims_one_open_per_wallet');
    expect(contract).toContain('770bf5386760c4e29ae70f9b8bb4eba3');
  });

  it('surfaces active claims on mount in OwnerWalletClaims without waiting for a click', () => {
    const src = readRel('src/components/wallet/OwnerWalletClaims.tsx');
    expect(src).not.toMatch(/if\s*\(\s*!expanded\b/);
    expect(src).toContain('summarizeOpenOwnerClaims');
    expect(src).toContain('findOpenOwnerClaim');
    expect(src).toContain('onOpenClaimsChange');
    expect(src).toContain('Active Claim On Selected Wallet');
  });

  it('enforces one open claim, partial-collection visibility and no unasked future auto-collect in all three Cashiers', () => {
    const wcm = readRel('src/components/wallet/WalletCashierModal.tsx');
    expect(wcm).toContain('findOpenOwnerClaim');
    expect(wcm).toContain('isOpenClaimExistsRefusal');
    expect(wcm).toContain('hasOutstanding');
    /* Dan, 2026-12-31: a claim is one tap. This used to pin the shortfall
       confirmation (claimNeedsConfirm || queuePreview). The wallet cashier now
       plans the claim instead: nothing is confirmed twice, a remainder waits
       only when the owner asked, the owner's own earlier claim is replaced
       rather than refusing, and an unasked remainder is released in the tap. */
    expect(wcm).not.toContain('claimNeedsConfirm');
    expect(wcm).not.toContain('Yes, Claim It');
    expect(wcm).not.toContain('ownerClaimOpenWalletMessage');
    expect(wcm).toContain('planInstantClaim(');
    expect(wcm).toContain('waitForChips: canQueue && claimWaitsForChips');
    expect(wcm).toContain('ownerClaimReplacesMessage(activeOpenClaim)');
    expect(wcm).toContain('existing_actor_is_caller');
    expect((wcm.match(/'fn_cancel_owner_wallet_claim'/g) ?? []).length).toBe(2);

    /* Owner ruling 2026-12-31 ("TRANSACTIONS SHOULD BE INSTANT AND NOT HAVE ALL
       THE EXTRA STEPS, OR RELEASE BUTTONS"): the second confirmation is gone.
       What it protected is kept a stronger way. A claim leaves a future
       auto-collect behind ONLY when the owner ticked that by name
       (waitForChips); an unasked remainder is released in the same tap; and
       the viewer's own earlier waiting claim is replaced, never stacked. */
    const ctp = readRel('src/pages/CashierTradePage.tsx');
    expect(ctp).toContain('findOpenOwnerClaim');
    expect(ctp).toContain('isOpenClaimExistsRefusal');
    expect(ctp).toContain('hasOutstanding');
    expect(ctp).toContain('planInstantClaim(');
    expect(ctp).toMatch(/waitForChips:\s*ownerQueuedClaim\s*&&\s*claimWaitsForChips/);
    expect(ctp).toContain('const [claimWaitsForChips, setClaimWaitsForChips] = useState(false);');
    // Off again on every opened member: the choice never carries over.
    expect(ctp).toContain('setClaimWaitsForChips(false);');
    expect((ctp.match(/'fn_cancel_owner_wallet_claim'/g) ?? []).length).toBeGreaterThanOrEqual(2);
    expect(ctp).not.toContain('Yes, Claim And Queue Remainder');
  });

  it('keeps open claims visible on the union wallet and makes its pull one tap', () => {
    const uwm = readRel('src/components/union/UnionWalletModal.tsx');
    expect(uwm).toContain('findOpenOwnerClaim');
    expect(uwm).toContain('isOpenClaimExistsRefusal');
    expect(uwm).toContain('hasOutstanding');
    // Mounted on BOTH pull sheet and ledger view.
    expect((uwm.match(/<OwnerWalletClaims\b/g) ?? []).length).toBeGreaterThanOrEqual(2);
    /* One tap since 2026-12-31 (owner: "TRANSACTIONS SHOULD BE INSTANT AND NOT
       HAVE ALL THE EXTRA STEPS, OR RELEASE BUTTONS"). The database still allows
       one open claim per wallet; the union sheet no longer blocks on the
       owner's own waiting claim or asks for a second press. It replaces that
       claim, releases any remainder nobody asked to wait for, and plans the
       pull from the balances it read. */
    expect(uwm).not.toContain('confirmingQueuedPull');
    expect(uwm).not.toContain('Yes, Pull And Queue');
    expect(uwm).not.toContain('ownerClaimOpenWalletMessage');
    expect(uwm).not.toMatch(/Boolean\(activeOpenClaim\)\s*\|\|/);
    expect(uwm).toContain('ownerClaimReplacesMessage');
    expect(uwm).toContain('fn_cancel_owner_wallet_claim');
    expect(uwm).toContain('existing_actor_is_caller');
    expect(uwm).toContain('planInstantClaim');
    expect(uwm).toContain('preferredClaimSource');
  });
});
