/**
 * LAW: WAVE-8 W8D 2-CARD NLH CASH & LIGHTNING POST-WAVE-5/6 PRECISION UPGRADES
 * (2026-12-31, PLO-OWNER lead-29 W8D).
 *
 * Registry: docs/laws.d/server-src-engine-aNlhCashPostWave6PrecisionDiscipline.md
 *
 * Hardens all 6 post-Wave-5/6 NLH cash forensic upgrades end-to-end through `HorseLogic.decide`
 * across audited Hands #63933564, #63946708, #63731763, #63940609, #63935595, #63945718,
 * #63937722, #63411382, #63933996, #63336543, #63843549, #63445429, #63931678, #63931206,
 * #63932636, #63933026, #63896759, and #63938907:
 *  1. Fix 1: `isLargePostflopRaiseWar` requires `raiseToBetRatio >= 2.2 && potOdds >= 0.22`
 *     alongside `incCallBb >= 25` (#63933564 82% Eq min-click call kept), preserves flop
 *     `Overpair / TopPairGoodKicker+` at `eq >= Math.max(0.64, potOdds + 0.26)` (#63946708),
 *     never folds `eq >= potOdds + 0.30` in 1b/2b, and contracts multiway `>= 45bb` turn
 *     weak-pair raises (#63731763 JT 3rd pair).
 *  2. Fix 2: Intercepts raising `all_in` 5-bet shoves in `raises >= 3` (#63940609 QQ 196bb jam),
 *     forbids sandwiched OOP 4-bet flatting `< KK+` with uncapped original 3-bettor behind,
 *     enforces `>= 40bb` open-shove call bars (`QQ+, AKs` at `>= 65bb`, `JJ+, AKo` at `40-65bb`,
 *     #63935595 99 vs 103bb), and tightens SB (#63933996 5d 6c) & multiway non-BB cold-calls.
 *  3. Fix 3: Rescues HU checked-flop turn probes when `holdemTurnFacingBetAfterCheckedFlopIsPeoplePriced`
 *     is off, rescues HU delayed river probes (`priorStreetCheckedThrough && potFrac <= 0.78`) with
 *     genuine bluff-catchers while unfreezing W5A `33%-62%` river `aggressorExpansion`, and defends
 *     `Overpairs / Strong Top Pair` vs verified open-jam bullies (#63932636 / #63933026).
 *  4. Fix 4: Passes `betToPot` into `holdemSharedDefenderFoldMultiplier` in `holdem_river_people_bluff_bet`,
 *     removes `|| rangeEdge` when `pick.bet.fold < pick.bet.foldBase - 0.015`, forbids `check -> bet`
 *     river bluff conversion with showdown pairs (`cat >= 2 && showdownEq >= 0.20`, #63945718 QQ on
 *     4-diamond & #63937722 55) or blockerless 4-flush/4-straight boards, extends W5C Path A to
 *     counterfeited paired-board `cat === 3` bluffs (#63411382 6d 3d on 5-6-3-T-T), and detects
 *     loose-passive `vpip >= 0.54 && (vpip - pfr) >= 0.32` (`foldToBet === 'prior'`) river stations.
 *  5. Fix 5: Caps `> 0.70` pot `o.monster_bet` (#63933996 KJ 4-way 3-flush paired river) and
 *     `x.low_spr_jam` (#63336543 JJ multiway 3-flush turn), includes paired-board `cat === 3` in
 *     `isTurnWeakPairBelowMiddle`, strips multiway/3-flush raise-war immunity from weak-kicker
 *     board trips (`kicker < T`, #63933996 5d 6c), blocks `f.committed_jam` on `>= 150bb` 3-flush
 *     non-nut 2-pair (#63843549) & trips-on-board underfulls (#63445429), vetoes 3-way weak-pair
 *     check-raises (#63931206 44 on Q-Q-2), and downgrades multiway `< 12`-out semi-bluff raises
 *     facing `>= 65%` pot c-bets (#63931678) to `call`.
 *  6. Fix 6: Runs `holdem_postflop_discipline` after `holdem_river_facing_bet_on_people` so 5.7x pot
 *     4-flush paired-board jams (#63896759) are never un-folded, unlocks `2.6x-3.0x` river value-raises
 *     for multiway Boats/Nut Flushes, single-paired-board Nut Flushes (#63938907 [Ah 7h] vs 1.5% pot),
 *     clean-board Sets, and HU Top Two Pair facing `<= 45%` leads, and adds HU IP `0.45` pot thin value
 *     (`eq >= 0.74`) after turn check-through vs non-trappers (`checkRaiseRate < 0.16`).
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
} from './HorseHoldemPostflopDiscipline.js';
import { applyHoldemPreflopCashDiscipline } from './HorseHoldemPreflopCashDiscipline.js';
import {
  holdemSharedAggressorExpansionOf,
  readHoldemSharedOpponentKnowledge,
} from './HorseHoldemSharedAggressorWidth.js';
import {
  applyHoldemSmallBetAndStationDiscipline,
  hasRelevantFourFlushOrFourStraightBlocker,
} from './HorseHoldemSmallBetAndStationDiscipline.js';
import { HorseLogic, type HorseDecideOpts, type HorseGameStateV2 } from './HorseLogic.js';
import { HorseMind } from './HorseMind.js';
import { horseVariantRulesFor } from './VariantRules.js';
import { horseDecisionReceiptRefusal } from './horseDecision/responseValidation.js';
import { seedHorseTimingRandom } from './horsePublicActionTime.js';
import { seedHorseBetSizeRandom } from './horsePublicBetSize.js';
import {
  HUD_PACKET_VERSION,
  buildHudPacket,
  clearDecisionHud,
  installDecisionHud,
} from './opponentHud/OpponentHud.js';
import {
  HUD_PROFILE_VERSION,
  emptyHudProfile,
  type OpponentHudProfile,
} from './opponentHud/OpponentHudProfile.js';

const SUITS: Record<string, CardSuit> = { c: 'clubs', d: 'diamonds', h: 'hearts', s: 'spades' };
const cards = (spec: string): Card[] =>
  spec
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .map((tok) => ({ rank: tok[0] as CardRank, suit: SUITS[tok[1]!]! }));

const AT_MS = 1_800_900_000_000;
const HERO_ID = '88d00000-0000-4000-8000-000000000001';
const OPP_1_ID = '88d00000-0000-4000-8000-000000000002';
const OPP_2_ID = '88d00000-0000-4000-8000-000000000003';
const OPP_3_ID = '88d00000-0000-4000-8000-000000000004';
const SEAT_IDS = [
  '88d00000-0000-4000-8000-000000000010',
  '88d00000-0000-4000-8000-000000000011',
  '88d00000-0000-4000-8000-000000000012',
  '88d00000-0000-4000-8000-000000000013',
  '88d00000-0000-4000-8000-000000000014',
  '88d00000-0000-4000-8000-000000000015',
  '88d00000-0000-4000-8000-000000000016',
] as const;

const LIVE_OPTS: HorseDecideOpts = {
  omahaOpponentLifetimeHud: true,
  cashDefenceTrimColdCalls: true,
  holdemFlopTurnClosingRaiseCallIsPriced: true,
  holdemRiverBluffIsPricedOnPeople: true,
  holdemTurnBluffIsPricedOnPeople: true,
  holdemRiverFacingBetPriorIsPeopleMeasured: true,
  holdemRiverFullHouseValue: true,
  holdemRiverFullHouseValueIsPriced: true,
  holdemPersonaPostflop: true,
  holdemCallDownExcludesCurrentHand: true,
  holdemCallDownNeedsStyleEvidence: true,
  horseActionTimeIsPublicOnly: true,
  horseCoreEvIsDeterministic: true,
  preflopDecisionIsDeterministic: true,
  horseEstimatesAreSeededPerNode: true,
  vpipFloorLimpOnly: true,
  vpipFloorLimpOnlyTenHandWindow: true,
  lightningVpipFloorLimpOnly: true,
  vpipFloorLimpFoldsToARaise: true,
  decisionTimeMs: AT_MS,
  observeMind: false,
  telemetry: true,
};

const NLH_VI = variantInfo('nlh');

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

function makePostflopState(params: {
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
    bombPot: false,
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

function buildSixMaxPreflop(cfg: {
  heroSeat: number;
  heroCards: string;
  bb?: number;
  depthBB?: number;
  seatDepthBB?: Record<number, number>;
  actions: Array<[seat: number, action: 'fold' | 'call' | 'raise' | 'all_in', to?: number]>;
}): { hero: SeatPlayer; gs: HorseGameStateV2 } {
  const bb = cfg.bb ?? 2;
  const sb = bb / 2;
  const defaultDepth = cfg.depthBB ?? 100;
  const players = [1, 2, 3, 4, 5, 6].map((s) =>
    makeSeat(
      s,
      SEAT_IDS[s]!,
      (cfg.seatDepthBB?.[s] ?? defaultDepth) * bb,
      0,
      s === cfg.heroSeat ? cards(cfg.heroCards) : []
    )
  );
  const at = (s: number) => players[s - 1]!;
  const put = (s: number, totalBet: number) => {
    const p = at(s);
    const maxTotal = p.stack + p.bet;
    const clamped = Math.min(maxTotal, totalBet);
    const add = Math.max(0, clamped - p.bet);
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
  let t = AT_MS - 600;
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
    players: players.map((p) => (p.seat === hero.seat ? { ...p, cards: [] } : p)),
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

function installRawHud(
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
      hands: cfg.hands ?? 180,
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

function installProfileHud(
  userId: string,
  street: 'preflop' | 'flop' | 'turn' | 'river',
  counts: Record<string, [number, number]>,
  hands = 400
): void {
  const p: OpponentHudProfile = emptyHudProfile(userId, 'nlh');
  p.hands = hands;
  p.recAt = AT_MS;
  for (const [k, v] of Object.entries(counts)) {
    p.life[k] = v;
    p.rec[k] = v;
  }
  installDecisionHud(buildHudPacket('nlh', [p], {}, AT_MS, street));
}

function decideE2e(
  hero: SeatPlayer,
  gs: HorseGameStateV2,
  opts: Partial<HorseDecideOpts> = LIVE_OPTS,
  seed = 20261231
): HorseDecision {
  const snapHero = structuredClone(hero);
  const snapGs = structuredClone(gs);
  seedFastRandom(seed);
  seedHorseTimingRandom(seed);
  seedHorseBetSizeRandom(seed);
  const d = HorseLogic.decide(hero, gs, 'balanced', undefined, {
    decisionTimeMs: AT_MS,
    ...opts,
  } as HorseDecideOpts);
  expect(horseDecisionReceiptRefusal(d, 'nlh', { player: snapHero, gameState: snapGs })).toBeNull();
  return d;
}

const legalizeFor = (hero: SeatPlayer, gs: HorseGameStateV2) => (d: HorseDecision) =>
  (
    HorseLogic as unknown as {
      legalize: (
        dec: HorseDecision,
        p: SeatPlayer,
        g: HorseGameStateV2,
        v: typeof NLH_VI
      ) => HorseDecision;
    }
  ).legalize(d, hero, gs, NLH_VI);

beforeAll(() => {
  enableBrainTelemetry();
});

afterEach(() => {
  clearDecisionHud();
  HorseMind.setDecisionScope(null);
  HorseMind.reset();
});

describe('Wave-8 W8D: 2-Card NLH Cash & Lightning Post-Wave-5/6 Precision Upgrades', () => {
  describe('1. Fix 1: Min-Click Raise-War Repair (#63933564), Flop Overpair/TPTK Equity Floor (#63946708), & Multiway >=45bb Turn Raise Contraction (#63731763)', () => {
    it('keeps 82.0% equity AA call vs >=25bb postflop min-click (#63933564) and 76.1% equity KK call vs 2.8x flop raise (#63946708), while folding 3rd-pair JT vs multiway >=45bb turn raise (#63731763)', () => {
      // Hand #63933564: As Ad (82.0% Eq) bets $56 (28bb at $1/$2), villain min-clicks to $112 (incCallBb = 28 >= 25, raiseToBetRatio = 2.0 < 2.2)
      const heroAa = makeSeat(2, HERO_ID, 240, 56, cards('As Ad'), { totalInvested: 80 });
      const oppMinClick = makeSeat(1, OPP_1_ID, 180, 112, [], { totalInvested: 136 });
      const gsMinClick = makePostflopState({
        street: 'turn',
        board: cards('Jc 8d 3h 2s'),
        hero: heroAa,
        opponents: [oppMinClick],
        pot: 216, // $48 prior + $56 + $112 -> toCall = 56, potOdds = 56 / 272 = 0.2059 < 0.22, ratio = 2.0 < 2.2
        toCall: 56,
        currentBet: 112,
        dealerSeat: 2,
        bigBlind: 2,
        actionHistory: [
          {
            seat: 1,
            userId: OPP_1_ID,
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
            amount: 56,
            timestamp: AT_MS - 7_000,
          },
          {
            seat: 1,
            userId: OPP_1_ID,
            stage: 'turn',
            action: 'raise',
            amount: 112,
            isFullRaise: true,
            timestamp: AT_MS - 4_000,
          },
        ] as ActionRecord[],
      });
      const minClickDec = decideE2e(heroAa, gsMinClick);
      expect(minClickDec.action).toBe('call');

      // Hand #63946708: Kh Kd (77.5% Eq >= Math.max(0.64, potOdds + 0.26)) facing 2.83x ($24 -> $68, incCallBb = 22, ratio = 2.83 >= 2.8, potOdds = 44 / 156 = 0.282) flop check-raise on Qc 7d 2s
      const heroKk = makeSeat(2, HERO_ID, 220, 24, cards('Kh Kd'), { totalInvested: 44 });
      const oppFlopXr = makeSeat(1, OPP_1_ID, 176, 68, [], { totalInvested: 88 });
      const gsFlopKk = makePostflopState({
        street: 'flop',
        board: cards('Qc 7d 2s'),
        hero: heroKk,
        opponents: [oppFlopXr],
        pot: 132, // $40 preflop + $24 + $68 -> toCall = 44, potOdds = 44 / 176 = 0.25 (+0.26 = 0.51, floor 0.64)
        toCall: 44,
        currentBet: 68,
        dealerSeat: 2,
        bigBlind: 2,
        actionHistory: [
          {
            seat: 1,
            userId: OPP_1_ID,
            stage: 'flop',
            action: 'check',
            amount: 0,
            timestamp: AT_MS - 9_000,
          },
          {
            seat: 2,
            userId: HERO_ID,
            stage: 'flop',
            action: 'bet',
            amount: 24,
            timestamp: AT_MS - 7_000,
          },
          {
            seat: 1,
            userId: OPP_1_ID,
            stage: 'flop',
            action: 'raise',
            amount: 68,
            isFullRaise: true,
            timestamp: AT_MS - 4_000,
          },
        ] as ActionRecord[],
      });
      expect(
        applyHoldemPostflopDiscipline(
          { action: 'call', amount: 44, thinkTime: 0 },
          heroKk,
          gsFlopKk,
          NLH_VI,
          LIVE_OPTS,
          legalizeFor(heroKk, gsFlopKk)
        ).action
      ).toBe('call');
      expect(decideE2e(heroKk, gsFlopKk).action).not.toBe('fold');

      // Hand #63731763: Jd Td 3rd pair on 3-way turn (As Kd Jc 4h) facing >=45bb (92.5bb = $185 at $1/$2) multiway turn raise
      const heroJt = makeSeat(3, HERO_ID, 220, 0, cards('Jd Td'), { totalInvested: 30 });
      const oppBet = makeSeat(1, OPP_1_ID, 120, 100, [], { totalInvested: 130 });
      const oppRaise = makeSeat(2, OPP_2_ID, 35, 185, [], { totalInvested: 215 });
      const gsMwTurnRaise = makePostflopState({
        street: 'turn',
        board: cards('As Kd Jc 4h'),
        hero: heroJt,
        opponents: [oppBet, oppRaise],
        pot: 375, // $90 prior + $100 bet + $185 raise (ratio = 1.85 < 2.2, incCallBb = 92.5 >= 45!)
        toCall: 185,
        currentBet: 185,
        dealerSeat: 3,
        bigBlind: 2,
        actionHistory: [
          {
            seat: 1,
            userId: OPP_1_ID,
            stage: 'turn',
            action: 'bet',
            amount: 100,
            timestamp: AT_MS - 8_000,
          },
          {
            seat: 2,
            userId: OPP_2_ID,
            stage: 'turn',
            action: 'raise',
            amount: 185,
            isFullRaise: true,
            timestamp: AT_MS - 4_000,
          },
        ] as ActionRecord[],
      });
      expect(
        applyHoldemPostflopDiscipline(
          { action: 'call', amount: 185, thinkTime: 0 },
          heroJt,
          gsMwTurnRaise,
          NLH_VI,
          LIVE_OPTS,
          legalizeFor(heroJt, gsMwTurnRaise)
        ).action
      ).toBe('fold');
      expect(decideE2e(heroJt, gsMwTurnRaise).action).toBe('fold');
    });
  });

  describe('2. Fix 2: Deep 5-Bet All-In Jam Discipline (#63940609), Sandwiched OOP 4-Bet Flats, >=40bb Open-Shove Calls (#63935595), & SB/Multiway Cold-Calls (#63933996)', () => {
    it('blocks QQ 196bb 5-bet jams & sandwiched OOP 4-bet flats (#63940609), downgrades 120bb HU IP QQ 5-bet jam to call at potOdds <= 0.28, and allows KK+ or vs >=13% 3-bettor', () => {
      // Hand #63940609: Hero UTG (seat 1) opens 6 at 196bb ($392), HJ (seat 2, original 3-bettor) 3-bets to 20,
      // CO (seat 3) cold-4-bets to 54; Hero holds Qc Qd OOP with HJ uncapped behind!
      const spot63940609 = buildSixMaxPreflop({
        heroSeat: 1,
        heroCards: 'Qc Qd',
        depthBB: 196,
        actions: [
          [1, 'raise', 6],
          [2, 'raise', 20],
          [3, 'raise', 54],
          [4, 'fold'],
          [5, 'fold'],
          [6, 'fold'],
        ],
      });

      // Pre-fix W6B skipped raising `all_in` 100%! Now `all_in` 5-bet shove and sandwiched OOP `call` both fold!
      expect(
        applyHoldemPreflopCashDiscipline(
          { action: 'all_in', thinkTime: 50 },
          spot63940609.hero,
          spot63940609.gs,
          NLH_VI,
          LIVE_OPTS,
          false,
          legalizeFor(spot63940609.hero, spot63940609.gs)
        ).action
      ).toBe('fold');
      expect(
        applyHoldemPreflopCashDiscipline(
          { action: 'call', amount: 48, thinkTime: 50 },
          spot63940609.hero,
          spot63940609.gs,
          NLH_VI,
          LIVE_OPTS,
          false,
          legalizeFor(spot63940609.hero, spot63940609.gs)
        ).action
      ).toBe('fold');
      expect(decideE2e(spot63940609.hero, spot63940609.gs).action).toBe('fold');

      // KK+ still 5-bet jams / continues in the exact same 196bb spot:
      const kk196 = buildSixMaxPreflop({
        heroSeat: 1,
        heroCards: 'Kc Kd',
        depthBB: 196,
        actions: [
          [1, 'raise', 6],
          [2, 'raise', 20],
          [3, 'raise', 54],
          [4, 'fold'],
          [5, 'fold'],
          [6, 'fold'],
        ],
      });
      expect(
        applyHoldemPreflopCashDiscipline(
          { action: 'all_in', thinkTime: 50 },
          kk196.hero,
          kk196.gs,
          NLH_VI,
          LIVE_OPTS,
          false,
          legalizeFor(kk196.hero, kk196.gs)
        ).action
      ).toBe('all_in');

      // HU IP at 140bb (100-165bb) with potOdds <= 0.28: UTG opens 6, Hero BTN (seat 4) 3-bets 20, UTG 4-bets 44
      // (toCall = 24, pot = 67 -> potOdds = 24 / 91 = 0.2637 <= 0.28): QQ 5-bet jam downgrades to `call`!
      const qqHuIp140 = buildSixMaxPreflop({
        heroSeat: 4,
        heroCards: 'Qc Qd',
        depthBB: 140,
        actions: [
          [1, 'raise', 6],
          [2, 'fold'],
          [3, 'fold'],
          [4, 'raise', 20],
          [5, 'fold'],
          [6, 'fold'],
          [1, 'raise', 44],
        ],
      });
      const downgradedCall = applyHoldemPreflopCashDiscipline(
        { action: 'all_in', thinkTime: 50 },
        qqHuIp140.hero,
        qqHuIp140.gs,
        NLH_VI,
        LIVE_OPTS,
        false,
        legalizeFor(qqHuIp140.hero, qqHuIp140.gs)
      );
      expect(downgradedCall.action).toBe('call');
      expect(downgradedCall.amount).toBe(24);

      // Against a verified wide 4-bettor (`threeBet >= 0.13`, non-prior), QQ 5-bet jam is permitted!
      installProfileHud(SEAT_IDS[1], 'preflop', {
        'pf.vpip': [400, 180],
        'pf.pfr': [400, 140],
        'pf.3bet': [240, 42], // 17.5% >= 13%
      });
      expect(
        applyHoldemPreflopCashDiscipline(
          { action: 'all_in', thinkTime: 50 },
          qqHuIp140.hero,
          qqHuIp140.gs,
          NLH_VI,
          LIVE_OPTS,
          false,
          legalizeFor(qqHuIp140.hero, qqHuIp140.gs)
        ).action
      ).toBe('all_in');
    });

    it('enforces >=40bb open-shove call bars (#63935595 99 vs 103bb open-shove) and folds weak SB (#63933996 5d 6c) & multiway non-BB cold-calls', () => {
      // Hand #63935595: UTG open-shoves 103bb ($206 at $1/$2), Hero BTN holds 9c 9d at 105bb -> folds!
      const openShove99 = buildSixMaxPreflop({
        heroSeat: 4,
        heroCards: '9c 9d',
        seatDepthBB: { 1: 103, 4: 105 },
        actions: [
          [1, 'all_in'],
          [2, 'fold'],
          [3, 'fold'],
        ],
      });
      expect(decideE2e(openShove99.hero, openShove99.gs).action).toBe('fold');

      // JJ and AKo also fold at 103bb (>= 65bb requires QQ+, AKs), while QQ and AKs call!
      for (const fold65 of ['Jc Jd', 'Ac Kd']) {
        const sp = buildSixMaxPreflop({
          heroSeat: 4,
          heroCards: fold65,
          seatDepthBB: { 1: 103, 4: 105 },
          actions: [
            [1, 'all_in'],
            [2, 'fold'],
            [3, 'fold'],
          ],
        });
        expect(decideE2e(sp.hero, sp.gs).action, fold65).toBe('fold');
      }
      for (const keep65 of ['Qc Qd', 'As Ks']) {
        const sp = buildSixMaxPreflop({
          heroSeat: 4,
          heroCards: keep65,
          seatDepthBB: { 1: 103, 4: 105 },
          actions: [
            [1, 'all_in'],
            [2, 'fold'],
            [3, 'fold'],
          ],
        });
        expect(['call', 'all_in']).toContain(decideE2e(sp.hero, sp.gs).action);
      }

      // At 50bb (40-65bb), JJ and AKo qualify, while 99 folds; against verified maniac (PFR >= 30%, VPIP >= 50%), 99 calls!
      const jj50 = buildSixMaxPreflop({
        heroSeat: 4,
        heroCards: 'Jc Jd',
        seatDepthBB: { 1: 50, 4: 60 },
        actions: [
          [1, 'all_in'],
          [2, 'fold'],
          [3, 'fold'],
        ],
      });
      expect(
        applyHoldemPreflopCashDiscipline(
          { action: 'call', amount: 100, thinkTime: 50 },
          jj50.hero,
          jj50.gs,
          NLH_VI,
          LIVE_OPTS,
          false,
          legalizeFor(jj50.hero, jj50.gs)
        ).action
      ).toBe('call');

      installProfileHud(SEAT_IDS[1], 'preflop', {
        'pf.vpip': [300, 180], // 60% >= 50%
        'pf.pfr': [300, 114], // 38% >= 30%
      });
      expect(
        applyHoldemPreflopCashDiscipline(
          { action: 'call', amount: 206, thinkTime: 50 },
          openShove99.hero,
          openShove99.gs,
          NLH_VI,
          LIVE_OPTS,
          false,
          legalizeFor(openShove99.hero, openShove99.gs)
        ).action
      ).toBe('call');
      clearDecisionHud();

      // Hand #63933996: SB (seat 5) cold-calling single open with 5d 6c -> folds!
      const sb56o = buildSixMaxPreflop({
        heroSeat: 5,
        heroCards: '5d 6c',
        actions: [
          [1, 'fold'],
          [2, 'raise', 6],
          [3, 'fold'],
          [4, 'fold'],
        ],
      });
      expect(
        applyHoldemPreflopCashDiscipline(
          { action: 'call', amount: 5, thinkTime: 50 },
          sb56o.hero,
          sb56o.gs,
          NLH_VI,
          LIVE_OPTS,
          false,
          legalizeFor(sb56o.hero, sb56o.gs)
        ).action
      ).toBe('fold');
      expect(decideE2e(sb56o.hero, sb56o.gs).action).toBe('fold');

      // Multiway non-BB cold-call (`callers >= 1`, BTN seat 4 facing UTG open 6 + HJ call 6) folds KJo and J8s, keeps 76s & 66!
      for (const mwFold of ['Kc Jd', 'Jh 8h']) {
        const mwSpot = buildSixMaxPreflop({
          heroSeat: 4,
          heroCards: mwFold,
          actions: [
            [1, 'raise', 6],
            [2, 'call'],
            [3, 'fold'],
          ],
        });
        expect(
          applyHoldemPreflopCashDiscipline(
            { action: 'call', amount: 6, thinkTime: 50 },
            mwSpot.hero,
            mwSpot.gs,
            NLH_VI,
            LIVE_OPTS,
            false,
            legalizeFor(mwSpot.hero, mwSpot.gs)
          ).action,
          mwFold
        ).toBe('fold');
      }
    });
  });

  describe('3. Fix 3: HU Delayed River Probe & Checked-Flop Turn Rescue, W5A 33%-62% Unfreeze, & 200bb+ Open-Jam Bully Defense (#63932636 / #63933026)', () => {
    it('unfreezes W5A 33%-62% river aggressorExpansion when priorStreetCheckedThrough === true, rescues HU delayed river probe bluff-catchers, and defends overpairs vs verified 200bb+ turn open-jam bullies', () => {
      // Unfreeze W5A 33%-62% river expansion on checked-through turn (`priorStreetCheckedThrough: true`)
      installProfileHud(OPP_1_ID, 'river', {
        'pf.vpip': [400, 220],
        'pf.pfr': [400, 168], // 42% PFR
        'pf.3bet': [160, 32], // 20% 3-bet
        'f.stab.hu': [140, 66], // 47% betWhenCheckedTo
        'r.bsz.l': [60, 30],
        'r.bsz.m': [60, 30],
      });
      const wideKn = readHoldemSharedOpponentKnowledge(OPP_1_ID, AT_MS, false, 'short')!;
      const barrelMedExp = holdemSharedAggressorExpansionOf(wideKn, 0, false, {
        street: 'river',
        betToPot: 0.5,
        isMultiBarrel: false,
        priorStreetCheckedThrough: false,
        board: cards('Ks Jh 8c 4d 2s'),
      });
      const probeMedExp = holdemSharedAggressorExpansionOf(wideKn, 0, false, {
        street: 'river',
        betToPot: 0.5,
        isMultiBarrel: false,
        priorStreetCheckedThrough: true,
        board: cards('Ks Jh 8c 4d 2s'),
      });
      expect(barrelMedExp).toBe(1.0);
      expect(probeMedExp).toBeGreaterThan(1.0);
      clearDecisionHud();

      // HU Delayed River Probe (`priorStreetCheckedThrough === true`, `potFrac = 0.50 <= 0.78`):
      // Pocket Tens (`Tc Td`, above middle card `8`) and Middle Pair Ace-kicker (`Ah Jd`) on `Ks Jh 8c 4d 2s` rescue fold -> call!
      const delayedProbeHist: ActionRecord[] = [
        {
          seat: 1,
          userId: OPP_1_ID,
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
          userId: OPP_1_ID,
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
          userId: OPP_1_ID,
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
          userId: OPP_1_ID,
          stage: 'river',
          action: 'bet',
          amount: 14,
          timestamp: AT_MS - 4_000,
        },
      ] as ActionRecord[];

      for (const catcher of ['Tc Td', 'Ah Jd']) {
        const heroCatcher = makeSeat(2, HERO_ID, 180, 0, cards(catcher), { totalInvested: 14 });
        const oppProbe = makeSeat(1, OPP_1_ID, 166, 14, [], { totalInvested: 28 });
        const gsProbe = makePostflopState({
          street: 'river',
          board: cards('Ks Jh 8c 4d 2s'),
          hero: heroCatcher,
          opponents: [oppProbe],
          pot: 42, // $28 potBeforeBet + $14 probe (50% pot <= 78%, potOdds = 14 / 56 = 0.25)
          toCall: 14,
          currentBet: 14,
          dealerSeat: 2,
          bigBlind: 2,
          actionHistory: delayedProbeHist,
        });
        expect(
          applyHoldemPostflopDiscipline(
            { action: 'fold', thinkTime: 0 },
            heroCatcher,
            gsProbe,
            NLH_VI,
            LIVE_OPTS,
            legalizeFor(heroCatcher, gsProbe)
          ).action,
          catcher
        ).toBe('call');
      }

      // Hands #63932636 / #63933026: 200bb ($400 at $1/$2) turn open-jam steal into $36 pot!
      const heroOverpair = makeSeat(2, HERO_ID, 382, 0, cards('Kh Kd'), { totalInvested: 18 });
      const oppJammer = makeSeat(1, OPP_1_ID, 0, 400, [], { is_all_in: true, totalInvested: 418 });
      const gsTurnOpenJam = makePostflopState({
        street: 'turn',
        board: cards('Js 7c 3d 2h'),
        hero: heroOverpair,
        opponents: [oppJammer],
        pot: 436, // $36 potBeforeBet + $400 jam (11.1x pot overbet! Hero owes $382 -> potOdds = 382 / 800 = 0.4775)
        toCall: 382,
        currentBet: 400,
        dealerSeat: 2,
        bigBlind: 2,
        legalActions: ['fold', 'all_in'],
        actionHistory: [
          {
            seat: 1,
            userId: OPP_1_ID,
            stage: 'turn',
            action: 'all_in',
            amount: 400,
            isFullRaise: true,
            timestamp: AT_MS - 4_000,
          },
        ] as ActionRecord[],
      });

      // Unread opponent jamming 200bb into 18bb folds bare overpair:
      expect(decideE2e(heroOverpair, gsTurnOpenJam).action).toBe('fold');

      // Verified open-jam bully (`bigBetShare >= 0.45 && vpip >= 0.48 && betWhenCheckedTo >= 0.45`, non-prior):
      // Hero defends (`all_in` call)!
      installRawHud({
        [OPP_1_ID]: {
          counts: {
            'pf.vpip': [200, 124], // 62% >= 48%
            'pf.pfr': [200, 68],
            'f.stab.hu': [70, 42],
            't.stab.hu': [50, 31], // ~60% >= 45%
            'f.bsz.l': [50, 30],
            't.bsz.o': [50, 34], // ~64% >= 45%
          },
          hands: 200,
        },
      });
      expect(decideE2e(heroOverpair, gsTurnOpenJam).action).toBe('all_in');
    });
  });

  describe('4. Fix 4: holdem_river_people_bluff_bet Showdown-Pair / 4-Flush / Station Guards (#63945718, #63937722) & Counterfeited cat === 3 Bluff Restraint (#63411382)', () => {
    it('never converts QQ on 4-diamond river (#63945718) or 55 showdown pair (#63937722) or blockerless 4-flush/4-straight hands into river bluffs, and stops counterfeited 6d3d on 5-6-3-T-T jam (#63411382)', () => {
      expect(
        hasRelevantFourFlushOrFourStraightBlocker(cards('Qc Qh'), cards('Ad 9d 6d 3d 2c'))
      ).toBe(false);
      expect(
        hasRelevantFourFlushOrFourStraightBlocker(cards('Kd Qh'), cards('Ad 9d 6d 3d 2c'))
      ).toBe(true);
      expect(
        hasRelevantFourFlushOrFourStraightBlocker(cards('Ac 3h'), cards('7c 8d 9h Ts 2c'))
      ).toBe(false);
      expect(
        hasRelevantFourFlushOrFourStraightBlocker(cards('Qc 3h'), cards('7c 8d 9h Ts 2c'))
      ).toBe(true);

      const checkedRiverHist: ActionRecord[] = [
        {
          seat: 2,
          userId: HERO_ID,
          stage: 'preflop',
          action: 'raise',
          amount: 6,
          timestamp: AT_MS - 30_000,
        },
        {
          seat: 1,
          userId: OPP_1_ID,
          stage: 'preflop',
          action: 'call',
          amount: 6,
          timestamp: AT_MS - 29_000,
        },
        {
          seat: 1,
          userId: OPP_1_ID,
          stage: 'flop',
          action: 'check',
          amount: 0,
          timestamp: AT_MS - 20_000,
        },
        {
          seat: 2,
          userId: HERO_ID,
          stage: 'flop',
          action: 'check',
          amount: 0,
          timestamp: AT_MS - 19_000,
        },
        {
          seat: 1,
          userId: OPP_1_ID,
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
          userId: OPP_1_ID,
          stage: 'river',
          action: 'check',
          amount: 0,
          timestamp: AT_MS - 4_000,
        },
      ] as ActionRecord[];

      // Hand #63945718: Qc Qh (no diamond, showdown pair) on 4-diamond river Ad 9d 6d 3d 2c -> MUST check back!
      const heroQq4Flush = makeSeat(2, HERO_ID, 194, 0, cards('Qc Qh'), { totalInvested: 6 });
      const oppHu = makeSeat(1, OPP_1_ID, 194, 0, [], { totalInvested: 6 });
      const gsQq4Flush = makePostflopState({
        street: 'river',
        board: cards('Ad 9d 6d 3d 2c'),
        hero: heroQq4Flush,
        opponents: [oppHu],
        pot: 13,
        toCall: 0,
        currentBet: 0,
        dealerSeat: 2,
        bigBlind: 2,
        actionHistory: checkedRiverHist,
      });
      expect(decideE2e(heroQq4Flush, gsQq4Flush).action).toBe('check');

      // Hand #63937722: 5c 5h pocket pair with showdown value on Ks Jd 8c 3s 2d -> MUST check back!
      const hero55 = makeSeat(2, HERO_ID, 194, 0, cards('5c 5h'), { totalInvested: 6 });
      const gs55 = makePostflopState({
        street: 'river',
        board: cards('Ks Jd 8c 3s 2d'),
        hero: hero55,
        opponents: [oppHu],
        pot: 13,
        toCall: 0,
        currentBet: 0,
        dealerSeat: 2,
        bigBlind: 2,
        actionHistory: checkedRiverHist,
      });
      expect(decideE2e(hero55, gs55).action).toBe('check');

      // Hand #63411382: 6d 3d counterfeited board-paired `cat === 3` on `5c 6h 3s Tc Td` proposing 122.6bb all-in jam -> converted to `check`!
      const hero63d = makeSeat(2, HERO_ID, 245.2, 0, cards('6d 3d'), { totalInvested: 18 });
      const oppDeep = makeSeat(1, OPP_1_ID, 245.2, 0, [], { totalInvested: 18 });
      const gs63411382 = makePostflopState({
        street: 'river',
        board: cards('5c 6h 3s Tc Td'),
        hero: hero63d,
        opponents: [oppDeep],
        pot: 36,
        toCall: 0,
        currentBet: 0,
        dealerSeat: 2,
        bigBlind: 2,
        actionHistory: checkedRiverHist,
      });
      expect(
        applyHoldemPostflopDiscipline(
          { action: 'all_in', thinkTime: 0 },
          hero63d,
          gs63411382,
          NLH_VI,
          LIVE_OPTS,
          legalizeFor(hero63d, gs63411382)
        ).action
      ).toBe('check');

      // Loose-passive VPIP-PFR gap calling station (`vpip >= 0.54 && vpip - pfr >= 0.32`, `foldToBet === 'prior'`)
      // vetoes zero-blocker river air bluffs (`7c 4d` on `Ks Jh 8c 3s 2d`) to `check`!
      installRawHud({
        [OPP_1_ID]: {
          counts: {
            'pf.vpip': [160, 104], // 65% VPIP >= 54%
            'pf.pfr': [160, 16], // 10% PFR -> gap 55% >= 32%, zero postflop fold counts (`foldToBet === 'prior'`)
          },
          hands: 160,
        },
      });
      const heroZeroBlockerAir = makeSeat(2, HERO_ID, 180, 0, cards('7c 4d'), {
        totalInvested: 10,
      });
      const gsAirRiver = makePostflopState({
        street: 'river',
        board: cards('Ks Jh 8c 3s 2d'),
        hero: heroZeroBlockerAir,
        opponents: [oppHu],
        pot: 20,
        toCall: 0,
        currentBet: 0,
        dealerSeat: 2,
        bigBlind: 2,
        actionHistory: checkedRiverHist,
      });
      expect(
        applyHoldemSmallBetAndStationDiscipline(
          { action: 'bet', amount: 14, thinkTime: 0 },
          heroZeroBlockerAir,
          gsAirRiver,
          NLH_VI,
          LIVE_OPTS,
          legalizeFor(heroZeroBlockerAir, gsAirRiver)
        ).action
      ).toBe('check');
    });
  });

  describe('5. Fix 5: Paired-Board & Multiway 3-Flush Pot-Control (#63933996, #63336543), Weak-Kicker Trips / Non-Nut 2-Pair / Underfull Jam Guards (#63843549, #63445429), & Multiway Check-Raise / Semi-Bluff Restraint (#63931206, #63931678)', () => {
    it('pot-controls >0.70 pot o.monster_bet (#63933996) & x.low_spr_jam (#63336543), strips weak-kicker trips immunity, blocks dominated committed jams, vetoes 3-way 44 check-raises (#63931206), and downgrades multiway <12-out semi-bluff raises vs >=65% c-bets (#63931678)', () => {
      // Hand #63933996 (part 1): Kh Jc (`cat === 3 && pairedBoard`) proposing 106.6% pot ($64 into $60) on 4-way 3-flush paired river `2s 5s 7c Js 5d` -> converts to `check`!
      const heroKj4Way = makeSeat(4, HERO_ID, 180, 0, cards('Kh Jc'), { totalInvested: 15 });
      const o1 = makeSeat(1, OPP_1_ID, 180, 0, [], { totalInvested: 15 });
      const o2 = makeSeat(2, OPP_2_ID, 180, 0, [], { totalInvested: 15 });
      const o3 = makeSeat(3, OPP_3_ID, 180, 0, [], { totalInvested: 15 });
      const gsKj4Way = makePostflopState({
        street: 'river',
        board: cards('2s 5s 7c Js 5d'),
        hero: heroKj4Way,
        opponents: [o1, o2, o3],
        pot: 60,
        toCall: 0,
        currentBet: 0,
        dealerSeat: 4,
        bigBlind: 2,
      });
      expect(
        applyHoldemPostflopDiscipline(
          { action: 'bet', amount: 64, thinkTime: 0 },
          heroKj4Way,
          gsKj4Way,
          NLH_VI,
          LIVE_OPTS,
          legalizeFor(heroKj4Way, gsKj4Way)
        ).action
      ).toBe('check');

      // Hand #63933996 (part 2): 5d 6c weak-kicker board trips (`kicker = 6 < T`) on 3-flush `2s 5c 7s Js 5h` facing a large raise-war folds!
      const hero56Trips = makeSeat(3, HERO_ID, 180, 16, cards('5d 6c'), { totalInvested: 32 });
      const oppTripsJam = makeSeat(1, OPP_1_ID, 100, 76, [], { totalInvested: 92 });
      const oppCaller = makeSeat(2, OPP_2_ID, 140, 16, [], { totalInvested: 32 });
      const gsWeakTripsWar = makePostflopState({
        street: 'river',
        board: cards('2s 5c 7s Js 5h'),
        hero: hero56Trips,
        opponents: [oppTripsJam, oppCaller],
        pot: 156, // toCall = 60 (30bb), ratio = 76 / 16 = 4.75x >= 2.8x
        toCall: 60,
        currentBet: 76,
        dealerSeat: 3,
        bigBlind: 2,
        actionHistory: [
          {
            seat: 3,
            userId: HERO_ID,
            stage: 'river',
            action: 'bet',
            amount: 16,
            timestamp: AT_MS - 7_000,
          },
          {
            seat: 1,
            userId: OPP_1_ID,
            stage: 'river',
            action: 'raise',
            amount: 76,
            isFullRaise: true,
            timestamp: AT_MS - 4_000,
          },
        ] as ActionRecord[],
      });
      const cls56 = classifyHoldemPostflopHand(
        [hero56Trips.cards[0]!, hero56Trips.cards[1]!],
        gsWeakTripsWar.communityCards,
        [],
        NLH_VI
      );
      expect(cls56.isWeakKickerBoardTrips).toBe(true);
      expect(
        applyHoldemPostflopDiscipline(
          { action: 'call', amount: 60, thinkTime: 0 },
          hero56Trips,
          gsWeakTripsWar,
          NLH_VI,
          LIVE_OPTS,
          legalizeFor(hero56Trips, gsWeakTripsWar)
        ).action
      ).toBe('fold');

      // Hand #63336543: Lightning Jc Jd proposing 130% pot ($65 all_in into $50) `x.low_spr_jam` on 3-way 3-flush turn `Ts 7s 4s 2d` -> caps to 0.38 pot ($19)!
      const heroJjLowSpr = makeSeat(3, HERO_ID, 65, 0, cards('Jc Jd'), { totalInvested: 18 });
      const gsJjLowSpr = makePostflopState({
        street: 'turn',
        board: cards('Ts 7s 4s 2d'),
        hero: heroJjLowSpr,
        opponents: [
          makeSeat(1, OPP_1_ID, 120, 0, [], { totalInvested: 18 }),
          makeSeat(2, OPP_2_ID, 110, 0, [], { totalInvested: 14 }),
        ],
        pot: 50,
        toCall: 0,
        currentBet: 0,
        dealerSeat: 3,
        bigBlind: 2,
      });
      const cappedJj = applyHoldemPostflopDiscipline(
        { action: 'all_in', thinkTime: 0 },
        heroJjLowSpr,
        gsJjLowSpr,
        NLH_VI,
        LIVE_OPTS,
        legalizeFor(heroJjLowSpr, gsJjLowSpr)
      );
      expect(cappedJj.action).toBe('bet');
      expect(cappedJj.amount).toBe(19);

      // Hand #63843549 (160bb 3-flush non-nut 2-pair Kh 4d on Ks 9s 4s 2c) & Hand #63445429 (underfull 9c 9d on 8s 8h 8c Kd 2s):
      // `f.committed_jam` (`all_in` raise) is downgraded to `call`!
      const hero2p3Flush = makeSeat(2, HERO_ID, 290, 0, cards('Kh 4d'), { totalInvested: 30 });
      const opp3FlushBet = makeSeat(1, OPP_1_ID, 250, 40, [], { totalInvested: 70 });
      const gs2p3Flush = makePostflopState({
        street: 'turn',
        board: cards('Ks 9s 4s 2c'),
        hero: hero2p3Flush,
        opponents: [opp3FlushBet],
        pot: 100,
        toCall: 40,
        currentBet: 40,
        dealerSeat: 2,
        bigBlind: 2,
      });
      expect(
        applyHoldemPostflopDiscipline(
          { action: 'all_in', thinkTime: 0 },
          hero2p3Flush,
          gs2p3Flush,
          NLH_VI,
          LIVE_OPTS,
          legalizeFor(hero2p3Flush, gs2p3Flush)
        ).action
      ).toBe('call');

      const heroUnderfull = makeSeat(2, HERO_ID, 180, 0, cards('9c 9d'), { totalInvested: 25 });
      const oppRiverBet = makeSeat(1, OPP_1_ID, 150, 30, [], { totalInvested: 55 });
      const gsUnderfull = makePostflopState({
        street: 'river',
        board: cards('8s 8h 8c Kd 2s'),
        hero: heroUnderfull,
        opponents: [oppRiverBet],
        pot: 80,
        toCall: 30,
        currentBet: 30,
        dealerSeat: 2,
        bigBlind: 2,
      });
      expect(
        applyHoldemPostflopDiscipline(
          { action: 'all_in', thinkTime: 0 },
          heroUnderfull,
          gsUnderfull,
          NLH_VI,
          LIVE_OPTS,
          legalizeFor(heroUnderfull, gsUnderfull)
        ).action
      ).toBe('call');

      // Hand #63931206: 4c 4d (`44`, `< 5` outs, `eq < 0.42`) check-raising `Qs Qd 2c` 3-way -> vetoed to `fold`!
      const hero44 = makeSeat(1, HERO_ID, 190, 0, cards('4c 4d'), { totalInvested: 6 });
      const gs44ThreeWay = makePostflopState({
        street: 'flop',
        board: cards('Qs Qd 2c'),
        hero: hero44,
        opponents: [
          makeSeat(2, OPP_1_ID, 180, 10, [], { totalInvested: 16 }),
          makeSeat(3, OPP_2_ID, 190, 0, [], { totalInvested: 6 }),
        ],
        pot: 28,
        toCall: 10,
        currentBet: 10,
        dealerSeat: 3,
        bigBlind: 2,
      });
      expect(
        applyHoldemSmallBetAndStationDiscipline(
          { action: 'raise', amount: 34, thinkTime: 0 },
          hero44,
          gs44ThreeWay,
          NLH_VI,
          LIVE_OPTS,
          legalizeFor(hero44, gs44ThreeWay)
        ).action
      ).toBe('fold');

      // Hand #63931678: 3-way `f.semibluff_raise` with 9-out flush draw (`As 6s` on `Ks 9s 3c`, `< 12` outs)
      // facing `>= 65%` pot c-bet ($18 into $24 -> 75% pot) downgrades `raise -> call`, while 15-out combo draw (`9h 8h` on `Th 7h 2c`) keeps `raise`!
      const hero9OutFd = makeSeat(3, HERO_ID, 190, 0, cards('As 6s'), { totalInvested: 8 });
      const gsMwFd = makePostflopState({
        street: 'flop',
        board: cards('Ks 9s 3c'),
        hero: hero9OutFd,
        opponents: [
          makeSeat(1, OPP_1_ID, 174, 18, [], { totalInvested: 26 }),
          makeSeat(2, OPP_2_ID, 190, 0, [], { totalInvested: 8 }),
        ],
        pot: 42, // $24 potBeforeBet + $18 c-bet = 0.75 >= 0.65
        toCall: 18,
        currentBet: 18,
        dealerSeat: 3,
        bigBlind: 2,
      });
      const downgradedFd = applyHoldemSmallBetAndStationDiscipline(
        { action: 'raise', amount: 64, thinkTime: 0 },
        hero9OutFd,
        gsMwFd,
        NLH_VI,
        LIVE_OPTS,
        legalizeFor(hero9OutFd, gsMwFd)
      );
      expect(downgradedFd.action).toBe('call');
      expect(downgradedFd.amount).toBe(18);

      const hero15OutCombo = makeSeat(3, HERO_ID, 190, 0, cards('9h 8h'), { totalInvested: 8 });
      const gsMwCombo = makePostflopState({
        street: 'flop',
        board: cards('Th 7h 2c'),
        hero: hero15OutCombo,
        opponents: [
          makeSeat(1, OPP_1_ID, 174, 18, [], { totalInvested: 26 }),
          makeSeat(2, OPP_2_ID, 190, 0, [], { totalInvested: 8 }),
        ],
        pot: 42,
        toCall: 18,
        currentBet: 18,
        dealerSeat: 3,
        bigBlind: 2,
      });
      expect(
        applyHoldemSmallBetAndStationDiscipline(
          { action: 'raise', amount: 64, thinkTime: 0 },
          hero15OutCombo,
          gsMwCombo,
          NLH_VI,
          LIVE_OPTS,
          legalizeFor(hero15OutCombo, gsMwCombo)
        ).action
      ).toBe('raise');
    });
  });

  describe('6. Fix 6: Step-Order Protection vs 5.7x Pot 4-Flush Paired-Board Jam (#63896759), Unlocked River Value-Raises (#63938907), & HU IP 0.45 Pot Thin Value', () => {
    it('never lets holdem_river_facing_bet_on_people un-fold a 5.7x pot 4-flush paired-board jam (#63896759), raises 1.5% pot lead with paired-board Nut Flush (#63938907) + Sets + HU Top Two Pair, and bets 0.45 pot HU IP thin value after turn check-through', () => {
      // Hand #63896759: 5.7x pot ($171 into $30) 4-flush paired-board (`Kd 9d 9c 4d 2d`) river jam!
      // Hero holds underpair `5c 5h`, low 1-card flush `6d 6c`, or top pair `Ks Qh` (plus pocket set `4c 4h` on `Kd 9d 7d 4s 2d`),
      // beaten by every decent diamond flush & boat:
      // With `holdemRiverFacingBetPriorIsPeopleMeasured: true` AND `omahaOpponentLifetimeHud: true`,
      // `holdem_postflop_discipline` runs AFTER `holdem_river_facing_bet_on_people` and enforces `fold`!
      for (const [beatenHand, jamBoard] of [
        ['5c 5h', 'Kd 9d 9c 4d 2d'],
        ['6d 6c', 'Kd 9d 9c 4d 2d'],
        ['Ks Qh', 'Kd 9d 9c 4d 2d'],
        ['4c 4h', 'Kd 9d 7d 4s 2d'],
      ] as const) {
        const heroBeaten = makeSeat(2, HERO_ID, 171, 0, cards(beatenHand), { totalInvested: 15 });
        const oppJam57x = makeSeat(1, OPP_1_ID, 0, 171, [], {
          is_all_in: true,
          totalInvested: 186,
        });
        const gs57xJam = makePostflopState({
          street: 'river',
          board: cards(jamBoard),
          hero: heroBeaten,
          opponents: [oppJam57x],
          pot: 201, // $30 potBeforeBet + $171 jam = 5.7x pot!
          toCall: 171,
          currentBet: 171,
          dealerSeat: 2,
          bigBlind: 2,
          legalActions: ['fold', 'all_in'],
          actionHistory: [
            {
              seat: 1,
              userId: OPP_1_ID,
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
              userId: OPP_1_ID,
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
              userId: OPP_1_ID,
              stage: 'river',
              action: 'all_in',
              amount: 171,
              isFullRaise: true,
              timestamp: AT_MS - 4_000,
            },
          ] as ActionRecord[],
        });
        expect(decideE2e(heroBeaten, gs57xJam).action, beatenHand).toBe('fold');
      }

      // Hand #63938907: [Ah 7h] Nut Flush on single-paired river `Ks Kd 9h 5h 2h` facing 1.5% pot min-lead ($2 into $133 -> pot = 135, potFrac = 0.015 <= 0.45):
      // Upgrades flat-call into a real value raise!
      const heroNutFlushPaired = makeSeat(2, HERO_ID, 220, 0, cards('Ah 7h'), {
        totalInvested: 66,
      });
      const oppMinLead = makeSeat(1, OPP_1_ID, 218, 2, [], { totalInvested: 68 });
      const gs63938907 = makePostflopState({
        street: 'river',
        board: cards('Ks Kd 9h 5h 2h'),
        hero: heroNutFlushPaired,
        opponents: [oppMinLead],
        pot: 135,
        toCall: 2,
        currentBet: 2,
        dealerSeat: 2,
        bigBlind: 2,
        actionHistory: [
          {
            seat: 1,
            userId: OPP_1_ID,
            stage: 'river',
            action: 'bet',
            amount: 2,
            timestamp: AT_MS - 4_000,
          },
        ] as ActionRecord[],
      });
      const nutFlushRaise = applyHoldemPostflopDiscipline(
        { action: 'call', amount: 2, thinkTime: 0 },
        heroNutFlushPaired,
        gs63938907,
        NLH_VI,
        LIVE_OPTS,
        legalizeFor(heroNutFlushPaired, gs63938907)
      );
      expect(nutFlushRaise.action).toBe('raise');
      expect(nutFlushRaise.amount!).toBeGreaterThan(80);
      expect(['raise', 'all_in']).toContain(decideE2e(heroNutFlushPaired, gs63938907).action);

      // Clean-board Pocket Set (`6c 6d` on `Ks Td 6h 3c 2s`) and HU Top Two Pair (`Kh Td` on `Ks Tc 6h 3d 2s`)
      // facing <= 45% pot river lead ($16 into $40 -> pot = 56, potFrac = 0.40) both upgrade `call -> raise`!
      for (const [holeSpec, boardSpec] of [
        ['6c 6d', 'Ks Td 6h 3c 2s'],
        ['Kh Td', 'Ks Tc 6h 3d 2s'],
      ] as const) {
        const heroVal = makeSeat(2, HERO_ID, 180, 0, cards(holeSpec), { totalInvested: 20 });
        const oppLead = makeSeat(1, OPP_1_ID, 164, 16, [], { totalInvested: 36 });
        const gsValLead = makePostflopState({
          street: 'river',
          board: cards(boardSpec),
          hero: heroVal,
          opponents: [oppLead],
          pot: 56,
          toCall: 16,
          currentBet: 16,
          dealerSeat: 2,
          bigBlind: 2,
          actionHistory: [
            {
              seat: 1,
              userId: OPP_1_ID,
              stage: 'river',
              action: 'bet',
              amount: 16,
              timestamp: AT_MS - 4_000,
            },
          ] as ActionRecord[],
        });
        const raisedVal = applyHoldemPostflopDiscipline(
          { action: 'call', amount: 16, thinkTime: 0 },
          heroVal,
          gsValLead,
          NLH_VI,
          LIVE_OPTS,
          legalizeFor(heroVal, gsValLead)
        );
        expect(raisedVal.action, holeSpec).toBe('raise');
        expect(raisedVal.amount!, holeSpec).toBeGreaterThanOrEqual(16 * 2.6 - 0.01);
      }

      // HU IP `0.45` pot thin value (`Ah Kd` on clean `As 9d 6c 3h 2s`, `eq >= 0.74`) after turn check-through:
      // Bets $18 (`0.45 * $40`) vs non-trapper (`checkRaiseRate < 0.16`), and stays `'check'` vs verified trapper (`checkRaiseRate >= 0.16`)!
      const heroTptkIp = makeSeat(2, HERO_ID, 180, 0, cards('Ah Kd'), { totalInvested: 20 });
      const oppOop = makeSeat(1, OPP_1_ID, 180, 0, [], { totalInvested: 20 });
      const gsThinIp = makePostflopState({
        street: 'river',
        board: cards('As 9d 6c 3h 2s'),
        hero: heroTptkIp,
        opponents: [oppOop],
        pot: 40,
        toCall: 0,
        currentBet: 0,
        dealerSeat: 2,
        bigBlind: 2,
        actionHistory: [
          {
            seat: 1,
            userId: OPP_1_ID,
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
            userId: OPP_1_ID,
            stage: 'river',
            action: 'check',
            amount: 0,
            timestamp: AT_MS - 4_000,
          },
        ] as ActionRecord[],
      });
      const thinBet = applyHoldemPostflopDiscipline(
        { action: 'check', thinkTime: 0 },
        heroTptkIp,
        gsThinIp,
        NLH_VI,
        LIVE_OPTS,
        legalizeFor(heroTptkIp, gsThinIp)
      );
      expect(thinBet.action).toBe('bet');
      expect(thinBet.amount).toBe(18);

      // Verified check-raise trapper (`checkRaiseRate >= 0.16`: 18/75 = 24%) withholds thin-value bet!
      installRawHud({
        [OPP_1_ID]: {
          counts: {
            'f.xr': [30, 7],
            't.xr': [25, 6],
            'r.xr': [20, 5],
          },
          hands: 160,
        },
      });
      expect(
        applyHoldemPostflopDiscipline(
          { action: 'check', thinkTime: 0 },
          heroTptkIp,
          gsThinIp,
          NLH_VI,
          LIVE_OPTS,
          legalizeFor(heroTptkIp, gsThinIp)
        ).action
      ).toBe('check');
    });
  });

  describe('7. Forensic Hardening Invariants: opts = {} Byte-Identity, Token-Call Preservation, Identity Blindness, & Zero RNG Drift', () => {
    it('preserves potOdds <= 0.15 token calls, consumes zero fastRandom() steps, stays identity-blind, and leaves opts = {} byte-identical', () => {
      const hero = makeSeat(2, HERO_ID, 180, 0, cards('Ah 7h'), { totalInvested: 66 });
      const oppA = makeSeat(1, OPP_1_ID, 218, 2, [], { is_horse: false, username: 'human-a' });
      const oppB = makeSeat(1, OPP_2_ID, 218, 2, [], { is_horse: true, username: 'horse-b' });
      const gsA = makePostflopState({
        street: 'river',
        board: cards('Ks Kd 9h 5h 2h'),
        hero,
        opponents: [oppA],
        pot: 135,
        toCall: 2,
        currentBet: 2,
        dealerSeat: 2,
      });
      const gsB = makePostflopState({
        street: 'river',
        board: cards('Ks Kd 9h 5h 2h'),
        hero,
        opponents: [oppB],
        pot: 135,
        toCall: 2,
        currentBet: 2,
        dealerSeat: 2,
      });

      // 1. opts = {} leaves input reference untouched and consumes 0 RNG draws
      seedFastRandom(311226);
      const snapOff = saveFastRandom();
      const rawIn: HorseDecision = { action: 'call', amount: 2, thinkTime: 0 };
      expect(applyHoldemPostflopDiscipline(rawIn, hero, gsA, NLH_VI, {}, (d) => d)).toBe(rawIn);
      expect(saveFastRandom()).toBe(snapOff);

      // 2. Identity blindness & zero fastRandom drift
      seedFastRandom(778899);
      const snapOn = saveFastRandom();
      const decA = applyHoldemPostflopDiscipline(
        rawIn,
        hero,
        gsA,
        NLH_VI,
        LIVE_OPTS,
        legalizeFor(hero, gsA)
      );
      expect(saveFastRandom()).toBe(snapOn);
      const decB = applyHoldemPostflopDiscipline(
        rawIn,
        hero,
        gsB,
        NLH_VI,
        LIVE_OPTS,
        legalizeFor(hero, gsB)
      );
      expect(decA).toEqual(decB);

      // 3. Tiny-price (potOdds <= 0.15) standing call with weak pair is never folded
      const heroWeak = makeSeat(2, HERO_ID, 180, 0, cards('6c 6d'));
      const gsTiny = makePostflopState({
        street: 'turn',
        board: cards('Ks Jd 4c 4h'),
        hero: heroWeak,
        opponents: [makeSeat(1, OPP_1_ID, 170, 10, [])],
        pot: 90, // 10 / 100 = 0.10 <= 0.15
        toCall: 10,
        currentBet: 10,
        dealerSeat: 2,
      });
      expect(
        applyHoldemPostflopDiscipline(
          { action: 'call', amount: 10, thinkTime: 0 },
          heroWeak,
          gsTiny,
          NLH_VI,
          LIVE_OPTS,
          legalizeFor(heroWeak, gsTiny)
        ).action
      ).toBe('call');
    });
  });
});
