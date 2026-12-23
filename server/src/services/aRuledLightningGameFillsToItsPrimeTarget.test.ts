import { describe, expect, it } from 'vitest';
import {
  LIGHTNING_SEEDED_POOL_PLAYERS,
  lightningPoolTargetFor,
  lightningStarterGameSeats,
  lightningStarterSeatTarget,
  lightningStarterTables,
  type CashPlanTable,
} from './HorseUnionCashPlan.js';

/* Dan 2026-12-17 20:49 Chicago: "LIGHTNING GAMES FOR HOLDEM AND PLO NEED TO BE
   RUNNING WITH 15+ PLAYERS FROM 5PM CST UNTIL 11PM CST EVERY SINGLE DAY ...
   WITH MULTIPLE TABLES RUNNING FOR BOTH GAMES." The database rules a pool of
   18 for a game in prime time (fn_lightning_prime_time_targets); the fleet
   used to stop every seeded game at two rings, whatever the database allowed. */

const NLH_ONE_TWO = '563279fc-c09a-48a6-b487-c4f34f289095';
const PLO_QUARTER = '705270cd-03c2-40d9-8749-038f741a295c';
const NLH_HALF = '57ca90e4-815e-4081-a5d2-1f10522d95c7';
const table = (
  id: string,
  game = NLH_ONE_TWO,
  extra: Partial<CashPlanTable> = {}
): CashPlanTable => ({
  id,
  cluster_id: game,
  role: 'feeder',
  main_index: null,
  lifecycle: 'live',
  max_players: 6,
  ...extra,
});
const seats = (counts: Record<string, number>) => (id: string) => counts[id] ?? 0;
const prime = new Map([
  [NLH_ONE_TWO, 18],
  [PLO_QUARTER, 18],
]);

describe('a ruled Lightning game fills to its prime-time pool', () => {
  it('the pool target is the ruled one in prime time and two rings otherwise', () => {
    expect(lightningPoolTargetFor(NLH_ONE_TWO, prime)).toBe(18);
    expect(lightningPoolTargetFor(NLH_HALF, prime)).toBe(LIGHTNING_SEEDED_POOL_PLAYERS);
    expect(lightningPoolTargetFor(NLH_ONE_TWO, new Map())).toBe(LIGHTNING_SEEDED_POOL_PLAYERS);
    expect(lightningPoolTargetFor(NLH_ONE_TWO, null)).toBe(LIGHTNING_SEEDED_POOL_PLAYERS);
    expect(lightningPoolTargetFor(NLH_ONE_TWO)).toBe(LIGHTNING_SEEDED_POOL_PLAYERS);
  });

  it('a ruled target never lowers a game below two rings and ignores an unreadable one', () => {
    expect(lightningPoolTargetFor(NLH_ONE_TWO, new Map([[NLH_ONE_TWO, 6]]))).toBe(12);
    expect(lightningPoolTargetFor(NLH_ONE_TWO, new Map([[NLH_ONE_TWO, Number.NaN]]))).toBe(12);
    expect(lightningPoolTargetFor(NLH_ONE_TWO, new Map([[NLH_ONE_TWO, 18.9]]))).toBe(18);
  });

  it('at twelve players a ruled game still has a starter table; an unruled one does not', () => {
    const tables = [table('a'), table('b'), table('c', NLH_ONE_TWO, { lifecycle: 'opening' })];
    const at = seats({ a: 6, b: 6, c: 0 });
    expect(lightningStarterGameSeats(tables, at).size).toBe(0);
    expect([...lightningStarterGameSeats(tables, at, undefined, prime).entries()]).toEqual([
      ['c', 12],
    ]);
    expect([...lightningStarterTables(tables, at, undefined, prime)]).toEqual(['c']);
  });

  it('the third ring fills to the ruled pool, one table at a time, then stops', () => {
    const tables = [table('a'), table('b'), table('c')];
    const at15 = seats({ a: 6, b: 6, c: 3 });
    expect([...lightningStarterGameSeats(tables, at15, undefined, prime).entries()]).toEqual([
      ['c', 15],
    ]);
    expect(lightningStarterSeatTarget(3, 6, 15, 18)).toBe(6);
    expect(lightningStarterSeatTarget(2, 6, 14, 18)).toBe(6);
    expect(lightningStarterSeatTarget(5, 6, 17, 18)).toBe(6);
    expect(
      lightningStarterGameSeats(tables, seats({ a: 6, b: 6, c: 6 }), undefined, prime).size
    ).toBe(0);
  });

  it('with every table full and the pool short, nothing is a starter: the next ring is opened by the buyer probe', () => {
    const tables = [table('a'), table('b')];
    expect(lightningStarterGameSeats(tables, seats({ a: 6, b: 6 }), undefined, prime).size).toBe(0);
  });

  it('only the ruled games are raised; another seeded game in the same walk keeps two rings', () => {
    const tables = [
      table('a'),
      table('b'),
      table('c'),
      table('x', NLH_HALF),
      table('y', NLH_HALF),
      table('z', NLH_HALF),
    ];
    const at = seats({ a: 6, b: 6, c: 1, x: 6, y: 6, z: 0 });
    const starters = lightningStarterGameSeats(tables, at, undefined, prime);
    expect([...starters.keys()]).toEqual(['c']);
  });

  it('the starter seat target without a pool argument is the two-ring target it always was', () => {
    expect(lightningStarterSeatTarget(0, 6, 6)).toBe(6);
    expect(lightningStarterSeatTarget(6, 6, 12)).toBe(6);
    expect(lightningStarterSeatTarget(3, 6, 12)).toBe(3);
    expect(lightningStarterSeatTarget(3, 6, 12, 18)).toBe(6);
  });
});
