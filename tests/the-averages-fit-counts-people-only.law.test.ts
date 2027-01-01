/**
 * LAW: THE FIRST GUESS ABOUT A STRANGER IS COUNTED ON PEOPLE ONLY (scripts/opponent-people-averages-fit.ts; pooled42,
 * 2026-12-25; docs/horse-root-causes.d/a-stranger-was-guessed-to-play-like-a-horse.md). A Horse is counted in no cell, a
 * fold the clock made is nobody's, the table size is the engine's own, nobody weighs more than a fifth, and a thin cell
 * falls to a broader people cell or stops the fit. Offline: rows made here.
 */
import { describe, expect, it } from 'vitest';
import {
  broaderOf,
  countHand,
  handOf,
  peopleCell,
  personCap,
  tableOf,
} from '../server/scripts/opponent-people-averages-fit.js';

const seat = (n: number, id: string, horse: boolean) => [n, id, 100, null, horse];
/** A Hold'em row of the pull: seat 1 and 2 post, then `acts`. */
const row = (n: number, acts: unknown[][], over: Record<string, unknown> = {}) => ({
  id: `h${n}`,
  ts: '2026-12-01T12:00:00Z',
  tid: null,
  pl: [
    seat(1, 'p1', false),
    seat(2, 'h2', true),
    ...Array.from({ length: n - 2 }, (_, i) => seat(i + 3, `h${i + 3}`, true)),
  ],
  acts: [['1', 'preflop', 'sb', 0.5, 'forced'], ['2', 'preflop', 'bb', 1, 'forced'], ...acts],
  ...over,
});
const tallyOf = (...rows: unknown[]) => {
  const t = new Map();
  for (const r of rows) {
    const h = handOf(r as Record<string, never>);
    if (h) countHand(t, h);
  }
  return t as Map<string, Map<string, [number, number]>>;
};

describe('LAW: the averages of a stranger are counted on people only', () => {
  it('a Horse is in no cell, and the person beside him is', () => {
    const t = tallyOf(
      row(3, [
        ['3', 'preflop', 'raise', 3, 'horse_policy', 1.5, 1],
        ['1', 'preflop', 'call', 2.5, 'player', 4.5, 2.5],
        ['2', 'preflop', 'fold', 0, 'horse_policy', 7, 2],
      ])
    );
    expect(t.size).toBeGreaterThan(0);
    for (const people of t.values()) expect([...people.keys()]).toEqual(['p1']);
    expect(t.get('nlh:cash:short|vpip')!.get('p1')).toEqual([1, 1]);
    expect(t.get('nlh:cash:short|pfr')!.get('p1')).toEqual([0, 1]);
  });

  it('a fold the clock made is no answer; the same fold by the player is', () => {
    const hand = (origin: string) =>
      row(2, [
        ['1', 'preflop', 'call', 0.5, 'player', 1.5, 0.5],
        ['2', 'preflop', 'check', 0, 'horse_policy', 2, 0],
        ['2', 'flop', 'bet', 1, 'horse_policy', 2, 0],
        ['1', 'flop', 'fold', 0, origin, 3, 1],
      ]);
    expect(tallyOf(hand('forced')).get('nlh:cash:hu|foldToBet')).toBeUndefined();
    expect(tallyOf(hand('player')).get('nlh:cash:hu|foldToBet')!.get('p1')).toEqual([1, 1]);
  });

  it('the table size is the engine’s: two, three to five, six and more', () => {
    const size = (n: number) => handOf(row(n, []) as never)!.size;
    expect([2, 3, 5, 6, 9].map(size)).toEqual(['hu', 'short', 'short', 'full', 'full']);
    expect(handOf(row(6, [], { tid: 't' }) as never)!.format).toBe('tournament');
    for (const not of [{ taof: true }, { stage: { satellite: true } }, { bomb_pot: true }])
      expect(handOf(row(6, [], not) as never)).toBeNull();
    expect(handOf({ gv: 'plo6', pl: [], ba: [] })).toBeNull();
  });

  it('nobody weighs more than a fifth, however many hands he played', () => {
    const others = Array.from({ length: 9 }, () => [2, 10] as const);
    const c = peopleCell([[5000, 5000], ...others])!;
    expect(c.topWeight).toBeLessThanOrEqual(0.2 + 1e-4);
    expect(c.mean).toBeCloseTo(0.2 * 1 + 0.8 * 0.2, 3);
    expect(personCap([10, 10, 10, 10])).toBeNull();
    expect(peopleCell(Array.from({ length: 7 }, () => [5, 10] as const))).toBeNull();
    expect(peopleCell(Array.from({ length: 8 }, () => [1, 4] as const))).toBeNull();
  });

  it('a thin cell takes the nearest broader people cell, and with none the fit stops', () => {
    expect(broaderOf('nlh', 'cash')).toEqual(['nlh:cash:all', 'nlh:all:all']);
    expect(broaderOf('plo5', 'cash')).toEqual(['plo5:cash:all', 'plo5:all:all', 'omaha:all:all']);
    const people = new Map(Array.from({ length: 10 }, (_, i) => [`p${i}`, [3, 10]]));
    const t = new Map(
      [
        'vpip',
        'pfr',
        'rfi',
        'threeBet',
        'foldTo3Bet',
        'betCheckedTo',
        'foldToBet',
        'riverCall',
      ].map((s) => [`omaha:all:all|${s}`, people])
    ) as never;
    const cells = tableOf(t, [['plo4', 'cash']]);
    expect(cells['plo4:cash:hu:vpip']!.from).toBe('omaha:all:all');
    expect(cells['plo4:cash:hu:vpip']!.mean).toBe(0.3);
    expect(() => tableOf(new Map(), [['nlh', 'cash']])).toThrow('no people cell');
  });
});
