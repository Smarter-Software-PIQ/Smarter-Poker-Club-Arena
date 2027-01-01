/**
 * LAW: Wave-9 W9B — PLO4 / PLO5 / PLO6 Tournament Pairwise ICM Bubble, Exact PKO/KO/Mystery
 * Bounty Pot-Odds, 3-Max Spin WTA Multiway Discipline (`Spot #10`), All-Stage V38 Pricing,
 * and Equal-Seat Satellite Postflop `effBF` Survival.
 *
 * Registry: docs/laws.d/server-src-engine-w9bPloTournamentIcmBountySatellite.md
 * Root cause: docs/horse-root-causes.d/w9b-plo456-tournament-pairwise-icm-bounty-and-satellite.md
 */
import { afterEach, describe, expect, it } from 'vitest';
import type {
  ActionRecord,
  Card,
  CardRank,
  CardSuit,
  HandStage,
  Pot,
  SeatPlayer,
} from '../types.js';
import { restoreFastRandom, saveFastRandom, seedFastRandom } from './HorseEval.js';
import { HorseLogic, type HorseDecideOpts, type HorseGameStateV2 } from './HorseLogic.js';
import { HorseMind } from './HorseMind.js';
import { horsePhase6AttributionMismatch } from './HorsePhase6Attribution.js';
import { decisionBeforeLateAnswers } from './horseDecision/lateAnswer.js';
import { horseDecisionReceiptRefusalForGates } from './horseDecision/responseValidation.js';
import { computeTournamentPostflopEffectiveBubbleFactor } from './HorseTournamentPostflopDiscipline.js';
import * as StackPreservation from './HorseTournamentStackPreservation.js';
import {
  evaluateOmahaTournamentBubblePreservation,
  icmRequiredEquityFromPotOdds,
  isTournamentStackPreservationActive,
} from './HorseTournamentStackPreservation.js';

type PloVariant = 'plo4' | 'plo5' | 'plo6';
const PLO_VARIANTS: readonly PloVariant[] = ['plo4', 'plo5', 'plo6'] as const;

const SUITS: Record<string, CardSuit> = {
  c: 'clubs',
  d: 'diamonds',
  h: 'hearts',
  s: 'spades',
};

const DECISION_TS = 1_798_500_000_000;

const PROD_OPTS: HorseDecideOpts = {
  tournamentUtilityStackScaledMargin: true,
  holdemTournamentAllInCallIsPriced: true,
  holdemTournamentKnockoutHeadIsExactAndTheJamIsReadByRole: true,
  omahaOpponentLifetimeHud: true,
  omahaStrategyInTournaments: true,
  icmBustPaysPlace: true,
};

function parseCards(spec: string): Card[] {
  return (spec.match(/../g) ?? []).map((tok) => ({
    rank: tok[0] as CardRank,
    suit: SUITS[tok[1]!]!,
  }));
}

function makeSeat(overrides: Partial<SeatPlayer> & { seat: number; user_id: string }): SeatPlayer {
  const bet = overrides.bet ?? 0;
  return {
    seat: overrides.seat,
    user_id: overrides.user_id,
    username: overrides.username ?? `seat-${overrides.seat}`,
    stack: overrides.stack ?? 20_000,
    bet,
    totalInvested: overrides.totalInvested ?? bet,
    cards: overrides.cards ?? [],
    is_folded: overrides.is_folded ?? false,
    is_all_in: overrides.is_all_in ?? false,
    is_sitting_out: overrides.is_sitting_out ?? false,
    is_horse: overrides.is_horse ?? true,
  };
}

function act(
  seat: number,
  userId: string,
  action: ActionRecord['action'],
  amount: number,
  stage: HandStage = 'preflop',
  extra: Partial<ActionRecord> = {}
): ActionRecord {
  return {
    seat,
    userId,
    action,
    amount,
    stage,
    timestamp: DECISION_TS - 500 + seat,
    ...extra,
  };
}

function makeBaseTournament(
  variant: PloVariant | 'nlh',
  overrides: Partial<NonNullable<HorseGameStateV2['tournament']>> & Record<string, unknown> = {}
): NonNullable<HorseGameStateV2['tournament']> {
  return {
    schemaVersion: 1,
    contextStatus: 'complete',
    contextIssues: [],
    tournamentId: `w9b-${variant}-tourney`,
    format: 'mtt',
    tournamentType: 'mtt',
    tournamentStatus: 'running',
    gameVariant: variant,
    entrants: 120,
    playersLeft: 10,
    spotsPaid: 9,
    inMoney: false,
    nearBubble: true,
    finalTable: false,
    handForHand: true,
    handForHandExpected: true,
    onBreak: false,
    satellite: false,
    satelliteSeats: 0,
    payoutPct: [28, 18, 13, 9.5, 7.5, 6.2, 6.0, 5.9, 5.9],
    stacks: [55_000, 42_000, 34_000, 30_000, 26_000, 22_000, 18_000, 16_000, 3_500, 2_500],
    avgStackChips: 24_900,
    medianStackChips: 24_000,
    seatsPerTable: 6,
    playersAtTable: 6,
    currentLevel: 10,
    currentSmallBlind: 500,
    currentBigBlind: 1000,
    currentAnte: 0,
    anteType: 'none',
    isPko: false,
    isBounty: false,
    isMysteryBounty: false,
    mysteryBountyStage: 'none',
    mysteryChestsLeft: 0,
    bountyFactor: 0,
    bountyByUser: {},
    mysteryMeanCents: 0,
    meanBountyCents: 0,
    prizePoolCents: 600_000,
    bountyPoolCents: 0,
    rebuyAllowed: false,
    rebuyOpen: false,
    reentryAllowed: false,
    reentryOpen: false,
    lateRegistrationOpen: false,
    registrationOpen: false,
    addOnAvailable: false,
    addOnPeriodOpen: false,
    buyInCents: 5000,
    startingStackChips: 10_000,
    ...overrides,
  } as unknown as NonNullable<HorseGameStateV2['tournament']>;
}

/**
 * Runs `HorseLogic.decide` AND enforces `0` Phase-6 attribution mismatches and `0` decision
 * receipt gate refusals on every evaluated preflop/postflop tournament node!
 */
function decideAndVerifyGates(
  hero: SeatPlayer,
  gs: HorseGameStateV2,
  opts: HorseDecideOpts = PROD_OPTS,
  seed = 7
) {
  const fullOpts: HorseDecideOpts = {
    ...opts,
    observeMind: false,
    decisionTimeMs: DECISION_TS,
  };
  const snapshot = {
    player: structuredClone(hero),
    gameState: structuredClone(gs),
    opts: fullOpts,
  };
  HorseMind.reset();
  seedFastRandom(seed);
  const decision = HorseLogic.decide(
    structuredClone(hero),
    structuredClone(gs),
    'balanced',
    { referenceNlhOpenings: true },
    fullOpts
  );

  const either = [false, true];
  const late = decisionBeforeLateAnswers(decision, {
    player: snapshot.player,
    gameState: snapshot.gameState,
    optionMayBeOn: (o) => (fullOpts as Record<string, unknown>)[o] === true,
  });
  expect(late.refusal, `lateAnswer refusal on ${gs.gameVariant} ${gs.stage}`).toBeNull();

  if (gs.stage === 'preflop') {
    const phase6Mismatch = horsePhase6AttributionMismatch(decision, snapshot as never);
    expect(phase6Mismatch, `Phase6 attribution mismatch on ${gs.gameVariant}`).toBeNull();
  }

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
  expect(receiptRefusal, `receipt gate refusal on ${gs.gameVariant} ${gs.stage}`).toBeNull();

  return decision;
}

afterEach(() => {
  HorseMind.reset();
});

describe('LAW: Wave-9 W9B — PLO4 / PLO5 / PLO6 Tournament Pairwise ICM, Exact Bounty Pot-Odds, 3-Max Spin & Satellite effBF', () => {
  describe('1. Equal-Seat Satellite Postflop effBF Survival across NLH, PLO4, PLO5, and PLO6 (closing W8C effBF = 1 bug)', () => {
    it.each(['nlh', ...PLO_VARIANTS] as const)(
      'computes true equal-seat pairwise effBF in [2.0, 8.0] on a 4-left / 3-seats %s satellite bubble (explicit & provisional K) while keeping 1-seat WTA at effBF = 1',
      (variant) => {
        const bb = 1000;
        const heroHoleByVariant: Record<typeof variant, Card[]> = {
          nlh: parseCards('AhAd'),
          plo4: parseCards('AhAdKs7c'),
          plo5: parseCards('AhAdKs7c3d'),
          plo6: parseCards('AhAdKs7c4h2s'),
        };
        const hero = makeSeat({
          seat: 1,
          user_id: 'sat-hero',
          stack: 24_000,
          bet: 0,
          totalInvested: 4000,
          cards: heroHoleByVariant[variant],
        });
        const leader = makeSeat({
          seat: 2,
          user_id: 'sat-leader',
          stack: 31_000,
          bet: 10_000,
          totalInvested: 14_000,
        });
        const mid = makeSeat({ seat: 3, user_id: 'sat-mid', stack: 32_000, is_folded: true });
        const micro = makeSeat({ seat: 4, user_id: 'sat-micro', stack: 3000, is_folded: true });

        const board = parseCards('QdJd8d5c');
        const pot = 18_500;
        const players = [hero, leader, mid, micro];
        const pots: Pot[] = [{ amount: pot, eligiblePlayers: [hero.user_id, leader.user_id] }];

        const gsSat: HorseGameStateV2 = {
          stateSchemaVersion: 1,
          gameMode: 'tournament',
          format: 'mtt',
          gameVariant: variant,
          bettingStructure: variant === 'nlh' ? 'no_limit' : 'pot_limit',
          stage: 'turn',
          communityCards: board,
          pot,
          pots,
          currentBet: 10_000,
          toCall: 10_000,
          minRaise: 10_000,
          minRaiseTo: 20_000,
          maxRaiseTo: 24_000,
          smallBlind: 500,
          bigBlind: bb,
          ante: 0,
          dealerSeat: 2,
          blindSeats: { smallBlind: 3, bigBlind: 4 },
          players,
          dealtSeatIds: [1, 2, 3, 4],
          legalActions: ['fold', 'call', 'raise', 'all_in'],
          actionHistory: [
            act(1, hero.user_id, 'raise', 2500, 'preflop', { isFullRaise: true }),
            act(2, leader.user_id, 'call', 2500, 'preflop'),
            act(3, mid.user_id, 'fold', 0, 'preflop'),
            act(4, micro.user_id, 'fold', 0, 'preflop'),
            act(1, hero.user_id, 'bet', 1500, 'flop'),
            act(2, leader.user_id, 'call', 1500, 'flop'),
            act(1, hero.user_id, 'check', 0, 'turn'),
            act(2, leader.user_id, 'bet', 10_000, 'turn'),
          ],
          tournament: makeBaseTournament(variant, {
            satellite: true,
            satelliteSeats: 3,
            spotsPaid: 3,
            playersLeft: 4,
            inMoney: false,
            nearBubble: true,
            payoutPct: [33.34, 33.33, 33.33],
            stacks: [45_000, 32_000, 28_000, 3000],
            stackByUser: {
              [leader.user_id]: 45_000,
              [mid.user_id]: 32_000,
              [hero.user_id]: 28_000,
              [micro.user_id]: 3000,
            },
            prizePoolCents: 0, // Ticket satellite ($0 cash prize pool!) must still use payoutWeight = 1.0
          }),
        } as unknown as HorseGameStateV2;

        const savedRng = saveFastRandom();
        const bfExplicit = computeTournamentPostflopEffectiveBubbleFactor({
          gs: gsSat,
          heroUserId: hero.user_id,
          heroCurrentTotalChips: 24_000,
          opponentCurrentTotalChips: 41_000,
          riskChips: 24_000,
          winChips: 24_000,
        });
        expect(saveFastRandom()).toEqual(savedRng);
        restoreFastRandom(savedRng);

        expect(bfExplicit.effBF).toBeGreaterThanOrEqual(2.5);
        expect(bfExplicit.effBF).toBeLessThanOrEqual(8.0);

        // Provisional satellite K derivation when spotsPaid / satelliteSeats are 0 during stage snapshot:
        const gsProvisionalSat: HorseGameStateV2 = {
          ...gsSat,
          tournament: {
            ...gsSat.tournament!,
            spotsPaid: 0,
            satelliteSeats: 0,
            payoutPct: [],
            prizePoolCents: 30_000,
            seatValueCents: 10_000,
            nearBubble: false,
            handForHand: false,
          } as unknown as NonNullable<HorseGameStateV2['tournament']>,
        };
        const bfProvisional = computeTournamentPostflopEffectiveBubbleFactor({
          gs: gsProvisionalSat,
          heroUserId: hero.user_id,
          heroCurrentTotalChips: 24_000,
          opponentCurrentTotalChips: 41_000,
          riskChips: 24_000,
          winChips: 24_000,
        });
        expect(bfProvisional.effBF).toBeGreaterThanOrEqual(2.5);
        expect(bfProvisional.effBF).toBeLessThanOrEqual(8.0);

        // 1-seat WTA satellite must stay pure chip-EV (effBF = 1):
        const gsWtaSat: HorseGameStateV2 = {
          ...gsSat,
          tournament: {
            ...gsSat.tournament!,
            spotsPaid: 1,
            satelliteSeats: 1,
            payoutPct: [100],
          } as unknown as NonNullable<HorseGameStateV2['tournament']>,
        };
        const bfWta = computeTournamentPostflopEffectiveBubbleFactor({
          gs: gsWtaSat,
          heroUserId: hero.user_id,
          heroCurrentTotalChips: 24_000,
          opponentCurrentTotalChips: 41_000,
          riskChips: 24_000,
        });
        expect(bfWta.effBF).toBe(1);

        // End-to-end postflop HorseLogic.decide on PLO4/PLO5/PLO6 satellite bubble:
        // Checked-to Hero with vulnerable bare overpair on 3-flush turn must NOT fire a >42%-stack commit barrel into covering leader while 3bb micro-stack is dying!
        if (variant !== 'nlh') {
          const leaderChecked = { ...leader, stack: 41_000, bet: 0, totalInvested: 4000 };
          const gsCheckedToHero: HorseGameStateV2 = {
            ...gsSat,
            pot: 8500,
            pots: [{ amount: 8500, eligiblePlayers: [hero.user_id, leader.user_id] }],
            currentBet: 0,
            toCall: 0,
            minRaiseTo: 1000,
            maxRaiseTo: 8500,
            players: [hero, leaderChecked, mid, micro],
            legalActions: ['check', 'bet'],
            actionHistory: gsSat.actionHistory!.slice(0, -2),
          };
          const postDec = decideAndVerifyGates(hero, gsCheckedToHero);
          if (postDec.action === 'bet') {
            // Must respect maxIcmOffenseShare = min(0.42, 0.58 / effBF) * handStartStack (28,000)
            const maxAllowedTotal = Math.min(0.42, 0.58 / bfExplicit.effBF) * 28_000;
            expect(4000 + (postDec.amount ?? 0)).toBeLessThanOrEqual(maxAllowedTotal + 1);
          } else {
            expect(postDec.action).toBe('check');
          }
        }
      }
    );
  });

  describe('2. Unopened Bubble Opens (Gap 1), BF >= 1.15 Survival, OOP >= 20% Flats (Gap 2) & > 32% Light 3-Bet/Squeeze Cap (Gap 3) across PLO4, PLO5, and PLO6', () => {
    const uncoordinatedOpenHands: Record<PloVariant, Card[]> = {
      plo4: parseCards('AhQd8c3s'),
      plo5: parseCards('AhQd9c5s2h'),
      plo6: parseCards('AhKdTc7s4c2d'),
    };
    const premiumCoordinatedHands: Record<PloVariant, Card[]> = {
      plo4: parseCards('AsAhKsKh'),
      plo5: parseCards('AsAhKsKhQd'),
      plo6: parseCards('AsAhKsKhQdJd'),
    };

    it.each(PLO_VARIANTS)(
      'Gap 1 (%s): covered medium stack (16bb) on 10/9 stone bubble with 2.5bb micro-stack alive and 55bb covering stack behind FOLDS marginal uncoordinated pot-open (21.9% stack risk) via HorseLogic.decide while still opening coordinated premiums',
      (variant) => {
        const bb = 1000;
        const micro = makeSeat({ seat: 1, user_id: 'g1-micro', stack: 2500, is_folded: true });
        const hero = makeSeat({
          seat: 3,
          user_id: 'g1-hero',
          stack: 16_000,
          bet: 0,
          cards: uncoordinatedOpenHands[variant],
        });
        const btn = makeSeat({ seat: 4, user_id: 'g1-btn', stack: 28_000, bet: 0 });
        const sb = makeSeat({
          seat: 5,
          user_id: 'g1-sb',
          stack: 21_500,
          bet: 500,
          totalInvested: 500,
        });
        const coveringBb = makeSeat({
          seat: 6,
          user_id: 'g1-bb-leader',
          stack: 54_000,
          bet: 1000,
          totalInvested: 1000,
        });
        const folded2 = makeSeat({ seat: 2, user_id: 'g1-f2', stack: 30_000, is_folded: true });

        const gsOpen: HorseGameStateV2 = {
          stateSchemaVersion: 1,
          gameMode: 'tournament',
          format: 'mtt',
          gameVariant: variant,
          bettingStructure: 'pot_limit',
          stage: 'preflop',
          communityCards: [],
          pot: 1500,
          currentBet: 1000,
          toCall: 1000,
          minRaise: 1000,
          minRaiseTo: 2000,
          maxRaiseTo: 3500,
          smallBlind: 500,
          bigBlind: bb,
          ante: 0,
          dealerSeat: 4,
          blindSeats: { smallBlind: 5, bigBlind: 6 },
          players: [micro, folded2, hero, btn, sb, coveringBb],
          dealtSeatIds: [1, 2, 3, 4, 5, 6],
          legalActions: ['fold', 'call', 'raise'],
          actionHistory: [
            act(1, micro.user_id, 'fold', 0, 'preflop'),
            act(2, folded2.user_id, 'fold', 0, 'preflop'),
          ],
          tournament: makeBaseTournament(variant, {
            playersLeft: 10,
            spotsPaid: 9,
            nearBubble: true,
            handForHand: true,
            stacks: [55_000, 42_000, 34_000, 30_000, 28_000, 26_000, 22_000, 16_000, 3_500, 2_500],
            stackByUser: {
              [coveringBb.user_id]: 55_000,
              'r-1': 42_000,
              'r-2': 34_000,
              [folded2.user_id]: 30_000,
              [btn.user_id]: 28_000,
              'r-3': 26_000,
              [sb.user_id]: 22_000,
              [hero.user_id]: 16_000,
              'r-4': 3_500,
              [micro.user_id]: 2_500,
            },
          }),
        } as unknown as HorseGameStateV2;

        // Under empty opts (flag-off), baseline behavior is unchanged:
        const decOff = decideAndVerifyGates(hero, gsOpen, {});
        expect(['raise', 'call', 'fold']).toContain(decOff.action);

        // Under live PROD_OPTS, marginal uncoordinated open into 55bb covering BB with 2.5bb micro-stack alive MUST fold:
        const decOn = decideAndVerifyGates(hero, gsOpen, PROD_OPTS);
        expect(decOn.action, `${variant} unopened marginal rainbow bubble open must fold`).toBe(
          'fold'
        );

        // Coordinated premium AAKKds STILL opens cleanly (zero blanket rule!):
        const heroPrem = { ...hero, cards: premiumCoordinatedHands[variant] };
        const gsPrem: HorseGameStateV2 = {
          ...gsOpen,
          players: [micro, folded2, heroPrem, btn, sb, coveringBb],
        };
        const decPrem = decideAndVerifyGates(heroPrem, gsPrem, PROD_OPTS);
        expect(decPrem.action, `${variant} AAKKds still opens on stone bubble`).toBe('raise');
      }
    );

    it.each(PLO_VARIANTS)(
      'Gaps 2 & 3 (%s): enforces survival below old 1.35 cliff (1.18 <= BF < 1.35) — blocking OOP >= 20%-stack uncoordinated cold-calls at BF >= 1.22 and capping > 32%-stack non-premium light 3-bets/squeezes at BF >= 1.18',
      (variant) => {
        const bb = 1000;
        // Pre-bubble 13 left / 9 paid so Hero (15bb) vs covering opener (38bb) sits squarely in [1.22, 1.35) below the old 1.35 cliff!
        const nearBubbleT = makeBaseTournament(variant, {
          playersLeft: 13,
          spotsPaid: 9,
          nearBubble: true,
          handForHand: false,
          handForHandExpected: false,
          inMoney: false,
          payoutPct: [30, 19, 13.5, 9.5, 7.2, 5.8, 5.2, 4.9, 4.9],
          stacks: [
            38_000, 34_000, 30_000, 27_000, 25_000, 23_000, 21_000, 19_000, 17_000, 15_000, 11_000,
            8_000, 6_500,
          ],
        });

        const uncoordFlatHands: Record<PloVariant, Card[]> = {
          plo4: parseCards('KhQd9c4s'),
          plo5: parseCards('KhQd9c5s2d'),
          plo6: parseCards('KhQdTc7s4c2h'),
        };

        // (A) OOP SB cold-call of 3.5bb open off 15bb total stack (toCall = 3.0bb = 20% of total / 20.7% of remaining) at 1.22 <= BF < 1.35:
        const opener = makeSeat({
          seat: 2,
          user_id: 'g2-opener',
          stack: 32_500,
          bet: 3500,
          totalInvested: 3500,
        });
        const heroSb = makeSeat({
          seat: 5,
          user_id: 'g2-hero-sb',
          stack: 14_500,
          bet: 500,
          totalInvested: 500,
          cards: uncoordFlatHands[variant],
        });
        const gsOopFlat: HorseGameStateV2 = {
          stateSchemaVersion: 1,
          gameMode: 'tournament',
          format: 'mtt',
          gameVariant: variant,
          bettingStructure: 'pot_limit',
          stage: 'preflop',
          communityCards: [],
          pot: 5000,
          currentBet: 3500,
          toCall: 3000,
          minRaise: 2500,
          minRaiseTo: 6000,
          maxRaiseTo: 11_500,
          smallBlind: 500,
          bigBlind: bb,
          ante: 0,
          dealerSeat: 4,
          blindSeats: { smallBlind: 5, bigBlind: 6 },
          players: [
            makeSeat({ seat: 1, user_id: 'g2-1', stack: 25_000, is_folded: true }),
            opener,
            makeSeat({ seat: 3, user_id: 'g2-3', stack: 23_000, is_folded: true }),
            makeSeat({ seat: 4, user_id: 'g2-4', stack: 21_000, is_folded: true }),
            heroSb,
            makeSeat({ seat: 6, user_id: 'g2-bb', stack: 27_000, bet: 1000, totalInvested: 1000 }),
          ],
          dealtSeatIds: [1, 2, 3, 4, 5, 6],
          legalActions: ['fold', 'call', 'raise', 'all_in'],
          actionHistory: [
            act(1, 'g2-1', 'fold', 0),
            act(2, opener.user_id, 'raise', 3500, 'preflop', { isFullRaise: true }),
            act(3, 'g2-3', 'fold', 0),
            act(4, 'g2-4', 'fold', 0),
          ],
          tournament: nearBubbleT,
        } as unknown as HorseGameStateV2;

        const guardFlat = evaluateOmahaTournamentBubblePreservation({
          action: 'call',
          player: heroSb,
          gs: gsOopFlat,
          tournament: nearBubbleT,
          isHiLo: false,
          raises: 1,
          callers: 0,
          opts: PROD_OPTS,
        });
        expect(guardFlat).not.toBeNull();
        expect(guardFlat!.bubbleFactor).toBeGreaterThanOrEqual(1.22);
        expect(guardFlat!.bubbleFactor).toBeLessThan(1.35);
        expect(guardFlat!.overrideToFold).toBe(true);

        const decOop = decideAndVerifyGates(heroSb, gsOopFlat, PROD_OPTS);
        expect(
          decOop.action,
          `${variant} OOP >=20%-stack uncoordinated flat folds at BF ~1.28`
        ).toBe('fold');

        // (B) Light pot-limit 3-bet / squeeze committing > 32% of Hero's total stack (9.5bb / 24bb = 39.6%) at 1.18 <= BF < 1.35:
        const heroSqueeze = makeSeat({
          seat: 4,
          user_id: 'g3-hero-sq',
          stack: 23_000,
          bet: 0,
          cards: uncoordFlatHands[variant],
        });
        const caller3 = makeSeat({
          seat: 3,
          user_id: 'g3-caller',
          stack: 22_000,
          bet: 3000,
          totalInvested: 3000,
        });
        const opener3 = { ...opener, stack: 33_000, bet: 3000, totalInvested: 3000 };
        const gsLightSq: HorseGameStateV2 = {
          ...gsOopFlat,
          pot: 7500,
          currentBet: 3000,
          toCall: 3000,
          maxRaiseTo: 13_500,
          players: [
            makeSeat({ seat: 1, user_id: 'g2-1', stack: 25_000, is_folded: true }),
            opener3,
            caller3,
            heroSqueeze,
            makeSeat({ seat: 5, user_id: 'g3-sb', stack: 19_500, bet: 500, totalInvested: 500 }),
            makeSeat({ seat: 6, user_id: 'g3-bb', stack: 26_000, bet: 1000, totalInvested: 1000 }),
          ],
          actionHistory: [
            act(1, 'g2-1', 'fold', 0),
            act(2, opener3.user_id, 'raise', 3000, 'preflop', { isFullRaise: true }),
            act(3, caller3.user_id, 'call', 3000, 'preflop'),
          ],
          tournament: makeBaseTournament(variant, {
            ...nearBubbleT,
            playersLeft: 17,
            nearBubble: false,
            stacks: [
              38_000, 35_000, 32_000, 30_000, 28_000, 27_000, 25_000, 25_000, 24_000, 23_000,
              21_000, 20_000, 18_000, 17_000, 14_000, 11_000, 9_500,
            ],
          }),
        };

        const guardSq = evaluateOmahaTournamentBubblePreservation({
          action: 'raiseTo',
          raiseToChips: 10_500, // 10.5bb / 23bb = 45.6% > 32% of stack
          player: heroSqueeze,
          gs: gsLightSq,
          tournament: gsLightSq.tournament,
          isHiLo: false,
          raises: 1,
          callers: 1,
          opts: PROD_OPTS,
        });
        expect(guardSq).not.toBeNull();
        expect(guardSq!.bubbleFactor).toBeGreaterThanOrEqual(1.18);
        expect(guardSq!.bubbleFactor).toBeLessThan(1.35);
        expect(guardSq!.overrideToFold).toBe(true);
      }
    );
  });

  describe('3. Exact PKO, Flat KO & Active Mystery Bounty Chip Overlay in V38 & Bubble Preservation across PLO4, PLO5, and PLO6', () => {
    const bountyCallHands: Record<PloVariant, Card[]> = {
      plo4: parseCards('QsJsTs8d'),
      plo5: parseCards('QsJsTs8d6h'),
      plo6: parseCards('QsJsTs8d6h4d'),
    };

    it.each(PLO_VARIANTS)(
      'PKO & Active Mystery Bounty (%s): covering 38bb stack CALLS 6.5bb all-in jam carrying a 5x head bounty (or active mystery chest) via HorseLogic.decide, whereas identical freezeout / pending-mystery spot FOLDS under bubble ICM',
      (variant) => {
        const bb = 1000;
        const jammer = makeSeat({
          seat: 2,
          user_id: 'pko-jammer',
          stack: 0,
          bet: 6500,
          totalInvested: 6500,
          is_all_in: true,
        });
        const heroBb = makeSeat({
          seat: 6,
          user_id: 'pko-hero',
          stack: 19_000,
          bet: 1000,
          totalInvested: 1000,
          cards: bountyCallHands[variant],
        });
        const players = [
          makeSeat({ seat: 1, user_id: 'pko-1', stack: 3_000, is_folded: true }),
          jammer,
          makeSeat({ seat: 3, user_id: 'pko-3', stack: 52_000, is_folded: true }),
          makeSeat({ seat: 4, user_id: 'pko-4', stack: 28_000, is_folded: true }),
          makeSeat({
            seat: 5,
            user_id: 'pko-5',
            stack: 24_500,
            bet: 500,
            totalInvested: 500,
            is_folded: true,
          }),
          heroBb,
        ];

        const baseFreezeoutGs: HorseGameStateV2 = {
          stateSchemaVersion: 1,
          gameMode: 'tournament',
          format: 'mtt',
          gameVariant: variant,
          bettingStructure: 'pot_limit',
          stage: 'preflop',
          communityCards: [],
          pot: 8000,
          currentBet: 6500,
          toCall: 5500,
          minRaise: 5500,
          minRaiseTo: 12_000,
          maxRaiseTo: 20_000,
          smallBlind: 500,
          bigBlind: bb,
          ante: 0,
          dealerSeat: 4,
          blindSeats: { smallBlind: 5, bigBlind: 6 },
          players,
          dealtSeatIds: [1, 2, 3, 4, 5, 6],
          legalActions: ['fold', 'call'],
          actionHistory: [
            act(1, 'pko-1', 'fold', 0),
            act(2, jammer.user_id, 'all_in', 6500, 'preflop', { isFullRaise: true }),
            act(3, 'pko-3', 'fold', 0),
            act(4, 'pko-4', 'fold', 0),
            act(5, 'pko-5', 'fold', 0),
          ],
          tournament: makeBaseTournament(variant, {
            entrants: 25,
            playersLeft: 10,
            spotsPaid: 9,
            nearBubble: true,
            handForHand: true,
            startingStackChips: 10_000,
            buyInCents: 10_000,
            prizePoolCents: 250_000,
            bountyPoolCents: 0,
            stacks: [52_000, 38_000, 31_000, 28_000, 25_000, 24_000, 20_000, 6500, 3000, 2500],
            stackByUser: {
              'pko-3': 52_000,
              'r-1': 38_000,
              'r-2': 31_000,
              'pko-4': 28_000,
              'pko-5': 25_000,
              'r-3': 24_000,
              [heroBb.user_id]: 20_000,
              [jammer.user_id]: 6500,
              'pko-1': 3000,
              'r-4': 2500,
            },
          }),
        } as unknown as HorseGameStateV2;

        // 1) In a regular freezeout stone bubble (0 bounty), covered 20bb stack calling 5.5bb to win 8.0bb (40.7% raw odds, >49% ICM) FOLDS:
        const decFreezeout = decideAndVerifyGates(heroBb, baseFreezeoutGs, PROD_OPTS);
        expect(decFreezeout.action, `${variant} freezeout bubble folds 6.5bb jam`).toBe('fold');

        // 2) In a PKO where jammer carries a 6x starting bounty ($300 head -> $150 immediate cash = ~15,000 chip overlay!):
        //    effectivePotOdds = 5,500 / (8,000 + 5,500 + ~15,000) = ~19.3%! Hero (~43% equity) MUST CALL!
        const gsPko: HorseGameStateV2 = {
          ...baseFreezeoutGs,
          tournament: {
            ...baseFreezeoutGs.tournament!,
            isPko: true,
            isBounty: true,
            bountyFactor: 0.5,
            prizePoolCents: 125_000,
            bountyPoolCents: 125_000,
            meanBountyCents: 10_000,
            bountyByUser: {
              [jammer.user_id]: 30_000,
              [heroBb.user_id]: 10_000,
            },
          },
        };
        const decPko = decideAndVerifyGates(heroBb, gsPko, PROD_OPTS);
        expect(
          decPko.action,
          `${variant} covering stack calls 6.5bb jammer with 6x PKO head bounty`
        ).toBe('call');

        // 3) In an ACTIVE Mystery Bounty with big unclaimed chests (`mysteryMeanCents: 15_000`): MUST CALL!
        const gsActiveMystery: HorseGameStateV2 = {
          ...baseFreezeoutGs,
          tournament: {
            ...baseFreezeoutGs.tournament!,
            isMysteryBounty: true,
            isBounty: true,
            mysteryBountyStage: 'active',
            mysteryChestsLeft: 9,
            mysteryMeanCents: 15_000,
            bountyFactor: 0.5,
            prizePoolCents: 125_000,
            bountyPoolCents: 125_000,
          },
        };
        const decActiveMystery = decideAndVerifyGates(heroBb, gsActiveMystery, PROD_OPTS);
        expect(
          decActiveMystery.action,
          `${variant} covering stack calls 6.5bb jammer in active Mystery Bounty`
        ).toBe('call');

        // 4) In a PENDING Mystery Bounty (pre-ITM stage, 0 immediate chest payout): MUST FOLD!
        const gsPendingMystery: HorseGameStateV2 = {
          ...gsActiveMystery,
          tournament: {
            ...gsActiveMystery.tournament!,
            mysteryBountyStage: 'pending',
          },
        };
        const decPendingMystery = decideAndVerifyGates(heroBb, gsPendingMystery, PROD_OPTS);
        expect(
          decPendingMystery.action,
          `${variant} pending Mystery Bounty gives 0 head overlay and folds on stone bubble`
        ).toBe('fold');
      }
    );

    it('deducts PKO bust cost when Hero barely covers a jammer (>=75% stack risk on bubble) so Hero does not punt tournament life', () => {
      const computeOverlay = (
        StackPreservation as unknown as {
          computeCoveredBountyChipOverlay?: (arg: Record<string, unknown>) => number;
        }
      ).computeCoveredBountyChipOverlay;
      expect(typeof computeOverlay).toBe('function');

      const tBubblePko = makeBaseTournament('plo5', {
        entrants: 24,
        playersLeft: 10,
        spotsPaid: 9,
        nearBubble: true,
        handForHand: true,
        isPko: true,
        isBounty: true,
        bountyFactor: 0.5,
        startingStackChips: 10_000,
        buyInCents: 10_000,
        prizePoolCents: 120_000,
        bountyPoolCents: 120_000,
        meanBountyCents: 8_000,
        bountyByUser: { 'jammer-14bb': 20_000 },
        stacks: [55_000, 40_000, 32_000, 28_000, 24_000, 20_000, 16_000, 14_000, 3500, 2500],
      });

      // Comfortably covering 40bb stack calling 14bb gets full bounty overlay:
      const fullOverlay = computeOverlay!({
        tournament: tBubblePko,
        targetUserId: 'jammer-14bb',
        targetTotalChips: 14_000,
        targetCommittedChips: 14_000,
        targetIsAllIn: true,
        heroTotalChips: 40_000,
        bigBlind: 1000,
        maxInPotOpponentChips: 14_000,
      });
      // Barely covering 16bb stack risking 87.5% of stack (leaving 2bb crippled on stone bubble) deducts PKO bust cost:
      const crippledOverlay = computeOverlay!({
        tournament: tBubblePko,
        targetUserId: 'jammer-14bb',
        targetTotalChips: 14_000,
        targetCommittedChips: 14_000,
        targetIsAllIn: true,
        heroTotalChips: 16_000,
        bigBlind: 1000,
        maxInPotOpponentChips: 14_000,
      });
      expect(fullOverlay).toBeGreaterThan(5000);
      expect(crippledOverlay).toBeLessThan(fullOverlay);

      // Flat / Regular KO (isBounty: true, isPko: false) pays 100% of head immediately (= 2x PKO 50% immediate cash):
      const flatKoOverlay = computeOverlay!({
        tournament: { ...tBubblePko, isPko: false, isBounty: true },
        targetUserId: 'jammer-14bb',
        targetTotalChips: 14_000,
        targetCommittedChips: 14_000,
        targetIsAllIn: true,
        heroTotalChips: 40_000,
        bigBlind: 1000,
        maxInPotOpponentChips: 14_000,
      });
      expect(flatKoOverlay).toBeGreaterThan(fullOverlay * 1.8);
    });
  });

  describe('4. V38 All-Stage Pairwise BF & Double-Counted dominationMargin38 Elimination (>=18% Invested) across PLO4, PLO5, and PLO6', () => {
    it.each(PLO_VARIANTS)(
      'V38 (%s): opener who already invested >= 18% of effective stack (3.5bb / 18bb = 19.4%) does NOT raise-fold a 38%-42% equity coordinated hand to a 3-bet shove due to double-counted +4%/+6%/+8% dominationMargin38',
      (variant) => {
        const bb = 1000;
        const investedHands: Record<PloVariant, Card[]> = {
          plo4: parseCards('JhTh9s8s'),
          plo5: parseCards('JhTh9s8s6d'),
          plo6: parseCards('JhTh9s8s6d4c'),
        };
        const heroBtn = makeSeat({
          seat: 1,
          user_id: 'v38-opener',
          stack: 14_500,
          bet: 3500,
          totalInvested: 3500,
          cards: investedHands[variant],
        });
        // Villain 3-bets all-in for 11.5bb total (Hero calls 8.0bb more into 15.0bb pot -> basePrice = 8 / 23 = 34.8%!
        // True equity vs 3-bet band is ~39%-42%, which clears 34.8% easily, YET pre-fix V38 added +4% PLO4 / +6% PLO5 / +8% PLO6 -> 40.8%-42.8% and raise-folded!)
        const shoverBb = makeSeat({
          seat: 2,
          user_id: 'v38-3bettor',
          stack: 0,
          bet: 11_500,
          totalInvested: 11_500,
          is_all_in: true,
        });

        const gsHuSng: HorseGameStateV2 = {
          stateSchemaVersion: 1,
          gameMode: 'tournament',
          format: 'hu_sng',
          gameVariant: variant,
          bettingStructure: 'pot_limit',
          stage: 'preflop',
          communityCards: [],
          pot: 15_000,
          currentBet: 11_500,
          toCall: 8000,
          minRaise: 8000,
          minRaiseTo: 19_500,
          maxRaiseTo: 18_000,
          smallBlind: 500,
          bigBlind: bb,
          ante: 0,
          dealerSeat: 1,
          blindSeats: { smallBlind: 1, bigBlind: 2 },
          players: [heroBtn, shoverBb],
          dealtSeatIds: [1, 2],
          legalActions: ['fold', 'call'],
          actionHistory: [
            act(1, heroBtn.user_id, 'raise', 3500, 'preflop', { isFullRaise: true }),
            act(2, shoverBb.user_id, 'all_in', 11_500, 'preflop', { isFullRaise: true }),
          ],
          tournament: makeBaseTournament(variant, {
            format: 'hu_sng',
            tournamentType: 'sng',
            entrants: 2,
            playersLeft: 2,
            spotsPaid: 1,
            nearBubble: false,
            handForHand: false,
            handForHandExpected: false,
            payoutPct: [100],
            stacks: [18_000, 11_500],
            stackByUser: {
              [heroBtn.user_id]: 18_000,
              [shoverBb.user_id]: 11_500,
            },
          }),
        } as unknown as HorseGameStateV2;

        const dec = decideAndVerifyGates(heroBtn, gsHuSng, PROD_OPTS);
        expect(
          dec.action,
          `${variant} 19.4%-invested opener calls 11.5bb 3-bet jam without double-counted dominationMargin38`
        ).toBe('call');
      }
    );

    it('computes pairwise Malmuth-Harville BF > 1.04 across mid-tournament multi-paid stages (25 left / 9 paid) outside immediate 1.15x payJumpBubbleFactor', () => {
      const computeEffBf = (
        StackPreservation as unknown as {
          computeEffectiveTournamentBubbleFactor?: (
            arg: Record<string, unknown>
          ) => StackPreservation.PairwiseTournamentBfRead;
        }
      ).computeEffectiveTournamentBubbleFactor;
      expect(typeof computeEffBf).toBe('function');

      const hero = makeSeat({ seat: 1, user_id: 'mid-hero', stack: 20_000 });
      const big = makeSeat({ seat: 2, user_id: 'mid-big', stack: 65_000 });
      const midStacks = [
        65_000, 58_000, 52_000, 46_000, 42_000, 38_000, 35_000, 33_000, 30_000, 28_000, 26_000,
        24_000, 22_000, 20_000, 19_000, 17_000, 16_000, 15_000, 14_000, 12_000, 11_000, 9_000,
        8_000, 6_000, 4_500,
      ];
      const tMid = makeBaseTournament('plo5', {
        entrants: 90,
        playersLeft: 25,
        spotsPaid: 9,
        inMoney: false,
        nearBubble: false,
        handForHand: false,
        handForHandExpected: false,
        stacks: midStacks,
      });
      const gsMid = {
        stateSchemaVersion: 1,
        gameMode: 'tournament',
        gameVariant: 'plo5',
        bigBlind: 1000,
        smallBlind: 500,
        players: [hero, big],
        tournament: tMid,
      } as unknown as HorseGameStateV2;

      const read = computeEffBf!({
        gs: gsMid,
        tournament: tMid,
        heroUserId: hero.user_id,
        heroTotalChips: 20_000,
        opponentUserId: big.user_id,
        opponentTotalChips: 65_000,
        riskChips: 20_000,
      });
      expect(read.bubbleFactor).toBeGreaterThan(1.04);
    });
  });

  describe('5. 3-Max WTA Spin 3-Way All-In Discipline (Forensic Spot #10) & Identity Blindness across PLO4, PLO5, and PLO6', () => {
    const spot10VulnerableAces: Record<PloVariant, Card[]> = {
      plo4: parseCards('AsAd7c2h'),
      plo5: parseCards('AsAd8c5h2s'),
      plo6: parseCards('AsTcAc3c7h2d'),
    };

    it.each(PLO_VARIANTS)(
      'Forensic Spot #10 (%s 3-max WTA Spin, 3 left / 1 paid, 48.5bb eff): covered SB Horse who 3-bet 11.5bb FOLDS vulnerable AAxx (~35%-37% 2-way, dominated 3-way) when BB cold-4-bets 38bb (78% committed) and BTN 5-bet jams 54bb',
      (variant) => {
        const bb = 20;
        // Exact Spot #10 geometry (BB = 20 chips):
        // BTN (54bb = 1080) opens 3.5bb (70); Hero SB (48.5bb = 970) 3-bets 11.5bb (230, stack left = 740);
        // BB (48.5bb = 970) cold-4-bets 38.0bb (760, stack left = 210 — 78.4% committed!);
        // BTN 5-bet jams 54.0bb (1080, is_all_in = true)!
        const btnHuman = makeSeat({
          seat: 1,
          user_id: 'spot10-btn',
          stack: 0,
          bet: 1080,
          totalInvested: 1080,
          is_all_in: true,
          is_horse: false,
        });
        const heroSb = makeSeat({
          seat: 2,
          user_id: 'spot10-hero-sb',
          stack: 740,
          bet: 230,
          totalInvested: 230,
          cards: spot10VulnerableAces[variant],
        });
        const bbHorse2 = makeSeat({
          seat: 3,
          user_id: 'spot10-bb-4bettor',
          stack: 210,
          bet: 760,
          totalInvested: 760,
          is_all_in: false,
        });

        const gsSpot10: HorseGameStateV2 = {
          stateSchemaVersion: 1,
          gameMode: 'tournament',
          format: 'spin',
          gameVariant: variant,
          bettingStructure: 'pot_limit',
          stage: 'preflop',
          communityCards: [],
          pot: 1080 + 230 + 760, // 2070 total in pot (contestablePot = 970 + 230 + 760 = 1960)
          currentBet: 1080,
          toCall: 850, // capped to Hero's 740 remaining stack
          minRaise: 320,
          minRaiseTo: 1400,
          maxRaiseTo: 970,
          smallBlind: 10,
          bigBlind: bb,
          ante: 0,
          dealerSeat: 1,
          blindSeats: { smallBlind: 2, bigBlind: 3 },
          players: [btnHuman, heroSb, bbHorse2],
          dealtSeatIds: [1, 2, 3],
          legalActions: ['fold', 'all_in'],
          actionHistory: [
            act(1, btnHuman.user_id, 'raise', 70, 'preflop', { isFullRaise: true }),
            act(2, heroSb.user_id, 'raise', 230, 'preflop', { isFullRaise: true }),
            act(3, bbHorse2.user_id, 'raise', 760, 'preflop', { isFullRaise: true }),
            act(1, btnHuman.user_id, 'all_in', 1080, 'preflop', { isFullRaise: true }),
          ],
          tournament: makeBaseTournament(variant, {
            format: 'spin',
            tournamentType: 'spin',
            entrants: 3,
            playersLeft: 3,
            spotsPaid: 1,
            inMoney: false,
            nearBubble: false,
            handForHand: false,
            handForHandExpected: false,
            payoutPct: [100],
            stacks: [1080, 970, 970],
            stackByUser: {
              [btnHuman.user_id]: 1080,
              [heroSb.user_id]: 970,
              [bbHorse2.user_id]: 970,
            },
            avgStackChips: 1006,
            startingStackChips: 1000,
            seatsPerTable: 3,
            playersAtTable: 3,
            currentSmallBlind: 10,
            currentBigBlind: bb,
          }),
        } as unknown as HorseGameStateV2;

        const dec1 = decideAndVerifyGates(heroSb, gsSpot10, PROD_OPTS);
        expect(
          dec1.action,
          `Spot #10 (${variant}): covered SB must fold vulnerable AAxx into 4-bet + 5-bet 3-way Spin war`
        ).toBe('fold');

        // Identity-blindness proof: renaming every user_id & username yields the exact same decision!
        const heroRenamed = { ...heroSb, user_id: 'alpha-999', username: 'Alpha' };
        const btnRenamed = { ...btnHuman, user_id: 'beta-888', username: 'Beta' };
        const bbRenamed = { ...bbHorse2, user_id: 'gamma-777', username: 'Gamma' };
        const gsRenamed: HorseGameStateV2 = {
          ...gsSpot10,
          players: [btnRenamed, heroRenamed, bbRenamed],
          actionHistory: [
            act(1, btnRenamed.user_id, 'raise', 70, 'preflop', { isFullRaise: true }),
            act(2, heroRenamed.user_id, 'raise', 230, 'preflop', { isFullRaise: true }),
            act(3, bbRenamed.user_id, 'raise', 760, 'preflop', { isFullRaise: true }),
            act(1, btnRenamed.user_id, 'all_in', 1080, 'preflop', { isFullRaise: true }),
          ],
          tournament: {
            ...gsSpot10.tournament!,
            stackByUser: {
              [btnRenamed.user_id]: 1080,
              [heroRenamed.user_id]: 970,
              [bbRenamed.user_id]: 970,
            },
          },
        };
        const dec2 = decideAndVerifyGates(heroRenamed, gsRenamed, PROD_OPTS);
        expect(dec2.action).toBe(dec1.action);
      }
    );
  });

  describe('6. Cash-Game & Flag-Off (opts = {}) Zero-Difference Invariance across PLO4, PLO5, and PLO6', () => {
    it.each(PLO_VARIANTS)(
      'cash-game (%s) decisions are 100% identical between opts = {} and W9B tournament switches',
      (variant) => {
        expect(isTournamentStackPreservationActive({})).toBe(false);
        expect(isTournamentStackPreservationActive(PROD_OPTS)).toBe(true);
        expect(icmRequiredEquityFromPotOdds(0.33, 1.0)).toBeCloseTo(0.33, 6);

        const hands: Record<PloVariant, Card[]> = {
          plo4: parseCards('AsKsQhJh'),
          plo5: parseCards('AsKsQhJh9d'),
          plo6: parseCards('AsKsQhJh9d7d'),
        };
        const hero = makeSeat({
          seat: 1,
          user_id: 'cash-hero',
          stack: 16_500,
          bet: 3500,
          totalInvested: 3500,
          cards: hands[variant],
        });
        const villain = makeSeat({
          seat: 2,
          user_id: 'cash-villain',
          stack: 8_000,
          bet: 12_000,
          totalInvested: 12_000,
        });
        const gsCash: HorseGameStateV2 = {
          stateSchemaVersion: 1,
          gameMode: 'cash',
          gameVariant: variant,
          bettingStructure: 'pot_limit',
          stage: 'preflop',
          communityCards: [],
          pot: 15_500,
          currentBet: 12_000,
          toCall: 8500,
          minRaise: 8500,
          minRaiseTo: 20_500,
          maxRaiseTo: 20_000,
          smallBlind: 500,
          bigBlind: 1000,
          ante: 0,
          dealerSeat: 1,
          blindSeats: { smallBlind: 1, bigBlind: 2 },
          players: [hero, villain],
          dealtSeatIds: [1, 2],
          legalActions: ['fold', 'call', 'raise', 'all_in'],
          actionHistory: [
            act(1, hero.user_id, 'raise', 3500, 'preflop', { isFullRaise: true }),
            act(2, villain.user_id, 'raise', 12_000, 'preflop', { isFullRaise: true }),
          ],
        } as unknown as HorseGameStateV2;

        const baseOpts: HorseDecideOpts = { decisionTimeMs: DECISION_TS, observeMind: false };
        const tournOnlyOpts: HorseDecideOpts = {
          ...baseOpts,
          tournamentUtilityStackScaledMargin: true,
          holdemTournamentAllInCallIsPriced: true,
          icmBustPaysPlace: true,
        };
        HorseMind.reset();
        seedFastRandom(19);
        const dBase = HorseLogic.decide(
          structuredClone(hero),
          structuredClone(gsCash),
          'balanced',
          {},
          baseOpts
        );
        HorseMind.reset();
        seedFastRandom(19);
        const dTournSwitches = HorseLogic.decide(
          structuredClone(hero),
          structuredClone(gsCash),
          'balanced',
          {},
          tournOnlyOpts
        );
        expect(dTournSwitches.action).toBe(dBase.action);
        expect(dTournSwitches.amount).toBe(dBase.amount);
      }
    );
  });
});
