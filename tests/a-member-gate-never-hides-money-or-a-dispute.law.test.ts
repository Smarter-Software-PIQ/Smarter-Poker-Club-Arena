import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { NOTES_LIMIT_MESSAGE } from '../src/services/PlayerNotesService';

/**
 * The member gates of 2026-12-23 and any later migration that redefines them: the server
 * decides through fn_vip_entitlement, only an explicit "false" closes anything, and what a
 * player needs to check their money or dispute a hand is never what closes.
 */
const DIR = join(__dirname, '..', 'supabase', 'migrations');
const files = readdirSync(DIR)
  .filter((f) => f >= '20261223151946' && f.endsWith('.sql'))
  .sort();
const newest = new Map<string, string>();
for (const file of files) {
  const sql = readFileSync(join(DIR, file), 'utf8');
  for (const m of sql.matchAll(
    /CREATE (?:OR REPLACE )?FUNCTION public\.(\w+)\([\s\S]*?AS (\$\w*\$)[\s\S]*?\2/g
  ))
    newest.set(m[1], m[0]);
}
const body = (name: string) => {
  const text = newest.get(name);
  if (!text) throw new Error(`${name} is not defined since the gates were built`);
  return text;
};

describe('a member gate never hides money or a dispute', () => {
  it('every gate asks fn_vip_entitlement and closes only on an explicit false', () => {
    const gates = {
      fn_player_notes_enforce_allowance: /IF v_included IS DISTINCT FROM 'false' THEN\s+RETURN NEW/,
      fn_my_full_hand_history: /RETURN v_included IS DISTINCT FROM 'false'/,
      fn_player_advanced_stats_locked: /RETURN v_included IS NOT DISTINCT FROM 'false'/,
    };
    for (const [name, rule] of Object.entries(gates)) {
      expect(body(name)).toContain('public.fn_vip_entitlement(');
      expect(body(name)).toMatch(rule);
      expect(body(name)).not.toMatch(/profiles|vip_tier/);
    }
  });

  it('a withheld log is always replaced by every seat’s money, and a flag opens it', () => {
    const text = body('fn_ca_hand_receipt');
    expect(text).toContain("'invested', f.invested, 'returned', f.returned, 'net', f.net");
    expect(text).toMatch(
      /ca_hand_flags g\s+WHERE g\.hand_id = p_hand_id AND g\.flagged_by = v_viewer/
    );
    expect(text).toMatch(/\(v_settled \? \(e ->> 'userId'\)\) IS NOT TRUE/);
  });

  it('the stats gate withholds no money section', () => {
    const text = body('fn_player_stats_for_caller');
    for (const free of [
      'stakes',
      'variants',
      'sessions',
      'tournaments',
      'profit',
      'winnings',
      'vpip',
    ])
      expect(text).not.toContain(free);
  });

  it('the notes gate can refuse only a new row', () => {
    const sql = files.map((f) => readFileSync(join(DIR, f), 'utf8')).join('\n');
    const triggers = sql.match(/CREATE TRIGGER[^;]*fn_player_notes_enforce_allowance\(\)/g);
    expect(triggers).toHaveLength(1);
    expect(triggers![0]).toContain('BEFORE INSERT ON public.player_notes');
  });

  it('the screens name the number of notes the database enforces', () => {
    const free = /SELECT (\d+)/.exec(body('fn_player_notes_free_allowance'))![1];
    expect(NOTES_LIMIT_MESSAGE).toContain(`${free} Free Notes`);
    expect(
      readFileSync(join(__dirname, '../src/services/notes/playerNotesTransfer.ts'), 'utf8')
    ).toContain(`${free} Notes Are Free`);
  });
});
