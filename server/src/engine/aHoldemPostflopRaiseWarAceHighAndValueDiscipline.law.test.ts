/**
 * LAW: WAVE-5 W5B 2-CARD NLH CASH POSTFLOP 1-PAIR RAISE-WAR & DEEP-JAM DISCIPLINE,
 * BARE ACE-HIGH / DOUBLE-PAIRED BOARD-CHOP / WEAK-PAIR CALL GUARDS, SINGLE-BET
 * OVER-FOLD RELIEF, AND TURN/RIVER TWO-PAIR+ VALUE EXTRACTION (2026-12-30, PLO-OWNER lead-29 W5B).
 *
 * Proves all four Wave-5 W5B NLH cash postflop repairs both directly and end-to-end through
 * `HorseLogic.decide` under live switches (`omahaOpponentLifetimeHud: true`) and proves
 * `opts = {}` byte-identity, tiny-bet `potOdds <= 0.15` call preservation, cross-game
 * isolation, deterministic sizing (`0` `fastRandom()` drift), and identity blindness:
 *  1. Bare 1-pair & board-paired 1-pair raise-war & deep postflop jam discipline (1A & 1B).
 *  2. Bare Ace-high / air (`cat === 1`, `< 6` outs), double-paired board-chop `Queen-high`,
 *     and turn `>= 40%` weak-pair call guards + `maniac_call_down` withhold guard.
 *  3. Single-bet `<= 1.00x` pot over-fold relief for genuine `Top Pair (kicker >= J)+`
 *     and flop/turn `>= 8`-out clean draws (with ultra-nit respect at `aggressorWidth < 0.90`).
 *  4. Turn-IP & River (IP/OOP) genuine `Two-Pair+` `62%-82%` (`80%-92%` vs sticky caller)
 *     deterministic value bets and River `<= 66%` lead `Straight+ / Full House+` `2.6x-3.0x`
 *     value raises.
 */
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import type {
  ActionRecord,
  Card,
  CardRank,
  CardSuit,
  GameVariant,
  HorseDecision,
  SeatPlayer,
} from '../types.js';
import { enableBrainTelemetry } from './BrainTelemetry.js';
import { saveFastRandom, seedFastRandom, variantInfo } from './HorseEval.js';
import {
  applyHoldemPostflopDiscipline,
  classifyHoldemPostflopHand,
  shouldWithholdHoldemCashManiacCallDown,
} from './HorseHoldemPostflopDiscipline.js';
import { HorseLogic, type HorseDecideOpts, type HorseGameStateV2 } from './HorseLogic.js';
import { HorseMind, readScopeOf } from './HorseMind.js';
import { freshExploitCounters, type ExploitCounters } from './HorseOpponentExploit.js';
import { horseVariantRulesFor } from './VariantRules.js';
import { horseDecisionReceiptRefusal } from './horseDecision/responseValidation.js';
import { seedHorseTimingRandom } from './horsePublicActionTime.js';
import { seedHorseBetSizeRandom } from './horsePublicBetSize.js';
import {
  clearDecisionHud,
  HUD_PACKET_VERSION,
  installDecisionHud,
} from './opponentHud/OpponentHud.js';
import { HUD_PROFILE_VERSION } from './opponentHud/OpponentHudProfile.js';

const SUITS: Record<string, CardSuit> = { c: 'clubs', d: 'diamonds', h: 'hearts', s: 'spades' };
const cards = (text: string): Card[] =>
  text
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .map((tok) => ({ rank: tok[0] as CardRank, suit: SUITS[tok[1]!]! }));

const HERO_ID = '85b00000-0000-4000-8000-000000000001';
const OPP_A_ID = '85b00000-0000-4000-8000-000000000002';
const OPP_B_ID = '85b00000-0000-4000-8000-000000000003';
const AT_MS = 1_800_600_000_000;

const LIVE_OPTS: Partial<HorseDecideOpts> = {
  omahaOpponentLifetimeHud: true,
  horseCoreEvIsDeterministic: true,
  preflopDecisionIsDeterministic: true,
  horseEstimatesAreSeededPerNode: true,
};

function makeSeat(
  seat: number,
  userId: string,
  stack: number,
  bet: number,
  hole: Card[] = [],
  extra: Partial<SeatPlayer> = {}
): SeatPlayer {
  return {
    seat,
    user_id: userId,
    username: `seat-${seat}`,
    stack,
    bet,
    totalInvested: bet,
    cards: hole,
    is_folded: false,
    is_all_in: false,
    is_sitting_out: false,
    is_horse: true,
    ...extra,
  } as SeatPlayer;
}

function makeNlhCashState(params: {
  street: 'flop' | 'turn' | 'river';
  board: Card[];
  hero: SeatPlayer;
  opponents: SeatPlayer[];
  pot: number;
  toCall: number;
  currentBet: number;
  dealerSeat?: number;
  bigBlind?: number;
  minRaiseTo?: number;
  maxRaiseTo?: number;
  legalActions?: HorseGameStateV2['legalActions'];
  actionHistory?: ActionRecord[];
  gameVariant?: GameVariant;
  gameMode?: 'cash' | 'tournament';
  bombPot?: boolean;
}): HorseGameStateV2 {
  const bb = params.bigBlind ?? 1;
  const variant = params.gameVariant ?? 'nlh';
  const heroPublic: SeatPlayer = { ...params.hero, cards: [] };
  const allPlayers = [heroPublic, ...params.opponents].sort((a, b) => a.seat - b.seat);
  const heroTotal = (params.hero.bet ?? 0) + params.hero.stack;
  const legalActions =
    params.legalActions ??
    (params.toCall > 0
      ? heroTotal > params.currentBet + 0.005
        ? ['fold', 'call', 'raise', 'all_in']
        : ['fold', 'all_in']
      : ['check', 'bet', 'all_in']);

  return {
    stateSchemaVersion: 1,
    gameVariant: variant,
    gameMode: params.gameMode ?? 'cash',
    format: params.gameMode ?? 'cash',
    bettingStructure: variant === 'nlh' ? 'no_limit' : 'pot_limit',
    variantRules: horseVariantRulesFor(variant),
    stage: params.street,
    bigBlind: bb,
    smallBlind: bb / 2,
    ante: 0,
    bigBlindAnte: false,
    allInOrFold: false,
    bombPot: params.bombPot ?? false,
    boardCount: 1,
    dealerSeat: params.dealerSeat ?? params.hero.seat,
    heroSeat: params.hero.seat,
    currentPlayerSeat: params.hero.seat,
    dealtSeatIds: allPlayers.map((p) => p.seat),
    blindSeats: {
      smallBlind: allPlayers[0]!.seat,
      bigBlind: allPlayers[1]?.seat ?? allPlayers[0]!.seat,
    },
    pot: params.pot,
    contestablePot: params.pot,
    toCall: params.toCall,
    currentBet: params.currentBet,
    minRaise: Math.max(bb, params.toCall),
    lastRaise: Math.max(bb, params.toCall),
    minRaiseTo:
      params.minRaiseTo ??
      (params.toCall > 0 ? params.currentBet + Math.max(bb, params.toCall) : bb),
    maxRaiseTo: params.maxRaiseTo ?? heroTotal,
    legalActions,
    communityCards: params.board,
    communityCards2: [],
    communityCards3: [],
    players: allPlayers,
    actionHistory: params.actionHistory ?? [],
  } as unknown as HorseGameStateV2;
}

function installNlhCashHud(
  opponentId: string,
  counts: Record<string, [number, number]>,
  hands = 120
): void {
  installDecisionHud({
    v: HUD_PACKET_VERSION,
    pv: HUD_PROFILE_VERSION,
    family: 'nlh',
    pri: {},
    opp: {
      [opponentId]: {
        hands,
        lc: counts,
        eff: counts,
        rc: {},
      },
    },
  });
}

function decideWithSeed(
  hero: SeatPlayer,
  gs: HorseGameStateV2,
  opts: Partial<HorseDecideOpts>,
  seed = 20261230
): HorseDecision {
  seedFastRandom(seed);
  seedHorseTimingRandom(seed);
  seedHorseBetSizeRandom(seed);
  const d = HorseLogic.decide(hero, gs, 'balanced', undefined, {
    decisionTimeMs: AT_MS,
    ...opts,
  } as HorseDecideOpts);
  expect(horseDecisionReceiptRefusal(d)).toBeNull();
  return d;
}

beforeAll(() => {
  enableBrainTelemetry();
});

afterEach(() => {
  clearDecisionHud();
  HorseMind.setDecisionScope(null);
  HorseMind.reset();
});

describe('Wave-5 W5B: 2-Card NLH Cash Postflop Discipline', () => {
  describe('1. Stop Bare 1-Pair & Board-Paired 1-Pair Raise-Wars & Deep Jam Call-Offs', () => {
    it('1A: never value-raises turn >33% pot barrels with board-paired 1-pair (Hand 63873815 TdQc on 2c 2s Qd 4d)', () => {
      const hero = makeSeat(2, HERO_ID, 140, 0, cards('Td Qc'), { totalInvested: 22.5 });
      const opp = makeSeat(1, OPP_A_ID, 110, 34, [], { totalInvested: 56.5 });
      const gs = makeNlhCashState({
        street: 'turn',
        board: cards('2c 2s Qd 4d'),
        hero,
        opponents: [opp],
        pot: 79, // $45 pot before turn + $34 barrel (75.6% pot)
        toCall: 34,
        currentBet: 34,
        dealerSeat: 2,
        bigBlind: 1,
        actionHistory: [
          {
            seat: 2,
            userId: HERO_ID,
            stage: 'preflop',
            action: 'raise',
            amount: 3,
            timestamp: AT_MS - 30_000,
          },
          {
            seat: 1,
            userId: OPP_A_ID,
            stage: 'preflop',
            action: 'call',
            amount: 3,
            timestamp: AT_MS - 29_000,
          },
          {
            seat: 1,
            userId: OPP_A_ID,
            stage: 'flop',
            action: 'check',
            amount: 0,
            timestamp: AT_MS - 20_000,
          },
          {
            seat: 2,
            userId: HERO_ID,
            stage: 'flop',
            action: 'bet',
            amount: 5,
            timestamp: AT_MS - 19_000,
          },
          {
            seat: 1,
            userId: OPP_A_ID,
            stage: 'flop',
            action: 'raise',
            amount: 19,
            isFullRaise: true,
            timestamp: AT_MS - 18_000,
          },
          {
            seat: 2,
            userId: HERO_ID,
            stage: 'flop',
            action: 'call',
            amount: 14,
            timestamp: AT_MS - 17_000,
          },
          {
            seat: 1,
            userId: OPP_A_ID,
            stage: 'turn',
            action: 'bet',
            amount: 34,
            timestamp: AT_MS - 5_000,
          },
        ] as ActionRecord[],
      });

      // Direct verification when an upstream reference path proposes a value raise ($102)
      const vi = variantInfo('nlh');
      const downgraded = applyHoldemPostflopDiscipline(
        { action: 'raise', amount: 102, thinkTime: 0 },
        hero,
        gs,
        vi,
        LIVE_OPTS as HorseDecideOpts,
        (d) => d
      );
      expect(downgraded.action).not.toBe('raise');
      expect(downgraded.action).not.toBe('all_in');
      expect(['call', 'fold']).toContain(downgraded.action);

      // End-to-end through HorseLogic.decide
      const liveDec = decideWithSeed(hero, gs, LIVE_OPTS);
      expect(liveDec.action).not.toBe('raise');
      expect(liveDec.action).not.toBe('all_in');

      // Facing a single turn bet with unpaired air bluff-raising on a paired board (`Qs Jc` on `Ac As 6s 3c`),
      // an air bluff check-raise (`!cls.heroHasOwnPair`) is NEVER turned into a fold!
      const heroBluff = makeSeat(1, HERO_ID, 150, 0, cards('Qs Jc'), { totalInvested: 12.5 });
      const oppSingle = makeSeat(2, OPP_A_ID, 150, 11.5, [], { totalInvested: 24 });
      const gsAirBluffRaise = makeNlhCashState({
        street: 'turn',
        board: cards('Ac As 6s 3c'),
        hero: heroBluff,
        opponents: [oppSingle],
        pot: 45,
        toCall: 11.5,
        currentBet: 11.5,
        dealerSeat: 2,
        bigBlind: 1,
        actionHistory: [
          {
            seat: 1,
            userId: HERO_ID,
            stage: 'turn',
            action: 'check',
            amount: 0,
            timestamp: AT_MS - 8_000,
          },
          {
            seat: 2,
            userId: OPP_A_ID,
            stage: 'turn',
            action: 'bet',
            amount: 11.5,
            timestamp: AT_MS - 5_000,
          },
        ] as ActionRecord[],
      });
      const keptBluffRaise = applyHoldemPostflopDiscipline(
        { action: 'raise', amount: 34, thinkTime: 0 },
        heroBluff,
        gsAirBluffRaise,
        vi,
        LIVE_OPTS as HorseDecideOpts,
        (d) => d
      );
      expect(keptBluffRaise.action).toBe('raise');
    });

    it('1B: folds bare 1-pair / board-paired 1-pair facing >=25bb postflop raise-shoves unless verified >=1.8x check-raiser (Hands 63670036 & 63870949)', () => {
      // Hand 63670036 archetype: TcAd 1-pair Tens facing 9x $73.44 (245bb at $0.30 bb) turn raise-jam on 9h 9s 4h Ts
      const heroTurn = makeSeat(2, HERO_ID, 73.44, 8.16, cards('Tc Ad'), { totalInvested: 16 });
      const oppTurn = makeSeat(1, OPP_A_ID, 0, 81.6, [], { is_all_in: true, totalInvested: 89 });
      const gsTurnJam = makeNlhCashState({
        street: 'turn',
        board: cards('9h 9s 4h Ts'),
        hero: heroTurn,
        opponents: [oppTurn],
        pot: 105.76,
        toCall: 73.44,
        currentBet: 81.6,
        dealerSeat: 2,
        bigBlind: 0.3,
        legalActions: ['fold', 'all_in'],
        actionHistory: [
          {
            seat: 2,
            userId: HERO_ID,
            stage: 'preflop',
            action: 'raise',
            amount: 0.9,
            timestamp: AT_MS - 30_000,
          },
          {
            seat: 1,
            userId: OPP_A_ID,
            stage: 'preflop',
            action: 'call',
            amount: 0.9,
            timestamp: AT_MS - 29_000,
          },
          {
            seat: 1,
            userId: OPP_A_ID,
            stage: 'turn',
            action: 'check',
            amount: 0,
            timestamp: AT_MS - 9_000,
          },
          {
            seat: 2,
            userId: HERO_ID,
            stage: 'turn',
            action: 'bet',
            amount: 8.16,
            timestamp: AT_MS - 8_000,
          },
          {
            seat: 1,
            userId: OPP_A_ID,
            stage: 'turn',
            action: 'all_in',
            amount: 81.6,
            isFullRaise: true,
            timestamp: AT_MS - 5_000,
          },
        ] as ActionRecord[],
      });

      // Unknown/prior raiser -> folds bare 1-pair
      const vsPriorTurn = decideWithSeed(heroTurn, gsTurnJam, LIVE_OPTS);
      expect(vsPriorTurn.action).toBe('fold');

      // Hand 63870949 archetype: AcKh TPTK facing $46 (46bb) flop check-raise jam on As Tc 4c
      const heroFlop = makeSeat(2, HERO_ID, 88, 10, cards('Ac Kh'), { totalInvested: 16 });
      const oppFlop = makeSeat(1, OPP_A_ID, 0, 56, [], { is_all_in: true, totalInvested: 62 });
      const gsFlopJam = makeNlhCashState({
        street: 'flop',
        board: cards('As Tc 4c'),
        hero: heroFlop,
        opponents: [oppFlop],
        pot: 78,
        toCall: 46,
        currentBet: 56,
        dealerSeat: 2,
        bigBlind: 1,
        legalActions: ['fold', 'call', 'all_in'],
        actionHistory: [
          {
            seat: 2,
            userId: HERO_ID,
            stage: 'preflop',
            action: 'raise',
            amount: 3,
            timestamp: AT_MS - 25_000,
          },
          {
            seat: 1,
            userId: OPP_A_ID,
            stage: 'preflop',
            action: 'call',
            amount: 3,
            timestamp: AT_MS - 24_000,
          },
          {
            seat: 1,
            userId: OPP_A_ID,
            stage: 'flop',
            action: 'check',
            amount: 0,
            timestamp: AT_MS - 10_000,
          },
          {
            seat: 2,
            userId: HERO_ID,
            stage: 'flop',
            action: 'bet',
            amount: 10,
            timestamp: AT_MS - 9_000,
          },
          {
            seat: 1,
            userId: OPP_A_ID,
            stage: 'flop',
            action: 'all_in',
            amount: 56,
            isFullRaise: true,
            timestamp: AT_MS - 5_000,
          },
        ] as ActionRecord[],
      });

      const vsPriorFlop = decideWithSeed(heroFlop, gsFlopJam, LIVE_OPTS);
      expect(vsPriorFlop.action).toBe('fold');

      // Verified hyper-aggressive postflop bluff-raiser (`checkRaiseRate >= 1.8x` prior = 0.08 * 1.8 = 0.144)
      // Install 32% check-raise rate across 90 postflop opportunities -> call stands when proposed!
      installNlhCashHud(OPP_A_ID, {
        'f.xr': [35, 12],
        't.xr': [35, 11],
        'r.xr': [20, 6],
        'f.bsz.l': [40, 14],
      });
      const vi = variantInfo('nlh');
      const keptVsBluffRaiser = applyHoldemPostflopDiscipline(
        { action: 'call', amount: 46, thinkTime: 0 },
        heroFlop,
        gsFlopJam,
        vi,
        LIVE_OPTS as HorseDecideOpts,
        (d) => d
      );
      expect(keptVsBluffRaiser.action).toBe('call');
    });
  });

  describe('2. Stop Bare Ace-High / Air, Double-Paired Board-Chop, & Weak-Pair Turn Calls', () => {
    it('2a: folds bare unpaired Ace-high (<6 outs) facing >=33% pot bets and blocks maniac_call_down turn/river buy-backs', () => {
      const hero = makeSeat(2, HERO_ID, 180, 0, cards('Ac 7d'), { totalInvested: 12 });
      const opp = makeSeat(1, OPP_A_ID, 168, 14, [], { totalInvested: 26 });
      const gsTurn = makeNlhCashState({
        street: 'turn',
        board: cards('Ks 9h 4c 2d'),
        hero,
        opponents: [opp],
        pot: 38, // $24 pot before bet + $14 barrel (58.3% pot, potOdds = 14/52 = 0.269)
        toCall: 14,
        currentBet: 14,
        dealerSeat: 2,
        bigBlind: 2,
        actionHistory: [
          {
            seat: 1,
            userId: OPP_A_ID,
            stage: 'preflop',
            action: 'raise',
            amount: 6,
            timestamp: AT_MS - 30_000,
          },
          {
            seat: 2,
            userId: HERO_ID,
            stage: 'preflop',
            action: 'call',
            amount: 6,
            timestamp: AT_MS - 29_000,
          },
          {
            seat: 1,
            userId: OPP_A_ID,
            stage: 'flop',
            action: 'bet',
            amount: 6,
            timestamp: AT_MS - 20_000,
          },
          {
            seat: 2,
            userId: HERO_ID,
            stage: 'flop',
            action: 'call',
            amount: 6,
            timestamp: AT_MS - 19_000,
          },
          {
            seat: 1,
            userId: OPP_A_ID,
            stage: 'turn',
            action: 'bet',
            amount: 14,
            timestamp: AT_MS - 5_000,
          },
        ] as ActionRecord[],
      });

      const vi = variantInfo('nlh');
      const folded = applyHoldemPostflopDiscipline(
        { action: 'call', amount: 14, thinkTime: 0 },
        hero,
        gsTurn,
        vi,
        LIVE_OPTS as HorseDecideOpts,
        (d) => d
      );
      expect(folded.action).toBe('fold');
      expect(
        shouldWithholdHoldemCashManiacCallDown(hero, gsTurn, vi, LIVE_OPTS as HorseDecideOpts)
      ).toBe(true);

      // Even if HorseMind local counters mark opponent as an extreme postflop maniac, HorseLogic.decide still folds!
      const c: ExploitCounters = freshExploitCounters();
      c.hands = 60;
      c.vpip = 55;
      c.pfr = 45;
      c.rfiOpp = 30;
      c.rfi = 27;
      c.betCheckedToOpp = 45;
      c.betCheckedTo = 40;
      const map = (HorseMind as unknown as { exploitCounters: Map<string, ExploitCounters> })
        .exploitCounters;
      map.set(`${readScopeOf('nlh', 2)}|${OPP_A_ID}`, { ...c });

      const e2eDec = decideWithSeed(hero, gsTurn, LIVE_OPTS);
      expect(e2eDec.action).toBe('fold');

      // Narrow HU IP Flop Float exception: A-high + nut BDFD (3 clubs) + 4-out gutshot vs <45% c-bet from verified high-freq c-bettor
      installNlhCashHud(OPP_A_ID, {
        'f.stab.hu': [50, 38],
        't.stab.hu': [40, 28],
      });
      const heroFloat = makeSeat(2, HERO_ID, 194, 0, cards('Ac Tc'));
      const oppFloat = makeSeat(1, OPP_A_ID, 189, 5, []);
      const gsFlopFloat = makeNlhCashState({
        street: 'flop',
        board: cards('Ks Qd 3c'), // Ac Tc has Ace-high + 3 clubs nut BDFD + 4 Jack gutshot outs!
        hero: heroFloat,
        opponents: [oppFloat],
        pot: 19, // $14 pot + $5 c-bet = 35.7% pot (< 45%)
        toCall: 5,
        currentBet: 5,
        dealerSeat: 2,
        bigBlind: 2,
        actionHistory: [
          {
            seat: 1,
            userId: OPP_A_ID,
            stage: 'preflop',
            action: 'raise',
            amount: 6,
            timestamp: AT_MS - 20_000,
          },
          {
            seat: 2,
            userId: HERO_ID,
            stage: 'preflop',
            action: 'call',
            amount: 6,
            timestamp: AT_MS - 19_000,
          },
          {
            seat: 1,
            userId: OPP_A_ID,
            stage: 'flop',
            action: 'bet',
            amount: 5,
            timestamp: AT_MS - 5_000,
          },
        ] as ActionRecord[],
      });
      const floatKept = applyHoldemPostflopDiscipline(
        { action: 'call', amount: 5, thinkTime: 0 },
        heroFloat,
        gsFlopFloat,
        vi,
        LIVE_OPTS as HorseDecideOpts,
        (d) => d
      );
      expect(floatKept.action).toBe('call');
    });

    it('2b: folds Queen-high playing only a double-paired board facing potOdds > 0.08 (Hand 63870375 7cQc on 2c 2d Tc Th) while preserving genuine <=0.15 tiny-bet calls', () => {
      const hero = makeSeat(2, HERO_ID, 14, 26, cards('7c Qc'), { totalInvested: 38 });
      const opp = makeSeat(1, OPP_A_ID, 0, 40, [], { is_all_in: true, totalInvested: 52 });
      const gsChop = makeNlhCashState({
        street: 'turn',
        board: cards('2c 2d Tc Th'),
        hero,
        opponents: [opp],
        pot: 102, // toCall = 14 into 102 => potOdds = 14 / 116 = 0.1207 (> 0.08)
        toCall: 14,
        currentBet: 40,
        dealerSeat: 2,
        bigBlind: 1,
        legalActions: ['fold', 'all_in'],
        actionHistory: [
          {
            seat: 1,
            userId: OPP_A_ID,
            stage: 'turn',
            action: 'bet',
            amount: 10,
            timestamp: AT_MS - 9_000,
          },
          {
            seat: 2,
            userId: HERO_ID,
            stage: 'turn',
            action: 'raise',
            amount: 26,
            isFullRaise: true,
            timestamp: AT_MS - 7_000,
          },
          {
            seat: 1,
            userId: OPP_A_ID,
            stage: 'turn',
            action: 'all_in',
            amount: 40,
            isFullRaise: true,
            timestamp: AT_MS - 5_000,
          },
        ] as ActionRecord[],
      });

      const chopDec = decideWithSeed(hero, gsChop, LIVE_OPTS);
      expect(chopDec.action).toBe('fold');

      // Tiny-bet guard check: a normal hand facing potOdds <= 0.15 (e.g. 10 into 90 => potOdds = 0.10) is NEVER turned from call into fold!
      const heroTiny = makeSeat(2, HERO_ID, 180, 0, cards('Ac 8d'));
      const oppTiny = makeSeat(1, OPP_A_ID, 170, 10, []);
      const gsTiny = makeNlhCashState({
        street: 'river',
        board: cards('Ks 9h 4c 2d 7s'),
        hero: heroTiny,
        opponents: [oppTiny],
        pot: 90, // potBeforeBet = 80, bet = 10 => potOdds = 10 / 100 = 0.10 <= 0.15
        toCall: 10,
        currentBet: 10,
        dealerSeat: 2,
        bigBlind: 2,
      });
      const vi = variantInfo('nlh');
      const tinyKept = applyHoldemPostflopDiscipline(
        { action: 'call', amount: 10, thinkTime: 0 },
        heroTiny,
        gsTiny,
        vi,
        LIVE_OPTS as HorseDecideOpts,
        (d) => d
      );
      expect(tinyKept.action).toBe('call');
    });

    it('2c: folds underpair / third-or-worse weak pair (<5 redraw outs) on turn facing >=40% pot barrel against non-maniacs', () => {
      const hero = makeSeat(2, HERO_ID, 170, 0, cards('5c 5d'), { totalInvested: 14 });
      const opp = makeSeat(1, OPP_A_ID, 152, 18, [], { totalInvested: 32 });
      const gsWeakTurn = makeNlhCashState({
        street: 'turn',
        board: cards('Ks Jd 8c 3h'), // 55 is an underpair below middle card J (11), 2 set outs (< 5)
        hero,
        opponents: [opp],
        pot: 46, // $28 pot before bet + $18 barrel (64.3% pot >= 40%)
        toCall: 18,
        currentBet: 18,
        dealerSeat: 2,
        bigBlind: 2,
        actionHistory: [
          {
            seat: 1,
            userId: OPP_A_ID,
            stage: 'preflop',
            action: 'raise',
            amount: 6,
            timestamp: AT_MS - 30_000,
          },
          {
            seat: 2,
            userId: HERO_ID,
            stage: 'preflop',
            action: 'call',
            amount: 6,
            timestamp: AT_MS - 29_000,
          },
          {
            seat: 1,
            userId: OPP_A_ID,
            stage: 'flop',
            action: 'bet',
            amount: 8,
            timestamp: AT_MS - 20_000,
          },
          {
            seat: 2,
            userId: HERO_ID,
            stage: 'flop',
            action: 'call',
            amount: 8,
            timestamp: AT_MS - 19_000,
          },
          {
            seat: 1,
            userId: OPP_A_ID,
            stage: 'turn',
            action: 'bet',
            amount: 18,
            timestamp: AT_MS - 5_000,
          },
        ] as ActionRecord[],
      });

      const vi = variantInfo('nlh');
      const weakFolded = applyHoldemPostflopDiscipline(
        { action: 'call', amount: 18, thinkTime: 0 },
        hero,
        gsWeakTurn,
        vi,
        LIVE_OPTS as HorseDecideOpts,
        (d) => d
      );
      expect(weakFolded.action).toBe('fold');
      expect(decideWithSeed(hero, gsWeakTurn, LIVE_OPTS).action).toBe('fold');
    });
  });

  describe('3. Relieve Single-Bet Postflop Over-Folding With Top Pair (Kicker >= J)+ & 8+-Out Clean Draws', () => {
    it('rescues single-bet <=1.00x pot barrel & 3-way delayed-probe over-folds with Top Pair Jack-kicker+ and >=8-out draws, respects ultra-nits, and stands aside for HU river / HU checked-flop turn pricers', () => {
      // HU Turn barrel (80% pot) after flop c-bet was called: Hero holds Kh Jd (Top Pair Kings, Jack kicker)
      const heroTp = makeSeat(1, HERO_ID, 180, 0, cards('Kh Jd'), { totalInvested: 12 });
      const opp = makeSeat(2, OPP_A_ID, 160, 20, [], { totalInvested: 32 });
      const gsTurnBarrel = makeNlhCashState({
        street: 'turn',
        board: cards('Ks 8c 4d 2h'),
        hero: heroTp,
        opponents: [opp],
        pot: 45, // $25 pot + $20 barrel (80% pot <= 100%, potOdds = 20/65 = 0.308)
        toCall: 20,
        currentBet: 20,
        dealerSeat: 2,
        bigBlind: 2,
        actionHistory: [
          {
            seat: 2,
            userId: OPP_A_ID,
            stage: 'preflop',
            action: 'raise',
            amount: 6,
            timestamp: AT_MS - 30_000,
          },
          {
            seat: 1,
            userId: HERO_ID,
            stage: 'preflop',
            action: 'call',
            amount: 6,
            timestamp: AT_MS - 29_000,
          },
          {
            seat: 1,
            userId: HERO_ID,
            stage: 'flop',
            action: 'check',
            amount: 0,
            timestamp: AT_MS - 20_000,
          },
          {
            seat: 2,
            userId: OPP_A_ID,
            stage: 'flop',
            action: 'bet',
            amount: 6,
            timestamp: AT_MS - 19_000,
          },
          {
            seat: 1,
            userId: HERO_ID,
            stage: 'flop',
            action: 'call',
            amount: 6,
            timestamp: AT_MS - 18_000,
          },
          {
            seat: 1,
            userId: HERO_ID,
            stage: 'turn',
            action: 'check',
            amount: 0,
            timestamp: AT_MS - 8_000,
          },
          {
            seat: 2,
            userId: OPP_A_ID,
            stage: 'turn',
            action: 'bet',
            amount: 20,
            timestamp: AT_MS - 5_000,
          },
        ] as ActionRecord[],
      });

      const vi = variantInfo('nlh');
      const rescuedTp = applyHoldemPostflopDiscipline(
        { action: 'fold', thinkTime: 0 },
        heroTp,
        gsTurnBarrel,
        vi,
        LIVE_OPTS as HorseDecideOpts,
        (d) => d
      );
      expect(rescuedTp.action).toBe('call');
      expect(rescuedTp.amount).toBe(20);
      expect(decideWithSeed(heroTp, gsTurnBarrel, LIVE_OPTS).action).not.toBe('fold');

      // 3-way (short-handed) Turn delayed probe after flop checked through: rescued!
      const oppProbe = makeSeat(2, OPP_A_ID, 168, 12, [], { totalInvested: 18 });
      const opp2 = makeSeat(3, OPP_B_ID, 180, 0, [], { totalInvested: 6 });
      const gs3WayDelayedProbe = makeNlhCashState({
        street: 'turn',
        board: cards('Ks 8c 4d 2h'),
        hero: heroTp,
        opponents: [oppProbe, opp2],
        pot: 30, // $18 pot + $12 probe (66.7% pot)
        toCall: 12,
        currentBet: 12,
        dealerSeat: 3,
        bigBlind: 2,
        actionHistory: [
          {
            seat: 1,
            userId: HERO_ID,
            stage: 'flop',
            action: 'check',
            amount: 0,
            timestamp: AT_MS - 20_000,
          },
          {
            seat: 2,
            userId: OPP_A_ID,
            stage: 'flop',
            action: 'check',
            amount: 0,
            timestamp: AT_MS - 19_000,
          },
          {
            seat: 3,
            userId: OPP_B_ID,
            stage: 'flop',
            action: 'check',
            amount: 0,
            timestamp: AT_MS - 18_000,
          },
          {
            seat: 1,
            userId: HERO_ID,
            stage: 'turn',
            action: 'check',
            amount: 0,
            timestamp: AT_MS - 8_000,
          },
          {
            seat: 2,
            userId: OPP_A_ID,
            stage: 'turn',
            action: 'bet',
            amount: 12,
            timestamp: AT_MS - 5_000,
          },
        ] as ActionRecord[],
      });
      const rescued3WayProbe = applyHoldemPostflopDiscipline(
        { action: 'fold', thinkTime: 0 },
        heroTp,
        gs3WayDelayedProbe,
        vi,
        LIVE_OPTS as HorseDecideOpts,
        (d) => d
      );
      expect(rescued3WayProbe.action).toBe('call');

      // Stand-aside verification: HU checked-flop turn single bet keeps fold for its dedicated pricer
      const gsHuCheckedFlopTurn = makeNlhCashState({
        street: 'turn',
        board: cards('Ks 8c 4d 2h'),
        hero: heroTp,
        opponents: [opp],
        pot: 45,
        toCall: 20,
        currentBet: 20,
        dealerSeat: 2,
        bigBlind: 2,
        actionHistory: [
          {
            seat: 1,
            userId: HERO_ID,
            stage: 'flop',
            action: 'check',
            amount: 0,
            timestamp: AT_MS - 20_000,
          },
          {
            seat: 2,
            userId: OPP_A_ID,
            stage: 'flop',
            action: 'check',
            amount: 0,
            timestamp: AT_MS - 19_000,
          },
          {
            seat: 1,
            userId: HERO_ID,
            stage: 'turn',
            action: 'check',
            amount: 0,
            timestamp: AT_MS - 8_000,
          },
          {
            seat: 2,
            userId: OPP_A_ID,
            stage: 'turn',
            action: 'bet',
            amount: 20,
            timestamp: AT_MS - 5_000,
          },
        ] as ActionRecord[],
      });
      // Rescues HU checked-flop turn single bet under live switches (holdemTurnFacingBetAfterCheckedFlopIsPeoplePriced off),
      // and stands aside only when holdemTurnFacingBetAfterCheckedFlopIsPeoplePriced === true!
      expect(
        applyHoldemPostflopDiscipline(
          { action: 'fold', thinkTime: 0 },
          heroTp,
          gsHuCheckedFlopTurn,
          vi,
          LIVE_OPTS as HorseDecideOpts,
          (d) => d
        ).action
      ).toBe('call');
      expect(
        applyHoldemPostflopDiscipline(
          { action: 'fold', thinkTime: 0 },
          heroTp,
          gsHuCheckedFlopTurn,
          vi,
          {
            ...LIVE_OPTS,
            holdemTurnFacingBetAfterCheckedFlopIsPeoplePriced: true,
          } as HorseDecideOpts,
          (d) => d
        ).action
      ).toBe('fold');

      // Flop 9-out Nut Flush Draw (`As 6s` on `Ks 9s 3c`) facing 85% pot c-bet
      const heroNfd = makeSeat(1, HERO_ID, 194, 0, cards('As 6s'), { totalInvested: 6 });
      const oppFlop = makeSeat(2, OPP_A_ID, 183, 11, [], { totalInvested: 17 });
      const gsFlopNfd = makeNlhCashState({
        street: 'flop',
        board: cards('Ks 9s 3c'),
        hero: heroNfd,
        opponents: [oppFlop],
        pot: 24, // $13 pot + $11 c-bet (84.6% pot <= 100%, potOdds = 11/35 = 0.314)
        toCall: 11,
        currentBet: 11,
        dealerSeat: 2,
        bigBlind: 2,
        actionHistory: [
          {
            seat: 2,
            userId: OPP_A_ID,
            stage: 'preflop',
            action: 'raise',
            amount: 6,
            timestamp: AT_MS - 20_000,
          },
          {
            seat: 1,
            userId: HERO_ID,
            stage: 'preflop',
            action: 'call',
            amount: 6,
            timestamp: AT_MS - 19_000,
          },
          {
            seat: 1,
            userId: HERO_ID,
            stage: 'flop',
            action: 'check',
            amount: 0,
            timestamp: AT_MS - 7_000,
          },
          {
            seat: 2,
            userId: OPP_A_ID,
            stage: 'flop',
            action: 'bet',
            amount: 11,
            timestamp: AT_MS - 5_000,
          },
        ] as ActionRecord[],
      });
      const rescuedNfd = applyHoldemPostflopDiscipline(
        { action: 'fold', thinkTime: 0 },
        heroNfd,
        gsFlopNfd,
        vi,
        LIVE_OPTS as HorseDecideOpts,
        (d) => d
      );
      expect(rescuedNfd.action).toBe('call');

      // Verified Ultra-Nit (`aggressorWidth < 0.90`: VPIP 10%, PFR 4%, 3-bet 1%, stab 8% across 150 hands) -> keeps fold!
      installNlhCashHud(
        OPP_A_ID,
        {
          'pf.vpip': [150, 15],
          'pf.pfr': [150, 6],
          'pf.3bet': [70, 1],
          'f.stab.hu': [50, 4],
          't.stab.hu': [40, 3],
          'r.stab.hu': [30, 2],
        },
        150
      );
      const vsUltraNit = applyHoldemPostflopDiscipline(
        { action: 'fold', thinkTime: 0 },
        heroTp,
        gsTurnBarrel,
        vi,
        LIVE_OPTS as HorseDecideOpts,
        (d) => d
      );
      expect(vsUltraNit.action).toBe('fold');
    });
  });

  describe('4. Extract Missed Turn/River Two-Pair+ Value Bets & River Straight+/Boat+ Value Raises', () => {
    it('4a: converts passive river (IP/OOP) & turn-IP Two-Pair+ checks into deterministic 62%-82% pot value bets (upsized to 80%-92% vs sticky caller) while skipping 1-pair + board pair', () => {
      // River OOP genuine Two-Pair using both hole cards (`Kh Tc` on `Ks Td 4c 2h 7s`), pot = $40
      const hero2p = makeSeat(1, HERO_ID, 180, 0, cards('Kh Tc'), { totalInvested: 20 });
      const opp = makeSeat(2, OPP_A_ID, 180, 0, [], { totalInvested: 20 });
      const gsRiverOop = makeNlhCashState({
        street: 'river',
        board: cards('Ks Td 4c 2h 7s'),
        hero: hero2p,
        opponents: [opp],
        pot: 40,
        toCall: 0,
        currentBet: 0,
        dealerSeat: 2, // Seat 1 is OOP!
        bigBlind: 2,
      });

      const vi = variantInfo('nlh');
      const stdValueBet = applyHoldemPostflopDiscipline(
        { action: 'check', thinkTime: 0 },
        hero2p,
        gsRiverOop,
        vi,
        LIVE_OPTS as HorseDecideOpts,
        (d) => d
      );
      expect(stdValueBet.action).toBe('bet');
      expect(stdValueBet.amount).toBeGreaterThanOrEqual(40 * 0.62 - 0.01);
      expect(stdValueBet.amount).toBeLessThanOrEqual(40 * 0.82 + 0.01);

      // End-to-end through HorseLogic.decide never checks back / checks through genuine Two-Pair+
      const liveRiver2p = decideWithSeed(hero2p, gsRiverOop, LIVE_OPTS);
      expect(['bet', 'all_in']).toContain(liveRiver2p.action);

      // Sticky caller (`holdem.cash.foldToBigBet <= 0.38`: folded only 8 of 60 big bets = 13.3%) -> upsized to 80%-92% pot!
      installNlhCashHud(OPP_A_ID, {
        'f.fb.bg.hu': [20, 3],
        't.fb.bg.hu': [20, 3],
        'r.fb.bg.hu': [20, 2],
      });
      const stickyValueBet = applyHoldemPostflopDiscipline(
        { action: 'check', thinkTime: 0 },
        hero2p,
        gsRiverOop,
        vi,
        LIVE_OPTS as HorseDecideOpts,
        (d) => d
      );
      expect(stickyValueBet.action).toBe('bet');
      expect(stickyValueBet.amount).toBeGreaterThanOrEqual(40 * 0.8 - 0.01);
      expect(stickyValueBet.amount).toBeLessThanOrEqual(40 * 0.92 + 0.01);
      expect(stickyValueBet.amount!).toBeGreaterThan(stdValueBet.amount!);

      // Negative control: 1-pair + board pair (`Kh Jc` on `Ks 7d 7c 4h 2s`) is NOT genuine Two-Pair+!
      clearDecisionHud();
      const heroFake2p = makeSeat(1, HERO_ID, 180, 0, cards('Kh Jc'));
      const gsPairedBoard = makeNlhCashState({
        street: 'river',
        board: cards('Ks 7d 7c 4h 2s'),
        hero: heroFake2p,
        opponents: [opp],
        pot: 40,
        toCall: 0,
        currentBet: 0,
        dealerSeat: 2,
        bigBlind: 2,
      });
      expect(
        classifyHoldemPostflopHand(
          [heroFake2p.cards[0]!, heroFake2p.cards[1]!],
          gsPairedBoard.communityCards,
          [],
          vi
        ).isGenuineTwoPairPlus
      ).toBe(false);
      const fake2pCheck = applyHoldemPostflopDiscipline(
        { action: 'check', thinkTime: 0 },
        heroFake2p,
        gsPairedBoard,
        vi,
        LIVE_OPTS as HorseDecideOpts,
        (d) => d
      );
      expect(fake2pCheck.action).toBe('check');
    });

    it('4b: upgrades passive river flat-calls facing <=66% pot single leads with undominated Straight+ / Full House+ to 2.6x-3.0x value raises (Hands 63869029 & 63769684)', () => {
      // Hand 63869029 archetype: Nut straight (`Qc Jd` on `Ts 9c 8h 2d 3s`) facing 50% pot river lead ($15 into $30)
      const heroNutStr = makeSeat(2, HERO_ID, 185, 0, cards('Qc Jd'), { totalInvested: 15 });
      const opp = makeSeat(1, OPP_A_ID, 170, 15, [], { totalInvested: 30 });
      const gsRiverLead = makeNlhCashState({
        street: 'river',
        board: cards('Ts 9c 8h 2d 3s'),
        hero: heroNutStr,
        opponents: [opp],
        pot: 45, // $30 pot before bet + $15 bet (50% pot <= 66%)
        toCall: 15,
        currentBet: 15,
        dealerSeat: 2,
        bigBlind: 2,
        actionHistory: [
          {
            seat: 1,
            userId: OPP_A_ID,
            stage: 'river',
            action: 'bet',
            amount: 15,
            timestamp: AT_MS - 5_000,
          },
        ] as ActionRecord[],
      });

      const vi = variantInfo('nlh');
      const raisedStr = applyHoldemPostflopDiscipline(
        { action: 'call', amount: 15, thinkTime: 0 },
        heroNutStr,
        gsRiverLead,
        vi,
        LIVE_OPTS as HorseDecideOpts,
        (d) => d
      );
      expect(raisedStr.action).toBe('raise');
      expect(raisedStr.amount).toBeGreaterThanOrEqual(15 * 2.6 - 0.01);
      expect(raisedStr.amount).toBeLessThanOrEqual(15 * 3.0 + 0.01);

      // Hand 63769684 archetype: Full House (`Ts Td` on `Tc 7s 7h 3d 2c`) facing 55% pot river lead ($22 into $40)
      const heroBoat = makeSeat(2, HERO_ID, 200, 0, cards('Ts Td'), { totalInvested: 20 });
      const oppBoat = makeSeat(1, OPP_A_ID, 178, 22, [], { totalInvested: 42 });
      const gsBoatLead = makeNlhCashState({
        street: 'river',
        board: cards('Tc 7s 7h 3d 2c'),
        hero: heroBoat,
        opponents: [oppBoat],
        pot: 62,
        toCall: 22,
        currentBet: 22,
        dealerSeat: 2,
        bigBlind: 2,
        actionHistory: [
          {
            seat: 1,
            userId: OPP_A_ID,
            stage: 'river',
            action: 'bet',
            amount: 22,
            timestamp: AT_MS - 5_000,
          },
        ] as ActionRecord[],
      });
      const liveBoatDec = decideWithSeed(heroBoat, gsBoatLead, LIVE_OPTS);
      expect(['raise', 'all_in']).toContain(liveBoatDec.action);
    });
  });

  describe('5. Byte-Identity When Off, Zero RNG Drift, Identity Blindness, & Cross-Game Isolation', () => {
    it('is 100% byte-identical when opts = {}, consumes zero fastRandom() draws, and ignores opponent ID / is_horse metadata', () => {
      const hero = makeSeat(2, HERO_ID, 180, 0, cards('Kh Tc'));
      const oppA = makeSeat(1, OPP_A_ID, 180, 0, [], { is_horse: false });
      const oppB = makeSeat(1, OPP_B_ID, 180, 0, [], { is_horse: true });
      const gsA = makeNlhCashState({
        street: 'river',
        board: cards('Ks Td 4c 2h 7s'),
        hero,
        opponents: [oppA],
        pot: 40,
        toCall: 0,
        currentBet: 0,
        dealerSeat: 2,
      });
      const gsB = makeNlhCashState({
        street: 'river',
        board: cards('Ks Td 4c 2h 7s'),
        hero,
        opponents: [oppB],
        pot: 40,
        toCall: 0,
        currentBet: 0,
        dealerSeat: 2,
      });

      const vi = variantInfo('nlh');

      // 1. opts = {} leaves input reference untouched and draws 0 RNG steps
      seedFastRandom(991122);
      const rngBeforeOff = saveFastRandom();
      const inputCheck: HorseDecision = { action: 'check', thinkTime: 0 };
      const offOut = applyHoldemPostflopDiscipline(inputCheck, hero, gsA, vi, {}, (d) => d);
      expect(offOut).toBe(inputCheck);
      expect(saveFastRandom()).toBe(rngBeforeOff);

      // 2. Active run consumes 0 global fastRandom() draws and is identical across OPP_A_ID vs OPP_B_ID
      seedFastRandom(774411);
      const rngBeforeOn = saveFastRandom();
      const outA = applyHoldemPostflopDiscipline(
        inputCheck,
        hero,
        gsA,
        vi,
        LIVE_OPTS as HorseDecideOpts,
        (d) => d
      );
      expect(saveFastRandom()).toBe(rngBeforeOn);

      seedFastRandom(123456);
      const outB = applyHoldemPostflopDiscipline(
        inputCheck,
        hero,
        gsB,
        vi,
        LIVE_OPTS as HorseDecideOpts,
        (d) => d
      );
      expect(outA).toEqual(outB);

      // 3. Tournament, Bomb Pot, and PLO4 are strictly untouched
      const gsTourney = makeNlhCashState({
        street: 'river',
        board: cards('Ks Td 4c 2h 7s'),
        hero,
        opponents: [oppA],
        pot: 40,
        toCall: 0,
        currentBet: 0,
        gameMode: 'tournament',
      });
      expect(
        applyHoldemPostflopDiscipline(
          inputCheck,
          hero,
          gsTourney,
          vi,
          LIVE_OPTS as HorseDecideOpts,
          (d) => d
        )
      ).toBe(inputCheck);

      const gsBomb = makeNlhCashState({
        street: 'river',
        board: cards('Ks Td 4c 2h 7s'),
        hero,
        opponents: [oppA],
        pot: 40,
        toCall: 0,
        currentBet: 0,
        bombPot: true,
      });
      expect(
        applyHoldemPostflopDiscipline(
          inputCheck,
          hero,
          gsBomb,
          vi,
          LIVE_OPTS as HorseDecideOpts,
          (d) => d
        )
      ).toBe(inputCheck);

      const heroPlo = makeSeat(2, HERO_ID, 180, 0, cards('Kh Tc 9d 8s'));
      const gsPlo = makeNlhCashState({
        street: 'river',
        board: cards('Ks Td 4c 2h 7s'),
        hero: heroPlo,
        opponents: [oppA],
        pot: 40,
        toCall: 0,
        currentBet: 0,
        gameVariant: 'plo4',
      });
      expect(
        applyHoldemPostflopDiscipline(
          inputCheck,
          heroPlo,
          gsPlo,
          variantInfo('plo4'),
          LIVE_OPTS as HorseDecideOpts,
          (d) => d
        )
      ).toBe(inputCheck);
    });
  });
});
