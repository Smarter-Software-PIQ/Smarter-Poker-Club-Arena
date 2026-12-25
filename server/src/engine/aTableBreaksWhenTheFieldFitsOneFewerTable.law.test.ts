import { describe, it, expect } from 'vitest';
import {
  TableBalancer,
  type BalancerTable,
  type MoveInstruction,
  type TableBreakPolicy,
} from './TableBalancer.js';

/**
 * LAW (2026-12-10): under the 'fill' policy a tournament table breaks as soon
 * as the field fits on one fewer table, and the surviving tables never differ
 * by more than one player. The 'reserve_spare_seat' policy (the protected
 * events: Free Buys, Nightly 20K, Sunday 200 Deep Stack and its satellites)
 * keeps its earlier answers exactly. See TableBreakPolicy.
 */

const table = (id: string, n: number, maxSeats = 9, reserved: number[] = []): BalancerTable => {
  const players = [];
  let seat = 1;
  while (players.length < n) {
    if (!reserved.includes(seat)) players.push({ userId: `${id}-p${seat}`, seat, stack: 1000 });
    seat++;
  }
  return {
    tableId: id,
    playerCount: n,
    maxSeats,
    players,
    buttonSeat: n >= 3 ? players[0].seat : undefined,
    reservedSeats: reserved,
  };
};

describe('fill policy: a table breaks when the field fits on one fewer table', () => {
  const b = new TableBalancer();

  it('breaks 6/6/5 on 9-max (17 fits on two tables of nine)', () => {
    const all = [table('a', 6), table('b', 6), table('c', 5)];
    expect(b.shouldBreakTable(all[2], all, 'fill')).toBe(true);
    expect(b.shouldBreakTable(all[0], all, 'fill')).toBe(false);
    expect(b.shouldBreakTable(all[1], all, 'fill')).toBe(false);
  });

  it('breaks exactly one of 6/6/6 (18 fits on two) and none of 7/6/6 (19 does not)', () => {
    const eighteen = [table('a', 6), table('b', 6), table('c', 6)];
    expect(
      eighteen.filter((t) => b.shouldBreakTable(t, eighteen, 'fill')).map((t) => t.tableId)
    ).toEqual(['a']);
    const nineteen = [table('a', 7), table('b', 6), table('c', 6)];
    expect(nineteen.some((t) => b.shouldBreakTable(t, nineteen, 'fill'))).toBe(false);
  });

  it('applies to 8-max and 6-max fields the same way', () => {
    const eight = [table('a', 6, 8), table('b', 5, 8), table('c', 5, 8)]; // 16 = 2 x 8
    expect(b.shouldBreakTable(eight[1], eight, 'fill')).toBe(true);
    const six = [table('a', 4, 6), table('b', 4, 6), table('c', 4, 6)]; // 12 = 2 x 6
    expect(b.shouldBreakTable(six[0], six, 'fill')).toBe(true);
  });

  it('does not count a chair a roster row still holds as free', () => {
    const all = [table('a', 6, 9, [9]), table('b', 6), table('c', 5)];
    // Free chairs elsewhere: a has 9-6-1 = 2, b has 3: 5 = c's five players.
    expect(b.shouldBreakTable(all[2], all, 'fill')).toBe(true);
    const tight = [table('a', 6, 9, [8, 9]), table('b', 6), table('c', 5)];
    expect(b.shouldBreakTable(tight[2], tight, 'fill')).toBe(false);
  });

  it('keeps the protected rule exactly as before (the default)', () => {
    const all = [table('a', 6), table('b', 6), table('c', 5)];
    expect(b.shouldBreakTable(all[2], all)).toBe(false);
    expect(b.shouldBreakTable(all[2], all, 'reserve_spare_seat')).toBe(false);
    const sixteen = [table('a', 6), table('b', 5), table('c', 5)];
    expect(b.shouldBreakTable(sixteen[1], sixteen, 'reserve_spare_seat')).toBe(true);
  });
});

describe('pending tournament seats count on both sides of a break', () => {
  const b = new TableBalancer();
  for (const policy of ['fill', 'reserve_spare_seat'] as const) {
    it(`${policy}: never parks a source with an outstanding roster chair`, () => {
      for (const count of [1, 2, 3, 6]) {
        const source = table('a', count, 9, [8, 9]);
        const field =
          count === 6 && policy === 'fill'
            ? [source, table('b', 6), table('c', 6)]
            : [source, table('b', 9 - count)];
        expect(b.shouldBreakTable(source, field, policy)).toBe(false);
        // The last decision still owns the chair even after the first clears.
        source.reservedSeats = [9];
        expect(b.shouldBreakTable(source, field, policy)).toBe(false);
        source.reservedSeats = [];
        expect(b.shouldBreakTable(source, field, policy)).toBe(true);
      }
    });

    it(`${policy}: a destination reservation cannot fund a short or final merge`, () => {
      const source = table('a', 2);
      const target = table('b', 7, 9, [8]);
      expect(b.shouldBreakTable(source, [source, target], policy)).toBe(false);
      expect(b.shouldBreakTable(target, [target, source], policy)).toBe(false);
    });
  }
});

// ─── Simulation: a field busting down to the final table ───────────────────

function rng(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 2 ** 32;
  };
}

function applyMoves(tables: BalancerTable[], moves: MoveInstruction[]) {
  for (const m of moves) {
    const from = tables.find((t) => t.tableId === m.fromTableId)!;
    const to = tables.find((t) => t.tableId === m.toTableId)!;
    const idx = from.players.findIndex((p) => p.userId === m.playerId);
    expect(idx).toBeGreaterThanOrEqual(0);
    const [p] = from.players.splice(idx, 1);
    expect(to.players.some((q) => q.seat === m.toSeat)).toBe(false);
    to.players.push({ ...p, seat: m.toSeat });
    from.playerCount = from.players.length;
    to.playerCount = to.players.length;
  }
}

/** Break every table the policy says to, then gap-balance, as the manager does. */
function settle(b: TableBalancer, tables: BalancerTable[], policy: TableBreakPolicy) {
  for (;;) {
    const live = tables.filter((t) => t.playerCount > 0);
    const source = live.find((t) => b.shouldBreakTable(t, live, policy));
    if (!source) break;
    const others = live.filter((t) => t !== source);
    const moves = b.breakTable(
      source,
      others.map((t) => ({ ...t, players: [...t.players] }))
    );
    expect(moves.length).toBe(source.playerCount);
    applyMoves(tables, moves);
    tables.splice(tables.indexOf(source), 1);
  }
  const live = tables.filter((t) => t.playerCount > 0);
  if (b.shouldRebalance(live)) applyMoves(tables, b.calculateMoves(live));
}

function simulate(policy: TableBreakPolicy, field: number, maxSeats: number, seed: number) {
  const b = new TableBalancer();
  const r = rng(seed);
  const tableCount = Math.ceil(field / maxSeats);
  const tables: BalancerTable[] = [];
  for (let i = 0; i < tableCount; i++) tables.push(table(`t${i}`, 0, maxSeats));
  for (let i = 0; i < field; i++) {
    const t = tables[i % tableCount];
    const seat = t.players.length + 1;
    t.players.push({ userId: `u${i}`, seat, stack: 1000 });
    t.playerCount = t.players.length;
  }
  let hands = 0;
  let dealt = 0;
  let shortByThree = 0;
  let worstGap = 0;
  let overdueSettles = 0;
  for (let guard = 0; guard < 100000; guard++) {
    const live = tables.filter((t) => t.playerCount > 0);
    const players = live.reduce((s, t) => s + t.playerCount, 0);
    if (live.length <= 1) break;
    // The settled board after every elimination round.
    const counts = live.map((t) => t.playerCount);
    worstGap = Math.max(worstGap, Math.max(...counts) - Math.min(...counts));
    if (live.length > Math.ceil(players / maxSeats)) overdueSettles++;
    for (const t of live) {
      hands++;
      dealt += t.playerCount;
      if (t.playerCount <= maxSeats - 3) shortByThree++;
      // About one bust every ten hands per table.
      if (t.playerCount > 1 && r() < 0.1) {
        t.players.splice(Math.floor(r() * t.players.length), 1);
        t.playerCount = t.players.length;
      }
    }
    for (const t of [...tables]) if (t.playerCount === 0) tables.splice(tables.indexOf(t), 1);
    settle(b, tables, policy);
  }
  return { avg: dealt / hands, short3: shortByThree / hands, worstGap, overdueSettles };
}

describe('fill policy simulation: tables stay full while the field busts', () => {
  for (const maxSeats of [9, 8, 6]) {
    it(`${maxSeats}-max: never runs a table more than ceil(field / seats), gap <= 1`, () => {
      for (const seed of [1, 2, 3, 4, 5]) {
        const fill = simulate('fill', 120, maxSeats, seed);
        expect(fill.overdueSettles).toBe(0);
        expect(fill.worstGap).toBeLessThanOrEqual(1);
      }
    });

    it(`${maxSeats}-max: deals more players a hand than the spare-seat reserve`, () => {
      let fillAvg = 0;
      let reserveAvg = 0;
      let fillShort = 0;
      let reserveShort = 0;
      const seeds = [11, 12, 13, 14, 15, 16, 17, 18];
      for (const seed of seeds) {
        const f = simulate('fill', 150, maxSeats, seed);
        const r = simulate('reserve_spare_seat', 150, maxSeats, seed);
        fillAvg += f.avg / seeds.length;
        reserveAvg += r.avg / seeds.length;
        fillShort += f.short3 / seeds.length;
        reserveShort += r.short3 / seeds.length;
      }
      console.log(
        `[table-break sim] ${maxSeats}-max: avg dealt fill ${fillAvg.toFixed(2)} vs reserve ${reserveAvg.toFixed(2)}; short by 3+ fill ${(fillShort * 100).toFixed(1)}% vs reserve ${(reserveShort * 100).toFixed(1)}%`
      );
      expect(fillAvg).toBeGreaterThan(reserveAvg);
      expect(fillShort).toBeLessThanOrEqual(reserveShort);
    });
  }
});

describe('a pending bust cannot make a table disposable', () => {
  const b = new TableBalancer();

  it.each([6, 8, 9])('waits for the actual last elimination at %i-max', (max) => {
    const source = table('a', max - 3, max, [max]);
    const field = [source, ...[1, 2, 3].map((i) => table(String(i), max - 1, max))];
    // Make the vacancies exactly match the live seats at the source.
    // The pending registration puts the field one over capacity.
    if (max > 6) field.push(table('d', max - (max - 6), max));
    const before = structuredClone(field);
    expect(field.some((t) => b.shouldBreakTable(t, field, 'fill'))).toBe(false);
    expect(b.breakTable(source, field.slice(1))).toEqual([]);
    expect(field).toEqual(before);
    // Rebuy into another table consumes one real vacancy.
    const rebought = structuredClone(field);
    rebought[0].reservedSeats = [];
    rebought[1] = table('1', max, max);
    expect(rebought.some((t) => b.shouldBreakTable(t, rebought, 'fill'))).toBe(false);
    // Elimination instead releases the registration. The original fit is legal now.
    source.reservedSeats = [];
    expect(b.shouldBreakTable(source, field, 'fill')).toBe(true);
  });

  it.each(['fill', 'reserve_spare_seat'] as const)(
    '%s protects short and final sources, too',
    (policy) => {
      for (const invalid of ['reserved', 'zero', 'unknown']) {
        const src = table('a', 2);
        if (invalid === 'reserved') src.reservedSeats = [3, 4];
        else src.players[0].stack = invalid === 'zero' ? 0 : NaN;
        const dst = table('b', 6);
        expect(b.shouldBreakTable(src, [src, dst], policy)).toBe(false);
        expect(b.breakTable(src, [dst])).toEqual([]);
        expect(dst.playerCount).toBe(6);
      }
      const src = table('a', 3);
      const dst = table('b', 6, 9, [8]);
      expect(b.shouldBreakTable(src, [src, dst], policy)).toBe(false);
    }
  );

  it('still merges a ready table when a smaller source is waiting and space is real', () => {
    const field = [table('a', 4, 9, [9]), table('b', 5), table('c', 6)];
    for (const policy of ['fill', 'reserve_spare_seat'] as const) {
      expect(
        field.filter((t) => b.shouldBreakTable(t, field, policy)).map((t) => t.tableId)
      ).toEqual(['b']);
    }
  });
});
