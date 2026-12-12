/**
 * P15-A step 4: exact historical replay in a fresh process.
 *
 * The originals here are made by the production worker runtime and HorseLogic
 * on natural journaled requests (the Phase 6C sample), journaled exactly as
 * the worker journals them, and then replayed from the record alone.
 */
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { dirname, resolve } from 'node:path';
import { performance } from 'node:perf_hooks';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { HorseLogic } from '../../HorseLogic.js';
import { HorseMind } from '../../HorseMind.js';
import { equityGovernor } from '../../EquityLoadGovernor.js';
import { restoreFastRandom, saveFastRandom } from '../../HorseEval.js';
import { enableBrainTelemetry, noteFire, drainFires, restoreFires } from '../../BrainTelemetry.js';
import { liveHorsePhase8Safety } from '../../HorsePhase8Safety.js';
import { prepareTournamentFutureHandFacts } from '../../HorseTournamentFutureHand.js';
import { solverPolicyArtifactStatus } from '../../../gto/SolverPolicyArtifactLoader.js';
import {
  journalHash,
  makeHorseJournalRecord,
  type HorseJournalRecord,
} from '../../../services/horseDecisionJournal/record.js';
import type {
  FastHorseDecisionRequest,
  FastHorseDecisionResult,
  HorseDecisionWorkerResponse,
} from '../protocol.js';
import {
  HorseDecisionWorkerRuntime,
  type HorseDecisionWorkerDependencies,
} from '../workerRuntime.js';
import {
  HORSE_DECISION_REPLAY_STATE_V1,
  HORSE_DECISION_REPLAY_STATE_VERSION,
} from '../replayState.js';
import {
  HORSE_PLAN_ACCEPTANCE_VERSION,
  createHorsePlanEffectReceipt,
} from '../../HorsePlanEffectReceipt.js';
import { horsePlanContextKey, type HorsePlanBatchBinding } from '../../HorsePlanHandIdentity.js';
import { stableReceipt } from './HorseDecisionReplay.js';
import {
  styleShadowCountedRows,
  styleShadowRerunCsvHeader,
  styleShadowRerunCsvLine,
  styleShadowRerunRecord,
  styleShadowTurnIdentity,
} from './styleShadowRerun.js';
import { captureHorseHandJournalContext } from '../../HorseDecisionHandBinding.js';
import { counters } from '../../HorseOpponentStyle.test-support.js';
import {
  STYLE_SWITCH_OPTIONS,
  StyleSwitchHolder,
  styleSwitchSourceFromStates,
  type StyleSwitchStates,
} from '../../HorseStyleSwitch.js';
import { currentReplaySolverStores } from './references.js';
import { qualifiedReplayAdmissions } from './qualifiedAuthority.js';
import { plo4Cards, plo4ReferenceSpot } from '../../../benchmark/Plo4PolicyEvidence.js';
import { buildHorseDecisionKey } from '../protocol.js';
import { HorseQualifiedAuthorityHolder } from '../../HorseQualifiedAuthority.js';
import { PHASE10_PROTECTED_RELEASE_SELECTION } from '../../HorsePhase10Authority.js';
import { qualifiedPhase10TestAdmission } from '../../HorsePhase10Authority.test-support.js';
import { PLO4_POLICY_PACK } from '../../plo4/Plo4PolicyPack.js';
import {
  exactReplayHorseDecisionRecord,
  firstHorseReplayDifference,
  type HorseExactReplayVerdict,
} from './exactReplay.js';
import {
  PHASE6C_FIXTURE_IDS as IDS,
  phase6cFixtureBody,
  phase6cFixtureRecord,
  resignHorseJournalRecord,
} from './fixtures/index.js';

const SOURCE = '5'.repeat(40);
const OTHER_SOURCE = '6'.repeat(40);
const here = dirname(fileURLToPath(import.meta.url));
const SCRIPT = resolve(here, '../../../../scripts/phase15-exact-replay.mjs');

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

const turnKey = (r: FastHorseDecisionRequest) =>
  journalHash(
    JSON.stringify([r.generation, r.fence, r.requestId, r.decisionKey, r.decisionTimeMs])
  );

/** One live FAST decision through the production runtime, journaled as the worker journals it. */
async function liveOriginal(
  fixtureId: string,
  source = SOURCE,
  transform?: (request: FastHorseDecisionRequest) => FastHorseDecisionRequest,
  styleStates?: StyleSwitchStates,
  extraDeps: Partial<HorseDecisionWorkerDependencies> = {}
) {
  const base = phase6cFixtureBody<{ snapshot: FastHorseDecisionRequest }>(
    phase6cFixtureRecord(fixtureId)
  ).snapshot;
  const request = transform ? transform(base) : base;
  const payloads: unknown[] = [];
  const decideOpts: Record<string, unknown>[] = [];
  const messages: HorseDecisionWorkerResponse[] = [];
  const deps: HorseDecisionWorkerDependencies = {
    ...qualifiedReplayAdmissions,
    journalEnabled: () => true,
    journalDecision: (_snapshot, payload) => {
      payloads.push(payload);
    },
    async startServices() {
      prepareTournamentFutureHandFacts();
      return readiness();
    },
    async stopServices() {},
    decide: (player, gameState, style, mods, opts) => {
      decideOpts.push({ ...opts });
      return HorseLogic.decide(player, gameState, style, mods, opts);
    },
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
    ...(styleStates
      ? { styleSwitch: new StyleSwitchHolder(styleSwitchSourceFromStates(styleStates), () => {}) }
      : {}),
    ...extraDeps,
  };
  enableBrainTelemetry();
  const runtime = new HorseDecisionWorkerRuntime((m) => messages.push(m), deps);
  await runtime.start();
  runtime.receive(request);
  await runtime.drain();
  const result = messages.find((m): m is FastHorseDecisionResult => m.type === 'FAST_RESULT');
  if (!result || payloads.length !== 1)
    throw new Error('the live runtime made no journaled decision');
  const record = makeHorseJournalRecord(
    {
      producerId: randomUUID(),
      sequence: 1,
      atMs: Math.trunc(request.decisionTimeMs),
      sourceRelease: source,
      kind: 'decision',
      handKey: journalHash(`hand:${request.decisionKey}`),
      turnKey: turnKey(request),
    },
    payloads[0]
  );
  // The acceptance evidence the journal holds for the same turn: the execution witness.
  const execution = makeHorseJournalRecord(
    {
      producerId: record.producerId,
      sequence: 2,
      atMs: record.atMs + 1,
      sourceRelease: source,
      kind: 'execution',
      handKey: record.handKey,
      turnKey: record.turnKey,
    },
    {
      version: 'horse-execution-witness-v4',
      identity: { decisionKey: request.decisionKey, requestId: request.requestId },
      selected: { action: result.decision.action, amount: result.decision.amount ?? null },
      executionStatus: 'intended',
      executedAction: result.decision.action,
      executedAmount: result.decision.amount ?? null,
      acceptedActions: [],
    }
  );
  return { request, record, execution, result, decideOpts };
}

function freshProcess(
  input: unknown,
  runningSource: string
): HorseExactReplayVerdict & {
  isolation: { pid: number; networkAttempts: { fetch: number; socket: number } };
} {
  const run = spawnSync(process.execPath, [SCRIPT, '--child', '--running-source', runningSource], {
    input: JSON.stringify(input),
    encoding: 'utf8',
    env: {
      PATH: process.env.PATH ?? '',
      HOME: process.env.HOME ?? '',
      ...(process.env.TMPDIR ? { TMPDIR: process.env.TMPDIR } : {}),
      TZ: 'UTC',
      SUPABASE_URL: 'https://supabase.invalid',
      SUPABASE_SERVICE_ROLE_KEY: 'phase15-exact-replay-offline-placeholder',
    },
    timeout: 120_000,
  });
  if (run.status !== 0) throw new Error(`fresh replay failed: ${run.stderr}`);
  return JSON.parse(run.stdout.trim().split('\n').pop()!);
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('P15-A exact historical replay', () => {
  it('records a PLO4 decision as candidate under the owner order and replays it exactly', async () => {
    // Maniac pressure (2026-10-22) returned the round-3 PLO4 pack to shadow;
    // Dan's 2026-10-26 order ("FORCE ACTIVATE EVERY PHASE NOW WITHOUT
    // QUALIFYING") runs it live while its release selection stays null, and
    // replay admits the same owner authority the live worker held.
    expect(PHASE10_PROTECTED_RELEASE_SELECTION).toBeNull();
    const { record, result } = await liveOriginal(IDS.cashPlo4Preflop);
    expect(result.phase10Authority?.state).toBe('usable');
    expect(JSON.parse(record.body).replayState.admission.phase10Plo4).toBe('candidate');
    const verdict = await exactReplayHorseDecisionRecord(record, { runningSource: SOURCE });
    expect(verdict.outcome, verdict.firstDifference ?? '').toBe('replayed_exact');
  });

  it('a fresh process replays a PLO4 original exactly and refuses a recorded authority the release cannot qualify', async () => {
    const clock = vi.spyOn(performance, 'now').mockReturnValue(0);
    let original: Awaited<ReturnType<typeof liveOriginal>>;
    try {
      original = await liveOriginal(IDS.cashPlo4Preflop, SOURCE, (base) => {
        const spot = plo4ReferenceSpot('premium_open');
        const heroId = base.player.user_id;
        const villainId = base.gameState.players.find((p) => p.user_id !== heroId)!.user_id;
        const players = spot.state.players.map((p, i) => ({
          ...p,
          user_id: i === 0 ? heroId : villainId,
        }));
        const player = { ...spot.hero, user_id: heroId, cards: plo4Cards('2c 7d 9h Ks') };
        const gameState = {
          ...base.gameState,
          ...spot.state,
          players,
          dealtSeatIds: [1, 2],
          contestablePot: 3,
          pots: [{ amount: 3, eligiblePlayers: [heroId, villainId] }],
        };
        const request: FastHorseDecisionRequest = {
          ...base,
          player,
          gameState,
          style: 'balanced',
          mods: {},
          opts: { mind: false },
        };
        return { ...request, decisionKey: buildHorseDecisionKey(request) };
      });
    } finally {
      clock.mockRestore();
    }
    const verdict = freshProcess(
      { record: original.record, execution: original.execution },
      SOURCE
    );
    expect(verdict.outcome, verdict.firstDifference ?? '').toBe('replayed_exact');
    expect(verdict.isolation.networkAttempts).toEqual({ fetch: 0, socket: 0 });
    // A record claiming a usable owner receipt (well formed, from a genuine
    // test qualification) cannot turn the pack on: the release selection is
    // null, so ordinary qualification refuses it by name.
    const holder = new HorseQualifiedAuthorityHolder(randomUUID(), PLO4_POLICY_PACK.version);
    holder.apply(qualifiedPhase10TestAdmission());
    const receipt = holder.receipt();
    expect(receipt.state).toBe('usable');
    const forged = resignHorseJournalRecord(original.record, (body) => {
      const decision = body.decision as Record<string, any>;
      decision.plo4Policy = { ...(decision.plo4Policy ?? {}), applied: true, authority: receipt };
    });
    noteFire('replay_refusal_preserves_prior_telemetry');
    const before = drainFires();
    restoreFires(before);
    const refused = await exactReplayHorseDecisionRecord(forged, { runningSource: SOURCE });
    // Refused by name: the recorded authority is not the one this release
    // admits (the owner order's), so its identity cannot be restored.
    expect(refused.outcome).toMatch(/^non_replayable:authority:phase10:/);
    expect(refused.replayVerified).toBe(false);
    const after = drainFires();
    expect(after).toEqual(before);
    restoreFires(after);
  }, 180_000);

  it('journals the worker-owned state the decision read: admitted owners and the Phase 8 sentinel', async () => {
    const parked = liveHorsePhase8Safety.disabledReason;
    liveHorsePhase8Safety.disabledReason = 'eligible_but_silent';
    try {
      const { record, decideOpts } = await liveOriginal(IDS.cashNlhPreflop);
      const body = JSON.parse(record.body);
      expect(body.replayState).toEqual({
        version: HORSE_DECISION_REPLAY_STATE_VERSION,
        admission: {
          phase8Postflop: decideOpts[0].phase8Postflop,
          phase10Plo4: decideOpts[0].phase10Plo4,
          phase11Omaha: decideOpts[0].phase11Omaha,
          phase12Remaining: decideOpts[0].phase12Remaining,
          phase13Joint: decideOpts[0].phase13Joint,
        },
        corrective: { mode: 'shadow', domain: 'nlh-cash', catalogDigest: null },
        phase8SafetyDisabledReason: 'eligible_but_silent',
        runtime: { node: process.version, v8: process.versions.v8, arch: process.arch },
      });
    } finally {
      liveHorsePhase8Safety.disabledReason = parked;
    }
  });

  it('replays an original exactly in a fresh process, then joins its acceptance', async () => {
    const { record, execution, result } = await liveOriginal(IDS.cashNlhPreflop);
    const verdict = freshProcess({ record, execution }, SOURCE);
    expect(verdict.outcome, verdict.firstDifference ?? '').toBe('replayed_exact');
    expect(verdict.replayVerified).toBe(true);
    expect(verdict.firstDifference).toBeNull();
    expect(verdict.recordedSource).toBe(SOURCE);
    expect(verdict.recordSha256).toBe(record.sha256);
    expect(verdict.runningSource).toBe(SOURCE);
    expect(verdict.replayed).toEqual(verdict.original);
    expect(verdict.original).toMatchObject({
      action: result.decision.action,
      rngAfter: result.rngAfter,
      effects: result.effects.length,
    });
    expect(verdict.acceptance).toMatchObject({
      source: 'journal_execution_witness',
      durableEffectReceipt: 'no_effects',
      status: 'joined',
      executionStatus: 'intended',
      selectedEqualsDecision: true,
    });
    // A new process, and it never reached a database, a table or the network.
    expect(verdict.isolation.pid).not.toBe(process.pid);
    expect(verdict.isolation.networkAttempts).toEqual({ fetch: 0, socket: 0 });
  }, 180_000);

  it('replays a tournament original exactly in a fresh process whose own mind holds nothing', async () => {
    // The receipt carries the read frame digest; the replay re-encodes the
    // frame from the view it decided in, not from the child's empty HorseMind.
    const { record, execution } = await liveOriginal(IDS.tournamentAtlasEvaluated);
    expect(JSON.parse(record.body).decision.tournamentUtility?.readFrameSha256).toMatch(
      /^[0-9a-f]{64}$/
    );
    const verdict = freshProcess({ record, execution }, SOURCE);
    expect(verdict.outcome, verdict.firstDifference ?? '').toBe('replayed_exact');
    expect(verdict.isolation.networkAttempts).toEqual({ fetch: 0, socket: 0 });
  }, 180_000);

  it('refuses by name in a fresh process when the running source is not the source that decided', async () => {
    const { record, execution } = await liveOriginal(IDS.cashNlhPreflop);
    const verdict = freshProcess({ record, execution }, OTHER_SOURCE);
    expect(verdict.outcome).toBe('non_replayable:original_source');
    expect(verdict.replayVerified).toBe(false);
    expect(verdict.replayed).toBeNull();
  }, 180_000);

  it('replays a tournament original exactly in process and is deterministic', async () => {
    const { record } = await liveOriginal(IDS.tournamentAtlasEvaluated);
    const first = await exactReplayHorseDecisionRecord(record, { runningSource: SOURCE });
    expect(first.outcome, first.firstDifference ?? '').toBe('replayed_exact');
    const second = await exactReplayHorseDecisionRecord(record, { runningSource: SOURCE });
    expect(second).toEqual(first);
    expect(first.acceptance).toMatchObject({
      status: 'not_joined',
      reason: 'no_acceptance_source',
    });
  });

  it('pre-activation end to end: a real decision with every style option on is journaled as v4 and replays to the same action', async () => {
    const allOn = Object.fromEntries(
      STYLE_SWITCH_OPTIONS.map((o) => [o, 'on'])
    ) as StyleSwitchStates;
    const { record, result, decideOpts } = await liveOriginal(
      IDS.cashNlhRiver,
      SOURCE,
      undefined,
      allOn
    );
    // the real decide received every option as an explicit true
    for (const o of STYLE_SWITCH_OPTIONS) expect(decideOpts[0][o], o).toBe(true);
    const state = JSON.parse(record.body).replayState;
    expect(state.version).toBe('horse-decision-replay-state-v4');
    expect(state.style).toEqual(allOn);
    const verdict = await exactReplayHorseDecisionRecord(record, { runningSource: SOURCE });
    expect(verdict.outcome, verdict.firstDifference ?? '').toBe('replayed_exact');
    expect(verdict.replayed?.action).toBe(result.decision.action);
    expect(verdict.replayed?.amount).toBe(result.decision.amount ?? null);
    // a v4 state that lost its switch states is refused, never replayed with every option off
    const stripped = resignHorseJournalRecord(record, (body) => {
      delete (body.replayState as Record<string, unknown>).style;
    });
    expect(
      (await exactReplayHorseDecisionRecord(stripped, { runningSource: SOURCE })).outcome
    ).toBe('non_replayable:replay_state');
  });

  it('offline style re-run: re-decides every non-off option on and off from the journaled record, rows only where they differ', async () => {
    const shadowAll = Object.fromEntries(
      STYLE_SWITCH_OPTIONS.map((o) => [o, 'shadow'])
    ) as StyleSwitchStates;
    const { record, result } = await liveOriginal(IDS.cashNlhRiver, SOURCE, undefined, shadowAll);
    const rerun = await styleShadowRerunRecord(record, { runningSource: SOURCE });
    expect(rerun.baseline).toBe('replayed_exact');
    expect(rerun.status, JSON.stringify(rerun)).toBe('rerun');
    expect(rerun.rerunOptions).toEqual([...STYLE_SWITCH_OPTIONS]);
    expect(rerun.failedOptions).toEqual([]);
    // independent: each option's on arm against the committed decision (shadow is off live)
    const changed: string[] = [];
    for (const o of STYLE_SWITCH_OPTIONS) {
      const on = await exactReplayHorseDecisionRecord(record, {
        runningSource: SOURCE,
        styleStatesOverride: { ...shadowAll, [o]: 'on' },
      });
      if (
        on.replayed?.action !== result.decision.action ||
        on.replayed?.amount !== (result.decision.amount ?? null)
      )
        changed.push(o);
    }
    expect(rerun.rows).toHaveLength(changed.length);
    for (const row of rerun.rows) {
      expect(row.arm).toBe('s');
      expect(row.street).toBe('r');
      expect(row.format).toBe('cash');
      expect(row.price).toBeGreaterThanOrEqual(0);
      expect(row.price).toBeLessThan(1);
    }
    // a record that ran with every option off is not re-run; a record that does not replay exactly gives no row
    const { record: plain } = await liveOriginal(IDS.cashNlhRiver);
    expect((await styleShadowRerunRecord(plain, { runningSource: SOURCE })).status).toBe('all_off');
    const perturbed = resignHorseJournalRecord(record, (body) => {
      body.rngAfter = ((body.rngAfter as number) ^ 0x5a5a5a5a) >>> 0;
    });
    const refused = await styleShadowRerunRecord(perturbed, { runningSource: SOURCE });
    expect(refused).toMatchObject({ status: 'baseline_not_exact', rows: [] });
    expect(refused.baseline).toBe('replayed_mismatch');
  });

  it('offline style re-run CSV: the columns style-evaluation.sql loads, confidence empty', () => {
    expect(styleShadowRerunCsvHeader()).toBe(
      'decision_id,turn_key,turn_identity,lane,executed,execution_status,street_ordinal,table_id,hand_number,seat,opt,street,format,actual,would_be,price,confidence,arm'
    );
    expect(
      styleShadowRerunCsvLine({
        decision_id: 'event-1',
        turn_key: 'turn-1',
        turn_identity: 'turn-identity-1',
        lane: 'fast',
        executed: 't',
        execution_status: 'intended',
        street_ordinal: 0,
        table_id: '7c9e6679-7425-40de-944b-e07fc1f90ae7',
        hand_number: 1000007,
        seat: 3,
        opt: 'fb',
        street: 'r',
        format: 'cash',
        actual: 'c',
        would_be: 'f',
        price: 0.25,
        confidence: null,
        arm: 's',
      })
    ).toBe(
      'event-1,turn-1,turn-identity-1,fast,t,intended,0,7c9e6679-7425-40de-944b-e07fc1f90ae7,1000007,3,fb,r,cash,c,f,0.25,,s'
    );
  });

  it('offline style re-run end to end: an option that really changes the decision gives one CSV row through the real exact replay, counted only when executed', async () => {
    // Review finding B2: every other re-run test here passes with zero rows. This one cannot: the real decide, the
    // real journal payload, the real exact replay of each arm, and a decision the option does change.
    // The hand is the journal's own cash river hand; the Horse now holds top pair with a weak kicker and, having
    // checked, faces the opponent's bet of 5 into 6.5. The opponent is a value bettor whose aggression factor is
    // above 2.5: without the option the Horse reads a maniac and calls, with it the Horse folds.
    const shadowAll = Object.fromEntries(
      STYLE_SWITCH_OPTIONS.map((o) => [o, 'shadow'])
    ) as StyleSwitchStates;
    const BET = 5;
    let villainId = '';
    const facingRiverBet = (base: FastHorseDecisionRequest): FastHorseDecisionRequest => {
      const gs = base.gameState;
      const villain = gs.players.find((q) => !q.is_folded && q.user_id !== base.player.user_id)!;
      villainId = villain.user_id;
      const actionHistory = [
        ...(gs.actionHistory ?? []),
        {
          action: 'check',
          amount: 0,
          seat: base.player.seat,
          stage: 'river',
          timestamp: base.decisionTimeMs - 3000,
          userId: base.player.user_id,
        },
        {
          action: 'bet',
          amount: BET,
          isFullRaise: true,
          seat: villain.seat,
          stage: 'river',
          timestamp: base.decisionTimeMs - 1000,
          userId: villain.user_id,
        },
      ];
      const request = {
        ...base,
        player: {
          ...base.player,
          cards: [
            { rank: 'A', suit: 'hearts' },
            { rank: '5', suit: 'diamonds' },
          ],
        },
        gameState: {
          ...gs,
          actionHistory,
          players: gs.players.map((q) =>
            q.user_id === villain.user_id
              ? { ...q, bet: BET, stack: q.stack - BET, totalInvested: q.totalInvested + BET }
              : q
          ),
          pot: gs.pot + BET,
          contestablePot: (gs.contestablePot ?? gs.pot) + BET,
          pots: [{ ...gs.pots![0], amount: gs.pots![0].amount + BET }],
          currentBet: BET,
          toCall: BET,
          lastRaise: BET,
          minRaise: BET,
          minRaiseTo: BET * 2,
          legalActions: ['fold', 'call', 'raise', 'all_in'],
        },
        handJournalContext: captureHorseHandJournalContext(actionHistory),
      } as unknown as FastHorseDecisionRequest;
      return { ...request, decisionKey: buildHorseDecisionKey(request) };
    };
    const installValueBettor = (who: string) => {
      HorseMind.reset();
      HorseMind.importStats([
        {
          user_id: who,
          hands: 400,
          aggr: 150,
          passive: 40,
          postAggr: 150,
          postPassive: 40,
          bigBetSD: 8,
          bigBetSDStrong: 7,
          rAggr: 3,
          rPassive: 6,
        } as never,
      ]);
      for (const size of ['hu', 'short', 'full']) {
        HorseMind.importDurableOpponentProfiles([
          {
            user_id: who,
            variant: 'nlh',
            mode: 'cash',
            size,
            observed_hands: 80,
            initialized: true,
            public_memory_domain: { version: 1, speed: 'table', ante: 'none' },
            counters: counters({
              hands: 80,
              vpip: 0.13,
              pfr: 0.08,
              threeBetOpp: 20,
              threeBet: 0,
              betCheckedToOpp: 40,
              betCheckedTo: 6,
              foldToBetOpp: 30,
              foldToBet: 14,
            }),
          } as never,
        ]);
        HorseMind.importPostReleaseObservations([
          {
            user_id: who,
            variant: 'nlh',
            mode: 'cash',
            size,
            opportunities: { foldToBet: 120, riverCall: 120, foldTo3Bet: 120, betCheckedTo: 120 },
          } as never,
        ]);
      }
    };
    try {
      const base = phase6cFixtureBody<{ snapshot: FastHorseDecisionRequest }>(
        phase6cFixtureRecord(IDS.cashNlhRiver)
      ).snapshot;
      installValueBettor(
        base.gameState.players.find((q) => !q.is_folded && q.user_id !== base.player.user_id)!
          .user_id
      );
      // A live Horse reads the opponent from its own observer memory, learned hand by hand. Here the same read is
      // installed in the process-wide mind and the live decision reads it there; the journal records what the
      // decision read (the read frame) either way, and the replay restores exactly that.
      const { request, record, execution, result } = await liveOriginal(
        IDS.cashNlhRiver,
        SOURCE,
        facingRiverBet,
        shadowAll,
        { runDecisionReadView: (_request, fn) => fn() }
      );
      expect(request.gameState.players.find((q) => q.user_id === villainId)?.bet).toBe(BET);
      expect(result.decision.action).toBe('call');
      HorseMind.reset(); // nothing below may lean on the installed read: only the journal record carries it

      // independent of the row logic: the baseline replays to the call, the option's on arm replays to a fold
      const baseline = await exactReplayHorseDecisionRecord(record, { runningSource: SOURCE });
      expect(baseline.outcome, baseline.firstDifference ?? '').toBe('replayed_exact');
      expect(baseline.replayed?.action).toBe('call');
      const on = await exactReplayHorseDecisionRecord(record, {
        runningSource: SOURCE,
        styleStatesOverride: { ...shadowAll, styleValueBettorNotManiac: 'on' },
      });
      expect(on.replayed?.action).toBe('fold');

      const rerun = await styleShadowRerunRecord(record, { runningSource: SOURCE, execution });
      expect(rerun.status, JSON.stringify(rerun)).toBe('rerun');
      expect(rerun.failedOptions).toEqual([]);
      const [table, hand] = request.fence.split(':');
      expect(rerun.rows).toEqual([
        {
          decision_id: record.eventId,
          turn_key: record.turnKey,
          turn_identity: styleShadowTurnIdentity(request),
          lane: 'fast',
          executed: 't',
          execution_status: 'intended',
          // the Horse's river check is its one earlier betting action on this street
          street_ordinal: 1,
          table_id: table,
          hand_number: Number(hand),
          seat: request.player.seat,
          opt: 'vb',
          street: 'r',
          format: 'cash',
          actual: 'c',
          would_be: 'f',
          price: Number((BET / (request.gameState.pot + BET)).toFixed(6)),
          confidence: null,
          arm: 's',
        },
      ]);
      expect(rerun.rows[0].turn_identity).toMatch(/^[0-9a-f]{64}$/);
      expect(rerun.rows[0].turn_identity).not.toBe(record.turnKey);
      expect(styleShadowRerunCsvLine(rerun.rows[0])).toBe(
        [
          record.eventId,
          record.turnKey,
          styleShadowTurnIdentity(request),
          'fast,t,intended,1',
          table,
          hand,
          request.player.seat,
          'vb,r,cash,c,f',
          rerun.rows[0].price,
          '',
          's',
        ].join(',')
      );
      expect(styleShadowCountedRows(rerun.rows)).toEqual(rerun.rows);

      // the same changed decision, not executed (the turn was abandoned) or with no witness: a row, never counted
      const retired = resignHorseJournalRecord(execution, (body) => {
        body.executionStatus = 'not_executed';
        body.retirementReason = 'turn_abandoned';
      });
      for (const [witness, executed, status] of [
        [retired, 'f', 'not_executed'],
        [null, 'u', 'none'],
      ] as const) {
        const again = await styleShadowRerunRecord(record, {
          runningSource: SOURCE,
          execution: witness,
        });
        expect(again.rows).toHaveLength(1);
        expect([again.rows[0].executed, again.rows[0].execution_status]).toEqual([
          executed,
          status,
        ]);
        expect(styleShadowCountedRows(again.rows)).toEqual([]);
      }
    } finally {
      HorseMind.reset();
    }
  });

  it('names the first differing field when a single input is perturbed', async () => {
    const { record } = await liveOriginal(IDS.cashNlhRiver);
    const scale = JSON.parse(record.body).governorScale as number;
    const perturbed = resignHorseJournalRecord(record, (body) => {
      body.governorScale = scale === 1 ? 0.25 : 1;
    });
    const verdict = await exactReplayHorseDecisionRecord(perturbed, { runningSource: SOURCE });
    expect(verdict.outcome).toBe('replayed_mismatch');
    expect(verdict.replayVerified).toBe(false);
    expect(verdict.firstDifference).toMatch(/^(decision\.|rng_after$|effects)/);

    const rng = resignHorseJournalRecord(record, (body) => {
      body.rngAfter = ((body.rngAfter as number) ^ 0x5a5a5a5a) >>> 0;
    });
    const rngVerdict = await exactReplayHorseDecisionRecord(rng, { runningSource: SOURCE });
    expect(rngVerdict).toMatchObject({
      outcome: 'replayed_mismatch',
      firstDifference: 'rng_after',
    });

    const effects = resignHorseJournalRecord(record, (body) => {
      body.planBinding = { ...(body.planBinding as object), generation: -1 };
    });
    const bindingVerdict = await exactReplayHorseDecisionRecord(effects, { runningSource: SOURCE });
    expect(bindingVerdict).toMatchObject({
      outcome: 'replayed_mismatch',
      firstDifference: 'plan_binding.generation',
    });
  });

  it('marks a record non-replayable by the missing input and never substitutes it', async () => {
    const { record } = await liveOriginal(IDS.cashNlhPreflop);
    const without = (field: string) =>
      resignHorseJournalRecord(record, (body) => {
        delete body[field];
      });
    const outcome = async (r: HorseJournalRecord) =>
      (await exactReplayHorseDecisionRecord(r, { runningSource: SOURCE })).outcome;
    expect(await outcome(without('replayState'))).toBe('non_replayable:replay_state');
    expect(await outcome(without('readFrame'))).toBe('non_replayable:read_frame');
    expect(await outcome(without('rngBefore'))).toBe('non_replayable:rng');
    expect(await outcome(without('governorScale'))).toBe('non_replayable:governor');
    expect(await outcome(without('effects'))).toBe('non_replayable:effects');
    expect(await outcome(without('planBinding'))).toBe('non_replayable:plan_binding');
    // Authority this process cannot hold the way the worker did is a missing
    // input, not a default. Under the owner order (2026-10-26) this process
    // holds Phase 8 as candidate, so a record claiming any other admission is
    // refused by name.
    const claimed = resignHorseJournalRecord(record, (body) => {
      const admission = (body.replayState as { admission: Record<string, string> }).admission;
      admission.phase8Postflop = admission.phase8Postflop === 'candidate' ? 'shadow' : 'candidate';
    });
    expect(await outcome(claimed)).toBe('non_replayable:admission:phase8Postflop');
    // Another JavaScript runtime is not the original artifact: refused by name.
    for (const runtime of [
      {
        node: process.version === 'v22.23.2' ? 'v22.23.1' : 'v22.23.2',
        v8: process.versions.v8,
        arch: process.arch,
      },
      {
        node: process.version,
        v8: process.versions.v8,
        arch: process.arch === 'x64' ? 'arm64' : 'x64',
      },
    ]) {
      const other = resignHorseJournalRecord(record, (body) => {
        (body.replayState as { runtime: unknown }).runtime = runtime;
      });
      const verdict = await exactReplayHorseDecisionRecord(other, { runningSource: SOURCE });
      expect(verdict.outcome).toBe('non_replayable:original_runtime');
      expect(verdict.recordedRuntime).toEqual(runtime);
      expect(verdict.replayed).toBeNull();
    }
    // A v1 state (journaled before the runtime identity) names no runtime.
    const v1 = resignHorseJournalRecord(record, (body) => {
      const state = body.replayState as Record<string, unknown>;
      state.version = HORSE_DECISION_REPLAY_STATE_V1;
      delete state.runtime;
      delete state.corrective;
    });
    expect(await outcome(v1)).toBe('non_replayable:runtime_identity');
    // A record that does not name its source cannot be matched to one.
    const unnamed = makeHorseJournalRecord(
      {
        producerId: record.producerId,
        sequence: record.sequence,
        atMs: record.atMs,
        sourceRelease: null,
        kind: record.kind,
        handKey: record.handKey,
        turnKey: record.turnKey,
      },
      JSON.parse(record.body)
    );
    expect(await outcome(unnamed)).toBe('non_replayable:source_release');
    expect(await outcome({ ...record, body: `${record.body} ` })).toBe('non_replayable:record');
    // Natural records journaled before this capture existed stay non-replayable.
    const legacy = phase6cFixtureRecord(IDS.cashNlhPreflop);
    expect(
      (await exactReplayHorseDecisionRecord(legacy, { runningSource: legacy.sourceRelease! }))
        .outcome
    ).toBe('non_replayable:replay_state');
    const deep = phase6cFixtureRecord(IDS.deepSecondLook);
    expect(
      (await exactReplayHorseDecisionRecord(deep, { runningSource: deep.sourceRelease! })).outcome
    ).toBe('non_replayable:retained_fast_read_view');
    expect(
      (
        await exactReplayHorseDecisionRecord(deep, {
          runningSource: deep.sourceRelease!,
          planReceipt: null,
        })
      ).acceptance.durableEffectReceipt
    ).toBe('no_effects');
  });

  it('refuses an artifact the decision consulted when this process does not hold it', async () => {
    const { record } = await liveOriginal(IDS.tournamentChartOpenJam);
    const chartless = resignHorseJournalRecord(record, (body) => {
      const r = body.readiness as {
        solverStores: { charts: number };
        solverStoreIdentity?: unknown;
      };
      r.solverStores.charts = 240;
      delete r.solverStoreIdentity;
    });
    const verdict = await exactReplayHorseDecisionRecord(chartless, { runningSource: SOURCE });
    expect(verdict.outcome).toMatch(/^non_replayable:artifact:/);
  });

  it('leaves every live path untouched: no plan application, no network, mind and clocks restored', async () => {
    const { record, request } = await liveOriginal(IDS.cashNlhRiver);
    const apply = vi.spyOn(HorseMind, 'applyDecisionEffects');
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    const reads = () =>
      JSON.stringify(HorseMind.snapshotDecisionReads(request.gameState.players, null));
    const before = reads();
    const nowSpy = vi.spyOn(Date, 'now').mockReturnValue(request.decisionTimeMs + 60_000);
    const parked = liveHorsePhase8Safety.disabledReason;
    liveHorsePhase8Safety.disabledReason = 'unrelated_live_state';
    try {
      const verdict = await exactReplayHorseDecisionRecord(record, { runningSource: SOURCE });
      expect(verdict.outcome, verdict.firstDifference ?? '').toBe('replayed_exact');
      expect(liveHorsePhase8Safety.disabledReason).toBe('unrelated_live_state');
      expect(Date.now()).toBeGreaterThan(request.decisionTimeMs);
    } finally {
      liveHorsePhase8Safety.disabledReason = parked;
      nowSpy.mockRestore();
    }
    expect(apply).not.toHaveBeenCalled();
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(reads()).toBe(before);
    const t0 = performance.now();
    await new Promise((r) => setTimeout(r, 5));
    expect(performance.now()).toBeGreaterThan(t0);
  });

  it('joins the durable plan receipt of exactly the issued batch, and nothing else', async () => {
    // A river decision whose record issued one plan effect, with the receipt
    // the worker writes for that batch on the same journal turn.
    const { record } = await liveOriginal(IDS.cashNlhRiver);
    const body = JSON.parse(record.body) as { planBinding: HorsePlanBatchBinding };
    const binding = body.planBinding;
    const handKey = horsePlanContextKey(binding.planContext);
    expect(handKey).not.toBeNull();
    const effects = [
      { type: 'plan', handKey: handKey!, userId: binding.actorId, barrelIntent: true },
    ];
    const issued = resignHorseJournalRecord(record, (b) => {
      b.effects = effects;
    });
    const receiptRecord = (fx: typeof effects, disposition: 'applied' | 'failed') =>
      makeHorseJournalRecord(
        {
          producerId: record.producerId,
          sequence: 3,
          atMs: record.atMs + 2,
          sourceRelease: SOURCE,
          kind: 'plan_receipt',
          handKey: record.handKey,
          turnKey: record.turnKey,
        },
        createHorsePlanEffectReceipt({
          binding,
          effects: fx as never,
          issuedAction: { action: 'bet', amount: 4 },
          acceptance: {
            version: HORSE_PLAN_ACCEPTANCE_VERSION,
            action: 'bet',
            amount: 4,
            witness: { requestId: binding.fastRequestId, decisionKey: binding.decisionKey },
          },
          policy: { graph: null, candidates: [] },
          sourceRelease: SOURCE,
          workerEpoch: randomUUID(),
          disposition,
        })
      );
    const receiptOf = async (planReceipt: unknown) =>
      (await exactReplayHorseDecisionRecord(issued, { runningSource: SOURCE, planReceipt }))
        .acceptance.durableEffectReceipt;
    expect(await receiptOf(receiptRecord(effects, 'applied'))).toBe('applied');
    expect(await receiptOf(receiptRecord(effects, 'failed'))).toBe('failed');
    expect(
      await receiptOf(receiptRecord([{ ...effects[0], barrelIntent: false }], 'applied'))
    ).toBe('other_batch');
    expect(await receiptOf(null)).toBe('absent');
    expect(await receiptOf(undefined)).toBe('no_receipt_source');
    const forged = receiptRecord(effects, 'applied');
    expect(await receiptOf({ ...forged, body: forged.body.replace('applied', 'failed') })).toBe(
      'invalid'
    );
    // A receipt never makes a replay exact: the effects this record claims are
    // not the ones the decision issues, and the comparison says so first.
    const verdict = await exactReplayHorseDecisionRecord(issued, {
      runningSource: SOURCE,
      planReceipt: receiptRecord(effects, 'applied'),
    });
    expect(verdict.outcome).toBe('replayed_mismatch');
    expect(verdict.firstDifference).toMatch(/^effects/);
  });

  it('compares portable values field by field with the action first', () => {
    expect(
      firstHorseReplayDifference({ a: 1, action: 'call' }, { a: 2, action: 'fold' }, 'd')
    ).toBe('d.action');
    expect(firstHorseReplayDifference([1, 2], [1, 2, 3], 'e')).toBe('e.length');
    expect(firstHorseReplayDifference({ x: { y: [1] } }, { x: { y: [1] } }, 'd')).toBeNull();
    expect(firstHorseReplayDifference({ x: 1 }, { x: 1, z: 2 }, 'd')).toBe('d.z');
  });

  it('never compares a wall-clock measurement a receipt records about its own work', () => {
    // 2026-10-16, natural 4c3509e5 records: a live PLO6/PLO8 pack decision
    // replayed field for field except decision.omahaVariantPolicy.equity.analysisMs.
    const original = stableReceipt({
      action: 'bet',
      amount: 28,
      omahaVariantPolicy: {
        mode: 'candidate',
        applied: true,
        reason: 'proposal_selected',
        equity: { analysisMs: 1.37, samples: 96 },
        economics: { analysisMs: 0.41, best: 'bet' },
      },
    });
    const replayed = stableReceipt({
      action: 'bet',
      amount: 28,
      omahaVariantPolicy: {
        mode: 'candidate',
        applied: true,
        reason: 'proposal_selected',
        equity: { analysisMs: 0, samples: 96 },
        economics: { analysisMs: 0, best: 'bet' },
      },
    });
    expect(firstHorseReplayDifference(original, replayed, 'decision')).toBeNull();
    // Everything else in the same receipt is still compared.
    const resampled = stableReceipt({
      action: 'bet',
      amount: 28,
      omahaVariantPolicy: {
        mode: 'candidate',
        applied: true,
        reason: 'proposal_selected',
        equity: { analysisMs: 0, samples: 95 },
        economics: { analysisMs: 0, best: 'bet' },
      },
    });
    expect(firstHorseReplayDifference(original, resampled, 'decision')).toBe(
      'decision.omahaVariantPolicy.equity.samples'
    );
  });
});
