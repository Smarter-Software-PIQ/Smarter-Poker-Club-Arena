/**
 * LAW: CANONICAL DIAMOND CUSTODY & PROMO PAYOUT MANIFEST (2027-01-01).
 *
 * Prevents writer/watch drift by pinning the canonical set of Diamond custody sources
 * and Promo payout categories in one place so any new custody source or promo payout
 * category must keep all readers, watches, and leak checks synchronized.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { functionNow } from './helpers/newestFunctionText';

const CANONICAL_DIAMOND_CUSTODY_SOURCES = [
  'poker_diamond_custody',
  'diamond_spin_days',
  'ca_diamond_rake_accrual',
  'fn_poker_diamond_jackpot_diamonds',
  'fn_ca_diamond_value_ticket_float',
] as const;

const CANONICAL_PROMO_PAYOUT_CATEGORIES = [
  'wheel_prize',
  'plinko_prize',
  'crash_prize',
  'mines_prize',
  'crossing_prize',
  'leaderboard_payout',
  'tournament_prize',
  'bounty',
  'rakeback',
  'treasury_transfer',
] as const;

describe('canonical diamond custody and promo payout manifest', () => {
  it('fn_ca_arena_diamonds accounts for every canonical Diamond custody source', () => {
    const arena = functionNow('fn_ca_arena_diamonds').text;
    for (const source of CANONICAL_DIAMOND_CUSTODY_SOURCES) {
      expect(arena, `fn_ca_arena_diamonds missing ${source}`).toContain(source);
    }
  });

  it('fn_ca_promo_untracked_leak_check covers every canonical promo payout category', () => {
    const leakCheck = functionNow('fn_ca_promo_untracked_leak_check').text;
    for (const category of CANONICAL_PROMO_PAYOUT_CATEGORIES) {
      expect(leakCheck, `fn_ca_promo_untracked_leak_check missing ${category}`).toContain(category);
    }
  });

  it('fn_ca_promo_run_scheduled_leak_audit re-checks prior alert ledger_ids before auto-resolving', () => {
    const audit = functionNow('fn_ca_promo_run_scheduled_leak_audit').text;
    expect(audit).toContain('v_recheck_cnt');
    expect(audit).toContain('recheck_still_untracked');
  });

  it('fn_ca_diamond_incident_pages separates DR0:health_critical incidents by failing area', () => {
    const mig = readFileSync(
      resolve(
        __dirname,
        '../supabase/migrations/20270101164500_promo_recheck_before_close_and_diamond_area_routing.sql'
      ),
      'utf8'
    );
    expect(mig).toContain('v_areas');
    expect(mig).toContain("'areas', NULLIF(v_areas, '')");
  });
});
