/**
 * LAW: AN NLH TOURNAMENT ALL-IN AT A PAY JUMP IS PRICED AGAINST THE OPPONENT IN THE HAND
 * (holdemTournamentAllInIsPricedOnOpponentPrizeEquity, default OFF; PLO lead-17 worker nlh-icm, 2026-12-10).
 *
 * AUDIT2 (nlh-phase2, 2026-12-10) measured Horses calling jams at pay-jump stages at about the chip frequency: the
 * call against a lone jam and the open jam read the chip Nash tables, and icmRisk priced its risk against the largest
 * stack in the whole field. With the option on, the call and the open jam read the Malmuth-Harville bubble factor
 * between the Horse and the opponent actually in the hand (IcmModel.pairwiseBubbleFactor on the context's stacks and
 * payouts), so a covered stack tightens, a covering stack keeps its pressure, and a short stack still jams because the
 * open jam values its fold after one orbit of forced bets.
 *
 * Holds: (1) the factor is the pairwise one against THAT opponent, null when the option is off, at chip stages and
 * in satellites; (2) a covered big blind facing a covering jam on the bubble calls less with the option on; (3) the
 * covering Horse's factor is smaller than the covered Horse's; (4) a 6bb first-in stack on the bubble jams exactly as
 * with the option off; (5) far from the money every decision is identical on and off; (6) off is identical to unset.
 */
import { describe, expect, it } from 'vitest';
import {
  OPPONENT_PRIZE_EQUITY_MIN_FACTOR,
  opponentPayJumpFactor,
  withOpponentPrizeEquity,
} from './HorseLogic.js';
import { pairwiseBubbleFactor, withIcmBustPaysPlace } from './IcmModel.js';
import {
  CALL_STACKS,
  NO_BOUNTY,
  buildSpot,
  callSpot,
  decideSeeds,
  repositoryPayoutLadder,
  share,
  uid,
  type SpotSpec,
} from './AShortStackJamPricesThePayJump.test-support.js';

const OPT = 'holdemTournamentAllInIsPricedOnOpponentPrizeEquity';
/** The live base the option rides on (production switch rows, 2026-12-10). */
const BASE = { holdemTournamentAllInCallIsPriced: true, icmBustPaysPlace: true } as const;
const ON = { ...BASE, [OPT]: true } as const;
const PAYOUT = repositoryPayoutLadder(86);
/** Five players at other tables, one of them the biggest stack in the field. */
const REMOTE = [900_000, 30_000, 25_000, 41_000, 22_000];

/** The bubble: 14 left, 13 paid, out of the money; the table's stacks plus the remote ones. */
function bubble(stacks: Record<number, number>, extra: Record<string, unknown> = {}) {
  const byUser: Record<string, number> = {};
  for (const [s, v] of Object.entries(stacks)) byUser[uid(Number(s))] = v;
  REMOTE.forEach((v, i) => (byUser[`remote-${i}`] = v));
  return {
    ...NO_BOUNTY,
    playersLeft: Object.keys(stacks).length + REMOTE.length,
    spotsPaid: 13,
    inMoney: false,
    finalTable: false,
    nearBubble: true,
    payoutPct: PAYOUT,
    stacks: [...Object.values(stacks), ...REMOTE].sort((a, b) => b - a),
    stackByUser: byUser,
    ...extra,
  };
}
const COVERED = { ...CALL_STACKS, 6: 300_000, 9: 60_000 };
const COVERING = { ...CALL_STACKS, 6: 60_000, 9: 300_000 };
const covered = (hand: string, extra: Record<string, unknown> = {}): SpotSpec =>
  callSpot(hand, { stacks: COVERED, tournament: bubble(COVERED, extra) });
const factorOf = (spec: SpotSpec, on: boolean) => {
  const { gs, hero } = buildSpot(spec);
  const jammer = gs.players.find((p) => p.seat === spec.jammer)!;
  return withIcmBustPaysPlace(true, () =>
    withOpponentPrizeEquity(on, () =>
      opponentPayJumpFactor(
        gs,
        hero.user_id,
        hero.stack + hero.bet,
        { userId: jammer.user_id, chips: jammer.stack + jammer.bet },
        Math.min(hero.stack + hero.bet, jammer.stack + jammer.bet)
      )
    )
  );
};
const HANDS = ['A9o', 'KTo', 'QJs', 'A5o', 'K9s', 'JTs', '66', 'A2s', 'KJo', '55', 'Q9s', 'A7o'];
const callsOf = (spec: (h: string) => SpotSpec, opts: Record<string, unknown>) =>
  HANDS.reduce((n, h) => n + share(decideSeeds(spec(h), 4, opts), 'call') * 4, 0);

describe('LAW: an NLH tournament all-in at a pay jump is priced against the opponent in the hand', () => {
  it('the factor is the pairwise Malmuth-Harville factor against THAT opponent, and only with the option on', () => {
    const spec = covered('A9o');
    const f = factorOf(spec, true);
    expect(f).not.toBeNull();
    expect(f!).toBeGreaterThanOrEqual(OPPONENT_PRIZE_EQUITY_MIN_FACTOR);
    // the same number straight from IcmModel on the context's vector, hero and the jammer placed by identity, each
    // at the chips it holds now (the big blind's dead ante is in the pot)
    const { gs, hero } = buildSpot(spec);
    const jammer = gs.players.find((p) => p.seat === 6)!;
    const stacks = bubble(COVERED).stacks.slice();
    const heroIdx = stacks.indexOf(60_000);
    const jamIdx = stacks.indexOf(300_000);
    const heroNow = hero.stack + hero.bet;
    stacks[heroIdx] = heroNow;
    stacks[jamIdx] = jammer.stack + jammer.bet;
    const direct = withIcmBustPaysPlace(true, () =>
      pairwiseBubbleFactor(stacks, PAYOUT, heroIdx, jamIdx, heroNow, uid(9))
    );
    expect(f!).toBeCloseTo(direct, 9);
    // off: nothing is read
    expect(factorOf(spec, false)).toBeNull();
  });

  it('a covering Horse reads a smaller factor than a covered one (pressure stays with the covering stack)', () => {
    const coveredF = factorOf(covered('A9o'), true)!;
    const coveringSpec = callSpot('A9o', { stacks: COVERING, tournament: bubble(COVERING) });
    const coveringF = factorOf(coveringSpec, true) ?? 1;
    expect(coveringF).toBeLessThan(coveredF);
  });

  it('a covered big blind facing a covering jam on the bubble calls less with the option on', () => {
    const off = callsOf((h) => covered(h), BASE);
    const on = callsOf((h) => covered(h), ON);
    expect(off).toBeGreaterThan(0);
    expect(on).toBeLessThan(off);
  });

  it('a short first-in stack near the bubble jams exactly as with the option off: its fold pays an orbit of blinds', () => {
    // 18 left, 13 paid (1.38x): the cutoff has 6bb and the deepest stack behind covers it
    const remote = [900_000, 80_000, 95_000, 70_000, 60_000, 85_000, 75_000, 66_000, 90_000];
    const stacks = {
      1: 74_332,
      2: 69_856,
      3: 310_173,
      4: 126_232,
      5: 124_308,
      6: 36_000,
      7: 191_640,
      8: 38_469,
      9: 342_381,
    };
    const byUser: Record<string, number> = {};
    for (const [s, v] of Object.entries(stacks)) byUser[uid(Number(s))] = v;
    remote.forEach((v, i) => (byUser[`remote-${i}`] = v));
    const t = {
      ...bubble(stacks),
      playersLeft: 18,
      stacks: [...Object.values(stacks), ...remote].sort((a, b) => b - a),
      stackByUser: byUser,
    };
    for (const hand of ['K7o', 'Q8s', 'A2o', '44', 'J9s', 'T8o', '96s', 'K2s']) {
      const spec: SpotSpec = { stacks, hand, tournament: t };
      expect(decideSeeds(spec, 4, ON), hand).toEqual(decideSeeds(spec, 4, BASE));
    }
    // the orbit's forced bets are what keeps it jamming: the same jam priced with a free fold reads a factor over 1.05
    const { gs, hero } = buildSpot({ stacks, hand: 'K7o', tournament: t });
    const deep = gs.players.find((p) => p.seat === 9)!;
    const read = (foldCost: number) =>
      withIcmBustPaysPlace(true, () =>
        withOpponentPrizeEquity(true, () =>
          opponentPayJumpFactor(
            gs,
            hero.user_id,
            hero.stack + hero.bet,
            { userId: deep.user_id, chips: deep.stack + deep.bet },
            hero.stack + hero.bet,
            foldCost
          )
        )
      );
    expect(read(0)!).toBeGreaterThan(OPPONENT_PRIZE_EQUITY_MIN_FACTOR);
    expect(read(2.5 * 6000)).toBeNull();
  });

  it('far from the money (60 left, 13 paid) every decision is identical on and off and no factor is read', () => {
    const far = (h: string) => covered(h, { playersLeft: 60, nearBubble: false });
    for (const hand of HANDS)
      expect(decideSeeds(far(hand), 3, ON), hand).toEqual(decideSeeds(far(hand), 3, BASE));
    expect(factorOf(far('A9o'), true)).toBeNull();
  });

  it('a satellite is not read (nlh-sat owns it)', () => {
    expect(factorOf(covered('A9o', { satellite: true }), true)).toBeNull();
  });

  it('off is identical to unset', () => {
    for (const hand of HANDS.slice(0, 6))
      expect(decideSeeds(covered(hand), 3, { ...BASE, [OPT]: false })).toEqual(
        decideSeeds(covered(hand), 3, BASE)
      );
  });
});
