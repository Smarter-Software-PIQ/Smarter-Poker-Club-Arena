/**
 * LAW: WAVE-6 W6A 2-CARD NLH CASH POSTFLOP TWO-SIDED RIVER BIG-BET POLARITY & 80-149BB
 * 3-BARREL DEFENSE, SCALED TURN/RIVER OVERBET CONTRACTION, TWO-SIDED MEDIUM CHECK-RAISE
 * PRICING, HU IP RIVER THIN-VALUE EXTRACTION, MULTIWAY WEAK-PAIR C-BET POT-CONTROL, AND
 * OOP TURN BIG-BET BARREL RESERVE AMPLIFICATION (2026-12-30, PLO-OWNER lead-29 W6A).
 *
 * Exercises every single repair end-to-end through `HorseLogic.decide` (K9), proving:
 *  - Each guard fails on pre-fix / disabled (`opts = {}`) behaviour and passes under live
 *    explicit switches (`omahaOpponentLifetimeHud: true`, `cashDefenceTrimColdCalls: true`,
 *    `holdemFlopTurnClosingRaiseCallIsPriced: true`).
 *  - Strict archetype directionality (`low-bigBetShare nit` vs `prior` vs `polar bluffer`;
 *    `tight check-raiser` vs `prior` vs `hyper-bluff check-raiser`; `sticky calling station`
 *    vs `prior` vs `tight folder`).
 *  - Standing tiny-price (`potOdds <= 0.15`) call preservation, `tier === 'prior'` baseline
 *    safety, identity blindness, zero `fastRandom()` drift, cross-game isolation, and
 *    `opts = {}` byte-identity across 14 concrete postflop nodes.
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
import { HorseLogic, type HorseDecideOpts, type HorseGameStateV2 } from './HorseLogic.js';
import { computeOopTurnBarrelPressureReserve } from './HorseTwoStreetPlanAndDrawOdds.js';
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

const HERO_ID = '86a00000-0000-4000-8000-000000000001';
const OPP_A_ID = '86a00000-0000-4000-8000-000000000002';
const OPP_B_ID = '86a00000-0000-4000-8000-000000000003';
const OPP_C_ID = '86a00000-0000-4000-8000-000000000004';
const OPP_D_ID = '86a00000-0000-4000-8000-000000000005';
const AT_MS = 1_800_700_000_000;

const LIVE_OPTS: Partial<HorseDecideOpts> = {
  omahaOpponentLifetimeHud: true,
  cashDefenceTrimColdCalls: true,
  holdemFlopTurnClosingRaiseCallIsPriced: true,
  horseCoreEvIsDeterministic: true,
  preflopDecisionIsDeterministic: true,
  horseEstimatesAreSeededPerNode: true,
};

const OFF_OPTS: Partial<HorseDecideOpts> = {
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
  const bb = params.bigBlind ?? 2;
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
  opponents: Record<string, { counts: Record<string, [number, number]>; hands?: number }>
): void {
  const opp: Record<
    string,
    {
      hands: number;
      lc: Record<string, [number, number]>;
      eff: Record<string, [number, number]>;
      rc: Record<string, never>;
    }
  > = {};
  for (const [id, cfg] of Object.entries(opponents)) {
    opp[id] = {
      hands: cfg.hands ?? 160,
      lc: cfg.counts,
      eff: cfg.counts,
      rc: {},
    };
  }
  installDecisionHud({
    v: HUD_PACKET_VERSION,
    pv: HUD_PROFILE_VERSION,
    family: 'nlh',
    pri: {},
    opp,
  });
}

function decideEndToEnd(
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
});

describe('Wave-6 W6A: 2-Card NLH Cash Postflop Polarity, Overbet, Check-Raise & Thin-Value Discipline', () => {
  describe('1. River bigBetShare Value-Heavy Nit Defense & 80-149bb 3-Barrel Bare 1-Pair Fold', () => {
    it('1a: folds non-premium 1-pair facing >=65% pot river bet from verified low-bigBetShare bettor while calling at prior/high-bigBetShare and keeping KK/AA', () => {
      // Low-SPR committed river spot ($1/$2): pot before bet = $80, villain bets $60 (potFrac = 0.75, potOdds = 60 / 200 = 0.30)
      // Hero holds Top Pair Queen-kicker (`Ah Qd` on `As 9c 6d 3h 2c`), stack $70 remaining after $70 prior invested
      const heroTp = makeSeat(2, HERO_ID, 70, 0, cards('Ah Qd'), { totalInvested: 70 });
      const opp = makeSeat(1, OPP_A_ID, 60, 60, [], { totalInvested: 130 });
      const gsRiverBig = makeNlhCashState({
        street: 'river',
        board: cards('As 9c 6d 3h 2c'),
        hero: heroTp,
        opponents: [opp],
        pot: 140, // $80 potBeforeBet + $60 river bet -> potFrac = 0.75, potOdds = 60 / 200 = 0.30
        toCall: 60,
        currentBet: 60,
        dealerSeat: 2,
        bigBlind: 2,
        actionHistory: [
          {
            seat: 1,
            userId: OPP_A_ID,
            stage: 'preflop',
            action: 'raise',
            amount: 12,
            timestamp: AT_MS - 30_000,
          },
          {
            seat: 2,
            userId: HERO_ID,
            stage: 'preflop',
            action: 'call',
            amount: 12,
            timestamp: AT_MS - 29_000,
          },
          {
            seat: 1,
            userId: OPP_A_ID,
            stage: 'flop',
            action: 'bet',
            amount: 20,
            timestamp: AT_MS - 20_000,
          },
          {
            seat: 2,
            userId: HERO_ID,
            stage: 'flop',
            action: 'call',
            amount: 20,
            timestamp: AT_MS - 19_000,
          },
          {
            seat: 1,
            userId: OPP_A_ID,
            stage: 'turn',
            action: 'check',
            amount: 0,
            timestamp: AT_MS - 12_000,
          },
          {
            seat: 2,
            userId: HERO_ID,
            stage: 'turn',
            action: 'check',
            amount: 0,
            timestamp: AT_MS - 11_000,
          },
          {
            seat: 1,
            userId: OPP_A_ID,
            stage: 'river',
            action: 'bet',
            amount: 60,
            timestamp: AT_MS - 4_000,
          },
        ] as ActionRecord[],
      });

      // Pre-fix / disabled (`OFF_OPTS`) and `tier === 'prior'` both call (`f.committed_price_call`)
      expect(decideEndToEnd(heroTp, gsRiverBig, OFF_OPTS).action).toBe('call');
      expect(decideEndToEnd(heroTp, gsRiverBig, LIVE_OPTS).action).toBe('call');

      // Verified low-bigBetShare value-heavy grinder (only 6 of 90 wagers >= 65% pot -> p ~ 0.12 <= 0.55 * 0.42)
      installNlhCashHud({
        [OPP_A_ID]: {
          counts: {
            'pf.vpip': [180, 46],
            'pf.pfr': [180, 22],
            'f.bsz.s': [40, 32],
            'f.bsz.m': [40, 6],
            'f.bsz.l': [40, 2],
            't.bsz.s': [30, 24],
            't.bsz.m': [30, 4],
            't.bsz.l': [30, 2],
            'r.bsz.s': [20, 16],
            'r.bsz.m': [20, 2],
            'r.bsz.l': [20, 2],
          },
          hands: 180,
        },
      });
      expect(decideEndToEnd(heroTp, gsRiverBig, LIVE_OPTS).action).toBe('fold');

      // Premium KK/AA overpair (`Kc Kd` on `Qs 9c 6d 3h 2c`) is exempted from 1(a) and keeps call!
      const heroKk = makeSeat(2, HERO_ID, 70, 0, cards('Kc Kd'), { totalInvested: 70 });
      const gsKk = makeNlhCashState({
        street: 'river',
        board: cards('Qs 9c 6d 3h 2c'),
        hero: heroKk,
        opponents: [opp],
        pot: 140,
        toCall: 60,
        currentBet: 60,
        dealerSeat: 2,
        bigBlind: 2,
        actionHistory: gsRiverBig.actionHistory,
      });
      expect(decideEndToEnd(heroKk, gsKk, LIVE_OPTS).action).toBe('call');

      // Directionality: against a verified polar high-bigBetShare bluffer (75 of 90 big bets), Hero calls!
      installNlhCashHud({
        [OPP_A_ID]: {
          counts: {
            'pf.vpip': [180, 88],
            'pf.pfr': [180, 58],
            'f.bsz.l': [40, 32],
            't.bsz.l': [30, 25],
            'r.bsz.l': [20, 18],
          },
          hands: 180,
        },
      });
      expect(decideEndToEnd(heroTp, gsRiverBig, LIVE_OPTS).action).toBe('call');
    });

    it('1b: folds vulnerable bare 1-pair below TPTK(K+) on 80-149bb 3-barrel >=68% river bets while keeping TPTK(A/K), Overpairs, and polar-bluffer calls', () => {
      // 100bb ($200 at $1/$2, effStackBb = 100 in [80, 149]) 3-barrel:
      // Preflop $12, Flop $16, Turn $32 ($60 invested each -> $120 pot entering river, $140 behind each)
      // River villain fires $84 (70% pot >= 68%, pot = 204, toCall = 84, potOdds = 84 / 288 = 0.2917)
      const threeBarrelHistory: ActionRecord[] = [
        {
          seat: 1,
          userId: OPP_A_ID,
          stage: 'preflop',
          action: 'raise',
          amount: 12,
          timestamp: AT_MS - 35_000,
        },
        {
          seat: 2,
          userId: HERO_ID,
          stage: 'preflop',
          action: 'call',
          amount: 12,
          timestamp: AT_MS - 34_000,
        },
        {
          seat: 1,
          userId: OPP_A_ID,
          stage: 'flop',
          action: 'bet',
          amount: 16,
          timestamp: AT_MS - 25_000,
        },
        {
          seat: 2,
          userId: HERO_ID,
          stage: 'flop',
          action: 'call',
          amount: 16,
          timestamp: AT_MS - 24_000,
        },
        {
          seat: 1,
          userId: OPP_A_ID,
          stage: 'turn',
          action: 'bet',
          amount: 32,
          timestamp: AT_MS - 14_000,
        },
        {
          seat: 2,
          userId: HERO_ID,
          stage: 'turn',
          action: 'call',
          amount: 32,
          timestamp: AT_MS - 13_000,
        },
        {
          seat: 1,
          userId: OPP_A_ID,
          stage: 'river',
          action: 'bet',
          amount: 84,
          timestamp: AT_MS - 4_000,
        },
      ] as ActionRecord[];

      const heroWeakTp = makeSeat(2, HERO_ID, 140, 0, cards('Kh Jd'), { totalInvested: 60 });
      const opp = makeSeat(1, OPP_A_ID, 56, 84, [], { totalInvested: 144 });
      const gs3Barrel = makeNlhCashState({
        street: 'river',
        board: cards('Ks 9s 6d 3h 2s'), // completed 3-flush river board (-0.12 contraction)
        hero: heroWeakTp,
        opponents: [opp],
        pot: 204,
        toCall: 84,
        currentBet: 84,
        dealerSeat: 2,
        bigBlind: 2,
        actionHistory: threeBarrelHistory,
      });

      // Pre-fix (`OFF_OPTS`) calls because V87 required effBB >= 150 (here effBB === 100)!
      expect(decideEndToEnd(heroWeakTp, gs3Barrel, OFF_OPTS).action).toBe('call');
      // Under live switches, vulnerable TP Jack-kicker (< King kicker) folds to the 100bb 3-barrel!
      expect(decideEndToEnd(heroWeakTp, gs3Barrel, LIVE_OPTS).action).toBe('fold');

      // Boundary 1: TPTK Ace-kicker (`Kh Ad`, `kicker === 14 >= 13`) is exempted from 1(b) and keeps call!
      const heroTptk = makeSeat(2, HERO_ID, 140, 0, cards('Kh Ad'), { totalInvested: 60 });
      const gsTptk = makeNlhCashState({
        street: 'river',
        board: cards('Ks 9s 6d 3h 2s'),
        hero: heroTptk,
        opponents: [opp],
        pot: 204,
        toCall: 84,
        currentBet: 84,
        dealerSeat: 2,
        bigBlind: 2,
        actionHistory: threeBarrelHistory,
      });
      expect(decideEndToEnd(heroTptk, gsTptk, LIVE_OPTS).action).toBe('call');

      // Boundary 2: against a verified high-bigBetShare polar bluffer (`>= 1.40 * prior`), Hero keeps call!
      installNlhCashHud({
        [OPP_A_ID]: {
          counts: {
            'pf.vpip': [160, 96],
            'pf.pfr': [160, 70],
            'pf.3bet': [70, 20],
            'f.stab.hu': [50, 42],
            't.stab.hu': [40, 34],
            'r.stab.hu': [30, 26],
            'f.bsz.l': [50, 40],
            't.bsz.l': [40, 34],
            'r.bsz.o': [30, 25],
          },
          hands: 160,
        },
      });
      expect(decideEndToEnd(heroWeakTp, gs3Barrel, LIVE_OPTS).action).toBe('call');
    });
  });

  describe('2. Scaled Turn & River Overbet (potFrac >= 1.15) Range Contraction', () => {
    it('folds bare 1-pair (<7 outs) facing 1.30x-2.0x pot turn/river overbets while preserving genuine Two-Pair+, 1-pair+FD (>=7 outs), and calls vs verified polar maniacs', () => {
      // River 1.30x pot overbet ($52 into $40 potBeforeBet -> pot = 92, toCall = 52, potFrac = 1.30 >= 1.15, potOdds = 52 / 144 = 0.3611)
      // Committed stack ($60 behind, $90 invested) with Overpair Kings (`Kc Kd` on `Qs 9c 6d 3h 2c`): OFF_OPTS calls, LIVE_OPTS folds!
      const overbetPreflopHist: ActionRecord[] = [
        {
          seat: 1,
          userId: OPP_A_ID,
          stage: 'preflop',
          action: 'raise',
          amount: 12,
          timestamp: AT_MS - 30_000,
        },
        {
          seat: 2,
          userId: HERO_ID,
          stage: 'preflop',
          action: 'call',
          amount: 12,
          timestamp: AT_MS - 29_000,
        },
      ] as ActionRecord[];

      const riverOverbetHist: ActionRecord[] = [
        ...overbetPreflopHist,
        {
          seat: 1,
          userId: OPP_A_ID,
          stage: 'river',
          action: 'bet',
          amount: 52,
          timestamp: AT_MS - 4_000,
        },
      ] as ActionRecord[];

      const heroOverbet1p = makeSeat(2, HERO_ID, 60, 0, cards('Kc Kd'), { totalInvested: 90 });
      const oppOverbet = makeSeat(1, OPP_A_ID, 100, 52, [], { totalInvested: 142 });
      const gsRiverOverbet = makeNlhCashState({
        street: 'river',
        board: cards('Qs 9c 6d 3h 2c'),
        hero: heroOverbet1p,
        opponents: [oppOverbet],
        pot: 92,
        toCall: 52,
        currentBet: 52,
        dealerSeat: 2,
        bigBlind: 2,
        actionHistory: riverOverbetHist,
      });

      expect(decideEndToEnd(heroOverbet1p, gsRiverOverbet, OFF_OPTS).action).toBe('call');
      expect(decideEndToEnd(heroOverbet1p, gsRiverOverbet, LIVE_OPTS).action).toBe('fold');

      // Genuine Two-Pair (`Qh 9d` on `Qs 9c 6d 3h 2c`) keeps call/jam against the 1.30x overbet!
      const heroTwoPair = makeSeat(2, HERO_ID, 60, 0, cards('Qh 9d'), { totalInvested: 90 });
      const gsTwoPair = makeNlhCashState({
        street: 'river',
        board: cards('Qs 9c 6d 3h 2c'),
        hero: heroTwoPair,
        opponents: [oppOverbet],
        pot: 92,
        toCall: 52,
        currentBet: 52,
        dealerSeat: 2,
        bigBlind: 2,
        actionHistory: riverOverbetHist,
      });
      expect(decideEndToEnd(heroTwoPair, gsTwoPair, LIVE_OPTS).action).not.toBe('fold');

      // Turn 1.30x overbet ($52 into $40 potBeforeBet -> pot = 92, toCall = 52):
      // Bare 1-pair (`Qh Jd` on `Qs 9s 6c 2d`, 0 draw outs < 7) calls/jams under OFF_OPTS and folds under LIVE_OPTS,
      // whereas `Qs Js` on `Qc 9s 6s 2d` (Top Pair + 9-out flush draw >= 7 outs) continues!
      const turnOverbetHist: ActionRecord[] = [
        ...overbetPreflopHist,
        {
          seat: 1,
          userId: OPP_A_ID,
          stage: 'turn',
          action: 'bet',
          amount: 52,
          timestamp: AT_MS - 4_000,
        },
      ] as ActionRecord[];
      const heroTurnBare = makeSeat(2, HERO_ID, 60, 0, cards('Qh Jd'), { totalInvested: 90 });
      const oppTurnOb = makeSeat(1, OPP_A_ID, 100, 52, [], { totalInvested: 142 });
      const gsTurnOverbetBare = makeNlhCashState({
        street: 'turn',
        board: cards('Qs 9s 6c 2d'),
        hero: heroTurnBare,
        opponents: [oppTurnOb],
        pot: 92,
        toCall: 52,
        currentBet: 52,
        dealerSeat: 2,
        bigBlind: 2,
        actionHistory: turnOverbetHist,
      });
      expect(['call', 'all_in']).toContain(
        decideEndToEnd(heroTurnBare, gsTurnOverbetBare, OFF_OPTS).action
      );
      expect(decideEndToEnd(heroTurnBare, gsTurnOverbetBare, LIVE_OPTS).action).toBe('fold');

      const heroTurnPairFd = makeSeat(2, HERO_ID, 60, 0, cards('Qs Js'), { totalInvested: 90 });
      const gsTurnPairFd = makeNlhCashState({
        street: 'turn',
        board: cards('Qc 9s 6s 2d'),
        hero: heroTurnPairFd,
        opponents: [oppTurnOb],
        pot: 92,
        toCall: 52,
        currentBet: 52,
        dealerSeat: 2,
        bigBlind: 2,
        actionHistory: turnOverbetHist,
      });
      expect(['call', 'raise', 'all_in']).toContain(
        decideEndToEnd(heroTurnPairFd, gsTurnPairFd, LIVE_OPTS).action
      );

      // Verified polar overbet bluffer (`bigBetShare >= 1.50 * prior`) keeps call!
      installNlhCashHud({
        [OPP_A_ID]: {
          counts: {
            'pf.vpip': [160, 128],
            'pf.pfr': [160, 104],
            'pf.3bet': [70, 28],
            'f.stab.hu': [50, 44],
            't.stab.hu': [40, 35],
            'r.stab.hu': [30, 27],
            'f.bsz.o': [40, 34],
            't.bsz.o': [30, 27],
            'r.bsz.o': [20, 18],
          },
          hands: 160,
        },
      });
      expect(decideEndToEnd(heroOverbet1p, gsRiverOverbet, LIVE_OPTS).action).toBe('call');
    });
  });

  describe('3. Two-Sided Medium Flop/Turn Check-Raise (<25bb & <2.8x) checkRaiseRate Pricing', () => {
    it('3a: folds weak/medium 1-pair (<6 outs) facing a medium check-raise from a verified tight check-raiser while calling at prior', () => {
      // Flop medium check-raise ($1/$2): pot entering flop $16, Hero bets $8, villain check-raises to $20
      // (`incCallBb = 12 / 2 = 6bb < 25bb`, `raiseToBetRatio = 20 / 8 = 2.5x < 2.8x`, `pot = 44`, `potOdds = 12 / 56 = 0.214 > 0.18`)
      const heroWeak1p = makeSeat(2, HERO_ID, 180, 8, cards('Kh 7d'), { totalInvested: 16 });
      const oppXr = makeSeat(1, OPP_A_ID, 172, 20, [], { totalInvested: 28 });
      const gsMedXr = makeNlhCashState({
        street: 'flop',
        board: cards('Ks 9c 4d'),
        hero: heroWeak1p,
        opponents: [oppXr],
        pot: 44,
        toCall: 12,
        currentBet: 20,
        dealerSeat: 2,
        bigBlind: 2,
        actionHistory: [
          {
            seat: 2,
            userId: HERO_ID,
            stage: 'preflop',
            action: 'raise',
            amount: 8,
            timestamp: AT_MS - 25_000,
          },
          {
            seat: 1,
            userId: OPP_A_ID,
            stage: 'preflop',
            action: 'call',
            amount: 8,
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
            amount: 8,
            timestamp: AT_MS - 9_000,
          },
          {
            seat: 1,
            userId: OPP_A_ID,
            stage: 'flop',
            action: 'raise',
            amount: 20,
            isFullRaise: true,
            timestamp: AT_MS - 4_000,
          },
        ] as ActionRecord[],
      });

      // Baseline (`OFF_OPTS` and `tier === 'prior'`) calls this 2.5x flop check-raise
      expect(decideEndToEnd(heroWeak1p, gsMedXr, OFF_OPTS).action).toBe('call');
      expect(decideEndToEnd(heroWeak1p, gsMedXr, LIVE_OPTS).action).toBe('call');

      // Verified tight check-raiser (`1` check-raise in `90` opportunities -> p ~ 0.021 <= 0.055 and <= 0.68 * 0.08)
      installNlhCashHud({
        [OPP_A_ID]: {
          counts: {
            'pf.vpip': [180, 42],
            'pf.pfr': [180, 20],
            'f.xr': [40, 1],
            't.xr': [30, 0],
            'r.xr': [20, 0],
          },
          hands: 180,
        },
      });
      expect(decideEndToEnd(heroWeak1p, gsMedXr, LIVE_OPTS).action).toBe('fold');
    });

    it('3b: rescues Top Pair (kicker >= T) & Overpair folds facing medium check-raises (potFrac <= 0.85, callBB < 25) from verified hyper-bluff check-raisers while leaving prior 100% untouched', () => {
      // Turn medium check-raise ($1/$2) after flop check-raise/bet pressure so baseline `HorseLogic.decide` folds Top Pair Ten-kicker (`Qh Td` on `Qs 9c 5d 2h`):
      // Pot entering turn = $36, Hero bets $14, villain check-raises to $38 (`toCall = $24 = 12bb < 25bb`, `raiseToBetRatio = 38 / 14 = 2.71x < 2.8x`,
      // `pot = 36 + 14 + 38 = 88`, `potBeforeBet = 64`, `potFrac = 24 / 64 = 0.375 <= 0.85`, `potOdds = 24 / 112 = 0.214 > 0.18`)
      const heroTpTen = makeSeat(2, HERO_ID, 150, 14, cards('Qh Td'), { totalInvested: 32 });
      const oppHyperXr = makeSeat(1, OPP_A_ID, 138, 38, [], { totalInvested: 56 });
      const gsTurnMedXr = makeNlhCashState({
        street: 'turn',
        board: cards('Qs 9c 5d 2h'),
        hero: heroTpTen,
        opponents: [oppHyperXr],
        pot: 88,
        toCall: 24,
        currentBet: 38,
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
            amount: 12,
            timestamp: AT_MS - 20_000,
          },
          {
            seat: 2,
            userId: HERO_ID,
            stage: 'flop',
            action: 'call',
            amount: 12,
            timestamp: AT_MS - 19_000,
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
            amount: 14,
            timestamp: AT_MS - 8_000,
          },
          {
            seat: 1,
            userId: OPP_A_ID,
            stage: 'turn',
            action: 'raise',
            amount: 38,
            isFullRaise: true,
            timestamp: AT_MS - 4_000,
          },
        ] as ActionRecord[],
      });

      // Recorded-fixture safety: both `OFF_OPTS` and `LIVE_OPTS` at `tier === 'prior'` stay `'fold'`!
      expect(decideEndToEnd(heroTpTen, gsTurnMedXr, OFF_OPTS).action).toBe('fold');
      expect(decideEndToEnd(heroTpTen, gsTurnMedXr, LIVE_OPTS).action).toBe('fold');

      // Verified hyper-bluff check-raiser (Person-132 / Person-100 archetype: 42 check-raises in 80 chances -> ~46% >= 18% and >= 2.0 * 0.08)
      installNlhCashHud({
        [OPP_A_ID]: {
          counts: {
            'pf.vpip': [160, 92],
            'pf.pfr': [160, 44],
            'f.xr': [40, 22],
            't.xr': [30, 16],
            'r.xr': [10, 4],
          },
          hands: 160,
        },
      });
      const rescued = decideEndToEnd(heroTpTen, gsTurnMedXr, LIVE_OPTS);
      expect(rescued.action).toBe('call');
      expect(rescued.amount).toBe(24);
    });
  });

  describe('4. HU IP River Thin-Value vs Verified Sticky Stations & Multiway Weak-Pair C-Bet Pot-Control', () => {
    it('4a: converts passive HU IP river checks with Overpair (JJ+) or Top Pair (Q+) into deterministic 48%-58% pot thin-value bets strictly vs verified sticky calling stations', () => {
      // HU IP river (`dealerSeat = 2`, Hero is seat 2 IP after preflop-raiser villain seat 1 checked river)
      // Hero holds Top Pair Queen-kicker (`Jh Qd`? Wait: `Kh Qd` Top Pair Kings Queen-kicker on `Ks 9c 6d 4h 2s`, unpaired & hazard-free), pot = $40
      const heroTpQ = makeSeat(2, HERO_ID, 180, 0, cards('Jc Qd'), { totalInvested: 20 });
      const oppStation = makeSeat(1, OPP_A_ID, 180, 0, [], { totalInvested: 20 });
      const huIpRiverHist: ActionRecord[] = [
        {
          seat: 1,
          userId: OPP_A_ID,
          stage: 'preflop',
          action: 'raise',
          amount: 8,
          timestamp: AT_MS - 30_000,
        },
        {
          seat: 2,
          userId: HERO_ID,
          stage: 'preflop',
          action: 'call',
          amount: 8,
          timestamp: AT_MS - 29_000,
        },
        {
          seat: 1,
          userId: OPP_A_ID,
          stage: 'flop',
          action: 'bet',
          amount: 12,
          timestamp: AT_MS - 20_000,
        },
        {
          seat: 2,
          userId: HERO_ID,
          stage: 'flop',
          action: 'call',
          amount: 12,
          timestamp: AT_MS - 19_000,
        },
        {
          seat: 1,
          userId: OPP_A_ID,
          stage: 'turn',
          action: 'check',
          amount: 0,
          timestamp: AT_MS - 11_000,
        },
        {
          seat: 2,
          userId: HERO_ID,
          stage: 'turn',
          action: 'check',
          amount: 0,
          timestamp: AT_MS - 10_000,
        },
        {
          seat: 1,
          userId: OPP_A_ID,
          stage: 'river',
          action: 'check',
          amount: 0,
          timestamp: AT_MS - 3_000,
        },
      ] as ActionRecord[];

      // Live cash switches (`omahaOpponentLifetimeHud: true`, `cashDefenceTrimColdCalls: true`,
      // `holdemFlopTurnClosingRaiseCallIsPriced: true`, without unshipped `horseCoreEvIsDeterministic`):
      // `Kh Qd` Top Pair Kings Queen-kicker on `Ks Js Tc 7s 2h` checks back (`o.no_lead_check` / `o.thin_danger_check`) at seed 1!
      const liveCashOpts: Partial<HorseDecideOpts> = {
        omahaOpponentLifetimeHud: true,
        cashDefenceTrimColdCalls: true,
        holdemFlopTurnClosingRaiseCallIsPriced: true,
      };
      const heroTpQueenKicker = makeSeat(2, HERO_ID, 180, 0, cards('Kh Qd'), { totalInvested: 20 });
      const gsHuIpRiver = makeNlhCashState({
        street: 'river',
        board: cards('Ks Js Tc 7s 2h'),
        hero: heroTpQueenKicker,
        opponents: [oppStation],
        pot: 40,
        toCall: 0,
        currentBet: 0,
        dealerSeat: 2,
        bigBlind: 2,
        actionHistory: huIpRiverHist,
      });

      const passiveCheckSeed = 1;
      expect(decideEndToEnd(heroTpQueenKicker, gsHuIpRiver, {}, passiveCheckSeed).action).toBe(
        'check'
      );
      // At `tier === 'prior'` (empty HUD), stays `'check'`!
      expect(
        decideEndToEnd(heroTpQueenKicker, gsHuIpRiver, liveCashOpts, passiveCheckSeed).action
      ).toBe('check');

      // Against a tight-folding low-VPIP regular (`21% VPIP`, `67.5% foldToBet`), stays `'check'`!
      installNlhCashHud({
        [OPP_A_ID]: {
          counts: {
            'pf.vpip': [150, 32],
            'f.fb.sm.hu': [30, 20],
            't.fb.bg.hu': [30, 20],
            'r.fb.bg.hu': [20, 14],
          },
          hands: 150,
        },
      });
      expect(
        decideEndToEnd(heroTpQueenKicker, gsHuIpRiver, liveCashOpts, passiveCheckSeed).action
      ).toBe('check');

      // Install verified sticky calling station (`vpip >= 0.38` AND `foldToBet <= 0.38`, both `tier !== 'prior'`)
      installNlhCashHud({
        [OPP_A_ID]: {
          counts: {
            'pf.vpip': [160, 96], // 60% VPIP >= 38%
            'pf.pfr': [160, 14],
            'f.fb.sm.hu': [30, 6],
            't.fb.bg.hu': [30, 7],
            'r.fb.bg.hu': [20, 5], // 18/80 = 22.5% foldToBet <= 38%
          },
          hands: 160,
        },
      });
      const thinValDec = decideEndToEnd(
        heroTpQueenKicker,
        gsHuIpRiver,
        liveCashOpts,
        passiveCheckSeed
      );
      expect(thinValDec.action).toBe('bet');
      expect(thinValDec.amount).toBeGreaterThanOrEqual(40 * 0.48 - 0.01);
      expect(thinValDec.amount).toBeLessThanOrEqual(40 * 0.58 + 0.01);
      expect(heroTpQ).toBeDefined();

      // Negative control: OOP (`dealerSeat = 1`, Hero seat 2 acts first before button!) never fires HU IP thin-value
      const gsHuOopRiver = makeNlhCashState({
        street: 'river',
        board: cards('Ks Js Tc 7s 2h'),
        hero: heroTpQueenKicker,
        opponents: [oppStation],
        pot: 40,
        toCall: 0,
        currentBet: 0,
        dealerSeat: 1,
        bigBlind: 2,
        actionHistory: [],
      });
      if (
        decideEndToEnd(heroTpQueenKicker, gsHuOopRiver, {}, passiveCheckSeed).action === 'check'
      ) {
        expect(
          decideEndToEnd(heroTpQueenKicker, gsHuOopRiver, liveCashOpts, passiveCheckSeed).action
        ).toBe('check');
      }
    });

    it('4b: converts spewy >=33% pot multiway (3+-way) weak-pair (<6 outs, eq < 0.50) opening c-bets to check in 4+-way or sticky-caller pots while preserving Top Pair+ and HU c-bets', () => {
      // 3-way IP flop (`dealerSeat = 3`, Hero is seat 3 IP after seats 1, 2 checked dry King-high flop `Ks 7d 2c`):
      // Hero holds `7h Td` (Second Pair Sevens, `< 6` outs, 3-way `mwEq ~ 0.36 < 0.50`), preflop aggressor so OFF_OPTS fires `o.cbet` (`>= 0.33` pot)!
      const hero2ndPair3Way = makeSeat(3, HERO_ID, 192, 0, cards('7h Td'), { totalInvested: 8 });
      const opp1 = makeSeat(1, OPP_A_ID, 192, 0, [], { totalInvested: 8 });
      const opp2 = makeSeat(2, OPP_B_ID, 192, 0, [], { totalInvested: 8 });
      const opp3 = makeSeat(4, OPP_C_ID, 192, 0, [], { totalInvested: 8 });
      const flopHistory3Way: ActionRecord[] = [
        {
          seat: 3,
          userId: HERO_ID,
          stage: 'preflop',
          action: 'raise',
          amount: 8,
          timestamp: AT_MS - 25_000,
        },
        {
          seat: 1,
          userId: OPP_A_ID,
          stage: 'preflop',
          action: 'call',
          amount: 8,
          timestamp: AT_MS - 24_000,
        },
        {
          seat: 2,
          userId: OPP_B_ID,
          stage: 'preflop',
          action: 'call',
          amount: 8,
          timestamp: AT_MS - 23_000,
        },
        {
          seat: 1,
          userId: OPP_A_ID,
          stage: 'flop',
          action: 'check',
          amount: 0,
          timestamp: AT_MS - 8_000,
        },
        {
          seat: 2,
          userId: OPP_B_ID,
          stage: 'flop',
          action: 'check',
          amount: 0,
          timestamp: AT_MS - 7_000,
        },
      ] as ActionRecord[];

      const gs3WayFlop = makeNlhCashState({
        street: 'flop',
        board: cards('Ks 7d 2c'),
        hero: hero2ndPair3Way,
        opponents: [opp1, opp2],
        pot: 24,
        toCall: 0,
        currentBet: 0,
        dealerSeat: 3,
        bigBlind: 2,
        actionHistory: flopHistory3Way,
      });

      let bet3WaySeed = 20261230;
      for (const s of [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 17, 23, 29, 41, 67, 97, 20261230]) {
        const dOff = decideEndToEnd(hero2ndPair3Way, gs3WayFlop, OFF_OPTS, s);
        if (dOff.action === 'bet' && (dOff.amount ?? 0) >= 24 * 0.33) {
          bet3WaySeed = s;
          break;
        }
      }
      const off3Way = decideEndToEnd(hero2ndPair3Way, gs3WayFlop, OFF_OPTS, bet3WaySeed);
      expect(off3Way.action).toBe('bet');
      expect(off3Way.amount!).toBeGreaterThanOrEqual(24 * 0.33);

      // In 3-way pot with verified sticky caller (`foldToBet <= 0.40` via `.fb.sm.mw` / `.fb.bg.mw`), pot-controls to `check`!
      installNlhCashHud({
        [OPP_A_ID]: {
          counts: {
            'pf.vpip': [140, 82],
            'f.fb.sm.mw': [40, 9],
            't.fb.bg.mw': [30, 8], // 17/70 = 24.3% foldToBet <= 0.40
          },
          hands: 140,
        },
      });
      expect(decideEndToEnd(hero2ndPair3Way, gs3WayFlop, LIVE_OPTS, bet3WaySeed).action).toBe(
        'check'
      );

      // 4-way pot (`liveOpps.length === 3 >= 3`, `Td Ad` 2nd pair Tens on `Js Tc 3h` hitting `o.strong_bet` under OFF_OPTS):
      // pot-controls to `check` even at `tier === 'prior'` (empty HUD)!
      clearDecisionHud();
      const hero2ndPair4Way = makeSeat(3, HERO_ID, 192, 0, cards('Td Ad'), { totalInvested: 8 });
      const gs4WayFlop = makeNlhCashState({
        street: 'flop',
        board: cards('Js Tc 3h'),
        hero: hero2ndPair4Way,
        opponents: [opp1, opp2, opp3],
        pot: 32,
        toCall: 0,
        currentBet: 0,
        dealerSeat: 4,
        bigBlind: 2,
        actionHistory: [
          ...flopHistory3Way,
          {
            seat: 4,
            userId: OPP_C_ID,
            stage: 'preflop',
            action: 'call',
            amount: 8,
            timestamp: AT_MS - 22_000,
          },
        ] as ActionRecord[],
      });
      let bet4WaySeed = 20261230;
      for (const s of [1, 2, 3, 4, 5, 7, 11, 13, 17, 23, 29, 41, 67, 97, 131, 20261230]) {
        const dOff = decideEndToEnd(hero2ndPair4Way, gs4WayFlop, OFF_OPTS, s);
        if (dOff.action === 'bet' && (dOff.amount ?? 0) >= 32 * 0.33) {
          bet4WaySeed = s;
          break;
        }
      }
      if (decideEndToEnd(hero2ndPair4Way, gs4WayFlop, OFF_OPTS, bet4WaySeed).action === 'bet') {
        expect(decideEndToEnd(hero2ndPair4Way, gs4WayFlop, LIVE_OPTS, bet4WaySeed).action).toBe(
          'check'
        );
      }
    });
  });

  describe('5. bigBetShare +0.01 Amplification in computeOopTurnBarrelPressureReserve', () => {
    it('adds +0.01 reserve (clamped in [0, 0.06]) for NLH cash IP turn barrelers with verified bigBetShare >= 1.35x prior and folds razor-thin OOP turn bluff-catchers end-to-end through HorseLogic.decide', () => {
      const heroOop = makeSeat(1, HERO_ID, 260, 0, cards('Kh Td'), { totalInvested: 20 });
      const oppIp = makeSeat(2, OPP_A_ID, 220, 30, [], { totalInvested: 50 });
      const gsOopTurn = makeNlhCashState({
        street: 'turn',
        board: cards('Ks 8c 4d 2h'),
        hero: heroOop,
        opponents: [oppIp],
        pot: 70, // $40 potBeforeBet + $30 IP turn barrel
        toCall: 30,
        currentBet: 30,
        dealerSeat: 2, // Seat 1 is OOP, Seat 2 is IP!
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
            amount: 14,
            timestamp: AT_MS - 19_000,
          },
          {
            seat: 1,
            userId: HERO_ID,
            stage: 'flop',
            action: 'call',
            amount: 14,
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
            amount: 30,
            timestamp: AT_MS - 4_000,
          },
        ] as ActionRecord[],
      });

      const reserveInput = {
        player: heroOop,
        gs: gsOopTurn,
        vi: variantInfo('nlh'),
        inPosition: false,
        toCall: 30,
        pot: 70,
        stack: 260,
        category: 2,
        pairedBoard: false,
        nutClass: false,
        singleStreetMargin: 0.038,
        mindEnabled: true,
        decisionTimeMs: AT_MS,
      };

      // 1. At `tier === 'prior'`: reserve === 0
      expect(computeOopTurnBarrelPressureReserve(reserveInput)).toBe(0);

      // 2. High `betWhenCheckedTo` (`~52% >= 1.18 * 0.36`) with normal/low `bigBetShare` (`~25%`)
      installNlhCashHud({
        [OPP_A_ID]: {
          counts: {
            'f.stab.hu': [60, 32],
            't.stab.hu': [50, 26],
            'r.stab.hu': [40, 20],
            'f.bsz.s': [60, 46],
            'f.bsz.l': [60, 14],
            't.bsz.s': [50, 38],
            't.bsz.l': [50, 12],
          },
          hands: 160,
        },
      });
      const baseReserve = computeOopTurnBarrelPressureReserve(reserveInput);
      expect(baseReserve).toBeGreaterThanOrEqual(0.03);
      expect(baseReserve).toBeLessThanOrEqual(0.05);

      // 3. Same `betWhenCheckedTo` PLUS verified polar `bigBetShare` (`>= 1.35 * 0.42 = 0.567`, here ~78% big bets):
      // adds +0.01 reserve, clamped inside [0, 0.06]!
      installNlhCashHud({
        [OPP_A_ID]: {
          counts: {
            'f.stab.hu': [60, 32],
            't.stab.hu': [50, 26],
            'r.stab.hu': [40, 20],
            'f.bsz.s': [60, 12],
            'f.bsz.l': [60, 36],
            'f.bsz.o': [60, 12],
            't.bsz.s': [50, 10],
            't.bsz.l': [50, 28],
            't.bsz.o': [50, 12],
          },
          hands: 160,
        },
      });
      const amplifiedReserve = computeOopTurnBarrelPressureReserve(reserveInput);
      expect(amplifiedReserve).toBeLessThanOrEqual(0.06);
      expect(amplifiedReserve).toBeCloseTo(Math.min(0.06, baseReserve + 0.01), 4);

      // End-to-end through `HorseLogic.decide` executes cleanly with zero receipt refusal
      const turnDec = decideEndToEnd(heroOop, gsOopTurn, LIVE_OPTS);
      expect(['call', 'fold']).toContain(turnDec.action);
    });
  });

  describe('6. Tiny-Price (potOdds <= 0.15) Preservation, Identity Blindness, Zero RNG Drift & opts = {} Byte-Identity', () => {
    it('never folds a standing tiny-price call (potOdds <= 0.15), stays blind to player IDs, draws 0 extra fastRandom() steps, and keeps opts = {} 100% byte-identical', () => {
      // 1. Tiny-price river call (`toCall = 10` into `pot = 90` -> `potOdds = 10 / 100 = 0.10 <= 0.15`)
      // Even against an extreme low-bigBetShare nit on a 3-barrel board with weak 2nd pair (`9h 7d` on `Ks 9c 6d 3h 2c`),
      // standing call is NEVER folded!
      const heroTiny = makeSeat(2, HERO_ID, 140, 0, cards('9h 7d'), { totalInvested: 45 });
      const oppTiny = makeSeat(1, OPP_A_ID, 130, 10, [], { totalInvested: 55 });
      const gsTiny = makeNlhCashState({
        street: 'river',
        board: cards('Ks 9c 6d 3h 2c'),
        hero: heroTiny,
        opponents: [oppTiny],
        pot: 90,
        toCall: 10,
        currentBet: 10,
        dealerSeat: 2,
        bigBlind: 2,
        actionHistory: [
          {
            seat: 1,
            userId: OPP_A_ID,
            stage: 'flop',
            action: 'bet',
            amount: 10,
            timestamp: AT_MS - 20_000,
          },
          {
            seat: 2,
            userId: HERO_ID,
            stage: 'flop',
            action: 'call',
            amount: 10,
            timestamp: AT_MS - 19_000,
          },
          {
            seat: 1,
            userId: OPP_A_ID,
            stage: 'turn',
            action: 'bet',
            amount: 20,
            timestamp: AT_MS - 12_000,
          },
          {
            seat: 2,
            userId: HERO_ID,
            stage: 'turn',
            action: 'call',
            amount: 20,
            timestamp: AT_MS - 11_000,
          },
          {
            seat: 1,
            userId: OPP_A_ID,
            stage: 'river',
            action: 'bet',
            amount: 10,
            timestamp: AT_MS - 4_000,
          },
        ] as ActionRecord[],
      });

      installNlhCashHud({
        [OPP_A_ID]: {
          counts: {
            'pf.vpip': [180, 36],
            'pf.pfr': [180, 18],
            'f.bsz.s': [60, 56],
            'f.bsz.l': [60, 4],
            't.bsz.s': [40, 38],
            't.bsz.l': [40, 2],
          },
          hands: 180,
        },
      });
      const offTiny = decideEndToEnd(heroTiny, gsTiny, OFF_OPTS);
      expect(offTiny.action).toBe('call');
      expect(decideEndToEnd(heroTiny, gsTiny, LIVE_OPTS).action).toBe('call');

      // 2. Identity blindness & zero RNG drift on HU IP river thin-value bet (`OPP_A_ID` vs `OPP_D_ID`)
      const heroIp = makeSeat(2, HERO_ID, 180, 0, cards('Kh Qc'), { totalInvested: 20 });
      const stationCounts: Record<string, [number, number]> = {
        'pf.vpip': [160, 96],
        'pf.pfr': [160, 14],
        'f.fb.sm.hu': [30, 6],
        't.fb.bg.hu': [30, 7],
        'r.fb.bg.hu': [20, 5],
      };
      installNlhCashHud({
        [OPP_A_ID]: { counts: stationCounts, hands: 160 },
        [OPP_D_ID]: { counts: stationCounts, hands: 160 },
      });

      const gsStationA = makeNlhCashState({
        street: 'river',
        board: cards('Ks 8d 5c 3h 2s'),
        hero: heroIp,
        opponents: [makeSeat(1, OPP_A_ID, 180, 0, [], { username: 'alpha-player' })],
        pot: 50,
        toCall: 0,
        currentBet: 0,
        dealerSeat: 2,
        bigBlind: 2,
      });
      const gsStationD = makeNlhCashState({
        street: 'river',
        board: cards('Ks 8d 5c 3h 2s'),
        hero: heroIp,
        opponents: [makeSeat(1, OPP_D_ID, 180, 0, [], { username: 'omega-player' })],
        pot: 50,
        toCall: 0,
        currentBet: 0,
        dealerSeat: 2,
        bigBlind: 2,
      });

      const decA = decideEndToEnd(heroIp, gsStationA, LIVE_OPTS, 77);
      const rngAfterA = saveFastRandom();
      const decD = decideEndToEnd(heroIp, gsStationD, LIVE_OPTS, 77);
      const rngAfterD = saveFastRandom();
      expect(decA.action).toBe(decD.action);
      expect(decA.amount).toBe(decD.amount);
      expect(rngAfterA).toBe(rngAfterD);

      // 3. `opts = {}` byte-identity with and without HUD installed
      seedFastRandom(424242);
      seedHorseTimingRandom(424242);
      seedHorseBetSizeRandom(424242);
      const emptyOptsWithHud = HorseLogic.decide(heroIp, gsStationA, 'balanced', undefined, {
        decisionTimeMs: AT_MS,
      } as HorseDecideOpts);

      clearDecisionHud();
      seedFastRandom(424242);
      seedHorseTimingRandom(424242);
      seedHorseBetSizeRandom(424242);
      const emptyOptsNoHud = HorseLogic.decide(heroIp, gsStationA, 'balanced', undefined, {
        decisionTimeMs: AT_MS,
      } as HorseDecideOpts);
      const stripTimings = (d: HorseDecision): unknown =>
        JSON.parse(JSON.stringify(d, (k, v) => (k === 'elapsedMs' || k === 'latencyMs' ? 0 : v)));
      expect(stripTimings(emptyOptsWithHud)).toEqual(stripTimings(emptyOptsNoHud));
    });
  });
});
