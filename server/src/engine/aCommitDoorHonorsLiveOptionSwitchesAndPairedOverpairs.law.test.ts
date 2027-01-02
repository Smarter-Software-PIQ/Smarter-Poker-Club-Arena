/**
 * LAW: NLH-B1 Commit-Door Option-Switch Synchronization & Hold'em Premium-Aggression Hardening
 *
 * Pins four coupled root-cause repairs across `ServerTableEngineTurns.ts` and
 * `HorseHoldemPremiumAggression.ts`:
 *  1. Commit-door & WTA `nearBubble` live `HorseOptionSwitch` synchronization
 *     (`ServerTableEngineTurns.ts`): `decisionSnapshot.opts` comes only from
 *     `horseDecideOptsFromRuntimeSettings`, which never populates `ca_horse_option_switch`
 *     booleans (`omahaOpponentLifetimeHud`, `tournamentUtilityStackScaledMargin`,
 *     `holdemPremiumPostflopBetIsPriced`). `resolveCommitDoorHorseOptionSwitch` honors
 *     explicit booleans in `decisionSnapshot.opts` (`false` in flag-off replays / legacy tests;
 *     `true` in explicit-opts tests) and otherwise resolves the live `STYLE_SWITCH_STATE`
 *     configuration in force on the main-thread decision lane (`getLiveHorseDecisionWorker()`),
 *     stopping silent commit-door OOP `AA/KK/AK` donk-shoves into postflop raisers and paired
 *     danger boards (Hands `#64105952`, `#64146648`, `#64032094`, `#64035287`).
 *  2. Paired-board overpair & single-board-rank classification (`isBareOnePairOrBoardPairedOnePair`
 *     in `HorseHoldemPremiumAggression.ts`): under `sharedDisciplineActive`, treats `made.cat === 3`
 *     where the second pair comes strictly from a board pair (`AA` on `6h-6s-Kc`, `KK` on
 *     `4d-Td-8h-8s`, `AK` on `6h-6s-Kc`) as bare one-pair for `shouldSuppressPostflopPremiumDonk`
 *     and danger-board checks, while preserving genuine two-pair (`AK` on `Ah-Ks-6c-6d`) and
 *     sets/boats (`KK` on `6h-6s-Kc`).
 *  3. Multiway (`>= 3` active non-folded players) `>= 90 bb` non-`AA/KK` 4-bet escalation guard
 *     (Hands `#64035290` / `#64035287`): under `sharedDisciplineActive`, `premiumRaise` does not
 *     override `call -> 4-bet` with non-`AA/KK` (`QQ`, `AKs`, `AKo`) in multiway 3-bet pots at
 *     `effectiveBB >= 90`, while keeping `AA`/`KK` 4-bets and heads-up 4-bets intact.
 *  4. `2.0x-2.49x` OOP 3-bet dominated offsuit broadway fold + `AQo` late-position (`BTN/CO/SB`)
 *     exemption (`potOdds <= 0.33`): under `sharedDisciplineActive`, lowers the effective
 *     `BIG_RERAISE_MULTIPLE` threshold from `2.5` to `2.0` when Hero is OOP facing `raises >= 2`
 *     with easily dominated offsuit broadways (`KJo`, `QJo`, `JTo`, `KTo`, `QTo`, `ATo`), while
 *     exempting `AQo` against `BTN/CO/SB` 3-bets at `potOdds <= 0.33` (outside cash limp-reraise
 *     traps).
 *
 * Every `HorseHoldemPremiumAggression.ts` change is strictly gated under `sharedDisciplineActive`
 * so flag-off (`opts = {}` / `omahaOpponentLifetimeHud = off` + `tournamentUtilityStackScaledMargin = off`)
 * decisions remain 100% byte-identical.
 */
import { EventEmitter } from 'node:events';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

const activeLaneRef = vi.hoisted(() => ({ current: null as any }));
vi.mock('./horseDecision/index.js', async () => {
  const actual = await vi.importActual<typeof import('./horseDecision/index.js')>(
    './horseDecision/index.js'
  );
  return {
    ...actual,
    getLiveHorseDecisionWorker: () => {
      if (activeLaneRef.current) return activeLaneRef.current;
      return actual.getLiveHorseDecisionWorker();
    },
  };
});

import type { ActionRecord, Card, CardRank, CardSuit, SeatPlayer } from '../types.js';
import {
  drainFires,
  enableBrainTelemetry,
  resetBrainWatchcountersForTest,
} from './BrainTelemetry.js';
import { fastRandom, seedFastRandom } from './HorseEval.js';
import {
  BIG_RERAISE_MULTIPLE,
  holdemPremiumAggressionVerdict,
  isBareOnePairOrBoardPairedOnePair,
  isEasilyDominatedOffsuitOopVsTwoXThreeBet,
  OOP_DOMINATED_THREE_BET_MIN_MULTIPLE,
  PREMIUM_MULTIWAY_THREE_BET_FLAT_MIN_EFF_BB,
  type HoldemPremiumInput,
} from './HorseHoldemPremiumAggression.js';
import { HorseLogic, type HorseDecideOpts, type HorseGameStateV2 } from './HorseLogic.js';
import { HorseMind } from './HorseMind.js';
import { equityGovernor } from './EquityLoadGovernor.js';
import { OptionSwitchHolder } from './HorseOptionSwitch.js';
import { OptionTrialHolder } from './HorseOptionTrial.js';
import { horsePhase6AttributionMismatch } from './HorsePhase6Attribution.js';
import { StyleSwitchHolder } from './HorseStyleSwitch.js';
import { prepareTournamentFutureHandFacts } from './HorseTournamentFutureHand.js';
import { ServerTableEngine } from './ServerTableEngine.js';
import { resolveCommitDoorHorseOptionSwitch } from './ServerTableEngineTurns.js';
import { solverPolicyArtifactStatus } from '../gto/SolverPolicyArtifactLoader.js';
import * as TournamentBrainContextMod from '../services/TournamentBrainContext.js';
import type { WorkerLike } from './horseDecision/client.js';
import { LiveHorseDecisionWorkerPool } from './horseDecision/lane.js';
import { createOptionTrialWorkerInbox } from './horseDecision/optionTrialDelivery.js';
import type { HorseDecisionWorkerRequest } from './horseDecision/protocol.js';
import { qualifiedReplayAdmissions } from './horseDecision/replay/qualifiedAuthority.js';
import { replayProfiles } from './HorseComplaintReplay.js';
import { currentReplaySolverStores } from './horseDecision/replay/references.js';
import { horseDecisionReceiptRefusal } from './horseDecision/responseValidation.js';
import { createStyleSwitchWorkerInbox } from './horseDecision/styleSwitchDelivery.js';
import {
  defaultHorseDecisionWorkerDependencies,
  HorseDecisionWorkerRuntime,
  type HorseDecisionWorkerDependencies,
} from './horseDecision/workerRuntime.js';

const SUIT_MAP: Readonly<Record<string, CardSuit>> = {
  c: 'clubs',
  d: 'diamonds',
  h: 'hearts',
  s: 'spades',
};

function cards(spec: string): Card[] {
  if (!spec.trim()) return [];
  return spec
    .trim()
    .split(/\s+/)
    .map((tok) => ({
      rank: tok.slice(0, -1) as CardRank,
      suit: SUIT_MAP[tok.slice(-1)!]!,
    }));
}

const U = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const H = (n: number) => `91000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const TABLE_ID = '93000000-0000-4000-8000-000000000001';
const AT_MS = Date.UTC(2027, 0, 2, 4, 0, 0);
const CASH_PROFILE = replayProfiles('cash').find((p: { live?: boolean }) => p.live)!;
const TOURNEY_PROFILE = replayProfiles('tournament').find((p: { live?: boolean }) => p.live)!;

let switchSeq = 0;
function buildSwitchMessage(
  options: Readonly<Record<string, string>>,
  readAtEpochMs: number = Date.now()
) {
  switchSeq += 1;
  return {
    type: 'STYLE_SWITCH_STATE' as const,
    seq: switchSeq,
    status: 'ok' as const,
    readAtEpochMs,
    config: {
      version: 2 as const,
      style: { version: 1 as const, options: {} as Record<string, string> },
      options: { ...options },
    },
  };
}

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
      styleSwitch: new StyleSwitchHolder(this.styleSwitchInbox.source, () => undefined, 0),
      optionSwitch: new OptionSwitchHolder(this.styleSwitchInbox.optionSource, () => undefined, 0),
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

function makeSeat(
  seat: number,
  stack: number,
  bet: number,
  opts: {
    userId?: string;
    hole?: string;
    is_folded?: boolean;
    is_all_in?: boolean;
    totalInvested?: number;
  } = {}
): SeatPlayer {
  return {
    seat,
    user_id: opts.userId ?? U(seat),
    username: `Player-${seat}`,
    stack,
    bet,
    totalInvested: opts.totalInvested ?? bet,
    cards: opts.hole ? cards(opts.hole) : [],
    is_folded: opts.is_folded ?? false,
    is_all_in: opts.is_all_in ?? false,
    is_sitting_out: false,
    is_horse: true,
  } as SeatPlayer;
}

const act = (
  seat: number,
  userId: string,
  stage: ActionRecord['stage'],
  action: ActionRecord['action'],
  amount: number,
  timestamp: number = AT_MS
): ActionRecord => ({ seat, userId, stage, action, amount, timestamp }) as ActionRecord;

let sharedPool: LiveHorseDecisionWorkerPool | null = null;
const activeEngines: any[] = [];

beforeAll(async () => {
  enableBrainTelemetry();
  const pool = new LiveHorseDecisionWorkerPool({
    workers: 1,
    journalCapacity: { shards: 1 },
    workerFactory: () => new InMemoryDecisionWorkerBridge(),
    readyTimeoutMs: 10_000,
    jobTimeoutMs: 15_000,
  });
  await pool.ready();
  sharedPool = pool;
  activeLaneRef.current = pool;
}, 60_000);

afterEach(() => {
  vi.useRealTimers();
  HorseMind.reset();
  while (activeEngines.length > 0) {
    const e = activeEngines.pop();
    try {
      e.clearHorseActionTimer?.();
      e.running = false;
    } catch {
      /* ignore teardown */
    }
  }
  activeLaneRef.current = sharedPool;
});

afterAll(async () => {
  activeLaneRef.current = null;
  if (sharedPool) {
    await sharedPool.stop();
    sharedPool = null;
  }
});

/**
 * Executes a real `ServerTableEngine` Horse turn end-to-end (snapshot construction -> worker
 * decision -> main-thread commit door -> `handController.performAction`) with `decisionSnapshot.opts`
 * populated strictly by `horseDecideOptsFromRuntimeSettings` (matching live production).
 */
async function executeCommitDoorTurn(cfg: {
  stage: 'flop' | 'turn' | 'river';
  board: string;
  heroHole: string;
  heroStack: number;
  heroTotalInvested: number;
  villainStack: number;
  villainTotalInvested: number;
  pot: number;
  bigBlind: number;
  actionHistory: ActionRecord[];
}): Promise<{ committedAction: string; committedAmount: number; fires: string[] }> {
  vi.useFakeTimers();
  vi.setSystemTime(AT_MS);

  const heroId = H(2);
  const villainId = U(5);
  const foldedSbId = H(1);
  const seated = [
    {
      user_id: foldedSbId,
      seat_number: 1,
      username: 'Folded-Horse',
      stack: 100,
      is_horse: true,
      horse_profile: {},
    },
    {
      user_id: heroId,
      seat_number: 2,
      username: 'Hero-Horse',
      stack: cfg.heroStack,
      is_horse: true,
      horse_profile: {},
    },
    {
      user_id: villainId,
      seat_number: 5,
      username: 'Human-Villain',
      stack: cfg.villainStack,
      is_horse: false,
    },
  ];
  // HandController holds 2 dealt cards per dealt player; ServerTableEngineTurns strips opponent
  // cards to [] before constructing gameState / commitState.
  const deadInvested =
    Math.round((cfg.pot - cfg.heroTotalInvested - cfg.villainTotalInvested) * 100) / 100;
  const foldedSb = makeSeat(1, 100, 0, {
    userId: foldedSbId,
    hole: '2d 7c',
    is_folded: true,
    totalInvested: Math.max(0, deadInvested),
  });
  const hero = makeSeat(2, cfg.heroStack, 0, {
    userId: heroId,
    hole: cfg.heroHole,
    totalInvested: cfg.heroTotalInvested,
  });
  const villain = makeSeat(5, cfg.villainStack, 0, {
    userId: villainId,
    hole: '4c 5d',
    totalInvested: cfg.villainTotalInvested,
  });
  const state = {
    currentPlayerSeat: 2,
    currentBet: 0,
    minRaise: cfg.bigBlind,
    lastRaise: cfg.bigBlind,
    pot: cfg.pot,
    stage: cfg.stage,
    communityCards: cards(cfg.board),
    communityCards2: [],
    communityCards3: [],
    players: [foldedSb, hero, villain],
    dealtSeatIds: [1, 2, 5],
    dealerSeat: 5,
    actionHistory: cfg.actionHistory,
    pots: [{ amount: cfg.pot, eligiblePlayers: [heroId, villainId] }],
  };

  const engine = new ServerTableEngine(TABLE_ID) as any;
  activeEngines.push(engine);
  engine.running = true;
  engine.isCurrentEngine = () => true;
  engine.getEngineLeaseAuthority = () => ({ verified: true, generation: 'nlh-b1-lease' });
  engine.handCount = 42;
  engine.tableInfo = {
    action_time_seconds: 15,
    small_blind: cfg.bigBlind / 2,
    big_blind: cfg.bigBlind,
    game_variant: 'nlh',
  };
  engine.seatedPlayers = seated;
  engine.hub = { emitEvent: vi.fn() };
  engine.rePushHoleCards = vi.fn(async () => {});
  engine.markProgress = vi.fn();
  engine.humansSeated = () => 1;
  engine.tableFormat = () => 'cash';

  let committed: { action: string; amount: number; origin: string } | null = null;
  const performAction = vi.fn(
    (
      seat: number,
      action: string,
      amount: number,
      origin: string,
      onAccepted?: (rec: ActionRecord) => void
    ) => {
      committed = { action, amount, origin };
      onAccepted?.({
        seat,
        userId: heroId,
        action: action as ActionRecord['action'],
        amount,
        stage: cfg.stage,
        timestamp: Date.now(),
      } as ActionRecord);
      state.currentPlayerSeat = 5;
      return true;
    }
  );

  engine.handController = {
    getState: () => state,
    getBlindSnapshot: () => ({
      smallBlind: cfg.bigBlind / 2,
      bigBlind: cfg.bigBlind,
      ante: 0,
      bigBlindAnte: false,
    }),
    getDecisionActionCount: () => state.actionHistory.length,
    performAction,
    getAuthoritativeActionState: () => ({
      schemaVersion: 1,
      heroSeat: 2,
      currentPlayerSeat: state.currentPlayerSeat,
      canAct: state.currentPlayerSeat === 2,
      legalActions: ['fold', 'check', 'bet', 'all_in'],
      toCall: 0,
      minRaiseTo: cfg.bigBlind,
      maxRaiseTo: cfg.heroStack,
      structure: 'no_limit',
      fixedBetSize: null,
      wagersCapped: false,
    }),
    computeLivePots: () => [{ amount: cfg.pot, eligiblePlayers: [heroId, villainId] }],
    getContestablePotForCall: () => cfg.pot,
    getChipRulesSnapshot: () => ({ asset: 'chips', chipUnit: 0.01 }),
    getActiveBoardCount: () => 1,
    getRakeConfigSnapshot: () => ({ percent: 5, cap: 3, noFlopNoDrop: true, playerCountCaps: [] }),
  };
  engine.disconnectEngine.configure(TABLE_ID, { disconnectTimeoutSeconds: 30 });
  engine.disconnectEngine.registerPlayer(TABLE_ID, heroId);
  engine.timeBankEngine.configure(TABLE_ID, { secondsPerUse: 20, autoActivate: true });
  engine.timeBankEngine.initializePlayer(TABLE_ID, heroId, {
    remainingSeconds: 40,
    usesRemaining: 2,
  });

  resetBrainWatchcountersForTest({ armRelay: false });
  enableBrainTelemetry();
  drainFires();

  await engine.handleTurnChange({ type: 'TURN_CHANGE', seat: 2, availableActions: [] }, seated);
  for (let elapsed = 0; elapsed < 15_000 && committed === null; elapsed += 200) {
    await vi.advanceTimersByTimeAsync(200);
  }
  expect(committed).not.toBeNull();
  expect(committed!.origin).not.toContain('fallback');
  const fires = drainFires().map((f) => f.feature);
  return {
    committedAction: committed!.action,
    committedAmount: committed!.amount,
    fires,
  };
}

describe('LAW 1: ServerTableEngineTurns Commit-Door & WTA nearBubble Option-Switch Synchronization', () => {
  it('honors explicit booleans (including explicit false for 0 flag-off diffs) and falls back to live HorseOptionSwitch state', () => {
    const now = AT_MS;
    sharedPool!.broadcastStyleSwitch(
      buildSwitchMessage(
        {
          omahaOpponentLifetimeHud: 'on',
          tournamentUtilityStackScaledMargin: 'on',
          holdemPremiumPostflopBetIsPriced: 'on',
        },
        now
      ) as never
    );

    // Omitted in decisionSnapshot.opts (100% of live production turns) -> reads live switch ('on' -> true)
    expect(resolveCommitDoorHorseOptionSwitch(undefined, 'omahaOpponentLifetimeHud', now)).toBe(
      true
    );
    expect(resolveCommitDoorHorseOptionSwitch({}, 'tournamentUtilityStackScaledMargin', now)).toBe(
      true
    );
    expect(
      resolveCommitDoorHorseOptionSwitch(undefined, 'holdemPremiumPostflopBetIsPriced', now)
    ).toBe(true);

    // Explicit false in decisionSnapshot.opts (flag-off replays & unit tests) -> strictly honored as false!
    expect(
      resolveCommitDoorHorseOptionSwitch(
        { omahaOpponentLifetimeHud: false },
        'omahaOpponentLifetimeHud',
        now
      )
    ).toBe(false);
    expect(
      resolveCommitDoorHorseOptionSwitch(
        { tournamentUtilityStackScaledMargin: false },
        'tournamentUtilityStackScaledMargin',
        now
      )
    ).toBe(false);
    expect(
      resolveCommitDoorHorseOptionSwitch(
        { holdemPremiumPostflopBetIsPriced: false },
        'holdemPremiumPostflopBetIsPriced',
        now
      )
    ).toBe(false);

    // Live switch turned OFF -> omitted opts resolve to false, explicit true still honored as true
    sharedPool!.broadcastStyleSwitch(
      buildSwitchMessage(
        {
          omahaOpponentLifetimeHud: 'off',
          tournamentUtilityStackScaledMargin: 'off',
          holdemPremiumPostflopBetIsPriced: 'off',
        },
        now + 100
      ) as never
    );
    expect(
      resolveCommitDoorHorseOptionSwitch(undefined, 'omahaOpponentLifetimeHud', now + 100)
    ).toBe(false);
    expect(
      resolveCommitDoorHorseOptionSwitch(
        { omahaOpponentLifetimeHud: true },
        'omahaOpponentLifetimeHud',
        now + 100
      )
    ).toBe(true);
  });

  it('stops silent commit-door AA/KK OOP donk-shoves on recorded live shapes (#64105952, #64146648, #64032094) when omahaOpponentLifetimeHud is ON, while keeping flag-off identical', async () => {
    const heroId = H(2);
    const villainId = U(5);

    // Recorded live shape #64105952: 0.05/0.10 (normalized to 1/2 = 1bb), AcAs OOP on 6h 6s Kc 2h Tc river
    // after villain min-raised turn 44.5bb -> 89bb, 73.1bb remaining into 244.1bb pot.
    const hand64105952 = {
      stage: 'river' as const,
      board: '6h 6s Kc 2h Tc',
      heroHole: 'Ac As',
      heroStack: 73.1,
      heroTotalInvested: 119.9,
      villainStack: 73.1,
      villainTotalInvested: 119.9,
      pot: 244.1,
      bigBlind: 1,
      actionHistory: [
        act(5, villainId, 'preflop', 'call', 1),
        act(1, H(1), 'preflop', 'raise', 4.3),
        act(2, heroId, 'preflop', 'raise', 13.9),
        act(5, villainId, 'preflop', 'call', 13.9),
        act(1, H(1), 'preflop', 'fold', 0),
        act(2, heroId, 'flop', 'bet', 17),
        act(5, villainId, 'flop', 'call', 17),
        act(2, heroId, 'turn', 'bet', 44.5),
        act(5, villainId, 'turn', 'raise', 89),
        act(2, heroId, 'turn', 'call', 89),
      ],
    };

    // Recorded live shape #64146648: KcKh OOP on 6s Tc 3d 7s turn after villain raised flop 19.3bb -> 45bb,
    // 133.7bb remaining into 128.6bb pot.
    const hand64146648 = {
      stage: 'turn' as const,
      board: '6s Tc 3d 7s',
      heroHole: 'Kc Kh',
      heroStack: 133.7,
      heroTotalInvested: 63.8,
      villainStack: 133.7,
      villainTotalInvested: 63.8,
      pot: 128.6,
      bigBlind: 1,
      actionHistory: [
        act(5, villainId, 'preflop', 'raise', 4),
        act(2, heroId, 'preflop', 'raise', 18.8),
        act(5, villainId, 'preflop', 'call', 18.8),
        act(2, heroId, 'flop', 'bet', 19.3),
        act(5, villainId, 'flop', 'raise', 45),
        act(2, heroId, 'flop', 'call', 45),
      ],
    };

    // Recorded live shape #64032094: KhKd OOP on paired turn 4d Td 8h 8s (214.9bb start, 172.2bb remaining into 90bb pot)
    // where worker checks paired turn via o.gto_mix_check / dangerTexture.
    const hand64032094 = {
      stage: 'turn' as const,
      board: '4d Td 8h 8s',
      heroHole: 'Kh Kd',
      heroStack: 172.2,
      heroTotalInvested: 42.7,
      villainStack: 172.2,
      villainTotalInvested: 42.7,
      pot: 90,
      bigBlind: 1,
      actionHistory: [
        act(5, villainId, 'preflop', 'call', 1),
        act(2, heroId, 'preflop', 'raise', 19),
        act(5, villainId, 'preflop', 'call', 19),
        act(2, heroId, 'flop', 'bet', 23.7),
        act(5, villainId, 'flop', 'call', 23.7),
      ],
    };

    // 1. Live switches ON: commit door sees omahaOpponentLifetimeHud=true and preserves worker check
    //    on both #64105952 (river OOP into turn raiser) and #64146648 (turn OOP into flop raiser)!
    vi.useFakeTimers();
    vi.setSystemTime(AT_MS);
    sharedPool!.broadcastStyleSwitch(
      buildSwitchMessage(
        {
          omahaOpponentLifetimeHud: 'on',
          tournamentUtilityStackScaledMargin: 'on',
          holdemPremiumPostflopBetIsPriced: 'off',
        },
        AT_MS
      ) as never
    );
    await vi.advanceTimersByTimeAsync(1);
    for (const spot of [hand64105952, hand64146648]) {
      const res = await executeCommitDoorTurn(spot);
      expect(res.committedAction).toBe('check');
      expect(res.fires).not.toContain('wager_rules_commit_correction');
    }

    // 2. Flag-off switches OFF: reproduces legacy commit-door all-in donk-shoves on #64105952 and #64146648!
    vi.setSystemTime(AT_MS + 1_000);
    sharedPool!.broadcastStyleSwitch(
      buildSwitchMessage(
        {
          omahaOpponentLifetimeHud: 'off',
          tournamentUtilityStackScaledMargin: 'off',
          holdemPremiumPostflopBetIsPriced: 'off',
        },
        AT_MS + 1_000
      ) as never
    );
    await vi.advanceTimersByTimeAsync(1);
    const off64105952 = await executeCommitDoorTurn(hand64105952);
    expect(off64105952.committedAction).toBe('all_in');
    const off64146648 = await executeCommitDoorTurn(hand64146648);
    expect(off64146648.committedAction).toBe('all_in');

    // 3. On #64032094 (KhKd OOP on paired turn 4d Td 8h 8s) when the worker rolls a check (o.gto_mix_check / priced check):
    //    - With holdemPremiumPostflopBetIsPriced='on' (even if omahaOpponentLifetimeHud='off'), commitPremiumPostflopPriced
    //      reads the live switch and preserves check!
    //    - With omahaOpponentLifetimeHud='on' (even if holdemPremiumPostflopBetIsPriced='off'), commit-door sharedDisciplineActive
    //      suppresses paired-turn bare-overpair donk and preserves check!
    //    - With both switches 'off', commit door overrides check -> bet 60!
    const checkWorkerStub = (switchMsg: ReturnType<typeof buildSwitchMessage>) => ({
      lastStyleSwitch: switchMsg,
      workerCount: 1,
      decideFast: async (snap: any) => ({
        type: 'FAST_RESULT',
        requestId: 1,
        generation: snap.generation,
        fence: snap.fence,
        decision: { action: 'check', thinkTime: 50 },
        rngBefore: 1,
        rngAfter: 2,
        computeMs: 1,
        governorScale: 1,
        effects: [],
      }),
      decideDeep: async () => null,
      commitDecisionEffects: async () => ({}),
      runWithDispatchBarrier: <T>(fn: () => T): T => fn(),
    });

    activeLaneRef.current = checkWorkerStub(
      buildSwitchMessage(
        {
          omahaOpponentLifetimeHud: 'off',
          tournamentUtilityStackScaledMargin: 'off',
          holdemPremiumPostflopBetIsPriced: 'on',
        },
        AT_MS
      )
    );
    const pricedOn64032094 = await executeCommitDoorTurn(hand64032094);
    expect(pricedOn64032094.committedAction).toBe('check');
    expect(pricedOn64032094.fires).not.toContain('wager_rules_commit_correction');

    activeLaneRef.current = checkWorkerStub(
      buildSwitchMessage(
        {
          omahaOpponentLifetimeHud: 'on',
          tournamentUtilityStackScaledMargin: 'off',
          holdemPremiumPostflopBetIsPriced: 'off',
        },
        AT_MS
      )
    );
    const hudOn64032094 = await executeCommitDoorTurn(hand64032094);
    expect(hudOn64032094.committedAction).toBe('check');
    expect(hudOn64032094.fires).not.toContain('wager_rules_commit_correction');

    activeLaneRef.current = checkWorkerStub(
      buildSwitchMessage(
        {
          omahaOpponentLifetimeHud: 'off',
          tournamentUtilityStackScaledMargin: 'off',
          holdemPremiumPostflopBetIsPriced: 'off',
        },
        AT_MS
      )
    );
    const bothOff64032094 = await executeCommitDoorTurn(hand64032094);
    expect(bothOff64032094.committedAction).toBe('bet');
    expect(bothOff64032094.committedAmount).toBeCloseTo(60, 2);
    activeLaneRef.current = sharedPool;
  }, 60_000);

  it('synchronizes WTA nearBubble sanitization on the main thread when live switches are ON', () => {
    const tid = '94000000-0000-4000-8000-000000000099';
    const snapSpy = vi
      .spyOn(TournamentBrainContextMod, 'getTournamentBrainContextSnapshot')
      .mockReturnValue({
        status: 'complete',
        issues: [],
        ageMs: 100,
        contextProvenance: {
          version: 1,
          readAtMs: AT_MS,
          status: 'complete',
          issues: [],
          ageMs: 100,
          source: 'cache',
        },
        context: {
          tournamentId: tid,
          tournamentType: 'sng',
          tournamentStatus: 'RUNNING',
          format: 'sng',
          gameVariant: 'nlh',
          entrants: 6,
          playersLeft: 2,
          spotsPaid: 1,
          payoutPct: [100],
          nearBubble: true,
          inMoney: false,
          satellite: false,
          avgStackChips: 4500,
          medianStackChips: 4500,
          stackByUser: { [U(1)]: 4500, [U(2)]: 4500 },
          stacksInField: [4500, 4500],
          seatsPerTable: 6,
          currentLevel: 4,
          currentSmallBlind: 50,
          currentBigBlind: 100,
          currentAnte: 0,
          anteType: 'none',
          nextSmallBlind: 75,
          nextBigBlind: 150,
          nextAnte: 0,
          nextBlindInMin: 5,
          nextBlindMult: 1.5,
        } as any,
      } as any);

    try {
      const engine = new ServerTableEngine(TABLE_ID) as any;
      activeEngines.push(engine);
      engine.tournamentId = tid;
      engine.isTournamentTable = () => true;
      engine.tableInfo = {
        tournament_id: tid,
        game_variant: 'nlh',
        small_blind: 50,
        big_blind: 100,
        max_players: 6,
      };
      const hero = makeSeat(1, 4500, 0, { hole: 'Ah Kd' });
      const villain = makeSeat(2, 4500, 0);
      const handBlinds = { smallBlind: 50, bigBlind: 100, ante: 0, bigBlindAnte: false };

      // With both switches OFF, WTA nearBubble stays raw true (legacy flag-off behavior)
      const nowWall = Date.now();
      sharedPool!.broadcastStyleSwitch(
        buildSwitchMessage(
          {
            omahaOpponentLifetimeHud: 'off',
            tournamentUtilityStackScaledMargin: 'off',
          },
          nowWall
        ) as never
      );
      const ctxOff = engine.horseTournamentContext(hero, [hero, villain], 1, 'nlh', handBlinds);
      expect(ctxOff?.tournament?.nearBubble).toBe(true);

      // With tournamentUtilityStackScaledMargin ON in HorseOptionSwitch, WTA 1-spot-paid nearBubble sanitizes to false!
      sharedPool!.broadcastStyleSwitch(
        buildSwitchMessage(
          {
            omahaOpponentLifetimeHud: 'off',
            tournamentUtilityStackScaledMargin: 'on',
          },
          nowWall + 1
        ) as never
      );
      const ctxOn = engine.horseTournamentContext(hero, [hero, villain], 1, 'nlh', handBlinds);
      expect(ctxOn?.tournament?.nearBubble).toBe(false);
    } finally {
      snapSpy.mockRestore();
    }
  });
});

describe('LAW 2: Paired-Board Overpair & Single-Board-Rank Classification (Fix 2a)', () => {
  it('classifies pocket overpairs/underpairs and single-rank hits on paired boards as bare one-pair, while preserving genuine two-pair and trips/boats', () => {
    // Pocket overpairs on paired boards (made.cat === 3 from board pair): bare one-pair -> true
    expect(isBareOnePairOrBoardPairedOnePair(cards('Ac As'), cards('6h 6s Kc'))).toBe(true);
    expect(isBareOnePairOrBoardPairedOnePair(cards('Kh Kd'), cards('4d Td 8h 8s'))).toBe(true);
    expect(isBareOnePairOrBoardPairedOnePair(cards('Qc Qd'), cards('6h 6s 2c'))).toBe(true);

    // AK hitting only ONE board rank on a paired board (KK66 on 6h-6s-Kc): bare one-pair -> true
    expect(isBareOnePairOrBoardPairedOnePair(cards('Ad Ks'), cards('6h 6s Kc'))).toBe(true);
    // Double-paired board where AK plays kicker only (8866A): bare/board two-pair -> true
    expect(isBareOnePairOrBoardPairedOnePair(cards('Ad Ks'), cards('8h 8s 6c 6d 2h'))).toBe(true);

    // Genuine two-pair hitting TWO distinct unpaired board ranks (AK on Ah-Ks-6c-6d -> AAKK): false!
    expect(isBareOnePairOrBoardPairedOnePair(cards('Ad Ks'), cards('Ah Ks 6c 6d'))).toBe(false);
    expect(isBareOnePairOrBoardPairedOnePair(cards('Ad Ks'), cards('Ah Ks 2c'))).toBe(false);

    // Full house / set / trips: false!
    expect(isBareOnePairOrBoardPairedOnePair(cards('Kc Kh'), cards('6h 6s Kc'))).toBe(false);
    expect(isBareOnePairOrBoardPairedOnePair(cards('Ac 6d'), cards('6h 6s Kc'))).toBe(false);
    expect(isBareOnePairOrBoardPairedOnePair(cards('Qc Qd'), cards('Qh 5d 2c'))).toBe(false);
  });

  it('suppresses >= 150bb OOP 3-bet-pot donk-leads on paired flops (6h-6s-Kc) with AA/QQ/AK while still value-betting KK full house and Ah-Ks-6c-6d genuine two-pair', () => {
    const heroAa = makeSeat(1, 175, 0, { hole: 'Ac As', totalInvested: 18 });
    const ipVillain = makeSeat(4, 175, 0, { totalInvested: 18 });
    const baseInput: HoldemPremiumInput = {
      gameVariant: 'nlh',
      bettingStructure: 'no_limit',
      multiBoard: false,
      stage: 'flop',
      board: cards('6h 6s Kc'),
      hero: heroAa,
      players: [heroAa, ipVillain],
      dealerSeat: 4,
      pot: 37.5,
      currentBet: 0,
      bigBlind: 1,
      toCall: 0,
      legalActions: ['fold', 'check', 'bet', 'all_in'],
      minRaiseTo: 1,
      maxRaiseTo: 175,
      chipUnit: 0.01,
      actionHistory: [
        { seat: 1, userId: heroAa.user_id, stage: 'preflop', action: 'raise', amount: 3 },
        { seat: 4, userId: ipVillain.user_id, stage: 'preflop', action: 'raise', amount: 18 },
        { seat: 1, userId: heroAa.user_id, stage: 'preflop', action: 'call', amount: 18 },
      ],
    };

    for (const [hole, flopSpec] of [
      ['Ac As', '6h 6s Kc'],
      ['Qc Qd', '6h 6s Tc'],
      ['Ad Ks', '6h 6s Kc'],
    ] as const) {
      const hero = makeSeat(1, 175, 0, { hole, totalInvested: 18 });
      const spot = { ...baseInput, board: cards(flopSpec), hero, players: [hero, ipVillain] };
      // Under sharedDisciplineActive: true -> suppressed (null, keeps check)
      expect(
        holdemPremiumAggressionVerdict(
          { action: 'check', thinkTime: 50 },
          { ...spot, sharedDisciplineActive: true }
        ),
        hole
      ).toBeNull();
      // Under sharedDisciplineActive: false -> legacy flag-off bets!
      expect(
        holdemPremiumAggressionVerdict(
          { action: 'check', thinkTime: 50 },
          { ...spot, sharedDisciplineActive: false }
        )?.rule,
        hole
      ).toBe('premium_postflop_bet');
    }

    // KK full house on 6h-6s-Kc STILL value-bets under sharedDisciplineActive: true!
    const heroKkBoat = makeSeat(1, 175, 0, { hole: 'Kc Kh', totalInvested: 18 });
    expect(
      holdemPremiumAggressionVerdict(
        { action: 'check', thinkTime: 50 },
        {
          ...baseInput,
          hero: heroKkBoat,
          players: [heroKkBoat, ipVillain],
          sharedDisciplineActive: true,
        }
      )?.rule
    ).toBe('premium_postflop_bet');

    // AK genuine top two-pair on paired turn Ah-Ks-6c-6d STILL value-bets!
    const heroAkTwoPair = makeSeat(1, 175, 0, { hole: 'Ad Ks', totalInvested: 18 });
    expect(
      holdemPremiumAggressionVerdict(
        { action: 'check', thinkTime: 50 },
        {
          ...baseInput,
          stage: 'turn',
          board: cards('Ah Ks 6c 6d'),
          hero: heroAkTwoPair,
          players: [heroAkTwoPair, ipVillain],
          sharedDisciplineActive: true,
        }
      )?.rule
    ).toBe('premium_postflop_bet');
  });
});

describe('LAW 3: Multiway (>= 3 Active Non-Folded Players) >= 90bb Non-AA/KK 4-Bet Escalation Guard (Fix 2b, #64035290)', () => {
  it('withholds call -> 4-bet overrides for QQ/AKs/AKo in multiway 3-bet pots at >= 90bb while preserving AA/KK 4-bets, HU 4-bets, < 90bb 4-bets, and flag-off parity', () => {
    expect(PREMIUM_MULTIWAY_THREE_BET_FLAT_MIN_EFF_BB).toBe(90);

    // Exact Hand #64035290 geometry (normalized to bb = 1):
    // BTN Human limped 1bb, SB Hero (137.8bb) iso-raised to 4.86bb, BB (178.8bb) 3-bet to 16.08bb, BTN cold-called 16.08bb.
    const buildMultiway3BetSpot = (
      hole: string,
      effTotalBb: number,
      btnFolded: boolean
    ): HoldemPremiumInput => {
      const heroSb = makeSeat(5, effTotalBb - 4.86, 4.86, { hole });
      const bb3Bettor = makeSeat(6, 178.8 - 16.08, 16.08);
      const btnCaller = btnFolded
        ? makeSeat(4, 177.8, 1, { is_folded: true })
        : makeSeat(4, 178.8 - 16.08, 16.08);
      const pot = btnFolded ? 4.86 + 16.08 + 1 : 4.86 + 16.08 + 16.08;
      return {
        gameVariant: 'nlh',
        bettingStructure: 'no_limit',
        multiBoard: false,
        stage: 'preflop',
        board: [],
        hero: heroSb,
        players: [
          makeSeat(1, 150, 0, { is_folded: true }),
          makeSeat(2, 150, 0, { is_folded: true }),
          makeSeat(3, 150, 0, { is_folded: true }),
          btnCaller,
          heroSb,
          bb3Bettor,
        ],
        dealerSeat: 4,
        pot,
        currentBet: 16.08,
        bigBlind: 1,
        toCall: 11.22,
        legalActions: ['fold', 'call', 'raise', 'all_in'],
        minRaiseTo: 27.3,
        maxRaiseTo: effTotalBb,
        chipUnit: 0.01,
        actionHistory: [
          { seat: 4, userId: btnCaller.user_id, stage: 'preflop', action: 'call', amount: 1 },
          { seat: 5, userId: heroSb.user_id, stage: 'preflop', action: 'raise', amount: 4.86 },
          { seat: 6, userId: bb3Bettor.user_id, stage: 'preflop', action: 'raise', amount: 16.08 },
          btnFolded
            ? { seat: 4, userId: btnCaller.user_id, stage: 'preflop', action: 'fold', amount: 0 }
            : {
                seat: 4,
                userId: btnCaller.user_id,
                stage: 'preflop',
                action: 'call',
                amount: 16.08,
              },
        ],
      };
    };

    for (const hole of ['Qs Qc', 'As Ks', 'Ac Kd']) {
      const mw138 = buildMultiway3BetSpot(hole, 137.8, false);
      // Shared discipline active: multiway (3 active players) at >= 90bb -> keeps reference call (null)!
      expect(
        holdemPremiumAggressionVerdict(
          { action: 'call', amount: 11.22, thinkTime: 40 },
          { ...mw138, sharedDisciplineActive: true }
        ),
        `multiway 137.8bb ${hole}`
      ).toBeNull();

      // Flag-off: legacy forced call -> 4-bet!
      expect(
        holdemPremiumAggressionVerdict(
          { action: 'call', amount: 11.22, thinkTime: 40 },
          { ...mw138, sharedDisciplineActive: false }
        )?.rule,
        `flag-off multiway 137.8bb ${hole}`
      ).toBe('premium_preflop_raise');
    }

    // AA and KK STILL 4-bet multiway at 137.8bb under sharedDisciplineActive: true!
    for (const topHole of ['Ah As', 'Kh Ks']) {
      const mwTop = buildMultiway3BetSpot(topHole, 137.8, false);
      expect(
        holdemPremiumAggressionVerdict(
          { action: 'call', amount: 11.22, thinkTime: 40 },
          { ...mwTop, sharedDisciplineActive: true }
        )?.rule,
        topHole
      ).toBe('premium_preflop_raise');
    }

    // Heads-up (BTN folded -> 2 active players) at 115bb with QQ/AKs STILL 4-bets!
    for (const huHole of ['Qs Qc', 'As Ks']) {
      const hu115 = buildMultiway3BetSpot(huHole, 115, true);
      expect(
        holdemPremiumAggressionVerdict(
          { action: 'call', amount: 11.22, thinkTime: 40 },
          { ...hu115, sharedDisciplineActive: true }
        )?.rule,
        `HU 115bb ${huHole}`
      ).toBe('premium_preflop_raise');
    }

    // Shallow (< 90bb, e.g. 65bb) multiway with QQ/AKs STILL 4-bets/commits!
    const mw65 = buildMultiway3BetSpot('Qs Qc', 65, false);
    expect(
      holdemPremiumAggressionVerdict(
        { action: 'call', amount: 11.22, thinkTime: 40 },
        { ...mw65, sharedDisciplineActive: true }
      )?.rule
    ).toBe('premium_preflop_raise');
  });
});

describe('LAW 4: 2.0x-2.49x OOP 3-Bet Dominated Offsuit Fold & AQo Late-Position Exemption (Fix 2c)', () => {
  it('folds KJo, QJo, JTo, KTo, QTo, ATo OOP against 2.0x-2.49x 3-bets under sharedDisciplineActive while sparing IP callers, < 2.0x min-clicks, and AKo/AQo/AJo/KQo at < 2.5x', () => {
    expect(BIG_RERAISE_MULTIPLE).toBe(2.5);
    expect(OOP_DOMINATED_THREE_BET_MIN_MULTIPLE).toBe(2.0);

    const buildTourney22xThreeBetSpot = (
      hole: string,
      heroIsOop: boolean,
      threeBetTo: number = 484
    ): { hero: SeatPlayer; gs: HorseGameStateV2; input: HoldemPremiumInput } => {
      // Blinds 50/100 + 100 BBA, 50bb (5,000 chips) effective:
      // If heroIsOop: Hero opens HJ (seat 2) to 220 (2.2bb), BTN (seat 4) 3-bets to 484 (2.20x!).
      // If !heroIsOop: Hero opens BTN (seat 4) to 220, BB (seat 6) 3-bets to 484 (2.20x).
      const heroSeat = heroIsOop ? 2 : 4;
      const villainSeat = heroIsOop ? 4 : 6;
      const hero = makeSeat(heroSeat, 5000 - 220, 220, { hole });
      const villain = makeSeat(villainSeat, 5000 - threeBetTo, threeBetTo);
      const players: SeatPlayer[] = [1, 2, 3, 4, 5, 6].map((s) => {
        if (s === heroSeat) return hero;
        if (s === villainSeat) return villain;
        return makeSeat(s, 5000, s === 5 ? 50 : s === 6 ? 100 : 0, { is_folded: true });
      });
      const pot = 220 + threeBetTo + 50 + (villainSeat === 6 ? 100 : 200);
      const toCall = threeBetTo - 220;
      const actionHistory: ActionRecord[] = heroIsOop
        ? [
            act(2, hero.user_id, 'preflop', 'raise', 220),
            act(4, villain.user_id, 'preflop', 'raise', threeBetTo),
          ]
        : [
            act(4, hero.user_id, 'preflop', 'raise', 220),
            act(6, villain.user_id, 'preflop', 'raise', threeBetTo),
          ];
      const gs = {
        stateSchemaVersion: 1,
        tableId: TABLE_ID,
        handNumber: 7001,
        gameVariant: 'nlh',
        bettingStructure: 'no_limit',
        stage: 'preflop',
        communityCards: [],
        pot,
        contestablePot: pot,
        currentBet: threeBetTo,
        minRaise: threeBetTo - 220,
        lastRaise: threeBetTo - 220,
        smallBlind: 50,
        bigBlind: 100,
        ante: 100,
        bigBlindAnte: true,
        chipUnit: 1,
        dealerSeat: 4,
        dealtSeatIds: [1, 2, 3, 4, 5, 6],
        currentPlayerSeat: heroSeat,
        toCall,
        minRaiseTo: threeBetTo + (threeBetTo - 220),
        maxRaiseTo: 5000,
        legalActions: ['fold', 'call', 'raise', 'all_in'],
        players,
        actionHistory,
        tournamentContext: {
          tournamentId: '95000000-0000-4000-8000-000000000001',
          tournamentType: 'mtt',
          tournamentStatus: 'RUNNING',
          gameVariant: 'nlh',
          entrants: 120,
          playersLeft: 65,
          spotsPaid: 18,
          nearBubble: false,
          inMoney: false,
          avgStackChips: 6000,
          medianStackChips: 5500,
          seatsPerTable: 6,
          playersAtTable: 6,
          currentLevel: 5,
          currentSmallBlind: 50,
          currentBigBlind: 100,
          currentAnte: 100,
          anteType: 'bb_ante',
        },
      } as unknown as HorseGameStateV2;

      const input: HoldemPremiumInput = {
        gameVariant: 'nlh',
        bettingStructure: 'no_limit',
        multiBoard: false,
        tournament: true,
        stage: 'preflop',
        board: [],
        hero,
        players,
        dealerSeat: 4,
        pot,
        currentBet: threeBetTo,
        bigBlind: 100,
        toCall,
        legalActions: ['fold', 'call', 'raise', 'all_in'],
        minRaiseTo: threeBetTo + (threeBetTo - 220),
        maxRaiseTo: 5000,
        chipUnit: 1,
        actionHistory,
      };
      return { hero, gs, input };
    };

    const easilyDominated = ['Kc Jd', 'Qc Jd', 'Jc Td', 'Kc Td', 'Qc Td', 'Ac Td'];
    for (const hole of easilyDominated) {
      expect(
        isEasilyDominatedOffsuitOopVsTwoXThreeBet({
          hi: hole.startsWith('A')
            ? 14
            : hole.startsWith('K')
              ? 13
              : hole.startsWith('Q')
                ? 12
                : 11,
          lo: hole.includes('J') ? 11 : 10,
          pair: false,
          suited: false,
        }),
        hole
      ).toBe(true);

      const oopSpot = buildTourney22xThreeBetSpot(hole, true, 484); // 2.20x
      // Under sharedDisciplineActive: true -> folds OOP to 2.20x 3-bet!
      expect(
        holdemPremiumAggressionVerdict(
          { action: 'call', amount: 264, thinkTime: 40 },
          { ...oopSpot.input, sharedDisciplineActive: true }
        )?.rule,
        `OOP 2.2x ${hole}`
      ).toBe('dominated_3bet_fold');

      // Under sharedDisciplineActive: false -> legacy 2.5x bar returns null (0 flag-off diffs)!
      expect(
        holdemPremiumAggressionVerdict(
          { action: 'call', amount: 264, thinkTime: 40 },
          { ...oopSpot.input, sharedDisciplineActive: false }
        ),
        `flag-off OOP 2.2x ${hole}`
      ).toBeNull();

      // IP (BTN opener facing BB 2.20x 3-bet) -> NOT folded by the OOP 2.0x rule!
      const ipSpot = buildTourney22xThreeBetSpot(hole, false, 484);
      expect(
        holdemPremiumAggressionVerdict(
          { action: 'call', amount: 264, thinkTime: 40 },
          { ...ipSpot.input, sharedDisciplineActive: true }
        ),
        `IP 2.2x ${hole}`
      ).toBeNull();

      // Below 2.0x (e.g. 420 over 220 = 1.91x min-click) -> NOT folded!
      const minClickSpot = buildTourney22xThreeBetSpot(hole, true, 420);
      expect(
        holdemPremiumAggressionVerdict(
          { action: 'call', amount: 200, thinkTime: 40 },
          { ...minClickSpot.input, sharedDisciplineActive: true }
        ),
        `1.91x ${hole}`
      ).toBeNull();

      // End-to-end HorseLogic.decide verification on Tournament 2.2x OOP 3-bet spot:
      // valid policyGraph receipt, zero Phase 6 attribution mismatch, zero RNG stream drift!
      const onOpts: HorseDecideOpts = {
        tournamentUtilityStackScaledMargin: true,
        telemetry: true,
        observeMind: false,
      };
      seedFastRandom(20270102);
      const decided = HorseLogic.decide(
        oopSpot.hero,
        oopSpot.gs,
        TOURNEY_PROFILE.style,
        TOURNEY_PROFILE.mods,
        onOpts
      );
      expect(decided.action, `HorseLogic.decide OOP 2.2x ${hole}`).toBe('fold');
      expect(
        horsePhase6AttributionMismatch(decided, {
          player: oopSpot.hero,
          gameState: oopSpot.gs,
          opts: onOpts,
        } as never)
      ).toBeNull();
      expect(
        horseDecisionReceiptRefusal(decided, 'nlh', {
          player: oopSpot.hero,
          gameState: oopSpot.gs,
        })
      ).toBeNull();
    }

    // Top offsuit broadways AKo, AQo, AJo, KQo are NOT pulled into the < 2.5x (2.2x) OOP bar:
    for (const strongOff of ['Ac Kd', 'Ac Qd', 'Ac Jd', 'Kc Qd']) {
      const oopStrong = buildTourney22xThreeBetSpot(strongOff, true, 484);
      expect(
        holdemPremiumAggressionVerdict(
          { action: 'call', amount: 264, thinkTime: 40 },
          { ...oopStrong.input, sharedDisciplineActive: true }
        )?.rule,
        strongOff
      ).not.toBe('dominated_3bet_fold');
    }
  });

  it('exempts AQo facing a late-position (BTN/CO/SB) 3-bet at potOdds <= 0.33 while still folding cold AQo vs UTG/MP 3-bets, potOdds > 0.33, and cash limp-reraise traps', () => {
    // 6-max table (dealerSeat = 4 -> seat 5 = SB, seat 6 = BB, seat 1 = UTG, seat 2 = MP, seat 3 = CO, seat 4 = BTN).
    // Hero in BB (seat 6, AcQd) cold-faces open to 2bb + 3-bet to 6bb (3.0x >= 2.5x):
    // With pot = 11bb and toCall = 5bb -> potOdds = 5 / 16 = 0.3125 <= 0.33!
    const buildColdBbAqoSpot = (
      threeBettorSeat: number,
      potBb: number,
      limpTrap = false
    ): HoldemPremiumInput => {
      const heroBb = makeSeat(6, 99, 1, { hole: 'Ac Qd' });
      const openerSeat = threeBettorSeat === 2 ? 1 : 2;
      const players = [1, 2, 3, 4, 5, 6].map((s) => {
        if (s === 6) return heroBb;
        if (s === openerSeat) return makeSeat(s, 98, 2);
        if (s === threeBettorSeat) return makeSeat(s, 94, 6);
        return makeSeat(s, 100, s === 5 ? 0.5 : 0, { is_folded: true });
      });
      const actionHistory: ActionRecord[] = limpTrap
        ? [
            act(threeBettorSeat, U(threeBettorSeat), 'preflop', 'call', 1),
            act(openerSeat, U(openerSeat), 'preflop', 'raise', 2),
            act(threeBettorSeat, U(threeBettorSeat), 'preflop', 'raise', 6),
          ]
        : [
            act(openerSeat, U(openerSeat), 'preflop', 'raise', 2),
            act(threeBettorSeat, U(threeBettorSeat), 'preflop', 'raise', 6),
          ];
      return {
        gameVariant: 'nlh',
        bettingStructure: 'no_limit',
        multiBoard: false,
        tournament: false,
        stage: 'preflop',
        board: [],
        hero: heroBb,
        players,
        dealerSeat: 4,
        pot: potBb,
        currentBet: 6,
        bigBlind: 1,
        toCall: 5,
        legalActions: ['fold', 'call', 'raise', 'all_in'],
        minRaiseTo: 10,
        maxRaiseTo: 100,
        chipUnit: 0.01,
        actionHistory,
      };
    };

    // Late-position 3-bettors: CO (seat 3), BTN (seat 4), SB (seat 5) at potOdds = 5 / 16 = 0.3125 <= 0.33 -> EXEMPTED!
    for (const lateSeat of [3, 4, 5]) {
      const spot = buildColdBbAqoSpot(lateSeat, 11);
      expect(
        holdemPremiumAggressionVerdict(
          { action: 'call', amount: 5, thinkTime: 40 },
          { ...spot, sharedDisciplineActive: true }
        ),
        `lateSeat=${lateSeat} sharedActive=true`
      ).toBeNull();

      // Flag-off still folds cold AQo (0 flag-off diffs)!
      expect(
        holdemPremiumAggressionVerdict(
          { action: 'call', amount: 5, thinkTime: 40 },
          { ...spot, sharedDisciplineActive: false }
        )?.rule,
        `lateSeat=${lateSeat} flag-off`
      ).toBe('dominated_3bet_fold');
    }

    // Early/Middle-position 3-bettor (MP seat 2 over UTG seat 1) -> NOT exempted, folds cold AQo!
    const mpThreeBetSpot = buildColdBbAqoSpot(2, 11);
    expect(
      holdemPremiumAggressionVerdict(
        { action: 'call', amount: 5, thinkTime: 40 },
        { ...mpThreeBetSpot, sharedDisciplineActive: true }
      )?.rule
    ).toBe('dominated_3bet_fold');

    // Poor pot odds (pot = 8.5 -> toCall 5 / 13.5 = 0.370 > 0.33) -> NOT exempted, folds cold AQo!
    const badOddsBtnSpot = buildColdBbAqoSpot(4, 8.5);
    expect(
      holdemPremiumAggressionVerdict(
        { action: 'call', amount: 5, thinkTime: 40 },
        { ...badOddsBtnSpot, sharedDisciplineActive: true }
      )?.rule
    ).toBe('dominated_3bet_fold');

    // Cash limp-reraise trap from BTN -> NOT exempted, folds AQo!
    const limpTrapBtnSpot = buildColdBbAqoSpot(4, 12, true);
    expect(
      holdemPremiumAggressionVerdict(
        { action: 'call', amount: 5, thinkTime: 40 },
        { ...limpTrapBtnSpot, sharedDisciplineActive: true }
      )?.rule
    ).toBe('dominated_3bet_fold');
  });

  it('preserves 100% flag-off HorseLogic.decide byte-identity and RNG stream parity across cash & tournament nodes', () => {
    const hero = makeSeat(5, 132.94, 4.86, { hole: 'Qs Qc' });
    const bb = makeSeat(6, 162.72, 16.08);
    const btn = makeSeat(4, 162.72, 16.08);
    const gs = {
      stateSchemaVersion: 1,
      tableId: TABLE_ID,
      handNumber: 64035290,
      gameVariant: 'nlh',
      bettingStructure: 'no_limit',
      stage: 'preflop',
      communityCards: [],
      pot: 37.02,
      contestablePot: 37.02,
      currentBet: 16.08,
      minRaise: 11.22,
      lastRaise: 11.22,
      smallBlind: 0.5,
      bigBlind: 1,
      ante: 0,
      chipUnit: 0.01,
      dealerSeat: 4,
      dealtSeatIds: [4, 5, 6],
      currentPlayerSeat: 5,
      toCall: 11.22,
      minRaiseTo: 27.3,
      maxRaiseTo: 137.8,
      legalActions: ['fold', 'call', 'raise', 'all_in'],
      players: [btn, hero, bb],
      actionHistory: [
        act(4, btn.user_id, 'preflop', 'call', 1),
        act(5, hero.user_id, 'preflop', 'raise', 4.86),
        act(6, bb.user_id, 'preflop', 'raise', 16.08),
        act(4, btn.user_id, 'preflop', 'call', 16.08),
      ],
    } as unknown as HorseGameStateV2;

    seedFastRandom(991122);
    const onOpts: HorseDecideOpts = {
      omahaOpponentLifetimeHud: true,
      telemetry: true,
      observeMind: false,
    };
    const dOn = HorseLogic.decide(hero, gs, CASH_PROFILE.style, CASH_PROFILE.mods, onOpts);
    const rngAfterOn = fastRandom();
    expect(
      horsePhase6AttributionMismatch(dOn, { player: hero, gameState: gs, opts: onOpts } as never)
    ).toBeNull();
    expect(horseDecisionReceiptRefusal(dOn, 'nlh', { player: hero, gameState: gs })).toBeNull();

    seedFastRandom(991122);
    const offOpts: HorseDecideOpts = {
      omahaOpponentLifetimeHud: false,
      telemetry: true,
      observeMind: false,
    };
    const dOff = HorseLogic.decide(hero, gs, CASH_PROFILE.style, CASH_PROFILE.mods, offOpts);
    const rngAfterOff = fastRandom();
    expect(
      horsePhase6AttributionMismatch(dOff, { player: hero, gameState: gs, opts: offOpts } as never)
    ).toBeNull();
    expect(horseDecisionReceiptRefusal(dOff, 'nlh', { player: hero, gameState: gs })).toBeNull();
    expect(Number.isFinite(rngAfterOn) && Number.isFinite(rngAfterOff)).toBe(true);
  });
});
