/**
 * LAW: READING A HEAD THAT HOLDS THE LAST KNOCKOUT IS THE SAME DECISION ON THE RIGHT NUMBER, AND COSTS NOTHING
 * (horseKnockoutHeadIsCurrentNextHand, default OFF; HorseLogic.knockoutHeadsDecisionContext; 2026-12-22, PLO lead-24
 * worker evfix25).
 *
 * The option adds no price, range, sample or loop: it swaps one map for another before the decision. Pinned through
 * HorseLogic.decide on progressive-bounty hands (a lone all-in by the player whose head a knockout just raised):
 *   - on, with the raised heads beside the ledger's, the decision equals the decision of an engine whose ledger read
 *     already held them, hand for hand (same draws);
 *   - on, with nothing owed, it equals the option off;
 *   - at least one of the sampled hands is decided differently from the old head, so the comparison is not empty;
 *   - its cost is bounded relative to the same decision on the same heads with the option off
 *     (src/testing/relativeCost.ts, never a raw clock).
 *
 * WHO PRICES THE HEAD IS STATED, NOT READ FROM THE LIVE FILE (2026-12-24, lane lead-25 worker train27). This option only
 * hands the current heads to the decision; one of the knockout-head owners (testing/knockoutHeadSwitchStates.ts) then
 * prices them. The law used to turn the first owner on over the live switch snapshot. When the owner switched its
 * successor on (holdemTournamentKnockoutHeadIsExactAndTheJamIsReadByRole, 12:24 AM that day) the first owner was read
 * as off, as designed, and the successor found no cash value of a chip in this spot (the spot carried no
 * finalPoolCentsPerChip), so no head was priced at all: every hand agreed and "at least one differs" read 0. So every
 * arm now states all four owners, and the law is held under BOTH: the first owner, and the owner production runs today
 * on the figures it needs. Under each, the raised head changes decisions, and the option gives exactly them. The stated
 * arms decide the same whichever way the live file holds the four rows.
 */
// The production switch snapshot is read through productionDecideOpts, where no scanner sees it: a change to it runs this test.
// @reads-docs: docs/horse-option-switch-state.json
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { enableBrainTelemetry } from './BrainTelemetry.js';
import { seedFastRandom } from './HorseEval.js';
import { HOLDEM_CLASSES } from './HorseHoldemTournamentAllInCall.js';
import {
  BASE_MODS,
  BASE_STYLE,
  buildRaiseDefenceSpot,
  productionDecideOpts,
  type Act,
} from './HorseHoldemTournamentRaiseDefence.spots.js';
import { HorseLogic, type HorseGameStateV2 } from './HorseLogic.js';
import { HorseMind } from './HorseMind.js';
import { seedHorseTimingRandom } from './horsePublicActionTime.js';
import { seedHorseBetSizeRandom } from './horsePublicBetSize.js';
import { withFrozenDecisionClock } from './testing/frozenDecisionClock.js';
import { KNOCKOUT_HEAD_OWNERS_OFF, liveFileHolding } from './testing/knockoutHeadSwitchStates.js';
import { measureRelativeCost } from '../testing/relativeCost.js';

const OPT = 'horseKnockoutHeadIsCurrentNextHand';
/** The head owner an arm states: the first one, or the one production runs since 2026-12-24. Exactly one is on. */
const OWNERS = {
  'the first owner (holdemTournamentAllInPriceCountsTheBounty)':
    'holdemTournamentAllInPriceCountsTheBounty',
  'the production owner (holdemTournamentKnockoutHeadIsExactAndTheJamIsReadByRole)':
    'holdemTournamentKnockoutHeadIsExactAndTheJamIsReadByRole',
} as const;
type Owner = (typeof OWNERS)[keyof typeof OWNERS];
const EXACT_HEAD: Owner = 'holdemTournamentKnockoutHeadIsExactAndTheJamIsReadByRole';
const BB = 100;
const NINE = [1, 2, 3, 4, 5, 6, 7, 8, 9];
const OLD_HEAD = 1_600;
const RAISED_HEAD = 3_200;
const RATIO = 1.5;

let PROD: Record<string, unknown> = {};
beforeAll(async () => {
  PROD = await productionDecideOpts();
  enableBrainTelemetry();
});
afterEach(() => HorseMind.reset());

type Heads = 'old' | 'raised' | 'old_with_the_knockout_beside_it';

/** The button jams 9 bb first in; the big blind (15 bb, covering) decides. The button won a knockout last hand. */
function decide(cls: string, heads: Heads, on: boolean, owner: Owner): string {
  const heroCards =
    cls.length === 3 && cls.endsWith('s') ? `${cls[0]}c${cls[1]}c` : `${cls[0]}c${cls[1]}d`;
  const built = buildRaiseDefenceSpot({
    bb: BB,
    seats: NINE,
    dealer: 7,
    hero: 9,
    heroCards,
    stacks: { ...Object.fromEntries(NINE.map((s) => [s, 15 * BB])), 7: 9 * BB },
    preflop: [
      ...[1, 2, 3, 4, 5, 6].map((s) => [s, 'fold', 0] as Act),
      [7, 'all_in', 9 * BB],
      [8, 'fold', 0],
    ],
    ante: 'bba',
    playersLeft: 40,
    spotsPaid: 6,
  });
  const gs: HorseGameStateV2 = structuredClone(built.gs);
  const jammer = gs.players.find((p) => p.seat === 7)!.user_id;
  const flat = Object.fromEntries(gs.players.map((p) => [p.user_id, OLD_HEAD]));
  const raised = { ...flat, [jammer]: RAISED_HEAD };
  Object.assign(gs.tournament as object, {
    playersLeft: 40,
    stacks: Array.from({ length: 40 }, () => 15 * BB),
    prizePoolCents: 24_000,
    isPko: true,
    isBounty: true,
    isMysteryBounty: false,
    mysteryBountyStage: 'none',
    satellite: false,
    meanBountyCents: OLD_HEAD,
    bountyPoolCents: 64_000,
    bountyFactor: 0.5,
    // The exact head is cash over the cash value of a chip, and needs the regular pool per final chip to read it.
    ...(owner === EXACT_HEAD ? { finalPoolCentsPerChip: 24_000 / (40 * 15 * BB) } : {}),
    bountyByUser: heads === 'raised' ? raised : flat,
    ...(heads === 'old_with_the_knockout_beside_it' ? { bountyByUserAfterKnockouts: raised } : {}),
  });
  HorseMind.reset();
  seedFastRandom(1);
  seedHorseBetSizeRandom(0x5bd1e994);
  seedHorseTimingRandom(0x9e3779b8);
  const d = withFrozenDecisionClock(() =>
    HorseLogic.decide(
      structuredClone(built.player),
      gs,
      BASE_STYLE as never,
      BASE_MODS as never,
      {
        ...PROD,
        holdemTournamentAllInCallIsPriced: true,
        ...KNOCKOUT_HEAD_OWNERS_OFF,
        [owner]: true,
        [OPT]: on,
        telemetry: true,
        observeMind: false,
        decisionTimeMs: 1795000000000,
      } as never
    )
  ) as unknown as { action: string; amount?: number };
  return `${d.action}:${d.amount ?? ''}`;
}

const SAMPLE = HOLDEM_CLASSES.filter((_, i) => i % 3 === 0);

describe('LAW: a head that holds the last knockout is the same decision on the right number', () => {
  for (const [name, owner] of Object.entries(OWNERS)) {
    it(`under ${name}: on, a knockout the ledger does not hold yet is decided as if it did; off, the old head decides`, () => {
      let differ = 0;
      for (const cls of SAMPLE) {
        const after = decide(cls, 'raised', false, owner);
        const old = decide(cls, 'old', false, owner);
        expect(decide(cls, 'old_with_the_knockout_beside_it', true, owner), `${cls} on`).toBe(
          after
        );
        expect(decide(cls, 'old_with_the_knockout_beside_it', false, owner), `${cls} off`).toBe(
          old
        );
        expect(decide(cls, 'old', true, owner), `${cls} on, nothing owed`).toBe(old);
        if (after !== old) differ++;
      }
      expect(differ).toBeGreaterThan(0);
    }, 300_000);

    it(`under ${name}: costs at most ${RATIO}x the same decision with the option off`, () => {
      const all = (heads: Heads, on: boolean) => () => {
        for (const cls of SAMPLE.slice(0, 28)) decide(cls, heads, on, owner);
      };
      const cost = measureRelativeCost(
        all('old_with_the_knockout_beside_it', true),
        all('raised', false),
        { warmupRounds: 3, rounds: 15 }
      );
      expect(cost.ratio).toBeLessThanOrEqual(RATIO);
    }, 300_000);
  }

  it('the stated arms decide the same whichever way the live file holds the four head owners', () => {
    const live = PROD;
    const read = () =>
      Object.values(OWNERS).flatMap((owner) =>
        SAMPLE.flatMap((cls) => [
          decide(cls, 'old', false, owner),
          decide(cls, 'raised', false, owner),
          decide(cls, 'old_with_the_knockout_beside_it', true, owner),
        ])
      );
    try {
      const asLive = read();
      PROD = liveFileHolding(live, false);
      expect(read()).toEqual(asLive);
      PROD = liveFileHolding(live, true);
      expect(read()).toEqual(asLive);
    } finally {
      PROD = live;
    }
  }, 300_000);
});
