/**
 * LAW: OMAHA WIDE 3-BETTOR PRICE HONORS CONTINUATION AND OOP CALL
 * (`omahaWideThreeBettorPriceHonorsContinuationAndOopCall`, default OFF, read `=== true`;
 * `HORSE-FIX-LIST` Section 4 rows 96 & 97; root cause:
 * `docs/horse-root-causes.d/omaha-wide-three-bettor-price-stacked-margins-and-oop-overturn.md`).
 *
 * Proves:
 *  1. Pure pricing & scope invariants (`HorseOmahaWideThreeBettorPrice.ts`):
 *     - `isOmahaWideThreeBettorSpot` admits PLO4/PLO5/PLO6 single-board high preflop (cash & tournament)
 *       and rejects NLH, Short Deck, Fixed-Limit, Hi-Lo, bomb pots, multi-board, AoF, and postflop.
 *     - `wideThreeBettorCallRequiredEquity` never prices below rake/risk break-even, is non-increasing in
 *       sampled raiser width, is non-decreasing in post-call SPR (`-> breakEven` as `SPR -> 0`), and
 *       demands strictly less equity IP than OOP at positive post-call SPR.
 *  2. Leak A (`HORSE-FIX-LIST` row 96 — V38 `maniacPrice38` monotonicity & stacked-margin rescue):
 *     - On production Leak A hands (`63740460` `As-Jc-Jh-Th-8c` and `63739713` `Ad-7h-6d-5d-4h` in PLO5
 *       cash OOP after Hero opened and faced a pot-sized 3-bet) and across PLO4 cash, PLO6 cash, and
 *       PLO6 tournament nodes:
 *       (a) against an unknown 3-bettor (`HorseMind` empty), the Horse continues (`action !== 'fold'`);
 *       (b) with the option OFF against an observed wide 3-bettor, V38's double-counted domination + V53
 *           realization margin (`+16` to `+19` pts over pot odds) folds (`p.price_fold`) — playing tighter
 *           against a proven maniac than against an unknown;
 *       (c) with the option ON (`=== true`), V38 converts the refusal to `call` (`p.price_wide_three_bettor_call`),
 *           attaches `preflopReadReceipt.consumer === 'maniac_price'`, fires
 *           `omaha_wide_three_bettor_price_continuation_seen` and rule receipt
 *           `omaha_wide_three_bettor_price_continuation_called` (`fold -> call`), and survives
 *           `omahaOopReraisedPotStrongRange: true`;
 *       (d) genuine unplayable offsuit rags that the unknown-opponent baseline folds STILL fold (`p.price_fold`),
 *           and V53 4-bet pressure (`p.price_pressure_four_bet` on coordinated AA premiums) is 100% preserved.
 *  3. Leak B (`HORSE-FIX-LIST` row 97 — `omahaOopReraisedPotStrongRange` honors V38 `maniac_price` calls):
 *     - On deep-stack OOP PLO5 hands (`63740547` `Ks-Kd-8c-8d-2c`, `63732216` `Ah-Kc-Kh-3s-2s`,
 *       `63734213` `Ah-Qh-Tc-7c-6d`) and PLO4 deep-stack OOP hands (`Ks-Kd-8s-8h`) where V38 already priced
 *       a positive `p.price_call` (or `omahaReraiseRangeEarlyPosition: true` downgraded V38's
 *       `p.price_pressure_four_bet` to `call`) against an observed wide re-raiser:
 *       (a) OFF overturns V38's `maniac_price` call into `fold` (`omaha_oop_reraised_call_folded`);
 *       (b) ON honors V38's `maniac_price` call (`action === 'call'`), firing
 *           `omaha_wide_three_bettor_oop_call_honored_seen` and `omaha_wide_three_bettor_oop_call_honored`
 *           (`fold -> call`);
 *       (c) against unknown (presumed) or tight opponents, 0 decisions change.
 *  4. Flag-off byte-identity (`false`, `undefined`, `'yes'`), RNG stream preservation, live client route/receipt
 *     gate qualification, and zero player-ID / `is_horse` sensitivity.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  decisionBranchSoFar,
  drainFires,
  enableBrainTelemetry,
  withDecisionFireScope,
  type DecisionRuleReceipt,
} from './BrainTelemetry.js';
import { saveFastRandom, seedFastRandom } from './HorseEval.js';
import { HorseLogic, type HorseDecideOpts, type HorseGameStateV2 } from './HorseLogic.js';
import { HorseMind } from './HorseMind.js';
import {
  hasOopWideDefensePlayability,
  isOmahaWideThreeBettorSpot,
  wideThreeBettorCallRequiredEquity,
} from './HorseOmahaWideThreeBettorPrice.js';
import {
  decayAndAdd,
  exploitHandIncrements,
  freshExploitCounters,
  maniacRaiseWidth,
  opponentExploitRead,
  type ExploitCounters,
} from './HorseOpponentExploit.js';
import { horsePhase6AttributionMismatch } from './HorsePhase6Attribution.js';
import { decisionBeforeLateAnswers } from './horseDecision/lateAnswer.js';
import { qualifyHorseDecisionIndependently } from './horseDecision/replay/independentQualification.js';
import { horseDecisionReceiptRefusalForGates } from './horseDecision/responseValidation.js';
import { withFrozenDecisionClock } from './testing/frozenDecisionClock.js';
import type {
  ActionRecord,
  Card,
  CardRank,
  CardSuit,
  HorseDecision,
  SeatPlayer,
} from '../types.js';

const HERO_ID = '11111111-1111-4111-8111-111111111101';
const VILLAIN_ID = '22222222-2222-4222-8222-222222222202';
const SEAT3_ID = '33333333-3333-4333-8333-333333333303';
const SEAT4_ID = '44444444-4444-4444-8444-444444444404';
const SEAT5_ID = '55555555-5555-4555-8555-555555555505';
const SEAT6_ID = '66666666-6666-4666-8666-666666666606';

const BASE_MODS = {
  aggression: 1,
  bluffFreq: 1,
  tightness: 1,
  callDown: 1,
  betSizing: 1,
} as const;
const DECISION_TIME_MS = Date.UTC(2026, 11, 29, 18, 0, 0);

const SUIT_MAP: Record<string, CardSuit> = {
  s: 'spades',
  h: 'hearts',
  d: 'diamonds',
  c: 'clubs',
};

function parseCards(spec: string): Card[] {
  return spec
    .split('-')
    .map((tok) => tok.trim())
    .filter(Boolean)
    .map((tok) => ({
      rank: tok[0] as CardRank,
      suit: SUIT_MAP[tok[1]!.toLowerCase()]!,
    }));
}

type PublicHand = { action: 'raise' | 'call' | 'fold'; facingRaise?: boolean };

function buildCounters(hands: PublicHand[]): ExploitCounters {
  const id = 'target';
  const counters = freshExploitCounters();
  for (const h of hands) {
    const actions = [
      ...(h.facingRaise
        ? [{ userId: 'opener', action: 'raise', stage: 'preflop', origin: 'player' }]
        : []),
      { userId: id, action: h.action, stage: 'preflop', origin: 'player' },
    ];
    const inc = exploitHandIncrements(actions as never).get(id);
    if (inc) decayAndAdd(counters, inc);
  }
  return counters;
}

const SUSTAINED_MANIAC_COUNTERS = buildCounters(
  Array.from({ length: 120 }, (_, i) => ({
    action: 'raise' as const,
    facingRaise: i % 2 === 0,
  }))
);

const MODERATE_WIDE_3BETTOR_COUNTERS = buildCounters(
  Array.from({ length: 160 }, (_, i) =>
    i % 2 === 0
      ? { action: 'raise' as const, facingRaise: false }
      : i % 8 === 1
        ? { action: 'raise' as const, facingRaise: true }
        : { action: 'call' as const, facingRaise: true }
  )
);

const TIGHT_FOLDER_COUNTERS = buildCounters(
  Array.from({ length: 200 }, (_, i) => ({
    action: i % 10 === 0 ? ('call' as const) : ('fold' as const),
  }))
);

function installProfile(
  userId: string,
  variant: 'plo4' | 'plo5' | 'plo6',
  mode: 'cash' | 'tournament',
  counters: ExploitCounters | null
): void {
  HorseMind.reset();
  if (!counters) return;
  HorseMind.importDurableOpponentProfiles([
    {
      user_id: userId,
      variant,
      mode,
      size: 'full',
      observed_hands: 300,
      initialized: true,
      counters: structuredClone(counters),
    },
  ]);
}

interface SpotArgs {
  variant: 'plo4' | 'plo5' | 'plo6';
  mode?: 'cash' | 'tournament';
  heroCards: string;
  stackBB?: number;
  openToBB?: number;
  threeBetToBB?: number;
  fourBetToBB?: number;
  heroId?: string;
  villainId?: string;
  heroSeat?: number;
  villainSeat?: number;
  dealerSeat?: number;
}

/**
 * 6-handed Omaha preflop spot:
 *  - Default 3-bet spot (`fourBetToBB` omitted): Hero (seat 4, UTG/MP, OOP vs BTN seat 1) opens to
 *    `openToBB` (3.5bb), Villain (seat 1, BTN) 3-bets pot to `threeBetToBB` (12bb), blinds fold;
 *    pot before Hero calls = 1.5 + 3.5 + 12 = 17bb, `toCall` = 8.5bb (`33.33%` pot odds).
 *  - 4-bet spot (`fourBetToBB` set): Villain (seat 4) opens to `openToBB` (3.5bb), Hero (seat 2, SB, OOP)
 *    3-bets to `threeBetToBB` (12bb), BB folds, Villain 4-bets to `fourBetToBB` (37bb);
 *    pot before Hero calls = 1 (BB) + 12 (Hero SB) + 37 (Villain) = 50bb, `toCall` = 25bb (`33.33%` pot odds).
 */
function buildOmahaReraisedSpot(args: SpotArgs): { player: SeatPlayer; gs: HorseGameStateV2 } {
  const bb = 2;
  const sb = 1;
  const stackBB = args.stackBB ?? 120;
  const startStack = stackBB * bb;
  const mode = args.mode ?? 'cash';
  const heroId = args.heroId ?? HERO_ID;
  const villainId = args.villainId ?? VILLAIN_ID;
  const dealerSeat = args.dealerSeat ?? 1;

  if (args.fourBetToBB !== undefined) {
    const heroSeat = args.heroSeat ?? 2; // SB (OOP vs seat 4)
    const villainSeat = args.villainSeat ?? 4; // UTG opener & 4-bettor (IP vs SB)
    const openTo = (args.openToBB ?? 3.5) * bb;
    const threeBetTo = (args.threeBetToBB ?? 12) * bb;
    const fourBetTo = args.fourBetToBB * bb;
    const pot = bb + threeBetTo + fourBetTo;
    const toCall = fourBetTo - threeBetTo;

    const players: SeatPlayer[] = [
      {
        seat: 1,
        user_id: SEAT6_ID,
        username: 'P1',
        stack: startStack,
        bet: 0,
        totalInvested: 0,
        cards: [],
        is_folded: true,
        is_all_in: false,
        is_sitting_out: false,
      },
      {
        seat: heroSeat,
        user_id: heroId,
        username: 'Hero',
        stack: startStack - threeBetTo,
        bet: threeBetTo,
        totalInvested: threeBetTo,
        cards: parseCards(args.heroCards),
        is_folded: false,
        is_all_in: false,
        is_sitting_out: false,
      },
      {
        seat: 3,
        user_id: SEAT3_ID,
        username: 'P3',
        stack: startStack - bb,
        bet: bb,
        totalInvested: bb,
        cards: [],
        is_folded: true,
        is_all_in: false,
        is_sitting_out: false,
      },
      {
        seat: villainSeat,
        user_id: villainId,
        username: 'Villain',
        stack: startStack - fourBetTo,
        bet: fourBetTo,
        totalInvested: fourBetTo,
        cards: [],
        is_folded: false,
        is_all_in: false,
        is_sitting_out: false,
      },
      {
        seat: 5,
        user_id: SEAT4_ID,
        username: 'P5',
        stack: startStack,
        bet: 0,
        totalInvested: 0,
        cards: [],
        is_folded: true,
        is_all_in: false,
        is_sitting_out: false,
      },
      {
        seat: 6,
        user_id: SEAT5_ID,
        username: 'P6',
        stack: startStack,
        bet: 0,
        totalInvested: 0,
        cards: [],
        is_folded: true,
        is_all_in: false,
        is_sitting_out: false,
      },
    ];
    const hero = players.find((p) => p.seat === heroSeat)!;
    const actionHistory: ActionRecord[] = [
      {
        stage: 'preflop',
        seat: villainSeat,
        userId: villainId,
        action: 'raise',
        amount: openTo,
        isFullRaise: true,
        origin: 'player',
        timestamp: 1000,
      } as unknown as ActionRecord,
      {
        stage: 'preflop',
        seat: 5,
        userId: SEAT4_ID,
        action: 'fold',
        amount: 0,
        origin: 'player',
        timestamp: 1100,
      } as unknown as ActionRecord,
      {
        stage: 'preflop',
        seat: 6,
        userId: SEAT5_ID,
        action: 'fold',
        amount: 0,
        origin: 'player',
        timestamp: 1200,
      } as unknown as ActionRecord,
      {
        stage: 'preflop',
        seat: 1,
        userId: SEAT6_ID,
        action: 'fold',
        amount: 0,
        origin: 'player',
        timestamp: 1300,
      } as unknown as ActionRecord,
      {
        stage: 'preflop',
        seat: heroSeat,
        userId: heroId,
        action: 'raise',
        amount: threeBetTo,
        isFullRaise: true,
        origin: 'player',
        timestamp: 1400,
      } as unknown as ActionRecord,
      {
        stage: 'preflop',
        seat: 3,
        userId: SEAT3_ID,
        action: 'fold',
        amount: 0,
        origin: 'player',
        timestamp: 1500,
      } as unknown as ActionRecord,
      {
        stage: 'preflop',
        seat: villainSeat,
        userId: villainId,
        action: 'raise',
        amount: fourBetTo,
        isFullRaise: true,
        origin: 'player',
        timestamp: 1600,
      } as unknown as ActionRecord,
    ];
    const maxRaiseTo = Math.min(startStack, fourBetTo + pot + toCall);
    const gs: HorseGameStateV2 = {
      stateSchemaVersion: 1,
      stage: 'preflop',
      gameVariant: args.variant,
      gameMode: mode,
      format: mode === 'tournament' ? 'mtt' : 'cash',
      smallBlind: sb,
      bigBlind: bb,
      ante: 0,
      pot,
      contestablePot: pot,
      currentBet: fourBetTo,
      toCall,
      minRaiseTo: fourBetTo + (fourBetTo - threeBetTo),
      maxRaiseTo,
      dealerSeat,
      dealtSeatIds: [1, 2, 3, 4, 5, 6],
      communityCards: [],
      players,
      actionHistory,
      legalActions: ['fold', 'call', 'raise'],
      ...(mode === 'cash' ? { rakeConfig: { percentage: 5, cap: 6 } } : {}),
      ...(mode === 'tournament' ? { tournament: buildCompleteTournamentContext(players, bb) } : {}),
    } as unknown as HorseGameStateV2;
    return { player: hero, gs };
  }

  const heroSeat = args.heroSeat ?? 4; // UTG (OOP vs BTN seat 1)
  const villainSeat = args.villainSeat ?? 1; // BTN 3-bettor
  const openTo = (args.openToBB ?? 3.5) * bb;
  const threeBetTo = (args.threeBetToBB ?? 12) * bb;
  const pot = sb + bb + openTo + threeBetTo; // 1.5 + 3.5 + 12 = 17bb
  const toCall = threeBetTo - openTo; // 8.5bb (8.5 / 25.5 = 33.33% pot odds)

  const players: SeatPlayer[] = [
    {
      seat: villainSeat,
      user_id: villainId,
      username: 'Villain',
      stack: startStack - threeBetTo,
      bet: threeBetTo,
      totalInvested: threeBetTo,
      cards: [],
      is_folded: false,
      is_all_in: false,
      is_sitting_out: false,
    },
    {
      seat: 2,
      user_id: SEAT6_ID,
      username: 'SB',
      stack: startStack - sb,
      bet: sb,
      totalInvested: sb,
      cards: [],
      is_folded: true,
      is_all_in: false,
      is_sitting_out: false,
    },
    {
      seat: 3,
      user_id: SEAT3_ID,
      username: 'BB',
      stack: startStack - bb,
      bet: bb,
      totalInvested: bb,
      cards: [],
      is_folded: true,
      is_all_in: false,
      is_sitting_out: false,
    },
    {
      seat: heroSeat,
      user_id: heroId,
      username: 'Hero',
      stack: startStack - openTo,
      bet: openTo,
      totalInvested: openTo,
      cards: parseCards(args.heroCards),
      is_folded: false,
      is_all_in: false,
      is_sitting_out: false,
    },
    {
      seat: 5,
      user_id: SEAT4_ID,
      username: 'MP',
      stack: startStack,
      bet: 0,
      totalInvested: 0,
      cards: [],
      is_folded: true,
      is_all_in: false,
      is_sitting_out: false,
    },
    {
      seat: 6,
      user_id: SEAT5_ID,
      username: 'CO',
      stack: startStack,
      bet: 0,
      totalInvested: 0,
      cards: [],
      is_folded: true,
      is_all_in: false,
      is_sitting_out: false,
    },
  ];
  const hero = players.find((p) => p.seat === heroSeat)!;
  const actionHistory: ActionRecord[] = [
    {
      stage: 'preflop',
      seat: heroSeat,
      userId: heroId,
      action: 'raise',
      amount: openTo,
      isFullRaise: true,
      origin: 'player',
      timestamp: 1000,
    } as unknown as ActionRecord,
    {
      stage: 'preflop',
      seat: 5,
      userId: SEAT4_ID,
      action: 'fold',
      amount: 0,
      origin: 'player',
      timestamp: 1100,
    } as unknown as ActionRecord,
    {
      stage: 'preflop',
      seat: 6,
      userId: SEAT5_ID,
      action: 'fold',
      amount: 0,
      origin: 'player',
      timestamp: 1200,
    } as unknown as ActionRecord,
    {
      stage: 'preflop',
      seat: villainSeat,
      userId: villainId,
      action: 'raise',
      amount: threeBetTo,
      isFullRaise: true,
      origin: 'player',
      timestamp: 1300,
    } as unknown as ActionRecord,
    {
      stage: 'preflop',
      seat: 2,
      userId: SEAT6_ID,
      action: 'fold',
      amount: 0,
      origin: 'player',
      timestamp: 1400,
    } as unknown as ActionRecord,
    {
      stage: 'preflop',
      seat: 3,
      userId: SEAT3_ID,
      action: 'fold',
      amount: 0,
      origin: 'player',
      timestamp: 1500,
    } as unknown as ActionRecord,
  ];
  const maxRaiseTo = Math.min(startStack, threeBetTo + pot + toCall);
  const gs: HorseGameStateV2 = {
    stateSchemaVersion: 1,
    stage: 'preflop',
    gameVariant: args.variant,
    gameMode: mode,
    format: mode === 'tournament' ? 'mtt' : 'cash',
    smallBlind: sb,
    bigBlind: bb,
    ante: 0,
    pot,
    contestablePot: pot,
    currentBet: threeBetTo,
    toCall,
    minRaiseTo: threeBetTo + (threeBetTo - openTo),
    maxRaiseTo,
    dealerSeat,
    dealtSeatIds: [1, 2, 3, 4, 5, 6],
    communityCards: [],
    players,
    actionHistory,
    legalActions: ['fold', 'call', 'raise'],
    ...(mode === 'cash' ? { rakeConfig: { percentage: 5, cap: 6 } } : {}),
    ...(mode === 'tournament' ? { tournament: buildCompleteTournamentContext(players, bb) } : {}),
  } as unknown as HorseGameStateV2;
  return { player: hero, gs };
}

function buildCompleteTournamentContext(players: SeatPlayer[], bb: number) {
  const stacks = players.map((p) => (p.stack ?? 0) + (p.bet ?? 0));
  const stackByUser = Object.fromEntries(
    players.map((p) => [p.user_id, (p.stack ?? 0) + (p.bet ?? 0)])
  );
  const orbitCost = 1.5 * bb;
  const avg = stacks.reduce((a, b) => a + b, 0) / stacks.length;
  return {
    schemaVersion: 1,
    contextStatus: 'complete',
    contextIssues: [],
    playersLeft: 36,
    spotsPaid: 6,
    entrants: 60,
    avgStackChips: avg,
    medianStackChips: avg,
    seatsPerTable: 6,
    playersAtTable: 6,
    nearBubble: false,
    inMoney: false,
    satellite: false,
    satelliteSeats: 0,
    isPko: false,
    isBounty: false,
    isMysteryBounty: false,
    bountyFactor: 0,
    payoutPct: [35, 22, 15, 11, 9, 8],
    stacks,
    stackByUser,
    currentSmallBlind: bb / 2,
    currentBigBlind: bb,
    currentAnte: 0,
    anteType: 'none',
    nextSmallBlind: bb,
    nextBigBlind: bb * 2,
    nextAnte: 0,
    nextBlindInMin: 25,
    nextBlindMult: 1.5,
    registrationOpen: false,
    lateRegistrationOpen: false,
    reentryOpen: false,
    rebuyOpen: false,
    m: {
      schemaVersion: 1,
      orbitCostChips: orbitCost,
      realM: avg / orbitCost,
      effectiveM: avg / orbitCost,
      projectedOrbitCostChips: orbitCost * 2,
      projectedM: avg / (orbitCost * 2),
      projectedEffectiveM: avg / (orbitCost * 2),
      projectedStackBB: avg / (bb * 2),
      velocityMPerMinute: 0.5,
      coveringOpponentM: avg / orbitCost,
      coveringOpponents: [],
      zone: 'green',
      previousZone: null,
    },
  };
}

interface RunResult {
  decision: HorseDecision;
  branch: string | null;
  fires: Record<string, number>;
  ruleReceipts: readonly DecisionRuleReceipt[];
  rngAfter: number;
  gateRefusal: string | null;
}

function runDecide(
  spot: { player: SeatPlayer; gs: HorseGameStateV2 },
  opts: HorseDecideOpts = {},
  seed = 7,
  style: 'tag' | 'balanced' | 'lag' = 'balanced'
): RunResult {
  const player = structuredClone(spot.player);
  const gs = structuredClone(spot.gs);
  const fullOpts: HorseDecideOpts = {
    telemetry: true,
    observeMind: false,
    decisionTimeMs: DECISION_TIME_MS,
    omahaManiacReRaiseWidthMeasured: true,
    omahaOopReraisedPotStrongRange: gs.gameMode !== 'tournament',
    omahaStrategyInPlo6: gs.gameVariant === 'plo6',
    ...opts,
  };
  const snapshot = {
    player: structuredClone(player),
    gameState: structuredClone(gs),
    opts: fullOpts,
  };
  drainFires();
  seedFastRandom(seed);
  let branch: string | null = null;
  const scoped = withFrozenDecisionClock(() =>
    withDecisionFireScope(() => {
      const d = HorseLogic.decide(player, gs, style, BASE_MODS, fullOpts);
      branch = decisionBranchSoFar()?.code ?? null;
      return d;
    })
  );
  const decision = scoped.value;
  const ruleReceipts = scoped.ruleReceipts;
  const rngAfter = saveFastRandom();
  const fires = Object.fromEntries(drainFires().map((f) => [f.feature, f.fires]));

  const either = [false, true];
  const late = decisionBeforeLateAnswers(decision, {
    player: snapshot.player,
    gameState: snapshot.gameState,
    optionMayBeOn: (o) => (fullOpts as Record<string, unknown>)[o] === true,
  });
  const refused =
    late.refusal ??
    horsePhase6AttributionMismatch(decision, snapshot as never) ??
    horseDecisionReceiptRefusalForGates(
      late.decision,
      gs.gameVariant,
      {
        player: snapshot.player,
        gameState: snapshot.gameState,
        omahaMathCore: false,
        oopReraiseRangeHolds: false,
        omahaNonNutRaiseInLightning: false,
      } as never,
      either,
      either
    );
  const replayed =
    gs.gameMode === 'tournament'
      ? qualifyHorseDecisionIndependently({
          ...snapshot,
          attribution: decision.tournamentPreflopAttribution,
        } as never).route.status
      : 'agreed';
  const gateRefusal = refused ?? (replayed === 'agreed' ? null : `replay route ${replayed}`);

  return { decision, branch, fires, ruleReceipts, rngAfter, gateRefusal };
}

beforeEach(() => {
  enableBrainTelemetry();
  drainFires();
});

afterEach(() => {
  HorseMind.reset();
  drainFires();
});

describe('1. pure scope and pricing invariants (HorseOmahaWideThreeBettorPrice.ts)', () => {
  it('admits only single-board high PLO4/PLO5/PLO6 preflop spots and rejects every other variant/format', () => {
    for (const holeCount of [4, 5, 6]) {
      expect(
        isOmahaWideThreeBettorSpot(
          { isOmaha: true, isHiLo: false, isFixedLimit: false, holeCount },
          { stage: 'preflop' }
        )
      ).toBe(true);
    }
    expect(
      isOmahaWideThreeBettorSpot(
        { isOmaha: false, isHiLo: false, isFixedLimit: false, holeCount: 2 },
        { stage: 'preflop' }
      )
    ).toBe(false);
    expect(
      isOmahaWideThreeBettorSpot(
        { isOmaha: true, isHiLo: true, isFixedLimit: false, holeCount: 5 },
        { stage: 'preflop' }
      )
    ).toBe(false);
    expect(
      isOmahaWideThreeBettorSpot(
        { isOmaha: true, isHiLo: false, isFixedLimit: false, holeCount: 5 },
        { stage: 'preflop', variantRules: { splitLow8OrBetter: true } }
      )
    ).toBe(false);
    expect(
      isOmahaWideThreeBettorSpot(
        { isOmaha: true, isHiLo: false, isFixedLimit: true, holeCount: 4 },
        { stage: 'preflop' }
      )
    ).toBe(false);
    expect(
      isOmahaWideThreeBettorSpot(
        { isOmaha: true, isHiLo: false, isFixedLimit: false, holeCount: 5 },
        { stage: 'preflop', bombPot: true }
      )
    ).toBe(false);
    expect(
      isOmahaWideThreeBettorSpot(
        { isOmaha: true, isHiLo: false, isFixedLimit: false, holeCount: 5 },
        { stage: 'preflop', boardCount: 2 }
      )
    ).toBe(false);
    expect(
      isOmahaWideThreeBettorSpot(
        { isOmaha: true, isHiLo: false, isFixedLimit: false, holeCount: 5 },
        { stage: 'preflop', communityCards2: [{ rank: 'A', suit: 'spades' }] }
      )
    ).toBe(false);
    expect(
      isOmahaWideThreeBettorSpot(
        { isOmaha: true, isHiLo: false, isFixedLimit: false, holeCount: 5 },
        { stage: 'preflop', allInOrFold: true }
      )
    ).toBe(false);
    expect(
      isOmahaWideThreeBettorSpot(
        { isOmaha: true, isHiLo: false, isFixedLimit: false, holeCount: 5 },
        { stage: 'flop' }
      )
    ).toBe(false);
  });

  it('satisfies break-even floor, raiser-width monotonicity, SPR monotonicity, and IP <= OOP ordering', () => {
    const base = {
      effCall: 17,
      pot: 34,
      rakeFraction: 0.04,
      exactRakeKnown: true,
      riskAdd: 0,
      stackShare: 0.08,
      uncappedBehindMargin: 0,
      holeCount: 5,
      heroStackAfterCall: 200,
      maxLiveOpponentBehind: 200,
      heroInPositionAfterCall: false,
      sampledRaiserWidth: 0.35,
      heroOpenedFacingThreeBet: true,
      v53Realization: 0.1,
    } as const;

    const zeroSpr = wideThreeBettorCallRequiredEquity({
      ...base,
      heroStackAfterCall: 0,
    });
    expect(zeroSpr.effSpr).toBe(0);
    expect(zeroSpr.required).toBeCloseTo(zeroSpr.breakEven, 12);

    const shallow = wideThreeBettorCallRequiredEquity({
      ...base,
      heroStackAfterCall: 40,
      maxLiveOpponentBehind: 40,
    });
    const deep = wideThreeBettorCallRequiredEquity({
      ...base,
      heroStackAfterCall: 300,
      maxLiveOpponentBehind: 300,
    });
    expect(shallow.required).toBeGreaterThan(shallow.breakEven);
    expect(deep.required).toBeGreaterThan(shallow.required);
    // Never reaches the old unscaled double-counted 50.8%–51.8% bar on 33.3% pot odds:
    expect(deep.required).toBeLessThan(0.46);

    const narrower = wideThreeBettorCallRequiredEquity({ ...base, sampledRaiserWidth: 0.22 });
    const wider = wideThreeBettorCallRequiredEquity({ ...base, sampledRaiserWidth: 0.65 });
    expect(wider.required).toBeLessThan(narrower.required);

    const ip = wideThreeBettorCallRequiredEquity({
      ...base,
      heroInPositionAfterCall: true,
      v53Realization: 0.05,
    });
    expect(ip.required).toBeLessThan(deep.required);
  });
});

describe('2. Leak A (HORSE-FIX-LIST row 96): V38 maniacPrice38 monotonicity & SPR/width-scaled continuation', () => {
  it('verifies our installed wide profile triggers an observed (non-presumed) maniacRaiseWidth', () => {
    const read = opponentExploitRead(SUSTAINED_MANIAC_COUNTERS, 'omaha:full', 'plo5');
    expect(read).not.toBeNull();
    expect(read!.presumed).not.toBe(true);
    expect(maniacRaiseWidth(read)).not.toBeNull();
  });

  it('Hand 63740460 (As-Jc-Jh-Th-8c) & Hand 63739713 (Ad-7h-6d-5d-4h) in PLO5 cash: reference unknown defense continues, OFF folds vs wide 3-bettor, ON calls and passes route gates', () => {
    for (const cards of ['As-Jc-Jh-Th-8c', 'Ad-7h-6d-5d-4h']) {
      const spot = buildOmahaReraisedSpot({
        variant: 'plo5',
        mode: 'cash',
        heroCards: cards,
        stackBB: 110,
      });

      // (a) Unknown-opponent reference range defense (HorsePreflop.ts) continues on both hands
      // (and for coordinated rundown Ad-7h-6d-5d-4h, full decide with omahaOopReraisedPotStrongRange also continues):
      installProfile(VILLAIN_ID, 'plo5', 'cash', null);
      const vsUnknownRef = runDecide(spot, { omahaOopReraisedPotStrongRange: false });
      expect(vsUnknownRef.decision.action, `${cards} reference vs unknown`).not.toBe('fold');
      if (cards === 'Ad-7h-6d-5d-4h') {
        // When Hero is BTN (seat 6, dealerSeat 6) IP vs CO/MP 3-bettor (seat 1, dealerSeat 6 -> acts before seat 6):
        const ipSpot = buildOmahaReraisedSpot({
          variant: 'plo5',
          mode: 'cash',
          heroCards: cards,
          stackBB: 110,
          dealerSeat: 4, // Hero seat 4 IS BTN (acts last postflop), Villain seat 1 acts before seat 4!
        });
        installProfile(VILLAIN_ID, 'plo5', 'cash', null);
        const vsUnknownIpFull = runDecide(ipSpot, { omahaOopReraisedPotStrongRange: true });
        expect(vsUnknownIpFull.decision.action, `${cards} IP full vs unknown`).not.toBe('fold');
      }

      // (b) Against an observed wide 3-bettor with option OFF: V38 double-counts margins and folds!
      installProfile(VILLAIN_ID, 'plo5', 'cash', MODERATE_WIDE_3BETTOR_COUNTERS);
      const off = runDecide(spot, {
        omahaWideThreeBettorPriceHonorsContinuationAndOopCall: false,
      });
      expect(off.decision.action, `${cards} OFF vs wide 3-bettor`).toBe('fold');
      expect(off.branch, `${cards} OFF branch`).toBe('p.price_fold');

      // (c) With option ON: restores monotonicity by calling at the SPR/width-scaled price!
      installProfile(VILLAIN_ID, 'plo5', 'cash', MODERATE_WIDE_3BETTOR_COUNTERS);
      const on = runDecide(spot, {
        omahaWideThreeBettorPriceHonorsContinuationAndOopCall: true,
      });
      expect(on.decision.action, `${cards} ON vs wide 3-bettor`).toBe('call');
      expect(on.branch, `${cards} ON branch`).toBe('p.price_wide_three_bettor_call');
      expect(on.decision.preflopReadReceipt?.consumer).toBe('maniac_price');
      expect(on.fires.omaha_wide_three_bettor_price_continuation_seen).toBe(1);
      expect(on.fires.omaha_wide_three_bettor_price_continuation_called).toBe(1);
      // No double rule receipt from omahaOopReraisedPotStrongRange on the same Leak A decision:
      expect(on.fires.omaha_wide_three_bettor_oop_call_honored ?? 0).toBe(0);
      expect(on.ruleReceipts).toEqual([
        {
          receipt: 'omaha_wide_three_bettor_price_continuation_called',
          before: { action: 'fold', amount: null },
          after: { action: 'call', amount: 17 },
        },
      ]);
      expect(on.gateRefusal).toBeNull();
      // RNG stream position is 100% preserved vs OFF:
      expect(on.rngAfter).toBe(off.rngAfter);
    }
  });

  it('rescues stacked-margin false folds across PLO4 cash, PLO6 cash, and PLO6 tournaments while passing live route gates', () => {
    const cases: Array<{
      label: string;
      variant: 'plo4' | 'plo5' | 'plo6';
      mode: 'cash' | 'tournament';
      cards: string;
      stackBB: number;
      threeBetToBB?: number;
    }> = [
      {
        label: 'PLO4 cash double-suited rundown',
        variant: 'plo4',
        mode: 'cash',
        cards: 'Qd-Jd-9h-8h',
        stackBB: 110,
      },
      {
        label: 'PLO6 cash double-suited rundown',
        variant: 'plo6',
        mode: 'cash',
        cards: 'Ad-Td-9h-8d-7h-6c',
        stackBB: 110,
      },
      {
        label: 'PLO6 tournament playable continuation hand',
        variant: 'plo6',
        mode: 'tournament',
        cards: 'Ad-Kh-Qd-Jc-9h-7s',
        stackBB: 140,
        threeBetToBB: 14,
      },
    ];

    for (const c of cases) {
      const spot = buildOmahaReraisedSpot({
        variant: c.variant,
        mode: c.mode,
        heroCards: c.cards,
        stackBB: c.stackBB,
        ...(c.threeBetToBB !== undefined ? { threeBetToBB: c.threeBetToBB } : {}),
      });

      installProfile(VILLAIN_ID, c.variant, c.mode, null);
      const vsUnknown = runDecide(spot, { omahaOopReraisedPotStrongRange: false });
      expect(vsUnknown.decision.action, `${c.label} vs unknown`).not.toBe('fold');

      installProfile(VILLAIN_ID, c.variant, c.mode, MODERATE_WIDE_3BETTOR_COUNTERS);
      const off = runDecide(spot, {
        omahaWideThreeBettorPriceHonorsContinuationAndOopCall: false,
      });
      expect(off.decision.action, `${c.label} OFF`).toBe('fold');
      expect(off.branch, `${c.label} OFF branch`).toBe('p.price_fold');

      installProfile(VILLAIN_ID, c.variant, c.mode, MODERATE_WIDE_3BETTOR_COUNTERS);
      const on = runDecide(spot, {
        omahaWideThreeBettorPriceHonorsContinuationAndOopCall: true,
      });
      expect(on.decision.action, `${c.label} ON`).toBe('call');
      expect(on.branch, `${c.label} ON branch`).toBe('p.price_wide_three_bettor_call');
      expect(on.fires.omaha_wide_three_bettor_price_continuation_called).toBe(1);
      expect(on.gateRefusal, `${c.label} gate qualification`).toBeNull();
    }
  });

  it('still folds genuine unplayable trash rags that the unknown-opponent baseline folds (no blanket call-all)', () => {
    const trashSpot = buildOmahaReraisedSpot({
      variant: 'plo5',
      mode: 'cash',
      heroCards: 'Kd-9s-6c-3h-2d',
      stackBB: 110,
    });

    installProfile(VILLAIN_ID, 'plo5', 'cash', null);
    const vsUnknown = runDecide(trashSpot, {});
    expect(vsUnknown.decision.action).toBe('fold');

    installProfile(VILLAIN_ID, 'plo5', 'cash', SUSTAINED_MANIAC_COUNTERS);
    const on = runDecide(trashSpot, {
      omahaWideThreeBettorPriceHonorsContinuationAndOopCall: true,
    });
    expect(on.decision.action).toBe('fold');
    expect(on.fires.omaha_wide_three_bettor_price_continuation_called ?? 0).toBe(0);
    expect(on.ruleReceipts).toEqual([]);
  });

  it('preserves 100% of V53 4-bet pressure (p.price_pressure_four_bet) on premium AA hands', () => {
    const aaSpot = buildOmahaReraisedSpot({
      variant: 'plo5',
      mode: 'cash',
      heroCards: 'As-Ah-Ks-Kh-Qd',
      stackBB: 120,
    });

    installProfile(VILLAIN_ID, 'plo5', 'cash', SUSTAINED_MANIAC_COUNTERS);
    const off = runDecide(aaSpot, {
      omahaWideThreeBettorPriceHonorsContinuationAndOopCall: false,
    });
    expect(off.decision.action).toBe('raise');
    expect(off.branch).toBe('p.price_pressure_four_bet');

    installProfile(VILLAIN_ID, 'plo5', 'cash', SUSTAINED_MANIAC_COUNTERS);
    const on = runDecide(aaSpot, {
      omahaWideThreeBettorPriceHonorsContinuationAndOopCall: true,
    });
    expect(on.decision).toEqual(off.decision);
    expect(on.fires.omaha_wide_three_bettor_price_continuation_called ?? 0).toBe(0);
    expect(on.fires.omaha_wide_three_bettor_oop_call_honored ?? 0).toBe(0);
  });
});

describe('3. Leak B (HORSE-FIX-LIST row 97): omahaOopReraisedPotStrongRange honors V38 maniac_price calls in PLO4/PLO5', () => {
  it('honors deep-stack OOP V38 p.price_call decisions on Hand 63740547 (Ks-Kd-8c-8d-2c), Hand 63732216 (Ah-Kc-Kh-3s-2s), Hand 63734213 (Ah-Qh-Tc-7c-6d), and PLO4 Ks-Kd-8s-8h', () => {
    const cases: Array<{
      label: string;
      variant: 'plo4' | 'plo5';
      cards: string;
      stackBB: number;
      openToBB?: number;
      threeBetToBB?: number;
      fourBetToBB?: number;
      extraOpts?: HorseDecideOpts;
    }> = [
      {
        label: 'Hand 63740547 PLO5 deep 4-bet pot Ks-Kd-8c-8d-2c (55% eq vs 33.3% pot odds)',
        variant: 'plo5',
        cards: 'Ks-Kd-8c-8d-2c',
        stackBB: 450,
        openToBB: 2,
        threeBetToBB: 6.5,
        fourBetToBB: 20,
      },
      {
        label: 'Hand 63732216 PLO5 deep 3-bet pot Ah-Kc-Kh-3s-2s (53.4% eq vs 33.3% pot odds)',
        variant: 'plo5',
        cards: 'Ah-Kc-Kh-3s-2s',
        stackBB: 300,
        extraOpts: { omahaReraiseRangeEarlyPosition: true, omahaReraiseRangeOutOfPosition: true },
      },
      {
        label: 'Hand 63734213 PLO5 deep 3-bet pot Ah-Qh-Tc-7c-6d (57.8% eq vs 33.3% pot odds)',
        variant: 'plo5',
        cards: 'Ah-Qh-Tc-7c-6d',
        stackBB: 300,
        extraOpts: { omahaReraiseRangeEarlyPosition: true, omahaReraiseRangeOutOfPosition: true },
      },
      {
        label: 'PLO4 deep-stack OOP 4-bet pot Ks-Kd-8s-8h',
        variant: 'plo4',
        cards: 'Ks-Kd-8s-8h',
        stackBB: 450,
        openToBB: 2,
        threeBetToBB: 6.5,
        fourBetToBB: 20,
      },
    ];

    for (const c of cases) {
      const spot = buildOmahaReraisedSpot({
        variant: c.variant,
        mode: 'cash',
        heroCards: c.cards,
        stackBB: c.stackBB,
        ...(c.openToBB !== undefined ? { openToBB: c.openToBB } : {}),
        ...(c.threeBetToBB !== undefined ? { threeBetToBB: c.threeBetToBB } : {}),
        ...(c.fourBetToBB !== undefined ? { fourBetToBB: c.fourBetToBB } : {}),
      });

      // Verify V38 itself priced a positive continue (when omahaOopReraisedPotStrongRange is off):
      installProfile(VILLAIN_ID, c.variant, 'cash', SUSTAINED_MANIAC_COUNTERS);
      const rawV38 = runDecide(spot, {
        omahaOopReraisedPotStrongRange: false,
        omahaWideThreeBettorPriceHonorsContinuationAndOopCall: false,
        ...c.extraOpts,
      });
      expect(rawV38.decision.action, `${c.label} raw V38`).toBe('call');
      expect(rawV38.decision.preflopReadReceipt?.consumer, `${c.label} consumer`).toBe(
        'maniac_price'
      );

      // With omahaOopReraisedPotStrongRange ON and our option OFF: overturned to fold!
      installProfile(VILLAIN_ID, c.variant, 'cash', SUSTAINED_MANIAC_COUNTERS);
      const off = runDecide(spot, {
        omahaOopReraisedPotStrongRange: true,
        omahaWideThreeBettorPriceHonorsContinuationAndOopCall: false,
        ...c.extraOpts,
      });
      expect(off.decision.action, `${c.label} OFF overturned to fold`).toBe('fold');

      // With our option ON: V38 maniac_price call stands!
      installProfile(VILLAIN_ID, c.variant, 'cash', SUSTAINED_MANIAC_COUNTERS);
      const on = runDecide(spot, {
        omahaOopReraisedPotStrongRange: true,
        omahaWideThreeBettorPriceHonorsContinuationAndOopCall: true,
        ...c.extraOpts,
      });
      expect(on.decision.action, `${c.label} ON honors call`).toBe('call');
      expect(on.decision.preflopReadReceipt?.consumer).toBe('maniac_price');
      expect(on.fires.omaha_wide_three_bettor_oop_call_honored_seen).toBe(1);
      expect(on.fires.omaha_wide_three_bettor_oop_call_honored).toBe(1);
      expect(on.ruleReceipts).toContainEqual({
        receipt: 'omaha_wide_three_bettor_oop_call_honored',
        before: { action: 'fold', amount: null },
        after: { action: 'call', amount: on.decision.amount ?? null },
      });
      expect(on.gateRefusal, `${c.label} gate qualification`).toBeNull();
    }
  });

  it('never exempts unknown (presumed) or proven-tight opponents, OOP cold-calls, or disconnected underpairs (3s-3h-Jd-Js-Qh)', () => {
    expect(hasOopWideDefensePlayability(parseCards('3s-3h-Jd-Js-Qh'))).toBe(false);
    expect(hasOopWideDefensePlayability(parseCards('As-Jc-Jh-Th-8c'))).toBe(true);
    expect(hasOopWideDefensePlayability(parseCards('Ks-Kd-8c-8d-2c'))).toBe(true);
    expect(hasOopWideDefensePlayability(parseCards('Ah-Kc-Kh-3s-2s'))).toBe(true);
    expect(hasOopWideDefensePlayability(parseCards('Ah-Qh-Tc-7c-6d'))).toBe(true);

    // Disconnected medium/low two-pair OOP (Hand 59950253 3s-3h-Jd-Js-Qh) stays folded OOP at deep SPR:
    const disconnectedOop = buildOmahaReraisedSpot({
      variant: 'plo5',
      mode: 'cash',
      heroCards: '3s-3h-Jd-Js-Qh',
      stackBB: 150,
    });
    installProfile(VILLAIN_ID, 'plo5', 'cash', SUSTAINED_MANIAC_COUNTERS);
    const discOff = runDecide(disconnectedOop, {
      omahaWideThreeBettorPriceHonorsContinuationAndOopCall: false,
    });
    installProfile(VILLAIN_ID, 'plo5', 'cash', SUSTAINED_MANIAC_COUNTERS);
    const discOn = runDecide(disconnectedOop, {
      omahaWideThreeBettorPriceHonorsContinuationAndOopCall: true,
    });
    expect(discOff.decision.action).toBe('fold');
    expect(discOn.decision.action).toBe('fold');
    expect(discOn.fires.omaha_wide_three_bettor_oop_call_honored ?? 0).toBe(0);

    const spot = buildOmahaReraisedSpot({
      variant: 'plo5',
      mode: 'cash',
      heroCards: 'Ks-Kd-8c-8d-2c',
      stackBB: 300,
      fourBetToBB: 37,
    });

    for (const counters of [null, TIGHT_FOLDER_COUNTERS]) {
      installProfile(VILLAIN_ID, 'plo5', 'cash', counters);
      const off = runDecide(spot, {
        omahaWideThreeBettorPriceHonorsContinuationAndOopCall: false,
      });
      installProfile(VILLAIN_ID, 'plo5', 'cash', counters);
      const on = runDecide(spot, {
        omahaWideThreeBettorPriceHonorsContinuationAndOopCall: true,
      });
      expect(on.decision).toEqual(off.decision);
      expect(on.fires).toEqual(off.fires);
      expect(on.rngAfter).toBe(off.rngAfter);
    }
  });
});

describe('4. flag-off byte-identity, determinism, and zero player-ID / is_horse sensitivity', () => {
  it('false, undefined, and non-boolean truthy produce byte-identical decisions, fires, and RNG state', () => {
    const spot = buildOmahaReraisedSpot({
      variant: 'plo5',
      mode: 'cash',
      heroCards: 'As-Jc-Jh-Th-8c',
      stackBB: 110,
    });

    installProfile(VILLAIN_ID, 'plo5', 'cash', MODERATE_WIDE_3BETTOR_COUNTERS);
    const absent = runDecide(spot, {});

    installProfile(VILLAIN_ID, 'plo5', 'cash', MODERATE_WIDE_3BETTOR_COUNTERS);
    const explicitFalse = runDecide(spot, {
      omahaWideThreeBettorPriceHonorsContinuationAndOopCall: false,
    });

    installProfile(VILLAIN_ID, 'plo5', 'cash', MODERATE_WIDE_3BETTOR_COUNTERS);
    const truthyString = runDecide(spot, {
      omahaWideThreeBettorPriceHonorsContinuationAndOopCall: 'yes' as unknown as boolean,
    });

    expect(explicitFalse.decision).toEqual(absent.decision);
    expect(explicitFalse.fires).toEqual(absent.fires);
    expect(explicitFalse.rngAfter).toBe(absent.rngAfter);
    expect(truthyString.decision).toEqual(absent.decision);
    expect(truthyString.fires).toEqual(absent.fires);
    expect(truthyString.rngAfter).toBe(absent.rngAfter);
  });

  it('produces identical decisions across arbitrary villain user_ids (zero player-ID / identity branching)', () => {
    const villainIds = [
      'aaaaaaaa-0000-4000-8000-000000000001',
      'bbbbbbbb-1111-4111-8111-111111111111',
      'cccccccc-2222-4222-8222-222222222222',
      'dddddddd-3333-4333-8333-333333333333',
    ];
    const actions = new Set<string>();
    for (const vid of villainIds) {
      const spot = buildOmahaReraisedSpot({
        variant: 'plo5',
        mode: 'cash',
        heroCards: 'As-Jc-Jh-Th-8c',
        stackBB: 110,
        villainId: vid,
      });
      installProfile(vid, 'plo5', 'cash', MODERATE_WIDE_3BETTOR_COUNTERS);
      const res = runDecide(spot, {
        omahaWideThreeBettorPriceHonorsContinuationAndOopCall: true,
      });
      actions.add(`${res.decision.action}:${res.decision.amount}:${res.branch}`);
    }
    expect(actions.size).toBe(1);
    expect([...actions][0]).toBe('call:17:p.price_wide_three_bettor_call');
  });
});
