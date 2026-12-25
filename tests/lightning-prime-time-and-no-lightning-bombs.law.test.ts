/**
 * LAW - LIGHTNING PRIME TIME, AND A LIGHTNING GAME HAS NO BOMB POTS
 * (Dan 2026-12-17, Chicago).
 *
 * 20:49 "LIGHTNING GAMES FOR HOLDEM AND PLO NEED TO BE RUNNING WITH 15+ PLAYERS
 * FROM 5PM CST UNTIL 11PM CST EVERY SINGLE DAY ... WITH MULTIPLE TABLES RUNNING
 * FOR BOTH GAMES. MAKE SURE THAT IS A STANDARD AND FULLY IMPLEMENTED."
 * 20:56 "ALSO LIGHTNING GAMES DO NOT HAVE BOMB POTS, SO REMOVE THIS FROM THE
 * TABLE AND FROM THE GAME FUNCTIONALITY".
 *
 * 20261218031113 makes the window data (public.cash_lightning_prime_time),
 * gives a ruled game demand, a pool of at least 18 and a place above the
 * Horse-only cap inside it, and turns bombs off for every lightning_enabled
 * game at the trigger that stamps the template. This law refuses a later
 * definition that drops any of that, a window that is not 17:00-23:00
 * Chicago, a floor under 15, and a bomb stamp that ignores Lightning.
 * docs/changelog/2026-12-18-lightning-prime-time-and-no-lightning-bombs.md
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { migrationCorpus } from './helpers/migrationCorpus';

const ROOT = join(__dirname, '..');
const NAME = '20261218031113_lightning_prime_time_and_no_lightning_bombs.sql';
const MIGRATION = readFileSync(join(ROOT, 'supabase/migrations', NAME), 'utf8');
/**
 * The migrations that carry the ruling's reads. 20261218142726 rewrote
 * fn_ca_lightning_pool_needs_ring (a bound before conversion) and keeps both
 * reads in it; tests/lightning-prime-time-reaches-its-crowd.law.test.ts holds
 * that file to them.
 */
const CARRIERS = new Set([
  NAME,
  '20261218142726_lightning_prime_time_reaches_its_crowd.sql',
  '20261222204500_lightning_wave4_audit_hardening.sql',
  '20261219193500_lightning_daily_half_one_ten_am_to_one_am.sql',
  '20261221174128_lightning_config_peak_afk_and_ring_expansion.sql',
  '20261221174229_lightning_prime_time_dst_alerts_and_scoreboard.sql',
  '20261222003641_lightning_wave2_peak24_wait_pool_taper_health_and_rake_backf.sql',
  '20261222003742_lightning_wave2_state_alert_dedupe_and_lobby_telemetry.sql',
  // 2026-12-25: the same bodies as plpgsql, so they are planned once a session.
  '20261225162410_a_lightning_clock_asked_by_every_cash_check_is_planned_once.sql',
]);

/** Newest migration that writes `marker` into `fn` (by CREATE or by patching its text). */
function newestTouching(fn: string): { name: string; sql: string } {
  const all = migrationCorpus().filter((m) => m.sql.includes(fn));
  return all[all.length - 1];
}

describe('Lightning prime time is a standard', () => {
  it('the window is 17:00-23:00 America/Chicago with a 15-player floor and an 18-player pool', () => {
    expect(MIGRATION).toContain("tz             text NOT NULL DEFAULT 'America/Chicago'");
    expect(MIGRATION).toContain("starts_local   time NOT NULL DEFAULT '17:00'");
    expect(MIGRATION).toContain("ends_local     time NOT NULL DEFAULT '23:00'");
    expect(MIGRATION).toContain('min_players    integer NOT NULL DEFAULT 15');
    expect(MIGRATION).toContain('target_players integer NOT NULL DEFAULT 18');
    expect(MIGRATION).toMatch(/563279fc-c09a-48a6-b487-c4f34f289095'::uuid, 'NLH 1\/2 Lightning/);
    expect(MIGRATION).toMatch(
      /705270cd-03c2-40d9-8749-038f741a295c'::uuid, 'PLO4 \.25\/\.50 Lightning/
    );
  });

  it('never puts a foreign key on cash_games and never locks a live table', () => {
    const code = MIGRATION.replace(/--[^\n]*/g, '');
    expect(code).not.toMatch(/REFERENCES\s+public\./i);
    expect(code).not.toMatch(
      /\b(ALTER TABLE public\.(cash_games|tables|table_seats)|LOCK TABLE|CREATE TRIGGER)\b/i
    );
    expect(MIGRATION.match(/^BEGIN;$/gm)?.length).toBe(1);
    expect(MIGRATION.match(/^COMMIT;$/gm)?.length).toBe(1);
  });

  it('a ruled game inside its window has demand, needs its rings and is never full below 18', () => {
    expect(MIGRATION).toContain("'demand', s.prime OR s.present OR");
    expect(MIGRATION).toContain("'people_present', s.present");
    expect(MIGRATION).toContain(
      'r.players >= greatest(r.target, public.fn_lightning_prime_time_target(p_game_id))'
    );
    expect(MIGRATION).toMatch(
      /cg\.cluster_mode IN \('must_move', 'pending_on'\)\s+AND public\.fn_lightning_prime_time_active\(cg\.id\)/
    );
    expect(MIGRATION).toContain(
      'WHERE c.humans = 0 AND NOT public.fn_lightning_prime_time_table(c.table_id)),'
    );
  });

  it('leaves the paced Horse door and the pool target function as they were', () => {
    const code = MIGRATION.replace(/--[^\n]*/g, '');
    expect(code).not.toMatch(/FUNCTION public\.fn_lightning_horse_admit_paced/);
    expect(code).not.toMatch(/FUNCTION public\.fn_ca_horse_lightning_pool_room/);
    expect(code).not.toMatch(/FUNCTION public\.fn_ca_horse_roster_seat_guard/);
  });

  it('pages when the floor is missed, every five minutes', () => {
    expect(MIGRATION).toContain("cron.schedule('lightning-prime-time-check-5m', '1-56/5 * * * *'");
    expect(MIGRATION).toContain('v_players >= r.min_players AND v_tables >= 2');
    expect(MIGRATION).toContain("public.fn_lightning_alert_raise('prime_time_floor'");
  });

  it('the newest definitions still carry the ruling', () => {
    for (const fn of [
      'fn_lightning_prime_time_active(p_game_id, p_now)',
      'fn_lightning_prime_time_target(p_game_id)',
      'fn_lightning_prime_time_active(cg.id)',
      'fn_lightning_prime_time_table(c.table_id)',
    ]) {
      expect(CARRIERS.has(newestTouching(fn)?.name), fn).toBe(true);
    }
  });
});

describe('a Lightning game has no bomb pots', () => {
  it('the template stamp turns bombs off for every lightning_enabled game', () => {
    expect(MIGRATION).toContain('A LIGHTNING GAME HAS NO BOMB POTS');
    expect(MIGRATION).toMatch(
      /IF coalesce\(NEW\.lightning_enabled, false\)\s+AND jsonb_typeof\(NEW\.ruleset_snapshot -> 'bombs'\) = 'object' THEN\s+NEW\.ruleset_snapshot := jsonb_set\(NEW\.ruleset_snapshot, '\{bombs,enabled\}', 'false'::jsonb\);/
    );
  });

  it('every existing Lightning game and its open tables are re-projected through the tick door', () => {
    expect(MIGRATION).toContain('PERFORM public.fn_cash_apply_ruleset(r.id);');
    expect(MIGRATION).toMatch(
      /@live-proof:.*NOT EXISTS \(SELECT 1 FROM public\.cash_games g WHERE coalesce\(g\.lightning_enabled, false\) AND g\.ruleset_snapshot #>> '\{bombs,enabled\}' = 'true'\)/
    );
  });
});
