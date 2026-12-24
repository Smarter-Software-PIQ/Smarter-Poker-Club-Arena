import type { LeaderboardMetric } from '../services/LeaderboardService';

/**
 * The ranking controls a player can press, in order. Live text, never glyph icons.
 *
 * The page and its browser proof both read this list. The proof used to carry
 * its own copy of one label; when #14185 renamed Profit to Net Profit it went on
 * looking for a button that no longer existed, and only said so after release.
 */
export const METRIC_OPTIONS: {
  value: LeaderboardMetric;
  label: string;
  description: string;
  globalSupported: boolean;
}[] = [
  {
    value: 'profit',
    label: 'Net Profit',
    description: 'Net Chips Won (Winnings Minus Invested)',
    globalSupported: true,
  },
  {
    value: 'hands_played',
    label: 'Hands Played',
    description: 'Total Hands Dealt In',
    globalSupported: true,
  },
  {
    value: 'bb100',
    label: 'BB/100',
    description: 'Big Blinds Won Per 100 Hands - Comparable Across Stakes',
    globalSupported: true,
  },
  {
    value: 'tournaments_won',
    label: 'Tournaments Won',
    description: 'Tournament Victories',
    globalSupported: true,
  },
  {
    value: 'vpip',
    label: 'VPIP',
    description: 'Voluntarily Put Chips In Pot %',
    globalSupported: false,
  },
  {
    value: 'pfr',
    label: 'PFR',
    description: 'Preflop Raise %',
    globalSupported: false,
  },
  {
    value: 'roi',
    label: 'ROI',
    description: 'Return On Invested Chips %',
    globalSupported: true,
  },
];

/** What a player reads for a metric, wherever the board names it. */
export function leaderboardMetricLabel(metric: LeaderboardMetric | null | undefined): string {
  return METRIC_OPTIONS.find((option) => option.value === metric)?.label || METRIC_OPTIONS[0].label;
}
