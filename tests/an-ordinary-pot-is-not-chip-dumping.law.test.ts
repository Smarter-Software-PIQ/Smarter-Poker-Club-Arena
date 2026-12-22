/**
 * LAW: an ordinary pot is not chip dumping. A promo integrity case is the
 * play-through record of one hand, never a player being caught, so it never
 * ends a Bankroll Challenge or refuses a signup, VIP or offer payment.
 *
 * WHY THIS BROKE (2026-12-22, incident a2a10fe1): the chip-dumping check read
 * every unreleased ca_promo_integrity_cases row between two people as a
 * finding. Promo play-through files one for every winner of a hand in which a
 * seat loses more than half of its promo chips. 7 real players were
 * disqualified on pots of 1.21 to 7.91 chips: one was refused the 25 chips of
 * a paid VIP signup and three had their Bankroll Challenge ended.
 * 20261218143127 had removed the same thing for pairs with a horse only.
 *
 * Caught still means a finding: the pair detector's collusion_tracking row
 * between two people, an anti_cheat_flags row, or an owner disqualification.
 * Behaviour is proven on a real database in
 * tests/unit/anOrdinaryPotIsNotChipDumping.pg.test.ts.
 */
import { describe, it, expect } from 'vitest';
import { readdirSync, readFileSync } from 'fs';
import { resolve } from 'path';

const ROOT = resolve(__dirname, '..');
const DIR = resolve(ROOT, 'supabase/migrations');
const files = readdirSync(DIR)
  .filter((f) => f.endsWith('.sql'))
  .sort();
const FIX = '20261222161221_an_ordinary_pot_is_not_chip_dumping.sql';
const CHECK = 'smarter_private.bankroll_challenge_has_chip_dumping';

/** The newest definition of a function, comments removed, and the file holding it. */
function latest(name: string): { file: string; body: string } {
  const head = `CREATE OR REPLACE FUNCTION ${name}(`;
  for (const file of [...files].reverse()) {
    const text = readFileSync(resolve(DIR, file), 'utf8');
    const at = text.lastIndexOf(head);
    if (at < 0) continue;
    const tag = /AS (\$\w*\$)/.exec(text.slice(at))![1];
    const open = text.indexOf(tag, at);
    const body = text.slice(at, text.indexOf(tag, open + tag.length)).replace(/--[^\n]*/g, '');
    return { file, body };
  }
  throw new Error(`no migration defines ${name}`);
}

describe('an ordinary pot is not chip dumping', () => {
  it('the chip-dumping check never reads the promo integrity tables', () => {
    const { body } = latest(CHECK);
    expect(body).not.toContain('ca_promo_integrity_cases');
    expect(body).not.toContain('ca_promo_integrity_releases');
    expect(body).not.toContain('ca_promo_integrity_custody');
  });

  it('a finding still disqualifies: pair detector, anti-cheat flag, owner ruling', () => {
    const { body } = latest(CHECK);
    expect(body).toContain("ct.pattern_type = 'CHIP_DUMP'");
    expect(body).toContain('(ct.player_a = p_user OR ct.player_b = p_user)');
    expect(body).toContain("IN ('chip_dump', 'chip_dumping')");
    expect(body).toContain("e.ended_reason = 'chip_dumping'");
  });

  it('no later migration redefines the check without this law being moved with it', () => {
    // The newest definition is this fix or something after it. Anything after it
    // is read by the two tests above, so a file that adds the case tables back
    // turns them red.
    expect(latest(CHECK).file >= FIX).toBe(true);
  });

  it('the hand recorder still files its case: only the punishment changed', () => {
    const { body } = latest('public.fn_ca_promo_integrity_accept_hand');
    expect(body).toContain('INSERT INTO public.ca_promo_integrity_cases');
  });

  it('the posted rules name the findings and not the play-through record', () => {
    const doc = readFileSync(resolve(ROOT, 'docs/BANKROLL-CHALLENGE-RULES.md'), 'utf8');
    const row = doc.split('\n').find((l) => l.includes('Chip dumping detected or ruled'))!;
    expect(row).toContain('collusion_tracking');
    expect(row).toContain('anti_cheat_flags');
    expect(row).toContain('fn_bankroll_challenge_disqualify_chip_dumping');
    expect(row).not.toContain('ca_promo_integrity_cases');
  });
});
