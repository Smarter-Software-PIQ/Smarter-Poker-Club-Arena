/**
 * The Just Sat tag ends on time (2026-12-31): the page's clock is re-read at
 * the moment the earliest fresh seat stops being fresh, with one timer, and
 * with none while no seat is inside its first two minutes.
 */
import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useJustSatClock } from '../../src/hooks/useJustSatClock';
import type { LiveSeat } from '../../src/lib/clubLiveSeats';
import { JUST_SAT_MS, seatJustSat } from '../../src/lib/rosterAttention';

const START = Date.parse('2026-12-31T20:00:00Z');
const seat = (seatedAt?: number): LiveSeat => ({
  user_id: 'u',
  table_id: 't',
  tournament_id: null,
  name: 'PLO Madness',
  stakes: '0.50/1',
  is_tournament: false,
  alias: 'U',
  username: 'u',
  avatar_url: null,
  seatedAt,
});

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(START);
});
afterEach(() => vi.useRealTimers());

describe('useJustSatClock', () => {
  it('moves on when a fresh seat stops being fresh', () => {
    const seats = [seat(START - 30_000)];
    const { result } = renderHook(() => useJustSatClock(seats));
    expect(seatJustSat(seats[0], result.current)).toBe(true);
    act(() => void vi.advanceTimersByTime(JUST_SAT_MS - 30_000 - 1_000));
    expect(seatJustSat(seats[0], result.current)).toBe(true);
    act(() => void vi.advanceTimersByTime(1_100));
    expect(seatJustSat(seats[0], result.current)).toBe(false);
    expect(vi.getTimerCount()).toBe(0);
  });
  it('sets no timer when no seat is inside its first two minutes', () => {
    renderHook(() => useJustSatClock([seat(START - JUST_SAT_MS - 1), seat()]));
    expect(vi.getTimerCount()).toBe(0);
  });
  it('reads the clock again when the seats change', () => {
    const first = [seat()];
    const { result, rerender } = renderHook(({ seats }) => useJustSatClock(seats), {
      initialProps: { seats: first },
    });
    expect(result.current).toBe(START);
    vi.setSystemTime(START + 15_000);
    rerender({ seats: first });
    expect(result.current).toBe(START);
    rerender({ seats: [seat()] });
    expect(result.current).toBe(START + 15_000);
  });
});
