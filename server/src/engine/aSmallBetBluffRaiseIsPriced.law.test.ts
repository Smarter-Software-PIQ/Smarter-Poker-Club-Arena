/**
 * LAW: A SMALL FIRST BET IS RAISED AS A BLUFF ONLY WHERE THE RAISE PRICES ABOVE THE FOLD AND THE CALL
 * (holdemTournamentSmallBetBluffRaiseIsPriced, holdemCashSmallBetBluffRaiseIsPriced; both default OFF; PLO/NLH lane
 * worker blockraise28, 2026-12-28; owner's order of that day).
 *
 *  A  off, unset or false: the same decision; on: a call becomes the priced raise, with its receipt, and the live
 *     receipt check admits it. RED ARM: with the option off the same hand only calls.
 *  B  the call is in the price: a hand whose raise beats the fold but not the call keeps the call. RED ARM: the same
 *     prices compared with the fold alone would raise it.
 *  C  his own record decides: a bettor who does not fold to raises is not raised.
 *  D  a maniac is never raised (Dan, 2026-10-22), nor is anyone for 40% of the shorter stack, all-in, out of
 *     position, on the river, or over a bet outside .10 to .35 of the pot; each option acts in its own game only.
 *  E  the range measure answers every other reader as before, and draws more deals only when asked.
 *  F  the fold table: people only, one curve that rises with the size, one error low.
 */
import { afterEach, describe, expect, it } from 'vitest';
import type { Card } from '../types.js';
import {
  HUD_PACKET_VERSION,
  clearDecisionHud,
  installDecisionHud,
} from './opponentHud/OpponentHud.js';
import { HUD_PROFILE_VERSION } from './opponentHud/OpponentHudProfile.js';
import { HorseMind } from './HorseMind.js';
import { estimateRangeAdvantage } from './HorseEval.js';
import { holdemFillEquities, holdemLineRange } from './HorseHoldemValueAndCallsArePriced.js';
import {
  SMALL_BET_RAISE_MARGIN,
  SMALL_BET_RAISE_SIZES,
  bestSmallBetRaise,
  drawTier,
  nextCardEquities,
  priceSmallBetRaise,
  smallBetRaiseFold,
  smallBetRaiseReraise,
} from './HorseHoldemSmallBetBluffRaise.js';
import TABLE from './HorseHoldemSmallBetRaiseAnswer.json' with { type: 'json' };
import {
  BETTOR,
  CASH,
  TOURNAMENT,
  ask,
  knowManiac,
  spot,
  toCash,
} from './aSmallBetBluffRaise.test-support.js';

const MADE = 'holdem_tournament_small_bet_bluff_raise_made';
const SUIT = { s: 'spades', h: 'hearts', d: 'diamonds', c: 'clubs' } as const;
const cards = (t: string): Card[] =>
  t.match(/../g)!.map((c) => ({ rank: c[0], suit: SUIT[c[1] as keyof typeof SUIT] }) as Card);

/** His lifetime record: of `n` turn bets of his that were raised he folded `f`. */
const folds = (n: number, f: number) => () =>
  installDecisionHud({
    v: HUD_PACKET_VERSION,
    pv: HUD_PROFILE_VERSION,
    family: 'nlh',
    pri: {},
    opp: { [BETTOR]: { hands: 400, eff: {}, rc: {}, lc: { 't.fRaise': [n, f] } } },
  });

afterEach(() => {
  HorseMind.reset();
  clearDecisionHud();
});

describe('a small first bet is bluff raised only where the price says so', () => {
  it('A: off it calls, on it raises, with its receipt, and the receipt check admits it', () => {
    const s = spot({ cards: 'JcTc' });
    const off = ask(s, {});
    const no = ask(s, { [TOURNAMENT]: false });
    const on = ask(s, { [TOURNAMENT]: true });
    expect(off.action).toBe('call');
    expect([no.action, no.amount]).toEqual([off.action, off.amount]);
    expect(no.decision.thinkTime).toBe(off.decision.thinkTime);
    expect(off.fires[MADE]).toBeUndefined();
    expect(on.action).toBe('raise');
    expect(on.fires[MADE]).toBe(1);
    expect(on.refused).toBeNull();
    // the same question, the same answer: no draw decides it
    expect(ask(s, { [TOURNAMENT]: true }).amount).toBe(on.amount);
  });

  it('B: a raise that beats the fold but not the call is not made', () => {
    const hand = cards('Ah5h');
    const board = cards('Kh8h2c');
    const range = holdemLineRange(hand, board, [0.2, 0.9], []);
    const base = holdemLineRange([], board, [0.2, 0.9], []);
    holdemFillEquities(range, hand, board, 7);
    const at = { pot: 130, toCall: 30, keep: 1, lossWeight: 1, record: { n: 0, folds: 0 } };
    const sizes = SMALL_BET_RAISE_SIZES.map((x) => ({
      to: 30 + x * 160,
      add: 30 + x * 160,
      his: x * 160,
    }));
    const priced = priceSmallBetRaise(at, range, nextCardEquities(range, hand, board), base, sizes);
    const top = Math.max(...priced.raises.map((r) => r.ev));
    expect(top).toBeGreaterThan(SMALL_BET_RAISE_MARGIN * at.pot);
    expect(top).toBeLessThan(priced.call);
    expect(bestSmallBetRaise(at, priced)).toBeNull();
    // red arm: compared with the fold alone, the same prices raise
    expect(bestSmallBetRaise(at, { ...priced, call: 0 })).not.toBeNull();
    // chips that weigh more near the money make every raise worth less
    const near = priceSmallBetRaise(
      { ...at, lossWeight: 1.5 },
      range,
      nextCardEquities(range, hand, board),
      base,
      sizes
    );
    near.raises.forEach((r, i) => expect(r.ev).toBeLessThan(priced.raises[i].ev));
  });

  it('C: a bettor who does not fold to a raise is not raised', () => {
    const s = spot({ cards: 'JcTc' });
    expect(ask(s, { [TOURNAMENT]: true }, folds(20, 2)).action).toBe('call');
    expect(smallBetRaiseFold(1, { n: 20, folds: 0 })).toBeLessThan(
      smallBetRaiseFold(1, { n: 0, folds: 0 })
    );
    expect(smallBetRaiseFold(1, { n: 20, folds: 20 })).toBeGreaterThan(
      smallBetRaiseFold(1, { n: 0, folds: 0 })
    );
  });

  it('D: outside its spot the decision is the one it was given', () => {
    const on = { [TOURNAMENT]: true, [CASH]: true };
    const same = (s: ReturnType<typeof spot>, name: string) => {
      const a = ask(s, {});
      const b = ask(s, on);
      expect(b.action, name).toBe(a.action);
      expect(b.amount, name).toBe(a.amount);
      expect(b.fires[MADE], name).toBeUndefined();
    };
    same(spot({ cards: 'JcTc', bet: 25 }), 'a bet under .10 of the pot');
    same(spot({ cards: 'JcTc', bet: 250 }), 'half the pot');
    same(spot({ cards: 'JcTc', stackBB: 12 }), 'a raise of 40% of the stack or more');
    same(spot({ cards: 'JcTc', stackBB: 5, jam: true }), 'an all-in');
    same(spot({ cards: 'JcTc', hero: 2 }), 'out of position');
    same(spot({ cards: 'KsKd' }), 'a strong hand');
    // the tournament option is silent in a cash game, and the cash option in a tournament
    const cash = toCash(spot({ cards: 'JcTc' }));
    expect(ask(cash, { [TOURNAMENT]: true }).action).toBe(ask(cash, {}).action);
    expect(ask(cash, { [CASH]: true }).fires.holdem_cash_small_bet_bluff_raise_made).toBe(1);
    expect(ask(spot({ cards: 'JcTc' }), { [CASH]: true }).action).toBe('call');
  });

  it('D: a maniac is not raised with the intention of folding', () => {
    const s = spot({ cards: 'JcTc' });
    const r = ask(s, { [TOURNAMENT]: true }, knowManiac);
    expect(r.fires[MADE]).toBeUndefined();
    expect(r.fires.holdem_small_bet_raise_maniac_stands_aside).toBe(1);
  });

  it('E: the range measure is unchanged for every reader that does not ask for more deals', () => {
    const vi = {
      isOmaha: false,
      holeCount: 2,
      isHiLo: false,
      isFixedLimit: false,
      isShortDeck: false,
    } as Parameters<typeof estimateRangeAdvantage>[3];
    const board = cards('Kh8h2c');
    const plain = estimateRangeAdvantage(board, [0.6, 1], [0.3, 0.9], vi)!;
    expect(plain.samples).toBeLessThanOrEqual(128);
    expect(plain).toEqual(PINNED);
    const more = estimateRangeAdvantage(board, [0.6, 1], [0.3, 0.9], vi, { samples: 4096 })!;
    expect(more.samples).toBeGreaterThan(3072);
    expect(more.standardError).toBeLessThan(plain.standardError / 4);
  });

  it('F: people alone, one curve that rises with the size, one error low; draws before the rest', () => {
    expect(TABLE.source).toMatch(/^people only/);
    const f = SMALL_BET_RAISE_SIZES.map((x) => smallBetRaiseFold(x, { n: 0, folds: 0 }));
    for (let i = 1; i < f.length; i++) expect(f[i]).toBeGreaterThan(f[i - 1]);
    expect(f[2]).toBeLessThan(TABLE.cells['.8 and more'].fold);
    expect(smallBetRaiseReraise()).toBeGreaterThan(TABLE.reraise.count / TABLE.reraise.n);
    const board = cards('KhQh2c3d');
    expect(drawTier(cards('5h4h'), board).tier).toBe(3);
    expect(drawTier(cards('JcTc'), board).tier).toBe(3);
    expect(drawTier(cards('Ac9s'), board).tier).toBe(1);
    expect(drawTier(cards('AcJs'), board).tier).toBe(2);
    expect(drawTier(cards('7c6d'), board).tier).toBe(1);
  });
});

/** The measure on main at aa69280cc9d, before it could be asked for more deals. */
const PINNED = {
  equity: 0.65625,
  standardError: 0.040875878000891305,
  samples: 128,
  advantage: true,
  disadvantage: false,
};
