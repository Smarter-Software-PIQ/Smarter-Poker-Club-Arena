/**
 * LAW: BELOW THE PUSH/FOLD LINE AN OUT-OF-POSITION CHECK RULE HOLDS ONLY WHERE THE CHECK HAS A PURPOSE, AND NOTHING IS ADDED
 * (option omahaTournamentOutOfPositionChecksHoldBelowThePushFoldLine, default OFF; PLO lane worker bettor28 for lead-28,
 * 2026-12-27; follow-up 1b of repair 1a, docs/horse-root-causes.d/omaha-tournament-rules-left-the-hand-at-14-big-blinds.md).
 *
 * Repair 1a kept the rules that answer a decision FACING a wager below the line. The out-of-position check rules (first
 * to act: a bet that becomes a check) were left out: held as they are they also check a Horse that has less than a
 * pot-sized bet behind (kings with 0.9 big blinds behind a 6 big blind pot), where the check only gives a free card.
 * The option keeps them at 14 big blinds or less where the stack behind is more than half the pot: an all-in for half
 * the pot or less after the check is priced at 25% or better, so no fold could follow the check.
 *
 * Every state is built by the real producer: HorseComplaintReplay.stateAt on the RECORDED public node of hands of
 * 2026-12-27 (heads-up PLO4 Sit & Gos; seats, stacks, bets, pot and legal actions as the engine recorded them; the
 * Horse's own cards; no person's cards), decided by HorseLogic.decide through replayAt with the rules that are ON in
 * production named below. Law 1 fails on the code before the option (the bets stay bets with the option named).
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
import { measureRelativeCost } from '../testing/relativeCost.js';
import {
  OMAHA_OOP_CHECK_SHORT_MIN_STACK_TO_POT,
  omahaCategoricalCashOnlyExcludes,
  omahaOutOfPositionCheckCashOnlyExcludes,
  omahaOutOfPositionCheckHeldShort,
  withOmahaTournamentScope,
} from './HorseOmahaTournamentScope.js';

const OPTION = 'omahaTournamentOutOfPositionChecksHoldBelowThePushFoldLine';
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
const FIXTURES = load('./anOmahaOutOfPositionCheckHoldsBelowThePushFoldLine.fixture.json');
/** Repair 1a's recorded nodes: a decision facing a wager and two first-to-act nodes where a press bet was possible. */
const REPAIR_1A = load('./theOmahaTournamentRulesHoldAfterTheFlop.fixture.json');

const stateOf = (fx0: Recorded, mutate?: (fx: Recorded) => void) => {
  const fx = JSON.parse(JSON.stringify(fx0)) as Recorded;
  mutate?.(fx);
  return stateAt(fx, fx.actions.find((a) => a.ord === fx.node)!);
};
function run(fx: Recorded, opts: Record<string, unknown>, mutate?: (fx: Recorded) => void) {
  const st = stateOf(fx, mutate);
  const live = replayProfiles(st.pn.mode).find((p) => p.live)!;
  const r = replayAt(st, live, COMPLAINT_SEEDS, opts);
  return { kinds: r.kinds, sizesBb: r.sizesBb };
}
const N = COMPLAINT_SEEDS.length;
const isWager = (kind: string) => kind === 'raise' || kind === 'jam';

/** More than half the pot behind: aces on 9-8-9 in a 4-bet pot (13 bb behind 18), kings on 9-2-T (7.7 behind 6). */
const DEEP_ENOUGH = ['63577065', '63568163', '63553370', '63582132'];
/** Half the pot or less behind: kings with 0.9 bb behind 6, kings with exactly half the pot behind. */
const TOO_SHORT = ['63553374', '63549170'];

describe('omahaTournamentOutOfPositionChecksHoldBelowThePushFoldLine', () => {
  afterEach(() => HorseMind.reset());

  it('law 1: with more than half the pot behind the bare big pair bet becomes a check on every seed; off it is a bet', () => {
    for (const hand of DEEP_ENOUGH) {
      const off = run(FIXTURES[hand], LIVE).kinds;
      expect(Object.keys(off).some(isWager), `${hand} off`).toBe(true);
      expect(run(FIXTURES[hand], ON).kinds, `${hand} on`).toEqual({ check: N });
    }
  }, 600_000);

  it('law 2: with half the pot or less behind the decision is the one with the option off (the check has no purpose)', () => {
    for (const hand of TOO_SHORT) {
      const off = run(FIXTURES[hand], LIVE);
      expect(Object.keys(off.kinds).some(isWager), `${hand} off`).toBe(true);
      expect(run(FIXTURES[hand], ON), hand).toEqual(off);
    }
  }, 600_000);

  it('law 3: the depth line is exact, read on public chips only, and holds only after the flop below the push/fold line', () => {
    expect(OMAHA_OOP_CHECK_SHORT_MIN_STACK_TO_POT).toBe(0.5);
    const at = (stack: number) => {
      const st = stateOf(FIXTURES['63568163'], (fx) => {
        const pn = fx.actions.find((a) => a.ord === fx.node)!.publicNode!;
        const heroSeat = pn.actorSeat!;
        pn.seats = pn.seats.map((s) =>
          s[0] === heroSeat ? [s[0], stack, ...s.slice(2)] : s
        ) as typeof pn.seats;
      });
      return st;
    };
    const pot = at(100).gs.pot;
    expect(pot).toBe(360);
    const scope = { extension: true, icmRisk: 0, oopChecksHoldShort: true };
    const asked = (stack: number, s: Parameters<typeof withOmahaTournamentScope>[0] = scope) => {
      const st = at(stack);
      return withOmahaTournamentScope(s, () => ({
        excludes: omahaOutOfPositionCheckCashOnlyExcludes(st.hero, st.gs),
        held: omahaOutOfPositionCheckHeldShort(st.hero, st.gs),
        categorical: omahaCategoricalCashOnlyExcludes(st.hero, st.gs),
      }));
    };
    // exactly half the pot: out; one chip more: in; the categorical read itself is unchanged (still out below the line)
    expect(asked(180)).toEqual({ excludes: true, held: false, categorical: true });
    expect(asked(181)).toEqual({ excludes: false, held: true, categorical: true });
    // 14 big blinds (840 at 30/60): still at the line; above it the rule is in scope as before and the option adds nothing
    expect(asked(840)).toEqual({ excludes: false, held: true, categorical: true });
    expect(asked(841)).toEqual({ excludes: false, held: false, categorical: false });
    // option off: the read before, at every depth
    for (const stack of [52, 181, 840])
      expect(asked(stack, { extension: true, icmRisk: 0 })).toEqual({
        excludes: true,
        held: false,
        categorical: true,
      });
    // the categorical rules excluded from tournaments (omahaTournamentsExcludeCategoricalRules): the option does not bring one back
    expect(asked(181, { ...scope, excludeCategorical: true }).excludes).toBe(true);
    // the extension off (omahaStrategyInTournaments off): nothing
    expect(asked(181, { extension: false, icmRisk: 0, oopChecksHoldShort: true }).excludes).toBe(
      true
    );
  }, 120_000);

  it('law 4: nothing is added and nothing facing a wager moves: repair 1a nodes are the decisions with the option off', () => {
    // facing a wager below the line (the audit's three raises and the flush), and first to act where a press bet was
    // possible (63549501 river: a check stays a check; 63551392 turn: the bet stays the bet it was)
    for (const hand of Object.keys(REPAIR_1A))
      expect(run(REPAIR_1A[hand], ON), hand).toEqual(run(REPAIR_1A[hand], LIVE));
  }, 900_000);

  it('cost: the option on costs at most 2 times the same decisions off (relative cost)', () => {
    const spots = [...DEEP_ENOUGH, ...TOO_SHORT].map((hand) => {
      const st = stateOf(FIXTURES[hand]);
      return { st, live: replayProfiles(st.pn.mode).find((p) => p.live)! };
    });
    const seeds = COMPLAINT_SEEDS.slice(0, 3);
    const cost = measureRelativeCost(
      () => spots.forEach(({ st, live }) => replayAt(st, live, seeds, ON)),
      () => spots.forEach(({ st, live }) => replayAt(st, live, seeds, LIVE)),
      { warmupRounds: 2, rounds: 9 }
    );
    console.info(`[${OPTION} on / off] ratio ${cost.ratio.toFixed(2)}`);
    expect(cost.ratio).toBeLessThan(2);
  }, 300_000);
});
