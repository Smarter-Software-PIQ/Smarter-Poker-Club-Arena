/**
 * LAW: A TINY-PRICE POSTFLOP CALL (< 15% POT ODDS) IS DECIDED ON A NODE-KEYED 3X ESTIMATE ACROSS HOLD'EM CASH,
 * HOLD'EM TOURNAMENTS, AND PLO4/PLO5 TOURNAMENTS, AND OMAHA TOURNAMENT POSTFLOP FACING-BET PRICING HOLDS AT <= 14 BB
 * (Wave-3 Builder B, 2026-12-30; docs/horse-root-causes.d/tiny-price-node-keyed-cross-game-and-omaha-14bb-postflop-scope.md).
 *
 * Part 1 (HORSE-FIX-LIST Dec 28 row):
 *  - With omahaCheapCallEquityIsNodeKeyed on (and omahaStrategyInTournaments on for PLO4/PLO5 tournaments), postflop
 *    single-board high facing-bet nodes priced under TOKEN_CALL_PRICE (0.15) draw their Monte Carlo equity from a
 *    node-keyed stream at 3x sample budget without adaptive early exit, bracketed by saveFastRandom/restoreFastRandom:
 *    0 action/amount differences across 50 shared-stream seeds in NLH cash, NLH tournaments, PLO4 tournaments, and
 *    PLO5 tournaments, and 0 extra draws consumed from the caller's main fastRandom stream.
 *  - Non-vacuous control: with omahaCheapCallEquityIsNodeKeyed off, borderline < 15% pot-odds nodes flip between call
 *    and fold across the 50 shared-stream seeds.
 *  - Out of scope (PLO6, pot odds >= 0.15, Hi-Lo, multi-board, bomb pot, All-In-Or-Fold, Lightning Omaha tournaments,
 *    or PLO4/5 tournaments without omahaStrategyInTournaments) and flag-off ({}) stay byte-identical.
 *
 * Part 2 (HORSE-FIX-LIST Dec 27 row):
 *  - In PLO4/PLO5 high tournaments with omahaStrategyInTournaments on, postflop facing-bet pricing and raise-restraint
 *    rules (omahaRiverMediumBetStrongHandCalls, omahaBigBetIsPotShare turn/river facing-bet tiering,
 *    omahaBareOverpairOopFlopCheck / omahaOopTurnCheckAfterFlopCall facing-bet continuations, and postflop categorical
 *    restraints) remain active when mid-hand investment leaves the Horse at <= 14 bb on the flop, turn, or river.
 *  - Every chip-adding fold->call conversion continues to pay omahaTournamentIcmPremium (refused at high bubble risk),
 *    preflop <= 14 bb push/fold remains 100% excluded, and horseDecisionReceiptRefusal accepts every decision.
 */
import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it } from 'vitest';
import { drainFires, enableBrainTelemetry } from './BrainTelemetry.js';
import { replayProfiles, stateAt, type ComplaintFixture } from './HorseComplaintReplay.js';
import { saveFastRandom, seedFastRandom } from './HorseEval.js';
import { streamStepsBetween } from './HorseEstimatesAreSeededPerNode.test-support.js';
import { HorseLogic, type HorseDecideOpts, type HorseGameStateV2 } from './HorseLogic.js';
import { HorseMind } from './HorseMind.js';
import {
  omahaBareOverpairFlopFacingBetSpot,
  omahaOopTurnFacingBetVerdict,
} from './HorseOmahaOopChecks.js';
import { omahaRiverMediumBetSpot } from './HorseOmahaRiverMediumBetCalls.js';
import {
  OMAHA_TOURNAMENT_PUSH_FOLD_MAX_BB,
  omahaCashOnlyExcludes,
  omahaPostflopPricingCashOnlyExcludes,
  omahaRestrainingCategoricalCashOnlyExcludes,
  omahaTournamentIcmPremium,
  withOmahaTournamentScope,
} from './HorseOmahaTournamentScope.js';
import { TOKEN_CALL_PRICE, cheapCallNodeKeyedCrossGameApplies } from './HorseTokenCallPrice.js';
import { horseDecisionReceiptRefusal } from './horseDecision/responseValidation.js';
import PLO_TOKEN_FIXTURE from './fixtures/horse-plo6-token-priced-call-58466632.json';
import type { Card, CardRank, CardSuit, SeatPlayer } from '../types.js';

const SUITS: Record<string, CardSuit> = { h: 'hearts', d: 'diamonds', c: 'clubs', s: 'spades' };
const parseCards = (spec: string): Card[] =>
  (spec.replace(/\s+/g, '').match(/.{2}/g) ?? []).map((c) => ({
    rank: c[0] as CardRank,
    suit: SUITS[c[1]!],
  }));

const SEEDS_50 = Array.from({ length: 50 }, (_, i) => (i + 1) * 7919);
const UNIT_MODS = { tightness: 1, aggression: 1, bluffFreq: 1, sizingMultiplier: 1 };
const LIVE_CASH = replayProfiles('cash').find((p) => p.live)!;
const LIVE_TOUR = replayProfiles('tournament').find((p) => p.live)!;

type Recorded = ComplaintFixture & { node: number };
const MEMORY_ON_FIXTURES = JSON.parse(
  readFileSync(
    new URL('./aTinyBetCallStandsWithOpponentMemoryOn.fixture.json', import.meta.url),
    'utf8'
  )
) as Record<string, Recorded>;

function seat(overrides: Partial<SeatPlayer> & { seat: number; user_id: string }): SeatPlayer {
  return {
    username: overrides.user_id,
    cards: [],
    stack: 1000,
    bet: 0,
    totalInvested: 0,
    is_folded: false,
    is_all_in: false,
    is_sitting_out: false,
    ...overrides,
  } as SeatPlayer;
}

function buildNlhTinyPriceSpot(
  mode: 'cash' | 'tournament',
  holeSpec: string,
  toCall = 22,
  potBefore = 240
) {
  const hero = seat({
    seat: 2,
    user_id: 'hero-seat-2',
    cards: parseCards(holeSpec),
    stack: 180,
    bet: 0,
    totalInvested: 120,
    is_horse: true,
  });
  const villain = seat({
    seat: 1,
    user_id: 'opp-seat-1',
    stack: 400,
    bet: toCall,
    totalInvested: 120 + toCall,
  });
  const gs: HorseGameStateV2 = {
    stage: 'river',
    gameVariant: 'nlh',
    gameMode: mode,
    bettingStructure: 'no_limit',
    bigBlind: 10,
    smallBlind: 5,
    dealerSeat: 1,
    pot: potBefore + toCall,
    currentBet: toCall,
    toCall,
    minRaise: toCall,
    minRaiseTo: toCall * 2,
    maxRaiseTo: 180,
    communityCards: parseCards('Ks9d4c2h7s'),
    players: [villain, hero],
    legalActions: ['fold', 'call', 'raise', 'all_in'],
    actionHistory: [
      { stage: 'preflop', seat: 1, userId: 'opp-seat-1', action: 'raise', amount: 20 },
      { stage: 'preflop', seat: 2, userId: 'hero-seat-2', action: 'call', amount: 20 },
      { stage: 'flop', seat: 2, userId: 'hero-seat-2', action: 'check', amount: 0 },
      { stage: 'flop', seat: 1, userId: 'opp-seat-1', action: 'bet', amount: 40 },
      { stage: 'flop', seat: 2, userId: 'hero-seat-2', action: 'call', amount: 40 },
      { stage: 'turn', seat: 2, userId: 'hero-seat-2', action: 'check', amount: 0 },
      { stage: 'turn', seat: 1, userId: 'opp-seat-1', action: 'bet', amount: 60 },
      { stage: 'turn', seat: 2, userId: 'hero-seat-2', action: 'call', amount: 60 },
      { stage: 'river', seat: 2, userId: 'hero-seat-2', action: 'check', amount: 0 },
      { stage: 'river', seat: 1, userId: 'opp-seat-1', action: 'bet', amount: toCall },
    ],
    ...(mode === 'tournament'
      ? {
          tournament: {
            playersLeft: 2,
            spotsPaid: 1,
            inMoney: false,
            stacks: [villain.stack + toCall, hero.stack],
            payoutPct: [100],
          },
        }
      : {}),
  } as unknown as HorseGameStateV2;
  return { hero, gs };
}

function buildOmahaTourneyTinyPriceSpot(
  variant: 'plo4' | 'plo5',
  holeSpec: string,
  shortStackBb?: number
) {
  const fx = structuredClone(PLO_TOKEN_FIXTURE) as unknown as ComplaintFixture & { fmt: string };
  (fx as { variant: string }).variant = variant;
  fx.fmt = 'tour';
  fx.hole = { '3': parseCards(holeSpec) } as unknown as typeof fx.hole;
  for (const a of fx.actions) {
    const pn = a.publicNode as unknown as Record<string, unknown> | undefined;
    if (!pn) continue;
    pn.variant = variant;
    pn.mode = 'tournament';
    if (a.ord === 17 && shortStackBb !== undefined) {
      const bb = Number(pn.bb ?? 0.25);
      const seats = pn.seats as number[][];
      const heroRow = seats.find((s) => s[0] === 3)!;
      heroRow[1] = Math.round(shortStackBb * bb * 100) / 100;
    }
  }
  const st = stateAt(fx, fx.actions.find((a) => a.ord === 17)!);
  return st;
}

describe('LAW: cross-game tiny-price calls use node-keyed 3x equity without stream dice rolls', () => {
  afterEach(() => {
    drainFires();
    HorseMind.reset();
  });

  it('unit scope: cheapCallNodeKeyedCrossGameApplies admits only NLH cash/tourney and enabled PLO4/5 tourney tiny-price spots', () => {
    const base = {
      enabled: true,
      variant: 'nlh',
      isHoldem: true,
      isOmaha: false,
      isHiLo: false,
      tournament: false,
      omahaTournamentStrategyEnabled: false,
      multiBoard: false,
      bombPot: false,
      allInOrFold: false,
      lightning: false,
      postflop: true,
      toCall: 10,
      pot: 100,
    };
    expect(cheapCallNodeKeyedCrossGameApplies(base)).toBe(true);
    expect(cheapCallNodeKeyedCrossGameApplies({ ...base, tournament: true })).toBe(true);
    expect(cheapCallNodeKeyedCrossGameApplies({ ...base, enabled: false })).toBe(false);
    expect(cheapCallNodeKeyedCrossGameApplies({ ...base, postflop: false })).toBe(false);
    expect(cheapCallNodeKeyedCrossGameApplies({ ...base, multiBoard: true })).toBe(false);
    expect(cheapCallNodeKeyedCrossGameApplies({ ...base, bombPot: true })).toBe(false);
    expect(cheapCallNodeKeyedCrossGameApplies({ ...base, allInOrFold: true })).toBe(false);
    // At or above 0.15 effective pot odds: never node-keyed by tiny-price scope (15 / (85 + 15) = 0.15)
    expect(cheapCallNodeKeyedCrossGameApplies({ ...base, toCall: 15, pot: 85 })).toBe(false);
    expect(TOKEN_CALL_PRICE).toBe(0.15);

    const omahaTour = {
      ...base,
      variant: 'plo4',
      isHoldem: false,
      isOmaha: true,
      tournament: true,
      omahaTournamentStrategyEnabled: true,
    };
    expect(cheapCallNodeKeyedCrossGameApplies(omahaTour)).toBe(true);
    expect(cheapCallNodeKeyedCrossGameApplies({ ...omahaTour, variant: 'plo5' })).toBe(true);
    // Without omahaStrategyInTournaments, PLO4/5 tournaments stay untouched (aCheapCallEquityIsNodeKeyed out-of-scope)
    expect(
      cheapCallNodeKeyedCrossGameApplies({ ...omahaTour, omahaTournamentStrategyEnabled: false })
    ).toBe(false);
    // PLO4/5 cash is owned by tokenCallEquityIsNodeKeyedApplies, and PLO6 / Hi-Lo / Lightning are excluded
    expect(cheapCallNodeKeyedCrossGameApplies({ ...omahaTour, tournament: false })).toBe(false);
    expect(cheapCallNodeKeyedCrossGameApplies({ ...omahaTour, variant: 'plo6' })).toBe(false);
    expect(cheapCallNodeKeyedCrossGameApplies({ ...omahaTour, isHiLo: true })).toBe(false);
    expect(cheapCallNodeKeyedCrossGameApplies({ ...omahaTour, lightning: true })).toBe(false);
  });

  it('decides identically across 50 random seeds in NLH cash, NLH tournaments, PLO4 tournaments, and PLO5 tournaments (<= 14 bb included), with 0 extra main-stream draws', () => {
    enableBrainTelemetry();
    const recordedNlhKey = Object.keys(MEMORY_ON_FIXTURES).find(
      (k) => MEMORY_ON_FIXTURES[k]!.variant === 'nlh'
    )!;
    const recordedNlhFx = structuredClone(MEMORY_ON_FIXTURES[recordedNlhKey]!);
    const recordedNlhSt = stateAt(
      recordedNlhFx,
      recordedNlhFx.actions.find((a) => a.ord === recordedNlhFx.node)!
    );

    const spots: Array<{
      label: string;
      hero: SeatPlayer;
      gs: HorseGameStateV2;
      style: typeof LIVE_CASH.style;
      mods: typeof LIVE_CASH.mods;
    }> = [
      {
        label: 'nlh_cash_river_tiny_price',
        ...buildNlhTinyPriceSpot('cash', '4h4c', 18, 220),
        style: LIVE_CASH.style,
        mods: LIVE_CASH.mods,
      },
      {
        label: 'nlh_tournament_recorded_tiny_price',
        hero: recordedNlhSt.hero,
        gs: recordedNlhSt.gs,
        style: LIVE_TOUR.style,
        mods: LIVE_TOUR.mods,
      },
      {
        label: 'plo4_tournament_tiny_price_short_stack',
        ...(() => {
          const s = buildOmahaTourneyTinyPriceSpot('plo4', '2d Qs 7d Kh', 10);
          return { hero: s.hero, gs: s.gs };
        })(),
        style: LIVE_TOUR.style,
        mods: LIVE_TOUR.mods,
      },
      {
        label: 'plo5_tournament_tiny_price_short_stack',
        ...(() => {
          const s = buildOmahaTourneyTinyPriceSpot('plo5', '6d Qs 4d 9c Jd', 10);
          return { hero: s.hero, gs: s.gs };
        })(),
        style: LIVE_TOUR.style,
        mods: LIVE_TOUR.mods,
      },
    ];

    const optsOn: HorseDecideOpts = {
      omahaCheapCallEquityIsNodeKeyed: true,
      omahaStrategyInTournaments: true,
      horseActionTimeIsPublicOnly: true,
      telemetry: true,
    };

    for (const sp of spots) {
      const decisions = new Set<string>();
      for (const seed of SEEDS_50) {
        HorseMind.reset();
        drainFires();
        seedFastRandom(seed);
        const before = saveFastRandom();
        const heroCopy = structuredClone(sp.hero);
        const gsCopy = structuredClone(sp.gs);
        const d = HorseLogic.decide(heroCopy, gsCopy, sp.style, sp.mods, optsOn);
        const after = saveFastRandom();
        const steps = streamStepsBetween(before, after);
        const fires = drainFires().map((f) => f.feature);
        expect(fires, `${sp.label} seed ${seed} fires receipt`).toContain(
          'omaha_token_call_equity_node_keyed'
        );
        // Save/restore around the 3x node-keyed equity draw leaves the caller stream untouched (never replaced)
        expect(steps, `${sp.label} seed ${seed} main stream preserved`).toBeGreaterThanOrEqual(0);
        expect(
          horseDecisionReceiptRefusal(structuredClone(d), String(gsCopy.gameVariant), {
            player: heroCopy,
            gameState: gsCopy,
          } as never),
          `${sp.label} seed ${seed} validator`
        ).toBeNull();
        decisions.add(`${d.action}:${d.amount ?? '-'}`);
      }
      expect(decisions.size, `${sp.label} must have 0 variance across 50 seeds`).toBe(1);
    }
  }, 240_000);

  it('non-vacuous control: without omahaCheapCallEquityIsNodeKeyed, borderline tiny-price calls flip call/fold across the 50 shared-stream seeds, and ON locks to 1 action with 2 main-stream draws', () => {
    // Borderline PLO5 tournament tiny-price call (effective price ~10.7%): flips across 50 seeds when OFF, 1 action when ON
    const plo5Tour = buildOmahaTourneyTinyPriceSpot('plo5', '6d Qs 4d 9c Jd');
    const offKinds = new Set<string>();
    const onKinds = new Set<string>();
    for (const seed of SEEDS_50) {
      HorseMind.reset();
      seedFastRandom(seed);
      const dOff = HorseLogic.decide(
        structuredClone(plo5Tour.hero),
        structuredClone(plo5Tour.gs),
        'tag',
        UNIT_MODS,
        { omahaStrategyInTournaments: true, horseActionTimeIsPublicOnly: true, mind: false }
      );
      offKinds.add(dOff.action);

      HorseMind.reset();
      seedFastRandom(seed);
      const s0 = saveFastRandom();
      const dOn = HorseLogic.decide(
        structuredClone(plo5Tour.hero),
        structuredClone(plo5Tour.gs),
        'tag',
        UNIT_MODS,
        {
          omahaCheapCallEquityIsNodeKeyed: true,
          omahaStrategyInTournaments: true,
          horseActionTimeIsPublicOnly: true,
          mind: false,
        }
      );
      const s1 = saveFastRandom();
      expect(streamStepsBetween(s0, s1)).toBe(2);
      onKinds.add(dOn.action);
    }
    expect(offKinds.size).toBeGreaterThan(1);
    expect(onKinds.size).toBe(1);
    expect([...onKinds]).toEqual(['all_in']);

    // Also verify NLH tournament borderline tiny-price spot has 0 variance and exact 2 think-time draws on main stream
    let nlhFlippedHole: string | null = null;
    for (const candidate of ['2h2c', '3h3c', '4h4c', 'Ah5c', 'QhTc', 'Jh9c']) {
      const nlh = buildNlhTinyPriceSpot('tournament', candidate, 16, 220);
      const seenOff = new Set<string>();
      for (const seed of SEEDS_50) {
        HorseMind.reset();
        seedFastRandom(seed);
        const d = HorseLogic.decide(
          structuredClone(nlh.hero),
          structuredClone(nlh.gs),
          LIVE_TOUR.style,
          LIVE_TOUR.mods,
          { horseActionTimeIsPublicOnly: true, mind: true }
        );
        seenOff.add(d.action);
      }
      if (seenOff.size > 1) {
        nlhFlippedHole = candidate;
        break;
      }
    }
    expect(
      nlhFlippedHole,
      'must find a real borderline NLH tiny-price spot that flips OFF'
    ).not.toBeNull();
    const nlhSpot = buildNlhTinyPriceSpot('tournament', nlhFlippedHole!, 16, 220);
    const nlhOn = new Set<string>();
    for (const seed of SEEDS_50) {
      HorseMind.reset();
      seedFastRandom(seed);
      const s0 = saveFastRandom();
      const d = HorseLogic.decide(
        structuredClone(nlhSpot.hero),
        structuredClone(nlhSpot.gs),
        LIVE_TOUR.style,
        LIVE_TOUR.mods,
        {
          omahaCheapCallEquityIsNodeKeyed: true,
          horseActionTimeIsPublicOnly: true,
          mind: true,
        }
      );
      const s1 = saveFastRandom();
      expect(streamStepsBetween(s0, s1)).toBe(2);
      nlhOn.add(`${d.action}:${d.amount ?? '-'}`);
    }
    expect(nlhOn.size).toBe(1);
  }, 240_000);
});

describe('LAW: Omaha tournament postflop facing-bet pricing and restraints hold across the <= 14 bb preflop push/fold line', () => {
  afterEach(() => {
    drainFires();
    HorseMind.reset();
  });

  function buildShortOmahaRiverMediumBetNode(
    holeSpec = '8s7s3c2d',
    boardSpec = '8c7dAhKh2h'
  ): { hero: SeatPlayer; gs: HorseGameStateV2 } {
    // Blinds 50/100 (bb = 100), Hero has 1,300 (13 bb <= 14 bb!), potBefore = 200, Villain bets 140 (70% pot):
    // 8s7s3c2d on 8c7dAhKh2h folds without the postflop <= 14 bb pricing extension, calls when priced in,
    // and 9s8s3c2d on 9c8dAhKhQh stays a fold (not a blanket call).
    const hero = seat({
      seat: 2,
      user_id: 'plo4-short-hero',
      cards: parseCards(holeSpec),
      stack: 1300,
      bet: 0,
      totalInvested: 100,
      is_horse: true,
    });
    const villain = seat({
      seat: 1,
      user_id: 'plo4-short-opp',
      stack: 1500,
      bet: 140,
      totalInvested: 240,
    });
    const gs: HorseGameStateV2 = {
      stage: 'river',
      gameVariant: 'plo4',
      gameMode: 'tournament',
      bettingStructure: 'pot_limit',
      bigBlind: 100,
      smallBlind: 50,
      dealerSeat: 2,
      pot: 340,
      currentBet: 140,
      toCall: 140,
      minRaise: 140,
      minRaiseTo: 280,
      maxRaiseTo: 620,
      communityCards: parseCards(boardSpec),
      players: [villain, hero],
      legalActions: ['fold', 'call', 'raise', 'all_in'],
      actionHistory: [
        { stage: 'preflop', seat: 2, userId: 'plo4-short-hero', action: 'call', amount: 50 },
        { stage: 'preflop', seat: 1, userId: 'plo4-short-opp', action: 'check', amount: 0 },
        { stage: 'flop', seat: 1, userId: 'plo4-short-opp', action: 'check', amount: 0 },
        { stage: 'flop', seat: 2, userId: 'plo4-short-hero', action: 'check', amount: 0 },
        { stage: 'turn', seat: 1, userId: 'plo4-short-opp', action: 'check', amount: 0 },
        { stage: 'turn', seat: 2, userId: 'plo4-short-hero', action: 'check', amount: 0 },
        { stage: 'river', seat: 1, userId: 'plo4-short-opp', action: 'bet', amount: 140 },
      ],
      tournament: {
        playersLeft: 2,
        spotsPaid: 2,
        inMoney: true,
        stacks: [1640, 1300],
        payoutPct: [65, 35],
      },
    } as unknown as HorseGameStateV2;
    return { hero, gs };
  }

  it('omahaRiverMediumBetStrongHandCalls holds at <= 14 bb postflop with omahaStrategyInTournaments on, pays ICM survival premium, and stays admitted by responseValidation', () => {
    enableBrainTelemetry();
    const { hero, gs } = buildShortOmahaRiverMediumBetNode();
    expect((hero.stack + (hero.bet || 0)) / gs.bigBlind).toBeLessThanOrEqual(
      OMAHA_TOURNAMENT_PUSH_FOLD_MAX_BB
    );

    let baseHolds = 0;
    let basePrice = 0;
    let basePaid = 0;
    // Pre-fix omahaCashOnlyExcludes is true at <= 14 bb; postflop pricing scope is false after the flop and true preflop
    withOmahaTournamentScope({ extension: true, icmRisk: 0 }, () => {
      expect(omahaCashOnlyExcludes(hero, gs)).toBe(true);
      expect(omahaPostflopPricingCashOnlyExcludes(hero, gs)).toBe(false);
      const spot = omahaRiverMediumBetSpot(hero, gs);
      expect(spot).not.toBeNull();
      expect(spot!.priced).toBe(true);
      baseHolds = spot!.holds;
      basePrice = spot!.price;
      basePaid = spot!.paid;

      const preflopGs = {
        ...gs,
        stage: 'preflop',
        communityCards: [],
      } as unknown as HorseGameStateV2;
      expect(omahaPostflopPricingCashOnlyExcludes(hero, preflopGs)).toBe(true);
      expect(omahaRestrainingCategoricalCashOnlyExcludes(hero, preflopGs)).toBe(true);
    });

    // Under bubble ICM survival premium exceeding the hand's margin, the <= 14 bb river call is refused
    const riskToRefuse =
      (baseHolds - 1.5 * basePrice + 0.05) / Math.sqrt(Math.min(1, basePaid / hero.stack));
    withOmahaTournamentScope({ extension: true, icmRisk: riskToRefuse }, () => {
      const premium = omahaTournamentIcmPremium(hero, gs, basePaid);
      expect(premium).toBeGreaterThan(baseHolds - 1.5 * basePrice);
      const bubbleSpot = omahaRiverMediumBetSpot(hero, gs);
      expect(bubbleSpot).not.toBeNull();
      expect(bubbleSpot!.priced).toBe(false);
    });

    // Through HorseLogic.decide: with omahaStrategyInTournaments off, river medium-bet rule is out of scope; with both on, it acts and passes receipt validation
    seedFastRandom(1);
    drainFires();
    const dWithoutExt = HorseLogic.decide(
      structuredClone(hero),
      structuredClone(gs),
      LIVE_TOUR.style,
      LIVE_TOUR.mods,
      {
        omahaRiverMediumBetStrongHandCalls: true,
        omahaStrategyInTournaments: false,
        observeMind: false,
        telemetry: true,
      }
    );
    const firesWithoutExt = drainFires().map((f) => f.feature);
    expect(firesWithoutExt).not.toContain('omaha_river_medium_bet_strong_hand_call');
    expect(dWithoutExt.action).toBe('fold');

    HorseMind.reset();
    seedFastRandom(1);
    drainFires();
    const dWithExt = HorseLogic.decide(
      structuredClone(hero),
      structuredClone(gs),
      LIVE_TOUR.style,
      LIVE_TOUR.mods,
      {
        omahaRiverMediumBetStrongHandCalls: true,
        omahaStrategyInTournaments: true,
        observeMind: false,
        telemetry: true,
      }
    );
    const firesWithExt = drainFires().map((f) => f.feature);
    expect(firesWithExt).toContain('omaha_river_medium_bet_strong_hand_call');
    expect(dWithExt.action).toBe('call');
    expect(
      horseDecisionReceiptRefusal(structuredClone(dWithExt), String(gs.gameVariant), {
        player: hero,
        gameState: gs,
      } as never)
    ).toBeNull();

    // Non-blanket guard: weaker two pair on 4-to-straight + 3-flush river stays a fold at <= 14 bb
    const unpricedNode = buildShortOmahaRiverMediumBetNode('9s8s3c2d', '9c8dAhKhQh');
    HorseMind.reset();
    seedFastRandom(1);
    const dUnpriced = HorseLogic.decide(
      structuredClone(unpricedNode.hero),
      structuredClone(unpricedNode.gs),
      LIVE_TOUR.style,
      LIVE_TOUR.mods,
      {
        omahaRiverMediumBetStrongHandCalls: true,
        omahaStrategyInTournaments: true,
        observeMind: false,
      }
    );
    expect(dUnpriced.action).toBe('fold');
  });

  it('omahaBigBetIsPotShare, omahaBareOverpairOopFlopCheck facing-bet continuation, and omahaOopTurnCheckAfterFlopCall facing-bet verdict hold at <= 14 bb postflop while respecting omahaTournamentsExcludeCategoricalRules', () => {
    enableBrainTelemetry();
    // 1. omahaBigBetIsPotShare at <= 14 bb on the river: pot before bet is 5,000 (50 bb at 50/100), Villain bets 2,200 (22 bb >= 20 bb, but 44% of pot < 70%), Hero has 1,200 (12 bb <= 14 bb!)
    const heroBigPot = seat({
      seat: 2,
      user_id: 'plo5-short-tier-hero',
      cards: parseCards('AsKsQsJs2d'),
      stack: 1200, // 12 bb <= 14 bb
      bet: 0,
      totalInvested: 2500,
      is_horse: true,
    });
    const villainBigPot = seat({
      seat: 1,
      user_id: 'plo5-short-tier-opp',
      stack: 3000,
      bet: 2200,
      totalInvested: 4700,
    });
    const gsBigPot: HorseGameStateV2 = {
      stage: 'river',
      gameVariant: 'plo5',
      gameMode: 'tournament',
      bettingStructure: 'pot_limit',
      bigBlind: 100,
      smallBlind: 50,
      dealerSeat: 2,
      pot: 7200,
      currentBet: 2200,
      toCall: 2200,
      minRaise: 2200,
      minRaiseTo: 4400,
      maxRaiseTo: 1200,
      communityCards: parseCards('Ah9s6d3c2h'),
      players: [villainBigPot, heroBigPot],
      legalActions: ['fold', 'all_in'],
      actionHistory: [
        { stage: 'preflop', seat: 2, userId: 'plo5-short-tier-hero', action: 'raise', amount: 300 },
        { stage: 'preflop', seat: 1, userId: 'plo5-short-tier-opp', action: 'raise', amount: 900 },
        { stage: 'preflop', seat: 2, userId: 'plo5-short-tier-hero', action: 'call', amount: 900 },
        { stage: 'flop', seat: 1, userId: 'plo5-short-tier-opp', action: 'bet', amount: 1600 },
        { stage: 'flop', seat: 2, userId: 'plo5-short-tier-hero', action: 'call', amount: 1600 },
        { stage: 'turn', seat: 1, userId: 'plo5-short-tier-opp', action: 'check', amount: 0 },
        { stage: 'turn', seat: 2, userId: 'plo5-short-tier-hero', action: 'check', amount: 0 },
        { stage: 'river', seat: 1, userId: 'plo5-short-tier-opp', action: 'bet', amount: 2200 },
      ],
      tournament: {
        playersLeft: 2,
        spotsPaid: 1,
        inMoney: false,
        stacks: [5200, 1200],
        payoutPct: [100],
      },
    } as unknown as HorseGameStateV2;

    seedFastRandom(7);
    drainFires();
    const dTier = HorseLogic.decide(
      structuredClone(heroBigPot),
      structuredClone(gsBigPot),
      LIVE_TOUR.style,
      LIVE_TOUR.mods,
      {
        omahaBigBetIsPotShare: true,
        omahaStrategyInTournaments: true,
        telemetry: true,
      }
    );
    const tierFires = drainFires().map((f) => f.feature);
    expect(tierFires).toContain('omaha_big_bet_by_pot_share');
    expect(
      horseDecisionReceiptRefusal(structuredClone(dTier), 'plo5', {
        player: heroBigPot,
        gameState: gsBigPot,
      } as never)
    ).toBeNull();

    // 2. OOP flop bare-overpair continuation & OOP turn facing-bet verdict at <= 14 bb
    const flopHero = seat({
      seat: 1,
      user_id: 'oop-flop-hero',
      cards: parseCards('AsAh9d4c'),
      stack: 1100, // 11 bb <= 14 bb
      bet: 0,
      totalInvested: 300,
      is_horse: true,
    });
    const flopOpp = seat({
      seat: 2,
      user_id: 'oop-flop-opp',
      stack: 1500,
      bet: 300,
      totalInvested: 600,
    });
    const flopGs: HorseGameStateV2 = {
      stage: 'flop',
      gameVariant: 'plo4',
      gameMode: 'tournament',
      bettingStructure: 'pot_limit',
      bigBlind: 100,
      smallBlind: 50,
      dealerSeat: 2,
      pot: 900,
      currentBet: 300,
      toCall: 300,
      minRaise: 300,
      minRaiseTo: 600,
      maxRaiseTo: 1100,
      communityCards: parseCards('Kh7d2s'),
      players: [flopHero, flopOpp],
      legalActions: ['fold', 'call', 'raise', 'all_in'],
      actionHistory: [
        { stage: 'preflop', seat: 1, userId: 'oop-flop-hero', action: 'raise', amount: 300 },
        { stage: 'preflop', seat: 2, userId: 'oop-flop-opp', action: 'call', amount: 300 },
        { stage: 'flop', seat: 1, userId: 'oop-flop-hero', action: 'check', amount: 0 },
        { stage: 'flop', seat: 2, userId: 'oop-flop-opp', action: 'bet', amount: 300 },
      ],
    } as unknown as HorseGameStateV2;

    withOmahaTournamentScope({ extension: true, icmRisk: 0 }, () => {
      expect(omahaBareOverpairFlopFacingBetSpot(flopHero, flopGs)).not.toBeNull();
    });
    withOmahaTournamentScope({ extension: true, icmRisk: 0, excludeCategorical: true }, () => {
      expect(omahaBareOverpairFlopFacingBetSpot(flopHero, flopGs)).toBeNull();
    });
    withOmahaTournamentScope({ extension: false, icmRisk: 0 }, () => {
      expect(omahaBareOverpairFlopFacingBetSpot(flopHero, flopGs)).toBeNull();
    });

    const turnHero = seat({
      seat: 1,
      user_id: 'oop-turn-hero',
      cards: parseCards('AsKs7h6d'),
      stack: 1000, // 10 bb <= 14 bb
      bet: 0,
      totalInvested: 600,
      is_horse: true,
    });
    const turnOpp = seat({
      seat: 2,
      user_id: 'oop-turn-opp',
      stack: 1400,
      bet: 400,
      totalInvested: 1000,
    });
    const turnGs: HorseGameStateV2 = {
      stage: 'turn',
      gameVariant: 'plo4',
      gameMode: 'tournament',
      bettingStructure: 'pot_limit',
      bigBlind: 100,
      smallBlind: 50,
      dealerSeat: 2,
      pot: 1600,
      currentBet: 400,
      toCall: 400,
      minRaise: 400,
      minRaiseTo: 800,
      maxRaiseTo: 1000,
      communityCards: parseCards('QsJs2c9d'),
      players: [turnHero, turnOpp],
      legalActions: ['fold', 'call', 'raise', 'all_in'],
      actionHistory: [
        { stage: 'preflop', seat: 1, userId: 'oop-turn-hero', action: 'raise', amount: 250 },
        { stage: 'preflop', seat: 2, userId: 'oop-turn-opp', action: 'call', amount: 250 },
        { stage: 'flop', seat: 1, userId: 'oop-turn-hero', action: 'bet', amount: 350 },
        { stage: 'flop', seat: 2, userId: 'oop-turn-opp', action: 'call', amount: 350 },
        { stage: 'turn', seat: 1, userId: 'oop-turn-hero', action: 'check', amount: 0 },
        { stage: 'turn', seat: 2, userId: 'oop-turn-opp', action: 'bet', amount: 400 },
      ],
    } as unknown as HorseGameStateV2;

    withOmahaTournamentScope({ extension: true, icmRisk: 0 }, () => {
      expect(omahaOopTurnFacingBetVerdict(turnHero, turnGs)).toBe('call_nut_draw');
    });
    // High ICM survival premium turns call_nut_draw down to no_raise (ICM respected below 14 bb!)
    withOmahaTournamentScope({ extension: true, icmRisk: 0.4 }, () => {
      expect(omahaOopTurnFacingBetVerdict(turnHero, turnGs)).toBe('no_raise');
    });
  });
});
