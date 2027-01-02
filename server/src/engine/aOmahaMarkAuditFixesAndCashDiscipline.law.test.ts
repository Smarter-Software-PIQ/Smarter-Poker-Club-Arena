/**
 * LAW: OMAHA MARK AUDIT FIXES & CASH DISCIPLINE (PLO-OWNER lead-29 OMAHA-M1, 2027-01-02)
 *
 * Root-cause record:
 *   docs/horse-root-causes.d/omaha-mark-audit-facing-bet-ev-own-bet-preflop-and-hud-fixes.md
 * Registry:
 *   docs/laws.d/server-src-engine-aOmahaMarkAuditFixesAndCashDiscipline.md
 *
 * Reproduces and permanently guards all 6 Omaha (PLO4, PLO5, PLO6) & shared-memory consumer
 * root-cause fixes uncovered by the 233-hand forensic audit (zero human UUIDs, zero unshown
 * human hole cards, zero new PRNG draws, zero receipt-gate refusals).
 */
import { afterEach, describe, expect, it } from 'vitest';
import type {
  ActionRecord,
  Card,
  CardRank,
  CardSuit,
  HorseDecision,
  SeatPlayer,
} from '../types.js';
import { drainFires, enableBrainTelemetry } from './BrainTelemetry.js';
import { HorseMind } from './HorseMind.js';
import { fastRandom, restoreFastRandom, saveFastRandom, seedFastRandom } from './HorseEval.js';
import { HorseLogic, type HorseDecideOpts, type HorseGameStateV2 } from './HorseLogic.js';
import {
  applyOmahaCashThreeBetMicroBetAndSmallBetBlendFilter,
  evaluateOmahaOpenerAcesFacingHeadsUpThreeBet,
  isOmahaQualityFirstInOpenPlayable,
  omahaBlendedSmallBetResponseRead,
  rescueOmahaUltraLowSprThreeBetFlopCheck,
  shouldBlockOmahaCashOwnBetCheckToBet,
  shouldBlockOmahaOopThreeBetOrFourBetCall,
  shouldPreserveOmahaCashCappedOpponentIpEvBet,
  shouldPreserveOmahaTurnNutRedrawOrRiverSmallBetOvercall,
} from './HorseOmahaCashDiscipline.js';
import {
  omahaFacingBetEvSpot,
  omahaFacingBetEvVerdict,
  omahaFacingBetStructuralFoldStands,
} from './HorseOmahaFacingBetEv.js';
import {
  omahaBareOverpairFlopFacingBetSpot,
  omahaBareOverpairOopFlopSpot,
} from './HorseOmahaOopChecks.js';
import {
  ploPairedBoardIpMonsterThinValueBet,
  ploPairedBoardRiverMustCheck,
} from './HorsePloPairedBoardFold.js';
import { withW4cLifetimeHudActive } from './HorseSmallProbeValueRaise.js';
import { horseDecisionReceiptRefusal } from './horseDecision/responseValidation.js';
import {
  clearDecisionHud,
  HUD_PACKET_VERSION,
  installDecisionHud,
} from './opponentHud/OpponentHud.js';
import { HUD_PROFILE_VERSION, type HudFamily } from './opponentHud/OpponentHudProfile.js';
import { clearDecisionRecord } from './opponentRecord/OpponentRecordDecision.js';
import {
  HUD_DIRTY_HANDS_CHECKPOINT,
  HUD_DIRTY_MIN_INTERVAL_MS,
  OpponentHudStore,
  type HudStoredRow,
  type OpponentHudStoreDeps,
} from '../services/OpponentHudStore.js';
import {
  PLAYER_HUD_DIRTY_HANDS_CHECKPOINT,
  PLAYER_HUD_DIRTY_MIN_INTERVAL_MS,
  PlayerHudFormatStore,
  type PlayerHudSaveRow,
  type PlayerHudStoredRow,
} from '../services/playerHud/PlayerHudFormatStore.js';

const SUITS: Record<string, CardSuit> = {
  c: 'clubs',
  d: 'diamonds',
  h: 'hearts',
  s: 'spades',
};

function cards(spec: string): Card[] {
  const clean = spec.replace(/\s+/g, '');
  const out: Card[] = [];
  for (let i = 0; i + 1 < clean.length; i += 2) {
    out.push({ rank: clean[i] as CardRank, suit: SUITS[clean[i + 1]!]! });
  }
  return out;
}

const AT_MS = 1_800_100_000_000;
const HERO_ID = '71000000-0000-4000-8000-000000000001';
const OPP_A_ID = '71000000-0000-4000-8000-000000000002';
const OPP_B_ID = '71000000-0000-4000-8000-000000000003';
const OPP_C_ID = '71000000-0000-4000-8000-000000000004';

const LIVE_OMAHA_CASH_OPTS: HorseDecideOpts = {
  omahaOpponentLifetimeHud: true,
  omahaBareOverpairOopFlopCheck: true,
  omahaBigBetIsPotShare: true,
  omahaBigDrawAggression: true,
  omahaBlanketRowsOffInPlo45Cash: true,
  omahaCardImpact: true,
  omahaEliteContinuesVsMeasuredWideThreeBettor: true,
  omahaFacingBetEv: true,
  omahaFacingBetPriorIsPeopleMeasured: true,
  omahaMadeHandDefenseVsValueLeader: true,
  omahaManiacReRaiseWidthMeasured: true,
  omahaMultiwayRiverBetPriorIsPeopleMeasured: true,
  omahaMultiwayRiverBluffIsPricedOnBlockers: true,
  omahaNoCallColdFourBetWithoutPremium: true,
  omahaNoDrawRaiseOutOfPosition: true,
  omahaOopReraisedPotStrongRange: true,
  omahaOverpairNoOopBarrelVsValueLeader: true,
  omahaPairedBoardFoldRespectsPrice: true,
  omahaPairedRiverNoThinLeadVsValueLeader: true,
  omahaPairedTurnNoBarrelWithoutBoatVsValueLeader: true,
  omahaPeoplePriorCountsHiddenBets: true,
  omahaPreflopReraiseDefencePricedInPosition: true,
  omahaPricedRaiseNeverMakesNonNutRaise: true,
  omahaReraiseRangeEarlyPosition: true,
  omahaRiverBetPriorIsPotTypeSplit: true,
  omahaRiverBetPriorReadsHisFrequency: true,
  omahaRiverBluffIsPricedOnBlockers: true,
  omahaRiverBluffIsPricedOnPeopleFolds: true,
  omahaRiverBluffIsPricedOnRangeAdvantage: true,
  omahaRiverCurrentNutsCallFloor: true,
  omahaRiverMediumBetStrongHandCalls: true,
  omahaStrongHandValue: true,
  omahaTurnFacingBetPriorIsLineSplit: true,
  omahaTurnRiverRaiseIsPriced: true,
  omahaTurnRiverRaiseNeedsNuts: true,
  omahaValueSizeIsUnreadable: true,
  vpipFloorLimpOnly: true,
  vpipFloorLimpOnlyTenHandWindow: true,
  vpipFloorLimpFoldsToARaise: true,
  decisionTimeMs: AT_MS,
  observeMind: false,
  telemetry: true,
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
    username: `Seat${seat}`,
    stack,
    bet,
    totalInvested: bet,
    cards: hole,
    is_folded: false,
    is_all_in: false,
    is_sitting_out: false,
    ...extra,
  };
}

function installHud(
  family: HudFamily,
  userId: string,
  hands: number,
  life: Record<string, [number, number]>
): void {
  const entries = Object.fromEntries(Object.entries(life).map(([k, [n, h]]) => [k, [n, h]]));
  installDecisionHud({
    v: HUD_PACKET_VERSION,
    family,
    pv: HUD_PROFILE_VERSION,
    pri: {},
    opp: {
      [userId]: {
        hands,
        eff: entries,
        lc: entries,
        rc: {},
      },
    },
  });
}

afterEach(() => {
  HorseMind.reset();
  clearDecisionHud();
  clearDecisionRecord();
});

describe('OMAHA-M1 Forensic Audit Law Suite (PLO4 / PLO5 / PLO6 & Shared-Memory HUD Checkpoints)', () => {
  it('1. Fix 1A & 2C (#64167841 PLO4 -160.50 bb): blocks turn check -> bet on underpair QQ65 on 9c-As-2d-3c AND folds QQ65 to turn check-raise all-in with zero receipt refusal', () => {
    // Part A: Turn checked to Hero BTN holding [Qc Qh 6c 5h] on [9c As 2d 3c] (pot = 82)
    const heroCheckSpot = makeSeat(6, HERO_ID, 136.25, 0, cards('Qc Qh 6c 5h'));
    const oppCheckSpot = makeSeat(2, OPP_A_ID, 136.25, 0, []);
    const gsTurnCheckedTo: HorseGameStateV2 = {
      stateSchemaVersion: 1,
      minRaise: 1,
      gameMode: 'cash',
      gameVariant: 'plo4',
      bettingStructure: 'pot_limit',
      stage: 'turn',
      pot: 82,
      currentBet: 0,
      toCall: 0,
      minRaiseTo: 1,
      maxRaiseTo: 82,
      smallBlind: 0.5,
      bigBlind: 1,
      dealerSeat: 6,
      communityCards: cards('9c As 2d 3c'),
      players: [oppCheckSpot, heroCheckSpot],
      legalActions: ['check', 'bet', 'all_in'],
      actionHistory: [
        {
          seat: 4,
          userId: OPP_B_ID,
          stage: 'preflop',
          action: 'raise',
          amount: 3.5,
          timestamp: AT_MS,
        },
        {
          seat: 6,
          userId: HERO_ID,
          stage: 'preflop',
          action: 'raise',
          amount: 14.5,
          timestamp: AT_MS,
        },
        {
          seat: 2,
          userId: OPP_A_ID,
          stage: 'preflop',
          action: 'call',
          amount: 14.5,
          timestamp: AT_MS,
        },
        {
          seat: 4,
          userId: OPP_B_ID,
          stage: 'preflop',
          action: 'call',
          amount: 11,
          timestamp: AT_MS,
        },
        { seat: 2, userId: OPP_A_ID, stage: 'flop', action: 'check', amount: 0, timestamp: AT_MS },
        { seat: 4, userId: OPP_B_ID, stage: 'flop', action: 'check', amount: 0, timestamp: AT_MS },
        { seat: 6, userId: HERO_ID, stage: 'flop', action: 'bet', amount: 19, timestamp: AT_MS },
        { seat: 2, userId: OPP_A_ID, stage: 'flop', action: 'call', amount: 19, timestamp: AT_MS },
        { seat: 4, userId: OPP_B_ID, stage: 'flop', action: 'fold', amount: 0, timestamp: AT_MS },
        { seat: 2, userId: OPP_A_ID, stage: 'turn', action: 'check', amount: 0, timestamp: AT_MS },
      ],
    };

    expect(
      shouldBlockOmahaCashOwnBetCheckToBet(
        { action: 'check', thinkTime: 0 },
        { action: 'bet', amount: 50.5, thinkTime: 0 },
        heroCheckSpot,
        gsTurnCheckedTo,
        LIVE_OMAHA_CASH_OPTS
      )
    ).toBe(true);
    // Flag-off (`opts = {}`) never blocks
    expect(
      shouldBlockOmahaCashOwnBetCheckToBet(
        { action: 'check', thinkTime: 0 },
        { action: 'bet', amount: 50.5, thinkTime: 0 },
        heroCheckSpot,
        gsTurnCheckedTo,
        {}
      )
    ).toBe(false);

    seedFastRandom(42);
    const turnDec = HorseLogic.decide(
      heroCheckSpot,
      gsTurnCheckedTo,
      'grinder',
      undefined,
      LIVE_OMAHA_CASH_OPTS
    );
    expect(turnDec.action).toBe('check');
    expect(
      horseDecisionReceiptRefusal(turnDec, 'plo4', {
        player: heroCheckSpot,
        gameState: gsTurnCheckedTo,
      })
    ).toBeNull();

    // Part B: Facing the turn check-raise all-in to 136.25 (+85.75 to call into 268.75, price = 0.2419), PLO4 bare QQ folds!
    const heroFacingJam = makeSeat(6, HERO_ID, 85.75, 50.5, cards('Qc Qh 6c 5h'));
    const oppJammed = makeSeat(2, OPP_A_ID, 0, 136.25, [], { is_all_in: true });
    const gsFacingJam: HorseGameStateV2 = {
      ...gsTurnCheckedTo,
      pot: 268.75,
      currentBet: 136.25,
      toCall: 85.75,
      players: [oppJammed, heroFacingJam],
      legalActions: ['fold', 'call', 'all_in'],
      actionHistory: [
        ...gsTurnCheckedTo.actionHistory!,
        { seat: 6, userId: HERO_ID, stage: 'turn', action: 'bet', amount: 50.5, timestamp: AT_MS },
        {
          seat: 2,
          userId: OPP_A_ID,
          stage: 'turn',
          action: 'all_in',
          amount: 136.25,
          isFullRaise: true,
          timestamp: AT_MS,
        },
      ],
    };
    const spotJam = omahaFacingBetEvSpot(heroFacingJam, gsFacingJam);
    expect(spotJam).not.toBeNull();
    expect(spotJam!.isRaise).toBe(true);
    expect(
      omahaFacingBetStructuralFoldStands(
        spotJam!,
        heroFacingJam.cards,
        gsFacingJam.communityCards,
        85.75 / (268.75 + 85.75),
        1.35,
        true
      )
    ).toBe(true);

    installHud('plo4', OPP_A_ID, 25, {
      'pf.vpip': [25, 17],
      'pf.pfr': [25, 10],
      'pf.3bet': [10, 3],
    });
    seedFastRandom(42);
    const jamReply = HorseLogic.decide(
      heroFacingJam,
      gsFacingJam,
      'grinder',
      undefined,
      LIVE_OMAHA_CASH_OPTS
    );
    expect(jamReply.action).toBe('fold');
    expect(
      horseDecisionReceiptRefusal(jamReply, 'plo4', {
        player: heroFacingJam,
        gameState: gsFacingJam,
      })
    ).toBeNull();
  });

  it('2. Fix 1B (#64170800 ord 18 & ord 19, #64170745): folds 0-club AA and 0-club AKQJT straight on 4-club PLO5 river even at 26.7% pot, and folds 99 set on 4-straight river under standalone omahaFacingBetPriorIsPeopleMeasured', () => {
    // #64170800 ord 18: 4-club river [Kc Jc 5c Qd 8c], bet 25 into 93.75 (potFrac = 0.267, price = 0.2105), 0-club AA [Ah As 3h Qh Kd]
    const sbZeroClubAA = makeSeat(1, HERO_ID, 145, 0, cards('Ah As 3h Qh Kd'));
    const hjZeroClubStraight = makeSeat(3, OPP_B_ID, 160, 0, cards('Qs Ts 9d Ad Ks'));
    const coBettor = makeSeat(4, OPP_A_ID, 180, 25, []);
    const gs4ClubRiver: HorseGameStateV2 = {
      stateSchemaVersion: 1,
      minRaise: 2,
      gameMode: 'cash',
      gameVariant: 'plo5',
      bettingStructure: 'pot_limit',
      stage: 'river',
      pot: 118.75,
      currentBet: 25,
      toCall: 25,
      smallBlind: 1,
      bigBlind: 2,
      dealerSeat: 6,
      communityCards: cards('Kc Jc 5c Qd 8c'),
      players: [sbZeroClubAA, hjZeroClubStraight, coBettor],
      legalActions: ['fold', 'call', 'raise', 'all_in'],
      actionHistory: [
        {
          seat: 3,
          userId: OPP_B_ID,
          stage: 'preflop',
          action: 'raise',
          amount: 8,
          timestamp: AT_MS,
        },
        {
          seat: 4,
          userId: OPP_A_ID,
          stage: 'preflop',
          action: 'raise',
          amount: 28,
          timestamp: AT_MS,
        },
        {
          seat: 1,
          userId: HERO_ID,
          stage: 'preflop',
          action: 'call',
          amount: 27,
          timestamp: AT_MS,
        },
        {
          seat: 3,
          userId: OPP_B_ID,
          stage: 'preflop',
          action: 'call',
          amount: 20,
          timestamp: AT_MS,
        },
        { seat: 1, userId: HERO_ID, stage: 'river', action: 'check', amount: 0, timestamp: AT_MS },
        { seat: 3, userId: OPP_B_ID, stage: 'river', action: 'check', amount: 0, timestamp: AT_MS },
        { seat: 4, userId: OPP_A_ID, stage: 'river', action: 'bet', amount: 25, timestamp: AT_MS },
      ],
    };

    const spotOrd18 = omahaFacingBetEvSpot(sbZeroClubAA, gs4ClubRiver)!;
    expect(spotOrd18.potFrac).toBeLessThan(0.3);
    expect(
      omahaFacingBetStructuralFoldStands(
        spotOrd18,
        sbZeroClubAA.cards,
        gs4ClubRiver.communityCards,
        spotOrd18.paid / (spotOrd18.winnable + spotOrd18.paid),
        1.3,
        true
      )
    ).toBe(true);
    // 0-club AKQJT straight (`cat === 5 < 6`) ALSO holds structural fold on 4-club river (#64170800 ord 19 mathematical verification)
    expect(
      omahaFacingBetStructuralFoldStands(
        spotOrd18,
        hjZeroClubStraight.cards,
        gs4ClubRiver.communityCards,
        25 / (143.75 + 25),
        1.3,
        true
      )
    ).toBe(true);

    seedFastRandom(42);
    const decOrd18 = HorseLogic.decide(
      sbZeroClubAA,
      gs4ClubRiver,
      'grinder',
      undefined,
      LIVE_OMAHA_CASH_OPTS
    );
    expect(decOrd18.action).toBe('fold');

    // #64170745: 4-straight river [7c 3d 9d 6h 8h], 99 set [Kh Qh 9c 9h Ks] (cat === 4, zero straight) facing 147.00 (100% pot) with ONLY omahaFacingBetPriorIsPeopleMeasured on (no ambient W4C global frame!)
    const btnSet99 = makeSeat(6, HERO_ID, 220, 0, cards('Kh Qh 9c 9h Ks'));
    const sbPotBettor = makeSeat(1, OPP_A_ID, 190, 147, []);
    const gs4StraightRiver: HorseGameStateV2 = {
      stateSchemaVersion: 1,
      minRaise: 2,
      gameMode: 'cash',
      gameVariant: 'plo5',
      bettingStructure: 'pot_limit',
      stage: 'river',
      pot: 294,
      currentBet: 147,
      toCall: 147,
      smallBlind: 1,
      bigBlind: 2,
      dealerSeat: 6,
      communityCards: cards('7c 3d 9d 6h 8h'),
      players: [sbPotBettor, btnSet99],
      legalActions: ['fold', 'call', 'raise', 'all_in'],
      actionHistory: [
        {
          seat: 6,
          userId: HERO_ID,
          stage: 'preflop',
          action: 'raise',
          amount: 7,
          timestamp: AT_MS,
        },
        {
          seat: 1,
          userId: OPP_A_ID,
          stage: 'preflop',
          action: 'call',
          amount: 6,
          timestamp: AT_MS,
        },
        { seat: 1, userId: OPP_A_ID, stage: 'river', action: 'bet', amount: 147, timestamp: AT_MS },
      ],
    };
    seedFastRandom(7);
    const dec745 = HorseLogic.decide(btnSet99, gs4StraightRiver, 'grinder', undefined, {
      omahaFacingBetEv: true,
      omahaFacingBetPriorIsPeopleMeasured: true,
      observeMind: false,
    });
    expect(dec745.action).toBe('fold');
  });

  it('3. Fix 1C (#64172232 & #64172315): preserves +EV turn calls with Two-Pair + Nut Flush Draw (54.4% eq) and JJ + Nut Flush Draw (45.6% eq)', () => {
    // #64172232: Turn [7s 4d Ac 8d], Hero SB [Ad 7d 8c 3d 3c] (Top & Middle Two Pair A8 + Nut Diamond Flush Draw) facing 12 into 12
    const hero2232 = makeSeat(1, HERO_ID, 180, 0, cards('Ad 7d 8c 3d 3c'));
    const opp2232 = makeSeat(6, OPP_A_ID, 180, 12, []);
    const gs2232: HorseGameStateV2 = {
      stateSchemaVersion: 1,
      minRaise: 2,
      gameMode: 'cash',
      gameVariant: 'plo5',
      bettingStructure: 'pot_limit',
      stage: 'turn',
      pot: 24,
      currentBet: 12,
      toCall: 12,
      smallBlind: 1,
      bigBlind: 2,
      dealerSeat: 6,
      communityCards: cards('7s 4d Ac 8d'),
      players: [hero2232, opp2232],
      legalActions: ['fold', 'call', 'raise', 'all_in'],
      actionHistory: [
        {
          seat: 6,
          userId: OPP_A_ID,
          stage: 'preflop',
          action: 'raise',
          amount: 6,
          timestamp: AT_MS,
        },
        { seat: 1, userId: HERO_ID, stage: 'preflop', action: 'call', amount: 5, timestamp: AT_MS },
        { seat: 1, userId: HERO_ID, stage: 'flop', action: 'check', amount: 0, timestamp: AT_MS },
        { seat: 6, userId: OPP_A_ID, stage: 'flop', action: 'check', amount: 0, timestamp: AT_MS },
        { seat: 1, userId: HERO_ID, stage: 'turn', action: 'check', amount: 0, timestamp: AT_MS },
        { seat: 6, userId: OPP_A_ID, stage: 'turn', action: 'bet', amount: 12, timestamp: AT_MS },
      ],
    };
    seedFastRandom(42);
    const dec2232 = HorseLogic.decide(hero2232, gs2232, 'grinder', undefined, LIVE_OMAHA_CASH_OPTS);
    expect(['call', 'raise']).toContain(dec2232.action);
    expect(
      horseDecisionReceiptRefusal(dec2232, 'plo5', { player: hero2232, gameState: gs2232 })
    ).toBeNull();

    // #64172315: Turn [4d 5h Td Kh], Hero BB [Jc Jh 5d 2h Ad] (JJ + Nut Diamond FD + Heart FD, e = 0.4559 vs p = 0.2591)
    const hero2315 = makeSeat(2, HERO_ID, 185, 0, cards('Jc Jh 5d 2h Ad'));
    const oppBettor2315 = makeSeat(6, OPP_A_ID, 160, 18, []);
    const oppCaller2315 = makeSeat(1, OPP_B_ID, 140, 18, []);
    const gs2315: HorseGameStateV2 = {
      stateSchemaVersion: 1,
      minRaise: 2,
      gameMode: 'cash',
      gameVariant: 'plo5',
      bettingStructure: 'pot_limit',
      stage: 'turn',
      pot: 69.5,
      currentBet: 18,
      toCall: 18,
      smallBlind: 1,
      bigBlind: 2,
      dealerSeat: 6,
      communityCards: cards('4d 5h Td Kh'),
      players: [oppCaller2315, hero2315, oppBettor2315],
      legalActions: ['fold', 'call', 'raise', 'all_in'],
      actionHistory: [
        {
          seat: 6,
          userId: OPP_A_ID,
          stage: 'preflop',
          action: 'raise',
          amount: 7,
          timestamp: AT_MS,
        },
        {
          seat: 1,
          userId: OPP_B_ID,
          stage: 'preflop',
          action: 'call',
          amount: 6,
          timestamp: AT_MS,
        },
        { seat: 2, userId: HERO_ID, stage: 'preflop', action: 'call', amount: 5, timestamp: AT_MS },
        { seat: 1, userId: OPP_B_ID, stage: 'turn', action: 'check', amount: 0, timestamp: AT_MS },
        { seat: 2, userId: HERO_ID, stage: 'turn', action: 'check', amount: 0, timestamp: AT_MS },
        { seat: 6, userId: OPP_A_ID, stage: 'turn', action: 'bet', amount: 18, timestamp: AT_MS },
        { seat: 1, userId: OPP_B_ID, stage: 'turn', action: 'call', amount: 18, timestamp: AT_MS },
      ],
    };
    const spot2315 = omahaFacingBetEvSpot(hero2315, gs2315)!;
    const verdict2315 = omahaFacingBetEvVerdict(
      spot2315,
      hero2315.cards,
      gs2315.communityCards,
      [],
      null,
      { realization: 0.72 }
    )!;
    expect(
      shouldPreserveOmahaTurnNutRedrawOrRiverSmallBetOvercall(
        spot2315,
        verdict2315,
        hero2315.cards,
        gs2315.communityCards,
        0.4559,
        LIVE_OMAHA_CASH_OPTS
      )
    ).toBe(true);
    seedFastRandom(42);
    const dec2315 = HorseLogic.decide(hero2315, gs2315, 'grinder', undefined, LIVE_OMAHA_CASH_OPTS);
    expect(dec2315.action).toBe('call');
  });

  it('4. Fix 2A & 2B (#64171387 SPR 0.68 AA): does NOT force-check AA OOP at SPR <= 1.15 AND sets realization = 1 when Villain shoves all-in on flop', () => {
    // Part A: Flop [6h Qc 2c], pot = 63, Hero BB [7s Ah Td 8c As] (170 behind), Villain BTN (43 behind -> SPR = 0.68 <= 1.15)
    const heroFlop = makeSeat(2, HERO_ID, 170, 0, cards('7s Ah Td 8c As'));
    const oppFlop = makeSeat(6, OPP_A_ID, 43, 0, []);
    const preflop3BetHistory: ActionRecord[] = [
      { seat: 6, userId: OPP_A_ID, stage: 'preflop', action: 'raise', amount: 7, timestamp: AT_MS },
      { seat: 2, userId: HERO_ID, stage: 'preflop', action: 'raise', amount: 30, timestamp: AT_MS },
      { seat: 6, userId: OPP_A_ID, stage: 'preflop', action: 'call', amount: 23, timestamp: AT_MS },
    ];
    const gsFlopFirst: HorseGameStateV2 = {
      stateSchemaVersion: 1,
      minRaise: 2,
      gameMode: 'cash',
      gameVariant: 'plo5',
      bettingStructure: 'pot_limit',
      stage: 'flop',
      pot: 63,
      currentBet: 0,
      toCall: 0,
      minRaiseTo: 2,
      maxRaiseTo: 63,
      smallBlind: 1,
      bigBlind: 2,
      dealerSeat: 6,
      communityCards: cards('6h Qc 2c'),
      players: [heroFlop, oppFlop],
      legalActions: ['check', 'bet', 'all_in'],
      actionHistory: preflop3BetHistory,
    };

    // Under live W4C, SPR 0.68 AA is exempt from forced OOP bare-overpair check (while flag-off keeps legacy spot = true)
    expect(omahaBareOverpairOopFlopSpot(heroFlop, gsFlopFirst)).toBe(true);
    expect(
      withW4cLifetimeHudActive(true, () => omahaBareOverpairOopFlopSpot(heroFlop, gsFlopFirst))
    ).toBe(false);

    // Part B: Even if Hero checked OOP and Villain shoved ALL-IN for 43 (0 behind), spot.final === true & realization === 1 -> AA CALLS!
    const oppAllIn = makeSeat(6, OPP_A_ID, 0, 43, [], { is_all_in: true });
    const gsFacingFlopAllIn: HorseGameStateV2 = {
      ...gsFlopFirst,
      pot: 106,
      currentBet: 43,
      toCall: 43,
      players: [heroFlop, oppAllIn],
      legalActions: ['fold', 'call', 'all_in'],
      actionHistory: [
        ...preflop3BetHistory,
        { seat: 2, userId: HERO_ID, stage: 'flop', action: 'check', amount: 0, timestamp: AT_MS },
        {
          seat: 6,
          userId: OPP_A_ID,
          stage: 'flop',
          action: 'all_in',
          amount: 43,
          isFullRaise: true,
          timestamp: AT_MS,
        },
      ],
    };
    const contSpot = withW4cLifetimeHudActive(true, () =>
      omahaBareOverpairFlopFacingBetSpot(heroFlop, gsFacingFlopAllIn)
    );
    expect(contSpot).not.toBeNull();
    expect(contSpot!.final).toBe(true);

    seedFastRandom(42);
    const dec1387 = HorseLogic.decide(
      heroFlop,
      gsFacingFlopAllIn,
      'grinder',
      undefined,
      LIVE_OMAHA_CASH_OPTS
    );
    expect(dec1387.action).toBe('call');
    expect(dec1387.amount).toBe(43);
    expect(
      horseDecisionReceiptRefusal(dec1387, 'plo5', {
        player: heroFlop,
        gameState: gsFacingFlopAllIn,
      })
    ).toBeNull();
  });

  it('5. Fix 2A (#64172219 SPR 0.53 KK+pair Two Pair): rescues ultra-low-SPR 3-bet-pot flop passive check into clean commitment', () => {
    const hero2219 = makeSeat(2, HERO_ID, 150, 0, cards('7c 3d 6h Kc Kh'));
    const opp2219 = makeSeat(6, OPP_A_ID, 45.16, 0, []);
    const gs2219: HorseGameStateV2 = {
      stateSchemaVersion: 1,
      minRaise: 2,
      gameMode: 'cash',
      gameVariant: 'plo5',
      bettingStructure: 'pot_limit',
      stage: 'flop',
      pot: 85,
      currentBet: 0,
      toCall: 0,
      minRaiseTo: 2,
      maxRaiseTo: 85,
      smallBlind: 1,
      bigBlind: 2,
      dealerSeat: 6,
      communityCards: cards('8s 3h Qc'),
      players: [hero2219, opp2219],
      legalActions: ['check', 'bet', 'all_in'],
      actionHistory: [
        {
          seat: 6,
          userId: OPP_A_ID,
          stage: 'preflop',
          action: 'raise',
          amount: 8,
          timestamp: AT_MS,
        },
        {
          seat: 2,
          userId: HERO_ID,
          stage: 'preflop',
          action: 'raise',
          amount: 38,
          timestamp: AT_MS,
        },
        {
          seat: 6,
          userId: OPP_A_ID,
          stage: 'preflop',
          action: 'call',
          amount: 30,
          timestamp: AT_MS,
        },
      ],
    };

    const rescued = rescueOmahaUltraLowSprThreeBetFlopCheck(
      { action: 'check', thinkTime: 0 },
      hero2219,
      gs2219,
      LIVE_OMAHA_CASH_OPTS,
      0.58,
      (d) => d
    );
    expect(['bet', 'all_in']).toContain(rescued.action);

    seedFastRandom(42);
    const dec2219 = HorseLogic.decide(hero2219, gs2219, 'grinder', undefined, LIVE_OMAHA_CASH_OPTS);
    expect(['bet', 'all_in']).toContain(dec2219.action);
    expect(
      horseDecisionReceiptRefusal(dec2219, 'plo5', { player: hero2219, gameState: gs2219 })
    ).toBeNull();
  });

  it('6. Fix 2C (#64172477 & #64172164): blocks cash turn check -> bet on un-boated AJ977 trips on As-Th-Ad-Qs AND preserves IP o.ev_bet after 3-bettor double-checks', () => {
    // #64172477: [Jd 9s 7d Ah 7h] on [As Th Ad Qs] (un-boated AJ trips on 3-broadway straight/boat turn)
    const hero2477 = makeSeat(6, HERO_ID, 157, 0, cards('Jd 9s 7d Ah 7h'));
    const opp2477 = makeSeat(2, OPP_A_ID, 157, 0, []);
    const gs2477: HorseGameStateV2 = {
      stateSchemaVersion: 1,
      minRaise: 2,
      gameMode: 'cash',
      gameVariant: 'plo5',
      bettingStructure: 'pot_limit',
      stage: 'turn',
      pot: 43,
      currentBet: 0,
      toCall: 0,
      minRaiseTo: 2,
      maxRaiseTo: 43,
      smallBlind: 1,
      bigBlind: 2,
      dealerSeat: 6,
      communityCards: cards('As Th Ad Qs'),
      players: [opp2477, hero2477],
      legalActions: ['check', 'bet', 'all_in'],
      actionHistory: [
        {
          seat: 6,
          userId: HERO_ID,
          stage: 'preflop',
          action: 'raise',
          amount: 7,
          timestamp: AT_MS,
        },
        {
          seat: 2,
          userId: OPP_A_ID,
          stage: 'preflop',
          action: 'call',
          amount: 5,
          timestamp: AT_MS,
        },
        { seat: 2, userId: OPP_A_ID, stage: 'flop', action: 'check', amount: 0, timestamp: AT_MS },
        { seat: 6, userId: HERO_ID, stage: 'flop', action: 'bet', amount: 14, timestamp: AT_MS },
        { seat: 2, userId: OPP_A_ID, stage: 'flop', action: 'call', amount: 14, timestamp: AT_MS },
        { seat: 2, userId: OPP_A_ID, stage: 'turn', action: 'check', amount: 0, timestamp: AT_MS },
      ],
    };
    expect(
      shouldBlockOmahaCashOwnBetCheckToBet(
        { action: 'check', thinkTime: 0 },
        { action: 'bet', amount: 43, thinkTime: 0 },
        hero2477,
        gs2477,
        LIVE_OMAHA_CASH_OPTS
      )
    ).toBe(true);

    // #64172164: SB 3-bettor checked [9d 3s 2s] AND checked [9c]; CO IP holds [Jh 3h As Ts Th] (TT99 overpair-two-pair)
    const hero2164 = makeSeat(4, HERO_ID, 165, 0, cards('Jh 3h As Ts Th'));
    const oppSb3Bettor = makeSeat(1, OPP_A_ID, 165, 0, []);
    const gs2164: HorseGameStateV2 = {
      stateSchemaVersion: 1,
      minRaise: 2,
      gameMode: 'cash',
      gameVariant: 'plo5',
      bettingStructure: 'pot_limit',
      stage: 'turn',
      pot: 58,
      currentBet: 0,
      toCall: 0,
      minRaiseTo: 2,
      maxRaiseTo: 58,
      smallBlind: 1,
      bigBlind: 2,
      dealerSeat: 6,
      communityCards: cards('9d 3s 2s 9c'),
      players: [oppSb3Bettor, hero2164],
      legalActions: ['check', 'bet', 'all_in'],
      actionHistory: [
        {
          seat: 4,
          userId: HERO_ID,
          stage: 'preflop',
          action: 'raise',
          amount: 7,
          timestamp: AT_MS,
        },
        {
          seat: 1,
          userId: OPP_A_ID,
          stage: 'preflop',
          action: 'raise',
          amount: 28,
          timestamp: AT_MS,
        },
        {
          seat: 4,
          userId: HERO_ID,
          stage: 'preflop',
          action: 'call',
          amount: 21,
          timestamp: AT_MS,
        },
        { seat: 1, userId: OPP_A_ID, stage: 'flop', action: 'check', amount: 0, timestamp: AT_MS },
        { seat: 4, userId: HERO_ID, stage: 'flop', action: 'check', amount: 0, timestamp: AT_MS },
        { seat: 1, userId: OPP_A_ID, stage: 'turn', action: 'check', amount: 0, timestamp: AT_MS },
      ],
    };
    expect(
      shouldPreserveOmahaCashCappedOpponentIpEvBet(
        { action: 'bet', amount: 34, thinkTime: 0 },
        { action: 'check', thinkTime: 0 },
        hero2164,
        gs2164,
        LIVE_OMAHA_CASH_OPTS,
        0.62,
        false
      )
    ).toBe(true);
  });

  it('7. Fix 3 (#64168189 & #64170296): rescues IP closing-action Trips w/ Ace kicker (e=0.825) and low-paired Nut Flush (e=0.782) to 0.46-0.54 pot thin-value bet while keeping OOP paired-river checks intact', () => {
    // #64168189: UTG IP [8c Ac 9h Ad] on [9d 3s Qh 9c Kc] after BB checked river (pot = 23.50, e = 0.825)
    const hero8189 = makeSeat(3, HERO_ID, 95, 0, cards('8c Ac 9h Ad'));
    const bbOpp8189 = makeSeat(2, OPP_A_ID, 95, 0, []);
    const gs8189: HorseGameStateV2 = {
      stateSchemaVersion: 1,
      minRaise: 1,
      gameMode: 'cash',
      gameVariant: 'plo4',
      bettingStructure: 'pot_limit',
      stage: 'river',
      pot: 24,
      currentBet: 0,
      toCall: 0,
      minRaiseTo: 1,
      maxRaiseTo: 24,
      smallBlind: 0.5,
      bigBlind: 1,
      dealerSeat: 6,
      communityCards: cards('9d 3s Qh 9c Kc'),
      players: [bbOpp8189, hero8189],
      legalActions: ['check', 'bet', 'all_in'],
      actionHistory: [
        { seat: 2, userId: OPP_A_ID, stage: 'turn', action: 'check', amount: 0, timestamp: AT_MS },
        { seat: 3, userId: HERO_ID, stage: 'turn', action: 'bet', amount: 7.5, timestamp: AT_MS },
        { seat: 2, userId: OPP_A_ID, stage: 'turn', action: 'call', amount: 7.5, timestamp: AT_MS },
        { seat: 2, userId: OPP_A_ID, stage: 'river', action: 'check', amount: 0, timestamp: AT_MS },
      ],
    };

    expect(
      ploPairedBoardRiverMustCheck({
        gameVariant: 'plo4',
        hiLo: false,
        multiBoard: false,
        board: gs8189.communityCards,
        hero: hero8189,
        toCall: 0,
        actionHistory: gs8189.actionHistory as never,
      })
    ).toBe(true);

    seedFastRandom(42);
    const dec8189 = HorseLogic.decide(hero8189, gs8189, 'grinder', undefined, LIVE_OMAHA_CASH_OPTS);
    expect(dec8189.action).toBe('bet');
    expect(dec8189.amount).toBeGreaterThanOrEqual(11);
    expect(dec8189.amount).toBeLessThanOrEqual(14);
    expect(
      horseDecisionReceiptRefusal(dec8189, 'plo4', { player: hero8189, gameState: gs8189 })
    ).toBeNull();

    // #64170296: UTG IP [Js 2c Ah Ac 4h] on [2d 3h 2s Kc 7c] (Nut Club Flush + Trips on low 2-2 pairRank <= 8, pot = 300)
    const hero0296 = makeSeat(3, HERO_ID, 200, 0, cards('Js 2c Ah Ac 4h'));
    const bbOpp0296 = makeSeat(2, OPP_A_ID, 200, 0, []);
    const thinFlush = ploPairedBoardIpMonsterThinValueBet({
      decision: { action: 'all_in', thinkTime: 0 },
      gameVariant: 'plo5',
      hiLo: false,
      multiBoard: false,
      board: cards('2d 3h 2s Kc 7c'),
      hero: hero0296,
      players: [bbOpp0296, hero0296],
      dealerSeat: 6,
      pot: 300,
      bigBlind: 2,
      toCall: 0,
      minRaiseTo: 2,
      maxRaiseTo: 200,
      legalActions: ['check', 'bet', 'all_in'],
      actionHistory: [
        { seat: 2, userId: OPP_A_ID, stage: 'turn', action: 'check', amount: 0, timestamp: AT_MS },
        { seat: 3, userId: HERO_ID, stage: 'turn', action: 'bet', amount: 90, timestamp: AT_MS },
        { seat: 2, userId: OPP_A_ID, stage: 'turn', action: 'call', amount: 90, timestamp: AT_MS },
        { seat: 2, userId: OPP_A_ID, stage: 'river', action: 'check', amount: 0, timestamp: AT_MS },
      ],
      memoEquity: 0.782,
    });
    expect(thinFlush).not.toBeNull();
    expect(thinFlush!.action).toBe('bet');
    expect(thinFlush!.amount!).toBeGreaterThanOrEqual(138);
    expect(thinFlush!.amount!).toBeLessThanOrEqual(162);

    // OOP control (#63832591): Hero acts FIRST OOP (Villain has NOT checked river) -> returns null (check stands!)
    const oopControl = ploPairedBoardIpMonsterThinValueBet({
      decision: { action: 'bet', amount: 120, thinkTime: 0 },
      gameVariant: 'plo5',
      hiLo: false,
      multiBoard: false,
      board: cards('Qh 8d Qd Ks 9h'),
      hero: makeSeat(2, HERO_ID, 360, 0, cards('5c Ah Qs As Jh')),
      players: [
        makeSeat(2, HERO_ID, 360, 0, cards('5c Ah Qs As Jh')),
        makeSeat(5, OPP_A_ID, 400, 0, []),
      ],
      dealerSeat: 5,
      pot: 183,
      bigBlind: 2,
      toCall: 0,
      actionHistory: [
        { seat: 2, userId: HERO_ID, stage: 'turn', action: 'bet', amount: 61, timestamp: AT_MS },
        { seat: 5, userId: OPP_A_ID, stage: 'turn', action: 'call', amount: 61, timestamp: AT_MS },
      ],
      memoEquity: 0.82,
    });
    expect(oopControl).toBeNull();
  });

  it('8. Fix 4 (#64171936 CO AKT62ds, #64172054 CO AQT95s, #64170273 QQJ75s): opens quality nut-Ace broadways first-in even with a wide 3-bettor behind instead of folding into vpip_floor_limp', () => {
    expect(isOmahaQualityFirstInOpenPlayable(cards('6h Tc 2c Kh Ac'), 'late')).toEqual({
      immuneToManiacTighten: true,
      forceLateFirstInOpen: true,
    });
    expect(isOmahaQualityFirstInOpenPlayable(cards('Ac Qc 5d Tc 9s'), 'late')).toEqual({
      immuneToManiacTighten: true,
      forceLateFirstInOpen: true,
    });
    expect(
      isOmahaQualityFirstInOpenPlayable(cards('7h Qh Qc 5s Jh'), 'early').immuneToManiacTighten
    ).toBe(true);

    // End-to-end HorseLogic.decide in CO on a floored PLO5 cash table with an active 27% 3-bettor on BTN:
    installHud('plo5', OPP_A_ID, 80, {
      'pf.vpip': [80, 52],
      'pf.pfr': [80, 38],
      'pf.3bet': [37, 10],
    });
    for (const holeSpec of ['6h Tc 2c Kh Ac', 'Ac Qc 5d Tc 9s']) {
      const heroCo = makeSeat(4, HERO_ID, 200, 0, cards(holeSpec));
      const btnManiac = makeSeat(6, OPP_A_ID, 240, 0, []);
      const sbSeat = makeSeat(1, OPP_B_ID, 199, 1, []);
      const bbSeat = makeSeat(2, OPP_C_ID, 198, 2, []);
      const gsOpen: HorseGameStateV2 = {
        stateSchemaVersion: 1,
        minRaise: 2,
        gameMode: 'cash',
        gameVariant: 'plo5',
        bettingStructure: 'pot_limit',
        stage: 'preflop',
        pot: 3,
        currentBet: 2,
        toCall: 2,
        minRaiseTo: 4,
        maxRaiseTo: 7,
        smallBlind: 1,
        bigBlind: 2,
        dealerSeat: 6,
        vpipFloor: 40,
        vpipWindowHands: 30,
        ownVpip: { hands: 30, vpip: 26.7 },
        communityCards: [],
        players: [sbSeat, bbSeat, heroCo, btnManiac],
        legalActions: ['fold', 'call', 'raise', 'all_in'],
        actionHistory: [],
      };
      seedFastRandom(42);
      const dec = HorseLogic.decide(heroCo, gsOpen, 'grinder', undefined, {
        ...LIVE_OMAHA_CASH_OPTS,
        vpipFloorLimpOnly: true,
        vpipFloorLimpFoldsToARaise: true,
      });
      expect(dec.action).toBe('raise');
      expect(dec.vpipFloorLimp).toBeUndefined();
    }
  });

  it('9. Fix 5A (#64171994, #64170800, #64171494, #64171769): rejects OOP cold-calls and squeeze-overcalls of 3-bets with 3-suit-clogged or single-suited/uncoordinated PLO5 hands', () => {
    installHud('plo5', OPP_A_ID, 85, {
      'pf.vpip': [85, 55],
      'pf.pfr': [85, 41],
      'pf.3bet': [40, 11],
    });
    const badOopColdCallHands = [
      '4s Kh 8c 5d Qc', // #64171994 KQ854 uncoordinated single-suit
      'Ah As 3h Qh Kd', // #64170800 3-heart flush-clogged AA cold-flat OOP 3-way
      'Ah Ks Jh 6d Qs', // #64171494 single-heart AKQJ6 cold-flat OOP 3-way
      'Jc 9d Th 9s Qh', // #64171769 single-suited QJT99 squeeze-overcall OOP
    ];
    for (const holeSpec of badOopColdCallHands) {
      const heroSb = makeSeat(1, HERO_ID, 199, 1, cards(holeSpec));
      const bbSeat = makeSeat(2, OPP_C_ID, 198, 2, []);
      const coOpener = makeSeat(4, OPP_B_ID, 193, 7, []);
      const btn3Bettor = makeSeat(6, OPP_A_ID, 212, 28, []);
      const gsCold3Bet: HorseGameStateV2 = {
        stateSchemaVersion: 1,
        minRaise: 2,
        gameMode: 'cash',
        gameVariant: 'plo5',
        bettingStructure: 'pot_limit',
        stage: 'preflop',
        pot: 38,
        currentBet: 28,
        toCall: 27,
        minRaiseTo: 49,
        maxRaiseTo: 94,
        smallBlind: 1,
        bigBlind: 2,
        dealerSeat: 6,
        communityCards: [],
        players: [heroSb, bbSeat, coOpener, btn3Bettor],
        legalActions: ['fold', 'call', 'raise', 'all_in'],
        actionHistory: [
          {
            seat: 4,
            userId: OPP_B_ID,
            stage: 'preflop',
            action: 'raise',
            amount: 7,
            timestamp: AT_MS,
          },
          {
            seat: 6,
            userId: OPP_A_ID,
            stage: 'preflop',
            action: 'raise',
            amount: 28,
            timestamp: AT_MS,
          },
        ],
      };
      seedFastRandom(42);
      const dec = HorseLogic.decide(heroSb, gsCold3Bet, 'grinder', undefined, LIVE_OMAHA_CASH_OPTS);
      expect(dec.action, holeSpec).toBe('fold');
      expect(
        horseDecisionReceiptRefusal(dec, 'plo5', { player: heroSb, gameState: gsCold3Bet })
      ).toBeNull();
    }
  });

  it('10. Fix 5B (#64172614 limp-4-bet OOP): folds [3d Jd Td Th 2h] OOP facing a 52 bb limp-4-bet even when the 4-bettor has a 26.5% 3-bet profile', () => {
    installHud('plo5', OPP_A_ID, 102, {
      'pf.vpip': [102, 66],
      'pf.pfr': [102, 49],
      'pf.3bet': [48, 13],
    });
    const heroSb = makeSeat(1, HERO_ID, 191, 9, cards('3d Jd Td Th 2h'));
    const bb3Bettor = makeSeat(2, OPP_B_ID, 175, 31, []);
    const btnLimp4Bettor = makeSeat(6, OPP_A_ID, 104, 104, []);
    const gsLimp4Bet: HorseGameStateV2 = {
      stateSchemaVersion: 1,
      minRaise: 2,
      gameMode: 'cash',
      gameVariant: 'plo5',
      bettingStructure: 'pot_limit',
      stage: 'preflop',
      pot: 144,
      currentBet: 104,
      toCall: 95,
      minRaiseTo: 181,
      maxRaiseTo: 200,
      smallBlind: 1,
      bigBlind: 2,
      dealerSeat: 6,
      communityCards: [],
      players: [heroSb, bb3Bettor, btnLimp4Bettor],
      legalActions: ['fold', 'call', 'raise', 'all_in'],
      actionHistory: [
        {
          seat: 6,
          userId: OPP_A_ID,
          stage: 'preflop',
          action: 'call',
          amount: 2,
          timestamp: AT_MS,
        },
        {
          seat: 1,
          userId: HERO_ID,
          stage: 'preflop',
          action: 'raise',
          amount: 9,
          timestamp: AT_MS,
        },
        {
          seat: 2,
          userId: OPP_B_ID,
          stage: 'preflop',
          action: 'raise',
          amount: 31,
          timestamp: AT_MS,
        },
        {
          seat: 6,
          userId: OPP_A_ID,
          stage: 'preflop',
          action: 'raise',
          amount: 104,
          timestamp: AT_MS,
        },
      ],
    };

    seedFastRandom(42);
    const dec = HorseLogic.decide(heroSb, gsLimp4Bet, 'grinder', undefined, LIVE_OMAHA_CASH_OPTS);
    expect(dec.action).toBe('fold');
    expect(
      horseDecisionReceiptRefusal(dec, 'plo5', { player: heroSb, gameState: gsLimp4Bet })
    ).toBeNull();
  });

  it('11. Fix 5C (#64167714 vs #64168022 PLO4 CO vs BTN 3-bet): NEVER folds rainbow AA93 [As 9d 3h Ac] heads-up to BTN 3-bet while folding ragged JT44ss [Tc 4c 4h Jh] OOP', () => {
    installHud('plo4', OPP_A_ID, 20, {
      'pf.vpip': [20, 14],
      'pf.pfr': [20, 8],
      'pf.3bet': [10, 3],
    });
    const buildCoVsBtn3Bet = (holeSpec: string, openAmt: number, threeBetAmt: number) => {
      const heroCo = makeSeat(4, HERO_ID, 100 - openAmt, openAmt, cards(holeSpec));
      const btn3Bettor = makeSeat(6, OPP_A_ID, 120 - threeBetAmt, threeBetAmt, []);
      const gs: HorseGameStateV2 = {
        stateSchemaVersion: 1,
        minRaise: 1,
        gameMode: 'cash',
        gameVariant: 'plo4',
        bettingStructure: 'pot_limit',
        stage: 'preflop',
        pot: openAmt + threeBetAmt + 1.5,
        currentBet: threeBetAmt,
        toCall: threeBetAmt - openAmt,
        minRaiseTo: threeBetAmt * 2 - openAmt,
        maxRaiseTo: Math.min(100, threeBetAmt * 3 + 1.5),
        smallBlind: 0.5,
        bigBlind: 1,
        dealerSeat: 6,
        communityCards: [],
        players: [
          makeSeat(1, OPP_B_ID, 99.5, 0.5, [], { is_folded: true }),
          makeSeat(2, OPP_C_ID, 99, 1, [], { is_folded: true }),
          heroCo,
          btn3Bettor,
        ],
        legalActions: ['fold', 'call', 'raise', 'all_in'],
        actionHistory: [
          {
            seat: 4,
            userId: HERO_ID,
            stage: 'preflop',
            action: 'raise',
            amount: openAmt,
            timestamp: AT_MS,
          },
          {
            seat: 6,
            userId: OPP_A_ID,
            stage: 'preflop',
            action: 'raise',
            amount: threeBetAmt,
            timestamp: AT_MS,
          },
          {
            seat: 1,
            userId: OPP_B_ID,
            stage: 'preflop',
            action: 'fold',
            amount: 0,
            timestamp: AT_MS,
          },
          {
            seat: 2,
            userId: OPP_C_ID,
            stage: 'preflop',
            action: 'fold',
            amount: 0,
            timestamp: AT_MS,
          },
        ],
      };
      return { heroCo, gs };
    };

    // #64167714: [As 9d 3h Ac] CO opened 3.50, BTN 3-bet to 14.00 -> defends (4-bet or call, NEVER fold!)
    const acesSpot = buildCoVsBtn3Bet('As 9d 3h Ac', 3.5, 14);
    expect(
      evaluateOmahaOpenerAcesFacingHeadsUpThreeBet({
        hole: acesSpot.heroCo.cards,
        raises: 2,
        callers: 0,
        heroOpened: true,
        effectiveStackBB: 100,
        potOdds: 10.5 / 29.5,
        toCallChips: 10.5,
        heroStackChips: 96.5,
        wideThreeBettor: true,
        tightThreeBettor: false,
        canRaise: true,
      })
    ).not.toBeNull();
    seedFastRandom(42);
    const decAces = HorseLogic.decide(
      acesSpot.heroCo,
      acesSpot.gs,
      'grinder',
      undefined,
      LIVE_OMAHA_CASH_OPTS
    );
    expect(['raise', 'call']).toContain(decAces.action);

    // #64168022: [Tc 4c 4h Jh] CO opened 4.50, BTN 3-bet to 18.00 -> folds OOP!
    const lowPairSpot = buildCoVsBtn3Bet('Tc 4c 4h Jh', 4.5, 18);
    expect(
      shouldBlockOmahaOopThreeBetOrFourBetCall({
        hole: lowPairSpot.heroCo.cards,
        raises: 2,
        inPosition: false,
        heroRaisedEarlier: true,
        closedAllInCall: false,
        potOdds: 13.5 / 37.5,
        toCallChips: 13.5,
        heroInvestedChips: 4.5,
        effectiveStackTotalChips: 100,
        postCallSpr: 82 / 37.5,
      })
    ).toBe(true);
    seedFastRandom(42);
    const dec44 = HorseLogic.decide(
      lowPairSpot.heroCo,
      lowPairSpot.gs,
      'grinder',
      undefined,
      LIVE_OMAHA_CASH_OPTS
    );
    expect(dec44.action).toBe('fold');
  });

  it('12. Fix 6A (#64167804, #64171607, #64171105): blends empirical small-bet raise/fold smoothly (mass = 4.0) and prohibits < 0.45 pot vulnerable-overpair micro-bets in Omaha 3-bet pots', () => {
    // 18 small bets faced: 3 raises (16.7%), 3 folds (16.7%) -> triggers smooth empirical micro-bet protection!
    installHud('plo5', OPP_A_ID, 85, {
      'f.rBet.s': [10, 2],
      't.rBet.s': [6, 1],
      'r.rBet.s': [2, 0],
      'f.fb.sm.hu': [10, 1],
      't.fb.sm.hu': [6, 1],
      'r.fb.sm.hu': [2, 1],
    });
    const blended = omahaBlendedSmallBetResponseRead(OPP_A_ID);
    expect(blended.weightedOpps).toBe(18);
    expect(blended.blendedRaiseRate).toBeGreaterThanOrEqual(0.145);
    expect(blended.blendedFoldRate).toBeLessThanOrEqual(0.29);
    expect(blended.triggersMicroBetProtection).toBe(true);

    // #64171607: 3-bet pot (40.50) on [4s 4h 5d], CO IP [6c Kh Th Kd Ah] (KK bare overpair on paired board, e = 0.529) proposing 8.00 (20% pot) -> upsizes to non-exploitable 62% pot (25) commitment size!
    const hero1607 = makeSeat(4, HERO_ID, 160, 0, cards('6c Kh Th Kd Ah'));
    const oppSb1607 = makeSeat(1, OPP_A_ID, 160, 0, []);
    const gs1607: HorseGameStateV2 = {
      stateSchemaVersion: 1,
      minRaise: 2,
      gameMode: 'cash',
      gameVariant: 'plo5',
      bettingStructure: 'pot_limit',
      stage: 'flop',
      pot: 40.5,
      currentBet: 0,
      toCall: 0,
      minRaiseTo: 2,
      maxRaiseTo: 40.5,
      smallBlind: 1,
      bigBlind: 2,
      dealerSeat: 6,
      communityCards: cards('4s 4h 5d'),
      players: [oppSb1607, hero1607],
      legalActions: ['check', 'bet', 'all_in'],
      actionHistory: [
        {
          seat: 4,
          userId: HERO_ID,
          stage: 'preflop',
          action: 'raise',
          amount: 7,
          timestamp: AT_MS,
        },
        {
          seat: 1,
          userId: OPP_A_ID,
          stage: 'preflop',
          action: 'raise',
          amount: 23,
          timestamp: AT_MS,
        },
        {
          seat: 4,
          userId: HERO_ID,
          stage: 'preflop',
          action: 'call',
          amount: 16,
          timestamp: AT_MS,
        },
        { seat: 1, userId: OPP_A_ID, stage: 'flop', action: 'check', amount: 0, timestamp: AT_MS },
      ],
    };
    const filtered1607 = applyOmahaCashThreeBetMicroBetAndSmallBetBlendFilter(
      { action: 'bet', amount: 8, thinkTime: 0 },
      hero1607,
      gs1607,
      LIVE_OMAHA_CASH_OPTS,
      0.529,
      (d) => d
    );
    expect(filtered1607.action).toBe('bet');
    expect(filtered1607.amount).toBe(25);

    // #64167804: 3-bet pot (30.50) turn [Jd 5c 3d 7h], BB OOP [Kh Ac As 3c] proposing 7.50 (25% pot micro-lead) -> checks!
    const hero7804 = makeSeat(2, HERO_ID, 85, 0, cards('Kh Ac As 3c'));
    const opp7804 = makeSeat(3, OPP_A_ID, 120, 0, []);
    const gs7804: HorseGameStateV2 = {
      stateSchemaVersion: 1,
      minRaise: 1,
      gameMode: 'cash',
      gameVariant: 'plo4',
      bettingStructure: 'pot_limit',
      stage: 'turn',
      pot: 30.5,
      currentBet: 0,
      toCall: 0,
      minRaiseTo: 1,
      maxRaiseTo: 30.5,
      smallBlind: 0.5,
      bigBlind: 1,
      dealerSeat: 6,
      communityCards: cards('Jd 5c 3d 7h'),
      players: [hero7804, opp7804],
      legalActions: ['check', 'bet', 'all_in'],
      actionHistory: [
        {
          seat: 3,
          userId: OPP_A_ID,
          stage: 'preflop',
          action: 'raise',
          amount: 3.5,
          timestamp: AT_MS,
        },
        {
          seat: 2,
          userId: HERO_ID,
          stage: 'preflop',
          action: 'raise',
          amount: 15,
          timestamp: AT_MS,
        },
        {
          seat: 3,
          userId: OPP_A_ID,
          stage: 'preflop',
          action: 'call',
          amount: 11.5,
          timestamp: AT_MS,
        },
        { seat: 2, userId: HERO_ID, stage: 'flop', action: 'check', amount: 0, timestamp: AT_MS },
        { seat: 3, userId: OPP_A_ID, stage: 'flop', action: 'check', amount: 0, timestamp: AT_MS },
      ],
    };
    const filtered7804 = applyOmahaCashThreeBetMicroBetAndSmallBetBlendFilter(
      { action: 'bet', amount: 7.5, thinkTime: 0 },
      hero7804,
      gs7804,
      LIVE_OMAHA_CASH_OPTS,
      0.51,
      (d) => d
    );
    expect(filtered7804.action).toBe('check');

    // #64171105: BTN PFR [Js 7c 4c 8s 6c] (wrap + club flush draw, e = 0.532) on [5c 9h Kd] (pot = 10) proposing 2.50 (25% pot) -> upsizes to 62% pot (6)!
    const hero1105 = makeSeat(6, HERO_ID, 190, 0, cards('Js 7c 4c 8s 6c'));
    const opp1105 = makeSeat(2, OPP_A_ID, 190, 0, []);
    const gs1105: HorseGameStateV2 = {
      stateSchemaVersion: 1,
      minRaise: 2,
      gameMode: 'cash',
      gameVariant: 'plo5',
      bettingStructure: 'pot_limit',
      stage: 'flop',
      pot: 10,
      currentBet: 0,
      toCall: 0,
      minRaiseTo: 2,
      maxRaiseTo: 10,
      smallBlind: 1,
      bigBlind: 2,
      dealerSeat: 6,
      communityCards: cards('5c 9h Kd'),
      players: [opp1105, hero1105],
      legalActions: ['check', 'bet', 'all_in'],
      actionHistory: [
        {
          seat: 6,
          userId: HERO_ID,
          stage: 'preflop',
          action: 'raise',
          amount: 5,
          timestamp: AT_MS,
        },
        {
          seat: 2,
          userId: OPP_A_ID,
          stage: 'preflop',
          action: 'call',
          amount: 3,
          timestamp: AT_MS,
        },
        { seat: 2, userId: OPP_A_ID, stage: 'flop', action: 'check', amount: 0, timestamp: AT_MS },
      ],
    };
    const filtered1105 = applyOmahaCashThreeBetMicroBetAndSmallBetBlendFilter(
      { action: 'bet', amount: 2.5, thinkTime: 0 },
      hero1105,
      gs1105,
      LIVE_OMAHA_CASH_OPTS,
      0.532,
      (d) => d
    );
    expect(filtered1105.action).toBe('bet');
    expect(filtered1105.amount).toBe(6);
  });

  it('13. Fix 6B (OpponentHudStore >= 25 dirty hands & >= 2 min checkpoint): triggers non-blocking background persist at 25 hands + 2 min without DB write churn below thresholds', async () => {
    enableBrainTelemetry();
    drainFires();
    let now = AT_MS;
    const upserts: object[][] = [];
    const stored = new Map<string, HudStoredRow>();
    const deps: OpponentHudStoreDeps = {
      now: () => now,
      read: async (userIds, family) =>
        userIds
          .map((u) => stored.get(`${family}|${u}`))
          .filter((r): r is HudStoredRow => Boolean(r)),
      recent: async () => [],
      upsert: async (rows) => {
        upserts.push(rows);
        for (const r of rows as Array<HudStoredRow & { base_rev?: number }>) {
          if (r.user_id === '#sync') continue;
          const prev = stored.get(`${r.family}|${r.user_id}`);
          stored.set(`${r.family}|${r.user_id}`, {
            ...r,
            rev: (prev?.rev ?? 0) + 1,
          });
        }
        return [];
      },
    };
    const flushMicrotasks = async (n = 16) => {
      for (let i = 0; i < n; i++) await new Promise((r) => setTimeout(r, 0));
    };
    const store = new OpponentHudStore(deps);
    store.setArmed(true);
    await flushMicrotasks();
    store.warm([HERO_ID, OPP_A_ID], 'plo5', 'sit');
    await flushMicrotasks();
    upserts.length = 0;

    const mkHand = (idx: number, atMs: number) => ({
      id: `72000000-0000-4000-8000-${String(idx).padStart(12, '0')}`,
      created_at: new Date(atMs).toISOString(),
      ended_at: new Date(atMs).toISOString(),
      game_variant: 'plo5',
      tournament_id: null,
      big_blind: 2,
      button_seat: 1,
      public_memory_domain: { version: 1, speed: 'table', ante: 'none' },
      players: [
        { seat: 1, userId: HERO_ID, stack: 200 },
        { seat: 2, userId: OPP_A_ID, stack: 200 },
      ],
      actions: [
        { seat: 1, userId: HERO_ID, stage: 'preflop', action: 'sb', amount: 1 },
        { seat: 2, userId: OPP_A_ID, stage: 'preflop', action: 'bb', amount: 2 },
        { seat: 1, userId: HERO_ID, stage: 'preflop', action: 'raise', amount: 6 },
        { seat: 2, userId: OPP_A_ID, stage: 'preflop', action: 'fold', amount: 0 },
      ],
      community_cards: [],
      showdown: [],
      winners: [{ userId: HERO_ID, amount: 8 }],
    });

    // 24 hands over 3 minutes: below HUD_DIRTY_HANDS_CHECKPOINT (25) -> 0 opportunistic DB upserts
    for (let i = 1; i <= HUD_DIRTY_HANDS_CHECKPOINT - 1; i++) {
      now += 8_000;
      expect(store.onAcceptedHand(mkHand(i, now))).toBe(2);
    }
    await flushMicrotasks();
    expect(upserts.length).toBe(0);

    // 25th hand after >= 2 minutes (192s >= 120s): triggers background dirty-hand checkpoint!
    now += 8_000;
    expect(now - AT_MS).toBeGreaterThanOrEqual(HUD_DIRTY_MIN_INTERVAL_MS);
    expect(store.onAcceptedHand(mkHand(25, now))).toBe(2);
    await flushMicrotasks();
    expect(upserts.length).toBeGreaterThanOrEqual(1);
    expect(stored.get(`plo5|${OPP_A_ID}`)?.hands).toBe(25);
    expect(store.stats().dirty).toBe(0);
    store.stop();
  });

  it('14. Fix 6B (PlayerHudFormatStore >= 25 dirty hands & >= 2 min checkpoint): persists dirty format rows opportunistically without bumping earlySaves or rewriting #sync', async () => {
    expect(PLAYER_HUD_DIRTY_HANDS_CHECKPOINT).toBe(25);
    expect(PLAYER_HUD_DIRTY_MIN_INTERVAL_MS).toBe(120_000);
    const flushMicrotasks = async (n = 16) => {
      for (let i = 0; i < n; i++) await new Promise((r) => setTimeout(r, 0));
    };
    let now = AT_MS;
    const formatUpserts: PlayerHudSaveRow[][] = [];
    const formatRows = new Map<string, PlayerHudStoredRow>();
    const pStore = new PlayerHudFormatStore({
      now: () => now,
      dirtyCheckpointHands: PLAYER_HUD_DIRTY_HANDS_CHECKPOINT,
      format: {
        read: async (keys) =>
          keys.map((k) => formatRows.get(k)).filter((r): r is PlayerHudStoredRow => Boolean(r)),
        upsert: async (rows) => {
          formatUpserts.push(rows);
          for (const r of rows) {
            formatRows.set(r.k, { k: r.k, rev: r.base_rev + 1, profile: r.profile });
          }
          return [];
        },
      },
      versus: {
        read: async () => [],
        upsert: async () => [],
      },
    });
    pStore.setArmed(true);
    pStore.warm([HERO_ID, OPP_A_ID], 'plo5', 'cash');
    await flushMicrotasks();

    for (let i = 1; i <= 25; i++) {
      now += 6_000; // 25 * 6s = 150s >= 120s
      pStore.onAcceptedHand({
        id: `73000000-0000-4000-8000-${String(i).padStart(12, '0')}`,
        created_at: new Date(now).toISOString(),
        ended_at: new Date(now).toISOString(),
        game_variant: 'plo5',
        tournament_id: null,
        big_blind: 2,
        button_seat: 1,
        players: [
          { seat: 1, userId: HERO_ID, stack: 200 },
          { seat: 2, userId: OPP_A_ID, stack: 200 },
        ],
        actions: [
          { seat: 1, userId: HERO_ID, stage: 'preflop', action: 'sb', amount: 1 },
          { seat: 2, userId: OPP_A_ID, stage: 'preflop', action: 'bb', amount: 2 },
          { seat: 1, userId: HERO_ID, stage: 'preflop', action: 'raise', amount: 6 },
          { seat: 2, userId: OPP_A_ID, stage: 'preflop', action: 'fold', amount: 0 },
        ],
        community_cards: [],
        showdown: [],
        winners: [{ userId: HERO_ID, amount: 8 }],
      });
    }
    await flushMicrotasks();
    expect(formatUpserts.length).toBeGreaterThanOrEqual(1);
    expect(pStore.stats().earlySaves).toBe(0);
    expect(formatRows.has('nlh|cash|#sync')).toBe(false);
    expect(formatRows.get(`plo5|cash|${OPP_A_ID}`)).toBeDefined();
    pStore.setArmed(false);
  });

  it('15. PLO6 6-card Omaha structural parity: enforces 4-flush/4-straight river structural fold and OOP cold-3-bet 3-suit-clog discipline across 6-card hands', () => {
    const heroPlo6 = makeSeat(1, HERO_ID, 200, 1, cards('Ah As 3h Qh Kd 7h')); // 4 hearts clogged!
    expect(
      shouldBlockOmahaOopThreeBetOrFourBetCall({
        hole: heroPlo6.cards,
        raises: 2,
        inPosition: false,
        heroRaisedEarlier: false,
        closedAllInCall: false,
        potOdds: 0.34,
        toCallChips: 27,
        heroInvestedChips: 1,
        effectiveStackTotalChips: 200,
        postCallSpr: 2.1,
      })
    ).toBe(true);

    // 4-club river facing 28% pot bet with 0-club 6-card straight: structural fold holds!
    expect(
      omahaFacingBetStructuralFoldStands(
        { street: 'river', potFrac: 0.28, isRaise: false, aggressorStreets: 1 },
        cards('Ad Ks Qh Td 9s 7d'),
        cards('Kc Jc 5c Qd 8c'),
        0.218,
        1.2,
        true
      )
    ).toBe(true);
  });

  it('16. Zero PRNG stream consumption & identity blindness across HorseOmahaCashDiscipline helpers', () => {
    const saved = saveFastRandom();
    try {
      seedFastRandom(20270102);
      const expectedNext = (() => {
        seedFastRandom(20270102);
        return fastRandom();
      })();

      seedFastRandom(20270102);
      installHud('plo5', OPP_A_ID, 60, {
        'f.rBet.s': [12, 3],
        'f.fb.sm.hu': [12, 2],
      });
      const rA = omahaBlendedSmallBetResponseRead(OPP_A_ID);
      installHud('plo5', OPP_B_ID, 60, {
        'f.rBet.s': [12, 3],
        'f.fb.sm.hu': [12, 2],
      });
      const rB = omahaBlendedSmallBetResponseRead(OPP_B_ID);
      expect(rA).toEqual(rB);

      void isOmahaQualityFirstInOpenPlayable(cards('6h Tc 2c Kh Ac'), 'late');
      void shouldBlockOmahaOopThreeBetOrFourBetCall({
        hole: cards('4s Kh 8c 5d Qc'),
        raises: 2,
        inPosition: false,
        heroRaisedEarlier: false,
        closedAllInCall: false,
        potOdds: 0.35,
        toCallChips: 27,
        heroInvestedChips: 1,
        effectiveStackTotalChips: 200,
        postCallSpr: 2.2,
      });
      expect(fastRandom()).toBe(expectedNext);
    } finally {
      restoreFastRandom(saved);
    }
  });
});
