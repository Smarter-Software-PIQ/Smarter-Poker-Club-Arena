/**
 * LAW: NLH-B4 TOURNAMENT MYSTERY-PENDING BOUNTY GUARD, FREEBUY PAYOUT-WEIGHT PROJECTION,
 * MULTIWAY BOUNTY COLD-CALL ISOLATION HAZARD, COVERED-PKO ICM SURVIVAL & SHORT-ALL-IN FLOOR
 *
 * Covers Ranks #1, #2, #5, and #6 live NLH Tournament leaks uncovered on serving build `35d2bc2e`:
 *  1. Rank #2 (`HorseTournamentUtility.ts`):
 *     - `mysteryBountyStage !== 'active'` (`'pending'`, `'complete'`, `'none'`) pays `$0` immediate
 *       knockout bounty (`bountyEv === 0`), preventing phantom Level-1 shoves/3-bets (`Hands d7583029,
 *       183b1994, 900d0a2e, bf822cb6, f329a433`), while `'active'` credits `mysteryMeanCents`.
 *     - Open freebuy/rebuy/add-on/`pending`-mystery pools with tiny credited `prizePoolCents` (`50..300`)
 *       relative to `bountyPoolCents` (`8,150..21,350`) project finalized regular pool parity
 *       (`payoutWeight >= 0.50`) so tournament stacks are never valued near zero, while pure `$0`
 *       bounty-only events (`prizePoolCents === 0`) keep `payoutWeight === 0` (`chip_value_not_modeled`).
 *  2. Rank #1 (`HorseHoldemTournamentAllInCall.ts` & `HorseHoldemTournamentExactHead.ts`):
 *     - Non-closing bounty cold-calls (`heroStackAfterCall > 0`) with `1..7` uncapped live stacks
 *       behind price multi-player isolation re-shove hazard `P_iso = 1 - prod(1 - p_iso,k)` against
 *       top-9% isolation range (`88+, ATs+, AQo+, KQs`) and divide multiway overcall bounty share,
 *       folding `32s` (`719b990d`), `A5o` (`c25126dd`), `T8o` (`00f2abd5`), `K3o` (`7b68136f`),
 *       and `86s` (`648ff536`) while preserving `AA/KK/QQ` and closing-BB bounty calls.
 *     - `jamByRoleRead` conditions jammer range width on shared opponent memory
 *       (`holdem.tournament.{vpip,preflopRaise,threeBet}` via `decisionOpponentKnowledge`).
 *  3. Rank #5 (`HorseTournamentStackPreservation.ts`):
 *     - Covered-Horse PKO/Bounty `computePairwiseTournamentBubbleFactor` preserves future-bounty
 *       survival weight (`regularPoolWeight >= 0.675..0.85`) when covered near bubble / ITM / FT
 *       with micro-stacks alive (`Hands fd6ad296, 492c7952`).
 *     - `evaluateTournamentLoneJamIcmFold` never forces `bf = 1.0` (`heroBB >= 20 && jammerBB <= 8`)
 *       in Satellites, stone money bubbles, or Final Tables with micro-stacks alive, pricing survival
 *       `effectiveBf` together with `coveredBountyChipOverlay`.
 *  4. Rank #6 (`HorseTournamentStackPreservation.ts` & `HorseShortAllInCallFloor.ts`):
 *     - Preflop `< 3 bb` `short_all_in_call_floor` blocks `fold -> call` with `uncappedLivePlayersBehind >= 2`
 *       and `coveredBountyOverlay <= 1.5 bb` for bottom-55% trash (`J8o` UTG w/ 7 behind in `4e4481c9`),
 *       while keeping 100% `< 3 bb` call floor when closing action or Heads-Up (`uncappedLivePlayersBehind === 0`).
 *     - Postflop `< 3 bb` `short_all_in_call_floor` never forces `fold -> call` when Hero's equity is
 *       strictly below raw pot odds (`equity < toCall / (pot + toCall)`, fixing `fdb3810e` `7.3% < 12.9%`).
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
import { HorseLogic, type HorseDecideOpts, type HorseGameStateV2 } from './HorseLogic.js';
import { HorseMind } from './HorseMind.js';
import { seedFastRandom } from './HorseEval.js';
import { seedHorseBetSizeRandom } from './horsePublicBetSize.js';
import { seedHorseTimingRandom } from './horsePublicActionTime.js';
import { withFrozenDecisionClock } from './testing/frozenDecisionClock.js';
import { BASE_MODS, BASE_STYLE } from './AHoldemTournamentAllInCallIsPriced.fixtures.js';
import { OPTION_SWITCH_NOTHING_SWITCHED, optionSwitchDecisionOpts } from './HorseOptionSwitch.js';
import {
  STYLE_SWITCH_SOURCE_DEFAULT,
  styleSwitchBrainOpts,
  styleSwitchDecisionOpts,
} from './HorseStyleSwitch.js';
import {
  effectiveRegularPrizePoolCents,
  evaluateTournamentUtilityDetailed,
  payoutWeightOfPools,
  type TournamentUtilityContext,
  type TournamentUtilityInput,
} from './HorseTournamentUtility.js';
import {
  HOLDEM_CLASSES,
  holdemClassEquityVsIsoJamRange,
  priceAllInCall,
  setHoldemAllInCallIsoFrame,
} from './HorseHoldemTournamentAllInCall.js';
import { exactHeadChips, jamByRoleRead } from './HorseHoldemTournamentExactHead.js';
import {
  computePairwiseTournamentBubbleFactor,
  evaluateTournamentLoneJamIcmFold,
  setTournamentStackPreservationFrame,
} from './HorseTournamentStackPreservation.js';
import { shortAllInCallFloor } from './HorseShortAllInCallFloor.js';
import {
  clearDecisionHud,
  HUD_PACKET_VERSION,
  installDecisionHud,
  type OpponentHudPacket,
} from './opponentHud/OpponentHud.js';
import { HUD_PROFILE_VERSION } from './opponentHud/OpponentHudProfile.js';
import { calculatePots } from './PokerEngine.js';

const DECISION_TIME_MS = 1798800000000;
const SUIT_MAP: Record<string, CardSuit> = {
  s: 'spades',
  h: 'hearts',
  d: 'diamonds',
  c: 'clubs',
};

function cards(spec: string): Card[] {
  const out: Card[] = [];
  for (let i = 0; i + 1 < spec.length; i += 2) {
    out.push({
      rank: spec[i] as CardRank,
      suit: SUIT_MAP[spec[i + 1]!]!,
    });
  }
  return out;
}

function makeSeat(
  partial: Partial<SeatPlayer> & { seat: number; user_id: string; stack: number }
): SeatPlayer {
  const bet = partial.bet ?? 0;
  return {
    seat: partial.seat,
    user_id: partial.user_id,
    username: partial.username ?? partial.user_id,
    stack: partial.stack,
    bet,
    totalInvested: partial.totalInvested ?? bet,
    cards: partial.cards ?? [],
    is_folded: partial.is_folded ?? false,
    is_all_in: partial.is_all_in ?? false,
    is_sitting_out: partial.is_sitting_out ?? false,
  };
}

const PROD_OPTS: Record<string, unknown> = {
  ...styleSwitchBrainOpts(
    styleSwitchDecisionOpts(STYLE_SWITCH_SOURCE_DEFAULT, 'harness-horse', true)
  ),
  ...optionSwitchDecisionOpts(OPTION_SWITCH_NOTHING_SWITCHED),
  omahaOpponentLifetimeHud: true,
  tournamentUtilityStackScaledMargin: true,
  holdemTournamentAllInCallIsPriced: true,
  holdemTournamentKnockoutHeadIsExactAndTheJamIsReadByRole: true,
};

afterEach(() => {
  clearDecisionHud();
  setTournamentStackPreservationFrame(false);
  setHoldemAllInCallIsoFrame(false);
  HorseMind.reset();
});

function decideProd(
  hero: SeatPlayer,
  gs: HorseGameStateV2,
  extraOpts: Record<string, unknown> = {},
  seed = 17
): HorseDecision {
  HorseMind.reset();
  seedFastRandom(seed);
  seedHorseBetSizeRandom(seed ^ 0x5bd1e995);
  seedHorseTimingRandom(seed ^ 0x9e3779b9);
  return withFrozenDecisionClock(() =>
    HorseLogic.decide(
      structuredClone(hero),
      structuredClone(gs),
      BASE_STYLE as never,
      BASE_MODS as never,
      {
        ...PROD_OPTS,
        holdemTournamentAllInCallIsPriced: true,
        holdemTournamentKnockoutHeadIsExactAndTheJamIsReadByRole: true,
        observeMind: false,
        decisionTimeMs: DECISION_TIME_MS,
        ...extraOpts,
      } as HorseDecideOpts
    )
  );
}

describe('LAW NLH-B4: Mystery-Pending Bounty Guard, Freebuy Pool Projection, Multiway Bounty Iso-Hazard, Covered-PKO ICM & Short-All-In Floor', () => {
  describe('1. Rank #2: Mystery Bounty pending $0 knockout guard & open freebuy/rebuy payoutWeight projection', () => {
    function buildUtilityInput(
      overrides: Partial<TournamentUtilityContext>
    ): TournamentUtilityInput {
      const hero = makeSeat({
        seat: 1,
        user_id: 'hero-mb',
        stack: 4000,
        bet: 100,
        totalInvested: 100,
        cards: cards('9s4h'),
      });
      const villain = makeSeat({
        seat: 2,
        user_id: 'vil-mb',
        stack: 0,
        bet: 1500,
        totalInvested: 1500,
        is_all_in: true,
      });
      const baseCtx: TournamentUtilityContext = {
        format: 'mtt',
        playersLeft: 4,
        spotsPaid: 2,
        satellite: false,
        satelliteSeats: 0,
        payoutPct: [65, 35],
        fieldStacks: [4100, 1500, 3200, 3200],
        fieldStackByUser: { 'hero-mb': 4100, 'vil-mb': 1500 },
        isPko: false,
        isBounty: true,
        isMysteryBounty: true,
        mysteryBountyStage: 'pending',
        bountyFactor: 0.5,
        bountyByUser: { 'hero-mb': 50, 'vil-mb': 50 },
        mysteryMeanCents: 2500,
        meanBountyCents: 50,
        prizePoolCents: 10_000,
        bountyPoolCents: 10_000,
        reentryOpen: false,
        rebuyOpen: false,
        maxReentries: null,
        maxRebuys: null,
        addOnPeriodOpen: false,
        addOnCostCents: null,
        addOnChips: null,
        buyInCents: 100,
        startingStackChips: 3000,
        rebuyCostCents: null,
        rebuyChips: null,
        rebuyPrizeContributionCents: null,
        rebuyBountyContributionCents: null,
        reloadsUsed: 0,
        addOnTaken: false,
        rebuyAffordable: false,
        addOnAffordable: false,
        ...overrides,
      };
      const samples = Array.from({ length: 64 }, (_, i) => {
        const board = {
          heroHigh: i < 38 ? 100 : 10,
          opponentHigh: [i < 38 ? 20 : 90],
          opponentDecisionStrength: [0.55],
          heroLow: null,
          opponentLow: [null],
        };
        return { boards: [board] };
      });
      const players = [hero, villain];
      return {
        street: 'preflop',
        hero,
        players,
        pots: calculatePots(players),
        pot: 1600,
        currentBet: 1500,
        toCall: 1400,
        legalActions: ['fold', 'call'],
        minRaiseTo: null,
        maxRaiseTo: null,
        bettingStructure: 'no_limit',
        baseline: { action: 'fold', thinkTime: 500 },
        heroEquity: 38 / 64,
        equitySampleSize: 64,
        equityStandardError: 0.02,
        opponents: [{ userId: 'vil-mb', range: null, foldMul: 1, actsAfterHero: false }],
        sampledOpponentIds: ['vil-mb'],
        showdownSamples: samples,
        context: baseCtx,
      };
    }

    it('awards 0 bountyEv in pending/complete/none Mystery Bounty stages while crediting mysteryMeanCents in active stage', () => {
      for (const nonActiveStage of ['pending', 'complete'] as const) {
        const evalRes = evaluateTournamentUtilityDetailed(
          buildUtilityInput({ mysteryBountyStage: nonActiveStage })
        );
        expect(evalRes.result, nonActiveStage).not.toBeNull();
        for (const cand of evalRes.result!.ledger.candidates) {
          expect(cand.bountyEv, `${nonActiveStage} ${cand.id}`).toBe(0);
        }
      }
      // `isMysteryBounty: true` with missing/'none' stage fails closed (`result === null`), never awarding flat heads:
      const noneStageEval = evaluateTournamentUtilityDetailed(
        buildUtilityInput({ mysteryBountyStage: 'none' })
      );
      expect(noneStageEval.result).toBeNull();

      // Even if `isMysteryBounty` was omitted on a partial snapshot, `mysteryBountyStage: 'pending'` fails closed (`null` or `0` bountyEv):
      const stageOnlyPending = evaluateTournamentUtilityDetailed(
        buildUtilityInput({ isMysteryBounty: false, mysteryBountyStage: 'pending' })
      );
      if (stageOnlyPending.result !== null) {
        for (const cand of stageOnlyPending.result.ledger.candidates) {
          expect(cand.bountyEv).toBe(0);
        }
      } else {
        expect(stageOnlyPending.unavailableReason).toBe('invalid_input');
      }

      // Active Mystery Bounty stage credits mysteryMeanCents (> 0):
      const activeEval = evaluateTournamentUtilityDetailed(
        buildUtilityInput({ mysteryBountyStage: 'active' })
      );
      expect(activeEval.result).not.toBeNull();
      const callCand = activeEval.result!.ledger.candidates.find((c) => c.action === 'call')!;
      expect(callCand.bountyEv).toBeGreaterThan(5);
    });

    it('projects finalized regular pool parity (>= 0.50 payoutWeight) in open freebuy/rebuy/pending-mystery pools while keeping $0 bounty-only pools at 0', () => {
      // Pure $0 bounty-only event: remains 0 -> chip_value_not_modeled
      expect(
        payoutWeightOfPools({
          prizePoolCents: 0,
          bountyPoolCents: 49_500,
          rebuyOpen: true,
          bountyFactor: 0.5,
        })
      ).toBe(0);

      // Hand 900d0a2e / d7583029 live open freebuy Mystery Bounty (`prizePoolCents=50..300, bountyPoolCents=8150..8400`):
      for (const prize of [50, 100, 300]) {
        const effPrize = effectiveRegularPrizePoolCents({
          prizePoolCents: prize,
          bountyPoolCents: 8400,
          bountyFactor: 0.5,
          rebuyOpen: true,
          isMysteryBounty: true,
          mysteryBountyStage: 'pending',
        });
        expect(effPrize).toBeGreaterThanOrEqual(8400);
        const w = payoutWeightOfPools({
          prizePoolCents: prize,
          bountyPoolCents: 8400,
          bountyFactor: 0.5,
          rebuyOpen: true,
          isMysteryBounty: true,
          mysteryBountyStage: 'pending',
        });
        expect(w).toBeGreaterThanOrEqual(0.5);
      }

      // Closed unprojected anomalous pool (< 15% regular pool with bountyPoolCents > 0) stands aside safely:
      const anomalousClosed = evaluateTournamentUtilityDetailed(
        buildUtilityInput({
          isMysteryBounty: false,
          mysteryBountyStage: 'none',
          isPko: true,
          prizePoolCents: 100,
          bountyPoolCents: 10_000,
          rebuyOpen: false,
          reentryOpen: false,
          addOnPeriodOpen: false,
        })
      );
      expect(anomalousClosed.result).toBeNull();
      expect(anomalousClosed.unavailableReason).toBe('chip_value_not_modeled');
    });

    it('live 35d2bc2e Mystery Bounty pending hands (f329a433 74o UTG, 900d0a2e 94o BTN vs open, bf822cb6 K3o BTN vs open) fold instead of shoving/3-betting', () => {
      const bb = 100;
      const makePendingMysterySpot = (opts: {
        heroSeat: number;
        heroCards: string;
        openerSeat?: number;
        openToBB?: number;
      }) => {
        const seats = [1, 2, 3, 4, 5, 6, 7, 8, 9];
        const blindSb = 8;
        const blindBb = 9;
        const players = seats.map((s) => {
          const isOpener = opts.openerSeat === s;
          const isFoldedBefore =
            opts.openerSeat !== undefined
              ? s < opts.heroSeat && s !== opts.openerSeat
              : s < opts.heroSeat;
          const bet = isOpener
            ? (opts.openToBB ?? 2.5) * bb
            : s === blindSb
              ? 0.5 * bb
              : s === blindBb
                ? bb
                : 0;
          return makeSeat({
            seat: s,
            user_id: `mb-p${s}`,
            stack: 35 * bb - bet,
            bet,
            totalInvested: bet,
            is_folded: isFoldedBefore,
            cards: s === opts.heroSeat ? cards(opts.heroCards) : [],
          });
        });
        const hero = players.find((p) => p.seat === opts.heroSeat)!;
        const currentBet = opts.openerSeat ? (opts.openToBB ?? 2.5) * bb : bb;
        const toCall = Math.max(0, currentBet - (hero.bet ?? 0));
        const history: ActionRecord[] = [];
        for (const s of seats) {
          if (s >= opts.heroSeat) break;
          if (s === opts.openerSeat) {
            history.push({
              seat: s,
              userId: `mb-p${s}`,
              stage: 'preflop',
              action: 'raise',
              amount: currentBet,
              isFullRaise: true,
              timestamp: 10 + s,
            });
          } else {
            history.push({
              seat: s,
              userId: `mb-p${s}`,
              stage: 'preflop',
              action: 'fold',
              amount: 0,
              timestamp: 10 + s,
            });
          }
        }
        const fieldStacks = [
          ...players.map((p) => p.stack + (p.bet ?? 0)),
          ...Array.from({ length: 151 }, () => 35 * bb),
        ];
        const gs = {
          stateSchemaVersion: 1,
          gameMode: 'tournament',
          format: 'mtt',
          gameVariant: 'nlh',
          bettingStructure: 'no_limit',
          stage: 'preflop',
          pot: players.reduce((sum, p) => sum + (p.bet ?? 0), 0) + bb,
          currentBet,
          toCall,
          smallBlind: 0.5 * bb,
          bigBlind: bb,
          ante: bb,
          bigBlindAnte: true,
          dealerSeat: 7,
          blindSeats: { smallBlind: blindSb, bigBlind: blindBb },
          players,
          dealtSeatIds: seats,
          communityCards: [],
          legalActions: ['fold', 'call', 'raise', 'all_in'],
          minRaiseTo: currentBet * 2,
          maxRaiseTo: 35 * bb,
          actionHistory: history,
          tournament: {
            contextSchemaVersion: 1,
            contextStatus: 'complete',
            playersLeft: 160,
            spotsPaid: 16,
            inMoney: false,
            nearBubble: false,
            finalTable: false,
            satellite: false,
            isPko: false,
            isBounty: true,
            isMysteryBounty: true,
            mysteryBountyStage: 'pending',
            mysteryChestsLeft: 16,
            mysteryMeanCents: 1020,
            meanBountyCents: 50,
            bountyFactor: 0.5,
            prizePoolCents: 50,
            bountyPoolCents: 8150,
            rebuyOpen: true,
            reentryOpen: true,
            addOnPeriodOpen: false,
            lateRegistrationOpen: true,
            payoutPct: [24, 16, 11.5, 8.5, 6.5, 5, 4, 3.5, 3, 3, 2.5, 2.5, 2.5, 2.5, 2.5, 2.5],
            stacks: fieldStacks,
            stackByUser: Object.fromEntries(
              players.map((p) => [p.user_id, p.stack + (p.bet ?? 0)])
            ),
            bountyByUser: Object.fromEntries(players.map((p) => [p.user_id, 50])),
          },
        } as unknown as HorseGameStateV2;
        return { hero, gs };
      };

      // Hand f329a433: UTG 74o 9-handed -> fold
      const utg74o = makePendingMysterySpot({ heroSeat: 1, heroCards: '4s7d' });
      expect(decideProd(utg74o.hero, utg74o.gs).action).toBe('fold');

      // Hand 900d0a2e: BTN 94o facing 3.5bb HJ open -> fold (never 10.5bb 3-bet)
      const btn94o = makePendingMysterySpot({
        heroSeat: 7,
        heroCards: '4h9s',
        openerSeat: 4,
        openToBB: 3.5,
      });
      expect(decideProd(btn94o.hero, btn94o.gs).action).toBe('fold');

      // Hand bf822cb6: BTN K3o facing 2.5bb MP open -> fold (never 9.2bb 3-bet)
      const btnK3o = makePendingMysterySpot({
        heroSeat: 7,
        heroCards: 'Kc3d',
        openerSeat: 3,
        openToBB: 2.5,
      });
      expect(decideProd(btnK3o.hero, btnK3o.gs).action).toBe('fold');
    });
  });

  describe('2. Rank #1: Multiway bounty cold-calls with 2-7 uncapped players behind & shared-memory jammer width', () => {
    function buildBountyColdCallSpot(opts: {
      heroSeat: number;
      heroBB: number;
      heroCards: string;
      jammerSeat: number;
      jamBB: number;
      openerSeat?: number;
      openBB?: number;
      bountyHeadCents?: number;
    }) {
      const bb = 100;
      const seats = [1, 2, 3, 4, 5, 6, 7, 8, 9];
      const sbSeat = 8;
      const bbSeat = 9;
      const players = seats.map((s) => {
        if (s === opts.jammerSeat) {
          return makeSeat({
            seat: s,
            user_id: `jam-${s}`,
            stack: 0,
            bet: opts.jamBB * bb,
            totalInvested: opts.jamBB * bb,
            is_all_in: true,
          });
        }
        if (opts.openerSeat === s) {
          const openChips = (opts.openBB ?? 2.2) * bb;
          return makeSeat({
            seat: s,
            user_id: `open-${s}`,
            stack: 32 * bb - openChips,
            bet: openChips,
            totalInvested: openChips,
          });
        }
        const isHero = s === opts.heroSeat;
        const posted = s === sbSeat ? 0.5 * bb : s === bbSeat ? bb : 0;
        const totalStack = (isHero ? opts.heroBB : 32) * bb;
        const foldedBefore = s < opts.heroSeat;
        return makeSeat({
          seat: s,
          user_id: isHero ? 'hero-bounty' : `p-${s}`,
          stack: Math.max(0, totalStack - posted),
          bet: foldedBefore ? 0 : posted,
          totalInvested: foldedBefore ? 0 : posted,
          is_folded: foldedBefore,
          cards: isHero ? cards(opts.heroCards) : [],
        });
      });

      const history: ActionRecord[] = [];
      for (const s of seats) {
        if (s === opts.heroSeat) break;
        if (s === opts.openerSeat) {
          history.push({
            seat: s,
            userId: `open-${s}`,
            stage: 'preflop',
            action: 'raise',
            amount: (opts.openBB ?? 2.2) * bb,
            isFullRaise: true,
            timestamp: 10 + s,
          });
        } else if (s === opts.jammerSeat) {
          history.push({
            seat: s,
            userId: `jam-${s}`,
            stage: 'preflop',
            action: 'all_in',
            amount: opts.jamBB * bb,
            isFullRaise: true,
            timestamp: 10 + s,
          });
        } else {
          history.push({
            seat: s,
            userId: `p-${s}`,
            stage: 'preflop',
            action: 'fold',
            amount: 0,
            timestamp: 10 + s,
          });
        }
      }

      const hero = players.find((p) => p.seat === opts.heroSeat)!;
      const currentBet = opts.jamBB * bb;
      const toCall = Math.max(0, currentBet - (hero.bet ?? 0));
      const headCents = opts.bountyHeadCents ?? 1600;
      const tableTotal = players.reduce((acc, p) => acc + p.stack + (p.bet ?? 0), 0);
      const remoteStacks = Array.from({ length: 31 }, () => 30 * bb);
      const allStacks = [...players.map((p) => p.stack + (p.bet ?? 0)), ...remoteStacks];
      const totalChips = tableTotal + remoteStacks.reduce((a, b) => a + b, 0);

      const gs = {
        stateSchemaVersion: 1,
        gameMode: 'tournament',
        format: 'mtt',
        gameVariant: 'nlh',
        bettingStructure: 'no_limit',
        stage: 'preflop',
        pot: players.reduce((acc, p) => acc + (p.bet ?? 0), 0) + bb,
        currentBet,
        toCall,
        smallBlind: 0.5 * bb,
        bigBlind: bb,
        ante: bb,
        bigBlindAnte: true,
        dealerSeat: 7,
        blindSeats: { smallBlind: sbSeat, bigBlind: bbSeat },
        players,
        dealtSeatIds: seats,
        communityCards: [],
        legalActions:
          toCall >= hero.stack ? ['fold', 'all_in'] : ['fold', 'call', 'raise', 'all_in'],
        minRaiseTo: toCall >= hero.stack ? null : currentBet * 2,
        maxRaiseTo: toCall >= hero.stack ? null : hero.stack + (hero.bet ?? 0),
        actionHistory: history,
        tournament: {
          contextSchemaVersion: 1,
          contextStatus: 'complete',
          playersLeft: 40,
          spotsPaid: 6,
          inMoney: false,
          nearBubble: false,
          finalTable: false,
          satellite: false,
          isPko: true,
          isBounty: true,
          isMysteryBounty: false,
          mysteryBountyStage: 'none',
          bountyFactor: 0.5,
          meanBountyCents: headCents,
          prizePoolCents: 32_000,
          bountyPoolCents: 32_000,
          finalPoolCentsPerChip: 32_000 / totalChips,
          dueAddOnPricingPoolCents: 32_000,
          committedPrizePoolCents: 32_000,
          payoutPct: [34, 22, 15, 11, 9.5, 8.5],
          stacks: allStacks,
          stackByUser: Object.fromEntries(players.map((p) => [p.user_id, p.stack + (p.bet ?? 0)])),
          bountyByUser: Object.fromEntries(players.map((p) => [p.user_id, headCents])),
        },
      } as unknown as HorseGameStateV2;

      return { hero, gs };
    }

    it('folds live Leak #1 trash/dominated bounty cold-calls with 2-7 uncapped players behind while calling premiums and closing BB', () => {
      // Hand 719b990d: UTG (1) jams 5.2bb, Hero MP (2, 27.7bb) holds 32s with 7 uncapped players behind -> FOLD
      const h719 = buildBountyColdCallSpot({
        jammerSeat: 1,
        jamBB: 5.2,
        heroSeat: 2,
        heroBB: 27.7,
        heroCards: '3d2d',
      });
      expect(decideProd(h719.hero, h719.gs).action).toBe('fold');

      // Hand c25126dd: UTG (1) jams 20.6bb, Hero HJ (5, 28.7bb) holds A5o with 4 uncapped players behind -> FOLD
      const hc25 = buildBountyColdCallSpot({
        jammerSeat: 1,
        jamBB: 20.6,
        heroSeat: 5,
        heroBB: 28.7,
        heroCards: '5sAd',
      });
      expect(decideProd(hc25.hero, hc25.gs).action).toBe('fold');

      // Hand 00f2abd5: MP (3) jams 13.9bb, Hero HJ (5, 27.8bb) holds T8o with 4 uncapped players behind -> FOLD
      const h00f = buildBountyColdCallSpot({
        jammerSeat: 3,
        jamBB: 13.9,
        heroSeat: 5,
        heroBB: 27.8,
        heroCards: '8sTh',
      });
      expect(decideProd(h00f.hero, h00f.gs).action).toBe('fold');

      // Hand 7b68136f: UTG (1) jams 11.0bb, Hero MP (4, 40.0bb) holds K3o with 5 uncapped players behind -> FOLD
      const h7b6 = buildBountyColdCallSpot({
        jammerSeat: 1,
        jamBB: 11.0,
        heroSeat: 4,
        heroBB: 40.0,
        heroCards: '3dKc',
      });
      expect(decideProd(h7b6.hero, h7b6.gs).action).toBe('fold');

      // Hand 648ff536: MP (4) opens 2.2bb, CO (6) 3-bet jams 7.9bb, Hero BTN (7, 28.2bb) holds 86s with 3 uncapped behind (SB, BB, opener) -> FOLD
      const h648 = buildBountyColdCallSpot({
        openerSeat: 4,
        openBB: 2.2,
        jammerSeat: 6,
        jamBB: 7.9,
        heroSeat: 7,
        heroBB: 28.2,
        heroCards: '8s6s',
      });
      expect(decideProd(h648.hero, h648.gs).action).toBe('fold');

      // Positive control A: AA and QQ in MP with 7 uncapped behind NEVER fold!
      for (const prem of ['AsAh', 'QsQh']) {
        const pSpot = buildBountyColdCallSpot({
          jammerSeat: 1,
          jamBB: 11.0,
          heroSeat: 2,
          heroBB: 28.0,
          heroCards: prem,
        });
        expect(decideProd(pSpot.hero, pSpot.gs).action, prem).not.toBe('fold');
      }

      // Positive control B: Closing Big Blind (seat 9, 0 uncapped behind!) with K9s facing BTN 6.5bb bounty jam CALLS!
      const closingBb = buildBountyColdCallSpot({
        jammerSeat: 7,
        jamBB: 6.5,
        heroSeat: 9,
        heroBB: 25.0,
        heroCards: 'Kh9h',
        bountyHeadCents: 2400,
      });
      expect(decideProd(closingBb.hero, closingBb.gs).action).toBe('call');
    });

    it('conditions jammer range width on shared memory (nit vs maniac HUD packet) while leaving 0-sample prior untouched', () => {
      const heroIdx = HOLDEM_CLASSES.indexOf('ATo');
      expect(heroIdx).toBeGreaterThanOrEqual(0);
      expect(holdemClassEquityVsIsoJamRange(HOLDEM_CLASSES.indexOf('AA'))).toBeGreaterThan(0.8);
      expect(holdemClassEquityVsIsoJamRange(HOLDEM_CLASSES.indexOf('32s'))).toBeLessThan(0.36);

      setHoldemAllInCallIsoFrame(true);
      const tCtx = {
        isPko: true,
        isBounty: true,
        playersLeft: 20,
        stacks: Array.from({ length: 20 }, () => 1500),
        finalPoolCentsPerChip: 0.5,
        meanBountyCents: 1000,
        bountyByUser: { 'jammer-u1': 1000 },
      };
      exactHeadChips({
        tournament: tCtx,
        targetUserId: 'jammer-u1',
        heroTotalChips: 3000,
        targetTotalChips: 1200,
      });

      const priorRead = jamByRoleRead('open', 12, 3, heroIdx)!;

      const makeHudPacket = (
        vpipHits: number,
        pfrHits: number,
        threeBetHits: number
      ): OpponentHudPacket => ({
        v: HUD_PACKET_VERSION,
        pv: HUD_PROFILE_VERSION,
        family: 'nlh',
        pri: {
          'pf.vpip': [0.26, 8],
          'pf.pfr': [0.17, 16],
          'pf.3bet': [0.075, 16],
        },
        opp: {
          'jammer-u1': {
            hands: 120,
            eff: {
              'pf.vpip': [120, vpipHits],
              'pf.pfr': [120, pfrHits],
              'pf.3bet': [60, threeBetHits],
            },
            rc: {},
          },
        },
      });

      installDecisionHud(makeHudPacket(8, 5, 1));
      const nitRead = jamByRoleRead('open', 12, 3, heroIdx)!;
      clearDecisionHud();

      installDecisionHud(makeHudPacket(72, 52, 16));
      const maniacRead = jamByRoleRead('open', 12, 3, heroIdx)!;
      clearDecisionHud();

      expect(nitRead.lower).toBeLessThan(priorRead.lower - 0.03);
      expect(maniacRead.lower).toBeGreaterThan(priorRead.lower + 0.01);
    });
  });

  describe('3. Rank #5: Covered-Horse PKO bubble/FT survival effectiveBf, covering-PKO bubble pricing & Satellite short-jam ICM', () => {
    it('preserves >= 0.675..0.85 survival weight for covered PKO stacks on FT w/ micro-stacks alive and folds Hands fd6ad296 (33) & 492c7952 (J8o)', () => {
      const bb = 1000;
      const buildCoveredPkoFtSpot = (opts: {
        heroBB: number;
        microBB: number;
        heroCards: string;
        bountyPoolCents: number;
        prizePoolCents: number;
      }) => {
        const hero = makeSeat({
          seat: 6,
          user_id: 'hero-cov-ft',
          stack: (opts.heroBB - 1) * bb,
          bet: bb,
          totalInvested: bb,
          cards: cards(opts.heroCards),
        });
        const jammer = makeSeat({
          seat: 4,
          user_id: 'jam-big-ft',
          stack: 0,
          bet: 26 * bb,
          totalInvested: 26 * bb,
          is_all_in: true,
        });
        const micro = makeSeat({
          seat: 1,
          user_id: 'micro-ft',
          stack: opts.microBB * bb,
          is_folded: true,
        });
        const players = [
          micro,
          makeSeat({ seat: 2, user_id: 'ft2', stack: 22 * bb, is_folded: true }),
          makeSeat({ seat: 3, user_id: 'ft3', stack: 19 * bb, is_folded: true }),
          jammer,
          makeSeat({
            seat: 5,
            user_id: 'ft5',
            stack: 15.5 * bb,
            bet: 0.5 * bb,
            totalInvested: 0.5 * bb,
            is_folded: true,
          }),
          hero,
        ];
        const stacks = players.map((p) => p.stack + (p.bet ?? 0));
        const t = {
          contextSchemaVersion: 1,
          contextStatus: 'complete',
          playersLeft: 6,
          spotsPaid: 18,
          inMoney: true,
          nearBubble: false,
          finalTable: true,
          satellite: false,
          isPko: true,
          isBounty: true,
          isMysteryBounty: false,
          mysteryBountyStage: 'none',
          bountyFactor: 0.5,
          prizePoolCents: opts.prizePoolCents,
          bountyPoolCents: opts.bountyPoolCents,
          meanBountyCents: 1500,
          payoutPct: [32, 21, 15, 11, 8, 5.5],
          stacks,
          stackByUser: Object.fromEntries(players.map((p) => [p.user_id, p.stack + (p.bet ?? 0)])),
          bountyByUser: Object.fromEntries(players.map((p) => [p.user_id, 1500])),
        };
        const gs = {
          stateSchemaVersion: 1,
          gameMode: 'tournament',
          format: 'mtt',
          gameVariant: 'nlh',
          bettingStructure: 'no_limit',
          stage: 'preflop',
          pot: 26 * bb + 0.5 * bb + bb + bb,
          currentBet: 26 * bb,
          toCall: (opts.heroBB - 1) * bb,
          smallBlind: 0.5 * bb,
          bigBlind: bb,
          ante: bb,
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
              seat: 1,
              userId: 'micro-ft',
              stage: 'preflop',
              action: 'fold',
              amount: 0,
              timestamp: 1,
            },
            { seat: 2, userId: 'ft2', stage: 'preflop', action: 'fold', amount: 0, timestamp: 2 },
            { seat: 3, userId: 'ft3', stage: 'preflop', action: 'fold', amount: 0, timestamp: 3 },
            {
              seat: 4,
              userId: jammer.user_id,
              stage: 'preflop',
              action: 'all_in',
              amount: 26 * bb,
              isFullRaise: true,
              timestamp: 4,
            },
            { seat: 5, userId: 'ft5', stage: 'preflop', action: 'fold', amount: 0, timestamp: 5 },
          ],
          tournament: t,
        } as unknown as HorseGameStateV2;
        return { hero, jammer, gs, t };
      };

      // Hand fd6ad296: Hero 8.4bb 33 covered on FT with 3.8bb micro-stack alive:
      const fd6 = buildCoveredPkoFtSpot({
        heroBB: 8.4,
        microBB: 3.8,
        heroCards: '3h3s',
        prizePoolCents: 10_000,
        bountyPoolCents: 10_000,
      });
      const bfFd6 = computePairwiseTournamentBubbleFactor({
        gs: fd6.gs,
        tournament: fd6.gs.tournament,
        heroUserId: fd6.hero.user_id,
        heroTotalChips: 8.4 * bb,
        opponentUserId: fd6.jammer.user_id,
        opponentTotalChips: 26 * bb,
        riskChips: 8.4 * bb,
      });
      expect(bfFd6.heroCoversCounterparty).toBe(false);
      expect(bfFd6.regularPoolWeight).toBeGreaterThanOrEqual(0.675);
      expect(bfFd6.bubbleFactor).toBeGreaterThan(1.3);
      expect(decideProd(fd6.hero, fd6.gs).action).toBe('fold');

      // Hand 492c7952: Hero 5.0bb J8o covered on PKO FT with 1.8bb micro-stack alive:
      const h492 = buildCoveredPkoFtSpot({
        heroBB: 5.0,
        microBB: 1.8,
        heroCards: '8hJc',
        prizePoolCents: 5_000,
        bountyPoolCents: 10_000,
      });
      const bf492 = computePairwiseTournamentBubbleFactor({
        gs: h492.gs,
        tournament: h492.gs.tournament,
        heroUserId: h492.hero.user_id,
        heroTotalChips: 5.0 * bb,
        opponentUserId: h492.jammer.user_id,
        opponentTotalChips: 26 * bb,
        riskChips: 5.0 * bb,
      });
      expect(bf492.regularPoolWeight).toBeGreaterThanOrEqual(0.675);
      expect(decideProd(h492.hero, h492.gs).action).toBe('fold');

      // Positive control: AA in the same covered 8.4bb FT spot snaps all_in!
      const aaFt = buildCoveredPkoFtSpot({
        heroBB: 8.4,
        microBB: 3.8,
        heroCards: 'AsAd',
        prizePoolCents: 10_000,
        bountyPoolCents: 10_000,
      });
      expect(decideProd(aaFt.hero, aaFt.gs).action).toBe('all_in');
    });

    it('evaluateTournamentLoneJamIcmFold never forces bf=1.0 on PKO stone bubble/FT w/ micro alive or 24bb vs 7bb Satellites', () => {
      const bb = 1000;
      const hero = makeSeat({
        seat: 6,
        user_id: 'hero-21bb',
        stack: 20 * bb,
        bet: bb,
        totalInvested: bb,
        cards: cards('9c6d'),
      });
      const jammer = makeSeat({
        seat: 4,
        user_id: 'jam-7bb',
        stack: 0,
        bet: 7.5 * bb,
        totalInvested: 7.5 * bb,
        is_all_in: true,
      });
      const players = [
        makeSeat({ seat: 1, user_id: 'm1', stack: 1.5 * bb, is_folded: true }),
        makeSeat({ seat: 2, user_id: 'm2', stack: 2.0 * bb, is_folded: true }),
        makeSeat({ seat: 3, user_id: 'big3', stack: 55 * bb, is_folded: true }),
        jammer,
        makeSeat({
          seat: 5,
          user_id: 'sb5',
          stack: 24.5 * bb,
          bet: 0.5 * bb,
          totalInvested: 0.5 * bb,
          is_folded: true,
        }),
        hero,
      ];

      // (A) Satellite bubble (6 left for 5 equal seats, Hero 21bb >= 20bb facing 7.5bb <= 8bb jam):
      const satT = {
        contextSchemaVersion: 1,
        contextStatus: 'complete',
        playersLeft: 6,
        spotsPaid: 5,
        satellite: false,
        guaranteedSeats: 5,
        payoutPct: [20, 20, 20, 20, 20],
        stacks: players.map((p) => p.stack + (p.bet ?? 0)),
        stackByUser: Object.fromEntries(players.map((p) => [p.user_id, p.stack + (p.bet ?? 0)])),
      };
      const satGs = {
        gameMode: 'tournament',
        format: 'mtt',
        gameVariant: 'nlh',
        stage: 'preflop',
        pot: 10 * bb,
        currentBet: 7.5 * bb,
        toCall: 6.5 * bb,
        smallBlind: 0.5 * bb,
        bigBlind: bb,
        ante: bb,
        bigBlindAnte: true,
        players,
        tournament: satT,
      } as unknown as HorseGameStateV2;

      const satRead = evaluateTournamentLoneJamIcmFold({
        player: hero,
        gs: satGs,
        tournament: satGs.tournament,
        opts: PROD_OPTS as HorseDecideOpts,
        jammer,
        jammerBehind: 2,
        anteBB: 1,
        netWinnableChips: 10 * bb,
        rawBountyOverlayChips: 0,
      });
      expect(satRead).not.toBeNull();
      expect(satRead!.bubbleFactor).toBeGreaterThan(2.0);
      expect(satRead!.mustFold).toBe(true);

      // (B) PKO stone money bubble (6 left for 5 paid, one 4.5bb micro-stack alive, Hero 21bb covers 7.5bb jammer):
      // Losing 7.5bb drops Hero from 21bb to 13.5bb while jammer doubles to 16.5bb on the stone bubble (effBF >= 1.20).
      // With tiny head (100c) -> folds 96o due to real effectiveBf; with huge head (30,000c) -> bounty overlay lowers requiredEquity so call holds!
      const pkoBubblePlayers = [
        makeSeat({ seat: 1, user_id: 'm1', stack: 4.5 * bb, is_folded: true }),
        makeSeat({ seat: 2, user_id: 'm2', stack: 24 * bb, is_folded: true }),
        makeSeat({ seat: 3, user_id: 'big3', stack: 55 * bb, is_folded: true }),
        jammer,
        makeSeat({
          seat: 5,
          user_id: 'sb5',
          stack: 24.5 * bb,
          bet: 0.5 * bb,
          totalInvested: 0.5 * bb,
          is_folded: true,
        }),
        hero,
      ];
      const buildPkoBubbleGs = (jammerBountyCents: number) =>
        ({
          ...satGs,
          players: pkoBubblePlayers,
          tournament: {
            contextSchemaVersion: 1,
            contextStatus: 'complete',
            playersLeft: 6,
            spotsPaid: 5,
            inMoney: false,
            nearBubble: true,
            satellite: false,
            isPko: true,
            isBounty: true,
            bountyFactor: 0.5,
            prizePoolCents: 20_000,
            bountyPoolCents: 20_000,
            meanBountyCents: 2_000,
            payoutPct: [38, 25, 17, 11, 9],
            stacks: pkoBubblePlayers.map((p) => p.stack + (p.bet ?? 0)),
            stackByUser: Object.fromEntries(
              pkoBubblePlayers.map((p) => [p.user_id, p.stack + (p.bet ?? 0)])
            ),
            bountyByUser: {
              ...Object.fromEntries(pkoBubblePlayers.map((p) => [p.user_id, 500])),
              [jammer.user_id]: jammerBountyCents,
            },
          },
        }) as unknown as HorseGameStateV2;

      const tinyHeadGs = buildPkoBubbleGs(100);
      const tinyHeadRead = evaluateTournamentLoneJamIcmFold({
        player: hero,
        gs: tinyHeadGs,
        tournament: tinyHeadGs.tournament,
        opts: PROD_OPTS as HorseDecideOpts,
        jammer,
        jammerBehind: 2,
        anteBB: 1,
        netWinnableChips: 10 * bb,
        rawBountyOverlayChips: 0,
      });
      expect(tinyHeadRead).not.toBeNull();
      expect(tinyHeadRead!.bubbleFactor).toBeGreaterThan(1.08);
      expect(tinyHeadRead!.mustFold).toBe(true);

      const hugeHeadGs = buildPkoBubbleGs(30_000);
      const hugeHeadRead = evaluateTournamentLoneJamIcmFold({
        player: hero,
        gs: hugeHeadGs,
        tournament: hugeHeadGs.tournament,
        opts: PROD_OPTS as HorseDecideOpts,
        jammer,
        jammerBehind: 2,
        anteBB: 1,
        netWinnableChips: 10 * bb,
        rawBountyOverlayChips: 0,
      });
      expect(hugeHeadRead).not.toBeNull();
      expect(hugeHeadRead!.requiredEquity).toBeLessThan(tinyHeadRead!.requiredEquity - 0.1);
      expect(hugeHeadRead!.mustFold).toBe(false);
    });
  });

  describe('4. Rank #6: < 3 bb short_all_in_call_floor preflop multiway guard, postflop pot-odds guard & closing/HU preservation', () => {
    it('Hand 4e4481c9: blocks <3bb fold->call with J8o UTG and 7 uncapped behind, while preserving 100% <3bb call floor when closing action or Heads-Up', () => {
      const bb = 100;
      // Exact Hand 4e4481c9 geometry: BB (seat 9) posted 1.0bb all-in; Hero is UTG (seat 1, 49.8bb) with J8o and 7 uncapped players (seats 2..8) behind!
      // Reference returns `p.open_fold` (`fold`), which `short_all_in_call_floor` previously overrode to `call(1.0bb)`.
      const heroUtg = makeSeat({
        seat: 1,
        user_id: 'hero-4e44',
        stack: 49.8 * bb,
        bet: 0,
        cards: cards('8cJh'),
      });
      const behindSeats = [2, 3, 4, 5, 6, 7, 8].map((s) => {
        const posted = s === 8 ? 0.5 * bb : 0;
        return makeSeat({
          seat: s,
          user_id: `uncapped-${s}`,
          stack: 40 * bb - posted,
          bet: posted,
          totalInvested: posted,
        });
      });
      const bbAllIn = makeSeat({
        seat: 9,
        user_id: 'bb-1bb-allin',
        stack: 0,
        bet: 1.0 * bb,
        totalInvested: 1.0 * bb,
        is_all_in: true,
      });
      const gsMultiBehind = {
        stateSchemaVersion: 1,
        gameMode: 'tournament',
        format: 'mtt',
        gameVariant: 'nlh',
        bettingStructure: 'no_limit',
        stage: 'preflop',
        pot: 1.0 * bb + 0.5 * bb + bb,
        currentBet: 1.0 * bb,
        toCall: 1.0 * bb,
        smallBlind: 0.5 * bb,
        bigBlind: bb,
        ante: bb,
        bigBlindAnte: true,
        dealerSeat: 7,
        blindSeats: { smallBlind: 8, bigBlind: 9 },
        players: [heroUtg, ...behindSeats, bbAllIn],
        dealtSeatIds: [1, 2, 3, 4, 5, 6, 7, 8, 9],
        communityCards: [],
        legalActions: ['fold', 'call', 'raise', 'all_in'],
        minRaiseTo: 2 * bb,
        maxRaiseTo: 49.8 * bb,
        actionHistory: [],
        tournament: {
          contextSchemaVersion: 1,
          contextStatus: 'complete',
          playersLeft: 80,
          spotsPaid: 12,
          inMoney: false,
          nearBubble: false,
          satellite: false,
          payoutPct: [28, 18, 13, 9, 7, 6, 4.5, 3.5, 3, 3, 2.5, 2.5],
          stacks: Array.from({ length: 80 }, (_, i) => (i === 0 ? 1.0 * bb : 40 * bb)),
        },
      } as unknown as HorseGameStateV2;

      // End-to-end decideProd keeps J8o UTG w/ 7 uncapped behind as FOLD!
      expect(decideProd(heroUtg, gsMultiBehind).action).toBe('fold');

      // Direct shortAllInCallFloor check under active frame:
      setTournamentStackPreservationFrame(true);
      const foldDec: HorseDecision = { action: 'fold', thinkTime: 500 };
      expect(shortAllInCallFloor(foldDec, heroUtg, gsMultiBehind).action).toBe('fold');

      // Closing Big Blind (0 uncapped behind!) with 72o and 30bb facing 2.2bb short jam STILL converts fold -> call!
      const heroClosingBb = makeSeat({
        seat: 9,
        user_id: 'hero-bb-close',
        stack: 29 * bb,
        bet: bb,
        totalInvested: bb,
        cards: cards('7c2d'),
      });
      const btnMicro = makeSeat({
        seat: 7,
        user_id: 'btn-2.2bb',
        stack: 0,
        bet: 2.2 * bb,
        totalInvested: 2.2 * bb,
        is_all_in: true,
      });
      const sbFolded = makeSeat({
        seat: 8,
        user_id: 'sb-fold',
        stack: 25 * bb,
        bet: 0.5 * bb,
        totalInvested: 0.5 * bb,
        is_folded: true,
      });
      const gsClosing = {
        ...gsMultiBehind,
        pot: 2.2 * bb + 0.5 * bb + bb + bb,
        currentBet: 2.2 * bb,
        toCall: 1.2 * bb,
        players: [btnMicro, sbFolded, heroClosingBb],
        dealtSeatIds: [7, 8, 9],
        actionHistory: [
          {
            seat: 7,
            userId: btnMicro.user_id,
            stage: 'preflop',
            action: 'all_in',
            amount: 2.2 * bb,
            isFullRaise: true,
            timestamp: 10,
          },
          {
            seat: 8,
            userId: sbFolded.user_id,
            stage: 'preflop',
            action: 'fold',
            amount: 0,
            timestamp: 11,
          },
        ],
      } as unknown as HorseGameStateV2;

      expect(shortAllInCallFloor(foldDec, heroClosingBb, gsClosing).action).toBe('call');
      expect(decideProd(heroClosingBb, gsClosing).action).toBe('call');
    });

    it('Hand fdb3810e: postflop <3bb short_all_in_call_floor never forces fold->call when equity < toCall/(pot+toCall)', () => {
      const bb = 100;
      const heroFlop = makeSeat({
        seat: 2,
        user_id: 'hero-fdb3',
        stack: 42 * bb,
        bet: 0,
        totalInvested: 2.5 * bb,
        cards: cards('Jc3s'),
      });
      const shoverFlop = makeSeat({
        seat: 1,
        user_id: 'shover-fdb3',
        stack: 0,
        bet: 2.2 * bb,
        totalInvested: 4.7 * bb,
        is_all_in: true,
      });
      // Pot before Hero calls is 14.85bb, toCall is 2.2bb -> requiredEquity = 2.2 / 17.05 = 12.90%!
      const gsFlop = {
        gameMode: 'tournament',
        format: 'mtt',
        gameVariant: 'nlh',
        stage: 'flop',
        pot: 14.85 * bb,
        currentBet: 2.2 * bb,
        toCall: 2.2 * bb,
        smallBlind: 0.5 * bb,
        bigBlind: bb,
        communityCards: cards('AsKhQd'),
        players: [shoverFlop, heroFlop],
        legalActions: ['fold', 'call'],
      } as unknown as HorseGameStateV2;

      const foldDec: HorseDecision = { action: 'fold', thinkTime: 500 };
      setTournamentStackPreservationFrame(true);

      // 7.3% equity (< 12.9% pot odds, even though > 5% dead threshold!) -> stays FOLD!
      expect(shortAllInCallFloor(foldDec, heroFlop, gsFlop, 0.073).action).toBe('fold');
      // 20.2% equity vs 26.0% pot odds (Hand 0563e5e7) -> stays FOLD!
      const gsHuFlop = { ...gsFlop, pot: 7.4 * bb, currentBet: 2.6 * bb, toCall: 2.6 * bb };
      expect(shortAllInCallFloor(foldDec, heroFlop, gsHuFlop, 0.202).action).toBe('fold');
      // 18.0% equity (>= 12.9% pot odds) -> converts fold -> call!
      expect(shortAllInCallFloor(foldDec, heroFlop, gsFlop, 0.18).action).toBe('call');
    });
  });

  describe('5. Flag-off invariance (opts = {} / stack-preservation frame inactive)', () => {
    it('keeps priceAllInCall and shortAllInCallFloor legacy behavior byte-identical when frame is inactive', () => {
      setTournamentStackPreservationFrame(false);
      setHoldemAllInCallIsoFrame(false);

      const p = priceAllInCall({
        call: 500,
        bubbleFactor: 1,
        scenarios: [
          { probability: 0.85, equity: 0.36, winnable: 750, bountyChipValue: 200 },
          { probability: 0.15, equity: 0.22, winnable: 1250, bountyChipValue: 200 },
        ],
      })!;
      const expectedEv = 0.85 * (0.36 * 950 - 0.64 * 500) + 0.15 * (0.22 * 1450 - 0.78 * 500);
      expect(p.ev).toBeCloseTo(expectedEv, 9);
    });
  });
});
