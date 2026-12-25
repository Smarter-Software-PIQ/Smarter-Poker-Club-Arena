/**
 * LAW: THE PRICED-PREFLOP FRAME PRICES THE PLO ELITE 3-BET ONLY WHERE IT IS READ (nlh31, 2026-12-25).
 * horsePreflopIsPricedNeverRolled priced the PLO elite 3-bet (two seeded Omaha equities, about a millisecond) for
 * every Omaha decision facing a raise when it built its frame; one site reads that price, the elite 3-bet mix. Profiled
 * on the recorded preflop decisions, the unread price was 55% of an option-on decision. The frame now hands the site a
 * price that is worked out on its first read and kept. The price itself is the same function of the same node, so no
 * decision changes (old against new, option on: the full replay and one million dealt hands, 0 differences).
 * The cost side is held by aHorsePreflopIsPricedNeverRolledIsFast.law.test.ts, whose limit the old code does not meet.
 */
import { describe, expect, it } from 'vitest';
import { makePpnrCtx, type PpnrNode } from './HorsePreflopPricedNeverRolled.js';

const NODE: PpnrNode = {
  hand: {
    cards: [
      { rank: 'A', suit: 's' },
      { rank: 'A', suit: 'h' },
      { rank: 'K', suit: 's' },
      { rank: 'Q', suit: 'h' },
    ] as never,
    game: 'plo',
  },
  bigBlind: 2,
  pot: 10,
  toCall: 5,
  currentBet: 7,
  heroBet: 2,
  heroStack: 200,
  group: 'late',
  raiserGroup: 'middle',
  ipVsRaiser: true,
  behind: 0,
  callers: 0,
  limpers: 0,
  raiserStack: 200,
  raiserFoldTo3Bet: null,
};

describe('LAW: the priced-preflop frame prices the PLO elite 3-bet only where it is read', () => {
  it('building the frame prices nothing', () => {
    let calls = 0;
    makePpnrCtx(
      NODE,
      () => {},
      () => {
        calls += 1;
        return true;
      },
      0.5
    );
    expect(calls).toBe(0);
  });

  it('the site that never reads the price (a size, another mix) leaves it unpriced', () => {
    let calls = 0;
    const ctx = makePpnrCtx(
      NODE,
      () => {},
      () => {
        calls += 1;
        return true;
      },
      0.5
    );
    ctx.size('3bet', (u) => 20 + u);
    ctx.fires('limp-behind');
    expect(calls).toBe(0);
  });

  for (const price of [true, false, null])
    it(`the first read prices once and every later read is that answer (${String(price)})`, () => {
      let calls = 0;
      const ctx = makePpnrCtx(
        NODE,
        () => {},
        () => {
          calls += 1;
          return price;
        },
        0.5
      );
      expect(ctx.ploThreeBet()).toBe(price);
      expect(ctx.ploThreeBet()).toBe(price);
      expect(ctx.ploThreeBet()).toBe(price);
      expect(calls).toBe(1);
    });
});
