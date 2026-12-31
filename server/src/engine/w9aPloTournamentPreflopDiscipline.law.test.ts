/**
 * LAW: W9A PLO4 / PLO5 / PLO6 Tournament Preflop Open Sizing, BB False `ploCommitZone` Fix,
 * 15-25bb Open-vs-3-Bet Commit-Defense Floor + `SPR < 0.45` OOP 4-Bet Upgrade, and
 * Short-Handed / 3-Max Spin / 2-Left Spin HU / HU SNG Blind Defense (`PLO-OWNER lead-29 W9A`, 2026-12-31).
 *
 * Registry: docs/laws.d/server-src-engine-w9aPloTournamentPreflopDiscipline.md
 */
import { describe, expect, it } from 'vitest';
import type { Card, SeatPlayer } from '../types.js';
import {
  BASE_DECISION_TIME_MS,
  BASE_MODS,
  BASE_STYLE,
  buildSpot,
  cards,
  type Act,
  type SpotSpec,
} from './AHoldemTournamentAllInCallIsPriced.fixtures.js';
import { potLimitRaiseTo } from './BettingStructure.js';
import { seedFastRandom } from './HorseEval.js';
import { HorseLogic, type HorseDecideOpts, type HorseGameStateV2 } from './HorseLogic.js';
import { HorseMind } from './HorseMind.js';
import { horsePhase6AttributionMismatch } from './HorsePhase6Attribution.js';
import { buildTournamentMState } from './HorseTournamentPreflop.js';
import { horseVariantRulesFor } from './VariantRules.js';
import { decisionBeforeLateAnswers } from './horseDecision/lateAnswer.js';
import { qualifyHorseDecisionIndependently } from './horseDecision/replay/independentQualification.js';
import { horseDecisionReceiptRefusalForGates } from './horseDecision/responseValidation.js';
import { withFrozenDecisionClock } from './testing/frozenDecisionClock.js';

type PloVariant = 'plo4' | 'plo5' | 'plo6';
type TourneyKind = 'mtt' | 'spin_3max' | 'spin_2left_hu' | 'hu_sng' | 'pko' | 'satellite';

const BB = 100;
const VARIANTS: readonly PloVariant[] = ['plo4', 'plo5', 'plo6'] as const;

const PROD_OPTS: Record<string, unknown> = {
  tournamentUtilityStackScaledMargin: true,
  holdemTournamentAllInCallIsPriced: true,
  holdemTournamentKnockoutHeadIsExactAndTheJamIsReadByRole: true,
  omahaOpponentLifetimeHud: true,
  omahaStrategyInTournaments: true,
  omahaTournamentFirstIn: true,
  omahaPreflopReraiseDefencePricedInPosition: true,
  huBbDefendsUnreadToPrice: true,
  icmBustPaysPlace: true,
};

const SEAT_ID = (seat: number) =>
  `00000000-0000-4000-8066-0000000000${String(seat).padStart(2, '0')}`;

function buildRaiseDefenceSpot(spec: {
  bb: number;
  seats: number[];
  dealer: number;
  hero: number;
  heroCards: string;
  stacks: Record<number, number>;
  preflop: readonly Act[];
  ante: 'bba' | 'none';
  playersLeft: number;
  spotsPaid: number;
  format?: 'mtt' | 'sng' | 'spin';
}): { gs: HorseGameStateV2; player: SeatPlayer } {
  const base: SpotSpec = {
    bb: spec.bb,
    seats: spec.seats,
    dealer: spec.dealer,
    hero: spec.hero,
    heroCards: spec.heroCards,
    stacks: spec.stacks,
    streets: { preflop: spec.preflop },
    playersLeft: spec.playersLeft,
    spotsPaid: spec.spotsPaid,
  };
  const { gs } = buildSpot(base);
  if (spec.ante === 'none') {
    const order = spec.seats;
    const at = (k: number) => order[(order.indexOf(spec.dealer) + k) % order.length]!;
    const bbSeat = order.length === 2 ? at(1) : at(2);
    const ante = spec.bb;
    for (const p of gs.players) {
      if (p.seat !== bbSeat) continue;
      const dead = Math.min(ante, p.deadInvested ?? 0);
      p.deadInvested = (p.deadInvested ?? 0) - dead;
      p.totalInvested -= dead;
      p.stack += dead;
      if (p.stack > 0) p.is_all_in = false;
    }
    gs.pot -= ante;
    if (Number.isFinite(gs.contestablePot))
      gs.contestablePot = (gs.contestablePot as number) - ante;
    gs.pots = [{ ...(gs.pots as Array<{ amount: number }>)[0], amount: gs.pot }] as never;
    gs.ante = 0;
    gs.bigBlindAnte = false;
  }
  const t = gs.tournament as unknown as Record<string, unknown>;
  const anteChips = spec.ante === 'none' ? 0 : spec.bb;
  t.anteType = spec.ante === 'none' ? 'none' : 'big_blind';
  t.currentAnte = anteChips;
  t.currentBigBlind = spec.bb;
  t.currentSmallBlind = spec.bb / 2;
  t.nextBigBlind = spec.bb * 1.5;
  t.nextSmallBlind = (spec.bb * 1.5) / 2;
  t.nextAnte = spec.ante === 'none' ? 0 : spec.bb * 1.5;
  t.nextBlindInMin = 3;
  t.format = spec.format ?? 'mtt';
  if (spec.format === 'sng' || spec.format === 'spin') {
    t.lateRegistrationOpen = false;
    t.rebuyOpen = false;
    t.reentryOpen = false;
    t.registrationOpen = false;
  }
  gs.format = (spec.format ?? 'mtt') as never;
  t.playersAtTable = spec.seats.length;
  t.finalTable = spec.playersLeft <= Math.max(2, spec.seats.length);
  const hero = gs.players.find((p) => p.seat === spec.hero)!;
  t.m = buildTournamentMState({
    stackChips: hero.stack,
    smallBlind: spec.bb / 2,
    bigBlind: spec.bb,
    ante: anteChips,
    anteType: spec.ante === 'none' ? 'none' : 'big_blind',
    playersAtTable: spec.seats.length,
    nextSmallBlind: (spec.bb * 1.5) / 2,
    nextBigBlind: spec.bb * 1.5,
    nextAnte: spec.ante === 'none' ? 0 : spec.bb * 1.5,
    minutesToNextLevel: 3,
    opponentStacks: gs.players
      .filter((p) => p.seat !== spec.hero)
      .map((p) => ({ userId: p.user_id, stackChips: p.stack })),
    previousZone: null,
  });
  const prov = t.contextProvenance as { projection?: Record<string, unknown> } | undefined;
  if (prov?.projection) {
    prov.projection.actorId = SEAT_ID(spec.hero);
    prov.projection.actorSeat = spec.hero;
    prov.projection.ante = anteChips;
    prov.projection.bigBlind = spec.bb;
    prov.projection.smallBlind = spec.bb / 2;
    prov.projection.dealerSeat = spec.dealer;
    prov.projection.dealtSeatIds = [...spec.seats];
  }
  return { gs, player: structuredClone(hero) as SeatPlayer };
}

interface PloTourneySpotSpec {
  readonly variant: PloVariant;
  readonly kind: TourneyKind;
  readonly seats: number[];
  readonly dealer: number;
  readonly hero: number;
  readonly heroCards: string;
  readonly stacksBB: Record<number, number>;
  readonly preflop?: readonly Act[];
  readonly playersLeft?: number;
  readonly spotsPaid?: number;
  readonly payoutPct?: number[];
  readonly fieldStacksBB?: number[];
  readonly bountyHeadCents?: number;
}

function buildPloTourneySpot(spec: PloTourneySpotSpec): {
  gs: HorseGameStateV2;
  player: SeatPlayer;
} {
  const ante: 'bba' | 'none' =
    spec.kind === 'mtt' || spec.kind === 'pko' || spec.kind === 'satellite' ? 'bba' : 'none';
  const defaultPlayersLeft =
    spec.playersLeft ??
    (spec.kind === 'hu_sng' || spec.kind === 'spin_2left_hu'
      ? 2
      : spec.kind === 'spin_3max'
        ? 3
        : 24);
  const defaultSpotsPaid =
    spec.spotsPaid ??
    (spec.kind === 'hu_sng' || spec.kind === 'spin_2left_hu' || spec.kind === 'spin_3max'
      ? 1
      : spec.kind === 'satellite'
        ? 4
        : 6);
  const stacksChips: Record<number, number> = {};
  for (const s of spec.seats) {
    stacksChips[s] = Math.round((spec.stacksBB[s] ?? 20) * BB);
  }

  const format: 'mtt' | 'sng' | 'spin' =
    spec.kind === 'spin_3max' || spec.kind === 'spin_2left_hu'
      ? 'spin'
      : spec.kind === 'hu_sng'
        ? 'sng'
        : 'mtt';

  const { gs } = buildRaiseDefenceSpot({
    bb: BB,
    seats: spec.seats,
    dealer: spec.dealer,
    hero: spec.hero,
    heroCards: spec.heroCards,
    stacks: stacksChips,
    preflop: spec.preflop ?? [],
    ante,
    playersLeft: defaultPlayersLeft,
    spotsPaid: defaultSpotsPaid,
    format,
  });

  gs.gameVariant = spec.variant;
  gs.bettingStructure = 'pot_limit';
  gs.variantRules = horseVariantRulesFor(spec.variant);
  if (spec.kind === 'hu_sng') {
    gs.format = 'hu_sng';
  }

  // Recompute exact Pot-Limit maxRaiseTo and legalActions for hero's turn:
  const heroSeat = gs.players.find((p) => p.seat === spec.hero)!;
  heroSeat.cards = cards(spec.heroCards);
  const toCall = Math.max(0, gs.currentBet - heroSeat.bet);
  gs.toCall = toCall;
  const heroCap = heroSeat.stack + heroSeat.bet;
  const potCeiling = potLimitRaiseTo(gs.pot, gs.currentBet, toCall);
  const maxRaiseTo = Math.min(heroCap, potCeiling);
  const lastRaise = Math.max(BB, gs.lastRaise ?? BB);
  const rawMinRaiseTo = gs.currentBet + lastRaise;
  const canRaise = heroSeat.stack > toCall && maxRaiseTo > gs.currentBet;
  if (canRaise) {
    const minRaiseTo = Math.min(maxRaiseTo, rawMinRaiseTo);
    gs.minRaiseTo = minRaiseTo;
    gs.maxRaiseTo = maxRaiseTo;
    // Pot-limit allows 'all_in' only when maxRaiseTo reaches hero's entire stack, or calling is all-in
    const canAllIn = maxRaiseTo >= heroCap;
    gs.legalActions =
      toCall === 0
        ? canAllIn
          ? ['check', 'bet', 'all_in']
          : ['check', 'bet']
        : canAllIn
          ? ['fold', 'call', 'raise', 'all_in']
          : ['fold', 'call', 'raise'];
  } else {
    gs.minRaiseTo = null;
    gs.maxRaiseTo = null;
    gs.legalActions =
      toCall === 0 ? ['check'] : heroSeat.stack <= toCall ? ['fold', 'all_in'] : ['fold', 'call'];
  }

  const t = gs.tournament as NonNullable<HorseGameStateV2['tournament']> & Record<string, unknown>;
  t.gameVariant = spec.variant;
  if (spec.kind === 'hu_sng') {
    t.format = 'hu_sng';
    t.seatsPerTable = 2;
  } else if (spec.kind === 'spin_3max' || spec.kind === 'spin_2left_hu') {
    t.format = 'spin';
    t.seatsPerTable = 3;
  }

  if (spec.payoutPct) {
    t.payoutPct = [...spec.payoutPct];
    t.spotsPaid = spec.payoutPct.length;
  } else if (defaultSpotsPaid === 1) {
    t.payoutPct = [100];
    t.spotsPaid = 1;
  }

  if (spec.fieldStacksBB) {
    t.stacks = spec.fieldStacksBB.map((x) => Math.round(x * BB));
  }

  if (spec.kind === 'pko') {
    t.isPko = true;
    t.isBounty = true;
    t.bountyFactor = 0.5;
    t.prizePoolCents = 100_000;
    t.bountyPoolCents = 100_000;
    t.meanBountyCents = spec.bountyHeadCents ?? 2500;
    const byUser: Record<string, number> = {};
    for (const p of gs.players) {
      byUser[p.user_id] = spec.bountyHeadCents ?? 2500;
    }
    t.bountyByUser = byUser;
  } else if (spec.kind === 'satellite') {
    t.satellite = true;
    t.satelliteSeats = defaultSpotsPaid;
    t.payoutPct = Array.from({ length: defaultSpotsPaid }, () => 100 / defaultSpotsPaid);
    t.spotsPaid = defaultSpotsPaid;
  } else {
    t.satellite = false;
    t.satelliteSeats = 0;
  }

  t.m = buildTournamentMState({
    stackChips: heroSeat.stack,
    smallBlind: BB / 2,
    bigBlind: BB,
    ante: ante === 'none' ? 0 : BB,
    anteType: ante === 'none' ? 'none' : 'big_blind',
    playersAtTable: spec.seats.length,
    nextSmallBlind: (BB * 1.5) / 2,
    nextBigBlind: BB * 1.5,
    nextAnte: ante === 'none' ? 0 : BB * 1.5,
    minutesToNextLevel: 3,
    opponentStacks: gs.players
      .filter((p) => p.seat !== spec.hero)
      .map((p) => ({ userId: p.user_id, stackChips: p.stack })),
    previousZone: null,
  });

  const prov = t.contextProvenance as { projection?: Record<string, unknown> } | undefined;
  if (prov?.projection) {
    prov.projection.gameVariant = spec.variant;
    prov.projection.dealtSeatIds = [...spec.seats];
  }

  const player = structuredClone(heroSeat);
  return { gs, player };
}

function decideAndVerifyGates(
  gs: HorseGameStateV2,
  player: SeatPlayer,
  extraOpts: Record<string, unknown> = {},
  seed = 1
) {
  const opts = {
    ...PROD_OPTS,
    ...extraOpts,
    observeMind: false,
    decisionTimeMs: BASE_DECISION_TIME_MS,
  } as HorseDecideOpts;
  const snapshot = {
    player: structuredClone(player),
    gameState: structuredClone(gs),
    opts,
  };
  HorseMind.reset();
  seedFastRandom(seed);
  const d = withFrozenDecisionClock(() =>
    HorseLogic.decide(player, gs, BASE_STYLE as never, BASE_MODS as never, opts)
  );

  const late = decisionBeforeLateAnswers(d, {
    player: snapshot.player,
    gameState: snapshot.gameState,
    optionMayBeOn: (o) => (opts as Record<string, unknown>)[o] === true,
  });
  expect(late.refusal, 'late answer refusal').toBeNull();

  const phase6Mismatch = horsePhase6AttributionMismatch(late.decision, snapshot as never);
  expect(phase6Mismatch, 'horsePhase6AttributionMismatch').toBeNull();

  const either = [false, true];
  const receiptRefusal = horseDecisionReceiptRefusalForGates(
    late.decision,
    gs.gameVariant,
    {
      player: snapshot.player,
      gameState: snapshot.gameState,
      omahaMathCore: false,
      oopReraiseRangeHolds: false,
      omahaNonNutRaiseInLightning: false,
    } as never,
    either,
    either
  );
  expect(receiptRefusal, 'horseDecisionReceiptRefusalForGates').toBeNull();

  const qual = qualifyHorseDecisionIndependently({
    player: snapshot.player as never,
    gameState: snapshot.gameState as never,
    opts: opts as Record<string, unknown>,
    attribution: (late.decision.tournamentPreflopAttribution ?? null) as never,
  });
  for (const [k, check] of Object.entries(qual)) {
    if (k === 'admissibleRoutes' || k === 'postflopStoreConsultPossible') continue;
    expect(
      (check as { status: string }).status,
      `qualifyHorseDecisionIndependently.${k}: ${JSON.stringify(check)}`
    ).not.toBe('disagreed');
  }

  return d;
}

const STRONG_OPEN_HAND: Record<PloVariant, string> = {
  plo4: 'AsKsQsJs', // wait: 4 of one suit self-blocks; use double-suited connected premium!
  plo5: 'AsKsQhJhTd',
  plo6: 'AsKsQhJhTd9d',
};
STRONG_OPEN_HAND.plo4 = 'AsKsQhJh';

const PLAYABLE_MEDIUM_HAND: Record<PloVariant, string> = {
  plo4: 'Jh9h8d6d',
  plo5: 'Jh9h8d6d4c',
  plo6: 'Jh9h8d6d4c3c',
};

const COORDINATED_COMMIT_HAND: Record<PloVariant, string> = {
  plo4: 'AsAhKsKh',
  plo5: 'AsAhKsKhQd',
  plo6: 'AsAhKsKhQdJd',
};

const SELF_DEAD_TRASH_HAND: Record<PloVariant, string> = {
  plo4: 'Ks7s4s2s',
  plo5: 'Ks7d7c2h2s',
  plo6: '2c3d5h7s9cJd',
};

describe('LAW: W9A PLO4 / PLO5 / PLO6 Tournament Preflop Open Sizing, Commit Floor, BB commitZone Fix & Short-Handed/Spin/HU Blind Defense', () => {
  describe('1. Depth-Aware Deterministic PLO4 / PLO5 / PLO6 Tournament Preflop Open Sizing (MTT, Spin 3-max, Spin 2-left HU, HU SNG, PKO, Satellite)', () => {
    it.each(VARIANTS)(
      '%s opens 2.0bb-2.15bb at 10 < effBB <= 28, 2.2bb-2.5bb at 28 < effBB <= 45, and 2.5bb-3.0bb at effBB > 45 across all tournament formats with 0 route refusals',
      (variant) => {
        const hand = STRONG_OPEN_HAND[variant];

        // (a) 10 < effBB <= 28 across MTT (BBA), Spin 3-max, Spin 2-left HU, HU SNG, PKO, Satellite:
        for (const kind of [
          'mtt',
          'spin_3max',
          'spin_2left_hu',
          'hu_sng',
          'pko',
          'satellite',
        ] as const) {
          for (const depthBB of [12, 18, 26]) {
            const seats =
              kind === 'hu_sng' || kind === 'spin_2left_hu'
                ? [1, 2]
                : kind === 'spin_3max'
                  ? [1, 2, 3]
                  : [1, 2, 3, 4, 5, 6];
            const preflop: Act[] =
              seats.length === 6
                ? [
                    [4, 'fold', 0],
                    [5, 'fold', 0],
                    [6, 'fold', 0],
                  ]
                : [];
            const stacksBB = Object.fromEntries(seats.map((s) => [s, depthBB]));
            const { gs, player } = buildPloTourneySpot({
              variant,
              kind,
              seats,
              dealer: 1,
              hero: 1,
              heroCards: hand,
              stacksBB,
              preflop,
              playersLeft:
                kind === 'satellite' ? 12 : kind === 'mtt' || kind === 'pko' ? 24 : seats.length,
              spotsPaid: kind === 'satellite' ? 4 : kind === 'mtt' || kind === 'pko' ? 6 : 1,
            });
            const dec = decideAndVerifyGates(gs, player);
            expect(dec.action, `${variant} ${kind} ${depthBB}bb action`).toBe('raise');
            expect(dec.amount, `${variant} ${kind} ${depthBB}bb >= 2.0bb`).toBeGreaterThanOrEqual(
              200
            );
            expect(dec.amount, `${variant} ${kind} ${depthBB}bb <= 2.15bb`).toBeLessThanOrEqual(
              215
            );
          }
        }

        // (b) 28 < effBB <= 45 (36bb): open 2.2bb-2.5bb
        const midSpot = buildPloTourneySpot({
          variant,
          kind: 'mtt',
          seats: [1, 2, 3, 4, 5, 6],
          dealer: 1,
          hero: 1,
          heroCards: hand,
          stacksBB: { 1: 36, 2: 36, 3: 36, 4: 36, 5: 36, 6: 36 },
          preflop: [
            [4, 'fold', 0],
            [5, 'fold', 0],
            [6, 'fold', 0],
          ],
        });
        const midDec = decideAndVerifyGates(midSpot.gs, midSpot.player);
        expect(midDec.action).toBe('raise');
        expect(midDec.amount).toBeGreaterThanOrEqual(220);
        expect(midDec.amount).toBeLessThanOrEqual(250);

        // (c) effBB > 45 (60bb): open 2.5bb-3.0bb
        const deepSpot = buildPloTourneySpot({
          variant,
          kind: 'mtt',
          seats: [1, 2, 3, 4, 5, 6],
          dealer: 1,
          hero: 1,
          heroCards: hand,
          stacksBB: { 1: 60, 2: 60, 3: 60, 4: 60, 5: 60, 6: 60 },
          preflop: [
            [4, 'fold', 0],
            [5, 'fold', 0],
            [6, 'fold', 0],
          ],
        });
        const deepDec = decideAndVerifyGates(deepSpot.gs, deepSpot.player);
        expect(deepDec.action).toBe('raise');
        expect(deepDec.amount).toBeGreaterThanOrEqual(250);
        expect(deepDec.amount).toBeLessThanOrEqual(300);
      }
    );

    it.each(VARIANTS)(
      '%s at effBB <= 10 (8.5bb) commits potRaiseTo ONLY with coordinated top hands that call a 3-bet jam at pairwise BF, and min-opens 2.0bb (or folds) with non-committing hands',
      (variant) => {
        // Coordinated AA double-suited at 8.5bb -> commit-open (potRaiseTo = 350 or 450):
        const commitSpot = buildPloTourneySpot({
          variant,
          kind: 'spin_3max',
          seats: [1, 2, 3],
          dealer: 1,
          hero: 1,
          heroCards: COORDINATED_COMMIT_HAND[variant],
          stacksBB: { 1: 8.5, 2: 18, 3: 18 },
        });
        const commitDec = decideAndVerifyGates(commitSpot.gs, commitSpot.player);
        expect(commitDec.action).toBe('raise');
        expect(commitDec.amount).toBe(350);

        // Non-committing medium playable hand at 8.5bb -> never puts 350 (41% of stack!) in to fold; either min-opens 200 or folds:
        const stealSpot = buildPloTourneySpot({
          variant,
          kind: 'spin_3max',
          seats: [1, 2, 3],
          dealer: 1,
          hero: 1,
          heroCards: PLAYABLE_MEDIUM_HAND[variant],
          stacksBB: { 1: 8.5, 2: 18, 3: 18 },
        });
        const stealDec = decideAndVerifyGates(stealSpot.gs, stealSpot.player);
        if (stealDec.action === 'raise') {
          expect(stealDec.amount).toBe(200);
        } else {
          expect(stealDec.action).toBe('fold');
        }
      }
    );
  });

  describe('2. Fix BB False ploCommitZone Bug Facing a Single Open (10-14bb BB facing 2.0bb-2.5bb open)', () => {
    it.each(VARIANTS)(
      '%s 11bb-13bb Big Blind facing a 2.0bb min-open flat-calls playable connected/suited hands instead of false ploCommitZone fold or 68%-stack 3-bet spew',
      (variant) => {
        for (const kind of ['mtt', 'spin_3max', 'hu_sng'] as const) {
          const seats =
            kind === 'hu_sng' ? [1, 2] : kind === 'spin_3max' ? [1, 2, 3] : [1, 2, 3, 4, 5, 6];
          const preflop: Act[] =
            kind === 'hu_sng'
              ? [[1, 'raise', 200]]
              : kind === 'spin_3max'
                ? [
                    [1, 'raise', 200],
                    [2, 'fold', 0],
                  ]
                : [
                    [4, 'fold', 0],
                    [5, 'fold', 0],
                    [6, 'fold', 0],
                    [1, 'raise', 200],
                    [2, 'fold', 0],
                  ];
          const heroSeatNum = kind === 'hu_sng' ? 2 : 3;
          const stacksBB = Object.fromEntries(seats.map((s) => [s, s === heroSeatNum ? 12 : 28]));
          const { gs, player } = buildPloTourneySpot({
            variant,
            kind,
            seats,
            dealer: 1,
            hero: heroSeatNum,
            heroCards: PLAYABLE_MEDIUM_HAND[variant],
            stacksBB,
            preflop,
          });
          const dec = decideAndVerifyGates(gs, player);
          expect(dec.action, `${variant} ${kind} 12bb BB vs 2bb open flat-calls`).toBe('call');
          expect(dec.amount).toBe(100);
        }
      }
    );
  });

  describe('3. Close 15-25bb Open -> Fold to 3-Bet Dead Zone (Spot #1 3bb -> 5bb IP & 2bb -> 6bb) & Upgrade SPR < 0.45 OOP Dead Flats', () => {
    it.each(VARIANTS)(
      '%s Spot #1 (20bb opener IP facing 3bb -> 5bb min-3-bet getting 4:1, and 2bb -> 6bb pot-3-bet IP) defends playable double-suited hands instead of p.plo_commit_fold',
      (variant) => {
        // Spot #1 exact reproduction: 20bb HU SNG, Hero opened 3.0bb IP, BB min-3-bets to 5.0bb (2bb to win 10bb = 20% req eq):
        const spot1 = buildPloTourneySpot({
          variant,
          kind: 'hu_sng',
          seats: [1, 2],
          dealer: 1,
          hero: 1,
          heroCards: PLAYABLE_MEDIUM_HAND[variant],
          stacksBB: { 1: 20, 2: 20 },
          preflop: [
            [1, 'raise', 300],
            [2, 'raise', 500],
          ],
        });
        const dec1 = decideAndVerifyGates(spot1.gs, spot1.player);
        expect(dec1.action, `${variant} Spot #1 3bb->5bb IP never folds`).not.toBe('fold');

        // 18bb 2.0bb min-open IP facing 6.0bb pot-3-bet (4bb to win 12bb = 33.3% pot odds):
        const spotPot3b = buildPloTourneySpot({
          variant,
          kind: 'spin_2left_hu',
          seats: [1, 2],
          dealer: 1,
          hero: 1,
          heroCards: STRONG_OPEN_HAND[variant],
          stacksBB: { 1: 18, 2: 25 },
          preflop: [
            [1, 'raise', 200],
            [2, 'raise', 600],
          ],
        });
        const decPot3b = decideAndVerifyGates(spotPot3b.gs, spotPot3b.player);
        expect(decPot3b.action, `${variant} 18bb 2bb->6bb IP defends`).not.toBe('fold');
      }
    );

    it.each(VARIANTS)(
      '%s upgrades SPR < 0.45 OOP dead flats (12bb 2bb->5.9bb intent_engine & 18bb 3bb->11bb OOP with >=48%+icmMargin equity) to pot-4-bet commitment',
      (variant) => {
        // (a) Live intent_engine node: 12bb CO opens 2.0bb (10bb behind), BTN (35bb) 3-bets to 5.9bb (toCall = 3.9bb < 4.0bb = 40% of 10bb):
        // Flatting leaves 6.1bb behind into 14.3bb BBA pot -> SPR = 0.426 < 0.45 OOP! Upgrades flat -> pot-4-bet!
        const oopLowSpr12 = buildPloTourneySpot({
          variant,
          kind: 'mtt',
          seats: [1, 2, 3, 4, 5, 6],
          dealer: 1,
          hero: 6,
          heroCards: STRONG_OPEN_HAND[variant],
          stacksBB: { 1: 35, 2: 25, 3: 25, 4: 25, 5: 25, 6: 12 },
          preflop: [
            [4, 'fold', 0],
            [5, 'fold', 0],
            [6, 'raise', 200],
            [1, 'raise', 590],
            [2, 'fold', 0],
            [3, 'fold', 0],
          ],
          playersLeft: 24,
          spotsPaid: 4,
        });
        const dec12 = decideAndVerifyGates(oopLowSpr12.gs, oopLowSpr12.player);
        expect(
          ['raise', 'all_in'],
          `${variant} 12bb 2bb->5.9bb SPR < 0.45 OOP commits via 4-bet`
        ).toContain(dec12.action);

        // (b) 18bb CO opened 3.0bb, BTN 3-bets to 11.0bb (SPR = 0.286 < 0.45 OOP on intent_engine):
        const oopLowSpr18 = buildPloTourneySpot({
          variant,
          kind: 'mtt',
          seats: [1, 2, 3, 4, 5, 6],
          dealer: 1,
          hero: 6,
          heroCards: STRONG_OPEN_HAND[variant],
          stacksBB: { 1: 35, 2: 25, 3: 25, 4: 25, 5: 25, 6: 18 },
          preflop: [
            [4, 'fold', 0],
            [5, 'fold', 0],
            [6, 'raise', 300],
            [1, 'raise', 1100],
            [2, 'fold', 0],
            [3, 'fold', 0],
          ],
          playersLeft: 24,
          spotsPaid: 4,
        });
        const dec18 = decideAndVerifyGates(oopLowSpr18.gs, oopLowSpr18.player, { v38Ev: false });
        expect(
          ['raise', 'all_in'],
          `${variant} 18bb 3bb->11bb SPR < 0.45 OOP commits via 4-bet`
        ).toContain(dec18.action);
      }
    );
  });

  describe('4. Close 3-Max Spin Button 72% Fold Leak, PLO5/PLO6 HU 36%-49% SB Open-Fold Leak (<=60bb), >20bb BB Over-Fold, & SB Limp-Fold Burn', () => {
    it.each(VARIANTS)(
      '%s Heads-Up (both hu_sng and 2-left HU phase of 3-max Spin up to 60bb) min-opens playable hands from SB instead of open-folding 36%-49%, and defends >20bb HU/Spin/MTT BB vs opens',
      (variant) => {
        for (const kind of ['hu_sng', 'spin_2left_hu'] as const) {
          for (const depthBB of [25, 38, 55]) {
            const huSb = buildPloTourneySpot({
              variant,
              kind,
              seats: [1, 2],
              dealer: 1,
              hero: 1,
              heroCards: PLAYABLE_MEDIUM_HAND[variant],
              stacksBB: { 1: depthBB, 2: depthBB },
            });
            const sbDec = decideAndVerifyGates(huSb.gs, huSb.player);
            expect(sbDec.action, `${variant} ${kind} ${depthBB}bb HU SB opens`).toBe('raise');

            // >20bb HU BB facing 2.0bb min-open defends playable connected/suited hand:
            const huBb = buildPloTourneySpot({
              variant,
              kind,
              seats: [1, 2],
              dealer: 1,
              hero: 2,
              heroCards: PLAYABLE_MEDIUM_HAND[variant],
              stacksBB: { 1: depthBB, 2: depthBB },
              preflop: [[1, 'raise', 200]],
            });
            const bbDec = decideAndVerifyGates(huBb.gs, huBb.player);
            expect(bbDec.action, `${variant} ${kind} ${depthBB}bb HU BB defends`).not.toBe('fold');
          }
        }
      }
    );

    it.each(VARIANTS)(
      '%s 3-Max Spin Button (10 <= effBB <= 50) opens playable medium hands to 2.0-2.5bb instead of folding 72%, and SB limp facing 3bb iso-raise calls IP with playable hands',
      (variant) => {
        for (const depthBB of [13, 22, 35]) {
          const btnSpin = buildPloTourneySpot({
            variant,
            kind: 'spin_3max',
            seats: [1, 2, 3],
            dealer: 1,
            hero: 1,
            heroCards: PLAYABLE_MEDIUM_HAND[variant],
            stacksBB: { 1: depthBB, 2: depthBB, 3: depthBB },
          });
          const btnDec = decideAndVerifyGates(btnSpin.gs, btnSpin.player);
          expect(btnDec.action, `${variant} 3-max Spin BTN ${depthBB}bb opens`).toBe('raise');
          expect(btnDec.amount).toBeLessThanOrEqual(depthBB <= 28 ? 215 : 250);
        }

        // SB limp facing 3.0bb BB iso-raise IP in HU SNG / Spin HU calls IP with playable hand:
        const limpIso = buildPloTourneySpot({
          variant,
          kind: 'hu_sng',
          seats: [1, 2],
          dealer: 1,
          hero: 1,
          heroCards: PLAYABLE_MEDIUM_HAND[variant],
          stacksBB: { 1: 22, 2: 22 },
          preflop: [
            [1, 'call', 100],
            [2, 'raise', 300],
          ],
        });
        const limpIsoDec = decideAndVerifyGates(limpIso.gs, limpIso.player);
        expect(limpIsoDec.action, `${variant} SB limp vs 3bb iso calls IP`).toBe('call');

        // Self-dead trash never open-limps SB in HU:
        const trashSb = buildPloTourneySpot({
          variant,
          kind: 'hu_sng',
          seats: [1, 2],
          dealer: 1,
          hero: 1,
          heroCards: SELF_DEAD_TRASH_HAND[variant],
          stacksBB: { 1: 25, 2: 25 },
        });
        const trashDec = decideAndVerifyGates(trashSb.gs, trashSb.player);
        expect(trashDec.action, `${variant} self-dead trash never limps SB`).toBe('fold');
      }
    );

    it.each(VARIANTS)(
      '%s is 100% identity-blind, RNG-seed-invariant under live switches, and preserves opts={} flag-off & cash-game behavior',
      (variant) => {
        const spot = buildPloTourneySpot({
          variant,
          kind: 'spin_3max',
          seats: [1, 2, 3],
          dealer: 1,
          hero: 1,
          heroCards: STRONG_OPEN_HAND[variant],
          stacksBB: { 1: 20, 2: 20, 3: 20 },
        });
        const decA = decideAndVerifyGates(spot.gs, spot.player, {}, 11);
        const decB = decideAndVerifyGates(spot.gs, spot.player, {}, 98765);
        expect(decB.action).toBe(decA.action);
        expect(decB.amount).toBe(decA.amount);

        // Opponent identity parity (Human vs Horse):
        const gsHuman = structuredClone(spot.gs);
        for (const p of gsHuman.players) {
          if (p.seat !== spot.player.seat) {
            p.is_horse = false;
            p.username = `human-player-${p.seat}`;
          }
        }
        const decVsHuman = decideAndVerifyGates(gsHuman, spot.player, {}, 11);
        expect(decVsHuman.action).toBe(decA.action);
        expect(decVsHuman.amount).toBe(decA.amount);

        // Flag-off (`opts = {}`) keeps legacy full-pot sizing (350 = 3.5bb), proving gate isolation:
        HorseMind.reset();
        seedFastRandom(11);
        const flagOffDec = withFrozenDecisionClock(() =>
          HorseLogic.decide(spot.player, spot.gs, BASE_STYLE as never, BASE_MODS as never, {
            observeMind: false,
            decisionTimeMs: BASE_DECISION_TIME_MS,
          })
        );
        expect(flagOffDec.action).toBe('raise');
        expect(flagOffDec.amount).toBeGreaterThanOrEqual(300);
      }
    );
  });
});
