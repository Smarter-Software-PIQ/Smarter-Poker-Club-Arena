/**
 * LAW: omahaWideThreeBettorPriceHonorsContinuationAndOopCall IS CHEAP (default OFF; 2026-12-29).
 * Decisions with omahaWideThreeBettorPriceHonorsContinuationAndOopCall on cost under 1.5 times the same
 * decisions off, measured on against off on this machine (src/testing/relativeCost.ts).
 */
import { afterEach, describe, expect, it } from 'vitest';
import { seedFastRandom } from './HorseEval.js';
import { HorseLogic, type HorseDecideOpts, type HorseGameStateV2 } from './HorseLogic.js';
import { HorseMind } from './HorseMind.js';
import {
  decayAndAdd,
  exploitHandIncrements,
  freshExploitCounters,
  type ExploitCounters,
} from './HorseOpponentExploit.js';
import { medianCostLine, medianCostOf } from '../testing/medianCost.js';
import { measureRelativeCost } from '../testing/relativeCost.js';
import type { ActionRecord, Card, CardRank, CardSuit, SeatPlayer } from '../types.js';

const HERO_ID = '11111111-1111-4111-8111-111111111101';
const VILLAIN_ID = '22222222-2222-4222-8222-222222222202';
const BASE_MODS = {
  aggression: 1,
  bluffFreq: 1,
  tightness: 1,
  callDown: 1,
  betSizing: 1,
} as const;
const SUITS: Record<string, CardSuit> = {
  s: 'spades',
  h: 'hearts',
  d: 'diamonds',
  c: 'clubs',
};

function cards(spec: string): Card[] {
  return spec.split('-').map((t) => ({ rank: t[0] as CardRank, suit: SUITS[t[1]!]! }));
}

function buildManiacCounters(): ExploitCounters {
  const id = 'v';
  const c = freshExploitCounters();
  for (let i = 0; i < 120; i++) {
    const actions = [
      ...(i % 3 !== 1
        ? [{ userId: 'o', action: 'raise', stage: 'preflop', origin: 'player' }]
        : []),
      {
        userId: id,
        action: i % 3 === 2 ? 'fold' : 'raise',
        stage: 'preflop',
        origin: 'player',
      },
    ];
    const inc = exploitHandIncrements(actions as never).get(id);
    if (inc) decayAndAdd(c, inc);
  }
  return c;
}

const MANIAC_COUNTERS = buildManiacCounters();

function spot(variant: 'plo4' | 'plo5', heroSpec: string, stackBB: number) {
  const bb = 2;
  const openTo = 7;
  const threeBetTo = 24;
  const start = stackBB * bb;
  const players: SeatPlayer[] = [
    {
      seat: 1,
      user_id: VILLAIN_ID,
      username: 'V',
      stack: start - threeBetTo,
      bet: threeBetTo,
      totalInvested: threeBetTo,
      cards: [],
      is_folded: false,
      is_all_in: false,
      is_sitting_out: false,
    },
    {
      seat: 2,
      user_id: 's2',
      username: 'S2',
      stack: start - 1,
      bet: 1,
      totalInvested: 1,
      cards: [],
      is_folded: true,
      is_all_in: false,
      is_sitting_out: false,
    },
    {
      seat: 3,
      user_id: 's3',
      username: 'S3',
      stack: start - 2,
      bet: 2,
      totalInvested: 2,
      cards: [],
      is_folded: true,
      is_all_in: false,
      is_sitting_out: false,
    },
    {
      seat: 4,
      user_id: HERO_ID,
      username: 'H',
      stack: start - openTo,
      bet: openTo,
      totalInvested: openTo,
      cards: cards(heroSpec),
      is_folded: false,
      is_all_in: false,
      is_sitting_out: false,
    },
  ];
  const actionHistory: ActionRecord[] = [
    {
      stage: 'preflop',
      seat: 4,
      userId: HERO_ID,
      action: 'raise',
      amount: openTo,
      isFullRaise: true,
      origin: 'player',
      timestamp: 1000,
    } as unknown as ActionRecord,
    {
      stage: 'preflop',
      seat: 1,
      userId: VILLAIN_ID,
      action: 'raise',
      amount: threeBetTo,
      isFullRaise: true,
      origin: 'player',
      timestamp: 1100,
    } as unknown as ActionRecord,
  ];
  const gs: HorseGameStateV2 = {
    stateSchemaVersion: 1,
    stage: 'preflop',
    gameVariant: variant,
    gameMode: 'cash',
    format: 'cash',
    smallBlind: 1,
    bigBlind: bb,
    ante: 0,
    pot: 34,
    contestablePot: 34,
    currentBet: threeBetTo,
    toCall: 17,
    minRaiseTo: 41,
    maxRaiseTo: 75,
    dealerSeat: 1,
    dealtSeatIds: [1, 2, 3, 4],
    communityCards: [],
    players,
    actionHistory,
    legalActions: ['fold', 'call', 'raise'],
  } as unknown as HorseGameStateV2;
  return { player: players[3]!, gs };
}

const SPOTS = [
  spot('plo5', 'As-Jc-Jh-Th-8c', 110),
  spot('plo5', 'Ad-7h-6d-5d-4h', 110),
  spot('plo5', 'Ah-Kc-Kh-3s-2s', 250),
  spot('plo5', 'Kd-9s-6c-3h-2d', 110),
  spot('plo4', 'As-Jh-Jd-9s', 110),
  spot('plo4', 'Ks-Kd-8s-8h', 250),
];

describe('omahaWideThreeBettorPriceHonorsContinuationAndOopCall is cheap', () => {
  afterEach(() => {
    HorseMind.reset();
  });

  it('on costs under 1.5 times the same decisions off (relative cost)', () => {
    HorseMind.reset();
    HorseMind.importDurableOpponentProfiles([
      {
        user_id: VILLAIN_ID,
        variant: 'plo5',
        mode: 'cash',
        size: 'short',
        observed_hands: 300,
        initialized: true,
        counters: structuredClone(MANIAC_COUNTERS),
      },
      {
        user_id: VILLAIN_ID,
        variant: 'plo4',
        mode: 'cash',
        size: 'short',
        observed_hands: 300,
        initialized: true,
        counters: structuredClone(MANIAC_COUNTERS),
      },
    ]);

    const run = (on: boolean) => {
      const opts: HorseDecideOpts = {
        telemetry: false,
        observeMind: false,
        decisionTimeMs: 1798567200000,
        omahaOopReraisedPotStrongRange: true,
        ...(on ? { omahaWideThreeBettorPriceHonorsContinuationAndOopCall: true } : {}),
      };
      for (let i = 0; i < SPOTS.length; i++) {
        seedFastRandom(101 + i);
        const s = SPOTS[i]!;
        HorseLogic.decide(s.player, s.gs, 'balanced', BASE_MODS, opts);
      }
    };

    const cost = medianCostOf(() =>
      measureRelativeCost(
        () => run(true),
        () => run(false),
        { warmupRounds: 1, rounds: 3 }
      )
    );
    console.info(
      medianCostLine('omahaWideThreeBettorPriceHonorsContinuationAndOopCall on / off', cost)
    );
    expect(cost.ratio).toBeLessThan(1.5);
  }, 300_000);
});
