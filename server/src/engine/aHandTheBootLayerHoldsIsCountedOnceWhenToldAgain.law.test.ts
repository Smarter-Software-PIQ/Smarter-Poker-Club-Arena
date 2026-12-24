/**
 * LAW: A HAND OF BEFORE THE BOOT THAT IS TOLD TO THE WORKER AGAIN AFTER IT IS COUNTED ONCE (opponentMemoryCountsEveryHand,
 * default OFF; PLO lead-25 worker fix28, 2026-12-24; docs/horse-root-causes.d/a-boot-layer-and-its-live-learner-did-not-share-a-hands-identity.md).
 *
 * WHY. The every-hand layer of the Hold'em bet record (HorseHoldemBetRead "EVERY HAND OF THE BOOT WINDOW") is built at
 * boot from the hands with no person dealt in. The builder asks the live store which hands it already holds; the live
 * learner never asked the layer. A worker that boots while the floor plays is told the hands that completed around its
 * boot once more, as live hands. Such a hand with no person was then in the layer AND in the live store, and a read
 * with the option on counted it twice (stack27's probe, Dec 23: 37 against 32).
 *
 * THE RULE PINNED. A learned hand has ONE identity (its hand key) and the two stores never hold the same key:
 *   1  the live store learns exactly as it does with no layer, whatever the layer holds (so a read with the option off
 *      is today's read on every worker, armed or not);
 *   2  the layer gives a hand up, whole, the moment the live store learns it: what the layer added for that hand, not
 *      what the second telling of it would add;
 *   3  the same holds for a hand the live store learned while the layer was still being built;
 *   4  so base plus layer is, cell by cell, the record of a learner fed every different hand once, after any number of
 *      repeats, and a player whose only layer hand left it has no layer row at all.
 */
import { afterEach, describe, expect, it } from 'vitest';
import {
  holdemBetReadEveryHandBuilder,
  holdemBetReadEveryHandReady,
  holdemBetReadEveryHandRowsTaken,
  holdemBetReadEveryHandWindow,
  holdemBetReadFreqOf,
  holdemBetReadLearn,
  holdemBetReadNewStore,
  holdemBetReadOf,
  holdemBetReadReset,
  holdemBetReadTurnOf,
  holdemBetReadUseStore,
  holdemBetReadWithEveryHand,
  type HoldemBetReadHand,
} from './HorseHoldemBetRead.js';

const NOW = Date.UTC(2026, 11, 24, 15);
const HOUR = 3_600_000;
const WINDOW = { sinceMs: NOW - 72 * HOUR, throughMs: NOW };
const A = 'aaaaaaaa-0000-4000-8000-000000000001';
const B = 'bbbbbbbb-0000-4000-8000-000000000002';
const C = 'cccccccc-0000-4000-8000-000000000003';
const PERSON = 'dddddddd-0000-4000-8000-000000000004';
const BOARD = ['Ahearts', 'Kdiamonds', '9clubs', '8spades', '3diamonds'];
const AIR = ['7hearts', '6hearts'];
const NUTS = ['Aspades', 'Aclubs'];
const CATCHER = ['Kclubs', 'Qclubs'];

const act = (u: string, stage: string, action: string, amount = 0) => ({
  userId: u,
  stage,
  action,
  amount,
  origin: 'horse_policy',
});
/** Heads-up: `bettor` stabs the turn (when `turn`) and bets the river; `caller` calls. */
function betHand(
  key: string,
  bettor: string,
  caller: string,
  o: { cards?: string[]; mucked?: boolean; bet?: number; turn?: boolean; atMs?: number } = {}
): HoldemBetReadHand {
  const bet = o.bet ?? 3;
  return {
    handKey: key,
    variant: 'nlh',
    mode: 'cash' as const,
    actions: [
      act(bettor, 'preflop', 'sb', 1),
      act(caller, 'preflop', 'bb', 2),
      act(bettor, 'preflop', 'call', 1),
      act(caller, 'preflop', 'check'),
      act(caller, 'flop', 'check'),
      act(bettor, 'flop', 'check'),
      act(caller, 'turn', 'check'),
      ...(o.turn
        ? [act(bettor, 'turn', 'bet', 2), act(caller, 'turn', 'call', 2)]
        : [act(bettor, 'turn', 'check')]),
      act(caller, 'river', 'check'),
      act(bettor, 'river', 'bet', bet),
      act(caller, 'river', 'call', bet),
    ],
    board: BOARD,
    shown: new Map<string, unknown[]>([
      ...(o.mucked ? [] : [[bettor, o.cards ?? AIR] as [string, string[]]]),
      [caller, CATCHER],
    ]),
    showdown: [
      { user_id: bettor, mucked: o.mucked === true },
      { user_id: caller, mucked: false },
    ],
    boardCount: 1,
    handTimestampMs: o.atMs ?? NOW - HOUR,
  } as never;
}
/** Everything the record says of a player, at every line and size it is read by. */
const everything = (u: string) => ({
  river: (['b', 'c', 'x'] as const).flatMap((l) =>
    [0.3, 0.55, 0.9, 1.5].map((r) => holdemBetReadOf(u, l, r))
  ),
  turn: [0.3, 0.55, 0.9, 1.5].map((r) => holdemBetReadTurnOf(u, r)),
  freq: holdemBetReadFreqOf(u),
});
const PLAYERS = [A, B, C, PERSON];
const all = () => PLAYERS.map(everything);
const withLayer = <T>(fn: () => T): T => holdemBetReadWithEveryHand(true, fn);

/** Before the boot: three hands with a person (the boot rebuild reads them), five with none (the layer's). */
const WITH_PERSON = [
  betHand('t1:1', PERSON, A, { cards: NUTS }),
  betHand('t1:2', A, PERSON, { bet: 4, turn: true }),
  betHand('t1:3', PERSON, B, { mucked: true, bet: 1 }),
];
const NO_PERSON = [
  betHand('t2:1', A, B),
  betHand('t2:2', A, B, { turn: true, mucked: true }),
  betHand('t2:3', B, A, { cards: NUTS, bet: 6, turn: true }),
  betHand('t2:4', A, C, { turn: true }),
  // C's only hand as a bettor: when it leaves the layer nothing of C's bets is left there
  betHand('t2:5', C, B, { bet: 2, turn: true, mucked: true }),
];
/** After the boot. */
const LIVE = [
  betHand('t3:1', A, B, { atMs: NOW + HOUR }),
  betHand('t3:2', B, C, { atMs: NOW + HOUR, turn: true }),
];

/** What a learner fed each of `hands` once holds. */
function oneLearner(hands: readonly HoldemBetReadHand[]) {
  const before = holdemBetReadUseStore(holdemBetReadNewStore());
  try {
    for (const h of hands) holdemBetReadLearn(h);
    return all();
  } finally {
    holdemBetReadUseStore(before);
  }
}
/** The boot: the rebuild's hands, then the layer (newest first, as the boot read gives them). */
function boot(): void {
  for (const h of WITH_PERSON) holdemBetReadLearn(h);
  const b = holdemBetReadEveryHandBuilder(WINDOW);
  expect(b.add([...NO_PERSON].reverse())).toBe(NO_PERSON.length);
  expect(b.commit()).toBe(NO_PERSON.length);
}

afterEach(() => holdemBetReadReset());

describe('a hand of before the boot told again after it is counted once', () => {
  it('control: at the boot, base plus layer is the learner of every hand', () => {
    boot();
    expect(withLayer(all)).toEqual(oneLearner([...WITH_PERSON, ...NO_PERSON]));
  });

  it('1, 2, 4: told again once, twice, with and without a person: every hand once; the option off reads as with no layer', () => {
    boot();
    const told = [
      NO_PERSON[0]!,
      WITH_PERSON[0]!,
      NO_PERSON[2]!,
      NO_PERSON[0]!,
      ...LIVE,
      LIVE[0]!,
      NO_PERSON[4]!,
    ];
    // a worker that never built a layer, told the same hands
    const never = (() => {
      const before = holdemBetReadUseStore(holdemBetReadNewStore());
      try {
        for (const h of WITH_PERSON) holdemBetReadLearn(h);
        return told.map((h) => [holdemBetReadLearn(h), all()] as const);
      } finally {
        holdemBetReadUseStore(before);
      }
    })();
    const everyHand = oneLearner([...WITH_PERSON, ...NO_PERSON, ...LIVE]);
    told.forEach((h, i) => {
      // 1: the live learner answers and holds what it does with no layer
      expect(holdemBetReadLearn(h), `learn ${h.handKey}`).toBe(never[i]![0]);
      expect(all(), `off after ${h.handKey}`).toEqual(never[i]![1]);
    });
    // 4: on, every different hand once
    expect(holdemBetReadEveryHandReady()).toBe(true);
    expect(withLayer(all)).toEqual(everyHand);
    // the layer holds the two hands that were never told again, and says so
    expect(holdemBetReadEveryHandWindow()?.hands).toBe(2);
  });

  it('2: the layer gives up what IT added for the hand, not what the second telling shows', () => {
    boot();
    // the same hand told again with the bettor's cards hidden (a different public copy of it)
    const again = betHand('t2:3', B, A, { mucked: true, bet: 6, turn: true });
    expect(holdemBetReadLearn(again)).toBe(true);
    const want = oneLearner([
      ...WITH_PERSON,
      ...NO_PERSON.filter((h) => h.handKey !== 't2:3'),
      again,
    ]);
    expect(withLayer(all)).toEqual(want);
  });

  it('3: a hand the live store learned while the layer was being built is in the live store only', () => {
    for (const h of WITH_PERSON) holdemBetReadLearn(h);
    const b = holdemBetReadEveryHandBuilder(WINDOW);
    b.add([NO_PERSON[4]!, NO_PERSON[3]!, NO_PERSON[2]!]);
    // told live between two pages of the boot read: one the builder already took, one it has not reached
    expect(holdemBetReadLearn(NO_PERSON[3]!)).toBe(true);
    expect(holdemBetReadLearn(NO_PERSON[0]!)).toBe(true);
    b.add([NO_PERSON[1]!, NO_PERSON[0]!]);
    expect(b.commit()).toBe(3);
    expect(withLayer(all)).toEqual(oneLearner([...WITH_PERSON, ...NO_PERSON]));
  });

  it('4: a player whose only layer hand left it has no layer row: nothing is read from the layer for him', () => {
    boot();
    const taken = () => {
      const t0 = holdemBetReadEveryHandRowsTaken();
      withLayer(() => holdemBetReadOf(C, 'c', 0.55));
      return holdemBetReadEveryHandRowsTaken() - t0;
    };
    expect(taken()).toBeGreaterThan(0);
    expect(holdemBetReadLearn(NO_PERSON[4]!)).toBe(true);
    expect(taken()).toBe(0);
  });

  it('every hand of the layer told again: the layer is empty and the read is the live store', () => {
    boot();
    for (const h of NO_PERSON) expect(holdemBetReadLearn(h)).toBe(true);
    expect(holdemBetReadEveryHandWindow()?.hands).toBe(0);
    const off = all();
    expect(withLayer(all)).toEqual(off);
    expect(off).toEqual(oneLearner([...WITH_PERSON, ...NO_PERSON]));
  });
});
