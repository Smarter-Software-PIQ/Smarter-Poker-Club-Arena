/**
 * THE EVERY-HAND BOOT RECORD THROUGH THE WORKER (omahaBettorRecordCoversRaisesAndEveryHand, PLO lead-20 worker
 * plo-horsebettor 2026-12-13; bar B6f). Through the production HorseDecisionWorkerRuntime with the page read stubbed:
 *  - off: nothing is read or loaded;
 *  - the first decision that names the option on starts ONE load per game, each on its own chain, over the boot read's
 *    own window (its start, its start + 72 h], newest first in keyset pages; each game commits on its own;
 *  - with one game's read hung (never answers) or failed, the other game's layer is committed;
 *  - a decision before any commit answers (on the recent store): the read never waits.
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
  omahaBetReadEveryHandReady,
  omahaBetReadEveryHandWindow,
  omahaBetReadReset,
  omahaBetReadWithEveryHand,
  omahaOwnRecordKeyOf,
  omahaOwnRecordOf,
} from '../HorseOmahaBetRead.js';
import { holdemBetReadReset } from '../HorseHoldemBetRead.js';
import { potFraction } from '../HorseRecordKey.js';
import {
  BETTOR_RECORD_EVERY_HAND_PAGE_ROWS,
  bettorRecordEveryHandOf,
  type BettorRecordEveryHandRow,
} from '../HorseBettorRecordEveryHand.js';

const H = 3_600_000;
const NOW = Date.UTC(2026, 11, 13, 12);
const BOOT_SINCE = NOW - 73 * H; // the boot read started an hour ago: its window is (NOW - 73 h, NOW - 1 h]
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
const OTHER = '30000000-0000-4000-8000-0000000000bb';
const uuid = (n: number): string => `50000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
/** A page row: the villain bets the turn (two thirds pot), is called, bets the river and shows top set. */
function row(n: number, atMs: number): BettorRecordEveryHandRow {
  return {
    id: uuid(n),
    created_at: new Date(atMs).toISOString(),
    table_id: `tbl-${n % 3}`,
    hand_number: 9000 + n,
    public_memory_domain: null,
    // the stored forms: the board as text, revealed holdings as cards
    community_cards: ['Khearts', 'Qspades', '8diamonds', '7clubs', '3hearts'],
    showdown: [
      { user_id: VILLAIN, mucked: false },
      { user_id: OTHER, mucked: false },
    ],
    hole_cards: {
      [VILLAIN]: [
        { rank: 'K', suit: 'diamonds' },
        { rank: 'K', suit: 'clubs' },
        { rank: 'A', suit: 'spades' },
        { rank: '4', suit: 'diamonds' },
      ],
      [OTHER]: [
        { rank: '2', suit: 'clubs' },
        { rank: '3', suit: 'diamonds' },
        { rank: '4', suit: 'hearts' },
        { rank: '5', suit: 'spades' },
      ],
    },
    seats: { '1': VILLAIN, '2': OTHER },
    actions: [
      [1, 'raise', 6, 'preflop', 'horse_policy', 3, 2],
      [2, 'call', 4, 'preflop', 'horse_policy', 9, 4],
      [2, 'check', 0, 'flop', 'horse_policy', 12, 0],
      [1, 'check', 0, 'flop', 'horse_policy', 12, 0],
      [2, 'check', 0, 'turn', 'horse_policy', 12, 0],
      [1, 'bet', 8, 'turn', 'horse_policy', 12, 0],
      [2, 'call', 8, 'turn', 'horse_policy', 20, 8],
      [2, 'check', 0, 'river', 'horse_policy', 28, 0],
      [1, 'bet', 18, 'river', 'horse_policy', 28, 0],
      [2, 'call', 18, 'river', 'horse_policy', 46, 18],
    ],
  };
}

interface Run {
  messages: HorseDecisionWorkerResponse[];
  features: string[];
  reads: Array<[string, number, number, string | null, number | undefined]>;
}
async function run(
  steps: FastHorseDecisionRequest[],
  stored: Record<string, BettorRecordEveryHandRow[]> | null,
  hang: ReadonlySet<string> = new Set(),
  fail: ReadonlySet<string> = new Set()
): Promise<Run> {
  HorseMind.reset();
  omahaBetReadReset();
  holdemBetReadReset();
  restoreFastRandom(20261213);
  const out: Run = { messages: [], features: [], reads: [] };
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
    noteDecision: () => {},
    noteFeature: (k: string) => out.features.push(k),
    now: () => performance.now(),
    wallClockMs: () => NOW,
    ownRecordThroughMs: () => BOOT_SINCE,
    readBettorRecordEveryHandPage: async (game, since, through, before, limit) => {
      out.reads.push([game, since, through, before ? before.id : null, limit]);
      if (hang.has(game)) return new Promise<never>(() => {});
      if (fail.has(game) || stored === null) return null;
      const want = limit ?? BETTOR_RECORD_EVERY_HAND_PAGE_ROWS;
      return (stored[game] ?? [])
        .filter((r) => Date.parse(r.created_at) > since && Date.parse(r.created_at) <= through)
        .sort((a, b) => (a.created_at < b.created_at ? 1 : a.created_at > b.created_at ? -1 : 0))
        .filter((r) => !before || r.created_at < before.createdAt)
        .slice(0, want);
    },
  };
  enableBrainTelemetry();
  const runtime = new HorseDecisionWorkerRuntime((m) => out.messages.push(m), deps);
  await runtime.start();
  for (const s of steps) {
    runtime.receive(s as never);
    await runtime.drain();
    // the load finishes off the decision path: let its promises and lane steps settle
    for (let k = 0; k < 40; k++) {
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
/** PLO4: 1,030 hands inside the boot window (two pages), 3 before it, 2 after it; PLO5: 4 inside. */
const rows = (): Record<string, BettorRecordEveryHandRow[]> => ({
  plo4: [
    ...Array.from({ length: 1030 }, (_, i) => row(i, NOW - 2 * H - i * 60_000)),
    ...Array.from({ length: 3 }, (_, i) => row(2000 + i, NOW - 74 * H - i)),
    ...Array.from({ length: 2 }, (_, i) => row(3000 + i, NOW - 30 * 60_000 - i)),
  ],
  plo5: Array.from({ length: 4 }, (_, i) => row(5000 + i, NOW - 5 * H - i * 60_000)),
});
const ON = { omahaBettorRecordCoversRaisesAndEveryHand: true };
const shownTurnBets = (game: 'plo4' | 'plo5'): number =>
  omahaBetReadWithEveryHand(true, game, () =>
    omahaOwnRecordOf(
      VILLAIN,
      omahaOwnRecordKeyOf({
        game,
        street: 'turn',
        size: potFraction(0.66),
        line: 'any',
        countsHidden: false,
      })
    )
  )?.shown ?? 0;

afterEach(() => {
  omahaBetReadReset();
  holdemBetReadReset();
});

describe('the every-hand boot record through the worker', () => {
  it('a page row becomes the hand the boot read would build', () => {
    const h = bettorRecordEveryHandOf(row(7, NOW - H), 'plo4')!;
    expect(h).toMatchObject({
      handKey: 'tbl-1:9007',
      variant: 'plo4',
      mode: 'cash',
      handTimestampMs: NOW - H,
      boardCount: 1,
    });
    expect(h.actions[5]).toEqual({
      userId: VILLAIN,
      action: 'bet',
      amount: 8,
      stage: 'turn',
      origin: 'horse_policy',
      publicNode: { pot: 12, toCall: 0 },
    });
    expect(bettorRecordEveryHandOf({ ...row(7, NOW), id: 'not-a-uuid' }, 'plo4')).toBeNull();
    expect(bettorRecordEveryHandOf({ ...row(7, NOW), actions: null }, 'plo4')).toBeNull();
  });

  it('off: nothing is read or loaded', async () => {
    const r = await run([plo4Request()], rows());
    expect(r.reads).toEqual([]);
    expect(omahaBetReadEveryHandWindow()).toBeNull();
    expect(r.features.filter((k) => k.startsWith('omaha_bettor_record'))).toEqual([]);
    expect(fasts(r)).toHaveLength(1);
  });

  it('on: one load per game over the boot window, newest first in pages; each game commits', async () => {
    const r = await run([plo4Request(ON), plo4Request(ON, 2)], rows());
    const through = BOOT_SINCE + 72 * H;
    // PLO4: a full page then the rest from the keyset cursor; PLO5: one page. The second decision starts no new load.
    expect(r.reads.filter((x) => x[0] === 'plo4').map((x) => [x[1], x[2], x[3] !== null])).toEqual([
      [BOOT_SINCE, through, false],
      [BOOT_SINCE, through, true],
    ]);
    expect(r.reads.filter((x) => x[0] === 'plo5')).toHaveLength(1);
    expect(omahaBetReadEveryHandReady('plo4')).toBe(true);
    expect(omahaBetReadEveryHandReady('plo5')).toBe(true);
    // only the boot window's hands: 1,030 + 4 (the hands before it and after it are not the layer's)
    expect(omahaBetReadEveryHandWindow()).toMatchObject({ hands: 1034, throughMs: through });
    expect(shownTurnBets('plo4')).toBe(1030);
    expect(shownTurnBets('plo5')).toBe(4);
    expect(r.features).toContain('omaha_bettor_record_every_hand_loaded_plo4_seen');
    expect(r.features).toContain('omaha_bettor_record_every_hand_loaded_plo5_seen');
    expect(fasts(r)).toHaveLength(2);
  }, 120_000);

  for (const [mode, game, other] of [
    ['hung', 'plo5', 'plo4'],
    ['hung', 'plo4', 'plo5'],
    ['failed', 'plo5', 'plo4'],
  ] as const)
    it(`a ${mode} ${game} read leaves the ${other} layer committed and every decision answered`, async () => {
      const r = await run(
        [plo4Request(ON), plo4Request(ON, 2)],
        rows(),
        mode === 'hung' ? new Set([game]) : new Set(),
        mode === 'failed' ? new Set([game]) : new Set()
      );
      expect(omahaBetReadEveryHandReady(other)).toBe(true);
      expect(omahaBetReadEveryHandReady(game)).toBe(false);
      expect(fasts(r)).toHaveLength(2);
      if (mode === 'failed')
        expect(r.features).toContain(`omaha_bettor_record_every_hand_failed_${game}_seen`);
    }, 120_000);

  it('a decision before any commit answers on the recent store (the read never waits)', async () => {
    const r = await run([plo4Request(ON)], rows(), new Set(['plo4', 'plo5']));
    expect(fasts(r)).toHaveLength(1);
    expect(omahaBetReadEveryHandReady('plo4')).toBe(false);
    expect(omahaBetReadEveryHandReady('plo5')).toBe(false);
  });
});
