/**
 * LAW: DIAMOND FIXTURE ARENA SPLIT PARITY & PROMO LEAK ALIGNMENT (2027-01-01).
 *
 * Two money-integrity incidents on Dec 31, 2026 – Jan 1, 2027 shared the same structural
 * failure mode: an accounting rule was updated in one function while a sibling watch or
 * snapshot function kept the old split/exclusion formula.
 *
 * 1. fn_ca_arena_fixture_diamonds(uuid[]) is the single source of truth for fixture arena
 *    custody and must cover every holder-attributed component that fn_ca_arena_diamonds()
 *    sums: poker_diamond_custody, diamond_spin_days, and fn_ca_diamond_value_ticket_float.
 * 2. Both fn_ca_diamond_snapshot() and fn_ca_diamond_trial_balance() must delegate fixture
 *    arena custody to fn_ca_arena_fixture_diamonds(...) using a single-pass account_classes
 *    CTE (never duplicating the formula inline or re-calling fn_ca_is_fixture_account per row).
 * 3. fn_ca_promo_untracked_leak_check() must remain aligned with bought-diamond spins.
 */
import { describe, expect, it } from 'vitest';
import { functionNow } from './helpers/newestFunctionText';

describe('diamond fixture arena split parity and promo leak alignment', () => {
  it('fn_ca_arena_fixture_diamonds covers every holder-attributed arena component and is shared by snapshot and trial balance', () => {
    const arena = functionNow('fn_ca_arena_diamonds').text;
    const fixtureHelper = functionNow('fn_ca_arena_fixture_diamonds').text;
    const snapshot = functionNow('fn_ca_diamond_snapshot').text;
    const trialBalance = functionNow('fn_ca_diamond_trial_balance').text;

    const holderAttributedArenaSources = [
      'poker_diamond_custody',
      'diamond_spin_days',
      'fn_ca_diamond_value_ticket_float',
    ];

    for (const source of holderAttributedArenaSources) {
      expect(arena).toContain(source);
      expect(fixtureHelper).toContain(source);
    }

    // Both snapshot and trial balance must delegate to the single shared helper via account_classes.
    expect(snapshot).toContain(
      'public.fn_ca_arena_fixture_diamonds(ARRAY(SELECT ac.id FROM account_classes ac WHERE ac.fixture))'
    );
    expect(trialBalance).toContain(
      'public.fn_ca_arena_fixture_diamonds(ARRAY(SELECT ac.id FROM account_classes ac WHERE ac.fixture))'
    );
    expect(trialBalance).toContain('account_classes AS MATERIALIZED');
  });

  it('fn_ca_promo_untracked_leak_check stays aligned with bought-diamond and split-prize rules', () => {
    const leakCheck = functionNow('fn_ca_promo_untracked_leak_check').text;
    expect(leakCheck).toContain('fn_ca_promo_prize_was_bought');
  });
});
