import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { StandingSparkline } from '../src/components/leaderboard/LeaderboardIcons';
import {
  buildWeekTrend,
  metricHasDailyHistory,
  trendDates,
  type DatedPlayerTotals,
  type PlayerTotals,
} from '../src/utils/leaderboardTrend';

/*
 * 2026-12-23. For one evening every player's leaderboard card drew one of three
 * fixed lines, picked by whether they were up, down or even, over the days of
 * the week, and called their share of the leader's figure their Win Rate.
 */
const TODAY = '2026-12-24';
const totals = (clubId: string, net: number, hands = 100): PlayerTotals => ({
  clubId,
  hands,
  won: 5000 + Math.max(0, net),
  lost: 5000 + Math.max(0, -net),
  tournamentsWon: 0,
  bigBlinds: 200,
});
const at = (date: string, row: PlayerTotals): DatedPlayerTotals => ({ ...row, date });

describe('a leaderboard figure is never invented', () => {
  it('draws the running result of each stored day and ends on the live total', () => {
    const nets = [0, 40, 15, 60, 120, 90, 150];
    const snapshots = trendDates(TODAY).map((date, i) => at(date, totals('a', nets[i])));
    expect(buildWeekTrend(snapshots, [totals('a', 180)], TODAY, 'profit')).toEqual([
      { date: '2026-12-18', value: 40 },
      { date: '2026-12-19', value: 15 },
      { date: '2026-12-20', value: 60 },
      { date: '2026-12-21', value: 120 },
      { date: '2026-12-22', value: 90 },
      { date: '2026-12-23', value: 150 },
      { date: '2026-12-24', value: 180 },
    ]);
  });

  it('adds every club in scope, and a club joined mid-week starts from nothing', () => {
    const trend = buildWeekTrend(
      [at('2026-12-18', totals('a', 0)), at('2026-12-24', totals('a', -50))],
      [totals('a', -50), { ...totals('b', 0), won: 30, lost: 0 }],
      TODAY,
      'profit'
    );
    expect(trend?.[6].value).toBe(-20);
  });

  it('a missed opening midnight opens from the one before, not from all time', () => {
    const trend = buildWeekTrend(
      [at('2026-12-17', totals('a', 1000)), at('2026-12-20', totals('a', 1010))],
      [totals('a', 1025)],
      TODAY,
      'profit'
    );
    expect(trend?.map((point) => point.value)).toEqual([0, 10, 10, 10, 10, 10, 25]);
  });

  it('a stat with no stored days has no line', () => {
    expect(metricHasDailyHistory('vpip')).toBe(false);
    expect(buildWeekTrend([], [totals('a', 5)], TODAY, 'pfr')).toBeNull();
  });

  it('the card draws nothing without days, and different days draw different lines', () => {
    const dates = trendDates(TODAY);
    const card = (values: number[] | null) =>
      render(
        <StandingSparkline
          dates={dates}
          points={values && values.map((value, i) => ({ date: dates[i], value }))}
          formattedValue="-"
          note="7D"
        />
      ).container;
    expect(card(null).querySelector('.lb-spark-line')).toBeNull();
    const line = (values: number[]) =>
      card(values).querySelector('.lb-spark-line')?.getAttribute('d');
    expect(line([1, 2, 3, 4, 5, 6, 7])).not.toBe(line([7, 1, 7, 1, 7, 1, 7]));
    // 2026-12-24 is a Thursday, and today is the last label.
    expect(screen.getAllByText('Thu').length).toBeGreaterThan(0);
    expect(card([0, 0, 0, 0, 0, 0, 0]).querySelector('.lb-sparkline-days')?.textContent).toBe(
      'FriSatSunMonTueWedThu'
    );
  });

  it('a percentage says what it measures and is never padded', () => {
    const page = readFileSync(resolve(process.cwd(), 'src/pages/LeaderboardPage.tsx'), 'utf8');
    expect(page).not.toContain('Win Rate');
    expect(page).not.toMatch(/Level \$\{[^}]*\|\| 1\}/);
    expect(page).not.toMatch(/pct = Math\.max\(/i);
    expect(page).not.toMatch(/return Math\.max\([1-9]/);
  });
});
