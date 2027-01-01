/**
 * LAW: IN AN OMAHA TOURNAMENT A BET THAT CAME FROM A DICE ROLL IS MADE ONLY AT THE OPPONENT'S FOLD RATE, AND A VALUE BET IS
 * NEVER ASKED (option omahaTournamentHeadsUpBetNeedsHisFoldRate, default OFF; PLO lane worker bettor28 for lead-28,
 * 2026-12-27; docs/horse-root-causes.d/omaha-tournament-bluffs-were-a-table-and-a-dice-roll.md).
 *
 * Every state is built by the real producer: HorseComplaintReplay.stateAt on the RECORDED public node of two hands of
 * 2026-12-27 (heads-up PLO4 Sit & Gos; the Horse's own cards; no person's cards), decided by HorseLogic.decide through
 * replayAt with the rules that are ON in production. The opponent's record is a packet built by the engine's own
 * buildHudPacket from counts typed here: he is "p<seat>", nobody.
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
  OMAHA_HEADS_UP_BET_MARGIN,
  omahaHeadsUpBetFoldRate,
  omahaHeadsUpBetPrice,
} from './HorseOmahaHeadsUpBetNeedsHisFoldRate.js';
import { buildHudPacket, clearDecisionHud, installDecisionHud } from './opponentHud/OpponentHud.js';
import { emptyHudProfile } from './opponentHud/OpponentHudProfile.js';
import { measureRelativeCost } from '../testing/relativeCost.js';

const OPTION = 'omahaTournamentHeadsUpBetNeedsHisFoldRate';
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
const load = (file: string) =>
  JSON.parse(readFileSync(new URL(file, import.meta.url), 'utf8')) as Record<string, Recorded>;
const FIXTURES = load('./anOmahaTournamentHeadsUpBetNeedsHisFoldRate.fixture.json');
const REPAIR_1A = load('./theOmahaTournamentRulesHoldAfterTheFlop.fixture.json');

const stateOf = (fx0: Recorded) => {
  const fx = JSON.parse(JSON.stringify(fx0)) as Recorded;
  return stateAt(fx, fx.actions.find((a) => a.ord === fx.node)!);
};
function run(fx: Recorded, opts: Record<string, unknown>) {
  const st = stateOf(fx);
  const live = replayProfiles(st.pn.mode).find((p) => p.live)!;
  const r = replayAt(st, live, COMPLAINT_SEEDS, opts);
  return { kinds: r.kinds, sizesBb: r.sizesBb };
}
const AT = Date.parse('2026-12-27T12:00:00Z');
type Counts = Record<string, [number, number]>;
function install(fx: Recorded, counts: Counts | null) {
  if (counts === null) {
    clearDecisionHud();
    return;
  }
  const st = stateOf(fx);
  const seat = st.gs.players.find((p) => p.seat !== st.hero.seat)!.seat;
  const profile = emptyHudProfile(`p${seat}`, 'plo4');
  profile.hands = 400;
  profile.recAt = AT;
  for (const [stat, c] of Object.entries(counts)) {
    profile.life[stat] = [...c];
    profile.rec[stat] = [...c];
  }
  installDecisionHud(buildHudPacket('plo4', [profile], {}, AT, st.pn.street as 'turn'));
}
const wagers = (kinds: Record<string, number>) => (kinds.raise ?? 0) + (kinds.jam ?? 0);
const N = COMPLAINT_SEEDS.length;

/** He folds one answer in twenty to a bet on the turn or river, whatever its size. */
const NEVER_FOLDS: Counts = {
  't.fb.sm.hu': [400, 20],
  't.fb.bg.hu': [400, 20],
  'r.fb.sm.hu': [400, 20],
  'r.fb.bg.hu': [400, 20],
};
/** He folds nineteen answers in twenty. */
const ALWAYS_FOLDS: Counts = {
  't.fb.sm.hu': [400, 380],
  't.fb.bg.hu': [400, 380],
  'r.fb.sm.hu': [400, 380],
  'r.fb.bg.hu': [400, 380],
};

describe('omahaTournamentHeadsUpBetNeedsHisFoldRate', () => {
  afterEach(() => {
    HorseMind.reset();
    clearDecisionHud();
  });

  it('law 1: a rolled turn bluff is not made into a player who does not fold, and stands against one who folds', () => {
    const bluff = FIXTURES.bluff;
    install(bluff, null);
    const off = run(bluff, LIVE);
    // not vacuous: with the option off the dice roll bets this hand
    expect(wagers(off.kinds)).toBeGreaterThan(0);
    install(bluff, NEVER_FOLDS);
    expect(run(bluff, LIVE)).toEqual(off);
    expect(run(bluff, ON).kinds).toEqual({ check: N });
    install(bluff, ALWAYS_FOLDS);
    expect(run(bluff, ON)).toEqual(off);
  }, 600_000);

  it('law 2: a value bet is never asked, whatever his record; nothing facing a wager moves; nothing is added', () => {
    const monster = FIXTURES.monster;
    install(monster, null);
    const off = run(monster, LIVE);
    expect(wagers(off.kinds)).toBe(N);
    for (const record of [null, NEVER_FOLDS, ALWAYS_FOLDS]) {
      install(monster, record);
      expect(run(monster, ON)).toEqual(off);
    }
    // repair 1a's recorded nodes (facing a wager below the line; first to act where a press bet was possible)
    for (const hand of Object.keys(REPAIR_1A)) {
      install(REPAIR_1A[hand], NEVER_FOLDS);
      const before = run(REPAIR_1A[hand], LIVE);
      const after = run(REPAIR_1A[hand], ON);
      expect(wagers(after.kinds), hand).toBeLessThanOrEqual(wagers(before.kinds));
      if (Object.keys(before.kinds).some((k) => k === 'call' || k === 'fold'))
        expect(after, hand).toEqual(before);
    }
  }, 900_000);

  it('law 3: the price: a bluff needs his folds, a thin bet needs to win when called, no answer on record buys no fold', () => {
    expect(OMAHA_HEADS_UP_BET_MARGIN).toBe(0.02);
    const pot = 100;
    const bet = 50;
    // a pure bluff (it never wins when called, never wins a checked pot): break-even at F = B / (P + B) = 1/3
    const bluffAt = (fold: number, raise = 0) =>
      omahaHeadsUpBetPrice({ pot, bet, fold, raise, shareCalled: 0, shareAll: 0 })!;
    expect(bluffAt(0.3).keep).toBe(false);
    expect(bluffAt(1 / 3).keep).toBe(false); // exactly break-even does not clear the margin
    expect(bluffAt(0.4).keep).toBe(true);
    // a thin bet that is behind what calls is refused even when he folds often; ahead of what calls it is kept
    const thinAt = (shareCalled: number) =>
      omahaHeadsUpBetPrice({ pot, bet, fold: 0.5, raise: 0, shareCalled, shareAll: 0.6 })!;
    expect(thinAt(0.3).keep).toBe(false);
    expect(thinAt(0.75).keep).toBe(true);
    // his raises count against a bet that wins when called (the Horse gives the bet up to a raise)
    expect(
      omahaHeadsUpBetPrice({ pot, bet, fold: 0.5, raise: 0.3, shareCalled: 0.75, shareAll: 0.6 })!
        .keep
    ).toBe(false);
    // a monster is kept while he calls; where he folds nearly always the checked-down pot is worth more, which is
    // why the value ladders are never asked this price (law 2)
    for (const fold of [0, 0.3])
      expect(
        omahaHeadsUpBetPrice({ pot, bet, fold, raise: 0.1, shareCalled: 0.95, shareAll: 0.97 })!
          .keep
      ).toBe(true);
    // no answer anywhere: no fold is credited; one answer: the equilibrium fold times the multiplier
    expect(omahaHeadsUpBetFoldRate(pot, bet, 1.4, 0)).toBe(0);
    expect(omahaHeadsUpBetFoldRate(pot, bet, 1.4, 1)).toBeCloseTo((1.4 * 50) / 150, 12);
    expect(omahaHeadsUpBetFoldRate(pot, bet, 9, 10)).toBe(1);
    // a missing number prices nothing (the bet stands)
    expect(
      omahaHeadsUpBetPrice({ pot: 0, bet, fold: 0.5, raise: 0, shareCalled: 0, shareAll: 0 })
    ).toBeNull();
    expect(
      omahaHeadsUpBetPrice({ pot, bet, fold: Number.NaN, raise: 0, shareCalled: 0, shareAll: 0 })
    ).toBeNull();
  });

  it('cost: the option on costs at most 3 times the same decisions off (relative cost)', () => {
    const spots = [FIXTURES.bluff, FIXTURES.monster].map((fx) => {
      const st = stateOf(fx);
      return { st, live: replayProfiles(st.pn.mode).find((p) => p.live)! };
    });
    install(FIXTURES.bluff, NEVER_FOLDS);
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
