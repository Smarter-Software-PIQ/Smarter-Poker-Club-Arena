/**
 * A VIP PAYMENT IS A PAYMENT WHATEVER STRIPE CALLS ITS CHARGE (2026-12-23).
 *
 * A player paid $1 and got VIP without the 25 chips and 500 Diamonds, because the
 * settlement accepted a charge id only as ch_. Stripe names a charge that was not
 * made on a plain card (Link, for one) py_. Migration 20261223142406 accepts both
 * in the settlement and in the reversal.
 *
 * THIS LAW FAILS WHEN any later migration defines or edits a function so that a
 * charge id may only begin ch_.
 */
import { describe, expect, it } from 'vitest';
import { migrationNames, migrationText } from './helpers/migrationCorpus';

const NAME = '20261223142406_a_vip_payment_made_through_link_is_a_payment.sql';
const code = (sql: string) => sql.replace(/--[^\n]*/g, ' ');
const ONLY_CARD = /\^ch_/;

describe('LAW: a VIP payment is a payment whatever its charge is called', () => {
  it('the migration widens both functions and nothing else', () => {
    const sql = code(migrationText(NAME));
    expect(sql).toContain("v_new  constant text := $q$'^(ch|py)_[A-Za-z0-9]+$'$q$;");
    for (const fn of ['fn_sp_settle_vip_paid_invoice', 'fn_sp_vip_promo_payment_reversed'])
      expect(sql.split(`public.${fn}(`).length, fn).toBeGreaterThan(3);
    expect(sql).not.toMatch(/\b(?:INSERT\s+INTO|UPDATE\s+public|DELETE\s+FROM)\b/i);
  });

  it('no later migration accepts a charge only as ch_', () => {
    expect(ONLY_CARD.test("p_charge_id !~ '^ch_[A-Za-z0-9]+$'")).toBe(true);
    const later = migrationNames().filter((n) => n > NAME);
    expect(later.filter((n) => ONLY_CARD.test(code(migrationText(n))))).toEqual([]);
  });
});
