/**
 * LAW: NLH-B3 2-CARD NLH CASH & CROSS-FORMAT POSTFLOP OOP CHOREOGRAPHY, VALUE RESCUE,
 * BOARD HAZARDS, RIVER BLOCKER HARDENING, GEOMETRIC <0.32 SPR SNAP, & LAW-8 NEAR-NUT BANDING
 * (2027-01-02, PLO-OWNER lead-29 NLH-B3).
 *
 * Registry: docs/laws.d/server-src-engine-aHoldemPostflopOopValueAndHazardDiscipline.md
 * Root-Cause Record: docs/horse-root-causes.d/holdem-postflop-oop-donks-value-cuts-and-paired-board-wipes.md
 *
 * Hardens all 4 confirmed Post-W8D NLH Cash & cross-format postflop root-cause groups uncovered
 * by NLH-A1 (Ranks #3-#7), NLH-A6 (Leaks #3, #5, #6, #7, #9), and NLH-A3 (Section 4), both
 * directly and end-to-end through `HorseLogic.decide` across 20 concrete audited hand fixtures:
 *  1. Non-Top-Pair River Self-Value-Cutting (`0.24` trigger, #63992809 75o, #64141790 AQ,
 *     #64109225 ATs), OOP Wet/Overcard Turn `0.45` 2nd/3rd-Pair Check-Down (#64141790), &
 *     `HorseRiverNoBlockerBet` `0.36` Hold'em Threshold catching 25-35% pot OOP block bets.
 *  2. Top-Card-Paired IP Value Wipe Fix (`isTopCardPairedValueEquiv` `0.45-0.52` pot cap, never
 *     wiped to `check`: #63996185 K7s, #64056200 TT, #64092617 K9o, #64124288 J8h on 3-spade
 *     K-K-J-T-3) & Turn/River IP Value Rescue (`Two-Pair+` Turn IP `0.68` floor + `<0.35` pot
 *     upsize to `0.58-0.70` pot #64022052 As7s; Turn IP `Overpair/TPTK/TPGK` `0.52-0.64` pot
 *     rescue; relaxed `6c` HU IP river `0.45-0.55` pot thin-value rescue at `eq >= 0.66` whenever
 *     `!oppRaisedPriorPostflopStreet`, including low-paired boards #64049472 & barreled turns #63992998).
 *  3. W5B 4a OOP Donk-Bet Veto Into Prior-Street Aggressor/3-Bettor (#64158335 Ah9d, #64065821
 *     5c4c) & 3-Flush/Multiway OOP Two-Pair Veto (#64148365), Completed 3-Flush River Set/Two-Pair
 *     `0.42-0.52` Pot Opening Cap (#64007039 44), & Paired-Board Non-Boat (`cat < 7`) River Raise
 *     Flat-Call Cap (#64101275 AcTc flush vs full house).
 *  4. Board-Hazard Stack-Offs (`#64153782` 3-flush 2-pair vs uncapped 182% all-in overbet,
 *     `#64005115` 4-straight 48.6% 3-barrel vs bottom set, `#64086556` non-top 2-pair vs >=75%
 *     turn barrel & 3-bet jam, `#64066871` 2nd-pair turn bet-raised call-off), Multiway `>=10bb`
 *     0-Out Air Peel Fold at `0.09 < potOdds <= 0.15` (`#64053224` KdJd), OOP/MW `0.32` Turn
 *     Weak-Pair & OOP River 3rd-Pair 3-Barrel Contraction (`#64161478`), OOP Wet-Flop Check-Range
 *     Protection (`<6`-out air check + deterministic `~30%` combo-hash trap-check of Overpair/TPTK/Sets
 *     with ZERO `fastRandom()`), Double-Paired Ace-Board Guaranteed Chop Fix (`#64155524` 98o on
 *     4d-4c-6h-Ac-6d), Turn `<0.32` Post-Bet River-SPR Geometric/All-In Snap (`#64023319` AsAh),
 *     & `HorseCrossGameNutSizeParity` `[0.70, 0.92)`-effStack Tournament + NLH Near-Nut `cat >= 6`
 *     Full House / Nut Flush `[0.80, 0.95]` Deterministic Banding.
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
import {
  crossGameNutSizeBand,
  hasCrossGamePostflopNutClass,
  hasHoldemCurrentNuts,
  hasHoldemCurrentNutsOrNearNutMonster,
  TOURNAMENT_NUT_BAND_MAX_EFFECTIVE_STACK_FRAC,
} from './HorseCrossGameNutSizeParity.js';
import { saveFastRandom, seedFastRandom, variantInfo } from './HorseEval.js';
import {
  applyHoldemPostflopDiscipline,
  classifyHoldemPostflopHand,
  NLH_RIVER_NON_TOP_PAIR_OPEN_TRIGGER_FRAC,
  NLH_TURN_OOP_MW_WEAK_PAIR_MIN_POT_FRAC,
  NLH_TURN_POST_BET_MIN_RIVER_SPR,
  parseHoldemCashPostflopSpot,
  shouldWithholdHoldemCashManiacCallDown,
} from './HorseHoldemPostflopDiscipline.js';
import { HorseLogic, type HorseDecideOpts, type HorseGameStateV2 } from './HorseLogic.js';
import { HorseMind } from './HorseMind.js';
import { omahaValueSizeBandHolds, omahaValueSizeStamped } from './HorseOmahaValueSizeBand.js';
import {
  RIVER_NO_BLOCKER_BET_MIN_SHARE,
  riverNoBlockerBetSpot,
  riverNoBlockerBetVerdict,
} from './HorseRiverNoBlockerBet.js';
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
const cards = (spec: string): Card[] =>
  spec
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .map((tok) => ({ rank: tok[0] as CardRank, suit: SUITS[tok[1]!]! }));

const AT_MS = 1_801_200_000_000;
const HERO_ID = 'b3000000-0000-4000-8000-000000000001';
const OPP_1_ID = 'b3000000-0000-4000-8000-000000000002';
const OPP_2_ID = 'b3000000-0000-4000-8000-000000000003';
const OPP_3_ID = 'b3000000-0000-4000-8000-000000000004';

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
  const bb = params.bigBlind ?? 1;
  const variant = params.gameVariant ?? 'nlh';
  const isTourney = params.gameMode === 'tournament';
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
    asset: isTourney ? 'tournament' : 'chips',
    chipUnit: isTourney ? 1 : 0.01,
    gameVariant: variant,
    gameMode: params.gameMode ?? 'cash',
    format: isTourney ? 'mtt' : 'cash',
    bettingStructure: variant === 'nlh' ? 'no_limit' : 'pot_limit',
    wagersCapped: false,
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

function decideE2e(
  hero: SeatPlayer,
  gs: HorseGameStateV2,
  opts: Partial<HorseDecideOpts> = LIVE_OPTS,
  seed = 20270102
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
  expect(
    horseDecisionReceiptRefusal(d, (gs.gameVariant ?? 'nlh') as GameVariant, {
      player: snapHero,
      gameState: snapGs,
    })
  ).toBeNull();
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

beforeAll(() => {
  enableBrainTelemetry();
});

afterEach(() => {
  clearDecisionHud();
  HorseMind.setDecisionScope(null);
  HorseMind.reset();
});

describe('LAW: NLH-B3 Cash & Cross-Format Postflop OOP Choreography, Value Rescue, Board Hazards & River Blocker Hardening', () => {
  describe('1. Non-Top-Pair River Self-Value-Cutting (0.24 trigger), OOP Wet/Overcard Turn 0.45 Check-Down, & HorseRiverNoBlockerBet 0.36 Holdem Threshold', () => {
    it('checks down 25-33% block bets & 52-68% o.strong_bet river non-top-pair value-cuts (#63992809 75o, #64141790 AQ, #64109225 ATs) and OOP wet/overcard 2nd-pair turns >=0.45 pot (#64141790)', () => {
      expect(NLH_RIVER_NON_TOP_PAIR_OPEN_TRIGGER_FRAC).toBe(0.24);

      // Hand #63992809: BTN IP holds 5d 7c (3rd pair 5s) on 2c 9d 6s 5c 3c proposing 24.16bb into 37.8bb (63.9% pot o.strong_bet) -> checks!
      const hero75o = makeSeat(2, HERO_ID, 85, 0, cards('5d 7c'), { totalInvested: 18.4 });
      const oppHu = makeSeat(1, OPP_1_ID, 85, 0, [], { totalInvested: 18.4 });
      const gs63992809 = makePostflopState({
        street: 'river',
        board: cards('2c 9d 6s 5c 3c'),
        hero: hero75o,
        opponents: [oppHu],
        pot: 37.8,
        toCall: 0,
        currentBet: 0,
        dealerSeat: 2,
      });
      expect(
        applyHoldemPostflopDiscipline(
          { action: 'bet', amount: 24.16, thinkTime: 0 },
          hero75o,
          gs63992809,
          NLH_VI,
          LIVE_OPTS,
          legalizeFor(hero75o, gs63992809)
        ).action
      ).toBe('check');
      expect(decideE2e(hero75o, gs63992809).action).toBe('check');

      // Hand #64141790 (Turn + River OOP): HJ OOP holds Qh Ad on Turn Qd 7h Th Kc (King overcard + wet two-tone!)
      // proposing 32.6bb into 58.8bb (55.4% pot >= 0.45) -> checks OOP! And on River Qd 7h Th Kc 6c proposing
      // 30.7bb into 124bb (24.8% pot o.medium_river_block_bet) -> checks OOP!
      const heroAqOop = makeSeat(1, HERO_ID, 170, 0, cards('Qh Ad'), { totalInvested: 26.5 });
      const oppCoIp = makeSeat(2, OPP_1_ID, 170, 0, [], { totalInvested: 26.5 });
      const gs64141790Turn = makePostflopState({
        street: 'turn',
        board: cards('Qd 7h Th Kc'),
        hero: heroAqOop,
        opponents: [oppCoIp],
        pot: 58.8,
        toCall: 0,
        currentBet: 0,
        dealerSeat: 2, // Seat 1 is OOP!
      });
      expect(
        applyHoldemPostflopDiscipline(
          { action: 'bet', amount: 32.6, thinkTime: 0 },
          heroAqOop,
          gs64141790Turn,
          NLH_VI,
          LIVE_OPTS,
          legalizeFor(heroAqOop, gs64141790Turn)
        ).action
      ).toBe('check');

      const gs64141790River = makePostflopState({
        street: 'river',
        board: cards('Qd 7h Th Kc 6c'),
        hero: heroAqOop,
        opponents: [oppCoIp],
        pot: 124,
        toCall: 0,
        currentBet: 0,
        dealerSeat: 2,
      });
      expect(
        applyHoldemPostflopDiscipline(
          { action: 'bet', amount: 30.7, thinkTime: 0 },
          heroAqOop,
          gs64141790River,
          NLH_VI,
          LIVE_OPTS,
          legalizeFor(heroAqOop, gs64141790River)
        ).action
      ).toBe('check');
      expect(decideE2e(heroAqOop, gs64141790River).action).toBe('check');

      // Hand #64109225: SB OOP holds Ts As (2nd pair Tens after Qc river overcard) on 2s Th 3h 4s Qc
      // proposing 38.2bb into 71.4bb (53.5% pot o.strong_bet) -> checks!
      const heroAtOop = makeSeat(1, HERO_ID, 140, 0, cards('Ts As'), { totalInvested: 35.2 });
      const gs64109225 = makePostflopState({
        street: 'river',
        board: cards('2s Th 3h 4s Qc'),
        hero: heroAtOop,
        opponents: [oppCoIp],
        pot: 71.4,
        toCall: 0,
        currentBet: 0,
        dealerSeat: 2,
      });
      expect(
        applyHoldemPostflopDiscipline(
          { action: 'bet', amount: 38.2, thinkTime: 0 },
          heroAtOop,
          gs64109225,
          NLH_VI,
          LIVE_OPTS,
          legalizeFor(heroAtOop, gs64109225)
        ).action
      ).toBe('check');
    });

    it('raises HorseRiverNoBlockerBet Holdem threshold from 0.25 to 0.36 so 25-35% pot Holdem river blocker bets are caught', () => {
      expect(RIVER_NO_BLOCKER_BET_MIN_SHARE.holdem).toBe(0.36);
      expect(RIVER_NO_BLOCKER_BET_MIN_SHARE.omaha).toBe(0.4);

      const heroWeak = makeSeat(1, HERO_ID, 200, 0, cards('Qh Ad'));
      const oppIp = makeSeat(2, OPP_1_ID, 200, 0, []);
      const gsRiver = makePostflopState({
        street: 'river',
        board: cards('Qd 7h Th Kc 6c'),
        hero: heroWeak,
        opponents: [oppIp],
        pot: 100,
        toCall: 0,
        currentBet: 0,
        dealerSeat: 2,
      });

      for (const blockAmt of [25, 30, 33, 35]) {
        const spot = riverNoBlockerBetSpot(
          { action: 'bet', amount: blockAmt, thinkTime: 0 },
          heroWeak,
          gsRiver
        );
        expect(spot, `amount=${blockAmt}`).not.toBeNull();
        expect(spot!.threshold).toBe(0.36);
        const verdict = riverNoBlockerBetVerdict(
          { action: 'bet', amount: blockAmt, thinkTime: 0 },
          heroWeak,
          gsRiver,
          null
        );
        expect(verdict.changed).toBe('checked');
        expect(verdict.decision.action).toBe('check');
      }
      // >= 36% pot is not a blocker bet:
      expect(
        riverNoBlockerBetSpot({ action: 'bet', amount: 36, thinkTime: 0 }, heroWeak, gsRiver)
      ).toBeNull();
    });
  });

  describe('2. Top-Card-Paired IP Value Wipe Bug (#63996185, #64056200, #64092617, #64124288) & Turn/River IP Value Rescue', () => {
    it('recognizes top-unpaired-rank Two-Pair & over-second-rank Pocket Pairs on top-card-paired boards as Top-Pair-Equivalent IP, capping >0.65 bets to 0.45-0.52 pot instead of wiping to check', () => {
      const topPairedFixtures = [
        // #63996185: Kh 7h on 7c Qd 3h Qs 4c (Q-Q-7-7-K)
        { hole: 'Kh 7h', board: '7c Qd 3h Qs 4c', pot: 27.74 },
        // #64056200: Td Tc on Qd 6h 8s Qc 2s (Q-Q-T-T)
        { hole: 'Td Tc', board: 'Qd 6h 8s Qc 2s', pot: 18.0 },
        // #64092617: Ks 9c on 2h Qh Qs 9d 4s (Q-Q-9-9-K)
        { hole: 'Ks 9c', board: '2h Qh Qs 9d 4s', pot: 24.0 },
        // #64124288: 8h Jh on 3-spade Ts Kd Ks 3d Js (K-K-J-J-T)
        { hole: '8h Jh', board: 'Ts Kd Ks 3d Js', pot: 30.0 },
      ] as const;

      for (const fx of topPairedFixtures) {
        const heroIp = makeSeat(2, HERO_ID, 150, 0, cards(fx.hole));
        const oppOop = makeSeat(1, OPP_1_ID, 150, 0, []);
        const gs = makePostflopState({
          street: 'river',
          board: cards(fx.board),
          hero: heroIp,
          opponents: [oppOop],
          pot: fx.pot,
          toCall: 0,
          currentBet: 0,
          dealerSeat: 2,
          bigBlind: 0.5,
        });
        const cls = classifyHoldemPostflopHand(
          [heroIp.cards[0]!, heroIp.cards[1]!],
          gs.communityCards,
          [],
          NLH_VI
        );
        expect(cls.isTopCardPairedValueEquiv, fx.hole).toBe(true);

        // Oversized >0.65 pot o.monster_bet (e.g. 80% pot) caps to 0.45-0.52 pot IP, NEVER wiped to check!
        const capped = applyHoldemPostflopDiscipline(
          { action: 'bet', amount: Math.round(fx.pot * 80) / 100, thinkTime: 0 },
          heroIp,
          gs,
          NLH_VI,
          LIVE_OPTS,
          legalizeFor(heroIp, gs)
        );
        expect(capped.action, fx.hole).toBe('bet');
        expect(capped.amount!, fx.hole).toBeGreaterThanOrEqual(fx.pot * 0.45 - 0.02);
        expect(capped.amount!, fx.hole).toBeLessThanOrEqual(fx.pot * 0.52 + 0.02);
      }
    });

    it('rescues & upsizes Turn IP Two-Pair+ (0.68 floor, <0.35 -> 0.58-0.70 pot #64022052), rescues Turn IP Overpair/TPTK/TPGK (0.52-0.64 pot), and relaxes 6c HU IP river thin value (eq >= 0.66, 0.45-0.55 pot #64049472 & #63992998)', () => {
      // 1. Hand #64022052: As 7s Top-Two on Turn Ah 9c 7d 4h IP proposing tiny 28% pot o.gto_mix_bet_small ($11.2 into $40) -> upsized to 0.58-0.70 pot!
      const heroAs7s = makeSeat(2, HERO_ID, 180, 0, cards('As 7s'));
      const oppOop = makeSeat(1, OPP_1_ID, 180, 0, []);
      const gsTurnTopTwo = makePostflopState({
        street: 'turn',
        board: cards('Ah 9c 7d 4h'),
        hero: heroAs7s,
        opponents: [oppOop],
        pot: 40,
        toCall: 0,
        currentBet: 0,
        dealerSeat: 2,
      });
      const upsized2p = applyHoldemPostflopDiscipline(
        { action: 'bet', amount: 11.2, thinkTime: 0 },
        heroAs7s,
        gsTurnTopTwo,
        NLH_VI,
        LIVE_OPTS,
        legalizeFor(heroAs7s, gsTurnTopTwo)
      );
      expect(upsized2p.action).toBe('bet');
      expect(upsized2p.amount!).toBeGreaterThanOrEqual(40 * 0.58 - 0.02);
      expect(upsized2p.amount!).toBeLessThanOrEqual(40 * 0.7 + 0.02);

      // 2. Turn IP Overpair (`Jc Jd` on `9s 6c 4d 2h`) & TPGK (`Kh Qd` on `Ks 8c 4d 2h`) rescue `o.gto_mix_check` -> 0.52-0.64 pot!
      for (const [holeSpec, boardSpec] of [
        ['Jc Jd', '9s 6c 4d 2h'],
        ['Kh Qd', 'Ks 8c 4d 2h'],
      ] as const) {
        const heroTurnIp = makeSeat(2, HERO_ID, 180, 0, cards(holeSpec));
        const gsTurnIp = makePostflopState({
          street: 'turn',
          board: cards(boardSpec),
          hero: heroTurnIp,
          opponents: [oppOop],
          pot: 30,
          toCall: 0,
          currentBet: 0,
          dealerSeat: 2,
        });
        const rescuedTurn = applyHoldemPostflopDiscipline(
          { action: 'check', thinkTime: 0 },
          heroTurnIp,
          gsTurnIp,
          NLH_VI,
          LIVE_OPTS,
          legalizeFor(heroTurnIp, gsTurnIp)
        );
        expect(rescuedTurn.action, holeSpec).toBe('bet');
        expect(rescuedTurn.amount!, holeSpec).toBeGreaterThanOrEqual(30 * 0.52 - 0.02);
        expect(rescuedTurn.amount!, holeSpec).toBeLessThanOrEqual(30 * 0.64 + 0.02);
        expect(decideE2e(heroTurnIp, gsTurnIp).action, holeSpec).toBe('bet');
      }

      // 3. Relaxed 6c HU IP River Thin-Value Rescue (`eq >= 0.66`, `0.45-0.55` pot) even when turn had a bet-call
      // (!oppRaisedPriorPostflopStreet) AND on low-paired boards (#64049472 AcQd on 5c Jc 5h Ah 4s, #63992998 AhJd on 9c Ac 5c 6s 3d):
      const turnBetCalledHist: ActionRecord[] = [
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
          action: 'bet',
          amount: 8,
          timestamp: AT_MS - 10_000,
        },
        {
          seat: 1,
          userId: OPP_1_ID,
          stage: 'turn',
          action: 'call',
          amount: 8,
          timestamp: AT_MS - 9_000,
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

      for (const [holeSpec, boardSpec, potSize] of [
        ['Ac Qd', '5c Jc 5h Ah 4s', 48.3], // #64049472 low-paired board
        ['Ah Jd', '9c Ac 5c 6s 3d', 24.1], // #63992998 barreled turn, river checked to IP
      ] as const) {
        const heroRivIp = makeSeat(2, HERO_ID, 160, 0, cards(holeSpec));
        const gsRivIp = makePostflopState({
          street: 'river',
          board: cards(boardSpec),
          hero: heroRivIp,
          opponents: [oppOop],
          pot: potSize,
          toCall: 0,
          currentBet: 0,
          dealerSeat: 2,
          actionHistory: turnBetCalledHist,
        });
        const rescuedRiv = applyHoldemPostflopDiscipline(
          { action: 'check', thinkTime: 0 },
          heroRivIp,
          gsRivIp,
          NLH_VI,
          LIVE_OPTS,
          legalizeFor(heroRivIp, gsRivIp)
        );
        expect(rescuedRiv.action, holeSpec).toBe('bet');
        expect(rescuedRiv.amount!, holeSpec).toBeGreaterThanOrEqual(potSize * 0.45 - 0.02);
        expect(rescuedRiv.amount!, holeSpec).toBeLessThanOrEqual(potSize * 0.55 + 0.02);
        expect(decideE2e(heroRivIp, gsRivIp).action, holeSpec).toBe('bet');
      }
    });
  });

  describe('3. W5B 4a OOP Donk-Bet Into Turn Aggressor/3-Bettor Veto (#64158335, #64065821), Completed 3-Flush River Set Cap (#64007039), & Paired-Board Non-Boat River 3-Bet Jam Cap (#64101275)', () => {
    it('forbids W5B 4a OOP river check->bet donks into prior-street aggressors/3-bettors below Full House+ (#64158335, #64065821) and OOP 3-flush/multiway bottom Two-Pair (#64148365)', () => {
      // Hand #64158335: Villain bet 1.2bb on turn Kh 6c 9c 9h, Hero OOP raised to 26.5bb, Villain 3-bet to 50.6bb, Hero called.
      // On River Ts, Hero holds Ah 9d (trips 9s, cat === 4 < 7) OOP -> MUST stay check (never donk 104bb into turn 3-bettor)!
      const turn3BetHist: ActionRecord[] = [
        {
          seat: 2,
          userId: OPP_1_ID,
          stage: 'turn',
          action: 'bet',
          amount: 1.2,
          timestamp: AT_MS - 15_000,
        },
        {
          seat: 1,
          userId: HERO_ID,
          stage: 'turn',
          action: 'raise',
          amount: 26.5,
          isFullRaise: true,
          timestamp: AT_MS - 12_000,
        },
        {
          seat: 2,
          userId: OPP_1_ID,
          stage: 'turn',
          action: 'raise',
          amount: 50.6,
          isFullRaise: true,
          timestamp: AT_MS - 9_000,
        },
        {
          seat: 1,
          userId: HERO_ID,
          stage: 'turn',
          action: 'call',
          amount: 24.1,
          timestamp: AT_MS - 7_000,
        },
      ] as ActionRecord[];
      const heroTripsOop = makeSeat(1, HERO_ID, 150, 0, cards('Ah 9d'));
      const oppTurn3Bettor = makeSeat(2, OPP_1_ID, 120, 0, []);
      const gs64158335 = makePostflopState({
        street: 'river',
        board: cards('Kh 6c 9c 9h Ts'),
        hero: heroTripsOop,
        opponents: [oppTurn3Bettor],
        pot: 136.8,
        toCall: 0,
        currentBet: 0,
        dealerSeat: 2,
        actionHistory: turn3BetHist,
      });
      expect(
        parseHoldemCashPostflopSpot(heroTripsOop, gs64158335, NLH_VI, LIVE_OPTS)
          ?.oppWasPriorStreetAggressor
      ).toBe(true);
      expect(
        applyHoldemPostflopDiscipline(
          { action: 'check', thinkTime: 0 },
          heroTripsOop,
          gs64158335,
          NLH_VI,
          LIVE_OPTS,
          legalizeFor(heroTripsOop, gs64158335)
        ).action
      ).toBe('check');

      // Positive control: Non-underfull Full House+ (`Ks 9d` making `9-9-9-K-K` boat, `cat === 7`) STILL converts check -> bet!
      const heroBoatOop = makeSeat(1, HERO_ID, 150, 0, cards('Ks 9d'));
      const gsBoatOop = makePostflopState({
        street: 'river',
        board: cards('Kh 6c 9c 9h Ts'),
        hero: heroBoatOop,
        opponents: [oppTurn3Bettor],
        pot: 136.8,
        toCall: 0,
        currentBet: 0,
        dealerSeat: 2,
        actionHistory: turn3BetHist,
      });
      expect(
        applyHoldemPostflopDiscipline(
          { action: 'check', thinkTime: 0 },
          heroBoatOop,
          gsBoatOop,
          NLH_VI,
          LIVE_OPTS,
          legalizeFor(heroBoatOop, gsBoatOop)
        ).action
      ).toBe('bet');

      // Hand #64065821: 3-way OOP bottom Two-Pair (`5c 4c` on `6c Jc Qs 5h 4s`) after Villain bet turn -> stays check!
      const heroBottom2pMw = makeSeat(1, HERO_ID, 140, 0, cards('5c 4c'));
      const gs64065821 = makePostflopState({
        street: 'river',
        board: cards('6c Jc Qs 5h 4s'),
        hero: heroBottom2pMw,
        opponents: [makeSeat(2, OPP_1_ID, 140, 0, []), makeSeat(3, OPP_2_ID, 140, 0, [])],
        pot: 152.1,
        toCall: 0,
        currentBet: 0,
        dealerSeat: 3,
        actionHistory: [
          {
            seat: 1,
            userId: HERO_ID,
            stage: 'turn',
            action: 'check',
            amount: 0,
            timestamp: AT_MS - 12_000,
          },
          {
            seat: 2,
            userId: OPP_1_ID,
            stage: 'turn',
            action: 'bet',
            amount: 29.2,
            timestamp: AT_MS - 10_000,
          },
          {
            seat: 3,
            userId: OPP_2_ID,
            stage: 'turn',
            action: 'call',
            amount: 29.2,
            timestamp: AT_MS - 9_000,
          },
          {
            seat: 1,
            userId: HERO_ID,
            stage: 'turn',
            action: 'call',
            amount: 29.2,
            timestamp: AT_MS - 8_000,
          },
        ] as ActionRecord[],
      });
      expect(
        applyHoldemPostflopDiscipline(
          { action: 'check', thinkTime: 0 },
          heroBottom2pMw,
          gs64065821,
          NLH_VI,
          LIVE_OPTS,
          legalizeFor(heroBottom2pMw, gs64065821)
        ).action
      ).toBe('check');

      // Hand #64148365: OOP Two-Pair (`Kh 2d`) on completed 3-club river `9d Kc Qc 5d 2c` -> stays check!
      const hero2p3FlushOop = makeSeat(1, HERO_ID, 120, 0, cards('Kh 2d'));
      const gs64148365 = makePostflopState({
        street: 'river',
        board: cards('9d Kc Qc 5d 2c'),
        hero: hero2p3FlushOop,
        opponents: [oppTurn3Bettor],
        pot: 24,
        toCall: 0,
        currentBet: 0,
        dealerSeat: 2,
      });
      expect(
        applyHoldemPostflopDiscipline(
          { action: 'check', thinkTime: 0 },
          hero2p3FlushOop,
          gs64148365,
          NLH_VI,
          LIVE_OPTS,
          legalizeFor(hero2p3FlushOop, gs64148365)
        ).action
      ).toBe('check');
    });

    it('caps Two-Pair / Set opening bets on completed 3-flush rivers to 0.42-0.52 pot (#64007039) and caps paired-board cat < 7 facing a river raise to call (#64101275)', () => {
      // Hand #64007039 ($1/$2 NLH): `4s 4d` bottom set proposing 122% pot (`$142` = 71bb into `$116.40` = 58.2bb)
      // `o.monster_bet` on completed 3-club river `3s Ts 9c 4c 6c` -> caps to 0.42-0.52 pot!
      const heroSet3Flush = makeSeat(2, HERO_ID, 198, 0, cards('4s 4d'));
      const oppOop = makeSeat(1, OPP_1_ID, 240, 0, []);
      const gs64007039 = makePostflopState({
        street: 'river',
        board: cards('3s Ts 9c 4c 6c'),
        hero: heroSet3Flush,
        opponents: [oppOop],
        pot: 116.4,
        toCall: 0,
        currentBet: 0,
        dealerSeat: 2,
        bigBlind: 2,
      });
      const cappedSet = applyHoldemPostflopDiscipline(
        { action: 'bet', amount: 142, thinkTime: 0 },
        heroSet3Flush,
        gs64007039,
        NLH_VI,
        LIVE_OPTS,
        legalizeFor(heroSet3Flush, gs64007039)
      );
      expect(cappedSet.action).toBe('bet');
      expect(cappedSet.amount!).toBeGreaterThanOrEqual(116.4 * 0.42 - 0.5);
      expect(cappedSet.amount!).toBeLessThanOrEqual(116.4 * 0.52 + 0.5);

      // Hand #64101275: Paired river `7c Kd Kh Jc 9c`, Opp1 leads 12.5bb, Opp2 raises to 57.8bb (`streetWagers = 2`),
      // Hero BTN holds `Ac Tc` Nut Flush (`cat === 6 < 7`) proposing 171.6bb 3-bet jam -> caps to `call`!
      const heroFlushPaired = makeSeat(3, HERO_ID, 171.6, 0, cards('Ac Tc'), { totalInvested: 15 });
      const oppLead = makeSeat(1, OPP_1_ID, 140, 12.5, [], { totalInvested: 27.5 });
      const oppRaiser = makeSeat(2, OPP_2_ID, 130, 57.8, [], { totalInvested: 72.8 });
      const gs64101275 = makePostflopState({
        street: 'river',
        board: cards('7c Kd Kh Jc 9c'),
        hero: heroFlushPaired,
        opponents: [oppLead, oppRaiser],
        pot: 115.3, // $45 prior + 12.5 + 57.8
        toCall: 57.8,
        currentBet: 57.8,
        dealerSeat: 3,
        actionHistory: [
          {
            seat: 1,
            userId: OPP_1_ID,
            stage: 'river',
            action: 'bet',
            amount: 12.5,
            timestamp: AT_MS - 7_000,
          },
          {
            seat: 2,
            userId: OPP_2_ID,
            stage: 'river',
            action: 'raise',
            amount: 57.8,
            isFullRaise: true,
            timestamp: AT_MS - 4_000,
          },
        ] as ActionRecord[],
      });
      const cappedFlushCall = applyHoldemPostflopDiscipline(
        { action: 'all_in', thinkTime: 0 },
        heroFlushPaired,
        gs64101275,
        NLH_VI,
        LIVE_OPTS,
        legalizeFor(heroFlushPaired, gs64101275)
      );
      expect(cappedFlushCall.action).toBe('call');
      expect(cappedFlushCall.amount).toBe(57.8);
      expect(decideE2e(heroFlushPaired, gs64101275).action).not.toBe('all_in');
      expect(decideE2e(heroFlushPaired, gs64101275).action).not.toBe('raise');
    });
  });

  describe('4. Board-Hazard Stack-Offs (#64153782, #64005115, #64066871, #64086556), Multiway 0-Out Peels (#64053224), OOP Wet-Flop Protection, Ace-Board Chop (#64155524), <0.32 SPR Snap (#64023319), & Near-Nut Banding', () => {
    it('folds 3-flush non-nut Two-Pair vs uncapped 182% all-in river overbet (#64153782) and folds 4-straight beaten bottom set vs 48.6% 3-barrel (#64005115)', () => {
      // Hand #64153782: LJ (`Kd Qs`, 115.2bb stack remaining) on 3-heart river `4d 3h Qh Kh 8s`, potBeforeBet = 108.9bb,
      // BB jams 198.4bb (182.2% pot uncapped; Hero capped toCall = 115.2bb = 105.8% pot) -> folds!
      const heroKq3Flush = makeSeat(2, HERO_ID, 115.2, 0, cards('Kd Qs'), { totalInvested: 53.2 });
      const opp3FlushJammer = makeSeat(1, OPP_1_ID, 0, 198.4, [], {
        is_all_in: true,
        totalInvested: 251.6,
      });
      const gs64153782 = makePostflopState({
        street: 'river',
        board: cards('4d 3h Qh Kh 8s'),
        hero: heroKq3Flush,
        opponents: [opp3FlushJammer],
        pot: 224.1, // contestable pot: 108.9 + 115.2
        toCall: 115.2, // pre-clamped to Hero's remaining stack!
        currentBet: 198.4,
        dealerSeat: 2,
        legalActions: ['fold', 'all_in'],
        actionHistory: [
          {
            seat: 1,
            userId: OPP_1_ID,
            stage: 'flop',
            action: 'bet',
            amount: 12.1,
            timestamp: AT_MS - 22_000,
          },
          {
            seat: 2,
            userId: HERO_ID,
            stage: 'flop',
            action: 'call',
            amount: 12.1,
            timestamp: AT_MS - 20_000,
          },
          {
            seat: 1,
            userId: OPP_1_ID,
            stage: 'turn',
            action: 'bet',
            amount: 36.3,
            timestamp: AT_MS - 12_000,
          },
          {
            seat: 2,
            userId: HERO_ID,
            stage: 'turn',
            action: 'call',
            amount: 36.3,
            timestamp: AT_MS - 10_000,
          },
          {
            seat: 1,
            userId: OPP_1_ID,
            stage: 'river',
            action: 'all_in',
            amount: 198.4,
            isFullRaise: true,
            timestamp: AT_MS - 4_000,
          },
        ] as ActionRecord[],
      });
      const parsed64153782 = parseHoldemCashPostflopSpot(
        heroKq3Flush,
        gs64153782,
        NLH_VI,
        LIVE_OPTS
      )!;
      expect(parsed64153782.uncappedPotFrac).toBeGreaterThan(1.8);
      expect(
        applyHoldemPostflopDiscipline(
          { action: 'all_in', thinkTime: 0 },
          heroKq3Flush,
          gs64153782,
          NLH_VI,
          LIVE_OPTS,
          legalizeFor(heroKq3Flush, gs64153782)
        ).action
      ).toBe('fold');
      expect(decideE2e(heroKq3Flush, gs64153782).action).toBe('fold');

      // Hand #64005115: UTG (`4d 4h` bottom set, no 6/9 straight) on 4-straight river `8s 7h 4c Th 5s`
      // facing 3rd barrel all-in `68.2bb` into `140.4bb` (`potFrac = 0.486 >= 0.45`, `potOdds = 0.245`) -> folds!
      const hero44Hazard = makeSeat(2, HERO_ID, 68.2, 0, cards('4d 4h'), { totalInvested: 66.3 });
      const opp3BarrelStr = makeSeat(1, OPP_1_ID, 0, 68.2, [], {
        is_all_in: true,
        totalInvested: 134.5,
      });
      const gs64005115 = makePostflopState({
        street: 'river',
        board: cards('8s 7h 4c Th 5s'),
        hero: hero44Hazard,
        opponents: [opp3BarrelStr],
        pot: 208.6, // 140.4 + 68.2
        toCall: 68.2,
        currentBet: 68.2,
        dealerSeat: 2,
        legalActions: ['fold', 'all_in'],
        actionHistory: [
          {
            seat: 1,
            userId: OPP_1_ID,
            stage: 'flop',
            action: 'bet',
            amount: 15.6,
            timestamp: AT_MS - 22_000,
          },
          {
            seat: 2,
            userId: HERO_ID,
            stage: 'flop',
            action: 'call',
            amount: 15.6,
            timestamp: AT_MS - 20_000,
          },
          {
            seat: 1,
            userId: OPP_1_ID,
            stage: 'turn',
            action: 'bet',
            amount: 46.8,
            timestamp: AT_MS - 12_000,
          },
          {
            seat: 2,
            userId: HERO_ID,
            stage: 'turn',
            action: 'call',
            amount: 46.8,
            timestamp: AT_MS - 10_000,
          },
          {
            seat: 1,
            userId: OPP_1_ID,
            stage: 'river',
            action: 'all_in',
            amount: 68.2,
            isFullRaise: true,
            timestamp: AT_MS - 4_000,
          },
        ] as ActionRecord[],
      });
      expect(
        applyHoldemPostflopDiscipline(
          { action: 'all_in', thinkTime: 0 },
          hero44Hazard,
          gs64005115,
          NLH_VI,
          LIVE_OPTS,
          legalizeFor(hero44Hazard, gs64005115)
        ).action
      ).toBe('fold');
      expect(decideE2e(hero44Hazard, gs64005115).action).toBe('fold');

      // Positive control on #64005115 board: Hero holding `9c 6c` (nut T-high straight, `!hasFourCardBoardBeatHazard`) calls!
      const hero96Str = makeSeat(2, HERO_ID, 68.2, 0, cards('9c 6c'), { totalInvested: 66.3 });
      const gs96Str = makePostflopState({
        street: 'river',
        board: cards('8s 7h 4c Th 5s'),
        hero: hero96Str,
        opponents: [opp3BarrelStr],
        pot: 208.6,
        toCall: 68.2,
        currentBet: 68.2,
        dealerSeat: 2,
        legalActions: ['fold', 'all_in'],
        actionHistory: gs64005115.actionHistory,
      });
      expect(decideE2e(hero96Str, gs96Str).action).toBe('all_in');
    });

    it('pot-controls non-top Two-Pair vs >=75% turn barrels at >=75bb & folds vs turn 3-bet jams (#64086556), and folds 2nd-pair when Heros turn bet is check-raised (#64066871)', () => {
      // Hand #64086556 (step 1): BB (`6h Tc` bottom Two-Pair at 93.4bb eff) facing 100% pot (11.5bb into 11.5bb) turn barrel on `2c Ks 6s Td` downgrades raise -> call!
      const hero6T = makeSeat(1, HERO_ID, 189.5, 0, cards('6h Tc'), { totalInvested: 5.5 });
      const oppTurnBrl = makeSeat(2, OPP_1_ID, 76.4, 11.5, [], { totalInvested: 17 });
      const gs64086556Step1 = makePostflopState({
        street: 'turn',
        board: cards('2c Ks 6s Td'),
        hero: hero6T,
        opponents: [oppTurnBrl],
        pot: 22.5,
        toCall: 11.5,
        currentBet: 11.5,
        dealerSeat: 2,
        actionHistory: [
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
            userId: OPP_1_ID,
            stage: 'turn',
            action: 'bet',
            amount: 11.5,
            timestamp: AT_MS - 5_000,
          },
        ] as ActionRecord[],
      });
      expect(
        applyHoldemPostflopDiscipline(
          { action: 'raise', amount: 39.3, thinkTime: 0 },
          hero6T,
          gs64086556Step1,
          NLH_VI,
          LIVE_OPTS,
          legalizeFor(hero6T, gs64086556Step1)
        ).action
      ).toBe('call');

      // Hand #64086556 (step 2): If Hero raised to 39.3bb and Villain 3-bet jammed 87.9bb (`streetWagers = 3, incCallBb = 48.6 >= 45`) -> folds!
      const hero6TFacing3b = makeSeat(1, HERO_ID, 150.2, 39.3, cards('6h Tc'), {
        totalInvested: 44.8,
      });
      const oppTurn3bJam = makeSeat(2, OPP_1_ID, 0, 87.9, [], {
        is_all_in: true,
        totalInvested: 93.4,
      });
      const gs64086556Step2 = makePostflopState({
        street: 'turn',
        board: cards('2c Ks 6s Td'),
        hero: hero6TFacing3b,
        opponents: [oppTurn3bJam],
        pot: 138.2,
        toCall: 48.6,
        currentBet: 87.9,
        dealerSeat: 2,
        actionHistory: [
          {
            seat: 1,
            userId: HERO_ID,
            stage: 'turn',
            action: 'check',
            amount: 0,
            timestamp: AT_MS - 10_000,
          },
          {
            seat: 2,
            userId: OPP_1_ID,
            stage: 'turn',
            action: 'bet',
            amount: 11.5,
            timestamp: AT_MS - 8_000,
          },
          {
            seat: 1,
            userId: HERO_ID,
            stage: 'turn',
            action: 'raise',
            amount: 39.3,
            isFullRaise: true,
            timestamp: AT_MS - 6_000,
          },
          {
            seat: 2,
            userId: OPP_1_ID,
            stage: 'turn',
            action: 'all_in',
            amount: 87.9,
            isFullRaise: true,
            timestamp: AT_MS - 4_000,
          },
        ] as ActionRecord[],
      });
      expect(
        applyHoldemPostflopDiscipline(
          { action: 'call', amount: 48.6, thinkTime: 0 },
          hero6TFacing3b,
          gs64086556Step2,
          NLH_VI,
          LIVE_OPTS,
          legalizeFor(hero6TFacing3b, gs64086556Step2)
        ).action
      ).toBe('fold');

      // Hand #64066871: Hero IP holds `Ad Qd` (2nd pair on `Qs 3c Kc 7s`), stabs 17.44bb, BB check-raises to 39.6bb
      // (`incCallBb = 22.16 >= 10, ratio = 2.27x < 2.8, potOdds = 0.20 >= 0.16`) -> folds!
      const heroAq2ndPair = makeSeat(2, HERO_ID, 122.2, 17.44, cards('Ad Qd'), {
        totalInvested: 31.14,
      });
      const oppTurnXr = makeSeat(1, OPP_1_ID, 137.1, 39.6, [], { totalInvested: 53.3 });
      const gs64066871 = makePostflopState({
        street: 'turn',
        board: cards('Qs 3c Kc 7s'),
        hero: heroAq2ndPair,
        opponents: [oppTurnXr],
        pot: 89.2,
        toCall: 22.16,
        currentBet: 39.6,
        dealerSeat: 2,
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
            amount: 17.44,
            timestamp: AT_MS - 7_000,
          },
          {
            seat: 1,
            userId: OPP_1_ID,
            stage: 'turn',
            action: 'raise',
            amount: 39.6,
            isFullRaise: true,
            timestamp: AT_MS - 4_000,
          },
        ] as ActionRecord[],
      });
      expect(
        applyHoldemPostflopDiscipline(
          { action: 'call', amount: 22.16, thinkTime: 0 },
          heroAq2ndPair,
          gs64066871,
          NLH_VI,
          LIVE_OPTS,
          legalizeFor(heroAq2ndPair, gs64066871)
        ).action
      ).toBe('fold');
      expect(decideE2e(heroAq2ndPair, gs64066871).action).toBe('fold');
    });

    it('folds multiway >=10bb 0-out cat === 1 air peels even at 0.09 < potOdds <= 0.15 (#64053224) and lowers OOP/multiway turn weak-pair gate to 0.32 (#64161478)', () => {
      expect(NLH_TURN_OOP_MW_WEAK_PAIR_MIN_POT_FRAC).toBe(0.32);

      // Hand #64053224: 4-way 3-bet pot, Turn `9h 6s 2d 9c`, V1 bets 15bb, V2 calls 15bb, Hero OOP (`Kd Jd`, 0 outs)
      // faces `toCall = 15bb >= 10` into `123.5bb` pot (`potOdds = 15 / 138.5 = 0.1083 <= 0.15`) -> folds!
      const heroKjAir = makeSeat(1, HERO_ID, 92, 0, cards('Kd Jd'), { totalInvested: 31 });
      const v1Bet = makeSeat(2, OPP_1_ID, 95, 15, [], { totalInvested: 46 });
      const v2Call = makeSeat(3, OPP_2_ID, 110, 15, [], { totalInvested: 46 });
      const gs64053224 = makePostflopState({
        street: 'turn',
        board: cards('9h 6s 2d 9c'),
        hero: heroKjAir,
        opponents: [v1Bet, v2Call],
        pot: 123.5,
        toCall: 15,
        currentBet: 15,
        dealerSeat: 3,
      });
      expect(
        applyHoldemPostflopDiscipline(
          { action: 'call', amount: 15, thinkTime: 0 },
          heroKjAir,
          gs64053224,
          NLH_VI,
          LIVE_OPTS,
          legalizeFor(heroKjAir, gs64053224)
        ).action
      ).toBe('fold');
      expect(shouldWithholdHoldemCashManiacCallDown(heroKjAir, gs64053224, NLH_VI, LIVE_OPTS)).toBe(
        true
      );
      expect(decideE2e(heroKjAir, gs64053224).action).toBe('fold');

      // Hand #64161478 (0-out OOP 3rd pair): `5c 8c` on `2h 8d Qs Jh` (0 redraw outs) facing 39.2% pot (`10bb` into `25.5bb`, >= 0.32!) -> folds!
      const hero8xOop = makeSeat(1, HERO_ID, 170, 0, cards('5c 8c'), { totalInvested: 8 });
      const gs64161478Turn = makePostflopState({
        street: 'turn',
        board: cards('2h 8d Qs Jh'),
        hero: hero8xOop,
        opponents: [makeSeat(2, OPP_1_ID, 180, 10, [], { totalInvested: 18 })],
        pot: 35.5, // 25.5 + 10 -> potFrac = 10 / 25.5 = 0.392 >= 0.32 (was < 0.40!)
        toCall: 10,
        currentBet: 10,
        dealerSeat: 2,
      });
      expect(
        applyHoldemPostflopDiscipline(
          { action: 'call', amount: 10, thinkTime: 0 },
          hero8xOop,
          gs64161478Turn,
          NLH_VI,
          LIVE_OPTS,
          legalizeFor(hero8xOop, gs64161478Turn)
        ).action
      ).toBe('fold');

      // And on River `2h 8d Qs Jh 4s` after bricked heart draw (`9h 8h` OOP 3rd pair facing 20bb into 45.5bb = 44% 3rd barrel) -> folds!
      const hero98hRiver = makeSeat(1, HERO_ID, 160, 0, cards('9h 8h'), { totalInvested: 18 });
      const gs64161478River = makePostflopState({
        street: 'river',
        board: cards('2h 8d Qs Jh 4s'),
        hero: hero98hRiver,
        opponents: [makeSeat(2, OPP_1_ID, 160, 20, [], { totalInvested: 38 })],
        pot: 65.5,
        toCall: 20,
        currentBet: 20,
        dealerSeat: 2,
        actionHistory: [
          {
            seat: 2,
            userId: OPP_1_ID,
            stage: 'flop',
            action: 'bet',
            amount: 5,
            timestamp: AT_MS - 20_000,
          },
          {
            seat: 1,
            userId: HERO_ID,
            stage: 'flop',
            action: 'call',
            amount: 5,
            timestamp: AT_MS - 18_000,
          },
          {
            seat: 2,
            userId: OPP_1_ID,
            stage: 'turn',
            action: 'bet',
            amount: 10,
            timestamp: AT_MS - 12_000,
          },
          {
            seat: 1,
            userId: HERO_ID,
            stage: 'turn',
            action: 'call',
            amount: 10,
            timestamp: AT_MS - 10_000,
          },
          {
            seat: 2,
            userId: OPP_1_ID,
            stage: 'river',
            action: 'bet',
            amount: 20,
            timestamp: AT_MS - 4_000,
          },
        ] as ActionRecord[],
      });
      expect(
        applyHoldemPostflopDiscipline(
          { action: 'call', amount: 20, thinkTime: 0 },
          hero98hRiver,
          gs64161478River,
          NLH_VI,
          LIVE_OPTS,
          legalizeFor(hero98hRiver, gs64161478River)
        ).action
      ).toBe('fold');
    });

    it('protects OOP PFR check range on Low/Mid-Wet flops (100% check on <6-out air + deterministic ~30% combo-hash trap-check on Overpair/TPTK/Sets with ZERO fastRandom)', () => {
      const pfrHist: ActionRecord[] = [
        {
          seat: 1,
          userId: HERO_ID,
          stage: 'preflop',
          action: 'raise',
          amount: 3,
          isFullRaise: true,
          timestamp: AT_MS - 15_000,
        },
        {
          seat: 2,
          userId: OPP_1_ID,
          stage: 'preflop',
          action: 'call',
          amount: 3,
          timestamp: AT_MS - 13_000,
        },
      ] as ActionRecord[];

      // 1. `< 6`-out air (`Ac Kd` on `8h 7h 5c`, 0 straight/flush outs) as OOP PFR checks 100%!
      const heroAirOop = makeSeat(1, HERO_ID, 97, 0, cards('Ac Kd'));
      const oppCallerIp = makeSeat(2, OPP_1_ID, 97, 0, []);
      const gsWetFlopAir = makePostflopState({
        street: 'flop',
        board: cards('8h 7h 5c'),
        hero: heroAirOop,
        opponents: [oppCallerIp],
        pot: 6.5,
        toCall: 0,
        currentBet: 0,
        dealerSeat: 2,
        actionHistory: pfrHist,
      });
      expect(
        applyHoldemPostflopDiscipline(
          { action: 'bet', amount: 3.5, thinkTime: 0 },
          heroAirOop,
          gsWetFlopAir,
          NLH_VI,
          LIVE_OPTS,
          legalizeFor(heroAirOop, gsWetFlopAir)
        ).action
      ).toBe('check');

      // 2. Across Overpair / TPTK / Set combos on Low/Mid-Wet boards, deterministically trap-checks ~30% with ZERO fastRandom() draws!
      const wetBoards = ['8h 7h 5c', '9s 8s 6d', 'Tc 8c 6h', 'Jd 9d 6s'];
      const strongHoldings = [
        'As Ad',
        'Ah Ac',
        'Ks Kd',
        'Kh Kc',
        'Qs Qd',
        'Qh Qc',
        'As 8d',
        'Ks 9d',
        'As Tc',
        'As Jc',
        '8c 8d',
        '7c 7d',
      ];
      let trapChecks = 0;
      let totalValid = 0;
      seedFastRandom(424242);
      const rngSnap = saveFastRandom();
      for (const bSpec of wetBoards) {
        const bCards = cards(bSpec);
        const bKeys = new Set(bCards.map((c) => `${c.rank}:${c.suit}`));
        for (const hSpec of strongHoldings) {
          const hCards = cards(hSpec);
          if (hCards.some((c) => bKeys.has(`${c.rank}:${c.suit}`))) continue;
          const cls = classifyHoldemPostflopHand([hCards[0]!, hCards[1]!], bCards, [], NLH_VI);
          if (!(cls.isOverpair || (cls.isTopPair && cls.kicker >= 13) || cls.isPocketSet)) continue;
          totalValid++;
          const heroStrong = makeSeat(1, HERO_ID, 97, 0, hCards);
          const gsStrong = makePostflopState({
            street: 'flop',
            board: bCards,
            hero: heroStrong,
            opponents: [oppCallerIp],
            pot: 6.5,
            toCall: 0,
            currentBet: 0,
            dealerSeat: 2,
            actionHistory: pfrHist,
          });
          const out = applyHoldemPostflopDiscipline(
            { action: 'bet', amount: 4.2, thinkTime: 0 },
            heroStrong,
            gsStrong,
            NLH_VI,
            LIVE_OPTS,
            legalizeFor(heroStrong, gsStrong)
          );
          if (out.action === 'check') trapChecks++;
        }
      }
      expect(saveFastRandom()).toBe(rngSnap);
      expect(totalValid).toBeGreaterThanOrEqual(24);
      const trapShare = trapChecks / totalValid;
      expect(trapShare).toBeGreaterThanOrEqual(0.15);
      expect(trapShare).toBeLessThanOrEqual(0.45);
    });

    it('preserves guaranteed chop calls when a double-paired board already carries an Ace kicker (#64155524 4d-4c-6h-Ac-6d) while folding non-Ace double-paired Queen-high (#63870375)', () => {
      // Hand #64155524: Board `4d 4c 6h Ac 6d` (`6-6-4-4-A` on board!), Hero holds `9c 8d`, faces 1.2bb into 4.0bb (30% pot) -> keeps `call`!
      const hero98oChop = makeSeat(1, HERO_ID, 98, 0, cards('9c 8d'));
      const opp30Pct = makeSeat(2, OPP_1_ID, 96.8, 1.2, []);
      const gs64155524 = makePostflopState({
        street: 'river',
        board: cards('4d 4c 6h Ac 6d'),
        hero: hero98oChop,
        opponents: [opp30Pct],
        pot: 5.2,
        toCall: 1.2,
        currentBet: 1.2,
        dealerSeat: 2,
      });
      const clsAceBoard = classifyHoldemPostflopHand(
        [hero98oChop.cards[0]!, hero98oChop.cards[1]!],
        gs64155524.communityCards,
        [],
        NLH_VI
      );
      expect(clsAceBoard.isDoublePairedBoardOnlyQueenOrWorse).toBe(false);
      expect(
        applyHoldemPostflopDiscipline(
          { action: 'call', amount: 1.2, thinkTime: 0 },
          hero98oChop,
          gs64155524,
          NLH_VI,
          LIVE_OPTS,
          legalizeFor(hero98oChop, gs64155524)
        ).action
      ).toBe('call');

      // Contrast (#63870375): Board `2c 2d Tc Th 5s` (no Ace on board!), Hero holds `7c Qc` -> folds!
      const heroQ7NoAce = makeSeat(1, HERO_ID, 98, 0, cards('7c Qc'));
      const gsNoAceBoard = makePostflopState({
        street: 'river',
        board: cards('2c 2d Tc Th 5s'),
        hero: heroQ7NoAce,
        opponents: [opp30Pct],
        pot: 5.2,
        toCall: 1.2,
        currentBet: 1.2,
        dealerSeat: 2,
      });
      expect(
        classifyHoldemPostflopHand(
          [heroQ7NoAce.cards[0]!, heroQ7NoAce.cards[1]!],
          gsNoAceBoard.communityCards,
          [],
          NLH_VI
        ).isDoublePairedBoardOnlyQueenOrWorse
      ).toBe(true);
      expect(
        applyHoldemPostflopDiscipline(
          { action: 'call', amount: 1.2, thinkTime: 0 },
          heroQ7NoAce,
          gsNoAceBoard,
          NLH_VI,
          LIVE_OPTS,
          legalizeFor(heroQ7NoAce, gsNoAceBoard)
        ).action
      ).toBe('fold');
    });

    it('snaps <0.32 post-bet river-SPR turn value bets to clean Turn all_in (#64023319 AsAh) or exact 2-street geometric sizing, and extends HorseCrossGameNutSizeParity [0.80, 0.95] banding to [0.70, 0.92)-effStack tourneys & near-nut cat >= 6 Full Houses / Nut Flushes', () => {
      expect(NLH_TURN_POST_BET_MIN_RIVER_SPR).toBe(0.32);
      expect(TOURNAMENT_NUT_BAND_MAX_EFFECTIVE_STACK_FRAC).toBe(0.92);

      // 1. Hand #64023319: Hero holds `As Ah` (39.7bb stack into 36.9bb turn pot) proposing 27.7bb (leaving 12.0bb into 92.3bb = 0.13 SPR < 0.32) -> snaps to clean Turn `all_in`!
      const heroAaLowSpr = makeSeat(2, HERO_ID, 39.7, 0, cards('As Ah'));
      const oppCover = makeSeat(1, OPP_1_ID, 120, 0, []);
      const gs64023319 = makePostflopState({
        street: 'turn',
        board: cards('Kd 8c 4s 2h'),
        hero: heroAaLowSpr,
        opponents: [oppCover],
        pot: 36.9,
        toCall: 0,
        currentBet: 0,
        dealerSeat: 2,
      });
      const snappedAllIn = applyHoldemPostflopDiscipline(
        { action: 'bet', amount: 27.7, thinkTime: 0 },
        heroAaLowSpr,
        gs64023319,
        NLH_VI,
        LIVE_OPTS,
        legalizeFor(heroAaLowSpr, gs64023319)
      );
      expect(snappedAllIn.action).toBe('all_in');

      // 2. Deeper SPR = 1.50 (`stack = 60, pot = 40`, `stack > 1.25 * pot = 50`) proposing oversized 46bb (`effBehind = 14 / 132 = 0.106 < 0.32`):
      // Snaps to exact 2-street geometric sizing `f_geo = (sqrt(1 + 2*1.5) - 1) / 2 = 0.50` -> `20bb` (leaving `40 / 80 = 0.50` river SPR >= 0.32)!
      const heroGeo = makeSeat(2, HERO_ID, 60, 0, cards('As Ah'));
      const gsGeo = makePostflopState({
        street: 'turn',
        board: cards('Kd 8c 4s 2h'),
        hero: heroGeo,
        opponents: [oppCover],
        pot: 40,
        toCall: 0,
        currentBet: 0,
        dealerSeat: 2,
      });
      const snappedGeo = applyHoldemPostflopDiscipline(
        { action: 'bet', amount: 46, thinkTime: 0 },
        heroGeo,
        gsGeo,
        NLH_VI,
        LIVE_OPTS,
        legalizeFor(heroGeo, gsGeo)
      );
      expect(snappedGeo.action).toBe('bet');
      expect(snappedGeo.amount).toBe(20);

      // 3. HorseCrossGameNutSizeParity: Near-nut Full House (`As Ad` on `Ac 7h 7d 2s 3c`, where 77 quads exists so exact current nuts is false!)
      // and paired-board Nut Flush (`As Ks` on `Qs Js 4s 4d 2c`, where boats exist so exact current nuts is false!)
      // both enter the `[0.80, 0.95]` deterministic band instead of flattening to `100.0%` pot!
      for (const [nearNutHole, nearNutBoard] of [
        ['As Ad', 'Ac 7h 7d 2s 3c'],
        ['As Ks', 'Qs Js 4s 4d 2c'],
      ] as const) {
        const heroNearNut = makeSeat(2, HERO_ID, 500, 0, cards(nearNutHole));
        const oppDeep = makeSeat(1, OPP_1_ID, 500, 0, []);
        const gsNearNut = makePostflopState({
          street: 'river',
          board: cards(nearNutBoard),
          hero: heroNearNut,
          opponents: [oppDeep],
          pot: 100,
          toCall: 0,
          currentBet: 0,
          dealerSeat: 2,
        });
        expect(hasHoldemCurrentNuts(heroNearNut, gsNearNut), nearNutHole).toBe(false);
        expect(hasHoldemCurrentNutsOrNearNutMonster(heroNearNut, gsNearNut), nearNutHole).toBe(
          true
        );
        expect(hasCrossGamePostflopNutClass(heroNearNut, gsNearNut, false), nearNutHole).toBe(true);

        const banded = crossGameNutSizeBand(
          { action: 'bet', amount: 100, thinkTime: 0 },
          heroNearNut,
          gsNearNut
        );
        expect(banded.changed, nearNutHole).toBe('band');
        expect(banded.decision.amount!, nearNutHole).toBeGreaterThanOrEqual(80);
        expect(banded.decision.amount!, nearNutHole).toBeLessThanOrEqual(95);
        expect(omahaValueSizeStamped(banded.decision), nearNutHole).toBe(true);
        expect(omahaValueSizeBandHolds(banded.decision, heroNearNut, gsNearNut), nearNutHole).toBe(
          true
        );
      }

      // 4. [0.70, 0.92)-effStack Tournament Nut / Near-Nut Wager (pot = 1000, oppStack = 1250 -> 80% effStack): banded in [800, 950]!
      const heroMttNut = makeSeat(2, HERO_ID, 3000, 0, cards('As Ad'));
      const oppMtt = makeSeat(1, OPP_1_ID, 1250, 0, []);
      const gsMttNearNut = makePostflopState({
        street: 'river',
        board: cards('Ac 7h 7d 2s 3c'),
        hero: heroMttNut,
        opponents: [oppMtt],
        pot: 1000,
        toCall: 0,
        currentBet: 0,
        dealerSeat: 2,
        bigBlind: 100,
        gameMode: 'tournament',
      });
      const mttBanded = crossGameNutSizeBand(
        { action: 'bet', amount: 1000, thinkTime: 0 },
        heroMttNut,
        gsMttNearNut
      );
      expect(mttBanded.changed).toBe('band');
      expect(mttBanded.decision.amount!).toBeGreaterThanOrEqual(800);
      expect(mttBanded.decision.amount!).toBeLessThanOrEqual(950);
    });
  });

  describe('5. Hardening Invariants: opts = {} Byte-Identity, Zero fastRandom() Consumption, & Identity Blindness', () => {
    it('leaves opts = {} 100% byte-identical, consumes zero fastRandom() steps, and decides identically regardless of opponent user_id or is_horse flag', () => {
      const hero = makeSeat(2, HERO_ID, 150, 0, cards('Td Tc'));
      const oppHuman = makeSeat(1, OPP_1_ID, 150, 0, [], { is_horse: false, username: 'human-p1' });
      const oppHorse = makeSeat(1, OPP_3_ID, 150, 0, [], { is_horse: true, username: 'horse-h3' });
      const gsHuman = makePostflopState({
        street: 'river',
        board: cards('Qd 6h 8s Qc 2s'),
        hero,
        opponents: [oppHuman],
        pot: 20,
        toCall: 0,
        currentBet: 0,
        dealerSeat: 2,
      });
      const gsHorse = makePostflopState({
        street: 'river',
        board: cards('Qd 6h 8s Qc 2s'),
        hero,
        opponents: [oppHorse],
        pot: 20,
        toCall: 0,
        currentBet: 0,
        dealerSeat: 2,
      });

      const rawBet: HorseDecision = { action: 'bet', amount: 16, thinkTime: 0 };
      seedFastRandom(20270102);
      const snapOff = saveFastRandom();
      expect(applyHoldemPostflopDiscipline(rawBet, hero, gsHuman, NLH_VI, {}, (d) => d)).toBe(
        rawBet
      );
      expect(saveFastRandom()).toBe(snapOff);

      seedFastRandom(987654);
      const snapOn = saveFastRandom();
      const outHuman = applyHoldemPostflopDiscipline(
        rawBet,
        hero,
        gsHuman,
        NLH_VI,
        LIVE_OPTS,
        legalizeFor(hero, gsHuman)
      );
      expect(saveFastRandom()).toBe(snapOn);
      const outHorse = applyHoldemPostflopDiscipline(
        rawBet,
        hero,
        gsHorse,
        NLH_VI,
        LIVE_OPTS,
        legalizeFor(hero, gsHorse)
      );
      expect(outHuman).toEqual(outHorse);

      // Verified sticky station (`foldToBet <= 0.38, vpip >= 0.38`) still extracts thin value IP on top-card-paired board:
      installRawHud({
        [OPP_1_ID]: {
          counts: {
            'pf.vpip': [200, 140],
            'f.fb.hu': [60, 15],
            't.fb.hu': [50, 12],
            'r.fb.hu': [40, 10],
          },
          hands: 200,
        },
      });
      expect(
        applyHoldemPostflopDiscipline(
          { action: 'check', thinkTime: 0 },
          hero,
          gsHuman,
          NLH_VI,
          LIVE_OPTS,
          legalizeFor(hero, gsHuman)
        ).action
      ).toBe('bet');
    });
  });
});
