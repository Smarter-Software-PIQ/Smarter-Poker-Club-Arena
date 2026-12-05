/**
 * LAW: THE SAME NODE GETS THE SAME ESTIMATE (PLO-OWNER lead-14 lane MCSEED 2026-12-04, horseEstimatesAreSeededPerNode).
 * Owner 2026-12-03: "the same spot must be decided the same way every time; no coin flips". The shared stream of
 * HorseEval (fastRandom) is time-seeded per process and shared by the class-A dice and the Monte Carlo estimates, so
 * before this option the same node priced its equity on a different sample on every run and a fully priced decision
 * could flip near its threshold (l14-mttbet T11: the priced bet size changed with the seed on 2 of 6 real nodes).
 *
 * On real recorded postflop Horse decisions (PLO4 / PLO5 / NLH cash, NLH tournaments; PLO6 made from PLO5 nodes),
 * decided by the engine's own HorseLogic.decide with the live switch options and the option ON, on five seeds of the
 * shared stream:
 *  1. every node's estimate trace (site, the call's input key, the value) is identical on the five seeds, and seeded;
 *  2. where the decision drew no class-A die from the shared stream (only the two public think-time draws, no
 *     Math.random), the action and the size are identical on the five seeds;
 *  3. the shared stream after the decision is the caller's stream advanced (never replaced): the class-A dice keep it;
 *  4. not vacuous: the equity entry is seeded on most nodes; with the option OFF the same estimates move with the seed;
 *  5. the node seed reads the own cards, every board card, the pot, the stacks and the action history, never a player
 *     id; the samplers that read the stream position start from the node seed (source);
 *  6. the per-hand receipt names the decision only with telemetry on and the option on.
 * Mutation-checked in the lane (plo-lead7-01TLQer8/l14-mcseed/BUILD.md): frame never opened, stream not restored,
 * node seed without the board, samplers / V32 handoff on the live stream, preflopEquity read from the shared cache.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  decisionKey,
  loadSeededEstimateNodes,
  seededEstimateDecide,
  seededEstimateLiveOpts,
  traceKey,
  type SeededEstimateRun,
} from './HorseEstimatesAreSeededPerNode.test-support.js';
import { estimateNodeSeed, estimatesSeededInScope } from './HorseEstimateNodeSeed.js';
import { ESTIMATE_SITE } from './HorseEval.js';
import type { Card } from '../types.js';

const SEEDS = [1, 7, 42, 101, 202];
/** horseActionTimeIsPublicOnly (live ON): after the action is decided the public think time advances the shared stream
 *  by exactly the two draws computeThinkTime would have taken (class C, no action or size). A decision with no
 *  class-A draw therefore advances the stream by exactly these two. */
const THINK_TIME_DRAWS = 2;
const ON = { horseEstimatesAreSeededPerNode: true };

describe('LAW: the same node gets the same estimate (horseEstimatesAreSeededPerNode)', () => {
  const nodes = loadSeededEstimateNodes();
  const live = seededEstimateLiveOpts();
  const onRuns = new Map<string, SeededEstimateRun[]>();
  const onOf = (k: string): SeededEstimateRun[] => {
    let r = onRuns.get(k);
    if (!r) {
      const n = nodes.find((x) => x.k === k)!;
      r = SEEDS.map((s) => seededEstimateDecide(n, { ...live, ...ON }, s));
      onRuns.set(k, r);
    }
    return r;
  };

  it('the fixture holds >= 100 real postflop nodes per game and mode, and PLO6 nodes, all in scope', () => {
    const by = (gv: string, mode: string) =>
      nodes.filter((n) => n.gv === gv && n.mode === mode && !n.synthetic).length;
    expect(by('plo4', 'cash')).toBeGreaterThanOrEqual(100);
    expect(by('plo5', 'cash')).toBeGreaterThanOrEqual(100);
    expect(by('nlh', 'cash')).toBeGreaterThanOrEqual(100);
    expect(by('nlh', 'tournament')).toBeGreaterThanOrEqual(100);
    expect(nodes.filter((n) => n.gv === 'plo6').length).toBeGreaterThanOrEqual(20);
    for (const n of nodes) expect(estimatesSeededInScope(n.gs), n.k).toBe(true);
  });

  it('ON: every estimate trace is identical and seeded on five seeds; the shared stream is advanced, never replaced', () => {
    const moved: string[] = [];
    const replaced: string[] = [];
    for (const n of nodes) {
      const runs = onOf(n.k);
      if (new Set(runs.map((r) => traceKey(r.trace))).size !== 1) moved.push(n.k);
      for (const r of runs) {
        if (r.steps < 0) replaced.push(n.k);
        for (const e of r.trace) expect(e.seeded, n.k).toBe(true);
      }
    }
    expect(moved, 'nodes whose estimate moved with the shared stream').toEqual([]);
    expect([...new Set(replaced)], 'nodes whose decision replaced the shared stream').toEqual([]);
  }, 600_000);

  it('ON: where the decision drew no class-A die from the shared stream, one action and one size on five seeds', () => {
    expect(live.horseActionTimeIsPublicOnly).toBe(true);
    let pure = 0;
    const flipped: string[] = [];
    for (const n of nodes) {
      const runs = onOf(n.k);
      if (runs.some((r) => r.steps !== THINK_TIME_DRAWS || r.mathRandomCalls !== 0)) continue;
      pure++;
      if (new Set(runs.map((r) => decisionKey(r.decision))).size !== 1) flipped.push(n.k);
    }
    expect(flipped).toEqual([]);
    expect(pure, 'decisions with no class-A draw').toBeGreaterThanOrEqual(50);
  }, 600_000);

  const OFF_PAGE_NODES = 120;
  it('not vacuous: the equity entry is seeded on most nodes; OFF, the same estimates move with the seed', () => {
    const withSim = nodes.filter((n) =>
      onOf(n.k)[0]!.trace.some((e) => e.site === ESTIMATE_SITE.SIM)
    );
    expect(withSim.length).toBeGreaterThanOrEqual(Math.floor(nodes.length * 0.5));
    let movedOff = 0;
    // a page of fixture nodes (an array of decisions, not a source window): enough to show OFF estimates move
    for (const n of withSim.slice(0, OFF_PAGE_NODES)) {
      const a = seededEstimateDecide(n, live, 1);
      const b = seededEstimateDecide(n, live, 7);
      for (const e of [...a.trace, ...b.trace]) expect(e.seeded).toBe(false);
      if (traceKey(a.trace) !== traceKey(b.trace)) movedOff++;
    }
    expect(movedOff).toBeGreaterThanOrEqual(30);
  }, 600_000);

  it('the node seed reads own cards, every board card, pot, stacks and history; never a player id', () => {
    const swap = (c: Card): Card => ({
      ...c,
      suit: (c.suit === 'hearts' ? 'spades' : 'hearts') as Card['suit'],
    });
    for (const n of nodes.slice(0, 60)) {
      const base = estimateNodeSeed(n.player, n.gs);
      const variants: Array<[string, () => number]> = [
        [
          'own card',
          () =>
            estimateNodeSeed(
              { ...n.player, cards: [swap(n.player.cards[0]!), ...n.player.cards.slice(1)] },
              n.gs
            ),
        ],
        [
          'board card',
          () =>
            estimateNodeSeed(n.player, {
              ...n.gs,
              communityCards: [
                ...n.gs.communityCards.slice(0, -1),
                swap(n.gs.communityCards.at(-1)!),
              ],
            }),
        ],
        ['pot', () => estimateNodeSeed(n.player, { ...n.gs, pot: n.gs.pot + 1 })],
        [
          'stack',
          () =>
            estimateNodeSeed(n.player, {
              ...n.gs,
              players: n.gs.players.map((p, i) => (i === 0 ? { ...p, stack: p.stack + 1 } : p)),
            }),
        ],
        [
          'history',
          () =>
            estimateNodeSeed(n.player, {
              ...n.gs,
              actionHistory: [
                ...(n.gs.actionHistory ?? []),
                { seat: 1, action: 'check', amount: 0, stage: n.gs.stage } as never,
              ],
            }),
        ],
      ];
      for (const [what, f] of variants) expect(f(), `${n.k} ${what}`).not.toBe(base);
      const renamed = { ...n.player, user_id: 'someone-else', username: 'x' };
      expect(
        estimateNodeSeed(renamed, {
          ...n.gs,
          players: n.gs.players.map((p) => ({ ...p, user_id: 'y' })),
        }),
        n.k
      ).toBe(base);
    }
  });

  it('source: the samplers start from the node seed and the V32 handoff takes the seeded stream', () => {
    const src = (f: string) => readFileSync(join(__dirname, f), 'utf8');
    for (const [f, site] of [
      ['multiway/JointRangeSampler.ts', 'JOINT'],
      ['omaha/OmahaVariantSampler.ts', 'OVAR'],
      ['remainingVariants/RemainingVariantSampler.ts', 'RVAR'],
    ] as const) {
      expect(src(f), f).toContain(`estimateStreamStart(ESTIMATE_SITE.${site})`);
      expect(src(f), f).not.toMatch(/saveFastRandom\(\)/);
    }
    // preflopEquity read inside a frame takes its input-seeded cache, never the history-filled shared one (not reached
    // on the fixture's postflop nodes, so the source is the guard)
    expect(src('HorseEval.ts')).toMatch(
      /if \(estimateFrameSeed !== 0 && estimateEntryDepth === 0\) \{\s*estimateSeededCalls\+\+;\s*const hit = preflopEquitySeededCache\.get\(key\);/
    );
    expect(src('HorseLogic.ts')).toMatch(
      /rand:\s*estimateStreamFor\(ESTIMATE_SITE\.GTO32,[^)]*\)\s*\?\?\s*fastRandom/
    );
  });

  it('the per-hand receipt names the decision with telemetry and the option on, never with the option off', () => {
    let named = 0;
    for (const n of nodes.slice(0, 80)) {
      const on = seededEstimateDecide(n, { ...live, ...ON }, 1, true);
      const off = seededEstimateDecide(n, live, 1, true);
      expect(off.receipts.includes('horse_estimates_seeded_decided'), n.k).toBe(false);
      if (on.receipts.includes('horse_estimates_seeded_decided')) named++;
      // listening changes nothing: telemetry on and off decide alike
      expect(decisionKey(seededEstimateDecide(n, { ...live, ...ON }, 1, false).decision), n.k).toBe(
        decisionKey(on.decision)
      );
    }
    expect(named).toBeGreaterThanOrEqual(40);
  }, 600_000);
});
