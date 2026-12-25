/**
 * LAW (readsB2-24, PLO lead-24, 2026-12-20): preflopRaiseReadsTheFloorRecordWindowed, bars B0-B5 of
 * plo-lead16-01BNteGa/readsB2-24/BARS-B2.md (sha256 4c4f7c5db1b7027e9d752db7326abee04334cd758caa03a151c4ea712d58a835).
 *
 * Why: the pfr rate HorseMind.bandFor and isLagBully read of an opponent came from the deciding Horse's own per-worker
 * observer entry (median 6 hands on him), so two Horses read the same opponent's raising from different, thin records
 * (docs/horse-root-causes.d/the-observer-entry-reads-only-its-own-hands.md, preflop raise section). Behind the option
 * that rate is his RECENT FLOOR-WIDE window (the newest 400 hands within 24 h of observerEntryReadsTheFloorRecordWindowed's
 * entry-read floor, which carries the pfr counter and is armed while either option is on), the same on every worker, as
 * of the decision's own time; the callers' gates and thresholds are unchanged.
 *
 * How: ONE fixed set of completed hands over 12 tables (NLH, PLO4, PLO5, PLO6 cash, NLH tournament; players who raise
 * preflop at different rates) is given to simulated workers, each a real worker learner
 * (workerRuntime.createPersistedMemoryLearner: owner path, mirror, the entry-read floor) armed by THIS option alone
 * (workerRuntime.entryReadFloorArmedBy): one worker, each shard of 4, each shard of 8, each again BOOTED LATE (seeded,
 * then the tail live), and once RESTARTED. Every worker reads every node's seated players through its own Horses'
 * entries (today's per-shard reads) and the real consumer (pfrRateOf, the rate bandFor / isLagBully read).
 */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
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
  ENTRY_READ_FLOOR_FIELDS,
  ENTRY_READ_FLOOR_WINDOW_MS,
  EntryReadFloorArming,
  FLOOR_PFR_WINDOW_HANDS,
  HorseEntryReadFloor,
  entryReadFloorDeltaOf,
  type EntryReadFloorHand,
} from './entryReadFloor.js';
import { takeFloorPfrRead, type FloorPfrRead } from './floorPfrReadReceipt.js';
import { takeEntryFloorRead } from './entryReadFloorReceipt.js';
import { HorseStyleEvidenceFloor } from './styleEvidenceFloor.js';
import {
  bootEntryReadFloor,
  createPersistedMemoryLearner,
  entryReadFloorArmedBy,
} from './workerRuntime.js';
import { horseDecisionShard } from './shard.js';
import { measureRelativeCost } from '../../testing/relativeCost.js';
import {
  SETTLE_NEAR_LIMIT,
  settledCostLine,
  unsettledCostMessage,
} from '../../testing/settledCost.js';
import { oopAsk, oopDeal, OOP_OPENER_ID } from '../HorseOopReraiseRangeHolds.test-support.js';
import { completedHandActionsForMind } from './completedHandActions.js';
import { bettingStructureFor } from '../BettingStructure.js';
import type { ObserveCompletedHandRequest } from './protocol.js';

const OPT = 'preflopRaiseReadsTheFloorRecordWindowed';
const T0 = Date.UTC(2026, 11, 20, 18, 0, 0);
const GAMES = [
  { variant: 'nlh', mode: 'cash' as const },
  { variant: 'plo4', mode: 'cash' as const },
  { variant: 'plo5', mode: 'cash' as const },
  { variant: 'plo6', mode: 'cash' as const },
  { variant: 'nlh', mode: 'tournament' as const },
  { variant: 'plo4', mode: 'cash' as const },
];
const PLAYERS = Array.from(
  { length: 16 },
  (_, i) => `b2fa00${i.toString(16).padStart(2, '0')}-0000-4000-8000-000000000000`
);
const TABLES = Array.from(
  { length: 12 },
  (_, i) => `b2fb00${i.toString(16).padStart(2, '0')}-0000-4000-8000-000000000000`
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
const raising = (u: string): number => 0.05 + 0.06 * ((PLAYERS.indexOf(u) * 5) % 8);
const looseness = (u: string): number => 0.25 + 0.06 * (PLAYERS.indexOf(u) % 9);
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
  const r = rng(index * 2654435761 + 23);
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
  let raised = false;
  for (const seat of [2, 3, 0, 1]) {
    const u = seats[seat]!;
    if (!raised && r() < raising(u)) {
      push(seat, 'raise', 6, 'preflop');
      raised = true;
      live.push(seat);
    } else if (seat === 1 && !raised) {
      push(seat, 'check', 0, 'preflop');
      live.push(seat);
    } else if (r() < looseness(u)) {
      push(seat, 'call', raised ? 6 : 2, 'preflop');
      live.push(seat);
    } else push(seat, 'fold', 0, 'preflop');
  }
  if (live.length >= 2) {
    const bettor = live[live.length - 1]!;
    push(bettor, 'bet', 6, 'flop');
    for (const seat of live) {
      if (seat === bettor) continue;
      if (r() < 0.4) push(seat, 'fold', 0, 'flop');
      else push(seat, 'call', 6, 'flop');
    }
  }
  return { index, table: TABLES[t]!, game, number: 2_000_000 + index, seats, actions, at: clock };
}
const HANDS: Hand[] = Array.from({ length: N }, (_, i) => makeHand(i));
function completion(h: Hand): ObserveCompletedHandRequest {
  return {
    type: 'OBSERVE_COMPLETED_HAND',
    requestId: h.index + 1,
    generation: h.number,
    fence: `${h.table}:${h.number}:lease:observe`,
    handKey: `${h.table}:${h.number}`,
    committedHandId: `b2fc${h.index.toString(16).padStart(4, '0')}-0000-4000-8000-000000000000`,
    styleMemoryMode: h.game.mode,
    actions: structuredClone(h.actions),
    bigBlind: 2,
    showdown: null,
    riverCallContext: { variant: h.game.variant, boardCount: 1 },
    scope: readScopeOf(h.game.variant, h.seats.length),
  } as never;
}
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
/** The production arming rule for a worker whose switches say `states`. */
const armedFor = (states: Record<string, string>): boolean => entryReadFloorArmedBy(states);
const ONLY_THIS: Record<string, string> = { [OPT]: 'on' };
const ONLY_13810: Record<string, string> = { observerEntryReadsTheFloorRecordWindowed: 'on' };
function live(
  spec: Spec,
  states: Record<string, string>,
  upTo: number,
  opts: {
    mirrorFiles?: boolean;
    seed?: boolean;
    armedBy?: (s: Record<string, string>) => boolean;
  } = {}
): HorseEntryReadFloor {
  const floor = new HorseEntryReadFloor();
  const on = (opts.armedBy ?? armedFor)(states);
  const owned = (h: Hand) => horseDecisionShard(h.table, spec.workers) === spec.shard;
  const learner = createPersistedMemoryLearner(new HorseStyleEvidenceFloor(() => T0), () => false, {
    floor,
    armed: () => on,
  });
  const start = spec.bootAt ?? 0;
  if (spec.bootAt !== null && on && opts.seed !== false)
    for (let i = start - 1; i >= 0; i--) floor.learn(bootHand(HANDS[i]!), true);
  for (let i = start; i < upTo; i++) {
    if (spec.restartAt != null && i === spec.restartAt) {
      floor.clear();
      if (on) for (let k = i - 1; k >= 0; k--) floor.learn(bootHand(HANDS[k]!), true);
    }
    const h = HANDS[i]!;
    if (!owned(h) && opts.mirrorFiles === false) continue;
    learner(completion(h), owned(h));
  }
  return floor;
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
/** Decision nodes in every game (each table's last hand before the end, so every game is decided). */
const NODE_AT = TABLES.map((_, t) => N - TABLES.length + t);

type Mind = { pfrRateOf(userId: string, s: OpponentStats): number };
const M = HorseMind as unknown as Mind;
/** Today's entry of the Horses deciding on a shard: the hands of the tables that shard owns. */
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
/** A row every seated player has in an entry so the consumer is reached (today's gate met). */
const gateRow = (): OpponentStats => ({ hands: 30, pfr: 3, vpip: 9 }) as never;
/** Read a node: the pfr view (as the read view lays it) and the consumer's rate per seated player. */
function readNode(floor: HorseEntryReadFloor | null, entry: HorseMindSandbox, at: number): string {
  const h = HANDS[at]!;
  const view = floor
    ? floor.pfrView(h.seats, h.game.variant, h.game.mode, h.at - 60_000)
    : new Map<string, FloorPfrRead>();
  const sb: HorseMindSandbox = { ...entry, stats: new Map(entry.stats) };
  for (const u of h.seats)
    if (!sb.stats.get(u) || sb.stats.get(u)!.hands < 8) sb.stats.set(u, gateRow());
  if (view.size) sb.floorPfrReads = view;
  const out = HorseMind.runInSandbox(sb, () =>
    h.seats.map((u) => [u, M.pfrRateOf(u, sb.stats.get(u)!)])
  );
  takeFloorPfrRead();
  return JSON.stringify([[...view.entries()].sort(), out]);
}

describe('preflopRaiseReadsTheFloorRecordWindowed', () => {
  it('B1 fixture: hands reach every shard of 4 and of 8, every game, and players raise at different rates', () => {
    for (const w of [4, 8])
      expect(new Set(TABLES.map((t) => horseDecisionShard(t, w))).size).toBeGreaterThanOrEqual(
        w === 4 ? 4 : 6
      );
    const f = live({ workers: 1, shard: 0, bootAt: null }, ONLY_THIS, N);
    expect(f.stats().filed).toBe(N);
    const rates = new Set<string>();
    for (const g of GAMES)
      for (const r of f.pfrView(PLAYERS, g.variant, g.mode, HANDS[N - 1]!.at).values())
        if (r.hands >= 8) rates.add((r.pfr / r.hands).toFixed(3));
    expect(rates.size).toBeGreaterThan(5);
  });

  it('R1 arming: the one floor is armed while either floor option is on, and never with both off', () => {
    expect(entryReadFloorArmedBy({})).toBe(false);
    expect(
      entryReadFloorArmedBy({ [OPT]: 'off', observerEntryReadsTheFloorRecordWindowed: 'off' })
    ).toBe(false);
    expect(entryReadFloorArmedBy({ [OPT]: 'shadow' })).toBe(false);
    expect(entryReadFloorArmedBy(ONLY_THIS)).toBe(true);
    expect(entryReadFloorArmedBy(ONLY_13810)).toBe(true);
  });

  it('B1 ON: every worker (1, 4 x 1, 8 x 1, booted late, restarted) gives every node the same pfr window and the same pfr rate', () => {
    for (const at of NODE_AT) {
      const ref = readNode(live(SPECS[0]!, ONLY_THIS, at), entryOf(SPECS[0]!, at), at);
      expect(ref).toContain('"pfr"');
      const differ = SPECS.filter(
        (s) => readNode(live(s, ONLY_THIS, at), entryOf(s, at), at) !== ref
      ).map((s) => JSON.stringify(s));
      expect(differ).toEqual([]);
    }
  });

  it("B1 OFF, the same fixture: the floor holds nothing and today's per-shard pfr rates differ (asserted)", () => {
    const at = NODE_AT[3]!;
    for (const s of SPECS) expect(live(s, {}, at).stats().entries).toBe(0);
    const reads = new Set(
      SPECS.filter((s) => s.workers === 4 && s.bootAt === null && s.restartAt == null).map((s) =>
        readNode(null, entryOf(s, at), at)
      )
    );
    expect(reads.size).toBeGreaterThan(1);
  });

  it('B1 mutants: no mirror filing, no boot seed, or a floor armed only by observerEntryReadsTheFloorRecordWindowed: the ON law fails', () => {
    const at = NODE_AT[5]!;
    const entry = HorseMind.createSandbox();
    const ref = readNode(live(SPECS[0]!, ONLY_THIS, at), entry, at);
    const noMirror = SPECS.filter((s) => s.workers > 1).map((s) =>
      readNode(live(s, ONLY_THIS, at, { mirrorFiles: false }), entry, at)
    );
    expect(noMirror.some((r) => r !== ref)).toBe(true);
    const noSeed = SPECS.filter((s) => s.bootAt !== null).map((s) =>
      readNode(live(s, ONLY_THIS, at, { seed: false }), entry, at)
    );
    expect(noSeed.some((r) => r !== ref)).toBe(true);
    const old = (st: Record<string, string>) =>
      st.observerEntryReadsTheFloorRecordWindowed === 'on';
    expect(readNode(live(SPECS[0]!, ONLY_THIS, at, { armedBy: old }), entry, at)).not.toBe(ref);
  });

  it('B2: a hand in the boot read and then owned or mirrored, mirrored before the seed, delivered twice, or filed with both options on is counted once', () => {
    const h = HANDS[10]!;
    const one = new HorseEntryReadFloor();
    one.learn(bootHand(h), true);
    const ref = JSON.stringify([
      ...one.pfrView(h.seats, h.game.variant, h.game.mode, h.at + 1).entries(),
    ]);
    expect(ref).toContain('"hands":1');
    for (const order of [
      ['boot', 'owned'],
      ['boot', 'mirror'],
      ['mirror', 'boot'],
      ['owned', 'owned'],
      ['mirror', 'mirror'],
    ])
      for (const states of [ONLY_THIS, { ...ONLY_THIS, ...ONLY_13810 }]) {
        const f = new HorseEntryReadFloor();
        const learner = createPersistedMemoryLearner(
          new HorseStyleEvidenceFloor(() => T0),
          () => false,
          { floor: f, armed: () => armedFor(states) }
        );
        for (const step of order)
          if (step === 'boot') f.learn(bootHand(h), true);
          else learner(completion(h), step === 'owned');
        expect(
          JSON.stringify([...f.pfrView(h.seats, h.game.variant, h.game.mode, h.at + 1).entries()])
        ).toBe(ref);
      }
  });

  it('B2: the pfr rate is computed from the floor window alone, never added to the entry counters', () => {
    const at = NODE_AT[0]!;
    const floor = live(SPECS[0]!, ONLY_THIS, at);
    const h = HANDS[at]!;
    const view = floor.pfrView(h.seats, h.game.variant, h.game.mode, h.at - 60_000);
    const u = h.seats.find((x) => (view.get(x)?.hands ?? 0) >= 8);
    expect(u).toBeDefined();
    const sb = HorseMind.createSandbox();
    const row = { hands: 1000, pfr: 999, vpip: 999 } as never as OpponentStats;
    sb.stats.set(u!, row);
    sb.floorPfrReads = view;
    const rate = HorseMind.runInSandbox(sb, () => M.pfrRateOf(u!, row));
    expect(rate).toBe(view.get(u!)!.pfr / view.get(u!)!.hands);
    expect(sb.stats.get(u!)!.pfr).toBe(999);
    // a window under 8 hands leaves today's rate; no window leaves today's rate
    sb.floorPfrReads = new Map([[u!, { hands: 7, pfr: 7 }]]);
    expect(HorseMind.runInSandbox(sb, () => M.pfrRateOf(u!, row))).toBe(999 / 1000);
    delete sb.floorPfrReads;
    expect(HorseMind.runInSandbox(sb, () => M.pfrRateOf(u!, row))).toBe(999 / 1000);
    takeFloorPfrRead();
  });

  it('B3: a decision read after later hands were learned reads the same window; a hand older than 24 h is out; the window is the newest 400', () => {
    for (const at of [NODE_AT[0]!, NODE_AT[7]!]) {
      const before = readNode(live(SPECS[1]!, ONLY_THIS, at), HorseMind.createSandbox(), at);
      const after = readNode(live(SPECS[1]!, ONLY_THIS, N), HorseMind.createSandbox(), at);
      expect(after).toBe(before);
      // mutant: no as-of cut (the floor's newest hands, after the decision) reads a different window
      const h = HANDS[at]!;
      const full = live(SPECS[1]!, ONLY_THIS, N);
      const newest = HANDS[N - 1]!.at + 1;
      expect(full.pfrView(h.seats, h.game.variant, h.game.mode, newest).size).toBeGreaterThan(0);
      expect(
        JSON.stringify([...full.pfrView(h.seats, h.game.variant, h.game.mode, newest).entries()])
      ).not.toBe(
        JSON.stringify([
          ...full.pfrView(h.seats, h.game.variant, h.game.mode, h.at - 60_000).entries(),
        ])
      );
    }
    const f = new HorseEntryReadFloor();
    const h = HANDS[0]!;
    f.learn(bootHand(h), true);
    expect(f.pfrView(h.seats, h.game.variant, h.game.mode, h.at + 1).size).toBeGreaterThan(0);
    expect(
      f.pfrView(h.seats, h.game.variant, h.game.mode, h.at + ENTRY_READ_FLOOR_WINDOW_MS + 1).size
    ).toBe(0);
    expect(f.pfrView(h.seats, h.game.variant, h.game.mode, h.at - 1).size).toBe(0);
    const g = new HorseEntryReadFloor();
    const u = h.seats[2]!;
    for (let k = 0; k < FLOOR_PFR_WINDOW_HANDS + 50; k++) {
      const b = bootHand(h);
      b.handKey = `${h.table}:${3_000_000 + k}`;
      b.actions = (b.actions as Array<Record<string, unknown>>).map((a) => ({
        ...a,
        timestamp: Number(a.timestamp) + k * 1000,
      })) as never;
      g.learn(b, true);
    }
    const last = h.at + (FLOOR_PFR_WINDOW_HANDS + 50) * 1000;
    expect(g.pfrView([u], h.game.variant, h.game.mode, last).get(u)!.hands).toBe(
      FLOOR_PFR_WINDOW_HANDS
    );
  });

  it("B0: the added pfr counter leaves observerEntryReadsTheFloorRecordWindowed's three windows exactly the six-counter sums", () => {
    const f = live(SPECS[0]!, ONLY_13810, N);
    expect(ENTRY_READ_FLOOR_FIELDS.slice(0, 6)).toEqual([
      'hands',
      'vpip',
      'folds',
      'facedAggr',
      'ctBets',
      'ctProbes',
    ]);
    const at = HANDS[N - 1]!.at + 1;
    for (const g of GAMES.filter(
      (x, i) => GAMES.findIndex((y) => y.variant === x.variant && y.mode === x.mode) === i
    )) {
      const view = f.view(PLAYERS, g.variant, g.mode, at);
      for (const u of PLAYERS) {
        // the same windows recomputed from the hands' own deltas (first six counters only)
        const mine = HANDS.filter(
          (h) => h.game.variant === g.variant && h.game.mode === g.mode && h.seats.includes(u)
        )
          .map((h) => entryReadFloorDeltaOf(bootHand(h)).get(u))
          .filter((d): d is number[] => !!d);
        const last100 = mine.slice(-100);
        const last400 = mine.slice(-400);
        const sum = (rows: number[][], k: number) => rows.reduce((a, d) => a + d[k]!, 0);
        const r = view.get(u);
        if (!mine.length) {
          expect(r).toBeUndefined();
          continue;
        }
        expect(r).toEqual({
          hands: sum(last100, 0),
          vpip: sum(last100, 1),
          folds: sum(last100, 2),
          facedAggr: sum(last100, 3),
          ctBets: sum(last400, 4),
          ctProbes: sum(last400, 5),
        });
      }
    }
  });

  it("B0: off, nothing is laid and the rate is today's; with only observerEntryReadsTheFloorRecordWindowed on, a real decision is the same as with this option off", () => {
    const row = { hands: 40, pfr: 2, vpip: 12 } as never as OpponentStats;
    const sb = HorseMind.createSandbox();
    sb.stats.set(OOP_OPENER_ID, row);
    expect(HorseMind.runInSandbox(sb, () => M.pfrRateOf(OOP_OPENER_ID, row))).toBe(2 / 40);
    const L = HorseMind as unknown as {
      stats: Map<string, OpponentStats>;
      scoped: Map<string, OpponentStats>;
      floorPfrReads: Map<string, FloorPfrRead> | null;
    };
    const base = { telemetry: false, observeMind: false };
    let changed = 0;
    for (let i = 0; i < 24; i++) {
      const spec = {
        game: 'nlh' as const,
        pos: 'bb_co' as const,
        depthBB: 100,
        hole: oopDeal('nlh', i),
        threeTo: null,
      };
      const ask = (opts: Record<string, unknown>, window: FloorPfrRead | null) => {
        try {
          return JSON.stringify(
            oopAsk(spec as never, opts, [], 3000 + i, OOP_OPENER_ID, () => {
              L.stats.set(OOP_OPENER_ID, { ...row });
              for (const size of ['hu', 'short', 'full'])
                L.scoped.set(`holdem:${size}|${OOP_OPENER_ID}`, { ...row });
              L.floorPfrReads = window ? new Map([[OOP_OPENER_ID, window]]) : null;
            }).kind
          );
        } finally {
          L.floorPfrReads = null;
        }
      };
      const off = ask(base, null);
      // only #13810 on: the read view lays no pfr map, so the decision is this option's off decision
      expect(ask({ ...base, observerEntryReadsTheFloorRecordWindowed: true }, null)).toBe(off);
      // this option on with a maniac's window (0.45) over a nit's entry (0.05): the rate the caller reads moves
      if (ask({ ...base, [OPT]: true }, { hands: 400, pfr: 180 }) !== off) changed++;
    }
    takeFloorPfrRead();
    takeEntryFloorRead();
    console.log(
      `[${OPT}] oop nodes whose action moved with a maniac's window over a nit's entry: ${changed} of 24`
    );
    // a real consumer the decision reads (isLagBully: vpip >= 0.48 and pfr >= 0.28) answers from the window when on
    const loose = {
      hands: 40,
      pfr: 2,
      vpip: 24,
      postAggr: 0,
      postPassive: 0,
    } as never as OpponentStats;
    const lag = (window: FloorPfrRead | null): boolean => {
      const box = HorseMind.createSandbox();
      box.stats.set(OOP_OPENER_ID, loose);
      if (window) box.floorPfrReads = new Map([[OOP_OPENER_ID, window]]);
      return HorseMind.runInSandbox(box, () => HorseMind.isLagBully(OOP_OPENER_ID));
    };
    expect(lag(null)).toBe(false);
    expect(lag({ hands: 400, pfr: 180 })).toBe(true);
    expect(lag({ hands: 7, pfr: 7 })).toBe(false);
    takeFloorPfrRead();
  }, 300_000);

  it('B4: the floor with the added counter at its caps stays within 32 MB (estimate) and 64 MB (measured); seeding 60,000 hands is inside 30 s of compute', () => {
    const f = new HorseEntryReadFloor();
    const before = (globalThis.gc?.(), v8.getHeapStatistics().used_heap_size);
    const started = performance.now();
    let n = 0;
    for (let k = 0; n < 60_000; k++)
      for (const h of HANDS) {
        if (n >= 60_000) break;
        const b = bootHand(h);
        b.handKey = `x${k}${h.table}:${h.number}`;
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
    console.log(
      `[${OPT}] floor at 60,000 seeded hands: estimate ${(f.approxBytes() / 1048576).toFixed(1)} MB, measured growth ${(Math.max(0, used) / 1048576).toFixed(1)} MB, ${ms.toFixed(0)} ms`
    );
    expect(f.approxBytes()).toBeLessThan(32 * 1024 * 1024);
    expect(Math.max(0, used)).toBeLessThan(64 * 1024 * 1024);
    expect(ms).toBeLessThan(30_000);
  });

  it('B5: a decision with the option on (the pfr view laid and read) costs at most 1.10 times the same decision off', () => {
    const at = NODE_AT[0]!;
    const floor = live(SPECS[0]!, ONLY_THIS, at);
    const entry = entryOf(SPECS[0]!, at);
    const FIX = JSON.parse(
      readFileSync(new URL('../HorseOopReraiseRangeHolds.fixture.json', import.meta.url), 'utf8')
    ) as { opts: Record<string, unknown> };
    const base = { ...FIX.opts, telemetry: false, observeMind: false };
    const ON = { ...base, [OPT]: true };
    const OFF = { ...base, [OPT]: false };
    const spots = Array.from({ length: 24 }, (_, i) => ({
      spec: {
        game: (['plo4', 'plo5', 'nlh'] as const)[i % 3],
        pos: 'bb_co' as const,
        depthBB: [100, 300, 800][i % 3]!,
        hole: oopDeal((['plo4', 'plo5', 'nlh'] as const)[i % 3], i),
        threeTo: null,
      },
      seed: 1000 + i,
      at: NODE_AT[i % NODE_AT.length]!,
    }));
    // the option's added work per decision, as production does it: the read view's pfrView over the seated players, the
    // decision state laid with the map, and the consumer's rate for each seated player
    const rows = new Map(
      NODE_AT.map((at) => [
        at,
        HANDS[at]!.seats.map((u) => [u, entry.stats.get(u) ?? gateRow()] as const),
      ])
    );
    const optionWork = (at: number): void => {
      const h = HANDS[at]!;
      const view = floor.pfrView(h.seats, h.game.variant, h.game.mode, h.at - 60_000);
      HorseMind.runInSandbox({ ...entry, floorPfrReads: view }, () => {
        for (const [u, row] of rows.get(at)!) M.pfrRateOf(u, row);
      });
      takeFloorPfrRead();
    };
    const cost = measureRelativeCost(
      () => {
        for (const s of spots) {
          optionWork(s.at);
          oopAsk(s.spec as never, ON, [], s.seed);
        }
      },
      () => {
        for (const s of spots) oopAsk(s.spec as never, OFF, [], s.seed);
      },
      { warmupRounds: 3, rounds: 15, settle: SETTLE_NEAR_LIMIT }
    );
    console.log(
      `[${OPT}] cost of 24 decisions: on ${cost.subjectMs.toFixed(1)} ms, off ${cost.referenceMs.toFixed(1)} ms, ratio ${cost.ratio.toFixed(3)}`
    );
    console.info(settledCostLine('preflopRaiseReadsTheFloorRecordWindowed', cost));
    expect(cost.settled, unsettledCostMessage(cost)).toBe(true);
    expect(cost.ratio).toBeLessThanOrEqual(1.1);
    // and a real cost fails it: a quarter of the option-off decisions made once more on the option's side
    const more = measureRelativeCost(
      () => {
        for (const s of spots) {
          optionWork(s.at);
          oopAsk(s.spec as never, ON, [], s.seed);
        }
        for (const s of spots.slice(0, 6)) oopAsk(s.spec as never, OFF, [], s.seed);
      },
      () => {
        for (const s of spots) oopAsk(s.spec as never, OFF, [], s.seed);
      },
      { warmupRounds: 3, rounds: 15, settle: SETTLE_NEAR_LIMIT }
    );
    console.info(settledCostLine('preflopRaiseReadsTheFloorRecordWindowed, added cost', more));
    expect(more.settled, unsettledCostMessage(more)).toBe(true);
    expect(more.ratio).toBeGreaterThan(1.1);
  }, 600_000);

  it('NO UNGATED LOAD: both floor options off, the learner files nothing and the boot reads nothing; this option alone arms the seed', async () => {
    mock.from.mockReset();
    const f = new HorseEntryReadFloor();
    let seeds = 0;
    const arming = new EntryReadFloorArming(f, async (learn) => {
      seeds++;
      learn(bootHand(HANDS[0]!));
    });
    arming.useSwitchProbe(() => armedFor({}));
    await bootEntryReadFloor(arming);
    expect(seeds).toBe(0);
    expect(mock.from).not.toHaveBeenCalled();
    const learner = createPersistedMemoryLearner(
      new HorseStyleEvidenceFloor(() => T0),
      () => false,
      {
        floor: f,
        armed: () => arming.armed,
      }
    );
    learner(completion(HANDS[1]!), true);
    expect(f.stats().entries).toBe(0);
    const g = new HorseEntryReadFloor();
    let seeded = 0;
    const armingOn = new EntryReadFloorArming(g, async (learn) => {
      seeded++;
      learn(bootHand(HANDS[0]!));
    });
    armingOn.useSwitchProbe(() => armedFor(ONLY_THIS));
    await bootEntryReadFloor(armingOn);
    expect(seeded).toBe(1);
    expect(g.stats().entries).toBeGreaterThan(0);
  });

  it('static: the read view lays the pfr map only under this option and awaits nothing; the receipt module imports nothing; the boot peek and the job arming ask entryReadFloorArmedBy', () => {
    const src = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
    const code = (file: string): string =>
      readFileSync(join(src, file), 'utf8')
        .replace(/\/\*[\s\S]*?\*\//g, '')
        .replace(/^\s*\/\/.*$/gm, '');
    const reads = code('engine/horseDecision/observerReads.ts');
    const run = reads.slice(reads.indexOf('  run<T>('), reads.indexOf('  receipt(request'));
    expect(run).toMatch(/if \(floorPfrOn\) \{\s*floorPfrReads = this\.entryReadFloor\.pfrView\(/);
    expect(run).toContain(`const floorPfrOn = carriedOpts?.${OPT} === true;`);
    expect(run.match(/\.pfrView\(/g)?.length).toBe(1);
    expect(run).not.toMatch(/\bawait\b/);
    expect(code('engine/horseDecision/floorPfrReadReceipt.ts')).not.toMatch(/\bimport\b/);
    expect(code('engine/horseDecision/worker.ts')).toMatch(
      /useSwitchProbe\(\(\) =>\s*entryReadFloorArmedBy\(/
    );
    expect(code('engine/horseDecision/workerRuntime.ts')).toMatch(
      /\.set\(\s*entryReadFloorArmedBy\(states\)\s*\)/
    );
    expect(code('engine/horseDecision/workerRuntime.ts')).toContain(`'${OPT}',`);
  });
});
