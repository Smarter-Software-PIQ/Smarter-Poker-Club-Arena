/**
 * Drives the real hourly supply check. Every day in December 2026 it warned
 * that the Nightly 35K needed 1,112 horses; the event collected 52,811 or more
 * on each of the ten nights read, because rebuys and add-ons pay toward the
 * guarantee too.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  from: vi.fn(),
  raise: vi.fn(async () => undefined),
  supply: vi.fn(async () => ({ fleet: 1000, free: 999 })),
}));
vi.mock('./supabase/client.js', () => ({
  supabase: { from: mocks.from, rpc: vi.fn() },
  mintServiceClient: () => ({ from: vi.fn(), rpc: vi.fn() }),
}));
vi.mock('./financialAlerts.js', () => ({ raiseFinancialAlert: mocks.raise }));
vi.mock('./TournamentRecurringService.js', () => ({
  TournamentRecurringService: class {
    horseSupplyFor = mocks.supply;
  },
}));

import { checkGuaranteeSupplyOnce } from './HorseOverlayGuard.js';

const NOW = Date.parse('2026-12-23T03:04:00Z');
const row = (over: Record<string, unknown>) => ({
  id: 'nightly',
  name: 'Nightly 35K (NLH)',
  start_time: '2026-12-24T01:00:00Z',
  guaranteed_prize: 35_000,
  buy_in_amount: 31.5,
  buy_in_fee: 3.5,
  bounty_amount: 0,
  blind_structure: null,
  late_reg_levels: 0,
  rebuy_levels: 0,
  late_reg_mins: 100,
  is_rebuy: true,
  add_on_available: true,
  ...over,
});

let host = 0;
/** Returns only the columns the check asked for, as the database does. */
async function warnedAbout(
  board: Array<Record<string, unknown>>,
  clubUnion: string | null = null
): Promise<unknown[]> {
  mocks.from.mockImplementation((table: string) => {
    let columns: string[] = [];
    const query: Record<string, unknown> = {};
    for (const step of ['in', 'eq', 'gt', 'lt']) query[step] = () => query;
    query.select = (list: string) => {
      columns = list.split(',').map((c) => c.trim());
      return query;
    };
    query.or = async () => ({ data: [{ id: 'club', union_id: clubUnion }], error: null });
    query.limit = async () => ({
      data: board.map((r) => Object.fromEntries(columns.map((c) => [c, r[c]]))),
      error: null,
    });
    if (table !== 'clubs' && table !== 'tournaments') throw new Error(`unexpected read: ${table}`);
    return query;
  });
  await checkGuaranteeSupplyOnce(`host-${++host}`, () => true, NOW);
  return mocks.raise.mock.calls.map((call) => (call as unknown[])[5]);
}

describe('the hourly supply check counts what rebuys and add-ons pay', () => {
  beforeEach(() => mocks.raise.mockClear());

  it('is silent about the Nightly 35K, which its rebuys cover every night', async () => {
    expect(await warnedAbout([row({})])).toEqual([]);
  });

  it('still warns when the same guarantee sells no rebuys or add-ons', async () => {
    expect(await warnedAbout([row({ is_rebuy: false, add_on_available: false })])).toEqual([
      'nightly',
    ]);
  });

  it('still warns about a guarantee too large even with them', async () => {
    expect(await warnedAbout([row({ guaranteed_prize: 50_000 })])).toEqual(['nightly']);
  });
});

describe('a count of Horses is asked only of a club Horses can enter', () => {
  beforeEach(() => mocks.raise.mockClear());
  const short = [row({ is_rebuy: false, add_on_available: false })];
  const none = { fleet: 0, free: 0 };

  it('says nothing about a club outside every union that has no Horses (Alaska Aces, 2027-01-01)', async () => {
    mocks.supply.mockResolvedValueOnce(none);
    expect(await warnedAbout(short)).toEqual([]);
  });

  it('still warns when a union has none left', async () => {
    mocks.supply.mockResolvedValueOnce(none);
    expect(await warnedAbout(short, 'union')).toEqual(['nightly']);
  });

  it('still warns a club outside every union that has some, and too few', async () => {
    mocks.supply.mockResolvedValueOnce({ fleet: 10, free: 10 });
    expect(await warnedAbout(short)).toEqual(['nightly']);
  });
});
