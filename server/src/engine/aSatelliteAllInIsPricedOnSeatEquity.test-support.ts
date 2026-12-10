/**
 * Shared satellite spots for aSatelliteAllInIsPricedOnSeatEquity.law.test.ts and its cost law: a nine-handed satellite
 * table that is the whole field, seven equal seats and a left-over place, two busts from the seats (blinds
 * 3,000/6,000, big-blind ante 6,000). Built on the pay-jump push/fold spot builder.
 */
import { drainFires, enableBrainTelemetry } from './BrainTelemetry.js';
import { seedFastRandom } from './HorseEval.js';
import { HorseLogic } from './HorseLogic.js';
import { HorseMind } from './HorseMind.js';
import { buildSpot, type SpotSpec } from './AShortStackJamPricesThePayJump.test-support.js';

export const OPTION = 'satelliteAllInIsPricedOnSeatEquity';
/** seven seats of equal value and a left-over place worth a third of a seat */
export const AWARDS = [...Array.from({ length: 7 }, () => 13.6), 4.8];
export const SATELLITE = {
  satellite: true,
  satelliteSeats: 7,
  spotsPaid: 7,
  inMoney: false,
  finalTable: false,
  nearBubble: true,
  handForHand: true,
  handForHandExpected: true,
  isBounty: false,
  isPko: false,
  isMysteryBounty: false,
  bountyFactor: 0,
  bountyPoolCents: 0,
  meanBountyCents: 0,
  bountyByUser: {},
  payoutPct: AWARDS,
};
/** two short stacks (seats 1, 2) below the seat line; everyone else holds a seat */
export const FIELD: Record<number, number> = {
  1: 18_000,
  2: 30_000,
  3: 150_000,
  4: 160_000,
  5: 170_000,
  6: 150_000,
  7: 180_000,
  8: 140_000,
  9: 240_000,
};
/** The cutoff (seat 6) jams, the button and small blind fold, hero is the big blind (seat 9). */
export const callSpotOf = (
  hand: string,
  stacks: Record<number, number>,
  tournament: object = SATELLITE
): SpotSpec => ({
  stacks,
  hero: 9,
  hand,
  jammer: 6,
  foldedAfterJam: [7, 8],
  tournament: tournament as Record<string, unknown>,
});
/** Hero is the cutoff (seat 6), first in, with the button, small blind and big blind behind. */
export const jamSpotOf = (
  hand: string,
  stacks: Record<number, number>,
  tournament: object = SATELLITE
): SpotSpec => ({
  stacks,
  hero: 6,
  hand,
  tournament: tournament as Record<string, unknown>,
});

export interface Decided {
  action: string;
  amount: number | undefined;
  fires: Record<string, number>;
}
export function decideSpot(
  spec: SpotSpec,
  opts: Record<string, unknown> = {},
  seed = 1,
  telemetry = true
): Decided {
  const { gs, hero } = buildSpot(spec);
  seedFastRandom(seed);
  HorseMind.reset();
  if (telemetry) {
    enableBrainTelemetry();
    drainFires();
  }
  const d = HorseLogic.decide(
    hero,
    gs,
    'balanced' as never,
    {} as never,
    { telemetry, ...opts } as never
  ) as {
    action: string;
    amount?: number;
  };
  const fires = telemetry ? Object.fromEntries(drainFires().map((r) => [r.feature, r.fires])) : {};
  HorseMind.setDecisionScope(null);
  return { action: d.action, amount: d.amount, fires };
}
