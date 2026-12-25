/**
 * LAW: a paid 1 USD VIP signup always pays its 25 chips, from the Midway Union
 * promo fund, as promo chips (Dan, 2026-12-17).
 *
 * WHY THIS BROKE: 20261215160000 opened the 25 chips to every player who pays
 * the 1 USD VIP signup but kept the free-promo anti-alt refusals
 * (fn_ca_signup_bonus_existing_player, fn_ca_signup_promo_claim_identity).
 * They ran after the player had paid, so Capalot paid and was refused his chips
 * because an older account had used his household's device. Separately,
 * 20261203051228 exempted the signup op id from the play-through trigger, so
 * every signup payout landed as ordinary chips instead of promo chips.
 */
import { describe, it, expect } from 'vitest';
import { readdirSync, readFileSync } from 'fs';
import { resolve } from 'path';

const DIR = resolve(__dirname, '../supabase/migrations');
const files = readdirSync(DIR).filter((f) => f.endsWith('.sql')).sort();

function latestBody(signature: string): { file: string; body: string } {
  const head = `CREATE OR REPLACE FUNCTION ${signature}`;
  for (const file of [...files].reverse()) {
    const text = readFileSync(resolve(DIR, file), 'utf8');
    const at = text.lastIndexOf(head);
    if (at < 0) continue;
    const end = text.indexOf('$function$;', text.indexOf('$function$', at) + 10);
    return { file, body: text.slice(at, end) };
  }
  throw new Error(`no migration defines ${signature}`);
}

const code = (sql: string) => sql.replace(/--[^\n]*/g, '');

describe('a paid VIP signup always pays its 25 promo chips', () => {
  it('the paid path never refuses for an older account or a shared phone or device', () => {
    const { body } = latestBody('public.fn_ca_signup_bonus(p_user_id uuid)');
    const sql = code(body);
    expect(body).toContain('PAID_SIGNUP_ALWAYS_PAYS_CHIPS_20261217');
    expect(sql).not.toContain('fn_ca_signup_bonus_existing_player');
    expect(sql).not.toContain('fn_ca_signup_promo_claim_identity');
    // It still pays only a paid signup.
    expect(sql).toContain('smarter_private.vip_signup_promo_qualified(p_user_id)');
  });

  it('the chips come from the Midway Union promo fund', () => {
    const sql = code(latestBody('public.fn_ca_signup_bonus(p_user_id uuid)').body);
    expect(sql).toContain("v_union     constant uuid := 'fade0000-0000-0000-0000-000000000001'");
    expect(sql).toMatch(/fn_promo_disburse\(\s*'union', v_union, 'player', p_user_id, v_amount/);
    expect(sql).toContain('v_amount    constant numeric := 25');
  });

  it('the signup chips are promo chips: only the bankroll-challenge bonus skips play-through', () => {
    const sql = code(latestBody('public.fn_ca_promo_play_through_on_ledger()').body);
    expect(sql).not.toContain('kingfish-signup-bonus');
    expect(sql).toContain("md5('bankroll-challenge-bonus:'");
    expect(sql).toContain('fn_ca_promo_play_through_record_grant');
  });

  it('a paid signup that gets no chips raises a critical financial alert', () => {
    const sql = code(latestBody('smarter_private.vip_signup_promo_note_chips(p_user_id uuid, p_result jsonb)').body);
    expect(sql).toContain("'vip_signup_promo_chips'");
    expect(sql).toContain("'critical'");
    expect(sql).toContain('INSERT INTO public.financial_alerts');
  });
});
