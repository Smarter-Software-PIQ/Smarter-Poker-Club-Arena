/**
 * THE NIGHTLY 35K SATELLITES STAY ON (owner order 2026-12-17 17:12 Chicago).
 *
 * "there should be satellites to this running throughout the night and day to
 * qualify horses and players into this event every day".
 *
 * WHY IT BROKE TWICE. The Midway calendar is hard coded in
 * public.fn_ca_midway_weekly_catalog() and the board trigger copies it onto
 * public.tournament_schedules. 20261208074455 retired every Midway satellite on
 * an audit of human entries, and 20261210163403 brought back only the Sunday
 * 200 feeders. Both were catalog redefinitions; neither had a reason to look
 * at the Nightly feeders, and nothing anywhere said the Nightly had lost its
 * qualifiers. The Nightly 35K ran from 2026-12-11 to 2026-12-17 with none.
 *
 * WHAT HOLDS IT NOW, three layers:
 *   1. Database: zz_nightly_35k_satellites_stay_on refuses any change that
 *      leaves either feeder off, off a day, or under its floor of starts a
 *      day, unless the transaction names the owner order (native proof:
 *      tests/unit/nightly35kSatellitesRunAroundTheClock.pg.test.ts). The
 *      floor was six starts each; the owner's 2026-12-31 order, after an
 *      audit of which starts real players enter, made it two each and six
 *      between them (20261231194149, native proof:
 *      tests/unit/midwayScheduleFollowsRealPlayers.pg.test.ts).
 *   2. This file: every later migration that redefines the catalog names both
 *      feeders (it looked at them) or names the owner-order setting (it means
 *      to change them). A bulk retirement like 20261208074455 cannot pass by
 *      without either.
 *   3. Horse supply: rule A (a satellite waits for a person) never applies to
 *      a satellite into the Nightly 35K, so the feeders qualify horses even
 *      if that switch is turned on.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = join(__dirname, '..');
const MIG_DIR = join(ROOT, 'supabase', 'migrations');
const ORDER = '20261217232007_nightly_35k_satellites_run_around_the_clock.sql';
const FEEDER_1 = 'f54d66e4-4129-4bf1-8f0e-b267e4e08dfa';
const FEEDER_2 = 'f44bc95c-6f9c-4e88-9aff-b767bab5c5a4';
const read = (f: string) => readFileSync(join(MIG_DIR, f), 'utf8');

/** A migration that installs a new body for the Midway catalog. */
function redefinesCatalog(sql: string): boolean {
  const code = sql.replace(/--[^\n]*/g, '');
  return /CREATE\s+(?:OR\s+REPLACE\s+)?FUNCTION\s+public\.fn_ca_midway_weekly_catalog\s*\(/i.test(
    code
  );
}

describe('the Nightly 35K satellites stay on', () => {
  it('the order migration turns both feeders on, every day, six starts each, and installs the guard', () => {
    const sql = read(ORDER);
    expect(redefinesCatalog(sql)).toBe(true);
    for (const id of [FEEDER_1, FEEDER_2]) expect(sql).toContain(id);
    expect(sql).toContain(`'{days_of_week}', '[0,1,2,3,4,5,6]'::jsonb`);
    expect(sql).toContain(`'{active}', 'true'::jsonb`);
    expect(sql).toContain(`'["03:45","07:45","11:45","14:45","19:45","23:45"]'`);
    expect(sql).toContain(`'["01:45","05:45","09:45","13:15","16:15","21:45"]'`);
    expect(sql).toMatch(
      /CREATE TRIGGER zz_nightly_35k_satellites_stay_on\s+BEFORE UPDATE ON public\.tournament_schedules/
    );
    expect(sql).toContain("current_setting('ca.nightly_35k_satellites_owner_order', true)");
    expect(sql).toContain('NIGHTLY_35K_SATELLITES_STAY_ON');
  });

  it('every later catalog change looks at the feeders or names the owner order that changes them', () => {
    const later = readdirSync(MIG_DIR)
      .filter((f) => f.endsWith('.sql') && f > ORDER)
      .filter((f) => redefinesCatalog(read(f)));
    const blind = later.filter((f) => {
      const sql = read(f);
      const looked = sql.includes(FEEDER_1) && sql.includes(FEEDER_2);
      const ordered = sql.includes('ca.nightly_35k_satellites_owner_order');
      return !looked && !ordered;
    });
    expect(
      blind,
      'This migration redefines the Midway catalog without checking the Nightly 35K satellite feeders. ' +
        'Assert both stay active (f54d66e4, f44bc95c) in its verify block, or, if an owner order turns them off, ' +
        "SET LOCAL ca.nightly_35k_satellites_owner_order = '<the order>' (the database refuses it otherwise)."
    ).toEqual([]);
  });

  it('the scanner sees the two catalog changes that stopped them', () => {
    // If these ever stop matching, the rule above would wave through the next one.
    for (const f of [
      '20261208074455_midway_calendar_reduction_and_retired_spawn_guard.sql',
      '20261210163403_the_sunday_200_satellites_run_again.sql',
    ]) {
      expect(redefinesCatalog(read(f)), f).toBe(true);
    }
  });

  it('the night: a carved-out overnight start, never one in the close, and the board refuses a start the engine never posts', () => {
    const night = read('20261218012505_nightly_35k_satellites_run_into_the_night.sql');
    expect(redefinesCatalog(night)).toBe(true);
    for (const id of [FEEDER_1, FEEDER_2]) expect(night).toContain(id);
    expect(night).toContain(`'["06:15","09:15","11:45","14:45","19:45","23:45"]'`);
    expect(night).toContain(`'["01:15","07:45","10:45","13:15","16:15","21:45"]'`);
    expect(night).toContain(
      'CREATE OR REPLACE FUNCTION smarter_private.daily_window_start_carveout('
    );
    expect(night).toMatch(
      /CREATE TRIGGER zz_a_start_the_engine_never_posts_is_refused\s+BEFORE INSERT OR UPDATE ON public\.tournament_schedules/
    );
    expect(night).toContain('NIGHTLY_35K_FEEDER_START_IN_THE_CLOSE_OR_TOO_CLOSE_TO_ITS_TARGET');
    // The engine's spawner asks the same carve-out before it creates.
    const engine = readFileSync(join(ROOT, 'server/src/maintenance/dailyWindow.ts'), 'utf8');
    expect(engine).toContain('NIGHTLY_35K_SATELLITE_CARVE_OUT');
    const spawner = readFileSync(
      join(ROOT, 'server/src/services/ScheduledTournamentService.ts'),
      'utf8'
    );
    expect(spawner).toMatch(/const carvedOut = dailyWindowCarveOut\(/);
  });

  it('the 2026-12-31 order keeps both feeders on every day and lowers only the floor of starts', () => {
    const sql = read('20261231194149_the_midway_schedule_follows_where_real_players_play.sql');
    expect(redefinesCatalog(sql)).toBe(true);
    for (const id of [FEEDER_1, FEEDER_2]) expect(sql).toContain(id);
    expect(sql).toContain('SET LOCAL ca.nightly_35k_satellites_owner_order');
    expect(sql).toContain(`"${FEEDER_1}": {"start_times_utc": ["09:15","19:45"]}`);
    expect(sql).toContain(`"${FEEDER_2}": {"start_times_utc": ["10:45","13:15","16:15","21:45"]}`);
    const guard = sql.slice(
      sql.indexOf(
        'CREATE OR REPLACE FUNCTION smarter_private.fn_ca_nightly_35k_satellites_stay_on()'
      )
    );
    const body = guard.slice(0, guard.indexOf('$function$;'));
    expect(body).toContain('NEW.active IS TRUE');
    expect(body).toContain('NEW.days_of_week @> ARRAY[0,1,2,3,4,5,6]');
    expect(body).toContain('cardinality(NEW.start_times_utc) >= 2');
    expect(sql).toContain('NIGHTLY_35K_FEEDERS_CHANGED');
  });

  it('horse supply never holds horses back from a Nightly 35K satellite', () => {
    const src = readFileSync(join(ROOT, 'server/src/services/humanDemandHorseSupply.ts'), 'utf8');
    expect(src).toMatch(/SATELLITE_QUALIFIES_HORSES_NAMES[\s\S]{0,160}?nightly\\s\*35k/);
    const ruleA = src.slice(src.indexOf('export function satelliteWaitsForHuman('));
    expect(ruleA.slice(0, ruleA.indexOf('\n}\n'))).toContain('!satelliteQualifiesHorses(event)');
    const matters = src.slice(src.indexOf('export function humanDemandMatters('));
    expect(matters.slice(0, matters.indexOf('\n}\n'))).toContain(
      '!satelliteQualifiesHorses(event)'
    );
  });
});
