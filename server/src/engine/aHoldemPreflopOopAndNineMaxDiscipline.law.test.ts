/**
 * LAW: WAVE-10 NLH-B2 PREFLOP 9-MAX RFI, OOP 3-BET-CALL, RAKED SB/BB, VPIP-FLOOR CUSHION,
 * 3-BET/4-BET SIZING & RANGE-EQUITY PRICING, TOURNAMENT BB PEEL, AND SHORT-HANDED MIN-OPEN DISCIPLINE.
 *
 * Exercises every NLH-B2 source fix directly and end-to-end through `HorseLogic.decide`, verifying:
 *  1. 9-Max Cash `UTG..UTG+2` (`k = 8..6`) RFI contraction (`{ 8: 13.5, 7: 15.5, 6: 18.0, 5: 21.0,
 *     4: 26.0, 3: 35.0, 2: 49.0, 1: 45.0 }`), dominated-offsuit (`KJo, QJo, JTo, KTo, QTo, ATo, A9o-A2o`)
 *     and suited-rag tie-break block at `k >= 6`, `v87_ep_limp_suited_connector` retirement in cash,
 *     and `v87_ep_limp_trap` restriction to `AA/KK` with aggressive iso-raisers behind.
 *  2. OOP Trap #3: Set-15/20 implied-odds (`toCall / effStack <= 0.065`) for `22-77` OOP vs 3-bets,
 *     raked-cash `< 120bb` OOP folds of `A2s-A9s` and `KTs/QTs/QJs/JTs` vs `>= 3.2x` 3-bets,
 *     tournament OOP folds of dominated offsuit broadways (`KJo, QJo, JTo, KTo, QTo, ATo`) vs `>= 2.0x`
 *     IP 3-bets at `potOdds > 0.24`, and OOP cold-3-bet flatting restricted to `QQ+/AK`.
 *  3. OOP Trap #1 & #2: `HOLDEM_OUTSIZED_OPEN_OOP_MIN_BB = 3.5` and raked-cash `BB` defense contraction,
 *     `MP..BTN` dominated-offsuit folds vs `UTG..UTG+2` (`openerBehind >= 6`) single opens, raked-cash
 *     `SB` 3-bet-or-fold when `callers === 0` (`<= 5%` stack multiway), `vpipVoluntaryEarlyPositionNlhTrashWait`
 *     across `playersBehind >= 1` (`UTG..SB`, incl. Lightning CO/MP `95o`) on `nlhFloorCushionSlack >= 2`,
 *     and `UTG/EP` (`playersBehind >= 5`) cash iso-raises tightened to `77+, ATs+, KQs, AQo+`.
 *  4. 3-Bet/4-Bet Value, Sizing, Commit-Zone & Short-Stack BB/Spins Fixes: removal of offsuit
 *     `K9o-KJo, Q9o-QJo, J9o-JTo, A6o-ATo` from EP/MP 3-bet bluffs and `AJo` 3-bet block vs `UTG..UTG+2`,
 *     `28bb+` ante-tournament value 3-bets (`JJ, TT, AQs, AQo vs MP+, KQs vs MP+`) and `>= 3.8x + 1.0x*callers`
 *     (`min 7.5bb` w/ ante) OOP 3-bet sizing, `25bb+` ante-tournament iso-raise sizing (`3.5bb+1bb/limper` IP,
 *     `4.2bb+1bb/limper` OOP), `18-35bb` `>= 28%` non-all-in bluff-3-bet prohibition, pot-odds x 4-bet-range
 *     equity + `41-60bb` closed-all-in + `18-45bb` `>= 28%` commit-zone defense (`6898c655`, `544c77bc`,
 *     `77f0c922`, `46998f11`, `900634a0`), `MP JJ` single-open floor (`77e8138d`), `7-20bb` closing-action
 *     tournament `BB` peel calls (`0bfd081a`, `be4c5ca3`, `c338ea60`, `a308f0fe`), `dealt <= 3` Spins/HU
 *     `effectiveStackBB` + `10-15bb` `2.0x` min-opens (`7271d55d`, `ad611b6b`), identity blindness, and
 *     `0` flag-off diffs when `omahaOpponentLifetimeHud` is off.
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
import { gtoDefence } from './HorseGtoDefenceRanges.js';
import {
  RAKED_CASH_DISCIPLINED_OPEN_TARGET,
  V85_CASH_OPEN_TARGET,
  isNineMaxEpBlockedCashOpenClass,
  openTargetShare,
} from './HorseGtoOpeningRanges.js';
import {
  HOLDEM_OUTSIZED_OPEN_OOP_MIN_BB,
  applyHoldemPreflopCashDiscipline,
  isEpDisciplinedCashIsoHand,
  isRakedSbLinearThreeBetHand,
  parseNlhHole,
  vpipVoluntaryEarlyPositionNlhTrashWait,
} from './HorseHoldemPreflopCashDiscipline.js';
import { HorseLogic, type HorseDecideOpts, type HorseGameStateV2 } from './HorseLogic.js';
import { HorseMind } from './HorseMind.js';
import { nlhOpenRaiseTo } from './HorseNlhOpenSize.js';
import { horsePhase6AttributionMismatch } from './HorsePhase6Attribution.js';
import { decidePreflopV7, type PreflopCtx } from './HorsePreflop.js';
import { withW4cLifetimeHudActive } from './HorseSmallProbeValueRaise.js';
import {
  horseDecisionReceiptIsValid,
  horseDecisionReceiptRefusal,
} from './horseDecision/responseValidation.js';
import { seedHorseTimingRandom } from './horsePublicActionTime.js';
import { seedHorseBetSizeRandom } from './horsePublicBetSize.js';
import { clearDecisionHud } from './opponentHud/OpponentHud.js';

const SUITS: Record<string, CardSuit> = { c: 'clubs', d: 'diamonds', h: 'hearts', s: 'spades' };
const cards = (spec: string): Card[] =>
  spec
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .map((tok) => ({ rank: tok[0] as CardRank, suit: SUITS[tok[1]!]! }));

const AT_MS = 1_805_000_000_000;
const SEAT_IDS = [
  '89000000-0000-4000-8000-000000000000',
  '89000000-0000-4000-8000-000000000001',
  '89000000-0000-4000-8000-000000000002',
  '89000000-0000-4000-8000-000000000003',
  '89000000-0000-4000-8000-000000000004',
  '89000000-0000-4000-8000-000000000005',
  '89000000-0000-4000-8000-000000000006',
  '89000000-0000-4000-8000-000000000007',
  '89000000-0000-4000-8000-000000000008',
  '89000000-0000-4000-8000-000000000009',
] as const;

const LIVE_OPTS: HorseDecideOpts = {
  omahaOpponentLifetimeHud: true,
  vpipFloorLimpOnly: true,
  vpipFloorLimpOnlyTenHandWindow: true,
  lightningVpipFloorLimpOnly: true,
  vpipFloorLimpFoldsToARaise: true,
  telemetry: true,
  observeMind: false,
  mind: true,
  decisionTimeMs: AT_MS,
};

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
    user_id: over.user_id ?? SEAT_IDS[seatNo] ?? `89000000-0000-4000-8000-00000000009${seatNo}`,
    username: `seat_${seatNo}`,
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

function decideVerified(
  hero: SeatPlayer,
  gs: HorseGameStateV2,
  opts: HorseDecideOpts = LIVE_OPTS,
  seed = 29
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
 * Generic N-handed NLH preflop builder (`seats = 2..9`).
 * For `n >= 3`: `dealerSeat = n - 2` (BTN), `n - 1` = SB, `n` = BB, `1` = UTG .. `n - 3` = CO!
 * For `n === 2`: `dealerSeat = 1` (BTN/SB), `2` = BB.
 */
function buildNlhPreflopSpot(cfg: {
  nSeats: number;
  heroSeat: number;
  heroCards: string;
  bb?: number;
  depthBB?: number;
  stackBySeatBB?: Record<number, number>;
  anteBB?: number;
  bigBlindAnte?: boolean;
  mode?: 'cash' | 'tournament';
  format?: 'cash' | 'mtt' | 'sng' | 'spin' | 'hu_sng';
  actions: Array<[seat: number, action: 'fold' | 'call' | 'raise' | 'all_in', to?: number]>;
  tournament?: HorseGameStateV2['tournament'];
  lightningVpipFloor?: HorseGameStateV2['lightningVpipFloor'];
}): { hero: SeatPlayer; gs: HorseGameStateV2 } {
  const n = cfg.nSeats;
  const bb = cfg.bb ?? (cfg.mode === 'tournament' ? 100 : 2);
  const sb = bb / 2;
  const dealerSeat = n === 2 ? 1 : n - 2;
  const sbSeat = n === 2 ? 1 : n - 1;
  const bbSeat = n;
  const chipUnit = cfg.mode === 'tournament' ? 1 : 0.01;
  const round = (x: number) => (chipUnit === 1 ? Math.round(x) : Math.round(x * 100) / 100);

  const players: SeatPlayer[] = [];
  for (let s = 1; s <= n; s++) {
    const sDepth = cfg.stackBySeatBB?.[s] ?? cfg.depthBB ?? 100;
    players.push(
      makeSeat(s, round(sDepth * bb), 0, s === cfg.heroSeat ? { hole: cfg.heroCards } : {})
    );
  }
  const at = (s: number) => players[s - 1]!;
  const put = (s: number, totalBet: number) => {
    const p = at(s);
    const add = Math.min(p.stack, Math.max(0, round(totalBet - p.bet)));
    p.stack = round(p.stack - add);
    p.bet = round(p.bet + add);
    p.totalInvested = p.bet;
    if (p.stack <= 0.005) p.is_all_in = true;
  };
  put(sbSeat, sb);
  put(bbSeat, bb);

  const anteChips = cfg.anteBB ? round(cfg.anteBB * bb) : 0;
  let deadAntePot = 0;
  if (anteChips > 0) {
    if (cfg.bigBlindAnte !== false) {
      const pay = Math.min(at(bbSeat).stack, anteChips);
      at(bbSeat).stack = round(at(bbSeat).stack - pay);
      at(bbSeat).totalInvested = round((at(bbSeat).totalInvested ?? at(bbSeat).bet) + pay);
      deadAntePot += pay;
    } else {
      for (const p of players) {
        const pay = Math.min(p.stack, anteChips);
        p.stack = round(p.stack - pay);
        p.totalInvested = round((p.totalInvested ?? p.bet) + pay);
        deadAntePot += pay;
      }
    }
  }

  let currentBet = bb;
  let lastRaiseSize = bb;
  const history: ActionRecord[] = [];
  let ts = AT_MS - 10_000;

  for (const [s, act, to] of cfg.actions) {
    const p = at(s);
    if (act === 'fold') {
      p.is_folded = true;
      history.push({
        seat: s,
        userId: p.user_id,
        stage: 'preflop',
        action: 'fold',
        amount: 0,
        timestamp: ts++,
      } as ActionRecord);
    } else if (act === 'call') {
      put(s, currentBet);
      history.push({
        seat: s,
        userId: p.user_id,
        stage: 'preflop',
        action: 'call',
        amount: p.bet,
        timestamp: ts++,
      } as ActionRecord);
    } else if (act === 'all_in') {
      const target = round(p.stack + p.bet);
      const isFull = target >= currentBet + lastRaiseSize - 1e-6;
      if (target > currentBet) {
        if (isFull) lastRaiseSize = Math.max(bb, round(target - currentBet));
        currentBet = target;
      }
      put(s, target);
      history.push({
        seat: s,
        userId: p.user_id,
        stage: 'preflop',
        action: 'all_in',
        amount: p.bet,
        isFullRaise: isFull,
        timestamp: ts++,
      } as ActionRecord);
    } else {
      const target = round(to ?? currentBet * 3);
      lastRaiseSize = Math.max(bb, round(target - currentBet));
      currentBet = target;
      put(s, target);
      history.push({
        seat: s,
        userId: p.user_id,
        stage: 'preflop',
        action: 'raise',
        amount: p.bet,
        isFullRaise: true,
        timestamp: ts++,
      } as ActionRecord);
    }
  }

  const hero = at(cfg.heroSeat);
  const toCall = Math.max(0, round(currentBet - hero.bet));
  const pot = round(deadAntePot + players.reduce((acc, p) => acc + p.bet, 0));
  const canRaiseMore = hero.stack > toCall + 0.005;
  const legalActions =
    toCall > 0
      ? canRaiseMore
        ? ['fold', 'call', 'raise', 'all_in']
        : ['fold', 'call', 'all_in']
      : ['check', 'raise', 'all_in'];

  const mode = cfg.mode ?? 'cash';
  const gs = {
    stateSchemaVersion: 1,
    asset: mode === 'tournament' ? 'tournament_chips' : 'chips',
    chipUnit,
    players,
    dealtSeatIds: players.map((p) => p.seat),
    dealerSeat,
    blindSeats: { smallBlind: sbSeat, bigBlind: bbSeat },
    communityCards: [],
    gameVariant: 'nlh',
    bettingStructure: 'no_limit',
    gameMode: mode,
    format: cfg.format ?? (mode === 'tournament' ? 'mtt' : 'cash'),
    stage: 'preflop',
    smallBlind: sb,
    bigBlind: bb,
    ...(anteChips > 0 ? { ante: anteChips, bigBlindAnte: cfg.bigBlindAnte !== false } : {}),
    currentBet,
    toCall,
    pot,
    minRaise: lastRaiseSize,
    lastRaise: lastRaiseSize,
    minRaiseTo: round(currentBet + lastRaiseSize),
    maxRaiseTo: round(hero.stack + hero.bet),
    legalActions,
    actionHistory: history,
    ...(cfg.tournament !== undefined ? { tournament: cfg.tournament } : {}),
    ...(cfg.lightningVpipFloor !== undefined
      ? {
          publicMemoryDomain: { speed: 'lightning' },
          lightningVpipFloor: cfg.lightningVpipFloor,
        }
      : { publicMemoryDomain: { speed: 'table' } }),
  } as unknown as HorseGameStateV2;

  return { hero, gs };
}

describe('LAW 1: 9-Max Cash Ring UTG..UTG+2 RFI Contraction, Tie-Break Block, & V87 EP Limp Retirement', () => {
  it('contracts raked-cash RFI targets under omahaOpponentLifetimeHud while keeping flag-off V85_CASH_OPEN_TARGET untouched', () => {
    expect(RAKED_CASH_DISCIPLINED_OPEN_TARGET).toEqual({
      8: 13.5,
      7: 15.5,
      6: 18.0,
      5: 21.0,
      4: 26.0,
      3: 35.0,
      2: 49.0,
      1: 45.0,
    });
    // Flag-off: exact historical V85 targets
    expect(withW4cLifetimeHudActive({}, () => openTargetShare(8, false, 9, 'action'))).toBe(
      V85_CASH_OPEN_TARGET[8]
    );
    // Flag-on: contracted 9-max / 6-max raked cash targets
    for (let k = 1; k <= 8; k++) {
      expect(
        withW4cLifetimeHudActive(LIVE_OPTS, () => openTargetShare(k, false, 9, 'action'))
      ).toBe(RAKED_CASH_DISCIPLINED_OPEN_TARGET[k]);
    }
  });

  it('blocks offsuit < AQo/KQo (KTo, KJo, QJo, JTo, QTo, ATo, A9o-A2o) and suited rags from 9-max UTG..UTG+2 (k >= 6) end-to-end', () => {
    for (const blocked of [
      'KJo',
      'QJo',
      'JTo',
      'KTo',
      'QTo',
      'ATo',
      'A9o',
      'A5o',
      'A2o',
      'K6s',
      'Q7s',
      'J7s',
    ]) {
      expect(isNineMaxEpBlockedCashOpenClass(blocked, 8)).toBe(true);
      expect(isNineMaxEpBlockedCashOpenClass(blocked, 7)).toBe(true);
      expect(isNineMaxEpBlockedCashOpenClass(blocked, 6)).toBe(true);
      expect(isNineMaxEpBlockedCashOpenClass(blocked, 5)).toBe(false);
    }
    for (const allowed of ['AKo', 'AQo', 'KQo', 'AA', '99', '22', 'AKs', 'ATs', '98s']) {
      expect(isNineMaxEpBlockedCashOpenClass(allowed, 8)).toBe(false);
      expect(isNineMaxEpBlockedCashOpenClass(allowed, 6)).toBe(false);
    }

    // Hand e57d4097 (9-max UTG Ks Tc at 163bb) & f8f4f116 (9-max UTG+1 Kd Jc at 240bb): pure fold!
    const utgKto = buildNlhPreflopSpot({
      nSeats: 9,
      heroSeat: 1, // UTG (8 behind)
      heroCards: 'Ks Tc',
      depthBB: 163,
      actions: [],
    });
    expect(decideVerified(utgKto.hero, utgKto.gs).action).toBe('fold');

    const utg1Kjo = buildNlhPreflopSpot({
      nSeats: 9,
      heroSeat: 2, // UTG+1 (7 behind)
      heroCards: 'Kd Jc',
      depthBB: 240,
      actions: [[1, 'fold']],
    });
    expect(decideVerified(utg1Kjo.hero, utg1Kjo.gs).action).toBe('fold');

    const utg2Q7s = buildNlhPreflopSpot({
      nSeats: 9,
      heroSeat: 3, // UTG+2 (6 behind)
      heroCards: 'Qh 7h',
      depthBB: 150,
      actions: [
        [1, 'fold'],
        [2, 'fold'],
      ],
    });
    expect(decideVerified(utg2Q7s.hero, utg2Q7s.gs).action).toBe('fold');

    // Genuine 9-max UTG opens (AQo, KQo, 99, ATs) still raise cleanly:
    for (const good of ['Ac Qd', 'Kh Qd', '9c 9d', 'As Ts']) {
      const spot = buildNlhPreflopSpot({
        nSeats: 9,
        heroSeat: 1,
        heroCards: good,
        depthBB: 150,
        actions: [],
      });
      expect(decideVerified(spot.hero, spot.gs).action).toBe('raise');
    }
  });

  it('retires v87_ep_limp_suited_connector in raked cash and restricts v87_ep_limp_trap to AA/KK with aggressive iso-raisers behind', () => {
    // Sweep 24 dealer/pot states for UTG 65s and QQ in cash with no aggressive iso-raiser behind:
    for (let potMod = 0; potMod < 24; potMod++) {
      const baseCtx: PreflopCtx = {
        strength: 0.92,
        position: 'early',
        raiserPosition: null,
        raises: 0,
        limpers: 0,
        callers: 0,
        oppsLeft: 8,
        toCall: 2,
        currentBet: 2,
        pot: 3 + potMod * 0.5,
        bigBlind: 2,
        stack: 200,
        stackBB: 100,
        effectiveStackBB: 100,
        tightness: 1,
        bluffFreq: 0.35,
        aggression: 1,
        slowplayFreq: 0.15,
        sizingMultiplier: 1,
        isOmaha: false,
        isPotLimit: false,
        riskAdd: 0,
        mode: 'cash',
        tableSize: 9,
        cashActionSizes: true,
        holeCards: cards('6h 5h'),
        heroSeat: 1,
        dealerSeat: (potMod % 9) + 1,
        gtoOpen: { strength: 0.72, bar: 0.65, sbLimpFloor: 0.3, behind: 8 },
        rand: () => 0.5,
      };
      // Live W10: 65s NEVER open-limps in cash (raises or folds, never 'call')
      const d65 = withW4cLifetimeHudActive(LIVE_OPTS, () => decidePreflopV7(baseCtx));
      expect(d65.a).not.toBe('call');

      // Live W10: QQ NEVER open-limp traps without aggressive iso-raisers, and NEVER traps even with lagBullyIpBehind!
      const dQq = withW4cLifetimeHudActive(LIVE_OPTS, () =>
        decidePreflopV7({ ...baseCtx, holeCards: cards('Qc Qd'), lagBullyIpBehind: true })
      );
      expect(dQq.a).toBe('raiseTo');

      // Live W10: AA without aggressive iso-raisers behind NEVER open-limps either:
      const dAaNoBully = withW4cLifetimeHudActive(LIVE_OPTS, () =>
        decidePreflopV7({ ...baseCtx, strength: 0.99, holeCards: cards('Ac Ad') })
      );
      expect(dAaNoBully.a).toBe('raiseTo');
    }
  });
});

describe('LAW 2: OOP Trap #3 - Set-15/20 22-77 vs 3-Bets, <120bb >=3.2x Raked Suited Folds, Tourney Offsuit OOP Folds, & Cold-3-Bet Discipline', () => {
  const viNlh = variantInfo('nlh');
  const idLegalize = (d: HorseDecision): HorseDecision => d;

  it('enforces Set-15/20 (toCall / effStack <= 0.065) for 22-77 OOP vs 3-bets while sparing <= 6.5% deep implied-odds calls', () => {
    // 100bb 6-max cash: UTG opens 6 (3bb), BTN 3-bets to 20 (10bb) -> UTG owes 14 (7bb = 7.0% > 6.5% of 100bb) with 66 -> FOLD!
    const utg66Shallow = buildNlhPreflopSpot({
      nSeats: 6,
      heroSeat: 1,
      heroCards: '6c 6d',
      depthBB: 100,
      actions: [
        [1, 'raise', 6],
        [2, 'fold'],
        [3, 'fold'],
        [4, 'raise', 20],
        [5, 'fold'],
        [6, 'fold'],
      ],
    });
    expect(decideVerified(utg66Shallow.hero, utg66Shallow.gs).action).toBe('fold');

    // Same 6 -> 18 (toCall = 12 = 6bb) at 120bb deep (6 / 120 = 5.0% <= 6.5%): allowed to call!
    const utg66Deep = buildNlhPreflopSpot({
      nSeats: 6,
      heroSeat: 1,
      heroCards: '6c 6d',
      depthBB: 120,
      actions: [
        [1, 'raise', 6],
        [2, 'fold'],
        [3, 'fold'],
        [4, 'raise', 18],
        [5, 'fold'],
        [6, 'fold'],
      ],
    });
    expect(
      applyHoldemPreflopCashDiscipline(
        { action: 'call', amount: 12, thinkTime: 50 },
        utg66Deep.hero,
        utg66Deep.gs,
        viNlh,
        LIVE_OPTS,
        false,
        idLegalize
      ).action
    ).toBe('call');
  });

  it('folds A2s-A9s and KTs/QTs/QJs/JTs OOP facing >= 3.2x 3-bets at < 120bb in raked cash, and folds dominated offsuit OOP vs >= 2.0x IP tournament 3-bets', () => {
    // Hand 15386f32 archetype: 100bb cash (< 120bb), HJ opens 6 (3bb), BTN 3-bets 21 (3.5x >= 3.2x), HJ holds KTs / QJs / A7s -> FOLD!
    for (const h of ['Ks Ts', 'Qh Jh', 'Jd Td', 'Ac 7c']) {
      const oopSuited = buildNlhPreflopSpot({
        nSeats: 6,
        heroSeat: 2,
        heroCards: h,
        depthBB: 100,
        actions: [
          [1, 'fold'],
          [2, 'raise', 6],
          [3, 'fold'],
          [4, 'raise', 21],
          [5, 'fold'],
          [6, 'fold'],
        ],
      });
      expect(decideVerified(oopSuited.hero, oopSuited.gs).action).toBe('fold');
    }

    // Tournament OOP opener at 45bb: HJ opens 220 (2.2bb), BTN 3-bets 480 (2.18x >= 2.0x, potOdds > 0.24), HJ holds KJo / QJo / ATo -> FOLD!
    for (const h of ['Kc Jd', 'Qh Js', 'Ac Td']) {
      const trnOopOffsuit = buildNlhPreflopSpot({
        nSeats: 8,
        heroSeat: 3,
        heroCards: h,
        mode: 'tournament',
        bb: 100,
        anteBB: 1,
        depthBB: 45,
        actions: [
          [1, 'fold'],
          [2, 'fold'],
          [3, 'raise', 220],
          [4, 'fold'],
          [5, 'fold'],
          [6, 'raise', 500],
          [7, 'fold'],
          [8, 'fold'],
        ],
      });
      expect(decideVerified(trnOopOffsuit.hero, trnOopOffsuit.gs).action).toBe('fold');
    }
  });

  it('restricts OOP cold-3-bet flats with uncapped original opener behind to QQ+/AK', () => {
    // 6-max cash 100bb: UTG (1) opens 6, CO (3) 3-bets 18, SB (5) faces cold 3-bet with UTG uncapped behind:
    for (const nonTop of ['Ac Qd', 'As Js', 'Kh Qh', 'Tc Td']) {
      const sbCold3Bet = buildNlhPreflopSpot({
        nSeats: 6,
        heroSeat: 5,
        heroCards: nonTop,
        depthBB: 100,
        actions: [
          [1, 'raise', 6],
          [2, 'fold'],
          [3, 'raise', 18],
          [4, 'fold'],
        ],
      });
      const d = applyHoldemPreflopCashDiscipline(
        { action: 'call', amount: 17, thinkTime: 50 },
        sbCold3Bet.hero,
        sbCold3Bet.gs,
        viNlh,
        LIVE_OPTS,
        false,
        idLegalize
      );
      expect(d.action).toBe('fold');
    }

    // QQ / AKs in the exact same OOP cold-3-bet spot is allowed to continue (4-bet or call):
    const sbCold3BetQq = buildNlhPreflopSpot({
      nSeats: 6,
      heroSeat: 5,
      heroCards: 'Qc Qd',
      depthBB: 100,
      actions: [
        [1, 'raise', 6],
        [2, 'fold'],
        [3, 'raise', 18],
        [4, 'fold'],
      ],
    });
    expect(['call', 'raise']).toContain(decideVerified(sbCold3BetQq.hero, sbCold3BetQq.gs).action);
  });
});

describe('LAW 3: Raked Cash BB Contraction (3.5x), MP..BTN vs UTG..UTG+2 Cold-Calls, Raked SB 3-Bet-or-Fold, VPIP Cushion, & EP Iso Discipline', () => {
  const viNlh = variantInfo('nlh');
  const idLegalize = (d: HorseDecision): HorseDecision => d;

  it('lowers HOLDEM_OUTSIZED_OPEN_OOP_MIN_BB to 3.5, contracts raked-cash BB defence vs 3.5x-4.2x opens, and folds MP..BTN dominated offsuit vs UTG..UTG+2', () => {
    expect(HOLDEM_OUTSIZED_OPEN_OOP_MIN_BB).toBe(3.5);

    // Raked cash BB continueBar is tighter (higher bar) under W10 than flag-off vs a 3.8x CO open:
    const bbOff = withW4cLifetimeHudActive({}, () =>
      gtoDefence(cards('8s 4s')[0]!, cards('8s 4s')[1]!, {
        dealt: 6,
        defender: 'bb',
        openerBehind: 3,
        defenderBehind: 0,
        ante: false,
        openToBB: 3.8,
        cashAction: true,
        depthBB: 100,
      })
    )!;
    const bbOn = withW4cLifetimeHudActive(LIVE_OPTS, () =>
      gtoDefence(cards('8s 4s')[0]!, cards('8s 4s')[1]!, {
        dealt: 6,
        defender: 'bb',
        openerBehind: 3,
        defenderBehind: 0,
        ante: false,
        openToBB: 3.8,
        cashAction: true,
        depthBB: 100,
      })
    )!;
    expect(bbOn.continueBar).toBeGreaterThan(bbOff.continueBar);

    // BB facing 3.8x CO open ($7.60 at 1/2) folds A4o (outsized OOP >= 3.5x) and 84s / K4s (weak suited vs >= 3.6x):
    for (const weakBb of ['Ac 4d', 'Ks Jd', '8s 4s', 'Kh 4h']) {
      const bbSpot = buildNlhPreflopSpot({
        nSeats: 6,
        heroSeat: 6,
        heroCards: weakBb,
        depthBB: 100,
        actions: [
          [1, 'fold'],
          [2, 'fold'],
          [3, 'raise', 7.6],
          [4, 'fold'],
          [5, 'fold'],
        ],
      });
      expect(decideVerified(bbSpot.hero, bbSpot.gs).action).toBe('fold');
    }

    // 9-max BTN / CO / MP cold-calling UTG (seat 1, openerBehind = 8 >= 6) 3.0x open folds KJo, KTo, QJo, ATo:
    for (const dom of ['Kc Jd', 'Kh Td', 'Qc Js', 'Ah Td']) {
      const btnVsUtg = buildNlhPreflopSpot({
        nSeats: 9,
        heroSeat: 7, // BTN in 9-max
        heroCards: dom,
        depthBB: 120,
        actions: [
          [1, 'raise', 6],
          [2, 'fold'],
          [3, 'fold'],
          [4, 'fold'],
          [5, 'fold'],
          [6, 'fold'],
        ],
      });
      expect(decideVerified(btnVsUtg.hero, btnVsUtg.gs).action).toBe('fold');
    }
  });

  it('enforces 3-bet-or-fold in raked Cash SB when callers === 0, allowing multiway SB flats only at <= 5% effective stack', () => {
    expect(isRakedSbLinearThreeBetHand(parseNlhHole(cards('9c 9d'))!)).toBe(true);
    expect(isRakedSbLinearThreeBetHand(parseNlhHole(cards('Ac Qd'))!)).toBe(true);
    expect(isRakedSbLinearThreeBetHand(parseNlhHole(cards('As Ts'))!)).toBe(true);
    expect(isRakedSbLinearThreeBetHand(parseNlhHole(cards('Kh Qh'))!)).toBe(true);
    expect(isRakedSbLinearThreeBetHand(parseNlhHole(cards('7c 7d'))!)).toBe(false);

    // Single open (CO raises to 6 at 1/2, callers === 0): SB 99 / AQo / KQs 3-bets (never flats!), while SB 66 / 76s / A6s folds (never flats!):
    for (const linear3b of ['9c 9d', 'Ac Qd', 'Kh Qh']) {
      const sbVal = buildNlhPreflopSpot({
        nSeats: 6,
        heroSeat: 5,
        heroCards: linear3b,
        depthBB: 100,
        actions: [
          [1, 'fold'],
          [2, 'fold'],
          [3, 'raise', 6],
          [4, 'fold'],
        ],
      });
      expect(decideVerified(sbVal.hero, sbVal.gs).action).toBe('raise');
    }

    for (const foldOrBluffOnly of ['6c 6d', '7h 6h', '5d 6c']) {
      const sbFlat = buildNlhPreflopSpot({
        nSeats: 6,
        heroSeat: 5,
        heroCards: foldOrBluffOnly,
        depthBB: 100,
        actions: [
          [1, 'fold'],
          [2, 'fold'],
          [3, 'raise', 6],
          [4, 'fold'],
        ],
      });
      // Must NOT flat-call single open in raked SB:
      expect(decideVerified(sbFlat.hero, sbFlat.gs).action).not.toBe('call');
    }

    // Multiway SB (CO raises 6, BTN calls 6 -> SB owes 5):
    // At 120bb ($240 eff, 5/240 = 2.08% <= 5%): 66 multiway flat is allowed; at 40bb ($80 eff, 5/80 = 6.25% > 5%): 66 folds!
    const sbMultiDeep = buildNlhPreflopSpot({
      nSeats: 6,
      heroSeat: 5,
      heroCards: '6c 6d',
      depthBB: 120,
      actions: [
        [1, 'fold'],
        [2, 'fold'],
        [3, 'raise', 6],
        [4, 'call'],
      ],
    });
    expect(
      applyHoldemPreflopCashDiscipline(
        { action: 'call', amount: 5, thinkTime: 50 },
        sbMultiDeep.hero,
        sbMultiDeep.gs,
        viNlh,
        LIVE_OPTS,
        false,
        idLegalize
      ).action
    ).toBe('call');

    const sbMultiShallow = buildNlhPreflopSpot({
      nSeats: 6,
      heroSeat: 5,
      heroCards: '6c 6d',
      depthBB: 40,
      actions: [
        [1, 'fold'],
        [2, 'fold'],
        [3, 'raise', 6],
        [4, 'call'],
      ],
    });
    expect(
      applyHoldemPreflopCashDiscipline(
        { action: 'call', amount: 5, thinkTime: 50 },
        sbMultiShallow.hero,
        sbMultiShallow.gs,
        viNlh,
        LIVE_OPTS,
        false,
        idLegalize
      ).action
    ).toBe('fold');
  });

  it('extends VPIP-floor trash cushion to playersBehind >= 1 (incl. Lightning CO 95o hand b3491416) and tightens UTG/EP cash iso-raises to 77+, ATs+, KQs, AQo+', () => {
    // Hand b3491416: Lightning CO (playersBehind = 3) with 9h 5d and cushion >= 2 folds instead of open-limping!
    const lightningCo95o = buildNlhPreflopSpot({
      nSeats: 6,
      heroSeat: 3, // CO
      heroCards: '9h 5d',
      depthBB: 182,
      actions: [
        [1, 'fold'],
        [2, 'fold'],
      ],
      lightningVpipFloor: {
        floor: 40,
        windowHands: 30,
        own: { hands: 29, vpipHands: 13 }, // cushion = 2 >= 2
      },
    });
    expect(decideVerified(lightningCo95o.hero, lightningCo95o.gs).action).toBe('fold');

    // Disconnected Lightning MP/CO trash (J4o, Q3o, K2o, A3o) also waits on cushion >= 2:
    for (const trash of ['Jh 4d', 'Qc 3s', 'Kd 2h', 'Ac 3d']) {
      expect(
        vpipVoluntaryEarlyPositionNlhTrashWait({
          active: true,
          isOmaha: false,
          cards: cards(trash),
          playersBehind: 3,
          nlhFloorCushionSlack: 2,
        })
      ).toBe(true);
    }

    // UTG/EP cash iso-raise (9-max UTG+1, playersBehind = 7 >= 5, after UTG limps):
    expect(isEpDisciplinedCashIsoHand(parseNlhHole(cards('7c 7d'))!)).toBe(true);
    expect(isEpDisciplinedCashIsoHand(parseNlhHole(cards('As Ts'))!)).toBe(true);
    expect(isEpDisciplinedCashIsoHand(parseNlhHole(cards('Kh Qh'))!)).toBe(true);
    expect(isEpDisciplinedCashIsoHand(parseNlhHole(cards('Ac Qd'))!)).toBe(true);
    expect(isEpDisciplinedCashIsoHand(parseNlhHole(cards('5c 5d'))!)).toBe(false);
    expect(isEpDisciplinedCashIsoHand(parseNlhHole(cards('Kc Jd'))!)).toBe(false);

    const epWeakIso = buildNlhPreflopSpot({
      nSeats: 9,
      heroSeat: 2, // UTG+1 (7 behind >= 5)
      heroCards: 'Kc Jd',
      depthBB: 100,
      actions: [[1, 'call']],
    });
    expect(
      applyHoldemPreflopCashDiscipline(
        { action: 'raise', amount: 8, thinkTime: 50 },
        epWeakIso.hero,
        epWeakIso.gs,
        viNlh,
        LIVE_OPTS,
        false,
        idLegalize
      ).action
    ).toBe('fold');
  });
});

describe('LAW 4: 3-Bet/4-Bet Value & Sizing, Commit-Zone Bluff Fence, 4-Bet Range-Equity Defense, MP JJ Floor, 7-20bb Tourney BB Peel, & Spins/HU 10-15bb 2.0x Min-Opens', () => {
  it('removes offsuit bluffs vs EP/MP opens, blocks AJo 3-bets vs UTG..UTG+2 (15f93d83), widens 28bb+ ante-tournament value 3-bets, and enforces >= 3.8x+callers (>= 7.5bb) OOP 3-bet & 25bb+ ante iso sizing', () => {
    // Offsuit bluff weights vs EP/MP (openerBehind >= 4) are 0 under W10:
    for (const offBluff of ['KJo', 'KTo', 'QJo', 'JTo', 'ATo', 'A8o']) {
      const c = cards(`${offBluff[0]}s ${offBluff[1]}h`);
      const d = withW4cLifetimeHudActive(LIVE_OPTS, () =>
        gtoDefence(c[0]!, c[1]!, {
          dealt: 9,
          defender: 'sb',
          openerBehind: 5,
          defenderBehind: 1,
          ante: false,
          openToBB: 3.0,
          cashAction: true,
          depthBB: 100,
        })
      )!;
      expect(d.bluffProb).toBe(0);
    }

    // Hand 15f93d83: 9-max cash MP AJo facing UTG 3.0bb open NEVER 3-bets!
    const mpAjoVsUtg = buildNlhPreflopSpot({
      nSeats: 9,
      heroSeat: 4,
      heroCards: 'Ac Jd',
      depthBB: 200,
      actions: [
        [1, 'raise', 6],
        [2, 'fold'],
        [3, 'fold'],
      ],
    });
    expect(decideVerified(mpAjoVsUtg.hero, mpAjoVsUtg.gs).action).not.toBe('raise');

    // 28bb+ ante tournament (40bb, bb=100, ante=100): SB facing CO 2.0bb (200) open value-3-bets TT / JJ / AQs / AQo / KQs to >= max(3.8*200, 7.5*100) = 760!
    for (const val3b of ['Tc Td', 'Jc Jd', 'As Qs', 'Ac Qd', 'Kh Qh']) {
      const sbTrn3Bet = buildNlhPreflopSpot({
        nSeats: 8,
        heroSeat: 7, // SB (OOP vs CO seat 5)
        heroCards: val3b,
        mode: 'tournament',
        bb: 100,
        anteBB: 1,
        depthBB: 40,
        actions: [
          [1, 'fold'],
          [2, 'fold'],
          [3, 'fold'],
          [4, 'fold'],
          [5, 'raise', 200],
          [6, 'fold'],
        ],
      });
      const d = decideVerified(sbTrn3Bet.hero, sbTrn3Bet.gs);
      expect(d.action).toBe('raise');
      expect(d.amount!).toBeGreaterThanOrEqual(760);
    }

    // 25bb+ ante-tournament iso-raise sizing (HorseNlhOpenSize): >= 3.5bb + 1bb/limper IP, >= 4.2bb + 1bb/limper OOP!
    const ipIso = nlhOpenRaiseTo({
      seat: 'button',
      depthBB: 30,
      tournament: true,
      anteInPlay: true,
      tableSize: 8,
      openUnit: 100,
      bigBlind: 100,
      limpers: 1,
      sizingMultiplier: 0.9,
      w10DisciplinedSizing: true,
      rand: () => 0.05, // even when pick < 0.20 (would have min-clicked!), must size >= 450 (3.5 + 1 = 4.5bb)!
    });
    expect(ipIso).toBeGreaterThanOrEqual(450);

    const oopIso = nlhOpenRaiseTo({
      seat: 'blind',
      depthBB: 30,
      tournament: true,
      anteInPlay: true,
      tableSize: 8,
      openUnit: 100,
      bigBlind: 100,
      limpers: 1,
      sizingMultiplier: 0.9,
      w10DisciplinedSizing: true,
      rand: () => 0.05,
    });
    expect(oopIso).toBeGreaterThanOrEqual(520); // (4.2 + 1) * 100 = 520

    // 18-35bb commit-zone non-all-in bluff 3-bet fence: at 24bb facing a 2.5bb open + caller, a light bluff 3-bet to >= 28% effStack (e.g. 9-11bb) is forbidden!
    const commitBluffCtx: PreflopCtx = {
      strength: 0.62,
      position: 'sb',
      raiserPosition: 'late',
      raises: 1,
      limpers: 0,
      callers: 1,
      oppsLeft: 2,
      toCall: 200,
      currentBet: 250,
      pot: 700,
      bigBlind: 100,
      stack: 2350,
      stackBB: 23.5,
      effectiveStackBB: 24,
      tightness: 1,
      bluffFreq: 0.9,
      aggression: 1.3,
      slowplayFreq: 0,
      sizingMultiplier: 1,
      isOmaha: false,
      isPotLimit: false,
      riskAdd: 0.02,
      mode: 'tournament',
      anteInPlay: true,
      tableSize: 6,
      holeCards: cards('Ks 9s'),
      gtoDefend: {
        strength: 0.55,
        continueBar: 0.6,
        valueBar: 0.85,
        bluffProb: 0.95,
        defender: 'sb',
      },
      rand: () => 0.01,
    };
    const dBluffFence = withW4cLifetimeHudActive(LIVE_OPTS, () => decidePreflopV7(commitBluffCtx));
    expect(dBluffFence.a).not.toBe('raiseTo');
  });

  it('defends 99-QQ/AK/AQs vs sized 4-bets & 41-60bb 4-bet jams (6898c655, 544c77bc), prices >= 28% commit-zone 18-45bb defenses (77f0c922, 46998f11, 900634a0), and never folds MP JJ to a 2.0x UTG open (77e8138d)', () => {
    // Hand 6898c655: 9-max cash 199.5bb ($2 bb), MP(3) raises 8.80, MP2(4) calls 8.80, BTN(7, 9d 9h) 3-bets 42.24, SB(8) 4-bets 97.12, MP & MP2 fold -> BTN owes 54.88 into 158.96 (2.90:1 IP) -> CALL!
    const hand6898c655 = buildNlhPreflopSpot({
      nSeats: 9,
      heroSeat: 7, // BTN IP vs SB (8)
      heroCards: '9d 9h',
      bb: 2,
      depthBB: 199.5,
      actions: [
        [1, 'fold'],
        [2, 'fold'],
        [3, 'raise', 8.8],
        [4, 'call'],
        [5, 'fold'],
        [6, 'fold'],
        [7, 'raise', 42.24],
        [8, 'raise', 97.12],
        [9, 'fold'],
        [3, 'fold'],
        [4, 'fold'],
      ],
    });
    expect(decideVerified(hand6898c655.hero, hand6898c655.gs).action).toBe('call');
    // Flag-off regression pin: previously folded 99 IP to that exact 4-bet!
    expect(decideVerified(hand6898c655.hero, hand6898c655.gs, {}).action).toBe('fold');

    // Hand 544c77bc: Tournament 100bb (bb=100, ante=100), UTG limps 100, CO iso-raises 330, BB(Th Td) 3-bets 1164, CO 4-bets 2418 -> BB owes 1254 into 3732 (2.98:1) -> CALL!
    const hand544c77bc = buildNlhPreflopSpot({
      nSeats: 8,
      heroSeat: 8, // BB
      heroCards: 'Th Td',
      mode: 'tournament',
      bb: 100,
      anteBB: 1,
      depthBB: 100,
      actions: [
        [1, 'call'],
        [2, 'fold'],
        [3, 'fold'],
        [4, 'fold'],
        [5, 'raise', 330],
        [6, 'fold'],
        [7, 'fold'],
        [8, 'raise', 1164],
        [1, 'fold'],
        [5, 'raise', 2418],
      ],
    });
    expect(decideVerified(hand544c77bc.hero, hand544c77bc.gs).action).toBe('call');

    // 41-60bb closed 4-bet jam (48bb tournament): BTN opens 220, BB 3-bets 900, BTN 4-bet jams 4800 -> BB with JJ / QQ / AKo calls!
    const closedJam48 = buildNlhPreflopSpot({
      nSeats: 6,
      heroSeat: 6,
      heroCards: 'Jc Jd',
      mode: 'tournament',
      bb: 100,
      anteBB: 1,
      depthBB: 48,
      actions: [
        [1, 'fold'],
        [2, 'fold'],
        [3, 'fold'],
        [4, 'raise', 220],
        [5, 'fold'],
        [6, 'raise', 950],
        [4, 'all_in'],
      ],
    });
    expect(['call', 'all_in']).toContain(decideVerified(closedJam48.hero, closedJam48.gs).action);

    // Commit-zone (>= 28% effStack invested at 18-45bb): Hand 46998f11 (19.1bb QTs w/ 8.1bb = 42% invested facing jam) & 900634a0 (23.6bb AJs w/ 8.8bb = 37% invested facing jam) & 77f0c922 (28bb TT w/ 9bb = 32% invested facing 4-bet jam):
    const hand46998f11 = buildNlhPreflopSpot({
      nSeats: 6,
      heroSeat: 4,
      heroCards: 'Qs Ts',
      mode: 'tournament',
      bb: 100,
      anteBB: 1,
      depthBB: 19.1,
      actions: [
        [1, 'fold'],
        [2, 'fold'],
        [3, 'fold'],
        [4, 'raise', 810], // 8.1bb invested (42.4%)
        [5, 'fold'],
        [6, 'all_in'],
      ],
    });
    expect(['call', 'all_in']).toContain(decideVerified(hand46998f11.hero, hand46998f11.gs).action);

    const hand900634a0 = buildNlhPreflopSpot({
      nSeats: 6,
      heroSeat: 6,
      heroCards: 'As Js',
      mode: 'tournament',
      bb: 100,
      anteBB: 1,
      depthBB: 23.6,
      actions: [
        [1, 'fold'],
        [2, 'fold'],
        [3, 'fold'],
        [4, 'raise', 220],
        [5, 'fold'],
        [6, 'raise', 880], // 8.8bb invested (37.3%)
        [4, 'all_in'],
      ],
    });
    expect(['call', 'all_in']).toContain(decideVerified(hand900634a0.hero, hand900634a0.gs).action);

    const hand77f0c922 = buildNlhPreflopSpot({
      nSeats: 6,
      heroSeat: 6,
      heroCards: 'Tc Td',
      mode: 'tournament',
      bb: 100,
      anteBB: 1,
      depthBB: 28,
      actions: [
        [1, 'fold'],
        [2, 'fold'],
        [3, 'fold'],
        [4, 'raise', 220],
        [5, 'fold'],
        [6, 'raise', 900], // 9bb invested (32.1%)
        [4, 'all_in'],
      ],
    });
    expect(['call', 'all_in']).toContain(decideVerified(hand77f0c922.hero, hand77f0c922.gs).action);

    // Hand 77e8138d: 9-handed ante tournament at 28.5bb, UTG min-opens 200 (2.0x), MP (seat 3, Jh Js) NEVER folds!
    const hand77e8138d = buildNlhPreflopSpot({
      nSeats: 9,
      heroSeat: 3,
      heroCards: 'Jh Js',
      mode: 'tournament',
      bb: 100,
      anteBB: 1,
      depthBB: 28.5,
      actions: [
        [1, 'raise', 200],
        [2, 'fold'],
      ],
    });
    expect(['call', 'raise']).toContain(decideVerified(hand77e8138d.hero, hand77e8138d.gs).action);
  });

  it('enables 7-20bb closing-action Tournament BB peel calls vs <= 2.5x opens (0bfd081a, be4c5ca3, c338ea60, a308f0fe) and 10-15bb 2.0x min-opens + effectiveStackBB push/fold in dealt <= 3 Spins/HU (7271d55d, ad611b6b)', () => {
    // Hand 0bfd081a: 9-max Trn_PKO, 19.0bb, SB raises 208 (2.08x), BB holds Th 9h -> CALL (or 3-bet, never fold)!
    const hand0bfd081a = buildNlhPreflopSpot({
      nSeats: 9,
      heroSeat: 9,
      heroCards: 'Th 9h',
      mode: 'tournament',
      bb: 100,
      anteBB: 1,
      depthBB: 19,
      actions: [
        [1, 'fold'],
        [2, 'fold'],
        [3, 'fold'],
        [4, 'fold'],
        [5, 'fold'],
        [6, 'fold'],
        [7, 'fold'],
        [8, 'raise', 208],
      ],
    });
    expect(decideVerified(hand0bfd081a.hero, hand0bfd081a.gs).action).not.toBe('fold');

    // Hand c338ea60 (8-handed MTT, 16.1bb, MP raises 218, BB 6h 6s) & be4c5ca3 (BB Kc Jd at 15bb vs CO 210) & a308f0fe (HU SnG 15bb BB 2c 2s vs BTN 250):
    const handC338ea60 = buildNlhPreflopSpot({
      nSeats: 8,
      heroSeat: 8,
      heroCards: '6h 6s',
      mode: 'tournament',
      bb: 100,
      anteBB: 1,
      depthBB: 16.1,
      actions: [
        [1, 'fold'],
        [2, 'fold'],
        [3, 'raise', 218],
        [4, 'fold'],
        [5, 'fold'],
        [6, 'fold'],
        [7, 'fold'],
      ],
    });
    expect(decideVerified(handC338ea60.hero, handC338ea60.gs).action).not.toBe('fold');

    const handBe4c5ca3 = buildNlhPreflopSpot({
      nSeats: 8,
      heroSeat: 8,
      heroCards: 'Kc Jd',
      mode: 'tournament',
      bb: 100,
      anteBB: 1,
      depthBB: 15,
      actions: [
        [1, 'fold'],
        [2, 'fold'],
        [3, 'fold'],
        [4, 'fold'],
        [5, 'raise', 210],
        [6, 'fold'],
        [7, 'fold'],
      ],
    });
    expect(decideVerified(handBe4c5ca3.hero, handBe4c5ca3.gs).action).not.toBe('fold');

    const handA308f0fe = buildNlhPreflopSpot({
      nSeats: 2,
      heroSeat: 2,
      heroCards: '2c 2s',
      mode: 'tournament',
      format: 'hu_sng',
      bb: 100,
      depthBB: 15,
      actions: [[1, 'raise', 250]],
    });
    expect(decideVerified(handA308f0fe.hero, handA308f0fe.gs).action).not.toBe('fold');

    // Hand 7271d55d (3-max Spin BTN Qs 2s at 12bb) & ad611b6b (3-max Spin SB Qc 8d at 13bb): 2.0x min-open (200)!
    const spinBtnQ2s = buildNlhPreflopSpot({
      nSeats: 3,
      heroSeat: 1, // BTN in 3-max
      heroCards: 'Qs 2s',
      mode: 'tournament',
      format: 'spin',
      bb: 100,
      depthBB: 12,
      actions: [],
    });
    const dSpinBtn = decideVerified(spinBtnQ2s.hero, spinBtnQ2s.gs);
    expect(dSpinBtn.action).toBe('raise');
    expect(dSpinBtn.amount).toBe(200);

    const spinSbQ8o = buildNlhPreflopSpot({
      nSeats: 3,
      heroSeat: 2, // SB in 3-max
      heroCards: 'Qc 8d',
      mode: 'tournament',
      format: 'spin',
      bb: 100,
      depthBB: 13,
      actions: [[1, 'fold']],
    });
    const dSpinSb = decideVerified(spinSbQ8o.hero, spinSbQ8o.gs);
    expect(['raise', 'all_in']).toContain(dSpinSb.action);
    if (dSpinSb.action === 'raise') expect(dSpinSb.amount).toBe(200);

    // Covering effectiveStackBB test in 3-max Spin: Hero has 26bb in SB, BB has 6.5bb (eff = 6.5bb <= 7bb) with K9o -> open-jams (all_in or covering raise >= 650), NOT open-fold!
    const spinCover6Bb = buildNlhPreflopSpot({
      nSeats: 3,
      heroSeat: 2,
      heroCards: 'Kc 9d',
      mode: 'tournament',
      format: 'spin',
      bb: 100,
      stackBySeatBB: { 1: 20, 2: 26, 3: 6.5 },
      actions: [[1, 'fold']],
    });
    const dCover = decideVerified(spinCover6Bb.hero, spinCover6Bb.gs);
    expect(['all_in', 'raise']).toContain(dCover.action);

    // Identity blindness check: permuting opponent user_ids produces the exact same decision and sizing!
    const altGs = structuredClone(spinBtnQ2s.gs);
    altGs.players[1]!.user_id = '99999999-1111-4000-8000-abcdefabcdef';
    altGs.players[2]!.user_id = '99999999-2222-4000-8000-fedcbafedcba';
    const dAlt = decideVerified(structuredClone(spinBtnQ2s.hero), altGs);
    expect(dAlt.action).toBe(dSpinBtn.action);
    expect(dAlt.amount).toBe(dSpinBtn.amount);
  });
});
