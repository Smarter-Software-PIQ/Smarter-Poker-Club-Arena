/**
 * LAW: IN AN OMAHA TOURNAMENT THE PRICE OF A BIG WAGER READS THE BETTOR'S PUBLIC RECORD, BOTH WAYS, AND NOTHING ELSE
 * (option omahaTournamentFacingBetPriceReadsTheBettor, default OFF; PLO lane worker bettor28 for lead-28, 2026-12-27;
 * docs/horse-root-causes.d/omaha-tournament-facing-bet-price-read-nothing-about-the-bettor.md).
 *
 * The answer must be RIGHT, not "call more": against a bettor whose shown bets were strong the price folds, against one
 * who bets often and showed weak hands it calls, and with no record of him it is the price before.
 *
 * Every state is built by the real producer: HorseComplaintReplay.stateAt on the RECORDED public node of two hands of
 * 2026-12-27 (heads-up PLO4 Sit & Gos; the Horse's own cards; no person's cards), decided by HorseLogic.decide through
 * replayAt with the rules that are ON in production. The record is a packet built by the engine's own
 * buildHudPacket from counts typed here: the bettor is "p<seat>", nobody.
 */
import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it } from 'vitest';
import {
  COMPLAINT_SEEDS,
  replayAt,
  replayProfiles,
  stateAt,
  type ComplaintFixture,
} from './HorseComplaintReplay.js';
import { HorseMind } from './HorseMind.js';
import {
  OMAHA_BETTOR_READ_SHOWN_PRIOR,
  OMAHA_BETTOR_READ_TURN_SHOWN_WEIGHT,
  omahaTournamentBettorRead,
} from './HorseOmahaTournamentBettorRead.js';
import { buildHudPacket, clearDecisionHud, installDecisionHud } from './opponentHud/OpponentHud.js';
import { emptyHudProfile } from './opponentHud/OpponentHudProfile.js';
import { measureRelativeCost } from '../testing/relativeCost.js';

const OPTION = 'omahaTournamentFacingBetPriceReadsTheBettor';
/** The rules of this law's hands that are ON in production (switch rows of 2026-12-27). */
const LIVE = {
  omahaStrategyInTournaments: true,
  omahaTurnRiverRaiseNeedsNuts: true,
  omahaPricedRaiseNeverMakesNonNutRaise: true,
  omahaNoDrawRaiseOutOfPosition: true,
  omahaFacingBetEv: true,
  omahaPairedBoardFoldRespectsPrice: true,
  omahaCardImpact: true,
  omahaBareOverpairOopFlopCheck: true,
};
const ON = { ...LIVE, [OPTION]: true };

type Recorded = ComplaintFixture & { node: number };
const FIXTURES = JSON.parse(
  readFileSync(
    new URL('./anOmahaTournamentFacingBetPriceReadsTheBettor.fixture.json', import.meta.url),
    'utf8'
  )
) as Record<string, Recorded>;
/** 63551628: two pair, the turn, an all-in; recorded call. 63549499: a flush on a paired river at a 33% price; recorded fold. */
const CALLED = '63551628';
const FOLDED = '63549499';

const AT = Date.parse('2026-12-27T12:00:00Z');
type Counts = Record<string, [number, number]>;
/** The packet the engine would attach for a bettor with these lifetime counts ([chances, hits]). */
function install(hand: string, counts: Counts | null, family = 'plo4') {
  const st = stateOf(hand);
  if (counts === null) {
    clearDecisionHud();
    return;
  }
  const seat = st.gs.players.find((p) => p.seat !== st.hero.seat)!.seat;
  const profile = emptyHudProfile(`p${seat}`, family as 'plo4');
  profile.hands = 400;
  profile.recAt = AT;
  for (const [stat, c] of Object.entries(counts)) {
    profile.life[stat] = [...c];
    profile.rec[stat] = [...c];
  }
  installDecisionHud(buildHudPacket(family as 'plo4', [profile], {}, AT, st.pn.street as 'turn'));
}
const stateOf = (hand: string) => {
  const fx = JSON.parse(JSON.stringify(FIXTURES[hand])) as Recorded;
  return stateAt(fx, fx.actions.find((a) => a.ord === fx.node)!);
};
function run(hand: string, opts: Record<string, unknown>) {
  const st = stateOf(hand);
  const live = replayProfiles(st.pn.mode).find((p) => p.live)!;
  return replayAt(st, live, COMPLAINT_SEEDS, opts).kinds;
}
const N = COMPLAINT_SEEDS.length;

/** He bets nearly every time he can and what he showed after his bets was weak. */
const OFTEN_AND_WEAK: Counts = {
  't.betCk': [200, 150],
  'r.betCk': [200, 150],
  't.barrel': [100, 95],
  'r.barrel': [100, 95],
  'sd.strong.t': [40, 4],
  'sd.strong.r': [40, 4],
};
/** He bets rarely and every hand he showed after a bet was strong. */
const RARE_AND_STRONG: Counts = {
  't.betCk': [200, 20],
  'r.betCk': [200, 20],
  't.barrel': [100, 30],
  'r.barrel': [100, 30],
  'sd.strong.t': [40, 39],
  'sd.strong.r': [40, 39],
};

describe('omahaTournamentFacingBetPriceReadsTheBettor', () => {
  afterEach(() => {
    HorseMind.reset();
    clearDecisionHud();
  });

  it('law 1: both ways on recorded nodes: a strong bettor is folded to, a frequent weak one is called', () => {
    // the recorded call (two pair against a turn all-in) with no record, and against a bettor who showed strong
    install(CALLED, null);
    expect(run(CALLED, ON)).toEqual({ call: N });
    install(CALLED, RARE_AND_STRONG);
    expect(run(CALLED, LIVE)).toEqual({ call: N });
    expect(run(CALLED, ON)).toEqual({ fold: N });
    // the recorded fold (a flush on a paired river at a 33% price) with no record, and against a frequent weak bettor
    install(FOLDED, null);
    expect(run(FOLDED, ON)).toEqual({ fold: N });
    install(FOLDED, OFTEN_AND_WEAK);
    expect(run(FOLDED, LIVE)).toEqual({ fold: N });
    expect(run(FOLDED, ON)).toEqual({ call: N });
    // and each record leaves the other node where it was: the read does not just call more or fold more
    install(CALLED, OFTEN_AND_WEAK);
    expect(run(CALLED, ON)).toEqual({ call: N });
    install(FOLDED, RARE_AND_STRONG);
    expect(run(FOLDED, ON)).toEqual({ fold: N });
  }, 600_000);

  it('law 2: no record of him, a record of somebody else, or the option off: the decision before, exactly', () => {
    for (const hand of [CALLED, FOLDED]) {
      install(hand, null);
      const before = run(hand, LIVE);
      expect(run(hand, ON)).toEqual(before);
      // a packet that carries him with no counted chance and nothing shown
      install(hand, {});
      expect(run(hand, ON)).toEqual(before);
      // the packet attached with the option off (the cash readers stay silent in a tournament)
      for (const counts of [OFTEN_AND_WEAK, RARE_AND_STRONG]) {
        install(hand, counts);
        expect(run(hand, LIVE)).toEqual(before);
      }
      // a record of another game's family is not read
      install(hand, OFTEN_AND_WEAK, 'plo5');
      expect(run(hand, ON)).toEqual(before);
    }
  }, 600_000);

  it('law 3: the arithmetic: people exactly with no evidence, monotone both ways, the shown-hand bias corrected', () => {
    const river = { street: 'river' as const, valueShare: 0.2, priorBluff: 0.19 };
    const turn = { street: 'turn' as const, valueShare: 0.28, priorBluff: 0.22 };
    const none = { n: 0, hits: 0, k: 20, people: 0.35 };
    const noShown = { n: 0, strong: 0, people: 0.57 };
    // nothing counted: null (the price before)
    expect(omahaTournamentBettorRead(river, { rate: none, shown: noShown })).toBeNull();
    expect(omahaTournamentBettorRead(river, null)).toBeNull();
    // his rate equal to people's and nothing shown: null too
    expect(
      omahaTournamentBettorRead(river, {
        rate: { n: 100, hits: 35, k: 0, people: 0.35 },
        shown: noShown,
      })
    ).toBeNull();
    // more often than people: a wider value region and a larger non-value share; less often: both smaller
    const often = omahaTournamentBettorRead(river, {
      rate: { n: 200, hits: 140, k: 0, people: 0.35 },
      shown: noShown,
    })!;
    const rare = omahaTournamentBettorRead(river, {
      rate: { n: 200, hits: 20, k: 0, people: 0.35 },
      shown: noShown,
    })!;
    expect(often.g).toBe(2);
    expect(rare.g).toBe(0.5);
    expect(often.bluffShare).toBeGreaterThan(0.19);
    expect(rare.bluffShare).toBeLessThan(0.19);
    // the frequency says how many hands he bets, not which: the value region is not moved
    expect(often.valueShare).toBe(0.2);
    expect(rare.valueShare).toBe(0.2);
    // what he showed overrides how often he bets as it grows: frequent, but 39 of 40 shown strong
    const frequentButStrong = omahaTournamentBettorRead(river, {
      rate: { n: 200, hits: 140, k: 0, people: 0.35 },
      shown: { n: 40, strong: 39, people: 0.57 },
    })!;
    expect(frequentButStrong.bluffShare).toBeLessThan(0.19);
    expect(frequentButStrong.shownWeight).toBeCloseTo(
      40 / (40 + OMAHA_BETTOR_READ_SHOWN_PRIOR),
      12
    );
    // exactly people's strong share shown: the shown part is people's non-value share
    const likePeople = omahaTournamentBettorRead(river, {
      rate: none,
      shown: { n: 100, strong: 57, people: 0.57 },
    })!;
    expect(likePeople.bluffShare).toBeCloseTo(0.19, 12);
    // the bias: the same shown hands weigh half as many on the turn as on the river
    const shown = { n: 20, strong: 20, people: 0.5 };
    const onTurn = omahaTournamentBettorRead(turn, { rate: none, shown })!;
    const onRiver = omahaTournamentBettorRead(river, { rate: none, shown })!;
    expect(onTurn.shownWeight).toBeCloseTo(
      (20 * OMAHA_BETTOR_READ_TURN_SHOWN_WEIGHT) /
        (20 * OMAHA_BETTOR_READ_TURN_SHOWN_WEIGHT + OMAHA_BETTOR_READ_SHOWN_PRIOR),
      12
    );
    expect(onTurn.shownWeight).toBeLessThan(onRiver.shownWeight);
    // one shown hand cannot flip a price by itself: its weight is 1 in 9
    const one = omahaTournamentBettorRead(river, {
      rate: none,
      shown: { n: 1, strong: 0, people: 0.57 },
    })!;
    expect(one.shownWeight).toBeCloseTo(1 / 9, 12);
  });

  it('cost: the option on costs at most 3 times the same decisions off (relative cost)', () => {
    const spots = [CALLED, FOLDED].map((hand) => {
      const st = stateOf(hand);
      return { st, live: replayProfiles(st.pn.mode).find((p) => p.live)! };
    });
    install(CALLED, OFTEN_AND_WEAK);
    const seeds = COMPLAINT_SEEDS.slice(0, 3);
    const cost = measureRelativeCost(
      () => spots.forEach(({ st, live }) => replayAt(st, live, seeds, ON)),
      () => spots.forEach(({ st, live }) => replayAt(st, live, seeds, LIVE)),
      { warmupRounds: 2, rounds: 9 }
    );
    console.info(`[${OPTION} on / off] ratio ${cost.ratio.toFixed(2)}`);
    expect(cost.ratio).toBeLessThan(3);
  }, 300_000);
});
