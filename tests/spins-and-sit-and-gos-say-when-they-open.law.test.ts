/**
 * Spins and Sit & Gos are not sold from 3:00 to 6:00 AM Chicago, and every door says
 * so before the tap (2027-01-02). The lobby said "Seats Available" all night, and the
 * refusal came after: 39 refused tries from 8 players in two weeks.
 *
 * The hours come from server/src/maintenance/dailyWindow.ts, which
 * dailyWindow.test.ts holds equal to the database policy.
 */
import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  seatFirstJoinable,
  seatSalesClosedForTheNight,
  tournamentEntry,
  tournamentStatus,
  type LobbyTournamentRow,
} from '../src/components/lobby/lobbyEntries';
import { spinSngClosed, spinSngClosedMessage, spinSngOpensLabel } from '../src/utils/spinSngHours';
import { __resetServerClock, recordServerTime } from '../src/utils/serverClock';

vi.unmock('../src/utils/spinSngHours');

const row = (over: Partial<LobbyTournamentRow> = {}) =>
  ({
    id: 't1',
    name: 'Spin',
    status: 'REGISTERING',
    tournament_type: 'SPIN',
    variant: 'spin',
    format_contract: 'spin-v1',
    max_players: 3,
    current_players: 1,
    buy_in_amount: 1,
    buy_in_fee: 0,
    is_private: false,
    ...over,
  }) as unknown as LobbyTournamentRow;
const at = (iso: string) => vi.setSystemTime(new Date(iso));

describe('Spins and Sit & Gos say when they open', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    __resetServerClock();
  });
  afterEach(() => {
    __resetServerClock();
    vi.useRealTimers();
  });

  // The clocks go forward on March 14 and back on November 7, 2027, both at 2:00 AM.
  it.each([
    [
      'a winter night',
      '2027-01-02T08:59:59Z',
      '2027-01-02T09:00:00Z',
      '2027-01-02T11:59:59Z',
      '2027-01-02T12:00:00Z',
    ],
    [
      'the day clocks go forward',
      '2027-03-14T07:59:59Z',
      '2027-03-14T08:00:00Z',
      '2027-03-14T10:59:59Z',
      '2027-03-14T11:00:00Z',
    ],
    [
      'the day clocks go back',
      '2027-11-07T08:59:59Z',
      '2027-11-07T09:00:00Z',
      '2027-11-07T11:59:59Z',
      '2027-11-07T12:00:00Z',
    ],
  ])('%s: closed from 3:00 to 6:00 AM Chicago and no longer', (_day, before, from, last, open) => {
    expect([before, from, last, open].map((iso) => spinSngClosed(Date.parse(iso)))).toEqual([
      false,
      true,
      true,
      false,
    ]);
  });

  it('the badge and the seat door change together, for a private game too', () => {
    for (const game of [row(), row({ is_private: true } as Partial<LobbyTournamentRow>)]) {
      at('2027-01-02T10:00:00Z');
      const closed = tournamentEntry(game, 'spin');
      expect(closed.statusLabel).toBe(spinSngOpensLabel());
      expect(seatFirstJoinable(closed)).toBe(true); // the board's order is not touched
      expect(seatSalesClosedForTheNight(closed)).toBe(true);
      at('2027-01-02T12:00:00Z');
      const open = tournamentEntry(game, 'spin');
      expect(open.statusLabel).toBe('Seats Available');
      expect(seatSalesClosedForTheNight(open)).toBe(false);
    }
  });

  it("names the opening on the player's own clock, in the badge and in the refusal", () => {
    for (const closed of ['2027-01-02T09:00:00Z', '2027-01-02T11:59:30Z'].map(Date.parse)) {
      expect(spinSngOpensLabel(closed, 'America/Chicago')).toBe('Opens At 6:00 AM');
      expect(spinSngOpensLabel(closed, 'America/New_York')).toBe('Opens At 7:00 AM');
      expect(spinSngOpensLabel(closed, 'America/Los_Angeles')).toBe('Opens At 4:00 AM');
      expect(spinSngClosedMessage(closed, 'America/New_York')).toContain('Open Again At 7:00 AM');
    }
    for (const changeDay of ['2027-03-14T08:30:00Z', '2027-11-07T09:30:00Z'].map(Date.parse))
      expect(spinSngOpensLabel(changeDay, 'America/New_York')).toBe('Opens At 7:00 AM');
  });

  it('a game already dealing is still Running, and can be watched', () => {
    at('2027-01-02T09:05:00Z');
    const full = tournamentEntry(row({ current_players: 3 }), 'spin');
    expect(full.statusLabel).toBe('Running');
    expect(seatSalesClosedForTheNight(full)).toBe(false);
  });

  it('a multi-table tournament is not held by these hours', () => {
    at('2027-01-02T09:30:00Z');
    const mtt = row({ tournament_type: 'MTT', variant: 'mtt', format_contract: 'mtt-v2' } as never);
    expect(tournamentStatus(mtt).label).not.toMatch(/^Opens At/);
  });

  it("goes by the server's clock when the phone's is wrong", () => {
    at('2027-01-02T10:00:00Z'); // the phone says 4:00 AM
    recordServerTime(Date.parse('2027-01-02T13:00:00Z')); // it is 7:00 AM
    expect(spinSngClosed()).toBe(false);
    expect(tournamentStatus(row()).label).toBe('Seats Available');
  });

  it('every door asks the same rule', () => {
    for (const [file, rule, times] of [
      ['components/lobby/LobbyTable.tsx', 'seatSalesClosedForTheNight(e)', 1],
      ['components/lobby/GameLobbyPanel.tsx', 'seatSalesClosedForTheNight(entry)', 2],
      [
        'components/lobby/game-cards/ArenaLobbyGameCard.tsx',
        'seatSalesClosedForTheNight(entry)',
        1,
      ],
      ['components/tournament/TournamentLobbyCard.tsx', 'useSpinSngClosed(isSeatFirstCard)', 1],
      ['pages/TablePage.tsx', '!(seatFirstBuyIn && seatSalesClosed)', 1],
    ] as const) {
      const source = readFileSync(`src/${file}`, 'utf8');
      expect(source.split(rule).length - 1, file).toBe(times);
      expect(source, file).toContain('spinSngOpensLabel()');
    }
  });
});
