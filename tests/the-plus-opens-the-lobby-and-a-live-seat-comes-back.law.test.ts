/**
 * THE "+" OPENS THE GAME LOBBY, AND A LIVE SEAT ALWAYS COMES BACK (Dan 2026-12-24)
 *
 * Dan, 2026-12-24, verbatim: "WHEN YOU ARE INSIDE A LIVE GAME, AND HIT THE + BUTTON, IT SHOULD JUST OPEN A NEW TAB DIRECTLY INTO THE GAME LOBBY, INSTEAD OF SHOWING YOU SIMILAR GAMES"
 *
 * Dan, 2026-12-24, verbatim: "ANYTIME THEY COME BACK TO THE GAME LOBBY, THERE "CURRENT SEAT" SHOULD 1O0$ ALWAYS BE LIVE AND RUNNING AND ALL THEY HAVE TO DO IS CLICK THE ACTION PILL"
 *
 * Registry: docs/laws.d/the-plus-opens-the-lobby-and-a-live-seat-comes-back.md
 * Rendered behaviour: tests/unit/multiTableSeatRebuild.test.tsx
 */
import { describe, expect, it } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { sliceBetween } from './helpers/sourceWindow';
import {
  RELEASED_SEAT_SETTLE_MS,
  UNKNOWN_SEAT_SETTLE_MS,
  closedTableFor,
  closeStillHolds,
} from '../src/lib/liveSeatReturn';

const read = (p: string) => readFileSync(resolve(__dirname, '..', p), 'utf8');
const MULTI = read('src/pages/MultiTablePage.tsx');

describe('"+" goes straight to the lobby', () => {
  const handler = sliceBetween(
    MULTI,
    'const handleAddTable = useCallback(',
    '// ─── Update table info'
  );

  it('opens the lobby tab with nothing awaited in front of it', () => {
    expect(handler).toContain("masterBus.emit('OPEN_LOBBY_TAB'");
    expect(handler).not.toMatch(/\bawait\b|\basync\b|supabase/);
  });

  it('the similar-games sheet is gone', () => {
    expect(MULTI).not.toMatch(/quick-?join/i);
    for (const lib of ['quickJoinRanking', 'quickJoinSpins', 'quickJoinTournaments'])
      expect(existsSync(resolve(__dirname, `../src/lib/${lib}.ts`))).toBe(false);
  });

  it('knows the home club even when pressed before the table lookup lands', () => {
    expect(handler).toMatch(/void commitHomeClub\(known \?\? null\)/);
  });
});

describe('closing a tab never hides a live seat', () => {
  const now = 1_000_000;

  it('the close outranks the seat row only while a release could be landing', () => {
    const released = closedTableFor(4, now);
    expect(closeStillHolds(released, {}, now + RELEASED_SEAT_SETTLE_MS - 1)).toBe(true);
    expect(closeStillHolds(released, {}, now + RELEASED_SEAT_SETTLE_MS)).toBe(false);
    const unknown = closedTableFor(0, now);
    expect(closeStillHolds(unknown, {}, now + UNKNOWN_SEAT_SETTLE_MS)).toBe(false);
  });

  it('a leave waiting for its hand holds for as long as the server says so', () => {
    const closed = closedTableFor(4, now);
    expect(closeStillHolds(closed, { leave_pending: true }, now + 3_600_000)).toBe(true);
    expect(closeStillHolds(closed, { leave_pending: false }, now + 3_600_000)).toBe(false);
  });

  it('the seat read carries leave_pending, and every lobby arrival asks', () => {
    expect(MULTI).toContain(".select('table_id, joined_at, leave_pending')");
    expect(MULTI).toContain('}, [user?.id, hidden, location.pathname, scheduleSeatResync]);');
  });
});
