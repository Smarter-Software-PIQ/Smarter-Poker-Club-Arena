/**
 * LAW: THE OMAHA TOURNAMENT RULES THAT RESTRAIN OR PRICE A DECISION KEEP HOLDING AFTER THE FLOP WHATEVER THE HORSE HAS
 * LEFT (plain repair, no option; PLO lane worker hupost28 for lead-28, 2026-12-27).
 *
 * Root cause (docs/horse-root-causes.d/omaha-tournament-rules-left-the-hand-at-14-big-blinds.md): the public scope of
 * omahaStrategyInTournaments asked "more than 14 big blinds" (the PREFLOP push/fold line) on every street with the
 * stack the Horse had LEFT. In a 20 big blind heads-up Sit & Go a Horse that raised before the flop was under it by the
 * turn, and every rule of the day stood aside for the rest of the hand: the nuts-only raise rule, the bar on draw raises
 * out of position, the facing-bet value rule and the paired-board fold's price exception, all of them ON.
 *
 * The repair keeps exactly those four rules in scope after the flop: they answer a decision FACING a wager. Rules that
 * can ADD a bet, a raise or an all-in (the card-impact press bet among them) and the out-of-position checks read the line
 * on every street as before: nothing changes first to act.
 *
 * Every state is built by the real producer: HorseComplaintReplay.stateAt on the RECORDED public node of hands of
 * 2026-12-27 (seats, stacks, bets, pot and legal actions as the engine recorded them; the Horse's own cards; no
 * person's cards), decided by HorseLogic.decide through replayAt with the rules that are ON in production named below.
 * Laws 1 and 2 fail on the code before the repair: there the three raises are all-in raises and the flush is a fold on
 * every seed (OLD-CODE-FAILURE.log of the hand-back).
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
import { omahaFacingBetEvSpot, omahaFacingBetEvVerdict } from './HorseOmahaFacingBetEv.js';
import {
  omahaCashOnlyExcludes,
  omahaCategoricalCashOnlyExcludes,
  omahaIcmPremiumOf,
  omahaRestrainingCashOnlyExcludes,
  omahaRestrainingCategoricalCashOnlyExcludes,
  omahaTournamentExtensionSpot,
  omahaTournamentHandIsAfterTheFlop,
  omahaTournamentIcmPremium,
  withOmahaTournamentScope,
} from './HorseOmahaTournamentScope.js';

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

type Recorded = ComplaintFixture & { node: number };
const FIXTURES = JSON.parse(
  readFileSync(
    new URL('./theOmahaTournamentRulesHoldAfterTheFlop.fixture.json', import.meta.url),
    'utf8'
  )
) as Record<string, Recorded>;

const stateOf = (hand: string, mutate?: (fx: Recorded) => void) => {
  const fx = JSON.parse(JSON.stringify(FIXTURES[hand])) as Recorded;
  mutate?.(fx);
  return stateAt(fx, fx.actions.find((a) => a.ord === fx.node)!);
};
function run(hand: string, opts: Record<string, unknown> = LIVE, mutate?: (fx: Recorded) => void) {
  const st = stateOf(hand, mutate);
  const live = replayProfiles(st.pn.mode).find((p) => p.live)!;
  return replayAt(st, live, COMPLAINT_SEEDS, opts).kinds;
}
const N = COMPLAINT_SEEDS.length;
const SCOPE = { extension: true, icmRisk: 0 };

describe('the Omaha tournament rules that restrain or price hold after the flop', () => {
  afterEach(() => HorseMind.reset());

  it('law 1: the three raises that broke the standing rules are calls on every seed', () => {
    // 63549792 two pair and 63570031 one pair of aces moved all in on the turn (nuts-only raise rule);
    // 63555341 a flush draw check-raised all in on the flop out of position (the bar on draw raises)
    for (const hand of ['63549792', '63570031', '63555341']) expect(run(hand)).toEqual({ call: N });
  }, 240_000);

  it('law 2: a flush at a 19% price with 62% of the stack in is called, not folded by the paired-board rule alone', () => {
    expect(run('63551392')).toEqual({ call: N });
  }, 240_000);

  it('law 3: nothing is ADDED below the line: the press bet stays out of scope', () => {
    // 63549501: king-high, first to act on the river of an A-A-A board with 3.7 big blinds: a check, as before
    // (with the whole scope held the card-impact press rule moved all in here)
    expect(run('63549501r')).toEqual({ check: N });
    // 63551392 on the turn: the bet stays the bet it was; it does not become an all-in and is not taken away
    expect(run('63551392t')).toEqual({ raise: N });
  }, 240_000);

  it('law 4: a call made through this path pays the survival premium of the event (satellite, multi-table)', () => {
    const river = stateOf('63551392');
    const dead = river.hero.knownDeadCards ?? [];
    const board = river.gs.communityCards ?? [];
    for (const risk of [0.05, 0.15]) {
      withOmahaTournamentScope({ extension: true, icmRisk: risk }, () => {
        const spot = omahaFacingBetEvSpot(river.hero, river.gs);
        expect(spot).not.toBeNull();
        // the engine's charge on the chips of the call, below the line after the flop (it was zero before the repair)
        const premium = omahaTournamentIcmPremium(river.hero, river.gs, spot!.paid);
        expect(premium).toBeCloseTo(omahaIcmPremiumOf(risk, spot!.paid, river.hero.stack), 12);
        expect(premium).toBeGreaterThan(0);
        const free = omahaFacingBetEvVerdict(spot!, river.hero.cards, board, dead, null, {});
        const charged = omahaFacingBetEvVerdict(spot!, river.hero.cards, board, dead, null, {
          riskPremium: premium,
        });
        expect(free).not.toBeNull();
        expect(charged).not.toBeNull();
        // the premium is added to the margin the call must clear: the same hand needs more with it
        expect(charged!.margin).toBeGreaterThan(free!.margin);
        expect(charged!.ev).toBeCloseTo(free!.ev, 9);
      });
    }
    // and a premium larger than the hand's edge folds it: the price decides, not the rule being in scope
    const spot = withOmahaTournamentScope(SCOPE, () => omahaFacingBetEvSpot(river.hero, river.gs))!;
    const refused = omahaFacingBetEvVerdict(spot, river.hero.cards, board, dead, null, {
      riskPremium: 0.9,
    });
    expect(refused!.call).toBe(false);
  });

  it('law 5: the two scopes: equal before the flop and above the line; after the flop only the restraining one holds', () => {
    const turn = stateOf('63549792');
    const inScope = <T>(fn: () => T) => withOmahaTournamentScope(SCOPE, fn);
    expect(omahaTournamentHandIsAfterTheFlop(turn.gs)).toBe(true);
    // below the line after the flop: every other rule stands aside as before, the restraining rules do not
    expect(inScope(() => omahaTournamentExtensionSpot(turn.hero, turn.gs))).toBe(false);
    expect(inScope(() => omahaCashOnlyExcludes(turn.hero, turn.gs))).toBe(true);
    expect(inScope(() => omahaCategoricalCashOnlyExcludes(turn.hero, turn.gs))).toBe(true);
    expect(inScope(() => omahaRestrainingCashOnlyExcludes(turn.hero, turn.gs))).toBe(false);
    expect(inScope(() => omahaRestrainingCategoricalCashOnlyExcludes(turn.hero, turn.gs))).toBe(
      false
    );
    // omahaTournamentsExcludeCategoricalRules still closes the categorical ones
    expect(
      withOmahaTournamentScope({ ...SCOPE, excludeCategorical: true }, () =>
        omahaRestrainingCategoricalCashOnlyExcludes(turn.hero, turn.gs)
      )
    ).toBe(true);
    // the same seats before the flop: the push/fold line is asked by both
    const preflop = { ...turn.gs, stage: 'preflop', communityCards: [] } as typeof turn.gs;
    expect(inScope(() => omahaRestrainingCashOnlyExcludes(turn.hero, preflop))).toBe(true);
    expect(inScope(() => omahaCashOnlyExcludes(turn.hero, preflop))).toBe(true);
    // above the line (the big blind cut to a quarter): both hold
    const deep = { ...turn.gs, bigBlind: turn.gs.bigBlind / 4 } as typeof turn.gs;
    expect(inScope(() => omahaCashOnlyExcludes(turn.hero, deep))).toBe(false);
    expect(inScope(() => omahaRestrainingCashOnlyExcludes(turn.hero, deep))).toBe(false);
    // six cards, Hi-Lo, All-In-Or-Fold: never; cash: no rule is excluded (as before); the extension off: all excluded
    for (const other of [
      { ...turn.gs, gameVariant: 'plo6' },
      { ...turn.gs, variantRules: { ...(turn.gs.variantRules ?? {}), splitLow8OrBetter: true } },
      { ...turn.gs, allInOrFold: true },
    ])
      expect(
        inScope(() => omahaRestrainingCashOnlyExcludes(turn.hero, other as typeof turn.gs))
      ).toBe(true);
    const cash = { ...turn.gs, gameMode: 'cash', tournament: null } as unknown as typeof turn.gs;
    expect(inScope(() => omahaRestrainingCashOnlyExcludes(turn.hero, cash))).toBe(false);
    expect(
      withOmahaTournamentScope({ extension: false, icmRisk: 0 }, () =>
        omahaRestrainingCashOnlyExcludes(turn.hero, turn.gs)
      )
    ).toBe(true);
  });
});
