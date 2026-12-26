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
  seatRetryDelay,
} from '../src/lib/liveSeatReturn';
import { gamesFillBar, pickObserveSlot } from '../src/utils/tabSlots';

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

describe('only four games fill the bar (Dan 2026-08-21)', () => {
  const page = [
    { id: 'lobby:1', kind: 'lobby' as const },
    { id: 'hub:1', kind: 'hub' as const },
    { id: 'hub:2' },
  ];
  const games = (n: number) => Array.from({ length: n }, (_, i) => ({ id: `g${i}` }));

  it('an open page is never counted as a game', () => {
    expect(gamesFillBar([...games(3), ...page], 4)).toBe(false);
    expect(gamesFillBar([...games(4), ...page], 4)).toBe(true);
    expect(pickObserveSlot([{ id: 'g', seated: true }, ...page], 0, 'new', 4)).toEqual({
      action: 'append',
      index: 4,
    });
  });

  it('every door that opens a game or the lobby asks that one question', () => {
    const doors = [
      "useMasterBusSubscription('TABLE_SEATED'",
      "useMasterBusSubscription('OPEN_LOBBY_TAB'",
      "useMasterBusSubscription('OPEN_WAITLIST_SEAT_TAB'",
      'const openTournamentTab = useCallback(',
    ];
    for (const door of doors) {
      const from = MULTI.indexOf(door);
      expect(from, door).toBeGreaterThan(-1);
      const cap = MULTI.slice(from).match(/if \(([^\n]*MAX_TABLES[^\n]*)\) \{/);
      expect(cap?.[1], door).toBe('gamesFillBar(prev, MAX_TABLES)');
    }
    expect(read('src/components/table/TableTabBar.tsx')).toContain(
      'const barIsFull = gamesFillBar(tabs, maxTables);'
    );
  });

  it('only a World Hub page is capped by open tabs, when opened and when restored', () => {
    const byTabs = MULTI.match(/\b\w+\.length (?:>=|<|===|>) MAX_TABLES/g) ?? [];
    expect(byTabs).toEqual(['prev.length >= MAX_TABLES', 'next.length >= MAX_TABLES']);
    for (const file of ['src/utils/tabSlots.ts', 'src/utils/followTournamentPlayer.ts'])
      expect(read(file)).not.toMatch(/tabs\.length (?:>=|<) (?:cap|maxTables)/);
  });
});

describe('an unanswered seat read is asked again until it is answered', () => {
  it('backs off to thirty seconds and never gives up', () => {
    expect([1, 2, 3].map(seatRetryDelay)).toEqual([3_000, 6_000, 9_000]);
    expect(seatRetryDelay(10)).toBe(30_000);
    expect(seatRetryDelay(5_000)).toBe(30_000);
  });

  it('every way the read can fail asks again, and so does a restored page', () => {
    expect(MULTI.match(/askForSeatsAgain\(\);/g)).toHaveLength(4);
    expect(MULTI).toContain("window.addEventListener('pageshow', recover);");
  });
});

describe('a leave and the close that follows it are one act', () => {
  it('whichever handler removes the tab says so before the next message arrives', () => {
    for (const [from, removed] of [
      ["useMasterBusSubscription('TABLE_LEFT'", 'newTables'],
      ["if (payload?.action !== 'CLOSE_TABLE_TAB'", 'next'],
    ]) {
      const handler = MULTI.slice(MULTI.indexOf(from));
      const known = handler.indexOf(`tablesRef.current = ${removed};`);
      expect(known, from).toBeGreaterThan(-1);
      expect(known, from).toBeLessThan(handler.indexOf(`setTables(${removed});`));
    }
  });

  it('a closed Lightning room is matched by its game, not by a table id it never had', () => {
    expect(closedTableFor(3, 0, 'cluster').clusterId).toBe('cluster');
    expect(MULTI).toContain('row.cluster_id === closed.clusterId');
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
