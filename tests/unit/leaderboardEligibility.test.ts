import { readdirSync, readFileSync } from 'node:fs';
import { it, expect } from 'vitest';
const sql = readFileSync(
  'supabase/migrations/20261229134951_rank_recorded_preflop_hands_and_exclude_retired_identities.sql',
  'utf8'
);
it('filters secondary player readers at their source and protects every service-only projection', () => {
  const migration = readFileSync(
    'supabase/migrations/20261230174418_arena_player_result_readers.sql',
    'utf8'
  );
  const readers = {
    ca_club_live_seats: 1,
    ca_club_members: 1,
    ca_club_members_summary: 1,
    ca_club_roster_rows: 4,
    fn_agent_roster_report: 1,
    fn_ca_promo_status_directory: 1,
    fn_diamond_arena_roster: 1,
    fn_union_admin_directory: 1,
    ca_club_member_detail: 5,
    fn_list_pending_members: 1,
    fn_messenger_search_messages: 1,
    get_friends_home_activity: 1,
    trivia_club_tournament_list_v1: 5,
    trivia_friend_challenge_list_v1: 1,
    get_home_group_roster: 1,
    trivia_monthly_championship_standings_v1: 1,
    hg_host_roster_export: 1,
    hg_roster: 2,
    fn_home_game_unseated_confirmed: 1,
    fn_tournament_hud_summary: 1,
  };
  for (const [reader, count] of Object.entries(readers)) {
    const edits = migration.split('\n').filter((line) => line.startsWith("  ('" + reader + "',"));
    expect(edits, reader).toHaveLength(count);
    for (const edit of edits) expect(edit).toContain('public.fn_ca_listed_player(');
  }
  expect(migration).toContain('WHERE v_top_n > 0 AND public.fn_ca_listed_player(a.user_id)');
  expect(migration).toContain('IF md5(original)<>item.preimage');
  expect(migration).toContain('cardinality(string_to_array(revised,item.needles[i]))<>2');
  for (const name of [
    'training_pvp_ratings',
    'training_tournament_entries',
    'trivia_coach_deck_attempts',
    'trivia_scores',
    'trivia_streaks',
  ]) {
    const view = 'public.hub_listed_' + name;
    expect(migration).toContain('CREATE VIEW ' + view + ' WITH (security_invoker=true)');
    const guest = name === 'trivia_coach_deck_attempts' ? 'p.user_id IS NULL OR ' : '';
    expect(migration).toContain(
      'FROM public.' + name + ' p WHERE ' + guest + 'public.fn_ca_listed_player(p.user_id)'
    );
    expect(migration).toContain(
      'REVOKE ALL ON ' + view + ' FROM PUBLIC, anon, authenticated, service_role;'
    );
    expect(migration).toContain('GRANT SELECT ON ' + view + ' TO service_role;');
  }
  expect(migration.match(/^GRANT .*;/gm)).toHaveLength(5);
});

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

it('restricts secondary searches and rank counts at the source while preserving caller permissions', () => {
  const migration = readFileSync(
    'supabase/migrations/20261230021509_listed_player_search_and_secondary_rankings.sql',
    'utf8'
  );
  expect(migration).toMatch(
    /WITH \(security_invoker=true\) AS[^;]*WHERE public.fn_ca_listed_player\(id\)/
  );
  expect(migration).toContain(
    'GRANT SELECT ON public.ca_listed_profiles TO authenticated, service_role'
  );
  expect(migration).toContain('md5(original)<>item.preimage');
  for (const [reader, count] of Object.entries({
    ca_club_data_player_search: 1,
    ca_club_member_search: 1,
    fn_ca_player_search: 1,
    fn_training_leaderboard_board_v1: 1,
    trivia_daily_leaderboard_v1: 1,
    trivia_mode_leaderboard_v1: 1,
    trivia_pvp_ratings_leaderboard_v1: 1,
    fn_training_verified_leaderboard_rank_v2: 2,
    fn_training_verified_leaderboard_rank_v3: 2,
    fn_player_hud_staff_find_player: 1,
    fn_owner_claim_wallet_search: 1,
    fn_community_search: 1,
    fn_union_player_directory: 1,
    get_mutual_friends: 1,
  })) {
    const edits = migration
      .split('\n')
      .filter((line) => line.trim().startsWith("('" + reader + "',"));
    expect(edits).toHaveLength(count);
    for (const edit of edits) expect(edit).toContain('public.fn_ca_listed_player(');
  }
});

it('keeps privileged identity checks off the public RPC and binds listing to profile RLS', () => {
  const migration = readFileSync(
    'supabase/migrations/20261230065237_listed_player_reads_only_caller_visible_profiles.sql',
    'utf8'
  );
  expect(migration).toContain("d.refobjid='public.fn_ca_listed_player(uuid)'::regprocedure");
  expect(migration).toContain("'security_invoker=true'=ANY(c.reloptions)");
  const wrapper = migration.split(
    'CREATE OR REPLACE FUNCTION public.fn_ca_listed_player(p_id uuid)'
  );
  expect(wrapper).toHaveLength(2);
  expect(wrapper[0]).toContain('CREATE FUNCTION smarter_private.fn_ca_listed_player(p_id uuid)');
  expect(wrapper[0].split('AS $$')[1].split('$$;')[0]).toBe(sql.split('AS $$')[1].split('$$;')[0]);
  expect(wrapper[0]).toMatch(
    /CREATE OR REPLACE VIEW public.ca_listed_profiles WITH \(security_invoker=true\) AS[^;]*WHERE smarter_private.fn_ca_listed_player\(id\)/
  );
  expect(wrapper[1]).toContain('STABLE SECURITY INVOKER SET search_path = pg_catalog, pg_temp');
  expect(wrapper[1].split('AS $$')[1].split('$$;')[0].trim()).toBe(
    'SELECT EXISTS (SELECT 1 FROM public.ca_listed_profiles AS visible WHERE visible.id=p_id);'
  );
  for (const schema of ['public', 'smarter_private']) {
    expect(migration).toContain(
      `REVOKE ALL ON FUNCTION ${schema}.fn_ca_listed_player(uuid) FROM PUBLIC, anon;`
    );
  }
  expect(wrapper[1]).not.toMatch(/SECURITY DEFINER/i);
  expect(migration).toContain(
    'REVOKE ALL ON public.ca_listed_profiles FROM PUBLIC, anon, authenticated, service_role;'
  );
  expect(migration.match(/GRANT SELECT[^;]+;/gi)).toEqual([
    'GRANT SELECT ON public.ca_listed_profiles TO authenticated, service_role;',
  ]);
  expect(migration).not.toMatch(/GRANT USAGE|DROP VIEW/i);
});

it('limits shared profile and training projections to service reads and filters trivia before paging', () => {
  const migration = readFileSync(
    'supabase/migrations/20261230174115_shared_listed_search_and_trivia_results.sql',
    'utf8'
  );
  for (const [table, key] of [
    ['profiles', 'id'],
    ['training_verified_leaderboard', 'user_id'],
  ]) {
    const view = 'public.hub_listed_' + table;
    expect(migration).toContain('CREATE VIEW ' + view + ' WITH (security_invoker=true)');
    expect(migration).toContain(
      'FROM public.' + table + ' p WHERE public.fn_ca_listed_player(p.' + key + ')'
    );
    expect(migration).toContain(
      'REVOKE ALL ON ' + view + ' FROM PUBLIC, anon, authenticated, service_role;'
    );
    expect(migration).toContain('GRANT SELECT ON ' + view + ' TO service_role;');
  }
  expect(migration.match(/^GRANT .*;/gm)).toHaveLength(2);
  expect(migration).toContain('e.id = r.entrant_id AND e.tournament_id = r.tournament_id');
  for (const key of ['e.participant_id', 'result.participant_id', 's.user_id', 'e.user_id']) {
    expect(migration).toContain('public.fn_ca_listed_player(' + key + ')');
  }
  expect(migration).toContain('IF md5(original)<>item.preimage');
  expect(migration).toContain('cardinality(string_to_array(revised,item.needles[i]))<>2');
});

it('excludes explicit QA and sandbox identities independently of display name or account type', () => {
  const migration = readFileSync(
    'supabase/migrations/20261230182030_exclude_explicit_qa_and_demo_flags_from_player_listings.sql',
    'utf8'
  );
  const body = migration.split('AS $$')[1].split('$$;')[0];
  for (const source of [
    "lower(coalesce(a.email,'')) <> 'demo@clubjaqk.com'",
    "a.raw_user_meta_data->>'is_demo_sandbox'",
    'jsonb_typeof(a.raw_app_meta_data)',
    "flag.key IN ('is_test','is_test_account','qa_account','is_demo_sandbox')",
    "flag.key ~ '(^|_)fixture$'",
    "lower(flag.value)='true'",
  ]) {
    expect(body).toContain(source);
    expect(body.indexOf(source)).toBeLessThan(body.indexOf('coalesce(p.is_horse'));
  }
  expect(body).toContain('a.deleted_at IS NULL');
  expect(body).toContain('NOT public.fn_ca_reserved_certification_identity(p.id)');
  expect(migration).toContain('SECURITY DEFINER SET search_path = pg_catalog, pg_temp');
  expect(migration).toContain(
    'REVOKE ALL ON FUNCTION smarter_private.fn_ca_listed_player(uuid) FROM PUBLIC, anon'
  );
  expect(migration).not.toContain('CREATE OR REPLACE FUNCTION public.');
});

const remaining =
  'supabase/migrations/20261230213520_remaining_player_lists_and_rankings_name_listed_players.sql';
it('filters the remaining player lists, rankings and results at their source', () => {
  const migration = readFileSync(remaining, 'utf8');
  const readers = {
    ca_club_top_players: 1,
    get_top_mission_completers: 1,
    fn_club_cashier_members: 1,
    ca_club_member_downline: 1,
    ca_club_member_downline_in_range: 1,
    ca_club_my_downline: 1,
    ca_club_member_upline_chain: 1,
    ca_player_nemesis: 1,
    ca_player_nemesis_by_club: 1,
    get_public_profile_by_username: 1,
    get_club_agents: 1,
    fn_bbj_recent_hits: 5,
  };
  for (const [reader, count] of Object.entries(readers)) {
    const edits = migration.split('\n').filter((line) => line.startsWith("  ('" + reader + "',"));
    expect(edits, reader).toHaveLength(count);
    expect(edits.join('\n'), reader).toContain('public.fn_ca_listed_player(');
  }
  // A stored name never stands in for a hidden player on a jackpot result.
  expect(migration).toContain('CASE WHEN bb.id IS NOT NULL THEN x.winner_display_name END');
  expect(migration).toContain('CASE WHEN hw.id IS NOT NULL THEN x.loser_display_name END');
  expect(migration).toContain('IF md5(original)<>item.preimage');
  expect(migration).not.toMatch(/^(GRANT|REVOKE|UPDATE|DELETE|INSERT)\b/m);
});

it('refuses a later migration that rewrites a filtered reader without the filter', () => {
  const folder = 'supabase/migrations/';
  const files = readdirSync(folder).filter((file) => file.endsWith('.sql'));
  const readers = new Map<string, string>();
  for (const file of files) {
    const text = readFileSync(folder + file, 'utf8');
    if (!text.includes('fn_ca_listed_player(') || !text.includes('edits(name,preimage')) continue;
    for (const [, reader] of text.matchAll(/^ {2}\('([a-z0-9_]+)', '[a-f0-9]{32}', /gm))
      if ((readers.get(reader) ?? '') < file) readers.set(reader, file);
  }
  expect(readers.size).toBeGreaterThanOrEqual(40);
  for (const [reader, filteredIn] of readers) {
    const rewrite = new RegExp(
      'CREATE\\s+(?:OR\\s+REPLACE\\s+)?FUNCTION\\s+(?:public\\.)?' + reader + '\\s*\\(',
      'i'
    );
    for (const file of files.filter((name) => name > filteredIn)) {
      const text = readFileSync(folder + file, 'utf8');
      const at = text.search(rewrite);
      if (at < 0) continue;
      const tag = /\bAS\s+(\$[A-Za-z0-9_]*\$)/i.exec(text.slice(at));
      const body = tag ? text.slice(at).split(tag[1])[1] : text.slice(at);
      expect(body, file + ' rewrites ' + reader + ' and drops the listed-player filter').toMatch(
        /fn_ca_listed_player\(|ca_listed_profiles/
      );
    }
  }
});

it('reads a union board from the union itself, never from a sum of its member clubs', () => {
  // Union play is recorded under the union, so fn_union_leaderboard_period_v2,
  // which adds up member clubs only, answers an open week with nobody.
  // The board page asks fn_club_leaderboard_period_v2 with the union's id.
  const callers = readdirSync('src', { recursive: true, encoding: 'utf8' })
    .filter((file) => /\.tsx?$/.test(file))
    .filter((file) => readFileSync(`src/${file}`, 'utf8').includes('fn_union_leaderboard_period'));
  expect(callers).toEqual([]);
});
