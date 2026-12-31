/**
 * LAW - Leaderboards count every hand dealt.
 *
 * On 2026-12-30 Midway Union's Hands Played board had left out 2,922,239 tournament
 * hands in one week, the KINGS CLUB dashboard's Top Players was empty because union
 * games are stored under the union, and nothing compared a board with the hands dealt.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { buildWeekTrend } from '../src/utils/leaderboardTrend';
import { tournamentHandTotals } from '../src/services/LeaderboardService';

const DIR = 'supabase/migrations/';
const NAME = '20261231035503_leaderboards_count_tournament_hands_and_shared_tables.sql';
const SQL = readFileSync(DIR + NAME, 'utf8');
const body = (name: string) => {
  const at = SQL.search(new RegExp('CREATE FUNCTION (?:public|smarter_private)\\.' + name + '\\('));
  expect(at, name).toBeGreaterThan(-1);
  return SQL.slice(at).split('$function$')[1];
};

describe('leaderboards count every hand dealt', () => {
  it('starts with a round nobody has played in, and never reaches back', () => {
    expect(body('fn_leaderboard_tournament_hands_from')).toContain("'2027-01-03'::date");
    expect(new Date('2027-01-03T00:00:00Z').getUTCDay()).toBe(0);
    expect(SQL).toContain('TOURNAMENT_HANDS_START_DATE_HAS_PASSED');
    expect(body('fn_leaderboard_tournament_hands')).toContain(
      'f.played_on >= greatest(p_from, public.fn_leaderboard_tournament_hands_from())'
    );
  });

  it('adds tournament hands to Hands Played alone, on the board and in the prize basis', () => {
    expect(SQL.match(/WHERE p_metric='hands_played'/g)).toHaveLength(4);
    expect(SQL).toContain("WHEN 'hands_played' THEN d.hands_played+COALESCE(d.tournament_hands,0)");
    expect(SQL).toContain("'tournament_hands_contract','member_record_daily_facts_v1'");
    expect(SQL).toContain('IF p_end > public.fn_leaderboard_tournament_hands_from() THEN');
  });

  it('moves no money and leaves the payout functions alone', () => {
    expect(SQL).not.toMatch(/fn_payout_leaderboard|fn_settle_due_leaderboards|fn_credit_and_log/);
    expect(SQL).not.toMatch(
      /(?:UPDATE|INSERT INTO|DELETE FROM)\s+public\.(?:union_wallets|clubs|club_members|chip_ledger|leaderboard_\w+|player_stats\w*|club_member_daily_stats|member_record_daily_facts)\b/
    );
  });

  it('counts shared-table play on the dashboard for the club it went through', () => {
    for (const source of [
      'ca_member_play_day_totals d ON d',
      'ca_stats_club_member_daily_stats c ON c',
    ])
      expect(SQL).toContain(`FROM att a JOIN public.${source}.club_id = v_union`);
    expect(body('fn_ca_roll_member_play_days')).toContain("AT TIME ZONE 'UTC')::date - 3");
  });

  it('asks the listed-player rule once per ranked player', () => {
    expect(SQL.match(/scored AS MATERIALIZED \(/g)!.length).toBeGreaterThanOrEqual(5);
    expect(SQL).not.toMatch(/\$n\d+\$public\.fn_ca_listed_player/);
  });

  it('checks every board against the hands dealt, daily, and raises an alert', () => {
    const check = body('fn_ca_leaderboard_hands_check');
    for (const text of [
      'hand_records_disagree',
      'board_disagrees',
      "'unlisted'",
      "'duplicates'",
      'INSERT INTO public.financial_alerts',
    ])
      expect(check).toContain(text);
    expect(SQL).toContain("cron.schedule('ca-leaderboard-hands-check-daily','25 1 * * *'");
  });

  it('shows the same hands in a player own week', () => {
    const totals = tournamentHandTotals(
      [
        { played_on: '2027-01-04', hands: 40 },
        { played_on: '2027-01-05', hands: 25 },
      ],
      '2027-01-05'
    );
    const last = (metric: 'hands_played' | 'profit') =>
      buildWeekTrend(totals.snapshots, [totals.live], '2027-01-05', metric)!
        .slice(-3)
        .map((point) => point.value);
    expect(last('hands_played')).toEqual([0, 40, 65]);
    expect(last('profit')).toEqual([0, 0, 0]);
  });

  it('refuses a later migration that drops the tournament hands from a board', () => {
    const boards = [
      'fn_club_leaderboard_period_v2',
      'fn_club_leaderboard_by_dates',
      'fn_global_leaderboard_period',
      'fn_global_leaderboard_by_dates',
      'fn_leaderboard_complete_round_basis',
    ];
    for (const file of readdirSync(DIR).filter((n) => n.endsWith('.sql') && n > NAME)) {
      const text = readFileSync(DIR + file, 'utf8');
      for (const board of boards) {
        const at = text.search(
          new RegExp(
            'CREATE\\s+(?:OR\\s+REPLACE\\s+)?FUNCTION\\s+(?:public\\.)?' + board + '\\s*\\(',
            'i'
          )
        );
        if (at < 0) continue;
        const tag = /\bAS\s+(\$\w*\$)/i.exec(text.slice(at));
        const rewrite = tag ? text.slice(at).split(tag[1])[1] : text.slice(at);
        expect(rewrite, `${file} rewrites ${board}`).toMatch(/tournament_hands/);
      }
    }
  });
});
