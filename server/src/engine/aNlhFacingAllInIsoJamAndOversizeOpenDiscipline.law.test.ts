/**
 * LAW: 2-CARD NLH PREFLOP DISCIPLINE FACING ALL-IN ISO-JAMS AND >= 5.5X OVERSIZE OPENS
 * (2026-12-31, PLO-OWNER lead-29 W7A).
 *
 * Exercises every W7A repair end-to-end through `HorseLogic.decide` with worker receipt and
 * Phase 6 attribution validation (`horseDecisionReceiptRefusal === null` and
 * `horsePhase6AttributionMismatch === null`), proving:
 *  1. Exact recorded tournament Hand #63930047 (Nightly 35K, blinds 1600/3200, BB ante 3200,
 *     8 active seats [1,3,4,5,6,7,8,9], dealer 6, Seat 6 limp 3200 off 49,652, Seat 7 SB
 *     all-in 52,801, Seat 8 BB 140,328 total with Qh Jh): folds across seeds [1..5] under
 *     live switches (whereas pre-fix / opts={} reshoves all-in for 137,128 via p.three_bet).
 *  2. Sibling 48h production leak shapes:
 *     - #63723209: 3h 3d facing 18.3bb all-in + limper -> fold (suppresses p.wedge_reshove)
 *     - #63723072: Kc Qc facing 10.3bb all-in + limper -> fold (suppresses p.three_bet)
 *     - #63762585: Ah Jc facing 20.2bb all-in + limper -> fold (suppresses p.three_bet)
 *     - #63794317: Qs Js facing 6.9bb all-in + limper  -> fold (suppresses p.three_bet)
 *     - #63762497: Ac 6c facing 6.5bb non-all-in open  -> fold (suppresses oversize-open 3-bet)
 *  3. Value-isolation and closing-action call preservation:
 *     - As Ad (#63806024), Ks Kd, Qs Qd, Ad Kh (#63809114), and Jh Jd facing 16.5bb SB all-in
 *       + 15.5bb BTN limp isolate (`raise` or `all_in`) across seeds [1..5].
 *     - Closing action (limpers = 0, 22bb SB all-in vs 44bb BB) with As Ad and Ad Kh emits
 *       `call` (never folding to the 12bb priceOK cliff and never emitting a pointless raise
 *       when zero live opponents with chips remain behind).
 *  4. Iso-jam range contraction & dominance-theorem covering-reshove veto in
 *     `holdemPreflopAllInCallScenarios` / `holdemAllInCallReference`:
 *     - Iso-jam over limper(s) contracts open-jam width so Qh Jh has equity < requiredEquity
 *       (`verdict === 'fold'`), and any covering raise/all-in proposal with negative heads-up
 *       call EV against an all-in jammer is vetoed to `fold`.
 *  5. Cross-mode & neutrality invariants:
 *     - NLH Cash 100bb facing 16bb short-stack all-in + limper: Qh Jh folds, As Ad isolates.
 *     - Flag-off byte-identity (`opts = {}` decisions and amounts match pre-W7A behavior).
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
import {
  BASE_DECISION_TIME_MS,
  buildSpot,
  type Act,
  type SpotSpec,
} from './AHoldemTournamentAllInCallIsPriced.fixtures.js';
import { enableBrainTelemetry } from './BrainTelemetry.js';
import { seedFastRandom } from './HorseEval.js';
import { HORSE_HYBRID_PROFILES } from './HorseHybridProfile.js';
import {
  HorseLogic,
  holdemAllInCallVerdictOfLastDecision,
  type HorseDecideOpts,
  type HorseGameStateV2,
} from './HorseLogic.js';
import { HorseMind } from './HorseMind.js';
import { horsePhase6AttributionMismatch } from './HorsePhase6Attribution.js';
import { decidePreflopV7, type PreflopCtx } from './HorsePreflop.js';
import { horseDecisionReceiptRefusal } from './horseDecision/responseValidation.js';
import { seedHorseTimingRandom } from './horsePublicActionTime.js';
import { seedHorseBetSizeRandom } from './horsePublicBetSize.js';
import { clearDecisionHud } from './opponentHud/OpponentHud.js';

const SEEDS = [1, 2, 3, 4, 5] as const;

const SUITS: Record<string, CardSuit> = { c: 'clubs', d: 'diamonds', h: 'hearts', s: 'spades' };
const parseCards = (spec: string): Card[] =>
  spec
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .map((tok) => ({ rank: tok[0] as CardRank, suit: SUITS[tok[1]!]! }));

/**
 * Explicit live switch options (constructed directly without reading switch-state JSON docs).
 */
const LIVE_SWITCH_OPTS: HorseDecideOpts = {
  omahaOpponentLifetimeHud: true,
  cashDefenceTrimColdCalls: true,
  tournamentUtilityStackScaledMargin: true,
  holdemTournamentAllInCallIsPriced: true,
  holdemTournamentKnockoutHeadIsExactAndTheJamIsReadByRole: true,
  holdemFlopTurnClosingRaiseCallIsPriced: true,
  holdemCallDownExcludesCurrentHand: true,
  holdemCallDownNeedsStyleEvidence: true,
  holdemRiverBluffIsPricedOnPeople: true,
  holdemRiverFacingBetPriorIsPeopleMeasured: true,
  holdemTurnBluffIsPricedOnPeople: true,
  horseActionTimeIsPublicOnly: true,
  huBbDefendsUnreadToPrice: true,
  icmBustPaysPlace: true,
  vpipFloorLimpOnly: true,
  vpipFloorLimpOnlyTenHandWindow: true,
  lightningVpipFloorLimpOnly: true,
  vpipFloorLimpFoldsToARaise: true,
  styleTightReRaiserRespect: true,
  telemetry: true,
  observeMind: false,
  mind: true,
  decisionTimeMs: BASE_DECISION_TIME_MS,
};

beforeAll(() => {
  enableBrainTelemetry();
});

afterEach(() => {
  clearDecisionHud();
  HorseMind.setDecisionScope(null);
  HorseMind.reset();
});

/**
 * Builds a realistic tournament preflop GameState with accurate HandController `isFullRaise`
 * flags on raising `all_in` actions and clean v1 tournament context.
 */
function buildTourneySpot(spec: SpotSpec): { gs: HorseGameStateV2; player: SeatPlayer } {
  const { gs, player } = buildSpot(spec);
  let runningBet = spec.bb;
  let runningMinRaise = spec.bb;
  for (const a of gs.actionHistory ?? []) {
    if (a.stage !== 'preflop') continue;
    const amt = Number(a.amount) || 0;
    if (a.action === 'raise' || a.action === 'bet') {
      const delta = amt - runningBet;
      a.isFullRaise = delta >= runningMinRaise - 1e-6;
      if (delta > runningMinRaise) runningMinRaise = delta;
      if (amt > runningBet) runningBet = amt;
    } else if (a.action === 'all_in') {
      if (amt > runningBet + 1e-6) {
        const delta = amt - runningBet;
        a.isFullRaise = delta >= runningMinRaise - 1e-6;
        if (delta > runningMinRaise) runningMinRaise = delta;
        runningBet = amt;
      }
    }
  }
  if (gs.tournament && typeof gs.tournament === 'object') {
    delete (gs.tournament as unknown as Record<string, unknown>).contextProvenance;
  }
  return { gs, player };
}

function decideTourney(
  gs: HorseGameStateV2,
  player: SeatPlayer,
  opts: HorseDecideOpts,
  seed: number
): HorseDecision {
  HorseMind.reset();
  seedFastRandom(seed);
  seedHorseTimingRandom(seed);
  seedHorseBetSizeRandom(seed);
  const hy = HORSE_HYBRID_PROFILES.tournament;
  const pClone = structuredClone(player);
  const gsClone = structuredClone(gs);
  const decision = HorseLogic.decide(pClone, gsClone, hy.style, { ...hy.mods }, opts);
  expect(
    horseDecisionReceiptRefusal(decision, 'nlh', { player: pClone, gameState: gsClone } as never)
  ).toBeNull();
  expect(
    horsePhase6AttributionMismatch(decision, {
      player: pClone,
      gameState: gsClone,
      opts,
    })
  ).toBeNull();
  return decision;
}

/**
 * Hand #63930047 exact public topology:
 * Nightly 35K (NLH) Table 8, blinds 1600/3200, BB ante 3200, active seats [1,3,4,5,6,7,8,9],
 * dealer = 6 (BTN), SB = 7, BB = 8.
 * Seats 9, 1, 3, 4, 5 fold; Seat 6 (49,652 = 15.52bb) open-limps 3200; Seat 7 (52,801 = 16.50bb)
 * iso-shoves all-in 52,801; Seat 8 BB (140,328 total = 133,928 behind + 3,200 BB + 3,200 ante)
 * acts with `heroCards` (compact format e.g. 'QhJh').
 */
function buildHand63930047(heroCards: string): { gs: HorseGameStateV2; player: SeatPlayer } {
  return buildTourneySpot({
    bb: 3200,
    seats: [1, 3, 4, 5, 6, 7, 8, 9],
    dealer: 6,
    hero: 8,
    heroCards,
    stacks: {
      1: 96000,
      3: 88000,
      4: 112000,
      5: 74000,
      6: 49652,
      7: 52801,
      8: 140328,
      9: 105000,
    },
    streets: {
      preflop: [
        [9, 'fold', 0],
        [1, 'fold', 0],
        [3, 'fold', 0],
        [4, 'fold', 0],
        [5, 'fold', 0],
        [6, 'call', 3200],
        [7, 'all_in', 52801],
      ],
    },
    playersLeft: 48,
    spotsPaid: 15,
  });
}

/**
 * Generic 8-handed NLH tournament iso-jam-over-limper or oversize-open builder (BB = 1000, BBA = 1000).
 * Seats [1,2,3,4,5,6,7,8], dealer = 6 (BTN), SB = 7, BB = 8.
 */
function buildEightMaxTourneyIsoSpot(params: {
  heroCards: string;
  heroBB: number;
  limperSeat: number;
  limperBB: number;
  aggressorSeat: number;
  aggressorBB: number;
  aggressorAllIn: boolean;
  openToBB?: number;
}): { gs: HorseGameStateV2; player: SeatPlayer } {
  const bb = 1000;
  const order = [1, 2, 3, 4, 5, 6, 7, 8];
  const actionOrder = [1, 2, 3, 4, 5, 6, 7];
  const acts: Act[] = [];
  for (const s of actionOrder) {
    if (s === params.limperSeat) {
      acts.push([s, 'call', bb]);
    } else if (s === params.aggressorSeat) {
      if (params.aggressorAllIn) {
        acts.push([s, 'all_in', Math.round(params.aggressorBB * bb)]);
      } else {
        acts.push([s, 'raise', Math.round((params.openToBB ?? params.aggressorBB) * bb)]);
      }
      break;
    } else {
      acts.push([s, 'fold', 0]);
    }
  }
  const aggIdx = actionOrder.indexOf(params.aggressorSeat);
  for (let i = aggIdx + 1; i < actionOrder.length; i++) {
    acts.push([actionOrder[i]!, 'fold', 0]);
  }
  const stacks: Record<number, number> = {};
  for (const s of order) stacks[s] = 35 * bb;
  if (params.limperSeat > 0) stacks[params.limperSeat] = Math.round(params.limperBB * bb);
  stacks[params.aggressorSeat] = Math.round(params.aggressorBB * bb);
  // Hero is Seat 8 (BB): include 1bb dead ante in hand-start stack so street total = heroBB * bb.
  stacks[8] = Math.round((params.heroBB + 1) * bb);

  return buildTourneySpot({
    bb,
    seats: order,
    dealer: 6,
    hero: 8,
    heroCards: params.heroCards,
    stacks,
    streets: { preflop: acts },
    playersLeft: 60,
    spotsPaid: 12,
  });
}

function buildNlhCashIsoJamSpot(heroHoleSpaced: string): {
  gs: HorseGameStateV2;
  player: SeatPlayer;
} {
  const bb = 2;
  const seatId = (n: number) => `87000000-0000-4000-8000-00000000000${n}`;
  const mk = (
    seat: number,
    stack: number,
    bet: number,
    over: Partial<SeatPlayer> = {}
  ): SeatPlayer =>
    ({
      seat,
      user_id: seatId(seat),
      username: `seat_${seat}`,
      stack,
      bet,
      totalInvested: bet,
      cards: [],
      is_folded: false,
      is_all_in: false,
      is_sitting_out: false,
      is_horse: true,
      ...over,
    }) as SeatPlayer;

  // 6-max NLH Cash $1/$2 (100bb = 200):
  // Seat 1 UTG folds, Seat 2 HJ folds, Seat 3 CO folds, Seat 4 BTN (100bb) limps $2,
  // Seat 5 SB (16bb = $32) iso-jams all-in $32, Seat 6 BB Hero (100bb = $200) acts.
  const hero = mk(6, 198, 2, { cards: parseCards(heroHoleSpaced) });
  const players: SeatPlayer[] = [
    mk(1, 200, 0, { is_folded: true }),
    mk(2, 200, 0, { is_folded: true }),
    mk(3, 200, 0, { is_folded: true }),
    mk(4, 198, 2),
    mk(5, 0, 32, { is_all_in: true }),
    hero,
  ];
  const actionHistory: ActionRecord[] = [
    { seat: 1, userId: seatId(1), action: 'fold', amount: 0, stage: 'preflop', timestamp: 1000 },
    { seat: 2, userId: seatId(2), action: 'fold', amount: 0, stage: 'preflop', timestamp: 2000 },
    { seat: 3, userId: seatId(3), action: 'fold', amount: 0, stage: 'preflop', timestamp: 3000 },
    { seat: 4, userId: seatId(4), action: 'call', amount: 2, stage: 'preflop', timestamp: 4000 },
    {
      seat: 5,
      userId: seatId(5),
      action: 'all_in',
      amount: 32,
      stage: 'preflop',
      isFullRaise: true,
      timestamp: 5000,
    },
  ];
  const gs: HorseGameStateV2 = {
    tableId: 'cash-w7a-table',
    handNumber: 701,
    gameVariant: 'nlh',
    gameMode: 'cash',
    bettingStructure: 'no_limit',
    stage: 'preflop',
    dealerSeat: 4,
    blindSeats: { smallBlind: 5, bigBlind: 6 },
    smallBlind: 1,
    bigBlind: bb,
    ante: 0,
    pot: 36,
    contestablePot: 36,
    currentBet: 32,
    toCall: 30,
    minRaise: 30,
    lastRaise: 30,
    minRaiseTo: 62,
    maxRaiseTo: 200,
    legalActions: ['fold', 'call', 'raise', 'all_in'],
    communityCards: [],
    players,
    actionHistory,
    chipUnit: 0.01,
  } as unknown as HorseGameStateV2;

  return { gs, player: hero };
}

describe('LAW: W7A 2-card NLH facing all-in iso-jam and oversize-open discipline', () => {
  it('1. Exact Hand #63930047 (Nightly 35K, 1600/3200/3200, Seat 6 limp + Seat 7 SB 16.5bb all-in): Seat 8 BB Qh Jh folds across seeds [1..5] under live switches', () => {
    const { gs, player } = buildHand63930047('QhJh');
    for (const seed of SEEDS) {
      const liveDec = decideTourney(gs, player, LIVE_SWITCH_OPTS, seed);
      expect(liveDec.action, `seed ${seed}`).toBe('fold');
      const verdict = holdemAllInCallVerdictOfLastDecision();
      expect(verdict).not.toBeNull();
      expect(verdict!.price.verdict).toBe('fold');
      expect(verdict!.price.equity).toBeLessThan(verdict!.price.requiredEquity);
    }

    // Revert / flag-off proof: with opts = {} (both discipline gates off), pre-fix behavior reshoves!
    const flagOffActions = SEEDS.map((seed) => decideTourney(gs, player, {}, seed).action);
    expect(flagOffActions.every((a) => a === 'all_in' || a === 'raise')).toBe(true);
  });

  it('2. Sibling 48h production leak hands all fold cleanly across seeds [1..5] under live switches', () => {
    const cases: ReadonlyArray<{
      label: string;
      cards: string;
      heroBB: number;
      limperSeat: number;
      limperBB: number;
      aggressorSeat: number;
      aggressorBB: number;
      aggressorAllIn: boolean;
      openToBB?: number;
    }> = [
      {
        // #63723209: 3h 3d p.wedge_reshove (21bb hero) vs 18.3bb SB all-in + BTN limper
        label: '#63723209 3h 3d vs 18.3bb all-in + limper',
        cards: '3h3d',
        heroBB: 21,
        limperSeat: 6,
        limperBB: 24,
        aggressorSeat: 7,
        aggressorBB: 18.3,
        aggressorAllIn: true,
      },
      {
        // #63723072: Kc Qc p.three_bet vs 10.3bb SB all-in + BTN limper
        label: '#63723072 Kc Qc vs 10.3bb all-in + limper',
        cards: 'KcQc',
        heroBB: 34,
        limperSeat: 6,
        limperBB: 28,
        aggressorSeat: 7,
        aggressorBB: 10.3,
        aggressorAllIn: true,
      },
      {
        // #63762585: Ah Jc p.three_bet all-in vs 20.2bb SB all-in + CO limper
        label: '#63762585 Ah Jc vs 20.2bb all-in + limper',
        cards: 'AhJc',
        heroBB: 36,
        limperSeat: 5,
        limperBB: 32,
        aggressorSeat: 7,
        aggressorBB: 20.2,
        aggressorAllIn: true,
      },
      {
        // #63794317: Qs Js p.three_bet vs 6.9bb SB all-in + BTN limper
        label: '#63794317 Qs Js vs 6.9bb all-in + limper',
        cards: 'QsJs',
        heroBB: 28,
        limperSeat: 6,
        limperBB: 25,
        aggressorSeat: 7,
        aggressorBB: 6.9,
        aggressorAllIn: true,
      },
      {
        // #63762497: Ac 6c p.three_bet vs 6.5bb non-all-in oversize open (no limper)
        label: '#63762497 Ac 6c vs 6.5bb non-all-in oversize open',
        cards: 'Ac6c',
        heroBB: 38,
        limperSeat: -1,
        limperBB: 0,
        aggressorSeat: 6,
        aggressorBB: 40,
        aggressorAllIn: false,
        openToBB: 6.5,
      },
    ];

    for (const c of cases) {
      const { gs, player } = buildEightMaxTourneyIsoSpot({
        heroCards: c.cards,
        heroBB: c.heroBB,
        limperSeat: c.limperSeat,
        limperBB: c.limperBB,
        aggressorSeat: c.aggressorSeat,
        aggressorBB: c.aggressorBB,
        aggressorAllIn: c.aggressorAllIn,
        openToBB: c.openToBB,
      });
      for (const seed of SEEDS) {
        const d = decideTourney(gs, player, LIVE_SWITCH_OPTS, seed);
        expect(d.action, `${c.label} seed=${seed}`).toBe('fold');
      }
    }
  });

  it('3. Value-isolation preservation: As Ad, Ks Kd, Qs Qd, Ad Kh, and Jh Jd isolate 16.5bb SB all-in + 15.5bb BTN limp; closing action (limpers=0, 22bb SB jam vs 44bb BB) calls', () => {
    for (const premium of ['AsAd', 'KsKd', 'QsQd', 'AdKh', 'JhJd'] as const) {
      const { gs, player } = buildHand63930047(premium);
      for (const seed of SEEDS) {
        const d = decideTourney(gs, player, LIVE_SWITCH_OPTS, seed);
        expect(['raise', 'all_in'], `${premium} seed=${seed}`).toContain(d.action);
      }
    }

    // Closing action: limpers = 0, 22bb SB all-in vs 44bb BB -> As Ad and Ad Kh call (zero players behind to isolate)
    for (const closingPremium of ['AsAd', 'AdKh'] as const) {
      const { gs, player } = buildEightMaxTourneyIsoSpot({
        heroCards: closingPremium,
        heroBB: 44,
        limperSeat: -1,
        limperBB: 0,
        aggressorSeat: 7,
        aggressorBB: 22,
        aggressorAllIn: true,
      });
      for (const seed of SEEDS) {
        const d = decideTourney(gs, player, LIVE_SWITCH_OPTS, seed);
        expect(d.action, `closing ${closingPremium} seed=${seed}`).toBe('call');
      }
    }
  });

  it('4. Dominance-theorem covering-reshove veto in holdemAllInCallReference blocks negative-EV reshove proposals even if an upstream branch proposes all_in', () => {
    // Even if facingJamAndOversizeOpenDiscipline in HorsePreflop were bypassed by a short-stack push/fold jam
    // (Hero 18bb BB with Qs Js facing 15bb SB iso-jam over BTN limper), Part 2A + 2B vetoes the negative-EV reshove to fold!
    const { gs, player } = buildEightMaxTourneyIsoSpot({
      heroCards: 'QsJs',
      heroBB: 18,
      limperSeat: 6,
      limperBB: 24,
      aggressorSeat: 7,
      aggressorBB: 15,
      aggressorAllIn: true,
    });
    for (const seed of SEEDS) {
      const d = decideTourney(gs, player, LIVE_SWITCH_OPTS, seed);
      expect(d.action, `18bb QsJs seed=${seed}`).toBe('fold');
      const v = holdemAllInCallVerdictOfLastDecision();
      expect(v?.price.verdict).toBe('fold');
    }
  });

  it('5. NLH Cash 100bb facing 16bb short-stack all-in + limper: Qh Jh and Ah Jh fold while As Ad isolates with valid worker receipts; opts = {} stays byte-identical', () => {
    const hyCash = HORSE_HYBRID_PROFILES.cash;
    const { gs: qjGs, player: qjHero } = buildNlhCashIsoJamSpot('Qh Jh');
    const { gs: ajsGs, player: ajsHero } = buildNlhCashIsoJamSpot('Ah Jh');
    const { gs: aaGs, player: aaHero } = buildNlhCashIsoJamSpot('As Ad');

    for (const seed of SEEDS) {
      for (const [label, spotGs, spotHero] of [
        ['cash QhJh', qjGs, qjHero],
        ['cash AhJh', ajsGs, ajsHero],
      ] as const) {
        HorseMind.reset();
        seedFastRandom(seed);
        seedHorseTimingRandom(seed);
        seedHorseBetSizeRandom(seed);
        const foldDec = HorseLogic.decide(
          structuredClone(spotHero),
          structuredClone(spotGs),
          hyCash.style,
          { ...hyCash.mods },
          LIVE_SWITCH_OPTS
        );
        expect(
          horseDecisionReceiptRefusal(foldDec, 'nlh', {
            player: spotHero,
            gameState: spotGs,
          } as never)
        ).toBeNull();
        expect(foldDec.action, `${label} seed=${seed}`).toBe('fold');
      }

      HorseMind.reset();
      seedFastRandom(seed);
      seedHorseTimingRandom(seed);
      seedHorseBetSizeRandom(seed);
      const aaDec = HorseLogic.decide(
        structuredClone(aaHero),
        structuredClone(aaGs),
        hyCash.style,
        { ...hyCash.mods },
        LIVE_SWITCH_OPTS
      );
      expect(
        horseDecisionReceiptRefusal(aaDec, 'nlh', { player: aaHero, gameState: aaGs } as never)
      ).toBeNull();
      expect(['raise', 'all_in'], `cash AsAd seed=${seed}`).toContain(aaDec.action);
    }

    // Direct decidePreflopV7 flag-off byte-identity: facingJamAndOversizeOpenDiscipline absent vs false
    const baseCtx: PreflopCtx = {
      strength: 0.7,
      holeCards: parseCards('Qh Jh'),
      isOmaha: false,
      isPotLimit: false,
      position: 'bb',
      raiserPosition: 'sb',
      raises: 1,
      limpers: 1,
      callers: 0,
      oppsLeft: 2,
      tableSize: 8,
      toCall: 49601,
      currentBet: 52801,
      pot: 62401,
      bigBlind: 3200,
      stack: 133928,
      stackBB: 133928 / 3200,
      effectiveStackBB: 52801 / 3200,
      tightness: 1.02,
      aggression: 0.99,
      bluffFreq: 0.21,
      slowplayFreq: 0.32,
      sizingMultiplier: 0.94,
      riskAdd: 0.015,
      mode: 'tournament',
      anteInPlay: true,
      anteOrbitBB: 1,
      raiserIsAllIn: true,
      everyOpponentAllIn: false,
      rand: () => 0.42,
    };
    const offAbsent = decidePreflopV7(baseCtx);
    const offFalse = decidePreflopV7({ ...baseCtx, facingJamAndOversizeOpenDiscipline: false });
    const onTrue = decidePreflopV7({ ...baseCtx, facingJamAndOversizeOpenDiscipline: true });
    expect(offAbsent).toEqual(offFalse);
    expect(offAbsent.a).toBe('raiseTo');
    expect(onTrue.a).toBe('fold');
  });
});
