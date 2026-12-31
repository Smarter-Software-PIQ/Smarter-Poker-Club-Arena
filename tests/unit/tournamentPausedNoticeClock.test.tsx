import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render, renderHook, screen } from '@testing-library/react';
import {
  useTournamentPausedNotice,
  type UseTournamentPausedNoticeInput,
} from '../../src/hooks/useTournamentPausedNotice';
import { TOURNAMENT_IDLE_NOTICE_MS } from '../../src/utils/tournamentPausedNotice';
import { TournamentPausedNotice } from '../../src/components/table/TournamentPausedNotice';
import { LEVEL_HELD_AFTER_MS, levelIsHeld } from '../../src/components/tournament/heldLevelClock';

const table: UseTournamentPausedNoticeInput = {
  isActive: true,
  tableId: 'table-8',
  handNumber: 41,
  handNotRecordedAtMs: null,
  isTournament: true,
  tournamentRunning: true,
  heroSeated: true,
  isHandInProgress: false,
  breakActive: false,
  handForHand: false,
  pauseOwners: [],
  seatsWithChips: 6,
  connected: true,
  enginePausedTable: false,
};

describe('the clock behind the Tournament Paused line', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-31T03:01:00Z'));
  });
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
  });

  it('says nothing through an ordinary gap, then says paused, then clears on the next hand', () => {
    const { result, rerender } = renderHook((props) => useTournamentPausedNotice(props), {
      initialProps: table,
    });
    expect(result.current).toBeNull();
    act(() => void vi.advanceTimersByTime(TOURNAMENT_IDLE_NOTICE_MS - 2_000));
    expect(result.current).toBeNull();
    act(() => void vi.advanceTimersByTime(3_000));
    expect(result.current?.cause).toBe('no_hand_dealt');
    rerender({ ...table, handNumber: 42, isHandInProgress: true });
    expect(result.current).toBeNull();
    // The hand ends: the wait is counted again from here, not from the old stop.
    rerender({ ...table, handNumber: 42, isHandInProgress: false });
    act(() => void vi.advanceTimersByTime(TOURNAMENT_IDLE_NOTICE_MS - 2_000));
    expect(result.current).toBeNull();
  });

  it('the engine saying a hand is not recorded shows at once and ends with the next hand', () => {
    const { result, rerender } = renderHook((props) => useTournamentPausedNotice(props), {
      initialProps: table,
    });
    act(() => void vi.advanceTimersByTime(5_000));
    rerender({ ...table, handNotRecordedAtMs: Date.now() });
    expect(result.current?.cause).toBe('hand_not_recorded');
    act(() => void vi.advanceTimersByTime(1_000));
    rerender({
      ...table,
      handNumber: 42,
      isHandInProgress: true,
      handNotRecordedAtMs: Date.now() - 1_000,
    });
    expect(result.current).toBeNull();
  });

  it('a table that has not dealt its first hand, or sits in the background, says nothing', () => {
    const fresh = renderHook((props) => useTournamentPausedNotice(props), {
      initialProps: { ...table, handNumber: 0 },
    });
    act(() => void vi.advanceTimersByTime(TOURNAMENT_IDLE_NOTICE_MS * 4));
    expect(fresh.result.current).toBeNull();
    const background = renderHook((props) => useTournamentPausedNotice(props), {
      initialProps: { ...table, isActive: false, enginePausedTable: true },
    });
    expect(background.result.current).toBeNull();
  });

  it('a rebuilt table that reports hand 0 still counts as a table that has dealt', () => {
    const { result, rerender } = renderHook((props) => useTournamentPausedNotice(props), {
      initialProps: table,
    });
    rerender({ ...table, handNumber: 0 });
    act(() => void vi.advanceTimersByTime(TOURNAMENT_IDLE_NOTICE_MS + 1_000));
    expect(result.current?.cause).toBe('no_hand_dealt');
  });

  it('prints the line as a polite status', () => {
    render(
      <TournamentPausedNotice message="Tournament Paused. Your Chips Are Safe. Play Will Resume Shortly." />
    );
    const line = screen.getByTestId('tournament-paused-notice');
    expect(line.getAttribute('role')).toBe('status');
    expect(line.textContent).toBe(
      'Tournament Paused. Your Chips Are Safe. Play Will Resume Shortly.'
    );
  });
});

describe('a level that is due but held reads Paused', () => {
  const now = Date.parse('2026-12-31T03:10:00Z');
  it('keeps the digits while the level counts and through an ordinary level change', () => {
    expect(levelIsHeld({ zeroSinceMs: null, nowMs: now })).toBe(false);
    expect(levelIsHeld({ zeroSinceMs: now - (LEVEL_HELD_AFTER_MS - 1), nowMs: now })).toBe(false);
  });
  it('says so once the level has sat at zero', () => {
    expect(levelIsHeld({ zeroSinceMs: now - LEVEL_HELD_AFTER_MS, nowMs: now })).toBe(true);
  });
  it('a player who opens the table mid-hold is told at once when the engine gives the due time', () => {
    // The level came due at 21:08:51 Chicago on December 30 and was held for 17 minutes.
    const due = Date.parse('2026-12-31T03:08:51Z');
    expect(levelIsHeld({ levelEndsAtMs: due, zeroSinceMs: now, nowMs: now })).toBe(true);
    expect(levelIsHeld({ levelEndsAtMs: 0, zeroSinceMs: now, nowMs: now })).toBe(false);
  });
  it('the dock prints the word in place of 0:00', () => {
    const hud = readFileSync('src/components/tournament/TournamentHUD.tsx', 'utf8');
    expect(hud).toMatch(/: levelHeld\s*\? LEVEL_HELD_CLOCK_TEXT\s*: fmtClock\(liveRemaining\)/);
    expect(hud).toContain('clockText === LEVEL_HELD_CLOCK_TEXT');
  });
});
