/**
 * LAW: EVERY JACKPOT POOL CLOSURE COUNTS ONLY ITS PROMO PART AS A PROMO SWEEP,
 * AND GAP DECOMPOSITION ATTRIBUTES SWEEPS PER POOL (2027-01-01).
 *
 * Root cause (drift incident 43ff9849-9727-47f9-a011-7a5c593f09dd, alerts 466928 & 466929):
 * 1. Standalone club jackpot closures (`union_join`, `welcome_package_reset`,
 *    `abandoned_club_closed`, `played_club_closed`) return main + backup + promo
 *    (including the 100-chip opening `main_balance` seed) to `clubs.chip_treasury`
 *    in one `chip_transactions` row of `transaction_type = 'bbj_promo_sweep'`.
 * 2. `fn_bbj_promo_bank_check` and `fn_bbj_promo_facts` previously checked only
 *    `reason = 'union_join'`, counting 17,400.00 non-promo opening-seed returns
 *    as promo sweeps, while `fn_bbj_last_promo_sweep_at` treated 0-promo pool
 *    resets as promo sweep timestamps and `fn_bbj_gap_decomposition` subtracted
 *    the global `chip_transactions` sum from every merged pool row.
 *
 * Registry: docs/laws.d/tests-bbj-promo-closures-and-gap-decomposition.md
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = resolve(__dirname, '..');
const MIGRATION = readFileSync(
  resolve(
    ROOT,
    'supabase/migrations/20270101170739_bbj_promo_closures_private_spin_waits_and_watch_perf.sql'
  ),
  'utf8'
);

describe('jackpot pool closures count only their promo slice and decompose per pool', () => {
  it('defines smarter_private.bbj_promo_part_of_sweep covering all four closure reasons and failing loud on unknown reasons', () => {
    expect(MIGRATION).toContain(
      'CREATE OR REPLACE FUNCTION smarter_private.bbj_promo_part_of_sweep('
    );
    for (const reason of [
      "'union_join'",
      "'welcome_package_reset'",
      "'abandoned_club_closed'",
      "'played_club_closed'",
    ]) {
      expect(MIGRATION).toContain(reason);
    }
    expect(MIGRATION).toContain("COALESCE((p_metadata ->> 'bbj_promo')::numeric, 0)");
    expect(MIGRATION).toContain('ELSE p_amount');
  });

  it('wires bbj_promo_part_of_sweep into fn_bbj_promo_bank_check, fn_bbj_promo_facts, and fn_bbj_last_promo_sweep_at', () => {
    expect(MIGRATION).toContain(
      "ca_swap_once(\n    'public.fn_bbj_promo_bank_check()'::regprocedure"
    );
    expect(MIGRATION).toContain(
      "ca_swap_once(\n    'public.fn_bbj_promo_facts(uuid)'::regprocedure"
    );
    expect(MIGRATION).toContain(
      "ca_swap_once(\n    'public.fn_bbj_last_promo_sweep_at(uuid,uuid)'::regprocedure"
    );
    expect(MIGRATION).toContain(
      'AND smarter_private.bbj_promo_part_of_sweep(ct.amount, ct.metadata) > 0'
    );
  });

  it('stamps bbj_main, bbj_backup, and bbj_promo on both close_abandoned_club and fn_close_played_club', () => {
    expect(MIGRATION).toContain(
      "ca_swap_once(\n    'smarter_private.close_abandoned_club(uuid)'::regprocedure"
    );
    expect(MIGRATION).toContain(
      "ca_swap_once(\n    'public.fn_close_played_club(uuid,text,text)'::regprocedure"
    );
    const matches = MIGRATION.match(/'bbj_promo',\s*COALESCE\(v_pool\.promo_balance,\s*0\)/g) ?? [];
    expect(matches.length).toBe(2);
  });

  it('joins bbj_promo_sweep rows per pool in fn_bbj_gap_decomposition instead of subtracting the global sum on every row', () => {
    expect(MIGRATION).toContain(
      "ca_swap_once(\n    'public.fn_bbj_gap_decomposition()'::regprocedure"
    );
    expect(MIGRATION).toContain('WHERE ct.club_id = b.club_id');
    expect(MIGRATION).toContain("(ct.metadata ->> 'pool_id') = b.id::text");
  });
});
