/**
 * A SEAT REQUEST WITHOUT AN ANSWER IS NEVER FORGOTTEN (2026-12-25).
 *
 * A cash-out or a seat move whose reply was lost may still commit. #14423 kept
 * its player out of the deal, and three things about that note were wrong:
 *   1. it died with the engine, so a replacement engine could deal the stay;
 *   2. `platform_frozen`, which the executor says before it takes any lock,
 *      counted as proof that the first request was over;
 *   3. a move that had landed left the pending list, so its receipt was never
 *      read and the player was never told where their chair went.
 *
 * Every case has a human and a horse twin (CLAUDE.md 10.5).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../services/errorReporter.js', () => ({ reportError: vi.fn() }));
vi.mock('../services/financialPush.js', () => ({ pushFinancialUpdate: vi.fn() }));
vi.mock('../services/waitlistSeatPush.js', () => ({ pushWaitlistSeatOpen: vi.fn() }));

import { supabase } from '../services/supabase/client.js';
import { __resetOccupanciesInDoubt } from '../services/supabase/endedOccupancies.js';
import { isOccupancyCashedOut } from '../services/supabase/seats.js';
import type { PendingSeatMove } from '../services/supabase/seatMoves.js';
import { deadlineScheduler } from './DeadlineScheduler.js';
import { ServerTableEngine } from './ServerTableEngine.js';

const TABLE = '35172781-2222-4222-8222-222222222222';
const DESTINATION = '35172781-3333-4333-8333-333333333333';
let n = 0;
const uuid = () => `0cd00000-1111-4000-8000-${String(++n).padStart(12, '0')}`;

function engineFor(seats: any[]) {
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
  e.seatedPlayers = seats.map((s) => ({ ...s }));
  return e;
}

function table(moverIsHorse: boolean) {
  const seats = [1, 2, 3].map((seat) => ({
    user_id: uuid(),
    username: `p${seat}`,
    stack: 100,
    seat_number: seat,
    is_horse: seat === 3 ? moverIsHorse : true,
    occupancy_id: uuid(),
  }));
  const mover = seats[2]!;
  const move = {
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
  return { e: engineFor(seats), seats, mover, move, receipt };
}
const dealt = (e: any, seats: any[]) =>
  e.revalidateDealRoster(seats).map((p: any) => p.seat_number);
const events = (e: any, type: string) =>
  e.hub.emitEvent.mock.calls.map(([, ev]: any[]) => ev).filter((ev: any) => ev.type === type);

let sent: string[] = [];
const answers = (...replies: Array<() => unknown>) => {
  sent = [];
  vi.spyOn(supabase, 'rpc').mockImplementation(((fn: string, args: any) => {
    if (fn !== 'fn_cash_seat_move_execute') return Promise.resolve({ data: null, error: null });
    sent.push(args.p_move_id);
    const next = replies.shift();
    if (!next) throw new Error('unscripted seat move request');
    return next();
  }) as any);
};
const lost = () => Promise.reject(new Error('reply lost'));
const say = (data: unknown) => () => Promise.resolve({ data, error: null });

beforeEach(() => {
  __resetOccupanciesInDoubt();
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
] as const)('a %s whose seat request has no answer', (_who, isHorse) => {
  it('is not dealt by the engine that replaces the one that asked', async () => {
    const { e, seats, mover, move } = table(isHorse);
    answers(lost, lost);
    await expect(e.executePendingSeatMoves({ announcedOnly: true }, [move])).rejects.toThrow();
    const cashout = seats[1]!;
    e.markCashoutOutcomeUnconfirmed(cashout.occupancy_id);
    await e.stop();

    const next = engineFor(seats);
    next.adoptSeatRoster(seats.map((s) => ({ ...s })));
    expect(dealt(next, seats)).toEqual([1]);
    expect(next.dealableCount()).toBe(1);

    // The time limit is the same one it always had.
    vi.setSystemTime(Date.now() + 35_000);
    expect(dealt(next, seats)).toEqual([1, 2, 3]);
    expect(mover.is_horse).toBe(isHorse);
  });

  it('a fresh roster without the stay ends the note, and only at its own table', () => {
    const { e, seats, mover } = table(isHorse);
    e.markCashoutOutcomeUnconfirmed(mover.occupancy_id);
    const other = new ServerTableEngine(DESTINATION) as any;
    other.reconcileUnconfirmedCashoutsWithLoadedSeats([]);
    expect(e.isCashoutOutcomeUnconfirmed(mover.occupancy_id)).toBe(true);
    e.reconcileUnconfirmedCashoutsWithLoadedSeats(seats.slice(0, 2));
    expect(e.isCashoutOutcomeUnconfirmed(mover.occupancy_id)).toBe(false);
  });

  it.each(['platform_frozen', 'frozen', 'transient'])(
    'stays out when the reply was lost and the next answer is only %s',
    async (reason) => {
      const { e, seats, move } = table(isHorse);
      answers(lost, say({ ok: false, reason }), say({ ok: false, reason }));
      await e.executePendingSeatMoves({ announcedOnly: true }, [move]);
      expect(dealt(e, seats)).toEqual([1, 2]);
      // The same "not now" at the next boundary still proves nothing.
      await e.executePendingSeatMoves({ announcedOnly: true }, [move]);
      expect(dealt(e, seats)).toEqual([1, 2]);
    }
  );

  it('is dealt as usual when "not now" is the only answer there ever was', async () => {
    const { e, seats, move } = table(isHorse);
    answers(say({ ok: false, reason: 'platform_frozen' }));
    await e.executePendingSeatMoves({ announcedOnly: true }, [move]);
    expect(dealt(e, seats)).toEqual([1, 2, 3]);
  });

  it('is told where the chair went once the stored receipt is read', async () => {
    const { e, seats, mover, move, receipt } = table(isHorse);
    answers(lost, lost, say(receipt));
    await expect(e.executePendingSeatMoves({ announcedOnly: true }, [move])).rejects.toThrow();
    expect(events(e, 'seat_moved')).toEqual([]);

    // It landed, so the pending list no longer has it and the roster has two.
    e.adoptSeatRoster(seats.slice(0, 2).map((s) => ({ ...s })));
    e.readPendingSeatMoves = async () => [];
    expect(await e.announcePendingSeatMoves()).toBe(true);
    expect(sent).toEqual([move.move_id, move.move_id, move.move_id]);
    expect(events(e, 'seat_moved')).toMatchObject([
      { user_id: mover.user_id, to_table_id: DESTINATION, to_seat: 2, replayed: true },
    ]);
    expect(isOccupancyCashedOut(mover.occupancy_id)).toBe(true);

    // Answered: never asked a third time.
    await e.announcePendingSeatMoves();
    expect(sent).toHaveLength(3);
  });

  it('is never asked again to move once the player has asked to leave', async () => {
    const { e, mover, move } = table(isHorse);
    answers(lost, lost);
    await expect(e.executePendingSeatMoves({ announcedOnly: true }, [move])).rejects.toThrow();
    e.heldDepartures = new Map([[mover.occupancy_id, {}]]);
    await e.executePendingSeatMoves({ announcedOnly: true }, []);
    expect(sent).toHaveLength(2);
  });

  it('never holds the next deal when the receipt cannot be read either', async () => {
    const { e, seats, move } = table(isHorse);
    answers(lost, lost, lost, lost);
    await expect(e.executePendingSeatMoves({ announcedOnly: true }, [move])).rejects.toThrow();
    e.readPendingSeatMoves = async () => [];
    expect(await e.announcePendingSeatMoves()).toBe(true);
    expect(dealt(e, seats)).toEqual([1, 2]);
  });

  it('never holds the next deal, or the seats, while the receipt is still coming', async () => {
    const { e, seats, mover, move, receipt } = table(isHorse);
    let arrive: (reply: unknown) => void = () => {};
    answers(lost, lost, () => new Promise((resolve) => (arrive = resolve)));
    await expect(e.executePendingSeatMoves({ announcedOnly: true }, [move])).rejects.toThrow();
    e.readPendingSeatMoves = async () => [];
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
    const deal = e.announcePendingSeatMoves();
    await vi.advanceTimersByTimeAsync(2_000);
    expect(await deal).toBe(true);
    // Dealt without them, asked once only, and nobody else's seat waits.
    expect(await e.announcePendingSeatMoves()).toBe(true);
    expect(sent).toHaveLength(3);
    expect(dealt(e, seats)).toEqual([1, 2]);
    const release = await e.acquireSeatBoundary();
    arrive({ data: receipt, error: null });
    await vi.advanceTimersByTimeAsync(5);
    expect(events(e, 'seat_moved')).toEqual([]);
    release();
    await e.unansweredSeatMoveAsk;
    expect(events(e, 'seat_moved')).toMatchObject([{ user_id: mover.user_id, replayed: true }]);
  });

  it('never fails another player’s move', async () => {
    const { e, seats, move, mover } = table(isHorse);
    answers(lost, lost);
    await expect(e.executePendingSeatMoves({ announcedOnly: true }, [move])).rejects.toThrow();
    const other = seats[0]!;
    const feed = {
      ...move,
      move_id: uuid(),
      player_id: other.user_id,
      source_occupancy_id: other.occupancy_id,
      reason: 'must_move',
    } as PendingSeatMove;
    e.isSeatMoveRunnableNow = () => true;
    e.readPendingSeatMoves = async () => [feed];
    answers(
      say({
        ok: true,
        move_id: feed.move_id,
        player_id: other.user_id,
        from_table_id: TABLE,
        to_table_id: DESTINATION,
        source_occupancy_id: other.occupancy_id,
        destination_occupancy_id: uuid(),
        source_seat_number: 1,
        to_seat_number: 4,
        stack: 100,
        idempotency_key: 'seatmove:' + feed.move_id,
      }),
      lost,
      lost
    );
    expect(await e.announcePendingSeatMoves()).toBe(true);
    expect(sent).toEqual([feed.move_id, move.move_id, move.move_id]);
    expect(events(e, 'seat_moved')).toMatchObject([{ user_id: other.user_id }]);
    expect(events(e, 'seat_moved')[0].replayed).toBeUndefined();
    expect(dealt(e, seats)).not.toContain(mover.seat_number);
  });

  it('a swap partner learns late too, and their screen checks the seat first', async () => {
    const { e, seats, mover, move, receipt } = table(isHorse);
    const partner = {
      source_occupancy_id: uuid(),
      destination_occupancy_id: uuid(),
      player_id: uuid(),
      from_table_id: DESTINATION,
      to_table_id: TABLE,
      source_seat_number: 2,
      to_seat_number: 3,
      stack: 80,
    };
    const swap = { ...move, reason: 'seat_change', swap_move_id: uuid() } as PendingSeatMove;
    answers(lost, lost, say({ ...receipt, swap: true, partner }));
    await expect(e.executePendingSeatMoves({ announcedOnly: true }, [swap])).rejects.toThrow();
    e.adoptSeatRoster(seats.slice(0, 2).map((s) => ({ ...s })));
    e.readPendingSeatMoves = async () => [];
    await e.announcePendingSeatMoves();
    expect(events(e, 'seat_moved')).toMatchObject([
      { user_id: mover.user_id, replayed: true },
      { user_id: partner.player_id, replayed: true },
    ]);
  });

  it('is told a move was cancelled only while the chair is still theirs', async () => {
    for (const stillSeated of [true, false]) {
      const { e, seats, move } = table(isHorse);
      answers(lost, lost, say({ ok: false, reason: 'cancelled' }));
      await expect(e.executePendingSeatMoves({ announcedOnly: true }, [move])).rejects.toThrow();
      e.adoptSeatRoster((stillSeated ? seats : seats.slice(0, 2)).map((s) => ({ ...s })));
      await e.executePendingSeatMoves({ announcedOnly: true }, []);
      expect(events(e, 'seat_move_cancelled')).toHaveLength(stillSeated ? 1 : 0);
      if (stillSeated) expect(dealt(e, seats)).toEqual([1, 2, 3]);
    }
  });

  it('a leave recorded while a table was held is finished by the engine that takes it over', async () => {
    const { seats, mover } = table(isHorse);
    const next = engineFor([]);
    next.adoptSeatRoster(
      seats.map((s) => ({ ...s, leave_pending: s.occupancy_id === mover.occupancy_id }))
    );
    expect(next.shouldSweepQueuedLeaves()).toBe(true);
    expect(dealt(next, seats)).toEqual([1, 2]);
  });
});
