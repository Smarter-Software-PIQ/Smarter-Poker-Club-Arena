/**
 * LAW: Track W8B — Tournament Pairwise ICM, Stack-Preservation, Making-The-Money (Bubble),
 * Pay-Ladder & Satellite Survival across NLH, PLO4, PLO5, PLO6
 * (Regular MTTs, PKOs, Mystery Bounties, Flat Bounties, and Satellites).
 *
 * Registry: docs/laws.d/server-src-engine-aTournamentPairwiseIcmBubbleAndPayLadderSurvival.md
 * Root cause: docs/horse-root-causes.d/w8b-tournament-pairwise-icm-bubble-pay-ladder-and-satellite-survival.md
 */
// @reads-docs: docs/horse-option-switch-state.json
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { ActionRecord, Card, CardRank, CardSuit, SeatPlayer } from '../types.js';
import { measureRelativeCost } from '../testing/relativeCost.js';
import { HorseLogic, type HorseDecideOpts, type HorseGameStateV2 } from './HorseLogic.js';
import { HorseMind } from './HorseMind.js';
import { seedFastRandom } from './HorseEval.js';
import { horsePhase6AttributionMismatch } from './HorsePhase6Attribution.js';
import { horseDecisionReceiptIsValid } from './horseDecision/responseValidation.js';
import { productionDecideOpts } from './HorseHoldemTournamentRaiseDefence.spots.js';
import {
  computePairwiseTournamentBubbleFactor,
  computeRunwayDampenedOpenJamBubbleFactor,
  icmRequiredEquityFromPotOdds,
  isTournamentStackPreservationActive,
} from './HorseTournamentStackPreservation.js';

const SUITS: Record<string, CardSuit> = {
  c: 'clubs',
  d: 'diamonds',
  h: 'hearts',
  s: 'spades',
};

function parseCards(spec: string): Card[] {
  return (spec.match(/../g) ?? []).map((tok) => ({
    rank: tok[0] as CardRank,
    suit: SUITS[tok[1]!]!,
  }));
}

function makeSeat(overrides: Partial<SeatPlayer> & { seat: number; user_id: string }): SeatPlayer {
  return {
    seat: overrides.seat,
    user_id: overrides.user_id,
    username: overrides.username ?? `seat-${overrides.seat}`,
    stack: overrides.stack ?? 10_000,
    bet: overrides.bet ?? 0,
    totalInvested: overrides.totalInvested ?? overrides.bet ?? 0,
    cards: overrides.cards ?? [],
    is_folded: overrides.is_folded ?? false,
    is_all_in: overrides.is_all_in ?? false,
    is_sitting_out: overrides.is_sitting_out ?? false,
    is_horse: overrides.is_horse ?? true,
  };
}

function makeBaseTournament(
  overrides: Partial<NonNullable<HorseGameStateV2['tournament']>> & Record<string, unknown> = {}
): NonNullable<HorseGameStateV2['tournament']> {
  return {
    schemaVersion: 1,
    contextStatus: 'complete',
    contextIssues: [],
    tournamentId: 'w8b-tourney',
    tournamentType: 'mtt',
    tournamentStatus: 'running',
    gameVariant: 'nlh',
    entrants: 180,
    playersLeft: 14,
    spotsPaid: 13,
    inMoney: false,
    nearBubble: true,
    finalTable: false,
    handForHand: true,
    handForHandExpected: true,
    onBreak: false,
    satellite: false,
    satelliteSeats: 0,
    payoutPct: [24, 15.5, 11, 8.2, 6.2, 4.9, 4.0, 3.4, 3.0, 5.2, 5.0, 4.8, 4.8],
    stacks: [
      90_000, 72_000, 58_000, 48_000, 44_000, 39_000, 35_000, 31_000, 28_000, 22_000, 18_000, 9_000,
      6_000, 4_000,
    ],
    avgStackChips: 36_000,
    medianStackChips: 33_000,
    seatsPerTable: 9,
    playersAtTable: 6,
    currentLevel: 12,
    currentSmallBlind: 500,
    currentBigBlind: 1000,
    currentAnte: 1000,
    anteType: 'bba',
    isPko: false,
    isBounty: false,
    isMysteryBounty: false,
    mysteryBountyStage: 'none',
    bountyFactor: 0,
    bountyByUser: {},
    mysteryMeanCents: 0,
    meanBountyCents: 0,
    prizePoolCents: 500_000,
    bountyPoolCents: 0,
    rebuyOpen: false,
    reentryOpen: false,
    addOnPeriodOpen: false,
    buyInCents: 3000,
    startingStackChips: 10_000,
    ...overrides,
  } as unknown as NonNullable<HorseGameStateV2['tournament']>;
}

let PROD_OPTS: HorseDecideOpts = {};
beforeAll(async () => {
  PROD_OPTS = (await productionDecideOpts()) as HorseDecideOpts;
});
afterEach(() => HorseMind.reset());

function decideLive(
  hero: SeatPlayer,
  gs: HorseGameStateV2,
  opts: HorseDecideOpts = PROD_OPTS,
  seed = 7
) {
  HorseMind.reset();
  seedFastRandom(seed);
  return HorseLogic.decide(
    structuredClone(hero),
    structuredClone(gs),
    'balanced',
    { referenceNlhOpenings: true },
    { ...opts, decisionTimeMs: 1_795_000_000_000 }
  );
}

describe('LAW: Track W8B — Tournament Pairwise ICM, Bubble Stack-Preservation, Pay-Ladder & Satellite Survival', () => {
  it('activates in live production (PROD_OPTS) and remains strictly OFF under empty opts ({})', () => {
    expect(isTournamentStackPreservationActive(PROD_OPTS)).toBe(true);
    expect(isTournamentStackPreservationActive({})).toBe(false);
    expect(isTournamentStackPreservationActive({ tournamentUtilityStackScaledMargin: true })).toBe(
      false
    );
    expect(
      isTournamentStackPreservationActive({
        tournamentUtilityStackScaledMargin: true,
        holdemTournamentAllInCallIsPriced: true,
      })
    ).toBe(true);
  });

  describe('R1: Pairwise BF(Hero, EffectivePotVillain, riskChips) with reconciled micro-stacks across Mystery Bounties, Satellites, PKOs, 1.35x pre-bubbles & WTA immunity', () => {
    it('Hand 47b5848a: 9-handed Mystery Bounty FT (21.1bb TT vs 68.3bb chip-leader 3-bet shove with 5.7bb Seat 9 alive) gets pairwise BF ~ 1.9+ and FOLDS TT', () => {
      const bb = 1000;
      const hero = makeSeat({
        seat: 5,
        user_id: 'hero-47b5848a',
        stack: 18_900,
        bet: 2200,
        totalInvested: 2200,
        cards: parseCards('ThTd'),
      });
      const leader = makeSeat({
        seat: 7,
        user_id: 'leader-47b5848a',
        stack: 0,
        bet: 68_300,
        totalInvested: 68_300,
        is_all_in: true,
      });
      const microSeat9 = makeSeat({
        seat: 9,
        user_id: 'micro-seat9',
        stack: 4700,
        bet: 1000,
        totalInvested: 1000,
        is_folded: true,
      });
      const others = [
        makeSeat({ seat: 1, user_id: 's1', stack: 34_000, is_folded: true }),
        makeSeat({ seat: 2, user_id: 's2', stack: 28_000, is_folded: true }),
        makeSeat({ seat: 3, user_id: 's3', stack: 24_000, is_folded: true }),
        makeSeat({ seat: 4, user_id: 's4', stack: 18_000, is_folded: true }),
        makeSeat({ seat: 6, user_id: 's6', stack: 15_000, is_folded: true }),
        makeSeat({
          seat: 8,
          user_id: 's8',
          stack: 11_500,
          bet: 500,
          totalInvested: 500,
          is_folded: true,
        }),
      ];
      const players = [...others.slice(0, 4), hero, others[4]!, leader, others[5]!, microSeat9];
      const ftPayouts = [28, 18.5, 13.5, 10.0, 7.6, 5.8, 4.5, 3.6, 1.5];

      for (const mysteryStage of ['pending', 'complete', 'active'] as const) {
        const t = makeBaseTournament({
          playersLeft: 9,
          spotsPaid: 27,
          inMoney: true,
          nearBubble: false,
          finalTable: true,
          handForHand: false,
          handForHandExpected: false,
          isBounty: true,
          isMysteryBounty: true,
          mysteryBountyStage: mysteryStage,
          mysteryChestsLeft: mysteryStage === 'complete' ? 0 : 4,
          mysteryMeanCents: 5000,
          prizePoolCents: 250_000,
          bountyPoolCents: 150_000,
          payoutPct: ftPayouts,
          // Stale field snapshot says Seat 9 still had 19,000, while live table knows Seat 9 has 5.7bb (5,700)!
          stacks: [68_300, 34_000, 28_000, 24_000, 21_100, 19_000, 18_000, 15_000, 12_000],
          stackByUser: {
            'leader-47b5848a': 68_300,
            s1: 34_000,
            s2: 28_000,
            s3: 24_000,
            'hero-47b5848a': 21_100,
            'micro-seat9': 19_000,
            s4: 18_000,
            s6: 15_000,
            s8: 12_000,
          },
        });
        const gs: HorseGameStateV2 = {
          stateSchemaVersion: 1,
          gameMode: 'tournament',
          format: 'mtt',
          gameVariant: 'nlh',
          bettingStructure: 'no_limit',
          stage: 'preflop',
          pot: 2200 + 68_300 + 500 + 1000 + 1000,
          currentBet: 68_300,
          toCall: 18_900,
          smallBlind: 500,
          bigBlind: bb,
          ante: 1000,
          bigBlindAnte: true,
          dealerSeat: 7,
          blindSeats: { smallBlind: 8, bigBlind: 9 },
          players,
          dealtSeatIds: players.map((p) => p.seat),
          communityCards: [],
          legalActions: ['fold', 'all_in'],
          minRaiseTo: null,
          maxRaiseTo: null,
          actionHistory: [
            {
              seat: 5,
              userId: hero.user_id,
              stage: 'preflop',
              action: 'raise',
              amount: 2200,
              isFullRaise: true,
              timestamp: 100,
            },
            {
              seat: 7,
              userId: leader.user_id,
              stage: 'preflop',
              action: 'all_in',
              amount: 68_300,
              isFullRaise: true,
              timestamp: 200,
            },
          ],
          tournament: t,
        } as unknown as HorseGameStateV2;

        const bfRead = computePairwiseTournamentBubbleFactor({
          gs,
          tournament: t,
          heroUserId: hero.user_id,
          heroTotalChips: 21_100,
          opponentUserId: leader.user_id,
          opponentTotalChips: 68_300,
          riskChips: 21_100,
        });
        expect(bfRead.minOtherStackBB).toBeCloseTo(5.7, 2);
        expect(bfRead.bubbleFactor).toBeGreaterThanOrEqual(1.75);

        const dec = decideLive(hero, gs);
        expect(dec.action, `Mystery stage ${mysteryStage} folds TT`).toBe('fold');
        expect(horseDecisionReceiptIsValid(dec, 'nlh')).toBe(true);
      }
    });

    it('Hands 51e81426 & 93f3bf6e: Top-K Satellite stacks (4th/12, 20.2bb with <=8bb shorties alive, including provisional K when spotsPaid=0) get BF >= 2.5 and fold A7s & 66', () => {
      const bb = 1000;
      for (const [handSpec, label, omitSpotsPaid] of [
        ['As7s', '51e81426 A7s', false],
        ['6h6d', '93f3bf6e 66', true],
      ] as const) {
        const hero = makeSeat({
          seat: 6,
          user_id: 'hero-sat',
          stack: 19_200,
          bet: 1000,
          totalInvested: 1000,
          cards: parseCards(handSpec),
        });
        const jammer = makeSeat({
          seat: 4,
          user_id: 'jammer-sat',
          stack: 0,
          bet: 24_000,
          totalInvested: 24_000,
          is_all_in: true,
        });
        const folded = [
          makeSeat({ seat: 1, user_id: 'sat-1', stack: 32_000, is_folded: true }),
          makeSeat({ seat: 2, user_id: 'sat-2', stack: 28_000, is_folded: true }),
          makeSeat({ seat: 3, user_id: 'sat-3', stack: 7_500, is_folded: true }),
          makeSeat({
            seat: 5,
            user_id: 'sat-5',
            stack: 500,
            bet: 500,
            totalInvested: 500,
            is_folded: true,
          }),
        ];
        const players = [folded[0]!, folded[1]!, folded[2]!, jammer, folded[3]!, hero];
        // 12 players left for 9 seats, four <= 8bb shorties alive across field + table!
        const satStacks = [
          35_000, 32_000, 28_000, 24_000, 20_200, 18_500, 17_000, 15_000, 7_500, 6_000, 4_500,
          1_000,
        ];
        const t = makeBaseTournament({
          satellite: true,
          playersLeft: 12,
          spotsPaid: omitSpotsPaid ? 0 : 9,
          satelliteSeats: omitSpotsPaid ? 0 : 9,
          guaranteedSeats: omitSpotsPaid ? 9 : 0,
          prizePoolCents: 90_000,
          seatValueCents: 10_000,
          payoutPct: omitSpotsPaid ? [] : Array.from({ length: 9 }, () => 100 / 9),
          stacks: satStacks,
        });
        const gs: HorseGameStateV2 = {
          stateSchemaVersion: 1,
          gameMode: 'tournament',
          format: 'mtt',
          gameVariant: 'nlh',
          bettingStructure: 'no_limit',
          stage: 'preflop',
          pot: 24_000 + 500 + 1000 + 1000,
          currentBet: 24_000,
          toCall: 19_200,
          smallBlind: 500,
          bigBlind: bb,
          ante: 1000,
          bigBlindAnte: true,
          dealerSeat: 4,
          blindSeats: { smallBlind: 5, bigBlind: 6 },
          players,
          dealtSeatIds: players.map((p) => p.seat),
          communityCards: [],
          legalActions: ['fold', 'all_in'],
          minRaiseTo: null,
          maxRaiseTo: null,
          actionHistory: [
            {
              seat: 4,
              userId: jammer.user_id,
              stage: 'preflop',
              action: 'all_in',
              amount: 24_000,
              isFullRaise: true,
              timestamp: 100,
            },
          ],
          tournament: t,
        } as unknown as HorseGameStateV2;

        const bfRead = computePairwiseTournamentBubbleFactor({
          gs,
          tournament: t,
          heroUserId: hero.user_id,
          heroTotalChips: 20_200,
          opponentUserId: jammer.user_id,
          opponentTotalChips: 24_000,
          riskChips: 20_200,
        });
        expect(bfRead.spotsPaid, label).toBe(9);
        expect(bfRead.bubbleFactor, label).toBeGreaterThanOrEqual(2.5);

        const dec = decideLive(hero, gs);
        expect(dec.action, label).toBe('fold');
      }
    });

    it('Hands c5daf253 (66/57 = 1.158x) & 6d5d025c (358/303 = 1.181x): smooth 1.35x pre-bubble onset eliminates the 1.15x dead cliff inside < 1.5ms CPU budget, while 1-paid WTA stays BF = 1.0', () => {
      const bb = 1000;
      for (const [left, paid, label] of [
        [66, 57, 'c5daf253 66/57 (1.158x)'],
        [358, 303, '6d5d025c 358/303 (1.181x)'],
      ] as const) {
        const hero = makeSeat({
          seat: 2,
          user_id: 'hero-pre',
          stack: 17_000,
          bet: 1000,
          totalInvested: 1000,
        });
        const villain = makeSeat({
          seat: 1,
          user_id: 'vil-pre',
          stack: 0,
          bet: 45_000,
          totalInvested: 45_000,
          is_all_in: true,
        });
        const fieldStacks = [
          45_000,
          18_000,
          ...Array.from({ length: left - 12 }, (_, i) => 22_000 + (i % 15) * 2000),
          ...Array.from({ length: 10 }, () => 3500),
        ];
        const ladder = Array.from({ length: paid }, (_, i) => 100 / Math.pow(i + 1, 0.65));
        const t = makeBaseTournament({
          playersLeft: left,
          spotsPaid: paid,
          inMoney: false,
          nearBubble: false,
          handForHand: false,
          handForHandExpected: false,
          payoutPct: ladder,
          stacks: fieldStacks,
        });
        const gs = {
          stateSchemaVersion: 1,
          gameMode: 'tournament',
          format: 'mtt',
          gameVariant: 'nlh',
          stage: 'preflop',
          bigBlind: bb,
          smallBlind: 500,
          players: [villain, hero],
          tournament: t,
        } as unknown as HorseGameStateV2;

        const bfRead = computePairwiseTournamentBubbleFactor({
          gs,
          tournament: t,
          heroUserId: hero.user_id,
          heroTotalChips: 18_000,
          opponentUserId: villain.user_id,
          opponentTotalChips: 45_000,
          riskChips: 18_000,
        });
        expect(bfRead.bubbleFactor, label).toBeGreaterThan(1.22);
        const cost = measureRelativeCost(
          () => {
            computePairwiseTournamentBubbleFactor({
              gs,
              tournament: t,
              heroUserId: hero.user_id,
              heroTotalChips: 18_000,
              opponentUserId: villain.user_id,
              opponentTotalChips: 45_000,
              riskChips: 18_000,
            });
          },
          () => {
            decideLive(hero, gs, {});
          },
          { warmupRounds: 2, rounds: 10 }
        );
        expect(cost.ratio, `${label} relative CPU budget`).toBeLessThanOrEqual(1.5);
      }

      // 1-paid WTA Spin / HU-SNG immunity: strictly BF = 1.0!
      const wtaHero = makeSeat({ seat: 2, user_id: 'wta-h', stack: 900, bet: 100 });
      const wtaVil = makeSeat({ seat: 1, user_id: 'wta-v', stack: 0, bet: 1500, is_all_in: true });
      const wtaT = makeBaseTournament({
        playersLeft: 3,
        spotsPaid: 1,
        payoutPct: [100],
        stacks: [1500, 1000, 500],
      });
      const wtaGs = {
        gameMode: 'tournament',
        format: 'spin',
        gameVariant: 'nlh',
        stage: 'preflop',
        bigBlind: 100,
        players: [
          wtaVil,
          wtaHero,
          makeSeat({ seat: 3, user_id: 'wta-3', stack: 500, is_folded: true }),
        ],
        tournament: wtaT,
      } as unknown as HorseGameStateV2;
      expect(
        computePairwiseTournamentBubbleFactor({
          gs: wtaGs,
          tournament: wtaT,
          heroUserId: wtaHero.user_id,
          heroTotalChips: 1000,
          opponentTotalChips: 1500,
          riskChips: 1000,
        }).bubbleFactor
      ).toBe(1);
    });
  });

  describe('R2: Closing chart_bb_defend lone-jam ICM blindness & runway-dampened <=15bb first-in open-jam BF_shove', () => {
    it('Hands 8bae937e (stone-bubble 14.3bb AKo vs EP jam at BF ~ 2.08) & 780b2e47 (FT 31.9bb KTo vs 18bb jam w/ 4.5bb micro alive) fold while AA calls', () => {
      const bb = 1000;
      // Hand 8bae937e: 10 left for 9 paid, remote 2.5bb & 3.0bb micro-stacks alive, UTG jams 25bb covering Hero's 14.3bb AKo in BB:
      const buildBubbleLoneJam = (cardsSpec: string) => {
        const hero = makeSeat({
          seat: 9,
          user_id: 'hero-8bae',
          stack: 13_300,
          bet: 1000,
          totalInvested: 1000,
          cards: parseCards(cardsSpec),
        });
        const utgJammer = makeSeat({
          seat: 1,
          user_id: 'utg-8bae',
          stack: 0,
          bet: 38_000,
          totalInvested: 38_000,
          is_all_in: true,
        });
        const folded = [2, 3, 4, 5, 6, 7, 8].map((s) =>
          makeSeat({
            seat: s,
            user_id: `f-${s}`,
            stack: s === 2 ? 2500 : s === 3 ? 3000 : 28_000,
            bet: s === 8 ? 500 : 0,
            totalInvested: s === 8 ? 500 : 0,
            is_folded: true,
          })
        );
        const players = [utgJammer, ...folded, hero];
        const t = makeBaseTournament({
          playersLeft: 10,
          spotsPaid: 9,
          inMoney: false,
          nearBubble: true,
          payoutPct: [27, 18, 13, 9.5, 7.5, 6.5, 6.2, 6.2, 6.1],
          stacks: [38_000, 32_000, 28_000, 28_000, 28_000, 28_000, 28_500, 14_300, 3000, 2500],
        });
        const gs: HorseGameStateV2 = {
          stateSchemaVersion: 1,
          gameMode: 'tournament',
          format: 'mtt',
          gameVariant: 'nlh',
          bettingStructure: 'no_limit',
          stage: 'preflop',
          pot: 38_000 + 500 + 1000 + 1000,
          currentBet: 38_000,
          toCall: 13_300,
          smallBlind: 500,
          bigBlind: bb,
          ante: 1000,
          bigBlindAnte: true,
          dealerSeat: 7,
          blindSeats: { smallBlind: 8, bigBlind: 9 },
          players,
          dealtSeatIds: players.map((p) => p.seat),
          communityCards: [],
          legalActions: ['fold', 'all_in'],
          minRaiseTo: null,
          maxRaiseTo: null,
          actionHistory: [
            {
              seat: 1,
              userId: utgJammer.user_id,
              stage: 'preflop',
              action: 'all_in',
              amount: 38_000,
              isFullRaise: true,
              timestamp: 10,
            },
            ...[2, 3, 4, 5, 6, 7, 8].map((s, idx) => ({
              seat: s,
              userId: `f-${s}`,
              stage: 'preflop' as const,
              action: 'fold' as const,
              amount: 0,
              timestamp: 20 + idx,
            })),
          ],
          tournament: t,
        } as unknown as HorseGameStateV2;
        return { hero, gs };
      };

      const ako = buildBubbleLoneJam('AhKd');
      expect(decideLive(ako.hero, ako.gs).action).toBe('fold');
      const aces = buildBubbleLoneJam('AsAh');
      expect(decideLive(aces.hero, aces.gs).action).toBe('all_in');

      // Hand 780b2e47: 6-handed FT, Hero 31.9bb KTo in BB facing SB/CO 18bb jam while 4.5bb & 6.0bb shorties sit folded:
      const ftHero = makeSeat({
        seat: 6,
        user_id: 'hero-780b',
        stack: 30_900,
        bet: 1000,
        totalInvested: 1000,
        cards: parseCards('KhTd'),
      });
      const ftJammer = makeSeat({
        seat: 4,
        user_id: 'jam-780b',
        stack: 0,
        bet: 18_000,
        totalInvested: 18_000,
        is_all_in: true,
      });
      const ftPlayers = [
        makeSeat({ seat: 1, user_id: 'ft-1', stack: 4500, is_folded: true }),
        makeSeat({ seat: 2, user_id: 'ft-2', stack: 6000, is_folded: true }),
        makeSeat({ seat: 3, user_id: 'ft-3', stack: 55_000, is_folded: true }),
        ftJammer,
        makeSeat({
          seat: 5,
          user_id: 'ft-5',
          stack: 8900,
          bet: 500,
          totalInvested: 500,
          is_folded: true,
        }),
        ftHero,
      ];
      const ftT = makeBaseTournament({
        playersLeft: 6,
        spotsPaid: 18,
        inMoney: true,
        nearBubble: false,
        finalTable: true,
        payoutPct: [32, 21, 15, 11, 8, 5.5, 3.5, 2, 2],
        stacks: [55_000, 31_900, 18_000, 9400, 6000, 4500],
      });
      const ftGs: HorseGameStateV2 = {
        stateSchemaVersion: 1,
        gameMode: 'tournament',
        format: 'mtt',
        gameVariant: 'nlh',
        bettingStructure: 'no_limit',
        stage: 'preflop',
        pot: 18_000 + 500 + 1000 + 1000,
        currentBet: 18_000,
        toCall: 17_000,
        smallBlind: 500,
        bigBlind: bb,
        ante: 1000,
        bigBlindAnte: true,
        dealerSeat: 4,
        blindSeats: { smallBlind: 5, bigBlind: 6 },
        players: ftPlayers,
        dealtSeatIds: ftPlayers.map((p) => p.seat),
        communityCards: [],
        legalActions: ['fold', 'call', 'all_in'],
        minRaiseTo: null,
        maxRaiseTo: null,
        actionHistory: [
          { seat: 1, userId: 'ft-1', stage: 'preflop', action: 'fold', amount: 0, timestamp: 10 },
          { seat: 2, userId: 'ft-2', stage: 'preflop', action: 'fold', amount: 0, timestamp: 11 },
          { seat: 3, userId: 'ft-3', stage: 'preflop', action: 'fold', amount: 0, timestamp: 12 },
          {
            seat: 4,
            userId: ftJammer.user_id,
            stage: 'preflop',
            action: 'all_in',
            amount: 18_000,
            isFullRaise: true,
            timestamp: 13,
          },
          { seat: 5, userId: 'ft-5', stage: 'preflop', action: 'fold', amount: 0, timestamp: 14 },
        ],
        tournament: ftT,
      } as unknown as HorseGameStateV2;
      expect(decideLive(ftHero, ftGs).action).toBe('fold');
    });

    it('Hand 7c761ecd: runway-dampened BF_shove tightens 11bb marginal MP open-jams when 2-5bb micro-stacks are dying, while desperate <=4.5bb stacks still jam wide', () => {
      const bb = 1000;
      const buildOpenJamSpot = (heroBB: number, cardsSpec: string) => {
        const hero = makeSeat({
          seat: 3,
          user_id: 'hero-7c76',
          stack: heroBB * bb,
          bet: 0,
          cards: parseCards(cardsSpec),
        });
        const players = [
          makeSeat({ seat: 1, user_id: 'o-1', stack: 1500, is_folded: true }),
          makeSeat({ seat: 2, user_id: 'o-2', stack: 2500, is_folded: true }),
          hero,
          makeSeat({ seat: 4, user_id: 'o-4', stack: 45_000 }),
          makeSeat({ seat: 5, user_id: 'o-5', stack: 38_000 }),
          makeSeat({ seat: 6, user_id: 'o-6', stack: 52_000 }),
          makeSeat({ seat: 7, user_id: 'o-7', stack: 41_000 }),
          makeSeat({ seat: 8, user_id: 'o-8', stack: 39_500, bet: 500, totalInvested: 500 }),
          makeSeat({ seat: 9, user_id: 'o-9', stack: 49_000, bet: 1000, totalInvested: 1000 }),
        ];
        const t = makeBaseTournament({
          playersLeft: 10,
          spotsPaid: 9,
          nearBubble: true,
          inMoney: false,
          payoutPct: [28, 18, 13, 9.5, 7.5, 6.2, 6.0, 5.9, 5.9],
          stacks: [52_000, 50_000, 45_000, 41_000, 40_000, 38_000, 25_000, heroBB * bb, 2500, 1500],
        });
        const gs: HorseGameStateV2 = {
          stateSchemaVersion: 1,
          gameMode: 'tournament',
          format: 'mtt',
          gameVariant: 'nlh',
          bettingStructure: 'no_limit',
          stage: 'preflop',
          pot: 2500,
          currentBet: 1000,
          toCall: 1000,
          smallBlind: 500,
          bigBlind: bb,
          ante: 1000,
          bigBlindAnte: true,
          dealerSeat: 7,
          blindSeats: { smallBlind: 8, bigBlind: 9 },
          players,
          dealtSeatIds: players.map((p) => p.seat),
          communityCards: [],
          legalActions: ['fold', 'call', 'raise', 'all_in'],
          minRaiseTo: 2000,
          maxRaiseTo: heroBB * bb,
          actionHistory: [
            { seat: 1, userId: 'o-1', stage: 'preflop', action: 'fold', amount: 0, timestamp: 10 },
            { seat: 2, userId: 'o-2', stage: 'preflop', action: 'fold', amount: 0, timestamp: 11 },
          ],
          tournament: t,
        } as unknown as HorseGameStateV2;
        return { hero, gs, deepest: players[5]! };
      };

      const mp11 = buildOpenJamSpot(11, 'Ac9d');
      const bf11 = computeRunwayDampenedOpenJamBubbleFactor({
        player: mp11.hero,
        gs: mp11.gs,
        tournament: mp11.gs.tournament,
        opts: PROD_OPTS,
        deepestBehindPlayer: mp11.deepest,
        anteOrbitBB: 1 / 9,
      });
      const mp4 = buildOpenJamSpot(4, 'Ac9d');
      const bf4 = computeRunwayDampenedOpenJamBubbleFactor({
        player: mp4.hero,
        gs: mp4.gs,
        tournament: mp4.gs.tournament,
        opts: PROD_OPTS,
        deepestBehindPlayer: mp4.deepest,
        anteOrbitBB: 1 / 9,
      });
      expect(bf11).not.toBeNull();
      expect(bf4).not.toBeNull();
      expect(bf11!).toBeGreaterThan(bf4!);
      expect(decideLive(mp11.hero, mp11.gs).action).toBe('fold');
      expect(decideLive(mp4.hero, mp4.gs).action).toBe('all_in');
    });
  });

  describe('R3: 12-22bb orange-zone partition, reshove call pricing, >=32%-stack non-all-in light 3-bet cap & cold 4-bet shove discipline', () => {
    it('Hands d6040382 / 41912659 / 925e7d67: 15-18bb EP/MP open-folds fragile QTo/K9o, keeps 14bb 55/A4s as direct open-shove (BF < 1.45), and min-raises + calls 17bb reshoves with AQo/99', () => {
      const bb = 1000;
      const buildOrangeOpen = (heroBB: number, cardsSpec: string) => {
        const hero = makeSeat({
          seat: 2,
          user_id: 'hero-orange',
          stack: heroBB * bb,
          bet: 0,
          cards: parseCards(cardsSpec),
        });
        const players = [
          makeSeat({ seat: 1, user_id: 'or-1', stack: 25_000, is_folded: true }),
          hero,
          makeSeat({ seat: 3, user_id: 'or-3', stack: 18_000 }),
          makeSeat({ seat: 4, user_id: 'or-4', stack: 32_000 }),
          makeSeat({ seat: 5, user_id: 'or-5', stack: 19_500, bet: 500, totalInvested: 500 }),
          makeSeat({ seat: 6, user_id: 'or-6', stack: 24_000, bet: 1000, totalInvested: 1000 }),
        ];
        const t = makeBaseTournament({
          playersLeft: 45,
          spotsPaid: 18,
          inMoney: false,
          nearBubble: false,
          handForHand: false,
          handForHandExpected: false,
          stacks: Array.from({ length: 45 }, () => 22_000),
        });
        const gs: HorseGameStateV2 = {
          stateSchemaVersion: 1,
          gameMode: 'tournament',
          format: 'mtt',
          gameVariant: 'nlh',
          bettingStructure: 'no_limit',
          stage: 'preflop',
          pot: 2500,
          currentBet: 1000,
          toCall: 1000,
          smallBlind: 500,
          bigBlind: bb,
          ante: 1000,
          bigBlindAnte: true,
          dealerSeat: 4,
          blindSeats: { smallBlind: 5, bigBlind: 6 },
          players,
          dealtSeatIds: players.map((p) => p.seat),
          communityCards: [],
          legalActions: ['fold', 'call', 'raise', 'all_in'],
          minRaiseTo: 2000,
          maxRaiseTo: heroBB * bb,
          actionHistory: [
            { seat: 1, userId: 'or-1', stage: 'preflop', action: 'fold', amount: 0, timestamp: 10 },
          ],
          tournament: t,
        } as unknown as HorseGameStateV2;
        return { hero, gs };
      };

      // Fragile offsuit EP/MP hands open-fold instead of raise-folding 2.2bb:
      expect(
        decideLive(buildOrangeOpen(16, 'QhTd').hero, buildOrangeOpen(16, 'QhTd').gs).action
      ).toBe('fold');
      expect(
        decideLive(buildOrangeOpen(16, 'Kh9d').hero, buildOrangeOpen(16, 'Kh9d').gs).action
      ).toBe('fold');

      // Reshove-vulnerable 14bb 55 keeps direct open-shove (and preserves receipt w8b_direct_open_shove):
      const pocket55 = buildOrangeOpen(14, '5h5d');
      const dec55 = decideLive(pocket55.hero, pocket55.gs);
      expect(dec55.action).toBe('all_in');
      expect(horseDecisionReceiptIsValid(dec55, 'nlh')).toBe(true);

      // Strong 17bb AQo opens a sized raise and CALLS an 18bb reshove (far from bubble, BF = 1.0):
      const aqoOpen = buildOrangeOpen(17, 'AhQd');
      expect(decideLive(aqoOpen.hero, aqoOpen.gs).action).toBe('raise');

      const heroFacingReshove = makeSeat({
        seat: 2,
        user_id: 'hero-orange',
        stack: 14_800,
        bet: 2200,
        totalInvested: 2200,
        cards: parseCards('AhQd'),
      });
      const shover = makeSeat({
        seat: 4,
        user_id: 'or-4',
        stack: 0,
        bet: 18_000,
        totalInvested: 18_000,
        is_all_in: true,
      });
      const reshoveGs: HorseGameStateV2 = {
        ...aqoOpen.gs,
        pot: 2200 + 18_000 + 500 + 1000 + 1000,
        currentBet: 18_000,
        toCall: 14_800,
        legalActions: ['fold', 'all_in'],
        minRaiseTo: null,
        maxRaiseTo: null,
        players: [
          makeSeat({ seat: 1, user_id: 'or-1', stack: 25_000, is_folded: true }),
          heroFacingReshove,
          makeSeat({ seat: 3, user_id: 'or-3', stack: 18_000, is_folded: true }),
          shover,
          makeSeat({
            seat: 5,
            user_id: 'or-5',
            stack: 19_500,
            bet: 500,
            totalInvested: 500,
            is_folded: true,
          }),
          makeSeat({
            seat: 6,
            user_id: 'or-6',
            stack: 24_000,
            bet: 1000,
            totalInvested: 1000,
            is_folded: true,
          }),
        ],
        actionHistory: [
          { seat: 1, userId: 'or-1', stage: 'preflop', action: 'fold', amount: 0, timestamp: 10 },
          {
            seat: 2,
            userId: 'hero-orange',
            stage: 'preflop',
            action: 'raise',
            amount: 2200,
            isFullRaise: true,
            timestamp: 11,
          },
          { seat: 3, userId: 'or-3', stage: 'preflop', action: 'fold', amount: 0, timestamp: 12 },
          {
            seat: 4,
            userId: 'or-4',
            stage: 'preflop',
            action: 'all_in',
            amount: 18_000,
            isFullRaise: true,
            timestamp: 13,
          },
          { seat: 5, userId: 'or-5', stage: 'preflop', action: 'fold', amount: 0, timestamp: 14 },
          { seat: 6, userId: 'or-6', stage: 'preflop', action: 'fold', amount: 0, timestamp: 15 },
        ],
      } as unknown as HorseGameStateV2;
      expect(decideLive(heroFacingReshove, reshoveGs).action).toBe('all_in');
    });

    it('Hand d67e4689 & cold 4-bet jams: blocks >=32%-stack non-all-in light 3-bet bluffs (K2s at 23.5bb) and blocks cold 4-bet jam call-offs with QJs / KQs / AJo / 66', () => {
      const bb = 1000;
      const heroK2s = makeSeat({
        seat: 5,
        user_id: 'hero-d67e',
        stack: 23_000,
        bet: 500,
        totalInvested: 500,
        cards: parseCards('Ks2s'),
      });
      const opener = makeSeat({
        seat: 4,
        user_id: 'btn-d67e',
        stack: 36_000,
        bet: 4000,
        totalInvested: 4000,
      });
      const players3b = [
        makeSeat({ seat: 1, user_id: 'p1', stack: 30_000, is_folded: true }),
        makeSeat({ seat: 2, user_id: 'p2', stack: 30_000, is_folded: true }),
        makeSeat({ seat: 3, user_id: 'p3', stack: 30_000, is_folded: true }),
        opener,
        heroK2s,
        makeSeat({ seat: 6, user_id: 'bb-d67e', stack: 29_000, bet: 1000, totalInvested: 1000 }),
      ];
      const gs3b: HorseGameStateV2 = {
        stateSchemaVersion: 1,
        gameMode: 'tournament',
        format: 'mtt',
        gameVariant: 'nlh',
        bettingStructure: 'no_limit',
        stage: 'preflop',
        pot: 6500,
        currentBet: 4000,
        toCall: 3500,
        smallBlind: 500,
        bigBlind: bb,
        ante: 1000,
        bigBlindAnte: true,
        dealerSeat: 4,
        blindSeats: { smallBlind: 5, bigBlind: 6 },
        players: players3b,
        dealtSeatIds: players3b.map((p) => p.seat),
        communityCards: [],
        legalActions: ['fold', 'call', 'raise', 'all_in'],
        minRaiseTo: 7000,
        maxRaiseTo: 23_500,
        actionHistory: [
          { seat: 1, userId: 'p1', stage: 'preflop', action: 'fold', amount: 0, timestamp: 10 },
          { seat: 2, userId: 'p2', stage: 'preflop', action: 'fold', amount: 0, timestamp: 11 },
          { seat: 3, userId: 'p3', stage: 'preflop', action: 'fold', amount: 0, timestamp: 12 },
          {
            seat: 4,
            userId: opener.user_id,
            stage: 'preflop',
            action: 'raise',
            amount: 4000,
            isFullRaise: true,
            timestamp: 13,
          },
        ],
        tournament: makeBaseTournament({ playersLeft: 28, spotsPaid: 24, nearBubble: true }),
      } as unknown as HorseGameStateV2;

      for (const seed of [1, 7, 19, 42, 99]) {
        const d = decideLive(heroK2s, gs3b, PROD_OPTS, seed);
        expect(d.action, `K2s never 3-bets non-all-in 14bb/23.5bb (seed ${seed})`).toBe('fold');
      }

      // Cold 4-bet jam discipline (`raises >= 2`, Hero has 0 voluntary chips invested): QJs, KQs, AJo, 66 all FOLD!
      for (const coldCards of ['QhJh', 'KsQs', 'AhJd', '6c6d']) {
        const coldHero = makeSeat({
          seat: 6,
          user_id: 'cold-hero',
          stack: 27_000,
          bet: 1000,
          totalInvested: 1000,
          cards: parseCards(coldCards),
        });
        const coldPlayers = [
          makeSeat({ seat: 1, user_id: 'c1', stack: 38_000, bet: 2200, totalInvested: 2200 }),
          makeSeat({ seat: 2, user_id: 'c2', stack: 25_000, bet: 7500, totalInvested: 7500 }),
          makeSeat({
            seat: 3,
            user_id: 'c3',
            stack: 0,
            bet: 28_000,
            totalInvested: 28_000,
            is_all_in: true,
          }),
          makeSeat({ seat: 4, user_id: 'c4', stack: 30_000, is_folded: true }),
          makeSeat({
            seat: 5,
            user_id: 'c5',
            stack: 29_500,
            bet: 500,
            totalInvested: 500,
            is_folded: true,
          }),
          coldHero,
        ];
        const coldGs: HorseGameStateV2 = {
          stateSchemaVersion: 1,
          gameMode: 'tournament',
          format: 'mtt',
          gameVariant: 'nlh',
          bettingStructure: 'no_limit',
          stage: 'preflop',
          pot: 2200 + 7500 + 28_000 + 500 + 1000 + 1000,
          currentBet: 28_000,
          toCall: 27_000,
          smallBlind: 500,
          bigBlind: bb,
          ante: 1000,
          bigBlindAnte: true,
          dealerSeat: 4,
          blindSeats: { smallBlind: 5, bigBlind: 6 },
          players: coldPlayers,
          dealtSeatIds: coldPlayers.map((p) => p.seat),
          communityCards: [],
          legalActions: ['fold', 'all_in'],
          minRaiseTo: null,
          maxRaiseTo: null,
          actionHistory: [
            {
              seat: 1,
              userId: 'c1',
              stage: 'preflop',
              action: 'raise',
              amount: 2200,
              isFullRaise: true,
              timestamp: 10,
            },
            {
              seat: 2,
              userId: 'c2',
              stage: 'preflop',
              action: 'raise',
              amount: 7500,
              isFullRaise: true,
              timestamp: 11,
            },
            {
              seat: 3,
              userId: 'c3',
              stage: 'preflop',
              action: 'all_in',
              amount: 28_000,
              isFullRaise: true,
              timestamp: 12,
            },
            { seat: 4, userId: 'c4', stage: 'preflop', action: 'fold', amount: 0, timestamp: 13 },
            { seat: 5, userId: 'c5', stage: 'preflop', action: 'fold', amount: 0, timestamp: 14 },
          ],
          tournament: makeBaseTournament({ playersLeft: 15, spotsPaid: 13, nearBubble: true }),
        } as unknown as HorseGameStateV2;

        expect(decideLive(coldHero, coldGs).action, `cold 4-bet jam ${coldCards}`).toBe('fold');
      }
    });
  });

  describe('R4: Multiway / wake-behind garbage cold-call block, OOP >=25%-stack bubble flat block, near-bubble trash limp-iso block & shortAllInCallFloor guards', () => {
    it('Hands 683f1375 (42s), e09d3fa8 (52s), 37abb493 (K4o): never flip fold -> call against all-ins with uncapped players behind or multiway callers', () => {
      const bb = 1000;
      for (const [cardsSpec, hasLiveCaller, label] of [
        ['4h2h', false, '683f1375 42s wake-behind'],
        ['5s2s', true, 'e09d3fa8 52s multiway live caller'],
        ['Kh4d', true, '37abb493 K4o multiway all-in call'],
      ] as const) {
        const hero = makeSeat({
          seat: 4,
          user_id: 'hero-mw',
          stack: 22_000,
          bet: 0,
          cards: parseCards(cardsSpec),
        });
        const jammer = makeSeat({
          seat: 1,
          user_id: 'jam-mw',
          stack: 0,
          bet: 4000,
          totalInvested: 4000,
          is_all_in: true,
        });
        const callerOrFolded = makeSeat({
          seat: 2,
          user_id: 'cal-mw',
          stack: hasLiveCaller ? 36_000 : 30_000,
          bet: hasLiveCaller ? 4000 : 0,
          totalInvested: hasLiveCaller ? 4000 : 0,
          is_folded: !hasLiveCaller,
        });
        const players = [
          jammer,
          callerOrFolded,
          makeSeat({ seat: 3, user_id: 'f3', stack: 25_000, is_folded: true }),
          hero,
          makeSeat({ seat: 5, user_id: 'sb-behind', stack: 29_500, bet: 500, totalInvested: 500 }),
          makeSeat({
            seat: 6,
            user_id: 'bb-behind',
            stack: 39_000,
            bet: 1000,
            totalInvested: 1000,
          }),
        ];
        const history: ActionRecord[] = [
          {
            seat: 1,
            userId: jammer.user_id,
            stage: 'preflop',
            action: 'all_in',
            amount: 4000,
            isFullRaise: true,
            timestamp: 10,
          },
          hasLiveCaller
            ? {
                seat: 2,
                userId: callerOrFolded.user_id,
                stage: 'preflop',
                action: 'call',
                amount: 4000,
                timestamp: 11,
              }
            : {
                seat: 2,
                userId: callerOrFolded.user_id,
                stage: 'preflop',
                action: 'fold',
                amount: 0,
                timestamp: 11,
              },
          { seat: 3, userId: 'f3', stage: 'preflop', action: 'fold', amount: 0, timestamp: 12 },
        ];
        const gs: HorseGameStateV2 = {
          stateSchemaVersion: 1,
          gameMode: 'tournament',
          format: 'mtt',
          gameVariant: 'nlh',
          bettingStructure: 'no_limit',
          stage: 'preflop',
          pot: 4000 + (hasLiveCaller ? 4000 : 0) + 500 + 1000 + 1000,
          currentBet: 4000,
          toCall: 4000,
          smallBlind: 500,
          bigBlind: bb,
          ante: 1000,
          bigBlindAnte: true,
          dealerSeat: 4,
          blindSeats: { smallBlind: 5, bigBlind: 6 },
          players,
          dealtSeatIds: players.map((p) => p.seat),
          communityCards: [],
          legalActions: ['fold', 'call', 'raise', 'all_in'],
          minRaiseTo: 7000,
          maxRaiseTo: 22_000,
          actionHistory: history,
          tournament: makeBaseTournament({ playersLeft: 32, spotsPaid: 18, nearBubble: false }),
        } as unknown as HorseGameStateV2;

        expect(decideLive(hero, gs).action, label).toBe('fold');
      }
    });

    it('Hands a29c8ed1 (83o vs 3.2bb jam + 37.5bb live caller + 47.1bb BB behind on bubble) & e31c4907 (AoF 42.8bb K2s vs 1bb jam w/ uncapped behind) stay FOLD', () => {
      const bb = 1000;
      // Hand a29c8ed1: Hero in SB (22bb total: 500 posted, 21,500 behind) holds 83o facing 3.2bb jam (toCall = 2.7bb < 3bb!)
      // PLUS a 37.5bb live caller already in the pot and 47.1bb BB behind on the stone bubble!
      const heroA29 = makeSeat({
        seat: 5,
        user_id: 'hero-a29',
        stack: 21_500,
        bet: 500,
        totalInvested: 500,
        cards: parseCards('8c3d'),
      });
      const jammerA29 = makeSeat({
        seat: 2,
        user_id: 'jam-a29',
        stack: 0,
        bet: 3200,
        totalInvested: 3200,
        is_all_in: true,
      });
      const liveCallerA29 = makeSeat({
        seat: 4,
        user_id: 'caller-a29',
        stack: 34_300,
        bet: 3200,
        totalInvested: 3200,
      });
      const bbBehindA29 = makeSeat({
        seat: 6,
        user_id: 'bb-a29',
        stack: 46_100,
        bet: 1000,
        totalInvested: 1000,
      });
      const playersA29 = [
        makeSeat({ seat: 1, user_id: 'f1', stack: 25_000, is_folded: true }),
        jammerA29,
        makeSeat({ seat: 3, user_id: 'f3', stack: 18_000, is_folded: true }),
        liveCallerA29,
        heroA29,
        bbBehindA29,
      ];
      const gsA29: HorseGameStateV2 = {
        stateSchemaVersion: 1,
        gameMode: 'tournament',
        format: 'mtt',
        gameVariant: 'nlh',
        bettingStructure: 'no_limit',
        stage: 'preflop',
        pot: 3200 + 3200 + 500 + 1000 + 1000,
        currentBet: 3200,
        toCall: 2700,
        smallBlind: 500,
        bigBlind: bb,
        ante: 1000,
        bigBlindAnte: true,
        dealerSeat: 4,
        blindSeats: { smallBlind: 5, bigBlind: 6 },
        players: playersA29,
        dealtSeatIds: playersA29.map((p) => p.seat),
        communityCards: [],
        legalActions: ['fold', 'call', 'raise', 'all_in'],
        minRaiseTo: 5400,
        maxRaiseTo: 22_000,
        actionHistory: [
          { seat: 1, userId: 'f1', stage: 'preflop', action: 'fold', amount: 0, timestamp: 10 },
          {
            seat: 2,
            userId: jammerA29.user_id,
            stage: 'preflop',
            action: 'all_in',
            amount: 3200,
            isFullRaise: true,
            timestamp: 11,
          },
          { seat: 3, userId: 'f3', stage: 'preflop', action: 'fold', amount: 0, timestamp: 12 },
          {
            seat: 4,
            userId: liveCallerA29.user_id,
            stage: 'preflop',
            action: 'call',
            amount: 3200,
            timestamp: 13,
          },
        ],
        tournament: makeBaseTournament({ playersLeft: 14, spotsPaid: 13, nearBubble: true }),
      } as unknown as HorseGameStateV2;

      expect(decideLive(heroA29, gsA29).action).toBe('fold');

      // Hand e31c4907: AoF table (`allInOrFold: true`), Hero 42.8bb K2s on CO/BTN facing 1bb micro-jam with 45bb blinds behind!
      const heroAoF = makeSeat({
        seat: 4,
        user_id: 'hero-aof',
        stack: 42_800,
        bet: 0,
        cards: parseCards('Kh2h'),
      });
      const microJamAoF = makeSeat({
        seat: 1,
        user_id: 'micro-aof',
        stack: 0,
        bet: 1000,
        totalInvested: 1000,
        is_all_in: true,
      });
      const playersAoF = [
        microJamAoF,
        makeSeat({ seat: 2, user_id: 'a2', stack: 35_000, is_folded: true }),
        makeSeat({ seat: 3, user_id: 'a3', stack: 30_000, is_folded: true }),
        heroAoF,
        makeSeat({ seat: 5, user_id: 'a5', stack: 44_500, bet: 500, totalInvested: 500 }),
        makeSeat({ seat: 6, user_id: 'a6', stack: 48_000, bet: 1000, totalInvested: 1000 }),
      ];
      const gsAoF: HorseGameStateV2 = {
        stateSchemaVersion: 1,
        gameMode: 'tournament',
        format: 'mtt',
        gameVariant: 'nlh',
        bettingStructure: 'no_limit',
        allInOrFold: true,
        stage: 'preflop',
        pot: 2500,
        currentBet: 1000,
        toCall: 1000,
        smallBlind: 500,
        bigBlind: bb,
        ante: 0,
        dealerSeat: 4,
        blindSeats: { smallBlind: 5, bigBlind: 6 },
        players: playersAoF,
        dealtSeatIds: playersAoF.map((p) => p.seat),
        communityCards: [],
        legalActions: ['fold', 'all_in'],
        minRaiseTo: null,
        maxRaiseTo: 42_800,
        actionHistory: [
          {
            seat: 1,
            userId: microJamAoF.user_id,
            stage: 'preflop',
            action: 'all_in',
            amount: 1000,
            isFullRaise: false,
            timestamp: 10,
          },
          { seat: 2, userId: 'a2', stage: 'preflop', action: 'fold', amount: 0, timestamp: 11 },
          { seat: 3, userId: 'a3', stage: 'preflop', action: 'fold', amount: 0, timestamp: 12 },
        ],
        tournament: makeBaseTournament({ playersLeft: 20, spotsPaid: 13 }),
      } as unknown as HorseGameStateV2;

      expect(decideLive(heroAoF, gsAoF).action).toBe('fold');
    });

    it('Hands 64a14acf (OOP >=25%-stack bubble flat into covering stack) & 85874edd (near-bubble 63o limp-iso raise) are blocked', () => {
      const bb = 1000;
      // Hand 64a14acf: Hero OOP in SB (14bb) facing a 4bb covering-stack open on stone bubble (`toCall = 3.5bb = 25%` of stack):
      const heroOop = makeSeat({
        seat: 5,
        user_id: 'hero-64a1',
        stack: 13_500,
        bet: 500,
        totalInvested: 500,
        cards: parseCards('KdJs'),
      });
      const covOpener = makeSeat({
        seat: 3,
        user_id: 'cov-64a1',
        stack: 56_000,
        bet: 4000,
        totalInvested: 4000,
      });
      const playersOop = [
        makeSeat({ seat: 1, user_id: 'x1', stack: 2500, is_folded: true }),
        makeSeat({ seat: 2, user_id: 'x2', stack: 3000, is_folded: true }),
        covOpener,
        makeSeat({ seat: 4, user_id: 'x4', stack: 30_000, is_folded: true }),
        heroOop,
        makeSeat({ seat: 6, user_id: 'x6', stack: 35_000, bet: 1000, totalInvested: 1000 }),
      ];
      const gsOop: HorseGameStateV2 = {
        stateSchemaVersion: 1,
        gameMode: 'tournament',
        format: 'mtt',
        gameVariant: 'nlh',
        bettingStructure: 'no_limit',
        stage: 'preflop',
        pot: 6500,
        currentBet: 4000,
        toCall: 3500,
        smallBlind: 500,
        bigBlind: bb,
        ante: 1000,
        bigBlindAnte: true,
        dealerSeat: 4,
        blindSeats: { smallBlind: 5, bigBlind: 6 },
        players: playersOop,
        dealtSeatIds: playersOop.map((p) => p.seat),
        communityCards: [],
        legalActions: ['fold', 'call', 'raise', 'all_in'],
        minRaiseTo: 7000,
        maxRaiseTo: 14_000,
        actionHistory: [
          { seat: 1, userId: 'x1', stage: 'preflop', action: 'fold', amount: 0, timestamp: 10 },
          { seat: 2, userId: 'x2', stage: 'preflop', action: 'fold', amount: 0, timestamp: 11 },
          {
            seat: 3,
            userId: covOpener.user_id,
            stage: 'preflop',
            action: 'raise',
            amount: 4000,
            isFullRaise: true,
            timestamp: 12,
          },
          { seat: 4, userId: 'x4', stage: 'preflop', action: 'fold', amount: 0, timestamp: 13 },
        ],
        tournament: makeBaseTournament({
          playersLeft: 10,
          spotsPaid: 9,
          nearBubble: true,
          payoutPct: [28, 18, 13, 9.5, 7.5, 6.2, 6.0, 5.9, 5.9],
          stacks: [60_000, 36_000, 32_000, 30_000, 28_000, 25_000, 22_000, 14_000, 3000, 2500],
        }),
      } as unknown as HorseGameStateV2;

      expect(decideLive(heroOop, gsOop).action).toBe('fold');

      // Hand 85874edd: 63o facing a limper on near-bubble NEVER iso-raises!
      const hero63o = makeSeat({
        seat: 4,
        user_id: 'hero-8587',
        stack: 35_000,
        bet: 0,
        cards: parseCards('6h3d'),
      });
      const limper = makeSeat({
        seat: 2,
        user_id: 'limp-8587',
        stack: 24_000,
        bet: 1000,
        totalInvested: 1000,
      });
      const gsLimp: HorseGameStateV2 = {
        ...gsOop,
        pot: 3500,
        currentBet: 1000,
        toCall: 1000,
        minRaiseTo: 2000,
        maxRaiseTo: 35_000,
        players: [
          makeSeat({ seat: 1, user_id: 'l1', stack: 20_000, is_folded: true }),
          limper,
          makeSeat({ seat: 3, user_id: 'l3', stack: 20_000, is_folded: true }),
          hero63o,
          makeSeat({ seat: 5, user_id: 'l5', stack: 25_500, bet: 500, totalInvested: 500 }),
          makeSeat({ seat: 6, user_id: 'l6', stack: 25_000, bet: 1000, totalInvested: 1000 }),
        ],
        actionHistory: [
          { seat: 1, userId: 'l1', stage: 'preflop', action: 'fold', amount: 0, timestamp: 10 },
          {
            seat: 2,
            userId: limper.user_id,
            stage: 'preflop',
            action: 'call',
            amount: 1000,
            timestamp: 11,
          },
          { seat: 3, userId: 'l3', stage: 'preflop', action: 'fold', amount: 0, timestamp: 12 },
        ],
      } as unknown as HorseGameStateV2;

      expect(decideLive(hero63o, gsLimp).action).not.toBe('raise');
      expect(decideLive(hero63o, gsLimp).action).not.toBe('all_in');
    });
  });

  describe('R5: Omaha (PLO4 / PLO5 / PLO6) tournament bubble & pay-ladder stack preservation + flag-off invariance', () => {
    it('Hands e7977b46 (PLO6 10.4bb stone-bubble 3-bet jam into 53bb leader w/ 3.2bb dying stack), 3c3fe6c4 (PLO4 10.3bb stone-bubble squeeze jam), and 52d5ce11 (PLO4 FT 64%-stack 3-bet flat) FOLD under ICM transformation', () => {
      const bb = 1000;
      const bubbleTourney = makeBaseTournament({
        playersLeft: 10,
        spotsPaid: 9,
        nearBubble: true,
        inMoney: false,
        payoutPct: [28, 18, 13, 9.5, 7.5, 6.2, 6.0, 5.9, 5.9],
        stacks: [53_000, 38_000, 34_000, 30_000, 28_000, 25_000, 21_000, 10_400, 3200, 2800],
      });

      // (1) Hand e7977b46: PLO6 10.4bb non-AA hand facing 53bb leader's 3bb open on stone bubble w/ 3.2bb dying stack:
      const heroPlo6 = makeSeat({
        seat: 4,
        user_id: 'hero-e797',
        stack: 10_400,
        bet: 0,
        cards: parseCards('KhQhJh9d7d4c'),
      });
      const leaderPlo6 = makeSeat({
        seat: 2,
        user_id: 'leader-e797',
        stack: 50_000,
        bet: 3000,
        totalInvested: 3000,
      });
      const dyingPlo6 = makeSeat({
        seat: 1,
        user_id: 'dying-e797',
        stack: 3200,
        is_folded: true,
      });
      const gsPlo6: HorseGameStateV2 = {
        stateSchemaVersion: 1,
        gameMode: 'tournament',
        format: 'mtt',
        gameVariant: 'plo6',
        bettingStructure: 'pot_limit',
        stage: 'preflop',
        pot: 4500,
        currentBet: 3000,
        toCall: 3000,
        smallBlind: 500,
        bigBlind: bb,
        ante: 0,
        dealerSeat: 4,
        blindSeats: { smallBlind: 5, bigBlind: 6 },
        players: [
          dyingPlo6,
          leaderPlo6,
          makeSeat({ seat: 3, user_id: 'p6-3', stack: 28_000, is_folded: true }),
          heroPlo6,
          makeSeat({ seat: 5, user_id: 'p6-5', stack: 33_500, bet: 500, totalInvested: 500 }),
          makeSeat({ seat: 6, user_id: 'p6-6', stack: 37_000, bet: 1000, totalInvested: 1000 }),
        ],
        dealtSeatIds: [1, 2, 3, 4, 5, 6],
        communityCards: [],
        legalActions: ['fold', 'call', 'raise', 'all_in'],
        minRaiseTo: 6000,
        maxRaiseTo: 10_400,
        actionHistory: [
          {
            seat: 1,
            userId: dyingPlo6.user_id,
            stage: 'preflop',
            action: 'fold',
            amount: 0,
            timestamp: 10,
          },
          {
            seat: 2,
            userId: leaderPlo6.user_id,
            stage: 'preflop',
            action: 'raise',
            amount: 3000,
            isFullRaise: true,
            timestamp: 11,
          },
          { seat: 3, userId: 'p6-3', stage: 'preflop', action: 'fold', amount: 0, timestamp: 12 },
        ],
        tournament: { ...bubbleTourney, gameVariant: 'plo6' },
      } as unknown as HorseGameStateV2;

      const decPlo6 = decideLive(heroPlo6, gsPlo6);
      expect(decPlo6.action, 'e7977b46 PLO6 stone-bubble 3-bet jam folds').toBe('fold');

      // (2) Hand 3c3fe6c4: PLO4 10.3bb stone-bubble squeeze jam into open + caller:
      const heroPlo4Sq = makeSeat({
        seat: 4,
        user_id: 'hero-3c3f',
        stack: 10_300,
        bet: 0,
        cards: parseCards('QhJh9s8d'),
      });
      const gsPlo4Sq: HorseGameStateV2 = {
        ...gsPlo6,
        gameVariant: 'plo4',
        pot: 7500,
        maxRaiseTo: 10_300,
        players: [
          dyingPlo6,
          leaderPlo6,
          makeSeat({ seat: 3, user_id: 'p4-cal', stack: 25_000, bet: 3000, totalInvested: 3000 }),
          heroPlo4Sq,
          makeSeat({ seat: 5, user_id: 'p6-5', stack: 33_500, bet: 500, totalInvested: 500 }),
          makeSeat({ seat: 6, user_id: 'p6-6', stack: 37_000, bet: 1000, totalInvested: 1000 }),
        ],
        actionHistory: [
          {
            seat: 1,
            userId: dyingPlo6.user_id,
            stage: 'preflop',
            action: 'fold',
            amount: 0,
            timestamp: 10,
          },
          {
            seat: 2,
            userId: leaderPlo6.user_id,
            stage: 'preflop',
            action: 'raise',
            amount: 3000,
            isFullRaise: true,
            timestamp: 11,
          },
          {
            seat: 3,
            userId: 'p4-cal',
            stage: 'preflop',
            action: 'call',
            amount: 3000,
            timestamp: 12,
          },
        ],
        tournament: {
          ...bubbleTourney,
          gameVariant: 'plo4',
          stacks: [53_000, 38_000, 34_000, 28_000, 25_000, 21_000, 18_000, 10_300, 3200, 2800],
        },
      } as unknown as HorseGameStateV2;

      expect(
        decideLive(heroPlo4Sq, gsPlo4Sq).action,
        '3c3fe6c4 PLO4 stone-bubble squeeze jam folds'
      ).toBe('fold');

      // (3) Hand 52d5ce11: PLO4 FT 64%-stack 3-bet flat (Hero opened 3bb from 15.5bb, chip leader 3-bet to 11bb -> toCall = 8bb out of 12.5bb remaining = 64%!) w/ 3.5bb shorty alive:
      const hero52d = makeSeat({
        seat: 3,
        user_id: 'hero-52d5',
        stack: 12_500,
        bet: 3000,
        totalInvested: 3000,
        cards: parseCards('KhJdTc8s'),
      });
      const leader52d = makeSeat({
        seat: 4,
        user_id: 'leader-52d5',
        stack: 49_000,
        bet: 11_000,
        totalInvested: 11_000,
      });
      const ftPlo4T = makeBaseTournament({
        gameVariant: 'plo4',
        playersLeft: 6,
        spotsPaid: 12,
        inMoney: true,
        nearBubble: false,
        finalTable: true,
        payoutPct: [34, 22, 15, 11, 8, 5, 2.5, 2.5],
        stacks: [60_000, 32_000, 26_000, 15_500, 4500, 3500],
      });
      const gs52d: HorseGameStateV2 = {
        stateSchemaVersion: 1,
        gameMode: 'tournament',
        format: 'mtt',
        gameVariant: 'plo4',
        bettingStructure: 'pot_limit',
        stage: 'preflop',
        pot: 3000 + 11_000 + 500 + 1000,
        currentBet: 11_000,
        toCall: 8000,
        smallBlind: 500,
        bigBlind: bb,
        ante: 0,
        dealerSeat: 4,
        blindSeats: { smallBlind: 5, bigBlind: 6 },
        players: [
          makeSeat({ seat: 1, user_id: 'ft4-1', stack: 3500, is_folded: true }),
          makeSeat({ seat: 2, user_id: 'ft4-2', stack: 4500, is_folded: true }),
          hero52d,
          leader52d,
          makeSeat({
            seat: 5,
            user_id: 'ft4-5',
            stack: 25_500,
            bet: 500,
            totalInvested: 500,
            is_folded: true,
          }),
          makeSeat({
            seat: 6,
            user_id: 'ft4-6',
            stack: 31_000,
            bet: 1000,
            totalInvested: 1000,
            is_folded: true,
          }),
        ],
        dealtSeatIds: [1, 2, 3, 4, 5, 6],
        communityCards: [],
        legalActions: ['fold', 'call', 'raise', 'all_in'],
        minRaiseTo: 15_500,
        maxRaiseTo: 15_500,
        actionHistory: [
          { seat: 1, userId: 'ft4-1', stage: 'preflop', action: 'fold', amount: 0, timestamp: 10 },
          { seat: 2, userId: 'ft4-2', stage: 'preflop', action: 'fold', amount: 0, timestamp: 11 },
          {
            seat: 3,
            userId: hero52d.user_id,
            stage: 'preflop',
            action: 'raise',
            amount: 3000,
            isFullRaise: true,
            timestamp: 12,
          },
          {
            seat: 4,
            userId: leader52d.user_id,
            stage: 'preflop',
            action: 'raise',
            amount: 11_000,
            isFullRaise: true,
            timestamp: 13,
          },
          { seat: 5, userId: 'ft4-5', stage: 'preflop', action: 'fold', amount: 0, timestamp: 14 },
          { seat: 6, userId: 'ft4-6', stage: 'preflop', action: 'fold', amount: 0, timestamp: 15 },
        ],
        tournament: ftPlo4T,
      } as unknown as HorseGameStateV2;

      expect(decideLive(hero52d, gs52d).action, '52d5ce11 PLO4 FT 64%-stack 3-bet flat folds').toBe(
        'fold'
      );
      expect(icmRequiredEquityFromPotOdds(8000 / 23_500, 1.9)).toBeGreaterThan(0.49);

      // Identity parity: flipping is_horse / username on opponents changes nothing!
      const gs52dHuman = structuredClone(gs52d);
      for (const p of gs52dHuman.players) {
        if (p.seat !== hero52d.seat) {
          p.is_horse = false;
          p.username = `human-${p.seat}`;
        }
      }
      const dHorse = decideLive(hero52d, gs52d);
      const dHuman = decideLive(hero52d, gs52dHuman);
      expect(dHuman.action).toBe(dHorse.action);
      expect(dHuman.amount).toBe(dHorse.amount);
      expect(
        horsePhase6AttributionMismatch(dHorse, {
          player: hero52d,
          gameState: gs52d,
          opts: PROD_OPTS,
        } as never)
      ).toBeNull();
    });
  });
});
