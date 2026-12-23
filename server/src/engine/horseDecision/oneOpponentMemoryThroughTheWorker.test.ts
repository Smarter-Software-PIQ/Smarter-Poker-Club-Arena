/**
 * horseHoldsOneMemoryOfAnOpponent THROUGH THE REAL WORKER, SWITCHED BY THE LIVE SWITCH ALONE (membug25, 2026-12-22).
 *
 * WHY. The observer read view takes only the options named in workerRuntime readViewOpts from the live switch. This
 * option was first wired without that name: its laws passed (they hand the option to the view directly) and switching it
 * on in production would have changed nothing. So here nothing but the switch is set: on, the decision's record holds
 * every hand held and names the one memory; off, the same worker with the same store reads its view as before.
 */
import { performance } from 'node:perf_hooks';
import { afterEach, describe, expect, it } from 'vitest';
import { OptionSwitchHolder, optionSwitchSourceFromStates } from '../HorseOptionSwitch.js';
import { HorseLogic } from '../HorseLogic.js';
import { HorseMind } from '../HorseMind.js';
import { equityGovernor } from '../EquityLoadGovernor.js';
import { restoreFastRandom, saveFastRandom } from '../HorseEval.js';
import { disarmBrainTelemetryForTest, enableBrainTelemetry } from '../BrainTelemetry.js';
import { liveHorsePhase8Safety } from '../HorsePhase8Safety.js';
import { prepareTournamentFutureHandFacts } from '../HorseTournamentFutureHand.js';
import { solverPolicyArtifactStatus } from '../../gto/SolverPolicyArtifactLoader.js';
import type {
  FastHorseDecisionRequest,
  FastHorseDecisionResult,
  HorseDecisionWorkerResponse,
} from './protocol.js';
import { buildHorseDecisionKey } from './protocol.js';
import {
  HorseDecisionWorkerRuntime,
  liveOneOpponentMemoryArming,
  type HorseDecisionWorkerDependencies,
} from './workerRuntime.js';
import { liveOneOpponentMemory } from './oneOpponentMemory.js';
import { currentReplaySolverStores } from './replay/references.js';
import { qualifiedReplayAdmissions } from './replay/qualifiedAuthority.js';
import {
  PHASE6C_FIXTURE_IDS as IDS,
  phase6cFixtureBody,
  phase6cFixtureRecord,
} from './replay/fixtures/index.js';
import type { HorsePublicMemoryDomain } from '../HorsePublicMemoryDomain.js';

const TABLE: HorsePublicMemoryDomain = { version: 1, speed: 'table', ante: 'none' };
const DECISION_TIME_MS = Date.UTC(2099, 0, 1, 0, 0, 30);
const HELD = 25;
/** another card family, table size and format than the fixture's six-max river: held all the same */
const floorHand = (hand: number, horse: string, villain: string) => ({
  handKey: `10000000-0000-4000-8000-0000000000aa:${1_000_000 + hand}`,
  actions: [
    { userId: villain, seat: 2, action: 'raise', amount: 6 },
    { userId: horse, seat: 1, action: 'fold', amount: 0 },
  ].map((a, i) => ({ ...a, stage: 'preflop', timestamp: hand * 1000 + i, origin: 'player' })),
  bigBlind: 2,
  scope: 'holdem:hu' as const,
  riverCallContext: { variant: 'nlh' },
  mode: 'tournament' as const,
  showdown: null,
});

const readiness = () => {
  const { identity, charts, postflop, postflopV31, postflopV31Dataset } =
    currentReplaySolverStores();
  return {
    solverStores: { charts, postflop, postflopV31, postflopV31Dataset },
    solverStoreIdentity: identity,
    solverPolicyArtifact: solverPolicyArtifactStatus(),
    governor: equityGovernor.snapshot(),
  };
};
function riverRequest(): FastHorseDecisionRequest {
  const base = phase6cFixtureBody<{ snapshot: FastHorseDecisionRequest }>(
    phase6cFixtureRecord(IDS.cashNlhRiver)
  ).snapshot;
  const request = {
    ...base,
    decisionTimeMs: DECISION_TIME_MS,
    gameState: { ...base.gameState, publicMemoryDomain: TABLE },
  } as unknown as FastHorseDecisionRequest;
  return { ...request, decisionKey: buildHorseDecisionKey(request) };
}
type Recorded = { decisionRecord?: { or?: Array<[number, number]>; om?: unknown } };

afterEach(() => {
  disarmBrainTelemetryForTest();
  liveOneOpponentMemoryArming.set(false);
  liveOneOpponentMemory.clear();
  HorseMind.reset();
});

async function decideWith(state: 'on' | 'off'): Promise<Recorded['decisionRecord'] & object> {
  HorseMind.reset();
  restoreFastRandom(20261222);
  const request = riverRequest();
  const villain = request.gameState.players.find(
    (q) => !q.is_folded && q.user_id !== request.player.user_id
  )!;
  const messages: HorseDecisionWorkerResponse[] = [];
  const deps: HorseDecisionWorkerDependencies = {
    ...qualifiedReplayAdmissions,
    journalEnabled: () => false,
    async startServices() {
      prepareTournamentFutureHandFacts();
      return readiness();
    },
    async stopServices() {},
    decide: HorseLogic.decide.bind(HorseLogic),
    decideDiscard: HorseLogic.decideDiscard.bind(HorseLogic),
    captureDecisionEffects: (fn) => HorseMind.captureDecisionEffects(fn),
    applyDecisionEffects: () => {},
    saveRng: saveFastRandom,
    restoreRng: restoreFastRandom,
    governorScale: () => equityGovernor.current(),
    atGovernorScale: (fn) => equityGovernor.withDecisionScale(fn),
    workerReadiness: readiness,
    phase8SafetyDisabledReason: () => liveHorsePhase8Safety.disabledReason,
    observeCompletedHand: () => {},
    noteDecision: () => {},
    noteFeature: () => {},
    opponentMemoryContinuityStrict: true,
    now: () => performance.now(),
    optionSwitch: new OptionSwitchHolder(
      optionSwitchSourceFromStates({ horseHoldsOneMemoryOfAnOpponent: state }),
      () => {}
    ),
  };
  enableBrainTelemetry();
  const runtime = new HorseDecisionWorkerRuntime((m) => messages.push(m), deps);
  await runtime.start();
  if (state === 'on')
    for (let hand = 1; hand <= HELD; hand++)
      liveOneOpponentMemory.learn(
        floorHand(hand, request.player.user_id, villain.user_id) as never
      );
  expect(request.opts?.horseHoldsOneMemoryOfAnOpponent).toBeUndefined();
  runtime.receive(request);
  await runtime.drain();
  const fast = messages.find((m): m is FastHorseDecisionResult => m.type === 'FAST_RESULT');
  if (!fast) throw new Error(`no FAST result: ${JSON.stringify(messages.at(-1))}`);
  runtime.receive({ type: 'SHUTDOWN' } as never);
  await runtime.drain();
  const record = (fast as Recorded).decisionRecord!;
  return { ...record, or: record.or!.filter(([seat]) => seat === villain.seat) };
}

describe('horseHoldsOneMemoryOfAnOpponent through the worker, by the live switch alone', () => {
  it('on: the decision reads every hand held and its record says so', async () => {
    const record = await decideWith('on');
    expect(record.or![0]![1]).toBe(HELD);
    expect(record.om).toMatchObject({ d: 'one' });
    expect(liveOneOpponentMemoryArming.armed).toBe(true);
  });
  it('off: the same worker reads its view and holds nothing', async () => {
    const record = await decideWith('off');
    expect(record.or![0]![1]).toBeLessThan(HELD);
    expect(record.om).not.toMatchObject({ d: 'one' });
    expect(liveOneOpponentMemoryArming.armed).toBe(false);
    expect(liveOneOpponentMemory.stats().hands).toBe(0);
  });
});
