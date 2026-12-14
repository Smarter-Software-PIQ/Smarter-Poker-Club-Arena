/**
 * THE 25 SIGNUP CHIPS AND 500 DIAMONDS ARE EARNED BY THE PAID $1 VIP SIGNUP,
 * NOT BY THE PHONE (Dan, 2026-12-14).
 *
 * "they need to actually sign up for vip, with a credit card and $1 cost to
 * get this promo." / "if they verify there phone number they will still get 1
 * month vip, but only vip. no diamonds, no 25 chips." / "recurring billing
 * should award 20 promo chips and 500 diamonds."
 *
 * Pins the source contract of
 * supabase/migrations/20261214191500_vip_signup_promo_is_earned_by_the_dollar_signup.sql
 * and keeps the gate in place against any later redefinition of the two
 * signup-chip doors.
 */
import { describe, expect, it } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const ROOT = resolve(__dirname, '..');
const MIGRATIONS = join(ROOT, 'supabase/migrations');
const LAW = '20261214191500_vip_signup_promo_is_earned_by_the_dollar_signup.sql';
const GATE = 'VIP_SIGNUP_PROMO_GATE_20261214';
const raw = readFileSync(join(MIGRATIONS, LAW), 'utf8');
/** SQL with comments removed, so prose cannot satisfy a pin. */
const code = (sql: string) => sql.replace(/^\s*--[^\n]*$/gm, '');
const sql = code(raw);

const between = (from: string, to: string) => {
  const a = sql.indexOf(from);
  const b = sql.indexOf(to, a + from.length);
  expect(a, from).toBeGreaterThan(-1);
  expect(b, to).toBeGreaterThan(a);
  return sql.slice(a, b);
};

describe('VIP signup promo is earned by the $1 signup', () => {
  it('exists exactly once and installs in one short transaction', () => {
    expect(
      readdirSync(MIGRATIONS).filter((f) =>
        f.endsWith('_vip_signup_promo_is_earned_by_the_dollar_signup.sql')
      )
    ).toEqual([LAW]);
    expect(sql).toMatch(/^BEGIN;\nSET LOCAL lock_timeout = '[1-3]s';\nSET LOCAL statement_timeout = '8s';/m);
    expect(sql.trimEnd().endsWith('COMMIT;')).toBe(true);
    expect(raw).toMatch(/^-- @live-proof: /m);
    // No foreign key to a hot table (auth.users) in the install.
    expect(sql).not.toMatch(/REFERENCES\s+auth\.users/i);
  });

  it('registers every new money mover before it exists', () => {
    const reg = sql.indexOf('INSERT INTO public.ca_money_rpc_registry');
    expect(reg).toBeGreaterThan(-1);
    for (const fn of [
      'fn_sp_vip_signup_promo_award',
      'fn_sp_vip_signup_promo_claim_chips',
      'fn_sp_vip_renewal_promo_award',
    ]) {
      const created = sql.indexOf(`CREATE OR REPLACE FUNCTION public.${fn}(`);
      expect(created, fn).toBeGreaterThan(reg);
      expect(sql.slice(reg, created)).toContain(`'${fn}'`);
    }
  });

  it('edits both signup-chip doors in place with one gate after the null check', () => {
    const gate = between('DO $gate$', '$gate$;');
    expect(gate).toContain("pg_get_functiondef('public.fn_ca_signup_bonus(uuid)'::regprocedure)");
    expect(gate).toContain(
      "pg_get_functiondef('public.fn_sp_grant_promo_signup_chips(uuid,text)'::regprocedure)"
    );
    expect(gate.match(/IF NOT smarter_private\.vip_signup_promo_qualified\(p_user_id\) THEN/g)).toHaveLength(2);
    expect(gate.match(/'vip_signup_required'/g)).toHaveLength(2);
    expect(gate.match(new RegExp(GATE, 'g'))?.length ?? 0).toBeGreaterThanOrEqual(4);
    // A drifted body refuses the whole migration rather than half-applying.
    expect(gate.match(/anchor is not unique/g)).toHaveLength(2);
    // The bodies stay where they are: no rename, no new definition.
    expect(sql).not.toMatch(/ALTER FUNCTION public\.fn_ca_signup_bonus/);
    expect(sql).not.toMatch(/CREATE (OR REPLACE )?FUNCTION public\.fn_ca_signup_bonus\(/);
    expect(sql).not.toMatch(/CREATE (OR REPLACE )?FUNCTION public\.fn_sp_grant_promo_signup_chips\(/);
  });

  it('keeps the gate in every later definition of either door', () => {
    const later = readdirSync(MIGRATIONS)
      .filter((f) => f.endsWith('.sql') && f > LAW)
      .sort();
    for (const file of later) {
      const body = code(readFileSync(join(MIGRATIONS, file), 'utf8'));
      for (const door of ['public.fn_ca_signup_bonus(', 'public.fn_sp_grant_promo_signup_chips(']) {
        if (new RegExp(`CREATE (OR REPLACE )?FUNCTION ${door.replace(/[.()]/g, '\\$&')}`).test(body)) {
          expect(body, `${file} redefines ${door} without the $1 signup gate`).toContain(
            'vip_signup_promo_qualified'
          );
        }
      }
    }
  });

  it('records one paid signup per account, written by the server only', () => {
    const table = between('CREATE TABLE public.vip_signup_promo_awards', ');');
    expect(table).toMatch(/user_id\s+uuid PRIMARY KEY/);
    expect(table).toMatch(/stripe_invoice_id\s+text NOT NULL UNIQUE/);
    expect(table).toMatch(/amount_paid_cents\s+integer NOT NULL CHECK \(amount_paid_cents > 0\)/);
    expect(sql).toContain('REVOKE ALL ON public.vip_signup_promo_awards FROM PUBLIC, anon, authenticated;');
    expect(sql).toContain('ALTER TABLE public.vip_signup_promo_awards ENABLE ROW LEVEL SECURITY;');
  });

  it('pays 500 Diamonds once per account and asks the existing laws for the 25 chips', () => {
    const award = between(
      'CREATE OR REPLACE FUNCTION public.fn_sp_vip_signup_promo_award(',
      'GRANT EXECUTE ON FUNCTION public.fn_sp_vip_signup_promo_award'
    );
    expect(award).toContain("IF NOT public.fn_caller_is_engine() THEN");
    expect(award).toContain(
      "public.fn_ca_mint('diamonds', 'player', p_user_id, 500,"
    );
    expect(award).toContain("'vip-signup:' || p_user_id::text, 'promotional'");
    expect(award).toContain('public.fn_sp_vip_signup_promo_claim_chips(p_user_id)');
    expect(award).not.toContain('fn_promo_disburse');
    const claim = between(
      'CREATE OR REPLACE FUNCTION public.fn_sp_vip_signup_promo_claim_chips(',
      'GRANT EXECUTE ON FUNCTION public.fn_sp_vip_signup_promo_claim_chips'
    );
    expect(claim).toContain('v_chips := public.fn_ca_signup_bonus(p_user_id);');
    expect(claim).toContain('public.fn_sp_grant_promo_signup_chips(p_user_id, NULL)');
  });

  it('pays 20 promo chips once per paid renewal invoice through the promo wallet', () => {
    const renewal = between(
      'CREATE OR REPLACE FUNCTION public.fn_sp_vip_renewal_promo_award(',
      'GRANT EXECUTE ON FUNCTION public.fn_sp_vip_renewal_promo_award'
    );
    expect(renewal).toContain('v_amount constant numeric := 20;');
    expect(renewal).toContain("md5('vip-renewal-chips:' || p_stripe_invoice_id)::uuid");
    expect(renewal).toContain('ON CONFLICT (stripe_invoice_id) DO NOTHING;');
    expect(renewal).toContain("IF v_row.status = 'awarded' THEN");
    expect(renewal).toMatch(/public\.fn_promo_disburse\(\s*'union', v_union, 'player', p_user_id, v_amount,/);
    expect(renewal).toContain('COALESCE(p_amount_paid_cents, 0) <= 0');
    expect(sql).toMatch(/stripe_invoice_id\s+text PRIMARY KEY/);
  });

  it('no browser can call a promo award', () => {
    for (const sig of [
      'public.fn_sp_vip_signup_promo_award(uuid, text, text, integer, timestamptz)',
      'public.fn_sp_vip_signup_promo_claim_chips(uuid)',
      'public.fn_sp_vip_renewal_promo_award(uuid, text, text, integer, timestamptz)',
    ]) {
      expect(sql).toContain(`REVOKE ALL ON FUNCTION ${sig} FROM PUBLIC, anon, authenticated;`);
      expect(sql).toContain(`GRANT EXECUTE ON FUNCTION ${sig} TO service_role;`);
    }
  });

  it('the KINGS second-login DM offers the free VIP month for a phone, chips only for $1 VIP', () => {
    const kings = between('DO $kings$', '$kings$;');
    expect(kings).toContain(
      "'Verify your phone number and you will receive 25 chips, one month VIP and 500 Diamonds. '"
    );
    expect(kings).toContain(
      "'Verify your phone number to get one month of VIP free. Join VIP for $1 and you also get 500 Diamonds and 25 chips. '"
    );
    // The offer's de-duplication reads the phrase "verify your phone number".
    expect(kings.toLowerCase()).toContain('verify your phone number to get');
  });
});
