/**
 * LAW: 2-CARD NLH CASH PREFLOP 4-BET/5-BET DEPTH & NIT PRICING, LIMP-RERAISE TRAP DEFENSE,
 * AND DEEP OOP 3-BET CALL CONTRACTION (2026-12-30, PLO-OWNER lead-29 W6B).
 *
 * Exercises every W6B repair both directly and end-to-end through `HorseLogic.decide`, verifying:
 *  1. Item 34(a) (`raises === 3` 4-Bet Flatting):
 *     - Cold-calling a 4-bet (Hero invested `<= 3.5 * bb` / did not make the 3-bet) folds everything
 *       below `QQ+ / AKs` (`JJ`, `TT`, `AQs`, `AKo`, `AQo`) unless the 4-bettor is a verified
 *       hyper-maniac (`tier !== 'prior' && preflopRaise >= 0.45 && threeBet >= 0.18`).
 *     - OOP 3-bettor facing an IP 4-bet (`!actsAfterPostflop`, `callCost / effStack >= 0.12`) folds
 *       dominated offsuit `AQo` (always) and folds `TT / 99 / AJs / KQs` OOP, plus folds `AKo / AQs / JJ`
 *       OOP against verified tight 4-bettors (`tier !== 'prior' && (threeBet <= 0.05 || preflopRaise <= 0.12)`).
 *  2. Item 34(b) (`raises >= 4` Deep `135bb+` / `165bb+` 5-Bet / All-In Call-Off):
 *     - At `effBB >= 135` facing a `>= 90 * bb` or `>= 50%` stack 5-bet against any non-maniac
 *       (`!(tier !== 'prior' && threeBet >= 0.16 && preflopRaise >= 0.35)`), folds `TT`, `JJ`, `AQo`,
 *       `AQs`, and `AKo`.
 *     - At `effBB >= 165` against a verified tight opponent (`threeBet <= 0.055 || preflopRaise <= 0.13`),
 *       also folds `QQ` and `AKs` (continuing only with `KK+`), and `HorseHoldemPremiumAggression.ts`
 *       never re-promotes a folded `JJ/QQ/AK` back into a deep 5-bet call-off.
 *  3. Limp-Reraise Trap Defense (`raises === 2` Limper Back-3-Bet or Verified Low-PFR Limp-Trapper):
 *     - Folds dominated offsuit broadways (`AQo`, `AJo`, `KQo`, `ATo`, `KJo`, `QJo`) unconditionally
 *       (including `< 2.5x` limp-back-3-bets) and folds non-`QQ+/AKs` hands whenever
 *       `callCost / effStack >= 0.10`, while preserving `< 0.10` IP `22-JJ` set-mines and preventing
 *       `HorseHoldemPremiumAggression.ts` from overriding `AKo`/`QQ` into a 4-bet raise at `effBB >= 100`.
 *  4. Deep (`effBB >= 110`) & Tight-3-Bettor OOP 3-Bet Call Contraction (`raises === 2`, `!actsAfterPostflop`):
 *     - Folds dominated offsuit broadways (`AQo`, `AJo`, `KQo`, `ATo`, `KJo`) and weak suited hands
 *       (`< 87s` connectors/gappers, `A2s-A9s`, `K2s-KTs`, `Q2s-QTs` at `callCost / effStack >= 0.065`)
 *       OOP against verified `<= 5.5%` tight 3-bettors.
 *     - At `effBB >= 110` OOP vs non-maniac (`!(tier !== 'prior' && threeBet >= 0.14)`) IP 3-bettors,
 *       folds offsuit broadways below `AQo` (`AJo`, `KQo`, `ATo`, `KJo`, `QJo`) at `potOdds >= 0.22`
 *       and low connectors/gappers (`highRank <= 6`, e.g. `4s 5s` in Hand 63729557) at `callCost / effStack >= 0.07`.
 *  5. Cross-cutting invariants: `potOdds <= 0.15` token-call preservation, identity blindness,
 *     zero RNG draws, route/receipt validity, and `opts = {}` byte-identity.
 */
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import type {
  ActionRecord,
  Card,
  CardRank,
  CardSuit,
  HorseDecision,
  SeatPlayer,
} from '../types.js';
import { enableBrainTelemetry } from './BrainTelemetry.js';
import { seedFastRandom, variantInfo } from './HorseEval.js';
import {
  applyHoldemPreflopCashDiscipline,
  isDominatedOffsuitBroadwayOrWeaker,
  isLowConnectorOrGapperOop,
  isOffsuitBelowAqo,
  isOopFourBetAlwaysFoldHand,
  isQqPlusOrAks,
  isTopPremiumKkPlus,
  isWeakSuitedVsTightThreeBetOop,
  parseNlhHole,
} from './HorseHoldemPreflopCashDiscipline.js';
import {
  holdemPremiumAggressionVerdict,
  type HoldemPremiumInput,
} from './HorseHoldemPremiumAggression.js';
import {
  HorseLogic,
  holdemPremiumAggression,
  type HorseDecideOpts,
  type HorseGameStateV2,
} from './HorseLogic.js';
import { HorseMind } from './HorseMind.js';
import { horsePhase6AttributionMismatch } from './HorsePhase6Attribution.js';
import {
  horseDecisionReceiptIsValid,
  horseDecisionReceiptRefusal,
} from './horseDecision/responseValidation.js';
import { seedHorseTimingRandom } from './horsePublicActionTime.js';
import { seedHorseBetSizeRandom } from './horsePublicBetSize.js';
import { buildHudPacket, clearDecisionHud, installDecisionHud } from './opponentHud/OpponentHud.js';
import {
  emptyHudProfile,
  type HudFamily,
  type OpponentHudProfile,
} from './opponentHud/OpponentHudProfile.js';

const SUITS: Record<string, CardSuit> = { c: 'clubs', d: 'diamonds', h: 'hearts', s: 'spades' };
const cards = (spec: string): Card[] =>
  spec
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .map((tok) => ({ rank: tok[0] as CardRank, suit: SUITS[tok[1]!]! }));

const AT_MS = 1_800_700_000_000;
const SEAT_IDS = [
  '86000000-0000-4000-8000-000000000000',
  '86000000-0000-4000-8000-000000000001',
  '86000000-0000-4000-8000-000000000002',
  '86000000-0000-4000-8000-000000000003',
  '86000000-0000-4000-8000-000000000004',
  '86000000-0000-4000-8000-000000000005',
  '86000000-0000-4000-8000-000000000006',
] as const;

const LIVE_W6B_OPTS: HorseDecideOpts = {
  omahaOpponentLifetimeHud: true,
  cashDefenceTrimColdCalls: true,
  holdemFlopTurnClosingRaiseCallIsPriced: true,
  vpipFloorLimpOnly: true,
  vpipFloorLimpOnlyTenHandWindow: true,
  lightningVpipFloorLimpOnly: true,
  vpipFloorLimpFoldsToARaise: true,
  telemetry: true,
  observeMind: false,
  mind: true,
  decisionTimeMs: AT_MS,
};

const viNlh = variantInfo('nlh');
const idLegalize = (d: HorseDecision): HorseDecision => d;

beforeAll(() => {
  enableBrainTelemetry();
});

afterEach(() => {
  clearDecisionHud();
  HorseMind.setDecisionScope(null);
  HorseMind.reset();
});

function makeSeat(
  seatNo: number,
  stack: number,
  bet: number,
  over: Partial<SeatPlayer> & { hole?: string } = {}
): SeatPlayer {
  return {
    seat: seatNo,
    user_id: over.user_id ?? SEAT_IDS[seatNo] ?? `86000000-0000-4000-8000-00000000009${seatNo}`,
    username: over.username ?? `seat_${seatNo}`,
    stack,
    bet,
    totalInvested: over.totalInvested ?? bet,
    cards: over.hole ? cards(over.hole) : (over.cards ?? []),
    is_folded: over.is_folded ?? false,
    is_all_in: over.is_all_in ?? false,
    is_sitting_out: over.is_sitting_out ?? false,
    is_horse: true,
  } as SeatPlayer;
}

function installHoldemHud(
  userId: string,
  street: 'preflop' | 'flop' | 'turn' | 'river',
  counts: Record<string, [number, number]>,
  hands = 400
): void {
  const family: HudFamily = 'nlh';
  const profile: OpponentHudProfile = emptyHudProfile(userId, family);
  profile.hands = hands;
  profile.recAt = AT_MS;
  for (const [k, v] of Object.entries(counts)) {
    profile.life[k] = v;
    profile.rec[k] = v;
  }
  installDecisionHud(buildHudPacket(family, [profile], {}, AT_MS, street));
}

function decideAndVerifyReceipts(
  hero: SeatPlayer,
  gs: HorseGameStateV2,
  opts: HorseDecideOpts = LIVE_W6B_OPTS,
  seed = 19
): HorseDecision {
  const snapPlayer = structuredClone(hero);
  const snapGs = structuredClone(gs);
  seedFastRandom(seed);
  seedHorseBetSizeRandom(seed ^ 0x5bd1e995);
  seedHorseTimingRandom(seed ^ 0x9e3779b9);
  const d = HorseLogic.decide(hero, gs, 'balanced', {}, opts);
  if (gs.stage === 'preflop') {
    expect(
      horsePhase6AttributionMismatch(d, { player: snapPlayer, gameState: snapGs, opts } as never)
    ).toBeNull();
  }
  expect(
    horseDecisionReceiptRefusal(d, 'nlh', { player: snapPlayer, gameState: snapGs })
  ).toBeNull();
  expect(horseDecisionReceiptIsValid(d, 'nlh', { player: snapPlayer, gameState: snapGs })).toBe(
    true
  );
  return d;
}

/**
 * 6-max NLH cash table builder (`dealerSeat = 4` BTN, `5` SB, `6` BB, `1` UTG, `2` HJ, `3` CO).
 */
function buildSixMaxCashPreflop(cfg: {
  heroSeat: number;
  heroCards: string;
  bb?: number;
  depthBB?: number;
  seatDepthBB?: Record<number, number>;
  seatUserIds?: Record<number, string>;
  seatUsernames?: Record<number, string>;
  actions: Array<[seat: number, action: 'fold' | 'call' | 'raise' | 'all_in', to?: number]>;
}): { hero: SeatPlayer; gs: HorseGameStateV2 } {
  const bb = cfg.bb ?? 2;
  const sb = bb / 2;
  const defaultDepth = cfg.depthBB ?? 100;
  const players = [1, 2, 3, 4, 5, 6].map((s) =>
    makeSeat(s, (cfg.seatDepthBB?.[s] ?? defaultDepth) * bb, 0, {
      ...(s === cfg.heroSeat ? { hole: cfg.heroCards } : {}),
      ...(cfg.seatUserIds?.[s] ? { user_id: cfg.seatUserIds[s] } : {}),
      ...(cfg.seatUsernames?.[s] ? { username: cfg.seatUsernames[s] } : {}),
    })
  );
  const at = (s: number) => players[s - 1]!;
  const put = (s: number, totalBet: number) => {
    const p = at(s);
    const maxTotal = p.stack + p.bet;
    const clampedTotal = Math.min(maxTotal, totalBet);
    const add = Math.max(0, clampedTotal - p.bet);
    p.stack = Math.round((p.stack - add) * 100) / 100;
    p.bet = Math.round((p.bet + add) * 100) / 100;
    p.totalInvested = p.bet;
    if (p.stack <= 0.005) {
      p.stack = 0;
      p.is_all_in = true;
    }
  };
  put(5, sb);
  put(6, bb);

  let currentBet = bb;
  let lastRaiseSize = bb;
  const actionHistory: ActionRecord[] = [];
  let t = AT_MS - 500;
  for (const [seat, act, to] of cfg.actions) {
    t += 10;
    const p = at(seat);
    if (act === 'fold') {
      p.is_folded = true;
      actionHistory.push({
        seat,
        userId: p.user_id,
        stage: 'preflop',
        action: 'fold',
        amount: 0,
        timestamp: t,
      });
    } else if (act === 'call') {
      put(seat, currentBet);
      actionHistory.push({
        seat,
        userId: p.user_id,
        stage: 'preflop',
        action: p.is_all_in ? 'all_in' : 'call',
        amount: p.bet,
        isFullRaise: false,
        timestamp: t,
      });
    } else if (act === 'raise') {
      const raiseTo = to ?? currentBet * 3;
      const diff = raiseTo - currentBet;
      if (diff >= lastRaiseSize - 0.005) lastRaiseSize = diff;
      put(seat, raiseTo);
      currentBet = p.bet;
      actionHistory.push({
        seat,
        userId: p.user_id,
        stage: 'preflop',
        action: p.is_all_in ? 'all_in' : 'raise',
        amount: p.bet,
        isFullRaise: true,
        timestamp: t,
      });
    } else {
      const fullTotal = p.stack + p.bet;
      const diff = fullTotal - currentBet;
      const isFull = diff >= lastRaiseSize - 0.005;
      if (isFull) lastRaiseSize = diff;
      put(seat, fullTotal);
      if (p.bet > currentBet) currentBet = p.bet;
      actionHistory.push({
        seat,
        userId: p.user_id,
        stage: 'preflop',
        action: 'all_in',
        amount: p.bet,
        isFullRaise: isFull,
        timestamp: t,
      });
    }
  }

  const hero = at(cfg.heroSeat);
  const pot = Math.round(players.reduce((sum, p) => sum + p.bet, 0) * 100) / 100;
  const toCall = Math.max(0, Math.round((currentBet - hero.bet) * 100) / 100);
  const heroTotal = Math.round((hero.stack + hero.bet) * 100) / 100;
  const minRaiseTo = Math.round((currentBet + Math.max(bb, lastRaiseSize)) * 100) / 100;
  const legalActions: HorseGameStateV2['legalActions'] = [];
  if (toCall > 0.005) {
    legalActions.push('fold');
    if (hero.stack > toCall + 0.005) legalActions.push('call');
  } else {
    legalActions.push('check');
  }
  if (heroTotal > minRaiseTo + 0.005) legalActions.push('raise');
  if (hero.stack > 0.005) legalActions.push('all_in');

  const gs = {
    stateSchemaVersion: 1,
    asset: 'chips',
    chipUnit: 0.01,
    players,
    dealtSeatIds: [1, 2, 3, 4, 5, 6],
    dealerSeat: 4,
    blindSeats: { smallBlind: 5, bigBlind: 6 },
    communityCards: [],
    gameVariant: 'nlh',
    bettingStructure: 'no_limit',
    gameMode: 'cash',
    format: 'cash',
    stage: 'preflop',
    smallBlind: sb,
    bigBlind: bb,
    currentBet,
    toCall,
    pot,
    minRaise: lastRaiseSize,
    lastRaise: lastRaiseSize,
    minRaiseTo: legalActions.includes('raise') ? minRaiseTo : null,
    maxRaiseTo: heroTotal,
    legalActions,
    actionHistory,
  } as unknown as HorseGameStateV2;

  return { hero, gs };
}

describe('LAW 1: Item 34(a) Cold-4-Bet & OOP 3-Bettor Facing IP 4-Bet Flatting Discipline', () => {
  it('folds everything below QQ+ / AKs when cold-calling a 4-bet (BB cold seat & 3bb opener facing 3-bet + 4-bet) unless 4-bettor is a verified hyper-maniac', () => {
    expect(isQqPlusOrAks(parseNlhHole(cards('Qc Qd'))!)).toBe(true);
    expect(isQqPlusOrAks(parseNlhHole(cards('As Ks'))!)).toBe(true);
    expect(isQqPlusOrAks(parseNlhHole(cards('Jc Jd'))!)).toBe(false);
    expect(isQqPlusOrAks(parseNlhHole(cards('Ac Kd'))!)).toBe(false);
    expect(isQqPlusOrAks(parseNlhHole(cards('As Qs'))!)).toBe(false);

    // 1. Cold seat in BB (invested 1bb <= 3.5bb): UTG opens 6, HJ 3-bets 18, CO cold-4-bets 44 (150bb deep -> toCall 42 <= 0.30 * 298)
    for (const foldHand of ['Jc Jd', 'Tc Td', 'As Qs', 'Ac Kd', 'Ah Qd']) {
      const bbColdSpot = buildSixMaxCashPreflop({
        heroSeat: 6,
        heroCards: foldHand,
        depthBB: 150,
        actions: [
          [1, 'raise', 6],
          [2, 'raise', 18],
          [3, 'raise', 44],
          [4, 'fold'],
          [5, 'fold'],
        ],
      });
      // Direct rule verification: standing call becomes fold, whereas opts = {} leaves standing call untouched
      expect(
        applyHoldemPreflopCashDiscipline(
          { action: 'call', amount: 42, thinkTime: 100 },
          bbColdSpot.hero,
          bbColdSpot.gs,
          viNlh,
          {},
          false,
          idLegalize
        ).action
      ).toBe('call');
      expect(
        applyHoldemPreflopCashDiscipline(
          { action: 'call', amount: 42, thinkTime: 100 },
          bbColdSpot.hero,
          bbColdSpot.gs,
          viNlh,
          LIVE_W6B_OPTS,
          false,
          idLegalize
        ).action
      ).toBe('fold');

      // End-to-end through HorseLogic.decide with full route & receipt verification:
      const e2e = decideAndVerifyReceipts(bbColdSpot.hero, bbColdSpot.gs);
      expect(e2e.action, `BB cold facing 4-bet must fold ${foldHand}`).toBe('fold');
    }

    // 2. Opener invested 3bb (<= 3.5bb, did NOT make the 3-bet) facing HJ 3-bet + BTN cold-4-bet also folds JJ / AKo / AQs:
    for (const foldHand of ['Jc Jd', 'Ac Kd', 'As Qs']) {
      const openerCold4Bet = buildSixMaxCashPreflop({
        heroSeat: 1,
        heroCards: foldHand,
        depthBB: 150,
        actions: [
          [1, 'raise', 6],
          [2, 'raise', 18],
          [3, 'fold'],
          [4, 'raise', 44],
          [5, 'fold'],
          [6, 'fold'],
        ],
      });
      const e2e = decideAndVerifyReceipts(openerCold4Bet.hero, openerCold4Bet.gs);
      expect(e2e.action, `3bb opener facing 3-bet + cold 4-bet must fold ${foldHand}`).toBe('fold');
    }

    // 3. IP (BTN, heroSeat = 4) cold-facing 4-bet continues with QQ, KK, AA, and AKs,
    // while OOP (BB, heroSeat = 6) sandwiched with uncapped original 3-bettor behind continues only with KK+:
    for (const keepHand of ['Qc Qd', 'Kc Kd', 'As Ah', 'As Ks']) {
      const ipKeepSpot = buildSixMaxCashPreflop({
        heroSeat: 4,
        heroCards: keepHand,
        depthBB: 150,
        actions: [
          [1, 'raise', 6],
          [2, 'raise', 18],
          [3, 'raise', 44],
        ],
      });
      expect(
        applyHoldemPreflopCashDiscipline(
          { action: 'call', amount: 44, thinkTime: 100 },
          ipKeepSpot.hero,
          ipKeepSpot.gs,
          viNlh,
          LIVE_W6B_OPTS,
          false,
          idLegalize
        ).action
      ).toBe('call');
      const e2eIp = decideAndVerifyReceipts(ipKeepSpot.hero, ipKeepSpot.gs);
      expect(['call', 'raise', 'all_in']).toContain(e2eIp.action);
    }
    for (const kkPlus of ['Kc Kd', 'As Ah']) {
      const oopKeepSpot = buildSixMaxCashPreflop({
        heroSeat: 6,
        heroCards: kkPlus,
        depthBB: 150,
        actions: [
          [1, 'raise', 6],
          [2, 'raise', 18],
          [3, 'raise', 44],
          [4, 'fold'],
          [5, 'fold'],
        ],
      });
      expect(
        applyHoldemPreflopCashDiscipline(
          { action: 'call', amount: 42, thinkTime: 100 },
          oopKeepSpot.hero,
          oopKeepSpot.gs,
          viNlh,
          LIVE_W6B_OPTS,
          false,
          idLegalize
        ).action
      ).toBe('call');
      const e2eOop = decideAndVerifyReceipts(oopKeepSpot.hero, oopKeepSpot.gs);
      expect(['call', 'raise', 'all_in']).toContain(e2eOop.action);
    }

    // 4. Archetype directionality: verified hyper-maniac 4-bettor (PFR >= 45% AND 3-bet >= 18%) exempts JJ / AKo / AQs!
    installHoldemHud(SEAT_IDS[3], 'preflop', {
      'pf.vpip': [400, 280],
      'pf.pfr': [400, 210], // 52.5% PFR >= 45%
      'pf.3bet': [250, 60], // 24.0% 3-bet >= 18%
    });
    const maniacColdSpot = buildSixMaxCashPreflop({
      heroSeat: 6,
      heroCards: 'Jc Jd',
      depthBB: 150,
      actions: [
        [1, 'raise', 6],
        [2, 'raise', 18],
        [3, 'raise', 44],
        [4, 'fold'],
        [5, 'fold'],
      ],
    });
    expect(
      applyHoldemPreflopCashDiscipline(
        { action: 'call', amount: 42, thinkTime: 100 },
        maniacColdSpot.hero,
        maniacColdSpot.gs,
        viNlh,
        LIVE_W6B_OPTS,
        false,
        idLegalize
      ).action
    ).toBe('call');
  });

  it('folds AQo/TT/99/AJs/KQs when OOP 3-bettor faces an IP 4-bet (callCost/effStack >= 0.12), and also folds AKo/AQs/JJ vs verified tight IP 4-bettors while sparing IP 3-bettors', () => {
    expect(isOopFourBetAlwaysFoldHand(parseNlhHole(cards('Ah Qd'))!)).toBe(true);
    expect(isOopFourBetAlwaysFoldHand(parseNlhHole(cards('Tc Td'))!)).toBe(true);
    expect(isOopFourBetAlwaysFoldHand(parseNlhHole(cards('9c 9d'))!)).toBe(true);
    expect(isOopFourBetAlwaysFoldHand(parseNlhHole(cards('As Js'))!)).toBe(true);
    expect(isOopFourBetAlwaysFoldHand(parseNlhHole(cards('Ks Qs'))!)).toBe(true);
    expect(isOopFourBetAlwaysFoldHand(parseNlhHole(cards('Jc Jd'))!)).toBe(false);
    expect(isOopFourBetAlwaysFoldHand(parseNlhHole(cards('As Qs'))!)).toBe(false);
    expect(isOopFourBetAlwaysFoldHand(parseNlhHole(cards('Ac Kd'))!)).toBe(false);

    // BTN (seat 4) opens 6, Hero SB (seat 5, OOP) 3-bets to 20, BTN IP 4-bets to 46 at 100bb ($200):
    // toCall = 26, effStack = 200 -> callCost / effStack = 26 / 200 = 0.13 >= 0.12!
    for (const oopFoldHand of ['Ah Qd', 'Tc Td', '9c 9d', 'As Js', 'Ks Qs']) {
      const oopSpot = buildSixMaxCashPreflop({
        heroSeat: 5,
        heroCards: oopFoldHand,
        depthBB: 100,
        actions: [
          [1, 'fold'],
          [2, 'fold'],
          [3, 'fold'],
          [4, 'raise', 6],
          [5, 'raise', 20],
          [6, 'fold'],
          [4, 'raise', 46],
        ],
      });
      expect(
        applyHoldemPreflopCashDiscipline(
          { action: 'call', amount: 26, thinkTime: 100 },
          oopSpot.hero,
          oopSpot.gs,
          viNlh,
          LIVE_W6B_OPTS,
          false,
          idLegalize
        ).action
      ).toBe('fold');
      const e2e = decideAndVerifyReceipts(oopSpot.hero, oopSpot.gs);
      expect(e2e.action, `OOP 3-bettor vs IP 4-bet must fold ${oopFoldHand}`).toBe('fold');
    }

    // Against an unknown/average IP 4-bettor, JJ / AQs / AKo OOP are KEPT as calls:
    for (const oopKeepVsAvg of ['Jc Jd', 'As Qs', 'Ac Kd']) {
      const oopKeepSpot = buildSixMaxCashPreflop({
        heroSeat: 5,
        heroCards: oopKeepVsAvg,
        depthBB: 100,
        actions: [
          [1, 'fold'],
          [2, 'fold'],
          [3, 'fold'],
          [4, 'raise', 6],
          [5, 'raise', 20],
          [6, 'fold'],
          [4, 'raise', 46],
        ],
      });
      expect(
        applyHoldemPreflopCashDiscipline(
          { action: 'call', amount: 26, thinkTime: 100 },
          oopKeepSpot.hero,
          oopKeepSpot.gs,
          viNlh,
          LIVE_W6B_OPTS,
          false,
          idLegalize
        ).action
      ).toBe('call');
    }

    // Against a verified tight IP 4-bettor (threeBet <= 5% OR preflopRaise <= 12%), JJ / AQs / AKo OOP ALSO fold!
    installHoldemHud(SEAT_IDS[4], 'preflop', {
      'pf.vpip': [500, 80],
      'pf.pfr': [500, 50], // 10.0% PFR <= 12%
      'pf.3bet': [300, 11], // 3.67% 3-bet <= 5%
    });
    for (const oopFoldVsNit of ['Jc Jd', 'As Qs', 'Ac Kd']) {
      const oopNitSpot = buildSixMaxCashPreflop({
        heroSeat: 5,
        heroCards: oopFoldVsNit,
        depthBB: 100,
        actions: [
          [1, 'fold'],
          [2, 'fold'],
          [3, 'fold'],
          [4, 'raise', 6],
          [5, 'raise', 20],
          [6, 'fold'],
          [4, 'raise', 46],
        ],
      });
      expect(
        applyHoldemPreflopCashDiscipline(
          { action: 'call', amount: 26, thinkTime: 100 },
          oopNitSpot.hero,
          oopNitSpot.gs,
          viNlh,
          LIVE_W6B_OPTS,
          false,
          idLegalize
        ).action
      ).toBe('fold');
      const e2e = decideAndVerifyReceipts(oopNitSpot.hero, oopNitSpot.gs);
      expect(e2e.action, `OOP 3-bettor vs tight IP 4-bettor must fold ${oopFoldVsNit}`).toBe(
        'fold'
      );
    }

    // QQ and AKs still continue OOP even against the tight IP 4-bettor:
    for (const oopTop of ['Qc Qd', 'As Ks']) {
      const oopTopSpot = buildSixMaxCashPreflop({
        heroSeat: 5,
        heroCards: oopTop,
        depthBB: 100,
        actions: [
          [1, 'fold'],
          [2, 'fold'],
          [3, 'fold'],
          [4, 'raise', 6],
          [5, 'raise', 20],
          [6, 'fold'],
          [4, 'raise', 46],
        ],
      });
      expect(
        applyHoldemPreflopCashDiscipline(
          { action: 'call', amount: 26, thinkTime: 100 },
          oopTopSpot.hero,
          oopTopSpot.gs,
          viNlh,
          LIVE_W6B_OPTS,
          false,
          idLegalize
        ).action
      ).toBe('call');
    }

    // IP 3-bettor (Hero BTN seat 4) facing OOP 4-bet (UTG seat 1) keeps TT / JJ / AQs / AKo calls untouched:
    clearDecisionHud();
    const ipSpot = buildSixMaxCashPreflop({
      heroSeat: 4,
      heroCards: 'Tc Td',
      depthBB: 100,
      actions: [
        [1, 'raise', 6],
        [2, 'fold'],
        [3, 'fold'],
        [4, 'raise', 18],
        [5, 'fold'],
        [6, 'fold'],
        [1, 'raise', 42],
      ],
    });
    expect(
      applyHoldemPreflopCashDiscipline(
        { action: 'call', amount: 24, thinkTime: 100 },
        ipSpot.hero,
        ipSpot.gs,
        viNlh,
        LIVE_W6B_OPTS,
        false,
        idLegalize
      ).action
    ).toBe('call');
  });
});

describe('LAW 2: Item 34(b) Deep (effBB >= 135 / 165) 5-Bet / All-In Call-Off Discipline & Premium Aggression Nit Guard', () => {
  it('at effBB >= 135 folds TT/JJ/AQo/AQs/AKo to a >= 90bb 5-bet shove vs non-maniacs, and at effBB >= 165 vs verified nits also folds QQ and AKs (continuing only with KK+)', () => {
    expect(isTopPremiumKkPlus(parseNlhHole(cards('Kc Kd'))!)).toBe(true);
    expect(isTopPremiumKkPlus(parseNlhHole(cards('As Ah'))!)).toBe(true);
    expect(isTopPremiumKkPlus(parseNlhHole(cards('Qc Qd'))!)).toBe(false);
    expect(isTopPremiumKkPlus(parseNlhHole(cards('As Ks'))!)).toBe(false);

    // 1. 145bb effective ($290 at 1/2): Hero UTG (seat 1) opens 6, BTN (seat 4) 3-bets 20, Hero 4-bets 46, BTN 5-bet shoves 290 (145bb >= 90bb):
    for (const fold145 of ['Tc Td', 'Jc Jd', 'Ah Qd', 'As Qs', 'Ac Kd']) {
      const deep145 = buildSixMaxCashPreflop({
        heroSeat: 1,
        heroCards: fold145,
        depthBB: 145,
        actions: [
          [1, 'raise', 6],
          [2, 'fold'],
          [3, 'fold'],
          [4, 'raise', 20],
          [5, 'fold'],
          [6, 'fold'],
          [1, 'raise', 46],
          [4, 'all_in'],
        ],
      });
      // Calling all-in (since heroStack === toCall === 244) is folded, AND holdemPremiumAggression never re-promotes fold!
      expect(
        applyHoldemPreflopCashDiscipline(
          { action: 'all_in', thinkTime: 100 },
          deep145.hero,
          deep145.gs,
          viNlh,
          LIVE_W6B_OPTS,
          false,
          idLegalize
        ).action
      ).toBe('fold');
      expect(
        holdemPremiumAggression(
          { action: 'fold', thinkTime: 100 },
          deep145.hero,
          deep145.gs,
          LIVE_W6B_OPTS
        ).action
      ).toBe('fold');
      const e2e = decideAndVerifyReceipts(deep145.hero, deep145.gs);
      expect(e2e.action, `145bb 5-bet jam must fold ${fold145}`).toBe('fold');
    }

    // At 145bb against an unknown/normal opponent, QQ and AKs still continue:
    for (const keep145 of ['Qc Qd', 'As Ks']) {
      const deep145Keep = buildSixMaxCashPreflop({
        heroSeat: 1,
        heroCards: keep145,
        seatDepthBB: { 1: 150, 4: 145 },
        actions: [
          [1, 'raise', 6],
          [2, 'fold'],
          [3, 'fold'],
          [4, 'raise', 20],
          [5, 'fold'],
          [6, 'fold'],
          [1, 'raise', 46],
          [4, 'all_in'],
        ],
      });
      expect(
        applyHoldemPreflopCashDiscipline(
          { action: 'call', amount: 244, thinkTime: 100 },
          deep145Keep.hero,
          deep145Keep.gs,
          viNlh,
          LIVE_W6B_OPTS,
          false,
          idLegalize
        ).action
      ).toBe('call');
    }

    // 2. 180bb effective ($360 at 1/2) against a verified tight 3-bettor/opener (threeBet = 4.8% <= 5.5%, PFR = 11.5% <= 13%):
    // Both QQ and AKs fold, and HorseHoldemPremiumAggression four_bettor_continues NEVER re-promotes folded QQ or AKs!
    installHoldemHud(SEAT_IDS[4], 'preflop', {
      'pf.vpip': [600, 102],
      'pf.pfr': [600, 69], // 11.5% PFR <= 13%
      'pf.3bet': [400, 19], // 4.75% 3-bet <= 5.5%
    });
    for (const fold180Nit of ['Qc Qd', 'As Ks', 'Ac Kd', 'Jc Jd']) {
      const deep180Nit = buildSixMaxCashPreflop({
        heroSeat: 1,
        heroCards: fold180Nit,
        seatDepthBB: { 1: 185, 4: 180 },
        actions: [
          [1, 'raise', 6],
          [2, 'fold'],
          [3, 'fold'],
          [4, 'raise', 20],
          [5, 'fold'],
          [6, 'fold'],
          [1, 'raise', 46],
          [4, 'all_in'],
        ],
      });
      expect(
        applyHoldemPreflopCashDiscipline(
          { action: 'call', amount: 314, thinkTime: 100 },
          deep180Nit.hero,
          deep180Nit.gs,
          viNlh,
          LIVE_W6B_OPTS,
          false,
          idLegalize
        ).action
      ).toBe('fold');
      // Verify legacy flag-off four_bettor_continues WOULD have re-promoted AKs at 180bb (fiveBetJamEquity 0.45 >= 0.388 required),
      // whereas W6B active keeps fold!
      if (fold180Nit === 'As Ks') {
        expect(
          holdemPremiumAggression(
            { action: 'fold', thinkTime: 100 },
            deep180Nit.hero,
            deep180Nit.gs,
            {}
          ).action
        ).toBe('call');
      }
      expect(
        holdemPremiumAggression(
          { action: 'fold', thinkTime: 100 },
          deep180Nit.hero,
          deep180Nit.gs,
          LIVE_W6B_OPTS
        ).action
      ).toBe('fold');
      const e2e = decideAndVerifyReceipts(deep180Nit.hero, deep180Nit.gs);
      expect(e2e.action, `180bb nit 5-bet jam must fold ${fold180Nit}`).toBe('fold');
    }

    // Only KK+ (KK and AA) continue against a 180bb verified nit 5-bet jam:
    for (const topHand of ['Kc Kd', 'As Ah']) {
      const deep180Top = buildSixMaxCashPreflop({
        heroSeat: 1,
        heroCards: topHand,
        seatDepthBB: { 1: 185, 4: 180 },
        actions: [
          [1, 'raise', 6],
          [2, 'fold'],
          [3, 'fold'],
          [4, 'raise', 20],
          [5, 'fold'],
          [6, 'fold'],
          [1, 'raise', 46],
          [4, 'all_in'],
        ],
      });
      const e2e = decideAndVerifyReceipts(deep180Top.hero, deep180Top.gs);
      expect(['call', 'all_in']).toContain(e2e.action);
    }

    // 3. Verified 5-bet maniac (threeBet >= 16% && preflopRaise >= 35%) exempts AKo / JJ / QQ / AKs even at 180bb:
    clearDecisionHud();
    installHoldemHud(SEAT_IDS[4], 'preflop', {
      'pf.vpip': [500, 310],
      'pf.pfr': [500, 210], // 42% PFR >= 35%
      'pf.3bet': [300, 63], // 21% 3-bet >= 16%
    });
    const deep180Maniac = buildSixMaxCashPreflop({
      heroSeat: 1,
      heroCards: 'Ac Kd',
      seatDepthBB: { 1: 185, 4: 180 },
      actions: [
        [1, 'raise', 6],
        [2, 'fold'],
        [3, 'fold'],
        [4, 'raise', 20],
        [5, 'fold'],
        [6, 'fold'],
        [1, 'raise', 46],
        [4, 'all_in'],
      ],
    });
    expect(
      applyHoldemPreflopCashDiscipline(
        { action: 'call', amount: 314, thinkTime: 100 },
        deep180Maniac.hero,
        deep180Maniac.gs,
        viNlh,
        LIVE_W6B_OPTS,
        false,
        idLegalize
      ).action
    ).toBe('call');
  });
});

describe('LAW 3: Limp-Reraise Trap Defense via Action History & Shared OpponentHud', () => {
  it('folds dominated offsuit broadways unconditionally (even < 2.5x limp-back-3-bet or < 10% stack) and folds < QQ/AKs at >= 10% stack, preserving < 10% IP pair set-mines and preventing AKo/QQ 100bb+ 4-bet overrides', () => {
    // 1. Direct limper back-3-bet: UTG (seat 1) limps 2, Hero BTN (seat 4) iso-raises to 10, UTG back-3-bets to 22 (< 2.5x = 2.2x!):
    // At 100bb ($200): toCall = 12, pot = 35 -> potOdds = 12/47 = 0.255 > 0.15; callCost/effStack = 12/200 = 0.06 (< 0.10)!
    // Dominated offsuit broadways (AQo, AJo, KQo, ATo, KJo, QJo) ALWAYS fold even when callCost/effStack < 0.10 and < 2.5x!
    for (const offsuitDom of ['Ah Qd', 'Ac Jd', 'Kc Qd', 'As Td', 'Kh Jc', 'Qh Jd']) {
      expect(isDominatedOffsuitBroadwayOrWeaker(parseNlhHole(cards(offsuitDom))!)).toBe(true);
      const smallLimpRr = buildSixMaxCashPreflop({
        heroSeat: 4,
        heroCards: offsuitDom,
        depthBB: 100,
        actions: [
          [1, 'call'],
          [2, 'fold'],
          [3, 'fold'],
          [4, 'raise', 10],
          [5, 'fold'],
          [6, 'fold'],
          [1, 'raise', 22],
        ],
      });
      // Legacy flag-off exempted < 2.5x limp-back-raises AND opener AQo in HorseHoldemPremiumAggression; W6B folds both!
      expect(
        applyHoldemPreflopCashDiscipline(
          { action: 'call', amount: 12, thinkTime: 100 },
          smallLimpRr.hero,
          smallLimpRr.gs,
          viNlh,
          LIVE_W6B_OPTS,
          false,
          idLegalize
        ).action
      ).toBe('fold');
      expect(
        holdemPremiumAggression(
          { action: 'call', amount: 12, thinkTime: 100 },
          smallLimpRr.hero,
          smallLimpRr.gs,
          LIVE_W6B_OPTS
        ).action
      ).toBe('fold');
      const e2e = decideAndVerifyReceipts(smallLimpRr.hero, smallLimpRr.gs);
      expect(e2e.action, `< 2.5x limp-reraise must fold ${offsuitDom}`).toBe('fold');
    }

    // At that same < 0.10 stack share (12 / 200 = 0.06 < 0.10), IP pocket pairs 22-JJ (e.g. 88, JJ) MAY still set-mine in position!
    for (const ipPair of ['8c 8d', 'Jc Jd']) {
      const setMineSpot = buildSixMaxCashPreflop({
        heroSeat: 4,
        heroCards: ipPair,
        depthBB: 100,
        actions: [
          [1, 'call'],
          [2, 'fold'],
          [3, 'fold'],
          [4, 'raise', 10],
          [5, 'fold'],
          [6, 'fold'],
          [1, 'raise', 22],
        ],
      });
      expect(
        applyHoldemPreflopCashDiscipline(
          { action: 'call', amount: 12, thinkTime: 100 },
          setMineSpot.hero,
          setMineSpot.gs,
          viNlh,
          LIVE_W6B_OPTS,
          false,
          idLegalize
        ).action
      ).toBe('call');
    }

    // 2. Sized limp-reraise costing >= 10% effective stack (UTG limps 2, Hero BTN iso-raises to 10, UTG limp-3-bets to 34 -> toCall = 24, 24/200 = 0.12 >= 0.10):
    // Folds 99-JJ, AQs, AJs, KQs, AND AKo (everything below QQ / AKs)!
    for (const nonTop of ['9c 9d', 'Tc Td', 'Jc Jd', 'As Qs', 'As Js', 'Ks Qs', 'Ac Kd']) {
      const bigLimpRr = buildSixMaxCashPreflop({
        heroSeat: 4,
        heroCards: nonTop,
        depthBB: 100,
        actions: [
          [1, 'call'],
          [2, 'fold'],
          [3, 'fold'],
          [4, 'raise', 10],
          [5, 'fold'],
          [6, 'fold'],
          [1, 'raise', 34],
        ],
      });
      expect(
        applyHoldemPreflopCashDiscipline(
          { action: 'call', amount: 24, thinkTime: 100 },
          bigLimpRr.hero,
          bigLimpRr.gs,
          viNlh,
          LIVE_W6B_OPTS,
          false,
          idLegalize
        ).action
      ).toBe('fold');
      const e2e = decideAndVerifyReceipts(bigLimpRr.hero, bigLimpRr.gs);
      expect(e2e.action, `>= 10% stack limp-reraise must fold ${nonTop}`).toBe('fold');
    }

    // 3. Verified low-PFR limp-trapper shared-HUD profile (limpers >= 1, 3-bettor has PFR <= 10% & VPIP >= 28%):
    // UTG limps 2, Hero CO (seat 3) iso-raises to 10, BTN (seat 4, VPIP 36% / PFR 6%) 3-bets to 32 (toCall = 22, 22/200 = 0.11 >= 0.10):
    installHoldemHud(SEAT_IDS[4], 'preflop', {
      'pf.vpip': [400, 144], // 36% VPIP >= 28%
      'pf.pfr': [400, 24], // 6% PFR <= 10%
    });
    const hudLimpTrapperSpot = buildSixMaxCashPreflop({
      heroSeat: 3,
      heroCards: 'Jc Jd',
      depthBB: 100,
      actions: [
        [1, 'call'],
        [2, 'fold'],
        [3, 'raise', 10],
        [4, 'raise', 32],
        [5, 'fold'],
        [6, 'fold'],
        [1, 'fold'],
      ],
    });
    expect(
      applyHoldemPreflopCashDiscipline(
        { action: 'call', amount: 22, thinkTime: 100 },
        hudLimpTrapperSpot.hero,
        hudLimpTrapperSpot.gs,
        viNlh,
        LIVE_W6B_OPTS,
        false,
        idLegalize
      ).action
    ).toBe('fold');
    expect(decideAndVerifyReceipts(hudLimpTrapperSpot.hero, hudLimpTrapperSpot.gs).action).toBe(
      'fold'
    );
    clearDecisionHud();

    // 4. HorseHoldemPremiumAggression alignment at effBB >= 100: QQ flats (never 4-bets) into a limp-reraise trap at 105bb
    // (even with holdemPremiumFourBetIsOneSize: true!), while KK and AA still 4-bet for value!
    const qqLimpRr105 = buildSixMaxCashPreflop({
      heroSeat: 4,
      heroCards: 'Qc Qd',
      depthBB: 105,
      actions: [
        [1, 'call'],
        [2, 'fold'],
        [3, 'fold'],
        [4, 'raise', 10],
        [5, 'fold'],
        [6, 'fold'],
        [1, 'raise', 30],
      ],
    });
    expect(
      holdemPremiumAggression(
        { action: 'call', amount: 20, thinkTime: 50 },
        qqLimpRr105.hero,
        qqLimpRr105.gs,
        { ...LIVE_W6B_OPTS, holdemPremiumFourBetIsOneSize: true }
      ).action
    ).toBe('call');
    expect(
      holdemPremiumAggression(
        { action: 'raise', amount: 69, thinkTime: 50 },
        qqLimpRr105.hero,
        qqLimpRr105.gs,
        { ...LIVE_W6B_OPTS, holdemPremiumFourBetIsOneSize: true }
      ).action
    ).toBe('call');
    expect(
      decideAndVerifyReceipts(qqLimpRr105.hero, qqLimpRr105.gs, {
        ...LIVE_W6B_OPTS,
        holdemPremiumFourBetIsOneSize: true,
      }).action
    ).toBe('call');

    const kkLimpRr105 = buildSixMaxCashPreflop({
      heroSeat: 4,
      heroCards: 'Kc Kd',
      depthBB: 105,
      actions: [
        [1, 'call'],
        [2, 'fold'],
        [3, 'fold'],
        [4, 'raise', 10],
        [5, 'fold'],
        [6, 'fold'],
        [1, 'raise', 30],
      ],
    });
    expect(decideAndVerifyReceipts(kkLimpRr105.hero, kkLimpRr105.gs).action).toBe('raise');
  });
});

describe('LAW 4: Deep (effBB >= 110) & Verified-Tight OOP 3-Bet Call Contraction', () => {
  it('(a) vs verified <= 5.5% tight IP 3-bettors folds AQo/AJo/KQo/ATo/KJo and weak suited hands (< 87s, < ATs, < KJs/QJs at >= 6.5% stack) OOP', () => {
    expect(isWeakSuitedVsTightThreeBetOop(parseNlhHole(cards('7s 6s'))!)).toBe(true);
    expect(isWeakSuitedVsTightThreeBetOop(parseNlhHole(cards('4s 5s'))!)).toBe(true);
    expect(isWeakSuitedVsTightThreeBetOop(parseNlhHole(cards('8s 6s'))!)).toBe(true);
    expect(isWeakSuitedVsTightThreeBetOop(parseNlhHole(cards('As 9s'))!)).toBe(true);
    expect(isWeakSuitedVsTightThreeBetOop(parseNlhHole(cards('Ks Ts'))!)).toBe(true);
    expect(isWeakSuitedVsTightThreeBetOop(parseNlhHole(cards('Qs Ts'))!)).toBe(true);
    expect(isWeakSuitedVsTightThreeBetOop(parseNlhHole(cards('8s 7s'))!)).toBe(false);
    expect(isWeakSuitedVsTightThreeBetOop(parseNlhHole(cards('As Ts'))!)).toBe(false);
    expect(isWeakSuitedVsTightThreeBetOop(parseNlhHole(cards('Ks Js'))!)).toBe(false);
    expect(isWeakSuitedVsTightThreeBetOop(parseNlhHole(cards('Qs Js'))!)).toBe(false);

    // Hero HJ (seat 2, OOP) opens 6, BTN (seat 4, verified 4.2% 3-bet <= 5.5%) 3-bets to 20 at 100bb ($200):
    // toCall = 14 -> callCost/effStack = 14 / 200 = 0.07 >= 0.065!
    installHoldemHud(SEAT_IDS[4], 'preflop', {
      'pf.vpip': [500, 110],
      'pf.pfr': [500, 80],
      'pf.3bet': [350, 14], // 4.0% 3-bet <= 5.5%
    });

    for (const tightOopFold of [
      'Ah Qd',
      'Ac Jd',
      'Kc Qd',
      '7s 6s',
      '8s 6s',
      'As 8s',
      'Ks Ts',
      'Qs Ts',
    ]) {
      const oopVsNit = buildSixMaxCashPreflop({
        heroSeat: 2,
        heroCards: tightOopFold,
        depthBB: 100,
        actions: [
          [1, 'fold'],
          [2, 'raise', 6],
          [3, 'fold'],
          [4, 'raise', 20],
          [5, 'fold'],
          [6, 'fold'],
        ],
      });
      expect(
        applyHoldemPreflopCashDiscipline(
          { action: 'call', amount: 14, thinkTime: 100 },
          oopVsNit.hero,
          oopVsNit.gs,
          viNlh,
          LIVE_W6B_OPTS,
          false,
          idLegalize
        ).action
      ).toBe('fold');
      const e2e = decideAndVerifyReceipts(oopVsNit.hero, oopVsNit.gs);
      expect(e2e.action, `OOP vs <= 5.5% tight 3-bettor must fold ${tightOopFold}`).toBe('fold');
    }

    // Playable OOP hands vs tight 3-bettor (ATs, KJs, 87s, 88, AKo at 100bb; 77 at 120bb = 5.83% <= 6.5% Set-15/20) are NOT folded by 3(a):
    for (const tightOopKeep of ['As Ts', 'Ks Js', '8s 7s', '8c 8d', 'Ac Kd']) {
      const oopKeep = buildSixMaxCashPreflop({
        heroSeat: 2,
        heroCards: tightOopKeep,
        depthBB: 100,
        actions: [
          [1, 'fold'],
          [2, 'raise', 6],
          [3, 'fold'],
          [4, 'raise', 20],
          [5, 'fold'],
          [6, 'fold'],
        ],
      });
      expect(
        applyHoldemPreflopCashDiscipline(
          { action: 'call', amount: 14, thinkTime: 100 },
          oopKeep.hero,
          oopKeep.gs,
          viNlh,
          LIVE_W6B_OPTS,
          false,
          idLegalize
        ).action
      ).toBe('call');
    }
    const oopKeep77Deep = buildSixMaxCashPreflop({
      heroSeat: 2,
      heroCards: '7c 7d',
      depthBB: 120,
      actions: [
        [1, 'fold'],
        [2, 'raise', 6],
        [3, 'fold'],
        [4, 'raise', 20],
        [5, 'fold'],
        [6, 'fold'],
      ],
    });
    expect(
      applyHoldemPreflopCashDiscipline(
        { action: 'call', amount: 14, thinkTime: 100 },
        oopKeep77Deep.hero,
        oopKeep77Deep.gs,
        viNlh,
        LIVE_W6B_OPTS,
        false,
        idLegalize
      ).action
    ).toBe('call');
  });

  it('(b) at effBB >= 110 OOP vs any non-maniac IP 3-bettor folds offsuit broadways below AQo at potOdds >= 0.22 and low connectors (highRank <= 6, #63729557 4s5s) at callCost/effStack >= 0.07', () => {
    expect(isOffsuitBelowAqo(parseNlhHole(cards('Ac Jd'))!)).toBe(true);
    expect(isOffsuitBelowAqo(parseNlhHole(cards('Kc Qd'))!)).toBe(true);
    expect(isOffsuitBelowAqo(parseNlhHole(cards('Ah Qd'))!)).toBe(false);
    expect(isLowConnectorOrGapperOop(parseNlhHole(cards('4s 5s'))!)).toBe(true);
    expect(isLowConnectorOrGapperOop(parseNlhHole(cards('6s 4s'))!)).toBe(true);
    expect(isLowConnectorOrGapperOop(parseNlhHole(cards('5s 3s'))!)).toBe(true);
    expect(isLowConnectorOrGapperOop(parseNlhHole(cards('6c 6d'))!)).toBe(false);
    expect(isLowConnectorOrGapperOop(parseNlhHole(cards('8s 7s'))!)).toBe(false);

    // 120bb deep ($240 at 1/2), unknown/average BTN (seat 4) 3-bets to 24 over Hero CO (seat 3, OOP) open 6:
    // toCall = 18, pot = 33 -> potOdds = 18/51 = 0.353 >= 0.22; callCost/effStack = 18/240 = 0.075 >= 0.07!
    for (const deepOopFold of [
      'Ac Jd',
      'Kc Qd',
      'As Td',
      'Kh Jc',
      'Qh Jd',
      '4s 5s',
      '6s 4s',
      '5s 3s',
    ]) {
      const deep120Spot = buildSixMaxCashPreflop({
        heroSeat: 3,
        heroCards: deepOopFold,
        depthBB: 120,
        actions: [
          [1, 'fold'],
          [2, 'fold'],
          [3, 'raise', 6],
          [4, 'raise', 24],
          [5, 'fold'],
          [6, 'fold'],
        ],
      });
      expect(
        applyHoldemPreflopCashDiscipline(
          { action: 'call', amount: 18, thinkTime: 100 },
          deep120Spot.hero,
          deep120Spot.gs,
          viNlh,
          LIVE_W6B_OPTS,
          false,
          idLegalize
        ).action
      ).toBe('fold');
      const e2e = decideAndVerifyReceipts(deep120Spot.hero, deep120Spot.gs);
      expect(e2e.action, `120bb OOP vs non-maniac IP 3-bet must fold ${deepOopFold}`).toBe('fold');
    }

    // Spares AQo, 88, and 87s at 120bb OOP (and 55 at 150bb = 6.0% <= 6.5% Set-15/20) vs unknown/average 3-bettor:
    for (const deepOopKeep of ['Ah Qd', '8c 8d', '8s 7s']) {
      const keepSpot = buildSixMaxCashPreflop({
        heroSeat: 3,
        heroCards: deepOopKeep,
        depthBB: 120,
        actions: [
          [1, 'fold'],
          [2, 'fold'],
          [3, 'raise', 6],
          [4, 'raise', 24],
          [5, 'fold'],
          [6, 'fold'],
        ],
      });
      expect(
        applyHoldemPreflopCashDiscipline(
          { action: 'call', amount: 18, thinkTime: 100 },
          keepSpot.hero,
          keepSpot.gs,
          viNlh,
          LIVE_W6B_OPTS,
          false,
          idLegalize
        ).action
      ).toBe('call');
    }
    const keep55At150 = buildSixMaxCashPreflop({
      heroSeat: 3,
      heroCards: '5c 5d',
      depthBB: 150,
      actions: [
        [1, 'fold'],
        [2, 'fold'],
        [3, 'raise', 6],
        [4, 'raise', 24],
        [5, 'fold'],
        [6, 'fold'],
      ],
    });
    expect(
      applyHoldemPreflopCashDiscipline(
        { action: 'call', amount: 18, thinkTime: 100 },
        keep55At150.hero,
        keep55At150.gs,
        viNlh,
        LIVE_W6B_OPTS,
        false,
        idLegalize
      ).action
    ).toBe('call');

    // Archetype directionality: against a verified >= 14% maniac 3-bettor (18% 3-bet), 4s 5s OOP call stands aside!
    installHoldemHud(SEAT_IDS[4], 'preflop', {
      'pf.vpip': [400, 220],
      'pf.pfr': [400, 160],
      'pf.3bet': [250, 45], // 18% 3-bet >= 14%
    });
    const vsManiac120 = buildSixMaxCashPreflop({
      heroSeat: 3,
      heroCards: '4s 5s',
      depthBB: 120,
      actions: [
        [1, 'fold'],
        [2, 'fold'],
        [3, 'raise', 6],
        [4, 'raise', 24],
        [5, 'fold'],
        [6, 'fold'],
      ],
    });
    expect(
      applyHoldemPreflopCashDiscipline(
        { action: 'call', amount: 18, thinkTime: 100 },
        vsManiac120.hero,
        vsManiac120.gs,
        viNlh,
        LIVE_W6B_OPTS,
        false,
        idLegalize
      ).action
    ).toBe('call');
  });
});

describe('LAW 5: Token-Call Preservation, Identity Blindness, Zero RNG Draws, And Mode Scope', () => {
  it('never folds a standing call at potOdds <= 0.15 across 3-bet, 4-bet, and 5-bet nodes', () => {
    // Multiway dead-money min-click 3-bet offering potOdds <= 0.15 (toCall = 4 into pot = 30 -> 4/34 = 0.1176 <= 0.15):
    const tiny3Bet = buildSixMaxCashPreflop({
      heroSeat: 3,
      heroCards: '4s 5s',
      depthBB: 120,
      actions: [
        [1, 'call'],
        [2, 'call'],
        [3, 'raise', 6],
        [4, 'call'],
        [5, 'call'],
        [6, 'call'],
        [1, 'raise', 10],
      ],
    });
    expect(
      applyHoldemPreflopCashDiscipline(
        { action: 'call', amount: 4, thinkTime: 100 },
        tiny3Bet.hero,
        tiny3Bet.gs,
        viNlh,
        LIVE_W6B_OPTS,
        false,
        idLegalize
      ).action
    ).toBe('call');

    // Cold 4-bet spot with artificially huge dead pot so potOdds <= 0.15 (toCall 6 into pot 60 -> 6/66 = 0.0909 <= 0.15):
    const tiny4Bet = buildSixMaxCashPreflop({
      heroSeat: 6,
      heroCards: 'Tc Td',
      depthBB: 150,
      actions: [
        [1, 'raise', 4],
        [2, 'raise', 6],
        [3, 'raise', 8],
        [4, 'fold'],
        [5, 'fold'],
      ],
    });
    tiny4Bet.gs.pot = 60;
    expect(
      applyHoldemPreflopCashDiscipline(
        { action: 'call', amount: 6, thinkTime: 100 },
        tiny4Bet.hero,
        tiny4Bet.gs,
        viNlh,
        LIVE_W6B_OPTS,
        false,
        idLegalize
      ).action
    ).toBe('call');
  });

  it('is 100% identity-blind, draws zero RNG numbers, and stands aside in tournaments and opts = {}', () => {
    const uidA = '86000000-0000-4000-8000-0000000000aa';
    const uidB = '86000000-0000-4000-8000-0000000000bb';
    const counts = {
      'pf.vpip': [400, 96] as [number, number],
      'pf.pfr': [400, 44] as [number, number],
      'pf.3bet': [300, 12] as [number, number],
    };

    installHoldemHud(uidA, 'preflop', counts);
    const spotA = buildSixMaxCashPreflop({
      heroSeat: 1,
      heroCards: 'Qc Qd',
      seatDepthBB: { 1: 185, 4: 180 },
      seatUserIds: { 4: uidA },
      seatUsernames: { 4: 'alpha_account' },
      actions: [
        [1, 'raise', 6],
        [2, 'fold'],
        [3, 'fold'],
        [4, 'raise', 20],
        [5, 'fold'],
        [6, 'fold'],
        [1, 'raise', 46],
        [4, 'all_in'],
      ],
    });
    const outA = applyHoldemPreflopCashDiscipline(
      { action: 'call', amount: 314, thinkTime: 100 },
      spotA.hero,
      spotA.gs,
      viNlh,
      LIVE_W6B_OPTS,
      false,
      idLegalize
    );

    clearDecisionHud();
    installHoldemHud(uidB, 'preflop', counts);
    const spotB = buildSixMaxCashPreflop({
      heroSeat: 1,
      heroCards: 'Qc Qd',
      seatDepthBB: { 1: 185, 4: 180 },
      seatUserIds: { 4: uidB },
      seatUsernames: { 4: 'bravo_account' },
      actions: [
        [1, 'raise', 6],
        [2, 'fold'],
        [3, 'fold'],
        [4, 'raise', 20],
        [5, 'fold'],
        [6, 'fold'],
        [1, 'raise', 46],
        [4, 'all_in'],
      ],
    });
    const outB = applyHoldemPreflopCashDiscipline(
      { action: 'call', amount: 314, thinkTime: 100 },
      spotB.hero,
      spotB.gs,
      viNlh,
      LIVE_W6B_OPTS,
      false,
      idLegalize
    );
    expect(outA).toEqual(outB);
    expect(outA.action).toBe('fold');

    // Zero RNG sensitivity across 8 distinct PRNG seeds:
    for (const seed of [1, 7, 19, 42, 101, 777, 2026, 99999]) {
      seedFastRandom(seed);
      seedHorseBetSizeRandom(seed);
      seedHorseTimingRandom(seed);
      const r = applyHoldemPreflopCashDiscipline(
        { action: 'call', amount: 314, thinkTime: 100 },
        spotB.hero,
        spotB.gs,
        viNlh,
        LIVE_W6B_OPTS,
        false,
        idLegalize
      );
      expect(r).toEqual(outB);

      const pv = holdemPremiumAggressionVerdict(
        { action: 'fold', thinkTime: 100 },
        {
          gameVariant: 'nlh',
          bettingStructure: 'no_limit',
          multiBoard: false,
          stage: 'preflop',
          board: [],
          hero: spotB.hero,
          players: spotB.gs.players,
          dealerSeat: 4,
          sharedDisciplineActive: true,
          decisionTimeMs: AT_MS,
          mindEnabled: true,
          pot: spotB.gs.pot,
          currentBet: spotB.gs.currentBet,
          bigBlind: spotB.gs.bigBlind,
          toCall: spotB.gs.toCall,
          legalActions: spotB.gs.legalActions,
          minRaiseTo: spotB.gs.minRaiseTo,
          maxRaiseTo: spotB.gs.maxRaiseTo,
          actionHistory: spotB.gs.actionHistory as never,
          chipUnit: 0.01,
        }
      );
      expect(pv).toBeNull();
    }

    // Tournament mode & opts = {} stand aside 100%:
    const tourneyGs = { ...spotB.gs, gameMode: 'tournament', format: 'mtt' } as HorseGameStateV2;
    expect(
      applyHoldemPreflopCashDiscipline(
        { action: 'call', amount: 314, thinkTime: 100 },
        spotB.hero,
        tourneyGs,
        viNlh,
        LIVE_W6B_OPTS,
        false,
        idLegalize
      ).action
    ).toBe('call');
    expect(
      applyHoldemPreflopCashDiscipline(
        { action: 'call', amount: 314, thinkTime: 100 },
        spotB.hero,
        spotB.gs,
        viNlh,
        {},
        false,
        idLegalize
      ).action
    ).toBe('call');
  });
});
