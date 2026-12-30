/**
 * LAW: PLO5 decisions adapt bidirectionally to each opponent's shared-memory and live playing style
 * (selective low-aggression callers vs baseline vs wide aggressors), restrain river self-isolation
 * and blockerless scare-board bluffs, withhold self-blocked or deep non-double-suited PLO5 Aces 5-bets
 * on both committed twins, block ragged PLO5 v53_pressure_four_bet escalations, and honor
 * pairedBoardRiverCheck over omahaCardImpactRule.
 *
 * Synthetic reconstructions of audited PLO5 cash spots (zero real user_ids, zero handles, zero unshown hole cards).
 */
import { afterEach, describe, expect, it } from 'vitest';
import type { Card, CardRank, CardSuit, HorseDecision, SeatPlayer } from '../types.js';
import { seedFastRandom } from './HorseEval.js';
import { replayProfiles } from './HorseComplaintReplay.js';
import { HorseLogic, type HorseDecideOpts, type HorseGameStateV2 } from './HorseLogic.js';
import { HorseMind } from './HorseMind.js';
import {
  omahaAcesCommittedReraiseRule,
  omahaAcesFoldCommittedReraiseRule,
} from './HorseOmahaAcesCommittedReraise.js';
import {
  OMAHA_EV_UNKNOWN_READ,
  omahaEvBluffShare,
  omahaFacingBetEvSpot,
  omahaFacingBetEvVerdict,
} from './HorseOmahaFacingBetEv.js';
import { omahaRiverOpeningBetRule } from './HorseOmahaRiverOpeningBet.js';
import {
  omahaSharedAggressorBluffMultiplier,
  omahaSharedAggressorExpansionOf,
  omahaSharedAggressorIsSelective,
} from './HorseOmahaSharedAggressorWidth.js';
import { decisionOpponentKnowledge } from './opponentKnowledge/decisionOpponentKnowledge.js';
import {
  clearDecisionHud,
  HUD_PACKET_VERSION,
  installDecisionHud,
} from './opponentHud/OpponentHud.js';
import { HUD_PROFILE_VERSION } from './opponentHud/OpponentHudProfile.js';

const SUIT: Record<string, CardSuit> = { c: 'clubs', d: 'diamonds', h: 'hearts', s: 'spades' };
const cards = (spec: string): Card[] =>
  (spec.match(/../g) ?? []).map((x) => ({ rank: x[0] as CardRank, suit: SUIT[x[1]] }));

const LIVE = replayProfiles('cash').find((p) => p.live)!;
const HERO_ID = '52000000-0000-4000-8000-000000000101';
const OPP_A_ID = '52000000-0000-4000-8000-000000000102';
const OPP_B_ID = '52000000-0000-4000-8000-000000000103';
const AT_MS = 1_800_100_000_000;

const LIVE_OPTS: HorseDecideOpts = {
  omahaFacingBetEv: true,
  omahaFacingBetPriorIsPeopleMeasured: true,
  omahaTurnFacingBetPriorIsLineSplit: true,
  omahaMultiwayRiverBetPriorIsPeopleMeasured: true,
  omahaPeoplePriorCountsHiddenBets: true,
  omahaRiverBetPriorIsPotTypeSplit: true,
  omahaRiverBetPriorReadsHisFrequency: true,
  omahaTurnRiverRaiseNeedsNuts: true,
  omahaTurnRiverRaiseIsPriced: true,
  omahaPricedRaiseNeverMakesNonNutRaise: true,
  omahaRiverCurrentNutsCallFloor: true,
  omahaRiverValueBetInPositionIsPriced: true,
  omahaRiverBluffIsPricedOnBlockers: true,
  omahaAcesReraiseWhenCommitted: true,
  omahaAcesFoldReraisesWhenCommitted: true,
  omahaOpponentLifetimeHud: true,
  omahaBigBetIsPotShare: true,
  omahaCardImpact: true,
  ploPairedBoardFold: true,
  ploPairedBoardRiverCheck: true,
  omahaPairedBoardFoldRespectsPrice: true,
  omahaRiverMediumBetStrongHandCalls: true,
  decisionTimeMs: AT_MS,
  observeMind: false,
  telemetry: false,
};

function makeSeat(
  seat: number,
  userId: string,
  stack: number,
  bet: number,
  holeCards: Card[] = [],
  opts?: { isHorse?: boolean; isAllIn?: boolean; isFolded?: boolean; totalInvested?: number }
): SeatPlayer {
  return {
    seat,
    user_id: userId,
    username: `seat-${seat}`,
    stack,
    bet,
    totalInvested: opts?.totalInvested ?? bet,
    cards: holeCards,
    is_folded: opts?.isFolded ?? false,
    is_all_in: opts?.isAllIn ?? false,
    is_sitting_out: false,
    is_horse: opts?.isHorse ?? true,
  } as unknown as SeatPlayer;
}

function installSelectiveCallerHud(opponentId = OPP_A_ID): void {
  installDecisionHud({
    v: HUD_PACKET_VERSION,
    pv: HUD_PROFILE_VERSION,
    family: 'plo5',
    pri: {},
    opp: {
      [opponentId]: {
        hands: 106,
        eff: {
          'pf.vpip': [106, 44],
          'pf.pfr': [106, 11],
          'pf.3bet': [45, 0],
          'f.stab.hu': [20, 5],
          't.stab.hu': [20, 4],
          'r.stab.hu': [19, 4],
          'f.fb.sm.hu': [10, 5],
          'f.fb.bg.hu': [10, 5],
          't.fb.sm.hu': [6, 3],
          'r.fb.sm.hu': [4, 2],
        },
        rc: {},
      },
    },
  });
}

function installWideManiacHud(opponentId = OPP_B_ID): void {
  installDecisionHud({
    v: HUD_PACKET_VERSION,
    pv: HUD_PROFILE_VERSION,
    family: 'plo5',
    pri: {},
    opp: {
      [opponentId]: {
        hands: 460,
        eff: {
          'pf.vpip': [460, 374],
          'pf.pfr': [460, 255],
          'pf.3bet': [184, 68],
          'f.stab.hu': [200, 70],
          't.stab.hu': [160, 54],
          'r.stab.hu': [168, 52],
        },
        rc: {},
      },
    },
  });
}

afterEach(() => {
  clearDecisionHud();
  HorseMind.setDecisionScope(null);
  HorseMind.reset();
});

describe('LAW: bidirectional shared-memory + live gear-shift opponent style read', () => {
  it('recovers the recent tier when recency-blended eff diverges from raw lifetime lc, while keeping stationary lc exact', () => {
    installDecisionHud({
      v: HUD_PACKET_VERSION,
      pv: HUD_PROFILE_VERSION,
      family: 'plo5',
      pri: {},
      opp: {
        [OPP_A_ID]: {
          hands: 600,
          // Lifetime was passive 15% stab (45/300), recent 7d shifted to 60% stab over 500 opps -> eff = 0.25*300 + 0.75*500 = 450 opps, 0.25*45 + 0.75*300 = 236.25 hits
          lc: { 'f.stab.hu': [300, 45] },
          eff: { 'f.stab.hu': [450, 236.25] },
          rc: {},
        },
        [OPP_B_ID]: {
          hands: 200,
          lc: { 'f.stab.hu': [200, 50] },
          eff: { 'f.stab.hu': [200, 50] },
          rc: {},
        },
      },
    });

    const shifted = decisionOpponentKnowledge(OPP_A_ID, 'omaha.cash.betWhenCheckedTo', {
      prior: 0.3,
      atMs: AT_MS,
    })!;
    expect(shifted.held.recent).toBeCloseTo(500, 3);
    expect(shifted.tier).toBe('recent');
    expect(shifted.p).toBeGreaterThan(0.4);

    const stationary = decisionOpponentKnowledge(OPP_B_ID, 'omaha.cash.betWhenCheckedTo', {
      prior: 0.3,
      atMs: AT_MS,
    })!;
    expect(stationary.held.recent).toBe(0);
    expect(stationary.held.lifetime).toBe(200);
    expect(stationary.tier).toBe('lifetime');
  });

  it('distinguishes a selective low-PFR/0%-3bet caller (< 1.0) from baseline (1.0) and a wide maniac (> 1.25)', () => {
    clearDecisionHud();
    expect(omahaSharedAggressorExpansionOf(OPP_A_ID, AT_MS)).toEqual({ expansion: 1, wide: false });

    installSelectiveCallerHud(OPP_A_ID);
    const selective = omahaSharedAggressorExpansionOf(OPP_A_ID, AT_MS);
    expect(selective.expansion).toBeLessThan(0.86);
    expect(selective.expansion).toBeGreaterThanOrEqual(0.62);
    expect(selective.wide).toBe(false);
    expect(omahaSharedAggressorIsSelective(selective)).toBe(true);
    expect(omahaSharedAggressorBluffMultiplier(selective.expansion)).toBeLessThan(0.85);

    installWideManiacHud(OPP_B_ID);
    const wide = omahaSharedAggressorExpansionOf(OPP_B_ID, AT_MS);
    expect(wide.expansion).toBeGreaterThan(1.8);
    expect(wide.wide).toBe(true);
    expect(omahaSharedAggressorIsSelective(wide)).toBe(false);
    expect(omahaSharedAggressorBluffMultiplier(wide.expansion)).toBeGreaterThan(1.4);

    // Contraction lowers facing-bet bluff share smoothly relative to baseline, while wide expansion raises it.
    const baseBluff = omahaEvBluffShare(
      0.22,
      { ...OMAHA_EV_UNKNOWN_READ, pricedShare: 0.22 },
      'turn'
    );
    const selBluff = omahaEvBluffShare(
      0.22,
      { ...OMAHA_EV_UNKNOWN_READ, pricedShare: 0.22, aggressorExpansion: selective.expansion },
      'turn'
    );
    const wideBluff = omahaEvBluffShare(
      0.22,
      { ...OMAHA_EV_UNKNOWN_READ, pricedShare: 0.22, aggressorExpansion: wide.expansion },
      'turn'
    );
    expect(selBluff).toBeLessThan(baseBluff);
    expect(wideBluff).toBeGreaterThan(baseBluff);
  });

  it('prices the same turn facing-bet spot differently against a selective bettor vs a wide aggressor, independent of is_horse or user_id', () => {
    const buildTurnSpot = (oppId: string, isHorse: boolean) => {
      const hero = makeSeat(5, HERO_ID, 200, 0, cards('Ad5cKsQcTc'));
      const opp = makeSeat(1, oppId, 200, 11, [], { isHorse });
      const third = makeSeat(3, '52000000-0000-4000-8000-000000000199', 200, 0, [], {
        isFolded: false,
      });
      const gs = {
        stateSchemaVersion: 1,
        gameVariant: 'plo5',
        gameMode: 'cash',
        format: 'cash',
        stage: 'turn',
        bigBlind: 2,
        smallBlind: 1,
        dealerSeat: 1,
        pot: 22,
        toCall: 11,
        currentBet: 11,
        minRaiseTo: 22,
        maxRaiseTo: 55,
        legalActions: ['fold', 'call', 'raise', 'all_in'],
        communityCards: cards('3sQh9c7c'),
        players: [opp, third, hero],
        actionHistory: [
          { seat: 3, stage: 'preflop', action: 'call', amount: 2, timestamp: AT_MS - 30000 },
          { seat: 5, stage: 'preflop', action: 'call', amount: 2, timestamp: AT_MS - 29000 },
          { seat: 1, stage: 'preflop', action: 'check', amount: 0, timestamp: AT_MS - 28000 },
          { seat: 3, stage: 'flop', action: 'check', amount: 0, timestamp: AT_MS - 20000 },
          { seat: 5, stage: 'flop', action: 'check', amount: 0, timestamp: AT_MS - 19000 },
          { seat: 1, stage: 'flop', action: 'check', amount: 0, timestamp: AT_MS - 18000 },
          { seat: 3, stage: 'turn', action: 'check', amount: 0, timestamp: AT_MS - 10000 },
          { seat: 5, stage: 'turn', action: 'check', amount: 0, timestamp: AT_MS - 9000 },
          { seat: 1, stage: 'turn', action: 'bet', amount: 11, timestamp: AT_MS - 5000 },
          { seat: 3, stage: 'turn', action: 'fold', amount: 0, timestamp: AT_MS - 4000 },
        ],
      } as unknown as HorseGameStateV2;
      return { hero, gs };
    };

    installSelectiveCallerHud(OPP_A_ID);
    HorseMind.reset();
    seedFastRandom(42);
    const vsSelectiveHuman = HorseLogic.decide(
      buildTurnSpot(OPP_A_ID, false).hero,
      buildTurnSpot(OPP_A_ID, false).gs,
      LIVE.style,
      LIVE.mods,
      LIVE_OPTS
    );
    HorseMind.reset();
    seedFastRandom(42);
    const vsSelectiveHorse = HorseLogic.decide(
      buildTurnSpot(OPP_A_ID, true).hero,
      buildTurnSpot(OPP_A_ID, true).gs,
      LIVE.style,
      LIVE.mods,
      LIVE_OPTS
    );
    expect(vsSelectiveHuman.action).toBe('fold');
    expect(vsSelectiveHorse.action).toBe(vsSelectiveHuman.action);

    installWideManiacHud(OPP_B_ID);
    HorseMind.reset();
    seedFastRandom(42);
    const vsWide = HorseLogic.decide(
      buildTurnSpot(OPP_B_ID, false).hero,
      buildTurnSpot(OPP_B_ID, false).gs,
      LIVE.style,
      LIVE.mods,
      LIVE_OPTS
    );
    expect(vsWide.action).toBe('call');
  });
});

describe('LAW: PLO5 river bluff restraint, Aces 5-bet purity, 4-bet structure, and paired-board precedence', () => {
  it('checks medium showdown-value two-pair on the river after two streets of calls and blocks zero-suit-blocker bluffs on four-flush PLO5 rivers', () => {
    installSelectiveCallerHud(OPP_A_ID);
    // Spot 1 (#63832139 shape): 6h 9s Qc Qh Tc on 4c 7s 3h 5h 5c after opponent called flop and turn
    const hero1 = makeSeat(4, HERO_ID, 300, 0, cards('6h9sQcQhTc'));
    const opp1 = makeSeat(1, OPP_A_ID, 300, 0, [], { isHorse: false });
    const gs1 = {
      stateSchemaVersion: 1,
      gameVariant: 'plo5',
      gameMode: 'cash',
      format: 'cash',
      stage: 'river',
      bigBlind: 2,
      smallBlind: 1,
      dealerSeat: 4,
      pot: 178,
      toCall: 0,
      currentBet: 0,
      minRaiseTo: 2,
      maxRaiseTo: 178,
      legalActions: ['check', 'bet', 'all_in'],
      communityCards: cards('4c7s3h5h5c'),
      players: [opp1, hero1],
      actionHistory: [
        {
          seat: 4,
          userId: HERO_ID,
          stage: 'preflop',
          action: 'raise',
          amount: 7,
          timestamp: AT_MS - 40000,
        },
        {
          seat: 1,
          userId: OPP_A_ID,
          stage: 'preflop',
          action: 'call',
          amount: 7,
          timestamp: AT_MS - 39000,
        },
        {
          seat: 1,
          userId: OPP_A_ID,
          stage: 'flop',
          action: 'check',
          amount: 0,
          timestamp: AT_MS - 30000,
        },
        {
          seat: 4,
          userId: HERO_ID,
          stage: 'flop',
          action: 'bet',
          amount: 14,
          timestamp: AT_MS - 29000,
        },
        {
          seat: 1,
          userId: OPP_A_ID,
          stage: 'flop',
          action: 'call',
          amount: 14,
          timestamp: AT_MS - 28000,
        },
        {
          seat: 1,
          userId: OPP_A_ID,
          stage: 'turn',
          action: 'check',
          amount: 0,
          timestamp: AT_MS - 20000,
        },
        {
          seat: 4,
          userId: HERO_ID,
          stage: 'turn',
          action: 'bet',
          amount: 68,
          timestamp: AT_MS - 19000,
        },
        {
          seat: 1,
          userId: OPP_A_ID,
          stage: 'turn',
          action: 'call',
          amount: 68,
          timestamp: AT_MS - 18000,
        },
        {
          seat: 1,
          userId: OPP_A_ID,
          stage: 'river',
          action: 'check',
          amount: 0,
          timestamp: AT_MS - 5000,
        },
      ],
    } as unknown as HorseGameStateV2;

    const checkDec: HorseDecision = { action: 'check', thinkTime: 0 };
    const r1 = omahaRiverOpeningBetRule(
      checkDec,
      hero1,
      gs1,
      { value: true, bluff: true, math: true },
      0,
      (d) => d,
      () => null
    );
    expect(r1.decision.action).toBe('check');

    // Spot 2 (#63791530 shape): 8c Qs 7d 9c Kd (zero hearts!) on four-heart board Jh 2h 6c 3h 9h
    clearDecisionHud();
    const hero2 = makeSeat(6, HERO_ID, 200, 0, cards('8cQs7d9cKd'));
    const opp2 = makeSeat(2, OPP_B_ID, 200, 0, [], { isHorse: false });
    const gs2 = {
      ...gs1,
      dealerSeat: 6,
      pot: 26,
      maxRaiseTo: 26,
      communityCards: cards('Jh2h6c3h9h'),
      players: [opp2, hero2],
      actionHistory: [
        {
          seat: 6,
          userId: HERO_ID,
          stage: 'preflop',
          action: 'raise',
          amount: 6,
          timestamp: AT_MS - 30000,
        },
        {
          seat: 2,
          userId: OPP_B_ID,
          stage: 'preflop',
          action: 'call',
          amount: 6,
          timestamp: AT_MS - 29000,
        },
        {
          seat: 2,
          userId: OPP_B_ID,
          stage: 'river',
          action: 'check',
          amount: 0,
          timestamp: AT_MS - 5000,
        },
      ],
    } as unknown as HorseGameStateV2;
    const r2 = omahaRiverOpeningBetRule(
      checkDec,
      hero2,
      gs2,
      { value: true, bluff: true, math: true },
      0,
      (d) => d,
      () => null
    );
    expect(r2.decision.action).toBe('check');
  });

  it('withholds PLO5 5-bets on triple-suited Aces (both call and fold twins) and >220bb single-suited Aces while preserving double-suited Aces', () => {
    const buildFourBetState = (hole: Card[], stack: number) => {
      const hero = makeSeat(3, HERO_ID, stack - 24, 24, hole);
      const opp = makeSeat(1, OPP_A_ID, stack - 80, 80, [], { isHorse: false });
      const gs = {
        stateSchemaVersion: 1,
        gameVariant: 'plo5',
        gameMode: 'cash',
        format: 'cash',
        stage: 'preflop',
        bigBlind: 2,
        smallBlind: 1,
        dealerSeat: 3,
        pot: 107,
        toCall: 56,
        currentBet: 80,
        minRaiseTo: 136,
        maxRaiseTo: Math.min(stack, 243),
        legalActions: ['fold', 'call', 'raise', 'all_in'],
        communityCards: [],
        players: [opp, hero],
        actionHistory: [
          {
            seat: 3,
            userId: HERO_ID,
            stage: 'preflop',
            action: 'raise',
            amount: 7,
            timestamp: AT_MS - 9000,
          },
          {
            seat: 1,
            userId: OPP_A_ID,
            stage: 'preflop',
            action: 'raise',
            amount: 22,
            timestamp: AT_MS - 7000,
          },
          {
            seat: 3,
            userId: HERO_ID,
            stage: 'preflop',
            action: 'raise',
            amount: 24,
            timestamp: AT_MS - 5000,
          },
          {
            seat: 1,
            userId: OPP_A_ID,
            stage: 'preflop',
            action: 'raise',
            amount: 80,
            timestamp: AT_MS - 3000,
          },
        ],
      } as unknown as HorseGameStateV2;
      return { hero, gs };
    };

    // Triple-spade Aces (#63829257: Ah 9s As 7s 6c) at 118bb: fold twin keeps fold, call twin keeps call
    const tripleSuit = buildFourBetState(cards('Ah9sAs7s6c'), 236);
    const foldDec = { action: 'fold', thinkTime: 0 };
    const callDec = { action: 'call', amount: 56 };
    expect(omahaAcesFoldCommittedReraiseRule(foldDec, tripleSuit.hero, tripleSuit.gs, true)).toBe(
      foldDec
    );
    expect(omahaAcesCommittedReraiseRule(callDec, tripleSuit.hero, tripleSuit.gs, true)).toBe(
      callDec
    );

    // 588bb single-suited Aces (#63826140: Kc Ah Ad 2h 6s) facing 4-bet: call twin keeps call
    const deepSingle = buildFourBetState(cards('KcAhAd2h6s'), 1176);
    (deepSingle.hero as unknown as { bet: number; stack: number }).bet = 109;
    (deepSingle.hero as unknown as { stack: number }).stack = 1067;
    (deepSingle.gs.players[0] as unknown as { bet: number; stack: number }).bet = 340;
    (deepSingle.gs.players[0] as unknown as { stack: number }).stack = 836;
    deepSingle.gs.pot = 460;
    deepSingle.gs.toCall = 231;
    deepSingle.gs.currentBet = 340;
    deepSingle.gs.minRaiseTo = 571;
    deepSingle.gs.maxRaiseTo = 1031;
    expect(
      omahaAcesCommittedReraiseRule(
        { action: 'call', amount: 231 },
        deepSingle.hero,
        deepSingle.gs,
        true
      ).action
    ).toBe('call');

    // Double-suited Aces (Ah Ks As Kh 7d) in the same deep spot STILL re-raises!
    const deepDouble = {
      ...deepSingle,
      hero: { ...deepSingle.hero, cards: cards('AhKsAsKh7d') },
    };
    expect(
      omahaAcesCommittedReraiseRule(
        { action: 'call', amount: 231 },
        deepDouble.hero,
        deepDouble.gs,
        true
      ).action
    ).toBe('raise');
  });

  it('prevents ragged PLO5 hands from escalating flat calls into v53_pressure_four_bet against a wide 3-bettor (#63829633)', () => {
    installWideManiacHud(OPP_B_ID);
    const hero = makeSeat(2, HERO_ID, 385, 15, cards('2s2dKhKs3c'));
    const opp = makeSeat(4, OPP_B_ID, 600, 60, [], { isHorse: false });
    const gs = {
      stateSchemaVersion: 1,
      gameVariant: 'plo5',
      gameMode: 'cash',
      format: 'cash',
      stage: 'preflop',
      bigBlind: 2,
      smallBlind: 1,
      dealerSeat: 2,
      pot: 90,
      toCall: 45,
      currentBet: 60,
      minRaiseTo: 105,
      maxRaiseTo: 240,
      legalActions: ['fold', 'call', 'raise', 'all_in'],
      communityCards: [],
      players: [hero, opp],
      actionHistory: [
        {
          seat: 2,
          userId: HERO_ID,
          stage: 'preflop',
          action: 'raise',
          amount: 15,
          timestamp: AT_MS - 6000,
        },
        {
          seat: 4,
          userId: OPP_B_ID,
          stage: 'preflop',
          action: 'raise',
          amount: 60,
          timestamp: AT_MS - 3000,
        },
      ],
    } as unknown as HorseGameStateV2;

    HorseMind.reset();
    seedFastRandom(42);
    const d = HorseLogic.decide(hero, gs, LIVE.style, LIVE.mods, LIVE_OPTS);
    expect(d.action).toBe('call');
  });

  it('enforces pairedBoardRiverCheck over omahaCardImpactRule press_bet (#63832591) and folds bare trips to turn-raise + paired-river shove (#63825712)', () => {
    installSelectiveCallerHud(OPP_A_ID);
    // 1) #63832591: Qh 8d Qd Ks 9h, Hero (5c Ah Qs As Jh) bet flop & turn, called on paired turn, must check river
    const heroCheck = makeSeat(2, HERO_ID, 360, 0, cards('5cAhQsAsJh'));
    const oppCheck = makeSeat(5, OPP_A_ID, 400, 0, [], { isHorse: false });
    const gsCheck = {
      stateSchemaVersion: 1,
      gameVariant: 'plo5',
      gameMode: 'cash',
      format: 'cash',
      stage: 'river',
      bigBlind: 2,
      smallBlind: 1,
      dealerSeat: 5,
      pot: 183,
      toCall: 0,
      currentBet: 0,
      minRaiseTo: 2,
      maxRaiseTo: 183,
      legalActions: ['check', 'bet', 'all_in'],
      communityCards: cards('Qh8dQdKs9h'),
      players: [heroCheck, oppCheck],
      actionHistory: [
        {
          seat: 2,
          userId: HERO_ID,
          stage: 'flop',
          action: 'bet',
          amount: 13,
          timestamp: AT_MS - 25000,
        },
        {
          seat: 5,
          userId: OPP_A_ID,
          stage: 'flop',
          action: 'call',
          amount: 13,
          timestamp: AT_MS - 24000,
        },
        {
          seat: 2,
          userId: HERO_ID,
          stage: 'turn',
          action: 'bet',
          amount: 61,
          timestamp: AT_MS - 15000,
        },
        {
          seat: 5,
          userId: OPP_A_ID,
          stage: 'turn',
          action: 'call',
          amount: 61,
          timestamp: AT_MS - 14000,
        },
      ],
    } as unknown as HorseGameStateV2;

    HorseMind.reset();
    seedFastRandom(42);
    const dCheck = HorseLogic.decide(heroCheck, gsCheck, LIVE.style, LIVE.mods, LIVE_OPTS);
    expect(dCheck.action).toBe('check');

    // 2) #63825712: Td Js 4d 2s Jc, Hero (Ad Jd 9s 7c Qd) bare trips facing $438.01 river all-in after turn raise
    installWideManiacHud(OPP_B_ID);
    const heroShove = makeSeat(5, HERO_ID, 500, 0, cards('AdJd9s7cQd'));
    const oppShove = makeSeat(1, OPP_B_ID, 0, 438.01, [], { isHorse: false, isAllIn: true });
    const gsShove = {
      stateSchemaVersion: 1,
      gameVariant: 'plo5',
      gameMode: 'cash',
      format: 'cash',
      stage: 'river',
      bigBlind: 2,
      smallBlind: 1,
      dealerSeat: 5,
      pot: 1068.01,
      toCall: 438.01,
      currentBet: 438.01,
      minRaiseTo: null,
      maxRaiseTo: null,
      legalActions: ['fold', 'call'],
      communityCards: cards('TdJs4d2sJc'),
      players: [oppShove, heroShove],
      actionHistory: [
        {
          seat: 5,
          userId: HERO_ID,
          stage: 'flop',
          action: 'bet',
          amount: 16,
          timestamp: AT_MS - 30000,
        },
        {
          seat: 1,
          userId: OPP_B_ID,
          stage: 'flop',
          action: 'call',
          amount: 16,
          timestamp: AT_MS - 29000,
        },
        {
          seat: 1,
          userId: OPP_B_ID,
          stage: 'turn',
          action: 'check',
          amount: 0,
          timestamp: AT_MS - 20000,
        },
        {
          seat: 5,
          userId: HERO_ID,
          stage: 'turn',
          action: 'bet',
          amount: 70,
          timestamp: AT_MS - 19000,
        },
        {
          seat: 1,
          userId: OPP_B_ID,
          stage: 'turn',
          action: 'raise',
          amount: 280,
          timestamp: AT_MS - 18000,
        },
        {
          seat: 5,
          userId: HERO_ID,
          stage: 'turn',
          action: 'call',
          amount: 210,
          timestamp: AT_MS - 17000,
        },
        {
          seat: 1,
          userId: OPP_B_ID,
          stage: 'river',
          action: 'all_in',
          amount: 438.01,
          timestamp: AT_MS - 5000,
        },
      ],
    } as unknown as HorseGameStateV2;

    const exp = omahaSharedAggressorExpansionOf(OPP_B_ID, AT_MS).expansion;
    const spot = omahaFacingBetEvSpot(heroShove, gsShove, { aggressorExpansion: exp })!;
    const verdict = omahaFacingBetEvVerdict(spot, heroShove.cards, gsShove.communityCards, [], {
      ...OMAHA_EV_UNKNOWN_READ,
      aggressorExpansion: exp,
    })!;
    expect(verdict.call).toBe(false);

    HorseMind.reset();
    seedFastRandom(42);
    const dShove = HorseLogic.decide(heroShove, gsShove, LIVE.style, LIVE.mods, LIVE_OPTS);
    expect(dShove.action).toBe('fold');
  });
});
