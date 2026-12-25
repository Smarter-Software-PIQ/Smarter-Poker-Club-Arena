/**
 * A STAY THAT WAS MOVED, OR MAY HAVE BEEN, IS NOT DEALT (2026-12-25).
 *
 * The database refuses a whole hand when one dealt chair no longer holds the
 * stay it was dealt to ("exact seat generation missing or replaced"). Cash-outs
 * did that twice on 2026-12-15 (a lost reply: tables f80ea913, 1b4a33bc) and
 * once on 2026-12-25 (an older roster: table 3517278a), and both of those doors
 * were closed. A seat move ends a stay the same way and had neither protection.
 *
 * Every case has a human and a horse twin (CLAUDE.md 10.5).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../services/errorReporter.js', () => ({ reportError: vi.fn() }));
vi.mock('../services/financialPush.js', () => ({ pushFinancialUpdate: vi.fn() }));
vi.mock('../services/waitlistSeatPush.js', () => ({ pushWaitlistSeatOpen: vi.fn() }));

import { supabase } from '../services/supabase/client.js';
import { isOccupancyCashedOut } from '../services/supabase/seats.js';
import type { PendingSeatMove } from '../services/supabase/seatMoves.js';
import { deadlineScheduler } from './DeadlineScheduler.js';
import { ServerTableEngine } from './ServerTableEngine.js';

const TABLE = '35172780-2222-4222-8222-222222222222';
const DESTINATION = '35172780-3333-4333-8333-333333333333';
let n = 0;
const uuid = () => `0cc00000-1111-4000-8000-${String(++n).padStart(12, '0')}`;

function table(moverIsHorse: boolean) {
  const e = new ServerTableEngine(TABLE) as any;
  e.tableInfo = {
    id: TABLE,
    club_id: 'club',
    cluster_id: 'game',
    small_blind: 0.1,
    big_blind: 0.25,
    game_variant: 'nlh',
    max_players: 6,
    game_type: 'cash',
  };
  e.clusterLightningEnabled = false;
  e.running = true;
  e.lifecycleCanMutate = () => true;
  e.hub = { emitEvent: vi.fn(), publish: vi.fn(), sendToUser: vi.fn() };
  e.broadcastCurrentState = vi.fn(async () => {});
  e.wakeClusterGame = vi.fn();
  const seats = [1, 2, 3].map((seat) => ({
    user_id: uuid(),
    username: `p${seat}`,
    stack: 100,
    seat_number: seat,
    is_horse: seat === 3 ? moverIsHorse : true,
    occupancy_id: uuid(),
  }));
  e.seatedPlayers = seats.map((s) => ({ ...s }));
  const mover = seats[2]!;
  // An announced balancing move: the pre-deal pass does not run it again.
  const move: PendingSeatMove = {
    move_id: uuid(),
    player_id: mover.user_id,
    source_occupancy_id: mover.occupancy_id,
    to_table_id: DESTINATION,
    to_table_name: null,
    to_role: null,
    to_main_index: null,
    reason: 'balance',
    announced_at: '2026-12-25T01:36:00Z',
    swap_move_id: null,
    ready_at: null,
  } as PendingSeatMove;
  const receipt = {
    ok: true,
    move_id: move.move_id,
    player_id: mover.user_id,
    from_table_id: TABLE,
    to_table_id: DESTINATION,
    source_occupancy_id: mover.occupancy_id,
    destination_occupancy_id: uuid(),
    source_seat_number: 3,
    to_seat_number: 2,
    stack: 100,
    idempotency_key: 'seatmove:' + move.move_id,
  };
  const dealt = () => e.revalidateDealRoster(seats).map((p: any) => p.seat_number);
  const run = () => e.executePendingSeatMoves({ announcedOnly: true }, [move]);
  return { e, seats, mover, move, receipt, dealt, run };
}

const answer = (reply: () => unknown) =>
  vi.spyOn(supabase, 'rpc').mockImplementation(((fn: string) => {
    if (fn !== 'fn_cash_seat_move_execute') return Promise.resolve({ data: null, error: null });
    return reply();
  }) as any);
const lost = () => Promise.reject(new Error('reply lost'));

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
] as const)('a %s whose seat move was sent', (_who, isHorse) => {
  it('is out of the deal while the reply is lost, even on a roster that still seats it', async () => {
    answer(lost);
    const { e, seats, dealt, run } = table(isHorse);
    expect(dealt()).toEqual([1, 2, 3]);
    await expect(run()).rejects.toThrow('reply lost');
    expect(dealt()).toEqual([1, 2]);
    // The transfer has not committed yet, so the next read still seats it.
    e.adoptSeatRoster(seats.map((s) => ({ ...s })));
    expect(dealt()).toEqual([1, 2]);
  });

  it('is out of the deal when the reply cannot be read', async () => {
    answer(() => Promise.resolve({ data: {}, error: null }));
    const { dealt, run } = table(isHorse);
    await expect(run()).rejects.toThrow();
    expect(dealt()).toEqual([1, 2]);
  });

  it('is dealt again as soon as the same move is answered with a refusal', async () => {
    const { dealt, run } = table(isHorse);
    answer(lost);
    await expect(run()).rejects.toThrow('reply lost');
    vi.restoreAllMocks();
    answer(() => Promise.resolve({ data: { ok: false, reason: 'destination_full' }, error: null }));
    await run();
    expect(dealt()).toEqual([1, 2, 3]);
  });

  it('keeps a cash-out quarantine that another move answer knows nothing about', async () => {
    const { e, mover, dealt, run } = table(isHorse);
    e.markCashoutOutcomeUnconfirmed(mover.occupancy_id);
    answer(() => Promise.resolve({ data: { ok: false, reason: 'destination_full' }, error: null }));
    await run();
    expect(dealt()).toEqual([1, 2]);
  });

  it('that landed is on no older roster and in no deal', async () => {
    const { e, seats, mover, receipt, dealt, run } = table(isHorse);
    answer(() => Promise.resolve({ data: receipt, error: null }));
    await run();
    expect(isOccupancyCashedOut(mover.occupancy_id)).toBe(true);
    // A read sent before the move committed, answered after it.
    e.adoptSeatRoster(seats.map((s) => ({ ...s })));
    expect(e.seatedPlayers.map((p: any) => p.seat_number)).toEqual([1, 2]);
    expect(dealt()).toEqual([1, 2]);
  });

  it('as one side of a swap ends the partner stay at the other table too', async () => {
    const { receipt, run } = table(isHorse);
    const partnerStay = uuid();
    const partner = {
      source_occupancy_id: partnerStay,
      destination_occupancy_id: uuid(),
      source_seat_number: 2,
      player_id: uuid(),
      from_table_id: DESTINATION,
      to_table_id: TABLE,
      to_seat_number: 3,
      stack: 50,
    };
    answer(() => Promise.resolve({ data: { ...receipt, partner }, error: null }));
    await run();
    expect(isOccupancyCashedOut(partnerStay)).toBe(true);
    expect(isOccupancyCashedOut(partner.destination_occupancy_id)).toBe(false);
  });
});
