/**
 * LAW - A GAME HORSES START FILLS WITHOUT THE FLEET'S OWN PACING
 * (Dan 2026-12-18 11:01 Chicago), verbatim:
 *
 *   "When a game is "first started" it can be created with up to 15 horses,
 *    the 2-4 minute rule is only in place when a human starts a game, and
 *    horses start...  change that law and logic now."
 *
 * The database half is migration 20261218170931 (fn_cash_horse_start_unpaced).
 * The engine half: HorseFleetManager's seeding walk paced a game on its own -
 * the 1-2 per cycle sparse trickle, one Horse a cycle on a second table
 * (2026-11-07), the 40-75 s first-Horse hold and the 25-45 s opening stagger
 * (2026-12-13). Those now apply only to a game a person is at, or from the
 * sixteenth Horse. The rule lives in one pure module (HorseStartedGamePace.ts,
 * proven in HorseStartedGamePace.test.ts); this law refuses a change that
 * unwires it from any pace, moves it after the caps that still bind it,
 * forgets to count this cycle's Horses, or moves the fifteen.
 */
import { readFileSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { HORSE_START_UNPACED_LIMIT } from './HorseStartedGamePace.js';
import { MAX_HORSES_PER_HUMAN_TABLE_PER_CYCLE } from './HorseLoneTable.js';

const REPO_ROOT = resolve(__dirname, '../../..');
const read = (p: string) => readFileSync(resolve(REPO_ROOT, p), 'utf8');
const stripComments = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');
/* Whitespace collapsed, so a formatter's line break never reads as an unwired pace. */
const FLEET = stripComments(read('server/src/services/HorseFleetManager.ts')).replace(/\s+/g, ' ');
const MODULE = stripComments(read('server/src/services/HorseStartedGamePace.ts'));

/** The seeding walk: from the census to the end of the per-table loop body we care about. */
const walkStart = FLEET.indexOf('const horseStartCensuses = horseStartedGameCensuses(');
const walkLoop = FLEET.indexOf('for (const table of tablesToSeed)', walkStart);
const at = (needle: string, from = walkLoop) => {
  const i = FLEET.indexOf(needle, from);
  expect(i, `missing in the seeding walk: ${needle}`).toBeGreaterThan(-1);
  return i;
};

describe('a game Horses start fills without the fleet pacing it', () => {
  it('the fifteen is one constant, in one module, equal to the database limit', () => {
    expect(HORSE_START_UNPACED_LIMIT).toBe(15);
    expect(MODULE.match(/\b15\b/g)).toEqual(['15']);
    expect(MODULE).toMatch(/export const HORSE_START_UNPACED_LIMIT = 15;/);
    /* When the database half is in this tree, its limit is the same number. */
    const migrations = readdirSync(resolve(REPO_ROOT, 'supabase/migrations'))
      /* The limit was introduced by 20261218170931; only it and later files can define it. */
      .filter((n) => n.endsWith('.sql') && n >= '20261218170931')
      .sort();
    let sqlLimit: number | null = null;
    for (const name of migrations) {
      const sql = read(`supabase/migrations/${name}`);
      const m = sql.match(
        /FUNCTION public\.fn_cash_horse_start_limit\(\)[\s\S]*?SELECT\s+(\d+)\s*;/
      );
      if (m) sqlLimit = Number(m[1]);
    }
    if (sqlLimit !== null) expect(sqlLimit).toBe(HORSE_START_UNPACED_LIMIT);
  });

  it('the walk builds one census per game before it seats, from seats, dwell and held chairs', () => {
    expect(FLEET).toMatch(/from '\.\/HorseStartedGamePace\.js'/);
    expect(walkStart).toBeGreaterThan(-1);
    expect(walkLoop).toBeGreaterThan(walkStart);
    const census = FLEET.slice(walkStart, walkLoop);
    expect(census).toContain('tables: orderedTables');
    expect(census).toContain('seatsByTable.get(t.id)');
    expect(census).toContain('horseIdSet.has(userId)');
    expect(census).toContain('withinHumanDepartureDwellFor(t, Date.now())');
    expect(census).toContain('humansNotifiedByTable.get(t.id)');
  });

  it('each table asks the pure rule for its game', () => {
    const ask = at('const horseStarted = horseStartUnpaced(horseStartCensus);');
    const census = at('const horseStartCensus = horseStartCensuses.get(horseStartGameKey(table));');
    expect(census).toBeLessThan(ask);
    expect(FLEET.match(/horseStartUnpaced\(/g)).toHaveLength(1);
  });

  it("the floor's one new table a cycle is for a game a person is at", () => {
    const ask = at('const horseStarted = horseStartUnpaced(horseStartCensus);');
    const gate = at(
      'if (!hourly || (hourly.startsGame && hourlyAutonomousStarted && !horseStarted)) {'
    );
    expect(ask).toBeLessThan(gate);
    expect(FLEET).toContain(
      'if (hourly.startsGame) { if (!horseStarted) hourlyAutonomousStarted = true;'
    );
    expect(FLEET.match(/hourlyAutonomousStarted = true/g)).toHaveLength(1);
  });

  it('the new-table first-Horse hold is for a game a person is at', () => {
    const gate = at('if (!horseStarted && newTableJoinDelayMs > 0) {');
    const ask = at('const horseStarted = horseStartUnpaced(horseStartCensus);');
    expect(ask).toBeLessThan(gate);
    expect(FLEET.indexOf("'new_table_human_join_delay'", gate)).toBeGreaterThan(gate);
    expect(FLEET.indexOf("'new_table_human_join_delay'", gate)).toBeLessThan(gate + 400);
  });

  it('the opening stagger is for a game a person is at', () => {
    const ramp = at('const newTableRamp = !queueOnly && !horseStarted');
    const call = at('newTableSubsequentHorseRemainingMs({', ramp);
    expect(call - ramp).toBeLessThan(80);
  });

  it('the trickle and one-a-cycle second table are lifted after every pace and before every bound', () => {
    const wanted = at('const seatsWantedBeforePace = seatsNeeded;');
    const trickle = at('seatsNeeded = Math.min(seatsNeeded, 1 + Math.floor(Math.random() * 2));');
    const second = at(
      'if (secondaryClusterTable && currentCount >= DEALABLE_MINIMUM && !humanNeedsRescue) {'
    );
    const dealable = at('seatsNeeded = seatsToDealable({');
    const rampCap = at('(newTableRamp.inRamp || (humansAtTable > 0 && horsesAtTable === 0)) &&');
    const lift = at('seatsNeeded = horseStartPacedSeats({');
    const perHuman = at(
      'if (humansAtTable > 0 && seatsNeeded > MAX_HORSES_PER_HUMAN_TABLE_PER_CYCLE) {'
    );
    const budget = at('seatsNeeded = queueOnly ? 0 : Math.min(seatsNeeded, seatBudget);');
    expect(wanted).toBeLessThan(trickle);
    expect(trickle).toBeLessThan(second);
    expect(second).toBeLessThan(dealable);
    expect(dealable).toBeLessThan(rampCap);
    expect(rampCap).toBeLessThan(lift);
    expect(lift).toBeLessThan(perHuman);
    expect(perHuman).toBeLessThan(budget);
    const call = FLEET.slice(lift, FLEET.indexOf('});', lift));
    expect(call).toContain('wanted: seatsWantedBeforePace');
    expect(call).toContain('paced: seatsNeeded');
    expect(call).toContain('census: horseStartCensus');
    expect(FLEET.match(/horseStartPacedSeats\(/g)).toHaveLength(1);
  });

  it('one Horse a cycle beside a seated person is untouched', () => {
    expect(MAX_HORSES_PER_HUMAN_TABLE_PER_CYCLE).toBe(1);
    expect(FLEET).toMatch(
      /if \(humansAtTable > 0 && seatsNeeded > MAX_HORSES_PER_HUMAN_TABLE_PER_CYCLE\) \{\s*seatsNeeded = MAX_HORSES_PER_HUMAN_TABLE_PER_CYCLE;\s*\}/
    );
  });

  it("every Horse the walk seats counts toward the game's fifteen in the same cycle", () => {
    const seat = at('const success = await this.seatHorse(');
    const budget = at('seatBudget--;', seat);
    const note = at('noteHorseStartSeated(horseStartCensuses, table);', seat);
    expect(note).toBeGreaterThan(budget);
    expect(note - budget).toBeLessThan(120);
    expect(FLEET.match(/noteHorseStartSeated\(/g)).toHaveLength(1);
  });
});
