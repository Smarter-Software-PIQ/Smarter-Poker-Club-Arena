/**
 * THE LIFETIME BET RECORD THROUGH THE WORKER (omahaBetReadIsLifetime, lead-19 record19 2026-12-11; bar B2c).
 * Through the production HorseDecisionWorkerRuntime with the durable store stubbed:
 *  - off: nothing is read, loaded or written;
 *  - the first decision that names the option on starts ONE load per game, each on its own chain, of every stored
 *    hand from the first one (from 0) to the boot read's start; each game commits on its own;
 *  - with one game's read hung (never answers) or failed, the other game's layer is committed;
 *  - a decision before any commit answers (on the recent store); the hands this worker owns with a person are written.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { HorseLogic } from '../HorseLogic.js';
import { HorseMind } from '../HorseMind.js';
import { equityGovernor } from '../EquityLoadGovernor.js';
import { restoreFastRandom, saveFastRandom } from '../HorseEval.js';
import { enableBrainTelemetry } from '../BrainTelemetry.js';
import { liveHorsePhase8Safety } from '../HorsePhase8Safety.js';
import { prepareTournamentFutureHandFacts } from '../HorseTournamentFutureHand.js';
import { solverPolicyArtifactStatus } from '../../gto/SolverPolicyArtifactLoader.js';
import type {
  FastHorseDecisionRequest,
  FastHorseDecisionResult,
  HorseDecisionWorkerResponse,
  ObserveCompletedHandRequest,
} from './protocol.js';
import { buildHorseDecisionKey } from './protocol.js';
import {
  HorseDecisionWorkerRuntime,
  learnCompletedHandInPersistedMemory,
  type HorseDecisionWorkerDependencies,
} from './workerRuntime.js';
import { currentReplaySolverStores } from './replay/references.js';
import { qualifiedReplayAdmissions } from './replay/qualifiedAuthority.js';
import {
  PHASE6C_FIXTURE_IDS as IDS,
  phase6cFixtureBody,
  phase6cFixtureRecord,
} from './replay/fixtures/index.js';
import {
  omahaBetReadIncrementsOf,
  omahaBetReadLifetimeReady,
  omahaBetReadLifetimeWindow,
  omahaBetReadReset,
} from '../HorseOmahaBetRead.js';
import { holdemBetReadReset } from '../HorseHoldemBetRead.js';
import { ownRecordRowOf, type OwnRecordRow } from '../HorseOwnRecordLongWindow.js';

const DAY = 86_400_000;
const NOW = Date.UTC(2026, 11, 1, 12);
const DECISION_TIME_MS = Date.UTC(2099, 0, 1, 0, 0, 30);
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
function plo4Request(opts?: Record<string, unknown>, requestId = 1): FastHorseDecisionRequest {
  const base = phase6cFixtureBody<{ snapshot: FastHorseDecisionRequest }>(
    phase6cFixtureRecord(IDS.cashPlo4Preflop)
  ).snapshot;
  const request = {
    ...base,
    requestId,
    decisionTimeMs: DECISION_TIME_MS,
    ...(opts ? { opts: { ...(base.opts ?? {}), ...opts } } : {}),
  } as unknown as FastHorseDecisionRequest;
  return { ...request, decisionKey: buildHorseDecisionKey(request) };
}
const VILLAIN = '30000000-0000-4000-8000-0000000000aa';
const HERO = '30000000-0000-4000-8000-0000000000bb';
/** A completed PLO4 cash hand: the villain bets the flop, the hero folds (a first bet the learner keeps). */
function acceptedHand(n: number, person: boolean): ObserveCompletedHandRequest {
  return {
    type: 'OBSERVE_COMPLETED_HAND',
    requestId: 100 + n,
    generation: 500 + n,
    fence: `t-${n}:${500 + n}:lease:observe`,
    handKey: `t-${n}:${500 + n}`,
    committedHandId: `40000000-0000-4000-8000-0000000000${String(10 + n).padStart(2, '0')}`,
    actions: [
      {
        userId: VILLAIN,
        seat: 1,
        action: 'raise',
        origin: 'player',
        amount: 6,
        stage: 'preflop',
        timestamp: 1,
      },
      {
        userId: HERO,
        seat: 2,
        action: 'call',
        origin: 'horse_policy',
        amount: 4,
        stage: 'preflop',
        timestamp: 2,
      },
      {
        userId: HERO,
        seat: 2,
        action: 'check',
        origin: 'horse_policy',
        amount: 0,
        stage: 'flop',
        timestamp: 3,
      },
      {
        userId: VILLAIN,
        seat: 1,
        action: 'bet',
        origin: 'player',
        amount: 8,
        stage: 'flop',
        timestamp: 4,
      },
      {
        userId: HERO,
        seat: 2,
        action: 'fold',
        origin: 'horse_policy',
        amount: 0,
        stage: 'flop',
        timestamp: 5,
      },
    ],
    bigBlind: 2,
    styleMemoryMode: 'cash',
    styleHasHuman: person,
    riverCallContext: { variant: 'plo4', boardCount: 1 },
    betReadBoard: ['Kh', 'Qs', '8d'],
    betReadShown: {},
    showdown: null,
  } as never;
}

interface Run {
  messages: HorseDecisionWorkerResponse[];
  features: string[];
  appended: OwnRecordRow[];
  reads: Array<[number, number]>;
}
async function run(
  steps: Array<FastHorseDecisionRequest | ObserveCompletedHandRequest>,
  stored: OwnRecordRow[] | null,
  owns: (r: ObserveCompletedHandRequest) => boolean = () => true,
  hang: ReadonlySet<string> = new Set(),
  fail: ReadonlySet<string> = new Set()
): Promise<Run> {
  HorseMind.reset();
  omahaBetReadReset();
  holdemBetReadReset();
  restoreFastRandom(20261201);
  const out: Run = { messages: [], features: [], appended: [], reads: [] };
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
    learnPersistedMemory: learnCompletedHandInPersistedMemory,
    ownsCompletedHand: owns,
    noteDecision: () => {},
    noteFeature: (k: string) => out.features.push(k),
    now: () => performance.now(),
    wallClockMs: () => NOW,
    ownRecordThroughMs: () => NOW - 3 * DAY,
    readOwnRecordPage: async (from, through, _after, _limit, chain) => {
      out.reads.push([from, through]);
      if (chain && hang.has(chain)) return new Promise<never>(() => {});
      if (chain && fail.has(chain)) return null;
      return stored === null ? null : stored.filter((r) => r.at_ms > from && r.at_ms <= through);
    },
    appendOwnRecordRows: async (rows) => {
      out.appended.push(...rows);
      return rows.length;
    },
  };
  enableBrainTelemetry();
  const runtime = new HorseDecisionWorkerRuntime((m) => out.messages.push(m), deps);
  await runtime.start();
  for (const s of steps) {
    runtime.receive(s as never);
    await runtime.drain();
    // the load and the writer finish off the decision path: let their promises and lane steps settle
    for (let k = 0; k < 5; k++) {
      await new Promise((r) => setTimeout(r, 5));
      await runtime.drain();
    }
  }
  return out;
}
const fasts = (r: Run) =>
  r.messages
    .filter((m): m is FastHorseDecisionResult => m.type === 'FAST_RESULT')
    .map((m) => m.decision.action);
/** Stored hands of the villain, `age` days old. */
const stored = (n: number, ageDays: number, family: 'plo4' | 'plo5' = 'plo4'): OwnRecordRow[] =>
  Array.from({ length: n }, (_, i) => {
    const h = acceptedHand(50 + i, true);
    const incs = omahaBetReadIncrementsOf({
      handKey: `old-${family}-${ageDays}-${i}`,
      variant: family,
      mode: 'cash',
      actions: (h as unknown as { actions: never }).actions,
      board: null,
      shown: new Map(),
      showdown: null,
    });
    return ownRecordRowOf(
      `old-${family}-${ageDays}-${i}`,
      family,
      NOW - ageDays * DAY,
      null,
      incs
    )!;
  });

afterEach(() => {
  omahaBetReadReset();
  holdemBetReadReset();
});

const ON = { omahaBetReadIsLifetime: true };
const rows = () => [...stored(4, 10), ...stored(2, 200), ...stored(1, 1), ...stored(3, 40, 'plo5')];

describe('the lifetime bet record through the worker', () => {
  it('off: nothing is read, loaded or written', async () => {
    const r = await run([plo4Request(), acceptedHand(1, true)], rows());
    expect(r.reads).toEqual([]);
    expect(r.appended).toEqual([]);
    expect(omahaBetReadLifetimeWindow()).toBeNull();
    expect(r.features.filter((k) => k.startsWith('omaha_bet_read_lifetime'))).toEqual([]);
  });

  it('on: one load per game from the first hand to the boot cutoff; each game commits; owned person hands are written', async () => {
    const r = await run(
      [plo4Request(ON), plo4Request(ON, 2), acceptedHand(1, true), acceptedHand(2, false)],
      rows()
    );
    // two chains (PLO4, PLO5), each one page, from 0 (lifetime) to the boot read start
    expect(r.reads).toEqual([
      [0, NOW - 3 * DAY],
      [0, NOW - 3 * DAY],
    ]);
    expect(omahaBetReadLifetimeReady('plo4')).toBe(true);
    expect(omahaBetReadLifetimeReady('plo5')).toBe(true);
    // unweighted, every stored hand at or before the cutoff of both games (the one-day-old PLO4 hand is the recent store's)
    expect(omahaBetReadLifetimeWindow()).toMatchObject({
      halfLifeDays: 0,
      throughMs: NOW - 3 * DAY,
      hands: 9,
    });
    expect(r.features).toContain('omaha_bet_read_lifetime_loaded_plo4_seen');
    expect(r.features).toContain('omaha_bet_read_lifetime_loaded_plo5_seen');
    expect(r.appended.map((x) => x.hand_key)).toEqual(['t-1:501']);
    expect(fasts(r)).toHaveLength(2);
  });

  for (const [mode, game, other] of [
    ['hung', 'plo5', 'plo4'],
    ['hung', 'plo4', 'plo5'],
    ['failed', 'plo5', 'plo4'],
  ] as const)
    it(`a ${mode} ${game} read leaves the ${other} layer committed and every decision answered`, async () => {
      const r = await run(
        [plo4Request(ON), plo4Request(ON, 2)],
        rows(),
        () => true,
        mode === 'hung' ? new Set([game]) : new Set(),
        mode === 'failed' ? new Set([game]) : new Set()
      );
      expect(omahaBetReadLifetimeReady(other)).toBe(true);
      expect(omahaBetReadLifetimeReady(game)).toBe(false);
      expect(fasts(r)).toHaveLength(2);
      if (mode === 'failed')
        expect(r.features).toContain(`omaha_bet_read_lifetime_failed_${game}_seen`);
    });

  it('a decision before any commit answers on the recent store (the read never waits)', async () => {
    const r = await run([plo4Request(ON)], rows(), () => true, new Set(['plo4', 'plo5']));
    expect(fasts(r)).toHaveLength(1);
    expect(omahaBetReadLifetimeReady('plo4')).toBe(false);
  });
});
