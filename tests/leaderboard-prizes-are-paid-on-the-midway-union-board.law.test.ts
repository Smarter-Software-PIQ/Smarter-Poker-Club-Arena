/**
 * LAW - Leaderboard prizes are paid on the Midway Union board.
 *
 * Dan, 2026-12-30: "This needs to be a Midway Union Leaderboard not an
 * individual club. 500 Chips A Week Is Fine". Until then the only paid board
 * was Deep Stack Society's, which players of the other clubs could not win.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const SQL = readFileSync(
  'supabase/migrations/20261230234421_leaderboard_prizes_are_paid_on_the_midway_union_board.sql',
  'utf8'
);
const PAGE = readFileSync('src/pages/LeaderboardPage.tsx', 'utf8');

describe('leaderboard prizes are paid on the Midway Union board', () => {
  it('turns the union on and the member club off, for the same future round', () => {
    expect(SQL).toContain('v_new.rewards_enabled:=(v_club=v_union);');
    expect(SQL).toContain('v_new.weekly_effective_from:=v_week;');
    expect(SQL).toContain(
      "w.end_date INTO STRICT v_week FROM public.fn_leaderboard_period_window('weekly',0)"
    );
    expect(SQL).toContain('UNION_PRIZES_ONE_BOARD_MUST_PAY');
  });

  it('keeps the 500 chips Dan approved and moves no money itself', () => {
    expect(SQL).toContain('v_old.weekly_prizes,v_old.monthly_prizes)<>500');
    expect(SQL).not.toMatch(
      /(?:UPDATE|INSERT INTO)\s+public\.(?:union_wallets|clubs|club_members|leaderboard_payouts|leaderboard_payout_batches)\b/
    );
    expect(SQL).not.toMatch(
      /(?:UPDATE|DELETE FROM)\s+public\.leaderboard_reward_program_versions\b/
    );
  });

  it('lets a player of any union club read the union prizes, by the board rule', () => {
    expect(
      SQL.match(/COALESCE\(public\.fn_poker_can_read_games\(p_club_id\), false\)/g)
    ).toHaveLength(2);
    expect(PAGE).toContain('LeaderboardService.getUnionBoards(unionIds)');
    expect(PAGE).toContain('aria-label="Union Prizes"');
  });
});
