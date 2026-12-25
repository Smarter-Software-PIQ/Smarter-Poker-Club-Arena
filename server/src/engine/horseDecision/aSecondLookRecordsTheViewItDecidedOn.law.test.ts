/**
 * LAW: THE SECOND LOOK'S DECISION RECORD CARRIES THE MEMORY ITS DECISION READ, NEVER THE WORKER'S PROCESS MIND
 * (2026-12-22, PLO lead-24 worker membug25).
 *
 * WHY. The fast look decides inside the Horse's own observer view and stores how many hands of each opponent that view
 * held (`or`). The second look (DECIDE_DEEP) decides on the fast look's retained read frame, but it built its record
 * by reading HorseMind again OUTSIDE any view, which is the worker's process mind: every hand of every table the
 * shard serves. Dec 20-22: 710 of 1,291,809 stored decisions carried a count of 5,000 or more (up to 231,000 hands of
 * a Horse), every one a call, fold or all-in facing a large bet, and inside the same hand the same Horse's other
 * decisions carried its own small counts. The decision was right; the record described a memory the decision never
 * read, and a replay or an audit that trusted it was wrong.
 * Record: docs/horse-root-causes.d/a-horses-opponent-count-falls-inside-a-boot.md (cause B).
 *
 * WHAT IS PINNED. Through the real worker, with the process mind holding MORE hands of the opponent than the Horse's
 * view: the second look's record carries exactly the fast look's `or` and `om`, and never the process mind's count.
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
  type HorseDecisionWorkerDependencies,
} from './workerRuntime.js';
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
const PROCESS_MIND_HANDS = 25;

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
  HorseMind.reset();
});

describe("the second look's record carries the memory its decision read", () => {
  it('stores the fast look`s opponent counts and view, never the worker`s process mind', async () => {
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
      now: () => performance.now(),
      optionSwitch: new OptionSwitchHolder(optionSwitchSourceFromStates({}), () => {}),
    };
    enableBrainTelemetry();
    const runtime = new HorseDecisionWorkerRuntime((m) => messages.push(m), deps);
    await runtime.start();
    // The worker's PROCESS mind (outside every observer view) holds many hands of the opponent: every table of the
    // shard is learned into it. The Horse's own view holds none of them.
    HorseMind.importStats([{ user_id: villain.user_id, hands: PROCESS_MIND_HANDS }]);
    expect(HorseMind.getStats(villain.user_id)?.hands).toBe(PROCESS_MIND_HANDS);

    runtime.receive(request);
    await runtime.drain();
    const fast = messages.find((m): m is FastHorseDecisionResult => m.type === 'FAST_RESULT');
    if (!fast) throw new Error(`no FAST result: ${JSON.stringify(messages.at(-1))}`);
    const fastRecord = (fast as Recorded).decisionRecord!;
    expect(Array.isArray(fastRecord.or)).toBe(true);
    const fastOfVillain = fastRecord.or!.find(([seat]) => seat === villain.seat)!;
    expect(fastOfVillain[1]).toBeLessThan(PROCESS_MIND_HANDS);
    expect(fastRecord.om).toMatchObject({ n: request.gameState.dealtSeatIds!.length });

    const deepDraft = {
      ...request,
      type: 'DECIDE_DEEP' as const,
      requestId: request.requestId + 1,
      rngBefore: fast.rngBefore,
      deepEquity: 2,
    };
    runtime.receive({ ...deepDraft, decisionKey: buildHorseDecisionKey(deepDraft) } as never);
    await runtime.drain();
    const deep = messages.find((m) => m.type === 'DEEP_RESULT');
    if (!deep) throw new Error(`no DEEP result: ${JSON.stringify(messages.at(-1))}`);
    const deepRecord = (deep as Recorded).decisionRecord!;
    // The process mind still holds its 25 hands, and the record does not carry them.
    expect(HorseMind.getStats(villain.user_id)?.hands).toBe(PROCESS_MIND_HANDS);
    expect(deepRecord.or).toEqual(fastRecord.or);
    expect(deepRecord.om).toEqual(fastRecord.om);
    runtime.receive({ type: 'SHUTDOWN' } as never);
    await runtime.drain();
  });
});
