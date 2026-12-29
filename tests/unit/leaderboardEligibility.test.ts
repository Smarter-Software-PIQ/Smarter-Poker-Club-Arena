import { readFileSync } from 'node:fs';
import { it, expect } from 'vitest';
const sql = readFileSync(
  'supabase/migrations/20261229134951_rank_recorded_preflop_hands_and_exclude_retired_identities.sql',
  'utf8'
);
it('ranks only eligible identities on actual samples before paging or selecting the viewer', () => {
  for (const clause of [
    "p.status IS DISTINCT FROM 'deleted'",
    'a.deleted_at IS NULL',
    'public.is_system_user',
    'fn_ca_reserved_certification_identity',
    'f.played_on>=bounds.start_date',
    'f.played_on<bounds.end_date',
    'sum(f.hands)>=20',
    'sum(f.vpip_hands)',
    'sum(f.pfr_hands)',
    '100*v/n,100*r/n',
    'fn_can_read_club_leaderboard',
    'FROM PUBLIC, anon',
  ])
    expect(sql).toContain(clause);
  expect(sql).toMatch(
    /FROM totals t WHERE public\.fn_ca_listed_player\(t.uid\)[\s\S]*WHERE p_user_id IS NULL[\s\S]*ORDER BY pos,uid LIMIT/
  );
  for (const reader of [
    'fn_search_players',
    'fn_club_leaderboard_period_v2',
    'fn_global_leaderboard_period',
    'fn_club_leaderboard_by_dates',
    'fn_union_leaderboard_period_v2',
    'fn_club_tournament_stats',
    'fn_spin_leaderboards',
    'fn_mystery_bounty_leaderboard',
  ]) {
    expect(sql.split('\n').find((line) => line.includes("'" + reader + "'"))).toContain(
      'public.fn_ca_listed_player('
    );
  }
  expect(sql).toContain('md5(original)<>item.preimage');
});
