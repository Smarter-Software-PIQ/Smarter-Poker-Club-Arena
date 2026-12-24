/**
 * LAW - a finished Diamond Spins game paid under what it was owed is seen within
 * the hour, whatever contract dealt it. docs/laws.d has the case behind it. The
 * arithmetic is proved on real functions by tests/sql/diamond-spins-short-payments.sql;
 * this holds the pieces that make the proof reach production.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = join(__dirname, '..');
const MIGRATIONS = join(ROOT, 'supabase', 'migrations');
const FILE = '20261224112851_a_finished_spins_game_is_never_paid_short_unseen.sql';
const sql = readFileSync(join(MIGRATIONS, FILE), 'utf8');
const code = sql.replace(/--[^\n]*/g, '');

describe('a finished Diamond Spins game is never paid short unseen', () => {
  it('holds a game to its own guarantee and to the 24 hour rule, whichever is more', () => {
    expect(code).toMatch(
      /greatest\(\(public\.fn_wheel_bonus_guarantee\(a\)->>'wheel_minimum_payout_chips'\)::numeric,\s*CASE WHEN u\.ref_id IS NOT NULL THEN floor\(a\.base_diamonds::numeric\*150\/w\.diamonds_per_chip\)\/100 END\)/
    );
    // No contract is left out: nothing narrows the list by version or by date.
    const list = code.slice(code.indexOf('WITH played AS'), code.indexOf('COMMENT ON FUNCTION'));
    expect(list).not.toMatch(/created_at|interval|now\(\)|contract_version'\)::integer/);
  });

  it('counts a top-up only under the game it was paid for, and to its player', () => {
    expect(code).toContain("'unplayed-topup:'||k||x");
    expect(code).toContain("l.to_entity_id=p.user_id AND l.to_type='player_wallet'");
  });

  it('is read by the hourly report that already files incidents, and by no browser', () => {
    expect(code).toContain("'public.fn_ca_diamond_health()'");
    expect(code).toMatch(
      /'diamond spins prizes'::text,\s*CASE WHEN v_n = 0 THEN 'ok' ELSE 'critical' END/
    );
    expect(code).not.toMatch(/cron\.schedule/);
    expect(code).toContain(
      'REVOKE ALL ON FUNCTION public.fn_diamond_spins_short_payments() FROM PUBLIC, anon, authenticated;'
    );
  });

  it('no later migration drops the list, opens it to a browser or stops the report reading it', () => {
    for (const f of readdirSync(MIGRATIONS).filter((n) => n.endsWith('.sql') && n > FILE)) {
      const later = readFileSync(join(MIGRATIONS, f), 'utf8').replace(/--[^\n]*/g, '');
      expect(later, f).not.toMatch(/DROP FUNCTION[^;]*fn_diamond_spins_short_payments/i);
      expect(later, f).not.toMatch(
        /GRANT[^;]*fn_diamond_spins_short_payments[^;]*TO[^;]*(?:anon|authenticated|PUBLIC)/i
      );
      if (/CREATE\s+(?:OR\s+REPLACE\s+)?FUNCTION\s+public\.fn_ca_diamond_health\s*\(/i.test(later))
        expect(later, f).toContain('fn_diamond_spins_short_payments');
    }
  });
});
