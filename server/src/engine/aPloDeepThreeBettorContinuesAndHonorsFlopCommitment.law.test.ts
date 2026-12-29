/**
 * LAW: AN OMAHA HORSE THAT ALREADY RE-RAISED PREFLOP WITH SUITED ACES OR A V86 3-BETTABLE CLASS
 * CONTINUES AT PRICE REGARDLESS OF DEEP STACKS, AND A PREFLOP-COMMITTED SPR <= 1 FLOP HONORS V88
 * (Hands 63672074, 63245526, 63260863, 63697217, 63732896, 63674716, 63543003, 63502492;
 * docs/horse-root-causes.d/plo-deep-three-bettor-continue-and-flop-commitment-honored.md).
 *
 * Fixture holds 12 concrete anonymized nodes (all human identities anonymized to Seat 1..Seat 6,
 * zero opponent hole cards):
 *   1-5: Real recorded deep-stack (175bb-577bb) PLO4, PLO5, and PLO6 3-bettor facing pot 4-bet
 *        nodes where `investedShare < 0.09` previously bypassed `p.plo_aces_continue` and
 *        `p.plo_three_bettor_continue` and folded Suited Aces and double-suited rundowns.
 *   6-7: Negative preflop boundary nodes (cold-caller in blinds facing 4-bet; single-raise opener
 *        with a non-AA rundown facing a 3-bet and cold 4-bet) that must NOT receive prior-3-bettor
 *        continuation credit.
 *   8-10: Real recorded preflop-committed (`preflopRaiseCount >= 2`, flop entry `SPR <= 1.0`)
 *         PLO5 and PLO4 flop nodes where hero flopped two pair / overpair (`53.6%-58.2%` equity vs
 *         `27.6%-33.7%` pot-odds all-in) and previously folded via `f.committed_fold`
 *         (`dominated_commitment_floor`) because `honor88` omitted `street === 'flop'`.
 *   11-12: Negative flop boundary nodes (paired flop under trips; monotone 3-flush flop without
 *          a flush or nut draw; plus deep entry SPR > 1) where `v88_commitment_honored` must NOT fire.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  decisionBranchSoFar,
  drainFires,
  enableBrainTelemetry,
  withDecisionFireScope,
} from './BrainTelemetry.js';
import { seedFastRandom } from './HorseEval.js';
import { HorseLogic, type HorseDecideOpts, type HorseGameStateV2 } from './HorseLogic.js';
import { HorseMind } from './HorseMind.js';
import { calculateContestablePot, calculatePots } from './PokerEngine.js';
import type { ActionRecord, Card, CardRank, CardSuit, SeatPlayer } from '../types.js';

const SUIT_MAP: Record<string, CardSuit> = {
  c: 'clubs',
  d: 'diamonds',
  h: 'hearts',
  s: 'spades',
};

function parseCards(spec: string): Card[] {
  return spec
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .map((tok) => ({
      rank: tok[0] as CardRank,
      suit: SUIT_MAP[tok[1]]!,
    }));
}

function makeSeat(seat: number, overrides: Partial<SeatPlayer> = {}): SeatPlayer {
  return {
    seat,
    user_id: `seat-player-${seat}`,
    username: `Seat${seat}`,
    stack: 400,
    bet: 0,
    totalInvested: 0,
    cards: [],
    is_folded: false,
    is_all_in: false,
    is_sitting_out: false,
    is_horse: seat !== 1,
    ...overrides,
  };
}

function decideWithTelemetry(
  hero: SeatPlayer,
  gs: HorseGameStateV2,
  opts: HorseDecideOpts = {},
  seed = 20261229
) {
  HorseMind.reset();
  drainFires();
  seedFastRandom(seed);
  let branch: string | null = null;
  let decision!: ReturnType<typeof HorseLogic.decide>;
  const scopeFires = withDecisionFireScope(() => {
    decision = HorseLogic.decide(
      hero,
      gs,
      'balanced',
      {},
      {
        mind: false,
        telemetry: true,
        v86PloOverhaul: true,
        ...opts,
      }
    );
    branch = decisionBranchSoFar()?.code ?? null;
  });
  drainFires();
  return {
    decision,
    branch,
    fires: [...scopeFires.fired],
  };
}

/**
 * Builds an anonymized deep-stack Pot-Limit Omaha preflop 4-bet response node:
 * Seat 1 opens, Hero (`heroSeat`) 3-bets pot to `threeBetTo`, Seat 1 4-bets pot to `fourBetTo`,
 * all other seats fold, and Hero decides facing `toCall = fourBetTo - threeBetTo`.
 */
function buildDeepThreeBettorFacingFourBetNode(params: {
  variant: 'plo4' | 'plo5' | 'plo6';
  bigBlind: number;
  smallBlind: number;
  bbAnte?: number;
  dealerSeat: number;
  heroSeat: number;
  openerSeat?: number;
  heroStartStack: number;
  openerStartStack?: number;
  openTo: number;
  threeBetTo: number;
  fourBetTo: number;
  hole: string;
}): { hero: SeatPlayer; gs: HorseGameStateV2 } {
  const openerSeat = params.openerSeat ?? 1;
  const bbAnte = params.bbAnte ?? 0;
  const openerStart = params.openerStartStack ?? Math.max(params.heroStartStack, 1200);
  const toCall = params.fourBetTo - params.threeBetTo;

  const sbSeat = (params.dealerSeat % 6) + 1;
  const bbSeat = (sbSeat % 6) + 1;

  const players: SeatPlayer[] = [1, 2, 3, 4, 5, 6].map((s) => {
    if (s === params.heroSeat) {
      return makeSeat(s, {
        stack: params.heroStartStack - params.threeBetTo,
        bet: params.threeBetTo,
        totalInvested: params.threeBetTo + (s === bbSeat ? bbAnte : 0),
        cards: parseCards(params.hole),
        is_folded: false,
      });
    }
    if (s === openerSeat) {
      return makeSeat(s, {
        stack: openerStart - params.fourBetTo,
        bet: params.fourBetTo,
        totalInvested: params.fourBetTo + (s === bbSeat ? bbAnte : 0),
        is_folded: false,
        is_horse: false,
      });
    }
    const blindPosted = s === sbSeat ? params.smallBlind : s === bbSeat ? params.bigBlind : 0;
    const antePosted = s === bbSeat ? bbAnte : 0;
    return makeSeat(s, {
      stack: 400 - blindPosted - antePosted,
      bet: blindPosted,
      totalInvested: blindPosted + antePosted,
      is_folded: true,
    });
  });

  const pot = players.reduce((sum, p) => sum + (p.totalInvested ?? 0), 0);
  const potRaiseTo = params.fourBetTo + pot + toCall;
  const hero = players.find((p) => p.seat === params.heroSeat)!;
  const maxRaiseTo = Math.min(hero.stack + hero.bet, potRaiseTo);

  const actionHistory: ActionRecord[] = [
    {
      stage: 'preflop',
      seat: openerSeat,
      userId: `seat-player-${openerSeat}`,
      action: 'raise',
      amount: params.openTo,
      isFullRaise: true,
      timestamp: 1,
    },
    {
      stage: 'preflop',
      seat: params.heroSeat,
      userId: `seat-player-${params.heroSeat}`,
      action: 'raise',
      amount: params.threeBetTo,
      isFullRaise: true,
      timestamp: 2,
    },
    {
      stage: 'preflop',
      seat: openerSeat,
      userId: `seat-player-${openerSeat}`,
      action: 'raise',
      amount: params.fourBetTo,
      isFullRaise: true,
      timestamp: 3,
    },
  ];

  const gs = {
    players,
    communityCards: [],
    pot,
    pots: calculatePots(players),
    contestablePot: calculateContestablePot(players, hero.user_id, toCall),
    currentBet: params.fourBetTo,
    toCall,
    minRaise: params.fourBetTo - params.threeBetTo,
    lastRaise: params.fourBetTo - params.threeBetTo,
    minRaiseTo: Math.min(maxRaiseTo, params.fourBetTo + (params.fourBetTo - params.threeBetTo)),
    maxRaiseTo,
    legalActions: maxRaiseTo > params.fourBetTo ? ['fold', 'call', 'raise'] : ['fold', 'call'],
    stage: 'preflop',
    gameVariant: params.variant,
    gameMode: 'cash',
    bettingStructure: 'pot_limit',
    bigBlind: params.bigBlind,
    smallBlind: params.smallBlind,
    ante: bbAnte,
    bigBlindAnte: bbAnte > 0,
    dealerSeat: params.dealerSeat,
    heroSeat: params.heroSeat,
    currentPlayerSeat: params.heroSeat,
    actionHistory,
  } as unknown as HorseGameStateV2;

  return { hero, gs };
}

/**
 * Builds an anonymized preflop-committed flop node (e.g. Hand 63674716):
 * multi-raised preflop pot (`preflopPot`) where Hero voluntarily called or 4-bet/5-bet preflop,
 * leaving `heroFlopStack` behind on the flop, and Seat 1 donk-bets/shoves `villainFlopBet`.
 */
function buildPreflopCommittedFlopNode(params: {
  variant: 'plo4' | 'plo5' | 'plo6';
  bigBlind: number;
  dealerSeat: number;
  heroSeat: number;
  heroPreflopPut: number;
  heroFlopStack: number;
  preflopPot: number;
  villainFlopBet: number;
  villainAllIn?: boolean;
  hole: string;
  board: string;
  heroLastPreflopAction?: 'raise' | 'call';
}): { hero: SeatPlayer; gs: HorseGameStateV2 } {
  const villainAllIn = params.villainAllIn ?? true;
  const villainPreflopPut = params.preflopPot - params.heroPreflopPut;
  const owed = Math.min(params.heroFlopStack, params.villainFlopBet);

  const hero = makeSeat(params.heroSeat, {
    stack: params.heroFlopStack,
    bet: 0,
    totalInvested: params.heroPreflopPut,
    cards: parseCards(params.hole),
    is_folded: false,
    is_horse: true,
  });
  const villain = makeSeat(1, {
    stack: villainAllIn ? 0 : 500,
    bet: params.villainFlopBet,
    totalInvested: villainPreflopPut + params.villainFlopBet,
    is_folded: false,
    is_all_in: villainAllIn,
    is_horse: false,
  });
  const players = [villain, hero];
  const rawPot = params.preflopPot + params.villainFlopBet;

  const lastPreflopAct = params.heroLastPreflopAction ?? 'raise';
  const actionHistory: ActionRecord[] = [
    {
      stage: 'preflop',
      seat: 1,
      userId: 'seat-player-1',
      action: 'raise',
      amount: params.bigBlind * 4.5,
      isFullRaise: true,
      timestamp: 1,
    },
    {
      stage: 'preflop',
      seat: params.heroSeat,
      userId: `seat-player-${params.heroSeat}`,
      action: 'raise',
      amount: params.bigBlind * 16,
      isFullRaise: true,
      timestamp: 2,
    },
    ...(lastPreflopAct === 'raise'
      ? [
          {
            stage: 'preflop' as const,
            seat: 1,
            userId: 'seat-player-1',
            action: 'raise' as const,
            amount: params.bigBlind * 50,
            isFullRaise: true,
            timestamp: 3,
          },
          {
            stage: 'preflop' as const,
            seat: params.heroSeat,
            userId: `seat-player-${params.heroSeat}`,
            action: 'raise' as const,
            amount: params.heroPreflopPut,
            isFullRaise: true,
            timestamp: 4,
          },
          {
            stage: 'preflop' as const,
            seat: 1,
            userId: 'seat-player-1',
            action: 'call' as const,
            amount: Math.max(params.bigBlind, params.heroPreflopPut - params.bigBlind * 50),
            timestamp: 5,
          },
        ]
      : [
          {
            stage: 'preflop' as const,
            seat: 1,
            userId: 'seat-player-1',
            action: 'raise' as const,
            amount: params.heroPreflopPut,
            isFullRaise: true,
            timestamp: 3,
          },
          {
            stage: 'preflop' as const,
            seat: params.heroSeat,
            userId: `seat-player-${params.heroSeat}`,
            action: 'call' as const,
            amount: Math.max(params.bigBlind, params.heroPreflopPut - params.bigBlind * 16),
            timestamp: 4,
          },
        ]),
    {
      stage: 'flop',
      seat: 1,
      userId: 'seat-player-1',
      action: villainAllIn ? 'all_in' : 'bet',
      amount: params.villainFlopBet,
      isFullRaise: true,
      timestamp: 6,
    },
  ];

  const gs = {
    players,
    communityCards: parseCards(params.board),
    pot: rawPot,
    pots: calculatePots(players),
    contestablePot: calculateContestablePot(players, hero.user_id, params.villainFlopBet),
    currentBet: params.villainFlopBet,
    toCall: params.villainFlopBet,
    minRaise: owed,
    lastRaise: owed,
    legalActions: ['fold', 'call'],
    stage: 'flop',
    gameVariant: params.variant,
    gameMode: 'cash',
    bettingStructure: 'pot_limit',
    bigBlind: params.bigBlind,
    smallBlind: params.bigBlind / 2,
    dealerSeat: params.dealerSeat,
    heroSeat: params.heroSeat,
    currentPlayerSeat: params.heroSeat,
    actionHistory,
  } as unknown as HorseGameStateV2;

  return { hero, gs };
}

describe('LAW: deep-stack PLO 3-bettors continue at price and preflop-committed SPR <= 1 flops honor V88', () => {
  beforeEach(() => {
    enableBrainTelemetry();
    HorseMind.reset();
    drainFires();
  });

  afterEach(() => {
    HorseMind.reset();
    drainFires();
  });

  describe('1. Deep-stack Suited Aces and V86 3-bettable classes never 3-bet and fold to a pot 4-bet', () => {
    const suitedAcesRecordedNodes = [
      {
        label:
          'Hand 63672074 (PLO5 1/2, 341bb stack, Seat 5 3-bet Kd Ad 6c 6s Ah to 32 -> 4-bet to 101, investedShare 0.047)',
        variant: 'plo5' as const,
        bigBlind: 2,
        smallBlind: 1,
        bbAnte: 2,
        dealerSeat: 3,
        heroSeat: 5,
        heroStartStack: 681.2,
        openTo: 9,
        threeBetTo: 32,
        fourBetTo: 101,
        hole: 'Kd Ad 6c 6s Ah',
      },
      {
        label:
          'Hand 63245526 (PLO5 1/2, 292bb stack, Seat 3 3-bet Ac 8d 5d Ad Th to 25 -> 4-bet to 78, investedShare 0.043)',
        variant: 'plo5' as const,
        bigBlind: 2,
        smallBlind: 1,
        bbAnte: 2,
        dealerSeat: 3,
        heroSeat: 3,
        heroStartStack: 584,
        openTo: 7,
        threeBetTo: 25,
        fourBetTo: 78,
        hole: 'Ac 8d 5d Ad Th',
      },
      {
        label:
          'Hand 63260863 (PLO4 0.25/0.50, 233bb stack, Seat 6 3-bet 4d As 8s Ah to 5.61 -> 4-bet to 17.58, investedShare 0.048)',
        variant: 'plo4' as const,
        bigBlind: 0.5,
        smallBlind: 0.25,
        bbAnte: 0,
        dealerSeat: 6,
        heroSeat: 6,
        heroStartStack: 116.55,
        openTo: 1.75,
        threeBetTo: 5.61,
        fourBetTo: 17.58,
        hole: '4d As 8s Ah',
      },
      {
        label:
          'Hand 63697217 (PLO6 0.10/0.25, 175bb stack, Seat 2 3-bet 8c 7s Ac Ah 4c 3c to 3.80 -> 4-bet to 11.07, investedShare 0.0869)',
        variant: 'plo6' as const,
        bigBlind: 0.25,
        smallBlind: 0.1,
        bbAnte: 0,
        dealerSeat: 2,
        heroSeat: 2,
        heroStartStack: 43.73,
        openerStartStack: 120,
        openTo: 0.85,
        threeBetTo: 3.8,
        fourBetTo: 11.07,
        hole: '8c 7s Ac Ah 4c 3c',
      },
    ];

    it.each(suitedAcesRecordedNodes)(
      'continues with Suited Aces on $label and reproduces the pre-fix fold when ablated',
      (spec) => {
        const { hero, gs } = buildDeepThreeBettorFacingFourBetNode(spec);
        const live = decideWithTelemetry(hero, gs, {
          omahaOopReraisedPotStrongRange: true,
          omahaAcesReraiseWhenCommitted: true,
        });
        expect(['call', 'raise', 'all_in']).toContain(live.decision.action);
        expect(live.fires).toContain('plo_suited_aces_four_bettor_continues');

        // Ablating both the Suited-Aces anchor and V86 3-bettor continuation reproduces the exact p.reraised_fold leak
        const ablated = decideWithTelemetry(hero, gs, {
          ploSuitedAcesFourBet: false,
          v86PloOverhaul: false,
        });
        expect(ablated.decision.action).toBe('fold');
        expect(ablated.branch).toBe('p.reraised_fold');
      }
    );

    it('Hand 63732896 (PLO5 1/2, 577bb stack, Seat 4 3-bet 9h Th Jd 8s Qd rundown_ds to 29 -> 4-bet to 84, investedShare 0.0251): continues instead of raise-folding', () => {
      const { hero, gs } = buildDeepThreeBettorFacingFourBetNode({
        variant: 'plo5',
        bigBlind: 2,
        smallBlind: 1,
        bbAnte: 2,
        dealerSeat: 4,
        heroSeat: 4,
        heroStartStack: 1153.5,
        openerStartStack: 1500,
        openTo: 9,
        threeBetTo: 29,
        fourBetTo: 84,
        hole: '9h Th Jd 8s Qd',
      });
      const live = decideWithTelemetry(hero, gs, {
        omahaOopReraisedPotStrongRange: true,
      });
      expect(live.decision.action).toBe('call');
      expect(live.branch).toBe('p.plo_three_bettor_continue');
      expect(live.fires).toContain('v86_plo_three_bettor_continues');

      const ablated = decideWithTelemetry(hero, gs, { v86PloOverhaul: false });
      expect(ablated.decision.action).toBe('fold');
      expect(ablated.branch).toBe('p.reraised_fold');
    });

    it('does NOT grant prior-re-raiser continuation to a cold-caller or a single-raise opener facing a cold 4-bet', () => {
      // Boundary Node 6: Seat 5 in BB (never raised preflop) holds rundown_ds facing open 9 -> 3-bet 32 -> 4-bet 101
      const bbHero = makeSeat(5, {
        stack: 798,
        bet: 2,
        totalInvested: 4,
        cards: parseCards('9h Th Jd 8s Qd'),
      });
      const s1 = makeSeat(1, { stack: 899, bet: 101, totalInvested: 101, is_horse: false });
      const s3 = makeSeat(3, { stack: 768, bet: 32, totalInvested: 32 });
      const playersCold = [
        s1,
        makeSeat(2, { is_folded: true }),
        s3,
        makeSeat(4, { stack: 399, bet: 1, totalInvested: 1, is_folded: true }),
        bbHero,
        makeSeat(6, { is_folded: true }),
      ];
      const potCold = playersCold.reduce((sum, p) => sum + (p.totalInvested ?? 0), 0);
      const gsCold = {
        players: playersCold,
        communityCards: [],
        pot: potCold,
        pots: calculatePots(playersCold),
        contestablePot: calculateContestablePot(playersCold, bbHero.user_id, 99),
        currentBet: 101,
        toCall: 99,
        minRaise: 69,
        lastRaise: 69,
        minRaiseTo: 170,
        maxRaiseTo: 336,
        legalActions: ['fold', 'call', 'raise'],
        stage: 'preflop',
        gameVariant: 'plo5',
        gameMode: 'cash',
        bettingStructure: 'pot_limit',
        bigBlind: 2,
        smallBlind: 1,
        ante: 2,
        bigBlindAnte: true,
        dealerSeat: 3,
        heroSeat: 5,
        currentPlayerSeat: 5,
        actionHistory: [
          {
            stage: 'preflop',
            seat: 1,
            userId: 'seat-player-1',
            action: 'raise',
            amount: 9,
            isFullRaise: true,
            timestamp: 1,
          },
          {
            stage: 'preflop',
            seat: 3,
            userId: 'seat-player-3',
            action: 'raise',
            amount: 32,
            isFullRaise: true,
            timestamp: 2,
          },
          {
            stage: 'preflop',
            seat: 1,
            userId: 'seat-player-1',
            action: 'raise',
            amount: 101,
            isFullRaise: true,
            timestamp: 3,
          },
        ],
      } as unknown as HorseGameStateV2;

      const coldRes = decideWithTelemetry(bbHero, gsCold, {
        omahaOopReraisedPotStrongRange: true,
      });
      expect(coldRes.decision.action).toBe('fold');
      expect(coldRes.fires).not.toContain('v86_plo_three_bettor_continues');

      // Boundary Node 7: Hero opened 9 (first raise only, raises === 1), Seat 2 3-bet 32, Seat 3 cold 4-bet 110
      const openerHero = makeSeat(6, {
        stack: 791,
        bet: 9,
        totalInvested: 9,
        cards: parseCards('9h Th Jd 8s Qd'),
      });
      const playersOpenerVsCold4Bet = [
        makeSeat(1, { is_folded: true }),
        makeSeat(2, { stack: 768, bet: 32, totalInvested: 32 }),
        makeSeat(3, { stack: 690, bet: 110, totalInvested: 110, is_horse: false }),
        makeSeat(4, { stack: 399, bet: 1, totalInvested: 1, is_folded: true }),
        makeSeat(5, { stack: 396, bet: 2, totalInvested: 4, is_folded: true }),
        openerHero,
      ];
      const potOpener = playersOpenerVsCold4Bet.reduce((s, p) => s + (p.totalInvested ?? 0), 0);
      const gsOpener = {
        ...gsCold,
        players: playersOpenerVsCold4Bet,
        pot: potOpener,
        pots: calculatePots(playersOpenerVsCold4Bet),
        contestablePot: calculateContestablePot(playersOpenerVsCold4Bet, openerHero.user_id, 101),
        currentBet: 110,
        toCall: 101,
        heroSeat: 6,
        currentPlayerSeat: 6,
        actionHistory: [
          {
            stage: 'preflop',
            seat: 6,
            userId: 'seat-player-6',
            action: 'raise',
            amount: 9,
            isFullRaise: true,
            timestamp: 1,
          },
          {
            stage: 'preflop',
            seat: 2,
            userId: 'seat-player-2',
            action: 'raise',
            amount: 32,
            isFullRaise: true,
            timestamp: 2,
          },
          {
            stage: 'preflop',
            seat: 3,
            userId: 'seat-player-3',
            action: 'raise',
            amount: 110,
            isFullRaise: true,
            timestamp: 3,
          },
        ],
      } as unknown as HorseGameStateV2;

      const openerRes = decideWithTelemetry(openerHero, gsOpener, {
        omahaNoCallColdFourBetWithoutPremium: true,
        omahaOopReraisedPotStrongRange: true,
      });
      expect(openerRes.fires).not.toContain('v86_plo_three_bettor_continues');
    });
  });

  describe('2. V88 honors preflop-committed SPR <= 1.0 Omaha cash flops on non-danger boards', () => {
    const committedFlopNodes = [
      {
        label:
          'Hand 63674716 (PLO5 1/2: Seat 4 5-bet Ac Ah 5h 4s 3h to 308 -> 621 flop pot, 577.2 behind, SPR 0.93 on [4h Jc 7d] rainbow)',
        variant: 'plo5' as const,
        bigBlind: 2,
        dealerSeat: 4,
        heroSeat: 4,
        heroPreflopPut: 308,
        heroFlopStack: 577.2,
        preflopPot: 621,
        villainFlopBet: 577.2,
        hole: 'Ac 5h 3h 4s Ah',
        board: '4h Jc 7d',
        heroLastPreflopAction: 'raise' as const,
      },
      {
        label:
          'PLO4 1/2 4-bet pot (Ah Ad 8d 7s overpair Aces on [3d 2h Ks] rainbow, 184 behind 200 pot, SPR 0.92)',
        variant: 'plo4' as const,
        bigBlind: 2,
        dealerSeat: 2,
        heroSeat: 2,
        heroPreflopPut: 100,
        heroFlopStack: 184,
        preflopPot: 200,
        villainFlopBet: 184,
        hole: '8d 7s Ah Ad',
        board: '3d 2h Ks',
        heroLastPreflopAction: 'call' as const,
      },
      {
        label:
          'PLO6 1/2 deep 5-bet pot (Ac Ah Kc Qd 2s 2c overpair Aces on [4h Jc 7d] rainbow, 577.2 behind 621 pot, SPR 0.93)',
        variant: 'plo6' as const,
        bigBlind: 2,
        dealerSeat: 4,
        heroSeat: 4,
        heroPreflopPut: 308,
        heroFlopStack: 577.2,
        preflopPot: 621,
        villainFlopBet: 577.2,
        hole: 'Ac Ah Kc Qd 2s 2c',
        board: '4h Jc 7d',
        heroLastPreflopAction: 'raise' as const,
      },
    ];

    it.each(committedFlopNodes)(
      'calls the committed flop all-in on $label and reproduces f.committed_fold when v88CommitmentHonored is false',
      (spec) => {
        const { hero, gs } = buildPreflopCommittedFlopNode(spec);
        const on = decideWithTelemetry(hero, gs, { v88CommitmentHonored: true });
        expect(on.decision.action).toBe('all_in');
        expect(on.branch).toBe('f.committed_honored_call');
        expect(on.fires).toContain('v88_commitment_honored');

        const off = decideWithTelemetry(hero, gs, { v88CommitmentHonored: false });
        expect(off.decision.action).toBe('fold');
        expect(off.branch).toBe('f.committed_fold');
        expect(off.fires).not.toContain('v88_commitment_honored');
      }
    );

    it('does NOT fire v88_commitment_honored on a paired flop under trips, a monotone 3-flush flop without flush/nut draw, or deep flop SPR > 1', () => {
      // Paired flop under trips ([Jh Jc 7d] with Ac Ah 5h 4s 3h -> two pair AAJJ, cat 3 < 4)
      const paired = buildPreflopCommittedFlopNode({
        variant: 'plo5',
        bigBlind: 2,
        dealerSeat: 4,
        heroSeat: 4,
        heroPreflopPut: 308,
        heroFlopStack: 577.2,
        preflopPot: 621,
        villainFlopBet: 577.2,
        hole: 'Ac 5h 3h 4s Ah',
        board: 'Jh Jc 7d',
      });
      const pairedRes = decideWithTelemetry(paired.hero, paired.gs, {
        v88CommitmentHonored: true,
      });
      expect(pairedRes.fires).not.toContain('v88_commitment_honored');

      // Monotone 3-diamond flop ([4d Jd 7d] with Ac Ah 5h 4s 3c -> zero diamonds!)
      const monotone = buildPreflopCommittedFlopNode({
        variant: 'plo5',
        bigBlind: 2,
        dealerSeat: 4,
        heroSeat: 4,
        heroPreflopPut: 308,
        heroFlopStack: 577.2,
        preflopPot: 621,
        villainFlopBet: 577.2,
        hole: 'Ac 5h 3c 4s Ah',
        board: '4d Jd 7d',
      });
      const monoRes = decideWithTelemetry(monotone.hero, monotone.gs, {
        v88CommitmentHonored: true,
      });
      expect(monoRes.fires).not.toContain('v88_commitment_honored');

      // Deep flop entry SPR > 1 (stack 250 > preBetPot 100)
      const deepSpr = buildPreflopCommittedFlopNode({
        variant: 'plo5',
        bigBlind: 2,
        dealerSeat: 4,
        heroSeat: 4,
        heroPreflopPut: 48,
        heroFlopStack: 250,
        preflopPot: 100,
        villainFlopBet: 100,
        villainAllIn: false,
        hole: 'Ac 5h 3h 4s Ah',
        board: '4h Jc 7d',
      });
      const deepRes = decideWithTelemetry(deepSpr.hero, deepSpr.gs, {
        v88CommitmentHonored: true,
      });
      expect(deepRes.fires).not.toContain('v88_commitment_honored');
    });
  });
});
