/**
 * LAW: with nothing to call, the replay decides from what the live worker held (checkgap24, 2026-12-22).
 *
 * The live worker loads the solver open-node store before it takes a decision; the replay's was empty, so a heads-up
 * Hold'em Horse with the betting lead was replayed on the heuristics instead of the store's check / bet mix and "bet" the
 * good hands live Horses check. Record: docs/horse-root-causes.d/the-replay-had-no-solver-store-plan-or-horse-profile.md.
 *   A  live records against the replay: 60 recorded decisions with nothing to call are reproduced within the replay's own
 *      draws with the store, and are not without it
 *   B  a memory-on Hold'em replay refuses to run without the store unless it says so by name; a partial store is refused
 *   C  every load the worker's boot waits for is either in the replay or on the closed list of known gaps
 *   D  the plan of the decision that chose the recorded action reaches the Horse's next street, per arm, and only then
 *   E  an opponent with a stored lifetime profile is read from it, through the live packet's own function
 *   F  the phase packs run in the mode the live worker's own admission gives
 *   H  the same for the push/fold charts: 80 recorded short-stack decisions before the flop (checkgap24, second pass; the
 *      charts answer only where the pot has no ante, and there the replay folded hands live Horses jam)
 *   G  both replay entry points and the guard use all of it
 */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { _clearGtoCharts, setGtoCharts, type GtoChartRow } from '../engine/GtoCharts.js';
import { _clearGtoPostflop, type GtoPostflopRow } from '../engine/GtoPostflop.js';
import {
  actionKind,
  replayAt,
  replayProfiles,
  stateAt,
  type ExtractedHand,
} from '../engine/HorseComplaintReplay.js';
import { HorseMind } from '../engine/HorseMind.js';
import { buildHudPacket } from '../engine/opponentHud/OpponentHud.js';
import { emptyHudProfile } from '../engine/opponentHud/OpponentHudProfile.js';
import {
  ReplayHandPlans,
  ReplayStoredHudProfiles,
  installReplayPushFoldCharts,
  installReplaySolverStore,
  replayPhaseModeOpts,
  replayPlanContext,
  replayPushFoldChartsFor,
  replaySolverStoreFor,
} from './ReplayLiveDecisionInputs.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, '..', '..', '..');
const fixture = JSON.parse(
  readFileSync(join(HERE, 'fixtures', 'live-open-node-decisions-20261220.json'), 'utf8')
) as { cells: GtoPostflopRow[]; hands: ExtractedHand[] };
const chartFixture = JSON.parse(
  readFileSync(join(HERE, 'fixtures', 'live-short-stack-chart-decisions-20261220.json'), 'utf8')
) as { charts: GtoChartRow[]; hands: ExtractedHand[] };
const SEEDS = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12];

/** Seed-to-seed agreement minus live-to-seed agreement, averaged: 0 when live and replay draw from one distribution. */
function excess(hands: readonly ExtractedHand[]): {
  mean: number;
  se: number;
  live: number;
  replay: number;
} {
  const wager = (k: string) => k === 'raise' || k === 'jam';
  const d: number[] = [];
  let live = 0;
  let replay = 0;
  for (const hand of hands) {
    const node = hand.actions[hand.actions.length - 1]!;
    const st = stateAt(hand, node);
    const prof = replayProfiles(st.pn.mode).find((p) => p.live)!;
    const bets = replayAt(st, prof, SEEDS).decisions.filter((x) => wager(x.kind)).length;
    const n = SEEDS.length;
    const v = wager(actionKind(node.action, node.amount, node.publicNode as never));
    live += v ? 1 : 0;
    replay += bets / n;
    const same = (bets * (bets - 1) + (n - bets) * (n - bets - 1)) / (n * (n - 1));
    d.push(same - (v ? bets : n - bets) / n);
  }
  const mean = d.reduce((a, b) => a + b, 0) / d.length;
  const se = Math.sqrt(d.reduce((a, b) => a + (b - mean) ** 2, 0)) / d.length;
  return { mean, se, live: live / d.length, replay: replay / d.length };
}

afterEach(() => {
  _clearGtoPostflop();
  _clearGtoCharts();
});

describe('LAW: with nothing to call the replay decides from what the live worker held', () => {
  it('A: 60 recorded live decisions are reproduced with the solver store, and are not without it', () => {
    expect(fixture.hands).toHaveLength(60);
    for (const h of fixture.hands)
      expect(h.actions[h.actions.length - 1]!.publicNode!.toCall).toBe(0);
    _clearGtoPostflop();
    const without = excess(fixture.hands);
    expect(without.mean).toBeGreaterThan(3 * without.se);
    installReplaySolverStore(fixture.cells);
    const loaded = excess(fixture.hands);
    expect(loaded.mean).toBeLessThan(2 * loaded.se);
    expect(Math.abs(loaded.live - loaded.replay)).toBeLessThan(
      Math.abs(without.live - without.replay)
    );
  }, 120_000);

  it("B: a memory-on Hold'em job without the store is refused unless it says so by name", () => {
    const ask = { given: false, holdem: true, memoryOn: true, without: false };
    expect(() => replaySolverStoreFor(ask)).toThrow(/solver open-node store/);
    expect(replaySolverStoreFor({ ...ask, given: true })).toBe('loaded');
    expect(replaySolverStoreFor({ ...ask, without: true })).toBe('none');
    expect(replaySolverStoreFor({ ...ask, holdem: false })).toBe('none');
    expect(replaySolverStoreFor({ ...ask, memoryOn: false })).toBe('none');
    expect(() => installReplaySolverStore([])).toThrow(/partial store/);
    expect(() =>
      installReplaySolverStore([fixture.cells[0]!, { ...fixture.cells[1]!, street: 'preflop' }])
    ).toThrow(/gto_postflop_malformed_cell/);
  });

  it('H: 80 recorded short-stack decisions are reproduced with the push/fold charts, and are not without them', () => {
    expect(chartFixture.hands).toHaveLength(80);
    _clearGtoCharts();
    const without = excess(chartFixture.hands);
    expect(without.mean).toBeGreaterThan(3 * without.se);
    setGtoCharts([...chartFixture.charts]);
    const loaded = excess(chartFixture.hands);
    expect(loaded.mean).toBeLessThan(2 * loaded.se + 0.01);
    expect(loaded.replay).toBeGreaterThan(without.replay);
    // a memory-on Hold'em job without them is refused, and so is a corpus that is not the live loader's whole one
    const ask = { given: false, holdem: true, memoryOn: true, without: false };
    expect(() => replayPushFoldChartsFor(ask)).toThrow(/push\/fold charts/);
    expect(replayPushFoldChartsFor({ ...ask, without: true })).toBe('none');
    expect(replayPushFoldChartsFor({ ...ask, given: true })).toBe('loaded');
    expect(() => installReplayPushFoldCharts(chartFixture.charts)).toThrow();
  }, 120_000);

  it('C: every load the worker boot waits for is in the replay or a named gap', () => {
    const src = readFileSync(
      join(ROOT, 'server/src/engine/horseDecision/workerRuntime.ts'),
      'utf8'
    );
    const boot = src.slice(
      src.indexOf('export async function startOwnedServices'),
      src.indexOf('async function stopOwnedServices')
    );
    const steps = [...boot.matchAll(/\bstep\('([a-z0-9_]+)'/g)].map((m) => m[1]!);
    expect([...new Set(steps)].sort()).toEqual(Object.keys(BOOT_LOADS).sort());
  });

  it('D: the plan of the decision that chose the recorded action reaches the next street', () => {
    const plans = new ReplayHandPlans();
    const base = HorseMind.createSandbox();
    const effect = (barrelIntent: boolean) => [
      { type: 'plan' as const, handKey: 'k', userId: 'h', barrelIntent },
    ];
    const plan = (arm: string) =>
      HorseMind.runInSandbox(plans.view(base, arm, 'hand', 3), () => HorseMind.getPlan('k', 'h'));
    expect(plans.has('hand', 3)).toBe(false);
    const took = [{ kind: 'check' }, { kind: 'jam' }];
    expect(plans.commit('off', 'hand', 3, 'raise', took, [effect(false), effect(true)])).toBe(true);
    expect(plans.has('hand', 3)).toBe(true);
    expect(plan('off')).toBe(true);
    // another arm never reads it, a recorded action no seed chose commits nothing, the shared view is never written
    expect(plan('on')).toBeUndefined();
    expect(plans.commit('on', 'hand', 3, 'fold', took, [effect(false), effect(true)])).toBe(false);
    expect(plan('on')).toBeUndefined();
    expect(base.plans.size).toBe(0);
    const tableId = '00000000-0000-4000-8000-000000000001';
    expect(replayPlanContext({ tableId, handNumber: 62_609_819 })).toEqual({
      version: 1,
      hand: { version: 1, tableId, handNumber: 62_609_819 },
    });
    expect(replayPlanContext({ tableId, handNumber: null })).toBeNull();
  });

  it('E: a stored lifetime profile replaces the thin as-of one, only for the players named', () => {
    const p = (user: string, hands: number) => ({ ...emptyHudProfile(user, 'nlh'), hands });
    const at = 1_797_800_000_000;
    const packet = buildHudPacket('nlh', [p('a', 12), p('b', 9)], {}, at, 'river');
    const stored = new ReplayStoredHudProfiles([p('a', 23_909), { not: 'a profile' }]);
    expect(stored.size).toBe(1);
    const over = stored.over(packet, ['a', 'b'], at, 'river');
    expect([over.opp.a!.hands, over.opp.b!.hands]).toEqual([23_909, 9]);
    expect(packet.opp.a!.hands).toBe(12);
    expect(stored.over(packet, ['b'], at, 'river').opp.a!.hands).toBe(12);
  });

  it('F: the phase packs run in the mode the live admission gives: candidate in cash, shadow in a tournament', () => {
    const cash = replayPhaseModeOpts({ gameMode: 'cash', gameVariant: 'plo4', asset: 'chips' });
    expect(cash).toMatchObject({ phase10Plo4: 'candidate', phase13Joint: 'candidate' });
    expect(replayPhaseModeOpts({ gameMode: 'cash', gameVariant: 'plo6' })).toMatchObject({
      phase11Omaha: 'candidate',
    });
    expect(
      Object.values(replayPhaseModeOpts({ gameMode: 'tournament', gameVariant: 'nlh' })).every(
        (m) => m === 'shadow'
      )
    ).toBe(true);
  });

  it('G: both entry points and the guard use all of it', () => {
    for (const f of ['horse-memory-replay.ts', 'audited-node-option-replay.ts'])
      for (const rule of ['replaySolverStoreFor({', 'replayPushFoldChartsFor({'])
        expect(readFileSync(join(ROOT, 'server/scripts', f), 'utf8'), f).toContain(rule);
    for (const f of ['horse-option-guard-replay.sh', 'horse-live-options-replay.sh']) {
      const sh = readFileSync(join(ROOT, 'scripts/ops', f), 'utf8');
      expect(sh, f).toContain('--solver-store');
      expect(sh, f).toContain('--hud-stored');
      expect(sh, f).toContain('--push-fold-charts');
    }
  });
});

/** What the live worker loads before it is ready, and how the replay holds it. A new boot load must be placed here. */
const BOOT_LOADS: Record<string, string> = {
  pooled_public_profiles:
    'gap: the pooled aggregate notes are not rebuilt; the floor exploit rows are',
  opponent_memory_schema: 'no decision input',
  horse_mind_db: 'ReplayObserverMemory (per-Horse views)',
  horse_mind_replay: 'ReplayObserverMemory (per-Horse views)',
  exploit_reads: 'AsOfOpponentMemory exploit rows (hands with a person only)',
  gto_charts: 'ReplayLiveDecisionInputs.installReplayPushFoldCharts',
  gto_postflop: 'ReplayLiveDecisionInputs.installReplaySolverStore',
  gto_postflop_v31:
    'no dataset is promoted: the live store is empty (v31_certified_skip_empty_store)',
  tournament_future_hand_facts: 'computed from code, no stored input',
};
