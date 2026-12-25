/**
 * LAW: the cash room's reserve is counted from live tables, and no clock or
 * flat number can hold back the whole fleet (Production Alerts 463839 and
 * 463835, 2026-12-25). Drives the real read and the real picker.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

type Row = Record<string, unknown>;
let cashTables: Row[] = [];
let cashGames: Row[] = [];
let horses: Row[] = [];
let seated = 0;

// A plain function, not vi.fn: the reserve used to switch its prime-time
// branch off whenever supabase.from was a mock, which hid it from every test.
vi.mock('./supabase.js', () => {
  const builder = (table: string) => {
    let after = '';
    let want = 1_000;
    const answer = () => {
      if (table === 'tables') return { data: cashTables, error: null };
      if (table === 'cash_games') return { data: cashGames, error: null };
      if (table === 'table_seats') return { data: null, count: seated, error: null };
      if (table === 'profiles')
        return {
          data: horses.filter((h) => String(h.id) > after).slice(0, want),
          error: null,
        };
      return { data: [], error: null };
    };
    const q: Record<string, unknown> = {};
    for (const m of ['select', 'eq', 'neq', 'is', 'in', 'order']) q[m] = () => q;
    q.gt = (_c: string, v: string) => ((after = v), q);
    q.limit = (n: number) => ((want = n), q);
    q.then = (ok: (v: unknown) => unknown, no: (e: unknown) => unknown) =>
      Promise.resolve(answer()).then(ok, no);
    return q;
  };
  const client = {
    from: (table: string) => builder(table),
    rpc: async (name: string) =>
      name === 'fn_lightning_prime_time_targets'
        ? { data: [], error: null }
        : { data: [], error: null },
  };
  return { supabase: client, maintenanceSupabase: client };
});
vi.mock('./errorReporter.js', () => ({ reportError: vi.fn() }));

import { TournamentRecurringService } from './TournamentRecurringService.js';
import {
  cashRoomReserveSlots,
  horseReservePrometheusLines,
  horseReserveTotals,
  resetHorseReserveTotalsForTests,
} from './cashRoomReserve.js';

const uuid = (n: number) =>
  `${((n * 2654435761) >>> 0).toString(16).padStart(8, '0')}-0000-4000-8000-${n.toString(16).padStart(12, '0')}`;

describe('the cash reserve is counted from tables', () => {
  let svc: TournamentRecurringService;
  const reserve = () =>
    (svc as unknown as { readCashRoomReserve: () => Promise<number | null> }).readCashRoomReserve();
  const pick = (count: number) =>
    (svc as unknown as { pickFreeHorses: (c: number) => Promise<string[]> }).pickFreeHorses(count);

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-25T01:50:00Z') });
    // The night it happened: 124 cash tables, 111 cash seats, 1,000 horses.
    cashTables = Array.from({ length: 124 }, (_, n) => ({ id: uuid(n + 5000), cluster_id: null }));
    cashGames = [];
    seated = 111;
    horses = Array.from({ length: 1000 }, (_, n) => ({ id: uuid(n) })).sort((a, b) =>
      a.id < b.id ? -1 : 1
    );
    resetHorseReserveTotalsForTests();
    svc = new TournamentRecurringService();
    vi.spyOn(
      svc as unknown as { horseLoadMap: () => Promise<Map<string, number> | null> },
      'horseLoadMap'
    ).mockResolvedValue(new Map());
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('prime time (19:50 Chicago) reserves the same table floor as the afternoon', async () => {
    vi.setSystemTime(new Date('2026-12-25T01:50:00Z'));
    expect(await reserve()).toBe(124 * 2 - 111);
    vi.setSystemTime(new Date('2026-12-24T20:00:00Z'));
    expect(await reserve()).toBe(124 * 2 - 111);
  });

  it('a Spin due inside prime time is offered a horse', async () => {
    vi.setSystemTime(new Date('2026-12-25T01:50:00Z'));
    expect(await pick(3)).toHaveLength(3);
    expect(horseReserveTotals()).toEqual({ offered: 1, withheld_all: 0 });
  });

  it('a genuinely thin pool still leaves the last horses to the cash room, and says so', async () => {
    vi.setSystemTime(new Date('2026-12-25T01:50:00Z'));
    horses = horses.slice(0, 60);
    expect(await pick(3)).toEqual([]);
    expect(horseReserveTotals()).toEqual({ offered: 0, withheld_all: 1 });
    expect(horseReservePrometheusLines()).toContain(
      'poker_horse_reserve_asks_total{outcome="withheld_all"} 1'
    );
  });

  it('each Lightning game keeps its own floor instead of the per-table one', () => {
    expect(
      cashRoomReserveSlots({
        tables: [
          { id: 'a', cluster_id: null },
          { id: 'b', cluster_id: 'classic' },
          { id: 'c', cluster_id: 'lightning' },
          { id: 'd', cluster_id: 'lightning' },
        ],
        lightningFloors: new Map([['lightning', 30]]),
        floorPerTable: 2,
        seated: 10,
      })
    ).toBe(2 * 2 + 30 - 10);
  });

  it('the reserve read takes no clock and no flat number', () => {
    const src = readFileSync(join(__dirname, 'TournamentRecurringService.ts'), 'utf8');
    const start = src.indexOf('private async readCashRoomReserve(');
    const body = src.slice(start, src.indexOf('\n  private async ', start + 10));
    expect(body).toContain('return cashRoomReserveSlots({');
    expect(body).not.toMatch(/PrimeTime|PRIME_TIME|chicagoNow/);
  });
});
