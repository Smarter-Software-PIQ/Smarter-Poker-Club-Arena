/**
 * The replay's style evidence arms (ReplayStyleEvidenceArms; styleEvidenceIsTheSameOnEveryWorker): an own-tables arm
 * reads only what the worker that owns the decision's table filed (plus the boot rebuild of hands with a person),
 * the floor arm reads every hand of the floor, neither ever holds the hand being decided or a later one, and a boot
 * empties and rebuilds both as the engine does.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { HorseMind } from '../engine/HorseMind.js';
import { horseDecisionShard } from '../engine/horseDecision/shard.js';
import { ReplayStyleEvidenceArms, type FloorHandRow } from './ReplayStyleEvidenceArms.js';

const T0 = Date.UTC(2026, 11, 17, 18, 0, 0);
const id = (p: string, n: number): string =>
  `${p}0000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const HORSE = id('a', 1);
const OTHER = id('a', 2);
const PERSON = id('b', 1);
/** two tables owned by different workers of 4 */
const TABLES: string[] = [];
for (let n = 1; TABLES.length < 2; n++) {
  const t = id('7', n);
  if (TABLES.length === 0 || horseDecisionShard(t, 4) !== horseDecisionShard(TABLES[0]!, 4))
    TABLES.push(t);
}

/** hand n: HORSE bets the flop once (one aggressive postflop action), the other player calls */
function row(n: number, table: string, build: string, withPerson = false): FloorHandRow {
  const t = T0 + n * 60_000;
  const second = withPerson ? PERSON : OTHER;
  return {
    id: id('c', n + 1),
    created_at: new Date(t + 5_000).toISOString().replace('T', ' ').replace('Z', '+00'),
    gv: 'nlh',
    tid: table,
    hn: 1_000_000 + n,
    tourney: false,
    pmd: { version: 1, speed: 'table', ante: 'none' },
    bb: 2,
    sd: null,
    hh: withPerson,
    dc: 2,
    np: 2,
    eb: build,
    act: [
      {
        seat: 1,
        userId: HORSE,
        action: 'sb',
        amount: 1,
        stage: 'preflop',
        origin: 'forced',
        timestamp: t,
      },
      {
        seat: 2,
        userId: second,
        action: 'bb',
        amount: 2,
        stage: 'preflop',
        origin: 'forced',
        timestamp: t + 1,
      },
      {
        seat: 1,
        userId: HORSE,
        action: 'call',
        amount: 2,
        stage: 'preflop',
        origin: 'horse_policy',
        timestamp: t + 2,
      },
      {
        seat: 2,
        userId: second,
        action: 'check',
        amount: 0,
        stage: 'preflop',
        origin: withPerson ? 'player' : 'horse_policy',
        timestamp: t + 3,
      },
      {
        seat: 2,
        userId: second,
        action: 'check',
        amount: 0,
        stage: 'flop',
        origin: withPerson ? 'player' : 'horse_policy',
        timestamp: t + 4,
      },
      {
        seat: 1,
        userId: HORSE,
        action: 'bet',
        amount: 2,
        stage: 'flop',
        origin: 'horse_policy',
        timestamp: t + 5,
        isFullRaise: true,
      },
      {
        seat: 2,
        userId: second,
        action: 'call',
        amount: 2,
        stage: 'flop',
        origin: withPerson ? 'player' : 'horse_policy',
        timestamp: t + 6,
      },
    ],
  };
}
const key = HorseMind.styleEvidenceKeysOf(HORSE, 'nlh', 'cash', 'hu')!.player;
const flopBets = (
  arms: ReplayStyleEvidenceArms,
  arm: string,
  table: string,
  atMs: number
): number =>
  arms
    .mapsFor(arm, { tableId: table, userIds: [HORSE, OTHER], variant: 'nlh', mode: 'cash', atMs })!
    .maps.styleAggression.get(key)?.flop.aggr ?? 0;

afterEach(() => HorseMind.reset());

describe('ReplayStyleEvidenceArms', () => {
  it('an own-tables arm reads only its own worker, the floor arm every hand, and neither the hand being decided or a later one', () => {
    // 10 hands alternating between the two tables, one build
    const rows = Array.from({ length: 10 }, (_, n) => row(n, TABLES[n % 2]!, 'aaaaaaaaaa'));
    const arms = new ReplayStyleEvidenceArms(rows);
    const at = T0 + 6 * 60_000 + 30_000; // after hands 0..5 settled, hand 6 in flight
    expect(arms.learnThrough(at, rows[6]!.id)).toBe(6);
    expect(flopBets(arms, 'on', TABLES[0]!, at)).toBe(6);
    expect(flopBets(arms, 'off', TABLES[0]!, at)).toBe(3);
    expect(flopBets(arms, 'off', TABLES[1]!, at)).toBe(3);
    // 8 workers: the two tables may or may not share a worker; each holds its own table's hands at least
    expect(flopBets(arms, 'off8', TABLES[0]!, at)).toBeGreaterThanOrEqual(3);
    const on = arms.mapsFor('on', {
      tableId: TABLES[0]!,
      userIds: [HORSE, OTHER],
      variant: 'nlh',
      mode: 'cash',
      atMs: at,
    })!;
    expect(on.differs).toMatchObject({ off: true });
    expect(on.asOfComplete).toBe(true);
    // an arm it does not cover reads the replay memory's own maps
    expect(
      arms.mapsFor('some_option_arm', {
        tableId: TABLES[0]!,
        userIds: [],
        variant: 'nlh',
        mode: 'cash',
        atMs: at,
      })
    ).toBeNull();
    // forward only, and a decision needs its table
    expect(() => arms.learnThrough(at - 1)).toThrow(/backwards/);
    expect(() =>
      arms.mapsFor('off', { tableId: null, userIds: [], variant: 'nlh', mode: 'cash', atMs: at })
    ).toThrow(/table id/);
    // the hand being decided is skipped for good, the later ones are learned in turn
    arms.learnThrough(T0 + 20 * 60_000);
    expect(flopBets(arms, 'on', TABLES[0]!, T0 + 20 * 60_000)).toBe(9);
  });

  it('a boot empties both: the own-tables maps come back from hands with a person only, the floor from every hand', () => {
    // build A: 60 hands on table 0, every fourth with a person; then build B takes over
    const rows: FloorHandRow[] = [];
    for (let n = 0; n < 60; n++) rows.push(row(n, TABLES[0]!, 'aaaaaaaaaa', n % 4 === 0));
    for (let n = 60; n < 120; n++) rows.push(row(n, TABLES[1]!, 'bbbbbbbbbb'));
    const arms = new ReplayStyleEvidenceArms(rows);
    const before = T0 + 60 * 60_000 - 1;
    arms.learnThrough(before);
    expect(arms.boots.length).toBe(0);
    expect(flopBets(arms, 'on', TABLES[0]!, before)).toBe(60);
    expect(flopBets(arms, 'off', TABLES[0]!, before)).toBe(60);
    expect(flopBets(arms, 'off', TABLES[1]!, before)).toBe(0);
    // one hand of build B has settled: the boot happened before it
    const after = T0 + 61 * 60_000 + 30_000;
    arms.learnThrough(after);
    expect(arms.boots.length).toBe(1);
    expect(arms.boots[0]).toMatchObject({
      build: 'bbbbbbbbbb',
      humanHandsSeeded: 15,
      floorHandsSeeded: 45,
    });
    // the floor: every earlier hand seeded once (15 from the read of hands with a person, 45 more from the floor read)
    // plus the two hands since; the worker that owns table 1: the 15 hands with a person plus its own two
    expect(flopBets(arms, 'on', TABLES[1]!, after)).toBe(62);
    expect(flopBets(arms, 'off', TABLES[1]!, after)).toBe(17);
    expect(flopBets(arms, 'off', TABLES[0]!, after)).toBe(15);
    const game = arms.boots[0]!.games['nlh|cash']!;
    expect(game.seeded).toBe(game.before);
    expect(game.continuous).toBe(game.before);
    expect(arms.floorStats().shed).toBe(0);
  });

  it('with the engine boot instants given, a restart of the same build is a boot too', () => {
    const rows = Array.from({ length: 20 }, (_, n) => row(n, TABLES[0]!, 'aaaaaaaaaa'));
    const arms = new ReplayStyleEvidenceArms(rows, undefined, [T0 + 10 * 60_000]);
    arms.learnThrough(T0 + 12 * 60_000);
    expect(arms.boots.length).toBe(1);
    // Horse-only hands: the own-tables maps restart empty and hold the two hands since; the floor holds all twelve
    expect(flopBets(arms, 'off', TABLES[0]!, T0 + 12 * 60_000)).toBe(2);
    expect(flopBets(arms, 'on', TABLES[0]!, T0 + 12 * 60_000)).toBe(12);
  });
});
