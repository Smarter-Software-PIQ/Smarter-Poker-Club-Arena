/**
 * LAW: a horse is no accomplice. Beating or losing to a horse never counts as
 * chip dumping, so it never costs a player a paid VIP reward (Dan, 2026-12-17:
 * "make sure all other accounts get the chips automatically in the future").
 *
 * WHY THIS BROKE: the chip-dumping check read every CHIP_DUMP row and promo
 * integrity case, and ordinary play against horses files both. On 2026-12-18 it
 * disqualified 63 of 272 real players. A refused renewal also raised no alert.
 * Behavior is proven in scripts/ci/test-recorded-referral-placement.py.
 */
import { describe, it, expect } from 'vitest';
import { readdirSync, readFileSync } from 'fs';
import { resolve } from 'path';

const DIR = resolve(__dirname, '../supabase/migrations');
const files = readdirSync(DIR)
  .filter((f) => f.endsWith('.sql'))
  .sort();

function latestBody(name: string): string {
  const head = `CREATE OR REPLACE FUNCTION ${name}(`;
  for (const file of [...files].reverse()) {
    const text = readFileSync(resolve(DIR, file), 'utf8');
    const at = text.lastIndexOf(head);
    if (at < 0) continue;
    const tag = /AS (\$\w*\$)/.exec(text.slice(at))![1];
    const open = text.indexOf(tag, at);
    return text.slice(at, text.indexOf(tag, open + tag.length)).replace(/--[^\n]*/g, '');
  }
  throw new Error(`no migration defines ${name}`);
}

describe('beating a horse never costs a paid VIP reward', () => {
  it('pair evidence skips a pair whose other player is a horse', () => {
    // Since 20261222161221 the check reads one kind of pair evidence: the promo
    // integrity case is no evidence against anybody, horse or person
    // (tests/an-ordinary-pot-is-not-chip-dumping.law.test.ts).
    const sql = latestBody('smarter_private.bankroll_challenge_has_chip_dumping');
    expect(sql.match(/AND o\.is_horse/g)).toHaveLength(1);
    expect(sql).toContain('CASE WHEN ct.player_a = p_user THEN ct.player_b ELSE ct.player_a END');
    expect(sql).not.toContain('ca_promo_integrity_cases');
  });

  it('a paid renewal that gets no chips raises a critical alert, and a paid one closes it', () => {
    const sql = latestBody('public.fn_sp_vip_renewal_promo_award');
    expect(sql).toContain("'critical', 'vip_renewal_promo_chips'");
    expect(sql).toContain('SET resolved = true');
  });

  it('the signup alert closes itself when the chips land', () => {
    const sql = latestBody('smarter_private.vip_signup_promo_note_chips');
    expect(sql).toContain("'critical', 'vip_signup_promo_chips'");
    expect(sql).toContain('SET resolved = true');
  });
});
