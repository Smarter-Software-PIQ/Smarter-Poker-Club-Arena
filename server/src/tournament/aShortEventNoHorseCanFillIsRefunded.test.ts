/**
 * A SHORT EVENT NO HORSE CAN FILL IS REFUNDED (owner, 2026-12-30).
 *
 * QUICKSHOP POKER 2027 (165a5cd9, POW poker): two members, both entered, three
 * needed, no horse in the club. Nothing could ever end it and the buy-ins sat
 * with it. See tournament/emptyPastStartEvent.ts.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GameServer } from '../GameServer.js';
import { supabase } from '../services/supabase.js';
import { reportError } from '../services/errorReporter.js';
import {
  EMPTY_PAST_START_CANCEL_AFTER_MS,
  rosterIsStillShort,
  shortEventAwaitsOnlyItsPoolRead,
  shouldRefundUnfillableShortEvent,
  type UnfillableShortEvent,
} from './emptyPastStartEvent.js';

vi.mock('../services/errorReporter.js', () => ({ reportError: vi.fn() }));

const START = Date.parse('2026-12-30T21:15:00Z');
const short: UnfillableShortEvent = {
  seatFirst: false,
  poolFinalized: false,
  rosterCount: 2,
  minPlayers: 3,
  startTimeMs: START,
  nowMs: START + EMPTY_PAST_START_CANCEL_AFTER_MS,
  hostPoolHasHorse: false,
};

describe('the rule', () => {
  it('refunds a short event thirty minutes past its start in a club with no horse', () => {
    expect(shouldRefundUnfillableShortEvent(short)).toBe(true);
    expect(shouldRefundUnfillableShortEvent({ ...short, rosterCount: 1 })).toBe(true);
  });

  it('keeps "tournaments run" wherever a horse could take the seat, or nobody knows', () => {
    for (const hostPoolHasHorse of [true, null, undefined])
      expect(shouldRefundUnfillableShortEvent({ ...short, hostPoolHasHorse })).toBe(false);
  });

  it.each([
    ['a full field', { rosterCount: 3 }],
    ['an empty one, which has its own rule', { rosterCount: 0 }],
    ['an unread roster', { rosterCount: undefined }],
    ['a minute too soon', { nowMs: short.nowMs - 60_000 }],
    ['a Spin or Sit & Go', { seatFirst: true }],
    ['a finalized pool', { poolFinalized: true }],
    ['an unreadable clock', { startTimeMs: Number.NaN }],
  ])('never touches %s', (_name, change) => {
    expect(shouldRefundUnfillableShortEvent({ ...short, ...change })).toBe(false);
  });

  it('reads the pool only when nothing else stands in the way', () => {
    const unread = { ...short, hostPoolHasHorse: undefined };
    expect(shortEventAwaitsOnlyItsPoolRead(unread)).toBe(true);
    expect(shortEventAwaitsOnlyItsPoolRead({ ...unread, rosterCount: 3 })).toBe(false);
    expect(shortEventAwaitsOnlyItsPoolRead({ ...unread, nowMs: START })).toBe(false);
  });

  it('refunds only a roster still short, with nobody seated by a launch', () => {
    const r = { status: 'registered' };
    expect(rosterIsStillShort([r, r], 3)).toBe(true);
    expect(rosterIsStillShort([r, r, r], 3)).toBe(false);
    expect(rosterIsStillShort([r, { status: 'playing' }], 3)).toBe(false);
    expect(rosterIsStillShort([], 3)).toBe(false);
    expect(rosterIsStillShort(null, 3)).toBe(false);
  });
});

describe('the engine', () => {
  const ID = '165a5cd9-7aea-497e-97c7-b361dcf4d1ef';
  beforeEach(() => vi.mocked(reportError).mockClear());
  afterEach(() => vi.restoreAllMocks());

  function harness(opts: {
    fresh: Array<{ status: string }> | null;
    horse?: boolean;
    refusal?: { code: string; message: string };
  }) {
    const server = Object.create(GameServer.prototype) as any;
    server.pastStartTopUpClock = new Map();
    server.readEmptyEventHostPoolHorse = vi.fn(async () => opts.horse ?? false);
    const work: Promise<void>[] = [];
    server.launchEmptyEventCancel = (_id: string, _g: number, job: any) => {
      work.push(job(() => true));
      return true;
    };
    const query: any = {};
    for (const step of ['select', 'eq', 'in']) query[step] = () => query;
    query.limit = async () => ({
      data: opts.fresh,
      error: opts.fresh ? null : { message: 'read failed' },
    });
    vi.spyOn(supabase as any, 'from').mockReturnValue(query);
    const rpc = vi
      .spyOn(supabase as any, 'rpc')
      .mockResolvedValue({ data: {}, error: opts.refusal ?? null } as any);
    const run = async (event: Partial<UnfillableShortEvent> = {}) => {
      const due = await server.refundUnfillableShortEvent(
        { id: ID, name: 'QUICKSHOP POKER 2027' },
        { ...short, hostPoolHasHorse: undefined, ...event },
        1
      );
      await Promise.all(work);
      return due;
    };
    return { server, rpc, run };
  }
  const two = [{ status: 'registered' }, { status: 'registered' }];

  it('cancels through the one authority, once', async () => {
    const h = harness({ fresh: two });
    expect(await h.run()).toBe(true);
    expect(await h.run()).toBe(true);
    expect(h.rpc.mock.calls).toEqual([
      ['atomic_cancel_tournament', { p_tournament_id: ID, p_admin_id: null }],
    ]);
  });

  it('leaves an event a horse can fill to the top-up', async () => {
    const h = harness({ fresh: two, horse: true });
    expect(await h.run()).toBe(false);
    expect(h.rpc).not.toHaveBeenCalled();
  });

  it('cancels nothing when the last player entered since the pass read the roster', async () => {
    const h = harness({ fresh: [...two, { status: 'registered' }] });
    await h.run();
    expect(h.rpc).not.toHaveBeenCalled();
  });

  it('cancels nothing on a failed read', async () => {
    const h = harness({ fresh: null });
    await h.run();
    expect(h.rpc).not.toHaveBeenCalled();
  });

  it('reports a refused refund', async () => {
    const h = harness({ fresh: two, refusal: { code: '55000', message: 'refused' } });
    await h.run();
    expect(vi.mocked(reportError).mock.calls[0]?.[1]).toBe(
      'GameServer.unfillable_short_event_refund_refused'
    );
  });
});
