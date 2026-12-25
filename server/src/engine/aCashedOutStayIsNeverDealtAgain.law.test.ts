/**
 * A STAY THAT WAS CASHED OUT IS NEVER DEALT AGAIN (production 2026-12-25).
 *
 * Table 3517278a, hand 63349800, 01:36 UTC. The next roster is read ahead of
 * the deal, 400 ms before the completion hold ends (2026-12-24). That read was
 * answered at 01:36:08.54. A horse that had banked its win was cashed out at
 * 01:36:08.95, at the next-hand boundary. The boundary then took the older
 * answer, seated the paid horse again and dealt it in, and the database refused
 * the whole hand: "exact seat generation missing or replaced". Six players sat
 * at a table that did not deal.
 *
 * The receipt is recorded in atomicCashout, the one door every departure uses.
 * Every case has a human and a horse twin (CLAUDE.md 10.5).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../services/errorReporter.js', () => ({ reportError: vi.fn() }));
vi.mock('../services/financialPush.js', () => ({ pushFinancialUpdate: vi.fn() }));
vi.mock('../services/waitlistSeatPush.js', () => ({ pushWaitlistSeatOpen: vi.fn() }));

import { supabase } from '../services/supabase/client.js';
import { atomicCashout, isOccupancyCashedOut } from '../services/supabase/seats.js';
import { seatArrivalGeneration } from '../cluster/seatBoundarySignals.js';
import { deadlineScheduler } from './DeadlineScheduler.js';
import { ServerTableEngine } from './ServerTableEngine.js';

const TABLE = '35172780-1111-4111-8111-111111111111';
let n = 0;
const occupancy = () => `0cc00000-0000-4000-8000-${String(++n).padStart(12, '0')}`;

type Answer = { data: unknown; error: unknown };
function answerCashout(answer: (args: any) => Answer) {
  return vi
    .spyOn(supabase, 'rpc')
    .mockImplementation(((fn: string, args: any) =>
      Promise.resolve(
        fn === 'fn_cashout_seat_occupancy'
          ? answer(args)
          : { data: { ok: false, reason: 'nobody_waiting' }, error: null }
      )) as any);
}
const paid = (args: any): Answer => ({
  data: {
    ok: true,
    stack: 242.98,
    credited: true,
    seat_number: args.p_seat_number,
    occupancy_id: args.p_occupancy_id,
    user_id: args.p_user_id,
    table_id: args.p_table_id,
    idempotency_key: `cashout:occupancy:${args.p_occupancy_id}`,
    tournament_table: false,
  },
  error: null,
});

function table(leaverIsHorse: boolean) {
  const e = new ServerTableEngine(TABLE) as any;
  e.tableInfo = {
    id: TABLE,
    club_id: 'club',
    small_blind: 0.1,
    big_blind: 0.25,
    game_variant: 'plo6',
    max_players: 6,
    game_type: 'cash',
  };
  e.running = true;
  e.lifecycleCanMutate = () => true;
  e.hub = { emitEvent: vi.fn(), publish: vi.fn(), sendToUser: vi.fn() };
  const seats = [1, 2, 3].map((seat) => ({
    user_id: `u-${seat}-${occupancy()}`,
    username: `p${seat}`,
    stack: 100,
    seat_number: seat,
    is_horse: seat === 3 ? leaverIsHorse : true,
    occupancy_id: occupancy(),
  }));
  e.seatedPlayers = seats.map((s) => ({ ...s }));
  // What the boundary asks besides the roster is not under test.
  e.ensurePreparedHandNumber = vi.fn();
  e.prefetchF06HandState = vi.fn();
  e.refreshRakeConfig = vi.fn(async () => undefined);
  e.refreshDealingHalt = vi.fn(async () => undefined);
  e.canSkipRedundantPreDealLeaveSweep = () => true;
  return { e, seats, leaver: seats[2]! };
}

/** The roster read sent before the cash-out, exactly as the pre-warm keeps it. */
function readAhead(e: any, seats: object[]) {
  e.preparedLoadSeats = {
    at: Date.now(),
    arrivalGeneration: seatArrivalGeneration(TABLE),
    directSeatCreditEpoch: e.directSeatCreditEpoch ?? 0,
    leaveSignalGeneration: e.leaveSignalGeneration ?? 0,
    promise: Promise.resolve(seats.map((s) => ({ ...s }))),
  };
}

beforeEach(() => {
  vi.useFakeTimers({ now: Date.parse('2026-12-25T01:36:08.540Z'), toFake: ['Date'] });
});
afterEach(() => {
  deadlineScheduler.cancelAll(TABLE);
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe.each([
  ['horse', true],
  ['human', false],
] as const)('a %s cashed out after the next roster was read', (_who, isHorse) => {
  it('at the bank-the-win boundary, is on neither the adopted roster nor the deal', async () => {
    const rpc = answerCashout(paid);
    const { e, seats, leaver } = table(isHorse);
    e.deferredBankTheWin.set(leaver.user_id, e.seatedPlayers[2]);
    readAhead(e, seats);

    const roster = await e.prepareNextHand();
    e.adoptSeatRoster(roster);

    expect(rpc.mock.calls.filter(([fn]) => fn === 'fn_cashout_seat_occupancy')).toHaveLength(1);
    expect(e.seatedPlayers.map((p: any) => p.seat_number)).toEqual([1, 2]);
    expect(e.revalidateDealRoster(seats).map((p: any) => p.seat_number)).toEqual([1, 2]);
  });

  it('by any other caller of the one cash-out door, is refused by the last check before the deal', async () => {
    answerCashout(paid);
    const { e, seats, leaver } = table(isHorse);
    await atomicCashout(leaver.user_id, TABLE, leaver.seat_number, {
      occupancyId: leaver.occupancy_id,
    });
    // The engine's own list still names the stay: the receipt decides.
    expect(e.seatedPlayers).toHaveLength(3);
    expect(e.revalidateDealRoster(seats).map((p: any) => p.seat_number)).toEqual([1, 2]);
  });

  it('who sits down again is a new stay and is dealt', async () => {
    answerCashout(paid);
    const { e, seats, leaver } = table(isHorse);
    await atomicCashout(leaver.user_id, TABLE, leaver.seat_number, {
      occupancyId: leaver.occupancy_id,
    });
    const back = { ...leaver, occupancy_id: occupancy() };
    e.adoptSeatRoster([seats[0], seats[1], back]);
    expect(e.seatedPlayers).toHaveLength(3);
    expect(e.revalidateDealRoster([seats[0], seats[1], back])).toHaveLength(3);
  });

  it.each([
    ['the stay clock refuses it', { message: 'LEAVE_LOCKED:9000' }],
    ['the answer is lost', { message: 'canceling statement due to statement timeout' }],
  ])('is not recorded as gone when %s', async (_why, error) => {
    answerCashout(() => ({ data: null, error }));
    const { leaver } = table(isHorse);
    await atomicCashout(leaver.user_id, TABLE, leaver.seat_number, {
      occupancyId: leaver.occupancy_id,
      onLocked: () => {},
      onFailed: () => {},
    });
    expect(isOccupancyCashedOut(leaver.occupancy_id)).toBe(false);
  });
});
