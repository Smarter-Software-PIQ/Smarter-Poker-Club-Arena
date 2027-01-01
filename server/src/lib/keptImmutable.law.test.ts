/**
 * LAW: WHAT A HORSE KNOWS OF AN OPPONENT IS WALKED ONCE, NOT FOUR TIMES A DECISION (2026-12-31).
 *
 * 8 to 10 PM the engine's main thread ran out: every database answer between two hands waited for its turn, and up
 * to a quarter of tournament hands started late. A CPU sample found the opponent packets of the Horse requests to
 * be the largest single thing it did: rebuilt, keyed, measured and copied in full for every decision, although a
 * player's record only changes when he plays a hand.
 *
 * This law holds the cost by COUNTING the values read (never by a clock), and holds that nothing else changed: the
 * decision key, the size allowance and the posted copy are what they were for the same values, and the live
 * profiles the packets are built from stay writable.
 */
import { setFlagsFromString } from 'node:v8';
import { runInNewContext } from 'node:vm';
import { describe, expect, it, vi } from 'vitest';
import {
  horseRequestAllowanceMetrics,
  HorseRequestCapacityError,
} from '../engine/horseDecision/requestRetentionBudget.js';
import { buildHorseDecisionKey } from '../engine/horseDecision/protocol.js';
import {
  applyHudHand,
  emptyHudProfile,
  handRecordFromRow,
  setOpponentRecordSections,
  type HudHandRecord,
} from '../engine/opponentHud/OpponentHudProfile.js';
import { OpponentHudStore } from '../services/OpponentHudStore.js';
import { detachPlain } from './detachPlain.js';
import { keepImmutable, keptImmutable } from './keptImmutable.js';
import { RecentlyUsed } from './recentlyUsed.js';

let seed = 20261231;
const rnd = () => (seed = (seed * 48271) % 2147483647) / 2147483647;
const pick = <T>(xs: readonly T[]): T => xs[Math.floor(rnd() * xs.length)]!;
const LEAVES = [
  0,
  -0,
  1.25,
  -7e-9,
  1e21,
  '',
  'As',
  'a\u0000é"\\',
  '\ud800',
  true,
  false,
  null,
  undefined,
];
const keyOf = (value: unknown) =>
  buildHorseDecisionKey({
    fence: 'f',
    decisionTimeMs: 0,
    player: {},
    gameState: {},
    opponentRecord: value,
  } as unknown as Parameters<typeof buildHorseDecisionKey>[0]);

/** The same random record twice over: once plain, once with some of its parts kept immutable. */
function twins(depth: number): [unknown, unknown] {
  const kind = depth <= 0 ? 'leaf' : pick(['leaf', 'object', 'array', 'object']);
  if (kind === 'leaf') {
    const leaf = pick(LEAVES);
    return [leaf, leaf];
  }
  const plain: Record<string, unknown> = {};
  const kept: Record<string, unknown> = {};
  const n = Math.floor(rnd() * 5);
  for (let i = 0; i < n; i++) {
    const k = kind === 'array' ? String(i) : pick(['b', 'a', '10', '9', 'user_id', '', 'é']);
    [plain[k], kept[k]] = twins(depth - 1);
  }
  const shape = (o: Record<string, unknown>) =>
    kind === 'array' ? Object.values(o).map((x) => (x === undefined ? null : x)) : o;
  const out = shape(kept);
  return [shape(plain), rnd() < 0.5 ? keepImmutable(out) : out];
}

describe('a kept value answers exactly what it answered before it was kept', () => {
  it('a getter, a named property on a list and a mostly empty list are never kept (2027-01-01)', () => {
    let ran = 0;
    const getter = {
      get x() {
        ran += 1;
        return 1;
      },
    };
    const named = Object.assign([1, 2], { extra: 3 });
    const holeAndName = Object.assign([1, , 3], { extra: 3 }); // eslint-disable-line no-sparse-arrays
    const empty: number[] = [];
    empty[70_000] = 1;
    for (const odd of [getter, named, holeAndName, empty])
      for (const value of [odd, { inside: odd }, [odd]]) {
        expect(keptImmutable(keepImmutable(value) as object)).toBeUndefined();
      }
    expect(ran).toBe(0);
    // so each meets the walk that refuses it, or counts it, as it always did
    for (const refused of [getter, empty])
      expect(() => horseRequestAllowanceMetrics({ refused })).toThrow(HorseRequestCapacityError);
    expect(ran).toBe(0);
    expect(horseRequestAllowanceMetrics({ named }).nodes).toBe(5);
    // a full list is kept whatever it holds
    for (const list of [[], [undefined], [null, 'a', [1]]])
      expect(keptImmutable(keepImmutable(list))).toBeDefined();
  });
  it('2,000 random records: same key, same allowance, same copy, first time and again', () => {
    for (let i = 0; i < 2000; i++) {
      const [plain, kept] = twins(5);
      for (let again = 0; again < 2; again++) {
        expect(keyOf({ x: kept })).toBe(keyOf({ x: plain }));
        expect(horseRequestAllowanceMetrics({ x: kept })).toEqual(
          horseRequestAllowanceMetrics({ x: plain })
        );
        expect(detachPlain({ x: kept })).toStrictEqual(structuredClone({ x: plain }));
      }
    }
  });
  it('a kept value too large for a request is refused every time, exactly like a plain one', () => {
    const big = keepImmutable({ rows: Array.from({ length: 70_000 }, () => 1) });
    for (let i = 0; i < 2; i++)
      expect(() => horseRequestAllowanceMetrics({ big })).toThrow(HorseRequestCapacityError);
    // under the limit alone, over it together
    const part = keepImmutable({ rows: Array.from({ length: 40_000 }, () => 1) });
    for (let i = 0; i < 2; i++) {
      expect(() => horseRequestAllowanceMetrics({ part })).not.toThrow();
      expect(() => horseRequestAllowanceMetrics([part, part])).toThrow(HorseRequestCapacityError);
    }
  });
  it('it is frozen all the way down, and anything but plain data is never kept', () => {
    const v = keepImmutable({ a: { b: [1, { c: 2 }] } });
    expect(() => ((v.a.b[1] as { c: number }).c = 3)).toThrow(TypeError);
    expect(() => v.a.b.push(4)).toThrow(TypeError);
    for (const odd of [new Map(), new Date(0), { inside: new Set([1]) }, () => 1])
      expect(keptImmutable(keepImmutable(odd) as object)).toBeUndefined();
  });
});

const U = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const T0 = 1_798_700_000_000;
function hand(users: number[], n: number): HudHandRecord {
  const at = T0 - 86_400_000 + n * 1000;
  return handRecordFromRow({
    id: `30000000-0000-4000-8000-${String(n).padStart(12, '0')}`,
    table_id: 't',
    tournament_id: null,
    hand_number: n,
    game_variant: 'nlh',
    public_memory_domain: { speed: 'table' },
    small_blind: 1,
    big_blind: 2,
    community_cards: [],
    started_at: new Date(at - 20_000).toISOString(),
    ended_at: new Date(at).toISOString(),
    winners: [{ userId: U(users[n % users.length]!), amount: 8 }],
    showdown: [],
    players: users.map((u, i) => ({
      userId: U(u),
      username: `p${u}`,
      seat: i + 1,
      stack: 400,
      cards: [],
    })),
    actions: [
      { seat: 1, userId: U(users[0]!), stage: 'preflop', action: 'sb', amount: 1 },
      { seat: 2, userId: U(users[1]!), stage: 'preflop', action: 'bb', amount: 2 },
      ...users.slice(2).map((u, i) => ({
        seat: i + 3,
        userId: U(u),
        stage: 'preflop',
        action: (n + i) % 3 ? 'fold' : 'raise',
        amount: (n + i) % 3 ? 0 : 6,
      })),
    ],
  } as never) as HudHandRecord;
}
const USERS = [1, 2, 3, 4, 5, 6, 7, 8, 9];
interface Entry {
  profile: ReturnType<typeof emptyHudProfile>;
  seq: number;
}
function seededStore(now: () => number = () => T0) {
  setOpponentRecordSections(true);
  const store = new OpponentHudStore({ now } as never) as unknown as {
    cache: Map<string, Entry>;
    recordPacketFor(i: unknown): object;
    packetFor(i: unknown): object;
  };
  Object.assign(store, { armedState: true, recordArmedState: true, horseArmedState: true });
  for (const u of USERS) {
    const profile = emptyHudProfile(U(u), 'nlh');
    for (let n = 0; n < 60; n++) applyHudHand(profile, hand(USERS, n));
    store.cache.set(`nlh|${U(u)}`, {
      state: 'ready',
      profile,
      seq: 0,
      dirty: false,
      rev: 1,
    } as never);
  }
  const packets = (hero: number) => ({
    ...store.recordPacketFor({
      family: 'nlh',
      mode: 'cash',
      size: 'full',
      speed: 'table',
      heroId: U(hero),
      opponentIds: USERS.map(U),
    }),
    ...store.packetFor({
      family: 'nlh',
      cash: true,
      heroId: U(hero),
      opponentIds: USERS.map(U),
      street: 'preflop',
      atMs: now(),
      bigBlind: 2,
    }),
  });
  return { store, packets };
}
/** How many values a walk that stops at kept values reads, and how many there are. */
function values(v: unknown, stopAtKept: boolean): number {
  if (v === null || typeof v !== 'object') return 1;
  if (stopAtKept && keptImmutable(v) !== undefined) return 1;
  return 1 + Object.values(v).reduce((n: number, x) => n + values(x, stopAtKept), 0);
}

describe('the opponent packets of a real store', () => {
  it('cost each walk of a decision a few kept values per opponent, whatever they hold', () => {
    const { packets } = seededStore();
    const p = packets(1);
    expect(Object.keys(p).sort()).toEqual(['opponentHud', 'opponentRecord']);
    const all = values(p, false);
    // eight thin records here; a busy player's holds about ten times as much under the same few kept values
    expect(all).toBeGreaterThan(1000);
    expect(values(p, true)).toBeLessThanOrEqual(8 * 7 + 20);
  });
  it('are measured the first time without an object per value they hold (2027-01-01)', () => {
    const { packets } = seededStore();
    const p = packets(1);
    const held = values(p, false);
    const descriptor = vi.spyOn(Object, 'getOwnPropertyDescriptor');
    try {
      horseRequestAllowanceMetrics(p);
      expect(held).toBeGreaterThan(1000);
      // what is not kept is still checked a property at a time, and it is a few values per opponent
      expect(descriptor.mock.calls.length).toBeLessThanOrEqual(8 * 7 + 20);
    } finally {
      descriptor.mockRestore();
    }
  });
  it('are the same objects for every opponent who decides, until that player plays another hand', () => {
    const { store, packets } = seededStore();
    type P = {
      opponentRecord: Record<'opponents' | 'bet' | 'sty' | 'wag' | 'pf', Record<string, unknown>>;
      opponentHud: { opp: Record<string, unknown>; pri: unknown };
    };
    const [a, b] = [packets(1) as P, packets(2) as P];
    for (const part of ['opponents', 'sty', 'wag', 'pf'] as const)
      expect(a.opponentRecord[part][U(3)], part).toBe(b.opponentRecord[part][U(3)]);
    expect(a.opponentHud.opp[U(3)]).toBe(b.opponentHud.opp[U(3)]);
    expect(a.opponentHud.pri).toBe(b.opponentHud.pri);
    // he plays a hand: his profile takes it (nothing of it was frozen) and only his parts are new
    const e = store.cache.get(`nlh|${U(3)}`)!;
    expect(applyHudHand(e.profile, hand(USERS, 61))).toBeNull();
    e.seq += 1;
    const after = packets(1) as P;
    expect(after.opponentRecord.opponents[U(3)]).not.toEqual(a.opponentRecord.opponents[U(3)]);
    expect(after.opponentHud.opp[U(3)]).not.toEqual(a.opponentHud.opp[U(3)]);
    expect(after.opponentRecord.opponents[U(4)]).toBe(a.opponentRecord.opponents[U(4)]);
    // and a store that never kept anything builds the same packets
    const fresh = seededStore();
    const f = fresh.store.cache.get(`nlh|${U(3)}`)!;
    applyHudHand(f.profile, hand(USERS, 61));
    expect(fresh.packets(1)).toEqual(after);
  });
});

/**
 * WHAT IS KEPT COSTS WHAT IT WEIGHS (2026-12-31, the same evening). The first release of the kept values remembered
 * each one's text as the chain of pieces it was appended from: 700 KB of small live objects for a 50 KB text. Heap the
 * engine could not free went from 1.0 to 1.8 GB, and every full collection stopped every table for over half a second.
 */
describe('what is kept stays small', () => {
  it('a remembered text is one flat block, not the pieces it was written from', () => {
    setFlagsFromString('--expose-gc');
    const gc = runInNewContext('gc') as () => void;
    const live = () => {
      gc();
      gc();
      const m = process.memoryUsage();
      return m.heapUsed + m.external;
    };
    const held = Array.from({ length: 400 }, (_, n) =>
      keepImmutable(
        Object.fromEntries(Array.from({ length: 300 }, (_x, i) => [`f${i}`, i * 1.5 + n]))
      )
    );
    const before = live();
    for (const value of held) keyOf(value);
    const grew = live() - before;
    let text = 0;
    for (const value of held) text += keptImmutable(value)!.canonical!.length;
    expect(text).toBeGreaterThan(400 * 3_000);
    // (each text is under the writer's 16 KB chunk, as an opponent's parts are: that is where the chain survived)
    // the chain of pieces measures about fourteen times its text; a flat block is the text and little else
    expect(grew).toBeLessThan(text * 3);
  });

  it('a store keeps one record per opponent however many hands he plays, and drops who has left', () => {
    let now = T0;
    const { store, packets } = seededStore(() => now);
    for (let n = 0; n < 40; n++) {
      for (const u of USERS) {
        const e = store.cache.get(`nlh|${U(u)}`)!;
        applyHudHand(e.profile, hand(USERS, 100 + n));
        e.seq += 1;
      }
      now += 1_000;
      packets(1);
      packets(2);
    }
    const kept = store as unknown as Record<'recordPartCache' | 'packetCache', { size: number }>;
    expect(kept.recordPartCache.size).toBe(USERS.length);
    expect(kept.packetCache.size).toBe(USERS.length);
    // everybody but two leaves: three minutes later only those two are held
    for (const u of USERS.slice(2)) store.cache.delete(`nlh|${U(u)}`);
    now += 3 * 60_000;
    for (const u of USERS.slice(0, 2)) store.cache.get(`nlh|${U(u)}`)!.seq += 1;
    packets(1);
    packets(2);
    expect(kept.recordPartCache.size).toBe(2);
    expect(kept.packetCache.size).toBe(2);
  });

  it('a cache of what is in use drops the idle and the oldest, never what was just used', () => {
    const c = new RecentlyUsed<number>(1_000_000, 3);
    for (const [i, k] of ['a', 'b', 'c'].entries()) c.set(k, i, i);
    expect(c.get('a', 2_000)).toBe(0);
    c.set('d', 3, 2_001);
    expect([c.get('a', 2_002), c.get('b', 2_002), c.size]).toEqual([0, undefined, 3]);
    const idle = new RecentlyUsed<number>(60_000, 100);
    idle.set('left', 1, 0);
    idle.set('plays', 2, 0);
    idle.get('plays', 59_000);
    idle.set('new', 3, 61_000);
    expect([idle.get('left', 61_000), idle.get('plays', 61_000), idle.size]).toEqual([
      undefined,
      2,
      2,
    ]);
  });
});
