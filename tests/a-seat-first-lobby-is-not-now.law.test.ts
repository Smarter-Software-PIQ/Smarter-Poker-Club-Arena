/**
 * LAW: A SEAT-FIRST LOBBY IS NEVER FILED UNDER "NOW", AND TWO EVENTS ON THE
 * SAME MINUTE NEVER TRADE PLACES (2026-12-31).
 *
 * Root cause pinned here. `/tournaments` sectioned every row with
 * `tournamentLobbyTimeGroup(lead.startTime)`. A Spin or Sit N Go lobby is a
 * REGISTERING row whose `start_time` is the minute the lobby opened, often days
 * earlier, so `diffMins < 0` filed it under "Now" (order 0). On the Midway
 * Union board at 2026-12-31 17:18 Chicago about eighty empty Spin and Sit N Go
 * lobbies stood in "Now", above "Starting Soon (< 30 Min)", and the scheduled
 * event starting in 12 minutes was some eighty cards down. The owner's order
 * of 2026-12-26 (tests/tournament-lobby-surfaces-share-one-order.law.test.ts:
 * pins, Late Reg, Starting Soon, Registering, closed Running last) is kept
 * exactly; this law covers what it did not: which section a row with no start
 * clock belongs in, and what breaks a tie.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  compareStartsWhenFullRow,
  compareTournamentLobbyRow,
  RUNNING_LOBBY_GROUP,
  STARTS_WHEN_FULL_LOBBY_GROUP,
  tournamentLobbyGroup,
  tournamentLobbyPhaseRank,
  type TournamentLobbyGroupRow,
  type TournamentLobbyOrderRow,
} from '../src/pages/tournament/tournamentLobbyOrder';
import { tournamentLobbyTimeGroup } from '../src/utils/tournamentLobbyTimeGroup';

const NOW = new Date(2026, 11, 31, 17, 18, 0, 0).getTime();
const MINUTE = 60_000;
const iso = (offsetMinutes: number) => new Date(NOW + offsetMinutes * MINUTE).toISOString();

function row(overrides: Partial<TournamentLobbyGroupRow> = {}): TournamentLobbyGroupRow {
  return {
    status: 'REGISTERING',
    startTime: iso(120),
    started_at: null,
    current_level: 0,
    late_reg_levels: 11,
    late_reg_mins: 0,
    prize_pool_finalized: false,
    startsWhenFull: false,
    isRegistered: false,
    ...overrides,
  };
}
const group = (r: TournamentLobbyGroupRow) =>
  tournamentLobbyGroup(r, tournamentLobbyTimeGroup, NOW);

describe('which section of /tournaments a row belongs in', () => {
  it('files a Spin lobby opened two days ago under Starts When Full, not Now', () => {
    const spin = row({ startsWhenFull: true, startTime: iso(-2 * 24 * 60), late_reg_levels: 0 });
    expect(tournamentLobbyTimeGroup(spin.startTime, NOW).label).toBe('Now');
    expect(group(spin)).toEqual(STARTS_WHEN_FULL_LOBBY_GROUP);
  });

  it('puts that section after today and before tomorrow', () => {
    const laterToday = tournamentLobbyTimeGroup(iso(5 * 60), NOW);
    const tomorrow = tournamentLobbyTimeGroup(iso(20 * 60), NOW);
    expect(laterToday.label).toBe('Later Today');
    expect(tomorrow.label).toBe('Tomorrow');
    expect(STARTS_WHEN_FULL_LOBBY_GROUP.order).toBeGreaterThan(laterToday.order);
    expect(STARTS_WHEN_FULL_LOBBY_GROUP.order).toBeLessThan(tomorrow.order);
  });

  it('leaves scheduled events on the clock', () => {
    expect(group(row({ startTime: iso(12) })).label).toBe('Starting Soon (< 30 Min)');
    expect(group(row({ startTime: iso(72) })).label).toBe('Next Hour (30 Min - 2 Hours)');
    const lateReg = row({
      status: 'RUNNING',
      startTime: iso(-48),
      started_at: iso(-48),
      current_level: 8,
      late_reg_mins: 60,
    });
    expect(group(lateReg).label).toBe('Now');
  });

  it("keeps the viewer's own seat-first game where it was, and a running one too", () => {
    const mine = row({ startsWhenFull: true, startTime: iso(-30), isRegistered: true });
    expect(group(mine).label).toBe('Now');
    const dealing = row({
      startsWhenFull: true,
      status: 'RUNNING',
      startTime: iso(-10),
      started_at: iso(-10),
      late_reg_levels: 0,
      prize_pool_finalized: true,
    });
    expect(group(dealing)).toEqual(RUNNING_LOBBY_GROUP);
  });

  it('never drops a row: every status lands in some section', () => {
    for (const status of ['ANNOUNCED', 'REGISTERING', 'LATE_REG', 'RUNNING', 'BAGGED', 'COMPLETED'])
      for (const startsWhenFull of [true, false])
        expect(group(row({ status, startsWhenFull })).label).toBeTruthy();
  });

  it('orders Starts When Full by price, then name, then id', () => {
    const rows = [
      { id: 'c', name: '5 Chip Spin NLH', buyIn: 5 },
      { id: 'b', name: '1 Chip Spin PLO6', buyIn: 1 },
      { id: 'a', name: '1 Chip Spin NLH', buyIn: 1 },
      { id: 'a2', name: '1 Chip Spin NLH', buyIn: 1 },
    ];
    expect([...rows].sort(compareStartsWhenFullRow).map((r) => r.id)).toEqual([
      'a',
      'a2',
      'b',
      'c',
    ]);
    expect(
      [...rows]
        .reverse()
        .sort(compareStartsWhenFullRow)
        .map((r) => r.id)
    ).toEqual(['a', 'a2', 'b', 'c']);
  });
});

describe('two events on the same minute', () => {
  const order = (id: string, name: string): TournamentLobbyOrderRow => ({
    id,
    name,
    isPinned: false,
    status: 'REGISTERING',
    startTime: iso(72),
    started_at: null,
    current_level: 0,
    late_reg_levels: 11,
    late_reg_mins: 0,
    prize_pool_finalized: false,
  });

  it('are ordered by name, then id, whichever order the reads returned them in', () => {
    const bounty = order('2', '20 Chip Bounty (NLH)');
    const plo = order('1', 'Dinner Break PLO (PLO4)');
    const twin = order('0', 'Dinner Break PLO (PLO4)');
    const sorted = (rows: TournamentLobbyOrderRow[]) =>
      rows.sort((a, b) => compareTournamentLobbyRow(a, b, NOW)).map((r) => r.id);
    expect(sorted([plo, twin, bounty])).toEqual(['2', '0', '1']);
    expect(sorted([bounty, twin, plo])).toEqual(['2', '0', '1']);
    expect(compareTournamentLobbyRow(bounty, bounty, NOW)).toBe(0);
  });
});

describe("the owner's phase order holds at its boundaries", () => {
  const phase = (more: Partial<TournamentLobbyGroupRow>) =>
    tournamentLobbyPhaseRank(row(more) as TournamentLobbyOrderRow, NOW);

  it('exactly 60 minutes out is Starting Soon; one minute more is Registering', () => {
    expect(phase({ startTime: iso(60) })).toBe(1);
    expect(phase({ startTime: iso(61) })).toBe(2);
  });

  it('late registration is first while open and sinks to Running the moment it closes', () => {
    const running = { status: 'RUNNING', startTime: iso(-59), started_at: iso(-59) };
    expect(phase({ ...running, late_reg_levels: 11, late_reg_mins: 60, current_level: 3 })).toBe(0);
    const closedByClock = { ...running, startTime: iso(-60), started_at: iso(-60) };
    expect(phase({ ...closedByClock, late_reg_levels: 11, late_reg_mins: 60 })).toBe(3);
    expect(phase({ ...running, late_reg_levels: 11, current_level: 11 })).toBe(3);
  });

  it("a registered event far in the future keeps its clock place (the owner's order has no registered tier)", () => {
    const far = { ...row({ startTime: iso(22 * 60), isRegistered: true }), isPinned: false };
    const soon = { ...row({ startTime: iso(22) }), isPinned: false };
    expect(compareTournamentLobbyRow(soon, far, NOW)).toBeLessThan(0);
  });
});

describe('the lobby page uses the section rule', () => {
  it('sections rows through tournamentLobbyGroup and never by start_time alone', () => {
    const page = readFileSync('src/pages/tournament/TournamentLobbyPage.tsx', 'utf8');
    expect(page).toContain('tournamentLobbyGroup(');
    expect(page).toContain('compareStartsWhenFullRow(');
    expect(page).not.toMatch(/:\s*tournamentLobbyTimeGroup\(lead\.startTime\)/);
  });

  it('reads no player identity to order or section a row (CLAUDE.md 10.5)', () => {
    for (const file of [
      'src/pages/tournament/tournamentLobbyOrder.ts',
      'src/pages/tournament/tournamentStartHere.ts',
    ])
      expect(readFileSync(file, 'utf8')).not.toMatch(/is_?horse/i);
  });
});
