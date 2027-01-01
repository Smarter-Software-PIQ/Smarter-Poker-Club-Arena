/**
 * LAW: v_spin_unfilled_waits EXCLUDES PRIVATE FRIEND-INVITE SPINS AND PARKED FLOORS,
 * AND fn_ca_free_buy_funding_watch BOUNDS chip_ledger SCANS BY ENTITY ID (2027-01-01).
 *
 * Root causes:
 * 1. Migration 20261231060810 excluded active `private_seat_first_matches` and
 *    parked floors from `fn_spin_fill_waits`, leaving sibling view
 *    `public.v_spin_unfilled_waits` still exposing private friend-invite Spins
 *    as unfilled public boards.
 * 2. `fn_ca_free_buy_funding_watch` scanned 28 days of `chip_ledger` in
 *    `promo_send_legs` and `promo_rev_legs` without pushing `to_entity_id` /
 *    `from_entity_id` bounds into the CTEs (16.1 s per 15-minute run, alert 467058).
 *
 * Registry: docs/laws.d/tests-private-spin-waits-and-free-buy-watch-bounds.md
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

describe('v_spin_unfilled_waits private-match exclusion and fn_ca_free_buy_funding_watch index bounds', () => {
  it('keeps v_spin_unfilled_waits security_invoker = true while excluding private friend-invite Spins and parked floors via fn_spin_private_or_parked_holds_fill', () => {
    expect(MIGRATION).toContain(
      'CREATE OR REPLACE FUNCTION public.fn_spin_private_or_parked_holds_fill('
    );
    expect(MIGRATION).toContain('FROM public.private_seat_first_matches m');
    expect(MIGRATION).toContain('p.unfilled_timeout_minutes');
    expect(MIGRATION).toContain(
      'CREATE OR REPLACE VIEW public.v_spin_unfilled_waits\nWITH (security_invoker = true)'
    );
    expect(MIGRATION).toContain('AND NOT public.fn_spin_private_or_parked_holds_fill(');
    expect(MIGRATION).toContain('GRANT SELECT ON public.v_spin_unfilled_waits TO authenticated;');
    expect(MIGRATION).toContain('GRANT SELECT ON public.v_spin_unfilled_waits TO service_role;');
  });

  it('pushes entity-id filters into promo_send_legs and promo_rev_legs in fn_ca_free_buy_funding_watch', () => {
    expect(MIGRATION).toContain('AND l.to_entity_id IN (SELECT id FROM fb)');
    expect(MIGRATION).toContain('AND l.from_entity_id IN (SELECT id FROM fb_voucher)');
  });
});
