/**
 * LAW (Dan, 2027-01-01): "the rule one phone one device, if its its own phone, and phone
 * number... it should never be flagged."
 *
 * Why it broke: a take-back written on 2026-12-29 matched any shared device, and eleven other
 * functions each carried their own copy of that test. This law reads the NEWEST definition of
 * every one of them, so rewriting one without the rule fails here, and a new function that
 * matches players by device must use the shared helpers or be named below with its reason.
 */
import { describe, expect, it } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const DIR = resolve(__dirname, '../supabase/migrations');
const FROM = '20270101074500';
const HELPERS = /fn_ca_evidence_devices|fn_ca_has_own_phone_and_number/;

const RULED = [
  'smarter_private.fn_ca_reclaim_post_award_multi_account',
  'smarter_private.fn_ca_free_signup_bonus_auto_deny',
  'public.fn_ca_signup_bonus_existing_player',
  'public.fn_ca_signup_promo_claim_identity',
  'public.fn_bankroll_challenge_entry',
  'public.fn_settle_signup_referral',
  'smarter_private.midway_referral_verdict',
  'smarter_private.promo_campaign_rules',
  'public.fn_vip_trial_identity_keys',
  'public.fn_vip_trial_window',
  'smarter_private.fn_ca_check_free_bonus_chip_dump',
];

/** Functions that match by device and refuse nobody a promo. */
const NOT_A_PROMO_DOOR: Record<string, string> = {
  'public.detect_multi_account_v2': 'table collusion review for staff',
  'public.detect_multi_account_v3': 'table collusion review for staff',
  'public.fn_ca_integrity_shared_identity_pairs': 'table collusion review for staff',
  'public.fn_ca_freeroll_shared_infra_flags': 'an operator readout that refuses nobody',
  'public.fn_ca_signup_bonus_same_network': 'an operator readout that refuses nobody',
  'smarter_private.reward_device_groups': 'an operator readout that refuses nobody',
  'smarter_private.referral_quality': 'an operator readout that refuses nobody',
  'smarter_private.fn_ca_find_linked_accounts_2hop': 'a lookup; its callers apply the rule first',
  'smarter_private.fn_reconcile_verified_signup_bonuses':
    'seeds missing device sightings and delegates promo eligibility to fn_ca_signup_bonus',
};

interface Body {
  file: string;
  text: string;
}
const newest = new Map<string, Body>();
for (const file of readdirSync(DIR)
  .filter((f) => f.endsWith('.sql') && f >= FROM)
  .sort()) {
  const sql = readFileSync(resolve(DIR, file), 'utf8');
  const head = /CREATE\s+(?:OR\s+REPLACE\s+)?FUNCTION\s+((?:[a-z_]+\.)?[a-z0-9_]+)\s*\(/gi;
  for (let m = head.exec(sql); m; m = head.exec(sql)) {
    const quote = /AS\s+(\$[A-Za-z_0-9]*\$)/i.exec(sql.slice(m.index));
    if (!quote) continue;
    const start = m.index + quote.index + quote[0].length;
    const end = sql.indexOf(quote[1], start);
    const name = m[1].includes('.') ? m[1] : `public.${m[1]}`;
    newest.set(name.toLowerCase(), { file, text: sql.slice(start, end) });
  }
}

describe('the own-phone rule survives every rewrite', () => {
  it.each(RULED)('%s still applies it in its newest definition', (name) => {
    const body = newest.get(name);
    expect(body, `${name} is defined from ${FROM} on`).toBeDefined();
    expect(body!.text, `${name} in ${body!.file}`).toMatch(HELPERS);
  });

  it('a function that matches players by device uses the shared helpers or says why not', () => {
    const own = /^smarter_private\.(fn_ca_evidence_devices|fn_ca_has_own_phone_and_number)$/;
    const loose = [...newest]
      .filter(([name]) => !own.test(name) && !(name in NOT_A_PROMO_DOOR))
      .filter(([, b]) => (b.text.match(/anti_cheat_device_sightings/g) ?? []).length >= 2)
      .filter(([, b]) => !HELPERS.test(b.text))
      .map(([name, b]) => `${name} (${b.file})`);
    expect(loose).toEqual([]);
  });

  it('an automatic reclaim names the signup bonus and nothing wider', () => {
    const wide = [...newest]
      .filter(
        ([, b]) => /fn_ca_promo_return_principal\s*\(/.test(b.text) && /'auto-reclaim/.test(b.text)
      )
      .filter(
        ([, b]) => !/fn_ca_is_signup_bonus_grant|'promo_disburse:' \|\| a\.op_id/.test(b.text)
      )
      .map(([name]) => name);
    expect(wide).toEqual([]);
  });

  it('the database keeps its own refusal, and nothing drops it', () => {
    const files = readdirSync(DIR)
      .filter((f) => f.endsWith('.sql') && f > '20270101081500_z')
      .sort();
    for (const f of files) {
      expect(readFileSync(resolve(DIR, f), 'utf8'), f).not.toMatch(
        /DROP TRIGGER[^;]*aa_auto_reclaim_takes_only_the_signup_bonus/i
      );
    }
  });
});
