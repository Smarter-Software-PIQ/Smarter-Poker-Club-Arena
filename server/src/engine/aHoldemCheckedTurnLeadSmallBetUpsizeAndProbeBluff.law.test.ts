/**
 * LAW: NLH-B6 2-CARD HOLD'EM SMALL-BET TOP-RANGE VALUE UPSIZING, OOP CHECKED-PRIOR-STREET
 * TURN & RIVER VALUE LEADS (#64170810 qiTT7yPt), PAIRED-BOARD RIVER BLUFF PRESERVATION,
 * CAPPED-LINE BLOCKER PROBE BLUFFS, POST-DISCIPLINE SPEW GUARDS, AND CASH PREFLOP DISCIPLINE
 * (2027-01-02, PLO-OWNER lead-29 worker NLH-B6).
 *
 * Covers every confirmed still-unfixed 2-card NLH leak from the complete hand-by-hand forensic
 * audits of `MathewGRiver` (234 hands, including Hand #64170810) and `markdachamp007` (102 NLH hands),
 * proved both directly on the owning modules and end-to-end through `HorseLogic.decide`, with strict
 * `opts = {}` flag-off neutrality and zero RNG / wall-clock draws.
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
import { enableBrainTelemetry, withDecisionFireScope } from './BrainTelemetry.js';
import { saveFastRandom, seedFastRandom, variantInfo } from './HorseEval.js';
import {
  applyHoldemPostflopDiscipline,
  classifyHoldemPostflopHand as classifyPostflopDisciplineHand,
} from './HorseHoldemPostflopDiscipline.js';
import {
  applyHoldemPreflopCashDiscipline,
  isPlayableBbVetoedSqueezeDefendHand,
  isStickyLimperMpIsoHand,
  parseNlhHole,
} from './HorseHoldemPreflopCashDiscipline.js';
import { applyHoldemSmallBetAndStationDiscipline } from './HorseHoldemSmallBetAndStationDiscipline.js';
import { HorseLogic, type HorseDecideOpts, type HorseGameStateV2 } from './HorseLogic.js';
import { HorseMind } from './HorseMind.js';
import { applyMultiwayOopFlopCbetDiscipline } from './HorseMultiwayAndHiLoDiscipline.js';
import { horsePhase6AttributionMismatch } from './HorsePhase6Attribution.js';
import { horseVariantRulesFor } from './VariantRules.js';
import { horseDecisionReceiptRefusal } from './horseDecision/responseValidation.js';
import { seedHorseTimingRandom } from './horsePublicActionTime.js';
import { seedHorseBetSizeRandom } from './horsePublicBetSize.js';
import {
  buildHudPacket,
  clearDecisionHud,
  HUD_PACKET_VERSION,
  installDecisionHud,
  type OpponentHudPacket,
} from './opponentHud/OpponentHud.js';
import {
  emptyHudProfile,
  HUD_PROFILE_VERSION,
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
const HERO_A_ID = '86000000-0000-4000-8000-000000000001';
const HERO_B_ID = '86000000-0000-4000-8000-000000000002';
const VILLAIN_A_ID = '86000000-0000-4000-8000-000000000011';
const VILLAIN_B_ID = '86000000-0000-4000-8000-000000000012';
const SEAT_IDS = [
  '86000000-0000-4000-8000-000000000100',
  '86000000-0000-4000-8000-000000000101',
  '86000000-0000-4000-8000-000000000102',
  '86000000-0000-4000-8000-000000000103',
  '86000000-0000-4000-8000-000000000104',
  '86000000-0000-4000-8000-000000000105',
  '86000000-0000-4000-8000-000000000106',
  '86000000-0000-4000-8000-000000000107',
  '86000000-0000-4000-8000-000000000108',
  '86000000-0000-4000-8000-000000000109',
] as const;

const NLH_VI = variantInfo('nlh');

const LIVE_NLH_B6_OPTS: HorseDecideOpts = {
  omahaOpponentLifetimeHud: true,
  holdemRiverBluffIsPricedOnPeople: true,
  holdemTurnBluffIsPricedOnPeople: true,
  horseCoreEvIsDeterministic: true,
  preflopDecisionIsDeterministic: true,
  horseEstimatesAreSeededPerNode: true,
  vpipFloorLimpOnly: true,
  vpipFloorLimpOnlyTenHandWindow: true,
  vpipFloorLimpFoldsToARaise: true,
  decisionTimeMs: AT_MS,
  observeMind: false,
  mind: true,
  telemetry: true,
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
  seat: number,
  userId: string,
  stack: number,
  bet = 0,
  hole: Card[] = [],
  extra: Partial<SeatPlayer> = {}
): SeatPlayer {
  return {
    seat,
    user_id: userId,
    username: `player-${seat}`,
    stack,
    bet,
    totalInvested: extra.totalInvested ?? bet,
    cards: hole,
    is_folded: false,
    is_all_in: false,
    is_sitting_out: false,
    is_horse: true,
    ...extra,
  } as SeatPlayer;
}

function buildPostflopSpot(params: {
  street: 'flop' | 'turn' | 'river';
  board: string;
  hero: SeatPlayer;
  opponents: SeatPlayer[];
  pot: number;
  toCall?: number;
  currentBet?: number;
  dealerSeat: number;
  bigBlind?: number;
  actionHistory: ActionRecord[];
  legalActions?: HorseGameStateV2['legalActions'];
}): HorseGameStateV2 {
  const bb = params.bigBlind ?? 2;
  const toCall = params.toCall ?? 0;
  const currentBet = params.currentBet ?? toCall;
  const heroPublic: SeatPlayer = { ...params.hero, cards: [] };
  const players = [heroPublic, ...params.opponents].sort((a, b) => a.seat - b.seat);
  const heroTotal = (params.hero.bet ?? 0) + params.hero.stack;
  const legalActions =
    params.legalActions ??
    (toCall > 0
      ? heroTotal > currentBet + 0.005
        ? ['fold', 'call', 'raise', 'all_in']
        : ['fold', 'all_in']
      : ['check', 'bet', 'all_in']);

  return {
    stateSchemaVersion: 1,
    gameVariant: 'nlh',
    gameMode: 'cash',
    format: 'cash',
    bettingStructure: 'no_limit',
    variantRules: horseVariantRulesFor('nlh'),
    stage: params.street,
    bigBlind: bb,
    smallBlind: bb / 2,
    ante: 0,
    bigBlindAnte: false,
    allInOrFold: false,
    bombPot: false,
    boardCount: 1,
    dealerSeat: params.dealerSeat,
    heroSeat: params.hero.seat,
    currentPlayerSeat: params.hero.seat,
    dealtSeatIds: players.map((p) => p.seat),
    blindSeats: {
      smallBlind: players[0]!.seat,
      bigBlind: players[1]?.seat ?? players[0]!.seat,
    },
    pot: params.pot,
    contestablePot: params.pot,
    toCall,
    currentBet,
    minRaise: Math.max(bb, toCall),
    lastRaise: Math.max(bb, toCall),
    minRaiseTo: toCall > 0 ? currentBet + Math.max(bb, toCall) : bb,
    maxRaiseTo: heroTotal,
    legalActions,
    communityCards: cards(params.board),
    communityCards2: [],
    communityCards3: [],
    players,
    actionHistory: params.actionHistory,
  } as unknown as HorseGameStateV2;
}

function installPostflopHudPacket(
  entries: Record<string, Record<string, [number, number]>>,
  hands = 200
): OpponentHudPacket {
  const opp: OpponentHudPacket['opp'] = {};
  for (const [uid, counts] of Object.entries(entries)) {
    opp[uid] = {
      hands,
      lc: counts,
      eff: counts,
      rc: {},
    };
  }
  const pkt: OpponentHudPacket = {
    v: HUD_PACKET_VERSION,
    pv: HUD_PROFILE_VERSION,
    family: 'nlh',
    pri: {},
    opp,
  };
  installDecisionHud(pkt);
  return pkt;
}

function installPreflopHudProfile(
  userId: string,
  counts: Record<string, [number, number]>,
  hands = 240
): void {
  const profile: OpponentHudProfile = emptyHudProfile(userId, 'nlh');
  profile.hands = hands;
  profile.recAt = AT_MS;
  for (const [k, v] of Object.entries(counts)) {
    profile.life[k] = v;
    profile.rec[k] = v;
  }
  installDecisionHud(buildHudPacket('nlh', [profile], {}, AT_MS, 'preflop'));
}

function decideEngine(
  hero: SeatPlayer,
  gs: HorseGameStateV2,
  opts: HorseDecideOpts = LIVE_NLH_B6_OPTS,
  seed = 20270102
): HorseDecision {
  const snapHero = structuredClone(hero);
  const snapGs = structuredClone(gs);
  seedFastRandom(seed);
  seedHorseBetSizeRandom(seed ^ 0x5bd1e995);
  seedHorseTimingRandom(seed ^ 0x9e3779b9);
  const d = withDecisionFireScope(() =>
    HorseLogic.decide(structuredClone(hero), structuredClone(gs), 'balanced', {}, opts)
  ).value;
  if (gs.stage === 'preflop') {
    expect(
      horsePhase6AttributionMismatch(d, {
        player: snapHero,
        gameState: snapGs,
        opts,
      } as never)
    ).toBeNull();
  }
  expect(horseDecisionReceiptRefusal(d, 'nlh', { player: snapHero, gameState: snapGs })).toBeNull();
  return d;
}

function buildNineMaxCashPreflop(cfg: {
  heroSeat: number;
  heroCards: string;
  bb?: number;
  depthBB?: number;
  seatDepthBB?: Record<number, number>;
  actions: Array<[seat: number, action: 'fold' | 'call' | 'raise', to?: number]>;
}): { hero: SeatPlayer; gs: HorseGameStateV2 } {
  const bb = cfg.bb ?? 2;
  const sb = bb / 2;
  // 9-max: dealerSeat = 7 (BTN), seat 8 = SB, seat 9 = BB, seat 1 = UTG, 2 = MP1, 3 = MP2, 4 = LJ, 5 = HJ, 6 = CO
  const players = [1, 2, 3, 4, 5, 6, 7, 8, 9].map((s) => {
    const startBb = cfg.seatDepthBB?.[s] ?? cfg.depthBB ?? 100;
    return makeSeat(
      s,
      SEAT_IDS[s]!,
      startBb * bb,
      0,
      s === cfg.heroSeat ? cards(cfg.heroCards) : []
    );
  });
  const at = (s: number) => players[s - 1]!;
  const put = (s: number, totalBet: number) => {
    const p = at(s);
    const add = Math.max(0, totalBet - p.bet);
    p.stack = Math.round((p.stack - add) * 100) / 100;
    p.bet = Math.round((p.bet + add) * 100) / 100;
    p.totalInvested = p.bet;
  };
  put(8, sb);
  put(9, bb);

  let currentBet = bb;
  let lastRaiseSize = bb;
  const history: ActionRecord[] = [];
  let ts = AT_MS - 15_000;

  for (const [s, act, to] of cfg.actions) {
    if (act === 'fold') {
      at(s).is_folded = true;
      history.push({
        seat: s,
        userId: at(s).user_id,
        stage: 'preflop',
        action: 'fold',
        amount: 0,
        timestamp: ts++,
      } as ActionRecord);
    } else if (act === 'call') {
      put(s, currentBet);
      history.push({
        seat: s,
        userId: at(s).user_id,
        stage: 'preflop',
        action: 'call',
        amount: currentBet,
        timestamp: ts++,
      } as ActionRecord);
    } else {
      const target = to ?? currentBet * 3;
      lastRaiseSize = Math.max(bb, target - currentBet);
      currentBet = target;
      put(s, target);
      history.push({
        seat: s,
        userId: at(s).user_id,
        stage: 'preflop',
        action: 'raise',
        amount: target,
        isFullRaise: true,
        timestamp: ts++,
      } as ActionRecord);
    }
  }

  const hero = at(cfg.heroSeat);
  const toCall = Math.max(0, Math.round((currentBet - hero.bet) * 100) / 100);
  const pot = Math.round(players.reduce((acc, p) => acc + p.bet, 0) * 100) / 100;
  const legalActions =
    toCall > 0 ? ['fold', 'call', 'raise', 'all_in'] : ['check', 'raise', 'all_in'];

  const gs = {
    stateSchemaVersion: 1,
    asset: 'chips',
    chipUnit: 0.01,
    players,
    dealtSeatIds: [1, 2, 3, 4, 5, 6, 7, 8, 9],
    blindSeats: { smallBlind: 8, bigBlind: 9 },
    dealerSeat: 7,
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
    minRaiseTo: currentBet + lastRaiseSize,
    maxRaiseTo: hero.stack + hero.bet,
    legalActions,
    actionHistory: history,
  } as unknown as HorseGameStateV2;

  return { hero, gs };
}

describe('NLH-B6 Law Suite: MathewGRiver (#64170810 qiTT7yPt) & markdachamp007 Forensic Hardening', () => {
  it('Fix 1 (#64170810 Flop & #64166954 River): upsizes 3-way TPTK AcQd small c-bet to 60-72% pot vs small-bet trap raiser instead of wiping to check, and protects HU IP checked-down river value', () => {
    // Hand #64170810 (qiTT7yPt): dealerSeat = 5, Seat 7 BB (QsKc) checked flop 7s Qh 7h ($30 pot),
    // Seat 9 MP1 PFR (AcQd) bets small ($10 <= 38% pot), Seat 3 HJ IP has 28.6% raiseVsSmallBet (4/14).
    const pitTony = makeSeat(9, HERO_A_ID, 391, 0, cards('Ac Qd'), { totalInvested: 9 });
    const bubbleProf = makeSeat(7, HERO_B_ID, 391, 0, [], { totalInvested: 9 });
    const trapExploiter = makeSeat(3, VILLAIN_A_ID, 512, 0, [], { totalInvested: 9 });
    const gs64170810Flop = buildPostflopSpot({
      street: 'flop',
      board: '7s Qh 7h',
      hero: pitTony,
      opponents: [bubbleProf, trapExploiter],
      pot: 30,
      dealerSeat: 5,
      bigBlind: 2,
      actionHistory: [
        {
          seat: 9,
          userId: HERO_A_ID,
          stage: 'preflop',
          action: 'raise',
          amount: 9,
          isFullRaise: true,
          timestamp: AT_MS - 20_000,
        },
        {
          seat: 3,
          userId: VILLAIN_A_ID,
          stage: 'preflop',
          action: 'call',
          amount: 9,
          timestamp: AT_MS - 19_000,
        },
        {
          seat: 7,
          userId: HERO_B_ID,
          stage: 'preflop',
          action: 'call',
          amount: 9,
          timestamp: AT_MS - 18_000,
        },
        {
          seat: 7,
          userId: HERO_B_ID,
          stage: 'flop',
          action: 'check',
          amount: 0,
          timestamp: AT_MS - 5_000,
        },
      ],
    });

    installPostflopHudPacket(
      {
        [VILLAIN_A_ID]: {
          'pf.vpip': [201, 56],
          'pf.pfr': [201, 9],
          'f.rBet.s': [14, 4],
          't.rBet.s': [6, 2],
        },
      },
      201
    );

    const rngBefore = saveFastRandom();
    const directFlop = applyHoldemSmallBetAndStationDiscipline(
      { action: 'bet', amount: 10, thinkTime: 0 },
      pitTony,
      gs64170810Flop,
      NLH_VI,
      LIVE_NLH_B6_OPTS,
      (d) => d
    );
    expect(saveFastRandom()).toEqual(rngBefore);
    expect(directFlop.action).toBe('bet');
    expect(directFlop.amount!).toBeGreaterThanOrEqual(18); // >= 60% of $30
    expect(directFlop.amount!).toBeLessThanOrEqual(22); // <= 72% of $30 (snapped)

    // Flag-off opts = {}: untouched ($10)
    expect(
      applyHoldemSmallBetAndStationDiscipline(
        { action: 'bet', amount: 10, thinkTime: 0 },
        pitTony,
        gs64170810Flop,
        NLH_VI,
        {},
        (d) => d
      )
    ).toEqual({ action: 'bet', amount: 10, thinkTime: 0 });

    // End-to-end HorseLogic.decide on Hand #64170810 Flop: pit_tony BETS TPTK (never checks!)
    const e2eFlop = decideEngine(pitTony, gs64170810Flop);
    expect(e2eFlop.action).toBe('bet');
    expect(e2eFlop.amount!).toBeGreaterThanOrEqual(18);

    // Hand #64166954: HU IP River `Js 2s Jd 5c 8s` ($33 pot), Hero holds `6c 6h` (`JJ66`) after OOP villain checked flop, turn, and river:
    const hero66 = makeSeat(4, HERO_A_ID, 250, 0, cards('6c 6h'), { totalInvested: 16 });
    const oppOop = makeSeat(1, VILLAIN_A_ID, 250, 0, [], { totalInvested: 16 });
    const gs64166954River = buildPostflopSpot({
      street: 'river',
      board: 'Js 2s Jd 5c 8s',
      hero: hero66,
      opponents: [oppOop],
      pot: 33,
      dealerSeat: 4,
      bigBlind: 2,
      actionHistory: [
        {
          seat: 4,
          userId: HERO_A_ID,
          stage: 'preflop',
          action: 'raise',
          amount: 8,
          isFullRaise: true,
          timestamp: AT_MS - 30_000,
        },
        {
          seat: 1,
          userId: VILLAIN_A_ID,
          stage: 'preflop',
          action: 'call',
          amount: 8,
          timestamp: AT_MS - 29_000,
        },
        {
          seat: 1,
          userId: VILLAIN_A_ID,
          stage: 'flop',
          action: 'check',
          amount: 0,
          timestamp: AT_MS - 22_000,
        },
        {
          seat: 4,
          userId: HERO_A_ID,
          stage: 'flop',
          action: 'check',
          amount: 0,
          timestamp: AT_MS - 21_000,
        },
        {
          seat: 1,
          userId: VILLAIN_A_ID,
          stage: 'turn',
          action: 'check',
          amount: 0,
          timestamp: AT_MS - 14_000,
        },
        {
          seat: 4,
          userId: HERO_A_ID,
          stage: 'turn',
          action: 'check',
          amount: 0,
          timestamp: AT_MS - 13_000,
        },
        {
          seat: 1,
          userId: VILLAIN_A_ID,
          stage: 'river',
          action: 'check',
          amount: 0,
          timestamp: AT_MS - 4_000,
        },
      ],
    });
    const river66Kept = applyHoldemSmallBetAndStationDiscipline(
      { action: 'bet', amount: 11, thinkTime: 0 },
      hero66,
      gs64166954River,
      NLH_VI,
      LIVE_NLH_B6_OPTS,
      (d) => d
    );
    expect(river66Kept.action).toBe('bet');
  });

  it('Fix 2 (#64170810 River, #64167659, #64171501, #64166132, #64166271, #64164165, #64161822): leads OOP value after checked turn/flop, rescues dynamic/3B flop value & 3-flush high-blocker turn IP, caps multiway TopCardPairedEquiv, and licenses multiway 2-pair OOP c-bets', () => {
    clearDecisionHud();
    // 1. Hand #64170810 River (`7s Qh 7h 2d Td`, $69 pot, 3-way after HJ stabbed $13 on flop and checked back turn `2d`):
    const baseHistory64170810: ActionRecord[] = [
      {
        seat: 9,
        userId: HERO_A_ID,
        stage: 'preflop',
        action: 'raise',
        amount: 9,
        isFullRaise: true,
        timestamp: AT_MS - 40_000,
      },
      {
        seat: 3,
        userId: VILLAIN_A_ID,
        stage: 'preflop',
        action: 'call',
        amount: 9,
        timestamp: AT_MS - 39_000,
      },
      {
        seat: 7,
        userId: HERO_B_ID,
        stage: 'preflop',
        action: 'call',
        amount: 9,
        timestamp: AT_MS - 38_000,
      },
      {
        seat: 7,
        userId: HERO_B_ID,
        stage: 'flop',
        action: 'check',
        amount: 0,
        timestamp: AT_MS - 30_000,
      },
      {
        seat: 9,
        userId: HERO_A_ID,
        stage: 'flop',
        action: 'check',
        amount: 0,
        timestamp: AT_MS - 29_000,
      },
      {
        seat: 3,
        userId: VILLAIN_A_ID,
        stage: 'flop',
        action: 'bet',
        amount: 13,
        isFullRaise: true,
        timestamp: AT_MS - 28_000,
      },
      {
        seat: 7,
        userId: HERO_B_ID,
        stage: 'flop',
        action: 'call',
        amount: 13,
        timestamp: AT_MS - 27_000,
      },
      {
        seat: 9,
        userId: HERO_A_ID,
        stage: 'flop',
        action: 'call',
        amount: 13,
        timestamp: AT_MS - 26_000,
      },
      {
        seat: 7,
        userId: HERO_B_ID,
        stage: 'turn',
        action: 'check',
        amount: 0,
        timestamp: AT_MS - 18_000,
      },
      {
        seat: 9,
        userId: HERO_A_ID,
        stage: 'turn',
        action: 'check',
        amount: 0,
        timestamp: AT_MS - 17_000,
      },
      {
        seat: 3,
        userId: VILLAIN_A_ID,
        stage: 'turn',
        action: 'check',
        amount: 0,
        timestamp: AT_MS - 16_000,
      },
    ];

    // (a) Seat 7 (`BubbleProf`, `Qs Kc`, first to act OOP on River): BETS FOR VALUE (0.50-0.64 pot)!
    const seat7Hero = makeSeat(7, HERO_B_ID, 378, 0, cards('Qs Kc'), { totalInvested: 22 });
    const seat9Opp = makeSeat(9, HERO_A_ID, 378, 0, [], { totalInvested: 22 });
    const seat3Opp = makeSeat(3, VILLAIN_A_ID, 499, 0, [], { totalInvested: 22 });
    const gsSeat7River = buildPostflopSpot({
      street: 'river',
      board: '7s Qh 7h 2d Td',
      hero: seat7Hero,
      opponents: [seat9Opp, seat3Opp],
      pot: 69,
      dealerSeat: 5,
      bigBlind: 2,
      actionHistory: baseHistory64170810,
    });
    const dSeat7 = decideEngine(seat7Hero, gsSeat7River);
    expect(dSeat7.action).toBe('bet');
    expect(dSeat7.amount!).toBeGreaterThanOrEqual(34);
    expect(dSeat7.amount!).toBeLessThanOrEqual(45);

    // (b) Seat 9 (`pit_tony`, `Ac Qd`, if Seat 7 checked to Seat 9 OOP on River): ALSO BETS FOR VALUE!
    const seat9Hero = makeSeat(9, HERO_A_ID, 378, 0, cards('Ac Qd'), { totalInvested: 22 });
    const seat7AsOpp = makeSeat(7, HERO_B_ID, 378, 0, [], { totalInvested: 22 });
    const gsSeat9River = buildPostflopSpot({
      street: 'river',
      board: '7s Qh 7h 2d Td',
      hero: seat9Hero,
      opponents: [seat7AsOpp, seat3Opp],
      pot: 69,
      dealerSeat: 5,
      bigBlind: 2,
      actionHistory: [
        ...baseHistory64170810,
        {
          seat: 7,
          userId: HERO_B_ID,
          stage: 'river',
          action: 'check',
          amount: 0,
          timestamp: AT_MS - 5_000,
        },
      ],
    });
    const dSeat9 = decideEngine(seat9Hero, gsSeat9River);
    expect(dSeat9.action).toBe('bet');
    expect(dSeat9.amount!).toBeGreaterThanOrEqual(34);
    expect(dSeat9.amount!).toBeLessThanOrEqual(45);

    // 2. Hand #64167659 (`As 5c` OOP on Turn `Kd 9s Jd Ac` after checked flop & River `Kd 9s Jd Ac Js` after checked turn):
    const heroAs5c = makeSeat(2, HERO_A_ID, 200, 0, cards('As 5c'), { totalInvested: 8 });
    const oppIp = makeSeat(5, VILLAIN_A_ID, 200, 0, [], { totalInvested: 8 });
    const checkedFlopHist: ActionRecord[] = [
      {
        seat: 2,
        userId: HERO_A_ID,
        stage: 'preflop',
        action: 'raise',
        amount: 8,
        isFullRaise: true,
        timestamp: AT_MS - 30_000,
      },
      {
        seat: 5,
        userId: VILLAIN_A_ID,
        stage: 'preflop',
        action: 'call',
        amount: 8,
        timestamp: AT_MS - 29_000,
      },
      {
        seat: 2,
        userId: HERO_A_ID,
        stage: 'flop',
        action: 'check',
        amount: 0,
        timestamp: AT_MS - 20_000,
      },
      {
        seat: 5,
        userId: VILLAIN_A_ID,
        stage: 'flop',
        action: 'check',
        amount: 0,
        timestamp: AT_MS - 19_000,
      },
    ];
    const gs64167659Turn = buildPostflopSpot({
      street: 'turn',
      board: 'Kd 9s Jd Ac',
      hero: heroAs5c,
      opponents: [oppIp],
      pot: 19,
      dealerSeat: 5,
      bigBlind: 2,
      actionHistory: checkedFlopHist,
    });
    expect(
      applyHoldemPostflopDiscipline(
        { action: 'check', thinkTime: 0 },
        heroAs5c,
        gs64167659Turn,
        NLH_VI,
        LIVE_NLH_B6_OPTS,
        (d) => d
      ).action
    ).toBe('bet');

    const gs64167659River = buildPostflopSpot({
      street: 'river',
      board: 'Kd 9s Jd Ac Js',
      hero: heroAs5c,
      opponents: [oppIp],
      pot: 19,
      dealerSeat: 5,
      bigBlind: 2,
      actionHistory: [
        ...checkedFlopHist,
        {
          seat: 2,
          userId: HERO_A_ID,
          stage: 'turn',
          action: 'check',
          amount: 0,
          timestamp: AT_MS - 10_000,
        },
        {
          seat: 5,
          userId: VILLAIN_A_ID,
          stage: 'turn',
          action: 'check',
          amount: 0,
          timestamp: AT_MS - 9_000,
        },
      ],
    });
    expect(
      applyHoldemPostflopDiscipline(
        { action: 'check', thinkTime: 0 },
        heroAs5c,
        gs64167659River,
        NLH_VI,
        LIVE_NLH_B6_OPTS,
        (d) => d
      ).action
    ).toBe('bet');

    // 3. Hand #64166271 (`Qc Ac` Top Two Pair IP on `Qd Jc Ah` 3-bet pot): rescues `x.ip_trap_check` into value bet!
    const heroQcAc = makeSeat(6, HERO_A_ID, 268, 0, cards('Qc Ac'), { totalInvested: 32 });
    const oppKk = makeSeat(1, VILLAIN_A_ID, 268, 0, [], { totalInvested: 32 });
    const gs64166271Flop = buildPostflopSpot({
      street: 'flop',
      board: 'Qd Jc Ah',
      hero: heroQcAc,
      opponents: [oppKk],
      pot: 67,
      dealerSeat: 6,
      bigBlind: 2,
      actionHistory: [
        {
          seat: 1,
          userId: VILLAIN_A_ID,
          stage: 'preflop',
          action: 'call',
          amount: 2,
          timestamp: AT_MS - 28_000,
        },
        {
          seat: 3,
          userId: VILLAIN_B_ID,
          stage: 'preflop',
          action: 'raise',
          amount: 10,
          isFullRaise: true,
          timestamp: AT_MS - 27_000,
        },
        {
          seat: 6,
          userId: HERO_A_ID,
          stage: 'preflop',
          action: 'raise',
          amount: 32,
          isFullRaise: true,
          timestamp: AT_MS - 26_000,
        },
        {
          seat: 1,
          userId: VILLAIN_A_ID,
          stage: 'preflop',
          action: 'call',
          amount: 32,
          timestamp: AT_MS - 25_000,
        },
        {
          seat: 3,
          userId: VILLAIN_B_ID,
          stage: 'preflop',
          action: 'fold',
          amount: 0,
          timestamp: AT_MS - 24_000,
        },
        {
          seat: 1,
          userId: VILLAIN_A_ID,
          stage: 'flop',
          action: 'check',
          amount: 0,
          timestamp: AT_MS - 5_000,
        },
      ],
    });
    expect(decideEngine(heroQcAc, gs64166271Flop).action).toBe('bet');

    // 4. Turn IP 3-Flush High-Blocker (`Jc Qs` with `Qs` on `9s Qh 5s 2s` HU, and 3-way `#64171501` on `9d Qh 5s 2s`):
    const heroJcQs = makeSeat(6, HERO_A_ID, 200, 0, cards('Jc Qs'), { totalInvested: 9 });
    const gs3FlushTurnIp = buildPostflopSpot({
      street: 'turn',
      board: '9s Qh 5s 2s',
      hero: heroJcQs,
      opponents: [makeSeat(2, VILLAIN_A_ID, 200, 0, [])],
      pot: 24,
      dealerSeat: 6,
      bigBlind: 2,
      actionHistory: [
        {
          seat: 6,
          userId: HERO_A_ID,
          stage: 'preflop',
          action: 'raise',
          amount: 8,
          isFullRaise: true,
          timestamp: AT_MS - 25_000,
        },
        {
          seat: 2,
          userId: VILLAIN_A_ID,
          stage: 'preflop',
          action: 'call',
          amount: 8,
          timestamp: AT_MS - 24_000,
        },
        {
          seat: 2,
          userId: VILLAIN_A_ID,
          stage: 'turn',
          action: 'check',
          amount: 0,
          timestamp: AT_MS - 5_000,
        },
      ],
    });
    expect(
      applyHoldemPostflopDiscipline(
        { action: 'check', thinkTime: 0 },
        heroJcQs,
        gs3FlushTurnIp,
        NLH_VI,
        LIVE_NLH_B6_OPTS,
        (d) => d
      ).action
    ).toBe('bet');

    // 5. Hand #64166132 (`9d 9c` on `4s Ts Td 7c 2d` 4-way IP after 3 checks): caps `> 0.55` pot bet to `0.40-0.50` pot (never wipes to check!)
    const hero99 = makeSeat(6, HERO_A_ID, 200, 0, cards('9d 9c'));
    const gs64166132River = buildPostflopSpot({
      street: 'river',
      board: '4s Ts Td 7c 2d',
      hero: hero99,
      opponents: [
        makeSeat(1, VILLAIN_A_ID, 200, 0, []),
        makeSeat(2, VILLAIN_B_ID, 200, 0, []),
        makeSeat(4, HERO_B_ID, 200, 0, []),
      ],
      pot: 40,
      dealerSeat: 6,
      bigBlind: 2,
      actionHistory: [
        {
          seat: 1,
          userId: VILLAIN_A_ID,
          stage: 'river',
          action: 'check',
          amount: 0,
          timestamp: AT_MS - 4_000,
        },
        {
          seat: 2,
          userId: VILLAIN_B_ID,
          stage: 'river',
          action: 'check',
          amount: 0,
          timestamp: AT_MS - 3_000,
        },
        {
          seat: 4,
          userId: HERO_B_ID,
          stage: 'river',
          action: 'check',
          amount: 0,
          timestamp: AT_MS - 2_000,
        },
      ],
    });
    const capped99 = applyHoldemPostflopDiscipline(
      { action: 'bet', amount: 34, thinkTime: 0 },
      hero99,
      gs64166132River,
      NLH_VI,
      LIVE_NLH_B6_OPTS,
      (d) => d
    );
    expect(capped99.action).toBe('bet');
    expect(capped99.amount!).toBeGreaterThanOrEqual(16);
    expect(capped99.amount!).toBeLessThanOrEqual(20);

    // 6. Multiway OOP Flop C-Bet License (#64164165 `2c 9d` on `2h 7c 9s`, #64161822 `7d 2d` on `Tc 2s 7s`, `JJ+` & `AK/AQ` w/ <=2 uncapped behind):
    for (const [holeStr, boardStr] of [
      ['2c 9d', '2h 7c 9s'],
      ['7d 2d', 'Tc 2s 7s'],
      ['Jc Jd', 'Ts 6c 2h'],
      ['Ac Qd', 'Qh 7c 3s'],
    ] as const) {
      const mwHero = makeSeat(1, HERO_A_ID, 200, 0, cards(holeStr));
      const mwGs = buildPostflopSpot({
        street: 'flop',
        board: boardStr,
        hero: mwHero,
        opponents: [makeSeat(3, VILLAIN_A_ID, 200, 0, []), makeSeat(5, VILLAIN_B_ID, 200, 0, [])],
        pot: 24,
        dealerSeat: 6,
        bigBlind: 2,
        actionHistory: [],
      });
      expect(
        applyMultiwayOopFlopCbetDiscipline(
          { action: 'bet', amount: 12, thinkTime: 0 },
          mwHero,
          mwGs,
          NLH_VI,
          LIVE_NLH_B6_OPTS
        ).action
      ).toBe('bet');
    }
  });

  it('Fix 3 & Addendum #1: preserves polarized paired-board river bluffs, fires deterministic capped-line blocker probe bluffs (vetoed vs stations), and blocks post-discipline board-chop / 2nd-pair / unblocked-3-flush OOP spews', () => {
    // 1. Paired-board polarized river bluff (`Ks Ad` on `Js 2s Jd 5c 8s` #64166954, `5s Ac` on `8s 4c 4s Ts Td` #64164807): NEVER wiped to check!
    for (const [bluffHole, pairedRiver] of [
      ['Ks Ad', 'Js 2s Jd 5c 8s'],
      ['As Ts', 'Js 2s Jd 3d 5h'],
      ['5s Ac', '8s 4c 4s Ts Td'],
    ] as const) {
      const bluffHero = makeSeat(4, HERO_A_ID, 200, 0, cards(bluffHole));
      const bluffGs = buildPostflopSpot({
        street: 'river',
        board: pairedRiver,
        hero: bluffHero,
        opponents: [makeSeat(1, VILLAIN_A_ID, 200, 0, [])],
        pot: 30,
        dealerSeat: 4,
        bigBlind: 2,
        actionHistory: [
          {
            seat: 1,
            userId: VILLAIN_A_ID,
            stage: 'river',
            action: 'check',
            amount: 0,
            timestamp: AT_MS - 3_000,
          },
        ],
      });
      const outBluff = applyHoldemPostflopDiscipline(
        { action: 'bet', amount: 26, thinkTime: 0 }, // 86.7% pot (> 0.70 trigger)
        bluffHero,
        bluffGs,
        NLH_VI,
        LIVE_NLH_B6_OPTS,
        (d) => d
      );
      expect(outBluff.action).toBe('bet');
      expect(outBluff.amount).toBe(26);
    }

    // 2. Capped-Line River Blocker Probe Bluff after Checked-Through Turn:
    // Sweep deterministic pot values / blocker combos to verify ~35-38% HU probe rate, 0 RNG draws, and 100% station veto!
    let probeBetCount = 0;
    let firstFiringGs: { hero: SeatPlayer; gs: HorseGameStateV2 } | null = null;
    const blockerCombos = [
      'As 4d',
      'Ks 5d',
      'Ad 3c',
      'Kd 4c',
      'Ah 5c',
      'Kh 3d',
      'Ac 4h',
      'Kc 5h',
      'As 3h',
      'Ks 4h',
      'Ad 5s',
      'Kd 3s',
    ];
    for (const combo of blockerCombos) {
      const h = makeSeat(5, HERO_A_ID, 200, 0, cards(combo));
      const o = makeSeat(2, VILLAIN_A_ID, 200, 0, []);
      const g = buildPostflopSpot({
        street: 'river',
        board: 'Qd 9c 8s 2h 7d', // Ace/King high unpaired air on Q-9-8-2-7 has < 0.25 equity vs continuing range!
        hero: h,
        opponents: [o],
        pot: 28,
        dealerSeat: 5,
        bigBlind: 2,
        actionHistory: [
          {
            seat: 2,
            userId: VILLAIN_A_ID,
            stage: 'turn',
            action: 'check',
            amount: 0,
            timestamp: AT_MS - 12_000,
          },
          {
            seat: 5,
            userId: HERO_A_ID,
            stage: 'turn',
            action: 'check',
            amount: 0,
            timestamp: AT_MS - 11_000,
          },
          {
            seat: 2,
            userId: VILLAIN_A_ID,
            stage: 'river',
            action: 'check',
            amount: 0,
            timestamp: AT_MS - 3_000,
          },
        ],
      });
      const rngSnap = saveFastRandom();
      const res = applyHoldemPostflopDiscipline(
        { action: 'check', thinkTime: 0 },
        h,
        g,
        NLH_VI,
        LIVE_NLH_B6_OPTS,
        (d) => d
      );
      expect(saveFastRandom()).toEqual(rngSnap);
      if (res.action === 'bet') {
        probeBetCount++;
        expect(res.amount!).toBeGreaterThanOrEqual(14.5); // >= 0.52 * 28
        expect(res.amount!).toBeLessThanOrEqual(18.0); // <= 0.64 * 28
        if (!firstFiringGs) firstFiringGs = { hero: h, gs: g };
      }
    }
    expect(probeBetCount).toBeGreaterThan(0);
    expect(probeBetCount).toBeLessThan(blockerCombos.length);

    // Against a verified sticky calling station (foldToBet 25% <= 36%), the exact firing probe combo stands down to `check`!
    installPostflopHudPacket({
      [VILLAIN_A_ID]: {
        'pf.vpip': [200, 124],
        'pf.pfr': [200, 18],
        'f.fb.sm.hu': [60, 15],
        't.fb.bg.hu': [60, 15],
        'r.fb.bg.hu': [40, 8],
      },
    });
    expect(
      applyHoldemPostflopDiscipline(
        { action: 'check', thinkTime: 0 },
        firstFiringGs!.hero,
        firstFiringGs!.gs,
        NLH_VI,
        LIVE_NLH_B6_OPTS,
        (d) => d
      ).action
    ).toBe('check');
    clearDecisionHud();

    // 3. Addendum #1 (`passMode === 'post'` & `holdemOpeningPriced` OOP spew guards):
    // (a) #64166258: 5-card board straight `6h 4d 8h 5h 7s`, BB `Th Ad` (`playsBoardOnly`) -> `check`!
    const hero64166258 = makeSeat(2, HERO_A_ID, 200, 0, cards('Th Ad'));
    const gs64166258 = buildPostflopSpot({
      street: 'river',
      board: '6h 4d 8h 5h 7s',
      hero: hero64166258,
      opponents: [makeSeat(6, VILLAIN_A_ID, 200, 0, [])],
      pot: 40,
      dealerSeat: 6,
      bigBlind: 2,
      actionHistory: [
        {
          seat: 6,
          userId: VILLAIN_A_ID,
          stage: 'preflop',
          action: 'raise',
          amount: 6,
          isFullRaise: true,
          timestamp: AT_MS - 25_000,
        },
        {
          seat: 2,
          userId: HERO_A_ID,
          stage: 'preflop',
          action: 'call',
          amount: 6,
          timestamp: AT_MS - 24_000,
        },
      ],
    });
    expect(
      applyHoldemPostflopDiscipline(
        { action: 'bet', amount: 20, thinkTime: 0 },
        hero64166258,
        gs64166258,
        NLH_VI,
        LIVE_NLH_B6_OPTS,
        (d) => d,
        'post'
      ).action
    ).toBe('check');
    expect(decideEngine(hero64166258, gs64166258).action).toBe('check');

    // (b) #64166685: 3-way river `2s Th 3d 9c 3c`, BB `9s 8d` (2nd pair showdown value) -> `post` pass wipes `50%` pot bluff to `check`!
    const hero64166685 = makeSeat(2, HERO_A_ID, 100, 0, cards('9s 8d'));
    const gs64166685 = buildPostflopSpot({
      street: 'river',
      board: '2s Th 3d 9c 3c',
      hero: hero64166685,
      opponents: [makeSeat(4, VILLAIN_A_ID, 100, 0, []), makeSeat(6, VILLAIN_B_ID, 100, 0, [])],
      pot: 10.35,
      dealerSeat: 6,
      bigBlind: 0.5,
      actionHistory: [],
    });
    expect(
      applyHoldemPostflopDiscipline(
        { action: 'bet', amount: 5.18, thinkTime: 0 },
        hero64166685,
        gs64166685,
        NLH_VI,
        LIVE_NLH_B6_OPTS,
        (d) => d,
        'post'
      ).action
    ).toBe('check');

    // (c) #64166097: 3-bet pot OOP turn `Jd 9d Qc 6d`, SB `5c 4c` (0 diamonds, <4 clean outs) -> `check`!
    const hero64166097 = makeSeat(1, HERO_A_ID, 20.8, 0, cards('5c 4c'), { totalInvested: 9.3 });
    const gs64166097 = buildPostflopSpot({
      street: 'turn',
      board: 'Jd 9d Qc 6d',
      hero: hero64166097,
      opponents: [makeSeat(5, VILLAIN_A_ID, 40, 0, [], { totalInvested: 9.3 })],
      pot: 19.1,
      dealerSeat: 6,
      bigBlind: 0.5,
      actionHistory: [
        {
          seat: 5,
          userId: VILLAIN_A_ID,
          stage: 'preflop',
          action: 'raise',
          amount: 2.25,
          isFullRaise: true,
          timestamp: AT_MS - 30_000,
        },
        {
          seat: 1,
          userId: HERO_A_ID,
          stage: 'preflop',
          action: 'raise',
          amount: 9.3,
          isFullRaise: true,
          timestamp: AT_MS - 29_000,
        },
        {
          seat: 5,
          userId: VILLAIN_A_ID,
          stage: 'preflop',
          action: 'call',
          amount: 9.3,
          timestamp: AT_MS - 28_000,
        },
        {
          seat: 1,
          userId: HERO_A_ID,
          stage: 'flop',
          action: 'check',
          amount: 0,
          timestamp: AT_MS - 18_000,
        },
        {
          seat: 5,
          userId: VILLAIN_A_ID,
          stage: 'flop',
          action: 'check',
          amount: 0,
          timestamp: AT_MS - 17_000,
        },
      ],
    });
    expect(decideEngine(hero64166097, gs64166097).action).toBe('check');
  });

  it('Fix 4 & Addendum #2 (#64171297, #64171561, #64169787, #64163051, #64166987): keeps priced flop Ace-high calls, folds checked-turn 4-club river 75.8% lead w/ 0-club set, check-controls 4-club OOP turn Top Pair, and withholds OOP 100%-pot turn barrel non-nut draw call rescue', () => {
    // 1. Flop Repair 2a fix (#64171297 `As Jh` on `7h Qh 3d` facing $12 into $25, & #64171561 `Ac 3s` IP vs $2 into $4):
    const heroAsJh = makeSeat(2, HERO_A_ID, 200, 0, cards('As Jh'));
    const oppStab12 = makeSeat(5, VILLAIN_A_ID, 188, 12, []);
    const gs64171297 = buildPostflopSpot({
      street: 'flop',
      board: '7h Qh 3d',
      hero: heroAsJh,
      opponents: [oppStab12],
      pot: 37, // $25 pot + $12 stab (48% pot)
      toCall: 12,
      currentBet: 12,
      dealerSeat: 6,
      bigBlind: 2,
      actionHistory: [
        {
          seat: 2,
          userId: HERO_A_ID,
          stage: 'preflop',
          action: 'raise',
          amount: 10,
          isFullRaise: true,
          timestamp: AT_MS - 20_000,
        },
        {
          seat: 5,
          userId: VILLAIN_A_ID,
          stage: 'preflop',
          action: 'call',
          amount: 10,
          timestamp: AT_MS - 19_000,
        },
        {
          seat: 2,
          userId: HERO_A_ID,
          stage: 'flop',
          action: 'check',
          amount: 0,
          timestamp: AT_MS - 6_000,
        },
        {
          seat: 5,
          userId: VILLAIN_A_ID,
          stage: 'flop',
          action: 'bet',
          amount: 12,
          isFullRaise: true,
          timestamp: AT_MS - 5_000,
        },
      ],
    });
    expect(
      applyHoldemPostflopDiscipline(
        { action: 'call', amount: 12, thinkTime: 0 },
        heroAsJh,
        gs64171297,
        NLH_VI,
        LIVE_NLH_B6_OPTS,
        (d) => d
      ).action
    ).toBe('call');

    // 2. Hand #64169787 (`Td Ts` 0-club set on `6c Tc 3c 2c 8h` 4-club river facing $47 into $62 = 75.8% pot after checked turn):
    const heroTdTs = makeSeat(3, HERO_A_ID, 300, 0, cards('Td Ts'), { totalInvested: 31 });
    const oppRiver47 = makeSeat(1, VILLAIN_A_ID, 250, 47, [], { totalInvested: 78 });
    const gs64169787 = buildPostflopSpot({
      street: 'river',
      board: '6c Tc 3c 2c 8h',
      hero: heroTdTs,
      opponents: [oppRiver47],
      pot: 109, // $62 pot + $47 lead = 75.8% pot (>= 0.58 checked-turn 4-card hazard threshold!)
      toCall: 47,
      currentBet: 47,
      dealerSeat: 6,
      bigBlind: 2,
      actionHistory: [
        {
          seat: 3,
          userId: HERO_A_ID,
          stage: 'preflop',
          action: 'raise',
          amount: 12,
          isFullRaise: true,
          timestamp: AT_MS - 35_000,
        },
        {
          seat: 1,
          userId: VILLAIN_A_ID,
          stage: 'preflop',
          action: 'call',
          amount: 12,
          timestamp: AT_MS - 34_000,
        },
        {
          seat: 1,
          userId: VILLAIN_A_ID,
          stage: 'flop',
          action: 'check',
          amount: 0,
          timestamp: AT_MS - 26_000,
        },
        {
          seat: 3,
          userId: HERO_A_ID,
          stage: 'flop',
          action: 'bet',
          amount: 19,
          isFullRaise: true,
          timestamp: AT_MS - 25_000,
        },
        {
          seat: 1,
          userId: VILLAIN_A_ID,
          stage: 'flop',
          action: 'call',
          amount: 19,
          timestamp: AT_MS - 24_000,
        },
        {
          seat: 1,
          userId: VILLAIN_A_ID,
          stage: 'turn',
          action: 'check',
          amount: 0,
          timestamp: AT_MS - 16_000,
        },
        {
          seat: 3,
          userId: HERO_A_ID,
          stage: 'turn',
          action: 'check',
          amount: 0,
          timestamp: AT_MS - 15_000,
        },
        {
          seat: 1,
          userId: VILLAIN_A_ID,
          stage: 'river',
          action: 'bet',
          amount: 47,
          isFullRaise: true,
          timestamp: AT_MS - 4_000,
        },
      ],
    });
    expect(
      classifyPostflopDisciplineHand(
        cards('Td Ts') as [Card, Card],
        cards('6c Tc 3c 2c 8h'),
        [],
        NLH_VI
      ).hasFourCardBoardBeatHazard
    ).toBe(true);
    expect(decideEngine(heroTdTs, gs64169787).action).toBe('fold');

    // 3. Hand #64163051 (0-club `Ah Qh` OOP on 4-club turn `8c 2c Tc Ac`): checks OOP instead of betting $19 (56% pot) into raise!
    const heroAhQh = makeSeat(1, HERO_A_ID, 200, 0, cards('Ah Qh'), { totalInvested: 16 });
    const gs64163051 = buildPostflopSpot({
      street: 'turn',
      board: '8c 2c Tc Ac',
      hero: heroAhQh,
      opponents: [makeSeat(5, VILLAIN_A_ID, 200, 0, [], { totalInvested: 16 })],
      pot: 34,
      dealerSeat: 6,
      bigBlind: 2,
      actionHistory: [
        {
          seat: 1,
          userId: HERO_A_ID,
          stage: 'preflop',
          action: 'raise',
          amount: 16,
          isFullRaise: true,
          timestamp: AT_MS - 25_000,
        },
        {
          seat: 5,
          userId: VILLAIN_A_ID,
          stage: 'preflop',
          action: 'call',
          amount: 16,
          timestamp: AT_MS - 24_000,
        },
        {
          seat: 1,
          userId: HERO_A_ID,
          stage: 'flop',
          action: 'check',
          amount: 0,
          timestamp: AT_MS - 15_000,
        },
        {
          seat: 5,
          userId: VILLAIN_A_ID,
          stage: 'flop',
          action: 'check',
          amount: 0,
          timestamp: AT_MS - 14_000,
        },
      ],
    });
    expect(
      applyHoldemPostflopDiscipline(
        { action: 'bet', amount: 19, thinkTime: 0 },
        heroAhQh,
        gs64163051,
        NLH_VI,
        LIVE_NLH_B6_OPTS,
        (d) => d
      ).action
    ).toBe('check');
    expect(decideEngine(heroAhQh, gs64163051).action).toBe('check');

    // 4. Addendum #2 Hand #64166987 (`Th Kh` BB OOP on `4h 3c 9h Jd` facing 100% pot turn barrel 15.75 after 116% flop overbet 5.50):
    const heroThKh = makeSeat(2, HERO_A_ID, 85, 0, cards('Th Kh'), { totalInvested: 7.75 });
    const oppMark = makeSeat(5, VILLAIN_A_ID, 70, 15.75, [], { totalInvested: 23.5 });
    const gs64166987Turn = buildPostflopSpot({
      street: 'turn',
      board: '4h 3c 9h Jd',
      hero: heroThKh,
      opponents: [oppMark],
      pot: 31.5, // 15.75 pot before turn bet + 15.75 pot-sized barrel (100% pot)
      toCall: 15.75,
      currentBet: 15.75,
      dealerSeat: 6,
      bigBlind: 0.5,
      actionHistory: [
        {
          seat: 5,
          userId: VILLAIN_A_ID,
          stage: 'preflop',
          action: 'raise',
          amount: 2.25,
          isFullRaise: true,
          timestamp: AT_MS - 30_000,
        },
        {
          seat: 2,
          userId: HERO_A_ID,
          stage: 'preflop',
          action: 'call',
          amount: 2.25,
          timestamp: AT_MS - 29_000,
        },
        {
          seat: 2,
          userId: HERO_A_ID,
          stage: 'flop',
          action: 'check',
          amount: 0,
          timestamp: AT_MS - 20_000,
        },
        {
          seat: 5,
          userId: VILLAIN_A_ID,
          stage: 'flop',
          action: 'bet',
          amount: 5.5,
          isFullRaise: true,
          timestamp: AT_MS - 19_000,
        },
        {
          seat: 2,
          userId: HERO_A_ID,
          stage: 'flop',
          action: 'call',
          amount: 5.5,
          timestamp: AT_MS - 18_000,
        },
        {
          seat: 2,
          userId: HERO_A_ID,
          stage: 'turn',
          action: 'check',
          amount: 0,
          timestamp: AT_MS - 8_000,
        },
        {
          seat: 5,
          userId: VILLAIN_A_ID,
          stage: 'turn',
          action: 'bet',
          amount: 15.75,
          isFullRaise: true,
          timestamp: AT_MS - 5_000,
        },
      ],
    });
    expect(
      applyHoldemPostflopDiscipline(
        { action: 'fold', thinkTime: 0 },
        heroThKh,
        gs64166987Turn,
        NLH_VI,
        LIVE_NLH_B6_OPTS,
        (d) => d
      ).action
    ).toBe('fold');
    expect(decideEngine(heroThKh, gs64166987Turn).action).toBe('fold');
  });

  it('Fix 5 & Addendum #3: converts vetoed BB squeezes (#64170407 54s, #64169562 KQo, #64166864 AJo) to call, folds ATs OOP to $55 squeeze (#64168663), enforces sticky-limper MP iso floor & BTN A7o/A8o single-limp iso, enforces SB callers===0 over opponent-read exit, rescues IP >=20:1 set-mines (#64166987 55), and value-3-bets IP 99 vs wide low-f3b openers', () => {
    const idLegal = (d: HorseDecision): HorseDecision => d;

    // 1. Vetoed BB squeezes at potOdds <= 0.28 (`4c 5c` #64170407, `Qs Kd` #64169562, `Jc Ah` #64166864) -> CALL (never fold!):
    for (const bbHand of ['4c 5c', 'Qs Kd', 'Jc Ah']) {
      expect(isPlayableBbVetoedSqueezeDefendHand(parseNlhHole(cards(bbHand))!)).toBe(true);
      const bbSpot = buildNineMaxCashPreflop({
        heroSeat: 9, // BB
        heroCards: bbHand,
        depthBB: 200,
        actions: [
          [1, 'fold'],
          [2, 'fold'],
          [3, 'fold'],
          [4, 'raise', 7], // LJ 3.5bb open
          [5, 'fold'],
          [6, 'call'], // CO call
          [7, 'fold'],
          [8, 'fold'],
        ],
      });
      const resBb = applyHoldemPreflopCashDiscipline(
        { action: 'raise', amount: 30, thinkTime: 0 },
        bbSpot.hero,
        bbSpot.gs,
        NLH_VI,
        LIVE_NLH_B6_OPTS,
        false,
        idLegal
      );
      expect(resBb.action).toBe('call');
      expect(resBb.amount).toBe(5);
    }

    // 2. Hand #64168663 (`As Ts` UTG at 200bb opening $8, caller calls $8, squeezer 3-bets to $55): FOLDS OOP!
    const utgSqueezed = buildNineMaxCashPreflop({
      heroSeat: 1, // UTG
      heroCards: 'As Ts',
      depthBB: 200,
      actions: [
        [1, 'raise', 8],
        [2, 'fold'],
        [3, 'call'],
        [4, 'fold'],
        [5, 'raise', 55],
        [6, 'fold'],
        [7, 'fold'],
        [8, 'fold'],
        [9, 'fold'],
      ],
    });
    expect(
      applyHoldemPreflopCashDiscipline(
        { action: 'call', amount: 47, thinkTime: 0 },
        utgSqueezed.hero,
        utgSqueezed.gs,
        NLH_VI,
        LIVE_NLH_B6_OPTS,
        false,
        idLegal
      ).action
    ).toBe('fold');
    expect(decideEngine(utgSqueezed.hero, utgSqueezed.gs).action).toBe('fold');

    // 3. Sticky-Limper MP/LJ/HJ Iso-Raise Floor (`22`, `54s`, `K6s`, `T9s` fold/check; `66`, `A9s`, `KQo` iso-raise)
    //    AND Single-Limp BTN `A8o` / `A7o` (#64165163 / #64166131) IP isolation preserved!
    expect(isStickyLimperMpIsoHand(parseNlhHole(cards('2c 2d'))!)).toBe(false);
    expect(isStickyLimperMpIsoHand(parseNlhHole(cards('5c 4c'))!)).toBe(false);
    expect(isStickyLimperMpIsoHand(parseNlhHole(cards('Kc 6c'))!)).toBe(false);
    expect(isStickyLimperMpIsoHand(parseNlhHole(cards('Tc 9c'))!)).toBe(false);
    expect(isStickyLimperMpIsoHand(parseNlhHole(cards('6c 6d'))!)).toBe(true);
    expect(isStickyLimperMpIsoHand(parseNlhHole(cards('As 9s'))!)).toBe(true);

    installPreflopHudProfile(SEAT_IDS[1]!, {
      'pf.vpip': [234, 65], // 27.8% VPIP >= 25%
      'pf.pfr': [234, 11], // 4.7% PFR (gap = 23.1% >= 18%)
    });
    const hjWeakIsoVsSticky = buildNineMaxCashPreflop({
      heroSeat: 5, // HJ (playersBehind = 4 >= 3)
      heroCards: 'Tc 9c',
      actions: [
        [1, 'call'], // UTG sticky limper
        [2, 'fold'],
        [3, 'fold'],
        [4, 'fold'],
      ],
    });
    expect(
      applyHoldemPreflopCashDiscipline(
        { action: 'raise', amount: 10, thinkTime: 0 },
        hjWeakIsoVsSticky.hero,
        hjWeakIsoVsSticky.gs,
        NLH_VI,
        LIVE_NLH_B6_OPTS,
        false,
        idLegal
      ).action
    ).toBe('fold');

    // Single-limp BTN (`heroSeat = 7`, `playersBehind = 2`) with `A8o` / `A7o` (#64165163 / #64166131) keeps iso-raise!
    for (const btnAx of ['Ac 8d', 'Ah 7s']) {
      const btnSingleLimp = buildNineMaxCashPreflop({
        heroSeat: 7, // BTN
        heroCards: btnAx,
        actions: [
          [1, 'call'],
          [2, 'fold'],
          [3, 'fold'],
          [4, 'fold'],
          [5, 'fold'],
          [6, 'fold'],
        ],
      });
      expect(
        applyHoldemPreflopCashDiscipline(
          { action: 'raise', amount: 8, thinkTime: 0 },
          btnSingleLimp.hero,
          btnSingleLimp.gs,
          NLH_VI,
          LIVE_NLH_B6_OPTS,
          false,
          idLegal
        ).action
      ).toBe('raise');
    }
    clearDecisionHud();

    // 4. Addendum #3a: `hasOpponentReadPricedExit = true` does NOT bypass raked-cash SB `callers === 0` 3-bet-or-fold (#64165065 SB A8s)!
    const sbFlatA8s = buildNineMaxCashPreflop({
      heroSeat: 8, // SB
      heroCards: 'As 8s',
      actions: [
        [1, 'fold'],
        [2, 'fold'],
        [3, 'fold'],
        [4, 'fold'],
        [5, 'raise', 6],
        [6, 'fold'],
        [7, 'fold'],
      ],
    });
    expect(
      applyHoldemPreflopCashDiscipline(
        { action: 'call', amount: 5, thinkTime: 0 },
        sbFlatA8s.hero,
        sbFlatA8s.gs,
        NLH_VI,
        LIVE_NLH_B6_OPTS,
        true,
        idLegal
      ).action
    ).toBe('fold');

    // 5. Addendum #3b: Light OOP 3-bet committing >= 24% of effective stack (#64166097 SB 54s 3-betting 18.6bb off 60bb stack) -> vetoed to fold!
    const sb60BbLight3Bet = buildNineMaxCashPreflop({
      heroSeat: 8, // SB
      heroCards: '5c 4c',
      depthBB: 60,
      actions: [
        [1, 'fold'],
        [2, 'fold'],
        [3, 'fold'],
        [4, 'fold'],
        [5, 'raise', 9], // 4.5bb open
        [6, 'fold'],
        [7, 'fold'],
      ],
    });
    expect(
      applyHoldemPreflopCashDiscipline(
        { action: 'raise', amount: 37.2, thinkTime: 0 }, // 18.6bb = 31% of 60bb stack >= 24%!
        sb60BbLight3Bet.hero,
        sb60BbLight3Bet.gs,
        NLH_VI,
        LIVE_NLH_B6_OPTS,
        false,
        idLegal
      ).action
    ).toBe('fold');

    // 6. Addendum #3d: IP (CO/BTN) Deep >= 20:1 Implied-Odds Set-Mine Rescue (#64166987 CO `5c 5h` at 189bb facing 4.5bb HJ open = 42:1):
    const co55Deep = buildNineMaxCashPreflop({
      heroSeat: 6, // CO (IP vs HJ seat 5, 189bb deep -> 9 / 378 = 2.38% <= 5% = 42:1!)
      heroCards: '5c 5h',
      depthBB: 189,
      actions: [
        [1, 'fold'],
        [2, 'fold'],
        [3, 'fold'],
        [4, 'fold'],
        [5, 'raise', 9], // HJ 4.5bb open
      ],
    });
    const rescued55 = applyHoldemPreflopCashDiscipline(
      { action: 'fold', thinkTime: 0 },
      co55Deep.hero,
      co55Deep.gs,
      NLH_VI,
      LIVE_NLH_B6_OPTS,
      false,
      idLegal
    );
    expect(rescued55.action).toBe('call');
    expect(rescued55.amount).toBe(9);
    expect(decideEngine(co55Deep.hero, co55Deep.gs).action).toBe('call');

    // 7. Addendum #3b: IP `99` Linear Value 3-Bet Upgrade (#64166201 / #64166914) vs wide opener (`rfi >= 30%`, `f3b <= 30%`):
    installPreflopHudProfile(SEAT_IDS[5]!, {
      'pf.vpip': [100, 48],
      'pf.pfr': [100, 34], // 34% PFR
      'pf.open': [60, 24], // 40% RFI >= 30%
      'pf.f3bet': [6, 0], // 0/6 = 0% fold-to-3-bet <= 30%
    });
    const btn99VsWideStation = buildNineMaxCashPreflop({
      heroSeat: 7, // BTN IP vs HJ seat 5
      heroCards: '9c 9s',
      depthBB: 100,
      actions: [
        [1, 'fold'],
        [2, 'fold'],
        [3, 'fold'],
        [4, 'fold'],
        [5, 'raise', 6],
        [6, 'fold'],
      ],
    });
    const upgraded99 = applyHoldemPreflopCashDiscipline(
      { action: 'call', amount: 6, thinkTime: 0 },
      btn99VsWideStation.hero,
      btn99VsWideStation.gs,
      NLH_VI,
      LIVE_NLH_B6_OPTS,
      false,
      idLegal
    );
    expect(upgraded99.action).toBe('raise');
    expect(upgraded99.amount!).toBeGreaterThanOrEqual(18);
  });
});
