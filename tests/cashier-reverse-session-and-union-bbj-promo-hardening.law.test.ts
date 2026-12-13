/**
 * LAW: Secondary sweep database hardening across club bank reversal, promo
 * disbursement, union promo clawback/send, union BBJ backup/funding, and
 * Spin reserve wallet funding (migration 20261213024000).
 *
 * Enforces five permanent invariants:
 * 1. public.fn_club_bank_reverse executes fn_caller_session_is_live() (28000)
 *    before touching state, immediately after fn_ca_require_second_factor(),
 *    with pinned search_path=public, pg_temp and lock_timeout=5s.
 * 2. public.fn_promo_disburse validates raw p_amount (no pre-rounding dead scale
 *    check), refuses NaN/sub-cent/>1e9, pins search_path=public, pg_temp +
 *    lock_timeout=5s, and keeps the op-id advisory lock before reading receipts.
 * 3. public.fn_union_clawback_promo_from_club refuses raw sub-cent/NaN/>1e9,
 *    acquires pg_advisory_xact_lock('union-wallet:' || p_union_id) before
 *    union_wallets -> clubs FOR UPDATE, keeps live-session 28000, and sets
 *    lock_timeout=5s.
 * 4. public.fn_union_bbj_backup_transfer, public.fn_union_fund_bbj_pool, and
 *    public.fn_union_promo_send follow canonical deadlock-free lock order
 *    (union-wallet advisory lock -> union_wallets FOR UPDATE -> bbj_pools /
 *    clubs FOR UPDATE), refuse raw sub-cent/NaN/>1e9, pin pg_temp, and set
 *    lock_timeout=5s.
 * 5. public.fn_spin_reserve_wallet_fund and public.fn_spin_reserve_wallet_fund_op
 *    refuse raw sub-cent/NaN/>1e9 (eliminating wallet-vs-ledger rounding drift),
 *    acquire the union-wallet advisory lock, pin search_path=public, pg_temp,
 *    and set lock_timeout=5s.
 */
import { describe, it, expect } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const ROOT = resolve(import.meta.dirname, '..');
const MIGRATIONS_DIR = resolve(ROOT, 'supabase/migrations');

function newestFunctionBlock(fnSignaturePrefix: string): { file: string; block: string } {
  const files = readdirSync(MIGRATIONS_DIR)
    .filter((f) => /^\d{14}_.*\.sql$/.test(f))
    .sort();
  let found: { file: string; block: string } | null = null;
  const escaped = fnSignaturePrefix.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const headerRe = new RegExp(`CREATE\\s+OR\\s+REPLACE\\s+FUNCTION\\s+${escaped}\\b`, 'i');
  for (const file of files) {
    const sql = readFileSync(resolve(MIGRATIONS_DIR, file), 'utf8');
    const m = headerRe.exec(sql);
    if (!m) continue;
    const start = m.index;
    const bodyStart = sql.indexOf('$function$', start);
    if (bodyStart === -1) continue;
    const bodyEnd = sql.indexOf('$function$', bodyStart + '$function$'.length);
    if (bodyEnd === -1) continue;
    found = { file, block: sql.slice(start, bodyEnd) };
  }
  expect(found, `no migration defines ${fnSignaturePrefix}`).not.toBeNull();
  return found!;
}

describe('secondary sweep cashier reverse, promo & union BBJ/spin RPC hardening (20261213024000)', () => {
  it('fn_club_bank_reverse enforces both second-factor and live-session (28000) guards with pinned search_path and lock_timeout', () => {
    const { file, block } = newestFunctionBlock('public.fn_club_bank_reverse');
    expect(file >= '20261213024000_').toBe(true);
    expect(block).toMatch(/SET search_path TO 'public', 'pg_temp'/i);
    expect(block).toMatch(/SET lock_timeout TO '5s'/i);

    const twoFaIdx = block.indexOf('PERFORM public.fn_ca_require_second_factor();');
    const sessionIdx = block.indexOf('IF NOT public.fn_caller_session_is_live() THEN');
    const opIdx = block.indexOf('IF p_op_id IS NULL THEN');
    expect(twoFaIdx).toBeGreaterThan(-1);
    expect(sessionIdx).toBeGreaterThan(twoFaIdx);
    expect(opIdx).toBeGreaterThan(sessionIdx);
    expect(block).toContain("USING ERRCODE = '28000'");
  });

  it('fn_promo_disburse validates raw p_amount without pre-rounding, preserves live-session + op-id lock, and pins pg_temp + lock_timeout', () => {
    const { file, block } = newestFunctionBlock('public.fn_promo_disburse');
    expect(file >= '20261213024000_').toBe(true);
    expect(block).toMatch(/SET search_path TO 'public', 'pg_temp'/i);
    expect(block).toMatch(/SET lock_timeout TO '5s'/i);
    expect(block).not.toMatch(/v_amt\s+numeric\s*:=\s*round\(/i);
    expect(block).toContain('IF NOT public.fn_caller_session_is_live() THEN');
    expect(block).toContain("pg_advisory_xact_lock(hashtextextended('promo-disburse-op:'");
    expect(block).toContain("p_amount = 'NaN'::numeric");
    expect(block).toContain('p_amount <> round(p_amount, 2)');
    expect(block).toContain('p_amount > 1e9');
  });

  it('fn_union_clawback_promo_from_club refuses sub-cent/NaN/>1e9 and locks union-wallet advisory -> union_wallets -> clubs', () => {
    const { file, block } = newestFunctionBlock('public.fn_union_clawback_promo_from_club');
    expect(file >= '20261213024000_').toBe(true);
    expect(block).toMatch(/SET search_path TO 'public', 'pg_temp'/i);
    expect(block).toMatch(/SET lock_timeout TO '5s'/i);
    expect(block).not.toMatch(/v_amt\s+numeric\s*:=\s*round\(/i);
    expect(block).toContain('IF NOT public.fn_caller_session_is_live() THEN');
    expect(block).toContain("p_amount = 'NaN'::numeric");
    expect(block).toContain('p_amount <> round(p_amount, 2)');
    expect(block).toContain('p_amount > 1e9');

    const advIdx = block.indexOf("pg_advisory_xact_lock(hashtextextended('union-wallet:'");
    const uwIdx = block.indexOf('FROM union_wallets WHERE union_id = p_union_id FOR UPDATE');
    const clubIdx = block.indexOf('FROM clubs c WHERE c.id = p_club_id FOR UPDATE');
    expect(advIdx).toBeGreaterThan(-1);
    expect(uwIdx).toBeGreaterThan(advIdx);
    expect(clubIdx).toBeGreaterThan(uwIdx);
  });

  it('fn_union_bbj_backup_transfer, fn_union_fund_bbj_pool, and fn_union_promo_send enforce canonical union_wallets -> bbj_pools lock order, scale/ceiling, pg_temp and lock_timeout', () => {
    for (const fnName of [
      'public.fn_union_bbj_backup_transfer',
      'public.fn_union_fund_bbj_pool',
      'public.fn_union_promo_send',
    ]) {
      const { file, block } = newestFunctionBlock(fnName);
      expect(file >= '20261213024000_', fnName).toBe(true);
      expect(block, `${fnName} pg_temp`).toMatch(/SET search_path TO .*'pg_temp'/i);
      expect(block, `${fnName} lock_timeout`).toMatch(/SET lock_timeout TO '5s'/i);
      expect(block, `${fnName} NaN`).toContain("p_amount = 'NaN'::numeric");
      expect(block, `${fnName} scale`).toContain('p_amount <> round(p_amount, 2)');
      expect(block, `${fnName} ceiling`).toContain('p_amount > 1e9');

      const advIdx = block.indexOf("pg_advisory_xact_lock(hashtextextended('union-wallet:'");
      const uwIdx = block.search(/FROM\s+(public\.)?union_wallets[\s\S]*?FOR UPDATE/);
      const bbjIdx = block.search(/FROM\s+(public\.)?bbj_pools[\s\S]*?FOR UPDATE/);
      expect(advIdx, `${fnName} advisory lock`).toBeGreaterThan(-1);
      expect(uwIdx, `${fnName} union_wallets FOR UPDATE after advisory lock`).toBeGreaterThan(
        advIdx
      );
      expect(bbjIdx, `${fnName} bbj_pools FOR UPDATE after union_wallets`).toBeGreaterThan(uwIdx);
    }
  });

  it('fn_spin_reserve_wallet_fund and fn_spin_reserve_wallet_fund_op refuse sub-cent/NaN/>1e9 and pin pg_temp + lock_timeout', () => {
    for (const fnName of [
      'public.fn_spin_reserve_wallet_fund',
      'public.fn_spin_reserve_wallet_fund_op',
    ]) {
      const { file, block } = newestFunctionBlock(fnName);
      expect(file >= '20261213024000_', fnName).toBe(true);
      expect(block, `${fnName} search_path`).toMatch(/SET search_path TO 'public', 'pg_temp'/i);
      expect(block, `${fnName} lock_timeout`).toMatch(/SET lock_timeout TO '5s'/i);
      expect(block, `${fnName} NaN`).toContain("p_amount = 'NaN'::numeric");
      expect(block, `${fnName} scale`).toContain('p_amount <> round(p_amount, 2)');
      expect(block, `${fnName} ceiling`).toContain('p_amount > 1e9');
    }
    const core = newestFunctionBlock('public.fn_spin_reserve_wallet_fund').block;
    expect(core).toContain("pg_advisory_xact_lock(hashtextextended('union-wallet:'");
  });

  it('retains the native PG17 proof script and updates cashier-release-contract.sql conditionally for 20261213024000', () => {
    const proof = readFileSync(
      resolve(ROOT, 'tests/sql/cashier-union-secondary-sweep/run.sh'),
      'utf8'
    );
    expect(proof).toContain('2f829b9cbc8a0cbaa61be09a5baf30f3');
    expect(proof).toContain('7044c86591ecdd593178bbd1932953cf');
    expect(proof).toContain('4cb99a0b1a13adbbbdbe6d8c17c5cd97');
    expect(proof).toContain('be9b4b35c63e90090b3120835a110a70');

    const contract = readFileSync(
      resolve(ROOT, 'scripts/verification-harness/cashier-release-contract.sql'),
      'utf8'
    );
    expect(contract).toContain("WHERE version = '20261213024000'");
    expect(contract).toContain(
      "'secondary_sweep_hardened_hash', 'f05a9436c6912d7da680a15a4ec33c58'"
    );
    expect(contract).toContain(
      "'secondary_sweep_hardened_hash', 'ca0aa4a04f1f8e3993415016e3c79674'"
    );
    expect(contract).toContain(
      "'secondary_sweep_hardened_hash', 'be9b4b35c63e90090b3120835a110a70'"
    );
  });
});
