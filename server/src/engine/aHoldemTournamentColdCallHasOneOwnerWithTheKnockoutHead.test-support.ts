/** Shared inputs of the laws of aHoldemTournamentColdCallHasOneOwnerWithTheKnockoutHead (moved out of the law file 2026-12-30, unchanged). */
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gunzipSync } from 'node:zlib';
import { expect, it } from 'vitest';
import {
  HorseLogic,
  coldCallBehindOfLastDecision,
  holdemColdCallBehindRead,
  holdemExactHeadOfLastDecision,
} from './HorseLogic.js';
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
import { type PairAnswer } from '../testing/optionPairPerSeed.js';

export const HERE = dirname(fileURLToPath(import.meta.url));
export const REPO = join(HERE, '..', '..', '..');
export const REAL_NODES = join(REPO, 'scripts', 'ops', 'horse-flag-off-real-nodes');
export const OPT = 'holdemTournamentColdCallHasOneOwnerWithTheKnockoutHead';
export const OLD = 'holdemTournamentColdCallPricesThePlayersBehind';
export const KO = 'holdemTournamentKnockoutHeadIsExactAndTheJamIsReadByRole';
export const PRICED = 'holdemTournamentAllInCallIsPriced';
export const PRIZE = 'holdemTournamentAllInCallIsPricedOnPrizeAndOverCalls';
export const FOLD = 'holdem_tournament_cold_call_one_owner_fold';
export const HEAD_FOLD = 'holdem_tournament_cold_call_one_owner_head_call_fold';
/** Bar B8: at least 16 seeds. The first three are the grade's. */
export const SEEDS = [1, 7, 42, 2, 3, 5, 11, 13, 17, 19, 23, 29, 31, 37, 41, 43] as const;
export const PAIR_SEEDS = [1, 7, 42] as const;
export const FIXED_NOW_MS = Date.UTC(2026, 11, 26, 12);
export const STYLE = JSON.parse(
  readFileSync(join(HERE, 'ABountyOnlyEventKeepsTheReferenceAction.fixture.json'), 'utf8')
) as { style: unknown; mods: unknown };

/** The switch states this law tests are stated here, never taken from the live file (only the rest of the snapshot is). */
export const STATED = {
  ...KNOCKOUT_HEAD_OWNERS_OFF,
  [PRICED]: true,
  [PRIZE]: false,
  [OLD]: false,
  [OPT]: false,
};
export let LIVE: Record<string, unknown> = {};
export let BASE: Record<string, unknown> = {};
export async function loadBase(): Promise<void> {
  enableBrainTelemetry();
  LIVE = await productionDecideOpts();
  BASE = { ...LIVE, telemetry: true, observeMind: false, decisionTimeMs: FIXED_NOW_MS, ...STATED };
}

export interface State {
  player: unknown;
  gs: unknown;
  style: unknown;
  mods: unknown;
}
export interface Run {
  answer: PairAnswer;
  fires: string[];
  next: number;
  coldChanged: boolean;
  coldAsked: 'table_call' | 'head_call' | null;
  coldNote: boolean;
  headCalls: boolean;
}
export function decide(
  st: State,
  opts: Record<string, unknown>,
  seed: number,
  base: Record<string, unknown> = BASE
): Run {
  const s = structuredClone(st);
  HorseMind.reset();
  seedFastRandom(seed);
  seedHorseBetSizeRandom(seed ^ 0x5bd1e995);
  seedHorseTimingRandom(seed ^ 0x9e3779b9);
  drainFires();
  const all = { ...base, ...opts };
  const d = HorseLogic.decide(
    s.player as never,
    s.gs as never,
    s.style as never,
    s.mods as never,
    all as never
  ) as { action: string; amount?: number };
  const coldOn = all[OPT] === true || all[OLD] === true;
  const cold = coldOn ? coldCallBehindOfLastDecision() : null;
  const head = all[KO] === true ? holdemExactHeadOfLastDecision() : null;
  return {
    answer: [d.action, d.amount ?? null],
    fires: drainFires().map((f) => f.feature),
    next: fastRandom(),
    coldChanged: cold?.changed === true,
    coldAsked: cold?.asked ?? null,
    coldNote: cold !== null,
    headCalls: head?.path === 'chart_call' && head.changed === true,
  };
}
/** What the chip price with the players behind says of the state itself (no seed, no note): it folds the first call. */
export function priceFolds(st: State): boolean {
  const s = structuredClone(st);
  HorseMind.reset();
  const noteBefore = coldCallBehindOfLastDecision();
  drainFires();
  const read = holdemColdCallBehindRead(
    s.player as never,
    s.gs as never,
    {
      ...BASE,
      [OPT]: true,
    } as never
  );
  // it only reads: no receipt fires and the decision's own note is left as it was
  expect(drainFires()).toEqual([]);
  expect(coldCallBehindOfLastDecision()).toBe(noteBefore);
  return read?.gives === true;
}
export const answersOf = (st: State, opts: Record<string, unknown>) =>
  new Set(SEEDS.map((seed) => decide(st, opts, seed).answer.join(':')));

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

// ---- built first calls in a bounty event
export const TABLE: Record<number, number> = {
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
export const EVENT_ROW = {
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
export const POOL_PER_CHIP = () =>
  finalPoolPerChipOfRow(
    EVENT_ROW,
    { entries: 437, recoveries: 736, addOns: 0 },
    { seatedWithoutAddOn: 300, addOnOver: false },
    'mtt'
  );
/** The head every player carries, in cents: the event's own bounty of 1.00 (EVENT_ROW.bounty_amount), about 1.6 big blinds
 *  of chips here: enough for the exact head to call a marginal hand, not enough to pay for the players behind. */
export const HEAD_CENTS = 100;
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
export const builtStates = (): State[] => JAMS.flatMap((jam) => CLASSES.map((h) => built(h, jam)));
