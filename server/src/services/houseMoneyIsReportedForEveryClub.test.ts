import { afterEach, beforeEach, expect, it, vi } from 'vitest';

/**
 * A standalone club's guaranteed event closed with 2.30 of house money on
 * 2027-01-01 and no report was raised: the guard lists clubs by their OPEN
 * guaranteed events, and the report needs a CLOSED one. This runs the real
 * scheduled cycle against a board that honours every filter it is given.
 */
const mocks = vi.hoisted(() => ({
  tables: {} as Record<string, Array<Record<string, unknown>>>,
  raiseAlert: vi.fn(async (..._args: unknown[]) => undefined),
  reportError: vi.fn(),
}));

vi.mock('./supabase/client.js', () => {
  type Row = Record<string, unknown>;
  const same = (cell: unknown, text: string) => String(cell ?? '') === text;
  const from = (table: string) => {
    let rows = mocks.tables[table] ?? [];
    const keep = (test: (r: Row) => boolean) => {
      rows = rows.filter(test);
      return q;
    };
    const q: Record<string, unknown> = {
      select: () => q,
      order: () => q,
      limit: () => q,
      eq: (c: string, v: unknown) => keep((r) => r[c] === v),
      in: (c: string, v: unknown[]) => keep((r) => v.includes(r[c])),
      gt: (c: string, v: string | number) =>
        keep((r) => r[c] != null && (r[c] as string) > (v as string)),
      lt: (c: string, v: string | number) =>
        keep((r) => r[c] != null && (r[c] as string) < (v as string)),
      or: (expr: string) =>
        keep((r) =>
          expr.split(',').some((term) => {
            const [c, op, v] = term.split('.');
            return op === 'gt' ? Number(r[c] ?? 0) > Number(v) : same(r[c], v);
          })
        ),
      maybeSingle: async () => ({ data: rows[0] ?? null, error: null }),
      then: (ok: (v: unknown) => unknown, no?: (e: unknown) => unknown) =>
        Promise.resolve({ data: rows, count: rows.length, error: null }).then(ok, no),
    };
    return q;
  };
  const rpc = async (name: string) =>
    name === 'fn_ca_guarantee_funding'
      ? { data: { guarantee: 5, net_coverage: 2.7, house_posted: 2.3 }, error: null }
      : { data: null, error: null };
  return { supabase: { from, rpc }, mintServiceClient: () => ({ from, rpc }) };
});
vi.mock('./errorReporter.js', () => ({ reportError: mocks.reportError }));
vi.mock('./financialAlerts.js', () => ({ raiseFinancialAlert: mocks.raiseAlert }));
vi.mock('../maintenance/freezeState.js', () => ({ isMaintenanceFrozen: () => false }));
vi.mock('./TournamentRecurringService.js', () => ({
  TournamentRecurringService: class {
    topUpWithHorses = async () => 0;
    horseSupplyFor = async () => ({ fleet: 0, free: 0 });
  },
}));

import { fundedOverlayHosts, startHorseOverlayGuard } from './HorseOverlayGuard.js';

const NOW = Date.parse('2027-01-01T01:45:00Z');
const CLUB = 'ff6296e9-0c80-43ad-b413-168e54ca2d20';
const ARENA = 'aaaaaaaa-0000-0000-0000-000000000001';
const EVENT = 'd0a3f2c7-17c2-4643-adef-77df8c6efeba';
const closedEvent = {
  id: EVENT,
  name: 'Cert RH Guaranteed',
  club_id: CLUB,
  union_id: null,
  status: 'COMPLETED',
  format_contract: 'mtt-v2',
  buy_in_amount: 0.9,
  guaranteed_prize: 5,
  satellite_seats: null,
  prize_pool_finalized: true,
  start_time: '2027-01-01T01:44:00.000Z',
  started_at: '2027-01-01T01:44:00.000Z',
};

beforeEach(() => {
  vi.useFakeTimers({ now: NOW });
  vi.clearAllMocks();
  mocks.tables = {
    ca_arena_settings: [{ id: 1, club_id: ARENA, tournaments_enabled: false }],
    clubs: [{ id: CLUB, union_id: null }],
    tournaments: [closedEvent],
  };
});
afterEach(() => vi.useRealTimers());

it('the cycle reports house money at a club whose only guaranteed event has closed', async () => {
  const guard = startHorseOverlayGuard();
  await vi.advanceTimersByTimeAsync(5 * 60_000);
  await guard?.stop();

  const house = mocks.raiseAlert.mock.calls.filter(
    (c) => c[1] === 'Tournament.guarantee_closed_with_house_money'
  );
  expect(house).toHaveLength(1);
  expect(house[0]).toEqual([
    'warning',
    'Tournament.guarantee_closed_with_house_money',
    'Cert RH Guaranteed closed registration short: the house posted 2.3 toward its 5 guarantee',
    expect.objectContaining({ tournament_id: EVENT, house_posted: 2.3 }),
    `${EVENT}:guarantee_closed_with_house_money`,
    EVENT,
  ]);
});

it('reads only closed guarantees from the last twelve hours, and leaves a closed arena out', async () => {
  mocks.tables.tournaments = [
    { ...closedEvent, club_id: 'open', prize_pool_finalized: false },
    { ...closedEvent, club_id: 'old', started_at: '2026-12-31T13:00:00.000Z' },
    { ...closedEvent, club_id: 'free', buy_in_amount: 0 },
    { ...closedEvent, club_id: ARENA },
    closedEvent,
  ];
  const hosts = await fundedOverlayHosts(NOW);
  expect(hosts).toHaveLength(2);
  expect(hosts[1]).toBe(CLUB);
});
