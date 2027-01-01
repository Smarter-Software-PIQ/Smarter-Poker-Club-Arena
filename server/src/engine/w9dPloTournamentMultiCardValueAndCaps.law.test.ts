/**
 * LAW: W9D PLO4 / PLO5 / PLO6 Tournament Underboat Discipline (`v15BoatsOn`),
 * `omahaOwnBetRulesCore` Value-Own & Monster-Cancel Guards, Shallow-SPR `V40` Cap Scaling,
 * Zero-Equity River Bluff Veto & River `Full House / Flush / Nut Straight` Value Builder.
 *
 * Registry: docs/laws.d/server-src-engine-w9dPloTournamentMultiCardValueAndCaps.md
 * Root cause: docs/horse-root-causes.d/w9d-plo456-tournament-underboats-spr-caps-and-river-value.md
 */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import {
  HorseLogic,
  v15BoatsOn,
  type HorseDecideOpts,
  type HorseGameStateV2,
} from './HorseLogic.js';
type TournamentContext = NonNullable<HorseGameStateV2['tournament']>;
import { seedFastRandom } from './HorseEval.js';
import { HorseMind } from './HorseMind.js';
import { horseDecisionReceiptRefusalForGates } from './horseDecision/responseValidation.js';
import { buildHudPacket, clearDecisionHud, installDecisionHud } from './opponentHud/OpponentHud.js';
import { emptyHudProfile } from './opponentHud/OpponentHudProfile.js';
import {
  clearDecisionRecord,
  installDecisionRecord,
} from './opponentRecord/OpponentRecordDecision.js';
import {
  computeOmahaTournamentSprScaledV40Cap,
  computeOmahaTournamentStreetStartSpr,
  evaluateOmahaTournamentRiverBluffVeto,
  evaluateOmahaTournamentRiverValueRestoration,
  shouldBlockOmahaTournamentOwnBetCheckToBet,
  shouldPreserveOmahaTournamentStrongOwnWager,
} from './HorseOmahaTournamentValueAndCaps.js';
import type { ActionRecord, Card, HorseDecision, SeatPlayer } from '../types.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const SUITE_TIMEOUT_MS = 25_000 * (process.env.RUNNER_ENVIRONMENT === 'self-hosted' ? 3 : 1);

const c = (code: string): Card => {
  const rank = code.slice(0, -1);
  const s = code.slice(-1).toLowerCase();
  const suit = s === 'h' ? 'hearts' : s === 'd' ? 'diamonds' : s === 'c' ? 'clubs' : 'spades';
  return { rank, suit } as Card;
};
const cards = (spec: string): Card[] => spec.trim().split(/\s+/).filter(Boolean).map(c);

const LIVE_TOURN_OPTS: HorseDecideOpts = {
  omahaOpponentLifetimeHud: true,
  omahaStrategyInTournaments: true,
  omahaCardImpact: true,
  omahaRiverNutRaiseOnly: true,
  omahaTurnRiverRaiseNeedsNuts: true,
  omahaValueSizeIsUnreadable: true,
  tournamentUtilityStackScaledMargin: true,
};

const T0 = 1_800_000_000_000;

function makeSeat(
  seatNum: number,
  userId: string,
  holeCards: Card[],
  over: Partial<SeatPlayer> = {}
): SeatPlayer {
  return {
    seat: seatNum,
    user_id: userId,
    username: userId,
    stack: 1000,
    bet: 0,
    totalInvested: 0,
    is_folded: false,
    is_all_in: false,
    is_sitting_out: false,
    is_horse: seatNum === 1,
    cards: holeCards,
    ...over,
  } as SeatPlayer;
}

function makeTournamentContext(over: Partial<TournamentContext> = {}): TournamentContext {
  return {
    schemaVersion: 1,
    contextStatus: 'complete',
    stage: 'early',
    playersLeft: 3,
    spotsPaid: 1,
    payoutPct: [100],
    nearBubble: false,
    inMoney: false,
    handForHand: false,
    satellite: false,
    isPko: false,
    isBounty: false,
    isMysteryBounty: false,
    ...over,
  } as TournamentContext;
}

function assertReceiptValid(
  decision: HorseDecision,
  variant: 'plo4' | 'plo5' | 'plo6',
  player: SeatPlayer,
  gs: HorseGameStateV2
): void {
  const refusal = horseDecisionReceiptRefusalForGates(
    structuredClone(decision),
    variant,
    {
      player,
      gameState: gs,
    },
    [false, true],
    [false, true]
  );
  expect(refusal).toBeNull();
}

afterEach(() => {
  HorseMind.setDecisionScope(null);
  HorseMind.reset();
  clearDecisionHud();
  clearDecisionRecord();
});

describe('LAW: W9D PLO4 / PLO5 / PLO6 Tournament Underboats, Own-Bet Guards, SPR V40 Caps, River Bluff Veto & Nut Value', () => {
  it('1. Module purity: zero fastRandom / Math.random / Date.now / identity fields in HorseOmahaTournamentValueAndCaps.ts', () => {
    const src = readFileSync(join(HERE, 'HorseOmahaTournamentValueAndCaps.ts'), 'utf8');
    expect(src).not.toMatch(/\bfastRandom\b/);
    expect(src).not.toMatch(/\bMath\.random\b/);
    expect(src).not.toMatch(/\bDate\.now\b/);
    expect(src).not.toMatch(/\bperformance\.now\b/);
    expect(src).not.toMatch(/\bis_horse\b/);
    expect(src).not.toMatch(/\busername\b/);
    expect(src).toContain('decisionOpponentKnowledge(');
  });

  it(
    '2. Upgrade 1 (v15BoatsOn & river underboat discipline): active across PLO4, PLO5, and PLO6 tournaments while preserving flag-off & PLO4 cash baselines',
    () => {
      // Flag-off baseline unchanged:
      expect(v15BoatsOn(undefined, 'plo4', false)).toBe(false);
      expect(v15BoatsOn(undefined, 'plo5', false)).toBe(true);
      expect(v15BoatsOn(undefined, 'plo6', false)).toBe(false);
      expect(v15BoatsOn(undefined, 'plo4', true)).toBe(false);
      expect(v15BoatsOn(undefined, 'plo5', true)).toBe(false);
      expect(v15BoatsOn(undefined, 'plo6', true)).toBe(false);

      // Live W4C switch ON: PLO4/5/6 tournaments + PLO5/6 cash ON, PLO4 cash OFF:
      const liveOpt = { omahaOpponentLifetimeHud: true };
      expect(v15BoatsOn(undefined, 'plo4', true, liveOpt)).toBe(true);
      expect(v15BoatsOn(undefined, 'plo5', true, liveOpt)).toBe(true);
      expect(v15BoatsOn(undefined, 'plo6', true, liveOpt)).toBe(true);
      expect(v15BoatsOn(undefined, 'plo5', false, liveOpt)).toBe(true);
      expect(v15BoatsOn(undefined, 'plo6', false, liveOpt)).toBe(true);
      expect(v15BoatsOn(undefined, 'plo4', false, liveOpt)).toBe(false);
      expect(v15BoatsOn(undefined, 'plo8', true, liveOpt)).toBe(false);
      expect(v15BoatsOn(undefined, 'nlh', true, liveOpt)).toBe(false);

      // End-to-end HorseLogic.decide proof across PLO4, PLO5, and PLO6 tournament formats
      // with omahaRiverNutRaiseOnly: false so v15BoatsOn itself prevents underboat river re-jams!
      // Using 2nd-nut dominated full house (9s full of Ks on Ks 9h 9d 5d 2s, beaten by KK)
      // plus bottom underboat (55 on Ks Kc 9h 5d 2s): neither may ever re-raise or jam!
      const underboatCases: Array<{
        variant: 'plo4' | 'plo5' | 'plo6';
        hole: Card[];
        board: Card[];
        expectExactCall: boolean;
        tourn: Partial<TournamentContext>;
      }> = [
        {
          variant: 'plo4',
          hole: cards('5h 5c Qd Js'),
          board: cards('Ks Kc 9h 5d 2s'),
          expectExactCall: true,
          tourn: { playersLeft: 2, spotsPaid: 1, payoutPct: [100] }, // HU SNG
        },
        {
          variant: 'plo5',
          hole: cards('5h 5c Qd Js 4c'),
          board: cards('Ks Kc 9h 5d 2s'),
          expectExactCall: true,
          tourn: {
            playersLeft: 18,
            spotsPaid: 9,
            payoutPct: [30, 20, 14, 10, 8, 6, 5, 4, 3],
            isPko: true,
          }, // PKO MTT
        },
        {
          variant: 'plo6',
          hole: cards('Kh 9c Qd Js 4c 3h'),
          board: cards('Ks 9h 9d 5d 2s'),
          expectExactCall: true,
          tourn: { playersLeft: 3, spotsPaid: 1, payoutPct: [100] }, // 3-max Spin
        },
        {
          variant: 'plo6',
          hole: cards('5h 5c Qd Js 4c 3h'),
          board: cards('Ks Kc 9h 5d 2s'),
          expectExactCall: false,
          tourn: { playersLeft: 10, spotsPaid: 3, satellite: true, satelliteSeats: 3 }, // Satellite
        },
      ];

      for (const tc of underboatCases) {
        for (let s = 1; s <= 25; s++) {
          seedFastRandom(s * 7919);
          const hero = makeSeat(1, 'hero-u1', tc.hole, { bet: 60, stack: 740 });
          const opp = makeSeat(2, 'opp-u1', [], { bet: 240, stack: 560, is_horse: false });
          const gs: HorseGameStateV2 = {
            stateSchemaVersion: 1,
            players: [hero, opp],
            communityCards: tc.board,
            pot: 420,
            currentBet: 240,
            toCall: 180,
            minRaise: 180,
            minRaiseTo: 420,
            maxRaiseTo: 780,
            lastRaise: 180,
            stage: 'river',
            gameVariant: tc.variant,
            bettingStructure: 'pot_limit',
            bigBlind: 20,
            dealerSeat: 2,
            legalActions: ['fold', 'call', 'raise', 'all_in'],
            actionHistory: [
              {
                seat: 1,
                userId: 'hero-u1',
                action: 'bet',
                amount: 60,
                timestamp: T0,
                stage: 'river',
              },
              {
                seat: 2,
                userId: 'opp-u1',
                action: 'raise',
                amount: 240,
                timestamp: T0 + 100,
                stage: 'river',
              },
            ] as ActionRecord[],
            gameMode: 'tournament',
            tournament: makeTournamentContext(tc.tourn),
          } as HorseGameStateV2;

          const dec = HorseLogic.decide(
            hero,
            gs,
            'balanced',
            {},
            {
              mind: false,
              omahaOpponentLifetimeHud: true,
              omahaRiverNutRaiseOnly: false,
            }
          );
          expect(['raise', 'all_in']).not.toContain(dec.action);
          if (tc.expectExactCall) {
            expect(dec.action, `${tc.variant} seed=${s} underboat must call, never re-raise`).toBe(
              'call'
            );
          }
          assertReceiptValid(dec, tc.variant, hero, gs);
        }
      }
    },
    SUITE_TIMEOUT_MS
  );

  it(
    '3. Upgrade 2A (omahaOwnBetRulesCore check->bet block): prevents bare AAxx turn/river value-owns in PLO5 Spot #8, Two-Pair 3-flush river value-owns in PLO4 Spot #5, and PLO6 wet paired/3-flush checks',
    () => {
      // PLO5 Spot #8 (2026-12-31 08:33:24Z, 27.8bb eff): bare AAxx double-suited on 7h 3d 7d 6c (turn) and 7h 3d 7d 6c 8c (river)
      // Base brain chooses o.thin_danger_check (turn) / o.default_check (river), which pre-fix omahaCardImpact flipped check->bet!
      const plo5Hole = cards('As Ah Ks Qh Js');
      const turnBoard8 = cards('7h 3d 7d 6c');
      const riverBoard8 = cards('7h 3d 7d 6c 8c');

      for (const [stage, board, pot, stack] of [
        ['turn', turnBoard8, 222, 738] as const,
        ['river', riverBoard8, 666, 516] as const,
      ]) {
        const hero = makeSeat(1, 'hero-s8', plo5Hole, { stack, bet: 0 });
        const opp = makeSeat(2, 'opp-s8', [], { stack, bet: 0, is_horse: false });
        const history: ActionRecord[] =
          stage === 'turn'
            ? [
                {
                  seat: 1,
                  userId: 'hero-s8',
                  action: 'raise',
                  amount: 96,
                  timestamp: T0,
                  stage: 'preflop',
                },
                {
                  seat: 2,
                  userId: 'opp-s8',
                  action: 'call',
                  amount: 66,
                  timestamp: T0 + 10,
                  stage: 'preflop',
                },
                {
                  seat: 2,
                  userId: 'opp-s8',
                  action: 'check',
                  amount: 0,
                  timestamp: T0 + 20,
                  stage: 'flop',
                },
                {
                  seat: 1,
                  userId: 'hero-s8',
                  action: 'check',
                  amount: 0,
                  timestamp: T0 + 30,
                  stage: 'flop',
                },
                {
                  seat: 2,
                  userId: 'opp-s8',
                  action: 'check',
                  amount: 0,
                  timestamp: T0 + 40,
                  stage: 'turn',
                },
              ]
            : [
                {
                  seat: 1,
                  userId: 'hero-s8',
                  action: 'raise',
                  amount: 96,
                  timestamp: T0,
                  stage: 'preflop',
                },
                {
                  seat: 2,
                  userId: 'opp-s8',
                  action: 'call',
                  amount: 66,
                  timestamp: T0 + 10,
                  stage: 'preflop',
                },
                {
                  seat: 2,
                  userId: 'opp-s8',
                  action: 'check',
                  amount: 0,
                  timestamp: T0 + 20,
                  stage: 'flop',
                },
                {
                  seat: 1,
                  userId: 'hero-s8',
                  action: 'check',
                  amount: 0,
                  timestamp: T0 + 30,
                  stage: 'flop',
                },
                {
                  seat: 2,
                  userId: 'opp-s8',
                  action: 'check',
                  amount: 0,
                  timestamp: T0 + 40,
                  stage: 'turn',
                },
                {
                  seat: 1,
                  userId: 'hero-s8',
                  action: 'bet',
                  amount: 222,
                  timestamp: T0 + 50,
                  stage: 'turn',
                },
                {
                  seat: 2,
                  userId: 'opp-s8',
                  action: 'call',
                  amount: 222,
                  timestamp: T0 + 60,
                  stage: 'turn',
                },
                {
                  seat: 2,
                  userId: 'opp-s8',
                  action: 'check',
                  amount: 0,
                  timestamp: T0 + 70,
                  stage: 'river',
                },
              ];
        const gs: HorseGameStateV2 = {
          stateSchemaVersion: 1,
          players: [hero, opp],
          communityCards: board,
          pot,
          currentBet: 0,
          toCall: 0,
          minRaise: 30,
          minRaiseTo: 30,
          maxRaiseTo: Math.min(pot, stack),
          lastRaise: 0,
          stage,
          gameVariant: 'plo5',
          bettingStructure: 'pot_limit',
          bigBlind: 30,
          dealerSeat: 1,
          legalActions: ['check', 'bet'],
          actionHistory: history,
          gameMode: 'tournament',
          tournament: makeTournamentContext({ playersLeft: 3, spotsPaid: 1, payoutPct: [100] }),
        } as HorseGameStateV2;

        expect(
          shouldBlockOmahaTournamentOwnBetCheckToBet(
            { action: 'check', thinkTime: 0 },
            { action: 'bet', amount: Math.min(pot, stack), thinkTime: 0 },
            hero,
            gs,
            LIVE_TOURN_OPTS
          )
        ).toBe(true);

        let refChecks8 = 0;
        for (let s = 1; s <= 12; s++) {
          seedFastRandom(s * 3571);
          const d = HorseLogic.decide(
            hero,
            gs,
            'balanced',
            {},
            {
              ...LIVE_TOURN_OPTS,
              telemetry: true,
            }
          );
          const refAction = (
            d as unknown as {
              policyGraph?: { transitions?: Array<{ node: string; after?: { action?: string } }> };
            }
          ).policyGraph?.transitions?.find((t) => t.node === 'reference')?.after?.action;
          if (refAction === 'check') {
            refChecks8++;
            expect(d.action, `PLO5 Spot #8 ${stage} seed=${s} check->bet blocked`).toBe('check');
          }
          assertReceiptValid(d, 'plo5', hero, gs);
        }
        expect(
          refChecks8,
          `PLO5 Spot #8 ${stage} must exercise reference checks`
        ).toBeGreaterThanOrEqual(5);
      }

      // PLO4 Spot #5 (2026-12-30 17:48:09Z, 50bb Spin): Two Pair on 3-flush + straight river 9d 4c Ad 3c 6d
      const hero5 = makeSeat(2, 'hero-s5', cards('Ah 9s Ks Jd'), { stack: 676, bet: 0 });
      const opp5 = makeSeat(1, 'opp-s5', [], { stack: 676, bet: 0, is_horse: false });
      const gs5: HorseGameStateV2 = {
        stateSchemaVersion: 1,
        players: [opp5, hero5],
        communityCards: cards('9d 4c Ad 3c 6d'),
        pot: 648,
        currentBet: 0,
        toCall: 0,
        minRaise: 20,
        minRaiseTo: 20,
        maxRaiseTo: 648,
        lastRaise: 0,
        stage: 'river',
        gameVariant: 'plo4',
        bettingStructure: 'pot_limit',
        bigBlind: 20,
        dealerSeat: 2,
        legalActions: ['check', 'bet'],
        actionHistory: [
          {
            seat: 1,
            userId: 'opp-s5',
            action: 'call',
            amount: 10,
            timestamp: T0,
            stage: 'preflop',
          },
          {
            seat: 2,
            userId: 'hero-s5',
            action: 'raise',
            amount: 60,
            timestamp: T0 + 10,
            stage: 'preflop',
          },
          {
            seat: 1,
            userId: 'opp-s5',
            action: 'call',
            amount: 40,
            timestamp: T0 + 20,
            stage: 'preflop',
          },
          {
            seat: 1,
            userId: 'opp-s5',
            action: 'check',
            amount: 0,
            timestamp: T0 + 30,
            stage: 'flop',
          },
          {
            seat: 2,
            userId: 'hero-s5',
            action: 'bet',
            amount: 48,
            timestamp: T0 + 40,
            stage: 'flop',
          },
          {
            seat: 1,
            userId: 'opp-s5',
            action: 'call',
            amount: 48,
            timestamp: T0 + 50,
            stage: 'flop',
          },
          {
            seat: 1,
            userId: 'opp-s5',
            action: 'check',
            amount: 0,
            timestamp: T0 + 60,
            stage: 'turn',
          },
          {
            seat: 2,
            userId: 'hero-s5',
            action: 'bet',
            amount: 216,
            timestamp: T0 + 70,
            stage: 'turn',
          },
          {
            seat: 1,
            userId: 'opp-s5',
            action: 'call',
            amount: 216,
            timestamp: T0 + 80,
            stage: 'turn',
          },
          {
            seat: 1,
            userId: 'opp-s5',
            action: 'check',
            amount: 0,
            timestamp: T0 + 90,
            stage: 'river',
          },
        ] as ActionRecord[],
        gameMode: 'tournament',
        tournament: makeTournamentContext({ playersLeft: 3, spotsPaid: 1, payoutPct: [100] }),
      } as HorseGameStateV2;

      expect(
        shouldBlockOmahaTournamentOwnBetCheckToBet(
          { action: 'check', thinkTime: 0 },
          { action: 'bet', amount: 648, thinkTime: 0 },
          hero5,
          gs5,
          LIVE_TOURN_OPTS
        )
      ).toBe(true);

      for (let s = 1; s <= 15; s++) {
        seedFastRandom(s * 4099);
        const d5 = HorseLogic.decide(hero5, gs5, 'balanced', {}, LIVE_TOURN_OPTS);
        expect(d5.action, `PLO4 Spot #5 seed=${s} must never flip check->bet`).toBe('check');
        assertReceiptValid(d5, 'plo4', hero5, gs5);
      }

      // PLO6 3-flush + paired turn (`Qc 3c 3d 6c`, Spot #2 geometry in 6-card MTT):
      const hero6 = makeSeat(1, 'hero-s2-6', cards('Qh Js Td 9h 4d 2s'), { stack: 370, bet: 0 });
      const opp6 = makeSeat(2, 'opp-s2-6', [], { stack: 370, bet: 0, is_horse: false });
      const gs6: HorseGameStateV2 = {
        stateSchemaVersion: 1,
        players: [hero6, opp6],
        communityCards: cards('Qc 3c 3d 6c'),
        pot: 216,
        currentBet: 0,
        toCall: 0,
        minRaise: 20,
        minRaiseTo: 20,
        maxRaiseTo: 216,
        lastRaise: 0,
        stage: 'turn',
        gameVariant: 'plo6',
        bettingStructure: 'pot_limit',
        bigBlind: 20,
        dealerSeat: 1,
        legalActions: ['check', 'bet'],
        actionHistory: [
          { seat: 2, userId: 'opp-s2-6', action: 'check', amount: 0, timestamp: T0, stage: 'turn' },
        ] as ActionRecord[],
        gameMode: 'tournament',
        tournament: makeTournamentContext({
          playersLeft: 12,
          spotsPaid: 5,
          payoutPct: [40, 25, 16, 11, 8],
        }),
      } as HorseGameStateV2;

      expect(
        shouldBlockOmahaTournamentOwnBetCheckToBet(
          { action: 'check', thinkTime: 0 },
          { action: 'bet', amount: 162, thinkTime: 0 },
          hero6,
          gs6,
          LIVE_TOURN_OPTS
        )
      ).toBe(true);
    },
    SUITE_TIMEOUT_MS
  );

  it(
    '4. Upgrade 2B (omahaOwnBetRulesCore bet->check guard): preserves o.monster_bet 85%-equity Straight on rainbow 6d 9c 4h Tc Kd in PLO5 Spot #12A (and PLO4/PLO6)',
    () => {
      // PLO5 Spot #12A (2026-12-31 08:31:33Z, 29.3bb eff): 85%-equity Straight (8-7 making 6-7-8-9-T, plus Q-J nut Straight)
      // on rainbow unpaired 6d 9c 4h Tc Kd after c-betting flop and firing geometric turn barrel!
      for (const variant of ['plo4', 'plo5', 'plo6'] as const) {
        const hole =
          variant === 'plo4'
            ? cards('8s 7s As 5h')
            : variant === 'plo5'
              ? cards('8s 7s As 5h 2c')
              : cards('8s 7s As 5h 2c 3d');
        const hero = makeSeat(1, `hero-12a-${variant}`, hole, { stack: 366, bet: 0 });
        const opp = makeSeat(2, `opp-12a-${variant}`, [], { stack: 366, bet: 0, is_horse: false });
        const foldedBtn = makeSeat(3, `btn-12a-${variant}`, [], {
          stack: 500,
          bet: 0,
          is_folded: true,
        });
        const gs: HorseGameStateV2 = {
          stateSchemaVersion: 1,
          players: [hero, opp, foldedBtn],
          communityCards: cards('6d 9c 4h Tc Kd'),
          pot: 480,
          currentBet: 0,
          toCall: 0,
          minRaise: 20,
          minRaiseTo: 20,
          maxRaiseTo: 366,
          lastRaise: 0,
          stage: 'river',
          gameVariant: variant,
          bettingStructure: 'pot_limit',
          bigBlind: 20,
          dealerSeat: 3, // 3-max Spin: Hero is SB (OOP, acts first on river!) vs BB (seat 2)
          legalActions: ['check', 'bet', 'all_in'],
          actionHistory: [
            {
              seat: 3,
              userId: foldedBtn.user_id,
              action: 'fold',
              amount: 0,
              timestamp: T0,
              stage: 'preflop',
            },
            {
              seat: 1,
              userId: hero.user_id,
              action: 'raise',
              amount: 60,
              timestamp: T0 + 5,
              stage: 'preflop',
            },
            {
              seat: 2,
              userId: opp.user_id,
              action: 'call',
              amount: 40,
              timestamp: T0 + 10,
              stage: 'preflop',
            },
            {
              seat: 1,
              userId: hero.user_id,
              action: 'bet',
              amount: 48,
              timestamp: T0 + 30,
              stage: 'flop',
            },
            {
              seat: 2,
              userId: opp.user_id,
              action: 'call',
              amount: 48,
              timestamp: T0 + 40,
              stage: 'flop',
            },
            {
              seat: 1,
              userId: hero.user_id,
              action: 'bet',
              amount: 132,
              timestamp: T0 + 60,
              stage: 'turn',
            },
            {
              seat: 2,
              userId: opp.user_id,
              action: 'call',
              amount: 132,
              timestamp: T0 + 70,
              stage: 'turn',
            },
          ] as ActionRecord[],
          gameMode: 'tournament',
          tournament: makeTournamentContext({ playersLeft: 3, spotsPaid: 1, payoutPct: [100] }),
        } as HorseGameStateV2;

        expect(
          shouldPreserveOmahaTournamentStrongOwnWager(
            { action: 'bet', amount: 300, thinkTime: 0 },
            { action: 'check', thinkTime: 0 },
            hero,
            gs,
            LIVE_TOURN_OPTS,
            0.85,
            false
          )
        ).toBe(true);

        for (let s = 1; s <= 10; s++) {
          seedFastRandom(s * 6151);
          const d = HorseLogic.decide(hero, gs, 'balanced', {}, LIVE_TOURN_OPTS);
          expect(
            ['bet', 'all_in'],
            `${variant} Spot #12A seed=${s} strong Straight bet must NEVER cancel to check`
          ).toContain(d.action);
          assertReceiptValid(d, variant, hero, gs);
        }
      }
    },
    SUITE_TIMEOUT_MS
  );

  it(
    '5. Upgrade 3 (SPR-scaled V40 caps): relaxes shallow-SPR 3-bet pot overpair/two-pair caps across PLO4, PLO5, and PLO6 tournaments while bounding 5/6-card bare wet danglers & deep pots',
    () => {
      // Shallow 3-bet tournament pot (potStart = 360, effBehind = 300 -> streetStartSpr = 0.83, villain pots 300 all-in):
      // Hero holds AAxx + gutshot/nut-suit backup (or top2p + redraw in PLO6) where deep-cash V40 cap40=0.28/0.34 over-folded!
      for (const variant of ['plo4', 'plo5', 'plo6'] as const) {
        const hole =
          variant === 'plo4'
            ? cards('As Ah Ks Td')
            : variant === 'plo5'
              ? cards('As Ah Ks Td 9s')
              : cards('Js 7c As Ks Qd Td');
        const board = variant === 'plo6' ? cards('Jd 7h 2h') : cards('Js 8d 2c');
        const hero = makeSeat(2, `hero-v40-${variant}`, hole, { stack: 300, bet: 0 });
        const opp = makeSeat(1, `opp-v40-${variant}`, [], {
          stack: 400,
          bet: 300,
          is_horse: false,
        });
        const gs: HorseGameStateV2 = {
          stateSchemaVersion: 1,
          players: [opp, hero],
          communityCards: board,
          pot: 660, // 360 street-start pot + 300 flop bet
          currentBet: 300,
          toCall: 300,
          minRaise: 300,
          minRaiseTo: 300,
          maxRaiseTo: 300,
          lastRaise: 300,
          stage: 'flop',
          gameVariant: variant,
          bettingStructure: 'pot_limit',
          bigBlind: 20,
          dealerSeat: 1,
          legalActions: ['fold', 'all_in'],
          actionHistory: [
            {
              seat: 1,
              userId: opp.user_id,
              action: 'raise',
              amount: 60,
              timestamp: T0,
              stage: 'preflop',
            },
            {
              seat: 2,
              userId: hero.user_id,
              action: 'raise',
              amount: 180,
              timestamp: T0 + 10,
              stage: 'preflop',
            },
            {
              seat: 1,
              userId: opp.user_id,
              action: 'call',
              amount: 120,
              timestamp: T0 + 20,
              stage: 'preflop',
            },
            {
              seat: 2,
              userId: hero.user_id,
              action: 'check',
              amount: 0,
              timestamp: T0 + 30,
              stage: 'flop',
            },
            {
              seat: 1,
              userId: opp.user_id,
              action: 'bet',
              amount: 300,
              timestamp: T0 + 40,
              stage: 'flop',
            },
          ] as ActionRecord[],
          gameMode: 'tournament',
          tournament: makeTournamentContext({
            playersLeft: 16,
            spotsPaid: 4,
            payoutPct: [45, 27, 17, 11],
            isMysteryBounty: true,
          }),
        } as HorseGameStateV2;

        const sprFacts = computeOmahaTournamentStreetStartSpr(hero, gs);
        expect(sprFacts.liveOppCount).toBe(1);
        expect(sprFacts.streetStartSpr).toBeCloseTo(300 / 360, 4);

        for (let s = 1; s <= 8; s++) {
          seedFastRandom(s * 5003);
          const d = HorseLogic.decide(hero, gs, 'balanced', {}, LIVE_TOURN_OPTS);
          expect(
            ['call', 'all_in'],
            `${variant} shallow SPR=0.83 must call pot shove instead of V40 deep-cash folding`
          ).toContain(d.action);
          assertReceiptValid(d, variant, hero, gs);
        }
      }

      // 5/6-card bare rainbow dangler AAxxx on wet two-tone connected flop stays bounded:
      const barePlo6Hero = makeSeat(2, 'hero-bare6', cards('Ac Ad 9h 4s 2c 2h'), {
        stack: 320,
        bet: 0,
      });
      const wetPlo6Gs: HorseGameStateV2 = {
        stateSchemaVersion: 1,
        players: [
          makeSeat(1, 'opp-bare6', [], { stack: 400, bet: 320, is_horse: false }),
          barePlo6Hero,
        ],
        communityCards: cards('Js Ts 8d'),
        pot: 680,
        currentBet: 320,
        toCall: 320,
        stage: 'flop',
        gameVariant: 'plo6',
        bettingStructure: 'pot_limit',
        bigBlind: 20,
        dealerSeat: 1,
        actionHistory: [
          {
            seat: 1,
            userId: 'opp-bare6',
            action: 'bet',
            amount: 320,
            timestamp: T0,
            stage: 'flop',
          },
        ] as ActionRecord[],
        gameMode: 'tournament',
        tournament: makeTournamentContext(),
      } as HorseGameStateV2;

      const boundedCap = computeOmahaTournamentSprScaledV40Cap({
        baseCap40: 0.3,
        rawEquity: 0.56,
        player: barePlo6Hero,
        gs: wetPlo6Gs,
        opts: LIVE_TOURN_OPTS,
        made40: {
          category: 2,
          cls: 'pair',
          weak: true,
          boardPaired: false,
          straightPossible: true,
          flushPossible: false,
        },
        drawInfo: null,
      });
      expect(boundedCap).toBeLessThanOrEqual(0.37);

      // Deep single-raised pot (potStart = 120, effStart = 800 -> streetStartSpr = 6.67) stays at baseCap40:
      const deepGs: HorseGameStateV2 = {
        ...wetPlo6Gs,
        pot: 440, // 120 start + 320 bet
        players: [
          makeSeat(1, 'opp-deep', [], { stack: 480, bet: 320, is_horse: false }),
          makeSeat(2, 'hero-deep', cards('As Ah Ks 9d 8s 6d'), { stack: 800, bet: 0 }),
        ],
      };
      const deepCap = computeOmahaTournamentSprScaledV40Cap({
        baseCap40: 0.38,
        rawEquity: 0.62,
        player: deepGs.players[1]!,
        gs: deepGs,
        opts: LIVE_TOURN_OPTS,
        made40: {
          category: 2,
          cls: 'pair',
          weak: true,
          boardPaired: false,
          straightPossible: true,
          flushPossible: false,
        },
        drawInfo: null,
      });
      expect(deepCap).toBe(0.38);
    },
    SUITE_TIMEOUT_MS
  );

  it(
    '6. Upgrade 4A/4B (River Full House / Flush / Nut Straight value restoration): converts passive o.no_lead_check & IP checks into 80%-95% nut / 50%-68% strong value bets across PLO4, PLO5, and PLO6 while honoring ploPairedBoardRiverMustCheck & effBF < 1.95',
    () => {
      // OOP river spot where opponent bet turn, Hero called, and blank river would hit o.no_lead_check!
      const riverValueSpots: Array<{
        label: string;
        variant: 'plo4' | 'plo5' | 'plo6';
        hole: Card[];
        board: Card[];
        expectedTier: 'nut' | 'strong';
        minFrac: number;
        maxFrac: number;
        tourn?: Partial<TournamentContext>;
      }> = [
        {
          label: 'PLO4 OOP Nut Full House',
          variant: 'plo4',
          hole: cards('Kh Kd Qc Js'),
          board: cards('Ks 9h 9d 4c 2s'),
          expectedTier: 'nut',
          minFrac: 0.8,
          maxFrac: 0.95,
          tourn: { playersLeft: 2, spotsPaid: 1, payoutPct: [100] }, // HU SNG
        },
        {
          label: 'PLO5 OOP Strong 2nd-Nut Flush on Blank River',
          variant: 'plo5',
          hole: cards('Ks Js Td 6c 3h'),
          board: cards('Qs 8s 7s 4d 2c'),
          expectedTier: 'strong',
          minFrac: 0.5,
          maxFrac: 0.68,
          tourn: { playersLeft: 9, spotsPaid: 3, payoutPct: [50, 30, 20] }, // SNG
        },
        {
          label: 'PLO6 OOP Nut Straight on Rainbow Blank River',
          variant: 'plo6',
          hole: cards('Qh Js Ad Kc 5h 3c'),
          board: cards('Td 9c 4h 8s 2d'),
          expectedTier: 'nut',
          minFrac: 0.8,
          maxFrac: 0.95,
          tourn: {
            playersLeft: 6,
            spotsPaid: 3,
            satellite: true,
            satelliteSeats: 3,
            stacks: [900, 900, 880, 860, 850, 840],
          }, // Contending Satellite (effBF < 1.95)
        },
      ];

      for (const sp of riverValueSpots) {
        const hero = makeSeat(1, `hero-rv-${sp.variant}`, sp.hole, { stack: 760, bet: 0 });
        const opp = makeSeat(2, `opp-rv-${sp.variant}`, [], {
          stack: 760,
          bet: 0,
          is_horse: false,
        });
        const pot = 240;
        const gs: HorseGameStateV2 = {
          stateSchemaVersion: 1,
          players: [hero, opp],
          communityCards: sp.board,
          pot,
          currentBet: 0,
          toCall: 0,
          minRaise: 20,
          minRaiseTo: 20,
          maxRaiseTo: 240,
          lastRaise: 0,
          stage: 'river',
          gameVariant: sp.variant,
          bettingStructure: 'pot_limit',
          bigBlind: 20,
          dealerSeat: 2, // Seat 2 is BTN (IP), Seat 1 is OOP!
          legalActions: ['check', 'bet'],
          actionHistory: [
            {
              seat: 2,
              userId: opp.user_id,
              action: 'raise',
              amount: 40,
              timestamp: T0,
              stage: 'preflop',
            },
            {
              seat: 1,
              userId: hero.user_id,
              action: 'call',
              amount: 20,
              timestamp: T0 + 10,
              stage: 'preflop',
            },
            {
              seat: 1,
              userId: hero.user_id,
              action: 'check',
              amount: 0,
              timestamp: T0 + 20,
              stage: 'flop',
            },
            {
              seat: 2,
              userId: opp.user_id,
              action: 'check',
              amount: 0,
              timestamp: T0 + 30,
              stage: 'flop',
            },
            {
              seat: 1,
              userId: hero.user_id,
              action: 'check',
              amount: 0,
              timestamp: T0 + 40,
              stage: 'turn',
            },
            {
              seat: 2,
              userId: opp.user_id,
              action: 'bet',
              amount: 80,
              timestamp: T0 + 50,
              stage: 'turn',
            },
            {
              seat: 1,
              userId: hero.user_id,
              action: 'call',
              amount: 80,
              timestamp: T0 + 60,
              stage: 'turn',
            },
          ] as ActionRecord[],
          gameMode: 'tournament',
          tournament: makeTournamentContext(sp.tourn),
        } as HorseGameStateV2;

        const direct = evaluateOmahaTournamentRiverValueRestoration({
          player: hero,
          gs,
          opts: LIVE_TOURN_OPTS,
          opponents: [opp],
          pot,
          heroStack: 760,
          equity: 0.88,
          inPosition: false,
          satelliteLocked: false,
        });
        expect(direct, sp.label).not.toBeNull();
        expect(direct!.tier).toBe(sp.expectedTier);
        expect(direct!.potFraction).toBeGreaterThanOrEqual(sp.minFrac);
        expect(direct!.potFraction).toBeLessThanOrEqual(sp.maxFrac);

        for (let s = 1; s <= 12; s++) {
          seedFastRandom(s * 2741);
          const d = HorseLogic.decide(hero, gs, 'balanced', {}, LIVE_TOURN_OPTS);
          expect(d.action, `${sp.label} seed=${s} must value-lead instead of o.no_lead_check`).toBe(
            'bet'
          );
          expect(d.amount!).toBeGreaterThanOrEqual(Math.floor(pot * (sp.minFrac - 0.05)));
          expect(d.amount!).toBeLessThanOrEqual(Math.ceil(pot * (sp.maxFrac + 0.02)));
          assertReceiptValid(d, sp.variant, hero, gs);
        }
      }

      // Guard check: Satellite stone bubble with micro-stack (effBF >= 1.95) withholds forced OOP donk lead:
      const satHero = makeSeat(1, 'hero-sat-bubble', cards('Qh Js Ad Kc'), { stack: 600, bet: 0 });
      const satBig = makeSeat(2, 'opp-sat-big', [], { stack: 1500, bet: 0, is_horse: false });
      const satMicro = makeSeat(3, 'opp-sat-micro', [], { stack: 30, bet: 0, is_folded: true });
      const satGs: HorseGameStateV2 = {
        stateSchemaVersion: 1,
        players: [satHero, satBig, satMicro],
        communityCards: cards('Td 9c 4h 8s 2d'),
        pot: 500,
        currentBet: 0,
        toCall: 0,
        minRaise: 20,
        minRaiseTo: 20,
        maxRaiseTo: 500,
        stage: 'river',
        gameVariant: 'plo4',
        bettingStructure: 'pot_limit',
        bigBlind: 20,
        dealerSeat: 2,
        legalActions: ['check', 'bet'],
        actionHistory: [] as ActionRecord[],
        gameMode: 'tournament',
        tournament: makeTournamentContext({
          playersLeft: 3,
          spotsPaid: 2,
          satellite: true,
          satelliteSeats: 2,
          nearBubble: true,
          stacks: [1500, 600, 30],
        }),
      } as HorseGameStateV2;

      expect(
        evaluateOmahaTournamentRiverValueRestoration({
          player: satHero,
          gs: satGs,
          opts: LIVE_TOURN_OPTS,
          opponents: [satBig],
          pot: 500,
          heroStack: 600,
          equity: 0.85,
          inPosition: false,
          satelliteLocked: false,
        })
      ).toBeNull();
    },
    SUITE_TIMEOUT_MS
  );

  it(
    '7. Upgrade 4C (Zero-equity o.river_bluff_table_bet gate — closing PLO6 Spot #12B & PLO4/5/6 multiway/no-blocker/station bluffs) + identity blindness',
    () => {
      // PLO6 Spot #12B (2026-12-29 05:13:23Z, plo6 MTT, 64.5bb eff):
      // Board Qd 9d 4h 7s 2h, Hero BTN holds busted diamond draw High Card (0% equity, !blocksRiverNuts)
      // after flop c-bet + checked-through turn vs Human-8 (52.5% VPIP station)!
      const spot12bHole = cards('Kd Td Jc 8c 6s 3c');
      const spot12bBoard = cards('Qd 9d 4h 7s 2h');
      const hero12b = makeSeat(1, 'hero-12b', spot12bHole, { stack: 900, bet: 0 });
      const opp12b = makeSeat(2, 'human-8-station', [], {
        stack: 900,
        bet: 0,
        is_horse: false,
      });
      const gs12b: HorseGameStateV2 = {
        stateSchemaVersion: 1,
        players: [hero12b, opp12b],
        communityCards: spot12bBoard,
        pot: 487,
        currentBet: 0,
        toCall: 0,
        minRaise: 20,
        minRaiseTo: 20,
        maxRaiseTo: 487,
        lastRaise: 0,
        stage: 'river',
        gameVariant: 'plo6',
        bettingStructure: 'pot_limit',
        bigBlind: 20,
        dealerSeat: 1, // BTN IP
        legalActions: ['check', 'bet'],
        actionHistory: [
          {
            seat: 2,
            userId: opp12b.user_id,
            action: 'call',
            amount: 20,
            timestamp: T0,
            stage: 'preflop',
          },
          {
            seat: 1,
            userId: hero12b.user_id,
            action: 'raise',
            amount: 90,
            timestamp: T0 + 10,
            stage: 'preflop',
          },
          {
            seat: 2,
            userId: opp12b.user_id,
            action: 'call',
            amount: 70,
            timestamp: T0 + 20,
            stage: 'preflop',
          },
          {
            seat: 2,
            userId: opp12b.user_id,
            action: 'check',
            amount: 0,
            timestamp: T0 + 30,
            stage: 'flop',
          },
          {
            seat: 1,
            userId: hero12b.user_id,
            action: 'bet',
            amount: 138,
            timestamp: T0 + 40,
            stage: 'flop',
          },
          {
            seat: 2,
            userId: opp12b.user_id,
            action: 'call',
            amount: 138,
            timestamp: T0 + 50,
            stage: 'flop',
          },
          {
            seat: 2,
            userId: opp12b.user_id,
            action: 'check',
            amount: 0,
            timestamp: T0 + 60,
            stage: 'turn',
          },
          {
            seat: 1,
            userId: hero12b.user_id,
            action: 'check',
            amount: 0,
            timestamp: T0 + 70,
            stage: 'turn',
          },
          {
            seat: 2,
            userId: opp12b.user_id,
            action: 'check',
            amount: 0,
            timestamp: T0 + 80,
            stage: 'river',
          },
        ] as ActionRecord[],
        gameMode: 'tournament',
        tournament: makeTournamentContext({
          playersLeft: 46,
          spotsPaid: 6,
          payoutPct: [36, 23, 15, 11, 8, 7],
        }),
      } as HorseGameStateV2;

      for (let s = 1; s <= 30; s++) {
        seedFastRandom(s * 9973);
        const d = HorseLogic.decide(hero12b, gs12b, 'balanced', {}, LIVE_TOURN_OPTS);
        expect(d.action, `PLO6 Spot #12B seed=${s} 0%-eq river punt must check`).toBe('check');
        assertReceiptValid(d, 'plo6', hero12b, gs12b);
      }

      // Independent Station Gate Proof (Hero DOES hold dry Ad nut-diamond blocker on 3-diamond river Qd 9d 4h 7s 2d,
      // heads-up, in PLO4/PLO5/PLO6, against a calling station with omaha.tournament.vpip >= 0.52 or foldToBet < 0.38):
      const flushRiverBoard = cards('Qd 9d 4h 7s 2d');
      const stationProfile = emptyHudProfile('station-v', 'plo5');
      stationProfile.hands = 120;
      stationProfile.life['pf.vpip'] = [120, 68]; // 56.7% VPIP >= 0.52
      stationProfile.life['f.fb.bg.hu'] = [40, 10]; // 25.0% foldToBet < 0.38
      installDecisionHud(buildHudPacket('plo5', [stationProfile], {}, T0 + 100, 'river'));

      const blockerHero5 = makeSeat(1, 'hero-blk5', cards('Ad Kc Jc Tc 3s'), {
        stack: 800,
        bet: 0,
      });
      const stationOpp5 = makeSeat(2, 'station-v', [], { stack: 800, bet: 0, is_horse: false });
      const stationGs5: HorseGameStateV2 = {
        ...gs12b,
        players: [blockerHero5, stationOpp5],
        communityCards: flushRiverBoard,
        gameVariant: 'plo5',
      };

      const stationVeto = evaluateOmahaTournamentRiverBluffVeto({
        player: blockerHero5,
        gs: stationGs5,
        opts: LIVE_TOURN_OPTS,
        opponents: [stationOpp5],
        equity: 0.05,
        atMs: T0 + 100,
        satelliteLocked: false,
      });
      expect(['station_low_fold', 'station_high_vpip']).toContain(stationVeto);

      // Multiway Gate Proof (Hero holds dry Ad nut-flush blocker on 3-diamond river, unknown opponents, 3-way):
      clearDecisionHud();
      const mwOpp3 = makeSeat(3, 'mw-opp3', [], { stack: 800, bet: 0, is_horse: true });
      const mwGs4: HorseGameStateV2 = {
        ...gs12b,
        players: [
          makeSeat(1, 'hero-mw4', cards('Ad Kc Jc Tc'), { stack: 800, bet: 0 }),
          stationOpp5,
          mwOpp3,
        ],
        communityCards: flushRiverBoard,
        gameVariant: 'plo4',
      };
      expect(
        evaluateOmahaTournamentRiverBluffVeto({
          player: mwGs4.players[0]!,
          gs: mwGs4,
          opts: LIVE_TOURN_OPTS,
          opponents: [stationOpp5, mwOpp3],
          equity: 0.05,
          atMs: T0 + 100,
          satelliteLocked: false,
        })
      ).toBe('multiway');

      // Identity-blindness proof: flipping opponent is_horse, username, and user_id produces identical decisions:
      installDecisionRecord({
        v: 1,
        asOf: T0,
        mode: 'tournament',
        game: 'plo6',
        opponents: {},
      } as unknown as Parameters<typeof installDecisionRecord>[0]);
      seedFastRandom(4242);
      const dHuman = HorseLogic.decide(hero12b, gs12b, 'balanced', {}, LIVE_TOURN_OPTS);
      const oppAsHorse = {
        ...opp12b,
        user_id: 'another-horse-99',
        username: 'HorseClone99',
        is_horse: true,
      };
      const gsHorse: HorseGameStateV2 = {
        ...gs12b,
        players: [hero12b, oppAsHorse],
        actionHistory: (gs12b.actionHistory ?? []).map((a) =>
          a.userId === opp12b.user_id ? { ...a, userId: oppAsHorse.user_id } : a
        ),
      };
      seedFastRandom(4242);
      const dHorse = HorseLogic.decide(hero12b, gsHorse, 'balanced', {}, LIVE_TOURN_OPTS);
      expect(dHuman.action).toBe(dHorse.action);
      expect(dHuman.amount).toBe(dHorse.amount);
    },
    SUITE_TIMEOUT_MS
  );
});
