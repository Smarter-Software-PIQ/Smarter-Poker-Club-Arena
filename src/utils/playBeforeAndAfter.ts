import type { UnionWeeklyPlayRow } from '../services/unionBoardsService';

/** Mean per finished week, so a week still being played never drags the figure down. */
export function playBeforeAndAfter(rows: UnionWeeklyPlayRow[]) {
  const clubs = new Map<string, { name: string; rows: UnionWeeklyPlayRow[] }>();
  for (const row of rows) {
    const club = clubs.get(row.club_id) ?? { name: row.club_name, rows: [] };
    club.rows.push(row);
    clubs.set(row.club_id, club);
  }
  const mean = (list: UnionWeeklyPlayRow[], key: 'hands' | 'active_players') =>
    list.length ? Math.round(list.reduce((sum, row) => sum + row[key], 0) / list.length) : null;
  return [...clubs.entries()].map(([id, club]) => {
    const closed = club.rows.filter((row) => !row.is_current);
    // Compare the four weeks before the prizes with every finished week since.
    const before = closed
      .filter((row) => !row.since_prizes)
      .sort((a, b) => b.week_start.localeCompare(a.week_start))
      .slice(0, 4);
    const after = closed.filter((row) => row.since_prizes);
    const now = club.rows.find((row) => row.is_current) ?? null;
    return {
      id,
      name: club.name,
      playersBefore: mean(before, 'active_players'),
      playersAfter: mean(after, 'active_players'),
      handsBefore: mean(before, 'hands'),
      handsAfter: mean(after, 'hands'),
      now,
    };
  });
}
