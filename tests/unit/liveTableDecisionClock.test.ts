import type { Page } from '@playwright/test';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { EngineSocketJournal } from '../e2e/support/liveTableRealtime';

vi.mock('@playwright/test', () => ({ expect: {} }));

// Offsets from the turn in production hand 62963578. The other player's
// reconnect rearmed only the remainder of their protection, on the same turn.
const start = 1_797_784_443_127;
const state = {
  table_id: 'cash',
  hand_number: 62963578,
  current_player: 'seat3',
  action_context: 'decision',
  turn_start_time_ms: start + 41_021,
  turn_duration_ms: 26_020,
  server_time_ms: start + 45_100,
};

function observe(change = {}, type = 'turn_change') {
  vi.useFakeTimers();
  vi.setSystemTime(start + 45_100);
  localStorage.setItem('smarter-poker-auth', JSON.stringify({ access_token: 'fixture' }));
  const read = vi.fn(async () => ({ ok: true, json: async () => ({ ...state, ...change }) }));
  vi.stubGlobal('fetch', read);
  const journal = new EngineSocketJournal({
    on: vi.fn(),
    evaluate: async (fn: (input: unknown) => Promise<unknown>, arg: unknown) => fn(arg),
  } as unknown as Page);
  const send = (offset: number, event: string, extra = {}) =>
    journal.frames.push({
      at: start + offset,
      direction: 'received',
      socketId: 1,
      message: {
        type: 'EVENT',
        tableId: 'cash',
        seq: journal.frames.length + 1,
        payload: {
          type: event,
          timestamp: start + offset,
          hand_number: state.hand_number,
          ...extra,
        },
      },
    });
  send(0, type, { user_id: 'seat3', action_context: 'decision', deadline_ms: start + 25_000 });
  send(24_000, 'timer_countdown');
  send(41_021, 'maintenance_break_ended');
  send(44_000, 'player_action', { replayed: true });
  const wait = () => journal.waitForCausalHandCycle('cash', start, 95_000, 45_000, 'stalled');
  return { read, wait, send, journal };
}

afterEach(() => {
  localStorage.removeItem('smarter-poker-auth');
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('the browser requires a live decision clock and a real hand boundary', () => {
  it('proves the rearm once and still waits for action, completion and the next live deal', async () => {
    const { read, wait, send, journal } = observe();
    const result = wait();
    await vi.advanceTimersByTimeAsync(24_100);
    send(69_200, 'player_action');
    await vi.advanceTimersByTimeAsync(800);
    send(70_000, 'hand_complete');
    await vi.advanceTimersByTimeAsync(1000);
    send(71_000, 'hand_started', { hand_number: 62963600, dealer_seat: 4 });
    await vi.advanceTimersByTimeAsync(2_000);
    const cycle = await result;
    expect(cycle.nextHandNumber).toBe(62963600);
    expect(cycle.maxObservedSilenceMs).toBeLessThanOrEqual(45_000);
    expect(cycle.observedTypes).toEqual(['turn_change', 'player_action']);
    expect(read).toHaveBeenCalledOnce();
    expect(journal.summary('cash').clockEvidence).toEqual([
      {
        tableId: 'cash',
        handNumber: 62963578,
        gapMs: 45_100,
        rearmedAfterMs: 41_021,
        durationMs: 26_020,
      },
    ]);
  });

  it.each([
    { table_id: 'other' },
    { hand_number: 1 },
    { current_player: 'other' },
    { action_context: 'another' },
    { turn_start_time_ms: start },
    { turn_start_time_ms: start + 45_001 },
    { turn_duration_ms: 1000 },
    { turn_duration_ms: 45_001 },
    { server_time_ms: start },
    { turn_duration_ms: null },
  ])('refuses missing, stale or unrelated evidence %o', async (change) => {
    await expect(observe(change).wait()).rejects.toThrow('stalled');
  });

  it('does not turn a failed read or an ordinary event into an exception to the limit', async () => {
    const { read, wait } = observe();
    read.mockRejectedValueOnce(new Error('unavailable'));
    await expect(wait()).rejects.toThrow('stalled');
    const other = observe({}, 'player_action');
    await expect(other.wait()).rejects.toThrow('stalled');
    expect(other.read).not.toHaveBeenCalled();
  });

  it('requires a live action by the new deadline plus enforcement grace even if the hand eventually finishes', async () => {
    const { wait, send } = observe({ turn_duration_ms: 5_000 });
    const failure = expect(wait()).rejects.toThrow('stalled');
    await vi.advanceTimersByTimeAsync(14_000);
    send(59_100, 'player_action');
    send(59_200, 'hand_complete');
    send(59_300, 'hand_started', { hand_number: 62963600, dealer_seat: 4 });
    await vi.advanceTimersByTimeAsync(500);
    await failure;
  });

  it('fails a freeze even when the clock was verified and never renews it', async () => {
    const { read, wait } = observe();
    const failure = expect(wait()).rejects.toThrow('stalled');
    await vi.advanceTimersByTimeAsync(46_000);
    await failure;
    expect(read).toHaveBeenCalledOnce();
  });
});
