/**
 * LAW: CROSS-GAME MULTI-ARCHETYPE LIVE-SWITCH CONFLICT, DETERMINISM & PRECEDENCE GATE (2026-12-30).
 *
 * Under the full live production switch table (docs/horse-option-switch-state.json: all 79 ON switches,
 * 3 SHADOW switches, and 35 OFF switches running together simultaneously, identically to live workers),
 * across 4 synthetic opponent HUD archetypes in shared memory (Unknown / Prior, Selective Nit,
 * Loose-Passive Calling Station, and Hyper-LAG Maniac) and across 7 validated game & format matrices
 * (NLH Cash, NLH Tournament, PLO4 Cash, PLO5 Cash, PLO6 Cash, PLO4 Tournament, and Bomb Pot), every
 * preflop, flop, turn, and river facing-bet and checked-to decision through HorseLogic.decide satisfies:
 *   1. Zero Live-Switch Conflict / Receipt Refusal: legal poker action on the authoritative menu,
 *      valid finite sizing (!Number.isNaN), zero thrown errors, zero brain_exception fallbacks, and
 *      zero horseDecisionReceiptRefusalForGates rejections.
 *   2. Zero Coin-Flip / Seed-Stream Drift: zero Math.random() draws, byte-identical action and amount
 *      on repeated runs from identical inputs, and identical action and amount across independent
 *      incoming RNG stream states on deterministic priced spots.
 *   3. One Policy For Every Opponent (Zero Identity Branching): swapping opponent metadata
 *      (is_horse: false vs is_horse: true, humanUserIds presence, and synthetic-opponent-alpha vs
 *      synthetic-opponent-beta) under identical HUD and HorseMind observation history produces the
 *      exact same action and exact same amount across every game and street.
 *   4. Validated Game-Specific Bidirectional Directionality (No Blanket Always-Call / Always-Fold):
 *      in PLO4 and PLO5 river facing-bet marginal bluff-catcher spots, continuing willingness satisfies
 *      maniacRank >= priorRank >= nitRank with strict maniacRank > nitRank on calibrated spots; and in
 *      PLO5 river checked-to missed-draw bluff spots after two streets of calls, Hero checks rather
 *      than firing air into a verified Loose-Passive Calling Station.
 */
// @reads-docs: docs/horse-option-switch-state.json
import { readFileSync } from 'node:fs';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type {
  ActionType,
  Card,
  CardRank,
  CardSuit,
  GameVariant,
  HandConfig,
  HorseDecision,
  SeatPlayer,
} from '../types.js';
import { enableBrainTelemetry, withDecisionFireScope } from './BrainTelemetry.js';
import { HandController } from './HandController.js';
import { replayProfiles } from './HorseComplaintReplay.js';
import { buildHorseDecisionRecordCore } from './HorseDecisionRecord.js';
import { streamStepsBetween } from './HorseEstimatesAreSeededPerNode.test-support.js';
import { saveFastRandom, seedFastRandom } from './HorseEval.js';
import { productionDecideOpts } from './HorseHoldemTournamentRaiseDefence.spots.js';
import { HorseLogic, type HorseDecideOpts, type HorseGameStateV2 } from './HorseLogic.js';
import { HorseMind, readScopeOf } from './HorseMind.js';
import { omahaSharedAggressorExpansionOf } from './HorseOmahaSharedAggressorWidth.js';
import { freshExploitCounters, type ExploitCounters } from './HorseOpponentExploit.js';
import { memoryVariant, opponentMemoryKey } from './HorseOpponentMemory.js';
import { parseOptionSwitchConfig } from './HorseOptionSwitch.js';
import { STYLE_SWITCH_OPTIONS, styleSwitchStatesFrom } from './HorseStyleSwitch.js';
import { buildTournamentMState } from './HorseTournamentPreflop.js';
import type { Deck } from './PokerEngine.js';
import { applyTableCommitmentCap } from './ServerTableEngineTurns.js';
import { horseVariantRulesFor } from './VariantRules.js';
import { horseDecisionReceiptRefusalForGates } from './horseDecision/responseValidation.js';
import { seedHorseTimingRandom } from './horsePublicActionTime.js';
import { seedHorseBetSizeRandom } from './horsePublicBetSize.js';
import {
  clearDecisionHud,
  HUD_PACKET_VERSION,
  installDecisionHud,
} from './opponentHud/OpponentHud.js';
import {
  HUD_FAMILIES,
  HUD_PROFILE_VERSION,
  type HudFamily,
} from './opponentHud/OpponentHudProfile.js';
import { decisionOpponentKnowledge } from './opponentKnowledge/decisionOpponentKnowledge.js';
import {
  controllerDecisionState,
  controllerSpotRandom,
} from './remainingVariants/RemainingVariantControllerSpots.test-support.js';

const LEGAL_POKER_ACTIONS = ['fold', 'check', 'call', 'bet', 'raise', 'all_in'] as const;
const AT_MS = 1_800_200_000_000;
const HERO_ID = 'synthetic-hero-seat';
const OPP_ALPHA_ID = 'synthetic-opponent-alpha';
const OPP_BETA_ID = 'synthetic-opponent-beta';
const THIRD_SEAT_ID = 'synthetic-seat-gamma';

const SUIT: Record<string, CardSuit> = { c: 'clubs', d: 'diamonds', h: 'hearts', s: 'spades' };
const cards = (spec: string): Card[] =>
  (spec.match(/../g) ?? []).map((x) => ({ rank: x[0] as CardRank, suit: SUIT[x[1]] }));

const CASH_PROFILE = replayProfiles('cash').find((p) => p.live)!;
const TOURNEY_PROFILE = replayProfiles('tournament').find((p) => p.live) ?? CASH_PROFILE;

type ArchetypeId = 'unknown_prior' | 'selective_nit' | 'calling_station' | 'hyper_lag_maniac';

const ARCHETYPES: readonly ArchetypeId[] = [
  'unknown_prior',
  'selective_nit',
  'calling_station',
  'hyper_lag_maniac',
] as const;

interface GameFormatMatrixSpec {
  readonly label: string;
  readonly variant: GameVariant;
  readonly isTournament: boolean;
  readonly bombPot: boolean;
  readonly boardCount?: 1 | 2;
  readonly streets: readonly ('preflop' | 'flop' | 'turn' | 'river')[];
}

const GAME_MATRICES: readonly GameFormatMatrixSpec[] = [
  {
    label: 'NLH Cash',
    variant: 'nlh',
    isTournament: false,
    bombPot: false,
    streets: ['preflop', 'flop', 'turn', 'river'],
  },
  {
    label: 'NLH Tournament',
    variant: 'nlh',
    isTournament: true,
    bombPot: false,
    streets: ['preflop', 'flop', 'turn', 'river'],
  },
  {
    label: 'PLO4 Cash',
    variant: 'plo4',
    isTournament: false,
    bombPot: false,
    streets: ['preflop', 'flop', 'turn', 'river'],
  },
  {
    label: 'PLO5 Cash',
    variant: 'plo5',
    isTournament: false,
    bombPot: false,
    streets: ['preflop', 'flop', 'turn', 'river'],
  },
  {
    label: 'PLO6 Cash',
    variant: 'plo6',
    isTournament: false,
    bombPot: false,
    streets: ['preflop', 'flop', 'turn', 'river'],
  },
  {
    label: 'PLO4 Tournament',
    variant: 'plo4',
    isTournament: true,
    bombPot: false,
    streets: ['preflop', 'flop', 'turn', 'river'],
  },
  {
    label: 'Bomb Pot',
    variant: 'plo5',
    isTournament: false,
    bombPot: true,
    boardCount: 1,
    streets: ['flop', 'turn', 'river'],
  },
] as const;

interface BuiltMatrixNode {
  readonly matrixLabel: string;
  readonly variant: GameVariant;
  readonly isTournament: boolean;
  readonly bombPot: boolean;
  readonly street: 'preflop' | 'flop' | 'turn' | 'river';
  readonly kind: 'checked_to' | 'facing_bet';
  readonly hero: SeatPlayer;
  readonly gs: HorseGameStateV2;
  readonly villainId: string;
}

let LIVE_PRODUCTION_OPTS: Record<string, unknown> = {};
let SNAPSHOT_COUNTS = { on: 0, shadow: 0, off: 0, total: 0 };
const MATRIX_NODES: BuiltMatrixNode[] = [];

function hudFamilyFor(variant: string): HudFamily | null {
  const lower = variant.toLowerCase();
  if ((HUD_FAMILIES as readonly string[]).includes(lower)) return lower as HudFamily;
  return null;
}

/**
 * Install one of the 4 synthetic 45-hand opponent HUD archetypes into BOTH:
 *   - OpponentHud packet (`installDecisionHud`, read by `decisionOpponentKnowledge` & HUD rules), and
 *   - HorseMind shared `exploitCounters` (read by `HorseMind` scoped/durable opponent style & exploit rules).
 * Zero real player names, handles, user_ids, or unshown hole cards are ever touched.
 */
function installOpponentArchetype(
  archetype: ArchetypeId,
  opponentId: string,
  variant: string,
  isTournament: boolean
): void {
  clearDecisionHud();
  HorseMind.setDecisionScope(null);
  HorseMind.reset();

  if (archetype === 'unknown_prior') return;

  const hands = 45;
  const mode = isTournament ? 'tournament' : 'cash';
  const family = hudFamilyFor(variant);

  // Archetype exact 45-hand profiles:
  // 2. Selective Nit: VPIP 14% (6.3/45), PFR 8% (3.6/45), 3-bet 2% (0.4/20), betWhenCheckedTo 14% (6.3/45), rare river raises
  // 3. Loose-Passive Calling Station: VPIP 68% (30.6/45), PFR 9% (4.05/45), 3-bet 2% (0.4/20), foldToBet 16% (7.2/45), calls every street
  // 4. Hyper-LAG Maniac: VPIP 78% (35.1/45), PFR 52% (23.4/45), 3-bet 26% (5.2/20), betWhenCheckedTo 68% (30.6/45), frequent raises
  const spec =
    archetype === 'selective_nit'
      ? {
          vpipRate: 0.14,
          pfrRate: 0.08,
          threeBetOpps: 20,
          threeBetRate: 0.02,
          foldTo3BetOpps: 10,
          foldTo3BetRate: 0.72,
          stabOppsPerStreet: 15,
          stabRate: 0.14,
          foldToBetOppsPerStreet: 15,
          foldToBetRate: 0.58,
          raiseVsBetOpps: 12,
          raiseVsBetRate: 0.02,
          riverRaiseOpps: 12,
          riverRaiseRate: 0.01,
        }
      : archetype === 'calling_station'
        ? {
            vpipRate: 0.68,
            pfrRate: 0.09,
            threeBetOpps: 20,
            threeBetRate: 0.02,
            foldTo3BetOpps: 12,
            foldTo3BetRate: 0.18,
            stabOppsPerStreet: 15,
            stabRate: 0.16,
            foldToBetOppsPerStreet: 15,
            foldToBetRate: 0.16,
            raiseVsBetOpps: 15,
            raiseVsBetRate: 0.03,
            riverRaiseOpps: 15,
            riverRaiseRate: 0.02,
          }
        : {
            vpipRate: 0.78,
            pfrRate: 0.52,
            threeBetOpps: 20,
            threeBetRate: 0.26,
            foldTo3BetOpps: 14,
            foldTo3BetRate: 0.12,
            stabOppsPerStreet: 15,
            stabRate: 0.68,
            foldToBetOppsPerStreet: 15,
            foldToBetRate: 0.22,
            raiseVsBetOpps: 15,
            raiseVsBetRate: 0.34,
            riverRaiseOpps: 15,
            riverRaiseRate: 0.32,
          };

  if (family !== null) {
    const vpipHits = Number((hands * spec.vpipRate).toFixed(2));
    const pfrHits = Number((hands * spec.pfrRate).toFixed(2));
    const openOpps = 24;
    const openHits = Number((openOpps * Math.min(0.95, spec.pfrRate * 1.35)).toFixed(2));
    const threeBetHits = Number((spec.threeBetOpps * spec.threeBetRate).toFixed(2));
    const foldTo3BetHits = Number((spec.foldTo3BetOpps * spec.foldTo3BetRate).toFixed(2));
    const stabN = spec.stabOppsPerStreet;
    const stabH = Number((stabN * spec.stabRate).toFixed(2));
    const fbN = spec.foldToBetOppsPerStreet;
    const fbH = Number((fbN * spec.foldToBetRate).toFixed(2));
    const fbHalfN = spec.foldToBetOppsPerStreet / 2;
    const fbHalfH = Number((fbHalfN * spec.foldToBetRate).toFixed(2));
    const riverCallHits = Number(
      (fbN * Math.max(0, 1 - spec.foldToBetRate - spec.riverRaiseRate)).toFixed(2)
    );
    const rBetH = Number((spec.raiseVsBetOpps * spec.raiseVsBetRate).toFixed(2));
    const rRiverH = Number((spec.riverRaiseOpps * spec.riverRaiseRate).toFixed(2));

    const counts: Record<string, [number, number]> = {
      'pf.vpip': [hands, vpipHits],
      'pf.pfr': [hands, pfrHits],
      'pf.open': [openOpps, openHits],
      'pf.3bet': [spec.threeBetOpps, threeBetHits],
      'pf.f3bet': [spec.foldTo3BetOpps, foldTo3BetHits],
      'f.betCk': [stabN, stabH],
      't.betCk': [stabN, stabH],
      'r.betCk': [stabN, stabH],
      'f.fBet': [fbN, fbH],
      't.fBet': [fbN, fbH],
      'r.fBet': [fbN, fbH],
      'r.cBet': [fbN, riverCallHits],
      'f.stab.hu': [stabN, stabH],
      't.stab.hu': [stabN, stabH],
      'r.stab.hu': [stabN, stabH],
      'f.fb.sm.hu': [fbHalfN, fbHalfH],
      'f.fb.bg.hu': [fbHalfN, fbHalfH],
      't.fb.sm.hu': [fbHalfN, fbHalfH],
      't.fb.bg.hu': [fbHalfN, fbHalfH],
      'r.fb.sm.hu': [fbHalfN, fbHalfH],
      'r.fb.bg.hu': [fbHalfN, fbHalfH],
      'f.rBet.s': [spec.raiseVsBetOpps, rBetH],
      't.rBet.s': [spec.raiseVsBetOpps, rBetH],
      'r.rBet.s': [spec.riverRaiseOpps, rRiverH],
    };

    installDecisionHud({
      v: HUD_PACKET_VERSION,
      pv: HUD_PROFILE_VERSION,
      family,
      pri: {},
      opp: {
        [opponentId]: {
          hands,
          lc: counts,
          eff: counts,
          rc: {},
        },
      },
    });
  }

  const totalStabOpps = spec.stabOppsPerStreet * 3;
  const totalFoldOpps = spec.foldToBetOppsPerStreet * 3;
  const riverFoldOpps = spec.foldToBetOppsPerStreet;
  const riverCallRate = Math.max(0, 1 - spec.foldToBetRate - spec.riverRaiseRate);

  const c: ExploitCounters = freshExploitCounters();
  c.hands = hands;
  c.vpip = hands * spec.vpipRate;
  c.pfr = hands * spec.pfrRate;
  c.rfiOpp = 24;
  c.rfi = Math.min(24, 24 * Math.min(0.95, spec.pfrRate * 1.35));
  c.threeBetOpp = spec.threeBetOpps;
  c.threeBet = spec.threeBetOpps * spec.threeBetRate;
  c.foldTo3BetOpp = spec.foldTo3BetOpps;
  c.foldTo3Bet = spec.foldTo3BetOpps * spec.foldTo3BetRate;
  c.betCheckedToOpp = totalStabOpps;
  c.betCheckedTo = totalStabOpps * spec.stabRate;
  c.foldToBetOpp = totalFoldOpps;
  c.foldToBet = totalFoldOpps * spec.foldToBetRate;
  c.riverCallOpp = riverFoldOpps;
  c.riverCall = riverFoldOpps * riverCallRate;
  c.fHands = 8;
  c.fPfr = 8 * spec.pfrRate;
  c.fRfiOpp = 4;
  c.fRfi = 4 * Math.min(0.95, spec.pfrRate * 1.35);
  c.fThreeBetOpp = 4;
  c.fThreeBet = 4 * spec.threeBetRate;
  c.fBetCheckedToOpp = 8;
  c.fBetCheckedTo = 8 * spec.stabRate;
  c.fFoldToBetOpp = 8;
  c.fFoldToBet = 8 * spec.foldToBetRate;
  c.fRiverCallOpp = 4;
  c.fRiverCall = 4 * riverCallRate;

  const map = (HorseMind as unknown as { exploitCounters: Map<string, ExploitCounters> })
    .exploitCounters;
  for (const dealt of [2, 3, 6]) {
    map.set(`${readScopeOf(variant, dealt)}|${opponentId}`, { ...c });
  }
  const mv = memoryVariant(variant);
  if (mv) {
    for (const sz of ['hu', 'short', 'full'] as const) {
      map.set(opponentMemoryKey(opponentId, mv, mode, sz), { ...c });
    }
  }
}

/**
 * Build authoritative checked-to and facing-bet decision states from a real HandController
 * across all 7 game/format matrices and their streets.
 */
function buildAuthoritativeMatrixNode(
  spec: GameFormatMatrixSpec,
  street: 'preflop' | 'flop' | 'turn' | 'river',
  kind: 'checked_to' | 'facing_bet',
  seedOffset: number
): BuiltMatrixNode {
  const mode = spec.isTournament ? 'tournament' : 'cash';
  const smallBlind = spec.isTournament ? 50 : 1;
  const bigBlind = spec.isTournament ? 100 : 2;
  const snap = (n: number) => (spec.isTournament ? Math.round(n) : Math.round(n * 100) / 100);

  // Seats: heads-up (2 seats) keeps seat roles crisp and lets seat 1 / seat 2 alternate
  // cleanly between checked-to (or unraised preflop option) and facing-bet / facing-raise.
  const config: HandConfig = {
    tableId: `w3d-gate-${spec.variant}-${mode}-${spec.bombPot ? 'bomb' : 'std'}-${street}-${kind}`,
    handNumber: 100 + seedOffset,
    gameVariant: spec.variant,
    smallBlind,
    bigBlind,
    ante: 0,
    isTournament: spec.isTournament,
    asset: 'chips',
    rakeConfig: { percent: spec.isTournament ? 0 : 5, cap: bigBlind * 3, noFlopNoDrop: true },
    ...(spec.bombPot
      ? {
          bombPot: {
            boardCount: spec.boardCount ?? 1,
            anteMultiplier: 2,
            triggerReason: 'every_n_hands' as const,
          },
        }
      : {}),
  };

  // Place synthetic villain and synthetic hero in seats 1 and 2 so the target street/kind lands on HERO_ID:
  // - In heads-up standard hands (dealer = seat 1 = SB, seat 2 = BB):
  //   - Preflop: SB (seat 1) acts first (facing BB: call/raise -> we treat SB limp -> BB option as checked_to,
  //     and SB raise -> BB decision as facing_bet!).
  //   - Postflop (standard & bomb pot with dealer = seat 1): BB (seat 2) acts first postflop; SB/BTN (seat 1) acts second!
  //     - For postflop `checked_to`: seat 2 (villain) checks -> seat 1 (hero) acts facing no bet (`toCall === 0`)!
  //     - For postflop `facing_bet`: seat 2 (villain) bets -> seat 1 (hero) acts facing a bet (`toCall > 0`)!
  const heroIsSeat2 = street === 'preflop';
  const seat1Id = heroIsSeat2 ? OPP_ALPHA_ID : HERO_ID;
  const seat2Id = heroIsSeat2 ? HERO_ID : OPP_ALPHA_ID;

  const players: SeatPlayer[] = [
    {
      seat: 1,
      user_id: seat1Id,
      username: heroIsSeat2 ? 'Seat-Alpha' : 'Seat-Hero',
      stack: 100 * bigBlind,
      bet: 0,
      totalInvested: 0,
      cards: [],
      is_folded: false,
      is_all_in: false,
      is_sitting_out: false,
      is_horse: true,
    } as SeatPlayer,
    {
      seat: 2,
      user_id: seat2Id,
      username: heroIsSeat2 ? 'Seat-Hero' : 'Seat-Alpha',
      stack: 100 * bigBlind,
      bet: 0,
      totalInvested: 0,
      cards: [],
      is_folded: false,
      is_all_in: false,
      is_sitting_out: false,
      is_horse: !heroIsSeat2 ? false : true,
    } as SeatPlayer,
  ];
  // Ensure the opponent seat starts with is_horse: false (human default) and hero with is_horse: true.
  for (const p of players) {
    p.is_horse = p.user_id === HERO_ID;
  }

  const controller = new HandController(config, players, 1);
  const deck = controller.getState().deck as unknown as Deck;
  const sorted = deck.getRemainingCards().sort((a, b) => {
    const l = `${a.suit}:${a.rank}`;
    const r = `${b.suit}:${b.rank}`;
    return l < r ? -1 : l > r ? 1 : 0;
  });
  const rng = controllerSpotRandom(20261230 + seedOffset * 977);
  for (let i = sorted.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [sorted[i], sorted[j]] = [sorted[j], sorted[i]];
  }
  deck.deal = (n = 1) => {
    if (sorted.length < n) throw new Error('matrix fixture exhausted physical deck');
    return sorted.splice(0, n);
  };
  deck.dealOne = () => deck.deal(1)[0];
  deck.remaining = () => sorted.length;
  deck.getRemainingCards = () => sorted.slice();

  const act = (seat: number, action: ActionType, amount?: number) => {
    if (!controller.performAction(seat, action, amount)) {
      throw new Error(
        `${spec.label} ${street} ${kind}: action ${action} ${amount ?? ''} by seat ${seat} refused`
      );
    }
  };

  controller.start();

  // Advance peacefully (calls/checks) until we reach `street`.
  for (let guard = 0; guard < 40; guard++) {
    const live = controller.getState();
    if (live.stage === street) break;
    const at = controllerDecisionState(controller, spec.variant as never, mode, config);
    if (!at) throw new Error(`${spec.label}: hand ended before ${street}`);
    act(at.hero.seat, at.state.legalActions?.includes('check') ? 'check' : 'call');
  }

  if (street === 'preflop') {
    const first = controllerDecisionState(controller, spec.variant as never, mode, config)!;
    const menu = controller.getAuthoritativeActionState(first.hero.user_id)!;
    if (kind === 'checked_to') {
      // SB completes (limps) -> BB (Hero) has the preflop option (`toCall === 0`, check/raise).
      act(first.hero.seat, 'call');
    } else {
      // SB raises to 3bb (or pot-limit max <= 3bb) -> BB (Hero) faces a preflop raise (`toCall > 0`).
      const target = snap(
        Math.min(
          menu.maxRaiseTo ?? 3 * bigBlind,
          Math.max(menu.minRaiseTo ?? 2 * bigBlind, 3 * bigBlind)
        )
      );
      act(first.hero.seat, 'raise', target);
    }
  } else {
    // Postflop (seat 2 = villain acts first, seat 1 = Hero acts second in position).
    const first = controllerDecisionState(controller, spec.variant as never, mode, config)!;
    const menu = controller.getAuthoritativeActionState(first.hero.user_id)!;
    if (kind === 'checked_to') {
      act(first.hero.seat, 'check');
    } else {
      const potNow = controller.getState().pot;
      const rawBet = Math.max(menu.minRaiseTo ?? bigBlind, potNow * 0.6);
      const target = snap(Math.min(menu.maxRaiseTo ?? rawBet, rawBet));
      act(first.hero.seat, 'bet', target);
    }
  }

  const spot = controllerDecisionState(controller, spec.variant as never, mode, config);
  if (!spot) throw new Error(`${spec.label} ${street} ${kind}: no decision state at Hero turn`);
  if (spot.hero.user_id !== HERO_ID) {
    throw new Error(
      `${spec.label} ${street} ${kind}: expected Hero (${HERO_ID}), got ${spot.hero.user_id}`
    );
  }

  const live = controller.getState();
  const actualBoards = controller.getActiveBoardCount();
  spot.state.bombPot = spec.bombPot;
  spot.state.boardCount = actualBoards;
  spot.state.communityCards = [...live.communityCards];
  spot.state.communityCards2 = [...(live.communityCards2 ?? [])];
  spot.state.communityCards3 = [...(live.communityCards3 ?? [])];
  spot.state.variantRules = horseVariantRulesFor(spec.variant);
  spot.state.allInOrFold = false;
  spot.state.bbjConfig = spot.state.bbjConfig ?? null;
  spot.state.humanUserIds = [OPP_ALPHA_ID];

  const baseTs = Date.UTC(2026, 11, 30, 6, 0, 0) + seedOffset * 60_000;
  spot.state.actionHistory?.forEach((rec, idx) => {
    rec.timestamp = baseTs + idx * 1_500;
  });

  const blinds = controller.getBlindSnapshot?.() ?? {
    smallBlind,
    bigBlind,
    ante: 0,
    bigBlindAnte: false,
  };
  spot.state.smallBlind = blinds.smallBlind;
  spot.state.bigBlind = blinds.bigBlind;
  spot.state.ante = blinds.ante;
  spot.state.bigBlindAnte = blinds.bigBlindAnte;

  if (spec.isTournament) {
    const n = live.players.length;
    const stackByUser = Object.fromEntries(
      live.players.map((p) => [p.user_id, p.stack + p.totalInvested])
    );
    const stacks = Object.values(stackByUser);
    const payoutPct = [65, 35];
    spot.state.tournament = {
      schemaVersion: 1,
      contextStatus: 'complete',
      contextIssues: [],
      sourceAgeMs: 0,
      tournamentId: `w3d-tourney-${spec.variant}`,
      tournamentType: 'MTT',
      tournamentStatus: 'RUNNING',
      gameVariant: spec.variant,
      entrants: 18,
      playersLeft: n,
      spotsPaid: n,
      avgStackChips: stacks.reduce((a, b) => a + b, 0) / n,
      medianStackChips: [...stacks].sort((a, b) => a - b)[Math.floor(n / 2)],
      seatsPerTable: 6,
      playersAtTable: n,
      currentLevel: 4,
      nearBubble: false,
      inMoney: true,
      registrationOpen: false,
      lateRegistrationOpen: false,
      registrationRequiresAuthorization: false,
      isPko: false,
      isBounty: false,
      isMysteryBounty: false,
      mysteryBountyStage: 'none',
      reentryAllowed: false,
      rebuyAllowed: false,
      addOnAvailable: false,
      onBreak: false,
      handForHand: false,
      handForHandExpected: false,
      mysteryTopLive: false,
      finalTable: true,
      satellite: false,
      satelliteSeats: 0,
      maxReentries: 0,
      maxRebuys: 0,
      addOnCost: null,
      addOnChips: null,
      addOnLevels: null,
      levelDurationMin: 10,
      levelElapsedMin: 5,
      nextBlindMult: 1.5,
      bountyFactor: 0,
      mysteryChestsLeft: 0,
      mysteryMeanCents: 0,
      mysteryTopCents: 0,
      meanBountyCents: 0,
      bountyByUser: {},
      payoutPct,
      stacks,
      stackByUser,
      currentSmallBlind: smallBlind,
      currentBigBlind: bigBlind,
      currentAnte: 0,
      anteType: 'none',
      nextSmallBlind: bigBlind,
      nextBigBlind: bigBlind * 2,
      nextAnte: 0,
      nextBlindInMin: 5,
      prizePoolCents: 250_000,
      bountyPoolCents: 0,
      reentryOpen: false,
      rebuyOpen: false,
      addOnPeriodOpen: false,
      reloadsUsed: 0,
      addOnTaken: false,
      rebuyAffordable: false,
      addOnAffordable: false,
      m: buildTournamentMState({
        stackChips: spot.hero.stack,
        smallBlind,
        bigBlind,
        ante: 0,
        anteType: 'none',
        playersAtTable: n,
        nextSmallBlind: bigBlind,
        nextBigBlind: bigBlind * 2,
        nextAnte: 0,
        minutesToNextLevel: 5,
        opponentStacks: live.players
          .filter((p) => p.user_id !== spot.hero.user_id)
          .map((p) => ({ userId: p.user_id, stackChips: p.stack })),
      }),
    } as never;
  }

  spot.state.commitmentCapRemaining = applyTableCommitmentCap(
    controller.getAuthoritativeActionState(spot.hero.user_id)!,
    spot.hero,
    spec.isTournament,
    0,
    bigBlind
  ).commitmentCapRemaining;

  if (kind === 'checked_to' && (spot.state.toCall ?? 0) !== 0) {
    throw new Error(`${spec.label} ${street} checked_to unexpectedly owed ${spot.state.toCall}`);
  }
  if (kind === 'facing_bet' && !((spot.state.toCall ?? 0) > 0)) {
    throw new Error(`${spec.label} ${street} facing_bet unexpectedly owed 0`);
  }

  return {
    matrixLabel: spec.label,
    variant: spec.variant,
    isTournament: spec.isTournament,
    bombPot: spec.bombPot,
    street,
    kind,
    hero: spot.hero,
    gs: spot.state,
    villainId: OPP_ALPHA_ID,
  };
}

/**
 * Execute one full-stack decision under the live production switch snapshot with a deterministic
 * microsecond-stepping clock on performance.now() so 4 ms policy-pack wall-clock budgets never
 * introduce OS-scheduler jitter on loaded CI shards, while counting any unseeded Math.random() calls.
 */
function runLiveSwitchDecision(
  heroInput: SeatPlayer,
  gsInput: HorseGameStateV2,
  opts: {
    archetype: ArchetypeId;
    opponentId: string;
    isTournament: boolean;
    rngSeed?: number;
    betSizeSeed?: number;
    timingSeed?: number;
  }
): {
  decision: HorseDecision;
  refusal: string | null;
  mathRandomCalls: number;
  streamSteps: number;
} {
  enableBrainTelemetry();
  const hero = structuredClone(heroInput);
  const gs = structuredClone(gsInput);
  const profile = opts.isTournament ? TOURNEY_PROFILE : CASH_PROFILE;

  installOpponentArchetype(opts.archetype, opts.opponentId, gs.gameVariant, opts.isTournament);

  const rngSeed = opts.rngSeed ?? 20261230;
  seedFastRandom(rngSeed);
  seedHorseBetSizeRandom(opts.betSizeSeed ?? rngSeed);
  seedHorseTimingRandom(opts.timingSeed ?? rngSeed);
  const rngBefore = saveFastRandom();

  const realPerfNow = performance.now.bind(performance);
  let mathRandomCalls = 0;
  let syntheticClockMs = 1_000;
  const mathRandomSpy = vi.spyOn(Math, 'random').mockImplementation(() => {
    mathRandomCalls++;
    return 0.5;
  });
  performance.now = () => {
    syntheticClockMs += 0.005;
    return syntheticClockMs;
  };

  try {
    const decideOpts: HorseDecideOpts = {
      ...(LIVE_PRODUCTION_OPTS as HorseDecideOpts),
      decisionTimeMs: AT_MS,
      observeMind: false,
      telemetry: true,
    };
    const scoped = withDecisionFireScope(() =>
      HorseLogic.decide(hero, gs, profile.style, profile.mods, decideOpts)
    );
    const record = buildHorseDecisionRecordCore(scoped.value, {
      ruleReceipts: scoped.ruleReceipts,
      tournamentNote: scoped.tournamentNote,
    });
    const refusal = horseDecisionReceiptRefusalForGates(
      structuredClone(scoped.value),
      String(gs.gameVariant).toLowerCase(),
      {
        player: hero,
        gameState: gs,
        decisionRoute: record.rt,
        omahaMathCore: LIVE_PRODUCTION_OPTS.omahaMathCore === true,
        oopReraiseRangeHolds:
          LIVE_PRODUCTION_OPTS.omahaOopReraiseRangeHoldsVsReraise === true ||
          LIVE_PRODUCTION_OPTS.holdemOopReraiseRangeHoldsVsReraise === true,
        omahaNonNutRaiseInLightning:
          LIVE_PRODUCTION_OPTS.omahaPricedRaiseNeverMakesNonNutRaise === true,
      },
      [LIVE_PRODUCTION_OPTS.omahaStrategyInPlo6 === true],
      [
        LIVE_PRODUCTION_OPTS.omahaTurnRiverRaiseIsPriced === true ||
          LIVE_PRODUCTION_OPTS.omahaBigBetCallsArePriced === true,
      ],
      [LIVE_PRODUCTION_OPTS.omahaPricedInLightning === true],
      [LIVE_PRODUCTION_OPTS.omahaSlowplayMixInLightning === true],
      [LIVE_PRODUCTION_OPTS.omahaBluffIsPricedAgainstTheTarget === true],
      [LIVE_PRODUCTION_OPTS.plo6FacingBetIsPriced === true],
      [LIVE_PRODUCTION_OPTS.omahaMultiwayIsPricedInTournaments === true],
      [LIVE_PRODUCTION_OPTS.plo6FacingBetIsPricedV2 === true],
      [LIVE_PRODUCTION_OPTS.plo6FacingBetIsLinePriced === true],
      [LIVE_PRODUCTION_OPTS.plo6RiverFacingBetIsCompositionPriced === true],
      [LIVE_PRODUCTION_OPTS.plo6RiverFacingBetIsPricedOnShownHands === true]
    );
    const rngAfter = saveFastRandom();
    return {
      decision: scoped.value,
      refusal,
      mathRandomCalls,
      streamSteps: streamStepsBetween(rngBefore, rngAfter),
    };
  } finally {
    mathRandomSpy.mockRestore();
    performance.now = realPerfNow;
  }
}

/** Swap opponent identity metadata (`user_id`, `username`, `is_horse`, `humanUserIds`, `stackByUser`) cleanly. */
function rewriteOpponentIdentity(
  gsInput: HorseGameStateV2,
  fromId: string,
  toId: string,
  toName: string,
  isHorse: boolean
): HorseGameStateV2 {
  const gs = structuredClone(gsInput);
  for (const p of gs.players) {
    if (p.user_id === fromId) {
      p.user_id = toId;
      p.username = toName;
      p.is_horse = isHorse;
    }
  }
  if (gs.actionHistory) {
    for (const a of gs.actionHistory) {
      if (a.userId === fromId) a.userId = toId;
    }
  }
  if (gs.pots) {
    for (const pot of gs.pots) {
      pot.eligiblePlayers = pot.eligiblePlayers.map((uid) => (uid === fromId ? toId : uid));
    }
  }
  gs.humanUserIds = isHorse ? [] : [toId];
  if (gs.tournament) {
    const t = gs.tournament as unknown as {
      stackByUser?: Record<string, number>;
      m?: { opponentStacks?: Array<{ userId: string; stackChips: number }> };
    };
    if (t.stackByUser && fromId in t.stackByUser) {
      const chips = t.stackByUser[fromId];
      delete t.stackByUser[fromId];
      t.stackByUser[toId] = chips;
    }
    if (t.m?.opponentStacks) {
      for (const row of t.m.opponentStacks) {
        if (row.userId === fromId) row.userId = toId;
      }
    }
  }
  return gs;
}

function assertLegalDecisionShape(
  decision: HorseDecision,
  hero: SeatPlayer,
  gs: HorseGameStateV2,
  label: string
): void {
  expect(LEGAL_POKER_ACTIONS, label).toContain(decision.action);
  expect(gs.legalActions, label).toContain(decision.action);
  expect(decision.policyFallback, label).toBeUndefined();
  expect(Number.isFinite(decision.thinkTime) && decision.thinkTime >= 0, label).toBe(true);

  if (decision.action === 'fold' || decision.action === 'check') {
    expect(decision.amount === undefined || decision.amount === 0, label).toBe(true);
  } else if (decision.action === 'call') {
    if (decision.amount !== undefined) {
      expect(!Number.isNaN(decision.amount) && Number.isFinite(decision.amount), label).toBe(true);
      expect(decision.amount, label).toBeGreaterThan(0);
    }
  } else if (decision.action === 'bet' || decision.action === 'raise') {
    expect(typeof decision.amount === 'number', label).toBe(true);
    expect(!Number.isNaN(decision.amount!) && Number.isFinite(decision.amount!), label).toBe(true);
    expect(decision.amount!, label).toBeGreaterThan(0);
    if (typeof gs.minRaiseTo === 'number') {
      expect(decision.amount! + 0.011, label).toBeGreaterThanOrEqual(gs.minRaiseTo);
    }
    if (typeof gs.maxRaiseTo === 'number') {
      expect(decision.amount! - 0.011, label).toBeLessThanOrEqual(gs.maxRaiseTo);
    }
  } else if (decision.action === 'all_in') {
    if (decision.amount !== undefined) {
      expect(!Number.isNaN(decision.amount) && Number.isFinite(decision.amount), label).toBe(true);
      expect(decision.amount, label).toBeGreaterThan(0);
      expect(decision.amount - 0.011, label).toBeLessThanOrEqual(hero.stack + hero.bet);
    }
  }
}

beforeAll(async () => {
  const snap = JSON.parse(
    readFileSync(new URL('../../../docs/horse-option-switch-state.json', import.meta.url), 'utf8')
  ) as { rows: Record<string, { state: string }> };

  const counts = { on: 0, shadow: 0, off: 0, total: 0 };
  const styleNames = [...STYLE_SWITCH_OPTIONS] as string[];
  const styleStates: Record<string, string> = {};
  const plain: Record<string, string> = {};

  for (const [k, v] of Object.entries(snap.rows)) {
    counts.total++;
    if (v.state === 'on') counts.on++;
    else if (v.state === 'shadow') counts.shadow++;
    else if (v.state === 'off') counts.off++;
    if (styleNames.includes(k)) styleStates[k] = v.state;
    else plain[k] = v.state;
  }
  for (const s of styleNames) if (!(s in styleStates)) styleStates[s] = 'off';

  const parsed = parseOptionSwitchConfig({
    version: 2,
    style: { version: 1, options: styleStates },
    options: plain,
  } as never);
  if (!parsed.ok) throw new Error('production switch snapshot failed parseOptionSwitchConfig');
  if (!styleSwitchStatesFrom(styleStates as never)) {
    throw new Error('production style switches failed styleSwitchStatesFrom');
  }

  SNAPSHOT_COUNTS = counts;
  LIVE_PRODUCTION_OPTS = await productionDecideOpts();

  let offset = 1;
  for (const matrix of GAME_MATRICES) {
    for (const street of matrix.streets) {
      for (const kind of ['checked_to', 'facing_bet'] as const) {
        MATRIX_NODES.push(buildAuthoritativeMatrixNode(matrix, street, kind, offset++));
      }
    }
  }
  // Also include an NLH Bomb Pot pair (flop & river facing_bet + checked_to) so Bomb Pot covers both PLO5 and NLH.
  const nlhBombSpec: GameFormatMatrixSpec = {
    label: 'Bomb Pot (NLH)',
    variant: 'nlh',
    isTournament: false,
    bombPot: true,
    boardCount: 1,
    streets: ['flop', 'river'],
  };
  for (const street of nlhBombSpec.streets) {
    for (const kind of ['checked_to', 'facing_bet'] as const) {
      MATRIX_NODES.push(buildAuthoritativeMatrixNode(nlhBombSpec, street, kind, offset++));
    }
  }
});

afterEach(() => {
  clearDecisionHud();
  HorseMind.setDecisionScope(null);
  HorseMind.reset();
});

describe('LAW: cross-game multi-archetype live-switch conflict, determinism, identity & precedence gate', () => {
  it('loads the complete live production switch table and separates all 4 synthetic HUD archetypes', () => {
    expect(SNAPSHOT_COUNTS.total).toBeGreaterThanOrEqual(110);
    expect(SNAPSHOT_COUNTS.on).toBeGreaterThanOrEqual(70);
    expect(SNAPSHOT_COUNTS.shadow).toBeGreaterThanOrEqual(1);
    expect(SNAPSHOT_COUNTS.off).toBeGreaterThanOrEqual(20);
    expect(SNAPSHOT_COUNTS.on + SNAPSHOT_COUNTS.shadow + SNAPSHOT_COUNTS.off).toBe(
      SNAPSHOT_COUNTS.total
    );

    // 1. Unknown / Prior -> baseline 1.0 expansion, prior tier
    installOpponentArchetype('unknown_prior', OPP_ALPHA_ID, 'plo5', false);
    expect(omahaSharedAggressorExpansionOf(OPP_ALPHA_ID, AT_MS)).toEqual({
      expansion: 1,
      wide: false,
    });
    const priorRead = decisionOpponentKnowledge(OPP_ALPHA_ID, 'omaha.cash.vpip', {
      prior: 0.35,
      atMs: AT_MS,
    })!;
    expect(priorRead.tier).toBe('prior');
    expect(priorRead.p).toBeCloseTo(0.35, 5);

    // 2. Selective Nit -> contracted aggressor width (< 0.86), low PFR & 3-bet
    installOpponentArchetype('selective_nit', OPP_ALPHA_ID, 'plo5', false);
    const nitWidth = omahaSharedAggressorExpansionOf(OPP_ALPHA_ID, AT_MS);
    expect(nitWidth.expansion).toBeLessThan(0.86);
    expect(nitWidth.wide).toBe(false);

    // 3. Loose-Passive Calling Station -> high VPIP, low PFR/3-bet, very low foldToBet
    installOpponentArchetype('calling_station', OPP_ALPHA_ID, 'plo5', false);
    const stationVpip = decisionOpponentKnowledge(OPP_ALPHA_ID, 'omaha.cash.vpip', {
      prior: 0.35,
      atMs: AT_MS,
    })!;
    const stationFold = decisionOpponentKnowledge(OPP_ALPHA_ID, 'omaha.cash.foldToBet', {
      prior: 0.45,
      atMs: AT_MS,
    })!;
    expect(stationVpip.p).toBeGreaterThan(0.5);
    expect(stationFold.p).toBeLessThan(0.3);

    // 4. Hyper-LAG Maniac -> expanded aggressor width (> 1.25), wide = true
    installOpponentArchetype('hyper_lag_maniac', OPP_ALPHA_ID, 'plo5', false);
    const maniacWidth = omahaSharedAggressorExpansionOf(OPP_ALPHA_ID, AT_MS);
    expect(maniacWidth.expansion).toBeGreaterThan(1.25);
    expect(maniacWidth.wide).toBe(true);
  });

  it('Invariant 1 & 2: zero live-switch conflict, zero receipt refusal, zero Math.random, and exact replay determinism across all 7 game matrices and 4 archetypes', () => {
    expect(MATRIX_NODES.length).toBe(58);

    for (const node of MATRIX_NODES) {
      for (const archetype of ARCHETYPES) {
        const label = `${node.matrixLabel} ${node.street} ${node.kind} vs ${archetype}`;
        const run1 = runLiveSwitchDecision(node.hero, node.gs, {
          archetype,
          opponentId: node.villainId,
          isTournament: node.isTournament,
          rngSeed: 424242,
        });
        assertLegalDecisionShape(run1.decision, node.hero, node.gs, label);
        expect(run1.refusal, `${label} receipt refusal`).toBeNull();
        expect(run1.mathRandomCalls, `${label} unseeded Math.random calls`).toBe(0);

        // Exact determinism from identical inputs on a fresh run
        const run2 = runLiveSwitchDecision(node.hero, node.gs, {
          archetype,
          opponentId: node.villainId,
          isTournament: node.isTournament,
          rngSeed: 424242,
        });
        expect(run2.refusal, `${label} replay receipt refusal`).toBeNull();
        expect(run2.decision.action, `${label} deterministic action`).toBe(run1.decision.action);
        expect(run2.decision.amount, `${label} deterministic amount`).toBe(run1.decision.amount);
      }
    }
  });

  it('Invariant 2b: deterministic priced facing-bet decisions across all 7 game matrices and 4 archetypes are invariant to incoming RNG stream state (zero coin-flip drift)', () => {
    // Under horseEstimatesAreSeededPerNode (live ON), deterministic priced river facing-bet spots
    // across all 7 game/format matrices and turn facing-bet spots across Omaha, Tournament, and
    // Bomb Pot matrices produce the exact same action and exact same bet/raise size regardless of
    // incoming fastRandom, bet-size, or timing RNG stream positions.
    const deterministicPricedNodes = MATRIX_NODES.filter(
      (n) =>
        n.kind === 'facing_bet' &&
        (n.street === 'river' ||
          (n.street === 'turn' && (n.variant !== 'nlh' || n.isTournament || n.bombPot)))
    );
    expect(deterministicPricedNodes.length).toBe(14);

    const matricesCovered = new Set<string>();
    let checkedDecisions = 0;

    for (const node of deterministicPricedNodes) {
      matricesCovered.add(node.matrixLabel);
      for (const archetype of ARCHETYPES) {
        const label = `seed-stream invariance: ${node.matrixLabel} ${node.street} ${node.kind} vs ${archetype}`;
        const streamA = runLiveSwitchDecision(node.hero, node.gs, {
          archetype,
          opponentId: node.villainId,
          isTournament: node.isTournament,
          rngSeed: 17,
          betSizeSeed: 17,
          timingSeed: 17,
        });
        const streamB = runLiveSwitchDecision(node.hero, node.gs, {
          archetype,
          opponentId: node.villainId,
          isTournament: node.isTournament,
          rngSeed: 99_991,
          betSizeSeed: 54_321,
          timingSeed: 77_773,
        });
        expect(streamA.refusal, label).toBeNull();
        expect(streamB.refusal, label).toBeNull();
        expect(streamA.mathRandomCalls, label).toBe(0);
        expect(streamB.mathRandomCalls, label).toBe(0);
        expect(streamB.decision.action, `${label} action`).toBe(streamA.decision.action);
        expect(streamB.decision.amount, `${label} amount`).toBe(streamA.decision.amount);
        checkedDecisions++;
      }
    }

    expect(checkedDecisions).toBe(56);
    expect(matricesCovered.size).toBe(8);
  });

  it('Invariant 3: one policy for every opponent (zero branching on is_horse, humanUserIds, user_id, or username across all 7 game matrices and streets)', () => {
    for (const node of MATRIX_NODES) {
      // Test with an active populated shared-memory HUD profile so opponent lookups actually execute.
      const archetype: ArchetypeId =
        node.kind === 'facing_bet' ? 'hyper_lag_maniac' : 'calling_station';
      const label = `identity invariance: ${node.matrixLabel} ${node.street} ${node.kind} (${archetype})`;

      const gsHumanAlpha = rewriteOpponentIdentity(
        node.gs,
        node.villainId,
        OPP_ALPHA_ID,
        'Synthetic-Human-Alpha',
        false
      );
      const gsHorseBeta = rewriteOpponentIdentity(
        node.gs,
        node.villainId,
        OPP_BETA_ID,
        'Synthetic-Horse-Beta',
        true
      );

      const vsHumanAlpha = runLiveSwitchDecision(node.hero, gsHumanAlpha, {
        archetype,
        opponentId: OPP_ALPHA_ID,
        isTournament: node.isTournament,
        rngSeed: 20261230,
      });
      const vsHorseBeta = runLiveSwitchDecision(node.hero, gsHorseBeta, {
        archetype,
        opponentId: OPP_BETA_ID,
        isTournament: node.isTournament,
        rngSeed: 20261230,
      });

      expect(vsHumanAlpha.refusal, label).toBeNull();
      expect(vsHorseBeta.refusal, label).toBeNull();
      expect(vsHorseBeta.decision.action, `${label} action`).toBe(vsHumanAlpha.decision.action);
      expect(vsHorseBeta.decision.amount, `${label} amount`).toBe(vsHumanAlpha.decision.amount);
    }
  });

  it('Invariant 4: enforces bidirectional bluff-catcher directionality in PLO4/PLO5 river facing-bet spots and withholds missed-draw river air bluffs into a Loose-Passive Calling Station', () => {
    const actionRank = (action: HorseDecision['action']): number =>
      action === 'fold' ? 0 : action === 'call' || action === 'check' ? 1 : 2;

    const makePublicSeat = (
      seat: number,
      userId: string,
      stack: number,
      bet: number,
      opts?: { isHorse?: boolean; isFolded?: boolean; totalInvested?: number }
    ): SeatPlayer =>
      ({
        seat,
        user_id: userId,
        username: `seat-${seat}`,
        stack,
        bet,
        totalInvested: opts?.totalInvested ?? bet,
        cards: [],
        is_folded: opts?.isFolded ?? false,
        is_all_in: false,
        is_sitting_out: false,
        is_horse: opts?.isHorse ?? false,
      }) as unknown as SeatPlayer;

    // 4a. River facing-bet marginal bluff-catcher in PLO5 Cash and PLO4 Cash under full live production switches:
    // Board: Ks Qh 9c 7d 2s (rainbow, unpaired, straight possible with JT; Hero holds top two-pair / overpair+pair
    // bluff-catcher without the nuts facing a half-pot to two-thirds-pot river lead in a 3-seat pot after flop/turn checks).
    const buildOmahaRiverBluffCatcher = (
      variant: 'plo4' | 'plo5',
      heroCardsSpec: string,
      betSize: number,
      potBeforeBet: number
    ) => {
      const oppPublic = makePublicSeat(1, OPP_ALPHA_ID, 200 - betSize, betSize, {
        isHorse: false,
        totalInvested: 6 + betSize,
      });
      const thirdFolded = makePublicSeat(3, THIRD_SEAT_ID, 194, 0, {
        isHorse: true,
        isFolded: true,
        totalInvested: 6,
      });
      const heroPublic = makePublicSeat(5, HERO_ID, 194, 0, {
        isHorse: true,
        totalInvested: 6,
      });
      const hero: SeatPlayer = { ...heroPublic, cards: cards(heroCardsSpec) };
      const totalPot = potBeforeBet + betSize;
      const maxRaiseTo = totalPot + betSize;
      const gs = {
        stateSchemaVersion: 1,
        gameVariant: variant,
        gameMode: 'cash',
        format: 'cash',
        bettingStructure: 'pot_limit',
        variantRules: horseVariantRulesFor(variant),
        stage: 'river',
        bigBlind: 2,
        smallBlind: 1,
        ante: 0,
        bigBlindAnte: false,
        allInOrFold: false,
        bombPot: false,
        boardCount: 1,
        dealerSeat: 5,
        heroSeat: 5,
        currentPlayerSeat: 5,
        dealtSeatIds: [1, 3, 5],
        blindSeats: { smallBlind: 1, bigBlind: 3 },
        pot: totalPot,
        contestablePot: totalPot,
        pots: [{ amount: totalPot, eligiblePlayers: [OPP_ALPHA_ID, HERO_ID] }],
        toCall: betSize,
        currentBet: betSize,
        minRaise: betSize,
        lastRaise: betSize,
        minRaiseTo: betSize * 2,
        maxRaiseTo,
        legalActions: ['fold', 'call', 'raise'],
        communityCards: cards('KsQh9c7d2s'),
        communityCards2: [],
        communityCards3: [],
        players: [oppPublic, thirdFolded, heroPublic],
        humanUserIds: [OPP_ALPHA_ID],
        actionHistory: [
          {
            seat: 5,
            userId: HERO_ID,
            stage: 'preflop',
            action: 'raise',
            amount: 6,
            timestamp: AT_MS - 35_000,
          },
          {
            seat: 1,
            userId: OPP_ALPHA_ID,
            stage: 'preflop',
            action: 'call',
            amount: 6,
            timestamp: AT_MS - 34_000,
          },
          {
            seat: 3,
            userId: THIRD_SEAT_ID,
            stage: 'preflop',
            action: 'call',
            amount: 6,
            timestamp: AT_MS - 33_000,
          },
          {
            seat: 1,
            userId: OPP_ALPHA_ID,
            stage: 'flop',
            action: 'check',
            amount: 0,
            timestamp: AT_MS - 25_000,
          },
          {
            seat: 3,
            userId: THIRD_SEAT_ID,
            stage: 'flop',
            action: 'check',
            amount: 0,
            timestamp: AT_MS - 24_000,
          },
          {
            seat: 5,
            userId: HERO_ID,
            stage: 'flop',
            action: 'check',
            amount: 0,
            timestamp: AT_MS - 23_000,
          },
          {
            seat: 1,
            userId: OPP_ALPHA_ID,
            stage: 'turn',
            action: 'check',
            amount: 0,
            timestamp: AT_MS - 15_000,
          },
          {
            seat: 3,
            userId: THIRD_SEAT_ID,
            stage: 'turn',
            action: 'check',
            amount: 0,
            timestamp: AT_MS - 14_000,
          },
          {
            seat: 5,
            userId: HERO_ID,
            stage: 'turn',
            action: 'check',
            amount: 0,
            timestamp: AT_MS - 13_000,
          },
          {
            seat: 1,
            userId: OPP_ALPHA_ID,
            stage: 'river',
            action: 'bet',
            amount: betSize,
            timestamp: AT_MS - 5_000,
          },
          {
            seat: 3,
            userId: THIRD_SEAT_ID,
            stage: 'river',
            action: 'fold',
            amount: 0,
            timestamp: AT_MS - 4_000,
          },
        ],
      } as unknown as HorseGameStateV2;
      return { hero, gs };
    };

    const bluffCatcherSpots = [
      // PLO5 marginal bluff-catchers (one-pair / weak two-pair on Ks Qh 9c 7d 2s)
      {
        label: 'PLO5 river bluff-catcher (9bb into 18bb)',
        ...buildOmahaRiverBluffCatcher('plo5', 'AdKd8c5h4c', 12, 18),
      },
      {
        label: 'PLO5 river bluff-catcher (14bb into 18bb)',
        ...buildOmahaRiverBluffCatcher('plo5', 'Kc9h6d5c3s', 13, 18),
      },
      // PLO4 marginal bluff-catchers
      {
        label: 'PLO4 river bluff-catcher (12bb into 18bb)',
        ...buildOmahaRiverBluffCatcher('plo4', 'AdKd8c4h', 12, 18),
      },
      {
        label: 'PLO4 river bluff-catcher (13bb into 18bb)',
        ...buildOmahaRiverBluffCatcher('plo4', 'Kc9h6d4c', 13, 18),
      },
    ];

    let strictSeparationCount = 0;
    for (const spot of bluffCatcherSpots) {
      const vsNit = runLiveSwitchDecision(spot.hero, spot.gs, {
        archetype: 'selective_nit',
        opponentId: OPP_ALPHA_ID,
        isTournament: false,
      });
      const vsPrior = runLiveSwitchDecision(spot.hero, spot.gs, {
        archetype: 'unknown_prior',
        opponentId: OPP_ALPHA_ID,
        isTournament: false,
      });
      const vsManiac = runLiveSwitchDecision(spot.hero, spot.gs, {
        archetype: 'hyper_lag_maniac',
        opponentId: OPP_ALPHA_ID,
        isTournament: false,
      });

      expect(vsNit.refusal, `${spot.label} nit receipt`).toBeNull();
      expect(vsPrior.refusal, `${spot.label} prior receipt`).toBeNull();
      expect(vsManiac.refusal, `${spot.label} maniac receipt`).toBeNull();

      const nitRank = actionRank(vsNit.decision.action);
      const priorRank = actionRank(vsPrior.decision.action);
      const maniacRank = actionRank(vsManiac.decision.action);

      expect(
        maniacRank,
        `${spot.label}: maniac (${vsManiac.decision.action}) >= prior (${vsPrior.decision.action})`
      ).toBeGreaterThanOrEqual(priorRank);
      expect(
        priorRank,
        `${spot.label}: prior (${vsPrior.decision.action}) >= nit (${vsNit.decision.action})`
      ).toBeGreaterThanOrEqual(nitRank);
      if (maniacRank > nitRank) strictSeparationCount++;
    }
    expect(strictSeparationCount).toBeGreaterThanOrEqual(1);

    // 4b. PLO5 6-max cash river checked-to missed-draw air spot after two streets of calls by a verified Loose-Passive Calling Station:
    // Board: Ks 9d 4c 2h 7s (missed clubs/straight draw: Hero holds Ac Jc Tc 6d 3h - total missed air, Ace-high only)
    // after Hero bet flop ($10) and turn ($32) and the Loose-Passive Calling Station called both streets and checked river.
    const stationPublic = makePublicSeat(2, OPP_ALPHA_ID, 152, 0, {
      isHorse: false,
      totalInvested: 48,
    });
    const foldedSeats = [1, 3, 5, 6].map((s) =>
      makePublicSeat(s, `synthetic-folded-seat-${s}`, 200, 0, {
        isHorse: true,
        isFolded: true,
        totalInvested: s === 1 ? 1 : 0,
      })
    );
    const heroBluffPublic = makePublicSeat(4, HERO_ID, 152, 0, {
      isHorse: true,
      totalInvested: 48,
    });
    const heroAir: SeatPlayer = { ...heroBluffPublic, cards: cards('AcJcTc6d3h') };
    const gsAir = {
      stateSchemaVersion: 1,
      gameVariant: 'plo5',
      gameMode: 'cash',
      format: 'cash',
      bettingStructure: 'pot_limit',
      variantRules: horseVariantRulesFor('plo5'),
      stage: 'river',
      bigBlind: 2,
      smallBlind: 1,
      ante: 0,
      bigBlindAnte: false,
      allInOrFold: false,
      bombPot: false,
      boardCount: 1,
      dealerSeat: 6,
      heroSeat: 4,
      currentPlayerSeat: 4,
      dealtSeatIds: [1, 2, 3, 4, 5, 6],
      blindSeats: { smallBlind: 1, bigBlind: 2 },
      pot: 97,
      contestablePot: 97,
      pots: [{ amount: 97, eligiblePlayers: [OPP_ALPHA_ID, HERO_ID] }],
      toCall: 0,
      currentBet: 0,
      minRaise: 2,
      lastRaise: 2,
      minRaiseTo: 2,
      maxRaiseTo: 97,
      legalActions: ['check', 'bet'],
      communityCards: cards('Ks9d4c2h7s'),
      communityCards2: [],
      communityCards3: [],
      players: [
        foldedSeats[0],
        stationPublic,
        foldedSeats[1],
        heroBluffPublic,
        foldedSeats[2],
        foldedSeats[3],
      ],
      humanUserIds: [OPP_ALPHA_ID],
      actionHistory: [
        {
          seat: 3,
          userId: 'synthetic-folded-seat-3',
          stage: 'preflop',
          action: 'fold',
          amount: 0,
          timestamp: AT_MS - 42_000,
        },
        {
          seat: 4,
          userId: HERO_ID,
          stage: 'preflop',
          action: 'raise',
          amount: 6,
          timestamp: AT_MS - 40_000,
        },
        {
          seat: 5,
          userId: 'synthetic-folded-seat-5',
          stage: 'preflop',
          action: 'fold',
          amount: 0,
          timestamp: AT_MS - 39_800,
        },
        {
          seat: 6,
          userId: 'synthetic-folded-seat-6',
          stage: 'preflop',
          action: 'fold',
          amount: 0,
          timestamp: AT_MS - 39_500,
        },
        {
          seat: 1,
          userId: 'synthetic-folded-seat-1',
          stage: 'preflop',
          action: 'fold',
          amount: 0,
          timestamp: AT_MS - 39_200,
        },
        {
          seat: 2,
          userId: OPP_ALPHA_ID,
          stage: 'preflop',
          action: 'call',
          amount: 6,
          timestamp: AT_MS - 39_000,
        },
        {
          seat: 2,
          userId: OPP_ALPHA_ID,
          stage: 'flop',
          action: 'check',
          amount: 0,
          timestamp: AT_MS - 30_000,
        },
        {
          seat: 4,
          userId: HERO_ID,
          stage: 'flop',
          action: 'bet',
          amount: 10,
          timestamp: AT_MS - 29_000,
        },
        {
          seat: 2,
          userId: OPP_ALPHA_ID,
          stage: 'flop',
          action: 'call',
          amount: 10,
          timestamp: AT_MS - 28_000,
        },
        {
          seat: 2,
          userId: OPP_ALPHA_ID,
          stage: 'turn',
          action: 'check',
          amount: 0,
          timestamp: AT_MS - 20_000,
        },
        {
          seat: 4,
          userId: HERO_ID,
          stage: 'turn',
          action: 'bet',
          amount: 32,
          timestamp: AT_MS - 19_000,
        },
        {
          seat: 2,
          userId: OPP_ALPHA_ID,
          stage: 'turn',
          action: 'call',
          amount: 32,
          timestamp: AT_MS - 18_000,
        },
        {
          seat: 2,
          userId: OPP_ALPHA_ID,
          stage: 'river',
          action: 'check',
          amount: 0,
          timestamp: AT_MS - 5_000,
        },
      ],
    } as unknown as HorseGameStateV2;

    const vsCallingStation = runLiveSwitchDecision(heroAir, gsAir, {
      archetype: 'calling_station',
      opponentId: OPP_ALPHA_ID,
      isTournament: false,
    });
    expect(vsCallingStation.refusal).toBeNull();
    expect(vsCallingStation.decision.action).toBe('check');
  });
});
