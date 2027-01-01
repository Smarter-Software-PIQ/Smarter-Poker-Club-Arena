import { expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { withScratchPostgres } from '../helpers/clubDoorsPostgres';

/**
 * THE LAST GAPS BETWEEN CLUBS (2027-01-01), on real isolated PostgreSQL:
 * production's own functions, then the two migrations as shipped.
 */
const ROOT = resolve(__dirname, '../..');
const read = (path: string) => readFileSync(resolve(ROOT, path), 'utf8');
const INSTALLED = read('tests/unit/fixtures/club-gaps-installed-20270101.sql');
const GAPS = read('supabase/migrations/20270101063252_the_last_gaps_between_clubs.sql');
const SIGNED_OUT = read(
  'supabase/migrations/20270101063351_signed_out_visitors_read_no_club_message.sql'
);
const DOORS = read('supabase/migrations/20270101041527_only_a_clubs_players_reach_its_games.sql');
const MAY_SEE =
  /CREATE OR REPLACE FUNCTION smarter_private\.caller_may_see_club[\s\S]*?\$function\$;/.exec(
    DOORS
  )![0];
const id = (kind: number, n: number) => `${kind}0000000-0000-0000-0000-00000000000${n}`;
const [CLUB, OTHER, UNION, IN_UNION, SISTER] = [1, 2, 3, 4, 5].map((n) => id(1, n));
const [OWNER, MEMBER, OUTSIDER, WAITING, LEFT, UNION_PLAYER, UNION_OWNER] = [
  1, 2, 3, 4, 5, 6, 7,
].map((n) => id(2, n));
const [TABLE, UNION_TABLE, LOOSE_TABLE] = [1, 2, 3].map((n) => id(3, n));

const SCHEMA = `
  CREATE SCHEMA auth; CREATE SCHEMA smarter_private;
  CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
  GRANT USAGE ON SCHEMA auth TO anon, authenticated;
  SET check_function_bodies = off;
  CREATE TABLE public.clubs(id uuid PRIMARY KEY, name text, description text, owner_id uuid, union_id uuid,
    is_union boolean DEFAULT false, lobby_message text, lobby_message_updated_at timestamptz,
    message_revision bigint DEFAULT 1, settings jsonb, updated_at timestamptz DEFAULT now());
  GRANT SELECT (id, name, description, owner_id, union_id, is_union, lobby_message,
    lobby_message_updated_at, message_revision, settings, updated_at) ON public.clubs TO anon, authenticated;
  CREATE TABLE public.club_message_dismissals(user_id uuid, club_id uuid, dismissed_revision bigint);
  CREATE TABLE public.club_members(club_id uuid, user_id uuid, role text, status text);
  CREATE TABLE public.tables(id uuid, club_id uuid, union_id uuid, min_buy_in numeric, max_buy_in numeric, big_blind numeric);
  CREATE TABLE public.table_seats(table_id uuid, user_id uuid, joined_at timestamptz, left_at timestamptz);
  CREATE TABLE public.promo_vault_records(id uuid DEFAULT gen_random_uuid(), club_id uuid, item_key text, action text,
    quantity integer, diamonds_spent integer, actor_user_id uuid, recipient_user_id uuid, note text, op_id uuid, delivered_ref uuid);
  CREATE TABLE public.promo_vault_inventory(club_id uuid, item_key text, quantity integer, updated_at timestamptz);
  CREATE TABLE public.feature_purchases(id uuid DEFAULT gen_random_uuid(), user_id uuid, feature text, cost integer,
    usage_type text, uses_remaining integer, expires_at timestamptz);
  CREATE TABLE public.player_stats(user_id uuid, hands_dealt integer, total_winnings numeric, total_losses numeric,
    tournaments_won integer, total_rake numeric, sum_big_blind numeric);
  CREATE TABLE public.player_stats_snapshots(LIKE public.player_stats, snapshot_date date);`;

/* The helpers these lean on, as production answers them. */
const HELPERS = `
  CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS
    $$ SELECT (nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'sub')::uuid $$;
  CREATE FUNCTION public.fn_caller_is_engine() RETURNS boolean LANGUAGE sql STABLE AS
    $$ SELECT COALESCE(nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'role', 'service_role') = 'service_role' $$;
  CREATE FUNCTION public.fn_caller_session_is_live() RETURNS boolean LANGUAGE sql AS $$ SELECT true $$;
  CREATE FUNCTION public.fn_is_platform_admin() RETURNS boolean LANGUAGE sql AS $$ SELECT false $$;
  CREATE FUNCTION public.fn_club_scope_ids(p uuid) RETURNS uuid[] LANGUAGE sql STABLE AS
    $$ SELECT CASE WHEN (SELECT is_union FROM public.clubs WHERE id = p)
         THEN ARRAY(SELECT p UNION SELECT id FROM public.clubs WHERE union_id = p) ELSE ARRAY[p] END $$;
  CREATE FUNCTION public.fn_union_oversees_club(c uuid, u uuid) RETURNS boolean LANGUAGE sql STABLE AS
    $$ SELECT EXISTS (SELECT 1 FROM public.clubs k JOIN public.clubs o ON o.id = COALESCE(k.union_id, k.id)
         WHERE k.id = c AND o.is_union AND o.owner_id = u) $$;
  CREATE FUNCTION public.fn_poker_can_read_games(c uuid) RETURNS boolean LANGUAGE sql STABLE AS
    $$ SELECT EXISTS (SELECT 1 FROM public.club_members m WHERE m.club_id = ANY (public.fn_club_scope_ids(c))
         AND m.user_id = auth.uid() AND m.status IN ('active','approved')) OR public.fn_union_oversees_club(c, auth.uid()) $$;
  CREATE FUNCTION public.fn_can_manage_club_message(c uuid, u uuid) RETURNS boolean LANGUAGE sql STABLE AS
    $$ SELECT EXISTS (SELECT 1 FROM public.clubs WHERE id = c AND owner_id = u) OR public.fn_union_oversees_club(c, u) $$;
  CREATE FUNCTION public.fn_promo_vault_can_manage(c uuid) RETURNS boolean LANGUAGE sql STABLE AS
    $$ SELECT EXISTS (SELECT 1 FROM public.clubs WHERE id = c AND owner_id = auth.uid()) $$;
  CREATE FUNCTION public.fn_promo_vault_delivery_for(text, OUT feature text, OUT uses_per_unit integer,
    OUT duration_days integer, OUT why_not text) LANGUAGE sql AS $$ SELECT 'time_bank', 1, NULL::integer, NULL::text $$;
  CREATE FUNCTION public.fn_cash_rejoin_floor(uuid, uuid) RETURNS numeric LANGUAGE sql AS $$ SELECT NULL::numeric $$;
  CREATE FUNCTION public.fn_nit_policy(t uuid) RETURNS TABLE(nit_on boolean, floor_pct integer, window_hands integer,
    rolling boolean, grace_hands integer, game_id uuid) LANGUAGE sql STABLE AS
    $$ SELECT true, 20, 10, false, 0, NULL::uuid FROM public.tables WHERE id = t $$;
  CREATE FUNCTION public.fn_leaderboard_period_window(text, integer) RETURNS TABLE(start_date date) LANGUAGE sql AS
    $$ SELECT (now() AT TIME ZONE 'UTC')::date - 3 $$;
  CREATE FUNCTION smarter_private.fn_leaderboard_tournament_hands(uuid, date, date) RETURNS TABLE(user_id uuid, hands numeric)
    LANGUAGE sql AS $$ SELECT NULL::uuid, 0::numeric WHERE false $$;
  CREATE FUNCTION smarter_private.fn_ca_listed_player(uuid) RETURNS boolean LANGUAGE sql AS $$ SELECT true $$;`;

const SEED = `
  INSERT INTO public.clubs(id, name, description, owner_id, union_id, is_union, lobby_message, settings) VALUES
    ('${CLUB}', 'Alone', 'A Club', '${OWNER}', NULL, false, 'For Us', '{"min_cashout": 50}'),
    ('${OTHER}', 'Other', '', '${OUTSIDER}', NULL, false, 'For Them', '{}'),
    ('${UNION}', 'Union', '', '${UNION_OWNER}', '${UNION}', true, NULL, '{}'),
    ('${IN_UNION}', 'In Union', '', NULL, '${UNION}', false, 'For The Union', '{"card_active_source": "club"}'),
    ('${SISTER}', 'Sister', '', NULL, '${UNION}', false, NULL, '{}');
  INSERT INTO public.club_members VALUES ('${CLUB}', '${OWNER}', 'owner', 'active'), ('${CLUB}', '${MEMBER}', 'player', 'approved'),
    ('${CLUB}', '${WAITING}', 'player', 'pending'), ('${CLUB}', '${LEFT}', 'player', 'suspended'),
    ('${OTHER}', '${OUTSIDER}', 'owner', 'active'), ('${SISTER}', '${UNION_PLAYER}', 'player', 'active');
  INSERT INTO public.tables VALUES ('${TABLE}', '${CLUB}', NULL, 40, 200, 1),
    ('${UNION_TABLE}', '${IN_UNION}', '${UNION}', 40, 200, 1), ('${LOOSE_TABLE}', NULL, NULL, 40, 200, 1);
  INSERT INTO public.promo_vault_inventory VALUES ('${CLUB}', 'bank', 10);
  INSERT INTO public.player_stats VALUES ('${MEMBER}', 90, 500, 100, 2, 33, 90), ('${OWNER}', 40, 10, 100, 0, 12, 40);
  INSERT INTO public.player_stats_snapshots SELECT user_id, 1, 1, 1, 0, 1, 1, (now() AT TIME ZONE 'UTC')::date - 9 FROM public.player_stats;`;

it('keeps a club’s vault, tables, message and settings to its own people', () => {
  withScratchPostgres('club-gaps-', ({ sql, one }) => {
    sql(`${SCHEMA} ${HELPERS} ${MAY_SEE} ${INSTALLED} ${SEED}`);
    const as = (who: string, question: string) =>
      one(
        `SELECT set_config('request.jwt.claims', '${JSON.stringify({ sub: who, role: 'authenticated' })}', false); SELECT ${question}`
      )
        .split('\n')
        .slice(1)
        .join('\n');
    const sends = (to: string) =>
      as(
        OWNER,
        `public.ca_promo_vault_grant('${CLUB}', 'bank', '${to}', 1, NULL, gen_random_uuid()) ->> 'success'`
      );
    const stake = (who: string, table: string) =>
      as(who, `public.fn_cash_effective_buyin('${table}') ->> 'min'`);
    const vpip = (who: string, table: string) =>
      as(who, `public.fn_cash_vpip_status('${table}') ->> 'required'`);
    const message = (who: string, club = CLUB) =>
      as(who, `public.fn_get_club_entry_message('${club}') ->> 'message'`);
    const rake = (call: string) =>
      as(
        MEMBER,
        `string_agg(COALESCE(total_rake::text, 'none'), ',' ORDER BY rank) FROM public.${call}`
      );
    const board = (call: string) =>
      as(
        MEMBER,
        `json_agg(to_jsonb(b) - 'total_rake' ORDER BY b.rank)::text FROM public.${call} b`
      );
    const BOARDS = [
      "fn_global_leaderboard_period('profit')",
      "fn_global_leaderboard_by_dates('profit', current_date - 3, current_date + 2)",
    ];
    const readsSettings = (role: string) =>
      one(`SELECT has_column_privilege('${role}', 'public.clubs', 'settings', 'SELECT')
        OR has_column_privilege('${role}', 'public.clubs', 'lobby_message', 'SELECT')`);

    // As production had it.
    expect([sends(LEFT), sends(WAITING)]).toEqual(['true', 'true']);
    expect([stake(OUTSIDER, TABLE), vpip(OUTSIDER, TABLE), message(OUTSIDER)]).toEqual([
      '40',
      '20',
      'For Us',
    ]);
    for (const call of BOARDS) expect(rake(call)).toMatch(/^\d+,\d+$/);
    const before = BOARDS.map(board);
    expect(() =>
      as(OWNER, `public.ca_promo_vault_grant('${CLUB}', 'bank', '${MEMBER}', 1, NULL)`)
    ).toThrow(/not unique/);

    sql(`SET check_function_bodies = off; ${GAPS}`);

    for (const who of [OUTSIDER, WAITING, LEFT, UNION_PLAYER, UNION_OWNER]) {
      if (who !== OUTSIDER) expect(sends(who), 'nothing leaves the vault').toBe('false');
      expect([stake(who, TABLE), vpip(who, TABLE), message(who)]).toEqual(['', '', '']);
      expect(as(who, `public.fn_cash_effective_buyin('${TABLE}') ->> 'reason'`)).toBe(
        'table_not_found'
      );
      expect(
        as(who, `count(*) FROM public.fn_club_private_details(ARRAY['${CLUB}']::uuid[])`)
      ).toBe('0');
    }
    // Everybody who belongs keeps what they had.
    expect(sends(MEMBER)).toBe('true');
    expect(one(`SELECT quantity FROM public.promo_vault_inventory`), 'three went out').toBe('7');
    for (const who of [OWNER, MEMBER]) {
      expect([stake(who, TABLE), vpip(who, TABLE), message(who)]).toEqual(['40', '20', 'For Us']);
      expect(
        as(
          who,
          `club_id || lobby_message || settings::text || (updated_at IS NOT NULL) FROM public.fn_club_private_details(ARRAY['${CLUB}','${OTHER}']::uuid[])`
        ),
        'his own club, and nothing of the other one'
      ).toBe(`${CLUB}For Us{"min_cashout": 50}true`);
    }
    for (const who of [UNION_PLAYER, UNION_OWNER]) {
      expect([stake(who, UNION_TABLE), message(who, IN_UNION)]).toEqual(['40', 'For The Union']);
    }
    expect(stake(OUTSIDER, LOOSE_TABLE), 'a table of no club').toBe('40');
    // The older app sends no key: one door is left, and it answers.
    expect(
      as(
        OWNER,
        `public.ca_promo_vault_grant('${CLUB}', 'bank', '${MEMBER}', 1, NULL) ->> 'success'`
      )
    ).toBe('true');
    // The same boards in the same order, without what anybody paid.
    for (const call of BOARDS) expect(rake(call)).toMatch(/^none,none$/);
    expect(BOARDS.map(board)).toEqual(before);
    expect(
      one(
        `SELECT bool_or(has_function_privilege('anon', oid, 'execute')) FROM pg_proc WHERE proname IN ('fn_global_leaderboard_period', 'fn_club_private_details')`
      ),
      'nobody signed out asks either'
    ).toBe('f');
    expect(as(MEMBER, `public.fn_user_rank_global_period('${MEMBER}', 'profit') ->> 'rank'`)).toBe(
      '1'
    );

    // The columns: signed-out visitors lose two, and the app on old phones none.
    expect([readsSettings('anon'), readsSettings('authenticated')]).toEqual(['t', 't']);
    sql(SIGNED_OUT);
    expect([readsSettings('anon'), readsSettings('authenticated')]).toEqual(['f', 't']);
    expect(
      one(`SET ROLE anon; SELECT name || description FROM public.clubs WHERE id = '${CLUB}'`)
    ).toContain('AloneA Club');
  });
}, 120_000);
