/**
 * LAW: Wave-8 W8C NLH Tournament Postflop Discipline, Phase-7 Utility Deep-SPR Jam Cap,
 * Postflop Range-Contracted Fold Preservation & Maniac Sample Gate, Hold'em Premium Aggression
 * Postflop Raise/Danger Yield & Cash 105bb AKo 5-Bet Cap, 2-Handed WTA Spin & HU SNG
 * `nearBubble = false`, HU/Spin BB Min-Open Defense & 12-15bb BTN/SB Playable Min-Opens,
 * and Non-Lone <=12bb PKO Bounty-Head Call Pricing.
 *
 * Registry: docs/laws.d/server-src-engine-aNlhTournamentPostflopUtilitySpinsHuAndPkoDiscipline.md
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ActionRecord, Card, HandStage, HorseDecision, Pot, SeatPlayer } from '../types.js';
import { gtoV31UtilityContext } from './GtoDecisionContext.js';
import { restoreFastRandom, saveFastRandom, variantInfo } from './HorseEval.js';
import {
  holdemPremiumAggressionVerdict,
  PREMIUM_CASH_AKO_FIVE_BET_CALL_CAP_BB,
  type HoldemPremiumActionRecord,
  type HoldemPremiumInput,
} from './HorseHoldemPremiumAggression.js';
import { HorseLogic, type HorseDecideOpts, type HorseGameStateV2 } from './HorseLogic.js';
import { HorseMind } from './HorseMind.js';
import { opponentExploitRead, type ExploitCounters } from './HorseOpponentExploit.js';
import { TOKEN_CALL_PRICE } from './HorseTokenCallPrice.js';
import {
  applyTournamentPostflopDiscipline,
  computeNonlinearIcmRequiredEquity,
  computeTournamentPostflopEffectiveBubbleFactor,
} from './HorseTournamentPostflopDiscipline.js';
import {
  buildTournamentActionCandidates,
  evaluateTournamentUtility,
  type TournamentUtilityContext,
  type TournamentUtilityInput,
  type TournamentUtilityShowdownSample,
} from './HorseTournamentUtility.js';

const RANK_ORDER = ['A', 'K', 'Q', 'J', 'T', '9', '8', '7', '6', '5', '4', '3', '2'] as const;
const BASE_TS = 1_767_170_000_000;

function c(spec: string): Card {
  const rank = spec.slice(0, -1) as Card['rank'];
  const s = spec.slice(-1);
  const suit: Card['suit'] =
    s === 's' ? 'spades' : s === 'h' ? 'hearts' : s === 'd' ? 'diamonds' : 'clubs';
  return { rank, suit };
}

function cards(...specs: string[]): Card[] {
  return specs.map(c);
}

function act(
  seat: number,
  userId: string,
  action: ActionRecord['action'],
  amount: number,
  stage: HandStage,
  extra: Partial<ActionRecord> = {}
): ActionRecord {
  return {
    seat,
    userId,
    action,
    amount,
    stage,
    timestamp: BASE_TS,
    ...extra,
  };
}

function makeSeat(
  seat: number,
  stack: number,
  bet = 0,
  hole: Card[] = [],
  overrides: Partial<SeatPlayer> = {}
): SeatPlayer {
  return {
    seat,
    user_id: `00000000-0000-4000-8000-00000000010${seat}`,
    username: `Player${seat}`,
    stack,
    bet,
    totalInvested: bet,
    cards: hole,
    is_folded: false,
    is_all_in: false,
    is_sitting_out: false,
    is_horse: true,
    ...overrides,
  };
}

function makeTourneyState(
  overrides: Partial<HorseGameStateV2> & {
    hero: SeatPlayer;
    players: SeatPlayer[];
  }
): HorseGameStateV2 {
  const { hero, players, ...rest } = overrides;
  const bb = rest.bigBlind ?? 100;
  const sb = rest.smallBlind ?? Math.round(bb / 2);
  const currentBet =
    rest.currentBet ?? Math.max(0, ...players.filter((p) => !p.is_folded).map((p) => p.bet));
  const toCall = Math.max(0, currentBet - hero.bet);
  const pot =
    rest.pot ??
    Math.max(
      bb + sb,
      players.reduce((sum, p) => sum + Math.max(p.bet, p.totalInvested ?? 0), 0)
    );
  const pots: Pot[] = rest.pots ?? [
    {
      amount: pot,
      eligiblePlayers: players.filter((p) => !p.is_folded).map((p) => p.user_id),
    },
  ];
  const legalActions =
    rest.legalActions ??
    (toCall > 0
      ? toCall >= hero.stack
        ? (['fold', 'all_in'] as const)
        : (['fold', 'call', 'raise', 'all_in'] as const)
      : (['check', 'bet', 'all_in'] as const));

  return {
    stateSchemaVersion: 1,
    gameVariant: 'nlh',
    gameMode: 'tournament',
    bettingStructure: 'no_limit',
    stage: 'flop',
    communityCards: [],
    pot,
    pots,
    currentBet,
    toCall,
    minRaise: bb,
    minRaiseTo: toCall > 0 ? Math.min(hero.bet + hero.stack, currentBet * 2) : bb,
    maxRaiseTo: hero.bet + hero.stack,
    smallBlind: sb,
    bigBlind: bb,
    ante: 0,
    dealerSeat: players[0]?.seat ?? 1,
    players,
    dealtSeatIds: players.map((p) => p.seat),
    legalActions: [...legalActions],
    actionHistory: [],
    tournament: {
      entrants: 100,
      playersLeft: 25,
      spotsPaid: 15,
      payoutPct: [25, 16, 11, 8, 6, 5, 4, 3.5, 3, 2.5, 2.2, 2, 1.8, 1.6, 1.4],
      stacks: players.map((p) => p.stack + (p.totalInvested ?? p.bet)),
      nearBubble: false,
      avgStackChips: 4_000,
      startingStackChips: 5_000,
      buyInCents: 5_000,
      prizePoolCents: 500_000,
    },
    ...rest,
  };
}

const LIVE_W8C_OPTS: HorseDecideOpts = {
  omahaOpponentLifetimeHud: true,
  tournamentUtilityStackScaledMargin: true,
  holdemTournamentAllInCallIsPriced: true,
  holdemTournamentKnockoutHeadIsExactAndTheJamIsReadByRole: true,
  horseCoreEvIsDeterministic: true,
  decisionTimeMs: BASE_TS,
};

const NLH_VI = variantInfo('nlh');

function legalizeForTest(
  d: HorseDecision,
  player: SeatPlayer,
  gs: HorseGameStateV2
): HorseDecision {
  const toCall = Math.max(0, gs.currentBet - player.bet);
  if (d.action === 'check') {
    return toCall > 0
      ? { action: 'call', amount: Math.min(toCall, player.stack), thinkTime: 0 }
      : d;
  }
  if (d.action === 'bet' || d.action === 'raise') {
    const minTo = gs.minRaiseTo ?? gs.bigBlind;
    const maxTo = gs.maxRaiseTo ?? player.bet + player.stack;
    const amt = Math.max(minTo, Math.min(maxTo, Math.round(d.amount ?? minTo)));
    if (amt >= player.bet + player.stack * 0.95) return { action: 'all_in', thinkTime: 0 };
    return { ...d, amount: amt };
  }
  return d;
}

describe('Wave-8 W8C: NLH Tournament Postflop Discipline, Utility Jam Cap, Spins/HU SNG & PKO Non-Lone Calls', () => {
  let savedRng: ReturnType<typeof saveFastRandom>;

  beforeEach(() => {
    savedRng = saveFastRandom();
  });

  afterEach(() => {
    restoreFastRandom(savedRng);
    vi.restoreAllMocks();
  });

  describe('FIX 1: HorseTournamentUtility postflop deep-SPR synthetic overbet all-in jam cap', () => {
    function make6de74832UtilityInput(
      flags: Pick<TournamentUtilityInput, 'stackScaledMargin' | 'postflopDeepSprJamCap'>
    ): TournamentUtilityInput {
      const hero = makeSeat(1, 4_650, 0, cards('Ks', 'Js'), { totalInvested: 200 });
      const p2 = makeSeat(2, 3_800, 0, [], { totalInvested: 200 });
      const p3 = makeSeat(3, 2_360, 0, [], { is_folded: true, totalInvested: 150 });
      const samples: TournamentUtilityShowdownSample[] = Array.from({ length: 40 }, (_, i) => ({
        boards: [
          {
            heroHigh: i < 29 ? 200 : 100,
            opponentHigh: [i < 29 ? 150 : 250],
            opponentDecisionStrength: [0.35 + (i % 10) * 0.04],
            heroLow: null,
            opponentLow: [null],
          },
        ],
      }));
      const context: TournamentUtilityContext = {
        format: 'mtt',
        playersLeft: 3,
        spotsPaid: 3,
        satellite: false,
        satelliteSeats: 0,
        payoutPct: [50, 30, 20],
        fieldStacks: [4_850, 4_000, 2_510],
        fieldStackByUser: {
          [hero.user_id]: 4_850,
          [p2.user_id]: 4_000,
          [p3.user_id]: 2_510,
        },
        isPko: false,
        isBounty: false,
        isMysteryBounty: false,
        mysteryBountyStage: 'none',
        bountyFactor: 0,
        bountyByUser: {},
        mysteryMeanCents: 0,
        meanBountyCents: 0,
        prizePoolCents: 100_000,
        bountyPoolCents: 0,
        reentryOpen: false,
        rebuyOpen: false,
        maxReentries: null,
        maxRebuys: null,
        addOnPeriodOpen: false,
        addOnCostCents: null,
        addOnChips: null,
        buyInCents: 1_000,
        startingStackChips: 3_000,
        rebuyCostCents: null,
        rebuyChips: null,
        rebuyPrizeContributionCents: null,
        rebuyBountyContributionCents: null,
        reloadsUsed: null,
        addOnTaken: null,
        rebuyAffordable: false,
        addOnAffordable: false,
      };
      return {
        ...flags,
        settlement: { chipUnit: 1, dealerSeat: 1, splitLow: false },
        continuation: { dealerSeat: 1, bigBlind: 100 },
        street: 'flop',
        hero,
        players: [hero, p2, p3],
        pots: [{ amount: 550, eligiblePlayers: [hero.user_id, p2.user_id] }],
        pot: 550,
        currentBet: 0,
        toCall: 0,
        legalActions: ['check', 'bet', 'all_in'],
        minRaiseTo: 100,
        maxRaiseTo: 4_650,
        bettingStructure: 'no_limit',
        baseline: { action: 'bet', amount: 182, thinkTime: 0 },
        heroEquity: 0.725,
        equitySampleSize: 40,
        equityStandardError: 0.02,
        opponents: [{ userId: p2.user_id, range: [0.25, 1], foldMul: 1, actsAfterHero: true }],
        sampledOpponentIds: [p2.user_id],
        showdownSamples: samples,
        context,
      };
    }

    it('Hand 6de74832 & Spin limped-pot 19x shoves: suppresses synthetic postflop maxTo/all_in at deep SPR while preserving low-SPR jams and option-off parity', () => {
      const offInput = make6de74832UtilityInput({});
      const offCandidates = buildTournamentActionCandidates(offInput);
      expect(offCandidates.some((x) => x.action === 'all_in')).toBe(true);

      for (const flags of [{ stackScaledMargin: true }, { postflopDeepSprJamCap: true }]) {
        const onInput = make6de74832UtilityInput(flags);
        const onCandidates = buildTournamentActionCandidates(onInput);
        expect(onCandidates.some((x) => x.action === 'all_in')).toBe(false);
        const maxBet = Math.max(
          ...onCandidates.filter((x) => x.action === 'bet').map((x) => x.amount ?? 0)
        );
        expect(maxBet).toBeLessThanOrEqual(Math.round(550 * 1.25));
        const evaluated = evaluateTournamentUtility(onInput);
        expect(evaluated?.decision.action).not.toBe('all_in');
      }

      const heroSpin = makeSeat(1, 2_400, 0, cards('Kd', '9s'));
      const oppSpin = makeSeat(2, 2_400, 0, []);
      const spinLimped = buildTournamentActionCandidates({
        street: 'flop',
        stackScaledMargin: true,
        hero: heroSpin,
        players: [heroSpin, oppSpin],
        toCall: 0,
        pot: 200,
        currentBet: 0,
        legalActions: ['check', 'bet', 'all_in'],
        minRaiseTo: 100,
        maxRaiseTo: 2_400,
        bettingStructure: 'no_limit',
        baseline: { action: 'check', thinkTime: 0 },
      });
      expect(spinLimped.some((x) => x.action === 'all_in')).toBe(false);

      const facingFlopBet = buildTournamentActionCandidates({
        street: 'flop',
        stackScaledMargin: true,
        hero: heroSpin,
        players: [heroSpin, makeSeat(2, 2_200, 200)],
        toCall: 200,
        pot: 600,
        currentBet: 200,
        legalActions: ['fold', 'call', 'raise', 'all_in'],
        minRaiseTo: 400,
        maxRaiseTo: 2_400,
        bettingStructure: 'no_limit',
        baseline: { action: 'call', amount: 200, thinkTime: 0 },
      });
      expect(facingFlopBet.some((x) => x.action === 'all_in')).toBe(false);

      const lowSprFlop = buildTournamentActionCandidates({
        street: 'flop',
        stackScaledMargin: true,
        hero: makeSeat(1, 1_400, 0),
        players: [makeSeat(1, 1_400, 0), makeSeat(2, 1_400, 0)],
        toCall: 0,
        pot: 1_000,
        currentBet: 0,
        legalActions: ['check', 'bet', 'all_in'],
        minRaiseTo: 100,
        maxRaiseTo: 1_400,
        bettingStructure: 'no_limit',
        baseline: { action: 'check', thinkTime: 0 },
      });
      expect(lowSprFlop.some((x) => x.action === 'all_in')).toBe(true);

      const heroLive = makeSeat(1, 4_650, 0, cards('Ks', 'Js'), { totalInvested: 200 });
      const p2Live = makeSeat(2, 3_800, 0, [], { totalInvested: 200 });
      const p3Live = makeSeat(3, 2_360, 0, [], { is_folded: true, totalInvested: 150 });
      const gs6de = makeTourneyState({
        stage: 'flop',
        communityCards: cards('Kd', '7s', '7h'),
        hero: heroLive,
        players: [heroLive, p2Live, p3Live],
        pot: 550,
        currentBet: 0,
        toCall: 0,
        dealerSeat: 3,
        actionHistory: [
          act(3, p3Live.user_id, 'fold', 0, 'preflop'),
          act(1, heroLive.user_id, 'raise', 200, 'preflop'),
          act(2, p2Live.user_id, 'call', 200, 'preflop'),
        ],
        tournament: {
          entrants: 45,
          playersLeft: 3,
          spotsPaid: 3,
          payoutPct: [50, 30, 20],
          stacks: [4_850, 4_000, 2_510],
          nearBubble: false,
        },
      });
      const dec6de = HorseLogic.decide(heroLive, gs6de, 'lag', {}, LIVE_W8C_OPTS);
      expect(dec6de.action).not.toBe('all_in');
    });
  });

  describe('FIX 2: HorseTournamentPostflopDiscipline (Nonlinear ICM, Bare cat===1, 1-Pair Raise-War & Trips, Pure-Air Barrels, River Value)', () => {
    it('(2A) Hand 5cfc5c43 & PLO6 Hand 6a0a7c3c: nonlinear postflop ICM required equity folds stone-bubble turn overbet jams and caps pay-ladder endangered-set stack-offs', () => {
      const nonlinearReq = computeNonlinearIcmRequiredEquity(0.35, 1.65);
      expect(nonlinearReq).toBeCloseTo((0.35 * 1.65) / (1 + 0.35 * 0.65), 5);
      expect(nonlinearReq).toBeGreaterThan(0.46);

      const heroBubble = makeSeat(2, 3_760, 0, cards('Kh', 'Qc'), { totalInvested: 600 });
      const shortBubble = makeSeat(1, 650, 0, [], { is_folded: true, totalInvested: 0 });
      const jammerBubble = makeSeat(3, 0, 1_480, [], {
        is_all_in: true,
        totalInvested: 2_080,
      });
      const leaderBubble = makeSeat(4, 5_800, 0, [], { is_folded: true, totalInvested: 0 });
      const gs5cf = makeTourneyState({
        stage: 'turn',
        communityCards: cards('Qd', 'Jd', '2d', '6s'),
        hero: heroBubble,
        players: [shortBubble, heroBubble, jammerBubble, leaderBubble],
        pot: 2_680,
        currentBet: 1_480,
        toCall: 1_480,
        legalActions: ['fold', 'call'],
        actionHistory: [
          act(2, heroBubble.user_id, 'raise', 200, 'preflop'),
          act(3, jammerBubble.user_id, 'call', 200, 'preflop'),
          act(2, heroBubble.user_id, 'bet', 400, 'flop'),
          act(3, jammerBubble.user_id, 'call', 400, 'flop'),
          act(2, heroBubble.user_id, 'check', 0, 'turn'),
          act(3, jammerBubble.user_id, 'all_in', 1_480, 'turn'),
        ],
        tournament: {
          entrants: 64,
          playersLeft: 9,
          spotsPaid: 8,
          payoutPct: [28, 18, 13, 10, 8.5, 8, 7.5, 7],
          stacks: [650, 4_360, 2_080, 5_800, 3_200, 2_900, 2_400, 1_900, 1_500],
          nearBubble: true,
        },
      });
      const icm5cf = computeTournamentPostflopEffectiveBubbleFactor({
        gs: gs5cf,
        heroUserId: heroBubble.user_id,
        heroCurrentTotalChips: 3_760,
        opponentCurrentTotalChips: 1_480,
        riskChips: 1_480,
        winChips: 2_680,
      });
      expect(icm5cf.hasShorterStackAlive).toBe(true);
      expect(icm5cf.effBF).toBeGreaterThanOrEqual(1.25);

      const dec5cf = HorseLogic.decide(heroBubble, gs5cf, 'balanced', {}, LIVE_W8C_OPTS);
      expect(dec5cf.action).toBe('fold');

      const heroPlo6 = makeSeat(1, 1_300, 0, cards('9d', '9c', '4h', '3d', '2c', '2h'), {
        totalInvested: 600,
      });
      const coverPlo6 = makeSeat(2, 1_900, 0, [], { totalInvested: 600 });
      const microPlo6 = makeSeat(3, 220, 0, [], { is_folded: true, totalInvested: 0 });
      const midPlo6 = makeSeat(4, 2_100, 0, [], { is_folded: true, totalInvested: 0 });
      const gs6a0 = makeTourneyState({
        gameVariant: 'plo6',
        bettingStructure: 'pot_limit',
        stage: 'turn',
        communityCards: cards('Ks', 'Qs', '9h', 'Jc'),
        hero: heroPlo6,
        players: [heroPlo6, coverPlo6, microPlo6, midPlo6],
        pot: 1_350,
        currentBet: 0,
        toCall: 0,
        minRaiseTo: 100,
        maxRaiseTo: 1_300,
        legalActions: ['check', 'bet', 'all_in'],
        tournament: {
          entrants: 36,
          playersLeft: 4,
          spotsPaid: 3,
          payoutPct: [50, 30, 20],
          stacks: [1_900, 2_500, 220, 2_100],
          nearBubble: true,
        },
      });
      const plo6Guarded = applyTournamentPostflopDiscipline(
        { action: 'all_in', thinkTime: 0 },
        heroPlo6,
        gs6a0,
        variantInfo('plo6'),
        LIVE_W8C_OPTS,
        (d) => legalizeForTest(d, heroPlo6, gs6a0),
        0.44
      );
      expect(plo6Guarded.action).toBe('check');
    });

    it('(2B) Hands bba46dd8 & 3e4644e0: folds bare cat===1 Ace-high to >=0.35 pot wagers (potOdds >= 0.18) while strictly preserving <= 0.15 token calls', () => {
      const heroBba = makeSeat(1, 4_085, 0, cards('Ad', 'Qc'), { totalInvested: 200 });
      const oppBba = makeSeat(2, 0, 4_085, [], { is_all_in: true, totalInvested: 4_285 });
      const gsBba = makeTourneyState({
        stage: 'flop',
        communityCards: cards('9c', '6d', '2h'),
        hero: heroBba,
        players: [heroBba, oppBba],
        pot: 4_555,
        currentBet: 4_085,
        toCall: 4_085,
        legalActions: ['fold', 'all_in'],
      });
      expect(
        applyTournamentPostflopDiscipline(
          { action: 'all_in', thinkTime: 0 },
          heroBba,
          gsBba,
          NLH_VI,
          {},
          (d) => legalizeForTest(d, heroBba, gsBba)
        ).action
      ).toBe('all_in');
      expect(
        applyTournamentPostflopDiscipline(
          { action: 'all_in', thinkTime: 0 },
          heroBba,
          gsBba,
          NLH_VI,
          LIVE_W8C_OPTS,
          (d) => legalizeForTest(d, heroBba, gsBba)
        ).action
      ).toBe('fold');
      expect(HorseLogic.decide(heroBba, gsBba, 'tricky', {}, LIVE_W8C_OPTS).action).toBe('fold');

      const hero3e4 = makeSeat(1, 2_800, 450, cards('As', 'Tc'), { totalInvested: 950 });
      const opp3e4 = makeSeat(2, 0, 3_250, [], { is_all_in: true, totalInvested: 3_750 });
      const gs3e4 = makeTourneyState({
        stage: 'turn',
        communityCards: cards('Js', '8c', '4d', '2h'),
        hero: hero3e4,
        players: [hero3e4, opp3e4],
        pot: 4_850,
        currentBet: 3_250,
        toCall: 2_800,
        legalActions: ['fold', 'all_in'],
        actionHistory: [
          act(1, hero3e4.user_id, 'bet', 450, 'turn'),
          act(2, opp3e4.user_id, 'all_in', 3_250, 'turn'),
        ],
      });
      expect(HorseLogic.decide(hero3e4, gs3e4, 'balanced', {}, LIVE_W8C_OPTS).action).toBe('fold');

      const heroTiny = makeSeat(1, 3_000, 0, cards('Ad', 'Qc'), { totalInvested: 500 });
      const oppTiny = makeSeat(2, 2_900, 100, [], { totalInvested: 600 });
      const gsTiny = makeTourneyState({
        stage: 'turn',
        communityCards: cards('9c', '6d', '2h', 'Ks'),
        hero: heroTiny,
        players: [heroTiny, oppTiny],
        pot: 1_100,
        currentBet: 100,
        toCall: 100,
      });
      expect(100 / (1_100 + 100)).toBeLessThanOrEqual(TOKEN_CALL_PRICE);
      const keptTiny = applyTournamentPostflopDiscipline(
        { action: 'call', amount: 100, thinkTime: 0 },
        heroTiny,
        gsTiny,
        NLH_VI,
        LIVE_W8C_OPTS,
        (d) => legalizeForTest(d, heroTiny, gsTiny)
      );
      expect(keptTiny.action).toBe('call');
    });

    it('(2C) Hands a31398b4 & 602fafe5: >=30bb bare 1-pair value-raise downgrade + >=22bb raise-war fold, and weak-kicker 1-card river trips deep jam fold', () => {
      const hero1p = makeSeat(1, 5_900, 400, cards('Ah', 'Qd'), { totalInvested: 650 });
      const opp1p = makeSeat(2, 3_700, 2_600, [], { totalInvested: 2_850 });
      const gsRaiseWar = makeTourneyState({
        stage: 'flop',
        communityCards: cards('Ad', '9s', '4c'),
        hero: hero1p,
        players: [hero1p, opp1p],
        pot: 3_550,
        currentBet: 2_600,
        toCall: 2_200,
        actionHistory: [
          act(1, hero1p.user_id, 'raise', 250, 'preflop'),
          act(2, opp1p.user_id, 'call', 250, 'preflop'),
          act(1, hero1p.user_id, 'bet', 400, 'flop'),
          act(2, opp1p.user_id, 'raise', 2_600, 'flop'),
        ],
      });
      expect(HorseLogic.decide(hero1p, gsRaiseWar, 'lag', {}, LIVE_W8C_OPTS).action).toBe('fold');

      const heroVsSingle = makeSeat(1, 5_800, 0, cards('Ah', 'Qd'), { totalInvested: 300 });
      const oppVsSingle = makeSeat(2, 5_300, 500, [], { totalInvested: 800 });
      const gsSingleBet = makeTourneyState({
        stage: 'flop',
        communityCards: cards('Ad', '9s', '4c'),
        hero: heroVsSingle,
        players: [heroVsSingle, oppVsSingle],
        pot: 1_150,
        currentBet: 500,
        toCall: 500,
        actionHistory: [act(2, oppVsSingle.user_id, 'bet', 500, 'flop')],
      });
      const downgraded = applyTournamentPostflopDiscipline(
        { action: 'raise', amount: 1_600, thinkTime: 0 },
        heroVsSingle,
        gsSingleBet,
        NLH_VI,
        LIVE_W8C_OPTS,
        (d) => legalizeForTest(d, heroVsSingle, gsSingleBet)
      );
      expect(downgraded.action).toBe('call');

      const heroTrips = makeSeat(1, 9_760, 0, cards('Ks', '8s'), { totalInvested: 2_800 });
      const oppTrips = makeSeat(2, 0, 9_760, [], { is_all_in: true, totalInvested: 12_560 });
      const gs602 = makeTourneyState({
        stage: 'river',
        communityCards: cards('Kh', 'Kd', 'Ts', '6c', '3d'),
        hero: heroTrips,
        players: [heroTrips, oppTrips],
        pot: 15_560,
        currentBet: 9_760,
        toCall: 9_760,
        legalActions: ['fold', 'all_in'],
        actionHistory: [
          act(1, heroTrips.user_id, 'check', 0, 'river'),
          act(2, oppTrips.user_id, 'all_in', 9_760, 'river'),
        ],
      });
      expect(HorseLogic.decide(heroTrips, gs602, 'balanced', {}, LIVE_W8C_OPTS).action).toBe(
        'fold'
      );
    });

    it('(2D) Hands ecb12757, 4dcb44a9 & edacacf5: suppresses pure-air turn bluff-raises, 7-high river jams, and 3-barrel pure air', () => {
      const heroEcb = makeSeat(1, 11_500, 0, cards('6c', '4c'), { totalInvested: 1_800 });
      const oppEcb = makeSeat(2, 9_200, 2_600, [], { totalInvested: 4_400 });
      const gsEcb = makeTourneyState({
        stage: 'turn',
        communityCards: cards('Ks', 'Qd', '7c', '3h'),
        hero: heroEcb,
        players: [heroEcb, oppEcb],
        pot: 6_350,
        currentBet: 2_600,
        toCall: 2_600,
        actionHistory: [act(2, oppEcb.user_id, 'bet', 2_600, 'turn')],
      });
      expect(
        applyTournamentPostflopDiscipline(
          { action: 'raise', amount: 10_200, thinkTime: 0 },
          heroEcb,
          gsEcb,
          NLH_VI,
          LIVE_W8C_OPTS,
          (d) => legalizeForTest(d, heroEcb, gsEcb)
        ).action
      ).toBe('fold');
      expect(HorseLogic.decide(heroEcb, gsEcb, 'lag', {}, LIVE_W8C_OPTS).action).toBe('fold');

      const hero4dc = makeSeat(1, 4_530, 0, cards('7c', '5d'), { totalInvested: 1_400 });
      const opp4dc = makeSeat(2, 5_100, 0, [], { totalInvested: 1_400 });
      const gs4dc = makeTourneyState({
        stage: 'river',
        communityCards: cards('As', 'Kd', 'Tc', '8h', '2s'),
        hero: hero4dc,
        players: [hero4dc, opp4dc],
        pot: 2_950,
        currentBet: 0,
        toCall: 0,
        actionHistory: [
          act(1, hero4dc.user_id, 'bet', 400, 'flop'),
          act(2, opp4dc.user_id, 'call', 400, 'flop'),
          act(1, hero4dc.user_id, 'bet', 800, 'turn'),
          act(2, opp4dc.user_id, 'call', 800, 'turn'),
        ],
      });
      expect(
        applyTournamentPostflopDiscipline(
          { action: 'all_in', thinkTime: 0 },
          hero4dc,
          gs4dc,
          NLH_VI,
          LIVE_W8C_OPTS,
          (d) => legalizeForTest(d, hero4dc, gs4dc),
          0
        ).action
      ).toBe('check');
      expect(HorseLogic.decide(hero4dc, gs4dc, 'lag', {}, LIVE_W8C_OPTS).action).not.toBe('all_in');
    });

    it('(2E) Hands 94000232 & 280fd74e: converts passive river Two-Pair+/Flush checks into 48%-68% pot value bets and flat-calls with Full House+ vs <=50% pot leads into 2.6x-3.0x value raises', () => {
      // Hand 94000232: IP on river As-Ts-6s-4d-2c in 49.5bb (4,950) pot at deep SPR (14,000 behind, SPR = 2.83 > 2.2)
      const opp940 = makeSeat(1, 14_200, 0, [], { totalInvested: 2_400 });
      const hero940 = makeSeat(2, 13_800, 0, cards('Ks', 'Qs'), { totalInvested: 2_400 });
      const gs940 = makeTourneyState({
        stage: 'river',
        communityCards: cards('As', 'Ts', '6s', '4d', '2c'),
        hero: hero940,
        players: [opp940, hero940],
        dealerSeat: 2,
        pot: 4_950,
        currentBet: 0,
        toCall: 0,
        actionHistory: [act(1, opp940.user_id, 'check', 0, 'river')],
      });
      const valBet = applyTournamentPostflopDiscipline(
        { action: 'check', thinkTime: 0 },
        hero940,
        gs940,
        NLH_VI,
        LIVE_W8C_OPTS,
        (d) => legalizeForTest(d, hero940, gs940)
      );
      expect(valBet.action).toBe('bet');
      expect(valBet.amount).toBeGreaterThanOrEqual(Math.round(4_950 * 0.47));
      expect(valBet.amount).toBeLessThanOrEqual(Math.round(4_950 * 0.7));
      expect(HorseLogic.decide(hero940, gs940, 'tag', {}, LIVE_W8C_OPTS).action).toBe('bet');

      const opp280 = makeSeat(1, 5_500, 500, [], { totalInvested: 1_500 });
      const hero280 = makeSeat(2, 6_000, 0, cards('Qh', '8h'), { totalInvested: 1_000 });
      const gs280 = makeTourneyState({
        stage: 'river',
        communityCards: cards('Qd', 'Qs', '8c', '4h', '2d'),
        hero: hero280,
        players: [opp280, hero280],
        dealerSeat: 2,
        pot: 2_500,
        currentBet: 500,
        toCall: 500,
        minRaiseTo: 1_000,
        maxRaiseTo: 6_000,
        actionHistory: [act(1, opp280.user_id, 'bet', 500, 'river')],
      });
      const valRaise = applyTournamentPostflopDiscipline(
        { action: 'call', amount: 500, thinkTime: 0 },
        hero280,
        gs280,
        NLH_VI,
        LIVE_W8C_OPTS,
        (d) => legalizeForTest(d, hero280, gs280)
      );
      expect(valRaise.action).toBe('raise');
      expect(valRaise.amount).toBeGreaterThanOrEqual(Math.round(500 * 2.5));
      expect(['raise', 'all_in']).toContain(
        HorseLogic.decide(hero280, gs280, 'tag', {}, LIVE_W8C_OPTS).action
      );
    });
  });

  describe('FIX 3: Preserve postflop e < n folds in holdemAllInCallReference & require >=8 postflop obs in tournament maniacCallDown', () => {
    it('Hands 9d3e23e0 & 13b4a04d: preserves range-contracted postflop committed/ev folds against raw chip all-in overrides and 2-hand maniac samples', () => {
      const hero9d3 = makeSeat(1, 3_400, 600, cards('5d', '5c'), { totalInvested: 1_400 });
      const opp9d3 = makeSeat(2, 0, 2_100, [], { is_all_in: true, totalInvested: 2_900 });
      const gs9d3 = makeTourneyState({
        stage: 'turn',
        communityCards: cards('Ks', 'Jh', '8c', '2d'),
        hero: hero9d3,
        players: [hero9d3, opp9d3],
        pot: 4_450,
        currentBet: 2_100,
        toCall: 1_500,
        legalActions: ['fold', 'call'],
        actionHistory: [
          act(1, hero9d3.user_id, 'bet', 600, 'turn'),
          act(2, opp9d3.user_id, 'all_in', 2_100, 'turn'),
        ],
      });
      expect(HorseLogic.decide(hero9d3, gs9d3, 'balanced', {}, LIVE_W8C_OPTS).action).toBe('fold');

      // Hand 13b4a04d: genuine opponentExploitRead built from 4 hands / 2 postflop betCheckedTo obs
      const hero13b = makeSeat(1, 4_800, 0, cards('Ac', '3c'), { totalInvested: 600 });
      const opp13b = makeSeat(2, 3_900, 1_400, [], { totalInvested: 2_000 });
      const tinySampleCounters: ExploitCounters = {
        hands: 6,
        vpip: 6,
        pfr: 6,
        rfiOpp: 5,
        rfi: 5,
        threeBetOpp: 2,
        threeBet: 1,
        foldTo3BetOpp: 0,
        foldTo3Bet: 0,
        betCheckedToOpp: 2,
        betCheckedTo: 2,
        foldToBetOpp: 1,
        foldToBet: 0,
        riverCallOpp: 0,
        riverCall: 0,
        fHands: 6,
        fPfr: 6,
        fRfiOpp: 5,
        fRfi: 5,
        fThreeBetOpp: 2,
        fThreeBet: 1,
        fBetCheckedToOpp: 2,
        fBetCheckedTo: 2,
        fFoldToBetOpp: 1,
        fFoldToBet: 0,
        fRiverCallOpp: 0,
        fRiverCall: 0,
      };
      const twoObsRead = opponentExploitRead(tinySampleCounters, 'holdem:hu', 'nlh');
      vi.spyOn(HorseMind, 'opponentRead').mockReturnValue(twoObsRead);

      const gs13b = makeTourneyState({
        stage: 'turn',
        communityCards: cards('Kh', 'Ts', '7d', '3d'),
        hero: hero13b,
        players: [hero13b, opp13b],
        pot: 2_750,
        currentBet: 1_400,
        toCall: 1_400,
        actionHistory: [
          act(2, opp13b.user_id, 'raise', 300, 'preflop', { isFullRaise: true }),
          act(1, hero13b.user_id, 'call', 300, 'preflop'),
          act(1, hero13b.user_id, 'check', 0, 'turn'),
          act(2, opp13b.user_id, 'bet', 1_400, 'turn', { isFullRaise: true }),
        ],
      });
      expect(HorseLogic.decide(hero13b, gs13b, 'balanced', {}, LIVE_W8C_OPTS).action).toBe('fold');
    });
  });

  describe('FIX 4: HorseHoldemPremiumAggression postflop raise/danger yield & cash 105bb AKo 5-bet cap', () => {
    function makePostflopPremiumSpot(
      overrides: Partial<HoldemPremiumInput> = {}
    ): HoldemPremiumInput {
      const hero = makeSeat(2, 4_500, 0, cards('Ah', 'Ac'), { totalInvested: 300 });
      const opp = makeSeat(1, 4_500, 0, [], { totalInvested: 300 });
      const history: HoldemPremiumActionRecord[] = [
        { seat: 2, userId: hero.user_id, action: 'raise', amount: 300, stage: 'preflop' },
        { seat: 1, userId: opp.user_id, action: 'call', amount: 300, stage: 'preflop' },
        { seat: 1, userId: opp.user_id, action: 'check', amount: 0, stage: 'flop' },
      ];
      return {
        gameVariant: 'nlh',
        bettingStructure: 'no_limit',
        multiBoard: false,
        bombPot: false,
        tournament: true,
        stage: 'flop',
        board: cards('Kd', '8c', '3h'),
        hero,
        players: [opp, hero],
        dealerSeat: 2,
        sharedDisciplineActive: true,
        bigBlind: 100,
        pot: 650,
        currentBet: 0,
        toCall: 0,
        minRaiseTo: 100,
        maxRaiseTo: 4_500,
        legalActions: ['check', 'bet', 'all_in'],
        actionHistory: history,
        chipUnit: 1,
        ...overrides,
      };
    }

    it('Hands b1f8b889, 54154c1b, cash #63947769 & cash #63661988: yields postflop check after flop/turn raises, strong_danger_check, monotone/4-straight/paired 1-pair boards, OOP river SPR > 1.2, and caps cash AKo 5-bet calls at 105bb', () => {
      const check: HorseDecision = { action: 'check', thinkTime: 0 };

      // Dry flop IP as PFR with AA still fires c-bet when safe
      expect(
        holdemPremiumAggressionVerdict(check, makePostflopPremiumSpot())?.decision.action
      ).toBe('bet');

      // (a) Hand b1f8b889 / 98cacedd: Villain raised on flop -> turn check MUST stay check (null)
      const baseSpot = makePostflopPremiumSpot();
      const afterFlopRaise = makePostflopPremiumSpot({
        stage: 'turn',
        board: cards('Kd', '8c', '3h', '5d'),
        pot: 2_250,
        actionHistory: [
          {
            seat: 2,
            userId: baseSpot.hero.user_id,
            action: 'raise',
            amount: 250,
            stage: 'preflop',
          },
          {
            seat: 1,
            userId: baseSpot.players[0]!.user_id,
            action: 'call',
            amount: 250,
            stage: 'preflop',
          },
          { seat: 2, userId: baseSpot.hero.user_id, action: 'bet', amount: 300, stage: 'flop' },
          {
            seat: 1,
            userId: baseSpot.players[0]!.user_id,
            action: 'raise',
            amount: 900,
            stage: 'flop',
          },
          { seat: 2, userId: baseSpot.hero.user_id, action: 'call', amount: 900, stage: 'flop' },
          {
            seat: 1,
            userId: baseSpot.players[0]!.user_id,
            action: 'check',
            amount: 0,
            stage: 'turn',
          },
        ],
      });
      expect(holdemPremiumAggressionVerdict(check, afterFlopRaise)).toBeNull();

      // (b) Hand 54154c1b: base exited via `o.strong_danger_check` (`strongDangerCheck: true`) -> null
      expect(
        holdemPremiumAggressionVerdict(check, makePostflopPremiumSpot({ strongDangerCheck: true }))
      ).toBeNull();

      // (c) Cash Hand #63947769: monotone flop `9s Ts 2s` with bare 1-pair `Ah Ac` (no nut/2nd-nut FD) -> null
      expect(
        holdemPremiumAggressionVerdict(
          check,
          makePostflopPremiumSpot({
            tournament: false,
            board: cards('9s', 'Ts', '2s'),
          })
        )
      ).toBeNull();

      // 4-straight turn `9c Td Jh Qs` and paired turn `Kd 8c 3h 8d` with bare 1-pair `Ah Ac` -> null
      expect(
        holdemPremiumAggressionVerdict(
          check,
          makePostflopPremiumSpot({
            stage: 'turn',
            board: cards('9c', 'Td', 'Jh', 'Qs'),
          })
        )
      ).toBeNull();
      expect(
        holdemPremiumAggressionVerdict(
          check,
          makePostflopPremiumSpot({
            stage: 'turn',
            board: cards('Kd', '8c', '3h', '8d'),
          })
        )
      ).toBeNull();

      // (d) OOP on river at SPR > 1.2 -> null (dealerSeat = 1 => seat 2 acts first postflop, OOP!)
      expect(
        holdemPremiumAggressionVerdict(
          check,
          makePostflopPremiumSpot({
            stage: 'river',
            dealerSeat: 1,
            board: cards('Kd', '8c', '3h', '5s', '2d'),
            pot: 1_500,
            actionHistory: [
              {
                seat: 2,
                userId: baseSpot.hero.user_id,
                action: 'raise',
                amount: 300,
                stage: 'preflop',
              },
              {
                seat: 1,
                userId: baseSpot.players[0]!.user_id,
                action: 'call',
                amount: 300,
                stage: 'preflop',
              },
            ],
          })
        )
      ).toBeNull();

      // Cash Hand #63661988: Cash AKo forced 5-bet shove call cap lowered from 150bb to 105bb!
      expect(PREMIUM_CASH_AKO_FIVE_BET_CALL_CAP_BB).toBe(105);
      const makeCashAko5BetSpot = (
        effBb: number,
        sharedDisciplineActive: boolean
      ): HoldemPremiumInput => {
        const hero5 = makeSeat(1, 2 * (effBb - 24), 48, cards('As', 'Kd'), { totalInvested: 48 });
        const opp5 = makeSeat(2, 0, 2 * effBb, [], { is_all_in: true, totalInvested: 2 * effBb });
        return {
          gameVariant: 'nlh',
          bettingStructure: 'no_limit',
          multiBoard: false,
          bombPot: false,
          tournament: false,
          stage: 'preflop',
          board: [],
          hero: hero5,
          players: [hero5, opp5],
          dealerSeat: 1,
          sharedDisciplineActive,
          bigBlind: 2,
          pot: 2 * (24 + effBb + 1.5),
          currentBet: 2 * effBb,
          toCall: 2 * (effBb - 24),
          minRaiseTo: null,
          maxRaiseTo: null,
          legalActions: ['fold', 'all_in'],
          actionHistory: [
            { seat: 1, userId: hero5.user_id, action: 'raise', amount: 6, stage: 'preflop' },
            { seat: 2, userId: opp5.user_id, action: 'raise', amount: 18, stage: 'preflop' },
            { seat: 1, userId: hero5.user_id, action: 'raise', amount: 48, stage: 'preflop' },
            {
              seat: 2,
              userId: opp5.user_id,
              action: 'all_in',
              amount: 2 * effBb,
              stage: 'preflop',
            },
          ],
          chipUnit: 0.01,
        };
      };

      const baseFold: HorseDecision = { action: 'fold', thinkTime: 0 };
      expect(
        holdemPremiumAggressionVerdict(baseFold, makeCashAko5BetSpot(125, false))?.decision.action
      ).toBe('all_in');
      expect(holdemPremiumAggressionVerdict(baseFold, makeCashAko5BetSpot(125, true))).toBeNull();
      expect(
        holdemPremiumAggressionVerdict(baseFold, makeCashAko5BetSpot(95, true))?.decision.action
      ).toBe('all_in');
    });
  });

  describe('FIX 5: 2-Handed WTA Spin & HU SNG nearBubble = false, HU/Spin BB Min-Open Defense & 12-15bb BTN/SB Min-Opens, and Non-Lone <=12bb PKO Bounty Calls', () => {
    it('(5a) 2-handed WTA Spin & HU SNG never report bubble utility context while multi-paid events keep bubble protection', () => {
      // Pre-fix (`wtaBubbleGuardActive` omitted): phantom `nearBubble: true` on 1-paid WTA event reported 'bubble'
      expect(
        gtoV31UtilityContext({
          family: 'tourney_icm',
          objective: 'icm',
          tournament: { nearBubble: true, spotsPaid: 1, payoutPct: [100] },
        })
      ).toBe('bubble');

      // W8C (`wtaBubbleGuardActive: true`): 1-paid WTA event refuses phantom 'bubble'
      expect(
        gtoV31UtilityContext({
          family: 'tourney_icm',
          objective: 'icm',
          wtaBubbleGuardActive: true,
          tournament: { nearBubble: true, spotsPaid: 1, payoutPct: [100] },
        })
      ).toBe('ladder');

      // Multi-paid 2nd-place prize (e.g. 65/35 Spin or MTT bubble) still reports 'bubble'
      expect(
        gtoV31UtilityContext({
          family: 'tourney_icm',
          objective: 'icm',
          wtaBubbleGuardActive: true,
          tournament: { nearBubble: true, spotsPaid: 2, payoutPct: [65, 35] },
        })
      ).toBe('bubble');
    });

    it('(5b) HU SNG & 3-handed Spin BB defends >= 58% of combos vs <= 2.5bb min-opens, and 12-15bb BTN/SB playable hands min-open instead of open-folding (3b490c21)', () => {
      let defendedCombos = 0;
      let totalCombos = 0;

      for (let i = 0; i < RANK_ORDER.length; i++) {
        for (let j = i; j < RANK_ORDER.length; j++) {
          const r1 = RANK_ORDER[i]!;
          const r2 = RANK_ORDER[j]!;
          const variants: Array<{ hole: Card[]; weight: number; label: string }> =
            i === j
              ? [{ hole: cards(`${r1}s`, `${r2}h`), weight: 6, label: `${r1}${r2}` }]
              : [
                  { hole: cards(`${r1}s`, `${r2}s`), weight: 4, label: `${r1}${r2}s` },
                  { hole: cards(`${r1}s`, `${r2}h`), weight: 12, label: `${r1}${r2}o` },
                ];
          for (const v of variants) {
            const btn = makeSeat(1, 2_300, 200, [], { totalInvested: 200 });
            const sb = makeSeat(2, 2_450, 50, [], { is_folded: true, totalInvested: 50 });
            const bbHero = makeSeat(3, 2_400, 100, v.hole, { totalInvested: 100 });
            const gsSpinBb = makeTourneyState({
              stage: 'preflop',
              hero: bbHero,
              players: [btn, sb, bbHero],
              dealerSeat: 1,
              pot: 350,
              currentBet: 200,
              toCall: 100,
              minRaiseTo: 300,
              maxRaiseTo: 2_500,
              legalActions: ['fold', 'call', 'raise', 'all_in'],
              actionHistory: [
                act(1, btn.user_id, 'raise', 200, 'preflop'),
                act(2, sb.user_id, 'fold', 0, 'preflop'),
              ],
              tournament: {
                entrants: 3,
                playersLeft: 3,
                spotsPaid: 1,
                payoutPct: [100],
                stacks: [2_500, 2_500, 2_500],
                nearBubble: true,
              },
            });
            const dec = HorseLogic.decide(bbHero, gsSpinBb, 'balanced', {}, LIVE_W8C_OPTS);
            totalCombos += v.weight;
            if (dec.action !== 'fold') defendedCombos += v.weight;
            if (v.label === '72o' || v.label === '83o') {
              expect(dec.action).toBe('fold');
            }
            if (v.label === 'K4s' || v.label === '87s' || v.label === 'Q9o' || v.label === 'J9o') {
              expect(dec.action).not.toBe('fold');
            }
          }
        }
      }
      expect(totalCombos).toBe(1_326);
      expect(defendedCombos / totalCombos).toBeGreaterThanOrEqual(0.58);

      for (const playable of [cards('Qs', '9h'), cards('Kd', '4d'), cards('Jc', '9s')]) {
        const btnHero = makeSeat(1, 1_350, 0, playable, { totalInvested: 0 });
        const sbOpp = makeSeat(2, 1_450, 50, [], { totalInvested: 50 });
        const bbOpp = makeSeat(3, 1_400, 100, [], { totalInvested: 100 });
        const gsBtn13 = makeTourneyState({
          stage: 'preflop',
          hero: btnHero,
          players: [btnHero, sbOpp, bbOpp],
          dealerSeat: 1,
          pot: 150,
          currentBet: 100,
          toCall: 100,
          minRaiseTo: 200,
          maxRaiseTo: 1_350,
          legalActions: ['fold', 'call', 'raise', 'all_in'],
          actionHistory: [],
          tournament: {
            entrants: 3,
            playersLeft: 3,
            spotsPaid: 1,
            payoutPct: [100],
            stacks: [1_350, 1_500, 1_500],
            nearBubble: false,
          },
        });
        const openDec = HorseLogic.decide(btnHero, gsBtn13, 'balanced', {}, LIVE_W8C_OPTS);
        expect(['raise', 'all_in']).toContain(openDec.action);
      }
    });

    it('(5c) Hands ac08a602 & ca20e59b: covering 35-58bb stacks price PKO bounty overlay on non-lone <=12bb shoves preceded by an open or limp', () => {
      for (const hole of [cards('Qs', '8s'), cards('Ad', '7c'), cards('Ah', '6s')]) {
        const heroCover = makeSeat(1, 4_300, 200, hole, { totalInvested: 200 });
        const shortPko = makeSeat(2, 0, 540, [], { is_all_in: true, totalInvested: 540 });
        const sbFolded = makeSeat(3, 3_800, 50, [], { is_folded: true, totalInvested: 50 });
        const bbFolded = makeSeat(4, 4_100, 100, [], { is_folded: true, totalInvested: 100 });
        const gsPkoOpenJam = makeTourneyState({
          stage: 'preflop',
          hero: heroCover,
          players: [heroCover, shortPko, sbFolded, bbFolded],
          dealerSeat: 2,
          pot: 890,
          currentBet: 540,
          toCall: 340,
          minRaiseTo: 880,
          maxRaiseTo: 4_500,
          legalActions: ['fold', 'call'],
          actionHistory: [
            act(1, heroCover.user_id, 'raise', 200, 'preflop'),
            act(2, shortPko.user_id, 'all_in', 540, 'preflop'),
            act(3, sbFolded.user_id, 'fold', 0, 'preflop'),
            act(4, bbFolded.user_id, 'fold', 0, 'preflop'),
          ],
          tournament: {
            entrants: 120,
            playersLeft: 32,
            spotsPaid: 18,
            payoutPct: [
              24, 15, 11, 8, 6, 5, 4, 3.5, 3, 2.5, 2.5, 2.5, 2.3, 2.2, 2.2, 2.1, 2.1, 2.1,
            ],
            stacks: [4_500, 540, 3_850, 4_200],
            isPko: true,
            bountyFactor: 0.5,
            buyInCents: 10_000,
            prizePoolCents: 600_000,
            bountyPoolCents: 600_000,
            meanBountyCents: 6_500,
            bountyByUser: {
              [heroCover.user_id]: 7_500,
              [shortPko.user_id]: 10_000,
            },
            startingStackChips: 3_000,
            nearBubble: false,
          },
        });
        expect(
          HorseLogic.decide(heroCover, gsPkoOpenJam, 'balanced', {}, LIVE_W8C_OPTS).action
        ).toBe('call');
      }

      const coLimper = makeSeat(1, 2_700, 100, [], { totalInvested: 100 });
      const btnJammer = makeSeat(2, 0, 480, [], { is_all_in: true, totalInvested: 480 });
      const sbFold = makeSeat(3, 3_200, 50, [], { is_folded: true, totalInvested: 50 });
      const bbCoverHero = makeSeat(4, 4_700, 100, cards('Ac', '7d'), { totalInvested: 100 });
      const gsPkoLimpJam = makeTourneyState({
        stage: 'preflop',
        hero: bbCoverHero,
        players: [coLimper, btnJammer, sbFold, bbCoverHero],
        dealerSeat: 2,
        pot: 730,
        currentBet: 480,
        toCall: 380,
        minRaiseTo: 860,
        maxRaiseTo: 4_800,
        legalActions: ['fold', 'call', 'raise', 'all_in'],
        actionHistory: [
          act(1, coLimper.user_id, 'call', 100, 'preflop'),
          act(2, btnJammer.user_id, 'all_in', 480, 'preflop'),
          act(3, sbFold.user_id, 'fold', 0, 'preflop'),
        ],
        tournament: {
          entrants: 100,
          playersLeft: 28,
          spotsPaid: 15,
          payoutPct: [25, 16, 11, 8, 6, 5, 4, 3.5, 3, 2.5, 2.2, 2, 1.8, 1.6, 1.4],
          stacks: [2_800, 480, 3_250, 4_800],
          isPko: true,
          bountyFactor: 0.5,
          buyInCents: 10_000,
          prizePoolCents: 500_000,
          bountyPoolCents: 500_000,
          meanBountyCents: 6_500,
          bountyByUser: {
            [bbCoverHero.user_id]: 7_500,
            [btnJammer.user_id]: 12_500,
          },
          startingStackChips: 3_000,
          nearBubble: false,
        },
      });
      expect(
        HorseLogic.decide(bbCoverHero, gsPkoLimpJam, 'balanced', {}, LIVE_W8C_OPTS).action
      ).toBe('call');
    });
  });

  describe('Forensic Purity: Identity blindness, zero RNG consumption, and option-off byte-identity', () => {
    it('consumes zero fastRandom draws, branches on zero identity fields, and is a 100% no-op when options are false/absent', () => {
      const oppA = makeSeat(1, 6_200, 0, [], {
        user_id: '00000000-0000-4000-8000-000000000aaa',
        username: 'AlphaHuman',
        is_horse: false,
        totalInvested: 1_500,
      });
      const heroA = makeSeat(2, 6_500, 0, cards('Ks', 'Qs'), {
        user_id: '00000000-0000-4000-8000-000000000bbb',
        username: 'HeroHorseA',
        is_horse: true,
        totalInvested: 1_500,
      });
      const gsA = makeTourneyState({
        stage: 'river',
        communityCards: cards('As', 'Ts', '6s', '4d', '2c'),
        hero: heroA,
        players: [oppA, heroA],
        dealerSeat: 2,
        pot: 3_150,
        currentBet: 0,
        toCall: 0,
        actionHistory: [act(1, oppA.user_id, 'check', 0, 'river')],
      });

      const rngBefore = saveFastRandom();
      const baseCheck: HorseDecision = { action: 'check', thinkTime: 0 };
      expect(
        applyTournamentPostflopDiscipline(baseCheck, heroA, gsA, NLH_VI, {}, (d) =>
          legalizeForTest(d, heroA, gsA)
        )
      ).toBe(baseCheck);

      const outA = applyTournamentPostflopDiscipline(
        baseCheck,
        heroA,
        gsA,
        NLH_VI,
        LIVE_W8C_OPTS,
        (d) => legalizeForTest(d, heroA, gsA)
      );
      expect(saveFastRandom()).toEqual(rngBefore);
      expect(outA.action).toBe('bet');

      const oppB = {
        ...oppA,
        user_id: '00000000-0000-4000-8000-000000000ccc',
        username: 'DifferentHorse',
        is_horse: true,
      };
      const heroB = {
        ...heroA,
        user_id: '00000000-0000-4000-8000-000000000ddd',
        username: 'DifferentHero',
        is_horse: false,
      };
      const gsB = makeTourneyState({
        ...gsA,
        hero: heroB,
        players: [oppB, heroB],
        actionHistory: [act(1, oppB.user_id, 'check', 0, 'river')],
      });
      const outB = applyTournamentPostflopDiscipline(
        baseCheck,
        heroB,
        gsB,
        NLH_VI,
        LIVE_W8C_OPTS,
        (d) => legalizeForTest(d, heroB, gsB)
      );
      expect(outB).toEqual(outA);
    });
  });
});
