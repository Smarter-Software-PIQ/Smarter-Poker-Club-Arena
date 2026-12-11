/**
 * LAW: THE SHOWN-STRENGTH FACING-BET DEFENCE IS CHEAP WHERE IT ACTS, AND IT ACTS (2026-12-10, PLO lead-17 worker defend-v2;
 * option omahaFacingBetDefenceIsShownStrengthPriced, default OFF).
 *
 * Inside omahaFacingBetEv (PLO4/PLO5 cash, heads-up, a turn or river bet or raise) the option adds one cell
 * lookup, one packet read, the per-bin shares (river: from counts the decision already holds; turn: the exact
 * per-bin counts over every river card) and one row lookup. So it has a decision cost, and this law measures it:
 *  - only the committed real facing-bet states (HorseOmahaFacingBetPriced.states.ndjson.gz, heads-up turn and river)
 *    where the option actually priced the decision (omaha_shown_defence_priced fired) are measured, with every opponent
 *    marked a person (the option prices every bettor alike; the mark only makes the states read as the live ones);
 *  - the engine's own decide with the live switch rows of the flop raise fixture, the option on against off, with
 *    telemetry off and on: on costs under 3 times off (the lane's bar, BARS.md B2).
 * It also pins that the option is a deterministic function of the state: two random seeds give one action.
 * Measured the way theServerSuiteAssertsNoTightWallClockBound requires (src/testing/relativeCost.ts).
 */
import { describe, expect, it } from 'vitest';
import type { HorseDecision, SeatPlayer } from '../types.js';
import { measureRelativeCost } from '../testing/relativeCost.js';
import { enableBrainTelemetry, withDecisionFireScope } from './BrainTelemetry.js';
import { HorseLogic, type HorseGameStateV2 } from './HorseLogic.js';
import { HorseMind } from './HorseMind.js';
import { seedFastRandom } from './HorseEval.js';
import { loadPricedStates } from './HorseOmahaFacingBetPriced.test-support.js';
import { FLOP_RAISE_FIXTURE } from './HorseOmahaFlopRaisePriced.test-support.js';

const RATIO = 3;
const OPTION = 'omahaFacingBetDefenceIsShownStrengthPriced';
const MODS = { tightness: 0.98, aggression: 1.18, bluffFreq: 0.91, sizingMultiplier: 0.94 };

/** the state with every opponent marked a person (the option itself never asks) */
function facingAPerson(player: SeatPlayer, gs: HorseGameStateV2): HorseGameStateV2 {
  const out = structuredClone(gs) as HorseGameStateV2 & { humanUserIds?: string[] };
  out.humanUserIds = (out.players ?? [])
    .filter((p) => p.seat !== player.seat && typeof p.user_id === 'string')
    .map((p) => p.user_id as string);
  return out;
}

function decide(
  player: SeatPlayer,
  gs: HorseGameStateV2,
  on: boolean,
  telemetry: boolean,
  seed = 1
): HorseDecision {
  HorseMind.reset();
  seedFastRandom(seed);
  return HorseLogic.decide(
    structuredClone(player),
    facingAPerson(player, gs),
    'grinder' as never,
    MODS as never,
    {
      ...FLOP_RAISE_FIXTURE.opts,
      ...(on ? { [OPTION]: true } : {}),
      mind: false,
      telemetry,
    } as never
  ) as HorseDecision;
}

describe('LAW: the shown-strength facing-bet defence is cheap where it acts', () => {
  enableBrainTelemetry();
  const applicable = loadPricedStates()
    .filter((s) => s.gs.stage === 'turn' || s.gs.stage === 'river')
    .filter((s) =>
      withDecisionFireScope(() => decide(s.player, s.gs, true, true)).fired.has(
        'omaha_shown_defence_priced'
      )
    )
    .slice(0, 30);

  it('the measured states are ones the option actually prices', () => {
    expect(applicable.length).toBeGreaterThanOrEqual(10);
  });

  it('with the option off none of its receipts fires on them', () => {
    for (const s of applicable) {
      const fired = withDecisionFireScope(() => decide(s.player, s.gs, false, true)).fired;
      for (const key of fired) expect(key.startsWith('omaha_shown_defence_')).toBe(false);
    }
  });

  it('the decision is a function of the state: two random seeds, one action', () => {
    for (const s of applicable) {
      const a = decide(s.player, s.gs, true, false, 1);
      const b = decide(s.player, s.gs, true, false, 987654321);
      if (a.action === 'fold' || a.action === 'call' || b.action === 'fold' || b.action === 'call')
        expect(b.action).toBe(a.action);
    }
  });

  for (const telemetry of [false, true])
    it(`heads-up turn and river facing a person's wager, telemetry ${telemetry ? 'on' : 'off'}: on costs a bounded multiple of off`, () => {
      const cost = measureRelativeCost(
        () => {
          for (const s of applicable) decide(s.player, s.gs, true, telemetry);
        },
        () => {
          for (const s of applicable) decide(s.player, s.gs, false, telemetry);
        },
        { warmupRounds: 1, rounds: 3 }
      );
      console.info(
        `[shown-strength defence telemetry ${telemetry ? 'on' : 'off'}] ${applicable.length} decisions: on ${(cost.subjectMs / applicable.length).toFixed(2)} ms, off ${(cost.referenceMs / applicable.length).toFixed(2)} ms, ratio ${cost.ratio.toFixed(2)}`
      );
      expect(cost.ratio).toBeLessThan(RATIO);
    }, 300_000);
});
