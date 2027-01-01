/**
 * A CASH-OUT WITH NO ANSWER IS REMEMBERED, WHOEVER SENT IT (2026-12-31).
 *
 * A request the engine stops waiting for is not stopped in the database, so it can still
 * commit. The table's own engine has kept such a stay out of the deal since December 15, but
 * only for the requests it sent itself. The lifecycle sweeps cash out seats at tables that
 * have no engine, and left no note: an engine that started in those seconds dealt the stay,
 * the cash-out committed, and the database refused the hand (SEAT_NOT_ACTIVE).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../errorReporter.js', () => ({ reportError: vi.fn() }));
vi.mock('../financialPush.js', () => ({ pushFinancialUpdate: vi.fn() }));
vi.mock('../waitlistSeatPush.js', () => ({ pushWaitlistSeatOpen: vi.fn() }));

import { ServerTableEngine } from '../../engine/ServerTableEngine.js';
import { HorseLifecycleManager } from '../HorseLifecycleManager.js';
import { supabase } from './client.js';
import { __resetOccupanciesInDoubt, OCCUPANCY_IN_DOUBT_MS } from './endedOccupancies.js';
import { atomicCashout } from './seats.js';

const TABLE = '35172781-2222-4222-8222-222222222222';
const USER = '11111111-1111-4111-8111-111111111111';
const STAY = '22222222-2222-4222-8222-222222222222';
const receipt = {
  ok: true,
  stack: 100,
  credited: true,
  seat_number: 3,
  occupancy_id: STAY,
  user_id: USER,
  table_id: TABLE,
  idempotency_key: 'cashout:occupancy:' + STAY,
  tournament_table: false,
};
const lost = () => Promise.reject(new Error('supabase_timeout'));
const refused = (code: string, message = 'refused') =>
  Promise.resolve({ data: null, error: { code, message } });

/** What a table engine that starts right now makes of this stay. */
const wouldDeal = () =>
  !(new ServerTableEngine(TABLE) as any).isCashoutOutcomeUnconfirmed(STAY) as boolean;
const answer = (reply: () => Promise<unknown>) =>
  vi
    .spyOn(supabase, 'rpc')
    .mockImplementation(((fn: string) =>
      fn === 'fn_cashout_seat_occupancy'
        ? reply()
        : Promise.resolve({ data: null, error: null })) as never);
const cashOut = (opts: object = { onFailed: () => {} }) =>
  atomicCashout(USER, TABLE, 3, { occupancyId: STAY, ...opts });

beforeEach(() => {
  __resetOccupanciesInDoubt();
  vi.useFakeTimers({ now: 1_000_000, toFake: ['Date'] });
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('a cash-out with no answer', () => {
  it.each([
    ['a lost reply', lost],
    ['a gateway page', () => refused('')],
    ['a server that stopped', () => refused('57P01')],
    ['a receipt for somebody else', () => Promise.resolve({ data: { ok: true }, error: null })],
  ])('keeps its stay out of the deal for 35 seconds after %s', async (_what, reply) => {
    answer(reply);
    await cashOut();
    expect(wouldDeal()).toBe(false);
    vi.setSystemTime(Date.now() + 34_999);
    expect(wouldDeal()).toBe(false);
    vi.setSystemTime(Date.now() + 1);
    expect(wouldDeal()).toBe(true);
  });

  it('uses the same 35 seconds as the engine', () => {
    expect((ServerTableEngine as any).UNCONFIRMED_CASHOUT_QUARANTINE_MS).toBe(
      OCCUPANCY_IN_DOUBT_MS
    );
  });

  it('does so when its caller gets the error thrown, too', async () => {
    answer(lost);
    await expect(cashOut({})).rejects.toThrow('supabase_timeout');
    expect(wouldDeal()).toBe(false);
  });

  it('keeps it out while the request is still running', async () => {
    let arrive: (reply: unknown) => void = () => {};
    answer(() => new Promise((resolve) => (arrive = resolve)));
    const running = cashOut();
    vi.setSystemTime(Date.now() + 60_000);
    expect(wouldDeal()).toBe(false);
    arrive({ data: null, error: { code: '23514', message: 'refused' } });
    await running;
    expect(wouldDeal()).toBe(true);
  });

  it('is not held by a refusal the database rolled back, or by a request never sent', async () => {
    answer(() => refused('P0001', 'CASHOUT_REFUSED'));
    await cashOut();
    expect(wouldDeal()).toBe(true);
    await atomicCashout(USER, TABLE, Number.NaN, { occupancyId: STAY, onFailed: () => {} });
    expect(wouldDeal()).toBe(true);
  });

  it('leaves no note once the receipt is in hand', async () => {
    answer(() => Promise.resolve({ data: receipt, error: null }));
    expect(await cashOut()).toBe(100);
    expect(wouldDeal()).toBe(true);
  });

  it('is remembered when the sweep that sent it has no engine at the table', async () => {
    answer(lost);
    const rows: Record<string, unknown[]> = {
      table_seats: [{ table_id: TABLE, seat_number: 3, stack: 100, occupancy_id: STAY }],
      tables: [{ id: TABLE, tournament_id: null, cluster_id: null }],
    };
    vi.spyOn(supabase, 'from').mockImplementation(((name: string) => {
      const query: any = new Proxy(() => query, {
        get: (_t, key) =>
          key === 'then'
            ? (resolve: (r: unknown) => void) => resolve({ data: rows[name] ?? [], error: null })
            : () => query,
      });
      return query;
    }) as never);
    const sweep = new HorseLifecycleManager({ isTableEngineActive: () => false } as never);
    expect(await sweep.forceResetHorse(USER, () => true)).toBe(false);
    expect(wouldDeal()).toBe(false);
  });
});
