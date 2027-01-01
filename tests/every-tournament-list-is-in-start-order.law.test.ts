/**
 * LAW: every surface that lists tournaments uses the one shared start order
 * (owner, 2027-01-01 01:17 Chicago):
 *
 *   "And always make sure that the 'recommended' are in order from starting
 *    time, all displays should be starting time, and kept up at the top during
 *    'late register' they should never be in a random order."
 *
 * The order is `src/lib/tournamentStartOrder.ts`: late registration open on
 * top for as long as it is open, then strictly by start time, ties by start,
 * name, id; closed running events at the bottom. This law keeps three things
 * true:
 *   1. every listed surface imports that module and sorts with it;
 *   2. no file under `src/` sorts tournaments by a start time with a comparator
 *      of its own (each exemption below says why it is not a tournament list);
 *   3. the board no longer lets a buy-in, an entry count or arrival order
 *      decide between two events. The owner's tier of today's host pins
 *      (2026-10-31, 2026-12-26) still leads a board and is pinned by its own
 *      laws; below it, and inside it, this order decides.
 */
import { prioritizeTournamentFavorites } from '../src/components/lobby/tournamentFavoriteOrder';
import { compareTournamentLobbyRow } from '../src/pages/tournament/tournamentLobbyOrder';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { prioritizeTournamentFavorites } from '../src/components/lobby/tournamentFavoriteOrder';
import { tournamentEntry, type LobbyTournamentRow } from '../src/components/lobby/lobbyEntries';
import { compareTournamentLobbyRow } from '../src/pages/tournament/tournamentLobbyOrder';
import { compareTournamentEntriesByStart } from '../src/lib/tournamentStartOrder';
import { sliceBlockAfter } from './helpers/sourceWindow';

const SHARED = 'tournamentStartOrder';

/** Every surface that lists tournaments, and the shared function it must call. */
const SURFACES: Record<string, string[]> = {
  // Club lobby: Recommended and Starting Time on every tab, and the ties of a chosen sort.
  'src/pages/ClubHomePage.tsx': ['compareTournamentStartOrder', 'compareTournamentTieBreak'],
  // The lobby board (cards on a phone, rows on a desktop): MTT default and chosen-sort ties.
  'src/components/lobby/LobbyTable.tsx': [
    'compareTournamentEntriesByStart',
    'compareTournamentEntriesTieBreak',
  ],
  // The board's late registration and starting soon tiers.
  'src/components/lobby/tournamentFavoriteOrder.ts': ['compareTournamentEntriesByStartWithinOrder'],
  // /tournaments and the club tournaments page, through compareTournamentLobbyRow.
  'src/pages/tournament/tournamentLobbyOrder.ts': ['compareTournamentStartOrder'],
  // Union Games and the union page's tournament list.
  'src/pages/UnionGamesPage.tsx': ['sortTournamentsByStart'],
  'src/pages/UnionDetailPage.tsx': ['sortTournamentsByStart'],
  // The Up Next block after a tournament ends.
  'src/lib/upNextEvents.ts': ['compareTournamentStartOrder'],
  // The satellites listed on a tournament's details page.
  'src/components/tournament/details/useSatellites.ts': ['sortTournamentsByStart'],
};

/** Pages that order through `compareTournamentLobbyRow`, which is the shared order. */
const THROUGH_LOBBY_ROW = [
  'src/pages/tournament/TournamentLobbyPage.tsx',
  'src/pages/TournamentPage.tsx',
];

/**
 * Files that mention a start time inside a sort and are not a list of
 * tournaments a player browses. Adding a file here needs its reason.
 */
const NOT_A_TOURNAMENT_LIST: Record<string, string> = {
  'src/lib/tournamentStartOrder.ts': 'the shared order itself',
  'src/pages/tournament/startHereSelection.ts':
    'picks two events for the Start Here strip (one free, one cheapest); not a list, and its ties already end in start, name, id',
  'src/components/tournament/MttExport.tsx': 'the operator schedule export file, oldest first',
  'src/utils/scheduleTimeZone.ts': 'sorts clock strings of one recurring schedule',
  'src/components/tournament/RecurringSchedules.tsx':
    'sorts the weekday numbers of one recurring schedule',
  'src/lib/startingSoonNudge.ts': 'picks the single soonest event for one nudge; not a list',
  'src/utils/overlayAnnouncements.ts':
    'ranks overlay announcements by the size of the overlay, which is what that strip announces',
};

function sourceFiles(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) sourceFiles(path, out);
    else if (/\.(ts|tsx)$/.test(name) && !/\.(test|spec)\./.test(name)) out.push(path);
  }
  return out;
}

/** The whole `.sort( ... )` call that opens at `from`, to its own closing parenthesis. */
function sortCall(source: string, from: number): string {
  const open = source.indexOf('(', from);
  let depth = 0;
  for (let index = open; index < source.length; index += 1) {
    if (source[index] === '(') depth += 1;
    else if (source[index] === ')' && (depth -= 1) === 0) return source.slice(from, index);
  }
  return source.slice(from);
}

describe('every tournament list is in the shared start order', () => {
  it.each(Object.entries(SURFACES))('%s sorts with the shared module', (file, names) => {
    const source = readFileSync(file, 'utf8');
    expect(source).toMatch(new RegExp(`from '[./]+(lib/)?${SHARED}'`));
    for (const name of names) {
      // Imported and called, not only imported.
      expect(source.split(name).length - 1).toBeGreaterThanOrEqual(2);
    }
  });

  it.each(THROUGH_LOBBY_ROW)('%s orders through compareTournamentLobbyRow', (file) => {
    expect(readFileSync(file, 'utf8')).toMatch(
      /\.sort\([^)]*\)?[\s\S]{0,80}compareTournamentLobbyRow\(/
    );
  });

  it('no other file sorts tournaments by a start time with a comparator of its own', () => {
    const offenders: string[] = [];
    for (const file of sourceFiles('src')) {
      const source = readFileSync(file, 'utf8');
      if (!/tournament/i.test(source)) continue;
      const sortsByStart = [...source.matchAll(/\.sort\(/g)].some((match) =>
        /start_time|startTime|startsAt|startValue|startMs/.test(sortCall(source, match.index))
      );
      if (!sortsByStart) continue;
      if (file in SURFACES || file in NOT_A_TOURNAMENT_LIST) continue;
      if (source.includes(SHARED) || source.includes('compareTournamentLobbyRow')) continue;
      offenders.push(file);
    }
    expect(offenders).toEqual([]);
  });

  it('the club lobby no longer breaks a tie by buy-in, entries or the browser locale', () => {
    const clubHome = readFileSync('src/pages/ClubHomePage.tsx', 'utf8');
    expect(clubHome).not.toContain('tournamentOpenFirst');
    expect(clubHome).not.toContain('cmpNameTourn');
    const block = sliceBlockAfter(clubHome, 'switch (tournSortKey) {');
    expect(block).toContain("case 'starting_soon':\n      case 'recommended':");
    expect(block).toContain('return rows.sort(byStart);');
    expect(block).not.toMatch(/localeCompare/);
    // A chosen price or player order ends in start, name, id.
    expect(block.match(/tieBreak\(a, b\)/g)?.length).toBe(3);
  });

  it('below the owner tier of today pins, the board is the start order with late registration on top', () => {
    const NOW = Date.now();
    const row = (id: string, startsInMin: number, extra: Partial<LobbyTournamentRow> = {}) =>
      tournamentEntry(
        {
          id,
          name: id,
          game_type: 'NLH',
          format_contract: 'mtt-v2',
          current_players: 10,
          max_players: null,
          buy_in_amount: 15,
          buy_in_fee: 0,
          status: 'REGISTERING',
          start_time: new Date(NOW + startsInMin * 60_000).toISOString(),
          ...extra,
        } as LobbyTournamentRow,
        'mtt'
      );
    const started = new Date(NOW - 10 * 60_000).toISOString();
    const schedule = [
      row('late', -10, { status: 'RUNNING', started_at: started, late_reg_mins: 60 }),
      row('morning', 180),
      row('noon-a', 360, { name: 'Alpha' }),
      row('noon-b', 360, { name: 'Bravo' }),
      row('evening', 600),
    ].sort(compareTournamentEntriesByStart);
    expect(schedule.map((entry) => entry.id)).toEqual([
      'late',
      'morning',
      'noon-a',
      'noon-b',
      'evening',
    ]);
    // The tiers never reorder what the shared order decided.
    expect(prioritizeTournamentFavorites(schedule, new Set(), new Set())).toEqual(schedule);

    const lobbyRow = (id: string, startsInMin: number) => ({
      id,
      name: id,
      isPinned: false,
      status: 'REGISTERING',
      startTime: new Date(NOW + startsInMin * 60_000).toISOString(),
    });
    expect(compareTournamentLobbyRow(lobbyRow('a', 60), lobbyRow('b', 60), NOW)).toBeLessThan(0);
    expect(compareTournamentLobbyRow(lobbyRow('b', 60), lobbyRow('a', 60), NOW)).toBeGreaterThan(0);
    expect(compareTournamentLobbyRow(lobbyRow('z', 30), lobbyRow('a', 60), NOW)).toBeLessThan(0);
  });
});

/* The board of 2027-01-01 at 2 AM Chicago, as production held it. The Nightly
   35K and the 100 Chip Mystery Bounty are host pinned and stood above the 8 AM
   game all day. Owner: "they should never be in a random order". */
describe('a host pin never moves a scheduled event off the clock', () => {
  it('the live Midway board reads in start order on both lobbies', () => {
    const now = Date.parse('2027-01-01T08:00:00Z');
    const board = [
      ['Nightly 35K (NLH)', '2027-01-02T01:00:00Z', true],
      ['100 Chip Mystery Bounty (NLH)', '2027-01-02T03:00:00Z', true],
      ['Midday Free Buy (NLH)', '2027-01-01T18:30:00Z', false],
      ['Sunrise Bounty (NLH)', '2027-01-01T14:00:00Z', false],
      ['7 Chip Turbo (NLH)', '2027-01-01T21:15:00Z', false],
    ] as const;
    const expected = [...board].sort((a, b) => a[1].localeCompare(b[1])).map((r) => r[0]);

    const page = board.map(([name, startTime, isPinned]) => ({
      id: name,
      name,
      status: 'REGISTERING',
      startTime,
      isPinned,
    })) as unknown as Parameters<typeof compareTournamentLobbyRow>[0][];
    expect(page.sort((a, b) => compareTournamentLobbyRow(a, b, now)).map((r) => r.name)).toEqual(
      expected
    );

    const club = [...board]
      .sort((a, b) => a[1].localeCompare(b[1]))
      .map(([name, startTime, featured]) => ({
        id: name,
        name,
        kind: 'mtt',
        status: 'registering',
        startTime,
        featured,
        raw: {},
      })) as unknown as Parameters<typeof prioritizeTournamentFavorites>[0];
    expect(
      prioritizeTournamentFavorites(club, new Set(), new Set(club.filter((e) => e.featured))).map(
        (e) => e.name
      )
    ).toEqual(expected);
  });
});
