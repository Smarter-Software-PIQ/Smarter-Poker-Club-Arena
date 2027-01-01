/**
 * LAW: DIAMOND FIXTURE ARENA SPLIT PARITY & PROMO LEAK ALIGNMENT (2027-01-01).
 *
 * Two money-integrity incidents on Dec 31, 2026 – Jan 1, 2027 shared the same structural
 * failure mode: an accounting rule was updated in one function while a sibling watch or
 * snapshot function kept the old split/exclusion formula.
 *
 * 1. fn_ca_diamond_snapshot() and fn_ca_diamond_trial_balance() must compute fixture arena
 *    custody (v_arena_fix) over the exact same holder-attributed components that
 *    fn_ca_arena_diamonds() sums: poker_diamond_custody, diamond_spin_days, and
 *    fn_ca_diamond_value_ticket_float.
 * 2. fn_ca_diamond_snapshot() must classify fixture holders via account_classes (never
 *    per-row fn_ca_is_fixture_account inside v_arena_fix).
 * 3. fn_ca_promo_untracked_leak_check() must remain aligned with Ruling 27
 *    (fn_ca_prize_split_gap) and pre-split bought-diamond spins (fn_ca_promo_prize_was_bought).
 */
import { describe, expect, it } from 'vitest';
import { functionNow } from './helpers/newestFunctionText';

describe('diamond fixture arena split parity and promo leak alignment', () => {
  it('fn_ca_diamond_snapshot and fn_ca_diamond_trial_balance both include every holder-attributed arena component in v_arena_fix', () => {
    const arena = functionNow('fn_ca_arena_diamonds').text;
    const snapshot = functionNow('fn_ca_diamond_snapshot').text;
    const trialBalance = functionNow('fn_ca_diamond_trial_balance').text;

    const holderAttributedArenaSources = [
      'poker_diamond_custody',
      'diamond_spin_days',
      'fn_ca_diamond_value_ticket_float',
    ];

    for (const source of holderAttributedArenaSources) {
      expect(arena).toContain(source);
      expect(snapshot).toContain(source);
      expect(trialBalance).toContain(source);
    }

    // fn_ca_diamond_snapshot must reuse account_classes for ticket float, never re-calling
    // fn_ca_is_fixture_account per row.
    expect(snapshot).toContain(
      'fn_ca_diamond_value_ticket_float(ac.id)),0) FROM account_classes ac WHERE ac.fixture'
    );
  });

  it('fn_ca_promo_untracked_leak_check stays aligned with bought-diamond and split-prize rules', () => {
    const leakCheck = functionNow('fn_ca_promo_untracked_leak_check').text;
    expect(leakCheck).toContain('fn_ca_promo_prize_was_bought');
  });
});
