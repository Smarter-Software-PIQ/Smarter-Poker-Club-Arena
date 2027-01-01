/**
 * LAW: Wave-9 W9C PLO4 / PLO5 / PLO6 Tournament Post-Phase-7 `wager_rules` Blanket-Veto Fence,
 * Paired-Board Whole-Hand Commitment & `PLO6` / `<= 14bb` Parity, `omahaRiverCurrentNutsCallFloor`
 * `PLO4 / PLO5 / PLO6` Tournament Parity, and `W8C` Omaha Postflop Tournament Discipline.
 *
 * Registry: docs/laws.d/server-src-engine-w9cPloTournamentPostflopFenceAndParity.md
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ActionRecord, Card, HandStage, HorseDecision, SeatPlayer } from '../types.js';
import { restoreFastRandom, saveFastRandom, seedFastRandom, variantInfo } from './HorseEval.js';
import { HorseLogic, type HorseDecideOpts, type HorseGameStateV2 } from './HorseLogic.js';
import { HorseMind } from './HorseMind.js';
import {
  omahaRiverCurrentNutsCallFloorAdmitsCall,
  omahaRiverCurrentNutsCallFloorRule,
  omahaRiverCurrentNutsCallSpot,
} from './HorseOmahaRiverCurrentNutsCallFloor.js';
import { shouldPreserveOmahaTournamentPricedCall } from './HorseOmahaTournamentWagerFence.js';
import { ploPairedBoardFoldRespectsPrice } from './HorsePloPairedBoardFold.js';
import { hasRiverNuts } from './HorseRiverNuts.js';
import { applyTournamentPostflopDiscipline } from './HorseTournamentPostflopDiscipline.js';
import { horseDecisionReceiptRefusalForGates } from './horseDecision/responseValidation.js';
import {
  clearDecisionHud,
  HUD_PACKET_VERSION,
  installDecisionHud,
} from './opponentHud/OpponentHud.js';
import { HUD_PROFILE_VERSION } from './opponentHud/OpponentHudProfile.js';

const BASE_TS = 1_767_180_000_000;

const LIVE_TOURNAMENT_OPTS: HorseDecideOpts = {
  omahaOpponentLifetimeHud: true,
  omahaStrategyInTournaments: true,
  omahaFacingBetEv: true,
  omahaPairedBoardFoldRespectsPrice: true,
  omahaNoCallColdFourBetWithoutPremium: true,
  omahaOopReraisedPotStrongRange: true,
  omahaRiverCurrentNutsCallFloor: true,
  omahaTurnRiverRaiseNeedsNuts: true,
  omahaNoDrawRaiseOutOfPosition: true,
  omahaTurnRiverRaiseIsPriced: true,
  tournamentUtilityStackScaledMargin: true,
};

function c(spec: string): Card {
  const rank = spec.slice(0, -1) as Card['rank'];
  const s = spec.slice(-1);
  const suit: Card['suit'] =
    s === 's' ? 'spades' : s === 'h' ? 'hearts' : s === 'd' ? 'diamonds' : 'clubs';
  return { rank, suit };
}

function cards(str: string): Card[] {
  return str.trim().split(/\s+/).filter(Boolean).map(c);
}

function act(
  seat: number,
  userId: string,
  action: ActionRecord['action'],
  amount: number,
  stage: HandStage,
  extra: Partial<ActionRecord> = {}
): ActionRecord {
  return {
    seat,
    userId,
    action,
    amount,
    stage,
    timestamp: BASE_TS,
    ...extra,
  };
}

function makeSeat(
  seat: number,
  stack: number,
  bet = 0,
  hole: Card[] = [],
  overrides: Partial<SeatPlayer> = {}
): SeatPlayer {
  return {
    seat,
    user_id: `00000000-0000-4000-8000-00000000020${seat}`,
    username: `Seat${seat}`,
    stack,
    bet,
    totalInvested: bet,
    cards: hole,
    is_folded: false,
    is_all_in: false,
    is_sitting_out: false,
    is_horse: true,
    ...overrides,
  };
}

function makePublicPlayers(hero: SeatPlayer, players: SeatPlayer[]): SeatPlayer[] {
  return players.map((p) => (p.seat === hero.seat ? { ...p, cards: [] } : p));
}

function makeTourneyState(
  overrides: Partial<HorseGameStateV2> & {
    hero: SeatPlayer;
    players: SeatPlayer[];
  }
): HorseGameStateV2 {
  const { hero, players, ...rest } = overrides;
  const publicPlayers = makePublicPlayers(hero, players);
  const pot = rest.pot ?? 100;
  return {
    stateSchemaVersion: 1,
    gameMode: 'tournament',
    format: 'mtt',
    gameVariant: 'plo4',
    bettingStructure: 'pot_limit',
    stage: 'flop',
    communityCards: [],
    pot,
    pots: [
      {
        amount: pot,
        eligiblePlayers: publicPlayers.filter((p) => !p.is_folded).map((p) => p.user_id),
      },
    ],
    currentBet: 0,
    toCall: 0,
    minRaise: 20,
    minRaiseTo: 40,
    maxRaiseTo: 200,
    lastRaise: 20,
    bigBlind: 20,
    smallBlind: 10,
    ante: 0,
    chipUnit: 1,
    dealerSeat: 1,
    legalActions: ['check', 'bet'],
    actionHistory: [],
    tournament: {
      tournamentId: '00000000-0000-4000-8000-000000009901',
      entrants: 36,
      playersLeft: 18,
      spotsPaid: 6,
      inMoney: false,
      nearBubble: false,
      handForHand: false,
      satellite: false,
      payoutPct: [34, 22, 15, 11, 10, 8],
    },
    ...rest,
    players: publicPlayers,
  } as HorseGameStateV2;
}

function assertZeroReceiptRefusal(
  decision: HorseDecision,
  variant: 'plo4' | 'plo5' | 'plo6',
  hero: SeatPlayer,
  gs: HorseGameStateV2
): void {
  const refusal = horseDecisionReceiptRefusalForGates(
    decision,
    variant,
    { player: hero, gameState: gs },
    [false],
    [true, false]
  );
  expect(refusal).toBeNull();
}

describe('W9C: PLO4 / PLO5 / PLO6 Tournament Post-Phase-7 Wager Fence & Postflop Parity', () => {
  afterEach(() => {
    HorseMind.reset();
    vi.restoreAllMocks();
  });

  it('Spot #7 (PLO5 Spin 3-max): preserves a 64.7%-equity PLO5 Turn Set as call against omaha_facing_bet_ev with 0 receipt refusals', () => {
    const hero = makeSeat(2, 834, 224, cards('5h 5s 9c 8c 6d'), { totalInvested: 336 });
    const opp = makeSeat(1, 0, 610, [], {
      totalInvested: 722,
      is_all_in: true,
      is_horse: false,
    });
    const foldedBtn = makeSeat(3, 980, 0, [], { is_folded: true });
    const gs = makeTourneyState({
      format: 'spin',
      gameVariant: 'plo5',
      stage: 'turn',
      communityCards: cards('Kd Ah 5c Jh'),
      pot: 1058,
      currentBet: 610,
      toCall: 386,
      minRaiseTo: null,
      maxRaiseTo: null,
      bigBlind: 20,
      smallBlind: 10,
      dealerSeat: 3,
      legalActions: ['fold', 'call'],
      hero,
      players: [opp, hero, foldedBtn],
      actionHistory: [
        act(3, foldedBtn.user_id, 'fold', 0, 'preflop'),
        act(1, opp.user_id, 'call', 10, 'preflop'),
        act(2, hero.user_id, 'raise', 60, 'preflop', { isFullRaise: true }),
        act(1, opp.user_id, 'call', 40, 'preflop'),
        act(1, opp.user_id, 'check', 0, 'flop'),
        act(2, hero.user_id, 'bet', 52, 'flop', { isFullRaise: true }),
        act(1, opp.user_id, 'call', 52, 'flop'),
        act(1, opp.user_id, 'check', 0, 'turn'),
        act(2, hero.user_id, 'bet', 224, 'turn', { isFullRaise: true }),
        act(1, opp.user_id, 'all_in', 610, 'turn', { isFullRaise: true }),
      ],
      tournament: {
        tournamentId: '00000000-0000-4000-8000-000000009907',
        entrants: 3,
        playersLeft: 3,
        spotsPaid: 1,
        payoutPct: [100],
      },
    });

    seedFastRandom(20261229);
    const decision = HorseLogic.decide(hero, gs, 'balanced', {}, LIVE_TOURNAMENT_OPTS);
    expect(decision.action).toBe('call');
    expect(decision.amount).toBe(386);
    assertZeroReceiptRefusal(decision, 'plo5', hero, gs);
  });

  it('Spot #2 (PLO4 HU SNG, hero.totalInvested=0): reconstructs whole-hand 67.5% commitment and preserves ~40%-equity paired-turn call at 16.25% price', () => {
    const hero = makeSeat(1, 325, 405, cards('Jc 9c Qh 7h'), { totalInvested: 675 });
    const opp = makeSeat(2, 0, 730, [], {
      totalInvested: 1000,
      is_all_in: true,
      is_horse: false,
    });
    const history: ActionRecord[] = [
      act(1, hero.user_id, 'raise', 150, 'preflop', { isFullRaise: true }),
      act(2, opp.user_id, 'call', 100, 'preflop'),
      act(2, opp.user_id, 'check', 0, 'flop'),
      act(1, hero.user_id, 'bet', 120, 'flop', { isFullRaise: true }),
      act(2, opp.user_id, 'call', 120, 'flop'),
      act(2, opp.user_id, 'check', 0, 'turn'),
      act(1, hero.user_id, 'bet', 405, 'turn', { isFullRaise: true }),
      act(2, opp.user_id, 'all_in', 730, 'turn', { isFullRaise: true }),
    ];
    const gs = makeTourneyState({
      format: 'hu_sng',
      gameVariant: 'plo4',
      stage: 'turn',
      communityCards: cards('Qc 3c 3d 6c'),
      pot: 1675,
      currentBet: 730,
      toCall: 325,
      minRaiseTo: null,
      maxRaiseTo: null,
      bigBlind: 50,
      smallBlind: 25,
      dealerSeat: 1,
      legalActions: ['fold', 'all_in'],
      hero,
      players: [hero, opp],
      actionHistory: history,
      tournament: {
        tournamentId: '00000000-0000-4000-8000-000000009902',
        entrants: 2,
        playersLeft: 2,
        spotsPaid: 1,
        payoutPct: [100],
      },
    });

    // With Two Pair (`Ks Kc Td 8d`) and `hero.totalInvested = 0`, verify `ploPairedBoardFoldRespectsPrice`
    // reconstructs whole-hand `67.5%` investment when `hudActive: true` vs `false` when `hudActive: false`!
    const twoPairHeroZeroInv = makeSeat(1, 325, 405, cards('Ks Kc Td 8d'), { totalInvested: 0 });
    expect(
      ploPairedBoardFoldRespectsPrice({
        gameVariant: 'plo4',
        tournament: true,
        hudActive: true,
        board: gs.communityCards,
        hero: twoPairHeroZeroInv,
        players: [twoPairHeroZeroInv, opp],
        currentBet: 730,
        toCall: 325,
        pot: 1675,
        icmRisk: 0.05,
        stage: 'turn',
        heroSeat: 1,
        actionHistory: history,
      })
    ).toBe(true);

    // Flag-off (`hudActive: false`) preserves exact pre-W9C behavior (`totalInvested: 0` -> false)
    expect(
      ploPairedBoardFoldRespectsPrice({
        gameVariant: 'plo4',
        tournament: true,
        hudActive: false,
        board: gs.communityCards,
        hero: twoPairHeroZeroInv,
        players: [twoPairHeroZeroInv, opp],
        currentBet: 730,
        toCall: 325,
        pot: 1675,
        icmRisk: 0.05,
        stage: 'turn',
        heroSeat: 1,
        actionHistory: history,
      })
    ).toBe(false);

    seedFastRandom(20261231);
    const decision = HorseLogic.decide(hero, gs, 'balanced', {}, LIVE_TOURNAMENT_OPTS);
    expect(['call', 'all_in']).toContain(decision.action);
    assertZeroReceiptRefusal(decision, 'plo4', hero, gs);
  });

  it('Spot #4 (PLO4 HU SNG): preserves 65.4%-committed turn call needing 17.3% pot odds with ~30%+ equity against omaha_facing_bet_ev', () => {
    const hero = makeSeat(1, 346, 0, cards('Td 9d 7s 2c'), { totalInvested: 654 });
    const opp = makeSeat(2, 0, 346, [], {
      totalInvested: 1000,
      is_all_in: true,
      is_horse: false,
    });
    const gs = makeTourneyState({
      format: 'hu_sng',
      gameVariant: 'plo4',
      stage: 'turn',
      communityCards: cards('5d Th 4s 6c'),
      pot: 1654,
      currentBet: 346,
      toCall: 346,
      minRaiseTo: null,
      maxRaiseTo: null,
      bigBlind: 50,
      smallBlind: 25,
      dealerSeat: 1,
      legalActions: ['fold', 'all_in'],
      hero,
      players: [hero, opp],
      actionHistory: [
        act(1, hero.user_id, 'raise', 150, 'preflop', { isFullRaise: true }),
        act(2, opp.user_id, 'call', 100, 'preflop'),
        act(2, opp.user_id, 'check', 0, 'flop'),
        act(1, hero.user_id, 'bet', 252, 'flop', { isFullRaise: true }),
        act(2, opp.user_id, 'raise', 504, 'flop', { isFullRaise: true }),
        act(1, hero.user_id, 'call', 252, 'flop'),
        act(2, opp.user_id, 'all_in', 346, 'turn', { isFullRaise: true }),
      ],
      tournament: {
        tournamentId: '00000000-0000-4000-8000-000000009904',
        entrants: 2,
        playersLeft: 2,
        spotsPaid: 1,
        payoutPct: [100],
      },
    });

    seedFastRandom(42);
    const decision = HorseLogic.decide(hero, gs, 'balanced', {}, LIVE_TOURNAMENT_OPTS);
    expect(['call', 'all_in']).toContain(decision.action);
    assertZeroReceiptRefusal(decision, 'plo4', hero, gs);
  });

  it('Spot #6 (PLO4 Spin 3-max): preserves preflop 3-bettor call getting 4.06:1 (19.8% pot odds) with >30% equity against omaha_outermost_call_discipline', () => {
    const btn = makeSeat(1, 473, 565, [], { totalInvested: 565, is_horse: false });
    const hero = makeSeat(2, 808, 230, cards('Kh Qd Jh 9d'), { totalInvested: 230 });
    const bb = makeSeat(3, 0, 565, [], { totalInvested: 565, is_all_in: true });
    const gs = makeTourneyState({
      format: 'spin',
      gameVariant: 'plo4',
      stage: 'preflop',
      communityCards: [],
      pot: 1360,
      currentBet: 565,
      toCall: 335,
      minRaiseTo: 900,
      maxRaiseTo: 1038,
      bigBlind: 20,
      smallBlind: 10,
      dealerSeat: 1,
      legalActions: ['fold', 'call', 'raise', 'all_in'],
      hero,
      players: [btn, hero, bb],
      actionHistory: [
        act(1, btn.user_id, 'raise', 70, 'preflop', { isFullRaise: true }),
        act(2, hero.user_id, 'raise', 230, 'preflop', { isFullRaise: true }),
        act(3, bb.user_id, 'all_in', 565, 'preflop', { isFullRaise: true }),
        act(1, btn.user_id, 'call', 495, 'preflop'),
      ],
      tournament: {
        tournamentId: '00000000-0000-4000-8000-000000009906',
        entrants: 3,
        playersLeft: 3,
        spotsPaid: 1,
        payoutPct: [100],
      },
    });

    seedFastRandom(77);
    const decision = HorseLogic.decide(hero, gs, 'balanced', {}, LIVE_TOURNAMENT_OPTS);
    expect(decision.action).not.toBe('fold');
    assertZeroReceiptRefusal(decision, 'plo4', hero, gs);
  });

  it('Spot #9 (PLO6 Spin 3-max): preserves 67%-committed SPR-0.24 paired-flop call in 6-card PLO6 at 16.4% pot odds with >40% equity', () => {
    const btn = makeSeat(1, 0, 330, [], {
      totalInvested: 1000,
      is_all_in: true,
      is_horse: false,
    });
    const sbFolded = makeSeat(2, 990, 0, [], { is_folded: true });
    const hero = makeSeat(3, 330, 0, cards('Ad Kd Qd Jc Tc 9h'), { totalInvested: 670 });
    const history: ActionRecord[] = [
      act(1, btn.user_id, 'raise', 70, 'preflop', { isFullRaise: true }),
      act(2, sbFolded.user_id, 'fold', 0, 'preflop'),
      act(3, hero.user_id, 'raise', 220, 'preflop', { isFullRaise: true }),
      act(1, btn.user_id, 'raise', 670, 'preflop', { isFullRaise: true }),
      act(3, hero.user_id, 'call', 450, 'preflop'),
      act(3, hero.user_id, 'check', 0, 'flop'),
      act(1, btn.user_id, 'all_in', 330, 'flop', { isFullRaise: true }),
    ];
    const gs = makeTourneyState({
      format: 'spin',
      gameVariant: 'plo6',
      stage: 'flop',
      communityCards: cards('As 2h 2d'),
      pot: 1680,
      currentBet: 330,
      toCall: 330,
      minRaiseTo: null,
      maxRaiseTo: null,
      bigBlind: 20,
      smallBlind: 10,
      dealerSeat: 1,
      legalActions: ['fold', 'all_in'],
      hero,
      players: [btn, sbFolded, hero],
      actionHistory: history,
      tournament: {
        tournamentId: '00000000-0000-4000-8000-000000009909',
        entrants: 3,
        playersLeft: 3,
        spotsPaid: 1,
        payoutPct: [100],
      },
    });

    expect(
      ploPairedBoardFoldRespectsPrice({
        gameVariant: 'plo6',
        tournament: true,
        hudActive: true,
        board: gs.communityCards,
        hero,
        players: gs.players,
        currentBet: 330,
        toCall: 330,
        pot: 1680,
        stage: 'flop',
        heroSeat: 3,
        actionHistory: history,
      })
    ).toBe(true);

    seedFastRandom(99);
    const decision = HorseLogic.decide(hero, gs, 'balanced', {}, LIVE_TOURNAMENT_OPTS);
    expect(['call', 'all_in']).toContain(decision.action);
    assertZeroReceiptRefusal(decision, 'plo6', hero, gs);
  });

  it('Spot #11 (PLO6 MTT 7-max): preserves >53%-equity Nut Flush river call facing half-pot (25% required equity) against v58_plo6_river_nuts', () => {
    const opp = makeSeat(1, 9500, 2800, [], { totalInvested: 5100, is_horse: false });
    const hero = makeSeat(2, 11200, 0, cards('Ad Kd Qc 9s 8s 7c'), { totalInvested: 2300 });
    const gs = makeTourneyState({
      format: 'mtt',
      gameVariant: 'plo6',
      stage: 'river',
      communityCards: cards('2s 2d 3d Jh Td'),
      pot: 8400,
      currentBet: 2800,
      toCall: 2800,
      minRaiseTo: 5600,
      maxRaiseTo: 11200,
      bigBlind: 200,
      smallBlind: 100,
      dealerSeat: 1,
      legalActions: ['fold', 'call', 'raise', 'all_in'],
      hero,
      players: [opp, hero],
      actionHistory: [
        act(1, opp.user_id, 'raise', 900, 'preflop', { isFullRaise: true }),
        act(2, hero.user_id, 'call', 700, 'preflop'),
        act(2, hero.user_id, 'check', 0, 'flop'),
        act(1, opp.user_id, 'bet', 1400, 'flop', { isFullRaise: true }),
        act(2, hero.user_id, 'call', 1400, 'flop'),
        act(2, hero.user_id, 'check', 0, 'turn'),
        act(1, opp.user_id, 'check', 0, 'turn'),
        act(2, hero.user_id, 'check', 0, 'river'),
        act(1, opp.user_id, 'bet', 2800, 'river', { isFullRaise: true }),
      ],
      tournament: {
        tournamentId: '00000000-0000-4000-8000-000000009911',
        entrants: 69,
        playersLeft: 46,
        spotsPaid: 6,
        payoutPct: [36, 22, 15, 11, 9, 7],
      },
    });

    seedFastRandom(11);
    const decision = HorseLogic.decide(hero, gs, 'balanced', {}, LIVE_TOURNAMENT_OPTS);
    expect(decision.action).toBe('call');
    expect(decision.amount).toBe(2800);
    assertZeroReceiptRefusal(decision, 'plo6', hero, gs);
  });

  it('omahaRiverCurrentNutsCallFloor: admits single-board high-only PLO4, PLO5, and PLO6 tournaments across MTT, PKO, Mystery Bounty, Satellite, Spin, and HU SNG', () => {
    const cases: ReadonlyArray<{
      variant: 'plo4' | 'plo5' | 'plo6';
      format: 'mtt' | 'sng' | 'spin' | 'hu_sng';
      hole: string;
      extraTourney?: Record<string, unknown>;
    }> = [
      { variant: 'plo4', format: 'hu_sng', hole: 'Ah Ac Qd Js' },
      {
        variant: 'plo5',
        format: 'mtt',
        hole: 'Ah Ac Qd Js Tc',
        extraTourney: { isPko: true, bountyPoolCents: 50000, bountyByUser: {} },
      },
      {
        variant: 'plo6',
        format: 'spin',
        hole: 'Ah Ac Qd Js Tc 8h',
      },
      {
        variant: 'plo5',
        format: 'mtt',
        hole: 'Ah Ac Qd Js Tc',
        extraTourney: {
          isMysteryBounty: true,
          mysteryBountyStage: 'active',
          mysteryMeanCents: 2500,
          bountyPoolCents: 50000,
        },
      },
      {
        variant: 'plo6',
        format: 'sng',
        hole: 'Ah Ac Qd Js Tc 8h',
        extraTourney: { satellite: true, satelliteSeats: 2, spotsPaid: 2, playersLeft: 3 },
      },
    ];

    for (const tc of cases) {
      const hero = makeSeat(2, 600, 0, cards(tc.hole), { totalInvested: 400 });
      const opp = makeSeat(1, 0, 400, [], { totalInvested: 800, is_all_in: true });
      const gs = makeTourneyState({
        format: tc.format,
        gameVariant: tc.variant,
        stage: 'river',
        communityCards: cards('Ad As Kh 9d 4c'),
        pot: 1200,
        currentBet: 400,
        toCall: 400,
        minRaiseTo: null,
        maxRaiseTo: null,
        legalActions: ['fold', 'call'],
        hero,
        players: [opp, hero],
        tournament: {
          tournamentId: `00000000-0000-4000-8000-0000000098${tc.variant.slice(-1)}`,
          entrants: 6,
          playersLeft: 3,
          spotsPaid: 1,
          payoutPct: [100],
          ...(tc.extraTourney ?? {}),
        } as HorseGameStateV2['tournament'],
      });

      expect(hasRiverNuts(hero, gs, false)).toBe(true);
      const spot = omahaRiverCurrentNutsCallSpot(hero, gs);
      expect(spot).toEqual({ paid: 400, allIn: false });
      expect(omahaRiverCurrentNutsCallFloorAdmitsCall(hero, gs, 400)).toBe(true);
      const floored = omahaRiverCurrentNutsCallFloorRule(
        { action: 'fold', thinkTime: 50 },
        hero,
        gs,
        true,
        (d) => d
      );
      expect(floored.action).toBe('call');
      expect(floored.amount).toBe(400);

      seedFastRandom(5);
      const decided = HorseLogic.decide(hero, gs, 'balanced', {}, LIVE_TOURNAMENT_OPTS);
      expect(decided.action).toBe('call');
      assertZeroReceiptRefusal(decided, tc.variant, hero, gs);

      // Out-of-scope tournament exclusions stay null (Hi-Lo, multi-board, bomb pot, AoF)
      expect(
        omahaRiverCurrentNutsCallSpot(hero, {
          ...gs,
          variantRules: { splitLow8OrBetter: true } as HorseGameStateV2['variantRules'],
        })
      ).toBeNull();
      expect(omahaRiverCurrentNutsCallSpot(hero, { ...gs, boardCount: 2 })).toBeNull();
      expect(omahaRiverCurrentNutsCallSpot(hero, { ...gs, bombPot: true })).toBeNull();
      expect(omahaRiverCurrentNutsCallSpot(hero, { ...gs, allInOrFold: true })).toBeNull();
    }
  });

  it('W9C Wager Fence format parity: Phase 7 ledger selection, PKO & Mystery Bounty overlays, <=14bb parity, and Satellite bubble factor across PLO4, PLO5, and PLO6', () => {
    for (const [variant, hole] of [
      ['plo4', 'As Ks Td 9d'],
      ['plo5', 'As Ks Td 9d 6c'],
      ['plo6', 'As Ks Td 9d 6c 3h'],
    ] as const) {
      const hero = makeSeat(2, 160, 0, cards(hole), { totalInvested: 80 }); // 12bb starting stack (<=14bb!)
      const opp = makeSeat(1, 0, 140, [], { totalInvested: 220, is_all_in: true });
      const baseGs = makeTourneyState({
        format: 'mtt',
        gameVariant: variant,
        stage: 'turn',
        communityCards: cards('Ad 8s 4c 2h'),
        pot: 300,
        currentBet: 140,
        toCall: 140,
        minRaiseTo: null,
        maxRaiseTo: null,
        bigBlind: 20,
        legalActions: ['fold', 'call'],
        hero,
        players: [opp, hero],
      });

      // 1. Phase 7 actively selected call (`overrodeBaseline: true`) -> always preserved across PLO4/5/6
      const phase7Call: HorseDecision = {
        action: 'call',
        amount: 140,
        thinkTime: 50,
        tournamentUtility: {
          selectedAction: 'call',
          selectedAmount: 140,
          overrodeBaseline: true,
          baselineRetainedForUncertainty: false,
          baselineRetainedForContinuation: false,
        } as HorseDecision['tournamentUtility'],
      };
      expect(
        shouldPreserveOmahaTournamentPricedCall(phase7Call, hero, baseGs, LIVE_TOURNAMENT_OPTS, {
          decisionEquity: 0.25,
        })
      ).toBe(true);

      // 2. PKO covered bounty overlay: 140 to win 300 needs 31.8% + 6% = 37.8% without bounty,
      //    but a large covered PKO bounty lowers required equity so 34.5% equity is preserved!
      const plainCall: HorseDecision = { action: 'call', amount: 140, thinkTime: 50 };
      expect(
        shouldPreserveOmahaTournamentPricedCall(plainCall, hero, baseGs, LIVE_TOURNAMENT_OPTS, {
          decisionEquity: 0.345,
        })
      ).toBe(false);

      const pkoGs: HorseGameStateV2 = {
        ...baseGs,
        tournament: {
          ...baseGs.tournament!,
          isPko: true,
          prizePoolCents: 10_000,
          bountyPoolCents: 10_000,
          startingStackChips: 1000,
          entrants: 10,
          playersLeft: 6,
          spotsPaid: 2,
          bountyByUser: { [opp.user_id]: 3000 },
        },
      };
      expect(
        shouldPreserveOmahaTournamentPricedCall(plainCall, hero, pkoGs, LIVE_TOURNAMENT_OPTS, {
          decisionEquity: 0.345,
        })
      ).toBe(true);

      // 3. Mystery Bounty active stage covered overlay
      const mysteryGs: HorseGameStateV2 = {
        ...baseGs,
        tournament: {
          ...baseGs.tournament!,
          isMysteryBounty: true,
          mysteryBountyStage: 'active',
          prizePoolCents: 10_000,
          bountyPoolCents: 10_000,
          mysteryMeanCents: 2200,
          startingStackChips: 1000,
          entrants: 10,
          playersLeft: 5,
          spotsPaid: 5,
          inMoney: true,
        },
      };
      expect(
        shouldPreserveOmahaTournamentPricedCall(plainCall, hero, mysteryGs, LIVE_TOURNAMENT_OPTS, {
          decisionEquity: 0.345,
        })
      ).toBe(true);

      // 4. Satellite bubble (4 left for 3 equal seats with a 1bb micro-stack alive):
      //    effBF >> 2.0 raises required equity so a marginal 42% equity call is NOT preserved!
      const satHero = makeSeat(2, 600, 0, cards(hole), { totalInvested: 100 });
      const satBig = makeSeat(1, 900, 400, [], { totalInvested: 500 });
      const satMicro = makeSeat(3, 20, 0, [], { is_folded: true });
      const satMid = makeSeat(4, 500, 0, [], { is_folded: true });
      const satGs = makeTourneyState({
        format: 'sng',
        gameVariant: variant,
        stage: 'turn',
        communityCards: cards('Ad 8s 4c 2h'),
        pot: 600,
        currentBet: 400,
        toCall: 400,
        bigBlind: 20,
        legalActions: ['fold', 'call'],
        hero: satHero,
        players: [satBig, satHero, satMicro, satMid],
        tournament: {
          tournamentId: '00000000-0000-4000-8000-000000009955',
          satellite: true,
          satelliteSeats: 3,
          spotsPaid: 3,
          playersLeft: 4,
          entrants: 12,
          nearBubble: true,
          stacks: [1300, 600, 20, 500],
        },
      });
      expect(
        shouldPreserveOmahaTournamentPricedCall(
          { action: 'call', amount: 400, thinkTime: 50 },
          satHero,
          satGs,
          LIVE_TOURNAMENT_OPTS,
          { decisionEquity: 0.48 }
        )
      ).toBe(false);
    }
  });

  it('W9C Postflop Discipline (2D-2, 2D-3, 2D-4): multiway turn/river air-barrel restraint, 45%-88% SPR commit-fold veto, and weak-draw bluff-raise veto across PLO4, PLO5, and PLO6', () => {
    for (const [variant, airHole, vulnTwoPairHole, setHole] of [
      ['plo4', 'Kh Qd 9s 4c', 'Ks Jh Td 4c', '7h 7s Qd Tc'],
      ['plo5', 'Kh Qd Js 9s 4c', 'Ks Jh Td 4c 2d', '7h 7s Qd Tc 2d'],
      ['plo6', 'Kh Qd Js Td 9s 4c', 'Ks Jh Td 4c 2d 5s', '7h 7s Qd Tc 2d 5s'],
    ] as const) {
      const viObj = variantInfo(variant);

      // (2D-2) Multiway turn pure-air barrel veto (`liveOpps >= 2`, `omahaCat <= 1`, `< 8` outs) -> check
      const mwHero = makeSeat(3, 800, 0, cards(airHole), { totalInvested: 80 });
      const mwOpp1 = makeSeat(1, 750, 0, [], { totalInvested: 80 });
      const mwOpp2 = makeSeat(2, 720, 0, [], { totalInvested: 80 });
      const mwTurnGs = makeTourneyState({
        gameVariant: variant,
        stage: 'turn',
        communityCards: cards('As 8d 3h 2c'),
        pot: 240,
        currentBet: 0,
        toCall: 0,
        legalActions: ['check', 'bet', 'all_in'],
        hero: mwHero,
        players: [mwOpp1, mwOpp2, mwHero],
      });
      const mwChecked = applyTournamentPostflopDiscipline(
        { action: 'bet', amount: 160, thinkTime: 50 },
        mwHero,
        mwTurnGs,
        viObj,
        LIVE_TOURNAMENT_OPTS,
        (d) => d,
        0.14
      );
      expect(mwChecked.action).toBe('check');

      // (2D-3) 45%-88% stack SPR commit-then-fold veto (Spot #2 upstream prevention):
      // Hero has 14.6bb remaining (`730` chips at BB=50, `270` prior invested = `1000` hand start),
      // pot is `540`, betting `405` (`75%` pot) commits `67.5%` of hand stack (`55.5%` street stack),
      // leaving `325` behind into `945` pot with vulnerable Two Pair on paired+3-flush board -> check!
      const sprHero = makeSeat(1, 730, 0, cards(vulnTwoPairHole), { totalInvested: 270 });
      const sprOpp = makeSeat(2, 730, 0, [], { totalInvested: 270 });
      const sprTurnGs = makeTourneyState({
        format: 'hu_sng',
        gameVariant: variant,
        stage: 'turn',
        communityCards: cards('Kc Jc 3c 3d'),
        pot: 540,
        currentBet: 0,
        toCall: 0,
        bigBlind: 50,
        legalActions: ['check', 'bet', 'all_in'],
        hero: sprHero,
        players: [sprHero, sprOpp],
      });
      const sprVetoed = applyTournamentPostflopDiscipline(
        { action: 'bet', amount: 405, thinkTime: 50 },
        sprHero,
        sprTurnGs,
        viObj,
        LIVE_TOURNAMENT_OPTS,
        (d) => d,
        0.44
      );
      expect(sprVetoed.action).toBe('check');

      // Positive control for (2D-3): a clean Turn Set (`77` on `As 8d 7c 2h`, `eq = 0.74`) is NOT vetoed!
      const setHero = makeSeat(1, 730, 0, cards(setHole), { totalInvested: 270 });
      const cleanTurnGs = makeTourneyState({
        format: 'hu_sng',
        gameVariant: variant,
        stage: 'turn',
        communityCards: cards('As 8d 7c 2h'),
        pot: 540,
        currentBet: 0,
        toCall: 0,
        bigBlind: 50,
        legalActions: ['check', 'bet', 'all_in'],
        hero: setHero,
        players: [setHero, sprOpp],
      });
      const setKept = applyTournamentPostflopDiscipline(
        { action: 'bet', amount: 405, thinkTime: 50 },
        setHero,
        cleanTurnGs,
        viObj,
        LIVE_TOURNAMENT_OPTS,
        (d) => d,
        0.74
      );
      expect(setKept.action).toBe('bet');
      expect(setKept.amount).toBe(405);

      // (2D-4) Weak-draw bluff-raise veto (`omahaCat <= 2`, `< 9` outs, `!nutFlushDraw`) -> fold
      const xrHero = makeSeat(2, 800, 0, cards(airHole), { totalInvested: 60 });
      const xrOpp = makeSeat(1, 740, 120, [], { totalInvested: 180 });
      const xrTurnGs = makeTourneyState({
        gameVariant: variant,
        stage: 'turn',
        communityCards: cards('As 8d 3h 2c'),
        pot: 300,
        currentBet: 120,
        toCall: 120,
        minRaiseTo: 240,
        maxRaiseTo: 540,
        legalActions: ['fold', 'call', 'raise', 'all_in'],
        hero: xrHero,
        players: [xrOpp, xrHero],
      });
      const bluffRaiseVetoed = applyTournamentPostflopDiscipline(
        { action: 'raise', amount: 420, thinkTime: 50 },
        xrHero,
        xrTurnGs,
        viObj,
        LIVE_TOURNAMENT_OPTS,
        (d) => d,
        0.16
      );
      expect(bluffRaiseVetoed.action).toBe('fold');
    }
  });

  it('W9C Flop Bare-1-Pair Peel Discipline & River Light Bluff-Catcher Cap across PLO4, PLO5, and PLO6 (with dry AA backup & verified maniac controls)', () => {
    for (const [variant, barePairHole, dryAaBackupHole, riverWeakTwoPairHole] of [
      ['plo4', 'Kh 8d 5c 2h', 'As Ad Jd Tc', '8s 5d Kc 7h'],
      ['plo5', 'Kh 8d 5c 2h 3d', 'As Ad Jd Tc 4s', '8s 5d Kc 7h 6c'],
      ['plo6', 'Kh 8d 5c 2h 3d 4c', 'As Ad Jd Tc 4s 6h', '8s 5d Kc 7h 6c 9s'],
    ] as const) {
      const viObj = variantInfo(variant);

      // 1. Flop bare-1-pair facing 50% pot c-bet at 20bb HU/Spin SPR (~2.83) -> folds!
      const flopHero = makeSeat(2, 340, 0, cards(barePairHole), { totalInvested: 60 });
      const flopOpp = makeSeat(1, 280, 60, [], { totalInvested: 120 });
      const flopGs = makeTourneyState({
        format: 'hu_sng',
        gameVariant: variant,
        stage: 'flop',
        communityCards: cards('Qs 9d 8c'),
        pot: 180,
        currentBet: 60,
        toCall: 60,
        minRaiseTo: 120,
        maxRaiseTo: 300,
        bigBlind: 20,
        dealerSeat: 1,
        legalActions: ['fold', 'call', 'raise', 'all_in'],
        hero: flopHero,
        players: [flopOpp, flopHero],
        actionHistory: [
          act(1, flopOpp.user_id, 'raise', 60, 'preflop', { isFullRaise: true }),
          act(2, flopHero.user_id, 'call', 40, 'preflop'),
          act(2, flopHero.user_id, 'check', 0, 'flop'),
          act(1, flopOpp.user_id, 'bet', 60, 'flop', { isFullRaise: true }),
        ],
        tournament: {
          tournamentId: '00000000-0000-4000-8000-000000009961',
          entrants: 2,
          playersLeft: 2,
          spotsPaid: 1,
          payoutPct: [100],
        },
      });

      const flopFolded = applyTournamentPostflopDiscipline(
        { action: 'call', amount: 60, thinkTime: 50 },
        flopHero,
        flopGs,
        viObj,
        LIVE_TOURNAMENT_OPTS,
        (d) => d,
        0.34
      );
      expect(flopFolded.action).toBe('fold');

      // Full HorseLogic.decide end-to-end on bare 1-pair flop peel -> fold, 0 receipt refusals!
      seedFastRandom(19);
      const decidedFlop = HorseLogic.decide(flopHero, flopGs, 'balanced', {}, LIVE_TOURNAMENT_OPTS);
      expect(decidedFlop.action).toBe('fold');
      assertZeroReceiptRefusal(decidedFlop, variant, flopHero, flopGs);

      // Control: AA overpair with backdoor suit + Broadway gutshot backup on dry rainbow `Qs 9d 8c` is NOT folded!
      const aaHero = makeSeat(2, 340, 0, cards(dryAaBackupHole), { totalInvested: 60 });
      const aaGs = makeTourneyState({
        ...flopGs,
        hero: aaHero,
        players: [flopOpp, aaHero],
      });
      const aaKept = applyTournamentPostflopDiscipline(
        { action: 'call', amount: 60, thinkTime: 50 },
        aaHero,
        aaGs,
        viObj,
        LIVE_TOURNAMENT_OPTS,
        (d) => d,
        0.54
      );
      expect(aaKept.action).toBe('call');

      // 2. River light bluff-catcher cap: vulnerable bottom Two Pair (`8s 5d` on 3-flush `Ad Jd 8c 5h 2d`,
      //    no diamond nut blocker) facing 75% pot river bet (`potOdds = 0.30 >= 0.26`) with `eq = 0.29 < 0.34` -> folds!
      const rivHero = makeSeat(2, 700, 0, cards(riverWeakTwoPairHole), { totalInvested: 120 });
      const rivOpp = makeSeat(1, 520, 180, [], { totalInvested: 300 });
      const rivGs = makeTourneyState({
        format: 'spin',
        gameVariant: variant,
        stage: 'river',
        communityCards: cards('Ad Jd 8c 5h 2d'),
        pot: 420,
        currentBet: 180,
        toCall: 180,
        minRaiseTo: 360,
        maxRaiseTo: 700,
        bigBlind: 20,
        dealerSeat: 1,
        legalActions: ['fold', 'call', 'raise', 'all_in'],
        hero: rivHero,
        players: [rivOpp, rivHero],
        actionHistory: [
          act(2, rivHero.user_id, 'check', 0, 'river'),
          act(1, rivOpp.user_id, 'bet', 180, 'river', { isFullRaise: true }),
        ],
        tournament: {
          tournamentId: '00000000-0000-4000-8000-000000009962',
          entrants: 3,
          playersLeft: 3,
          spotsPaid: 1,
          payoutPct: [100],
        },
      });
      const rivFolded = applyTournamentPostflopDiscipline(
        { action: 'call', amount: 180, thinkTime: 50 },
        rivHero,
        rivGs,
        viObj,
        LIVE_TOURNAMENT_OPTS,
        (d) => d,
        0.29
      );
      expect(rivFolded.action).toBe('fold');

      // Control: against a verified shared-memory postflop maniac (`tier !== 'prior'`), the bluff-catcher call stands!
      installDecisionHud({
        v: HUD_PACKET_VERSION,
        pv: HUD_PROFILE_VERSION,
        family: variant === 'plo5' ? 'plo5' : 'plo4',
        pri: {},
        opp: {
          [rivOpp.user_id]: {
            hands: 160,
            eff: { 'f.xr': [120, 48] },
            lc: { 'f.xr': [120, 48] },
            rc: {},
          },
        },
      });
      let rivManiacKept: HorseDecision;
      try {
        rivManiacKept = applyTournamentPostflopDiscipline(
          { action: 'call', amount: 180, thinkTime: 50 },
          rivHero,
          rivGs,
          viObj,
          LIVE_TOURNAMENT_OPTS,
          (d) => d,
          0.29
        );
      } finally {
        clearDecisionHud();
      }
      expect(rivManiacKept.action).toBe('call');
    }
  });

  it('Invariants: <=0.15 token-call preservation, opts={} & cash byte-identity, identity blindness, and zero RNG consumption', () => {
    const hero = makeSeat(2, 400, 0, cards('Kh 8d 5c 2h 3d'), { totalInvested: 100 });
    const opp = makeSeat(1, 480, 20, [], { totalInvested: 120 });
    // Token call: 20 into 220 (potOdds = 20 / 240 = 0.0833 <= 0.15) -> NEVER folded!
    const tokenGs = makeTourneyState({
      format: 'spin',
      gameVariant: 'plo5',
      stage: 'river',
      communityCards: cards('Ad Jd 8c 5h 2d'),
      pot: 220,
      currentBet: 20,
      toCall: 20,
      legalActions: ['fold', 'call', 'raise'],
      hero,
      players: [opp, hero],
    });
    expect(
      applyTournamentPostflopDiscipline(
        { action: 'call', amount: 20, thinkTime: 50 },
        hero,
        tokenGs,
        variantInfo('plo5'),
        LIVE_TOURNAMENT_OPTS,
        (d) => d,
        0.12
      ).action
    ).toBe('call');

    // Option-off (`opts = {}`) and cash (`gameMode: 'cash'`) never activate W9C fence or tournament discipline
    const dearGs = makeTourneyState({
      ...tokenGs,
      pot: 380,
      currentBet: 180,
      toCall: 180,
      hero,
      players: [opp, hero],
    });
    const callIn: HorseDecision = { action: 'call', amount: 180, thinkTime: 50 };
    expect(
      applyTournamentPostflopDiscipline(
        callIn,
        hero,
        dearGs,
        variantInfo('plo5'),
        {},
        (d) => d,
        0.25
      )
    ).toBe(callIn);
    const cashGs: HorseGameStateV2 = { ...dearGs, gameMode: 'cash', tournament: undefined };
    expect(
      shouldPreserveOmahaTournamentPricedCall(callIn, hero, cashGs, LIVE_TOURNAMENT_OPTS, {
        decisionEquity: 0.75,
      })
    ).toBe(false);

    // Identity blindness & zero RNG consumption inside W9C modules
    const rngBefore = saveFastRandom();
    const mathSpy = vi.spyOn(Math, 'random');
    const oppHuman = { ...opp, is_horse: false };
    const oppHorse = { ...opp, is_horse: true };
    const gsVsHuman = makeTourneyState({ ...dearGs, hero, players: [oppHuman, hero] });
    const gsVsHorse = makeTourneyState({ ...dearGs, hero, players: [oppHorse, hero] });
    const a1 = shouldPreserveOmahaTournamentPricedCall(
      callIn,
      hero,
      gsVsHuman,
      LIVE_TOURNAMENT_OPTS
    );
    const a2 = shouldPreserveOmahaTournamentPricedCall(
      callIn,
      hero,
      gsVsHorse,
      LIVE_TOURNAMENT_OPTS
    );
    const b1 = applyTournamentPostflopDiscipline(
      callIn,
      hero,
      gsVsHuman,
      variantInfo('plo5'),
      LIVE_TOURNAMENT_OPTS,
      (d) => d,
      0.25
    );
    const b2 = applyTournamentPostflopDiscipline(
      callIn,
      hero,
      gsVsHorse,
      variantInfo('plo5'),
      LIVE_TOURNAMENT_OPTS,
      (d) => d,
      0.25
    );
    const rngAfter = saveFastRandom();
    restoreFastRandom(rngBefore);
    expect(a1).toBe(a2);
    expect(b1).toEqual(b2);
    expect(rngAfter).toBe(rngBefore);
    expect(mathSpy).not.toHaveBeenCalled();
  });
});
