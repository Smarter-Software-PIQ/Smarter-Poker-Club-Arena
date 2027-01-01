/**
 * LAW: PLO5 facing-bet EV reads the bettor's shared-memory profile (decisionOpponentKnowledge)
 * to widen arriving value and bluff shares smoothly, and stripping a non-nut turn/river raise
 * with a full house (price <= 0.40) or committed value against a verified wide aggressor
 * downgrades to a call rather than folding.
 *
 * Covers the 24h PLO5 cash audit hands #63774637, #63792109, #63791928 (both seats), and #63777876,
 * plus zero-change behavior when no HUD packet is installed and identity-blindness.
 */
import { afterEach, describe, expect, it } from 'vitest';
import type { Card, CardRank, CardSuit, HorseDecision, SeatPlayer } from '../types.js';
import { seedFastRandom } from './HorseEval.js';
import { replayProfiles } from './HorseComplaintReplay.js';
import {
  HorseLogic,
  omahaTurnRiverRaiseNeedsNutsRule,
  type HorseDecideOpts,
  type HorseGameStateV2,
} from './HorseLogic.js';
import { HorseMind } from './HorseMind.js';
import {
  omahaEvBluffShare,
  omahaFacingBetEvSpot,
  omahaFacingBetEvVerdict,
  OMAHA_EV_UNKNOWN_READ,
} from './HorseOmahaFacingBetEv.js';
import {
  omahaRaiseNeedsNutsWideOrBoatCall,
  omahaSharedAggressorExpansionOf,
} from './HorseOmahaSharedAggressorWidth.js';
import { omahaRaiseNeedsNutsScope } from './HorseOmahaTurnRiverRaiseNeedsNuts.js';
import { horseDecisionReceiptRefusal } from './horseDecision/responseValidation.js';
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
const OPP_ID = '50000000-0000-4000-8000-000000000701';
const HERO_ID = '50000000-0000-4000-8000-000000000702';
const THIRD_ID = '50000000-0000-4000-8000-000000000703';
const AT_MS = 1_800_000_000_000;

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
  omahaOpponentLifetimeHud: true,
  omahaBigBetIsPotShare: true,
  omahaCardImpact: true,
  omahaPairedBoardFoldRespectsPrice: true,
  omahaRiverMediumBetStrongHandCalls: true,
  decisionTimeMs: AT_MS,
  observeMind: false,
  telemetry: false,
};

function installWideAggressorHud(opponentId = OPP_ID): void {
  installDecisionHud({
    v: HUD_PACKET_VERSION,
    pv: HUD_PROFILE_VERSION,
    family: 'plo5',
    pri: {},
    opp: {
      [opponentId]: {
        hands: 400,
        eff: {
          'pf.vpip': [400, 323],
          'pf.pfr': [400, 233],
          'pf.3bet': [200, 66],
        },
        rc: {},
      },
    },
  });
}

function installBaselineHud(opponentId = OPP_ID): void {
  installDecisionHud({
    v: HUD_PACKET_VERSION,
    pv: HUD_PROFILE_VERSION,
    family: 'plo5',
    pri: {},
    opp: {
      [opponentId]: {
        hands: 400,
        eff: {
          'pf.vpip': [400, 152],
          'pf.pfr': [400, 72],
          'pf.3bet': [200, 14],
        },
        rc: {},
      },
    },
  });
}

function makeSeat(
  seat: number,
  userId: string,
  stack: number,
  bet: number,
  holeCards: Card[] = [],
  opts?: { isHorse?: boolean; isAllIn?: boolean; isFolded?: boolean }
): SeatPlayer {
  return {
    seat,
    user_id: userId,
    username: `player-${seat}`,
    stack,
    bet,
    totalInvested: bet,
    cards: holeCards,
    is_folded: opts?.isFolded ?? false,
    is_all_in: opts?.isAllIn ?? false,
    is_sitting_out: false,
    is_horse: opts?.isHorse ?? true,
  } as unknown as SeatPlayer;
}

afterEach(() => {
  clearDecisionHud();
  HorseMind.setDecisionScope(null);
  HorseMind.reset();
});

describe('LAW: shared-memory aggressor width helper & zero-regression baseline', () => {
  it('returns expansion === 1.0 and wide === false when no HUD packet is installed or player is at baseline', () => {
    clearDecisionHud();
    expect(omahaSharedAggressorExpansionOf(OPP_ID, AT_MS)).toEqual({ expansion: 1, wide: false });

    installBaselineHud(OPP_ID);
    const baseline = omahaSharedAggressorExpansionOf(OPP_ID, AT_MS);
    expect(baseline.expansion).toBe(1);
    expect(baseline.wide).toBe(false);
  });

  it('scales smoothly above 1.0 and marks wide === true for an 80% VPIP / 58% PFR / 33% 3-bet aggressor', () => {
    installWideAggressorHud(OPP_ID);
    const wide = omahaSharedAggressorExpansionOf(OPP_ID, AT_MS);
    expect(wide.expansion).toBeGreaterThan(1.8);
    expect(wide.expansion).toBeLessThanOrEqual(2.2);
    expect(wide.wide).toBe(true);
  });

  it('omahaEvBluffShare and omahaFacingBetEvSpot are unchanged when aggressorExpansion is 1.0 vs absent', () => {
    expect(omahaEvBluffShare(0.15, null, 'river')).toBe(
      omahaEvBluffShare(0.15, { ...OMAHA_EV_UNKNOWN_READ, aggressorExpansion: 1 }, 'river')
    );
    expect(omahaEvBluffShare(0.22, { ...OMAHA_EV_UNKNOWN_READ, pricedShare: 0.2 }, 'river')).toBe(
      omahaEvBluffShare(
        0.22,
        { ...OMAHA_EV_UNKNOWN_READ, pricedShare: 0.2, aggressorExpansion: 1 },
        'river'
      )
    );
  });
});

describe('LAW: Fix A & Fix B preserve calls on the 4 audited PLO5 hands', () => {
  it('Hand #63774637: Full House (77788) facing $198 into $396 (price <= 0.40) never folds on stripped all-in raise', () => {
    const hero = makeSeat(3, HERO_ID, 200, 0, cards('7d6s6d8hAh'));
    const opp = makeSeat(1, OPP_ID, 1200, 198, [], { isHorse: false });
    const gs = {
      stateSchemaVersion: 1,
      gameVariant: 'plo5',
      gameMode: 'cash',
      format: 'cash',
      stage: 'river',
      bigBlind: 2,
      smallBlind: 1,
      dealerSeat: 1,
      pot: 396,
      toCall: 198,
      currentBet: 198,
      minRaiseTo: 396,
      maxRaiseTo: 594,
      legalActions: ['fold', 'call', 'raise', 'all_in'],
      communityCards: cards('KdJh7h7s8d'),
      players: [opp, hero],
      actionHistory: [
        { seat: 1, stage: 'preflop', action: 'raise', amount: 7, timestamp: AT_MS - 40000 },
        { seat: 3, stage: 'preflop', action: 'call', amount: 7, timestamp: AT_MS - 39000 },
        { seat: 3, stage: 'flop', action: 'check', amount: 0, timestamp: AT_MS - 30000 },
        { seat: 1, stage: 'flop', action: 'bet', amount: 14, timestamp: AT_MS - 29000 },
        { seat: 3, stage: 'flop', action: 'call', amount: 14, timestamp: AT_MS - 28000 },
        { seat: 3, stage: 'turn', action: 'check', amount: 0, timestamp: AT_MS - 20000 },
        { seat: 1, stage: 'turn', action: 'bet', amount: 75, timestamp: AT_MS - 19000 },
        { seat: 3, stage: 'turn', action: 'call', amount: 75, timestamp: AT_MS - 18000 },
        { seat: 3, stage: 'river', action: 'check', amount: 0, timestamp: AT_MS - 10000 },
        { seat: 1, stage: 'river', action: 'bet', amount: 198, timestamp: AT_MS - 5000 },
      ],
    } as unknown as HorseGameStateV2;

    // 1. Direct omahaTurnRiverRaiseNeedsNutsRule with only omahaTurnRiverRaiseNeedsNuts: true (no HUD)
    clearDecisionHud();
    const jam: HorseDecision = { action: 'all_in', thinkTime: 1000 };
    const ruleOnly = omahaTurnRiverRaiseNeedsNutsRule(jam, hero, gs, {
      omahaTurnRiverRaiseNeedsNuts: true,
    });
    expect(ruleOnly.action).toBe('call');
    expect(ruleOnly.amount).toBe(198);

    // 2. Direct omahaTurnRiverRaiseNeedsNutsRule with live priced raise flags + wide HUD
    installWideAggressorHud(OPP_ID);
    const ruleLive = omahaTurnRiverRaiseNeedsNutsRule(jam, hero, gs, LIVE_OPTS);
    expect(ruleLive.action).toBe('call');
    expect(ruleLive.amount).toBe(198);

    // 3. Full HorseLogic.decide across seeds
    for (const seed of [1, 7, 42]) {
      HorseMind.reset();
      seedFastRandom(seed);
      const d = HorseLogic.decide(hero, gs, LIVE.style, LIVE.mods, LIVE_OPTS);
      expect(['call', 'all_in']).toContain(d.action);
      if (d.action === 'call') expect(d.amount).toBe(198);
      expect(
        horseDecisionReceiptRefusal(structuredClone(d), 'plo5', {
          player: hero,
          gameState: gs,
          omahaPricedRaise: true,
        })
      ).toBeNull();
    }
  });

  it('Fix A(ii): committed non-nut flush (cat >= 6) facing raise-strip vs wide shared aggressor downgrades to call rather than fold', () => {
    const hero = makeSeat(3, HERO_ID, 500, 0, cards('Kh9s2cJsTd'));
    const opp = makeSeat(1, OPP_ID, 1000, 200, [], { isHorse: false });
    const gs = {
      stateSchemaVersion: 1,
      gameVariant: 'plo5',
      gameMode: 'cash',
      format: 'cash',
      stage: 'river',
      bigBlind: 2,
      smallBlind: 1,
      dealerSeat: 1,
      pot: 400,
      toCall: 200,
      currentBet: 200,
      minRaiseTo: 400,
      maxRaiseTo: 600,
      legalActions: ['fold', 'call', 'raise', 'all_in'],
      communityCards: cards('8sQc2s3s3d'),
      players: [opp, hero],
      actionHistory: [
        { seat: 1, stage: 'preflop', action: 'raise', amount: 7, timestamp: AT_MS - 30000 },
        { seat: 3, stage: 'preflop', action: 'call', amount: 7, timestamp: AT_MS - 29000 },
        { seat: 3, stage: 'flop', action: 'check', amount: 0, timestamp: AT_MS - 20000 },
        { seat: 1, stage: 'flop', action: 'bet', amount: 20, timestamp: AT_MS - 19000 },
        { seat: 3, stage: 'flop', action: 'call', amount: 20, timestamp: AT_MS - 18000 },
        { seat: 3, stage: 'turn', action: 'check', amount: 0, timestamp: AT_MS - 10000 },
        { seat: 1, stage: 'turn', action: 'bet', amount: 73, timestamp: AT_MS - 9000 },
        { seat: 3, stage: 'turn', action: 'call', amount: 73, timestamp: AT_MS - 8000 },
        { seat: 3, stage: 'river', action: 'check', amount: 0, timestamp: AT_MS - 5000 },
        { seat: 1, stage: 'river', action: 'bet', amount: 200, timestamp: AT_MS - 2000 },
      ],
    } as unknown as HorseGameStateV2;

    const scope = omahaRaiseNeedsNutsScope(hero, gs)!;
    expect(scope).not.toBeNull();
    clearDecisionHud();
    expect(omahaRaiseNeedsNutsWideOrBoatCall(hero, gs, scope, OPP_ID, AT_MS)).toBe(false);

    installWideAggressorHud(OPP_ID);
    expect(omahaRaiseNeedsNutsWideOrBoatCall(hero, gs, scope, OPP_ID, AT_MS)).toBe(true);
    const out = omahaTurnRiverRaiseNeedsNutsRule(
      { action: 'raise', amount: 600, thinkTime: 1000 },
      hero,
      gs,
      LIVE_OPTS
    );
    expect(out.action).toBe('call');
    expect(out.amount).toBe(200);
  });

  it('Hand #63792109: Tens & Threes committed facing $167 all-in into $644 calls under wide shared HUD', () => {
    const hero = makeSeat(2, HERO_ID, 167, 0, cards('TsQcJcAc3s'));
    const opp = makeSeat(1, OPP_ID, 0, 167, [], { isHorse: false, isAllIn: true });
    const gs = {
      stateSchemaVersion: 1,
      gameVariant: 'plo5',
      gameMode: 'cash',
      format: 'cash',
      stage: 'river',
      bigBlind: 2,
      smallBlind: 1,
      dealerSeat: 1,
      pot: 644,
      toCall: 167,
      currentBet: 167,
      minRaiseTo: null,
      maxRaiseTo: null,
      legalActions: ['fold', 'all_in'],
      communityCards: cards('8cTc4h3d5s'),
      players: [opp, hero],
      actionHistory: [
        { seat: 1, stage: 'preflop', action: 'raise', amount: 7, timestamp: AT_MS - 30000 },
        { seat: 2, stage: 'preflop', action: 'call', amount: 7, timestamp: AT_MS - 29000 },
        { seat: 2, stage: 'flop', action: 'check', amount: 0, timestamp: AT_MS - 20000 },
        { seat: 1, stage: 'flop', action: 'bet', amount: 40, timestamp: AT_MS - 19000 },
        { seat: 2, stage: 'flop', action: 'call', amount: 40, timestamp: AT_MS - 18000 },
        { seat: 2, stage: 'turn', action: 'check', amount: 0, timestamp: AT_MS - 10000 },
        { seat: 1, stage: 'turn', action: 'bet', amount: 186, timestamp: AT_MS - 9000 },
        { seat: 2, stage: 'turn', action: 'call', amount: 186, timestamp: AT_MS - 8000 },
        { seat: 2, stage: 'river', action: 'check', amount: 0, timestamp: AT_MS - 5000 },
        { seat: 1, stage: 'river', action: 'all_in', amount: 167, timestamp: AT_MS - 2000 },
      ],
    } as unknown as HorseGameStateV2;

    clearDecisionHud();
    HorseMind.reset();
    seedFastRandom(1);
    expect(HorseLogic.decide(hero, gs, LIVE.style, LIVE.mods, LIVE_OPTS).action).toBe('fold');

    installWideAggressorHud(OPP_ID);
    const expansion = omahaSharedAggressorExpansionOf(OPP_ID, AT_MS).expansion;
    const spot = omahaFacingBetEvSpot(hero, gs, { aggressorExpansion: expansion })!;
    const verdict = omahaFacingBetEvVerdict(spot, hero.cards, gs.communityCards, [], {
      ...OMAHA_EV_UNKNOWN_READ,
      aggressorExpansion: expansion,
    })!;
    expect(verdict.call).toBe(true);

    for (const seed of [1, 7, 42]) {
      HorseMind.reset();
      seedFastRandom(seed);
      const d = HorseLogic.decide(hero, gs, LIVE.style, LIVE.mods, LIVE_OPTS);
      expect(d.action).toBe('all_in');
    }
  });

  it('Hand #63791928: 3-way checked-down river 8s Qc 2s 3s 3d facing $13 into $26 calls for both King-High Flush and Queens & Threes', () => {
    const buildState = (heroHole: Card[], otherBehind: boolean) => {
      const hero = makeSeat(otherBehind ? 2 : 3, HERO_ID, 200, 0, heroHole);
      const opp = makeSeat(1, OPP_ID, 200, 13, [], { isHorse: false });
      const third = makeSeat(otherBehind ? 3 : 2, THIRD_ID, 200, 0, [], {
        isHorse: true,
        isFolded: !otherBehind,
      });
      const gs = {
        stateSchemaVersion: 1,
        gameVariant: 'plo5',
        gameMode: 'cash',
        format: 'cash',
        stage: 'river',
        bigBlind: 2,
        smallBlind: 1,
        dealerSeat: 1,
        pot: 39,
        toCall: 13,
        currentBet: 13,
        minRaiseTo: 26,
        maxRaiseTo: 65,
        legalActions: ['fold', 'call', 'raise', 'all_in'],
        communityCards: cards('8sQc2s3s3d'),
        players: otherBehind ? [hero, third, opp] : [third, hero, opp],
        actionHistory: [
          { seat: 1, stage: 'preflop', action: 'raise', amount: 7, timestamp: AT_MS - 30000 },
          { seat: 2, stage: 'preflop', action: 'call', amount: 7, timestamp: AT_MS - 29000 },
          { seat: 3, stage: 'preflop', action: 'call', amount: 7, timestamp: AT_MS - 28000 },
          { seat: 2, stage: 'flop', action: 'check', amount: 0, timestamp: AT_MS - 20000 },
          { seat: 3, stage: 'flop', action: 'check', amount: 0, timestamp: AT_MS - 19000 },
          { seat: 1, stage: 'flop', action: 'check', amount: 0, timestamp: AT_MS - 18000 },
          { seat: 2, stage: 'turn', action: 'check', amount: 0, timestamp: AT_MS - 10000 },
          { seat: 3, stage: 'turn', action: 'check', amount: 0, timestamp: AT_MS - 9000 },
          { seat: 1, stage: 'turn', action: 'check', amount: 0, timestamp: AT_MS - 8000 },
          { seat: 2, stage: 'river', action: 'check', amount: 0, timestamp: AT_MS - 5000 },
          ...(otherBehind
            ? [{ seat: 1, stage: 'river', action: 'bet', amount: 13, timestamp: AT_MS - 2000 }]
            : [
                { seat: 3, stage: 'river', action: 'check', amount: 0, timestamp: AT_MS - 4000 },
                { seat: 1, stage: 'river', action: 'bet', amount: 13, timestamp: AT_MS - 2000 },
                { seat: 2, stage: 'river', action: 'fold', amount: 0, timestamp: AT_MS - 1000 },
              ]),
        ],
      } as unknown as HorseGameStateV2;
      return { hero, gs };
    };

    installWideAggressorHud(OPP_ID);
    // H3: King-High Flush (Kh 9s 2c Js Td)
    const h3 = buildState(cards('Kh9s2cJsTd'), false);
    for (const seed of [1, 7, 42]) {
      HorseMind.reset();
      seedFastRandom(seed);
      const d = HorseLogic.decide(h3.hero, h3.gs, LIVE.style, LIVE.mods, LIVE_OPTS);
      expect(d.action).toBe('call');
      expect(d.amount).toBe(13);
    }

    // H2: Queens & Threes (9c Qs 9d 4s Ac) with 1 player behind
    const h2 = buildState(cards('9cQs9d4sAc'), true);
    for (const seed of [1, 7, 42]) {
      HorseMind.reset();
      seedFastRandom(seed);
      const d = HorseLogic.decide(h2.hero, h2.gs, LIVE.style, LIVE.mods, LIVE_OPTS);
      expect(d.action).toBe('call');
      expect(d.amount).toBe(13);
    }
  });

  it('Hand #63777876: Top Pair Queens + Ace kicker facing $95 into $189 calls under wide shared HUD', () => {
    const hero = makeSeat(5, HERO_ID, 812.4, 0, cards('JdKcAdQdTh'));
    const opp = makeSeat(1, OPP_ID, 1000, 95, [], { isHorse: false });
    const gs = {
      stateSchemaVersion: 1,
      gameVariant: 'plo5',
      gameMode: 'cash',
      format: 'cash',
      stage: 'river',
      bigBlind: 2,
      smallBlind: 1,
      dealerSeat: 1,
      pot: 284,
      toCall: 95,
      currentBet: 95,
      minRaiseTo: 190,
      maxRaiseTo: 474,
      legalActions: ['fold', 'call', 'raise', 'all_in'],
      communityCards: cards('9sQc9c7d8h'),
      players: [opp, hero],
      actionHistory: [
        { seat: 1, stage: 'preflop', action: 'raise', amount: 7, timestamp: AT_MS - 30000 },
        { seat: 5, stage: 'preflop', action: 'call', amount: 7, timestamp: AT_MS - 29000 },
        { seat: 5, stage: 'flop', action: 'check', amount: 0, timestamp: AT_MS - 20000 },
        { seat: 1, stage: 'flop', action: 'bet', amount: 14, timestamp: AT_MS - 19000 },
        { seat: 5, stage: 'flop', action: 'call', amount: 14, timestamp: AT_MS - 18000 },
        { seat: 5, stage: 'turn', action: 'check', amount: 0, timestamp: AT_MS - 10000 },
        { seat: 1, stage: 'turn', action: 'bet', amount: 73.5, timestamp: AT_MS - 9000 },
        { seat: 5, stage: 'turn', action: 'call', amount: 73.5, timestamp: AT_MS - 8000 },
        { seat: 5, stage: 'river', action: 'check', amount: 0, timestamp: AT_MS - 5000 },
        { seat: 1, stage: 'river', action: 'bet', amount: 95, timestamp: AT_MS - 2000 },
      ],
    } as unknown as HorseGameStateV2;

    installWideAggressorHud(OPP_ID);
    for (const seed of [1, 7, 42]) {
      HorseMind.reset();
      seedFastRandom(seed);
      const d = HorseLogic.decide(hero, gs, LIVE.style, LIVE.mods, LIVE_OPTS);
      expect(d.action).toBe('call');
      expect(d.amount).toBe(95);
    }
  });

  it('never branches on player identity (is_horse / user_id / username)', () => {
    const hero = makeSeat(5, HERO_ID, 812.4, 0, cards('JdKcAdQdTh'));
    const build = (isHorse: boolean, oppId: string, username: string) => {
      const opp = {
        ...makeSeat(1, oppId, 1000, 95, [], { isHorse }),
        username,
      } as SeatPlayer;
      return {
        stateSchemaVersion: 1,
        gameVariant: 'plo5',
        gameMode: 'cash',
        format: 'cash',
        stage: 'river',
        bigBlind: 2,
        smallBlind: 1,
        dealerSeat: 1,
        pot: 284,
        toCall: 95,
        currentBet: 95,
        minRaiseTo: 190,
        maxRaiseTo: 474,
        legalActions: ['fold', 'call', 'raise', 'all_in'],
        communityCards: cards('9sQc9c7d8h'),
        players: [opp, hero],
        actionHistory: [
          { seat: 1, stage: 'preflop', action: 'raise', amount: 7, timestamp: AT_MS - 30000 },
          { seat: 5, stage: 'preflop', action: 'call', amount: 7, timestamp: AT_MS - 29000 },
          { seat: 5, stage: 'river', action: 'check', amount: 0, timestamp: AT_MS - 5000 },
          { seat: 1, stage: 'river', action: 'bet', amount: 95, timestamp: AT_MS - 2000 },
        ],
      } as unknown as HorseGameStateV2;
    };

    const idA = '50000000-0000-4000-8000-000000000801';
    const idB = '50000000-0000-4000-8000-000000000802';
    installWideAggressorHud(idA);
    HorseMind.reset();
    seedFastRandom(11);
    const decA = HorseLogic.decide(
      hero,
      build(false, idA, 'alpha'),
      LIVE.style,
      LIVE.mods,
      LIVE_OPTS
    );

    installWideAggressorHud(idB);
    HorseMind.reset();
    seedFastRandom(11);
    const decB = HorseLogic.decide(
      hero,
      build(true, idB, 'beta'),
      LIVE.style,
      LIVE.mods,
      LIVE_OPTS
    );

    expect(decA.action).toBe(decB.action);
    expect(decA.amount).toBe(decB.amount);
  });
});
