/**
 * LAW: LIGHTNING NLH CASH SLIVER-CALL RECEIPT ADMISSION, NON-TIMEOUT LEGALIZER ISOLATION, AND
 * UNMOCKED END-TO-END WAVE-5 NLH CASH PRODUCER -> TRANSPORT -> WORKER -> DECIDE PIPELINE
 * (Wave-6 Builder W6C, 2026-12-30;
 *  docs/horse-root-causes.d/w6c-lightning-result-refused-and-wave5-pipeline-hardening.md,
 *  docs/horse-root-causes.d/w5a-nlh-full-street-hud-and-river-polarity-calibration.md).
 *
 * Registry: docs/laws.d/server-src-engine-aLightningRefusalAndWave5FullPipelineHardening.md
 *
 * Part 1 — Lightning NLH Cash `result_refused` & `lightning_timeout` Root-Cause Guard:
 *   - Reproduces all 5 recorded Lightning NLH 0.50/1.00 river closing sliver-call hands
 *     (#63759701, #63775345, #63786457, #63874436, #63882078) through a real `HandController`,
 *     `buildLightningHorseSnapshot`, `LiveHorseDecisionWorkerClient`, `HorseDecisionWorkerRuntime`,
 *     and `decideLightningHorse`, proving `holdem_cash_sliver_call`'s `wager_rules` `fold -> call`
 *     transition passes `horseDecisionReceiptRefusalForGates === null` with `workerFallback: false`
 *     and zero fallback/degraded counters.
 *   - Proves forged/out-of-scope sliver calls (`tokenCallPrice: false`, price `> 0.02`, wrong amount)
 *     stay refused as `'policy_graph'`, and proves `decideLightningHorse` increments
 *     `poker_horse_legalizer_degraded_total` (`lightning_timeout`) strictly on `'expired'` timeouts
 *     and never on `'result_refused'` rejections.
 *
 * Part 2 — Unmocked Producer -> Transport -> Worker -> `HorseLogic.decide` Co-Activation Guard (Anti-K9):
 *   - Ingests completed NLH cash hands into a real `OpponentHudStore` (`onAcceptedHand`) for two
 *     distinct opponent profiles (`Person-1`: 45% VPIP / 26% PFR / 11% 3-bet / 0% medium river bluff /
 *     sticky caller; `Person-5`: 10% VPIP / 7% PFR / 2.5% 3-bet / value-only nit).
 *   - Drives `opponentHudSnapshotField` and `buildLightningHorseSnapshot` across all 4 streets
 *     (`preflop`, `flop`, `turn`, `river`) and both `2-handed HU` and `4-way multiway` tables,
 *     verifying 100% `{ opponentHud }` delivery and postflop `pf.*` exact counter retention.
 *   - Installs the store-emitted packet via `installDecisionHud` and verifies `HorseLogic.decide`
 *     across all 6 Wave-5 audit scenarios (#63868803, #63873815, #63874076, #63731427, #63869029,
 *     and VPIP-floor `72o` UTG cushion) with `horsePhase6AttributionMismatch === null`,
 *     `horseDecisionReceiptRefusalForGates === null`, identity blindness, zero `fastRandom()` seed
 *     drift, and zero cross-game mutation on `PLO4`, `PLO5`, and `PLO6`.
 */
import { EventEmitter } from 'node:events';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  ActionRecord,
  Card,
  CardRank,
  CardSuit,
  GameVariant,
  HandConfig,
  HorseDecision,
  SeatPlayer,
} from '../types.js';
import {
  disarmBrainTelemetryForTest,
  drainFires,
  enableBrainTelemetry,
  peekBrainWatchcounters,
  resetBrainWatchcountersForTest,
  withDecisionFireScope,
} from './BrainTelemetry.js';
import { equityGovernor } from './EquityLoadGovernor.js';
import { HandController } from './HandController.js';
import { replayProfiles } from './HorseComplaintReplay.js';
import { captureLightningHorseJournalCoordinate } from './HorseDecisionHandBinding.js';
import { restoreFastRandom, saveFastRandom, seedFastRandom } from './HorseEval.js';
import { HOLDEM_CASH_SLIVER_PRICE } from './HorseHoldemCashSliverCall.js';
import { HorseLogic, type HorseDecideOpts, type HorseGameStateV2 } from './HorseLogic.js';
import { HorseMind } from './HorseMind.js';
import { OptionSwitchHolder } from './HorseOptionSwitch.js';
import { OptionTrialHolder } from './HorseOptionTrial.js';
import { horsePhase6AttributionMismatch } from './HorsePhase6Attribution.js';
import { StyleSwitchHolder } from './HorseStyleSwitch.js';
import { prepareTournamentFutureHandFacts } from './HorseTournamentFutureHand.js';
import { horseVariantRulesFor } from './VariantRules.js';
import { HorseDecisionExpiredError, type WorkerLike } from './horseDecision/client.js';
import { LiveHorseDecisionWorkerPool } from './horseDecision/lane.js';
import { markHorseDecisionRejection } from './horseDecision/fallbackReason.js';
import type { LiveHorseDecisionLane } from './horseDecision/index.js';
import { createOptionTrialWorkerInbox } from './horseDecision/optionTrialDelivery.js';
import type { HorseDecisionWorkerRequest } from './horseDecision/protocol.js';
import { qualifiedReplayAdmissions } from './horseDecision/replay/qualifiedAuthority.js';
import { currentReplaySolverStores } from './horseDecision/replay/references.js';
import {
  horseDecisionReceiptRefusalForGates,
  tokenCallPriceGate,
} from './horseDecision/responseValidation.js';
import { createStyleSwitchWorkerInbox } from './horseDecision/styleSwitchDelivery.js';
import {
  HorseDecisionWorkerRuntime,
  defaultHorseDecisionWorkerDependencies,
  type HorseDecisionWorkerDependencies,
} from './horseDecision/workerRuntime.js';
import { seedHorseTimingRandom } from './horsePublicActionTime.js';
import { seedHorseBetSizeRandom } from './horsePublicBetSize.js';
import { clearDecisionHud, installDecisionHud } from './opponentHud/OpponentHud.js';
import { decisionOpponentKnowledge } from './opponentKnowledge/decisionOpponentKnowledge.js';
import { solverPolicyArtifactStatus } from '../gto/SolverPolicyArtifactLoader.js';
import {
  buildLightningHorseSnapshot,
  decideLightningHorse,
  type LightningHorseTurn,
} from '../lightning/LightningHorse.js';
import { _resetHorseErrorLogForTests } from '../services/HorseErrorLog.js';
import {
  OpponentHudStore,
  armOpponentHudFromSwitch,
  opponentHudSnapshotField,
  setOpponentHudStoreForTest,
  type HudStoredRow,
} from '../services/OpponentHudStore.js';

const SUITS: Readonly<Record<string, CardSuit>> = {
  c: 'clubs',
  d: 'diamonds',
  h: 'hearts',
  s: 'spades',
};

function parseCards(spec: string): Card[] {
  const clean = spec.replace(/\s+/g, '');
  const out: Card[] = [];
  for (let i = 0; i + 1 < clean.length; i += 2) {
    out.push({ rank: clean[i] as CardRank, suit: SUITS[clean[i + 1]!]! });
  }
  return out;
}

const U = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const H = (n: number) => `91000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const TABLE_ID = '92000000-0000-4000-8000-000000000001';
const T0 = Date.UTC(2026, 11, 30, 20, 0, 0);
const CASH_PROFILE = replayProfiles('cash').find((p) => p.live)!;

/** Explicit switch map matching live NLH cash production switches without reading external snapshot files. */
const EXPLICIT_LIVE_NLH_SWITCH_OPTIONS: Readonly<Record<string, string>> = Object.freeze({
  omahaOpponentLifetimeHud: 'on',
  tokenCallPrice: 'on',
  cashDefenceTrimColdCalls: 'on',
  holdemFlopTurnClosingRaiseCallIsPriced: 'on',
  holdemRiverBluffIsPricedOnPeople: 'on',
  holdemTurnBluffIsPricedOnPeople: 'on',
  holdemRiverFacingBetPriorIsPeopleMeasured: 'on',
  holdemRiverFullHouseValue: 'on',
  holdemRiverFullHouseValueIsPriced: 'on',
  holdemPersonaPostflop: 'on',
  holdemCallDownExcludesCurrentHand: 'on',
  holdemCallDownNeedsStyleEvidence: 'on',
  horseActionTimeIsPublicOnly: 'on',
  vpipFloorLimpOnly: 'on',
  vpipFloorLimpOnlyTenHandWindow: 'on',
  lightningVpipFloorLimpOnly: 'on',
});

let switchMsgSeq = 0;

function buildExplicitSwitchMessage(overrides: Readonly<Record<string, string>> = {}) {
  switchMsgSeq += 1;
  return {
    type: 'STYLE_SWITCH_STATE' as const,
    seq: switchMsgSeq,
    status: 'ok' as const,
    readAtEpochMs: T0,
    config: {
      version: 2 as const,
      style: { version: 1 as const, options: {} as Record<string, string> },
      options: { ...EXPLICIT_LIVE_NLH_SWITCH_OPTIONS, ...overrides },
    },
  };
}

const EXPLICIT_LIVE_NLH_OPTS: HorseDecideOpts = Object.freeze({
  omahaOpponentLifetimeHud: true,
  tokenCallPrice: true,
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
  vpipFloorLimpOnly: true,
  vpipFloorLimpOnlyTenHandWindow: true,
  lightningVpipFloorLimpOnly: true,
});

/** In-memory duplex bridge connecting `LiveHorseDecisionWorkerPool` directly to `HorseDecisionWorkerRuntime`. */
class InMemoryDecisionWorkerBridge extends EventEmitter implements WorkerLike {
  private readonly runtime: HorseDecisionWorkerRuntime;
  private readonly styleSwitchInbox = createStyleSwitchWorkerInbox();
  private readonly optionTrialInbox = createOptionTrialWorkerInbox();

  constructor(deps?: Partial<HorseDecisionWorkerDependencies>) {
    super();
    const { identity, charts, postflop, postflopV31, postflopV31Dataset } =
      currentReplaySolverStores();
    const fullDeps: HorseDecisionWorkerDependencies = {
      ...defaultHorseDecisionWorkerDependencies,
      ...qualifiedReplayAdmissions,
      journalEnabled: () => false,
      journalDecision: () => {},
      ownsCompletedHand: () => true,
      noteFeature: () => {},
      noteDecision: () => {},
      styleSwitch: new StyleSwitchHolder(this.styleSwitchInbox.source, () => undefined),
      optionSwitch: new OptionSwitchHolder(this.styleSwitchInbox.optionSource, () => undefined),
      optionTrial: new OptionTrialHolder(this.optionTrialInbox.source, () => undefined),
      async startServices() {
        prepareTournamentFutureHandFacts();
        return {
          solverStores: { charts, postflop, postflopV31, postflopV31Dataset },
          solverStoreIdentity: identity,
          solverPolicyArtifact: solverPolicyArtifactStatus(),
          governor: equityGovernor.snapshot(),
        };
      },
      async stopServices() {},
      decide: HorseLogic.decide.bind(HorseLogic),
      ...deps,
    };
    this.runtime = new HorseDecisionWorkerRuntime((response) => {
      const cloned = structuredClone(response);
      queueMicrotask(() => this.emit('message', cloned));
    }, fullDeps);
    queueMicrotask(() => {
      void this.runtime.start();
    });
  }

  postMessage(message: unknown): void {
    const cloned = structuredClone(message) as HorseDecisionWorkerRequest;
    queueMicrotask(() => {
      if (this.styleSwitchInbox.receive(cloned)) return;
      if (this.optionTrialInbox.receive(cloned)) return;
      this.runtime.receive(cloned);
    });
  }

  terminate(): Promise<number> {
    this.emit('exit', 0);
    return Promise.resolve(0);
  }
}

async function createRealInMemoryLane(
  switchOverrides: Readonly<Record<string, string>> = {}
): Promise<{
  lane: LiveHorseDecisionLane;
  stop: () => Promise<void>;
}> {
  const pool = new LiveHorseDecisionWorkerPool({
    workers: 1,
    journalCapacity: { shards: 1 },
    workerFactory: () => new InMemoryDecisionWorkerBridge(),
    readyTimeoutMs: 5000,
    jobTimeoutMs: 10000,
  });
  await pool.ready();
  pool.broadcastStyleSwitch(buildExplicitSwitchMessage(switchOverrides) as never);
  return {
    lane: pool,
    stop: async () => {
      await pool.stop();
    },
  };
}

interface RecordedSliverSpotSpec {
  readonly handNumber: number;
  readonly board: string;
  readonly heroCards: string;
  readonly priorPotEach: number;
  readonly deadMoney: number;
  readonly heroRiverBet: number;
  readonly villainAllInBet: number;
  readonly heroRemainingAfterBet: number;
}

const RECORDED_SLIVER_SPOTS: readonly RecordedSliverSpotSpec[] = [
  {
    // #63759701: Seat 3 bet 182, Seat 6 all-in 182.40 -> owes 0.40 into 502.50 pot
    handNumber: 63759701,
    board: 'Qc 2h 8h 2c 2s',
    heroCards: '7d 5s',
    priorPotEach: 68,
    deadMoney: 2.5,
    heroRiverBet: 182,
    villainAllInBet: 182.4,
    heroRemainingAfterBet: 91.05,
  },
  {
    // #63775345: Seat 1 bet 92, Seat 4 all-in 92.15 -> owes 0.15 into 318.00 pot
    handNumber: 63775345,
    board: '9s 8h 5d 9d Tc',
    heroCards: '4c 2s',
    priorPotEach: 66,
    deadMoney: 2,
    heroRiverBet: 92,
    villainAllInBet: 92.15,
    heroRemainingAfterBet: 278.26,
  },
  {
    // #63786457: Seat 3 bet 49, Seat 5 all-in 49.77 -> owes 0.77 into 133.50 pot
    handNumber: 63786457,
    board: 'Jc 7d Qc 7c 5d',
    heroCards: '8s 3h',
    priorPotEach: 16,
    deadMoney: 3.5,
    heroRiverBet: 49,
    villainAllInBet: 49.77,
    heroRemainingAfterBet: 15.22,
  },
  {
    // #63874436: Seat 2 bet 58, Seat 6 all-in 58.91 -> owes 0.91 into 160.50 pot
    handNumber: 63874436,
    board: '4s Jd As 5c 9d',
    heroCards: '7h 2c',
    priorPotEach: 20,
    deadMoney: 4.5,
    heroRiverBet: 58,
    villainAllInBet: 58.91,
    heroRemainingAfterBet: 71.23,
  },
  {
    // #63882078: Seat 2 bet 70, Seat 4 all-in 70.36 -> owes 0.36 into 249.50 pot
    handNumber: 63882078,
    board: '4h 3d 7d Th Ah',
    heroCards: '9c 6s',
    priorPotEach: 53,
    deadMoney: 3.5,
    heroRiverBet: 70,
    villainAllInBet: 70.36,
    heroRemainingAfterBet: 29.42,
  },
];

/** Builds a real `HandController` positioned on the river facing the exact short under-raise all-in sliver. */
function buildRiverSliverControllerTurn(spec: RecordedSliverSpotSpec): LightningHorseTurn {
  const heroId = U(3);
  const villainId = U(6);
  const initialPlayers: SeatPlayer[] = [1, 2, 3, 4, 5, 6].map((seat) => ({
    seat,
    user_id: U(seat),
    username: `Seat-${seat}`,
    stack: 300,
    bet: 0,
    totalInvested: 0,
    cards: [],
    is_folded: false,
    is_all_in: false,
    is_sitting_out: false,
    is_horse: true,
  }));
  const hc = new HandController(
    {
      tableId: TABLE_ID,
      handNumber: spec.handNumber,
      gameVariant: 'nlh',
      smallBlind: 0.5,
      bigBlind: 1,
      ante: 1,
      bigBlindAnte: true,
      rakeConfig: { percent: 5, cap: 3, noFlopNoDrop: true },
    } as HandConfig,
    initialPlayers,
    6
  );
  hc.start();

  // Position the authoritative internal controller state on the exact river under-raise all-in turn
  const internal = (hc as unknown as { state: Record<string, unknown> }).state;
  const heroHole = parseCards(spec.heroCards);
  const villainHole = parseCards('Ks Kd');
  const boardCards = parseCards(spec.board);
  const rawPot =
    Math.round(
      (spec.deadMoney + 2 * spec.priorPotEach + spec.heroRiverBet + spec.villainAllInBet) * 100
    ) / 100;

  internal.stage = 'river';
  internal.communityCards = boardCards;
  internal.pot = rawPot;
  internal.currentBet = spec.villainAllInBet;
  internal.minRaise = spec.heroRiverBet;
  internal.lastRaise = spec.heroRiverBet;
  internal.currentPlayerSeat = 3;
  internal.players = [1, 2, 3, 4, 5, 6].map((seat) => {
    if (seat === 3) {
      return {
        seat: 3,
        user_id: heroId,
        username: 'Seat-3',
        stack: spec.heroRemainingAfterBet,
        bet: spec.heroRiverBet,
        totalInvested: Math.round((spec.priorPotEach + spec.heroRiverBet) * 100) / 100,
        cards: heroHole,
        is_folded: false,
        is_all_in: false,
        is_sitting_out: false,
        is_horse: true,
      };
    }
    if (seat === 6) {
      return {
        seat: 6,
        user_id: villainId,
        username: 'Seat-6',
        stack: 0,
        bet: spec.villainAllInBet,
        totalInvested: Math.round((spec.priorPotEach + spec.villainAllInBet) * 100) / 100,
        cards: villainHole,
        is_folded: false,
        is_all_in: true,
        is_sitting_out: false,
        is_horse: true,
      };
    }
    return {
      seat,
      user_id: U(seat),
      username: `Seat-${seat}`,
      stack: 200,
      bet: 0,
      totalInvested:
        seat === 1 ? 0.5 : seat === 2 ? Math.round((spec.deadMoney - 0.5) * 100) / 100 : 0,
      cards: parseCards('2d 7c'),
      is_folded: true,
      is_all_in: false,
      is_sitting_out: false,
      is_horse: true,
    };
  });
  internal.actionHistory = [
    { seat: 3, userId: heroId, stage: 'preflop', action: 'raise', amount: 4, timestamp: T0 - 9000 },
    {
      seat: 6,
      userId: villainId,
      stage: 'preflop',
      action: 'call',
      amount: 4,
      timestamp: T0 - 8000,
    },
    { seat: 3, userId: heroId, stage: 'flop', action: 'bet', amount: 6, timestamp: T0 - 6000 },
    { seat: 6, userId: villainId, stage: 'flop', action: 'call', amount: 6, timestamp: T0 - 5000 },
    { seat: 3, userId: heroId, stage: 'turn', action: 'bet', amount: 18, timestamp: T0 - 4000 },
    { seat: 6, userId: villainId, stage: 'turn', action: 'call', amount: 18, timestamp: T0 - 3000 },
    {
      seat: 3,
      userId: heroId,
      stage: 'river',
      action: 'bet',
      amount: spec.heroRiverBet,
      timestamp: T0 - 2000,
    },
    {
      seat: 6,
      userId: villainId,
      stage: 'river',
      action: 'all_in',
      amount: spec.villainAllInBet,
      isFullRaise: false,
      timestamp: T0 - 1000,
    },
  ];

  return {
    hc,
    userId: heroId,
    seat: 3,
    horseProfile: {},
    variant: 'nlh',
    bigBlind: 1,
    smallBlind: 0.5,
    ante: 1,
    bigBlindAnte: true,
    allInOrFold: false,
    actionTimeSeconds: 15,
    actions: internal.actionHistory as readonly unknown[],
    handJournalCoordinate: captureLightningHorseJournalCoordinate({
      tableId: TABLE_ID,
      handNumber: spec.handNumber,
      leaseGeneration: '1',
    }),
    generation: 1,
    fence: [TABLE_ID, spec.handNumber, 3, 1].join(':'),
    turnStartMs: T0 - 150,
    now: T0,
  };
}

/** Builds a public 6-max NLH cash completed hand row for `OpponentHudStore.onAcceptedHand` (zero private hole cards). */
function buildCompletedNlhCashHandRow(cfg: {
  handSeq: number;
  atMs: number;
  subjectSeat: number;
  helperSeat: number;
  subjectAction: 'fold' | 'call' | 'open_raise' | 'three_bet';
  postflopLine?:
    | 'none'
    | 'river_med_value_shown'
    | 'river_big_bet'
    | 'call_down_big'
    | 'fold_to_bet'
    | 'flop_face_small_raise'
    | 'flop_face_small_call';
}): Record<string, unknown> {
  const seats = [1, 2, 3, 4, 5, 6];
  const actions: Array<Record<string, unknown>> = [
    { seat: 1, userId: U(1), stage: 'preflop', action: 'sb', amount: 1 },
    { seat: 2, userId: U(2), stage: 'preflop', action: 'bb', amount: 2 },
  ];
  const subj = cfg.subjectSeat;
  const helper = cfg.helperSeat;

  // Seat order preflop: 3, 4, 5, 6, 1, 2
  const preOrder = [3, 4, 5, 6, 1, 2];
  if (cfg.subjectAction === 'three_bet') {
    for (const s of preOrder) {
      if (s === helper) {
        actions.push({ seat: s, userId: U(s), stage: 'preflop', action: 'raise', amount: 6 });
      } else if (s === subj) {
        actions.push({ seat: s, userId: U(s), stage: 'preflop', action: 'raise', amount: 20 });
      } else {
        actions.push({ seat: s, userId: U(s), stage: 'preflop', action: 'fold', amount: 0 });
      }
    }
    actions.push({ seat: helper, userId: U(helper), stage: 'preflop', action: 'call', amount: 14 });
  } else if (cfg.subjectAction === 'open_raise') {
    for (const s of preOrder) {
      if (s === subj) {
        actions.push({ seat: s, userId: U(s), stage: 'preflop', action: 'raise', amount: 6 });
      } else if (s === helper) {
        actions.push({ seat: s, userId: U(s), stage: 'preflop', action: 'call', amount: 6 });
      } else {
        actions.push({ seat: s, userId: U(s), stage: 'preflop', action: 'fold', amount: 0 });
      }
    }
  } else if (cfg.subjectAction === 'call') {
    for (const s of preOrder) {
      if (s === helper) {
        actions.push({ seat: s, userId: U(s), stage: 'preflop', action: 'raise', amount: 6 });
      } else if (s === subj) {
        actions.push({ seat: s, userId: U(s), stage: 'preflop', action: 'call', amount: 6 });
      } else {
        actions.push({ seat: s, userId: U(s), stage: 'preflop', action: 'fold', amount: 0 });
      }
    }
  } else {
    for (const s of preOrder) {
      if (s === helper) {
        actions.push({ seat: s, userId: U(s), stage: 'preflop', action: 'raise', amount: 6 });
      } else {
        actions.push({ seat: s, userId: U(s), stage: 'preflop', action: 'fold', amount: 0 });
      }
    }
  }

  let communityCards: string[] = [];
  const showdown: Array<Record<string, unknown>> = [];
  const postflop = cfg.subjectAction === 'fold' ? 'none' : (cfg.postflopLine ?? 'none');
  const firstPost = Math.min(subj, helper);
  const secondPost = Math.max(subj, helper);

  if (postflop === 'river_med_value_shown' || postflop === 'river_big_bet') {
    communityCards = ['Ah', 'Kd', '9c', '4s', '2d'];
    // Flop + Turn checks to reach HU river cleanly
    for (const st of ['flop', 'turn'] as const) {
      actions.push(
        { seat: firstPost, userId: U(firstPost), stage: st, action: 'check', amount: 0 },
        { seat: secondPost, userId: U(secondPost), stage: st, action: 'check', amount: 0 }
      );
    }
    const pot = cfg.subjectAction === 'three_bet' ? 43 : 15;
    const betAmt =
      postflop === 'river_med_value_shown'
        ? Math.round(pot * 0.5 * 100) / 100
        : Math.round(pot * 0.85 * 100) / 100;
    if (firstPost === subj) {
      actions.push(
        { seat: subj, userId: U(subj), stage: 'river', action: 'bet', amount: betAmt },
        { seat: helper, userId: U(helper), stage: 'river', action: 'call', amount: betAmt }
      );
    } else {
      actions.push(
        { seat: helper, userId: U(helper), stage: 'river', action: 'check', amount: 0 },
        { seat: subj, userId: U(subj), stage: 'river', action: 'bet', amount: betAmt },
        { seat: helper, userId: U(helper), stage: 'river', action: 'call', amount: betAmt }
      );
    }
    if (postflop === 'river_med_value_shown') {
      // Showdown reveals strong top two-pair (0% bluffs in 33%-66% river bets)
      showdown.push(
        { userId: U(subj), seat: subj, cards: ['As', 'Kh'] },
        { userId: U(helper), seat: helper, cards: ['Ad', 'Jc'] }
      );
    }
  } else if (postflop === 'call_down_big' || postflop === 'fold_to_bet') {
    communityCards = ['Ks', '9d', '4c', '7h', '2s'];
    for (const st of ['flop', 'turn'] as const) {
      actions.push(
        { seat: firstPost, userId: U(firstPost), stage: st, action: 'check', amount: 0 },
        { seat: secondPost, userId: U(secondPost), stage: st, action: 'check', amount: 0 }
      );
    }
    const betAmt = 12; // 80% of $15 pot -> big bet faced by subject
    if (firstPost === helper) {
      actions.push(
        { seat: helper, userId: U(helper), stage: 'river', action: 'bet', amount: betAmt },
        {
          seat: subj,
          userId: U(subj),
          stage: 'river',
          action: postflop === 'call_down_big' ? 'call' : 'fold',
          amount: postflop === 'call_down_big' ? betAmt : 0,
        }
      );
    } else {
      actions.push(
        { seat: subj, userId: U(subj), stage: 'river', action: 'check', amount: 0 },
        { seat: helper, userId: U(helper), stage: 'river', action: 'bet', amount: betAmt },
        {
          seat: subj,
          userId: U(subj),
          stage: 'river',
          action: postflop === 'call_down_big' ? 'call' : 'fold',
          amount: postflop === 'call_down_big' ? betAmt : 0,
        }
      );
    }
  } else if (postflop === 'flop_face_small_raise' || postflop === 'flop_face_small_call') {
    communityCards =
      postflop === 'flop_face_small_raise' ? ['Ks', '9d', '4c'] : ['Ks', '9d', '4c', '7h', '2s'];
    const smallProbe = 4; // ~26.7% of $15 pot -> 's' small-bet band (`<= 38%` pot)
    if (firstPost === helper) {
      actions.push({
        seat: helper,
        userId: U(helper),
        stage: 'flop',
        action: 'bet',
        amount: smallProbe,
      });
    } else {
      actions.push(
        { seat: subj, userId: U(subj), stage: 'flop', action: 'check', amount: 0 },
        { seat: helper, userId: U(helper), stage: 'flop', action: 'bet', amount: smallProbe }
      );
    }
    if (postflop === 'flop_face_small_raise') {
      actions.push(
        { seat: subj, userId: U(subj), stage: 'flop', action: 'raise', amount: 14 },
        { seat: helper, userId: U(helper), stage: 'flop', action: 'fold', amount: 0 }
      );
    } else {
      actions.push({
        seat: subj,
        userId: U(subj),
        stage: 'flop',
        action: 'call',
        amount: smallProbe,
      });
      for (const st of ['turn', 'river'] as const) {
        actions.push(
          { seat: firstPost, userId: U(firstPost), stage: st, action: 'check', amount: 0 },
          { seat: secondPost, userId: U(secondPost), stage: st, action: 'check', amount: 0 }
        );
      }
    }
  }

  return {
    id: H(cfg.handSeq),
    table_id: TABLE_ID,
    tournament_id: null,
    hand_number: 63900000 + cfg.handSeq,
    created_at: new Date(cfg.atMs).toISOString(),
    started_at: new Date(cfg.atMs - 15_000).toISOString(),
    ended_at: new Date(cfg.atMs).toISOString(),
    game_variant: 'nlh',
    small_blind: 1,
    big_blind: 2,
    button_seat: 6,
    community_cards: communityCards,
    players: seats.map((s) => ({
      seat: s,
      userId: U(s),
      username: `Player-${s}`,
      stack: 200,
      cards: [],
    })),
    actions,
    showdown,
    winners: [{ userId: U(subj), amount: 15 }],
  };
}

let savedRng = 1;
beforeEach(() => {
  savedRng = saveFastRandom();
  vi.spyOn(Date, 'now').mockReturnValue(T0);
  resetBrainWatchcountersForTest({ armRelay: false });
  enableBrainTelemetry();
  drainFires();
  _resetHorseErrorLogForTests();
  clearDecisionHud();
  setOpponentHudStoreForTest(null);
  HorseMind.setDecisionScope(null);
  HorseMind.reset();
});

afterEach(() => {
  clearDecisionHud();
  setOpponentHudStoreForTest(null);
  HorseMind.setDecisionScope(null);
  HorseMind.reset();
  _resetHorseErrorLogForTests();
  disarmBrainTelemetryForTest();
  restoreFastRandom(savedRng);
  vi.restoreAllMocks();
});

describe('LAW Part 1: Lightning NLH cash sliver-call policy-graph admission and non-timeout legalizer isolation', () => {
  it('1. Admits all 5 recorded Lightning NLH 0.50/1.00 river closing sliver-call shapes (#63759701, #63775345, #63786457, #63874436, #63882078) end-to-end through HandController -> LightningHorse -> WorkerClient -> WorkerRuntime with zero fallback or refusal', async () => {
    const { lane, stop } = await createRealInMemoryLane();
    try {
      for (const spec of RECORDED_SLIVER_SPOTS) {
        resetBrainWatchcountersForTest({ armRelay: false });
        enableBrainTelemetry();
        drainFires();

        const turn = buildRiverSliverControllerTurn(spec);
        const snap = buildLightningHorseSnapshot(turn);
        const expectedSliver = Math.round((spec.villainAllInBet - spec.heroRiverBet) * 100) / 100;
        expect(
          Math.round((snap.gameState.toCall ?? 0) * 100) / 100,
          `#${spec.handNumber} toCall`
        ).toBe(expectedSliver);
        expect(
          expectedSliver / (snap.gameState.pot + expectedSliver),
          `#${spec.handNumber} sliver price <= ${HOLDEM_CASH_SLIVER_PRICE}`
        ).toBeLessThanOrEqual(HOLDEM_CASH_SLIVER_PRICE);

        // Execute through the real decideLightningHorse -> LiveHorseDecisionWorkerClient -> WorkerRuntime -> HorseLogic.decide
        let workerErr: unknown = null;
        const res = await decideLightningHorse(
          turn,
          new AbortController().signal,
          () => lane,
          (err) => {
            workerErr = err;
          }
        );

        expect(
          workerErr instanceof Error ? workerErr.message : workerErr,
          `#${spec.handNumber} workerErr`
        ).toBeNull();
        expect(res.workerFallback, `#${spec.handNumber} no worker fallback`).toBe(false);
        expect(res.action, `#${spec.handNumber} calls sliver`).toBe('call');
        expect(Math.round((res.amount ?? 0) * 100) / 100, `#${spec.handNumber} exact amount`).toBe(
          expectedSliver
        );
        expect(res.fast).not.toBeNull();

        // Confirm the worker really executed holdem_cash_sliver_call as a wager_rules fold -> call transition
        const wr = res.fast!.decision.policyGraph?.transitions.find(
          (t) => t.node === 'wager_rules'
        );
        expect(wr?.before, `#${spec.handNumber} wager_rules entered as fold`).toEqual({
          action: 'fold',
          amount: null,
        });
        expect(wr?.after.action, `#${spec.handNumber} wager_rules exited as call`).toBe('call');
        expect(wr?.changed, `#${spec.handNumber} wager_rules changed`).toBe(true);

        // Direct gate check passes under live tokenCallPrice
        expect(
          horseDecisionReceiptRefusalForGates(
            res.fast!.decision,
            'nlh',
            { player: snap.player, gameState: snap.gameState, tokenCallPrice: true },
            [false],
            [false]
          ),
          `#${spec.handNumber} receipt gate null`
        ).toBeNull();

        // Zero degraded legalizer counters and zero fallback fires
        expect(peekBrainWatchcounters().poker_horse_legalizer_degraded_total.total).toBe(0);
        const fires = drainFires().map((f) => f.feature);
        expect(fires.some((f) => f.startsWith('lightning_horse_fallback_'))).toBe(false);
      }
    } finally {
      await stop();
    }
  });

  it('2. Refuses forged/out-of-scope sliver-call receipts (`policy_graph`) and isolates `lightning_timeout` legalizer degradation strictly to `expired` timeouts (never `result_refused`)', async () => {
    const spec = RECORDED_SLIVER_SPOTS[0]!;
    const turn = buildRiverSliverControllerTurn(spec);
    const snap = buildLightningHorseSnapshot(turn);

    seedFastRandom(20261230);
    const realDecision = HorseLogic.decide(
      snap.player,
      snap.gameState,
      snap.style,
      snap.mods,
      EXPLICIT_LIVE_NLH_OPTS
    );
    expect(realDecision.action).toBe('call');
    expect(
      horseDecisionReceiptRefusalForGates(
        realDecision,
        'nlh',
        { player: snap.player, gameState: snap.gameState, tokenCallPrice: true },
        [false],
        [false]
      )
    ).toBeNull();

    // 2a. Pre-fix / tokenCallPrice-disabled refusal proof: when tokenCallPrice could not have been on,
    // the exact same wager_rules fold -> call receipt is refused as 'policy_graph'!
    expect(
      tokenCallPriceGate(
        { tokenCallPrice: false },
        buildExplicitSwitchMessage({ tokenCallPrice: 'off' }).config
      )
    ).toBe(false);
    expect(tokenCallPriceGate({ tokenCallPrice: false }, buildExplicitSwitchMessage().config)).toBe(
      true
    );
    expect(
      horseDecisionReceiptRefusalForGates(
        realDecision,
        'nlh',
        { player: snap.player, gameState: snap.gameState, tokenCallPrice: false },
        [false],
        [false]
      )
    ).toBe('policy_graph');

    // 2b. Out-of-scope price (> 0.02 of pot) or wrong call amount is refused as 'policy_graph'
    const smallPotGs = { ...snap.gameState, pot: 5, contestablePot: 5 } as HorseGameStateV2;
    expect(
      horseDecisionReceiptRefusalForGates(
        realDecision,
        'nlh',
        { player: snap.player, gameState: smallPotGs, tokenCallPrice: true },
        [false],
        [false]
      )
    ).toBe('policy_graph');

    const forgedAmtDecision = structuredClone(realDecision);
    forgedAmtDecision.amount = 0.99;
    for (const t of forgedAmtDecision.policyGraph!.transitions) {
      if (t.node === 'wager_rules') t.after = { action: 'call', amount: 0.99 };
      if (t.node === 'timing') {
        t.before = { action: 'call', amount: 0.99 };
        t.after = { action: 'call', amount: 0.99 };
      }
    }
    forgedAmtDecision.policyGraph!.finalAction = { action: 'call', amount: 0.99 };
    expect(
      horseDecisionReceiptRefusalForGates(
        forgedAmtDecision,
        'nlh',
        { player: snap.player, gameState: snap.gameState, tokenCallPrice: true },
        [false],
        [false]
      )
    ).toBe('policy_graph');

    // 2c. Non-timeout `result_refused` rejection in decideLightningHorse does NOT increment `lightning_timeout`!
    resetBrainWatchcountersForTest({ armRelay: false });
    enableBrainTelemetry();
    drainFires();

    const refusedLane = {
      decideFast: async () => {
        throw markHorseDecisionRejection(
          new Error('horse decision worker returned invalid policy receipt: policy_graph'),
          'result_refused'
        );
      },
    } as unknown as LiveHorseDecisionLane;

    const refusedFallback = await decideLightningHorse(
      turn,
      new AbortController().signal,
      () => refusedLane
    );
    expect(refusedFallback.workerFallback).toBe(true);
    expect(refusedFallback.action).toBe('fold');
    expect(peekBrainWatchcounters().poker_horse_legalizer_degraded_total.total).toBe(0);
    const refusedFires = Object.fromEntries(drainFires().map((r) => [r.feature, r.fires]));
    expect(refusedFires['lightning_horse_fallback_result_refused_seen']).toBe(1);
    expect(refusedFires['lightning_horse_fallback_street_river_seen']).toBe(1);

    // 2d. Genuine `expired` timeout STILL increments `poker_horse_legalizer_degraded_total` (`lightning_timeout`) by 1!
    resetBrainWatchcountersForTest({ armRelay: false });
    enableBrainTelemetry();
    drainFires();

    const expiredLane = {
      decideFast: async () => {
        throw new HorseDecisionExpiredError();
      },
    } as unknown as LiveHorseDecisionLane;

    const expiredFallback = await decideLightningHorse(
      turn,
      new AbortController().signal,
      () => expiredLane
    );
    expect(expiredFallback.workerFallback).toBe(true);
    expect(expiredFallback.action).toBe('fold');
    const degraded = peekBrainWatchcounters().poker_horse_legalizer_degraded_total;
    expect(degraded.total).toBe(1);
    expect(degraded.series.filter((s) => s.value > 0)).toEqual([
      { variant: 'nlh', mode: 'cash', reason: 'lightning_timeout', value: 1 },
    ]);
  });
});

describe('LAW Part 2: Unmocked OpponentHudStore -> Snapshot Transport -> Worker -> HorseLogic.decide Wave-5 NLH Cash Co-Activation Pipeline', () => {
  it('3. Ingests real completed NLH cash hands into OpponentHudStore, delivers non-empty { opponentHud } with postflop pf.* exact counters across all 4 streets x HU/4-way + Lightning, and enforces all 6 Wave-5 audit scenarios with valid receipts, identity blindness, zero seed drift, and zero PLO4/PLO5/PLO6 mutation', async () => {
    const mathRandomSpy = vi.spyOn(Math, 'random').mockReturnValue(0.5);
    const flushAsync = async () => {
      for (let i = 0; i < 8; i++) await Promise.resolve();
    };

    // Seat 4 = Person-1 Regular (45% VPIP / 26% PFR / 11% 3-bet / 0% medium river bluff / sticky caller)
    // Seat 5 = Person-5 Nit (10% VPIP / 7% PFR / 2.5% 3-bet / value-only low bigBetShare)
    const PERSON_1_ID = U(4);
    const PERSON_5_ID = U(5);
    const HERO_ID = U(1);

    const stored = new Map<string, HudStoredRow>();
    const store = new OpponentHudStore({
      read: async (ids, fam) =>
        ids.flatMap((id) => {
          const row = stored.get(`${fam}|${id}`);
          return row ? [structuredClone(row)] : [];
        }),
      recent: async () => [],
      upsert: async () => [],
      now: () => T0,
    });
    setOpponentHudStoreForTest(store);
    armOpponentHudFromSwitch(buildExplicitSwitchMessage());
    expect(store.armed()).toBe(true);
    expect(store.nlhPreflopConsumer()).toBe(true);
    expect(store.nlhFlopConsumer()).toBe(true);
    expect(store.nlhTurnConsumer()).toBe(true);
    expect(store.nlhRiverConsumer()).toBe(true);

    // Warm all 6 table seats so onAcceptedHand updates live in-memory profiles directly
    store.warm([1, 2, 3, 4, 5, 6].map(U), 'nlh', 'sit');
    await flushAsync();

    // Feed 200 completed hands for Person-1 (Seat 4 against helper Seat 3):
    // - Hands 0..10 (11 hands): 3-bet over helper open (11/100 3-bet opps = 11% 3-bet, VPIP+PFR)
    // - Hands 11..51 (41 hands): open-raise (total PFR = 52/200 = 26% PFR), 21 reach 50% river shown top two-pair (0% bluffs!)
    // - Hands 52..89 (38 hands): cold-call helper open (total VPIP = 90/200 = 45% VPIP), 24 call big river bet & 14 fold (~63% sticky call / ~37% foldToBigBet)
    // - Hands 90..199 (110 hands): fold preflop (89 of them facing helper open -> total 3-bet opps = 11 + 38 + 51 = 100, hits = 11 -> 11%!)
    let handSeq = 1;
    for (let i = 0; i < 200; i++) {
      const atMs = T0 - (500 - i) * 60_000;
      if (i < 11) {
        expect(
          store.onAcceptedHand(
            buildCompletedNlhCashHandRow({
              handSeq: handSeq++,
              atMs,
              subjectSeat: 4,
              helperSeat: 3,
              subjectAction: 'three_bet',
              postflopLine: i < 5 ? 'river_big_bet' : 'river_med_value_shown',
            })
          )
        ).toBe(6);
      } else if (i < 52) {
        expect(
          store.onAcceptedHand(
            buildCompletedNlhCashHandRow({
              handSeq: handSeq++,
              atMs,
              subjectSeat: 4,
              helperSeat: 3,
              subjectAction: 'open_raise',
              postflopLine:
                i < 32
                  ? 'river_med_value_shown'
                  : i < 42
                    ? 'flop_face_small_raise'
                    : 'flop_face_small_call',
            })
          )
        ).toBe(6);
      } else if (i < 90) {
        expect(
          store.onAcceptedHand(
            buildCompletedNlhCashHandRow({
              handSeq: handSeq++,
              atMs,
              subjectSeat: 4,
              helperSeat: 3,
              subjectAction: 'call',
              postflopLine: i < 80 ? 'call_down_big' : 'fold_to_bet',
            })
          )
        ).toBe(6);
      } else {
        expect(
          store.onAcceptedHand(
            buildCompletedNlhCashHandRow({
              handSeq: handSeq++,
              atMs,
              subjectSeat: 4,
              helperSeat: 3,
              subjectAction: 'fold',
            })
          )
        ).toBe(6);
      }
    }

    // Feed 200 completed hands for Person-5 Nit (Seat 5 against helper Seat 3):
    // - Hands 0..1 (2 hands): 3-bet (2 / 80 opps = 2.5% 3-bet)
    // - Hands 2..13 (12 hands): open-raise (total PFR = 14/200 = 7% PFR), 12 medium value river bets (0 big bets -> value-only low bigBetShare!)
    // - Hands 14..19 (6 hands): call preflop (total VPIP = 20/200 = 10% VPIP)
    // - Hands 20..199 (180 hands): fold preflop
    for (let i = 0; i < 200; i++) {
      const atMs = T0 - (250 - i) * 60_000;
      if (i < 2) {
        expect(
          store.onAcceptedHand(
            buildCompletedNlhCashHandRow({
              handSeq: handSeq++,
              atMs,
              subjectSeat: 5,
              helperSeat: 3,
              subjectAction: 'three_bet',
              postflopLine: 'river_med_value_shown',
            })
          )
        ).toBe(6);
      } else if (i < 14) {
        expect(
          store.onAcceptedHand(
            buildCompletedNlhCashHandRow({
              handSeq: handSeq++,
              atMs,
              subjectSeat: 5,
              helperSeat: 3,
              subjectAction: 'open_raise',
              postflopLine: 'river_med_value_shown',
            })
          )
        ).toBe(6);
      } else if (i < 20) {
        expect(
          store.onAcceptedHand(
            buildCompletedNlhCashHandRow({
              handSeq: handSeq++,
              atMs,
              subjectSeat: 5,
              helperSeat: 3,
              subjectAction: 'call',
              postflopLine: 'fold_to_bet',
            })
          )
        ).toBe(6);
      } else {
        expect(
          store.onAcceptedHand(
            buildCompletedNlhCashHandRow({
              handSeq: handSeq++,
              atMs,
              subjectSeat: 5,
              helperSeat: 3,
              subjectAction: 'fold',
            })
          )
        ).toBe(6);
      }
    }

    expect(store.profile(PERSON_1_ID, 'nlh')!.hands).toBeGreaterThanOrEqual(200);
    expect(store.profile(PERSON_5_ID, 'nlh')!.hands).toBeGreaterThanOrEqual(200);

    // Step 2: Verify 100% { opponentHud } delivery across ALL 4 streets x (2-handed HU + 4-way multiway) + LightningHorse!
    const huPlayers = [
      { user_id: HERO_ID, is_folded: false, is_sitting_out: false },
      { user_id: PERSON_1_ID, is_folded: false, is_sitting_out: false },
    ];
    const fourWayPlayers = [
      { user_id: HERO_ID, is_folded: false, is_sitting_out: false },
      { user_id: U(2), is_folded: false, is_sitting_out: false },
      { user_id: PERSON_1_ID, is_folded: false, is_sitting_out: false },
      { user_id: PERSON_5_ID, is_folded: false, is_sitting_out: false },
    ];

    for (const [tableLabel, players] of [
      ['2-handed HU', huPlayers],
      ['4-way multiway', fourWayPlayers],
    ] as const) {
      for (const stage of ['preflop', 'flop', 'turn', 'river'] as const) {
        const emitted = opponentHudSnapshotField(
          {
            gameVariant: 'nlh',
            gameMode: 'cash',
            stage,
            players,
            bigBlind: 2,
          },
          HERO_ID,
          T0
        );
        expect(emitted.opponentHud?.family, `${tableLabel} ${stage} family`).toBe('nlh');
        const p1Entry = emitted.opponentHud!.opp[PERSON_1_ID];
        expect(p1Entry, `${tableLabel} ${stage} Person-1 present`).toBeDefined();
        if (stage !== 'preflop') {
          const xcKeys = Object.keys(p1Entry!.xc ?? {});
          expect(
            xcKeys.some((k) => k.startsWith('pf.vpip.sh.')),
            `${tableLabel} ${stage} retains pf.vpip.sh.*`
          ).toBe(true);
          expect(
            xcKeys.some((k) => k.startsWith('pf.pfr.sh.')),
            `${tableLabel} ${stage} retains pf.pfr.sh.*`
          ).toBe(true);
          expect(
            xcKeys.some((k) => k.startsWith('pf.3bet.sh.')),
            `${tableLabel} ${stage} retains pf.3bet.sh.*`
          ).toBe(true);
        }
      }
    }

    // Verify LightningHorse snapshot builder (`buildLightningHorseSnapshot`) also attaches non-empty { opponentHud } on HU and 4-way!
    for (const count of [2, 4] as const) {
      const lSeats: SeatPlayer[] = Array.from({ length: count }, (_, idx) => {
        const uid = idx === 0 ? HERO_ID : idx === 1 ? PERSON_1_ID : idx === 2 ? PERSON_5_ID : U(2);
        return {
          seat: idx + 1,
          user_id: uid,
          username: `L-${idx + 1}`,
          stack: 200,
          bet: 0,
          totalInvested: 0,
          cards: [],
          is_folded: false,
          is_all_in: false,
          is_sitting_out: false,
          is_horse: idx === 0,
        };
      });
      const lHc = new HandController(
        {
          tableId: TABLE_ID,
          handNumber: 63990000 + count,
          gameVariant: 'nlh',
          smallBlind: 1,
          bigBlind: 2,
          rakeConfig: { percent: 5, cap: 3, noFlopNoDrop: true },
        } as HandConfig,
        lSeats,
        count
      );
      lHc.start();
      const curSeat = lHc.getState().currentPlayerSeat!;
      const curUser = lHc.getState().players.find((p) => p.seat === curSeat)!.user_id;
      const lSnap = buildLightningHorseSnapshot({
        hc: lHc,
        userId: curUser,
        seat: curSeat,
        horseProfile: {},
        variant: 'nlh',
        bigBlind: 2,
        smallBlind: 1,
        ante: 0,
        bigBlindAnte: false,
        allInOrFold: false,
        actionTimeSeconds: 15,
        actions: lHc.getState().actionHistory,
        generation: 1,
        fence: `${TABLE_ID}:l-${count}:1:pre`,
        turnStartMs: T0 - 50,
        now: T0,
      });
      expect(
        (lSnap as unknown as { opponentHud?: { family: string } }).opponentHud?.family,
        `Lightning ${count}-way opponentHud`
      ).toBe('nlh');
    }

    // Helper that runs the REAL transport -> installDecisionHud -> HorseLogic.decide -> receipt gates + seed & identity checks!
    const runPipelineDecision = (spot: {
      label: string;
      hero: SeatPlayer;
      gs: HorseGameStateV2;
      opts?: HorseDecideOpts;
    }): { decision: HorseDecision; fires: string[] } => {
      const opts: HorseDecideOpts = {
        ...EXPLICIT_LIVE_NLH_OPTS,
        ...(spot.opts ?? {}),
        decisionTimeMs: T0,
        observeMind: false,
        telemetry: true,
      };
      const emitted = opponentHudSnapshotField(spot.gs, spot.hero.user_id, T0);
      expect(emitted.opponentHud?.family, `${spot.label} emitted HUD packet`).toBe('nlh');

      const seeds = [20261230, 100003, 777777, 42424242, 987654321];
      let firstDecision: HorseDecision | null = null;
      let firstFires: string[] = [];

      for (const s of seeds) {
        clearDecisionHud();
        installDecisionHud(emitted.opponentHud!);

        // Verify postflop raw tier resolution from real store packet when Person-1 or Person-5 is in the hand
        if (spot.gs.stage !== 'preflop' && emitted.opponentHud!.opp[PERSON_1_ID] !== undefined) {
          const pfrRead = decisionOpponentKnowledge(PERSON_1_ID, 'holdem.cash.preflopRaise', {
            prior: 0.22,
            atMs: T0,
          })!;
          expect(pfrRead.lifetimeLayer, `${spot.label} raw preflop layer`).toBe('raw');
        }

        mathRandomSpy.mockClear();
        seedFastRandom(s);
        seedHorseBetSizeRandom(s);
        seedHorseTimingRandom(s);
        drainFires();

        const scoped = withDecisionFireScope(() =>
          HorseLogic.decide(spot.hero, spot.gs, CASH_PROFILE.style, CASH_PROFILE.mods, opts)
        );
        const d = scoped.value;
        const fires = drainFires().map((f) => f.feature);

        // Zero Math.random() inside HorseLogic.decide
        expect(mathRandomSpy, `${spot.label} zero Math.random`).not.toHaveBeenCalled();

        // Phase 6 and worker receipt gates must both pass cleanly
        expect(
          horsePhase6AttributionMismatch(d, {
            gameState: spot.gs,
            player: spot.hero,
            opts,
          }),
          `${spot.label} phase6 attribution valid`
        ).toBeNull();
        expect(
          horseDecisionReceiptRefusalForGates(
            d,
            'nlh',
            { player: spot.hero, gameState: spot.gs, tokenCallPrice: true },
            [false],
            [false]
          ),
          `${spot.label} worker receipt valid`
        ).toBeNull();

        if (firstDecision === null) {
          firstDecision = d;
          firstFires = fires;
        } else {
          // Zero fastRandom() coin-flip drift across independent incoming seeds
          expect(d.action, `${spot.label} seed ${s} action invariant`).toBe(firstDecision.action);
          expect(d.amount ?? null, `${spot.label} seed ${s} amount invariant`).toBe(
            firstDecision.amount ?? null
          );
        }
      }

      // Identity blindness check: clone profiles to fresh UUIDs and flip `is_horse` boolean + `humanUserIds`
      const idMap = new Map<string, string>([
        [PERSON_1_ID, U(104)],
        [PERSON_5_ID, U(105)],
        [U(2), U(102)],
        [U(3), U(103)],
        [U(6), U(106)],
      ]);
      for (const [origId, aliasId] of idMap) {
        const prof = store.profile(origId, 'nlh');
        if (prof) {
          const clonedProf = structuredClone(prof);
          clonedProf.user = aliasId;
          stored.set(`nlh|${aliasId}`, {
            user_id: aliasId,
            family: 'nlh',
            version: 1,
            hands: clonedProf.hands,
            wm_ms: T0,
            rev: 1,
            profile: clonedProf,
          });
        }
      }
      store.warm([...idMap.values()], 'nlh', 'sit');

      for (const oppHorseFlag of [false, true] as const) {
        const swappedPlayers = spot.gs.players.map((p) =>
          p.seat === spot.hero.seat
            ? { ...p }
            : {
                ...p,
                user_id: idMap.get(p.user_id) ?? p.user_id,
                is_horse: oppHorseFlag,
              }
        );
        const swappedHistory = (spot.gs.actionHistory ?? []).map((a) => ({
          ...a,
          userId: a.userId ? (idMap.get(a.userId) ?? a.userId) : a.userId,
        }));
        const swappedGs: HorseGameStateV2 = {
          ...spot.gs,
          players: swappedPlayers,
          actionHistory: swappedHistory,
          humanUserIds: oppHorseFlag
            ? []
            : swappedPlayers.filter((p) => p.seat !== spot.hero.seat).map((p) => p.user_id),
        };
        // Remap emitted packet keys to swapped opponent IDs (same exact profile data, new UUIDs)
        const swappedPacket = structuredClone(emitted.opponentHud!);
        const remappedOpp: typeof swappedPacket.opp = {};
        for (const [k, val] of Object.entries(swappedPacket.opp)) {
          remappedOpp[idMap.get(k) ?? k] = val;
        }
        swappedPacket.opp = remappedOpp;

        clearDecisionHud();
        installDecisionHud(swappedPacket);
        seedFastRandom(20261230);
        seedHorseBetSizeRandom(20261230);
        seedHorseTimingRandom(20261230);
        const swappedD = HorseLogic.decide(
          spot.hero,
          swappedGs,
          CASH_PROFILE.style,
          CASH_PROFILE.mods,
          opts
        );
        expect(
          swappedD.action,
          `${spot.label} identity-blind action (is_horse=${oppHorseFlag})`
        ).toBe(firstDecision!.action);
        expect(
          swappedD.amount ?? null,
          `${spot.label} identity-blind amount (is_horse=${oppHorseFlag})`
        ).toBe(firstDecision!.amount ?? null);
      }

      return { decision: firstDecision!, fires: firstFires };
    };

    const makeSixMaxPlayers = (
      activeBySeat: Record<
        number,
        {
          userId: string;
          stack: number;
          bet: number;
          totalInvested: number;
          isHorse: boolean;
        }
      >
    ): SeatPlayer[] =>
      [1, 2, 3, 4, 5, 6].map((seat) => {
        const active = activeBySeat[seat];
        if (active) {
          return {
            seat,
            user_id: active.userId,
            username: `Seat-${seat}`,
            stack: active.stack,
            bet: active.bet,
            totalInvested: active.totalInvested,
            cards: [],
            is_folded: false,
            is_all_in: false,
            is_sitting_out: false,
            is_horse: active.isHorse,
          };
        }
        return {
          seat,
          user_id: U(seat),
          username: `Seat-${seat}`,
          stack: 200,
          bet: 0,
          totalInvested: 0,
          cards: [],
          is_folded: true,
          is_all_in: false,
          is_sitting_out: false,
          is_horse: true,
        };
      });

    // Scenario A (#63868803): 4-straight river (Qd Jc 9s 8h 2c), Hero 9d 6d facing Person-1 50% pot ($20 into $40) barrel -> folds!
    const players63868803 = makeSixMaxPlayers({
      1: { userId: HERO_ID, stack: 180, bet: 0, totalInvested: 20, isHorse: true },
      4: { userId: PERSON_1_ID, stack: 160, bet: 20, totalInvested: 40, isHorse: false },
    });
    const hero63868803: SeatPlayer = { ...players63868803[0]!, cards: parseCards('9d 6d') };
    const gs63868803 = {
      stateSchemaVersion: 1,
      gameVariant: 'nlh',
      gameMode: 'cash',
      format: 'cash',
      bettingStructure: 'no_limit',
      variantRules: horseVariantRulesFor('nlh'),
      stage: 'river',
      bigBlind: 2,
      smallBlind: 1,
      ante: 0,
      bigBlindAnte: false,
      allInOrFold: false,
      bombPot: false,
      boardCount: 1,
      dealerSeat: 1,
      heroSeat: 1,
      currentPlayerSeat: 1,
      dealtSeatIds: [1, 2, 3, 4, 5, 6],
      blindSeats: { smallBlind: 2, bigBlind: 3 },
      pot: 60,
      contestablePot: 60,
      pots: [{ amount: 60, eligiblePlayers: [HERO_ID, PERSON_1_ID] }],
      toCall: 20,
      currentBet: 20,
      minRaise: 20,
      lastRaise: 20,
      minRaiseTo: 40,
      maxRaiseTo: 180,
      legalActions: ['fold', 'call', 'raise'],
      communityCards: parseCards('Qd Jc 9s 8h 2c'),
      communityCards2: [],
      communityCards3: [],
      players: players63868803,
      actionHistory: [
        {
          seat: 4,
          userId: PERSON_1_ID,
          stage: 'preflop',
          action: 'raise',
          amount: 6,
          timestamp: T0 - 30_000,
        },
        {
          seat: 1,
          userId: HERO_ID,
          stage: 'preflop',
          action: 'call',
          amount: 6,
          timestamp: T0 - 29_000,
        },
        {
          seat: 4,
          userId: PERSON_1_ID,
          stage: 'flop',
          action: 'bet',
          amount: 6,
          timestamp: T0 - 20_000,
        },
        {
          seat: 1,
          userId: HERO_ID,
          stage: 'flop',
          action: 'call',
          amount: 6,
          timestamp: T0 - 19_000,
        },
        {
          seat: 4,
          userId: PERSON_1_ID,
          stage: 'turn',
          action: 'bet',
          amount: 8,
          timestamp: T0 - 10_000,
        },
        {
          seat: 1,
          userId: HERO_ID,
          stage: 'turn',
          action: 'call',
          amount: 8,
          timestamp: T0 - 9_000,
        },
        {
          seat: 4,
          userId: PERSON_1_ID,
          stage: 'river',
          action: 'bet',
          amount: 20,
          timestamp: T0 - 2_000,
        },
      ],
    } as unknown as HorseGameStateV2;
    const res63868803 = runPipelineDecision({
      label: '#63868803 4-straight river 50% barrel',
      hero: hero63868803,
      gs: gs63868803,
    });
    expect(res63868803.decision.action).toBe('fold');
    expect(res63868803.fires).not.toContain('holdem_river_people_prior_call');

    // Scenario B (#63873815): Paired-board turn (2c 2s Qd 4d), Hero Td Qc facing >33% barrel ($34 into $45) after flop raise -> 1-pair raise-war blocked!
    const players63873815 = makeSixMaxPlayers({
      1: { userId: HERO_ID, stack: 140, bet: 0, totalInvested: 22.5, isHorse: true },
      4: { userId: PERSON_1_ID, stack: 110, bet: 34, totalInvested: 56.5, isHorse: false },
    });
    const hero63873815: SeatPlayer = { ...players63873815[0]!, cards: parseCards('Td Qc') };
    const gs63873815 = {
      ...gs63868803,
      stage: 'turn',
      bigBlind: 1,
      smallBlind: 0.5,
      pot: 79,
      contestablePot: 79,
      pots: [{ amount: 79, eligiblePlayers: [HERO_ID, PERSON_1_ID] }],
      toCall: 34,
      currentBet: 34,
      minRaise: 34,
      lastRaise: 34,
      minRaiseTo: 68,
      maxRaiseTo: 140,
      legalActions: ['fold', 'call', 'raise', 'all_in'],
      communityCards: parseCards('2c 2s Qd 4d'),
      players: players63873815,
      actionHistory: [
        {
          seat: 1,
          userId: HERO_ID,
          stage: 'preflop',
          action: 'raise',
          amount: 3,
          timestamp: T0 - 30_000,
        },
        {
          seat: 4,
          userId: PERSON_1_ID,
          stage: 'preflop',
          action: 'call',
          amount: 3,
          timestamp: T0 - 29_000,
        },
        {
          seat: 4,
          userId: PERSON_1_ID,
          stage: 'flop',
          action: 'check',
          amount: 0,
          timestamp: T0 - 20_000,
        },
        {
          seat: 1,
          userId: HERO_ID,
          stage: 'flop',
          action: 'bet',
          amount: 5,
          timestamp: T0 - 19_000,
        },
        {
          seat: 4,
          userId: PERSON_1_ID,
          stage: 'flop',
          action: 'raise',
          amount: 19,
          isFullRaise: true,
          timestamp: T0 - 18_000,
        },
        {
          seat: 1,
          userId: HERO_ID,
          stage: 'flop',
          action: 'call',
          amount: 14,
          timestamp: T0 - 17_000,
        },
        {
          seat: 4,
          userId: PERSON_1_ID,
          stage: 'turn',
          action: 'bet',
          amount: 34,
          timestamp: T0 - 4_000,
        },
      ],
    } as unknown as HorseGameStateV2;
    const res63873815 = runPipelineDecision({
      label: '#63873815 paired-board turn 1-pair raise-war block',
      hero: hero63873815,
      gs: gs63873815,
    });
    expect(['call', 'fold']).toContain(res63873815.decision.action);

    // Scenario C (#63874076): OOP BB 9d Qd squeeze facing UTG open (Person-5 Nit, $6) + HJ call (Person-1 Sticky, $6) -> squeeze vetoed (never raises)!
    // Seat topology: Dealer = 2, SB = 3, BB = 1 (Hero), UTG = 4 (Person-5), HJ = 5 (Person-1), CO = 6
    const players63874076: SeatPlayer[] = [
      {
        seat: 1,
        user_id: HERO_ID,
        username: 'Seat-1',
        stack: 198,
        bet: 2,
        totalInvested: 2,
        cards: [],
        is_folded: false,
        is_all_in: false,
        is_sitting_out: false,
        is_horse: true,
      },
      {
        seat: 2,
        user_id: U(2),
        username: 'Seat-2',
        stack: 200,
        bet: 0,
        totalInvested: 0,
        cards: [],
        is_folded: true,
        is_all_in: false,
        is_sitting_out: false,
        is_horse: true,
      },
      {
        seat: 3,
        user_id: U(3),
        username: 'Seat-3',
        stack: 199,
        bet: 1,
        totalInvested: 1,
        cards: [],
        is_folded: true,
        is_all_in: false,
        is_sitting_out: false,
        is_horse: true,
      },
      {
        seat: 4,
        user_id: PERSON_5_ID,
        username: 'Seat-4',
        stack: 194,
        bet: 6,
        totalInvested: 6,
        cards: [],
        is_folded: false,
        is_all_in: false,
        is_sitting_out: false,
        is_horse: false,
      },
      {
        seat: 5,
        user_id: PERSON_1_ID,
        username: 'Seat-5',
        stack: 194,
        bet: 6,
        totalInvested: 6,
        cards: [],
        is_folded: false,
        is_all_in: false,
        is_sitting_out: false,
        is_horse: false,
      },
      {
        seat: 6,
        user_id: U(6),
        username: 'Seat-6',
        stack: 200,
        bet: 0,
        totalInvested: 0,
        cards: [],
        is_folded: true,
        is_all_in: false,
        is_sitting_out: false,
        is_horse: true,
      },
    ];
    const hero63874076: SeatPlayer = { ...players63874076[0]!, cards: parseCards('9d Qd') };
    const gs63874076 = {
      ...gs63868803,
      stage: 'preflop',
      dealerSeat: 2,
      heroSeat: 1,
      currentPlayerSeat: 1,
      blindSeats: { smallBlind: 3, bigBlind: 1 },
      pot: 15,
      contestablePot: 15,
      pots: [{ amount: 15, eligiblePlayers: [HERO_ID, PERSON_5_ID, PERSON_1_ID] }],
      toCall: 4,
      currentBet: 6,
      minRaise: 4,
      lastRaise: 4,
      minRaiseTo: 10,
      maxRaiseTo: 200,
      legalActions: ['fold', 'call', 'raise', 'all_in'],
      communityCards: [],
      players: players63874076,
      actionHistory: [
        {
          seat: 4,
          userId: PERSON_5_ID,
          stage: 'preflop',
          action: 'raise',
          amount: 6,
          timestamp: T0 - 10_000,
        },
        {
          seat: 5,
          userId: PERSON_1_ID,
          stage: 'preflop',
          action: 'call',
          amount: 6,
          timestamp: T0 - 9_000,
        },
        {
          seat: 6,
          userId: U(6),
          stage: 'preflop',
          action: 'fold',
          amount: 0,
          timestamp: T0 - 8_000,
        },
        {
          seat: 2,
          userId: U(2),
          stage: 'preflop',
          action: 'fold',
          amount: 0,
          timestamp: T0 - 7_000,
        },
        {
          seat: 3,
          userId: U(3),
          stage: 'preflop',
          action: 'fold',
          amount: 0,
          timestamp: T0 - 6_000,
        },
      ],
    } as unknown as HorseGameStateV2;
    const res63874076 = runPipelineDecision({
      label: '#63874076 OOP BB 9dQd squeeze veto',
      hero: hero63874076,
      gs: gs63874076,
    });
    expect(res63874076.decision.action).not.toBe('raise');
    expect(res63874076.decision.action).not.toBe('all_in');

    // Scenario D (#63731427): 440bb deep turn (Kc 8d 3s 2h), Hero OOP Ad Ks top pair acting first after calling Person-5 cold 4-bet -> donk suppressed (`check`)!
    const players63731427 = makeSixMaxPlayers({
      1: { userId: HERO_ID, stack: 760, bet: 0, totalInvested: 120, isHorse: true },
      5: { userId: PERSON_5_ID, stack: 760, bet: 0, totalInvested: 120, isHorse: false },
    });
    const hero63731427: SeatPlayer = { ...players63731427[0]!, cards: parseCards('Ad Ks') };
    const gs63731427 = {
      ...gs63868803,
      stage: 'turn',
      dealerSeat: 5,
      heroSeat: 1,
      currentPlayerSeat: 1,
      blindSeats: { smallBlind: 6, bigBlind: 1 },
      pot: 243,
      contestablePot: 243,
      pots: [{ amount: 243, eligiblePlayers: [HERO_ID, PERSON_5_ID] }],
      toCall: 0,
      currentBet: 0,
      minRaise: 2,
      lastRaise: 0,
      minRaiseTo: 2,
      maxRaiseTo: 760,
      legalActions: ['check', 'bet', 'all_in'],
      communityCards: parseCards('Kc 8d 3s 2h'),
      players: players63731427,
      actionHistory: [
        {
          seat: 1,
          userId: HERO_ID,
          stage: 'preflop',
          action: 'raise',
          amount: 6,
          timestamp: T0 - 40_000,
        },
        {
          seat: 3,
          userId: U(3),
          stage: 'preflop',
          action: 'raise',
          amount: 20,
          timestamp: T0 - 38_000,
        },
        {
          seat: 5,
          userId: PERSON_5_ID,
          stage: 'preflop',
          action: 'raise',
          amount: 80,
          timestamp: T0 - 36_000,
        },
        {
          seat: 1,
          userId: HERO_ID,
          stage: 'preflop',
          action: 'call',
          amount: 80,
          timestamp: T0 - 34_000,
        },
        {
          seat: 3,
          userId: U(3),
          stage: 'preflop',
          action: 'fold',
          amount: 0,
          timestamp: T0 - 32_000,
        },
        {
          seat: 1,
          userId: HERO_ID,
          stage: 'flop',
          action: 'check',
          amount: 0,
          timestamp: T0 - 20_000,
        },
        {
          seat: 5,
          userId: PERSON_5_ID,
          stage: 'flop',
          action: 'bet',
          amount: 40,
          timestamp: T0 - 18_000,
        },
        {
          seat: 1,
          userId: HERO_ID,
          stage: 'flop',
          action: 'call',
          amount: 40,
          timestamp: T0 - 16_000,
        },
      ],
    } as unknown as HorseGameStateV2;
    const res63731427 = runPipelineDecision({
      label: '#63731427 440bb turn donk into cold-4-bettor suppressed',
      hero: hero63731427,
      gs: gs63731427,
    });
    expect(res63731427.decision.action).toBe('check');

    // Scenario E (#63869029): River nut-straight (`Qc Jd` on `Ts 9c 8h 2d 3s`) facing 50% pot river lead ($15 into $30) -> raised for value!
    const players63869029 = makeSixMaxPlayers({
      1: { userId: HERO_ID, stack: 185, bet: 0, totalInvested: 15, isHorse: true },
      4: { userId: PERSON_1_ID, stack: 170, bet: 15, totalInvested: 30, isHorse: false },
    });
    const hero63869029: SeatPlayer = { ...players63869029[0]!, cards: parseCards('Qc Jd') };
    const gs63869029 = {
      ...gs63868803,
      stage: 'river',
      dealerSeat: 1,
      heroSeat: 1,
      currentPlayerSeat: 1,
      pot: 45,
      contestablePot: 45,
      pots: [{ amount: 45, eligiblePlayers: [HERO_ID, PERSON_1_ID] }],
      toCall: 15,
      currentBet: 15,
      minRaise: 15,
      lastRaise: 15,
      minRaiseTo: 30,
      maxRaiseTo: 185,
      legalActions: ['fold', 'call', 'raise', 'all_in'],
      communityCards: parseCards('Ts 9c 8h 2d 3s'),
      players: players63869029,
      actionHistory: [
        {
          seat: 1,
          userId: HERO_ID,
          stage: 'preflop',
          action: 'raise',
          amount: 6,
          timestamp: T0 - 30_000,
        },
        {
          seat: 4,
          userId: PERSON_1_ID,
          stage: 'preflop',
          action: 'call',
          amount: 6,
          timestamp: T0 - 29_000,
        },
        {
          seat: 4,
          userId: PERSON_1_ID,
          stage: 'flop',
          action: 'check',
          amount: 0,
          timestamp: T0 - 20_000,
        },
        {
          seat: 1,
          userId: HERO_ID,
          stage: 'flop',
          action: 'bet',
          amount: 9,
          timestamp: T0 - 19_000,
        },
        {
          seat: 4,
          userId: PERSON_1_ID,
          stage: 'flop',
          action: 'call',
          amount: 9,
          timestamp: T0 - 18_000,
        },
        {
          seat: 4,
          userId: PERSON_1_ID,
          stage: 'turn',
          action: 'check',
          amount: 0,
          timestamp: T0 - 10_000,
        },
        {
          seat: 1,
          userId: HERO_ID,
          stage: 'turn',
          action: 'check',
          amount: 0,
          timestamp: T0 - 9_000,
        },
        {
          seat: 4,
          userId: PERSON_1_ID,
          stage: 'river',
          action: 'bet',
          amount: 15,
          timestamp: T0 - 2_000,
        },
      ],
    } as unknown as HorseGameStateV2;
    const res63869029 = runPipelineDecision({
      label: '#63869029 river nut-straight lead raised for value',
      hero: hero63869029,
      gs: gs63869029,
    });
    expect(['raise', 'all_in']).toContain(res63869029.decision.action);
    if (res63869029.decision.action === 'raise') {
      expect(res63869029.decision.amount!).toBeGreaterThanOrEqual(39);
    }

    // Scenario F: VPIP-floor `72o` UTG cushion folded on >= 2-hand cushion (Classic & Lightning) and limped at 1-hand cliff!
    // Dealer = 4, SB = 5, BB = 6, UTG = 1 (Hero, 5 players behind: 2, 3, 4, 5, 6)
    const playersUtg72o: SeatPlayer[] = [1, 2, 3, 4, 5, 6].map((seat) => ({
      seat,
      user_id: seat === 1 ? HERO_ID : seat === 4 ? PERSON_1_ID : seat === 5 ? PERSON_5_ID : U(seat),
      username: `Seat-${seat}`,
      stack: seat === 5 ? 199 : seat === 6 ? 198 : 200,
      bet: seat === 5 ? 1 : seat === 6 ? 2 : 0,
      totalInvested: seat === 5 ? 1 : seat === 6 ? 2 : 0,
      cards: [],
      is_folded: false,
      is_all_in: false,
      is_sitting_out: false,
      is_horse: seat === 1,
    }));
    const heroUtg72o: SeatPlayer = { ...playersUtg72o[0]!, cards: parseCards('7c 2d') };
    const baseUtgFloorGs = {
      ...gs63868803,
      stage: 'preflop',
      dealerSeat: 4,
      heroSeat: 1,
      currentPlayerSeat: 1,
      blindSeats: { smallBlind: 5, bigBlind: 6 },
      pot: 3,
      contestablePot: 3,
      pots: [{ amount: 3, eligiblePlayers: playersUtg72o.map((p) => p.user_id) }],
      toCall: 2,
      currentBet: 2,
      minRaise: 2,
      lastRaise: 0,
      minRaiseTo: 4,
      maxRaiseTo: 200,
      legalActions: ['fold', 'call', 'raise', 'all_in'],
      communityCards: [],
      players: playersUtg72o,
      actionHistory: [],
    } as unknown as HorseGameStateV2;

    const resClassicCushion = runPipelineDecision({
      label: 'Classic VPIP-floor UTG 72o cushion fold',
      hero: heroUtg72o,
      gs: {
        ...baseUtgFloorGs,
        vpipFloor: 40,
        vpipWindowHands: 30,
        ownVpip: { hands: 30, vpip: 46.7 },
      } as HorseGameStateV2,
    });
    expect(resClassicCushion.decision.action).toBe('fold');

    const resLightningCushion = runPipelineDecision({
      label: 'Lightning VPIP-floor UTG 72o cushion fold',
      hero: heroUtg72o,
      gs: {
        ...baseUtgFloorGs,
        publicMemoryDomain: { version: 1, speed: 'lightning', ante: 'none' },
        lightningVpipFloor: {
          floor: 40,
          windowHands: 30,
          own: { hands: 29, vpipHands: 13 },
        },
      } as HorseGameStateV2,
    });
    expect(resLightningCushion.decision.action).toBe('fold');

    const resLightningCliff = runPipelineDecision({
      label: 'Lightning VPIP-floor UTG 72o 1-hand cliff limp',
      hero: heroUtg72o,
      gs: {
        ...baseUtgFloorGs,
        publicMemoryDomain: { version: 1, speed: 'lightning', ante: 'none' },
        lightningVpipFloor: {
          floor: 40,
          windowHands: 30,
          own: { hands: 29, vpipHands: 12 },
        },
      } as HorseGameStateV2,
    });
    expect(resLightningCliff.decision.action).toBe('call');

    // Scenario G (W5C #15206): <= 33% small-bet probe protection vs Person-1's store-measured elevated
    // `raiseVsSmallBet` (jddev81 profile) + anti-station bluff restraint vs Person-1's sticky `foldToBet`!
    // G0: Confirm store-emitted packet produces `tier !== 'prior'` elevated `raiseVsSmallBet` and sticky `foldToBet`!
    const flopPacket = opponentHudSnapshotField(
      {
        gameVariant: 'nlh',
        gameMode: 'cash',
        stage: 'flop',
        players: huPlayers,
        bigBlind: 2,
      },
      HERO_ID,
      T0
    );
    clearDecisionHud();
    installDecisionHud(flopPacket.opponentHud!);
    const person1RaiseSmallRead = decisionOpponentKnowledge(
      PERSON_1_ID,
      'holdem.cash.raiseVsSmallBet',
      { prior: 0.12, atMs: T0 }
    );
    const person1FoldToBetRead = decisionOpponentKnowledge(PERSON_1_ID, 'holdem.cash.foldToBet', {
      prior: 0.44,
      atMs: T0,
    });
    expect(person1RaiseSmallRead?.tier).not.toBe('prior');
    expect(person1RaiseSmallRead!.p).toBeGreaterThanOrEqual(0.12 * 1.35);
    expect(person1FoldToBetRead?.tier).not.toBe('prior');
    expect(person1FoldToBetRead!.p).toBeLessThanOrEqual(0.38);

    // G1: Flop (`Ks Qd 6h`, pot $25), Person-1 checked OOP to Hero IP with strong `Ah Kd` ->
    //     never emits an exploitable `<= 38%` small probe (upsizes into polarized `>= 60%` pot = $15+),
    //     while vulnerable medium 1-pair `Td Qc` (`pot $19`) checks instead of firing a `<= 38%` small probe!
    const playersFlopW5c = makeSixMaxPlayers({
      1: { userId: HERO_ID, stack: 194, bet: 0, totalInvested: 12.5, isHorse: true },
      4: { userId: PERSON_1_ID, stack: 194, bet: 0, totalInvested: 12.5, isHorse: false },
    });
    const baseFlopW5cGs = {
      ...gs63868803,
      stage: 'flop',
      dealerSeat: 1,
      heroSeat: 1,
      currentPlayerSeat: 1,
      pot: 25,
      contestablePot: 25,
      pots: [{ amount: 25, eligiblePlayers: [HERO_ID, PERSON_1_ID] }],
      toCall: 0,
      currentBet: 0,
      minRaise: 2,
      lastRaise: 0,
      minRaiseTo: 2,
      maxRaiseTo: 194,
      legalActions: ['check', 'bet', 'all_in'],
      communityCards: parseCards('Ks Qd 6h'),
      players: playersFlopW5c,
      actionHistory: [
        {
          seat: 1,
          userId: HERO_ID,
          stage: 'preflop',
          action: 'raise',
          amount: 6,
          timestamp: T0 - 20_000,
        },
        {
          seat: 4,
          userId: PERSON_1_ID,
          stage: 'preflop',
          action: 'call',
          amount: 6,
          timestamp: T0 - 19_000,
        },
        {
          seat: 4,
          userId: PERSON_1_ID,
          stage: 'flop',
          action: 'check',
          amount: 0,
          timestamp: T0 - 4_000,
        },
      ],
    } as unknown as HorseGameStateV2;

    const resW5cStrongValue = runPipelineDecision({
      label: 'W5C flop AhKd strong value vs Person-1 high raiseVsSmallBet',
      hero: { ...playersFlopW5c[0]!, cards: parseCards('Ah Kd') },
      gs: baseFlopW5cGs,
      opts: { ...EXPLICIT_LIVE_NLH_OPTS, horseCoreEvIsDeterministic: true },
    });
    expect(resW5cStrongValue.decision.action).toBe('bet');
    expect(
      resW5cStrongValue.decision.amount! / 25,
      'W5C strong value upsized out of <= 38% small-bet trap bucket'
    ).toBeGreaterThanOrEqual(0.6);

    for (const s of [11, 29, 47, 101, 20261230, 100003, 777777, 42424242, 987654321]) {
      clearDecisionHud();
      installDecisionHud(flopPacket.opponentHud!);
      seedFastRandom(s);
      seedHorseBetSizeRandom(s);
      seedHorseTimingRandom(s);
      const liveW5c = HorseLogic.decide(
        { ...playersFlopW5c[0]!, cards: parseCards('Ah Kd') },
        baseFlopW5cGs,
        CASH_PROFILE.style,
        CASH_PROFILE.mods,
        { ...EXPLICIT_LIVE_NLH_OPTS, decisionTimeMs: T0, observeMind: false }
      );
      expect(liveW5c.action).toBe('bet');
      expect(liveW5c.amount! / 25).toBeGreaterThan(0.38);
    }

    // Non-vacuous revert-fail / fix-pass proof on vulnerable medium 1-pair small probe through
    // the real OpponentHudStore -> opponentHudSnapshotField -> installDecisionHud -> HorseLogic.decide pipeline:
    let e2eSmallProbeChecked = 0;
    const candidateMediumSpots = [
      { heroCards: 'Td Qc', board: 'Ks Qd 6h', pot: 20, stage: 'flop' as const },
      { heroCards: 'Jd 9d', board: 'As Jh 5c', pot: 20, stage: 'flop' as const },
      { heroCards: 'Qd Ts', board: 'As Qh 7c', pot: 24, stage: 'flop' as const },
      { heroCards: '8h 8c', board: 'Ks 8s 7s 6d', pot: 24, stage: 'turn' as const },
      { heroCards: '9c 9d', board: 'As Td 4c', pot: 18, stage: 'flop' as const },
      { heroCards: 'Qc Jh', board: 'Ks Qd 5c 2h', pot: 22, stage: 'turn' as const },
    ];
    for (const c of candidateMediumSpots) {
      const medPlayers = makeSixMaxPlayers({
        1: {
          userId: HERO_ID,
          stack: 200 - c.pot / 2,
          bet: 0,
          totalInvested: c.pot / 2,
          isHorse: true,
        },
        4: {
          userId: PERSON_1_ID,
          stack: 200 - c.pot / 2,
          bet: 0,
          totalInvested: c.pot / 2,
          isHorse: false,
        },
      });
      const medHero: SeatPlayer = { ...medPlayers[0]!, cards: parseCards(c.heroCards) };
      const medHistory = [
        {
          seat: 1,
          userId: HERO_ID,
          stage: 'preflop',
          action: 'raise',
          amount: 6,
          timestamp: T0 - 25_000,
        },
        {
          seat: 4,
          userId: PERSON_1_ID,
          stage: 'preflop',
          action: 'call',
          amount: 6,
          timestamp: T0 - 24_000,
        },
        ...(c.stage === 'turn'
          ? [
              {
                seat: 4,
                userId: PERSON_1_ID,
                stage: 'flop',
                action: 'check',
                amount: 0,
                timestamp: T0 - 14_000,
              },
              {
                seat: 1,
                userId: HERO_ID,
                stage: 'flop',
                action: 'check',
                amount: 0,
                timestamp: T0 - 13_000,
              },
              {
                seat: 4,
                userId: PERSON_1_ID,
                stage: 'turn',
                action: 'check',
                amount: 0,
                timestamp: T0 - 4_000,
              },
            ]
          : [
              {
                seat: 4,
                userId: PERSON_1_ID,
                stage: 'flop',
                action: 'check',
                amount: 0,
                timestamp: T0 - 4_000,
              },
            ]),
      ];
      const medGs = {
        ...baseFlopW5cGs,
        stage: c.stage,
        pot: c.pot,
        contestablePot: c.pot,
        pots: [{ amount: c.pot, eligiblePlayers: [HERO_ID, PERSON_1_ID] }],
        communityCards: parseCards(c.board),
        players: medPlayers,
        actionHistory: medHistory,
      } as unknown as HorseGameStateV2;

      const stageEmitted = opponentHudSnapshotField(medGs, HERO_ID, T0);
      expect(stageEmitted.opponentHud?.family).toBe('nlh');

      for (const seed of [11, 29, 47, 101, 20261230]) {
        clearDecisionHud();
        seedFastRandom(seed);
        seedHorseBetSizeRandom(seed);
        seedHorseTimingRandom(seed);
        const withoutHud = HorseLogic.decide(
          medHero,
          medGs,
          CASH_PROFILE.style,
          CASH_PROFILE.mods,
          {
            ...EXPLICIT_LIVE_NLH_OPTS,
            omahaOpponentLifetimeHud: false,
            decisionTimeMs: T0,
            observeMind: false,
          }
        );
        if (
          withoutHud.action === 'bet' &&
          typeof withoutHud.amount === 'number' &&
          withoutHud.amount / c.pot <= 0.38
        ) {
          clearDecisionHud();
          installDecisionHud(stageEmitted.opponentHud!);
          seedFastRandom(seed);
          seedHorseBetSizeRandom(seed);
          seedHorseTimingRandom(seed);
          const withStoreHud = HorseLogic.decide(
            medHero,
            medGs,
            CASH_PROFILE.style,
            CASH_PROFILE.mods,
            {
              ...EXPLICIT_LIVE_NLH_OPTS,
              decisionTimeMs: T0,
              observeMind: false,
            }
          );
          if (withStoreHud.action === 'check') {
            e2eSmallProbeChecked++;
            break;
          }
        }
      }
    }
    expect(
      e2eSmallProbeChecked,
      'at least 1 vulnerable <= 38% small probe checked vs store-measured Person-1'
    ).toBeGreaterThanOrEqual(1);

    const playersFlopMedW5c = makeSixMaxPlayers({
      1: { userId: HERO_ID, stack: 194, bet: 0, totalInvested: 9.5, isHorse: true },
      4: { userId: PERSON_1_ID, stack: 194, bet: 0, totalInvested: 9.5, isHorse: false },
    });
    const resW5cMedProbe = runPipelineDecision({
      label: 'W5C flop TdQc medium 1-pair probe protection vs Person-1 high raiseVsSmallBet',
      hero: { ...playersFlopMedW5c[0]!, cards: parseCards('Td Qc') },
      gs: {
        ...baseFlopW5cGs,
        pot: 19,
        contestablePot: 19,
        pots: [{ amount: 19, eligiblePlayers: [HERO_ID, PERSON_1_ID] }],
        players: playersFlopMedW5c,
      } as HorseGameStateV2,
      opts: { ...EXPLICIT_LIVE_NLH_OPTS, horseCoreEvIsDeterministic: true },
    });
    if (resW5cMedProbe.decision.action === 'bet') {
      expect(resW5cMedProbe.decision.amount! / 19).toBeGreaterThan(0.38);
    } else {
      expect(resW5cMedProbe.decision.action).toBe('check');
    }

    // G2: Anti-station bluff restraint vs Person-1 sticky caller (`foldToBet <= 0.38`):
    //     Pure air `9d Qd` opening stab on `Ks 8h 4c` checks, and paired-turn `7c Qc` facing $5 bet on `2c 2d Th Ts` never bluff-raises!
    const playersFlopAirW5c = makeSixMaxPlayers({
      1: { userId: HERO_ID, stack: 170, bet: 0, totalInvested: 30, isHorse: true },
      4: { userId: PERSON_1_ID, stack: 170, bet: 0, totalInvested: 30, isHorse: false },
    });
    const resW5cStationAirOpen = runPipelineDecision({
      label: 'W5C flop 9dQd pure-air stab restrained vs Person-1 sticky station',
      hero: { ...playersFlopAirW5c[0]!, cards: parseCards('9d Qd') },
      gs: {
        ...baseFlopW5cGs,
        pot: 60,
        contestablePot: 60,
        pots: [{ amount: 60, eligiblePlayers: [HERO_ID, PERSON_1_ID] }],
        communityCards: parseCards('Ks 8h 4c'),
        players: playersFlopAirW5c,
      } as HorseGameStateV2,
    });
    expect(resW5cStationAirOpen.decision.action).toBe('check');

    const playersTurnBluffRaiseW5c = makeSixMaxPlayers({
      1: { userId: HERO_ID, stack: 190, bet: 0, totalInvested: 10, isHorse: true },
      4: { userId: PERSON_1_ID, stack: 185, bet: 5, totalInvested: 15, isHorse: false },
    });
    const resW5cStationBluffRaise = runPipelineDecision({
      label: 'W5C paired-turn 7cQc bluff-raise vetoed vs Person-1 sticky station',
      hero: { ...playersTurnBluffRaiseW5c[0]!, cards: parseCards('7c Qc') },
      gs: {
        ...baseFlopW5cGs,
        stage: 'turn',
        pot: 25,
        contestablePot: 25,
        pots: [{ amount: 25, eligiblePlayers: [HERO_ID, PERSON_1_ID] }],
        toCall: 5,
        currentBet: 5,
        minRaise: 5,
        lastRaise: 5,
        minRaiseTo: 10,
        legalActions: ['fold', 'call', 'raise', 'all_in'],
        communityCards: parseCards('2c 2d Th Ts'),
        players: playersTurnBluffRaiseW5c,
        actionHistory: [
          {
            seat: 1,
            userId: HERO_ID,
            stage: 'preflop',
            action: 'raise',
            amount: 6,
            timestamp: T0 - 20_000,
          },
          {
            seat: 4,
            userId: PERSON_1_ID,
            stage: 'preflop',
            action: 'call',
            amount: 6,
            timestamp: T0 - 19_000,
          },
          {
            seat: 4,
            userId: PERSON_1_ID,
            stage: 'flop',
            action: 'check',
            amount: 0,
            timestamp: T0 - 10_000,
          },
          {
            seat: 1,
            userId: HERO_ID,
            stage: 'flop',
            action: 'check',
            amount: 0,
            timestamp: T0 - 9_000,
          },
          {
            seat: 4,
            userId: PERSON_1_ID,
            stage: 'turn',
            action: 'bet',
            amount: 5,
            timestamp: T0 - 2_000,
          },
        ],
      } as unknown as HorseGameStateV2,
      opts: { ...EXPLICIT_LIVE_NLH_OPTS, holdemCashSmallBetBluffRaiseIsPriced: true },
    });
    expect(resW5cStationBluffRaise.decision.action).not.toBe('raise');
    expect(resW5cStationBluffRaise.decision.action).not.toBe('all_in');

    // Step 4: Zero cross-game mutation on PLO4, PLO5, and PLO6 cash decisions when NLH cash switches toggle!
    const omahaSpecs: Array<{ variant: GameVariant; hole: string }> = [
      { variant: 'plo4', hole: 'As Ks Qh Jd' },
      { variant: 'plo5', hole: 'As Ks Qh Jd Tc' },
      { variant: 'plo6', hole: 'As Ks Qh Jd Tc 9d' },
    ];
    for (const om of omahaSpecs) {
      const omPlayers = makeSixMaxPlayers({
        1: { userId: HERO_ID, stack: 185, bet: 0, totalInvested: 15, isHorse: true },
        4: { userId: PERSON_1_ID, stack: 170, bet: 15, totalInvested: 30, isHorse: false },
      });
      const omHero: SeatPlayer = { ...omPlayers[0]!, cards: parseCards(om.hole) };
      const omGs = {
        ...gs63868803,
        gameVariant: om.variant,
        bettingStructure: 'pot_limit',
        variantRules: horseVariantRulesFor(om.variant),
        stage: 'turn',
        pot: 45,
        contestablePot: 45,
        toCall: 15,
        currentBet: 15,
        minRaise: 15,
        minRaiseTo: 30,
        maxRaiseTo: 75,
        communityCards: parseCards('Ah 9s 4d 2c'),
        players: omPlayers,
        actionHistory: [
          {
            seat: 4,
            userId: PERSON_1_ID,
            stage: 'turn',
            action: 'bet',
            amount: 15,
            timestamp: T0 - 2_000,
          },
        ],
      } as unknown as HorseGameStateV2;

      clearDecisionHud();
      seedFastRandom(20261230);
      seedHorseBetSizeRandom(20261230);
      seedHorseTimingRandom(20261230);
      const withoutNlhSwitches = HorseLogic.decide(
        omHero,
        omGs,
        CASH_PROFILE.style,
        CASH_PROFILE.mods,
        {
          omahaOpponentLifetimeHud: true,
          tokenCallPrice: true,
          decisionTimeMs: T0,
          observeMind: false,
        }
      );

      clearDecisionHud();
      seedFastRandom(20261230);
      seedHorseBetSizeRandom(20261230);
      seedHorseTimingRandom(20261230);
      const withNlhSwitches = HorseLogic.decide(
        omHero,
        omGs,
        CASH_PROFILE.style,
        CASH_PROFILE.mods,
        {
          ...EXPLICIT_LIVE_NLH_OPTS,
          decisionTimeMs: T0,
          observeMind: false,
        }
      );

      expect(withNlhSwitches.action, `${om.variant} action unchanged`).toBe(
        withoutNlhSwitches.action
      );
      expect(withNlhSwitches.amount ?? null, `${om.variant} amount unchanged`).toBe(
        withoutNlhSwitches.amount ?? null
      );
    }

    store.stop();
  });
});
