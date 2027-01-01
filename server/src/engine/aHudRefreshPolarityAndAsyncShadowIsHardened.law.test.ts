/**
 * LAW: HUD refresh resilience, shared-memory bet-size polarity & check-raise reads, and off-turn async shadow priority
 * (Wave-4 Builder W4A, PLO-OWNER lead-29, 2026-12-30).
 *
 * Registry: docs/laws.d/server-src-engine-aHudRefreshPolarityAndAsyncShadowIsHardened.md
 * Root cause: docs/horse-root-causes.d/w4a-hud-resilience-polarity-and-shadow-queue.md
 *
 * Guards three connected opponent-memory and shadow-infrastructure invariants end to end:
 *  1. HUD Refresh Resilience (OpponentHudStore.ts):
 *     - Single-flight deduplication coalesces concurrent refreshes for the same opponent onto one PostgREST read.
 *     - Bounded 1-retry with deterministic backoff (zero Math.random) recovers from transient DB pooler contention.
 *     - Stale-while-revalidate preserves valid cached 'ready' profiles on persistent transient refresh failures and
 *       emits soft `opponent_hud_refresh_stale_served_seen` (never matching HORSE_ERROR_FEATURE_TERMS), reserving hard
 *       `opponent_hud_refresh_failed` strictly for uncached or non-transient failures.
 *  2. Bet-Size Polarity & Check-Raise Shared Memory (OpponentHud.ts, OpponentKnowledge.ts, decisionOpponentKnowledge.ts):
 *     - `bigBetShare` (>= 65% pot vs small/medium bets), `foldToBigBet`, and `checkRaiseRate` extract cleanly across
 *       both Hold'em and Omaha (`holdem.cash.*`, `holdem.tournament.*`, `omaha.cash.*`, `omaha.tournament.*`) without
 *       double-counting `bsz` band opportunities or live-session observations.
 *     - When `n === 0`, `decisionOpponentKnowledge` resolves `tier: 'prior'` with the people-anchored prior and leaves
 *       every pre-existing stat ID and `HorseLogic.decide` flag-off decision 100% byte-identical.
 *  3. Zero-structuredClone Read-Only Shadow Isolation & Off-Turn Person-Priority Shadow Queue:
 *     - Hot decision and shadow paths (`pooledPublicProfiles.ts`, `observerReads.ts`, `HorseDecisionReadFrame.ts`)
 *       perform zero `structuredClone` calls while isolating `HorseLogic.decide` from mutating live state.
 *     - Both `styleShadowRedecide` and `optionShadowStage` execute off-turn after `FAST_RESULT` leaves via `setImmediate`,
 *       prioritizing person-seen hands over Horse-only hands in `PostDecisionShadowQueue` and surviving post-answer
 *       `COMMIT_DECISION_EFFECTS` / `STATUS` bookkeeping traffic via frozen `readFrame` decoding.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { drainFires, enableBrainTelemetry } from './BrainTelemetry.js';
import { equityGovernor } from './EquityLoadGovernor.js';
import { restoreFastRandom, saveFastRandom } from './HorseEval.js';
import { HorseLogic } from './HorseLogic.js';
import { HorseMind } from './HorseMind.js';
import { liveHorsePhase8Safety } from './HorsePhase8Safety.js';
import { prepareTournamentFutureHandFacts } from './HorseTournamentFutureHand.js';
import {
  OptionSwitchHolder,
  optionSwitchSourceFromStates,
  type OptionSwitchStates,
} from './HorseOptionSwitch.js';
import type { OptionShadowStageTable } from './HorseOptionShadowStage.js';
import { StyleSwitchHolder } from './HorseStyleSwitch.js';
import {
  POST_DECISION_SHADOW_HORSE_CAPACITY,
  POST_DECISION_SHADOW_PERSON_CAPACITY,
  PostDecisionShadowQueue,
  noteStyleShadowEngaged,
} from './HorseStyleShadow.js';
import {
  HUD_BIG_BET_POT_RATIO,
  buildHudPacket,
  clearDecisionHud,
  installDecisionHud,
} from './opponentHud/OpponentHud.js';
import {
  applyHudHand,
  emptyHudProfile,
  handRecordFromRow,
  type HudFamily,
  type HudHandRecord,
} from './opponentHud/OpponentHudProfile.js';
import {
  OPPONENT_KNOWLEDGE_PEOPLE_PRIORS,
  OPPONENT_KNOWLEDGE_STATS,
  opponentKnowledgePeoplePrior,
} from './opponentKnowledge/OpponentKnowledge.js';
import {
  decisionKnowledgeTiers,
  decisionOpponentKnowledge,
} from './opponentKnowledge/decisionOpponentKnowledge.js';
import {
  HUD_REFRESH_MAX_RETRIES,
  OpponentHudStore,
  hudRefreshRetryDelayMs,
  isTransientHudRefreshError,
  type HudStoredRow,
  type OpponentHudStoreDeps,
} from '../services/OpponentHudStore.js';
import { solverPolicyArtifactStatus } from '../gto/SolverPolicyArtifactLoader.js';
import {
  buildHorseDecisionKey,
  type CommitDecisionEffectsRequest,
  type FastHorseDecisionRequest,
  type FastHorseDecisionResult,
  type HorseDecisionWorkerResponse,
} from './horseDecision/protocol.js';
import { qualifiedReplayAdmissions } from './horseDecision/replay/qualifiedAuthority.js';
import { stableReceipt } from './horseDecision/replay/HorseDecisionReplay.js';
import { currentReplaySolverStores } from './horseDecision/replay/references.js';
import {
  PHASE6C_FIXTURE_IDS as IDS,
  phase6cFixtureBody,
  phase6cFixtureRecord,
} from './horseDecision/replay/fixtures/index.js';
import {
  HorseDecisionWorkerRuntime,
  type HorseDecisionWorkerDependencies,
} from './horseDecision/workerRuntime.js';

const REPO_ROOT = resolve(__dirname, '..', '..', '..');
const T0 = 1_800_000_000_000;
const SEED = 20261230;
const DECISION_TIME_MS = Date.UTC(2099, 0, 1, 0, 0, 30);
const U = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const H = (n: number) => `40000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

/** Mirrors scripts/ops/horse-errors-lib.mjs HORSE_ERROR_FEATURE_TERMS so soft counters never dirty multi-day watches. */
const HARD_ERROR_FEATURE_RE =
  /(_failed|_threw|exception|illegal|alarm|breaker|config_error|self_disabled|execution_fallback)/i;

function fireCount(
  fires: ReadonlyArray<{ readonly feature: string; readonly fires: number }>,
  key: string
): number {
  return fires.find((f) => f.feature === key)?.fires ?? 0;
}

type ActionTuple = [stage: string, seat: number, action: string, amount: number];

function buildHandRow(
  id: number,
  variant: 'plo5' | 'plo4' | 'nlh',
  acts: ActionTuple[]
): Record<string, unknown> {
  return {
    id: H(id),
    created_at: new Date(T0 + id * 1_000).toISOString(),
    game_variant: variant,
    tournament_id: null,
    big_blind: 2,
    button_seat: 2,
    players: [
      { seat: 1, userId: U(1), stack: 1_000 },
      { seat: 2, userId: U(2), stack: 1_000 },
    ],
    actions: acts.map(([stage, seat, action, amount], idx) => ({
      seat,
      userId: U(seat),
      stage,
      action,
      amount,
      timestamp: T0 + id * 1_000 + idx * 10,
    })),
    community_cards: ['Ah', '7d', '2c', 'Kd', '9s'],
    showdown: [],
    winners: [{ userId: U(1), amount: 40 }],
  };
}

function buildFlopPot40Hand(
  id: number,
  variant: 'plo5' | 'plo4' | 'nlh',
  flopActs: ActionTuple[]
): Record<string, unknown> {
  return buildHandRow(id, variant, [
    ['preflop', 2, 'sb', 1],
    ['preflop', 1, 'bb', 2],
    ['preflop', 2, 'raise', 20],
    ['preflop', 1, 'call', 18],
    ...flopActs,
  ]);
}

const plo4BaseSnapshot = (): FastHorseDecisionRequest =>
  phase6cFixtureBody<{ snapshot: FastHorseDecisionRequest }>(
    phase6cFixtureRecord(IDS.cashPlo4Preflop)
  ).snapshot;

function makeFastFixtureRequest(
  requestId: number,
  personSeated: boolean
): FastHorseDecisionRequest {
  const s = JSON.parse(JSON.stringify(plo4BaseSnapshot())) as FastHorseDecisionRequest;
  const gs = s.gameState as unknown as {
    players: Array<{ user_id?: string; is_horse?: boolean }>;
  };
  for (const p of gs.players) {
    if (p.user_id !== s.player.user_id) p.is_horse = !personSeated;
  }
  const req = {
    ...s,
    requestId,
    fence: `${s.fence}-w4a-${requestId}`,
    decisionTimeMs: DECISION_TIME_MS + requestId * 1_000,
  } as FastHorseDecisionRequest;
  return { ...req, decisionKey: buildHorseDecisionKey(req) };
}

const workerReadiness = () => {
  const { identity, charts, postflop, postflopV31, postflopV31Dataset } =
    currentReplaySolverStores();
  return {
    solverStores: { charts, postflop, postflopV31, postflopV31Dataset },
    solverStoreIdentity: identity,
    solverPolicyArtifact: solverPolicyArtifactStatus(),
    governor: equityGovernor.snapshot(),
  };
};

afterEach(() => {
  clearDecisionHud();
  HorseMind.setDecisionScope(null);
  HorseMind.reset();
  drainFires();
});

describe('LAW 1: HUD refresh resilience (single-flight, deterministic retry, stale-while-revalidate)', () => {
  it('catches pre-fix stampede/hard-error failure mode and proves single-flight, 1-retry recovery, stale-while-revalidate, and genuine uncached error reporting', async () => {
    enableBrainTelemetry();
    drainFires();

    // Pre-fix failure check: `opponent_hud_refresh_failed` matches HARD_ERROR_FEATURE_RE, whereas soft counters do not.
    expect(HARD_ERROR_FEATURE_RE.test('opponent_hud_refresh_failed')).toBe(true);
    expect(HARD_ERROR_FEATURE_RE.test('opponent_hud_refresh_coalesced_seen')).toBe(false);
    expect(HARD_ERROR_FEATURE_RE.test('opponent_hud_refresh_retry_seen')).toBe(false);
    expect(HARD_ERROR_FEATURE_RE.test('opponent_hud_refresh_stale_served_seen')).toBe(false);

    // Deterministic backoff uses zero randomness: identical inputs always produce identical bounded ms in [40, 89].
    expect(hudRefreshRetryDelayMs(1, 20)).toBe(hudRefreshRetryDelayMs(1, 20));
    expect(hudRefreshRetryDelayMs(1, 20)).toBeGreaterThanOrEqual(40);
    expect(hudRefreshRetryDelayMs(1, 20)).toBeLessThan(90);

    let now = T0;
    const stored = new Map<string, HudStoredRow>();
    stored.set('plo5|*', {
      user_id: '*',
      family: 'plo5',
      version: 1,
      hands: 0,
      wm_ms: T0,
      profile: { family: {}, stakes: {} },
    });
    const seedProfile = (uIdx: number, handsCount: number, rev = 1): HudStoredRow => {
      const p = emptyHudProfile(U(uIdx), 'plo5');
      for (let i = 1; i <= handsCount; i++) {
        applyHudHand(
          p,
          handRecordFromRow(
            buildFlopPot40Hand(uIdx * 100 + i, 'plo5', [
              ['flop', 1, 'bet', 30],
              ['flop', 2, 'fold', 0],
            ])
          ) as HudHandRecord
        );
      }
      return {
        user_id: U(uIdx),
        family: 'plo5',
        version: p.v,
        hands: p.hands,
        wm_ms: p.wm,
        rev,
        profile: structuredClone(p),
      };
    };
    stored.set(`plo5|${U(1)}`, seedProfile(1, 3, 1));
    stored.set(`plo5|${U(2)}`, seedProfile(2, 4, 1));

    let readCount = 0;
    let gatePromise: Promise<void> | null = null;
    let transientFails = 0;
    let fatalErr: Error | null = null;
    const retrySleeps: number[] = [];

    const deps: OpponentHudStoreDeps & { tick: (ms: number) => void } = {
      handsPage: undefined,
      now: () => now,
      tick: (ms: number) => {
        now += ms;
      },
      sleep: async (ms: number) => {
        retrySleeps.push(ms);
      },
      read: async (ids: readonly string[], family: HudFamily) => {
        readCount += 1;
        if (gatePromise && !ids.includes('*')) await gatePromise;
        if (!ids.includes('*')) {
          if (fatalErr) throw fatalErr;
          if (transientFails > 0) {
            transientFails -= 1;
            throw new Error('opponent hud read failed (code 57014, http 504): statement timeout');
          }
        }
        const out: HudStoredRow[] = [];
        for (const id of ids) {
          const r = stored.get(`${family}|${id}`);
          if (r) out.push({ ...r, profile: structuredClone(r.profile) });
        }
        return out;
      },
      recent: async () => [...stored.values()],
      upsert: async () => [],
    };

    const store = new OpponentHudStore(deps);
    store.setArmed(true);
    await new Promise((r) => setTimeout(r, 0));
    await store.warmAndAwait('plo5', [U(1), U(2)], 100, 'sit');
    expect(store.ready(U(1), 'plo5')).toBe(true);
    expect(store.ready(U(2), 'plo5')).toBe(true);
    drainFires();

    // (a) Single-flight deduplication: 4 concurrent refreshes for U(1)/U(2) coalesce into 1 read.
    readCount = 0;
    let release!: () => void;
    gatePromise = new Promise<void>((r) => {
      release = r;
    });
    stored.set(`plo5|${U(1)}`, seedProfile(1, 5, 2));
    const concurrent = [
      store.refresh('plo5', [U(1), U(2)]),
      store.refresh('plo5', [U(1)]),
      store.refresh('plo5', [U(2)]),
      store.refresh('plo5', [U(1), U(2)]),
    ];
    release();
    await Promise.all(concurrent);
    gatePromise = null;
    expect(readCount).toBe(1);
    expect(store.profile(U(1), 'plo5')?.hands).toBe(5);
    const f1 = drainFires();
    expect(fireCount(f1, 'opponent_hud_refresh_coalesced_seen')).toBe(4);
    expect(fireCount(f1, 'opponent_hud_refresh_failed')).toBe(0);

    // (b) Bounded 1-retry recovery on transient timeout/pooler error.
    readCount = 0;
    retrySleeps.length = 0;
    transientFails = 1;
    stored.set(`plo5|${U(2)}`, seedProfile(2, 6, 2));
    await store.refresh('plo5', [U(2)]);
    expect(readCount).toBe(2);
    expect(retrySleeps).toEqual([hudRefreshRetryDelayMs(1, 1)]);
    expect(store.profile(U(2), 'plo5')?.hands).toBe(6);
    const f2 = drainFires();
    expect(fireCount(f2, 'opponent_hud_refresh_retry_seen')).toBe(1);
    expect(fireCount(f2, 'opponent_hud_refresh_failed')).toBe(0);

    // (c) Stale-while-revalidate fallback: persistent transient failure on warm cached opponent preserves last known good
    // profile and emits ONLY soft `opponent_hud_refresh_stale_served_seen` (zero `opponent_hud_refresh_failed`).
    readCount = 0;
    transientFails = 10;
    await store.refresh('plo5', [U(1)]);
    expect(readCount).toBe(1 + HUD_REFRESH_MAX_RETRIES);
    expect(store.ready(U(1), 'plo5')).toBe(true);
    expect(store.profile(U(1), 'plo5')?.hands).toBe(5);
    const f3 = drainFires();
    expect(fireCount(f3, 'opponent_hud_refresh_stale_served_seen')).toBe(1);
    expect(fireCount(f3, 'opponent_hud_refresh_failed')).toBe(0);

    // Genuine uncached refresh failure STILL emits hard `opponent_hud_refresh_failed`.
    readCount = 0;
    transientFails = 10;
    await store.refresh('plo5', [U(77)]);
    expect(readCount).toBe(1 + HUD_REFRESH_MAX_RETRIES);
    const f4 = drainFires();
    expect(fireCount(f4, 'opponent_hud_refresh_failed')).toBe(1);
    expect(fireCount(f4, 'opponent_hud_refresh_stale_served_seen')).toBe(0);

    // Non-transient SQL error fails closed without retry and emits `opponent_hud_refresh_failed`.
    readCount = 0;
    transientFails = 0;
    fatalErr = new Error('opponent hud read failed (code 42703, http 400): column does not exist');
    expect(isTransientHudRefreshError(fatalErr)).toBe(false);
    await store.refresh('plo5', [U(1)]);
    expect(readCount).toBe(1);
    expect(fireCount(drainFires(), 'opponent_hud_refresh_failed')).toBe(1);
    store.stop();
  });
});

describe('LAW 2: Bet-size polarity (bigBetShare >= 65% pot, foldToBigBet) and checkRaiseRate in shared memory', () => {
  it('resolves people-anchored priors at n === 0 across Holdem and Omaha, extracts real hand polarity without double-counting, and leaves existing stats and HorseLogic.decide byte-identical', () => {
    expect(HUD_BIG_BET_POT_RATIO).toBe(0.65);

    const newStatIds = [
      'holdem.cash.bigBetShare',
      'holdem.cash.foldToBigBet',
      'holdem.cash.checkRaiseRate',
      'holdem.tournament.bigBetShare',
      'holdem.tournament.foldToBigBet',
      'holdem.tournament.checkRaiseRate',
      'omaha.cash.bigBetShare',
      'omaha.cash.foldToBigBet',
      'omaha.cash.checkRaiseRate',
      'omaha.tournament.bigBetShare',
      'omaha.tournament.foldToBigBet',
      'omaha.tournament.checkRaiseRate',
    ] as const;

    for (const id of newStatIds) {
      expect(OPPONENT_KNOWLEDGE_STATS[id]).toBeDefined();
      const prior = OPPONENT_KNOWLEDGE_PEOPLE_PRIORS[id];
      expect(opponentKnowledgePeoplePrior(id)).toBe(prior);
      const cold = decisionOpponentKnowledge(U(1), id, { atMs: T0 })!;
      expect(cold.tier).toBe('prior');
      expect(cold.n).toBe(0);
      expect(cold.p).toBeCloseTo(prior, 12);
    }

    for (const [family, prefix] of [
      ['plo5', 'omaha.cash'],
      ['nlh', 'holdem.cash'],
    ] as const) {
      const profile = emptyHudProfile(U(1), family);
      const hands = [
        buildFlopPot40Hand(1, family, [
          ['flop', 2, 'check', 0],
          ['flop', 1, 'bet', 26], // 65% pot >= 65%
          ['flop', 2, 'fold', 0],
        ]),
        buildFlopPot40Hand(2, family, [
          ['flop', 1, 'bet', 14], // 35% pot < 65%
          ['flop', 2, 'fold', 0],
        ]),
        buildFlopPot40Hand(3, family, [
          ['flop', 1, 'check', 0],
          ['flop', 2, 'bet', 36], // 90% pot big bet faced -> check-raise
          ['flop', 1, 'raise', 120],
          ['flop', 2, 'fold', 0],
        ]),
        buildFlopPot40Hand(4, family, [
          ['flop', 1, 'check', 0],
          ['flop', 2, 'bet', 36], // 90% pot big bet faced -> fold
          ['flop', 1, 'fold', 0],
        ]),
      ];
      for (const h of hands) applyHudHand(profile, handRecordFromRow(h) as HudHandRecord);

      const laterMs = T0 + 5 * 3_600_000;
      installDecisionHud(buildHudPacket(family, [profile], {}, laterMs, 'flop'));

      // 3 postflop wagers by seat 1: 26/40 (65% >= 65%), 14/40 (35% < 65%), and pot check-raise 120 -> [3, 2], never [12, 2]!
      const bigTiers = decisionKnowledgeTiers(U(1), 'bigBetShare', laterMs);
      expect(bigTiers.tiers.lifetime).toEqual([3, 2]);

      const foldBigRead = decisionOpponentKnowledge(U(1), `${prefix}.foldToBigBet`, {
        atMs: laterMs,
      })!;
      expect(foldBigRead.lifetimeLayer).toBe('raw');
      expect(foldBigRead.held.lifetime).toBe(2);
      expect(foldBigRead.n).toBe(2);
      // Once sample exceeds k (e.g. 30 big-bet observations), dominant weight shifts `tier` to `'lifetime'`.
      const deepFoldBig = decisionOpponentKnowledge(U(1), `${prefix}.foldToBigBet`, {
        atMs: laterMs,
        platform: [30, 24],
      })!;
      expect(deepFoldBig.tier).toBe('lifetime');
      expect(deepFoldBig.p).toBeGreaterThan(0.6);

      // Within live session window (T0 + 30_000), foldToBigBet shifts into `now` with zero double-counting in `lifetime`.
      const liveFoldBig = decisionOpponentKnowledge(U(1), `${prefix}.foldToBigBet`, {
        atMs: T0 + 30_000,
      })!;
      expect(liveFoldBig.held.now).toBe(2);
      expect(liveFoldBig.held.lifetime).toBe(0);

      const xrRead = decisionOpponentKnowledge(U(1), `${prefix}.checkRaiseRate`, {
        atMs: laterMs,
      })!;
      expect(xrRead.held.lifetime).toBeCloseTo(2, 1);

      // Exact 60% (< 65%) vs 65% (>= 65%) single-bet disambiguation via stabsz in b08:
      const p60 = emptyHudProfile(U(2), family);
      applyHudHand(
        p60,
        handRecordFromRow(
          buildFlopPot40Hand(20, family, [
            ['flop', 1, 'check', 0],
            ['flop', 2, 'bet', 24], // 24 / 40 = 60% pot (< 65%)
            ['flop', 1, 'fold', 0],
          ])
        ) as HudHandRecord
      );
      installDecisionHud(buildHudPacket(family, [p60], {}, laterMs, 'flop'));
      expect(decisionKnowledgeTiers(U(2), 'bigBetShare', laterMs).tiers.lifetime).toEqual([1, 0]);

      const p65 = emptyHudProfile(U(2), family);
      applyHudHand(
        p65,
        handRecordFromRow(
          buildFlopPot40Hand(21, family, [
            ['flop', 1, 'check', 0],
            ['flop', 2, 'bet', 26], // 26 / 40 = 65% pot (>= 65%)
            ['flop', 1, 'fold', 0],
          ])
        ) as HudHandRecord
      );
      installDecisionHud(buildHudPacket(family, [p65], {}, laterMs, 'flop'));
      expect(decisionKnowledgeTiers(U(2), 'bigBetShare', laterMs).tiers.lifetime).toEqual([1, 1]);
    }

    // Real HorseLogic.decide output on canonical PLO4 snapshot is 100% byte-identical with cold vs absent new stats.
    clearDecisionHud();
    const snap = makeFastFixtureRequest(1, true);
    restoreFastRandom(SEED);
    const baselineDecision = HorseLogic.decide(snap.player, snap.gameState, snap.style, snap.mods, {
      telemetry: false,
      observeMind: false,
    });
    const coldProfiles = snap.gameState.players
      .filter((p) => p.user_id !== snap.player.user_id)
      .map((p) => emptyHudProfile(p.user_id, 'plo4'));
    installDecisionHud(buildHudPacket('plo4', coldProfiles, {}, DECISION_TIME_MS, 'preflop'));
    restoreFastRandom(SEED);
    const withColdPacketDecision = HorseLogic.decide(
      snap.player,
      snap.gameState,
      snap.style,
      snap.mods,
      { telemetry: false, observeMind: false }
    );
    expect(stableReceipt(withColdPacketDecision)).toEqual(stableReceipt(baselineDecision));
  });
});

describe('LAW 3: Zero-structuredClone hot shadow paths and off-turn person-priority async shadow dispatch', () => {
  it('bans hot-path structuredClone regressions in observer/profile/read-frame modules', () => {
    const hotFiles = [
      'server/src/engine/horseDecision/pooledPublicProfiles.ts',
      'server/src/engine/horseDecision/observerReads.ts',
      'server/src/engine/HorseDecisionReadFrame.ts',
    ];
    for (const rel of hotFiles) {
      const src = readFileSync(resolve(REPO_ROOT, rel), 'utf8')
        .replace(/\/\*[\s\S]*?\*\//g, '')
        .replace(/\/\/.*$/gm, '');
      expect(src, `${rel} must not call structuredClone on hot decision/shadow paths`).not.toMatch(
        /\bstructuredClone\s*\(/
      );
    }
  });

  it('PostDecisionShadowQueue prioritizes person-seen hands ahead of Horse-only hands and never evicts a person hand for a Horse hand', () => {
    const q = new PostDecisionShadowQueue<{
      id: string;
      personDealt: boolean;
      eligible?: boolean;
    }>(3, 2);
    expect(POST_DECISION_SHADOW_PERSON_CAPACITY).toBeGreaterThanOrEqual(16);
    expect(POST_DECISION_SHADOW_HORSE_CAPACITY).toBeGreaterThanOrEqual(2);

    q.enqueue({ id: 'h1', personDealt: false });
    q.enqueue({ id: 'h2', personDealt: false });
    const evHorse = q.enqueue({ id: 'h3', personDealt: false });
    expect(evHorse.evicted?.id).toBe('h1');

    q.enqueue({ id: 'p1', personDealt: true });
    q.enqueue({ id: 'p2', personDealt: true });

    expect(q.drainAll().map((x) => x.id)).toEqual(['p1', 'p2', 'h2', 'h3']);
  });

  it('executes both styleShadowRedecide and optionShadowStage off-turn after FAST_RESULT and preserves person-hand shadow evaluations across post-answer COMMIT_DECISION_EFFECTS traffic', async () => {
    HorseMind.reset();
    restoreFastRandom(SEED);

    const events: string[] = [];
    const features: string[] = [];
    const stagedOrder: number[] = [];
    const messages: HorseDecisionWorkerResponse[] = [];

    const STAGED_OPT = 'omahaTurnRiverRaiseIsPriced';
    const states: OptionSwitchStates = { [STAGED_OPT]: 'shadow' };
    const stageTable: OptionShadowStageTable = {
      [STAGED_OPT]: { games: [4, 5] },
    };

    const deps: HorseDecisionWorkerDependencies = {
      ...qualifiedReplayAdmissions,
      journalEnabled: () => false,
      async startServices() {
        prepareTournamentFutureHandFacts();
        return workerReadiness();
      },
      async stopServices() {},
      decide: ((player, gameState, style, mods, opts) => {
        const o = (opts ?? {}) as Record<string, unknown>;
        const isCounterfactual = o[STAGED_OPT] === true || o.styleFoldBluff === true;
        events.push(isCounterfactual ? 'shadow_decide' : 'live_decide');
        if (
          Array.isArray(o.styleShadow) &&
          (o.styleShadow as string[]).includes('styleFoldBluff')
        ) {
          noteStyleShadowEngaged('styleFoldBluff', 0.6);
        }
        const res = HorseLogic.decide(player, gameState, style, mods, opts);
        return isCounterfactual && res.action !== 'fold'
          ? { ...res, action: 'fold', amount: 0 }
          : res;
      }) as HorseDecisionWorkerDependencies['decide'],
      decideDiscard: HorseLogic.decideDiscard.bind(HorseLogic),
      captureDecisionEffects: (fn) => HorseMind.captureDecisionEffects(fn),
      applyDecisionEffects: () => {},
      saveRng: saveFastRandom,
      restoreRng: restoreFastRandom,
      governorScale: () => equityGovernor.current(),
      atGovernorScale: (fn) => equityGovernor.withDecisionScale(fn),
      workerReadiness,
      phase8SafetyDisabledReason: () => liveHorsePhase8Safety.disabledReason,
      observeCompletedHand: () => {},
      noteDecision: () => {},
      noteFeature: (k: string) => {
        features.push(k);
      },
      onStagedOptionShadowReceipt: ((req: { requestId: number }) => {
        stagedOrder.push(req.requestId);
      }) as never,
      now: () => 1_000,
      optionSwitch: new OptionSwitchHolder(optionSwitchSourceFromStates(states), () => {}),
      optionShadowStage: stageTable,
      optionShadowPerMinute: 100,
      styleSwitch: new StyleSwitchHolder(
        (nowMs) => ({
          kind: 'present',
          receivedAtMs: nowMs,
          raw: { version: 1, options: { styleFoldBluff: 'shadow' } },
        }),
        () => {}
      ),
    };

    const runtime = new HorseDecisionWorkerRuntime((msg) => {
      messages.push(msg);
      events.push(
        `send:${msg.type}:${'requestId' in msg && msg.requestId !== null ? msg.requestId : 'none'}`
      );
      // Simulate client.ts immediately posting COMMIT_DECISION_EFFECTS upon receiving FAST_RESULT!
      // Before W4A, this immediate post-answer bookkeeping message incremented pendingRequestIds & laneJobs and
      // caused human-hand staged shadow evaluations to be dropped as `option_shadow_skipped_backlog_person_seen`!
      if (msg.type === 'FAST_RESULT') {
        const fast = msg as FastHorseDecisionResult;
        if (fast.planBinding) {
          const commitMsg: CommitDecisionEffectsRequest = {
            type: 'COMMIT_DECISION_EFFECTS',
            requestId: fast.requestId + 100,
            generation: fast.generation,
            fence: fast.fence,
            planBinding: fast.planBinding,
            effects: fast.effects ?? [],
            acceptance: {
              action: fast.decision.action,
              amount: fast.decision.amount ?? null,
            } as never,
          };
          runtime.receive(commitMsg);
        }
      }
    }, deps);

    await runtime.start();
    events.length = 0;

    // 1. Person-seen hand with immediate post-FAST_RESULT COMMIT_DECISION_EFFECTS traffic:
    //    FAST_RESULT is sent BEFORE any shadow_decide runs (~0 ms added to live turn), AND the person-hand staged
    //    shadow evaluation survives COMMIT_DECISION_EFFECTS via its frozen readFrame with 0 backlog skips!
    const reqPerson = makeFastFixtureRequest(1, true);
    runtime.receive(reqPerson);
    await runtime.drain();

    const fastIdx = events.indexOf('send:FAST_RESULT:1');
    const firstShadowIdx = events.indexOf('shadow_decide');
    expect(fastIdx).toBeGreaterThanOrEqual(0);
    expect(firstShadowIdx).toBeGreaterThan(fastIdx);
    expect(stagedOrder).toEqual([1]);
    expect(features.filter((k) => k === 'option_shadow_skipped_backlog_person_seen')).toHaveLength(
      0
    );
    expect(
      features.some(
        (k) =>
          k === `option_shadow_${STAGED_OPT}_changed_person_seen` ||
          k === `option_shadow_${STAGED_OPT}_same_person_seen`
      )
    ).toBe(true);
    expect(
      features.some((k) => k.startsWith('style_shadow.') || k === 'style_shadow_unchanged_seen')
    ).toBe(true);

    // 2. Subsequent Horse-only and person-seen turns continue draining cleanly without residual queue accumulation.
    stagedOrder.length = 0;
    runtime.receive(makeFastFixtureRequest(2, false));
    await runtime.drain();
    runtime.receive(makeFastFixtureRequest(3, true));
    await runtime.drain();
    expect(stagedOrder).toEqual([2, 3]);
  });
});
