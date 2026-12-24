/**
 * LAW: A RAISE NOBODY CAN ANSWER IS THE CALL (2026-12-22, no-limit and pot-limit).
 *
 * When every other live player is all in, chips over the call go to nobody: they come straight back. The menu
 * offered raise and all_in there, Horses and people took them (754 times in the hands with a person of Dec 4-22),
 * and the hand record then said `all_in` or `raise` for what is a call, which the statistics count as a raise.
 * And a big blind all in for less left the bet level at the full blind, so the last seat was priced for chips it
 * could not lose (hand fcd0a0e5: 25 to call shown, 3 owed).
 *
 * The rule: with nobody left who can answer, the menu is fold and call (all_in only when the stack does not cover the
 * call), the price is what the all-in players put in, and a raise or all_in that arrives anyway runs as the call. No
 * chip ends in another place than before.
 */
import { describe, expect, it } from 'vitest';
import { HandController } from './HandController.js';
import { fuzzOneHand } from './HandFuzzer.js';
import type { HandConfig, SeatPlayer } from '../types.js';

function hand(stacks: number[], over: Partial<HandConfig> = {}) {
  const players = stacks.map(
    (stack, i) =>
      ({
        seat: i + 1,
        user_id: `u${i + 1}`,
        username: `P${i + 1}`,
        stack,
        bet: 0,
        totalInvested: 0,
        cards: [],
        is_folded: false,
        is_all_in: false,
        is_sitting_out: false,
      }) as SeatPlayer
  );
  const hc = new HandController(
    {
      tableId: 't-noanswer',
      handNumber: 1,
      gameVariant: 'nlh',
      smallBlind: 1,
      bigBlind: 2,
      rakeConfig: { percent: 0, cap: 0, noFlopNoDrop: true },
      ...over,
    } as HandConfig,
    players,
    1
  );
  hc.start();
  const st = () => (hc as unknown as { state: any }).state;
  const seat = (n: number) => st().players.find((p: SeatPlayer) => p.seat === n)!;
  return {
    hc,
    st,
    seat,
    auth: (n: number) => hc.getAuthoritativeActionState(`u${n}`)!,
    last: () => st().actionHistory[st().actionHistory.length - 1],
  };
}

describe('nobody left can answer: the call is the only way to play on', () => {
  it.each(['nlh', 'plo4', 'plo5', 'plo6'])(
    '%s: the menu is fold and call, with no raise range',
    (v) => {
      const h = hand([1000, 10], { gameVariant: v as HandConfig['gameVariant'] });
      expect(h.hc.performAction(1, 'raise', 4)).toBe(true);
      expect(h.hc.performAction(2, 'all_in')).toBe(true);
      expect(h.auth(1).legalActions).toEqual(['fold', 'call']);
      expect(h.auth(1)).toMatchObject({ minRaiseTo: null, maxRaiseTo: null });
    }
  );

  it.each([
    ['all_in', undefined],
    ['raise', 40],
  ] as const)('an old view that sends %s runs and is recorded as the call', (action, amount) => {
    const h = hand([1000, 10]);
    expect(h.hc.performAction(1, 'raise', 4)).toBe(true);
    expect(h.hc.performAction(2, 'all_in')).toBe(true);
    expect(h.hc.performAction(1, action, amount)).toBe(true);
    expect(h.last()).toMatchObject({ seat: 1, action: 'call', amount: 6 });
    expect(h.last().isFullRaise).toBeUndefined();
    expect(h.seat(1).totalInvested).toBe(10);
  });

  it('a stack that does not cover the call keeps all_in, and it stays an all-in', () => {
    const h = hand([8, 1000]);
    expect(h.hc.performAction(1, 'call')).toBe(true);
    expect(h.hc.performAction(2, 'raise', 20)).toBe(true);
    expect(h.auth(1).legalActions).toContain('all_in');
    expect(h.hc.performAction(1, 'all_in')).toBe(true);
    expect(h.last()).toMatchObject({ seat: 1, action: 'all_in' });
  });

  it('one opponent who can still act is enough: the raise is offered and stays a raise', () => {
    const h = hand([1000, 1000, 10]);
    expect(h.hc.performAction(1, 'raise', 4)).toBe(true);
    expect(h.hc.performAction(2, 'call')).toBe(true);
    expect(h.hc.performAction(3, 'all_in')).toBe(true);
    expect(h.auth(1).legalActions).toEqual(expect.arrayContaining(['raise', 'all_in']));
    expect(h.hc.performAction(1, 'raise', 40)).toBe(true);
    expect(h.last()).toMatchObject({ seat: 1, action: 'raise', amount: 40 });
  });
});

describe('a big blind all in for less', () => {
  it('hand fcd0a0e5: small blind 25, big blind all in for 28 of 50: the price is 3, and 3 goes in', () => {
    const h = hand([572, 28], {
      gameVariant: 'plo4',
      smallBlind: 25,
      bigBlind: 50,
      isTournament: true,
    });
    expect(h.st().currentPlayerSeat).toBe(1);
    expect(h.auth(1)).toMatchObject({ toCall: 3, legalActions: ['fold', 'call'] });
    expect(h.hc.performAction(1, 'call')).toBe(true);
    expect(h.last()).toMatchObject({ seat: 1, action: 'call', amount: 3 });
    expect(h.seat(1).totalInvested).toBe(28);
  });

  it('with a player behind who can still bet, the level stays the full blind', () => {
    const h = hand([1000, 1000, 28], { smallBlind: 25, bigBlind: 50, isTournament: true });
    expect(h.st().currentPlayerSeat).toBe(1);
    expect(h.auth(1).toCall).toBe(50);
    expect(h.auth(1).legalActions).toContain('raise');
    // The button folds: the small blind now plays only against the all-in 28.
    expect(h.hc.performAction(1, 'fold')).toBe(true);
    expect(h.auth(2)).toMatchObject({ toCall: 3, legalActions: ['fold', 'call'] });
  });
});

describe('property', () => {
  it('random hands of every variant: chips are conserved, the menu is accepted, an unlisted all-in press is the call', () => {
    for (let seed = 1; seed <= 1500; seed++) fuzzOneHand(910_000 + seed, { pressAllIn: true });
  });
});
