/**
 * Shared inputs of the two laws of holdemTournamentColdCallAnswersAreKeyedByTheKindOfEvent (PLO lead-28 worker
 * item13v2-28, 2026-12-27). They are the scope law's own (aHoldemTournamentColdCallOneOwnerStandsAsideInBountyEvents):
 * the recorded decisions are the repository's real nodes as recorded, with the recorder's own event flags; the built
 * first calls are the one-owner law's (the regular pool per final chip is computed by the producer
 * finalPoolPerChipOfRow, the bounty block is the repository's test support), built once as a bounty event and once with
 * the three flags false. Every decision runs HorseLogic.decide. The live context builder (deriveContext) reads the
 * database and cannot be called in a test.
 */
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gunzipSync } from 'node:zlib';
import { beforeAll, describe, expect, it } from 'vitest';
import { HorseLogic, coldCallBehindOfLastDecision } from './HorseLogic.js';
import { HorseMind } from './HorseMind.js';
import { fastRandom, seedFastRandom } from './HorseEval.js';
import { seedHorseBetSizeRandom } from './horsePublicBetSize.js';
import { seedHorseTimingRandom } from './horsePublicActionTime.js';
import { drainFires, enableBrainTelemetry } from './BrainTelemetry.js';
import { HOLDEM_CLASSES } from './HorseHoldemTournamentAllInCall.js';
import {
  BOUNTY_FREEZEOUT,
  NO_BOUNTY,
  buildSpot,
  repositoryPayoutLadder,
  uid,
  type SpotSpec,
} from './AShortStackJamPricesThePayJump.test-support.js';
import { productionDecideOpts } from './HorseHoldemTournamentRaiseDefence.spots.js';
import { KNOCKOUT_HEAD_OWNERS_OFF } from './testing/knockoutHeadSwitchStates.js';
import {
  finalPoolPerChipOfRow,
  type TournamentRowLite,
} from '../services/TournamentBrainContext.js';

const HERE = dirname(fileURLToPath(import.meta.url));
export const REPO = join(HERE, '..', '..', '..');
const REAL_NODES = join(REPO, 'scripts', 'ops', 'horse-flag-off-real-nodes');
export const NEW = 'holdemTournamentColdCallAnswersAreKeyedByTheKindOfEvent';
export const SCOPE = 'holdemTournamentColdCallOneOwnerStandsAsideInBountyEvents';
export const OPT = 'holdemTournamentColdCallHasOneOwnerWithTheKnockoutHead';
export const OLD = 'holdemTournamentColdCallPricesThePlayersBehind';
export const KO = 'holdemTournamentKnockoutHeadIsExactAndTheJamIsReadByRole';
export const PRICED = 'holdemTournamentAllInCallIsPriced';
export const PRIZE = 'holdemTournamentAllInCallIsPricedOnPrizeAndOverCalls';
export const SEEDS = [1, 7, 42] as const;
const FIXED_NOW_MS = Date.UTC(2026, 11, 27, 12);
const STYLE = JSON.parse(
  readFileSync(join(HERE, 'ABountyOnlyEventKeepsTheReferenceAction.fixture.json'), 'utf8')
) as { style: unknown; mods: unknown };

/** The switch states these laws test are stated here, never taken from the live file (only the rest of the snapshot is). */
export const STATED = {
  ...KNOCKOUT_HEAD_OWNERS_OFF,
  [PRICED]: true,
  [PRIZE]: false,
  [OLD]: false,
  [OPT]: false,
  [SCOPE]: false,
  [NEW]: false,
};
/** The live switch snapshot with the stated states over it, the clock fixed and telemetry on. */
export async function baseOpts(): Promise<Record<string, unknown>> {
  enableBrainTelemetry();
  const live = await productionDecideOpts();
  return { ...live, telemetry: true, observeMind: false, decisionTimeMs: FIXED_NOW_MS, ...STATED };
}

export interface State {
  player: unknown;
  gs: unknown;
  style: unknown;
  mods: unknown;
}
export interface Run {
  answer: string;
  fires: string[];
  next: number;
  note: string;
}
export function decide(
  st: State,
  opts: Record<string, unknown>,
  seed: number,
  base: Record<string, unknown>
): Run {
  const s = structuredClone(st);
  HorseMind.reset();
  seedFastRandom(seed);
  seedHorseBetSizeRandom(seed ^ 0x5bd1e995);
  seedHorseTimingRandom(seed ^ 0x9e3779b9);
  drainFires();
  const d = HorseLogic.decide(
    s.player as never,
    s.gs as never,
    s.style as never,
    s.mods as never,
    { ...base, ...opts } as never
  ) as { action: string; amount?: number };
  return {
    answer: `${d.action}:${d.amount ?? null}`,
    fires: drainFires().map((f) => f.feature),
    next: fastRandom(),
    note: JSON.stringify(coldCallBehindOfLastDecision()),
  };
}
/** The grade's meaning of a bounty event, on the state's public stage. */
export function bountyEvent(st: State): boolean {
  const t = (st.gs as { tournament?: Record<string, unknown> }).tournament;
  return t?.isPko === true || t?.isBounty === true || t?.isMysteryBounty === true;
}
export function realStates(): State[] {
  const out: State[] = [];
  for (const f of readdirSync(REAL_NODES)
    .filter((n) => /^states-journal_[a-z0-9_]+\.ndjson\.gz$/.test(n))
    .sort())
    for (const line of gunzipSync(readFileSync(join(REAL_NODES, f)))
      .toString('utf8')
      .split('\n')) {
      if (!line.trim()) continue;
      const st = JSON.parse(line) as State & { gs: { gameVariant: string; stage: string } };
      if (st.gs.gameVariant === 'nlh' && st.gs.stage === 'preflop') out.push(st);
    }
  return out;
}

// ---- built first calls (the one-owner law's own builder): a bounty event unless `extra` says otherwise
const TABLE: Record<number, number> = {
  1: 74_000,
  2: 69_000,
  3: 310_000,
  4: 126_000,
  5: 124_000,
  6: 48_000,
  7: 120_000,
  8: 90_000,
  9: 160_000,
};
/** A free-buy progressive knockout event with entry open: the terms the producer prices the regular pool from. */
const EVENT_ROW = {
  free_buy: true,
  buy_in_amount: 0,
  buy_in_fee: 0,
  rebuy_cost: 1,
  rebuy_chips: 1_500,
  starting_chips: 1_500,
  addon_cost: 1,
  addon_chips: 1_500,
  add_on_available: true,
  is_pko: true,
  is_bounty: true,
  bounty_amount: 1,
  guaranteed_prize: 0,
  prize_pool: 0,
} as TournamentRowLite;
const POOL_PER_CHIP = () =>
  finalPoolPerChipOfRow(
    EVENT_ROW,
    { entries: 437, recoveries: 736, addOns: 0 },
    { seatedWithoutAddOn: 300, addOnOver: false },
    'mtt'
  );
/** The head every player carries, in cents: the event's own bounty of 1.00 (EVENT_ROW.bounty_amount), about 1.6 big blinds
 *  of chips here: enough for the exact head to call a marginal hand, not enough to pay for the players behind. */
const HEAD_CENTS = 100;
/**
 * Seat 6 is first in, all in for `jam` chips (big blind 6,000); the Horse is on the button (seat 7, 20 bb) and covers
 * it; both blinds can still act behind. At 26,000 and 28,000 the first-caller table DRAWS its answer for a band of
 * hands (the call probability is strictly between 0 and 1); at 48,000 its answer for a hand is the same on every seed.
 */
export function built(
  hand: string,
  jam: number,
  extra: Record<string, unknown> = {},
  heroStack = TABLE[7]!
): State {
  const stacks = { ...TABLE, 6: jam, 7: heroStack };
  const byUser: Record<string, number> = {};
  for (const [s, v] of Object.entries(stacks)) byUser[uid(Number(s))] = v;
  const tournament = {
    ...NO_BOUNTY,
    ...BOUNTY_FREEZEOUT,
    satellite: false,
    playersLeft: 100,
    spotsPaid: 13,
    inMoney: false,
    finalTable: false,
    nearBubble: false,
    lateRegistrationOpen: true,
    reentryOpen: true,
    rebuyOpen: false,
    payoutPct: repositoryPayoutLadder(100),
    stacks: [...Object.values(stacks), ...Array.from({ length: 91 }, (_, i) => 40_000 + 1_000 * i)],
    stackByUser: byUser,
    contextStatus: 'complete',
    finalPoolCentsPerChip: POOL_PER_CHIP(),
    meanBountyCents: HEAD_CENTS,
    bountyByUser: Object.fromEntries(Object.keys(stacks).map((s) => [uid(Number(s)), HEAD_CENTS])),
    ...extra,
  };
  const { gs, hero } = buildSpot({ stacks, hero: 7, hand, jammer: 6, tournament } as SpotSpec);
  return { player: hero, gs, style: STYLE.style, mods: STYLE.mods };
}
export const JAMS = [26_000, 28_000, 48_000] as const;
export const CLASSES = HOLDEM_CLASSES.filter((_, i) => i % 2 === 0);
/** The same first calls with the three flags false: an event that is not a bounty event (no pool, no factor, no head). */
export const PLAIN = { ...NO_BOUNTY, bountyByUser: {} };
export const builtBounty = (): State[] => JAMS.flatMap((jam) => CLASSES.map((h) => built(h, jam)));
export const builtPlain = (): State[] =>
  JAMS.flatMap((jam) => CLASSES.map((h) => built(h, jam, PLAIN)));
export const allStates = (): State[] => [...realStates(), ...builtBounty(), ...builtPlain()];
