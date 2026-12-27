/**
 * LAW: THE PROMO CASHOUT RULES ARE ENFORCED, CALLED, AND NEVER HAND BACK LOCKED
 * WINNINGS (2026-12-24, relaunch of #14220).
 *
 * The first launch merged with two sweeps nothing called, an expiry that
 * cleared the lock but left the chips cashable, a write production refuses, and
 * a client that asked for Terms the database could not record. Each case below
 * fails on that version.
 */
import { readFileSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const DIR = resolve(__dirname, '../supabase/migrations');
const file = (slug: string) => {
  const hits = readdirSync(DIR).filter((f) => f.includes(slug));
  expect(hits).toHaveLength(1);
  return readFileSync(resolve(DIR, hits[0]), 'utf8');
};
const code = (sql: string) => sql.replace(/^\s*--.*$/gm, '');
const body = (sql: string, fn: string) => {
  const start = sql.indexOf(`CREATE OR REPLACE FUNCTION public.${fn}(`);
  expect(start, fn).toBeGreaterThan(-1);
  return sql.slice(start, sql.indexOf('$function$;', start));
};

const FEES = code(file('_promo_cashouts_need_four_times_'));
const RULES = code(file('_promo_only_cashout_rules_fourteen_days_'));

describe('promo cashout rules', () => {
  it('refuses a cashout until 4x all promo chips plus 2x profit is paid', () => {
    expect(body(FEES, 'fn_ca_promo_profit_locked_at')).toContain(
      'v_full_target := round(v_principal_target + v_total_profit_held * 2, 2);'
    );
    const exit = body(FEES, 'fn_ca_promo_play_through_on_exit');
    expect(exit).toContain("IF NEW.category = 'escrow_hold'");
    expect(exit).toContain('IF locked > 0 OR profit_locked > 0 THEN');
  });

  it("blocks every chip only for a player who never deposited, never a depositor's own chips", () => {
    expect(body(FEES, 'fn_ca_promo_play_through_on_exit')).toMatch(
      /NEW\.category = 'escrow_hold'[\s\S]{0,120}AND public\.fn_ca_is_promo_only_player\(NEW\.club_id, NEW\.from_entity_id\) THEN/
    );
    expect(FEES.indexOf('FUNCTION public.fn_ca_is_promo_only_player')).toBeLessThan(
      FEES.indexOf('FUNCTION public.fn_ca_promo_play_through_on_exit')
    );
  });

  it('never re-locks winnings that already unlocked', () => {
    expect(FEES).not.toMatch(/SET\s+unlocked_at\s*=\s*NULL/i);
  });

  it('checks age, the cashout cap and owner approval on the cashout row itself', () => {
    const guard = body(RULES, 'fn_ca_promo_cashout_eligibility_guard');
    for (const hint of [
      'cashier_promo_account_age_min',
      'cashier_promo_only_max_cap',
      'cashier_promo_only_owner_required',
    ])
      expect(guard).toContain(hint);
    expect(RULES).toMatch(
      /CREATE TRIGGER trg_ca_promo_cashout_eligibility_guard\s+BEFORE INSERT OR UPDATE ON public\.cashout_requests/
    );
  });

  it('the approval guard and the card agree: owner review is a Promo-Only rule', () => {
    expect(body(RULES, 'fn_ca_promo_cashout_eligibility_guard')).not.toContain('cluster');
    expect(body(RULES, 'fn_notice_cashout_card')).toContain(
      'n IS NOT NULL OR v_is_promo_only THEN'
    );
  });

  it('referral rakeback is not a deposit', () => {
    expect(body(FEES, 'fn_ca_is_promo_only_player')).not.toContain('treasury_transfer');
  });

  it('the stake cap runs before a player buys in', () => {
    const buyin = body(RULES, 'atomic_table_buyin');
    expect(buyin.indexOf('fn_ca_promo_assert_stake_cap')).toBeGreaterThan(-1);
    expect(buyin.indexOf('fn_ca_promo_assert_stake_cap')).toBeLessThan(
      buyin.indexOf('atomic_table_buyin_before_maintenance_announcement_gate')
    );
  });

  it('a scheduled job calls the heater alert and the profit expiry', () => {
    const job = body(RULES, 'fn_ca_promo_expire_principal');
    expect(job).toContain('public.fn_ca_promo_only_heater_scan(25)');
    expect(job).toContain('public.fn_ca_promo_expire_inactive_profits(1)');
  });

  it('expired winnings leave the wallet for their fund, through the ledger, with their lock', () => {
    const expiry = body(RULES, 'fn_ca_promo_expire_inactive_profits');
    expect(expiry).not.toMatch(/UPDATE\s+public\.ca_promo_profit_custody/i);
    const debit = expiry.indexOf('chip_balance = chip_balance - v_amount');
    const lock = expiry.indexOf('fn_ca_promo_profit_move_grant');
    const leg = expiry.indexOf('INSERT INTO public.chip_ledger');
    expect(debit).toBeGreaterThan(-1);
    expect(lock).toBeGreaterThan(debit);
    expect(leg).toBeGreaterThan(lock);
    for (const fund of [
      'promo_wallet + v_amount',
      'promo_balance + v_amount',
      'promo_wallet_balance + v_amount',
    ])
      expect(expiry).toContain(fund);
  });

  it('the balance-writing expiry is registered before it is created', () => {
    const registered = RULES.indexOf("SELECT 'fn_ca_promo_expire_inactive_profits', 'approved'");
    expect(registered).toBeGreaterThan(-1);
    expect(registered).toBeLessThan(
      RULES.indexOf('CREATE OR REPLACE FUNCTION public.fn_ca_promo_expire_inactive_profits(')
    );
  });

  it('idle days count from the day the rule went live, never before', () => {
    expect(body(RULES, 'fn_ca_promo_expire_inactive_profits')).toContain(
      'clock_timestamp() < v_from + make_interval(days => v_days)'
    );
  });

  it('never alters the settings table that hands read as they save', () => {
    expect(RULES).not.toMatch(/ALTER TABLE\s+public\.ca_promo_play_through_settings/i);
  });
});
