/**
 * LAW (styleB24, PLO lead-24, 2026-12-20): observerEntryReadsTheFloorRecordWindowed, bars B1-B5 of
 * plo-lead16-01BNteGa/styleB24/BARS-B.md (sha256 ff36907a1809d6401b5aeaca9e0cafe97d5f8bdc6140fda2066d14ea3b0ea359).
 *
 * Why: a decision read the fold-vs-aggression rate, the vpip rate and the probe tally of an opponent from the deciding
 * Horse's own per-worker observer entry, which holds only the hands that Horse shared with him where it decides
 * (docs/horse-root-causes.d/the-observer-entry-reads-only-its-own-hands.md). Behind the option those three reads take a
 * RECENT FLOOR-WIDE window (entryReadFloor.ts), the same on every worker, as of the decision's own time.
 *
 * How: ONE fixed set of completed hands over 12 tables (NLH, PLO4, PLO5 cash, NLH tournament; players with different
 * looseness, folding and probing) is given to simulated workers, each a real worker learner
 * (workerRuntime.createPersistedMemoryLearner: owner path, mirror, the entry-read floor): one worker, each shard of 4,
 * each shard of 8 (owner of its tables by the lane's hash), and each again BOOTED LATE (seeded from the boot read, then
 * the tail live), and once more after a RESTART (cleared, re-seeded). Decision nodes (every game, the players seated at
 * the next hand) are read on every worker through the real observer read view's state (HorseMind sandbox) and the real
 * consumers (foldVsAggressionRate, the vpip rate of bandFor / isLagBully, the probe tally of the probe discount).
 */
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import v8 from 'node:v8';
import { describe, expect, it, vi } from 'vitest';

const mock = vi.hoisted(() => ({ from: vi.fn() }));
vi.mock('../../services/supabase.js', async (original) => ({
  ...(await original<Record<string, unknown>>()),
  supabase: { from: mock.from },
}));

import { HorseMind, readScopeOf, type HorseMindSandbox, type OpponentStats } from '../HorseMind.js';
import {
  ENTRY_READ_FLOOR_HANDS,
  ENTRY_READ_FLOOR_WINDOW_MS,
  EntryReadFloorArming,
  HorseEntryReadFloor,
  type EntryReadFloorHand,
} from './entryReadFloor.js';
import { takeEntryFloorRead, type EntryFloorRead } from './entryReadFloorReceipt.js';
import { HorseStyleEvidenceFloor } from './styleEvidenceFloor.js';
import { bootEntryReadFloor, createPersistedMemoryLearner } from './workerRuntime.js';
import { horseDecisionShard } from './shard.js';
import { measureRelativeCost } from '../../testing/relativeCost.js';
import { oopAsk, oopDeal } from '../HorseOopReraiseRangeHolds.test-support.js';
import { completedHandActionsForMind } from './completedHandActions.js';
import { bettingStructureFor } from '../BettingStructure.js';
import type { ObserveCompletedHandRequest } from './protocol.js';

const T0 = Date.UTC(2026, 11, 20, 18, 0, 0);
const GAMES = [
  { variant: 'nlh', mode: 'cash' as const },
  { variant: 'plo4', mode: 'cash' as const },
  { variant: 'plo5', mode: 'cash' as const },
  { variant: 'nlh', mode: 'tournament' as const },
];
const PLAYERS = Array.from(
  { length: 16 },
  (_, i) => `b24a00${i.toString(16).padStart(2, '0')}-0000-4000-8000-000000000000`
);
const TABLES = Array.from(
  { length: 12 },
  (_, i) => `b24b00${i.toString(16).padStart(2, '0')}-0000-4000-8000-000000000000`
);
function rng(seed: number): () => number {
  let x = seed >>> 0 || 1;
  return () => {
    x ^= x << 13;
    x >>>= 0;
    x ^= x >>> 17;
    x ^= x << 5;
    x >>>= 0;
    return x / 4294967296;
  };
}
const looseness = (u: string): number => 0.2 + 0.07 * (PLAYERS.indexOf(u) % 10);
const folding = (u: string): number => 0.15 + 0.06 * ((PLAYERS.indexOf(u) * 7) % 11);
const probing = (u: string): number => 0.1 + 0.08 * ((PLAYERS.indexOf(u) * 3) % 9);
interface Hand {
  index: number;
  table: string;
  game: (typeof GAMES)[number];
  number: number;
  seats: string[];
  actions: Array<Record<string, unknown>>;
  at: number;
}
const N = 480;
function makeHand(index: number): Hand {
  const r = rng(index * 2654435761 + 11);
  const t = index % TABLES.length;
  const game = GAMES[t % GAMES.length]!;
  const seats: string[] = [];
  while (seats.length < 4) {
    const u = PLAYERS[Math.floor(r() * PLAYERS.length)]!;
    if (!seats.includes(u)) seats.push(u);
  }
  let clock = T0 + index * 45_000;
  const actions: Hand['actions'] = [];
  const push = (seat: number, action: string, amount: number, stage: string) =>
    actions.push({
      seat: seat + 1,
      userId: seats[seat],
      action,
      amount,
      stage,
      timestamp: (clock += 800),
      origin: 'horse_policy',
      ...(action === 'raise' || action === 'bet' ? { isFullRaise: true } : {}),
    });
  push(0, 'sb', 1, 'preflop');
  push(1, 'bb', 2, 'preflop');
  const live: number[] = [];
  push(2, 'raise', 6, 'preflop');
  live.push(2);
  for (const seat of [3, 0, 1]) {
    if (r() < looseness(seats[seat]!)) {
      push(seat, 'call', 6, 'preflop');
      live.push(seat);
    } else push(seat, 'fold', 0, 'preflop');
  }
  if (live.length >= 2) {
    const bettor = live[live.length - 1]!;
    const probe = r() < probing(seats[bettor]!);
    push(bettor, 'bet', probe ? 2 : 14, 'flop');
    for (const seat of live) {
      if (seat === bettor) continue;
      if (r() < folding(seats[seat]!)) push(seat, 'fold', 0, 'flop');
      else push(seat, 'call', probe ? 2 : 14, 'flop');
    }
  }
  return { index, table: TABLES[t]!, game, number: 1_000_000 + index, seats, actions, at: clock };
}
const HANDS: Hand[] = Array.from({ length: N }, (_, i) => makeHand(i));
function completion(h: Hand): ObserveCompletedHandRequest {
  return {
    type: 'OBSERVE_COMPLETED_HAND',
    requestId: h.index + 1,
    generation: h.number,
    fence: `${h.table}:${h.number}:lease:observe`,
    handKey: `${h.table}:${h.number}`,
    committedHandId: `b24c${h.index.toString(16).padStart(4, '0')}-0000-4000-8000-000000000000`,
    styleMemoryMode: h.game.mode,
    actions: structuredClone(h.actions),
    bigBlind: 2,
    showdown: null,
    riverCallContext: { variant: h.game.variant, boardCount: 1 },
    scope: readScopeOf(h.game.variant, h.seats.length),
  } as never;
}
/** The same hand as the boot seed hands it to the floor (styleEvidenceHandOfRow's shape). */
const bootHand = (h: Hand): EntryReadFloorHand => ({
  handKey: `${h.table}:${h.number}`,
  actions: structuredClone(h.actions) as never,
  bigBlind: 2,
  scope: readScopeOf(h.game.variant, h.seats.length),
  riverCallContext: { variant: h.game.variant, boardCount: 1 } as never,
  mode: h.game.mode,
  fallbackAtMs: h.at,
});

interface Spec {
  workers: number;
  shard: number;
  bootAt: number | null;
  restartAt?: number | null;
}
interface Worker {
  spec: Spec;
  floor: HorseEntryReadFloor;
  learn: (h: Hand) => void;
  on: { v: boolean };
  mirrorFiles: boolean;
}
function makeWorker(
  spec: Spec,
  on: boolean,
  opts: { mirrorFiles?: boolean; seed?: boolean } = {}
): Worker {
  const floor = new HorseEntryReadFloor();
  const flag = { v: on };
  const owned = (h: Hand) => horseDecisionShard(h.table, spec.workers) === spec.shard;
  const learner = createPersistedMemoryLearner(new HorseStyleEvidenceFloor(() => T0), () => false, {
    floor,
    armed: () => flag.v,
  });
  return {
    spec,
    floor,
    on: flag,
    mirrorFiles: opts.mirrorFiles !== false,
    learn(h: Hand) {
      if (!owned(h) && opts.mirrorFiles === false) return;
      learner(completion(h), owned(h));
    },
  };
}
/** Feed hands [0, upTo) to a worker as its life would: booted at bootAt (seed of everything before), live after. */
function live(
  spec: Spec,
  on: boolean,
  upTo: number,
  opts: { mirrorFiles?: boolean; seed?: boolean } = {}
): Worker {
  const w = makeWorker(spec, on, opts);
  const start = spec.bootAt ?? 0;
  if (spec.bootAt !== null && on && opts.seed !== false)
    for (let i = start - 1; i >= 0; i--) w.floor.learn(bootHand(HANDS[i]!), true);
  for (let i = start; i < upTo; i++) {
    if (spec.restartAt != null && i === spec.restartAt) {
      w.floor.clear();
      if (on) for (let k = i - 1; k >= 0; k--) w.floor.learn(bootHand(HANDS[k]!), true);
    }
    w.learn(HANDS[i]!);
  }
  return w;
}
const SPECS: Spec[] = [
  { workers: 1, shard: 0, bootAt: null },
  ...[0, 1, 2, 3].map((shard) => ({ workers: 4, shard, bootAt: null })),
  ...[0, 1, 2, 3, 4, 5, 6, 7].map((shard) => ({ workers: 8, shard, bootAt: null })),
  { workers: 1, shard: 0, bootAt: 300 },
  ...[0, 1, 2, 3].map((shard) => ({ workers: 4, shard, bootAt: 300 })),
  ...[0, 3, 5, 7].map((shard) => ({ workers: 8, shard, bootAt: 300 })),
  { workers: 4, shard: 1, bootAt: null, restartAt: 400 },
];
const NODE_AT = [360, 420, N - 1];

type Mind = {
  vpipRateOf(userId: string, s: OpponentStats): number;
  probeTallyOf(
    userId: string,
    pooled: OpponentStats | undefined
  ): [number | undefined, number | undefined];
};
const M = HorseMind as unknown as Mind;
/** A neutral entry row (today's read input) so a consumer's answer shows the floor window alone. */
const neutral = (): OpponentStats =>
  ({
    hands: 20,
    vpip: 10,
    pfr: 0,
    folds: 4,
    facedAggr: 10,
    ctBets: 0,
    ctProbes: 0,
    rFacedAggr: 0,
    rFolds: 0,
  }) as never;
/** Read a node: the floor view (as the read view lays it) and the three consumers. */
function readNode(floor: HorseEntryReadFloor | null, entry: HorseMindSandbox | null, at: number) {
  const h = HANDS[at]!;
  const view = floor
    ? floor.view(h.seats, h.game.variant, h.game.mode, h.at - 60_000)
    : new Map<string, EntryFloorRead>();
  const sb = entry ? { ...entry } : HorseMind.createSandbox();
  if (!entry) for (const u of h.seats) sb.stats.set(u, neutral());
  if (view.size) sb.entryFloorReads = view;
  const out = HorseMind.runInSandbox(sb, () =>
    h.seats.map((u) => {
      const s = sb.stats.get(u);
      return [
        u,
        HorseMind.foldVsAggressionRate(u),
        s && s.hands > 0 ? M.vpipRateOf(u, s) : null,
        M.probeTallyOf(u, s),
      ];
    })
  );
  takeEntryFloorRead();
  return JSON.stringify([[...view.entries()].sort(), out]);
}
/** Today's entry of the Horses deciding on a shard: the hands of the tables that shard owns (its Horses decide there). */
function entryOf(spec: Spec, upTo: number): HorseMindSandbox {
  const sb = HorseMind.createSandbox();
  for (let i = 0; i < upTo; i++) {
    const h = HANDS[i]!;
    if (horseDecisionShard(h.table, spec.workers) !== spec.shard) continue;
    const acts = completedHandActionsForMind(h.actions, readScopeOf(h.game.variant, 4));
    HorseMind.runInSandbox(sb, () =>
      HorseMind.observe(
        acts!.actions,
        [],
        { version: 1, tableId: h.table, handNumber: h.number },
        4,
        2,
        bettingStructureFor(h.game.variant)
      )
    );
  }
  return sb;
}

describe('observerEntryReadsTheFloorRecordWindowed', () => {
  it('B1 fixture: hands reach every shard of 4 and of 8, every game, folds, vpip and probes', () => {
    for (const w of [4, 8])
      expect(new Set(TABLES.map((t) => horseDecisionShard(t, w))).size).toBeGreaterThanOrEqual(
        w === 4 ? 4 : 6
      );
    const f = live({ workers: 1, shard: 0, bootAt: null }, true, N).floor;
    const st = f.stats();
    expect(st.filed).toBe(N);
    const v = f.view(PLAYERS, 'nlh', 'cash', HANDS[N - 1]!.at);
    const sum = [...v.values()].reduce(
      (a, r) => ({
        folds: a.folds + r.folds,
        vpip: a.vpip + r.vpip,
        probes: a.probes + r.ctProbes,
      }),
      { folds: 0, vpip: 0, probes: 0 }
    );
    expect(sum.folds).toBeGreaterThan(0);
    expect(sum.vpip).toBeGreaterThan(0);
    expect(sum.probes).toBeGreaterThan(0);
  });

  it('B1 ON: every worker (1, 4 x 1, 8 x 1, booted late, restarted) gives every node the same three window reads and consumer answers', () => {
    for (const at of NODE_AT) {
      // each worker reads through ITS OWN Horses' entries (today's per-shard reads), so only the floor can make them agree
      const ref = readNode(live(SPECS[0]!, true, at).floor, entryOf(SPECS[0]!, at), at);
      expect(ref).toContain('folds');
      const differ = SPECS.filter(
        (s) => readNode(live(s, true, at).floor, entryOf(s, at), at) !== ref
      ).map((s) => JSON.stringify(s));
      expect(differ).toEqual([]);
    }
  });

  it("B1 OFF, the same fixture: the floor holds nothing and today's entry reads differ between shards (asserted)", () => {
    const at = NODE_AT[1]!;
    for (const s of SPECS) expect(live(s, false, at).floor.stats().entries).toBe(0);
    const reads = new Set(
      SPECS.filter((s) => s.workers === 4 && s.bootAt === null && s.restartAt == null).map((s) =>
        readNode(null, entryOf(s, at), at)
      )
    );
    expect(reads.size).toBeGreaterThan(1);
  });

  it('B1 mutants: without the mirror filing, or without the boot seed, the ON law fails', () => {
    const at = NODE_AT[1]!;
    const ref = readNode(live(SPECS[0]!, true, at).floor, null, at);
    const noMirror = SPECS.filter((s) => s.workers > 1).map((s) =>
      readNode(live(s, true, at, { mirrorFiles: false }).floor, null, at)
    );
    expect(noMirror.some((r) => r !== ref)).toBe(true);
    const noSeed = SPECS.filter((s) => s.bootAt !== null).map((s) =>
      readNode(live(s, true, at, { seed: false }).floor, null, at)
    );
    expect(noSeed.some((r) => r !== ref)).toBe(true);
  });

  it('B2: a hand in the boot read and then owned or mirrored, mirrored before the seed, or delivered twice is counted once', () => {
    const h = HANDS[10]!;
    const one = new HorseEntryReadFloor();
    one.learn(bootHand(h), true);
    const ref = JSON.stringify([
      ...one.view(h.seats, h.game.variant, h.game.mode, h.at + 1).entries(),
    ]);
    for (const order of [
      ['boot', 'owned'],
      ['boot', 'mirror'],
      ['mirror', 'boot'],
      ['owned', 'owned'],
      ['mirror', 'mirror'],
    ]) {
      const f = new HorseEntryReadFloor();
      const learner = createPersistedMemoryLearner(
        new HorseStyleEvidenceFloor(() => T0),
        () => false,
        { floor: f, armed: () => true }
      );
      for (const step of order)
        if (step === 'boot') f.learn(bootHand(h), true);
        else learner(completion(h), step === 'owned');
      expect(
        JSON.stringify([...f.view(h.seats, h.game.variant, h.game.mode, h.at + 1).entries()])
      ).toBe(ref);
    }
  });

  it('B2: the window is computed from the floor alone, never added to the entry counters', () => {
    const at = NODE_AT[0]!;
    const floor = live(SPECS[0]!, true, at).floor;
    const h = HANDS[at]!;
    const view = floor.view(h.seats, h.game.variant, h.game.mode, h.at - 60_000);
    const u = h.seats.find(
      (x) => (view.get(x)?.facedAggr ?? 0) >= 8 && (view.get(x)?.hands ?? 0) >= 10
    );
    expect(u).toBeDefined();
    const sb = HorseMind.createSandbox();
    sb.stats.set(u!, { ...neutral(), folds: 999, facedAggr: 1000, hands: 1000 } as never);
    sb.entryFloorReads = view;
    const rate = HorseMind.runInSandbox(sb, () => HorseMind.foldVsAggressionRate(u!));
    expect(rate).toBe(view.get(u!)!.folds / view.get(u!)!.facedAggr);
    expect(sb.stats.get(u!)!.folds).toBe(999);
    takeEntryFloorRead();
  });

  it('B3: a decision read after later hands were learned reads the same windows; a hand older than 24 h is out of the window', () => {
    const at = NODE_AT[0]!;
    const before = readNode(live(SPECS[1]!, true, at).floor, null, at);
    const after = readNode(live(SPECS[1]!, true, N).floor, null, at);
    expect(after).toBe(before);
    const f = new HorseEntryReadFloor();
    const h = HANDS[0]!;
    f.learn(bootHand(h), true);
    expect(f.view(h.seats, h.game.variant, h.game.mode, h.at + 1).size).toBeGreaterThan(0);
    expect(
      f.view(h.seats, h.game.variant, h.game.mode, h.at + ENTRY_READ_FLOOR_WINDOW_MS + 1).size
    ).toBe(0);
    expect(f.view(h.seats, h.game.variant, h.game.mode, h.at - 1).size).toBe(0);
  });

  it('B4: the floor at its caps stays within 32 MB of heap; seeding 60,000 hands is far inside the 60 s budget (compute)', () => {
    const f = new HorseEntryReadFloor();
    const before = (globalThis.gc?.(), v8.getHeapStatistics().used_heap_size);
    const started = performance.now();
    let n = 0;
    for (let k = 0; n < 60_000; k++)
      for (const h of HANDS) {
        if (n >= 60_000) break;
        const b = bootHand(h);
        // distinct tables and players so the rows grow towards their caps
        const tag = `x${k}`;
        b.handKey = `${tag}${h.table}:${h.number}`;
        b.actions = (b.actions as Array<Record<string, unknown>>).map((a) => ({
          ...a,
          userId: `${a.userId}${k % 40}`,
          timestamp: Number(a.timestamp) + k * 100,
        })) as never;
        f.learn(b, true);
        n++;
      }
    const ms = performance.now() - started;
    const used = v8.getHeapStatistics().used_heap_size - before;
    expect(f.approxBytes()).toBeLessThan(32 * 1024 * 1024);
    expect(Math.max(0, used)).toBeLessThan(64 * 1024 * 1024);
    expect(ms).toBeLessThan(30_000);
    for (const r of [
      ...f
        .view(
          PLAYERS.map((p) => `${p}0`),
          'nlh',
          'cash',
          Infinity
        )
        .values(),
    ])
      expect(r.hands).toBeLessThanOrEqual(ENTRY_READ_FLOOR_HANDS);
  });

  it('B5: a decision with observerEntryReadsTheFloorRecordWindowed on (the read view laying the windows, the three reads) costs at most 1.10 times the same decision off', () => {
    const floor = live(SPECS[0]!, true, N).floor;
    const entry = entryOf(SPECS[0]!, N);
    const FIX = JSON.parse(
      readFileSync(new URL('../HorseOopReraiseRangeHolds.fixture.json', import.meta.url), 'utf8')
    ) as { opts: Record<string, unknown> };
    const base = { ...FIX.opts, telemetry: false, observeMind: false };
    const ON = { ...base, observerEntryReadsTheFloorRecordWindowed: true };
    const OFF = { ...base, observerEntryReadsTheFloorRecordWindowed: false };
    const spots = Array.from({ length: 24 }, (_, i) => ({
      spec: {
        game: (['plo4', 'plo5', 'nlh'] as const)[i % 3],
        pos: 'bb_co' as const,
        depthBB: [100, 300, 800][i % 3]!,
        hole: oopDeal((['plo4', 'plo5', 'nlh'] as const)[i % 3], i),
        threeTo: null,
      },
      seed: 1000 + i,
      at: 100 + ((i * 17) % (N - 100)),
    }));
    // TIMED: ONLY THE OPTION'S ADDED WORK (records24, 2026-12-21). This bar used to time readNode inside the "on" side,
    // and readNode also copies the entry and sorts and serialises the view for the invariance bars: test work production
    // never does, about 8% of a decision, which put the ratio at 1.103-1.108 against the 1.10 limit under load with no
    // code change (fastest of 5 rounds of ~7 ms, two noisy sides). Measured alone, the option's added work per decision
    // (the read view over the seated players, the decision state laid with it, the three reads for each seated player,
    // the receipt taken) is about 1.3% of the decision. So the work is timed on its own against the same decisions with
    // the option off, 15 rounds after 3 warm-ups, 4 passes over the 24 spots per round, and the bar reads
    // (decision + work) / decision = 1 + work / decision. The limit is unchanged (1.10). With the option's work done
    // twice the cost is ~1.03 and meets the bar, as it should; the law fails once that work passes 10% of a decision
    // (records24, 2026-12-21, 5 runs each: 1 copy 1.011-1.012, 2 copies 1.019-1.020, 10 copies 1.083-1.089 all pass; 12 copies 1.098-1.108, at the limit; 15 copies fail every run).
    const rows = new Map(
      spots.map((s) => [s.at, HANDS[s.at]!.seats.map((u) => [u, entry.stats.get(u)] as const)])
    );
    const optionWork = (at: number): void => {
      const h = HANDS[at]!;
      const view = floor.view(h.seats, h.game.variant, h.game.mode, h.at - 60_000);
      HorseMind.runInSandbox({ ...entry, entryFloorReads: view }, () => {
        for (const [u, s] of rows.get(at)!) {
          HorseMind.foldVsAggressionRate(u);
          if (s && s.hands > 0) M.vpipRateOf(u, s);
          M.probeTallyOf(u, s);
        }
      });
      takeEntryFloorRead();
    };
    const WORK_COPIES = 1;
    const PASSES = 4;
    const work = measureRelativeCost(
      () => {
        for (let pass = 0; pass < PASSES; pass++)
          for (const s of spots) for (let c = 0; c < WORK_COPIES; c++) optionWork(s.at);
      },
      () => {
        for (let pass = 0; pass < PASSES; pass++)
          for (const s of spots) oopAsk(s.spec as never, OFF, [], s.seed);
      },
      { warmupRounds: 3, rounds: 15 }
    );
    // the decision the option rides on answers alike on and off here (no read laid), so the off decision is its cost
    for (const s of spots.slice(0, 6)) {
      const on = oopAsk(s.spec as never, ON, [], s.seed) as { kind: string; amount: number };
      const off = oopAsk(s.spec as never, OFF, [], s.seed) as { kind: string; amount: number };
      expect([on.kind, on.amount]).toEqual([off.kind, off.amount]);
    }
    const cost = {
      subjectMs: work.referenceMs + work.subjectMs,
      referenceMs: work.referenceMs,
      ratio: 1 + work.ratio,
    };
    console.log(
      `[observerEntryReadsTheFloorRecordWindowed] cost of ${PASSES * spots.length} decisions: on ${cost.subjectMs.toFixed(1)} ms, off ${cost.referenceMs.toFixed(1)} ms, ratio ${cost.ratio.toFixed(3)} (the option's work ${work.subjectMs.toFixed(3)} ms)`
    );
    expect(cost.ratio).toBeLessThanOrEqual(1.1);
  }, 600_000);

  it('NO UNGATED LOAD: off, the learner files nothing and the boot reads nothing; armed after READY the seed runs then and the floor is "seeding" until done; switched off the floor is cleared', async () => {
    mock.from.mockReset();
    const f = new HorseEntryReadFloor();
    let seeds = 0;
    let release: () => void = () => {};
    const arming = new EntryReadFloorArming(f, async (learn) => {
      seeds++;
      await new Promise<void>((r) => (release = r));
      learn(bootHand(HANDS[0]!));
    });
    arming.useSwitchProbe(() => false);
    await bootEntryReadFloor(arming);
    expect(seeds).toBe(0);
    expect(mock.from).not.toHaveBeenCalled();
    const learner = createPersistedMemoryLearner(
      new HorseStyleEvidenceFloor(() => T0),
      () => false,
      { floor: f, armed: () => arming.armed }
    );
    learner(completion(HANDS[1]!), true);
    expect(f.stats().entries).toBe(0);
    arming.set(true);
    expect(seeds).toBe(1);
    expect(f.seeding).toBe(true);
    release();
    await new Promise((r) => setTimeout(r, 0));
    await new Promise((r) => setTimeout(r, 0));
    expect(f.seeding).toBe(false);
    expect(f.stats().entries).toBeGreaterThan(0);
    arming.set(false);
    expect(f.stats().entries).toBe(0);
  });

  it('B4 static: the floor awaits nothing, reads no database, sets no timer, keys on no identity; only the completed-hand path, the boot, the read view and the receipt reach it', () => {
    const src = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
    const code = (file: string): string =>
      readFileSync(join(src, file), 'utf8')
        .replace(/\/\*[\s\S]*?\*\//g, '')
        .replace(/^\s*\/\/.*$/gm, '');
    const floorCode = code('engine/horseDecision/entryReadFloor.ts');
    const floorPart = floorCode.slice(0, floorCode.indexOf('export class EntryReadFloorArming'));
    for (const banned of [
      /\bawait\b/,
      /\basync\b/,
      /\bPromise\b/,
      /\bsetTimeout\b/,
      /\bsetInterval\b/,
      /supabase/i,
      /\bfetch\(/,
      /isHorse|is_horse|humanUserIds|has_human|hasHuman/,
    ])
      expect(floorPart).not.toMatch(banned);
    const reads = code('engine/horseDecision/observerReads.ts');
    const run = reads.slice(reads.indexOf('  run<T>('), reads.indexOf('  receipt(request'));
    expect(run).toContain('this.entryReadFloor.view(');
    expect(run).not.toMatch(/\bawait\b/);
    const importers: string[] = [];
    const walk = (dir: string): void => {
      for (const entry of readdirSync(dir)) {
        const path = join(dir, entry);
        if (statSync(path).isDirectory()) {
          if (entry !== 'node_modules') walk(path);
        } else if (/\.ts$/.test(entry) && !/\.test\.ts$/.test(entry)) {
          if (/from '[^']*entryReadFloor\.js'/.test(readFileSync(path, 'utf8')))
            importers.push(relative(src, path).split('\\').join('/'));
        }
      }
    };
    walk(src);
    expect(importers.sort()).toEqual([
      // the grade replay (offline; never loaded by the engine)
      'benchmark/ReplayEntryReadFloor.ts',
      'engine/horseDecision/observerReads.ts',
      'engine/horseDecision/workerRuntime.ts',
    ]);
  });
});
