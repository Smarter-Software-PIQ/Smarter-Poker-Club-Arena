/**
 * LAW: A POT-LIMIT OMAHA BUTTON 3-BET REQUIRES PLAYABLE 3-BET COORDINATION, AND AN IN-POSITION
 * HEADS-UP 4-BET DEFENCE SCALES DOMINATION AND REALIZATION BY POST-CALL SPR
 * (Hand 63729296, 2026-12-29; docs/horse-root-causes.d/plo5-button-ragged-three-bet-and-ip-four-bet-fold.md).
 *
 * WHY:
 *  1. Ordinal 6: In PLO5 1/2 cash (BB 2, BB ante 2, VPIP floor 40), after two limpers and an
 *     observed wide/aggressive opener's isolation raise to 13 (pot 22, toCall 13, maxRaiseTo 48),
 *     the button Horse (stack 400.5) pot-3-bet Kc 2c 2s 3h Qh (K-Q-3-2-2 double-suited, low pair
 *     of deuces, zero Ace, 11-rank span, canThreeBet: false) to 48 via p.three_bet_plo because:
 *       - omahaElitePreflopStrength exempted double-suited non-Ace disconnected low-pair hands
 *         from the 5/6-card saturation de-clustering penalty; and
 *       - aggressiveOpenerPressure (pressure) bypassed v46_class_flat on V86 non-3-bettable shapes.
 *  2. Ordinal 12: Facing Seat 1's pot 4-bet to 153 heads-up in position (pot 210, toCall 105,
 *     remaining stack 352.5 -> 247.5 behind, post-call SPR 0.7857), only maniacPrice38 entered
 *     v38_preflop_allin_price (105 < 352.5 * 0.4 = 141) and charged full deep-stack domination
 *     (0.06) + full OOP maniac postflop pressure (0.03), folding 0.3938 equity against 0.3333
 *     pot odds via p.price_fold.
 */
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  decisionBranchSoFar,
  drainFires,
  enableBrainTelemetry,
  withDecisionFireScope,
} from './BrainTelemetry.js';
import * as Eval from './HorseEval.js';
import { omahaElitePreflopStrength, seedFastRandom } from './HorseEval.js';
import { omahaEliteClassRead } from './HorseHandClasses.js';
import { HORSE_HYBRID_PROFILES } from './HorseHybridProfile.js';
import { HorseLogic, type HorseDecideOpts, type HorseGameStateV2 } from './HorseLogic.js';
import { HorseMind, readScopeOf } from './HorseMind.js';
import {
  aggressiveOpenerPressure,
  freshExploitCounters,
  maniacRaiseWidth,
  opponentExploitRead,
  type OpponentExploitRead,
} from './HorseOpponentExploit.js';
import type { Card, CardRank, CardSuit, SeatPlayer } from '../types.js';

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
    .map((tok) => ({
      rank: tok[0] as CardRank,
      suit: SUIT_MAP[tok[1]],
    }));
}

function makeSeat(seat: number, overrides: Partial<SeatPlayer>): SeatPlayer {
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
    is_horse: seat === 2,
    ...overrides,
  };
}

/**
 * Builds an observed 265-hand wide/aggressive opener read on Seat 1 from public counters
 * (engaged high PFR/RFI -> aggressiveOpenerPressure !== null and maniacRaiseWidth !== null,
 * without extreme 75%+ shove-every-hand classification).
 */
function buildWideAggressiveOpenerRead(gs: HorseGameStateV2): OpponentExploitRead {
  const c = freshExploitCounters();
  c.hands = 265;
  c.vpip = 172;
  c.pfr = 122;
  c.rfiOpp = 140;
  c.rfi = 82;
  c.threeBetOpp = 48;
  c.threeBet = 5;
  c.foldTo3BetOpp = 30;
  c.foldTo3Bet = 11;
  c.fHands = 20;
  c.fPfr = 10;
  c.fRfiOpp = 12;
  c.fRfi = 7;
  const read = opponentExploitRead(
    c,
    readScopeOf(gs.gameVariant, gs.dealtSeatIds?.length ?? gs.players.length),
    'plo5'
  );
  if (!read) throw new Error('expected engaged wide opener read');
  return read;
}

function buildOrdinal6State(heroCardsSpec: string): {
  gs: HorseGameStateV2;
  hero: SeatPlayer;
} {
  const heroCards = parseCards(heroCardsSpec);
  const hero = makeSeat(2, {
    stack: 400.5,
    bet: 0,
    totalInvested: 0,
    cards: heroCards,
    is_horse: true,
  });
  const gs = {
    stateSchemaVersion: 1,
    asset: 'chips',
    chipUnit: 0.01,
    players: [
      makeSeat(1, { stack: 1348.7, bet: 13, totalInvested: 13, is_horse: false }),
      { ...hero, cards: [] },
      makeSeat(3, { stack: 398, bet: 1, totalInvested: 1 }),
      makeSeat(4, { stack: 970.73, bet: 2, totalInvested: 4 }),
      makeSeat(5, { stack: 331.9, bet: 2, totalInvested: 2 }),
      makeSeat(6, { stack: 494.8, bet: 2, totalInvested: 2 }),
    ],
    dealtSeatIds: [1, 2, 3, 4, 5, 6],
    communityCards: [],
    stage: 'preflop',
    gameVariant: 'plo5',
    gameMode: 'cash',
    pot: 22,
    contestablePot: 22,
    currentBet: 13,
    bigBlind: 2,
    smallBlind: 1,
    ante: 2,
    vpipFloor: 40,
    dealerSeat: 2,
    minRaise: 11,
    minRaiseTo: 24,
    maxRaiseTo: 48,
    legalActions: ['fold', 'call', 'raise', 'all_in'],
    actionHistory: [
      { seat: 3, userId: 'seat-player-3', stage: 'preflop', action: 'sb', amount: 1, timestamp: 1 },
      { seat: 4, userId: 'seat-player-4', stage: 'preflop', action: 'bb', amount: 2, timestamp: 2 },
      {
        seat: 5,
        userId: 'seat-player-5',
        stage: 'preflop',
        action: 'call',
        amount: 2,
        timestamp: 3,
      },
      {
        seat: 6,
        userId: 'seat-player-6',
        stage: 'preflop',
        action: 'call',
        amount: 2,
        timestamp: 4,
      },
      {
        seat: 1,
        userId: 'seat-player-1',
        stage: 'preflop',
        action: 'raise',
        amount: 13,
        isFullRaise: true,
        timestamp: 5,
      },
    ],
  } as HorseGameStateV2;
  return { gs, hero };
}

function buildOrdinal12State(
  heroCardsSpec: string,
  options?: { dealerSeat?: number; heroColdCalledOnly?: boolean }
): {
  gs: HorseGameStateV2;
  hero: SeatPlayer;
} {
  const dealerSeat = options?.dealerSeat ?? 2;
  const heroColdCalledOnly = options?.heroColdCalledOnly === true;
  const heroBet = heroColdCalledOnly ? 13 : 48;
  const heroStack = heroColdCalledOnly ? 387.5 : 352.5;
  const pot = heroColdCalledOnly ? 175 : 210;
  const hero = makeSeat(2, {
    stack: heroStack,
    bet: heroBet,
    totalInvested: heroBet,
    cards: parseCards(heroCardsSpec),
    is_horse: true,
  });
  const gs = {
    stateSchemaVersion: 1,
    asset: 'chips',
    chipUnit: 0.01,
    players: [
      makeSeat(1, { stack: 1208.7, bet: 153, totalInvested: 153, is_horse: false }),
      { ...hero, cards: [] },
      makeSeat(3, { stack: 398, bet: 1, totalInvested: 1, is_folded: true }),
      makeSeat(4, { stack: 970.73, bet: 2, totalInvested: 4, is_folded: true }),
      makeSeat(5, {
        stack: heroColdCalledOnly ? 285.9 : 331.9,
        bet: heroColdCalledOnly ? 48 : 2,
        totalInvested: heroColdCalledOnly ? 48 : 2,
        is_folded: true,
      }),
      makeSeat(6, { stack: 494.8, bet: 2, totalInvested: 2, is_folded: true }),
    ],
    dealtSeatIds: [1, 2, 3, 4, 5, 6],
    communityCards: [],
    stage: 'preflop',
    gameVariant: 'plo5',
    gameMode: 'cash',
    pot,
    contestablePot: pot,
    currentBet: 153,
    bigBlind: 2,
    smallBlind: 1,
    ante: 2,
    vpipFloor: 40,
    dealerSeat,
    minRaise: 105,
    minRaiseTo: 258,
    maxRaiseTo: 400.5,
    legalActions: ['fold', 'call', 'raise', 'all_in'],
    actionHistory: heroColdCalledOnly
      ? [
          {
            seat: 3,
            userId: 'seat-player-3',
            stage: 'preflop',
            action: 'sb',
            amount: 1,
            timestamp: 1,
          },
          {
            seat: 4,
            userId: 'seat-player-4',
            stage: 'preflop',
            action: 'bb',
            amount: 2,
            timestamp: 2,
          },
          {
            seat: 1,
            userId: 'seat-player-1',
            stage: 'preflop',
            action: 'raise',
            amount: 13,
            isFullRaise: true,
            timestamp: 3,
          },
          {
            seat: 2,
            userId: 'seat-player-2',
            stage: 'preflop',
            action: 'call',
            amount: 13,
            timestamp: 4,
          },
          {
            seat: 5,
            userId: 'seat-player-5',
            stage: 'preflop',
            action: 'raise',
            amount: 48,
            isFullRaise: true,
            timestamp: 5,
          },
          {
            seat: 1,
            userId: 'seat-player-1',
            stage: 'preflop',
            action: 'raise',
            amount: 153,
            isFullRaise: true,
            timestamp: 6,
          },
        ]
      : [
          {
            seat: 3,
            userId: 'seat-player-3',
            stage: 'preflop',
            action: 'sb',
            amount: 1,
            timestamp: 1,
          },
          {
            seat: 4,
            userId: 'seat-player-4',
            stage: 'preflop',
            action: 'bb',
            amount: 2,
            timestamp: 2,
          },
          {
            seat: 5,
            userId: 'seat-player-5',
            stage: 'preflop',
            action: 'call',
            amount: 2,
            timestamp: 3,
          },
          {
            seat: 6,
            userId: 'seat-player-6',
            stage: 'preflop',
            action: 'call',
            amount: 2,
            timestamp: 4,
          },
          {
            seat: 1,
            userId: 'seat-player-1',
            stage: 'preflop',
            action: 'raise',
            amount: 13,
            isFullRaise: true,
            timestamp: 5,
          },
          {
            seat: 2,
            userId: 'seat-player-2',
            stage: 'preflop',
            action: 'raise',
            amount: 48,
            isFullRaise: true,
            timestamp: 6,
          },
          {
            seat: 3,
            userId: 'seat-player-3',
            stage: 'preflop',
            action: 'fold',
            amount: 0,
            timestamp: 7,
          },
          {
            seat: 4,
            userId: 'seat-player-4',
            stage: 'preflop',
            action: 'fold',
            amount: 0,
            timestamp: 8,
          },
          {
            seat: 5,
            userId: 'seat-player-5',
            stage: 'preflop',
            action: 'fold',
            amount: 0,
            timestamp: 9,
          },
          {
            seat: 6,
            userId: 'seat-player-6',
            stage: 'preflop',
            action: 'fold',
            amount: 0,
            timestamp: 10,
          },
          {
            seat: 1,
            userId: 'seat-player-1',
            stage: 'preflop',
            action: 'raise',
            amount: 153,
            isFullRaise: true,
            timestamp: 11,
          },
        ],
  } as HorseGameStateV2;
  return { gs, hero };
}

function runDecide(
  hero: SeatPlayer,
  gs: HorseGameStateV2,
  seed: number,
  extraOpts: Partial<HorseDecideOpts> = {}
) {
  const read = buildWideAggressiveOpenerRead(gs);
  expect(aggressiveOpenerPressure(read, true, true)).not.toBeNull();
  expect(maniacRaiseWidth(read)).not.toBeNull();
  vi.spyOn(HorseMind, 'opponentRead').mockImplementation((uid: string) =>
    uid === 'seat-player-1' ? read : null
  );
  seedFastRandom(seed);
  drainFires();
  const hy = HORSE_HYBRID_PROFILES.cash;
  let branchCode: string | null | undefined;
  const scoped = withDecisionFireScope(() => {
    const d = HorseLogic.decide(
      hero,
      gs,
      hy.style,
      { ...hy.mods },
      {
        mind: true,
        telemetry: true,
        phase13Joint: 'off',
        ...extraOpts,
      }
    );
    branchCode = decisionBranchSoFar()?.code;
    return d;
  });
  return {
    decision: scoped.value,
    branchCode,
    fired: scoped.fired,
  };
}

beforeAll(() => {
  enableBrainTelemetry();
});

afterEach(() => {
  vi.restoreAllMocks();
  HorseMind.reset();
  drainFires();
});

describe('LAW: PLO button 3-bets require 3-bet playability and IP heads-up 4-bet defence scales by post-call SPR', () => {
  const SEEDS = [1, 7, 42, 1226817583] as const;

  it('1. Hand #63729296 ordinal 6: Kc 2c 2s 3h Qh (canThreeBet: false) flats 13 (p.three_bet_class_flat) against an observed wide opener across all seeds', () => {
    const ragged = parseCards('Kc 2c 2s 3h Qh');
    const eliteRead = omahaEliteClassRead(ragged, false);
    expect(eliteRead.canThreeBet).toBe(false);
    // Even though pairwise 5-card percentile scores Kc 2c 2s 3h Qh around 0.518,
    // its structural V86 read has canThreeBet === false and flats under pressure.
    const strength = omahaElitePreflopStrength(ragged, false);
    expect(strength).toBeGreaterThan(0.45);

    for (const preflopDecisionIsDeterministic of [true, false]) {
      for (const seed of SEEDS) {
        const { gs, hero } = buildOrdinal6State('Kc 2c 2s 3h Qh');
        const { decision, branchCode } = runDecide(hero, gs, seed, {
          preflopDecisionIsDeterministic,
        });
        expect(decision.action, `det=${preflopDecisionIsDeterministic} seed=${seed}`).toBe('call');
        expect(decision.amount, `det=${preflopDecisionIsDeterministic} seed=${seed}`).toBe(13);
        expect(branchCode, `det=${preflopDecisionIsDeterministic} seed=${seed}`).toBe(
          'p.three_bet_class_flat'
        );
        vi.restoreAllMocks();
      }
    }
  });

  it('2. Hand #63729296 ordinal 6: legitimate 3-betting PLO5 hands (rundown_ds, ax_nut_suited, aa_ds) still pot-3-bet to 48', () => {
    const legitimateHands: ReadonlyArray<{ spec: string; expectedCls: string }> = [
      { spec: 'Jc Tc 9h 8h 7d', expectedCls: 'rundown_ds' },
      { spec: 'As 8s Kd Td 7c', expectedCls: 'ax_nut_suited' },
      { spec: 'Ac Ah Kc 2h 3s', expectedCls: 'aa_ds' },
    ];

    for (const { spec, expectedCls } of legitimateHands) {
      const parsed = parseCards(spec);
      const clsRead = omahaEliteClassRead(parsed, false);
      expect(clsRead.cls, spec).toBe(expectedCls);
      expect(clsRead.canThreeBet, spec).toBe(true);

      const { gs, hero } = buildOrdinal6State(spec);
      const { decision } = runDecide(hero, gs, 7, { preflopDecisionIsDeterministic: true });
      expect(decision.action, spec).toBe('raise');
      expect(decision.amount, spec).toBe(48);
      vi.restoreAllMocks();
    }
  });

  it('3a. Hand #63729296 ordinal 12: IP heads-up 3-bettor facing pot 4-bet at post-call SPR 0.7857 calls 105 with 0.3938 equity and with live rundown MC', () => {
    // Exact post-call SPR on Hand #63729296 ordinal 12: (352.5 - 105) / (210 + 105) = 247.5 / 315 = 0.785714...
    for (const v10Rake of [false, true]) {
      const { gs, hero } = buildOrdinal12State('Kc 2c 2s 3h Qh');
      vi.spyOn(Eval, 'simulateEquity').mockReturnValue(0.3938);
      const { decision, branchCode, fired } = runDecide(hero, gs, 7, { v10Rake });
      expect(fired.has('v38_preflop_allin_price')).toBe(true);
      expect(decision.action, `v10Rake=${v10Rake}`).toBe('call');
      expect(decision.amount, `v10Rake=${v10Rake}`).toBe(105);
      expect(branchCode, `v10Rake=${v10Rake}`).toBe('p.price_call');
      vi.restoreAllMocks();
    }

    // Live unmocked Monte Carlo on legitimate 3-betting rundown Jc Tc 9h 8h 7d
    for (const seed of SEEDS) {
      const { gs, hero } = buildOrdinal12State('Jc Tc 9h 8h 7d');
      const { decision, branchCode } = runDecide(hero, gs, seed);
      expect(decision.action, `live rundown seed=${seed}`).not.toBe('fold');
      expect(branchCode, `live rundown seed=${seed}`).not.toBe('p.price_fold');
      if (decision.action === 'call') {
        expect(decision.amount).toBe(105);
      }
      vi.restoreAllMocks();
    }
  });

  it('3b. Hand #63729296 ordinal 12: genuinely dominated equity (0.30) folds via p.price_fold, and OOP or cold-caller nodes keep full 0.06 + 0.03 margins', () => {
    // Genuinely dominated non-3-bettable hand at 0.30 equity folds via p.price_fold
    {
      const { gs, hero } = buildOrdinal12State('Kc 2c 2s 3h Qh');
      vi.spyOn(Eval, 'simulateEquity').mockReturnValue(0.3);
      const { decision, branchCode, fired } = runDecide(hero, gs, 7, { v10Rake: false });
      expect(fired.has('v38_preflop_allin_price')).toBe(true);
      expect(fired.has('plo6_maniac_price_refusal_range_play_seen')).toBe(false);
      expect(decision.action).toBe('fold');
      expect(branchCode).toBe('p.price_fold');
      vi.restoreAllMocks();
    }

    // Out-of-position 3-bettor (dealerSeat = 1, so Seat 1 acts after Seat 2 postflop):
    // headsUpIpReraised38 is false -> retains full 0.06 + 0.03 = 0.09 margin over pot odds!
    // At pot = 210, toCall = 105 (pot odds 0.3333), required38 = 0.3333 + 0.09 = 0.4233, so 0.40 equity folds.
    {
      const { gs, hero } = buildOrdinal12State('Kc 2c 2s 3h Qh', { dealerSeat: 1 });
      vi.spyOn(Eval, 'simulateEquity').mockReturnValue(0.4);
      const { decision, branchCode } = runDecide(hero, gs, 7, {
        v10Rake: false,
        horseCoreEvIsDeterministic: true,
      });
      expect(decision.action).toBe('fold');
      expect(branchCode).toBe('p.price_fold');
      vi.restoreAllMocks();
    }

    // Cold-caller node (Hero only cold-called 13 earlier, did not raise -> heroRaisedEarlier38 is false):
    // pot = 175, toCall = 140 => pot odds = 140 / 315 = 0.4444 (or at HorsePreflopPricedFold 0.40 pot odds,
    // 0.44 equity < 0.40 + 0.06 + 0.03 = 0.49 -> folds via p.price_fold).
    {
      const { gs, hero } = buildOrdinal12State('Kc 2c 2s 3h Qh', { heroColdCalledOnly: true });
      // Adjust pot to 210, hero.bet to 13 -> toCall = 140, pot + effCall = 350 => exact 0.40 pot odds;
      // hero.stack = 387.5 => effCall 140 < 387.5 * 0.4 = 155 (maniacPrice38 only, !variantPrice38)
      gs.pot = 210;
      gs.contestablePot = 210;
      vi.spyOn(Eval, 'simulateEquity').mockReturnValue(0.44);
      const { decision, branchCode } = runDecide(hero, gs, 7, {
        v10Rake: false,
        horseCoreEvIsDeterministic: true,
      });
      expect(decision.action).toBe('fold');
      expect(branchCode).toBe('p.price_fold');
      vi.restoreAllMocks();
    }
  });
});
