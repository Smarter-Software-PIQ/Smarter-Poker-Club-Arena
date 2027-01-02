/**
 * LAW: 2-CARD NLH CASH PREFLOP ISO/3-BET/OUTSIZED-OPEN DISCIPLINE, HOLDEM_PREMIUM_AGGRESSION
 * DONK & 3-BET OVERRIDE GUARDS, AND VPIP-FLOOR EP TRASH CUSHION (2026-12-30, PLO-OWNER lead-29 W5D).
 *
 * Exercises every W5D rule both directly and end-to-end through `HorseLogic.decide`, verifying:
 *  1. `HorseHoldemPreflopCashDiscipline.ts`:
 *     - Defect A: bans trash offsuit iso-raises over limpers (`check` in BB, `fold` outside BB) and
 *       upsizes undersized top-value (`JJ+`, `AQ+`, `AJs+`, `KQs`) iso-raises to `(4 + min(3, limpers)) * bb`.
 *     - Defect B: vetoes light bluff 3-bets and squeezes in 4+ way pots, OOP vs EP/MP open + caller
 *       with offsuit/weak-suited gappers (`9dQd`, `J8s`, `86s`), or against shared-HUD tight
 *       (`preflopRaise <= 0.14`) and calling-station (`vpip >= 0.38 && foldToBet <= 0.40`) openers,
 *       peeling `call` ONLY IP with pocket pairs / suited connectors at `< 8%` effective stack.
 *     - Defect C: folds dominated offsuit broadways/aces (`KJo`, `QJo`, `JTo`, `ATo`, `A9o`, `KTo`, `QTo`)
 *       facing `>= 4.5x bb` opens OOP, `>= 6.0x bb` opens IP, or `< 12%` PFR shared-HUD nit opens at `3x`,
 *       never folds `potOdds <= 0.15` token calls, and rescues 2-handed IP BTN opener folds (`potOdds <= 0.36`,
 *       `effBB >= 25`) vs non-tight (`threeBet >= 0.09`) 3-bettors with playable suited broadways, suited
 *       aces, pocket pairs `55+`, and suited connectors `76s+`.
 *  2. `HorseHoldemPremiumAggression.ts`:
 *     - Bug 1: suppresses postflop `check -> bet` donk-lead overrides when an active opponent 4-bet+
 *       preflop, raised Hero on a previous postflop street, or at `>= 150 bb` OOP with bare 1-pair
 *       (`cat === 2`) in a 3-bet/4-bet pot.
 *     - Bug 2: preserves priced IP strong-broadway calls (`AQo`, `AJo`, `KQo`, `KQs`, `AJs`) vs verified
 *       `>= 11%` wide 3-bettors (`potOdds <= 0.33`, `effBB >= 30`), and withholds unpriced `AKo` / `QQ`
 *       4-bet and 150bb+ 5-bet overrides over reference `call` / `fold` at `effBB >= 140` or vs verified
 *       `<= 4.5%` tight 3-bettors.
 *  3. `HorseLogic.ts` VPIP-floor discipline:
 *     - Classic NLH cash tables with `vpipFloorLimpOnly: true` stay governed even on 10-hand windows
 *       scoped to `['plo5']` (`0` fires of `vpip_floor_call_down` on raised pots), while `opts = {}`
 *       keeps legacy behavior byte-identical.
 *     - Classic and Lightning NLH EP/MP (`UTG` / `HJ`) worst unplayable offsuit trash (`72o`, `83o`,
 *       `92o`, `93o`) folds and waits when `>= 2` hands of floor cushion remain, and limps 100% when
 *       within `1` hand of falling below the VPIP floor.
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
import { drainFires, enableBrainTelemetry } from './BrainTelemetry.js';
import { seedFastRandom, variantInfo } from './HorseEval.js';
import {
  applyHoldemPreflopCashDiscipline,
  isDominatedOffsuitVsBigOrNitOpen,
  isPlayableHuIpThreeBetDefendHand,
  isTopValueIsoHand,
  isTrashOffsuitIsoHand,
  isWorstUnplayableNlhOffsuitTrash,
  parseNlhHole,
  vpipVoluntaryEarlyPositionNlhTrashWait,
} from './HorseHoldemPreflopCashDiscipline.js';
import {
  holdemPremiumAggressionVerdict,
  type HoldemPremiumInput,
} from './HorseHoldemPremiumAggression.js';
import {
  HorseLogic,
  holdemPremiumAggression,
  vpipFloorCallDown,
  vpipFloorLimpOnlyApplies,
  vpipFloorLimpOnlyStep,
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

const AT_MS = 1_800_600_000_000;
const SEAT_IDS = [
  '85000000-0000-4000-8000-000000000000',
  '85000000-0000-4000-8000-000000000001',
  '85000000-0000-4000-8000-000000000002',
  '85000000-0000-4000-8000-000000000003',
  '85000000-0000-4000-8000-000000000004',
  '85000000-0000-4000-8000-000000000005',
  '85000000-0000-4000-8000-000000000006',
] as const;

const LIVE_W5D_OPTS: HorseDecideOpts = {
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
    user_id: SEAT_IDS[seatNo] ?? `85000000-0000-4000-8000-00000000009${seatNo}`,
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
  opts: HorseDecideOpts = LIVE_W5D_OPTS,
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
  actions: Array<[seat: number, action: 'fold' | 'call' | 'raise', to?: number]>;
  vpipFloor?: number;
  vpipWindowHands?: number;
  ownVpip?: { hands: number; vpip: number | null };
  lightningVpipFloor?: HorseGameStateV2['lightningVpipFloor'];
}): { hero: SeatPlayer; gs: HorseGameStateV2 } {
  const bb = cfg.bb ?? 2;
  const sb = bb / 2;
  const startStack = (cfg.depthBB ?? 100) * bb;
  const players = [1, 2, 3, 4, 5, 6].map((s) =>
    makeSeat(s, startStack, 0, s === cfg.heroSeat ? { hole: cfg.heroCards } : {})
  );
  const at = (s: number) => players[s - 1]!;
  const put = (s: number, totalBet: number) => {
    const p = at(s);
    const add = Math.max(0, totalBet - p.bet);
    p.stack = Math.round((p.stack - add) * 100) / 100;
    p.bet = Math.round((p.bet + add) * 100) / 100;
    p.totalInvested = p.bet;
  };
  put(5, sb);
  put(6, bb);

  let currentBet = bb;
  let lastRaiseSize = bb;
  const history: ActionRecord[] = [];
  let ts = AT_MS - 10_000;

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
    dealtSeatIds: [1, 2, 3, 4, 5, 6],
    dealerSeat: 4,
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
    ...(cfg.vpipFloor !== undefined ? { vpipFloor: cfg.vpipFloor } : {}),
    ...(cfg.vpipWindowHands !== undefined ? { vpipWindowHands: cfg.vpipWindowHands } : {}),
    ...(cfg.ownVpip !== undefined ? { ownVpip: cfg.ownVpip } : {}),
    ...(cfg.lightningVpipFloor !== undefined
      ? {
          publicMemoryDomain: { speed: 'lightning' },
          lightningVpipFloor: cfg.lightningVpipFloor,
        }
      : { publicMemoryDomain: { speed: 'table' } }),
  } as unknown as HorseGameStateV2;

  return { hero, gs };
}

describe('LAW 1: NLH Cash Preflop Iso-Raise, Light-3-Bet/Squeeze, Outsized-Open, & HU 3-Bet Discipline', () => {
  const viNlh = variantInfo('nlh');
  const idLegalize = (d: HorseDecision): HorseDecision => d;

  it('Defect A: bans trash offsuit iso-raises over limpers (check in BB, fold outside BB) and upsizes top-value iso-raises to 4bb + 1bb*limpers', () => {
    expect(isTrashOffsuitIsoHand(parseNlhHole(cards('Qc 5d'))!)).toBe(true);
    expect(isTrashOffsuitIsoHand(parseNlhHole(cards('Jh 4s'))!)).toBe(true);
    expect(isTrashOffsuitIsoHand(parseNlhHole(cards('Tc 6d'))!)).toBe(true);
    expect(isTrashOffsuitIsoHand(parseNlhHole(cards('9h 5c'))!)).toBe(true);
    expect(
      isTrashOffsuitIsoHand(parseNlhHole(cards('KhQd')) ?? parseNlhHole(cards('Kh Qd'))!)
    ).toBe(false);
    expect(isTrashOffsuitIsoHand(parseNlhHole(cards('Ac Td'))!)).toBe(false);
    expect(isTopValueIsoHand(parseNlhHole(cards('Jc Jd'))!)).toBe(true);
    expect(isTopValueIsoHand(parseNlhHole(cards('Ac Qd'))!)).toBe(true);
    expect(isTopValueIsoHand(parseNlhHole(cards('As Js'))!)).toBe(true);
    expect(isTopValueIsoHand(parseNlhHole(cards('Kh Qh'))!)).toBe(true);

    // 1a. Outside BB (BTN facing 2 limpers): trash offsuit iso-raise Q5o becomes fold
    const btnTrashSpot = buildSixMaxCashPreflop({
      heroSeat: 4,
      heroCards: 'Qc 5d',
      actions: [
        [1, 'call'],
        [2, 'call'],
        [3, 'fold'],
      ],
    });
    const foldedIso = applyHoldemPreflopCashDiscipline(
      { action: 'raise', amount: 10, thinkTime: 100 },
      btnTrashSpot.hero,
      btnTrashSpot.gs,
      viNlh,
      LIVE_W5D_OPTS,
      false,
      idLegalize
    );
    expect(foldedIso.action).toBe('fold');
    expect(foldedIso.amount).toBeUndefined();

    // Flag-off: untouched
    const flagOffIso = applyHoldemPreflopCashDiscipline(
      { action: 'raise', amount: 10, thinkTime: 100 },
      btnTrashSpot.hero,
      btnTrashSpot.gs,
      viNlh,
      {},
      false,
      idLegalize
    );
    expect(flagOffIso).toEqual({ action: 'raise', amount: 10, thinkTime: 100 });

    // 1b. Inside BB (toCall === 0 facing 2 limpers): trash offsuit iso-raise J4o becomes check
    const bbTrashSpot = buildSixMaxCashPreflop({
      heroSeat: 6,
      heroCards: 'Jh 4s',
      actions: [
        [1, 'call'],
        [2, 'fold'],
        [3, 'fold'],
        [4, 'call'],
        [5, 'fold'],
      ],
    });
    const checkedIso = applyHoldemPreflopCashDiscipline(
      { action: 'raise', amount: 10, thinkTime: 100 },
      bbTrashSpot.hero,
      bbTrashSpot.gs,
      viNlh,
      LIVE_W5D_OPTS,
      false,
      idLegalize
    );
    expect(checkedIso.action).toBe('check');
    expect(checkedIso.amount).toBeUndefined();

    // 1c. Top-value iso-raise over 2 limpers (bb=2 -> (4 + 2)*2 = 12): undersized 6 (3bb) upsizes to 12 (6bb)
    const btnValueSpot = buildSixMaxCashPreflop({
      heroSeat: 4,
      heroCards: 'As Js',
      actions: [
        [1, 'call'],
        [2, 'call'],
        [3, 'fold'],
      ],
    });
    const upsizedIso = applyHoldemPreflopCashDiscipline(
      { action: 'raise', amount: 6, thinkTime: 100 },
      btnValueSpot.hero,
      btnValueSpot.gs,
      viNlh,
      LIVE_W5D_OPTS,
      false,
      idLegalize
    );
    expect(upsizedIso.action).toBe('raise');
    expect(upsizedIso.amount).toBe(12);

    // End-to-end through HorseLogic.decide: JJ on BTN over 2 limpers raises >= 11 (5.5bb+) with valid receipts
    const btnJjSpot = buildSixMaxCashPreflop({
      heroSeat: 4,
      heroCards: 'Jc Jd',
      actions: [
        [1, 'call'],
        [2, 'call'],
        [3, 'fold'],
      ],
    });
    const liveJj = decideAndVerifyReceipts(btnJjSpot.hero, btnJjSpot.gs);
    expect(liveJj.action).toBe('raise');
    expect(liveJj.amount!).toBeGreaterThanOrEqual(11);
  });

  it('Defect B: vetoes light bluff 3-bets/squeezes (OOP gapper squeeze vs EP/MP+caller, 4+ way, tight PFR<=14%, station VPIP>=38% & foldToBet<=40%) and peels IP <8% stack with suited connectors/pairs', () => {
    // B1. Hand #63874076 archetype: BB OOP squeeze with 9dQd vs UTG open (6) + HJ call (6) -> vetoed to fold!
    const oopGapperSqueeze = buildSixMaxCashPreflop({
      heroSeat: 6,
      heroCards: '9d Qd',
      actions: [
        [1, 'raise', 6],
        [2, 'call'],
        [3, 'fold'],
        [4, 'fold'],
        [5, 'fold'],
      ],
    });
    const vetoedOopSqueeze = applyHoldemPreflopCashDiscipline(
      { action: 'raise', amount: 34, thinkTime: 100 },
      oopGapperSqueeze.hero,
      oopGapperSqueeze.gs,
      viNlh,
      LIVE_W5D_OPTS,
      false,
      idLegalize
    );
    expect(vetoedOopSqueeze.action).toBe('fold');

    // Genuine value squeeze (QQ) in the exact same OOP spot is NEVER vetoed:
    const oopValueSqueeze = buildSixMaxCashPreflop({
      heroSeat: 6,
      heroCards: 'Qc Qd',
      actions: [
        [1, 'raise', 6],
        [2, 'call'],
        [3, 'fold'],
        [4, 'fold'],
        [5, 'fold'],
      ],
    });
    expect(
      applyHoldemPreflopCashDiscipline(
        { action: 'raise', amount: 30, thinkTime: 100 },
        oopValueSqueeze.hero,
        oopValueSqueeze.gs,
        viNlh,
        LIVE_W5D_OPTS,
        false,
        idLegalize
      ).action
    ).toBe('raise');

    // B2. 4+ way pot (UTG open + HJ call + CO call) on BTN with 76s getting <8% stack (6 / 200 = 3%): peels call!
    const btnFourWaySc = buildSixMaxCashPreflop({
      heroSeat: 4,
      heroCards: '7h 6h',
      actions: [
        [1, 'raise', 6],
        [2, 'call'],
        [3, 'call'],
      ],
    });
    const peeledIpSc = applyHoldemPreflopCashDiscipline(
      { action: 'raise', amount: 32, thinkTime: 100 },
      btnFourWaySc.hero,
      btnFourWaySc.gs,
      viNlh,
      LIVE_W5D_OPTS,
      false,
      idLegalize
    );
    expect(peeledIpSc.action).toBe('call');
    expect(peeledIpSc.amount).toBe(6);

    // B3. Shared-HUD tight opener (PFR 8% <= 14%): OOP SB light 3-bet with A5s folds; IP BTN 66 peels call (<8% stack)
    installHoldemHud(SEAT_IDS[2], 'preflop', {
      'pf.vpip': [300, 42],
      'pf.pfr': [300, 24], // 8% PFR
    });
    const sbVsNit = buildSixMaxCashPreflop({
      heroSeat: 5,
      heroCards: 'As 5s',
      actions: [
        [1, 'fold'],
        [2, 'raise', 6],
        [3, 'fold'],
        [4, 'fold'],
      ],
    });
    expect(
      applyHoldemPreflopCashDiscipline(
        { action: 'raise', amount: 22, thinkTime: 100 },
        sbVsNit.hero,
        sbVsNit.gs,
        viNlh,
        LIVE_W5D_OPTS,
        false,
        idLegalize
      ).action
    ).toBe('fold');

    const btnPairVsNit = buildSixMaxCashPreflop({
      heroSeat: 4,
      heroCards: '6c 6d',
      actions: [
        [1, 'fold'],
        [2, 'raise', 6],
        [3, 'fold'],
      ],
    });
    expect(
      applyHoldemPreflopCashDiscipline(
        { action: 'raise', amount: 20, thinkTime: 100 },
        btnPairVsNit.hero,
        btnPairVsNit.gs,
        viNlh,
        LIVE_W5D_OPTS,
        false,
        idLegalize
      ).action
    ).toBe('call');

    // B4. Shared-HUD calling station (VPIP 52% >= 38%, postflop foldToBet 25% <= 40%): OOP light 3-bet folds
    clearDecisionHud();
    installHoldemHud(SEAT_IDS[3], 'preflop', {
      'pf.vpip': [200, 104], // 52% VPIP
      'pf.pfr': [200, 40], // 20% PFR
      'f.fb.sm.hu': [120, 30], // 25% foldToBet
      't.fb.bg.hu': [80, 20],
    });
    const bbVsStation = buildSixMaxCashPreflop({
      heroSeat: 6,
      heroCards: 'Kh 9h',
      actions: [
        [1, 'fold'],
        [2, 'fold'],
        [3, 'raise', 6],
        [4, 'fold'],
        [5, 'fold'],
      ],
    });
    expect(
      applyHoldemPreflopCashDiscipline(
        { action: 'raise', amount: 24, thinkTime: 100 },
        bbVsStation.hero,
        bbVsStation.gs,
        viNlh,
        LIVE_W5D_OPTS,
        false,
        idLegalize
      ).action
    ).toBe('fold');
  });

  it('Defect C: folds dominated offsuit cold-calls vs >=4.5x OOP, >=6x IP, and <12% PFR nit 3x opens (preserving <=0.15 token calls), and rescues 2-handed IP BTN 3-bet over-folds', () => {
    for (const dom of ['Kc Jd', 'Qh Js', 'Jc Td', 'Ah Ts', 'Ac 9d', 'Ks Td', 'Qc Td']) {
      expect(isDominatedOffsuitVsBigOrNitOpen(parseNlhHole(cards(dom))!)).toBe(true);
    }
    expect(isDominatedOffsuitVsBigOrNitOpen(parseNlhHole(cards('Ac Qd'))!)).toBe(false);
    expect(isDominatedOffsuitVsBigOrNitOpen(parseNlhHole(cards('Kc Qc'))!)).toBe(false);

    // C1. Outsized 8x open ($16 at 1/2, > V72_MAX_OPEN_BB=6 cliff): folds KJo both OOP (BB) and IP (BTN) end-to-end!
    const bbVs8x = buildSixMaxCashPreflop({
      heroSeat: 6,
      heroCards: 'Kc Jd',
      actions: [
        [1, 'fold'],
        [2, 'fold'],
        [3, 'raise', 16],
        [4, 'fold'],
        [5, 'fold'],
      ],
    });
    expect(decideAndVerifyReceipts(bbVs8x.hero, bbVs8x.gs).action).toBe('fold');

    const btnVs7x = buildSixMaxCashPreflop({
      heroSeat: 4,
      heroCards: 'Ac Td',
      actions: [
        [1, 'fold'],
        [2, 'raise', 14], // 7x bb IP
        [3, 'fold'],
      ],
    });
    expect(decideAndVerifyReceipts(btnVs7x.hero, btnVs7x.gs).action).toBe('fold');

    // 5x open ($10 at 1/2): OOP BB folds QJo (>= 4.5x OOP), whereas IP BTN at 5x (< 6x IP) is not folded by outsized-IP bar
    const bbVs5x = buildSixMaxCashPreflop({
      heroSeat: 6,
      heroCards: 'Qh Js',
      actions: [
        [1, 'fold'],
        [2, 'fold'],
        [3, 'raise', 10],
        [4, 'fold'],
        [5, 'fold'],
      ],
    });
    expect(
      applyHoldemPreflopCashDiscipline(
        { action: 'call', amount: 8, thinkTime: 100 },
        bbVs5x.hero,
        bbVs5x.gs,
        viNlh,
        LIVE_W5D_OPTS,
        false,
        idLegalize
      ).action
    ).toBe('fold');

    // C2. Verified <12% PFR shared-HUD nit opening 3x ($6 at 1/2): folds KJo cold-call even IP!
    installHoldemHud(SEAT_IDS[1], 'preflop', {
      'pf.vpip': [400, 48],
      'pf.pfr': [400, 32], // 8% PFR < 12%
    });
    const btnVs3xNit = buildSixMaxCashPreflop({
      heroSeat: 4,
      heroCards: 'Kc Jd',
      actions: [
        [1, 'raise', 6],
        [2, 'fold'],
        [3, 'fold'],
      ],
    });
    expect(
      applyHoldemPreflopCashDiscipline(
        { action: 'call', amount: 6, thinkTime: 100 },
        btnVs3xNit.hero,
        btnVs3xNit.gs,
        viNlh,
        LIVE_W5D_OPTS,
        false,
        idLegalize
      ).action
    ).toBe('fold');

    // C3. Tiny-bet census invariant: potOdds <= 0.15 call is NEVER folded!
    const tinyPriceSpot = buildSixMaxCashPreflop({
      heroSeat: 6,
      heroCards: 'Kc Td',
      actions: [
        [1, 'raise', 5],
        [2, 'call'],
        [3, 'call'],
        [4, 'call'],
        [5, 'call'],
      ],
    });
    // BB owes 3 into 23 -> potOdds = 3 / 26 = 0.115 <= 0.15
    expect(
      applyHoldemPreflopCashDiscipline(
        { action: 'call', amount: 3, thinkTime: 100 },
        tinyPriceSpot.hero,
        tinyPriceSpot.gs,
        viNlh,
        LIVE_W5D_OPTS,
        false,
        idLegalize
      ).action
    ).toBe('call');

    // C4. 2-handed (HU) NLH cash BTN opener facing BB 3-bet (potOdds <= 0.36, effBB >= 25):
    // Rescues playable suited connectors (87s), suited aces (A4s), pocket pairs (66), suited broadways (QJs) to call!
    clearDecisionHud();
    for (const hand of ['8h 7h', 'As 4s', '6c 6d', 'Qh Jh']) {
      expect(isPlayableHuIpThreeBetDefendHand(parseNlhHole(cards(hand))!)).toBe(true);
      const heroBtn = makeSeat(1, 195, 5, { hole: hand });
      const villainBb = makeSeat(2, 184, 16);
      const huGs = {
        stateSchemaVersion: 1,
        asset: 'chips',
        chipUnit: 0.01,
        players: [heroBtn, villainBb],
        dealtSeatIds: [1, 2],
        dealerSeat: 1,
        communityCards: [],
        gameVariant: 'nlh',
        bettingStructure: 'no_limit',
        gameMode: 'cash',
        format: 'cash',
        stage: 'preflop',
        smallBlind: 1,
        bigBlind: 2,
        currentBet: 16,
        toCall: 11, // potOdds = 11 / (21 + 11) = 0.34375 <= 0.36
        pot: 21,
        minRaise: 11,
        lastRaise: 11,
        minRaiseTo: 27,
        maxRaiseTo: 200,
        legalActions: ['fold', 'call', 'raise', 'all_in'],
        actionHistory: [
          {
            seat: 1,
            userId: heroBtn.user_id,
            stage: 'preflop',
            action: 'raise',
            amount: 5,
            isFullRaise: true,
            timestamp: AT_MS - 20,
          },
          {
            seat: 2,
            userId: villainBb.user_id,
            stage: 'preflop',
            action: 'raise',
            amount: 16,
            isFullRaise: true,
            timestamp: AT_MS - 10,
          },
        ],
      } as unknown as HorseGameStateV2;

      const dHu = decideAndVerifyReceipts(heroBtn, huGs);
      expect(['call', 'raise']).toContain(dHu.action);

      // Against a verified tight <7% 3-bettor (e.g. 3% 3-bet over 300 opps), rescue stands aside and keeps fold:
      installHoldemHud(villainBb.user_id, 'preflop', {
        'pf.3bet': [300, 6], // 2% 3-bet < 7%
      });
      const vsHuNit = applyHoldemPreflopCashDiscipline(
        { action: 'fold', thinkTime: 100 },
        heroBtn,
        huGs,
        viNlh,
        LIVE_W5D_OPTS,
        false,
        idLegalize
      );
      expect(vsHuNit.action).toBe('fold');
      clearDecisionHud();
    }
  });
});

describe('LAW 2: holdem_premium_aggression Postflop Donk-Lead & Preflop Wide/Tight 3-Bettor Repairs', () => {
  it('Bug 1: suppresses postflop check -> bet donk-leads into (a) preflop 4-bettors (#63731427), (b) prior-street raisers (#63720133), and (c) >=150bb OOP bare 1-pair in 3-bet pots', () => {
    // (a) Hand #63731427 archetype: 440bb deep, opponent 4-bet preflop, Hero holds AdKs on Kc 8d 3s 2h turn (bare 1-pair)
    const heroAk = makeSeat(1, 800, 0, { hole: 'Ad Ks', totalInvested: 80 });
    const cold4Bettor = makeSeat(4, 800, 0, { totalInvested: 80 });
    const baseFourBetInput: HoldemPremiumInput = {
      gameVariant: 'nlh',
      bettingStructure: 'no_limit',
      multiBoard: false,
      stage: 'turn',
      board: cards('Kc 8d 3s 2h'),
      hero: heroAk,
      players: [heroAk, cold4Bettor],
      dealerSeat: 4,
      pot: 163,
      currentBet: 0,
      bigBlind: 2,
      toCall: 0,
      legalActions: ['check', 'bet', 'all_in'],
      minRaiseTo: 2,
      maxRaiseTo: 800,
      chipUnit: 0.01,
      actionHistory: [
        { seat: 1, userId: heroAk.user_id, stage: 'preflop', action: 'raise', amount: 6 },
        { seat: 2, userId: SEAT_IDS[2], stage: 'preflop', action: 'raise', amount: 20 },
        { seat: 4, userId: cold4Bettor.user_id, stage: 'preflop', action: 'raise', amount: 80 },
        { seat: 1, userId: heroAk.user_id, stage: 'preflop', action: 'call', amount: 80 },
        { seat: 2, userId: SEAT_IDS[2], stage: 'preflop', action: 'fold', amount: 0 },
        { seat: 1, userId: heroAk.user_id, stage: 'flop', action: 'check', amount: 0 },
        { seat: 4, userId: cold4Bettor.user_id, stage: 'flop', action: 'check', amount: 0 },
      ],
    };
    // Flag-off legacy behavior forced check -> bet; W5D active preserves reference check!
    expect(
      holdemPremiumAggressionVerdict(
        { action: 'check', thinkTime: 50 },
        { ...baseFourBetInput, sharedDisciplineActive: false }
      )?.rule
    ).toBe('premium_postflop_bet');
    expect(
      holdemPremiumAggressionVerdict(
        { action: 'check', thinkTime: 50 },
        { ...baseFourBetInput, sharedDisciplineActive: true }
      )
    ).toBeNull();

    // (b) Hand #63720133 archetype: 100bb single-raised pot, Hero bet AdAs on Ks Jh 7s flop and got RAISED by villain; on 7c turn reference check is preserved!
    const heroAa = makeSeat(1, 140, 0, { hole: 'Ad As', totalInvested: 60 });
    const flopRaiser = makeSeat(4, 140, 0, { totalInvested: 60 });
    const raisedFlopInput: HoldemPremiumInput = {
      ...baseFourBetInput,
      board: cards('Ks Jh 7s 7c'),
      hero: heroAa,
      players: [heroAa, flopRaiser],
      pot: 123,
      maxRaiseTo: 140,
      actionHistory: [
        { seat: 1, userId: heroAa.user_id, stage: 'preflop', action: 'raise', amount: 6 },
        { seat: 4, userId: flopRaiser.user_id, stage: 'preflop', action: 'call', amount: 6 },
        { seat: 1, userId: heroAa.user_id, stage: 'flop', action: 'bet', amount: 10 },
        { seat: 4, userId: flopRaiser.user_id, stage: 'flop', action: 'raise', amount: 54 },
        { seat: 1, userId: heroAa.user_id, stage: 'flop', action: 'call', amount: 54 },
      ],
    };
    expect(
      holdemPremiumAggressionVerdict(
        { action: 'check', thinkTime: 50 },
        { ...raisedFlopInput, sharedDisciplineActive: true }
      )
    ).toBeNull();

    // (c) >=150bb deep OOP bare 1-pair (QQ on 9h 5d 2c) in a 3-bet pot preserves reference check, while a set (QQ on Qh 5d 2c) still value-bets!
    const heroQqDeep = makeSeat(1, 340, 0, { hole: 'Qc Qd', totalInvested: 22 });
    const ipThreeBettor = makeSeat(4, 340, 0, { totalInvested: 22 });
    const deepOop3BetPot: HoldemPremiumInput = {
      ...baseFourBetInput,
      stage: 'flop',
      board: cards('9h 5d 2c'),
      hero: heroQqDeep,
      players: [heroQqDeep, ipThreeBettor],
      pot: 47,
      maxRaiseTo: 340,
      actionHistory: [
        { seat: 1, userId: heroQqDeep.user_id, stage: 'preflop', action: 'raise', amount: 6 },
        { seat: 4, userId: ipThreeBettor.user_id, stage: 'preflop', action: 'raise', amount: 22 },
        { seat: 1, userId: heroQqDeep.user_id, stage: 'preflop', action: 'call', amount: 22 },
      ],
      sharedDisciplineActive: true,
    };
    expect(
      holdemPremiumAggressionVerdict({ action: 'check', thinkTime: 50 }, deepOop3BetPot)
    ).toBeNull();
    expect(
      holdemPremiumAggressionVerdict(
        { action: 'check', thinkTime: 50 },
        { ...deepOop3BetPot, board: cards('Qh 5d 2c') }
      )?.rule
    ).toBe('premium_postflop_bet');
  });

  it('Bug 2: preserves priced IP strong-broadway calls vs verified >=11% wide 3-bettors and prevents forced AKo/QQ 4-bet/5-bet overrides at >=140bb or vs <=4.5% tight 3-bettors', () => {
    // 2a. Verified wide 3-bettor (15% 3-bet >= 11%) in SB 3-bets to 18 over UTG 6 open; Hero on BTN IP calls with AQo (potOdds = 18 / 45 = 0.40? Test Hero opened BTN 6, BB wide 3-bettor 3-bets to 18 -> toCall 12 into 25 -> potOdds = 12/37 = 0.324 <= 0.33, effBB = 100 >= 30) with KQo / AJo, AND cold-call IP AQo when potOdds <= 0.33!
    installHoldemHud(SEAT_IDS[6], 'preflop', {
      'pf.3bet': [200, 32], // 16% 3-bet >= 11%
    });
    const heroBtnKqo = makeSeat(4, 194, 6, { hole: 'Kc Qd' });
    const wideBb = makeSeat(6, 182, 18);
    const wideIpInput: HoldemPremiumInput = {
      gameVariant: 'nlh',
      bettingStructure: 'no_limit',
      multiBoard: false,
      stage: 'preflop',
      board: [],
      hero: heroBtnKqo,
      players: [
        makeSeat(1, 200, 0, { is_folded: true }),
        makeSeat(2, 200, 0, { is_folded: true }),
        makeSeat(3, 200, 0, { is_folded: true }),
        heroBtnKqo,
        makeSeat(5, 199, 1, { is_folded: true }),
        wideBb,
      ],
      dealerSeat: 4,
      pot: 25,
      currentBet: 18,
      bigBlind: 2,
      toCall: 12, // 12 / (25 + 12) = 0.324 <= 0.33
      legalActions: ['fold', 'call', 'raise', 'all_in'],
      minRaiseTo: 30,
      maxRaiseTo: 200,
      chipUnit: 0.01,
      decisionTimeMs: AT_MS,
      mindEnabled: true,
      actionHistory: [
        { seat: 4, userId: heroBtnKqo.user_id, stage: 'preflop', action: 'raise', amount: 6 },
        { seat: 5, userId: SEAT_IDS[5], stage: 'preflop', action: 'fold', amount: 0 },
        { seat: 6, userId: wideBb.user_id, stage: 'preflop', action: 'raise', amount: 18 },
      ],
    };
    // Flag-off folded KQo via dominated_3bet_fold; W5D active keeps the priced IP call!
    expect(
      holdemPremiumAggressionVerdict(
        { action: 'call', amount: 12, thinkTime: 50 },
        { ...wideIpInput, sharedDisciplineActive: false }
      )?.rule
    ).toBe('dominated_3bet_fold');
    expect(
      holdemPremiumAggressionVerdict(
        { action: 'call', amount: 12, thinkTime: 50 },
        { ...wideIpInput, sharedDisciplineActive: true }
      )
    ).toBeNull();

    // Cold-call IP with AQo facing a wide 3-bettor with dead money (potOdds <= 0.33) is ALSO preserved:
    const heroBtnAqoCold = makeSeat(4, 200, 0, { hole: 'Ac Qd' });
    const wideSb = makeSeat(5, 182, 18);
    installHoldemHud(wideSb.user_id, 'preflop', { 'pf.3bet': [200, 30] }); // 15%
    const wideColdAqoInput: HoldemPremiumInput = {
      ...wideIpInput,
      hero: heroBtnAqoCold,
      players: [
        makeSeat(1, 194, 6),
        makeSeat(2, 194, 6),
        makeSeat(3, 194, 6),
        heroBtnAqoCold,
        wideSb,
        makeSeat(6, 198, 2, { is_folded: true }),
      ],
      pot: 38, // toCall 18 / (38 + 18) = 0.321 <= 0.33
      toCall: 18,
      actionHistory: [
        { seat: 1, userId: SEAT_IDS[1], stage: 'preflop', action: 'raise', amount: 6 },
        { seat: 2, userId: SEAT_IDS[2], stage: 'preflop', action: 'call', amount: 6 },
        { seat: 3, userId: SEAT_IDS[3], stage: 'preflop', action: 'call', amount: 6 },
        { seat: 5, userId: wideSb.user_id, stage: 'preflop', action: 'raise', amount: 18 },
      ],
      sharedDisciplineActive: true,
    };
    expect(
      holdemPremiumAggressionVerdict(
        { action: 'call', amount: 18, thinkTime: 50 },
        wideColdAqoInput
      )
    ).toBeNull();

    // 2b. Hand #63769237 archetype: AKo / QQ reference call is NOT overridden into an unpriced 4-bet at >=140bb deep OR against a verified <=4.5% tight 3-bettor!
    clearDecisionHud();
    const heroOopQq150 = makeSeat(1, 294, 6, { hole: 'Qc Qd' }); // 150bb deep!
    const btn3Bettor150 = makeSeat(4, 282, 18);
    const deep150QqGs = {
      stateSchemaVersion: 1,
      asset: 'chips',
      chipUnit: 0.01,
      players: [
        heroOopQq150,
        makeSeat(2, 300, 0, { is_folded: true }),
        makeSeat(3, 300, 0, { is_folded: true }),
        btn3Bettor150,
        makeSeat(5, 299, 1, { is_folded: true }),
        makeSeat(6, 298, 2, { is_folded: true }),
      ],
      dealtSeatIds: [1, 2, 3, 4, 5, 6],
      dealerSeat: 4,
      communityCards: [],
      gameVariant: 'nlh',
      bettingStructure: 'no_limit',
      gameMode: 'cash',
      format: 'cash',
      stage: 'preflop',
      smallBlind: 1,
      bigBlind: 2,
      currentBet: 18,
      toCall: 12,
      pot: 27,
      minRaise: 12,
      lastRaise: 12,
      minRaiseTo: 30,
      maxRaiseTo: 300,
      legalActions: ['fold', 'call', 'raise', 'all_in'],
      actionHistory: [
        { seat: 1, userId: heroOopQq150.user_id, stage: 'preflop', action: 'raise', amount: 6 },
        { seat: 4, userId: btn3Bettor150.user_id, stage: 'preflop', action: 'raise', amount: 18 },
      ],
    } as unknown as HorseGameStateV2;

    // Flag-off forced call -> 4-bet raise at 150bb (since 150bb < 178bb); W5D active keeps reference call!
    expect(
      holdemPremiumAggression(
        { action: 'call', amount: 12, thinkTime: 50 },
        heroOopQq150,
        deep150QqGs,
        {}
      ).action
    ).toBe('raise');
    expect(
      holdemPremiumAggression(
        { action: 'call', amount: 12, thinkTime: 50 },
        heroOopQq150,
        deep150QqGs,
        LIVE_W5D_OPTS
      ).action
    ).toBe('call');
    // AA still 4-bets at 150bb!
    const heroOopAa150 = makeSeat(1, 294, 6, { hole: 'As Ah' });
    expect(
      holdemPremiumAggression(
        { action: 'call', amount: 12, thinkTime: 50 },
        heroOopAa150,
        { ...deep150QqGs, players: [heroOopAa150, ...deep150QqGs.players.slice(1)] },
        LIVE_W5D_OPTS
      ).action
    ).toBe('raise');

    // Even at 100bb, against a verified <=4.5% tight 3-bettor (2.5% 3-bet), AKo reference call stands untouched!
    installHoldemHud(SEAT_IDS[4], 'preflop', { 'pf.3bet': [400, 8] }); // 2% 3-bet <= 4.5%
    const heroOopAko100 = makeSeat(1, 194, 6, { hole: 'Ac Kd' });
    const nitBtn100 = makeSeat(4, 182, 18);
    const nit100Gs = {
      ...deep150QqGs,
      maxRaiseTo: 200,
      players: [
        heroOopAko100,
        makeSeat(2, 200, 0, { is_folded: true }),
        makeSeat(3, 200, 0, { is_folded: true }),
        nitBtn100,
        makeSeat(5, 199, 1, { is_folded: true }),
        makeSeat(6, 198, 2, { is_folded: true }),
      ],
    } as unknown as HorseGameStateV2;
    expect(
      holdemPremiumAggression(
        { action: 'call', amount: 12, thinkTime: 50 },
        heroOopAko100,
        nit100Gs,
        LIVE_W5D_OPTS
      ).action
    ).toBe('call');
  });
});

describe('LAW 3: Classic NLH VPIP-Floor Raise Call-Down Block & Classic/Lightning EP Trash Cushion', () => {
  it('blocks step:vpip_floor_call_down on 10-hand Classic NLH tables scoped to [plo5] when W5D is active, keeping opts={} byte-identical', () => {
    expect(isWorstUnplayableNlhOffsuitTrash(cards('7c 2d'))).toBe(true);
    expect(isWorstUnplayableNlhOffsuitTrash(cards('8h 3s'))).toBe(true);
    expect(isWorstUnplayableNlhOffsuitTrash(cards('9c 2h'))).toBe(true);
    expect(isWorstUnplayableNlhOffsuitTrash(cards('9d 3c'))).toBe(true);
    expect(isWorstUnplayableNlhOffsuitTrash(cards('9h 8c'))).toBe(false);
    expect(isWorstUnplayableNlhOffsuitTrash(cards('7s 2s'))).toBe(false);

    // 10-hand Classic NLH cash table with vpipFloor=40, ownVpip=20%, facing a 3bb raise, and vpipFloorLimpOnlyTenHandWindowGames=['plo5']:
    const tenHandRaisedSpot = buildSixMaxCashPreflop({
      heroSeat: 4,
      heroCards: '7c 2d',
      actions: [
        [1, 'raise', 6],
        [2, 'fold'],
        [3, 'fold'],
      ],
      vpipFloor: 40,
      vpipWindowHands: 10,
      ownVpip: { hands: 10, vpip: 20 },
    });
    const plo5ScopedLiveOpts: HorseDecideOpts = {
      ...LIVE_W5D_OPTS,
      vpipFloorLimpOnlyTenHandWindowGames: ['plo5'],
    };
    expect(vpipFloorLimpOnlyApplies(tenHandRaisedSpot.gs, plo5ScopedLiveOpts, false)).toBe(true);
    // Flag-off preserves exact legacy scoping test behavior:
    expect(
      vpipFloorLimpOnlyApplies(
        tenHandRaisedSpot.gs,
        {
          vpipFloorLimpOnly: true,
          vpipFloorLimpOnlyTenHandWindow: true,
          vpipFloorLimpOnlyTenHandWindowGames: ['plo5'],
        },
        false
      )
    ).toBe(false);

    drainFires();
    const dRaised = decideAndVerifyReceipts(
      tenHandRaisedSpot.hero,
      tenHandRaisedSpot.gs,
      plo5ScopedLiveOpts
    );
    const fires = drainFires().map((f) => f.feature);
    expect(dRaised.action).toBe('fold');
    expect(fires).not.toContain('vpip_floor_call_down');

    // Direct vpipFloorCallDown with opts={} stays 100% legacy-compatible:
    expect(
      vpipFloorCallDown(
        { action: 'fold', thinkTime: 0 },
        { bet: 0, stack: 200 },
        {
          stage: 'preflop',
          currentBet: 6,
          bigBlind: 2,
          gameVariant: 'nlh',
          vpipFloor: 40,
          vpipWindowHands: 10,
          ownVpip: { hands: 10, vpip: 20 },
        },
        () => 0
      ).action
    ).toBe('call');
  });

  it('folds EP/MP (UTG/HJ) worst offsuit trash (72o, 83o, 92o, 93o) when >=2 hands of floor cushion remain, and limps 100% within 1 hand of the floor (Classic & Lightning)', () => {
    expect(
      vpipVoluntaryEarlyPositionNlhTrashWait({
        active: true,
        isOmaha: false,
        cards: cards('7c 2d'),
        playersBehind: 5, // UTG
        nlhFloorCushionSlack: 2,
      })
    ).toBe(true);
    expect(
      vpipVoluntaryEarlyPositionNlhTrashWait({
        active: true,
        isOmaha: false,
        cards: cards('8c 3d'),
        playersBehind: 4, // HJ
        nlhFloorCushionSlack: 2,
      })
    ).toBe(true);
    // All non-BB seats (CO = 3 behind, BTN = 2 behind, SB = 1 behind) wait on cushion >= 2; BB (0 behind) does NOT:
    expect(
      vpipVoluntaryEarlyPositionNlhTrashWait({
        active: true,
        isOmaha: false,
        cards: cards('7c 2d'),
        playersBehind: 3,
        nlhFloorCushionSlack: 3,
      })
    ).toBe(true);
    expect(
      vpipVoluntaryEarlyPositionNlhTrashWait({
        active: true,
        isOmaha: false,
        cards: cards('7c 2d'),
        playersBehind: 1,
        nlhFloorCushionSlack: 2,
      })
    ).toBe(true);
    expect(
      vpipVoluntaryEarlyPositionNlhTrashWait({
        active: true,
        isOmaha: false,
        cards: cards('7c 2d'),
        playersBehind: 0,
        nlhFloorCushionSlack: 3,
      })
    ).toBe(false);
    // Within 1 hand of floor (nlhFloorCushionHands = 1): NEVER waits, limps 100%!
    expect(
      vpipVoluntaryEarlyPositionNlhTrashWait({
        active: true,
        isOmaha: false,
        cards: cards('7c 2d'),
        playersBehind: 5,
        nlhFloorCushionSlack: 1,
      })
    ).toBe(false);
    expect(
      vpipFloorLimpOnlyStep(
        { action: 'fold', thinkTime: 0 },
        { bet: 0, stack: 200 },
        { stage: 'preflop', currentBet: 2, bigBlind: 2, actionHistory: [] },
        () => -0.9,
        'every',
        3,
        {
          isOmaha: false,
          cards: cards('7c 2d'),
          playersBehind: 5,
          nlhTrashCushionActive: true,
          nlhFloorCushionSlack: 1,
        }
      ).decision.action
    ).toBe('call');

    // End-to-end Classic NLH 30-hand 40%-floor table (12/30 = 40%):
    // Cushion (14/30 = 46.7%, cushionHands = 3 >= 2): UTG 72o folds!
    const classicCushion = buildSixMaxCashPreflop({
      heroSeat: 1,
      heroCards: '7c 2d',
      actions: [],
      vpipFloor: 40,
      vpipWindowHands: 30,
      ownVpip: { hands: 30, vpip: 46.7 },
    });
    expect(decideAndVerifyReceipts(classicCushion.hero, classicCushion.gs).action).toBe('fold');

    // Cliff (12/30 = 40.0%, cushionHands = 1, within 1 hand of dropping below floor): UTG 72o limps 100%!
    const classicCliff = buildSixMaxCashPreflop({
      heroSeat: 1,
      heroCards: '7c 2d',
      actions: [],
      vpipFloor: 40,
      vpipWindowHands: 30,
      ownVpip: { hands: 30, vpip: 40.0 },
    });
    expect(decideAndVerifyReceipts(classicCliff.hero, classicCliff.gs).action).toBe('call');

    // End-to-end Lightning NLH 30-hand 40%-floor pool (trueFloorNeed = 12, needHands = 15):
    // Cushion (13/29 entered -> cushionHands = 2 >= 2, even though shortfallHands = 2 > 0!): UTG 83o & HJ 92o fold!
    const lightningUtgCushion = buildSixMaxCashPreflop({
      heroSeat: 1,
      heroCards: '8h 3d',
      actions: [],
      lightningVpipFloor: {
        floor: 40,
        windowHands: 30,
        own: { hands: 29, vpipHands: 13 },
      },
    });
    expect(decideAndVerifyReceipts(lightningUtgCushion.hero, lightningUtgCushion.gs).action).toBe(
      'fold'
    );

    const lightningHjCushion = buildSixMaxCashPreflop({
      heroSeat: 2,
      heroCards: '9c 2d',
      actions: [[1, 'fold']],
      lightningVpipFloor: {
        floor: 40,
        windowHands: 30,
        own: { hands: 29, vpipHands: 13 },
      },
    });
    expect(decideAndVerifyReceipts(lightningHjCushion.hero, lightningHjCushion.gs).action).toBe(
      'fold'
    );

    // Late position BTN with same 83o on same Lightning cushion (>= 2) also waits and folds!
    const lightningBtnCushion = buildSixMaxCashPreflop({
      heroSeat: 4,
      heroCards: '8h 3d',
      actions: [
        [1, 'fold'],
        [2, 'fold'],
        [3, 'fold'],
      ],
      lightningVpipFloor: {
        floor: 40,
        windowHands: 30,
        own: { hands: 29, vpipHands: 13 },
      },
    });
    expect(decideAndVerifyReceipts(lightningBtnCushion.hero, lightningBtnCushion.gs).action).toBe(
      'fold'
    );

    // Cliff (12/29 entered -> cushionHands = 1, within 1 hand of dropping below 40%): UTG 72o limps 100%!
    const lightningUtgCliff = buildSixMaxCashPreflop({
      heroSeat: 1,
      heroCards: '7c 2d',
      actions: [],
      lightningVpipFloor: {
        floor: 40,
        windowHands: 30,
        own: { hands: 29, vpipHands: 12 },
      },
    });
    expect(decideAndVerifyReceipts(lightningUtgCliff.hero, lightningUtgCliff.gs).action).toBe(
      'call'
    );
  });
});
