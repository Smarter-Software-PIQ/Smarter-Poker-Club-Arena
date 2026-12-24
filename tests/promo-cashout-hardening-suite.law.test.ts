/**
 * LAW: PROMO CASHOUT HARDENING SUITE (2026-12-24)
 *
 * Root-cause & anti-regression guards for all 9 promo-cashout protections:
 *   1. 4x all-promo + 2x profit fees + 100%-met hard cashout block (20261224054959).
 *   2. 14-day minimum account age from signup before any promo cashout.
 *   3. Hard-enforced 15th-of-month payout schedule & owner/admin-only approval for Promo-Only.
 *   4. Promo-Only badge, lifetime rake & cluster flags on cashout cards & verification.
 *   5. 0.25/0.50 stake cap on Promo-Only accounts while promo locks are active.
 *   6. 10x max lifetime cashout cap on zero-deposit Promo-Only runs.
 *   7. Cashout-time Device/IP/Phone/Email cluster detection requiring owner review.
 *   8. Real-time owner push alert on Promo-Only heaters (>= 10x grant).
 *   9. 30-day inactivity expiry on unmet Promo-Only locked profits.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { PROMO_PLAY_THROUGH_TERMS } from '../src/components/legal/promoPlayThroughTerms';

const ROOT = resolve(__dirname, '..');
const read = (rel: string) => readFileSync(resolve(ROOT, rel), 'utf8');

const PHASE1_SQL = read(
  'supabase/migrations/20261224054959_promo_play_through_requires_4x_all_promo_and_2x_profit_fees.sql'
);
const PHASE2_SQL = read(
  'supabase/migrations/20261224065500_promo_cashout_hardening_14d_15th_caps_cluster_heater_expiry.sql'
);

describe('Promo-cashout hardening suite anti-regression laws', () => {
  it('enforces 4x on all promo chips + 2x on profit + 100%-met hard cashout block in DB', () => {
    expect(PHASE1_SQL).toContain(
      'v_full_target := round(v_principal_target + v_total_profit_held * 2, 2);'
    );
    expect(PHASE1_SQL).toContain("IF NEW.category = 'escrow_hold'");
    expect(PHASE1_SQL).toContain(
      'Cashouts Are Locked Until 100%% Of Your Promo Requirements Are Met'
    );
    // A gate that already unlocked is never re-locked by this file: production's
    // ca_promo_profit_gate_final trigger refuses that write, and with 421 such
    // rows the first shape of this file could not install (in-place fix,
    // 2026-12-24). The only write to a gate is its one unlock.
    const phase1Code = PHASE1_SQL.replace(/--[^\n]*/g, '');
    expect(phase1Code).not.toMatch(/SET\s+unlocked_at\s*=\s*NULL/i);
    expect(phase1Code).toContain('SET unlocked_at = clock_timestamp()');
  });

  it('enforces 14-day min account age, 10x Promo-Only max cap, 15th owner-only approval, and cluster review via trigger on cashout_requests', () => {
    expect(PHASE2_SQL).toContain('promo_only_min_account_age_days integer NOT NULL DEFAULT 14');
    expect(PHASE2_SQL).toContain('promo_only_max_cashout_multiplier numeric NOT NULL DEFAULT 10');
    expect(PHASE2_SQL).toContain('cashier_promo_account_age_min');
    expect(PHASE2_SQL).toContain('cashier_promo_only_max_cap');
    expect(PHASE2_SQL).toContain('cashier_promo_only_owner_required');
    expect(PHASE2_SQL).toContain('cashier_promo_cluster_owner_required');
    expect(PHASE2_SQL).toContain('CREATE TRIGGER trg_ca_promo_cashout_eligibility_guard');
    expect(PHASE2_SQL).toContain('BEFORE INSERT OR UPDATE ON public.cashout_requests');
  });

  it('enforces 0.25/0.50 stake cap for Promo-Only accounts in atomic_table_buyin for non-engine callers', () => {
    expect(PHASE2_SQL).toContain('promo_only_max_big_blind numeric NOT NULL DEFAULT 0.50');
    expect(PHASE2_SQL).toContain('fn_ca_promo_assert_stake_cap');
    expect(PHASE2_SQL).toContain("HINT = 'promo_only_stake_cap'");
    expect(PHASE2_SQL).toContain('IF NOT public.fn_caller_is_engine() THEN');
  });

  it('provides deduplicated real-time owner heater alerts and 30-day inactivity profit expiry', () => {
    expect(PHASE2_SQL).toContain('fn_ca_promo_check_heater_alert');
    expect(PHASE2_SQL).toContain("'promo_heater_alert'");
    expect(PHASE2_SQL).toContain('fn_ca_promo_expire_inactive_profits');
    expect(PHASE2_SQL).toContain('promo_only_profit_inactivity_days integer NOT NULL DEFAULT 30');
  });

  it('publishes 14-day minimum, 10x cap, 0.25/0.50 stake cap, 30-day inactivity, and 15th-of-month payout in official terms', () => {
    expect(PROMO_PLAY_THROUGH_TERMS).toContain('14 Days Have Elapsed Since Signup');
    expect(PROMO_PLAY_THROUGH_TERMS).toContain('0.25/0.50');
    expect(PROMO_PLAY_THROUGH_TERMS).toContain('10x Total Promo Chips Granted');
    expect(PROMO_PLAY_THROUGH_TERMS).toContain('30 Days Of Inactivity');
    expect(PROMO_PLAY_THROUGH_TERMS).toContain('15th Of Every Month');
  });

  it('wires 14-day account age block in CashoutRequestModal and Promo-Only + Lifetime Rake badges in AgentCashoutPanel', () => {
    const modal = read('src/components/wallet/CashoutRequestModal.tsx');
    expect(modal).toContain('checklist-account-age');
    expect(modal).toContain('!accountAgeBlocked');

    const panel = read('src/components/agent/AgentCashoutPanel.tsx');
    expect(panel).toContain('acp-promo-only-badge-');
    expect(panel).toContain('acp-lifetime-rake-');
    expect(panel).toContain('acp-cluster-flag-');
  });
});
