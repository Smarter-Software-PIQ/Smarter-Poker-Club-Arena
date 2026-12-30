/**
 * LAW: free signup bonuses auto-deny multi-account & VoIP farm abuse with zero
 * human intervention and zero owner alerts (owner direction, 2026-12-29).
 *
 * Paid 1 USD VIP signups remain governed by PAID_SIGNUP_ALWAYS_PAYS_CHIPS_20261217.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const MIGRATION = resolve(
  __dirname,
  '../supabase/migrations/20261229173000_free_signup_bonus_zero_human_auto_deny.sql'
);

describe('free signup bonus zero-human auto-deny law', () => {
  const sql = readFileSync(MIGRATION, 'utf8');

  it('defines smarter_private.ca_bonus_auto_denials and the automated gate', () => {
    expect(sql).toContain('CREATE TABLE IF NOT EXISTS smarter_private.ca_bonus_auto_denials');
    expect(sql).toContain(
      'CREATE OR REPLACE FUNCTION smarter_private.fn_ca_free_signup_bonus_auto_deny(p_user_id uuid)'
    );
    expect(sql).toContain('FREE_SIGNUP_BONUS_ZERO_HUMAN_AUTO_DENY_20261229');
  });

  it('covers all 8 automated abuse vectors without firing any owner alert', () => {
    expect(sql).toContain("'same_phone_as_existing_account'");
    expect(sql).toContain("'voip_or_burner_phone'");
    expect(sql).toContain("'email_pattern_farm'");
    expect(sql).toContain("'duplicate_full_name_identity'");
    expect(sql).toContain("'self_referral_suspected'");
    expect(sql).toContain("'device_sighting_required'");
    expect(sql).toContain("'same_device_as_existing_account'");
    expect(sql).toContain("'same_ip_as_existing_account'");
    expect(sql).toContain("'subnet_24_bonus_farm'");
    expect(sql).not.toContain('INSERT INTO public.financial_alerts');
  });

  it('gates unpaid free signups in fn_ca_signup_bonus while keeping paid VIP untouched', () => {
    expect(sql).toContain('IF NOT smarter_private.vip_signup_promo_qualified(p_user_id)');
    expect(sql).toContain('smarter_private.fn_ca_free_signup_bonus_auto_deny(p_user_id)');
    expect(sql).toContain('PAID_SIGNUP_ALWAYS_PAYS_CHIPS_20261217');
  });

  it('blocks auto-denied abusers from secondary daily bonuses and wheel/chip prizes too', () => {
    expect(sql).toContain(
      'CREATE OR REPLACE FUNCTION public.fn_ca_daily_bonus_eligibility(p_user_id uuid)'
    );
    expect(sql).toContain("RETURN 'bonus_abuser_denied';");
    expect(sql).toContain(
      'CREATE OR REPLACE FUNCTION public.fn_wheel_daily_bonus_spin(p_club_id uuid, p_commit_id uuid, p_client_seed text, p_ticket_id uuid)'
    );
    expect(sql).toContain(
      'CREATE OR REPLACE FUNCTION public.fn_wheel_claim_chip_prize(p_club_id uuid, p_key text)'
    );
    expect(sql).toContain('CREATE TRIGGER zz_signup_bonus_on_device_sighting');
  });

  it('sends an automatic Smarter.Poker Official DM explaining the denial', () => {
    expect(sql).toContain("'2d1cd6c3-5700-4af9-a271-d4863fdab20d'::uuid");
    expect(sql).toContain('public.fn_send_message_once(');
    expect(sql).toContain("'bonus_abuse_auto_deny'");
  });

  it('probes every SECURITY DEFINER PL/pgSQL function before COMMIT', () => {
    expect(sql).toContain('-- @probe-for: smarter_private.fn_ca_free_signup_bonus_auto_deny');
    expect(sql).toContain('-- @probe-for: public.fn_ca_signup_bonus');
    expect(sql).toContain('-- @probe-for: public.fn_ca_daily_bonus_eligibility');
    expect(sql).toContain('-- @probe-for: public.fn_wheel_daily_bonus_spin');
    expect(sql).toContain('-- @probe-for: public.fn_wheel_claim_chip_prize');
  });
});
