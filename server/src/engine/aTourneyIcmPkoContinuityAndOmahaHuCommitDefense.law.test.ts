/**
 * LAW: Tournament ICM Break/Table-Move Stage Continuity, Multi-Place Bubble Utility & MH Floor,
 * Unfunded Zero-Pool Free-Buy Bounty Guard, PKO Near-Bubble Bust-Cost Deduction,
 * Heads-Up Omaha Cash (PLO4/5/6) Raise-Fold & Limp-Fold Priced Defense, and
 * Non-Satellite Omaha Tournament Commit-Zone Price Floor (Wave-4 W4D, 2026-12-30).
 *
 * Registry: docs/laws.d/server-src-engine-aTourneyIcmPkoContinuityAndOmahaHuCommitDefense.md
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { ActionRecord, Card, CardRank, CardSuit, SeatPlayer } from '../types.js';
import { HorseLogic, type HorseDecideOpts, type HorseGameStateV2 } from './HorseLogic.js';
import { HorseMind } from './HorseMind.js';
import { seedFastRandom } from './HorseEval.js';
import { horsePhase6AttributionMismatch } from './HorsePhase6Attribution.js';
import { holdemTourneyBountyChipOverlay } from './HorseHoldemTournamentShortStackBounty.js';
import {
  TOURNAMENT_STAGE_CACHE_TTL_MS,
  clearTournamentStageContinuityCache,
  computeMultiPlaceBubbleRiskFloor,
  deductPkoBustCostFromBountyOverlay,
  getTournamentStageContinuityCacheSize,
  hasFundedTournamentBounty,
  resolveTournamentStageContinuity,
} from './HorseTournamentIcmAndPkoContinuity.js';
import {
  evaluateOmahaHuCashPreflopDefense,
  evaluateOmahaTournamentCommitZonePriceFloor,
} from './HorseOmahaHuCashAndCommitDefense.js';
import {
  HUD_PACKET_VERSION,
  clearDecisionHud,
  installDecisionHud,
  type OpponentHudPacket,
} from './opponentHud/OpponentHud.js';
import { HUD_PROFILE_VERSION } from './opponentHud/OpponentHudProfile.js';

const SUITS: Record<string, CardSuit> = {
  c: 'clubs',
  d: 'diamonds',
  h: 'hearts',
  s: 'spades',
};

function parseCards(spec: string): Card[] {
  return (spec.match(/../g) ?? []).map((tok) => ({
    rank: tok[0] as CardRank,
    suit: SUITS[tok[1]!]!,
  }));
}

function makeSeat(overrides: Partial<SeatPlayer> & { seat: number; user_id: string }): SeatPlayer {
  return {
    seat: overrides.seat,
    user_id: overrides.user_id,
    username: overrides.username ?? `player-${overrides.seat}`,
    stack: overrides.stack ?? 1000,
    bet: overrides.bet ?? 0,
    totalInvested: overrides.totalInvested ?? overrides.bet ?? 0,
    cards: overrides.cards ?? [],
    is_folded: overrides.is_folded ?? false,
    is_all_in: overrides.is_all_in ?? false,
    is_sitting_out: overrides.is_sitting_out ?? false,
    is_horse: overrides.is_horse ?? true,
  };
}

function buildStoneBubbleTournamentState(params: {
  tournamentId?: string;
  spotsPaid?: number;
  playersLeft?: number;
  payoutPct?: number[];
  format?: 'mtt' | 'sng' | 'spin' | 'hu_sng';
  heroCards?: Card[];
  onBreak?: boolean;
  omitTournament?: boolean;
  contextStatus?: 'complete' | 'incomplete' | 'warming';
  contextIssues?: string[];
  tournamentStatus?: string;
}): { hero: SeatPlayer; gs: HorseGameStateV2 } {
  const tid = params.tournamentId ?? 'tourney-stone-bubble-w4d';
  const spotsPaid = params.spotsPaid ?? 4;
  const playersLeft = params.playersLeft ?? 5;
  const payoutPct = params.payoutPct ?? (spotsPaid === 1 ? [100] : [40, 27, 19, 14]);
  // Hero has 1,400 behind (100 BB posted -> 1,500 start), covering jammer has 4,000 all-in,
  // and remote short stacks have 200 each on the stone bubble so folding nearly locks a paid place!
  const hero = makeSeat({
    seat: 2,
    user_id: 'hero-bubble',
    stack: 1400,
    bet: 100,
    totalInvested: 100,
    cards: params.heroCards ?? parseCards('8h8d'),
  });
  const jammer = makeSeat({
    seat: 1,
    user_id: 'villain-jammer',
    stack: 0,
    bet: 4000,
    totalInvested: 4000,
    is_all_in: true,
  });
  const folded3 = makeSeat({
    seat: 3,
    user_id: 'seat-3',
    stack: 1800,
    bet: 0,
    totalInvested: 0,
    is_folded: true,
  });
  const remoteStacks =
    playersLeft === 2
      ? [1500, 4000]
      : [4000, 1800, 1500, ...Array.from({ length: Math.max(0, playersLeft - 3) }, () => 150)];

  const baseTournament: NonNullable<HorseGameStateV2['tournament']> = {
    schemaVersion: 1,
    contextStatus: params.contextStatus ?? 'complete',
    contextIssues: params.contextIssues ?? [],
    tournamentId: tid,
    tournamentType: 'mtt',
    tournamentStatus: params.tournamentStatus ?? 'running',
    gameVariant: 'nlh',
    entrants: 36,
    playersLeft,
    spotsPaid,
    inMoney: playersLeft <= spotsPaid,
    nearBubble: playersLeft > spotsPaid,
    finalTable: playersLeft <= 9,
    handForHand: playersLeft === spotsPaid + 1,
    handForHandExpected: playersLeft === spotsPaid + 1,
    onBreak: params.onBreak ?? false,
    satellite: false,
    satelliteSeats: 0,
    payoutPct,
    stacks: remoteStacks,
    stackByUser: {
      'villain-jammer': 4000,
      'seat-3': 1800,
      'hero-bubble': 1500,
    },
    avgStackChips: Math.round(remoteStacks.reduce((a, b) => a + b, 0) / remoteStacks.length),
    medianStackChips: 1500,
    seatsPerTable: playersLeft === 2 ? 2 : 6,
    playersAtTable: playersLeft === 2 ? 2 : 3,
    currentLevel: 8,
    currentSmallBlind: 50,
    currentBigBlind: 100,
    currentAnte: 0,
    anteType: 'none',
    isPko: false,
    isBounty: false,
    isMysteryBounty: false,
    mysteryBountyStage: 'none',
    bountyFactor: 0,
    bountyByUser: {},
    mysteryMeanCents: 0,
    meanBountyCents: 0,
    prizePoolCents: 100_000,
    bountyPoolCents: 0,
    rebuyOpen: false,
    reentryOpen: false,
    addOnPeriodOpen: false,
    buyInCents: 3000,
    startingStackChips: 3000,
  };

  const players = playersLeft === 2 ? [jammer, hero] : [jammer, hero, folded3];
  const history: ActionRecord[] = [
    {
      seat: 1,
      userId: 'villain-jammer',
      stage: 'preflop',
      action: 'all_in',
      amount: 4000,
      isFullRaise: true,
      timestamp: 1_700_000_000_000,
    },
  ];

  const gs: HorseGameStateV2 = {
    stateSchemaVersion: 1,
    gameMode: 'tournament',
    format: params.format ?? 'mtt',
    gameVariant: 'nlh',
    bettingStructure: 'no_limit',
    stage: 'preflop',
    pot: 4100,
    pots: [{ amount: 4100, eligiblePlayers: ['villain-jammer', 'hero-bubble'] }],
    currentBet: 4000,
    toCall: 1400,
    smallBlind: 50,
    bigBlind: 100,
    ante: 0,
    dealerSeat: 1,
    players,
    dealtSeatIds: players.map((p) => p.seat),
    communityCards: [],
    legalActions: ['fold', 'all_in'],
    minRaiseTo: null,
    maxRaiseTo: null,
    actionHistory: history,
    ...(params.omitTournament ? {} : { tournament: baseTournament }),
  } as unknown as HorseGameStateV2;

  if (params.omitTournament) {
    (gs as unknown as { tournamentId: string }).tournamentId = tid;
  }
  return { hero, gs };
}

function buildHuOmahaCashState(params: {
  variant: 'plo4' | 'plo5' | 'plo6';
  spot: 'btn_vs_3bet' | 'sb_limp_vs_iso';
  heroCards: Card[];
  heroStack?: number;
  villainStack?: number;
  reraiseTo?: number;
  villainIsHorse?: boolean;
}): { hero: SeatPlayer; gs: HorseGameStateV2 } {
  const bb = 2;
  const sb = 1;
  const isThreeBet = params.spot === 'btn_vs_3bet';
  const heroIn = isThreeBet ? 6 : 2;
  const villainIn = params.reraiseTo ?? (isThreeBet ? 18 : 6);
  const heroBehind = (params.heroStack ?? 200) - heroIn;
  const villainBehind = (params.villainStack ?? 200) - villainIn;
  const toCall = villainIn - heroIn;
  const pot = heroIn + villainIn;
  const potRaiseTo = Math.min(heroIn + heroBehind, villainIn + pot + toCall);

  const hero = makeSeat({
    seat: 1,
    user_id: 'hero-hu-omaha',
    stack: heroBehind,
    bet: heroIn,
    totalInvested: heroIn,
    cards: params.heroCards,
    is_horse: true,
  });
  const villain = makeSeat({
    seat: 2,
    user_id: 'villain-hu-omaha',
    username: params.villainIsHorse === false ? 'human-shark' : 'horse-peer',
    stack: villainBehind,
    bet: villainIn,
    totalInvested: villainIn,
    is_all_in: villainBehind <= 0,
    is_horse: params.villainIsHorse ?? false,
  });

  const actionHistory: ActionRecord[] = isThreeBet
    ? [
        {
          seat: 1,
          userId: hero.user_id,
          stage: 'preflop',
          action: 'raise',
          amount: 6,
          isFullRaise: true,
          timestamp: 1_700_000_010_000,
        },
        {
          seat: 2,
          userId: villain.user_id,
          stage: 'preflop',
          action: 'raise',
          amount: villainIn,
          isFullRaise: true,
          timestamp: 1_700_000_011_000,
        },
      ]
    : [
        {
          seat: 1,
          userId: hero.user_id,
          stage: 'preflop',
          action: 'call',
          amount: 2,
          timestamp: 1_700_000_010_000,
        },
        {
          seat: 2,
          userId: villain.user_id,
          stage: 'preflop',
          action: 'raise',
          amount: villainIn,
          isFullRaise: true,
          timestamp: 1_700_000_011_000,
        },
      ];

  const gs: HorseGameStateV2 = {
    stateSchemaVersion: 1,
    gameMode: 'cash',
    format: 'cash',
    gameVariant: params.variant,
    bettingStructure: 'pot_limit',
    stage: 'preflop',
    pot,
    pots: [{ amount: pot, eligiblePlayers: [hero.user_id, villain.user_id] }],
    currentBet: villainIn,
    toCall,
    smallBlind: sb,
    bigBlind: bb,
    ante: 0,
    dealerSeat: 1,
    players: [hero, villain],
    dealtSeatIds: [1, 2],
    communityCards: [],
    legalActions:
      villainBehind > 0 && heroBehind > toCall
        ? ['fold', 'call', 'raise', 'all_in']
        : ['fold', 'call'],
    minRaiseTo: villainBehind > 0 ? Math.min(potRaiseTo, 2 * villainIn - heroIn) : null,
    maxRaiseTo: villainBehind > 0 ? potRaiseTo : null,
    rakeConfig: { percent: 5, cap: 2, noFlopNoDrop: true },
    actionHistory,
  } as unknown as HorseGameStateV2;

  return { hero, gs };
}

function buildOmahaTournamentCommitState(params: {
  variant: 'plo4' | 'plo5' | 'plo6';
  heroCards: Card[];
  heroStart?: number;
  villainStart?: number;
  openTo?: number;
  reraiseTo?: number;
  satellite?: boolean;
}): { hero: SeatPlayer; gs: HorseGameStateV2 } {
  const bb = 60;
  const sb = 30;
  // Hero opens to 180 out of 600 effective stack (30.0% >= 28% effective stack invested!),
  // villain reraises to 540 (toCall = 360 into 720 -> potOdds = 360 / 1080 = 0.333 <= 0.36).
  const openTo = params.openTo ?? 180;
  const reraiseTo = params.reraiseTo ?? 540;
  const heroStart = params.heroStart ?? 1200;
  const villainStart = params.villainStart ?? 600;
  const heroBehind = heroStart - openTo;
  const villainBehind = villainStart - reraiseTo;
  const toCall = reraiseTo - openTo;
  const pot = openTo + reraiseTo;
  const potRaiseTo = Math.min(heroStart, reraiseTo + pot + toCall);

  const hero = makeSeat({
    seat: 2,
    user_id: 'hero-plo-commit',
    stack: heroBehind,
    bet: openTo,
    totalInvested: openTo,
    cards: params.heroCards,
  });
  const villain = makeSeat({
    seat: 1,
    user_id: 'villain-plo-commit',
    stack: villainBehind,
    bet: reraiseTo,
    totalInvested: reraiseTo,
    is_all_in: villainBehind <= 0,
  });

  const gs: HorseGameStateV2 = {
    stateSchemaVersion: 1,
    gameMode: 'tournament',
    format: 'sng',
    gameVariant: params.variant,
    bettingStructure: 'pot_limit',
    stage: 'preflop',
    pot,
    pots: [{ amount: pot, eligiblePlayers: [villain.user_id, hero.user_id] }],
    currentBet: reraiseTo,
    toCall,
    smallBlind: sb,
    bigBlind: bb,
    ante: 0,
    dealerSeat: 2,
    players: [villain, hero],
    dealtSeatIds: [1, 2],
    communityCards: [],
    legalActions: villainBehind > 0 ? ['fold', 'call', 'raise', 'all_in'] : ['fold', 'call'],
    minRaiseTo: villainBehind > 0 ? Math.min(potRaiseTo, 2 * reraiseTo - openTo) : null,
    maxRaiseTo: villainBehind > 0 ? potRaiseTo : null,
    actionHistory: [
      {
        seat: 2,
        userId: hero.user_id,
        stage: 'preflop',
        action: 'raise',
        amount: openTo,
        isFullRaise: true,
        timestamp: 1_700_000_020_000,
      },
      {
        seat: 1,
        userId: villain.user_id,
        stage: 'preflop',
        action: 'raise',
        amount: reraiseTo,
        isFullRaise: true,
        timestamp: 1_700_000_021_000,
      },
    ],
    tournament: {
      schemaVersion: 1,
      contextStatus: 'complete',
      contextIssues: [],
      tournamentId: 'plo-commit-sng-1',
      tournamentType: 'sng',
      tournamentStatus: 'running',
      gameVariant: params.variant,
      entrants: 6,
      playersLeft: 2,
      spotsPaid: 2,
      inMoney: true,
      nearBubble: false,
      finalTable: true,
      handForHand: false,
      onBreak: false,
      satellite: params.satellite === true,
      satelliteSeats: params.satellite === true ? 2 : 0,
      payoutPct: [65, 35],
      stacks: [villainStart, heroStart],
      stackByUser: { [villain.user_id]: villainStart, [hero.user_id]: heroStart },
      avgStackChips: Math.round((villainStart + heroStart) / 2),
      medianStackChips: Math.round((villainStart + heroStart) / 2),
      seatsPerTable: 6,
      playersAtTable: 2,
      currentLevel: 4,
      currentSmallBlind: sb,
      currentBigBlind: bb,
      currentAnte: 0,
      anteType: 'none',
      isPko: false,
      isBounty: false,
      isMysteryBounty: false,
      mysteryBountyStage: 'none',
      bountyFactor: 0,
      bountyByUser: {},
      mysteryMeanCents: 0,
      meanBountyCents: 0,
      prizePoolCents: 10_000,
      bountyPoolCents: 0,
      rebuyOpen: false,
      reentryOpen: false,
      addOnPeriodOpen: false,
      buyInCents: 2000,
      startingStackChips: 1500,
    },
  } as unknown as HorseGameStateV2;

  return { hero, gs };
}

describe('LAW: W4D tournament ICM continuity, bubble step margin, PKO bust-cost & free-buy guard, and Omaha HU/commit defense', () => {
  beforeEach(() => {
    clearTournamentStageContinuityCache();
    HorseMind.reset();
    seedFastRandom(20261230);
  });

  afterEach(() => {
    clearDecisionHud();
    clearTournamentStageContinuityCache();
    HorseMind.reset();
  });

  describe('1. Tournament ICM break/table-move stage continuity & live multi-place bubble utility margin', () => {
    it('1a: preserves stone-bubble stage across synchronized breaks and missing-stage table moves without mutating gs.tournament, and evicts on TTL or completion', () => {
      const liveOpts: HorseDecideOpts = {
        tournamentUtilityStackScaledMargin: true,
        decisionTimeMs: 1_700_000_000_000,
      };
      // Without prior cache, a missing-tournament table-move hand falls back to chip-EV (calls A9o vs jam).
      const uncachedMissing = buildStoneBubbleTournamentState({
        tournamentId: 'mtt-break-move-1',
        omitTournament: true,
      });
      seedFastRandom(42);
      const uncachedDec = HorseLogic.decide(
        uncachedMissing.hero,
        uncachedMissing.gs,
        'balanced',
        {},
        liveOpts
      );
      expect(uncachedDec.action).toBe('all_in');

      // Populate cache with a fresh complete stone-bubble hand (5 left, 4 paid, three 2.5bb remote stacks).
      const freshBubble = buildStoneBubbleTournamentState({
        tournamentId: 'mtt-break-move-1',
      });
      seedFastRandom(42);
      const freshDec = HorseLogic.decide(
        freshBubble.hero,
        freshBubble.gs,
        'balanced',
        {},
        liveOpts
      );
      expect(freshDec.action).toBe('fold');
      expect(freshDec.tournamentUtility?.overrodeBaseline).toBe(true);
      expect(getTournamentStageContinuityCacheSize()).toBe(1);

      // Next hand arrives during synchronized break (`onBreak: true`, `level_timing_paused`):
      // retains bubble ICM fold AND leaves incoming `gs.tournament` completely unmutated!
      const onBreakHand = buildStoneBubbleTournamentState({
        tournamentId: 'mtt-break-move-1',
        onBreak: true,
        contextStatus: 'incomplete',
        contextIssues: ['TOURNAMENT_CONTEXT_INCOMPLETE', 'level_timing_paused'],
      });
      const snapshotBefore = structuredClone(onBreakHand.gs.tournament);
      seedFastRandom(42);
      const breakDec = HorseLogic.decide(
        onBreakHand.hero,
        onBreakHand.gs,
        'balanced',
        {},
        { ...liveOpts, decisionTimeMs: 1_700_000_300_000 }
      );
      expect(breakDec.action).toBe('fold');
      expect(breakDec.tournamentUtility?.overrodeBaseline).toBe(true);
      expect(onBreakHand.gs.tournament).toEqual(snapshotBefore);

      // Next hand arrives right after a table-balance move (`gs.tournament` temporarily undefined):
      const movedTableHand = buildStoneBubbleTournamentState({
        tournamentId: 'mtt-break-move-1',
        omitTournament: true,
      });
      seedFastRandom(42);
      const movedDec = HorseLogic.decide(
        movedTableHand.hero,
        movedTableHand.gs,
        'balanced',
        {},
        { ...liveOpts, decisionTimeMs: 1_700_000_400_000 }
      );
      expect(movedDec.action).toBe('fold');
      expect(movedDec.tournamentUtility?.overrodeBaseline).toBe(true);
      expect(movedTableHand.gs.tournament).toBeUndefined();

      // Past TTL (> 20 min), stale cached stage is evicted and never applied:
      const expired = resolveTournamentStageContinuity({
        gs: movedTableHand.gs,
        isTournament: true,
        nowMs: 1_700_000_000_000 + TOURNAMENT_STAGE_CACHE_TTL_MS + 1_000,
      });
      expect(expired).toBeUndefined();
      expect(getTournamentStageContinuityCacheSize()).toBe(0);

      // Repopulate and verify terminal tournamentStatus ('completed') immediately evicts cache:
      resolveTournamentStageContinuity({
        gs: freshBubble.gs,
        isTournament: true,
        nowMs: 1_700_000_500_000,
      });
      expect(getTournamentStageContinuityCacheSize()).toBe(1);
      const finished = buildStoneBubbleTournamentState({
        tournamentId: 'mtt-break-move-1',
        tournamentStatus: 'completed',
      });
      resolveTournamentStageContinuity({
        gs: finished.gs,
        isTournament: true,
        nowMs: 1_700_000_510_000,
      });
      expect(getTournamentStageContinuityCacheSize()).toBe(0);
    });

    it('1a/1b: heads-up 2-player winner-take-all Sit & Gos (paidPlaces === 1) are never marked nearBubble and keep pure chip-EV, while genuine multi-place bubbles carry MH risk floor', () => {
      const huWta = buildStoneBubbleTournamentState({
        tournamentId: 'hu-wta-sng-1',
        format: 'hu_sng',
        playersLeft: 2,
        spotsPaid: 1,
        payoutPct: [100],
      });
      // Force incoming nearBubble: true defect on HU WTA Sit & Go:
      huWta.gs.tournament!.nearBubble = true;
      huWta.gs.tournament!.entrants = 2;

      const resolvedHu = resolveTournamentStageContinuity({
        gs: huWta.gs,
        isTournament: true,
        nowMs: 1_700_000_000_000,
      });
      expect(resolvedHu?.nearBubble).toBe(false);
      expect(
        computeMultiPlaceBubbleRiskFloor({
          tournament: resolvedHu,
          heroChips: 1500,
          maxTableOpponentChips: 4000,
          bigBlind: 100,
        })
      ).toBe(0);

      // Even across a break in that HU WTA Sit & Go, restored stage keeps nearBubble === false and calls chip-EV:
      const huOnBreak = buildStoneBubbleTournamentState({
        tournamentId: 'hu-wta-sng-1',
        format: 'hu_sng',
        playersLeft: 2,
        spotsPaid: 1,
        payoutPct: [100],
        onBreak: true,
        contextStatus: 'incomplete',
        contextIssues: ['TOURNAMENT_CONTEXT_INCOMPLETE', 'level_timing_paused'],
      });
      const restoredHu = resolveTournamentStageContinuity({
        gs: huOnBreak.gs,
        isTournament: true,
        nowMs: 1_700_000_060_000,
      });
      expect(restoredHu?.nearBubble).toBe(false);
      seedFastRandom(42);
      const huDec = HorseLogic.decide(
        huOnBreak.hero,
        huOnBreak.gs,
        'balanced',
        {},
        {
          tournamentUtilityStackScaledMargin: true,
          decisionTimeMs: 1_700_000_060_000,
        }
      );
      expect(huDec.action).toBe('all_in');

      // Genuine multi-place bubble (10 left, 9 paid, non-satellite) gets deterministic positive MH risk floor:
      const multiPlaceBubble = buildStoneBubbleTournamentState({
        tournamentId: 'mtt-10-of-9',
        playersLeft: 10,
        spotsPaid: 9,
        payoutPct: [28, 19, 14, 10, 8, 7, 5.5, 4.5, 4],
      });
      const mhFloor = computeMultiPlaceBubbleRiskFloor({
        tournament: multiPlaceBubble.gs.tournament,
        heroChips: 1500,
        maxTableOpponentChips: 4000,
        bigBlind: 100,
      });
      expect(mhFloor).toBeGreaterThan(0.025);
    });
  });

  describe('2. PKO near-bubble bust-cost deduction & $0-pool unfunded free-buy bounty guard', () => {
    it('2a: strictly returns 0 bounty overlay and 0 bounty pull when target funded head or funded bounty pool is 0 (early free-buy guard)', () => {
      const freeBuyTournament = {
        isPko: true,
        isBounty: true,
        bountyFactor: 0.5,
        bountyPoolCents: 0,
        prizePoolCents: 25_000,
        buyInCents: 0,
        meanBountyCents: 0,
        bountyByUser: { 'villain-jammer': 0 },
        startingStackChips: 5000,
        playersLeft: 30,
        spotsPaid: 6,
        payoutPct: [36, 23, 15, 11, 8, 7],
        stacks: Array.from({ length: 30 }, () => 5000),
      };
      expect(
        hasFundedTournamentBounty({
          tournament: freeBuyTournament,
          targetUserId: 'villain-jammer',
        })
      ).toBe(false);
      expect(
        holdemTourneyBountyChipOverlay({
          tournament: freeBuyTournament,
          targetUserId: 'villain-jammer',
          heroTotalChips: 8000,
          targetTotalChips: 4000,
          bigBlind: 100,
        })
      ).toBe(0);

      // End-to-end through HorseLogic.decide: free-buy PKO with 0 funded bounty pool plays identically to freezeout:
      const spot = buildStoneBubbleTournamentState({
        tournamentId: 'freebuy-pko-zero-pool',
        playersLeft: 25,
        spotsPaid: 9,
        payoutPct: [28, 19, 14, 10, 8, 7, 5.5, 4.5, 4],
        heroCards: parseCards('KhTs'),
      });
      spot.hero.stack = 8000;
      spot.gs.players[0]!.bet = 1000;
      spot.gs.players[0]!.totalInvested = 1000;
      spot.gs.players[0]!.stack = 0;
      spot.gs.players[0]!.is_all_in = true;
      spot.gs.currentBet = 1000;
      spot.gs.toCall = 900;
      spot.gs.pot = 1100;
      spot.gs.pots = [{ amount: 1100, eligiblePlayers: ['villain-jammer', 'hero-bubble'] }];
      spot.gs.legalActions = ['fold', 'call'];
      spot.gs.tournament = {
        ...spot.gs.tournament!,
        isPko: true,
        isBounty: true,
        bountyFactor: 0.5,
        bountyPoolCents: 0,
        meanBountyCents: 0,
        bountyByUser: { 'villain-jammer': 0 },
        buyInCents: 0,
        nearBubble: false,
        handForHand: false,
        handForHandExpected: false,
        stacks: [1000, 8100, ...Array.from({ length: 23 }, () => 4000)],
        stackByUser: { 'villain-jammer': 1000, 'hero-bubble': 8100 },
      };
      const freezeoutGs: HorseGameStateV2 = {
        ...spot.gs,
        tournament: {
          ...spot.gs.tournament,
          tournamentId: 'freezeout-control',
          isPko: false,
          isBounty: false,
          bountyFactor: 0,
        },
      };

      const pkoOpts: HorseDecideOpts = {
        omahaOpponentLifetimeHud: true,
        holdemTournamentShortStackAndBountyIsPriced: true,
        holdemTournamentAllInCallIsPriced: true,
      };
      seedFastRandom(77);
      const freeBuyDec = HorseLogic.decide(spot.hero, spot.gs, 'balanced', {}, pkoOpts);
      seedFastRandom(77);
      const freezeoutDec = HorseLogic.decide(spot.hero, freezeoutGs, 'balanced', {}, pkoOpts);
      expect(freeBuyDec.action).toBe(freezeoutDec.action);
    });

    it('2b: deducts Hero ICM bust survival cost on PKO bubble when calling risks >= 75% of stack or leaves < 3 bb, while keeping chip-leader bounty hunting intact', () => {
      const bubblePko = {
        isPko: true,
        isBounty: true,
        bountyFactor: 0.5,
        bountyByUser: { 'short-jammer': 3000 },
        meanBountyCents: 2500,
        buyInCents: 5000,
        prizePoolCents: 50_000,
        bountyPoolCents: 50_000,
        startingStackChips: 10_000,
        playersLeft: 10,
        spotsPaid: 9,
        nearBubble: true,
        handForHand: true,
        payoutPct: [28, 19, 14, 10, 8, 7, 5.5, 4.5, 4],
        stacks: [25_000, 5200, 4800, 12_000, 11_000, 10_000, 9500, 9000, 8500, 5000],
      };

      // Chip leader (25,000 chips = 125 bb) covering 4,800 jammer (risking 19.2% < 75%) keeps full positive overlay:
      const leaderOverlay = holdemTourneyBountyChipOverlay({
        tournament: bubblePko,
        targetUserId: 'short-jammer',
        heroTotalChips: 25_000,
        targetTotalChips: 4800,
        bigBlind: 200,
      });
      expect(leaderOverlay).toBeGreaterThan(1000);

      // Crippled/high-risk stack (5,200 chips = 26 bb) calling 4,800 jammer (risks 92.3% >= 75%, left with 2 bb < 3 bb)
      // on the 10-for-9 stone bubble has its ICM bust survival cost deducted:
      const crippledBubbleOverlay = holdemTourneyBountyChipOverlay({
        tournament: bubblePko,
        targetUserId: 'short-jammer',
        heroTotalChips: 5200,
        targetTotalChips: 4800,
        bigBlind: 200,
      });
      expect(crippledBubbleOverlay).toBeLessThan(leaderOverlay * 0.5);

      // And when covered by a third active stack (maxLiveOpponentChips = 25,000 >= heroTotalChips = 9,000),
      // bust cost is also deducted:
      const multiwayCoveredOverlay = deductPkoBustCostFromBountyOverlay({
        rawOverlayChips: leaderOverlay,
        tournament: bubblePko,
        targetUserId: 'short-jammer',
        heroTotalChips: 9000,
        targetTotalChips: 4800,
        bigBlind: 200,
        maxLiveOpponentChips: 25_000,
      });
      expect(multiwayCoveredOverlay).toBeLessThan(leaderOverlay);
    });
  });

  describe('3. Heads-up Omaha cash PLO4/5/6 raise-fold & limp-fold defense + Omaha tournament commit-zone price floor', () => {
    it('3a: defends 2-handed Omaha cash (PLO4, PLO5, PLO6) button opens vs 3-bets (potOdds <= 0.36) and SB limps vs iso-raises (potOdds <= 0.30), folds uncoordinated junk 100%, widens via decisionOpponentKnowledge, and stays identity-blind', () => {
      const liveCashOpts: HorseDecideOpts = { omahaOpponentLifetimeHud: true };
      const variants: Array<['plo4' | 'plo5' | 'plo6', string, string, string]> = [
        ['plo4', 'QhJhTh8d', 'Jc9c8d6h', 'Ks4d7c2h'],
        ['plo5', 'QhJhTh8d7d', 'Jc9c8d6h3s', 'Ks7d7c2h2s'],
        ['plo6', 'QhJhTh8d7d6c', 'Jc9c8d6d4s3h', '2c3d5h7s9cJd'],
      ];

      for (const [variant, playableSpec, limpPlayableSpec, selfDeadSpec] of variants) {
        // (i) Button open facing BB 3-bet (6 -> 18, toCall 12 into 24, raw potOdds = 12/36 = 0.333 <= 0.36):
        const btnPlayable = buildHuOmahaCashState({
          variant,
          spot: 'btn_vs_3bet',
          heroCards: parseCards(playableSpec),
          villainIsHorse: false,
        });
        seedFastRandom(101);
        const btnDecHuman = HorseLogic.decide(
          btnPlayable.hero,
          btnPlayable.gs,
          'tag',
          {},
          liveCashOpts
        );
        expect(['call', 'raise', 'all_in'], `${variant} BTN vs 3bet playable`).toContain(
          btnDecHuman.action
        );

        // Identity-blind: flipping is_horse / username produces the exact same decision!
        const btnPeer = buildHuOmahaCashState({
          variant,
          spot: 'btn_vs_3bet',
          heroCards: parseCards(playableSpec),
          villainIsHorse: true,
        });
        seedFastRandom(101);
        const btnDecHorse = HorseLogic.decide(btnPeer.hero, btnPeer.gs, 'tag', {}, liveCashOpts);
        expect(btnDecHorse.action).toBe(btnDecHuman.action);
        expect(btnDecHorse.amount).toBe(btnDecHuman.amount);

        // Self-dead / uncoordinated junk (including PLO6 2c3d5h7s9cJd at 3:1 min-click and 4x) is NEVER rescued:
        const btnTrash = buildHuOmahaCashState({
          variant,
          spot: 'btn_vs_3bet',
          heroCards: parseCards(selfDeadSpec),
          heroStack: 32,
          reraiseTo: 12,
        });
        expect(
          evaluateOmahaHuCashPreflopDefense({
            decision: { action: 'fold', thinkTime: 0 },
            player: btnTrash.hero,
            gs: btnTrash.gs,
            opts: liveCashOpts,
          })
        ).toBeNull();
        seedFastRandom(101);
        expect(
          HorseLogic.decide(btnTrash.hero, btnTrash.gs, 'balanced', {}, liveCashOpts).action,
          `${variant} junk folds even under live omahaOpponentLifetimeHud`
        ).toBe('fold');

        // (ii) SB limp facing BB iso-raise (2 -> 5, toCall 3 into 7, raw potOdds = 3/10 = 0.30 <= 0.30):
        const limpPlayable = buildHuOmahaCashState({
          variant,
          spot: 'sb_limp_vs_iso',
          heroCards: parseCards(limpPlayableSpec),
          reraiseTo: 5,
        });
        seedFastRandom(202);
        const limpDec = HorseLogic.decide(
          limpPlayable.hero,
          limpPlayable.gs,
          'tag',
          {},
          liveCashOpts
        );
        expect(limpDec.action, `${variant} SB limp vs iso playable`).toBe('call');
      }

      // (iii) Shared opponent read (`decisionOpponentKnowledge`) conditioning:
      // Against a tight AA-only 3-bettor (0/150 = 0.0% 3-bet) vs a maniac 3-bettor (90/150 = 60% 3-bet) at the margin:
      const marginalSpot = buildHuOmahaCashState({
        variant: 'plo4',
        spot: 'btn_vs_3bet',
        heroCards: parseCards('Ad7d4c2h'),
        reraiseTo: 20,
      });
      const makePacket = (hits: number): OpponentHudPacket => ({
        v: HUD_PACKET_VERSION,
        pv: HUD_PROFILE_VERSION,
        family: 'plo4',
        pri: { 'pf.3bet': [0.12, 20] },
        opp: {
          'villain-hu-omaha': {
            hands: 250,
            eff: { 'pf.3bet': [150, hits] },
            rc: {},
          },
        },
      });

      installDecisionHud(makePacket(0));
      const vsTight = evaluateOmahaHuCashPreflopDefense({
        decision: { action: 'fold', thinkTime: 0 },
        player: marginalSpot.hero,
        gs: marginalSpot.gs,
        opts: { decisionTimeMs: 1_700_000_015_000 },
      });
      installDecisionHud(makePacket(90));
      const vsWide = evaluateOmahaHuCashPreflopDefense({
        decision: { action: 'fold', thinkTime: 0 },
        player: marginalSpot.hero,
        gs: marginalSpot.gs,
        opts: { decisionTimeMs: 1_700_000_015_000 },
      });
      clearDecisionHud();
      expect(vsTight).toBeNull();
      expect(vsWide?.action).toBe('call');

      // (iv) Shallow SPR coordinated double-suited Aces 4-bets in HU cash:
      const shallowAces = buildHuOmahaCashState({
        variant: 'plo4',
        spot: 'btn_vs_3bet',
        heroCards: parseCards('AsAhKsKh'),
        heroStack: 50,
        villainStack: 50,
        reraiseTo: 18,
      });
      const fourBet = evaluateOmahaHuCashPreflopDefense({
        decision: { action: 'fold', thinkTime: 0 },
        player: shallowAces.hero,
        gs: shallowAces.gs,
        opts: {},
      });
      expect(['raise', 'all_in']).toContain(fourBet?.action);

      // (v) HorseRaiseFoldPrice PLO6 JUNK = 2c3d5h7s9cJd folds 40/40 at both non-all-in prices EVEN with live omahaOpponentLifetimeHud: true!
      for (const spot of [
        { openTo: 6, behind: 26, reraiseTo: 12 },
        { openTo: 4, behind: 60, reraiseTo: 16 },
      ]) {
        let foldCount = 0;
        for (let i = 0; i < 40; i++) {
          const junkSpot = buildHuOmahaCashState({
            variant: 'plo6',
            spot: 'btn_vs_3bet',
            heroCards: parseCards('2c3d5h7s9cJd'),
            heroStack: spot.openTo + spot.behind,
            villainStack: 500,
            reraiseTo: spot.reraiseTo,
          });
          junkSpot.hero.bet = spot.openTo;
          junkSpot.hero.totalInvested = spot.openTo;
          junkSpot.hero.stack = spot.behind;
          junkSpot.gs.pot = spot.openTo + spot.reraiseTo;
          junkSpot.gs.currentBet = spot.reraiseTo;
          junkSpot.gs.toCall = spot.reraiseTo - spot.openTo;
          junkSpot.gs.actionHistory = [
            {
              seat: 1,
              userId: junkSpot.hero.user_id,
              stage: 'preflop',
              action: 'raise',
              amount: spot.openTo,
              isFullRaise: true,
              timestamp: 1_700_000_010_000,
            },
            {
              seat: 2,
              userId: 'villain-hu-omaha',
              stage: 'preflop',
              action: 'raise',
              amount: spot.reraiseTo,
              isFullRaise: true,
              timestamp: 1_700_000_011_000,
            },
          ];
          const dec = HorseLogic.decide(junkSpot.hero, junkSpot.gs, 'balanced', {}, liveCashOpts);
          if (dec.action === 'fold') foldCount++;
        }
        expect(foldCount, `PLO6 JUNK folds 40/40 at ${JSON.stringify(spot)}`).toBe(40);
      }
    });

    it('3b: rescues Omaha tournament preflop folds across PLO4/5/6 when >= 28% of effective stack is already invested (potOdds <= 0.36), passes Phase 6 attribution, and stands aside in satellites', () => {
      const tourneyVariants: Array<['plo4' | 'plo5' | 'plo6', string]> = [
        ['plo4', 'AcTh8s2d'],
        ['plo5', 'AcTh8s2d7c'],
        ['plo6', 'AcTh8s2d7c4h'],
      ];

      const liveTourneyOpts: HorseDecideOpts = { omahaOpponentLifetimeHud: true };
      for (const [variant, holeSpec] of tourneyVariants) {
        const nonSat = buildOmahaTournamentCommitState({
          variant,
          heroCards: parseCards(holeSpec),
          satellite: false,
        });
        const snapshot = {
          player: structuredClone(nonSat.hero),
          gameState: structuredClone(nonSat.gs),
          opts: liveTourneyOpts,
        };
        seedFastRandom(303);
        const dec = HorseLogic.decide(nonSat.hero, nonSat.gs, 'balanced', {}, liveTourneyOpts);
        expect(dec.action, `${variant} >=28% commit floor`).not.toBe('fold');
        expect(
          horsePhase6AttributionMismatch(dec, snapshot as never),
          `${variant} phase6 attribution`
        ).toBeNull();

        // Satellite stands aside completely:
        const sat = buildOmahaTournamentCommitState({
          variant,
          heroCards: parseCards(holeSpec),
          satellite: true,
        });
        expect(
          evaluateOmahaTournamentCommitZonePriceFloor({
            decision: { action: 'fold', thinkTime: 0 },
            player: sat.hero,
            gs: sat.gs,
            trustedTournament: sat.gs.tournament,
            icmRiskPremium: 0.05,
            allowCommitRaise: true,
            opts: {},
          })
        ).toBeNull();
      }
    });
  });
});
