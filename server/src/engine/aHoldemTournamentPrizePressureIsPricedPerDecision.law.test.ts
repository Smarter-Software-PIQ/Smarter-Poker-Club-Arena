/**
 * LAW: AN NLH MTT STACK-OFF IS PRICED ON PRIZES, PER DECISION, CONTINUOUSLY
 * (holdemTournamentPrizePressureIsPricedPerDecision, default OFF; lane lead-18 worker trn-prize, 2026-12-10; owner
 * order 2026-12-10 5:14 PM Chicago: Horses aware of the bubble, including when it is getting close, and of the goal
 * of making the money).
 *
 * trn-bubble measured first-in jams near the bubble losing prize equity while the engine's prize reads were steps
 * against the wrong stack. With the option on, a decision that puts the stack at risk is priced in Malmuth-Harville
 * prize equity on the real field (HorseHoldemTournamentPrizePrice) against the players in the hand and still to act.
 *
 * Holds: (1) off is identical to unset and reads nothing; (2) on the stone bubble a 10bb stack's thin first-in jams
 * are stopped and each stop is a prize loss beyond the margin that chips alone do not explain; (3) the prize-only
 * premium of the same jam is continuous in the distance to the money: it shrinks as the field moves away, with no
 * step; (4) three times the paid places from the money every decision is identical on and off; (5) a 3bb stack
 * that cannot fold into the money keeps jamming; (6) late registration or re-entry open: identical; (7) a
 * satellite: identical; (8) a covering stack's first-in jams are not reduced, and a covered caller reads a bubble
 * factor over 1 against it; (9) with holdemTournamentAllInIsPricedOnOpponentPrizeEquity on, the call against an
 * all-in is not priced here; (10) the forced bets to the next pay jump are counted to the next HIGHER payout in the
 * money.
 */
import { describe, expect, it } from 'vitest';
import { prizePriceLastVerdict, prizePriceReadCount } from './HorseLogic.js';
import {
  runwayCostChips,
  PRIZE_PRICE_BUSTS_PER_TABLE_HAND,
} from './HorseHoldemTournamentPrizePrice.js';
import {
  CALL_STACKS,
  NO_BOUNTY,
  callSpot,
  decideSeeds,
  repositoryPayoutLadder,
  uid,
  type SpotSpec,
} from './AShortStackJamPricesThePayJump.test-support.js';

const OPT = 'holdemTournamentPrizePressureIsPricedPerDecision';
/** The live base the option rides on (production switch rows, 2026-12-10). */
const BASE = { holdemTournamentAllInCallIsPriced: true, icmBustPaysPlace: true } as const;
const ON = { ...BASE, [OPT]: true } as const;
const PAYOUT = repositoryPayoutLadder(86);
const TABLE = {
  1: 74_332,
  2: 69_856,
  3: 310_173,
  4: 126_232,
  5: 124_308,
  7: 191_640,
  8: 38_469,
  9: 342_381,
};

/** 13 paid; the table plus remote players at 90,000-ish up to `left`. */
function field(stacks: Record<number, number>, left: number, extra: Record<string, unknown> = {}) {
  const byUser: Record<string, number> = {};
  for (const [s, v] of Object.entries(stacks)) byUser[uid(Number(s))] = v;
  const remote: number[] = [];
  for (let i = 0; i < left - Object.keys(stacks).length; i++) remote.push(90_000 + i * 7);
  remote.forEach((v, i) => (byUser[`remote-${i}`] = v));
  return {
    ...NO_BOUNTY,
    playersLeft: left,
    spotsPaid: 13,
    inMoney: false,
    finalTable: false,
    nearBubble: left <= 15,
    seatsPerTable: 9,
    payoutPct: PAYOUT,
    stacks: [...Object.values(stacks), ...remote].sort((a, b) => b - a),
    stackByUser: byUser,
    ...extra,
  };
}
const firstIn = (
  heroChips: number,
  hand: string,
  left: number,
  extra: Record<string, unknown> = {}
): SpotSpec => {
  const stacks = { ...TABLE, 6: heroChips };
  return { stacks, hand, tournament: field(stacks, left, extra) };
};
const HANDS = ['A2o', 'K9o', 'Q8s', '55', 'JTo', 'A9o', '87s', 'K4s', 'T9o', '22', 'A5s', 'QTo'];
const actionOf = (spec: SpotSpec, opts: Record<string, unknown>) =>
  decideSeeds(spec, 2, opts)[0]!.split(':')[0]!;
const verdictOf = (spec: SpotSpec) => {
  const before = prizePriceReadCount();
  const action = actionOf(spec, ON);
  return { action, verdict: prizePriceReadCount() > before ? prizePriceLastVerdict() : null };
};

describe('LAW: an NLH MTT stack-off is priced on prizes, per decision, continuously', () => {
  it('off is identical to unset and reads nothing', () => {
    const before = prizePriceReadCount();
    for (const hand of HANDS.slice(0, 6)) {
      const spec = firstIn(60_000, hand, 14);
      expect(decideSeeds(spec, 2, { ...BASE, [OPT]: false })).toEqual(decideSeeds(spec, 2, BASE));
    }
    expect(prizePriceReadCount()).toBe(before);
  });

  it('on the stone bubble a 10bb stack stops thin first-in jams, each a prize loss chips do not explain', () => {
    let stops = 0;
    for (const hand of HANDS) {
      const spec = firstIn(60_000, hand, 14);
      const off = actionOf(spec, BASE);
      const { action, verdict } = verdictOf(spec);
      if (off === 'all_in' && action === 'fold') {
        stops++;
        expect(verdict!.verdict).toBe('stop');
        expect(verdict!.psi).toBeLessThan(-verdict!.margin);
        expect(verdict!.psi - verdict!.slope * verdict!.chipDiff).toBeLessThan(-verdict!.margin);
      }
      // never the other way: a 10bb stack that is covered adds no jam
      expect(off === 'fold' && action === 'all_in').toBe(false);
    }
    expect(stops).toBeGreaterThan(0);
  });

  it('the prize-only premium shrinks continuously with the distance to the money (no step)', () => {
    const premium = (left: number) => {
      const { verdict } = verdictOf(firstIn(60_000, 'K9o', left));
      return verdict!.psi - verdict!.slope * verdict!.chipDiff;
    };
    const p = [14, 15, 16, 18, 21, 25].map(premium);
    for (let i = 1; i < p.length; i++) expect(p[i]!).toBeGreaterThan(p[i - 1]!);
    expect(p[0]!).toBeLessThan(0);
  });

  it('three times the paid places from the money every decision is identical on and off', () => {
    for (const hand of HANDS)
      for (const chips of [18_000, 60_000, 120_000]) {
        const spec = firstIn(chips, hand, 39);
        expect(decideSeeds(spec, 2, ON), `${hand} ${chips}`).toEqual(decideSeeds(spec, 2, BASE));
      }
  });

  it('a 3bb stack that cannot fold into the money keeps jamming', () => {
    for (const hand of HANDS) {
      const spec = firstIn(18_000, hand, 30);
      expect(decideSeeds(spec, 2, ON), hand).toEqual(decideSeeds(spec, 2, BASE));
    }
  });

  it('late registration or re-entry open, or a satellite: identical on the bubble', () => {
    for (const extra of [
      { lateRegistrationOpen: true },
      { reentryOpen: true },
      { satellite: true, satelliteSeats: 13 },
    ])
      for (const hand of HANDS.slice(0, 6)) {
        const spec = firstIn(60_000, hand, 14, extra);
        expect(decideSeeds(spec, 2, ON), `${hand} ${JSON.stringify(extra)}`).toEqual(
          decideSeeds(spec, 2, BASE)
        );
      }
  });

  it("a covering stack's first-in jams are not reduced on the bubble", () => {
    let off = 0;
    let on = 0;
    for (const hand of [...HANDS, '96s', 'J7o', 'Q5s', '84s', 'K2o', 'T7s']) {
      // the hero covers every player still in the hand (seats 7-9 short, folded before)
      const stacks = { ...TABLE, 6: 400_000, 7: 40_000, 8: 38_469, 9: 52_000 };
      const spec = { stacks, hand, tournament: field(stacks, 14) };
      off += actionOf(spec, BASE) === 'all_in' ? 1 : 0;
      on += actionOf(spec, ON) === 'all_in' ? 1 : 0;
    }
    expect(on).toBeGreaterThanOrEqual(off);
  });

  it('with holdemTournamentAllInIsPricedOnOpponentPrizeEquity on, the call against an all-in is not priced here', () => {
    const stacks = { ...CALL_STACKS, 6: 300_000, 9: 60_000 };
    const before = prizePriceReadCount();
    for (const hand of ['A9o', 'KTo', '66']) {
      const spec = callSpot(hand, { stacks, tournament: field(stacks, 14) });
      decideSeeds(spec, 2, { ...ON, holdemTournamentAllInIsPricedOnOpponentPrizeEquity: true });
    }
    expect(prizePriceReadCount()).toBe(before);
  });

  it('the forced bets run to the money outside it and to the next higher payout inside it', () => {
    const base = {
      seatsPerTable: 9,
      tablePlayers: 9,
      smallBlind: 500,
      bigBlind: 1000,
      anteChipsPerHand: 1000,
    };
    const perHand = 2500 / 9;
    // 30 left, 13 paid: 17 busts over 4 tables
    expect(
      runwayCostChips({ ...base, playersLeft: 30, spotsPaid: 13, payoutPct: PAYOUT })
    ).toBeCloseTo((17 / (PRIZE_PRICE_BUSTS_PER_TABLE_HAND * 4)) * perHand, 6);
    // in the money on a ladder whose last three places pay the same: three busts to the next higher payout
    const flat = [40, 25, 15, 5, 5, 5, 5];
    expect(runwayCostChips({ ...base, playersLeft: 7, spotsPaid: 7, payoutPct: flat })).toBeCloseTo(
      (4 / PRIZE_PRICE_BUSTS_PER_TABLE_HAND) * perHand,
      6
    );
  });
});
