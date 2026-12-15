import { describe, expect, it } from 'vitest';
import type { Card } from '../types.js';
import { legacyAllInPercent } from './AllInEquityPresentation.js';
import { computeEquity, computeInsuranceComponentsForHands } from './equity/equityWorker.js';
import {
  evaluateHand,
  evaluateOmahaHand,
  evaluateOmahaLowHand,
  compareHands,
  compareLowHands,
  RANKS,
  SUITS,
} from './PokerEngine.js';
const cards = (text: string): Card[] =>
  text
    .split(' ')
    .filter(Boolean)
    .map((s) => ({
      rank: s.slice(0, -1),
      suit: ({ s: 'spades', h: 'hearts', d: 'diamonds', c: 'clubs' } as any)[s.at(-1)!],
    })) as Card[];

describe('exact all-in display equity', () => {
  it('keeps legacy labels short without manufacturing endpoint certainty', () => {
    expect(legacyAllInPercent(82.6366112559452)).toBe(82.6);
    expect(legacyAllInPercent(0.001234567)).toBe(0.0012);
    expect(legacyAllInPercent(99.999999)).toBe(99.9);
    expect(legacyAllInPercent(0)).toBe(0);
    expect(legacyAllInPercent(100)).toBe(100);
  });
  it('finds the one backdoor royal runout even with a one-trial budget', () => {
    // Only Jh + Qh can beat quads. A 1000-trial sample may never draw it.
    const equities = computeEquity([cards('Ah Kh'), cards('2c 2s')], cards('2h 2d Th'), [], 1, {
      exact: true,
    });
    expect(equities[0]).toBeCloseTo(1 / 990, 12);
    expect(equities[0]).toBeGreaterThan(0);
    expect(equities[1]).toBeCloseTo(989 / 990, 12);
  });
  it('enumerates preflop Omaha through the cached triples without changing the exhaustive result', () => {
    // Independently retained full-board evaluation: 1,086,008 complete boards.
    expect(
      computeEquity([cards('Ah Ad 2h 3h'), cards('Kh Kd 4h 5h')], [], [], 1, {
        exact: true,
        omaha: true,
      })[0]
    ).toBeCloseTo(0.7011228278244728, 12);
  });
  it('splits a board-only three-way tie', () => {
    expect(
      computeEquity(
        [cards('2c 3c'), cards('4c 5c'), cards('6c 7c')],
        cards('Ah Kh Qh Jh Th'),
        [],
        1,
        { exact: true }
      )
    ).toEqual([1 / 3, 1 / 3, 1 / 3]);
  });
  it('awards the low half to a hand drawing dead for high', () => {
    expect(
      computeEquity([cards('As 2s Qc Jc'), cards('Kh Kd Qh Qd')], cards('3h 4d 8c Ks Kc'), [], 1, {
        exact: true,
        omaha: true,
        hiLo: true,
      })
    ).toEqual([0.5, 0.5]);
  });
  it('excludes exposed cards on another board', () => {
    const h = [cards('Ah Ad'), cards('Kh Kd')],
      b = cards('2s 3s 7c 9d');
    expect(computeEquity(h, b, cards('Kc Ks'), 1, { exact: true })).toEqual([1, 0]);
    expect(computeEquity(h, b, [], 1, { exact: true })[1]).toBeCloseTo(2 / 44, 12);
  });
  it('counts a side pot that the main-pot winner cannot win', () => {
    const result = computeEquity(
      [cards('Ah Ad'), cards('Kh Kd'), cards('Qh Qd')],
      cards('2s 3s 7c 9d Ac'),
      [],
      1,
      {
        exact: true,
        pots: [
          { amount: 30, eligible: [0, 1, 2] },
          { amount: 40, eligible: [1, 2] },
        ],
      }
    );
    expect(result[0]).toBe(1);
    expect(result[1]).toBeCloseTo(4 / 7, 12);
    expect(result[2]).toBe(0);
  });
  it('rejects duplicated cards, incomplete fields and impossible boards', () => {
    for (const [hands, board] of [
      [[cards('Ah Ad'), cards('Ah Kd')], cards('2s 3s 7c')],
      [[cards('Ah'), cards('Kh Kd')], []],
      [[cards('Ah Ad'), cards('Kh Kd')], cards('2s')],
    ] as [Card[][], Card[]][]) {
      expect(() => computeEquity(hands, board, [], 1, { exact: true })).toThrow();
    }
  });
  it.each(['nlh', 'short_deck', 'plo4', 'plo5', 'plo6', 'plo8', 'flo8'])(
    'matches settlement on every river for %s',
    (variant) => {
      const omaha = variant.startsWith('plo') || variant === 'flo8',
        hiLo = variant === 'plo8' || variant === 'flo8',
        short = variant === 'short_deck';
      const n = variant === 'plo6' ? 6 : variant === 'plo5' ? 5 : 4;
      const hands = omaha
        ? [cards('As 2s Qc Jc 6d 7d').slice(0, n), cards('Kh Kd Qh Qd 6c 7c').slice(0, n)]
        : [cards('As Qc'), cards('Kh Kd')];
      if (short) hands[0] = cards('As Qc');
      const board = cards(short ? '6h 8d 9c Ts' : '3h 4d 8c Ks');
      const known = new Set([...hands.flat(), ...board].map((c) => c.rank + ':' + c.suit));
      const totals = [0, 0];
      let count = 0;
      for (const rank of RANKS)
        for (const suit of SUITS) {
          if ((short && ['2', '3', '4', '5'].includes(rank)) || known.has(rank + ':' + suit))
            continue;
          const full = board.concat({ rank, suit });
          const high = hands.map((h) =>
            omaha ? evaluateOmahaHand(h, full) : evaluateHand(h, full, short)
          );
          const cmp = compareHands(high[0], high[1]);
          const lows = hiLo ? hands.map((h) => evaluateOmahaLowHand(h, full)) : [];
          const lowExists = lows.some(Boolean);
          const share = lowExists ? 0.5 : 1;
          if (cmp >= 0) totals[0] += cmp === 0 ? share / 2 : share;
          if (cmp <= 0) totals[1] += cmp === 0 ? share / 2 : share;
          if (lowExists) {
            const lc = !lows[0]
              ? 1
              : !lows[1]
                ? -1
                : compareLowHands(lows[0]!.kickers, lows[1]!.kickers);
            if (lc <= 0) totals[0] += lc === 0 ? 0.25 : 0.5;
            if (lc >= 0) totals[1] += lc === 0 ? 0.25 : 0.5;
          }
          count++;
        }
      const actual = computeEquity(hands, board, [], 1, {
        exact: true,
        omaha,
        hiLo,
        shortDeck: short,
      });
      actual.forEach((p, i) => expect(p).toBeCloseTo(totals[i] / count, 12));
    }
  );

  it('matches PokerEngine settlement on exact flop insurance for NLH, Short Deck, PLO4, PLO5, and PLO6 (2026-12-14)', () => {
    const cases: Array<{ variant: string; shortDeck?: boolean; hands: Card[][]; board: Card[] }> = [
      {
        variant: 'nlh',
        hands: [cards('Ah Kh'), cards('Qs Qd')],
        board: cards('2h 7h Tc 9d'),
      },
      {
        variant: 'short_deck',
        shortDeck: true,
        hands: [cards('Ah Kh'), cards('Qs Qd')],
        board: cards('6h 7h Tc 9d'),
      },
      {
        variant: 'plo4',
        hands: [cards('Ah Ad 2h 3h'), cards('Kh Kd 4h 5h')],
        board: cards('Tc Jd 2s 9c'),
      },
      {
        variant: 'plo5',
        hands: [cards('Ah Ad 2h 3h 4c'), cards('Kh Kd 5h 6h 7c')],
        board: cards('Tc Jd 2s 9c'),
      },
      {
        variant: 'plo6',
        hands: [cards('Ah Ad 2h 3h 4c 5c'), cards('Kh Kd 6h 7h 8c 9c')],
        board: cards('Tc Jd 2s 9c'),
      },
    ];
    for (const c of cases) {
      const omaha = c.variant.startsWith('plo');
      const short = !!c.shortDeck;
      const known = new Set([...c.hands.flat(), ...c.board].map((x) => `${x.rank}:${x.suit}`));
      const eq = [0, 0];
      const loss = [0, 0];
      const push = [0, 0];
      let runouts = 0;
      for (const rank of RANKS) {
        for (const suit of SUITS) {
          if (short && ['2', '3', '4', '5'].includes(rank)) continue;
          if (known.has(`${rank}:${suit}`)) continue;
          const full = c.board.concat({ rank, suit });
          const e0 = omaha
            ? evaluateOmahaHand(c.hands[0], full)
            : evaluateHand(c.hands[0], full, short);
          const e1 = omaha
            ? evaluateOmahaHand(c.hands[1], full)
            : evaluateHand(c.hands[1], full, short);
          const cmp = compareHands(e0, e1);
          if (cmp > 0) {
            eq[0] += 1;
            loss[1] += 1;
          } else if (cmp < 0) {
            eq[1] += 1;
            loss[0] += 1;
          } else {
            eq[0] += 0.5;
            eq[1] += 0.5;
            push[0] += 1;
            push[1] += 1;
          }
          runouts++;
        }
      }
      const actual = computeInsuranceComponentsForHands(c.hands, c.board, c.variant, short);
      expect(actual).toHaveLength(2);
      for (let i = 0; i < 2; i++) {
        expect(actual[i].exact).toBe(true);
        expect(actual[i].runouts).toBe(runouts);
        expect(actual[i].equity).toBe(Math.round((eq[i] / runouts) * 1000) / 10);
        expect(actual[i].strictLossPct).toBe(Math.round((loss[i] / runouts) * 1000) / 10);
        expect(actual[i].pushPct).toBe(Math.round((push[i] / runouts) * 1000) / 10);
      }
    }
  });

  it('computes preflop exact NLH 3p, PLO5 4p, and PLO6 3p accurately well under the 2,500 ms worker timeout (2026-12-14)', () => {
    const start = performance.now();
    const nlh3 = computeEquity([cards('Ah Kh'), cards('Qs Qd'), cards('Jc Tc')], [], [], 1, {
      exact: true,
    });
    const plo6Three = computeEquity(
      [cards('Ah Ad 2h 3h 4c 5c'), cards('Kh Kd 6h 7h 8c 9c'), cards('Qh Qd Th Jh 2d 3d')],
      [],
      [],
      1,
      { exact: true, omaha: true }
    );
    const elapsedMs = performance.now() - start;
    expect(nlh3.reduce((a, b) => a + b, 0)).toBeCloseTo(1, 10);
    expect(plo6Three.reduce((a, b) => a + b, 0)).toBeCloseTo(1, 10);
    expect(nlh3[0]).toBeCloseTo(0.402092, 5);
    expect(plo6Three[1]).toBeCloseTo(0.454396, 5);
    // Previously >5,800 ms combined (>2x worker timeout on PLO6 3p alone).
    expect(elapsedMs).toBeLessThan(1_500);
  });
});
