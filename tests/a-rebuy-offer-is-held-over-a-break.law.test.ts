import { describe, expect, it } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';

/**
 * A REBUY OFFER IS HELD OVER AN ENGINE BREAK (2026-12-27).
 *
 * The thaw moved the deadline on tournament_players; the doors read the one on
 * tournament_knockout_candidates. Two copies of one clock, and only one was
 * credited. So a later migration may not write any of these bodies back without
 * the rule, whichever way it writes them.
 */
const DIR = resolve(__dirname, '../supabase/migrations');
const VERSION = '20261227061845';
const files = readdirSync(DIR)
  .filter((f) => f.endsWith('.sql'))
  .sort();
const migration = readFileSync(resolve(DIR, files.find((f) => f.startsWith(VERSION))!), 'utf8');

/** Every whole definition of `name` in a file newer than this migration. */
function laterBodies(name: string): Array<{ file: string; body: string }> {
  const out: Array<{ file: string; body: string }> = [];
  for (const file of files.filter((f) => f.slice(0, 14) > VERSION)) {
    const text = readFileSync(resolve(DIR, file), 'utf8');
    const re = new RegExp(
      `CREATE\\s+(?:OR\\s+REPLACE\\s+)?FUNCTION\\s+(?:public\\.)?${name}\\s*\\([\\s\\S]*?AS\\s+(\\$[a-z_]*\\$)([\\s\\S]*?)\\1`,
      'gi'
    );
    for (const m of text.matchAll(re)) out.push({ file, body: m[2] });
  }
  return out;
}

describe('a rebuy offer is held over an engine break', () => {
  it('both knockout doors, the decision read and the decline ask whether the offer is held', () => {
    for (const name of [
      'fn_eliminate_tournament_player_atomic',
      'fn_claim_tournament_bounty_elimination',
      'fn_open_tournament_rebuy_decisions',
      'fn_decline_tournament_rebuy',
    ]) {
      const at = migration.indexOf(`('public.${name}(`);
      expect(at, name).toBeGreaterThan(0);
      const entry = migration.slice(at, migration.indexOf("\n    ('public.", at + 1));
      expect(entry, name).toContain('public.fn_ca_rebuy_offer_held_until(');
      for (const { file, body } of laterBodies(name))
        expect(body, `${file} drops the held offer from ${name}`).toContain(
          'fn_ca_rebuy_offer_held_until('
        );
    }
  });

  it('neither purchase door refuses an unrecorded bust by its clock', () => {
    for (const name of ['process_tournament_rebuy', 'fn_ca_settle_bounty_rebuy_generation_v1'])
      for (const { file, body } of laterBodies(name))
        expect(body, `${file} puts the clock back in ${name}`).not.toMatch(
          /v_candidate\.rebuy_prompt_until\s*<=?\s*(clock_timestamp|now)\(\)/
        );
  });

  it('returns held offers in the transaction that clears the break, on both rows', () => {
    expect(migration).toMatch(
      /CREATE TRIGGER zz_return_held_rebuy_offers\s+AFTER DELETE ON public\.engine_maintenance_break/
    );
    for (const { file, body } of laterBodies('fn_ca_return_held_rebuy_offers')) {
      expect(body, file).toContain('UPDATE public.tournament_knockout_candidates');
      expect(body, file).toContain('UPDATE public.tournament_players');
    }
    for (const file of files.filter((f) => f.slice(0, 14) > VERSION))
      expect(readFileSync(resolve(DIR, file), 'utf8'), file).not.toMatch(
        /DROP TRIGGER[^;]*zz_return_held_rebuy_offers/i
      );
  });

  it('the rebuy prompt on the table never answers no for a player during a break', () => {
    const page = readFileSync(resolve(__dirname, '../src/pages/TablePage.tsx'), 'utf8');
    const at = page.indexOf('hold.deadline = setTimeout(async function unanswered()');
    expect(at).toBeGreaterThan(0);
    const backstop = page.slice(at, page.indexOf('BUST_HOLD_MODAL_MS', at));
    const wait = backstop.indexOf('setTimeout(unanswered, resumesInMs + 30_000)');
    expect(wait).toBeGreaterThan(backstop.indexOf('if (pause.active) {'));
    expect(wait).toBeLessThan(backstop.indexOf('notifyServerRejectRebuy(tableId)'));
  });
});
