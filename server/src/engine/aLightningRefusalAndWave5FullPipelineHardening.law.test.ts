/**
 * LAW: LIGHTNING NLH CASH SLIVER-CALL RECEIPT ADMISSION AND NON-TIMEOUT LEGALIZER ISOLATION
 * (Wave-6 Builder W6C, 2026-12-30;
 *  docs/horse-root-causes.d/w6c-lightning-result-refused-and-wave5-pipeline-hardening.md).
 *
 * Registry: docs/laws.d/server-src-engine-aLightningRefusalAndWave5FullPipelineHardening.md
 * Sibling pipeline co-activation guard: server/src/engine/aWave5NlhCashFullPipelineCoActivation.law.test.ts
 *
 *   - Reproduces all 5 recorded Lightning NLH 0.50/1.00 river closing sliver-call hands
 *     (#63759701, #63775345, #63786457, #63874436, #63882078) through a real `HandController`,
 *     `buildLightningHorseSnapshot`, `LiveHorseDecisionWorkerPool`, `HorseDecisionWorkerRuntime`,
 *     and `decideLightningHorse`, proving `holdem_cash_sliver_call`'s `wager_rules` `fold -> call`
 *     transition passes `horseDecisionReceiptRefusalForGates === null` with `workerFallback: false`
 *     and zero fallback/degraded counters.
 *   - Proves forged/out-of-scope sliver calls (`tokenCallPrice: false`, price `> 0.02`, wrong amount)
 *     stay refused as `'policy_graph'`, and proves `decideLightningHorse` increments
 *     `poker_horse_legalizer_degraded_total` (`lightning_timeout`) strictly on `'expired'` timeouts
 *     and never on `'result_refused'` rejections.
 */
import { EventEmitter } from 'node:events';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Card, CardRank, CardSuit, HandConfig, SeatPlayer } from '../types.js';
import {
  disarmBrainTelemetryForTest,
  drainFires,
  enableBrainTelemetry,
  peekBrainWatchcounters,
  resetBrainWatchcountersForTest,
} from './BrainTelemetry.js';
import { equityGovernor } from './EquityLoadGovernor.js';
import { HandController } from './HandController.js';
import { captureLightningHorseJournalCoordinate } from './HorseDecisionHandBinding.js';
import { restoreFastRandom, saveFastRandom, seedFastRandom } from './HorseEval.js';
import { HOLDEM_CASH_SLIVER_PRICE } from './HorseHoldemCashSliverCall.js';
import { HorseLogic, type HorseDecideOpts, type HorseGameStateV2 } from './HorseLogic.js';
import { HorseMind } from './HorseMind.js';
import { OptionSwitchHolder } from './HorseOptionSwitch.js';
import { OptionTrialHolder } from './HorseOptionTrial.js';
import { StyleSwitchHolder } from './HorseStyleSwitch.js';
import { prepareTournamentFutureHandFacts } from './HorseTournamentFutureHand.js';
import { HorseDecisionExpiredError, type WorkerLike } from './horseDecision/client.js';
import { markHorseDecisionRejection } from './horseDecision/fallbackReason.js';
import type { LiveHorseDecisionLane } from './horseDecision/index.js';
import { LiveHorseDecisionWorkerPool } from './horseDecision/lane.js';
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
import { clearDecisionHud } from './opponentHud/OpponentHud.js';
import { solverPolicyArtifactStatus } from '../gto/SolverPolicyArtifactLoader.js';
import {
  buildLightningHorseSnapshot,
  decideLightningHorse,
  type LightningHorseTurn,
} from '../lightning/LightningHorse.js';
import { _resetHorseErrorLogForTests } from '../services/HorseErrorLog.js';
import { setOpponentHudStoreForTest } from '../services/OpponentHudStore.js';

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
const TABLE_ID = '92000000-0000-4000-8000-000000000001';
const T0 = Date.UTC(2026, 11, 30, 20, 0, 0);

/** Explicit switch map matching live NLH cash switches without reading external snapshot files. */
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

describe('LAW: Lightning NLH cash sliver-call policy-graph admission and non-timeout legalizer isolation', () => {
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

        const wr = res.fast!.decision.policyGraph?.transitions.find(
          (t) => t.node === 'wager_rules'
        );
        expect(wr?.before, `#${spec.handNumber} wager_rules entered as fold`).toEqual({
          action: 'fold',
          amount: null,
        });
        expect(wr?.after.action, `#${spec.handNumber} wager_rules exited as call`).toBe('call');
        expect(wr?.changed, `#${spec.handNumber} wager_rules changed`).toBe(true);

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
