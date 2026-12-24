import type { LeaderboardMetric } from '../services/LeaderboardService';

/** The running totals one club keeps for a player, as stored each midnight UTC. */
export interface PlayerTotals {
  clubId: string;
  hands: number;
  won: number;
  lost: number;
  tournamentsWon: number;
  bigBlinds: number;
}

export interface DatedPlayerTotals extends PlayerTotals {
  /** The totals as this UTC date began, YYYY-MM-DD. */
  date: string;
}

export interface TrendPoint {
  /** The UTC date the point closes, YYYY-MM-DD. */
  date: string;
  /** The metric from the start of the window to the end of this date. */
  value: number;
}

export const TREND_DAYS = 7;

/** Shift a YYYY-MM-DD date by whole days. */
export function shiftUtcDate(date: string, days: number): string {
  const shifted = new Date(`${date}T00:00:00Z`);
  shifted.setUTCDate(shifted.getUTCDate() + days);
  return shifted.toISOString().slice(0, 10);
}

/** The dates a trend ending today covers, oldest first. */
export function trendDates(today: string): string[] {
  return Array.from({ length: TREND_DAYS }, (_, index) =>
    shiftUtcDate(today, index - (TREND_DAYS - 1))
  );
}

/** VPIP and PFR are only kept as an all-time figure, so they have no days to draw. */
export function metricHasDailyHistory(metric: LeaderboardMetric): boolean {
  return metric !== 'vpip' && metric !== 'pfr';
}

/**
 * A player's real last seven days, from the same stored totals the board ranks.
 *
 * Each point is what the player had made since the window opened, scored the way
 * the board scores it. Nothing is estimated: a metric with no stored history
 * answers null and the page says so.
 */
export function buildWeekTrend(
  snapshots: DatedPlayerTotals[],
  live: PlayerTotals[],
  today: string,
  metric: LeaderboardMetric
): TrendPoint[] | null {
  if (!metricHasDailyHistory(metric)) return null;
  const clubs = [...new Set([...snapshots, ...live].map((row) => row.clubId))];
  const opened = shiftUtcDate(today, -(TREND_DAYS - 1));

  // The totals of one club as a date began: the newest row at or before it.
  const asOf = (clubId: string, date: string): PlayerTotals | null =>
    snapshots
      .filter((row) => row.clubId === clubId && row.date <= date)
      .reduce<DatedPlayerTotals | null>(
        (newest, row) => (!newest || row.date > newest.date ? row : newest),
        null
      );

  return trendDates(today).map((date) => {
    let hands = 0;
    let won = 0;
    let lost = 0;
    let tournamentsWon = 0;
    let bigBlinds = 0;
    for (const clubId of clubs) {
      // A date closes with the totals the next one opened with; today is live.
      const end =
        date === today
          ? live.find((row) => row.clubId === clubId) || asOf(clubId, today)
          : asOf(clubId, shiftUtcDate(date, 1));
      if (!end) continue;
      const start = asOf(clubId, opened);
      hands += end.hands - (start?.hands || 0);
      won += end.won - (start?.won || 0);
      lost += end.lost - (start?.lost || 0);
      tournamentsWon += end.tournamentsWon - (start?.tournamentsWon || 0);
      bigBlinds += end.bigBlinds - (start?.bigBlinds || 0);
    }
    const net = won - lost;
    const value =
      metric === 'hands_played'
        ? hands
        : metric === 'tournaments_won'
          ? tournamentsWon
          : metric === 'roi'
            ? lost > 0
              ? (net / lost) * 100
              : 0
            : metric === 'bb100'
              ? bigBlinds > 0
                ? (100 * net) / bigBlinds
                : 0
              : net;
    return { date, value: Math.trunc(value * 100 + Math.sign(value) * 1e-6) / 100 };
  });
}
