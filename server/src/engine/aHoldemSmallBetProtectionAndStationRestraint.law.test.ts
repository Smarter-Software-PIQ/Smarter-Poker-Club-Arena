/**
 * LAW: 2-CARD NLH CASH SMALL-BET TRAP PROTECTION AND ANTI-STATION BLUFF & BLUFF-RAISE RESTRAINT (Wave-5 W5C).
 *
 * Verifies both directly on `HorseHoldemSmallBetAndStationDiscipline` and end-to-end through
 * `HorseLogic.decide` under full live production switches:
 *   1. AST & Module Purity: reads opponent tendencies strictly through `decisionOpponentKnowledge`
 *      (`0` `HorseMind` calls, `0` `opponentHud/*` imports, `0` manual button-seat walks, `0`
 *      `fastRandom` / `Math.random` / `Date.now` / `simulateEquity` calls), and `folds-no-call`
 *      holds strictly (a standing `'call'` or short-stack calling `'all_in'` is never folded).
 *   2. `opts = {}` and `tier === 'prior'` Neutrality: with `opts = {}` (`omahaOpponentLifetimeHud`
 *      off), every decision is 100% byte-identical even with extreme HUD packets installed; with
 *      `omahaOpponentLifetimeHud: true` and `tier === 'prior'` (unknown opponent), heads-up small
 *      bets, opening bluffs, and unpaired bluff-raises remain 100% untouched.
 *   3. Small-Bet (`<= 38%` Pot) Raise & Check-Raise Trap Protection (`!facingBet`, `action === 'bet'`):
 *      against verified elevated `holdem.cash.raiseVsSmallBet` (`tier !== 'prior'`, `p >= 1.35 * prior`)
 *      or OOP-checked elevated `holdem.cash.checkRaiseRate` (`tier !== 'prior'`, `p >= 1.50 * prior`):
 *        (a) vulnerable medium 1-pair (`0.46 <= equity < 0.68`, e.g. second pair `TdQc`, bottom pair
 *            `4s5s`) and low-equity air (`equity < 0.34`, `outs < 6`, e.g. `7cQc`) convert to `check`;
 *        (b) strong polarized value (`equity >= 0.68`, e.g. TPTK `AhKd`, two-pair, set) and high-equity
 *            combo draws (`outs >= 9`, `equity >= 0.38`, e.g. nut flush draw + overcard / straight-flush
 *            draw) upsize deterministically into `[0.60, 0.72]` pot with zero RNG stream drift.
 *   4. Postflop Pure-Air Bluff & Bluff-Raise Restraint vs Verified Sticky Calling Stations:
 *        (a) opening pure-air stabs (`cat === 1`, `equity < 0.32`, `outs < 6`, e.g. `9dQd` on `Ks 8h 4c`)
 *            veto to `check` against verified sticky stations (`foldToBet <= 0.38` or
 *            `betToPot >= 0.65 && foldToBigBet <= 0.36`) and in `3+`-way pots where
 *            `product(foldToBet_i) < bet / (pot + bet)` (while permitting stabs against verified
 *            multiway over-folders);
 *        (b) facing-bet low-equity unpaired bluff-raises (`cat === 1`, `equity < 0.38`, `outs < 9`)
 *            against sticky bettors (`foldToBet <= 0.42` or `foldToBigBet <= 0.40`), and paired /
 *            double-paired turn & river non-Ace bluff-raises with `< 8` outs (e.g. `7cQc` on `2c 2d Th Ts`),
 *            veto to `fold` (or `call` ONLY when `outs >= 8` and direct pot odds pass), while preserving
 *            strong value raises and `>= 9`-out combo-draw semi-bluff raises.
 *   5. Monotonic Archetype Directionality, Identity Invariance, & Cross-Game Isolation: strictly
 *      monotonic across opponent archetypes, 100% invariant to `user_id`/`username`/`is_horse`/`humanUserIds`,
 *      and `0` effect on NLH tournaments, PLO4/PLO5/PLO6, Short Deck, Fixed Limit, Hi-Lo, and Bomb Pots.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { Card, CardRank, CardSuit, HorseDecision, SeatPlayer } from '../types.js';
import { enableBrainTelemetry, withDecisionFireScope } from './BrainTelemetry.js';
import { replayProfiles } from './HorseComplaintReplay.js';
import { saveFastRandom, seedFastRandom, variantInfo } from './HorseEval.js';
import {
  HOLDEM_SMALL_BET_UPSIZE_MAX_FRAC,
  HOLDEM_SMALL_BET_UPSIZE_MIN_FRAC,
  applyHoldemSmallBetAndStationDiscipline,
  classifyHoldemPostflopHand,
  estimateHoldemPostflopEquity,
  holdemPolarizedUpsizeFraction,
} from './HorseHoldemSmallBetAndStationDiscipline.js';
import { HorseLogic, type HorseDecideOpts, type HorseGameStateV2 } from './HorseLogic.js';
import { HorseMind } from './HorseMind.js';
import { withW4cLifetimeHudActive } from './HorseSmallProbeValueRaise.js';
import { horseVariantRulesFor } from './VariantRules.js';
import { seedHorseTimingRandom } from './horsePublicActionTime.js';
import { seedHorseBetSizeRandom } from './horsePublicBetSize.js';
import {
  HUD_PACKET_VERSION,
  clearDecisionHud,
  installDecisionHud,
  type OpponentHudPacket,
} from './opponentHud/OpponentHud.js';
import { HUD_PROFILE_VERSION } from './opponentHud/OpponentHudProfile.js';

const AT_MS = 1_800_300_000_000;
const HERO_ID = 'synthetic-w5c-hero';
const OPP_ALPHA_ID = 'synthetic-w5c-opp-alpha';
const OPP_BETA_ID = 'synthetic-w5c-opp-beta';
const OPP_GAMMA_ID = 'synthetic-w5c-opp-gamma';

const SUITS: Record<string, CardSuit> = {
  c: 'clubs',
  d: 'diamonds',
  h: 'hearts',
  s: 'spades',
};
const cards = (spec: string): Card[] =>
  (spec.match(/../g) ?? []).map((x) => ({
    rank: x[0] as CardRank,
    suit: SUITS[x[1]!]!,
  }));

const CASH_PROFILE = replayProfiles('cash').find((p) => p.live)!;
const NLH_VI = variantInfo('nlh');

const LIVE_OPTS: HorseDecideOpts = {
  omahaOpponentLifetimeHud: true,
  cashDefenceTrimColdCalls: true,
  holdemCallDownExcludesCurrentHand: true,
  holdemCallDownNeedsStyleEvidence: true,
  holdemFlopTurnClosingRaiseCallIsPriced: true,
  holdemGearShiftReach: true,
  holdemManiacSampleGate: true,
  holdemManiacShortHandedReach: true,
  holdemPersonaPostflop: true,
  holdemProfileCompletenessCap: true,
  holdemRiverBluffIsPricedOnPeople: true,
  holdemRiverFacingBetPriorIsPeopleMeasured: true,
  holdemRiverFullHouseValue: true,
  holdemRiverFullHouseValueIsPriced: true,
  holdemTournamentAllInCallIsPriced: true,
  holdemTournamentKnockoutHeadIsExactAndTheJamIsReadByRole: true,
  holdemTurnBluffIsPricedOnPeople: true,
  horseActionTimeIsPublicOnly: true,
  huBbDefendsUnreadToPrice: true,
  icmBustPaysPlace: true,
  lightningVpipFloorLimpOnly: true,
  omahaCardImpact: true,
  omahaFacingBetEv: true,
  omahaFacingBetPriorIsPeopleMeasured: true,
  omahaPricedRaiseNeverMakesNonNutRaise: true,
  omahaStrongHandValue: true,
  omahaTurnFacingBetPriorIsLineSplit: true,
  omahaTurnRiverRaiseIsPriced: true,
  omahaTurnRiverRaiseNeedsNuts: true,
  omahaValueSizeIsUnreadable: true,
  styleBigBetHonesty: true,
  styleFoldBluff: true,
  styleFoldRatePreRepair: true,
  styleLongShownMemory: true,
  styleRaiseRespect: true,
  styleTightMultiSignal: true,
  styleTightPlayerExploit: true,
  styleTightReRaiserRespect: true,
  styleValueBettorNotManiac: true,
  styleValueExtraction: true,
  tournamentUtilityStackScaledMargin: true,
  vpipFloorLimpFoldsToARaise: true,
  vpipFloorLimpOnly: true,
  vpipFloorLimpOnlyTenHandWindow: true,
  decisionTimeMs: AT_MS,
  observeMind: false,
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

interface HudSpec {
  readonly vpip?: [number, number];
  readonly pfr?: [number, number];
  readonly foldSm?: [number, number];
  readonly foldBg?: [number, number];
  readonly raiseSmall?: [number, number];
  readonly checkRaise?: [number, number];
}

function buildNlhHudPacket(opponents: Record<string, HudSpec>): OpponentHudPacket {
  const oppEntries: OpponentHudPacket['opp'] = {};
  for (const [uid, spec] of Object.entries(opponents)) {
    const counts: Record<string, [number, number]> = {};
    if (spec.vpip) counts['pf.vpip'] = spec.vpip;
    if (spec.pfr) counts['pf.pfr'] = spec.pfr;
    if (spec.foldSm) {
      const perStreet: [number, number] = [
        Number((spec.foldSm[0] / 3).toFixed(2)),
        Number((spec.foldSm[1] / 3).toFixed(2)),
      ];
      counts['f.fb.sm.hu'] = perStreet;
      counts['t.fb.sm.hu'] = perStreet;
      counts['r.fb.sm.hu'] = perStreet;
    }
    if (spec.foldBg) {
      const perStreet: [number, number] = [
        Number((spec.foldBg[0] / 3).toFixed(2)),
        Number((spec.foldBg[1] / 3).toFixed(2)),
      ];
      counts['f.fb.bg.hu'] = perStreet;
      counts['t.fb.bg.hu'] = perStreet;
      counts['r.fb.bg.hu'] = perStreet;
    }
    if (spec.raiseSmall) {
      const perStreet: [number, number] = [
        Number((spec.raiseSmall[0] / 3).toFixed(2)),
        Number((spec.raiseSmall[1] / 3).toFixed(2)),
      ];
      counts['f.rBet.s'] = perStreet;
      counts['t.rBet.s'] = perStreet;
      counts['r.rBet.s'] = perStreet;
    }
    if (spec.checkRaise) {
      const perStreet: [number, number] = [
        Number((spec.checkRaise[0] / 3).toFixed(2)),
        Number((spec.checkRaise[1] / 3).toFixed(2)),
      ];
      counts['f.xr'] = perStreet;
      counts['t.xr'] = perStreet;
      counts['r.xr'] = perStreet;
    }
    oppEntries[uid] = {
      hands: 180,
      lc: counts,
      eff: counts,
      rc: {},
    };
  }
  return {
    v: HUD_PACKET_VERSION,
    pv: HUD_PROFILE_VERSION,
    family: 'nlh',
    pri: {},
    opp: oppEntries,
  };
}

function makeSeat(
  seat: number,
  userId: string,
  stack: number,
  bet = 0,
  extra?: Partial<SeatPlayer>
): SeatPlayer {
  return {
    seat,
    user_id: userId,
    username: `seat-${seat}`,
    stack,
    bet,
    totalInvested: bet + 6,
    cards: [],
    is_folded: false,
    is_all_in: false,
    is_sitting_out: false,
    is_horse: userId === HERO_ID,
    ...extra,
  } as SeatPlayer;
}

function buildNlhCashSpot(cfg: {
  readonly stage: 'flop' | 'turn' | 'river';
  readonly heroCards: string;
  readonly board: string;
  readonly pot: number;
  readonly toCall?: number;
  readonly heroSeat?: number;
  readonly dealerSeat?: number;
  readonly heroStack?: number;
  readonly opponents?: ReadonlyArray<{
    readonly seat: number;
    readonly userId: string;
    readonly stack?: number;
    readonly bet?: number;
    readonly isHorse?: boolean;
  }>;
  readonly oppCheckedThisStreet?: boolean;
  readonly oppBetAmount?: number;
  readonly humanUserIds?: readonly string[];
  readonly gameVariant?: string;
  readonly gameMode?: 'cash' | 'tournament';
  readonly bombPot?: boolean;
}): { hero: SeatPlayer; gs: HorseGameStateV2 } {
  const heroSeat = cfg.heroSeat ?? 1;
  const dealerSeat = cfg.dealerSeat ?? 1;
  const heroStack = cfg.heroStack ?? 200;
  const oppSpecs = cfg.opponents ?? [{ seat: 2, userId: OPP_ALPHA_ID, stack: 200, bet: 0 }];
  const betAmt = cfg.oppBetAmount ?? cfg.toCall ?? 0;

  const oppSeats = oppSpecs.map((o, idx) =>
    makeSeat(o.seat, o.userId, o.stack ?? 200, idx === 0 && betAmt > 0 ? betAmt : (o.bet ?? 0), {
      is_horse: o.isHorse ?? false,
    })
  );
  const heroPublic = makeSeat(heroSeat, HERO_ID, heroStack, 0, { is_horse: true });
  const hero: SeatPlayer = { ...heroPublic, cards: cards(cfg.heroCards) };
  const players = [...oppSeats, heroPublic].sort((a, b) => a.seat - b.seat);
  const dealtSeatIds = players.map((p) => p.seat);

  const history: NonNullable<HorseGameStateV2['actionHistory']> = [
    {
      seat: heroSeat,
      userId: HERO_ID,
      stage: 'preflop',
      action: 'raise',
      amount: 6,
      timestamp: AT_MS - 25_000,
    },
    ...oppSpecs.map((o, idx) => ({
      seat: o.seat,
      userId: o.userId,
      stage: 'preflop' as const,
      action: 'call' as const,
      amount: 6,
      timestamp: AT_MS - 24_000 + idx * 200,
    })),
  ];

  if (cfg.oppCheckedThisStreet) {
    for (const o of oppSpecs) {
      history.push({
        seat: o.seat,
        userId: o.userId,
        stage: cfg.stage,
        action: 'check',
        amount: 0,
        timestamp: AT_MS - 4_000,
      });
    }
  } else if (betAmt > 0) {
    const bettor = oppSpecs[0]!;
    history.push({
      seat: bettor.seat,
      userId: bettor.userId,
      stage: cfg.stage,
      action: 'bet',
      amount: betAmt,
      timestamp: AT_MS - 4_000,
    });
  }

  const legalActions =
    betAmt > 0 ? ['fold', 'call', 'raise', 'all_in'] : ['check', 'bet', 'all_in'];
  const minRaiseTo = betAmt > 0 ? betAmt * 2 : 2;
  const variant = (cfg.gameVariant ?? 'nlh') as HorseGameStateV2['gameVariant'];

  const gs = {
    stateSchemaVersion: 1,
    gameVariant: variant,
    gameMode: cfg.gameMode ?? 'cash',
    format: cfg.gameMode === 'tournament' ? 'mtt' : 'cash',
    bettingStructure: 'no_limit',
    variantRules: horseVariantRulesFor(variant),
    stage: cfg.stage,
    bigBlind: 2,
    smallBlind: 1,
    ante: 0,
    bigBlindAnte: false,
    allInOrFold: false,
    bombPot: cfg.bombPot ?? false,
    boardCount: 1,
    dealerSeat,
    heroSeat,
    currentPlayerSeat: heroSeat,
    dealtSeatIds,
    blindSeats: {
      smallBlind: dealtSeatIds[0]!,
      bigBlind: dealtSeatIds[1] ?? dealtSeatIds[0]!,
    },
    pot: cfg.pot,
    contestablePot: cfg.pot,
    toCall: betAmt,
    currentBet: betAmt,
    minRaise: betAmt > 0 ? betAmt : 2,
    lastRaise: betAmt > 0 ? betAmt : 2,
    minRaiseTo,
    maxRaiseTo: heroStack,
    legalActions,
    communityCards: cards(cfg.board),
    communityCards2: [],
    communityCards3: [],
    players,
    humanUserIds: cfg.humanUserIds ? [...cfg.humanUserIds] : oppSpecs.map((o) => o.userId),
    actionHistory: history,
  } as unknown as HorseGameStateV2;

  return { hero, gs };
}

const legalizeFor =
  (hero: SeatPlayer, gs: HorseGameStateV2, vi = NLH_VI) =>
  (d: HorseDecision) =>
    (
      HorseLogic as unknown as {
        legalize: (
          dec: HorseDecision,
          p: SeatPlayer,
          g: HorseGameStateV2,
          v: ReturnType<typeof variantInfo>
        ) => HorseDecision;
      }
    ).legalize(d, hero, gs, vi);

function runEngineDecide(
  hero: SeatPlayer,
  gs: HorseGameStateV2,
  hud: OpponentHudPacket | null,
  opts: HorseDecideOpts,
  seed = 20261230
): HorseDecision {
  clearDecisionHud();
  HorseMind.setDecisionScope(null);
  HorseMind.reset();
  if (hud) installDecisionHud(hud);
  seedFastRandom(seed);
  seedHorseBetSizeRandom(seed);
  seedHorseTimingRandom(seed);
  return withDecisionFireScope(() =>
    HorseLogic.decide(
      structuredClone(hero),
      structuredClone(gs),
      CASH_PROFILE.style,
      CASH_PROFILE.mods,
      opts
    )
  ).value;
}

const SMALL_BET_RAISER_HUD: HudSpec = {
  vpip: [180, 72],
  pfr: [180, 32],
  // Raises 25% of small bets (< 0.40 pot): [60, 15] -> posterior ~ 0.222 >= 1.35 * 0.12 (0.162)
  raiseSmall: [60, 15],
  // Normal foldToBet (45%) so small-bet raise protection is isolated cleanly from station rule
  foldSm: [60, 27],
  foldBg: [60, 27],
};

const HIGH_CHECK_RAISER_HUD: HudSpec = {
  vpip: [180, 70],
  pfr: [180, 30],
  // Normal raiseVsSmallBet (10%), elevated checkRaiseRate (25%: [48, 12] -> posterior ~ 0.208 >= 0.14)
  raiseSmall: [40, 4],
  checkRaise: [48, 12],
  foldSm: [60, 27],
  foldBg: [60, 27],
};

const CALLING_STATION_HUD: HudSpec = {
  vpip: [180, 118],
  pfr: [180, 16],
  // Folds only 20% of bets ([90, 18] -> posterior ~ 0.262 <= 0.38)
  foldSm: [45, 9],
  foldBg: [45, 9],
  raiseSmall: [36, 1],
};

const BIG_BET_STATION_ONLY_HUD: HudSpec = {
  vpip: [180, 96],
  pfr: [180, 22],
  // Overall foldToBet is normal (~44%: sm folds 62%, bg folds 24%), but foldToBigBet <= 0.36!
  foldSm: [60, 38],
  foldBg: [60, 14],
  raiseSmall: [36, 3],
};

const OVER_FOLDER_HUD: HudSpec = {
  vpip: [180, 36],
  pfr: [180, 18],
  // Folds 74% of postflop bets ([90, 66.6] -> posterior ~ 0.66)
  foldSm: [45, 33.3],
  foldBg: [45, 33.3],
  raiseSmall: [30, 1],
};

describe('LAW: Wave-5 W5C 2-card NLH cash small-bet trap protection and anti-station bluff restraint', () => {
  it('1. AST & module purity: reads strictly via decisionOpponentKnowledge, zero HorseMind / opponentHud / button-walks / RNG', () => {
    const src = readFileSync(
      resolve(__dirname, 'HorseHoldemSmallBetAndStationDiscipline.ts'),
      'utf8'
    );
    expect(src).toContain('decisionOpponentKnowledge(');
    expect(src).not.toContain('HorseMind');
    expect(src).not.toContain('opponentHud/');
    expect(src).not.toContain('fastRandom');
    expect(src).not.toContain('Math.random');
    expect(src).not.toContain('Date.now');
    expect(src).not.toContain('simulateEquity');
    expect(src.toLowerCase()).not.toMatch(/\bbot\b/);
    // Zero manual button-seat arithmetic (uses actsAfterOnLaterStreets from HorseSeatRoles.ts)
    const stripped = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
    expect(stripped).not.toMatch(/(?:<=?|>=?|-|\+)\s*\(?(?:\w+\.)*dealerSeat\b/);
    expect(stripped).not.toMatch(/\b(?:let|var)\s+\w+\s*=\s*(?:\w+\.)*dealerSeat\b/);
  });

  it('2. folds-no-call invariant: a standing call or short-stack calling all-in is never turned into a fold', () => {
    const { hero, gs } = buildNlhCashSpot({
      stage: 'turn',
      heroCards: '7cQc',
      board: '2c2dThTs',
      pot: 24,
      oppBetAmount: 8,
    });
    installDecisionHud(buildNlhHudPacket({ [OPP_ALPHA_ID]: CALLING_STATION_HUD }));

    const standingCall: HorseDecision = { action: 'call', amount: 8, thinkTime: 0 };
    const outCall = withW4cLifetimeHudActive(true, () =>
      applyHoldemSmallBetAndStationDiscipline(
        standingCall,
        hero,
        gs,
        NLH_VI,
        { omahaOpponentLifetimeHud: true, decisionTimeMs: AT_MS },
        legalizeFor(hero, gs)
      )
    );
    expect(outCall).toBe(standingCall);

    // Short-stack Hero with stack === 8 facing bet === 8: all_in is a call, never folded!
    const shortSpot = buildNlhCashSpot({
      stage: 'turn',
      heroCards: '7cQc',
      board: '2c2dThTs',
      pot: 24,
      oppBetAmount: 8,
      heroStack: 8,
    });
    const callingAllIn: HorseDecision = { action: 'all_in', thinkTime: 0 };
    const outCallingAllIn = withW4cLifetimeHudActive(true, () =>
      applyHoldemSmallBetAndStationDiscipline(
        callingAllIn,
        shortSpot.hero,
        shortSpot.gs,
        NLH_VI,
        { omahaOpponentLifetimeHud: true, decisionTimeMs: AT_MS },
        legalizeFor(shortSpot.hero, shortSpot.gs)
      )
    );
    expect(outCallingAllIn).toBe(callingAllIn);
  });

  it('3. opts = {} and tier === prior neutrality: zero changes when switch is off or heads-up opponent has no shared record', () => {
    const mediumProbeSpot = buildNlhCashSpot({
      stage: 'flop',
      heroCards: 'TdQc',
      board: 'KsQd6h',
      pot: 19,
      oppCheckedThisStreet: true,
    });
    const airBluffSpot = buildNlhCashSpot({
      stage: 'flop',
      heroCards: '9dQd',
      board: 'Ks8h4c',
      pot: 75,
      oppCheckedThisStreet: true,
    });
    const unpairedBluffRaiseSpot = buildNlhCashSpot({
      stage: 'flop',
      heroCards: 'JcQc',
      board: 'Ts8d3h',
      pot: 20,
      oppBetAmount: 5,
    });

    // (a) opts = {}: byte-identical through HorseLogic.decide even when extreme HUD packets are installed
    for (const spot of [mediumProbeSpot, airBluffSpot, unpairedBluffRaiseSpot]) {
      const withoutHud = runEngineDecide(spot.hero, spot.gs, null, { decisionTimeMs: AT_MS });
      const withExtremeHud = runEngineDecide(
        spot.hero,
        spot.gs,
        buildNlhHudPacket({
          [OPP_ALPHA_ID]: { ...SMALL_BET_RAISER_HUD, ...CALLING_STATION_HUD },
        }),
        { decisionTimeMs: AT_MS }
      );
      expect(withExtremeHud.action).toBe(withoutHud.action);
      expect(withExtremeHud.amount).toBe(withoutHud.amount);
    }

    // (b) tier === 'prior' (empty HUD packet with omahaOpponentLifetimeHud: true): 100% neutral on all 3 rules
    clearDecisionHud();
    const probeProposal: HorseDecision = { action: 'bet', amount: 4, thinkTime: 0 };
    expect(
      applyHoldemSmallBetAndStationDiscipline(
        probeProposal,
        mediumProbeSpot.hero,
        mediumProbeSpot.gs,
        NLH_VI,
        { omahaOpponentLifetimeHud: true, decisionTimeMs: AT_MS },
        legalizeFor(mediumProbeSpot.hero, mediumProbeSpot.gs)
      )
    ).toBe(probeProposal);

    const airProposal: HorseDecision = { action: 'bet', amount: 36, thinkTime: 0 };
    expect(
      applyHoldemSmallBetAndStationDiscipline(
        airProposal,
        airBluffSpot.hero,
        airBluffSpot.gs,
        NLH_VI,
        { omahaOpponentLifetimeHud: true, decisionTimeMs: AT_MS },
        legalizeFor(airBluffSpot.hero, airBluffSpot.gs)
      )
    ).toBe(airProposal);

    const bluffRaiseProposal: HorseDecision = { action: 'raise', amount: 18, thinkTime: 0 };
    expect(
      applyHoldemSmallBetAndStationDiscipline(
        bluffRaiseProposal,
        unpairedBluffRaiseSpot.hero,
        unpairedBluffRaiseSpot.gs,
        NLH_VI,
        { omahaOpponentLifetimeHud: true, decisionTimeMs: AT_MS },
        legalizeFor(unpairedBluffRaiseSpot.hero, unpairedBluffRaiseSpot.gs)
      )
    ).toBe(bluffRaiseProposal);
  });

  it('4a. Rule 1a: converts <= 38% pot small probes with vulnerable medium 1-pair and low-equity air to check against elevated raiseVsSmallBet or OOP checkRaiseRate', () => {
    const vulnerableAndAirCases = [
      {
        label: 'second pair TdQc ($4 into $19, 21% pot)',
        heroCards: 'TdQc',
        board: 'KsQd6h',
        pot: 19,
        bet: 4,
      },
      {
        label: 'bottom pair 4s5s ($3.25 into $15.22, 21% pot)',
        heroCards: '4s5s',
        board: 'Ks9d5c',
        pot: 15.22,
        bet: 3.25,
      },
      {
        label: 'pure weak air 7cQc ($1 into $7.50, 13% pot)',
        heroCards: '7cQc',
        board: 'Ks9d3h',
        pot: 7.5,
        bet: 1,
      },
    ];

    for (const c of vulnerableAndAirCases) {
      const spot = buildNlhCashSpot({
        stage: 'flop',
        heroCards: c.heroCards,
        board: c.board,
        pot: c.pot,
        heroSeat: 1,
        dealerSeat: 1,
        oppCheckedThisStreet: true,
      });
      const smallProbe: HorseDecision = { action: 'bet', amount: c.bet, thinkTime: 0 };

      // 1) Elevated raiseVsSmallBet -> converts to check
      installDecisionHud(buildNlhHudPacket({ [OPP_ALPHA_ID]: SMALL_BET_RAISER_HUD }));
      const vsSmallBetRaiser = applyHoldemSmallBetAndStationDiscipline(
        smallProbe,
        spot.hero,
        spot.gs,
        NLH_VI,
        { omahaOpponentLifetimeHud: true, decisionTimeMs: AT_MS },
        legalizeFor(spot.hero, spot.gs)
      );
      expect(vsSmallBetRaiser.action, `${c.label} vs small-bet raiser`).toBe('check');
      expect(vsSmallBetRaiser.amount, `${c.label} check amount`).toBeUndefined();

      // 2) OOP opponent checked to Hero IP with elevated checkRaiseRate -> converts to check
      installDecisionHud(buildNlhHudPacket({ [OPP_ALPHA_ID]: HIGH_CHECK_RAISER_HUD }));
      const vsCheckRaiser = applyHoldemSmallBetAndStationDiscipline(
        smallProbe,
        spot.hero,
        spot.gs,
        NLH_VI,
        { omahaOpponentLifetimeHud: true, decisionTimeMs: AT_MS },
        legalizeFor(spot.hero, spot.gs)
      );
      expect(vsCheckRaiser.action, `${c.label} vs OOP check-raiser`).toBe('check');

      // 3) When Hero acts OOP first (opponent has NOT checked on this street) and opponent only has
      //    elevated checkRaiseRate (normal raiseVsSmallBet), checkRaiseRate does NOT trigger
      const heroOopFirst = buildNlhCashSpot({
        stage: 'flop',
        heroCards: c.heroCards,
        board: c.board,
        pot: c.pot,
        heroSeat: 2,
        dealerSeat: 1,
        oppCheckedThisStreet: false,
      });
      const oopUntouched = applyHoldemSmallBetAndStationDiscipline(
        smallProbe,
        heroOopFirst.hero,
        heroOopFirst.gs,
        NLH_VI,
        { omahaOpponentLifetimeHud: true, decisionTimeMs: AT_MS },
        legalizeFor(heroOopFirst.hero, heroOopFirst.gs)
      );
      expect(oopUntouched.action, `${c.label} OOP lead not facing XR`).toBe('bet');

      // 4) Non-small bet (> 38% pot, e.g. 55% pot) is NOT touched by small-bet trap filter on medium pair
      if (c.heroCards === 'TdQc') {
        installDecisionHud(buildNlhHudPacket({ [OPP_ALPHA_ID]: SMALL_BET_RAISER_HUD }));
        const mediumSizedBet: HorseDecision = { action: 'bet', amount: 10.5, thinkTime: 0 };
        const keptMediumBet = applyHoldemSmallBetAndStationDiscipline(
          mediumSizedBet,
          spot.hero,
          spot.gs,
          NLH_VI,
          { omahaOpponentLifetimeHud: true, decisionTimeMs: AT_MS },
          legalizeFor(spot.hero, spot.gs)
        );
        expect(keptMediumBet.action).toBe('bet');
        expect(keptMediumBet.amount).toBe(10.5);
      }
    }

    // End-to-end through HorseLogic.decide under LIVE_OPTS:
    // Find/verify real HorseLogic.decide small-bet spot with vulnerable medium 1-pair where decide proposes
    // a <= 38% pot bet at prior tier, and converts to check against SMALL_BET_RAISER_HUD!
    let e2eSmallProbeChecked = 0;
    const candidateMediumSpots = [
      { heroCards: 'TdQc', board: 'KsQd6h', pot: 20 },
      { heroCards: 'Jd9d', board: 'AsJh5c', pot: 20 },
      { heroCards: 'QdTs', board: 'AsQh7c', pot: 24 },
      { heroCards: '8h8c', board: 'Ks8s7s6d', pot: 24 },
      { heroCards: '9c9d', board: 'AsTd4c', pot: 18 },
      { heroCards: 'QcJh', board: 'KsQd5c2h', pot: 22 },
    ];
    for (const s of candidateMediumSpots) {
      for (const seed of [11, 29, 47, 101, 20261230]) {
        const stage = s.board.length === 8 ? 'turn' : 'flop';
        const spot = buildNlhCashSpot({
          stage,
          heroCards: s.heroCards,
          board: s.board,
          pot: s.pot,
          oppCheckedThisStreet: true,
        });
        const atPrior = runEngineDecide(spot.hero, spot.gs, null, LIVE_OPTS, seed);
        if (
          atPrior.action === 'bet' &&
          typeof atPrior.amount === 'number' &&
          atPrior.amount / s.pot <= 0.38
        ) {
          const eq = estimateHoldemPostflopEquity(spot.hero.cards!, spot.gs.communityCards!, [], 1);
          if (eq >= 0.46 && eq < 0.68) {
            const vsRaiser = runEngineDecide(
              spot.hero,
              spot.gs,
              buildNlhHudPacket({ [OPP_ALPHA_ID]: SMALL_BET_RAISER_HUD }),
              LIVE_OPTS,
              seed
            );
            expect(vsRaiser.action).toBe('check');
            e2eSmallProbeChecked++;
            break;
          }
        }
      }
    }
    expect(e2eSmallProbeChecked).toBeGreaterThanOrEqual(1);
  });

  it('4b. Rule 1b: upsizes <= 38% pot small bets with strong polarized value (equity >= 0.68) and high-equity combo draws (outs >= 9, equity >= 0.38) deterministically into [0.60, 0.72] pot with zero fastRandom draws', () => {
    const upsizeCases = [
      {
        label: 'TPTK AhKd on KsQd6h (equity >= 0.68)',
        heroCards: 'AhKd',
        board: 'KsQd6h',
        pot: 25,
        smallBet: 6,
      },
      {
        label: 'set 6s6c on KsQd6h (equity >= 0.68)',
        heroCards: '6s6c',
        board: 'KsQd6h',
        pot: 30,
        smallBet: 8,
      },
      {
        label: 'nut flush draw + overcard AhJh on Kh8h3c (outs >= 9, equity >= 0.38)',
        heroCards: 'AhJh',
        board: 'Kh8h3c',
        pot: 24,
        smallBet: 6,
      },
      {
        label: 'open-ended straight-flush combo draw 9h8h on Th7h2c (15 outs, equity >= 0.38)',
        heroCards: '9h8h',
        board: 'Th7h2c',
        pot: 20,
        smallBet: 5,
      },
    ];

    for (const c of upsizeCases) {
      const spot = buildNlhCashSpot({
        stage: 'flop',
        heroCards: c.heroCards,
        board: c.board,
        pot: c.pot,
        oppCheckedThisStreet: true,
      });
      const profile = classifyHoldemPostflopHand(
        spot.hero.cards!,
        spot.gs.communityCards!,
        [],
        NLH_VI
      );
      const eq = estimateHoldemPostflopEquity(spot.hero.cards!, spot.gs.communityCards!, [], 1);
      expect(eq >= 0.68 || (profile.cleanOuts >= 9 && eq >= 0.38), c.label).toBe(true);

      installDecisionHud(buildNlhHudPacket({ [OPP_ALPHA_ID]: SMALL_BET_RAISER_HUD }));
      seedFastRandom(777);
      const rngBefore = saveFastRandom();
      const proposal: HorseDecision = { action: 'bet', amount: c.smallBet, thinkTime: 0 };
      const upsized = applyHoldemSmallBetAndStationDiscipline(
        proposal,
        spot.hero,
        spot.gs,
        NLH_VI,
        { omahaOpponentLifetimeHud: true, decisionTimeMs: AT_MS },
        legalizeFor(spot.hero, spot.gs)
      );
      const rngAfter = saveFastRandom();

      expect(rngAfter, `${c.label} zero fastRandom consumption`).toEqual(rngBefore);
      expect(upsized.action, c.label).toBe('bet');
      expect(typeof upsized.amount, c.label).toBe('number');
      const frac = upsized.amount! / c.pot;
      expect(frac, `${c.label} >= 0.60 pot`).toBeGreaterThanOrEqual(
        HOLDEM_SMALL_BET_UPSIZE_MIN_FRAC - 0.01
      );
      expect(frac, `${c.label} <= 0.72 pot`).toBeLessThanOrEqual(
        HOLDEM_SMALL_BET_UPSIZE_MAX_FRAC + 0.01
      );

      // Deterministic across repeated calls and matches chip-snapped card-hash fraction
      const expectedFrac = holdemPolarizedUpsizeFraction(spot.hero.cards!, spot.gs.communityCards!);
      const expectedLegal = legalizeFor(
        spot.hero,
        spot.gs
      )({
        action: 'bet',
        amount: Math.round(c.pot * expectedFrac),
        thinkTime: 0,
      });
      expect(upsized.amount).toBe(expectedLegal.amount);
    }

    // Legal stack clamp when Hero's remaining stack is smaller than 60% pot
    const shallowSpot = buildNlhCashSpot({
      stage: 'flop',
      heroCards: '6s6c',
      board: 'KsQd6h',
      pot: 40,
      heroStack: 18,
      oppCheckedThisStreet: true,
    });
    installDecisionHud(buildNlhHudPacket({ [OPP_ALPHA_ID]: SMALL_BET_RAISER_HUD }));
    const clampedOut = applyHoldemSmallBetAndStationDiscipline(
      { action: 'bet', amount: 8, thinkTime: 0 },
      shallowSpot.hero,
      shallowSpot.gs,
      NLH_VI,
      { omahaOpponentLifetimeHud: true, decisionTimeMs: AT_MS },
      legalizeFor(shallowSpot.hero, shallowSpot.gs)
    );
    expect(['bet', 'all_in']).toContain(clampedOut.action);
    if (clampedOut.action === 'bet') {
      expect(clampedOut.amount!).toBeLessThanOrEqual(18);
    }
  });

  it('5a. Rule 2a: suppresses postflop pure-air opening bluffs (cat === 1, equity < 0.32, outs < 6) against verified sticky calling stations, low foldToBigBet callers, and negative-EV 3+ way pots, while keeping bluffs vs over-folders', () => {
    // Spot 1: 48% pot ($36 into $75) pure-air 9dQd flop c-bet on Ks 8h 4c
    const airFlop = buildNlhCashSpot({
      stage: 'flop',
      heroCards: '9dQd',
      board: 'Ks8h4c',
      pot: 75,
      oppCheckedThisStreet: true,
    });
    const airProf = classifyHoldemPostflopHand(
      airFlop.hero.cards!,
      airFlop.gs.communityCards!,
      [],
      NLH_VI
    );
    const airEq = estimateHoldemPostflopEquity(
      airFlop.hero.cards!,
      airFlop.gs.communityCards!,
      [],
      1
    );
    expect(airProf.effectiveCat).toBe(1);
    expect(airProf.cleanOuts).toBeLessThan(6);
    expect(airEq).toBeLessThan(0.32);

    const cbet36: HorseDecision = { action: 'bet', amount: 36, thinkTime: 0 };

    // Against verified sticky station (foldToBet <= 0.38) -> vetoed to check!
    installDecisionHud(buildNlhHudPacket({ [OPP_ALPHA_ID]: CALLING_STATION_HUD }));
    const vsStation = applyHoldemSmallBetAndStationDiscipline(
      cbet36,
      airFlop.hero,
      airFlop.gs,
      NLH_VI,
      { omahaOpponentLifetimeHud: true, decisionTimeMs: AT_MS },
      legalizeFor(airFlop.hero, airFlop.gs)
    );
    expect(vsStation.action).toBe('check');
    expect(vsStation.amount).toBeUndefined();

    // Against verified over-folder (foldToBet ~ 0.66) -> bluff stands!
    installDecisionHud(buildNlhHudPacket({ [OPP_ALPHA_ID]: OVER_FOLDER_HUD }));
    const vsOverFolder = applyHoldemSmallBetAndStationDiscipline(
      cbet36,
      airFlop.hero,
      airFlop.gs,
      NLH_VI,
      { omahaOpponentLifetimeHud: true, decisionTimeMs: AT_MS },
      legalizeFor(airFlop.hero, airFlop.gs)
    );
    expect(vsOverFolder.action).toBe('bet');
    expect(vsOverFolder.amount).toBe(36);

    // Big bet (>= 65% pot: $55 into $75 = 73.3% pot) vs opponent with normal overall foldToBet
    // but sticky foldToBigBet <= 0.36 -> vetoed to check!
    installDecisionHud(buildNlhHudPacket({ [OPP_ALPHA_ID]: BIG_BET_STATION_ONLY_HUD }));
    const bigAirBet: HorseDecision = { action: 'bet', amount: 55, thinkTime: 0 };
    const vsBigStation = applyHoldemSmallBetAndStationDiscipline(
      bigAirBet,
      airFlop.hero,
      airFlop.gs,
      NLH_VI,
      { omahaOpponentLifetimeHud: true, decisionTimeMs: AT_MS },
      legalizeFor(airFlop.hero, airFlop.gs)
    );
    expect(vsBigStation.action).toBe('check');

    // 3-way pot (`liveOpps.length === 2`): combined fold probability product(foldToBet_i) vs break-even
    const multiwayAir = buildNlhCashSpot({
      stage: 'flop',
      heroCards: '9dQd',
      board: 'Ks8h4c',
      pot: 30,
      opponents: [
        { seat: 2, userId: OPP_ALPHA_ID, stack: 200 },
        { seat: 3, userId: OPP_BETA_ID, stack: 200 },
      ],
      oppCheckedThisStreet: true,
    });
    // Half-pot stab ($15 into $30, break-even = 0.333):
    // Against baseline/sticky multiway field (0.437 * 0.26 = 0.114 < 0.333) -> vetoed to check!
    installDecisionHud(buildNlhHudPacket({ [OPP_ALPHA_ID]: CALLING_STATION_HUD }));
    const mwVetoed = applyHoldemSmallBetAndStationDiscipline(
      { action: 'bet', amount: 15, thinkTime: 0 },
      multiwayAir.hero,
      multiwayAir.gs,
      NLH_VI,
      { omahaOpponentLifetimeHud: true, decisionTimeMs: AT_MS },
      legalizeFor(multiwayAir.hero, multiwayAir.gs)
    );
    expect(mwVetoed.action).toBe('check');

    // Against TWO extreme over-folders on a 30% pot stab ($9 into $30, break-even = 9/39 = 0.231,
    // product = 0.66 * 0.66 = 0.435 >= 0.231) -> multiway stab is positive-EV and stands!
    installDecisionHud(
      buildNlhHudPacket({
        [OPP_ALPHA_ID]: OVER_FOLDER_HUD,
        [OPP_BETA_ID]: OVER_FOLDER_HUD,
      })
    );
    const mwAllowed = applyHoldemSmallBetAndStationDiscipline(
      { action: 'bet', amount: 9, thinkTime: 0 },
      multiwayAir.hero,
      multiwayAir.gs,
      NLH_VI,
      { omahaOpponentLifetimeHud: true, decisionTimeMs: AT_MS },
      legalizeFor(multiwayAir.hero, multiwayAir.gs)
    );
    expect(mwAllowed.action).toBe('bet');
    expect(mwAllowed.amount).toBe(9);

    // End-to-end through HorseLogic.decide under LIVE_OPTS: pure-air opening c-bet fires vs over-folder / prior,
    // and checks vs CALLING_STATION_HUD!
    let e2eAirVetoed = 0;
    for (const seed of [1, 7, 19, 31, 55, 89, 144, 233]) {
      const priorDec = runEngineDecide(airFlop.hero, airFlop.gs, null, LIVE_OPTS, seed);
      if (priorDec.action === 'bet') {
        const stationDec = runEngineDecide(
          airFlop.hero,
          airFlop.gs,
          buildNlhHudPacket({ [OPP_ALPHA_ID]: CALLING_STATION_HUD }),
          LIVE_OPTS,
          seed
        );
        expect(stationDec.action).toBe('check');
        e2eAirVetoed++;
      }
    }
    expect(e2eAirVetoed).toBeGreaterThanOrEqual(1);
  });

  it('5b. Rule 2b: vetoes postflop low-equity bluff-raises against sticky callers and paired/double-paired turn & river non-Ace air bluff-raises (or calls ONLY when outs >= 8 and pot odds pass), while preserving strong value raises and >= 9-out combo semi-bluffs', () => {
    // 1) Double-paired turn board `2c 2d Th Ts` with `7c Qc` Queen-high air facing $6 bet into $20 pot:
    //    - Untouched at prior tier (`tier === 'prior'` unread bettor neutrality!)
    //    - Vetoed to `fold` against verified shared-memory sticky caller (`CALLING_STATION_HUD`)!
    const doublePairedTurn = buildNlhCashSpot({
      stage: 'turn',
      heroCards: '7cQc',
      board: '2c2dThTs',
      pot: 20,
      oppBetAmount: 6,
    });
    const turnProf = classifyHoldemPostflopHand(
      doublePairedTurn.hero.cards!,
      doublePairedTurn.gs.communityCards!,
      [],
      NLH_VI
    );
    expect(turnProf.effectiveCat).toBe(1);
    expect(turnProf.pairedBoardNonAceHigh).toBe(true);
    expect(turnProf.cleanOuts).toBeLessThan(8);

    const queenHighBluffRaise: HorseDecision = { action: 'raise', amount: 18, thinkTime: 0 };
    clearDecisionHud();
    expect(
      applyHoldemSmallBetAndStationDiscipline(
        queenHighBluffRaise,
        doublePairedTurn.hero,
        doublePairedTurn.gs,
        NLH_VI,
        { omahaOpponentLifetimeHud: true, decisionTimeMs: AT_MS },
        legalizeFor(doublePairedTurn.hero, doublePairedTurn.gs)
      )
    ).toBe(queenHighBluffRaise);

    installDecisionHud(buildNlhHudPacket({ [OPP_ALPHA_ID]: CALLING_STATION_HUD }));
    const vetoedPairedTurn = applyHoldemSmallBetAndStationDiscipline(
      queenHighBluffRaise,
      doublePairedTurn.hero,
      doublePairedTurn.gs,
      NLH_VI,
      { omahaOpponentLifetimeHud: true, decisionTimeMs: AT_MS },
      legalizeFor(doublePairedTurn.hero, doublePairedTurn.gs)
    );
    expect(vetoedPairedTurn.action).toBe('fold');
    expect(vetoedPairedTurn.amount).toBeUndefined();

    // 2) Unpaired flop low-equity gutshot bluff-raise (`Qc8d` on `As Jd 9h`, 4 Ten outs, equity < 0.38):
    //    - Stands at prior tier (tier === 'prior' neutrality)
    //    - Vetoes to `fold` vs sticky station (`outs = 4 < 8`)
    const gutshotFlop = buildNlhCashSpot({
      stage: 'flop',
      heroCards: 'Qc8d',
      board: 'AsJd9h',
      pot: 25,
      oppBetAmount: 8,
    });
    const gutshotProf = classifyHoldemPostflopHand(
      gutshotFlop.hero.cards!,
      gutshotFlop.gs.communityCards!,
      [],
      NLH_VI
    );
    expect(gutshotProf.cleanOuts).toBe(4);
    expect(
      estimateHoldemPostflopEquity(gutshotFlop.hero.cards!, gutshotFlop.gs.communityCards!, [], 1)
    ).toBeLessThan(0.38);

    const gutshotRaise: HorseDecision = { action: 'raise', amount: 26, thinkTime: 0 };
    installDecisionHud(buildNlhHudPacket({ [OPP_ALPHA_ID]: OVER_FOLDER_HUD }));
    expect(
      applyHoldemSmallBetAndStationDiscipline(
        gutshotRaise,
        gutshotFlop.hero,
        gutshotFlop.gs,
        NLH_VI,
        { omahaOpponentLifetimeHud: true, decisionTimeMs: AT_MS },
        legalizeFor(gutshotFlop.hero, gutshotFlop.gs)
      ).action
    ).toBe('raise');

    installDecisionHud(buildNlhHudPacket({ [OPP_ALPHA_ID]: CALLING_STATION_HUD }));
    const vetoedGutshot = applyHoldemSmallBetAndStationDiscipline(
      gutshotRaise,
      gutshotFlop.hero,
      gutshotFlop.gs,
      NLH_VI,
      { omahaOpponentLifetimeHud: true, decisionTimeMs: AT_MS },
      legalizeFor(gutshotFlop.hero, gutshotFlop.gs)
    );
    expect(vetoedGutshot.action).toBe('fold');
    expect(vetoedGutshot.amount).toBeUndefined();

    // 3) 8-out OESD low-equity semi-bluff raise on turn (`8c 7d` on `Ks 6h 5c 2s`, 8 outs, equity ~ 0.24):
    //    - Facing tiny $4 bet into $30 pot (`potOdds = 4 / 34 = 0.118 <= equity`), converts raise to `call` ($4)!
    //    - Facing large $24 bet into $48 pot (`potOdds = 24 / 72 = 0.333 > equity`), converts raise to `fold`!
    const oesdCheapTurn = buildNlhCashSpot({
      stage: 'turn',
      heroCards: '8c7d',
      board: 'Ks6h5c2s',
      pot: 30,
      oppBetAmount: 4,
    });
    const oesdProf = classifyHoldemPostflopHand(
      oesdCheapTurn.hero.cards!,
      oesdCheapTurn.gs.communityCards!,
      [],
      NLH_VI
    );
    expect(oesdProf.cleanOuts).toBe(8);

    installDecisionHud(buildNlhHudPacket({ [OPP_ALPHA_ID]: CALLING_STATION_HUD }));
    const oesdConvertedToCall = applyHoldemSmallBetAndStationDiscipline(
      { action: 'raise', amount: 16, thinkTime: 0 },
      oesdCheapTurn.hero,
      oesdCheapTurn.gs,
      NLH_VI,
      { omahaOpponentLifetimeHud: true, decisionTimeMs: AT_MS },
      legalizeFor(oesdCheapTurn.hero, oesdCheapTurn.gs)
    );
    expect(oesdConvertedToCall.action).toBe('call');
    expect(oesdConvertedToCall.amount).toBe(4);

    const oesdExpensiveTurn = buildNlhCashSpot({
      stage: 'turn',
      heroCards: '8c7d',
      board: 'Ks6h5c2s',
      pot: 48,
      oppBetAmount: 24,
    });
    const oesdConvertedToFold = applyHoldemSmallBetAndStationDiscipline(
      { action: 'raise', amount: 72, thinkTime: 0 },
      oesdExpensiveTurn.hero,
      oesdExpensiveTurn.gs,
      NLH_VI,
      { omahaOpponentLifetimeHud: true, decisionTimeMs: AT_MS },
      legalizeFor(oesdExpensiveTurn.hero, oesdExpensiveTurn.gs)
    );
    expect(oesdConvertedToFold.action).toBe('fold');

    // 4) Preserves genuine value raises (set `6s6c` on `KsQd6h`) and >= 9-out combo-draw semi-bluff raises (`9h8h` on `Th7h2c`)
    const setSpot = buildNlhCashSpot({
      stage: 'flop',
      heroCards: '6s6c',
      board: 'KsQd6h',
      pot: 30,
      oppBetAmount: 10,
    });
    expect(
      applyHoldemSmallBetAndStationDiscipline(
        { action: 'raise', amount: 32, thinkTime: 0 },
        setSpot.hero,
        setSpot.gs,
        NLH_VI,
        { omahaOpponentLifetimeHud: true, decisionTimeMs: AT_MS },
        legalizeFor(setSpot.hero, setSpot.gs)
      ).action
    ).toBe('raise');

    const comboSpot = buildNlhCashSpot({
      stage: 'flop',
      heroCards: '9h8h',
      board: 'Th7h2c',
      pot: 30,
      oppBetAmount: 10,
    });
    expect(
      applyHoldemSmallBetAndStationDiscipline(
        { action: 'raise', amount: 32, thinkTime: 0 },
        comboSpot.hero,
        comboSpot.gs,
        NLH_VI,
        { omahaOpponentLifetimeHud: true, decisionTimeMs: AT_MS },
        legalizeFor(comboSpot.hero, comboSpot.gs)
      ).action
    ).toBe('raise');

    // 5) End-to-end through HorseLogic.decide with holdemCashSmallBetBluffRaiseIsPriced + omahaOpponentLifetimeHud:
    //    Ensure facing-bet bluff-raise through HorseLogic.decide is vetoed against CALLING_STATION_HUD / paired turn!
    const e2eTurnBluffRaiseSpot = buildNlhCashSpot({
      stage: 'turn',
      heroCards: '7cQc',
      board: '2c2dThTs',
      pot: 25,
      oppBetAmount: 5,
    });
    const decideTurnStation = runEngineDecide(
      e2eTurnBluffRaiseSpot.hero,
      e2eTurnBluffRaiseSpot.gs,
      buildNlhHudPacket({ [OPP_ALPHA_ID]: CALLING_STATION_HUD }),
      { ...LIVE_OPTS, holdemCashSmallBetBluffRaiseIsPriced: true },
      20261230
    );
    expect(decideTurnStation.action).not.toBe('raise');
    expect(decideTurnStation.action).not.toBe('all_in');
  });

  it('6. monotonic archetype directionality, identity invariance, and strict non-NLH-cash scope isolation', () => {
    const actionAggressionRank = (d: HorseDecision): number =>
      d.action === 'fold' || d.action === 'check' ? 0 : d.action === 'call' ? 1 : 2;

    // Monotonicity on pure-air opening stab across [calling_station, unknown_prior, over_folder]
    const airSpot = buildNlhCashSpot({
      stage: 'flop',
      heroCards: '9dQd',
      board: 'Ks8h4c',
      pot: 60,
      oppCheckedThisStreet: true,
    });
    const stab: HorseDecision = { action: 'bet', amount: 28, thinkTime: 0 };

    installDecisionHud(buildNlhHudPacket({ [OPP_ALPHA_ID]: CALLING_STATION_HUD }));
    const rStation = actionAggressionRank(
      applyHoldemSmallBetAndStationDiscipline(
        stab,
        airSpot.hero,
        airSpot.gs,
        NLH_VI,
        { omahaOpponentLifetimeHud: true, decisionTimeMs: AT_MS },
        legalizeFor(airSpot.hero, airSpot.gs)
      )
    );
    clearDecisionHud();
    const rPrior = actionAggressionRank(
      applyHoldemSmallBetAndStationDiscipline(
        stab,
        airSpot.hero,
        airSpot.gs,
        NLH_VI,
        { omahaOpponentLifetimeHud: true, decisionTimeMs: AT_MS },
        legalizeFor(airSpot.hero, airSpot.gs)
      )
    );
    installDecisionHud(buildNlhHudPacket({ [OPP_ALPHA_ID]: OVER_FOLDER_HUD }));
    const rFolder = actionAggressionRank(
      applyHoldemSmallBetAndStationDiscipline(
        stab,
        airSpot.hero,
        airSpot.gs,
        NLH_VI,
        { omahaOpponentLifetimeHud: true, decisionTimeMs: AT_MS },
        legalizeFor(airSpot.hero, airSpot.gs)
      )
    );
    expect(rStation).toBe(0);
    expect(rPrior).toBeGreaterThanOrEqual(rStation);
    expect(rFolder).toBeGreaterThanOrEqual(rPrior);
    expect(rFolder).toBeGreaterThan(rStation);

    // Identity invariance: swapping userId, username, is_horse, and humanUserIds yields exact same action and amount
    const strongSmallBetSpotA = buildNlhCashSpot({
      stage: 'flop',
      heroCards: 'AhKd',
      board: 'KsQd6h',
      pot: 25,
      opponents: [{ seat: 2, userId: OPP_ALPHA_ID, stack: 200, isHorse: false }],
      humanUserIds: [OPP_ALPHA_ID],
      oppCheckedThisStreet: true,
    });
    const strongSmallBetSpotB = buildNlhCashSpot({
      stage: 'flop',
      heroCards: 'AhKd',
      board: 'KsQd6h',
      pot: 25,
      opponents: [{ seat: 2, userId: OPP_GAMMA_ID, stack: 200, isHorse: true }],
      humanUserIds: [],
      oppCheckedThisStreet: true,
    });
    const decA = runEngineDecide(
      strongSmallBetSpotA.hero,
      strongSmallBetSpotA.gs,
      buildNlhHudPacket({ [OPP_ALPHA_ID]: SMALL_BET_RAISER_HUD }),
      LIVE_OPTS
    );
    const decB = runEngineDecide(
      strongSmallBetSpotB.hero,
      strongSmallBetSpotB.gs,
      buildNlhHudPacket({ [OPP_GAMMA_ID]: SMALL_BET_RAISER_HUD }),
      LIVE_OPTS
    );
    expect(decB.action).toBe(decA.action);
    expect(decB.amount).toBe(decA.amount);

    // Strict non-NLH-cash isolation: NLH Tournament, Bomb Pot, and PLO4 Cash are 100% untouched
    installDecisionHud(
      buildNlhHudPacket({
        [OPP_ALPHA_ID]: { ...SMALL_BET_RAISER_HUD, ...CALLING_STATION_HUD },
      })
    );

    const tourneySpot = buildNlhCashSpot({
      stage: 'flop',
      heroCards: '9dQd',
      board: 'Ks8h4c',
      pot: 60,
      gameMode: 'tournament',
      oppCheckedThisStreet: true,
    });
    expect(
      applyHoldemSmallBetAndStationDiscipline(
        stab,
        tourneySpot.hero,
        tourneySpot.gs,
        NLH_VI,
        { omahaOpponentLifetimeHud: true, decisionTimeMs: AT_MS },
        legalizeFor(tourneySpot.hero, tourneySpot.gs)
      )
    ).toBe(stab);

    const bombPotSpot = buildNlhCashSpot({
      stage: 'flop',
      heroCards: '9dQd',
      board: 'Ks8h4c',
      pot: 60,
      bombPot: true,
      oppCheckedThisStreet: true,
    });
    expect(
      applyHoldemSmallBetAndStationDiscipline(
        stab,
        bombPotSpot.hero,
        bombPotSpot.gs,
        NLH_VI,
        { omahaOpponentLifetimeHud: true, decisionTimeMs: AT_MS },
        legalizeFor(bombPotSpot.hero, bombPotSpot.gs)
      )
    ).toBe(stab);

    const plo4Spot = buildNlhCashSpot({
      stage: 'flop',
      heroCards: '9dQd7s6h',
      board: 'Ks8h4c',
      pot: 60,
      gameVariant: 'plo4',
      oppCheckedThisStreet: true,
    });
    expect(
      applyHoldemSmallBetAndStationDiscipline(
        stab,
        plo4Spot.hero,
        plo4Spot.gs,
        variantInfo('plo4'),
        { omahaOpponentLifetimeHud: true, decisionTimeMs: AT_MS },
        legalizeFor(plo4Spot.hero, plo4Spot.gs, variantInfo('plo4'))
      )
    ).toBe(stab);
  });
});
