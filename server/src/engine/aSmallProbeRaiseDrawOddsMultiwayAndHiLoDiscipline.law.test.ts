/**
 * LAW: SMALL-PROBE VALUE RAISES, ZERO-OUT PHANTOM DRAW-ODDS FIX & TWO-STREET SPR DISCIPLINE,
 * PLO4/PLO5 DEEP-STACK OOP 3-BET RELIEF, MULTIWAY OOP FLOP C-BET RANGE PROTECTION, AND HI-LO
 * ANTI-QUARTERING COUNTERFEIT GUARD (2026-12-30, PLO-OWNER lead-29 W4C).
 *
 * Proves all four Wave-4 W4C deliverables both directly and end-to-end through `HorseLogic.decide`
 * under explicit live production switches (`omahaOpponentLifetimeHud: true`):
 *  1. `HorseSmallProbeValueRaise.ts`:
 *     - 2-card NLH (sets/straights/flushes on non-paired boards, non-underfull boats on paired boards)
 *       and 4/5-card PLO (top/second full house `boatsAbove <= 1` with pocket pair or higher-rank
 *       blocker on paired boards, nut flush / nut straight + redraw on unpaired turn/river) upgrade
 *       passive flat-calls against `<= 33%` pot blocker probes to priced `65%-80%` pot value raises.
 *     - Withholds the raise when `decisionOpponentKnowledge` (`foldToBet`) proves a super-folder.
 *     - Never raises non-nuts on 4-flush or 4-straight boards, and never overrides `> 33%` pot
 *       Omaha nut-raise restrictions (`omahaRiverNutRaiseOnly` / `omahaTurnRiverRaiseNeedsNuts`).
 *  2. `HorseTwoStreetPlanAndDrawOdds.ts`:
 *     - Fix-List Item 18: `outs === 0` (including non-Omaha bare pairs/high cards and dead turn cards
 *       blocking all draw outs) and `street === 'river'` always receive `0` draw-odds bonus, while
 *       genuine live draws (`outs > 0`) retain their pre-river draw-odds bonus.
 *     - Two-street OOP turn barrel-pressure reserve: OOP turn pure 1-pair / bare bluff-catcher
 *       (`outs <= 2`, margin `< 0.04`, `sprAfterCall >= 1.1`) against a verified shared-memory
 *       high-barrel aggressor (`tier !== 'prior'`) deducts `[0.03, 0.05]` (`0` at `'prior'`).
 *     - Geometric turn nut-value sizing: turn nut-value opening bets whose standard sizing would leave
 *       an awkward river stub (`0.12 <= nextStreetSpr < 0.35`) resize deterministically to a smooth
 *       2-street geometric split (`nextStreetSpr >= 0.35`) or clean turn commitment (`nextStreetSpr === 0`).
 *  3. `HorseOmahaDeepOopThreeBetRelief.ts`:
 *     - In PLO4/PLO5 cash at `200-800 bb` OOP facing a 3-bet, shared `threeBet >= 1.6x` people prior
 *       via `decisionOpponentKnowledge` (`tier !== 'prior'`) proportionally discounts the `0.70` OOP
 *       depth-cost surcharge down to `0.45x` so double-suited `KKds` (`~55%` equity vs `33.3%` pot
 *       odds) and top rundowns defend (`call`), while `'prior'`, nits (`< 1.6x` prior), PLO6, NLH,
 *       and tournaments retain `100%` of their baseline behavior.
 *  4. `HorseMultiwayAndHiLoDiscipline.ts`:
 *     - Multiway (`3+` way) OOP flop c-bet discipline (`PLO4/5/6` & `NLH`): with `2+` uncapped
 *       opponents yet to act behind Hero on the flop, thin single-pair / unimproved non-nut c-bets
 *       check to protect range while sets, top two+, and nut draws still fire.
 *     - Hi-Lo (`plo8` / `flo8` / `isHiLo === true` ONLY) anti-quartering counterfeit guard: folds
 *       counterfeit-vulnerable bare nut-low-only (`A-2` without `A-3` backup and no legitimate high
 *       equity/draw) facing big flop/turn bets (`potOdds > 0.25`) and suppresses river raises with
 *       bare one-way low, while changing `0` bytes across all high-only games (`PLO4/5/6`, `NLH`).
 */
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { ActionRecord, Card, CardRank, CardSuit, GameVariant, SeatPlayer } from '../types.js';
import { enableBrainTelemetry } from './BrainTelemetry.js';
import { saveFastRandom, seedFastRandom, variantInfo } from './HorseEval.js';
import { HorseLogic, type HorseDecideOpts, type HorseGameStateV2 } from './HorseLogic.js';
import { HorseMind } from './HorseMind.js';
import {
  applyHiLoCounterfeitQuarterGuard,
  applyMultiwayOopFlopCbetDiscipline,
  isCounterfeitVulnerableBareNutLow,
} from './HorseMultiwayAndHiLoDiscipline.js';
import { computeOmahaOopThreeBetDepthRelief } from './HorseOmahaDeepOopThreeBetRelief.js';
import {
  applySmallProbeValueRaise,
  isFourFlushOrFourStraightBoard,
  omahaSmallProbeRaiseLicensed,
} from './HorseSmallProbeValueRaise.js';
import {
  applyTurnGeometricNutValueSizing,
  computeOopTurnBarrelPressureReserve,
  computePostflopImpliedDrawBonus,
  countPhysicalPostflopDrawOuts,
  isAwkwardTurnRiverStubSpr,
  turnNextStreetSprOf,
} from './HorseTwoStreetPlanAndDrawOdds.js';
import { horseDecisionReceiptRefusal } from './horseDecision/responseValidation.js';
import { seedHorseTimingRandom } from './horsePublicActionTime.js';
import { seedHorseBetSizeRandom } from './horsePublicBetSize.js';
import { buildHudPacket, clearDecisionHud, installDecisionHud } from './opponentHud/OpponentHud.js';
import {
  emptyHudProfile,
  type HudFamily,
  type OpponentHudProfile,
} from './opponentHud/OpponentHudProfile.js';

const SUITS: Record<string, CardSuit> = { c: 'clubs', d: 'diamonds', h: 'hearts', s: 'spades' };
const cards = (text: string): Card[] =>
  text
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .map((tok) => ({ rank: tok[0] as CardRank, suit: SUITS[tok[1]!]! }));

const HERO_ID = '81000000-0000-4000-8000-000000000001';
const OPP_A_ID = '81000000-0000-4000-8000-000000000002';
const OPP_B_ID = '81000000-0000-4000-8000-000000000003';
const AT_MS = 1_800_500_000_000;

const PROD_OPTS: Partial<HorseDecideOpts> = {
  omahaOpponentLifetimeHud: true,
  omahaCardImpact: true,
  omahaStrongHandValue: true,
  omahaTurnRiverRaiseNeedsNuts: true,
  omahaTurnRiverRaiseIsPriced: true,
  omahaPricedRaiseNeverMakesNonNutRaise: true,
  omahaFacingBetEv: true,
  omahaFacingBetPriorIsPeopleMeasured: true,
  omahaTurnFacingBetPriorIsLineSplit: true,
  omahaOopReraisedPotStrongRange: true,
  omahaEliteContinuesVsMeasuredWideThreeBettor: true,
  omahaValueSizeIsUnreadable: true,
  omahaBigBetIsPotShare: true,
  omahaRiverCurrentNutsCallFloor: true,
  omahaRiverMediumBetStrongHandCalls: true,
  holdemRiverFullHouseValue: true,
  holdemRiverFullHouseValueIsPriced: true,
  holdemPersonaPostflop: true,
  styleRaiseRespect: true,
  styleBigBetHonesty: true,
  styleValueBettorNotManiac: true,
  styleFoldRatePreRepair: true,
  styleValueExtraction: true,
  styleFoldBluff: true,
  styleTightReRaiserRespect: true,
  styleTightMultiSignal: true,
  styleTightPlayerExploit: true,
  styleLongShownMemory: true,
};

beforeAll(() => {
  enableBrainTelemetry();
});

afterEach(() => {
  clearDecisionHud();
  HorseMind.setDecisionScope(null);
  HorseMind.reset();
});

function seat(opts: {
  seat: number;
  userId: string;
  stack: number;
  bet: number;
  cards?: Card[];
  isFolded?: boolean;
  isAllIn?: boolean;
}): SeatPlayer {
  return {
    seat: opts.seat,
    user_id: opts.userId,
    username: `p_${opts.seat}`,
    stack: opts.stack,
    bet: opts.bet,
    totalInvested: opts.bet,
    cards: opts.cards ?? [],
    is_folded: opts.isFolded ?? false,
    is_all_in: opts.isAllIn ?? false,
    is_sitting_out: false,
    is_horse: true,
  } as SeatPlayer;
}

function decideLive(
  hero: SeatPlayer,
  gs: HorseGameStateV2,
  extraOpts: Partial<HorseDecideOpts> = {},
  seed = 17
) {
  seedFastRandom(seed);
  seedHorseBetSizeRandom(seed ^ 0x5bd1e995);
  seedHorseTimingRandom(seed ^ 0x9e3779b9);
  return HorseLogic.decide(hero, gs, 'balanced', {}, {
    ...PROD_OPTS,
    omahaOpponentLifetimeHud: true,
    telemetry: true,
    observeMind: false,
    mind: true,
    decisionTimeMs: AT_MS,
    ...extraOpts,
  } as HorseDecideOpts);
}

function installPostflopHud(
  family: HudFamily,
  userId: string,
  counts: Record<string, [number, number]>,
  street: 'flop' | 'turn' | 'river' = 'river',
  hands = 300
): void {
  const profile: OpponentHudProfile = emptyHudProfile(userId, family);
  profile.hands = hands;
  profile.recAt = AT_MS;
  for (const [k, v] of Object.entries(counts)) {
    profile.life[k] = v;
    profile.rec[k] = v;
  }
  installDecisionHud(buildHudPacket(family, [profile], {}, AT_MS, street));
}

function installPreflopHud(
  family: HudFamily,
  userId: string,
  counts: Record<string, [number, number]>,
  hands = 300
): void {
  const profile: OpponentHudProfile = emptyHudProfile(userId, family);
  profile.hands = hands;
  profile.recAt = AT_MS;
  for (const [k, v] of Object.entries(counts)) {
    profile.life[k] = v;
    profile.rec[k] = v;
  }
  installDecisionHud(buildHudPacket(family, [profile], {}, AT_MS, 'preflop'));
}

describe('LAW 1: Punish tiny <= 33% pot turn/river blocker probes for value (NLH & PLO4/5)', () => {
  function buildRiverProbeSpot(params: {
    variant: 'nlh' | 'plo4' | 'plo5';
    heroCards: string;
    boardCards: string;
    potBeforeBet: number;
    probeBet: number;
  }): { hero: SeatPlayer; gs: HorseGameStateV2 } {
    const hero = seat({
      seat: 4,
      userId: HERO_ID,
      stack: 400,
      bet: 0,
      cards: cards(params.heroCards),
    });
    const villain = seat({
      seat: 1,
      userId: OPP_A_ID,
      stack: 400 - params.probeBet,
      bet: params.probeBet,
    });
    const pot = params.potBeforeBet + params.probeBet;
    const minRaiseTo = params.probeBet * 2;
    const maxRaiseTo = params.variant === 'nlh' ? 400 : params.probeBet + (pot + params.probeBet);
    const history: ActionRecord[] = [
      {
        seat: 1,
        userId: OPP_A_ID,
        stage: 'preflop',
        action: 'raise',
        amount: 6,
        isFullRaise: true,
        timestamp: AT_MS - 9000,
      },
      {
        seat: 4,
        userId: HERO_ID,
        stage: 'preflop',
        action: 'call',
        amount: 6,
        timestamp: AT_MS - 8000,
      },
      {
        seat: 1,
        userId: OPP_A_ID,
        stage: 'flop',
        action: 'check',
        amount: 0,
        timestamp: AT_MS - 6000,
      },
      {
        seat: 4,
        userId: HERO_ID,
        stage: 'flop',
        action: 'check',
        amount: 0,
        timestamp: AT_MS - 5000,
      },
      {
        seat: 1,
        userId: OPP_A_ID,
        stage: 'turn',
        action: 'check',
        amount: 0,
        timestamp: AT_MS - 4000,
      },
      {
        seat: 4,
        userId: HERO_ID,
        stage: 'turn',
        action: 'check',
        amount: 0,
        timestamp: AT_MS - 3000,
      },
      {
        seat: 1,
        userId: OPP_A_ID,
        stage: 'river',
        action: 'bet',
        amount: params.probeBet,
        isFullRaise: true,
        timestamp: AT_MS - 1000,
      },
    ];
    const gs = {
      stateSchemaVersion: 1,
      players: [villain, hero],
      communityCards: cards(params.boardCards),
      pot,
      currentBet: params.probeBet,
      toCall: params.probeBet,
      minRaise: params.probeBet,
      minRaiseTo,
      maxRaiseTo,
      legalActions: ['fold', 'call', 'raise', 'all_in'],
      stage: 'river',
      gameVariant: params.variant,
      bettingStructure: params.variant === 'nlh' ? 'no_limit' : 'pot_limit',
      bigBlind: 2,
      smallBlind: 1,
      dealerSeat: 4,
      actionHistory: history,
      gameMode: 'cash',
      format: 'cash',
      rakeConfig: { percent: 5, cap: 5 },
    } as unknown as HorseGameStateV2;
    return { hero, gs };
  }

  it('PLO5 second-nut full house (boatsAbove === 1 with board-rank blocker) value-raises a 25% pot river probe to 65%-80% pot, withholds vs super-folder, and never raises > 33% pot bets', () => {
    // Board: Qd 7c 7s 3d 2h. Top boat is QQ (`Q-Q-Q-7-7`, boatsAbove === 0).
    // Hero with Qs 7h Ac 6c 5h holds `7-7-7-Q-Q` (second-nut full house, `boatsAbove === 1`, quads === 0, holding Qs blocking QQ)!
    const smallProbe = buildRiverProbeSpot({
      variant: 'plo5',
      heroCards: 'Qs 7h Ac 6c 5h',
      boardCards: 'Qd 7c 7s 3d 2h',
      potBeforeBet: 100,
      probeBet: 25, // 25% pot probe (<= 33% pot)
    });
    expect(omahaSmallProbeRaiseLicensed(smallProbe.hero, smallProbe.gs, true)).toBe(true);
    // With omahaOpponentLifetimeHud off (opts = {}), license is inactive for benchmark replay parity:
    expect(omahaSmallProbeRaiseLicensed(smallProbe.hero, smallProbe.gs, false)).toBe(false);

    const raised = decideLive(smallProbe.hero, smallProbe.gs);
    expect(raised.action).toBe('raise');
    // Pot after call = 125 + 25 = 150; 65%-80% of 150 is 97.5..120 added to currentBet 25 -> 122.5..145
    const potAfterCall = smallProbe.gs.pot + (smallProbe.gs.toCall as number);
    const raiseFrac = ((raised.amount as number) - smallProbe.gs.currentBet) / potAfterCall;
    expect(raiseFrac).toBeGreaterThanOrEqual(0.64);
    expect(raiseFrac).toBeLessThanOrEqual(0.81);
    expect(
      horseDecisionReceiptRefusal(raised, 'plo5', {
        player: smallProbe.hero,
        gameState: smallProbe.gs,
      })
    ).toBeNull();

    // Super-folder in shared memory (`foldToBet >= 0.68`, e.g. 82% fold rate): withholds value raise and flat-calls!
    installPostflopHud('plo5', OPP_A_ID, {
      'r.fb.bg.hu': [120, 100],
      't.fb.bg.hu': [80, 66],
    });
    const vsSuperFolder = decideLive(smallProbe.hero, smallProbe.gs);
    expect(vsSuperFolder.action).toBe('call');
    expect(vsSuperFolder.amount).toBe(25);
    clearDecisionHud();

    // Large 75% pot bet (`betToPot = 0.75 > 0.33`): omahaRiverNutRaiseOnly / omahaTurnRiverRaiseNeedsNuts strictly forbid raising!
    const bigBet = buildRiverProbeSpot({
      variant: 'plo5',
      heroCards: 'Qs 7h Ac 6c 5h',
      boardCards: 'Qd 7c 7s 3d 2h',
      potBeforeBet: 100,
      probeBet: 75,
    });
    expect(omahaSmallProbeRaiseLicensed(bigBet.hero, bigBet.gs, true)).toBe(false);
    const vsBigBet = decideLive(bigBet.hero, bigBet.gs);
    expect(vsBigBet.action).not.toBe('raise');
    expect(vsBigBet.action).not.toBe('all_in');
  });

  it('2-card NLH second-nut flush & set upgrade passive flat-calls against a 25% pot probe to 65%-80% pot, while 4-flush / 4-straight boards never raise without the nuts', () => {
    // Unpaired 3-heart river where 2-card NLH second-nut flush (`Kh Qh` on `Ts 7h 4h 2c 9h`) passively flat-calls (`f.value_non_nut_call`) without the small-probe upgrade:
    const nlhFlush = buildRiverProbeSpot({
      variant: 'nlh',
      heroCards: 'Kh Qh',
      boardCards: 'Ts 7h 4h 2c 9h',
      potBeforeBet: 80,
      probeBet: 20, // 25% pot
    });
    expect(decideLive(nlhFlush.hero, nlhFlush.gs, { v87DeepDiveDiscipline: false }).action).toBe(
      'call'
    );
    const dFlush = decideLive(nlhFlush.hero, nlhFlush.gs);
    expect(dFlush.action).toBe('raise');
    const potAfterCall = nlhFlush.gs.pot + (nlhFlush.gs.toCall as number); // 120
    const frac = ((dFlush.amount as number) - nlhFlush.gs.currentBet) / potAfterCall;
    expect(frac).toBeGreaterThanOrEqual(0.64);
    expect(frac).toBeLessThanOrEqual(0.81);

    // Direct check on NLH pocket-pair set upgrading a flat-call into 65%-80% pot:
    const nlhSet = buildRiverProbeSpot({
      variant: 'nlh',
      heroCards: '7h 7c',
      boardCards: 'Ks Td 7s 3c 2h',
      potBeforeBet: 80,
      probeBet: 20,
    });
    const upgradedSet = applySmallProbeValueRaise(
      { action: 'call', amount: 20, thinkTime: 0 },
      nlhSet.hero,
      nlhSet.gs,
      variantInfo('nlh'),
      PROD_OPTS as HorseDecideOpts,
      (d) => d
    );
    expect(upgradedSet.action).toBe('raise');
    const setFrac = ((upgradedSet.amount as number) - nlhSet.gs.currentBet) / potAfterCall;
    expect(setFrac).toBeGreaterThanOrEqual(0.64);
    expect(setFrac).toBeLessThanOrEqual(0.81);

    // 4-flush river board with non-nut set or second-nut flush: never value-raises!
    const fourFlush = buildRiverProbeSpot({
      variant: 'nlh',
      heroCards: '7d 7c',
      boardCards: 'Ks Ts 7s 3s 2h',
      potBeforeBet: 80,
      probeBet: 20,
    });
    expect(isFourFlushOrFourStraightBoard(fourFlush.gs.communityCards, false).fourFlush).toBe(true);
    const afterFourFlush = applySmallProbeValueRaise(
      { action: 'call', amount: 20, thinkTime: 0 },
      fourFlush.hero,
      fourFlush.gs,
      variantInfo('nlh'),
      PROD_OPTS as HorseDecideOpts,
      (d) => d
    );
    expect(afterFourFlush.action).toBe('call');

    // 4-straight board without nut straight: never value-raises!
    const fourStraight = buildRiverProbeSpot({
      variant: 'nlh',
      heroCards: '9c 9d',
      boardCards: '9s 8d 7c 6h 2s',
      potBeforeBet: 80,
      probeBet: 20,
    });
    expect(isFourFlushOrFourStraightBoard(fourStraight.gs.communityCards, false).fourStraight).toBe(
      true
    );
    const afterFourStraight = applySmallProbeValueRaise(
      { action: 'call', amount: 20, thinkTime: 0 },
      fourStraight.hero,
      fourStraight.gs,
      variantInfo('nlh'),
      PROD_OPTS as HorseDecideOpts,
      (d) => d
    );
    expect(afterFourStraight.action).toBe('call');
  });
});

describe('LAW 2: Item 18 phantom draw-odds fix, OOP turn barrel-pressure reserve, and geometric turn nut-value sizing', () => {
  it('Item 18: outs === 0 (bare pair, dead turn cards, or river) always receives 0 draw-odds bonus while live draws retain credit', () => {
    const nlhVi = variantInfo('nlh');
    const plo4Vi = variantInfo('plo4');

    // 1. 2-card NLH bare one-pair on rainbow disconnected turn (`outs === 0` straight/flush outs): 0 bonus!
    const barePair = computePostflopImpliedDrawBonus({
      street: 'turn',
      hole: cards('Ah Kc'),
      board: cards('Kd 8s 3h 2c'),
      deadCards: [],
      vi: nlhVi,
      omahaDraw: null,
      equity: 0.48,
      dominationPenalty: 0,
      loOnly: false,
      shortDeckExtraEnabled: false,
    });
    expect(barePair.outs).toBe(0);
    expect(barePair.hasImpliedDraw).toBe(false);
    expect(barePair.bonus).toBe(0);

    // 2. Dead turn cards killing all 4 gutshot outs (`5s 5d 5h 5c` all dead for `7h 6c` on `Ks 8d 4c 2h`): 0 outs -> 0 bonus!
    const deadGutshot = computePostflopImpliedDrawBonus({
      street: 'turn',
      hole: cards('7h 6c'),
      board: cards('Ks 8d 4c 2h'),
      deadCards: cards('5s 5d 5h 5c'),
      vi: nlhVi,
      omahaDraw: null,
      equity: 0.3,
      dominationPenalty: 0,
      loOnly: false,
      shortDeckExtraEnabled: false,
    });
    expect(deadGutshot.outs).toBe(0);
    expect(deadGutshot.bonus).toBe(0);

    // 3. River (`street === 'river'` / 5 board cards) ALWAYS receives 0 outs and 0 bonus:
    const onRiver = computePostflopImpliedDrawBonus({
      street: 'river',
      hole: cards('Ah Kh'),
      board: cards('Qh Jh 4c 3d 2s'),
      deadCards: [],
      vi: nlhVi,
      omahaDraw: null,
      equity: 0.45,
      dominationPenalty: 0,
      loOnly: false,
      shortDeckExtraEnabled: false,
    });
    expect(onRiver.outs).toBe(0);
    expect(onRiver.bonus).toBe(0);

    // 4. Genuine live NLH flush draw (`9` unseen heart outs on turn): receives full `0.04` bonus!
    const liveFlushDraw = computePostflopImpliedDrawBonus({
      street: 'turn',
      hole: cards('Ah Kh'),
      board: cards('Qh 8h 4c 2d'),
      deadCards: [],
      vi: nlhVi,
      omahaDraw: null,
      equity: 0.35,
      dominationPenalty: 0,
      loOnly: false,
      shortDeckExtraEnabled: false,
    });
    expect(liveFlushDraw.outs).toBe(9);
    expect(liveFlushDraw.hasImpliedDraw).toBe(true);
    expect(liveFlushDraw.bonus).toBe(0.04);

    // 5. PLO4 dead flush-draw outs (`9` remaining hearts all dead): 0 unseen outs -> 0 bonus!
    const deadHearts = cards('2h 3h 4h 5h 6h 7h 9h Th Jh');
    expect(
      countPhysicalPostflopDrawOuts(cards('Ah Kh Qc Jd'), cards('Qh 8h 4c 2d'), deadHearts, plo4Vi)
    ).toBe(0);
  });

  it('2a: OOP turn bare bluff-catcher (outs <= 2, margin < 0.04, sprAfterCall >= 1.1) deducts 0.03-0.05 reserve vs shared high-barrel opponent and 0 at prior', () => {
    const hero = seat({
      seat: 1,
      userId: HERO_ID,
      stack: 300,
      bet: 0,
      cards: cards('9h 9c'), // pocket 9s on Ks Qd 4c 2h: 2 set outs, 0 flush/straight outs
    });
    const barrelVillain = seat({
      seat: 4,
      userId: OPP_A_ID,
      stack: 260,
      bet: 40,
    });
    const gs = {
      stateSchemaVersion: 1,
      players: [hero, barrelVillain],
      communityCards: cards('Ks Qd 4c 2h'),
      pot: 100, // 60 potBefore + 40 bet -> potAfterCall = 140, effBehind = 260 -> sprAfterCall = 1.857 >= 1.1
      currentBet: 40,
      toCall: 40,
      minRaise: 40,
      minRaiseTo: 80,
      maxRaiseTo: 300,
      legalActions: ['fold', 'call', 'raise', 'all_in'],
      stage: 'turn',
      gameVariant: 'nlh',
      bigBlind: 2,
      smallBlind: 1,
      dealerSeat: 4, // seat 1 is OOP vs seat 4
      actionHistory: [
        {
          seat: 1,
          userId: HERO_ID,
          stage: 'turn',
          action: 'check',
          amount: 0,
          timestamp: AT_MS - 2000,
        },
        {
          seat: 4,
          userId: OPP_A_ID,
          stage: 'turn',
          action: 'bet',
          amount: 40,
          isFullRaise: true,
          timestamp: AT_MS - 1000,
        },
      ],
      gameMode: 'cash',
      format: 'cash',
    } as unknown as HorseGameStateV2;

    // At 'prior' tier (no HUD packet): 0 reserve!
    clearDecisionHud();
    const priorReserve = computeOopTurnBarrelPressureReserve({
      player: hero,
      gs,
      vi: variantInfo('nlh'),
      inPosition: false,
      toCall: 40,
      pot: 100,
      stack: 300,
      category: 2,
      pairedBoard: false,
      nutClass: false,
      singleStreetMargin: 0.025,
      mindEnabled: true,
      decisionTimeMs: AT_MS,
    });
    expect(priorReserve).toBe(0);

    // Install verified high-barrel shared HUD (`betWhenCheckedTo` ~68% vs ~36% prior)
    installPostflopHud(
      'nlh',
      OPP_A_ID,
      {
        'f.stab.hu': [100, 70],
        't.stab.hu': [80, 56],
        'r.stab.hu': [60, 42],
      },
      'turn'
    );
    const activeReserve = computeOopTurnBarrelPressureReserve({
      player: hero,
      gs,
      vi: variantInfo('nlh'),
      inPosition: false,
      toCall: 40,
      pot: 100,
      stack: 300,
      category: 2,
      pairedBoard: false,
      nutClass: false,
      singleStreetMargin: 0.025,
      mindEnabled: true,
      decisionTimeMs: AT_MS,
    });
    expect(activeReserve).toBeGreaterThanOrEqual(0.03);
    expect(activeReserve).toBeLessThanOrEqual(0.05);
  });

  it('2b: Turn nut-value opening bets geometrically avoid awkward 0.12 <= nextStreetSpr < 0.35 river stubs', () => {
    // PLO5 cash turn: pot = 100, hero & villain stacks = 155 (`spr = 1.55`).
    // Both 75% pot (`(155 - 75) / 250 = 0.32`) and 100% pot (`(155 - 100) / 300 = 0.183`) leave awkward [0.12, 0.35) river stubs!
    const hero = seat({
      seat: 4,
      userId: HERO_ID,
      stack: 155,
      bet: 0,
      cards: cards('9h 7h Kd Ks 2s'), // nut straight T-9-8-7-6 on Td 8c 6s 2d (no flush possible)
    });
    const villain = seat({
      seat: 1,
      userId: OPP_A_ID,
      stack: 155,
      bet: 0,
    });
    const gs = {
      stateSchemaVersion: 1,
      players: [villain, hero],
      communityCards: cards('Td 8c 6s 2d'),
      pot: 100,
      currentBet: 0,
      toCall: 0,
      minRaise: 2,
      minRaiseTo: 2,
      maxRaiseTo: 100,
      legalActions: ['check', 'bet'],
      stage: 'turn',
      gameVariant: 'plo5',
      bettingStructure: 'pot_limit',
      bigBlind: 2,
      smallBlind: 1,
      dealerSeat: 4,
      actionHistory: [
        {
          seat: 1,
          userId: OPP_A_ID,
          stage: 'turn',
          action: 'check',
          amount: 0,
          timestamp: AT_MS - 1000,
        },
      ],
      gameMode: 'cash',
      format: 'cash',
    } as unknown as HorseGameStateV2;

    expect(isAwkwardTurnRiverStubSpr(turnNextStreetSprOf(100, 155, 75))).toBe(true); // 0.32 stub!
    expect(isAwkwardTurnRiverStubSpr(turnNextStreetSprOf(100, 155, 100))).toBe(true); // 0.183 stub!

    const decided = decideLive(hero, gs);
    expect(decided.action).toBe('bet');
    const nextSpr = turnNextStreetSprOf(100, 155, decided.amount as number);
    expect(isAwkwardTurnRiverStubSpr(nextSpr)).toBe(false);
    // Smooth 2-street geometric split at spr = 1.55: g = (sqrt(4.1) - 1) / 2 ~= 0.5124 ($51 after $1 chip-step snap)
    expect(decided.amount).toBeCloseTo(51, 0);
    expect(nextSpr).toBeGreaterThanOrEqual(0.35);
    expect(
      horseDecisionReceiptRefusal(decided, 'plo5', {
        player: hero,
        gameState: gs,
      })
    ).toBeNull();

    // Also test clean turn commitment when spr < 0.945 in NLH (pot = 100, effStack = 75, raw 40 bet -> 0.194 stub -> commits 75, nextSpr = 0):
    const nlhHero = seat({
      seat: 4,
      userId: HERO_ID,
      stack: 75,
      bet: 0,
      cards: cards('Ah Qh'),
    });
    const nlhVillain = seat({ seat: 1, userId: OPP_A_ID, stack: 75, bet: 0 });
    const nlhGs = {
      ...gs,
      players: [nlhVillain, nlhHero],
      communityCards: cards('Kh 9h 4h 2c'),
      gameVariant: 'nlh',
      bettingStructure: 'no_limit',
      maxRaiseTo: 75,
      legalActions: ['check', 'bet', 'all_in'],
    } as unknown as HorseGameStateV2;
    const committed = applyTurnGeometricNutValueSizing(
      { action: 'bet', amount: 40, thinkTime: 0 },
      nlhHero,
      nlhGs,
      variantInfo('nlh'),
      false,
      (d) => d
    );
    expect(['all_in', 'bet']).toContain(committed.action);
    const commAmt = committed.action === 'all_in' ? 75 : (committed.amount as number);
    expect(turnNextStreetSprOf(100, 75, commAmt)).toBe(0);
  });
});

describe('LAW 3: PLO4/PLO5 deep-stack (200-800 bb) OOP 3-bet defense measured-maniac relief', () => {
  function buildDeepOopThreeBetSpot(
    variant: 'plo4' | 'plo5',
    holeCards: string,
    depthBb: number
  ): { hero: SeatPlayer; gs: HorseGameStateV2 } {
    const bb = 2;
    const openTo = 7;
    const threeBetTo = 24; // pot = 1 + 2 + 7 + 24 - 1 (SB) = 33; toCall = 17 (~34% pot odds)
    const startStack = depthBb * bb;
    const hero = seat({
      seat: 1,
      userId: HERO_ID,
      stack: startStack - openTo,
      bet: openTo,
      cards: cards(holeCards),
    });
    const raiser = seat({
      seat: 4,
      userId: OPP_A_ID,
      stack: startStack - threeBetTo,
      bet: threeBetTo,
    });
    const gs = {
      stateSchemaVersion: 1,
      players: [hero, raiser],
      communityCards: [],
      pot: openTo + threeBetTo + 2, // 33
      currentBet: threeBetTo,
      toCall: threeBetTo - openTo, // 17
      minRaise: 17,
      minRaiseTo: 41,
      maxRaiseTo: 90,
      legalActions: ['fold', 'call', 'raise'],
      stage: 'preflop',
      gameVariant: variant,
      bettingStructure: 'pot_limit',
      bigBlind: bb,
      smallBlind: 1,
      dealerSeat: 4, // seat 1 OOP vs seat 4 BTN
      actionHistory: [
        {
          seat: 1,
          userId: HERO_ID,
          stage: 'preflop',
          action: 'raise',
          amount: openTo,
          isFullRaise: true,
          timestamp: AT_MS - 3000,
        },
        {
          seat: 4,
          userId: OPP_A_ID,
          stage: 'preflop',
          action: 'raise',
          amount: threeBetTo,
          isFullRaise: true,
          timestamp: AT_MS - 1000,
        },
      ],
      gameMode: 'cash',
      format: 'cash',
      rakeConfig: { percent: 5, cap: 5 },
    } as unknown as HorseGameStateV2;
    return { hero, gs };
  }

  it('discounts OOP depth-cost surcharge down to 45% for >= 1.6x prior PLO4/5 3-bettors so 300bb OOP KKds defends while nits and prior keep 100% protection', () => {
    // 1. Unknown ('prior'): scale === 1.0, active === false
    clearDecisionHud();
    expect(computeOmahaOopThreeBetDepthRelief(OPP_A_ID, 'plo5', AT_MS)).toEqual({
      oopDepthCostScale: 1,
      sharedThreeBetRate: null,
      sharedOpportunities: 0,
      active: false,
    });

    // 2. Nit 4% 3-bettor (< 1.6x prior): scale === 1.0, active === false
    installPreflopHud('plo5', OPP_A_ID, {
      'pf.3bet': [200, 8],
      'pf.pfr': [400, 60],
      'pf.vpip': [400, 110],
    });
    expect(computeOmahaOopThreeBetDepthRelief(OPP_A_ID, 'plo5', AT_MS).oopDepthCostScale).toBe(1);

    // At 350 bb OOP with double-suited KK88 (`8c Ks 8d Kd 2c`, Hand #63740547), Hero folds against the 4% nit 3-bettor:
    const spot350 = buildDeepOopThreeBetSpot('plo5', '8c Ks 8d Kd 2c', 350);
    const vsNit = decideLive(spot350.hero, spot350.gs, {
      omahaOopReraisedPotStrongRange: true,
      omahaReraiseRangeOutOfPosition: true,
    });
    expect(vsNit.action).toBe('fold');

    // 3. Moderate-wide 15.0% 3-bettor (~2.14x prior, below the old 16% cliff!): proportional relief activates and defends KKds!
    clearDecisionHud();
    installPreflopHud('plo5', OPP_A_ID, {
      'pf.3bet': [200, 30], // 15.0% (>= 1.6x prior, < 0.16 old cliff!)
      'pf.pfr': [400, 160],
      'pf.vpip': [400, 240],
    });
    const modRelief = computeOmahaOopThreeBetDepthRelief(OPP_A_ID, 'plo5', AT_MS);
    expect(modRelief.active).toBe(true);
    expect(modRelief.oopDepthCostScale).toBeLessThan(0.7);
    expect(modRelief.oopDepthCostScale).toBeGreaterThanOrEqual(0.45);

    const vsWide145 = decideLive(spot350.hero, spot350.gs, {
      omahaOopReraisedPotStrongRange: true,
      omahaReraiseRangeOutOfPosition: true,
    });
    expect(['call', 'raise']).toContain(vsWide145.action);

    // 4. Maniac >= 3.2x prior (~25% 3-bettor) in PLO4 hits the 0.45 floor and defends PLO4 KKds (`Ks Kh Qd Jd`) at 400 bb OOP:
    clearDecisionHud();
    installPreflopHud('plo4', OPP_A_ID, {
      'pf.3bet': [160, 42],
      'pf.pfr': [320, 140],
      'pf.vpip': [320, 210],
    });
    const fullRelief = computeOmahaOopThreeBetDepthRelief(OPP_A_ID, 'plo4', AT_MS);
    expect(fullRelief.active).toBe(true);
    expect(fullRelief.oopDepthCostScale).toBeCloseTo(0.45, 5);

    const plo4Spot400 = buildDeepOopThreeBetSpot('plo4', 'Ks Kh Qd Jd', 400);
    const plo4Defend = decideLive(plo4Spot400.hero, plo4Spot400.gs, {
      omahaOopReraisedPotStrongRange: true,
      omahaReraiseRangeOutOfPosition: true,
    });
    expect(['call', 'raise']).toContain(plo4Defend.action);

    // PLO6 and NLH return inactive (cross-game isolation)
    expect(computeOmahaOopThreeBetDepthRelief(OPP_A_ID, 'plo6', AT_MS).active).toBe(false);
    expect(computeOmahaOopThreeBetDepthRelief(OPP_A_ID, 'nlh', AT_MS).active).toBe(false);
  });
});

describe('LAW 4: Multiway (3+ way) OOP flop c-bet discipline & strict Hi-Lo anti-quartering counterfeit guard', () => {
  it('4a: Multiway 3+ way OOP flop with 2+ uncapped opponents behind checks thin single-pair / air c-bets while allowing sets and nut draws', () => {
    const buildMultiwayFlop = (
      variant: 'nlh' | 'plo4' | 'plo5' | 'plo6',
      heroCards: string,
      boardCards: string
    ): { hero: SeatPlayer; gs: HorseGameStateV2 } => {
      // Dealer = seat 6; postflop order: seat 1 (Hero, first to act OOP), seat 3 (uncapped behind #1), seat 6 (uncapped behind #2)
      const hero = seat({
        seat: 1,
        userId: HERO_ID,
        stack: 200,
        bet: 0,
        cards: cards(heroCards),
      });
      const opp1 = seat({ seat: 3, userId: OPP_A_ID, stack: 200, bet: 0 });
      const opp2 = seat({ seat: 6, userId: OPP_B_ID, stack: 200, bet: 0 });
      const gs = {
        stateSchemaVersion: 1,
        players: [hero, opp1, opp2],
        communityCards: cards(boardCards),
        pot: 21,
        currentBet: 0,
        toCall: 0,
        minRaise: 2,
        minRaiseTo: 2,
        maxRaiseTo: variant === 'nlh' ? 200 : 21,
        legalActions: ['check', 'bet'],
        stage: 'flop',
        gameVariant: variant,
        bettingStructure: variant === 'nlh' ? 'no_limit' : 'pot_limit',
        bigBlind: 2,
        smallBlind: 1,
        dealerSeat: 6,
        actionHistory: [
          {
            seat: 1,
            userId: HERO_ID,
            stage: 'preflop',
            action: 'raise',
            amount: 7,
            isFullRaise: true,
            timestamp: AT_MS - 4000,
          },
          {
            seat: 3,
            userId: OPP_A_ID,
            stage: 'preflop',
            action: 'call',
            amount: 7,
            timestamp: AT_MS - 3000,
          },
          {
            seat: 6,
            userId: OPP_B_ID,
            stage: 'preflop',
            action: 'call',
            amount: 7,
            timestamp: AT_MS - 2000,
          },
        ],
        gameMode: 'cash',
        format: 'cash',
      } as unknown as HorseGameStateV2;
      return { hero, gs };
    };

    // 1. NLH thin single pair (`Ah Td` on `Ts 8c 3h`, no nut draw) -> checked OOP into 2 uncapped callers behind!
    const nlhThin = buildMultiwayFlop('nlh', 'Ah Td', 'Ts 8c 3h');
    expect(
      applyMultiwayOopFlopCbetDiscipline(
        { action: 'bet', amount: 10, thinkTime: 0 },
        nlhThin.hero,
        nlhThin.gs,
        variantInfo('nlh')
      ).action
    ).toBe('check');
    expect(decideLive(nlhThin.hero, nlhThin.gs).action).toBe('check');

    // 2. PLO5 bare single pair (`As Ah 9c 4d 2s` on `Ks Jd 7c`, no nut draw) -> checked OOP into 2 uncapped callers behind!
    const plo5Thin = buildMultiwayFlop('plo5', 'As Ah 9c 4d 2s', 'Ks Jd 7c');
    expect(decideLive(plo5Thin.hero, plo5Thin.gs).action).toBe('check');

    // 3. PLO6 bare single pair (`As Ah 9c 4d 2s 3h` on `Ks Jd 7c`) -> checked OOP into 2 uncapped callers behind!
    const plo6Thin = buildMultiwayFlop('plo6', 'As Ah 9c 4d 2s 3h', 'Ks Jd 7c');
    expect(
      applyMultiwayOopFlopCbetDiscipline(
        { action: 'bet', amount: 12, thinkTime: 0 },
        plo6Thin.hero,
        plo6Thin.gs,
        variantInfo('plo6')
      ).action
    ).toBe('check');

    // 4. Top set (`Ks Kh` in NLH on `Kd 8c 3h`) & Nut flush draw (`Ah Kh` on `Qh 8h 3c`) KEEP their c-bet license!
    const nlhSet = buildMultiwayFlop('nlh', 'Ks Kh', 'Kd 8c 3h');
    expect(
      applyMultiwayOopFlopCbetDiscipline(
        { action: 'bet', amount: 12, thinkTime: 0 },
        nlhSet.hero,
        nlhSet.gs,
        variantInfo('nlh')
      ).action
    ).toBe('bet');
    const nlhNfd = buildMultiwayFlop('nlh', 'Ah Kh', 'Qh 8h 3c');
    expect(
      applyMultiwayOopFlopCbetDiscipline(
        { action: 'bet', amount: 12, thinkTime: 0 },
        nlhNfd.hero,
        nlhNfd.gs,
        variantInfo('nlh')
      ).action
    ).toBe('bet');
  });

  it('4b: Hi-Lo (plo8/flo8 ONLY) folds counterfeit-vulnerable bare A-2 facing potOdds > 0.25, keeps A-2-3 backup / two-way hands, and has 0 effect on high-only PLO4/5/6 & NLH', () => {
    const buildTurnFacingBigBet = (
      variant: GameVariant,
      heroCards: string,
      boardCards: string,
      betAmount = 80,
      potBefore = 100
    ): { hero: SeatPlayer; gs: HorseGameStateV2 } => {
      const hero = seat({
        seat: 1,
        userId: HERO_ID,
        stack: 300,
        bet: 0,
        cards: cards(heroCards),
      });
      const villain = seat({
        seat: 4,
        userId: OPP_A_ID,
        stack: 300 - betAmount,
        bet: betAmount,
      });
      const gs = {
        stateSchemaVersion: 1,
        players: [hero, villain],
        communityCards: cards(boardCards),
        pot: potBefore + betAmount, // 180 -> potOdds = 80 / 260 = 0.3077 > 0.25
        currentBet: betAmount,
        toCall: betAmount,
        minRaise: betAmount,
        minRaiseTo: betAmount * 2,
        maxRaiseTo: 300,
        legalActions: ['fold', 'call', 'raise', 'all_in'],
        stage: 'turn',
        gameVariant: variant,
        bettingStructure: variant === 'flo8' ? 'fixed_limit' : 'pot_limit',
        variantRules: {
          splitLow8OrBetter: variant === 'plo8' || variant === 'flo8',
        },
        bigBlind: 2,
        smallBlind: 1,
        dealerSeat: 4,
        actionHistory: [
          {
            seat: 1,
            userId: HERO_ID,
            stage: 'turn',
            action: 'check',
            amount: 0,
            timestamp: AT_MS - 2000,
          },
          {
            seat: 4,
            userId: OPP_A_ID,
            stage: 'turn',
            action: 'bet',
            amount: betAmount,
            isFullRaise: true,
            timestamp: AT_MS - 1000,
          },
        ],
        gameMode: 'cash',
        format: 'cash',
      } as unknown as HorseGameStateV2;
      return { hero, gs };
    };

    // 1. PLO8 bare A-2 without A-3 backup and zero high equity/draw (`Ac 2d Jh 9s` on `Ks 7d 5c 4h`):
    //    counterfeit-vulnerable on any A or 2 river card and faces potOdds = 0.308 > 0.25 -> FOLDS!
    const bareA2 = buildTurnFacingBigBet('plo8', 'Ac 2d Jh 9s', 'Ks 7d 5c 4h');
    expect(isCounterfeitVulnerableBareNutLow(bareA2.hero.cards, bareA2.gs.communityCards)).toEqual({
      bareOneWayNutLow: true,
      counterfeitVulnerable: true,
    });
    const rngBefore = saveFastRandom();
    const guardedBare = applyHiLoCounterfeitQuarterGuard(
      { action: 'call', amount: 80, thinkTime: 0 },
      bareA2.hero,
      bareA2.gs,
      variantInfo('plo8')
    );
    expect(saveFastRandom()).toBe(rngBefore); // zero fastRandom() draws!
    expect(guardedBare.action).toBe('fold');
    expect(decideLive(bareA2.hero, bareA2.gs).action).toBe('fold');

    // 2. FLO8 bare A-2 facing potOdds > 0.25 also folds!
    const flo8Bare = buildTurnFacingBigBet('flo8', 'Ac 2d Jh 9s', 'Ks 7d 5c 4h', 40, 60); // 40 / 140 = 0.2857 > 0.25
    expect(
      applyHiLoCounterfeitQuarterGuard(
        { action: 'call', amount: 40, thinkTime: 0 },
        flo8Bare.hero,
        flo8Bare.gs,
        variantInfo('flo8')
      ).action
    ).toBe('fold');

    // 3. Protected `A-2-3` (`Ac 2d 3h 9s` on `Ks 7d 5c 4h`) has counterfeit backup protection -> NOT folded by guard!
    const protectedA23 = buildTurnFacingBigBet('plo8', 'Ac 2d 3h 9s', 'Ks 7d 5c 4h');
    expect(
      isCounterfeitVulnerableBareNutLow(protectedA23.hero.cards, protectedA23.gs.communityCards)
        .counterfeitVulnerable
    ).toBe(false);
    expect(
      applyHiLoCounterfeitQuarterGuard(
        { action: 'call', amount: 80, thinkTime: 0 },
        protectedA23.hero,
        protectedA23.gs,
        variantInfo('plo8')
      ).action
    ).toBe('call');

    // 4. Two-way `A-2` + nut diamond flush draw (`Ad 2c Kd 9s` on `Ks 7d 5d 4h`) has legitimate high equity/draw -> NOT folded!
    const twoWayA2 = buildTurnFacingBigBet('plo8', 'Ad 2c Kd 9s', 'Ks 7d 5d 4h');
    expect(
      isCounterfeitVulnerableBareNutLow(twoWayA2.hero.cards, twoWayA2.gs.communityCards)
        .bareOneWayNutLow
    ).toBe(false);
    expect(
      applyHiLoCounterfeitQuarterGuard(
        { action: 'call', amount: 80, thinkTime: 0 },
        twoWayA2.hero,
        twoWayA2.gs,
        variantInfo('plo8')
      ).action
    ).toBe('call');

    // 5. Small bet (`potOdds <= 0.25`, e.g., 25 into 100 -> 25 / 150 = 0.167) -> NOT folded by guard!
    const smallBetPlo8 = buildTurnFacingBigBet('plo8', 'Ac 2d Jh 9s', 'Ks 7d 5c 4h', 25, 100);
    expect(
      applyHiLoCounterfeitQuarterGuard(
        { action: 'call', amount: 25, thinkTime: 0 },
        smallBetPlo8.hero,
        smallBetPlo8.gs,
        variantInfo('plo8')
      ).action
    ).toBe('call');

    // 6. STRICT CROSS-GAME ISOLATION: High-only PLO4, PLO5, PLO6, and NLH have 0 bytes changed by Hi-Lo guard!
    for (const hiOnlyVariant of ['plo4', 'plo5', 'plo6', 'nlh'] as const) {
      const sampleCards =
        hiOnlyVariant === 'nlh'
          ? 'Ac 2d'
          : hiOnlyVariant === 'plo4'
            ? 'Ac 2d Jh 9s'
            : hiOnlyVariant === 'plo5'
              ? 'Ac 2d Jh 9s 8c'
              : 'Ac 2d Jh 9s 8c 6h';
      const hiOnlySpot = buildTurnFacingBigBet(hiOnlyVariant, sampleCards, 'Ks 7d 5c 4h');
      const standingCall = { action: 'call' as const, amount: 80, thinkTime: 0 };
      expect(
        applyHiLoCounterfeitQuarterGuard(
          standingCall,
          hiOnlySpot.hero,
          hiOnlySpot.gs,
          variantInfo(hiOnlyVariant)
        )
      ).toBe(standingCall);
    }
  });
});
