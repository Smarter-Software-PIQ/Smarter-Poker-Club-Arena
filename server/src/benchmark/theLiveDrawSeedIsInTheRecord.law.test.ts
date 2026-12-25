/**
 * LAW (PLO lead-26 worker replay35, 2026-12-25): THE LIVE DRAW SEED IS IN THE DECISION RECORD, AND THE REPLAY DECIDES ON IT.
 *
 * WHAT BROKE. The decision worker restores its random stream to one value before every decision (workerRuntime
 * `rngBefore`) and every roll and Monte Carlo sample of the decision reads that stream. The stored record kept
 * everything else the guard's replay needs and not that value, so the replay drew seeds of its own and the self-check
 * could only compare RATES (seed-v-seed agreement against live-v-seed): a statistic over thousands of decisions that
 * cannot say whether ONE decision is reproduced, and that hid a +2.8% gap in PLO4 cash behind the draws
 * (docs/horse-root-causes.d/the-live-draw-seed-was-in-no-record.md).
 *
 *   A  through the real decision worker: the FAST record carries `rs`, it is the value the reply names `rngBefore`, and
 *      it is the stream's state at the moment the brain is entered (nothing draws in between); the second look's record
 *      carries the same value;
 *   B  the entry and the stored row keep it; anything that is not an integer 1..2^32-1 is refused;
 *   C  the replay consumes it: a node whose record carries `rs` is decided once more with the stream restored to that
 *      value, exactly as the worker starts, and printed apart as `exact`; the seeded replay beside it is unchanged, to
 *      the byte, and a node without `rs` prints no `exact`;
 *   D  record only: the brain, its memory and the worker protocol never name the field; the worker names it only where
 *      it builds a record, after the decision is final; the guard's pull and job keep the field.
 * The old code fails A, B and C.
 */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { performance } from 'node:perf_hooks';
import { afterEach, describe, expect, it, vi } from 'vitest';
import FIXTURE from '../engine/horseComplaints/plo5-set-raises-a-pot-turn-lead-on-the-straight-card.fixture.json';
import type { ComplaintAction, ExtractedHand } from '../engine/HorseComplaintReplay.js';
import { isLiveDrawSeed } from '../engine/HorseComplaintReplay.js';
import {
  HORSE_DECISION_RECORD_ENTRY_FIELDS,
  HORSE_DECISION_RNG_SEED_MAX,
  buildHorseDecisionRecordCore,
  cleanHorseDecisionRngSeed,
  horseDecisionRecordEntry,
  horseDecisionRecordRow,
} from '../engine/HorseDecisionRecord.js';
import { HorseLogic } from '../engine/HorseLogic.js';
import { HorseMind } from '../engine/HorseMind.js';
import { equityGovernor } from '../engine/EquityLoadGovernor.js';
import { restoreFastRandom, saveFastRandom } from '../engine/HorseEval.js';
import { enableBrainTelemetry } from '../engine/BrainTelemetry.js';
import { liveHorsePhase8Safety } from '../engine/HorsePhase8Safety.js';
import { prepareTournamentFutureHandFacts } from '../engine/HorseTournamentFutureHand.js';
import { solverPolicyArtifactStatus } from '../gto/SolverPolicyArtifactLoader.js';
import type {
  FastHorseDecisionRequest,
  FastHorseDecisionResult,
  HorseDecisionWorkerResponse,
} from '../engine/horseDecision/protocol.js';
import { buildHorseDecisionKey } from '../engine/horseDecision/protocol.js';
import {
  HorseDecisionWorkerRuntime,
  type HorseDecisionWorkerDependencies,
} from '../engine/horseDecision/workerRuntime.js';
import {
  STYLE_SWITCH_OPTIONS,
  StyleSwitchHolder,
  styleSwitchSourceFromStates,
  type StyleSwitchStates,
} from '../engine/HorseStyleSwitch.js';
import { currentReplaySolverStores } from '../engine/horseDecision/replay/references.js';
import { qualifiedReplayAdmissions } from '../engine/horseDecision/replay/qualifiedAuthority.js';
import {
  PHASE6C_FIXTURE_IDS as IDS,
  phase6cFixtureBody,
  phase6cFixtureRecord,
} from '../engine/horseDecision/replay/fixtures/index.js';
import { AsOfOpponentMemory } from './ReplayOpponentMemory.js';
import { AsOfBetRead, replayJob, type ReplayLine } from './MemoryOnRealNodeReplay.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, '..', '..', '..');
const read = (rel: string) => readFileSync(join(ROOT, rel), 'utf8');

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
const styles = (): StyleSwitchStates =>
  Object.fromEntries(
    STYLE_SWITCH_OPTIONS.map((o) => [o, o === 'styleFoldRatePreRepair' ? 'off' : 'on'])
  ) as StyleSwitchStates;

/** The journal's cash PLO4 preflop decision, with a fixed decision time (the decision key binds its hour). */
function plo4Request(): FastHorseDecisionRequest {
  const base = phase6cFixtureBody<{ snapshot: FastHorseDecisionRequest }>(
    phase6cFixtureRecord(IDS.cashPlo4Preflop)
  ).snapshot;
  const request = {
    ...base,
    decisionTimeMs: Date.UTC(2099, 0, 1, 0, 0, 30),
  } as unknown as FastHorseDecisionRequest;
  return { ...request, decisionKey: buildHorseDecisionKey(request) };
}

/** One decision through the real worker runtime: its replies, and the stream's state each time the brain was entered. */
async function throughTheWorker() {
  HorseMind.reset();
  restoreFastRandom(20261225);
  const request = plo4Request();
  const messages: HorseDecisionWorkerResponse[] = [];
  const enteredAt: number[] = [];
  const realDecide = HorseLogic.decide.bind(HorseLogic);
  const deps: HorseDecisionWorkerDependencies = {
    ...qualifiedReplayAdmissions,
    journalEnabled: () => false,
    journalDecision: () => {},
    async startServices() {
      prepareTournamentFutureHandFacts();
      return readiness();
    },
    async stopServices() {},
    decide: ((...args: Parameters<typeof realDecide>) => {
      // reading the state draws nothing: the stream is exactly where the worker put it
      const at = saveFastRandom();
      restoreFastRandom(at);
      enteredAt.push(at);
      return realDecide(...args);
    }) as never,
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
    styleSwitch: new StyleSwitchHolder(styleSwitchSourceFromStates(styles()), () => {}),
  };
  enableBrainTelemetry();
  const runtime = new HorseDecisionWorkerRuntime((m) => messages.push(m), deps);
  await runtime.start();
  runtime.receive(request);
  await runtime.drain();
  const fast = messages.find((m): m is FastHorseDecisionResult => m.type === 'FAST_RESULT');
  if (!fast) throw new Error(`no FAST decision: ${JSON.stringify(messages.at(-1))}`);
  const fastEntered = [...enteredAt];
  const deepDraft = {
    ...request,
    type: 'DECIDE_DEEP' as const,
    requestId: request.requestId + 1,
    rngBefore: fast.rngBefore,
    deepEquity: 2,
  };
  runtime.receive({ ...deepDraft, decisionKey: buildHorseDecisionKey(deepDraft) } as never);
  await runtime.drain();
  const deep = messages.find((m) => m.type === 'DEEP_RESULT') as
    | { decisionRecord?: { rs?: number } }
    | undefined;
  if (!deep) throw new Error(`no DEEP result: ${JSON.stringify(messages.at(-1))}`);
  return { fast, deep, fastEntered };
}

const FX = FIXTURE as unknown as {
  variant: string;
  hole: Record<string, ExtractedHand['horseHoleCards'][string]>;
  actions: ComplaintAction[];
};
const T = Date.parse('2026-12-01T12:00:00Z');
const ids = ['', 'h1', 'h2', 'h3', 'h4', 'h5', 'person-6'];
const extracted: ExtractedHand = {
  handId: '00000000-0000-4000-8000-000000000935',
  variant: FX.variant,
  bigBlind: 2,
  smallBlind: 1,
  players: [1, 2, 3, 4, 5, 6].map((seat) => ({ seat, userId: ids[seat]!, isHorse: seat !== 6 })),
  horseHoleCards: { h4: FX.hole['4']! },
  actions: FX.actions.map(
    (a) => ({ ...a, userId: ids[a.seat], timestamp: T + a.ord }) as ComplaintAction
  ),
};
const NODE = { seat: 4, street: 'turn', ord: 19 };
function run(record?: Record<string, unknown>) {
  const lines: ReplayLine[] = [];
  replayJob(
    { hands: [{ hand: extracted, nodes: [{ ...NODE, ...(record ? { record } : {}) }] }] },
    [],
    {
      seeds: [1, 7],
      memory: { history: new AsOfOpponentMemory([]), betRead: new AsOfBetRead([]), hud: null },
      onLine: (l) => lines.push(l),
    }
  );
  return lines[0]!;
}

describe('LAW: the live draw seed is in the decision record, and the replay decides on it', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    HorseMind.setDecisionScope(null);
    HorseMind.reset();
  });

  it('A: the worker records the value it restored its stream to, and the brain is entered on exactly that value', async () => {
    const { fast, deep, fastEntered } = await throughTheWorker();
    const rs = (fast.decisionRecord as { rs?: number } | undefined)?.rs;
    expect(isLiveDrawSeed(rs)).toBe(true);
    expect(rs).toBe(fast.rngBefore);
    // the acted decision's brain call is entered with the stream at `rs`: restoring it replays the decision's draws
    expect(fastEntered.length).toBeGreaterThan(0);
    expect(fastEntered[0]).toBe(rs);
    // the second look borrows the same starting point, and its record says so
    expect(deep.decisionRecord?.rs).toBe(rs);
  });

  it('B: the entry and the stored row keep it; anything but an integer 1..2^32-1 is refused', () => {
    const node = { seat: 2, actionOrdinal: 5, executed: 'call' };
    for (const good of [1, 20261225, HORSE_DECISION_RNG_SEED_MAX]) {
      expect(cleanHorseDecisionRngSeed(good)).toBe(good);
      const core = buildHorseDecisionRecordCore({ action: 'call' } as never, { rngSeed: good });
      expect(core.rs).toBe(good);
      const entry = horseDecisionRecordEntry(core, node)!;
      expect(entry.rs).toBe(good);
      const row = horseDecisionRecordRow(
        '11111111-2222-3333-4444-888888888888',
        {
          playedAt: '2026-12-25T12:00:00.000Z',
          hasHuman: false,
          tournament: false,
          gameVariant: 'plo4',
          bigBlind: 2,
        },
        [{ userId: 'h1', entry }],
        [{ userId: 'h1', isHorse: true }]
      );
      expect(row).not.toBeNull();
      expect((row!.decisions[0] as { rs?: number }).rs).toBe(good);
    }
    for (const bad of [0, -1, 1.5, HORSE_DECISION_RNG_SEED_MAX + 1, '7', null, undefined, NaN]) {
      expect(cleanHorseDecisionRngSeed(bad)).toBeUndefined();
      expect(isLiveDrawSeed(bad)).toBe(false);
      expect(
        buildHorseDecisionRecordCore({ action: 'call' } as never, { rngSeed: bad })
      ).not.toHaveProperty('rs');
      expect(horseDecisionRecordEntry({ r: 'reference', rs: bad }, node)).not.toHaveProperty('rs');
    }
    expect(HORSE_DECISION_RECORD_ENTRY_FIELDS).toContain('rs');
  });

  it('C: the replay decides once more on the recorded seed, apart from its own seeds, which do not move', () => {
    const SEED = 3_141_592_653;
    const entered: number[] = [];
    const real = HorseLogic.decide.bind(HorseLogic);
    vi.spyOn(HorseLogic, 'decide').mockImplementation(((...args: Parameters<typeof real>) => {
      const at = saveFastRandom();
      restoreFastRandom(at);
      entered.push(at);
      return real(...args);
    }) as never);
    run({ a: 'call' }); // once, so the first-time receipts of the process are spent before anything is compared
    entered.length = 0;
    const withSeed = run({ a: 'call', rs: SEED });
    expect(withSeed.error).toBeUndefined();
    const arm = Object.values(withSeed.arms!)[0]!;
    expect(arm.exact).toBeDefined();
    expect(typeof arm.exact!.k).toBe('string');
    // two seeds and the live draw: the last brain call of the arm is entered with the stream at the recorded value
    expect(entered.length).toBe(3);
    expect(entered[2]).toBe(SEED);
    expect(entered.slice(0, 2)).not.toContain(SEED);
    // the live draw is no seed of the replay: the counts and the per-seed list are those of the two seeds
    expect(arm.seeds.length).toBe(2);
    expect(Object.values(arm.kinds).reduce((a, b) => a + b, 0)).toBe(2);
    // the same record replays to the same decision
    expect(Object.values(run({ a: 'call', rs: SEED }).arms!)[0]!.exact).toEqual(arm.exact);
    // without the field: no `exact`, and the seeded replay is what it was with it
    entered.length = 0;
    const without = run({ a: 'call' });
    const bare = Object.values(without.arms!)[0]!;
    expect(bare.exact).toBeUndefined();
    expect(entered.length).toBe(2);
    expect({ kinds: bare.kinds, seeds: bare.seeds, receipts: bare.receipts }).toEqual({
      kinds: arm.kinds,
      seeds: arm.seeds,
      receipts: arm.receipts,
    });
    // a value that is no seed is ignored, never coerced
    expect(Object.values(run({ a: 'call', rs: 0 }).arms!)[0]!.exact).toBeUndefined();
    expect(Object.values(run({ a: 'call', rs: '7' }).arms!)[0]!.exact).toBeUndefined();
  });

  it('D: record only: the brain and the protocol never name it; the guard pull and job keep it', () => {
    for (const f of [
      'server/src/engine/HorseLogic.ts',
      'server/src/engine/HorseMind.ts',
      'server/src/engine/horseDecision/protocol.ts',
    ])
      expect(read(f), f).not.toMatch(/rngSeed|cleanHorseDecisionRngSeed|\brs\?:/);
    // the worker names it twice, each time as an argument of the record it builds after the decision is final
    const worker = read('server/src/engine/horseDecision/workerRuntime.ts');
    const named = worker.split('rngSeed:').length - 1;
    expect(named).toBe(2);
    for (let at = worker.indexOf('rngSeed:'); at >= 0; at = worker.indexOf('rngSeed:', at + 1)) {
      const call = worker.lastIndexOf('buildHorseDecisionRecordCore(', at);
      expect(call).toBeGreaterThan(0);
      expect(worker.slice(call, at)).not.toContain('});');
    }
    expect(read('scripts/ops/horse-option-guard-replay.sh')).toMatch(
      /where kv\.key in \([^)]*'el', 'rs'\)/
    );
    const py = read('scripts/ops/horse-option-guard-replay.py');
    expect(py).toMatch(/for k in \([^)]*'el', 'rs'\) if k in d/);
    expect(py).toContain("ex = exact_gap(arm, r.get('recorded'))");
  });
});
