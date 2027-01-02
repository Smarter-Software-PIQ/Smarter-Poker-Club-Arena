/**
 * LAW: a club kept to test the platform is nobody's search result and no part of the owner's daily figures
 * (2027-01-02).
 *
 * The release checks open about 330 clubs a day. /search counted them, closed ones included, and the
 * owner's email called them business: 18 cash outs of which none was a player's, and 33,000,000 chips
 * minted of which 100,000 were for a real club. On real PostgreSQL, from the bodies production runs
 * (checked by md5 in the migrations themselves).
 */
import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { expect, it } from 'vitest';
import { withScratchPostgres } from './helpers/clubDoorsPostgres';

const DIR = resolve(__dirname, '../supabase/migrations');
const read = (version: string) =>
  readFileSync(
    resolve(
      DIR,
      readdirSync(DIR).find((file) => file.startsWith(version) && file.endsWith('.sql'))!
    ),
    'utf8'
  );
const cut = (text: string, from: string, to: string) => {
  const start = text.indexOf(from);
  const end = text.indexOf(to, start);
  if (start < 0 || end < 0) throw new Error(`not found: ${from}`);
  return text.slice(start, end + to.length);
};

const SEARCH_MIGRATION = read('20270102063122');
const FIGURES_MIGRATION = read('20270102063124');
const oneRead = read('20270101211646');
const told = (name: string) =>
  oneRead.match(new RegExp(`${name} constant text := \\$a\\$([\\s\\S]*?)\\$a\\$;`))![1];
const SEARCH = cut(
  read('20270101041527'),
  'CREATE OR REPLACE FUNCTION public.fn_community_search(',
  '\n$function$;\n'
).replace(told('c_old'), () => told('c_new'));
const PROMO = cut(
  read('20261228145123'),
  'CREATE OR REPLACE FUNCTION public.fn_ca_promo_daily_digest(',
  '$function$;'
);
const FIGURES = readFileSync(
  resolve(__dirname, 'fixtures/daily-figures/fn_sp_daily_metrics_compute-20270102.sql'),
  'utf8'
);

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const [PLAYER, CERT] = [id(1), id(2)];
const [REAL, CLOSED, TEST, NAMED, UNION, GONE] = [11, 12, 13, 14, 15, 16].map(id);

/* Who is a test account, and who may see test accounts: production's bodies of 2027-01-02. */
const SCHEMA = String.raw`
  CREATE SCHEMA auth; CREATE SCHEMA smarter_private; CREATE SCHEMA extensions;
  CREATE EXTENSION pg_trgm SCHEMA extensions;
  CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
  SET check_function_bodies = off;
  CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$
    SELECT (nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'sub')::uuid $$;
  CREATE FUNCTION auth.role() RETURNS text LANGUAGE sql STABLE AS $$
    SELECT nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'role' $$;
  CREATE TABLE auth.users(id uuid PRIMARY KEY, email text);
  CREATE TABLE public.profiles(id uuid PRIMARY KEY, username text, is_horse boolean);
  CREATE TABLE public.ca_cert_accounts(user_id uuid, active boolean);
  CREATE TABLE public.player_search_preferences(user_id uuid PRIMARY KEY, discoverable boolean);
  CREATE FUNCTION public.fn_ca_is_fixture_account(p_user_id uuid) RETURNS boolean
    LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
    SELECT p_user_id IS NOT NULL
      AND NOT EXISTS (SELECT 1 FROM public.profiles p WHERE p.id = p_user_id AND COALESCE(p.is_horse, false))
      AND (p_user_id::text LIKE '00000000-0000-0000-0000-%'
        OR EXISTS (SELECT 1 FROM public.ca_cert_accounts c WHERE c.user_id = p_user_id AND c.active)
        OR EXISTS (SELECT 1 FROM auth.users u WHERE u.id = p_user_id AND u.email LIKE '%.invalid')) $$;
  CREATE FUNCTION public.ca_viewer_sees_certification_identities() RETURNS boolean
    LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
    SELECT coalesce(auth.role(), 'service_role') = 'service_role'
      OR (auth.uid() IS NOT NULL AND EXISTS (SELECT 1 FROM auth.users au WHERE au.id = auth.uid()
           AND au.email ~* '^(ca-customization-cert-postdeploy-|club-create-cert-).*\.invalid$')) $$;
  CREATE TABLE public.unions(id uuid PRIMARY KEY, owner_id uuid);
  CREATE TABLE public.clubs(id uuid PRIMARY KEY, name text, slug text, code text, club_id integer, tagline text,
    description text, logo_url text, avatar_url text, logo text, card_image_url text, status text DEFAULT 'active',
    lifecycle_status text NOT NULL DEFAULT 'active', is_union boolean DEFAULT false, union_id uuid,
    member_count integer, online_count integer, level integer, is_public boolean DEFAULT true,
    requires_approval boolean, owner_id uuid);
  CREATE TABLE public.tournaments(id uuid DEFAULT gen_random_uuid(), name text, status text, tournament_type text,
    variant text, game_type text, buy_in_amount numeric, buy_in_fee numeric, guaranteed_prize numeric,
    prize_pool numeric, current_players integer, max_players integer, format_contract text, start_time timestamptz,
    club_id uuid, union_id uuid, is_bounty boolean, is_pko boolean, is_mystery_bounty boolean, is_turbo boolean,
    hide_club_name boolean, is_private boolean, started_at timestamptz, ended_at timestamptz, updated_at timestamptz);
  INSERT INTO auth.users VALUES ('${PLAYER}', 'ann@gmail.com'),
    ('${CERT}', 'ca-customization-cert-postdeploy-1@example.invalid');
  INSERT INTO public.profiles SELECT id, split_part(email, '@', 1), false FROM auth.users;
  INSERT INTO public.unions VALUES ('${UNION}', '${PLAYER}');
  -- NAMED is a player's club that happens to be called what a check calls its own.
  INSERT INTO public.clubs(id, name, slug, lifecycle_status, is_union, owner_id) VALUES
    ('${REAL}', 'River Club', 'river', 'active', false, '${PLAYER}'),
    ('${CLOSED}', 'River Closed', 'closed', 'retired', false, '${PLAYER}'),
    ('${TEST}', 'River Cert', 'cert', 'active', false, '${CERT}'),
    ('${NAMED}', 'Crest Cert Template River', 'named', 'active', false, '${PLAYER}'),
    ('${UNION}', 'River Union', 'union', 'active', true, '${PLAYER}');`;

it('is found by nobody but a test account, and a closed club by nobody', () => {
  withScratchPostgres('test-club-search-', ({ sql, one }) => {
    sql(String.raw`${SCHEMA}
      CREATE TABLE public.union_clubs(union_id uuid, club_id uuid);
      CREATE TABLE public.club_members(club_id uuid, user_id uuid, status text);
      CREATE TABLE public.tables(id uuid DEFAULT gen_random_uuid(), name text, game_variant text, game_type text,
        stakes text, small_blind numeric, big_blind numeric, current_players integer, max_players integer, status text,
        club_id uuid, union_id uuid, is_featured boolean, label_as_new boolean, hide_club_name boolean,
        created_at timestamptz, tournament_id uuid, is_template boolean, is_private boolean,
        is_deleted boolean DEFAULT false);
      CREATE TABLE public.tournament_players(tournament_id uuid, user_id uuid, status text);
      CREATE FUNCTION public.fn_batch_club_realtime_member_counts(uuid[]) RETURNS TABLE(club_id uuid, member_count integer)
        LANGUAGE sql STABLE AS $$ SELECT x, 7 FROM unnest($1) x $$;
      CREATE FUNCTION public.fn_batch_union_realtime_member_counts(uuid[]) RETURNS TABLE(club_id uuid, member_count integer)
        LANGUAGE sql STABLE AS $$ SELECT x, 9 FROM unnest($1) x $$;
      CREATE FUNCTION public.is_club_member(uuid, uuid) RETURNS boolean LANGUAGE sql STABLE AS $$ SELECT false $$;
      CREATE FUNCTION public.fn_union_oversees_club(uuid, uuid) RETURNS boolean LANGUAGE sql STABLE AS $$ SELECT false $$;
      CREATE FUNCTION smarter_private.caller_may_see_club(uuid) RETURNS boolean LANGUAGE sql STABLE AS $$ SELECT true $$;
      CREATE FUNCTION smarter_private.fn_ca_listed_player_ids() RETURNS SETOF uuid LANGUAGE sql STABLE AS $$
        SELECT id FROM public.profiles $$;
      INSERT INTO public.tables(name, status, club_id, current_players)
        SELECT 'River Game', 'running', c, 2 FROM unnest(ARRAY['${REAL}', '${TEST}', NULL]::uuid[]) c;
      INSERT INTO public.tournaments(name, status, club_id)
        SELECT 'River Cup', 'REGISTERING', c FROM unnest(ARRAY['${REAL}', '${TEST}', NULL]::uuid[]) c;
      ${cut(read('20260905040000'), 'CREATE OR REPLACE FUNCTION public.fn_community_search_score', '\n$$;\n')}
      ${SEARCH}
      REVOKE ALL ON FUNCTION public.fn_community_search(text,text,integer) FROM PUBLIC;
      GRANT EXECUTE ON FUNCTION public.fn_community_search(text,text,integer) TO authenticated, service_role;`);
    const search = (who: string) => {
      const answer = JSON.parse(
        one(
          `SELECT set_config('request.jwt.claims', '${JSON.stringify({ sub: who, role: 'authenticated' })}', false);
           SELECT public.fn_community_search('river')`
        )
          .split('\n')
          .at(-1)!
      );
      const { clubs, tables, tournaments } = answer.index_health;
      return {
        clubs: answer.clubs.map((club: { slug: string }) => club.slug).sort(),
        games: [answer.tables.length, answer.tournaments.length],
        totals: answer.totals,
        covered: [clubs, tables, tournaments],
      };
    };
    // What was wrong: everybody was shown the test club and the closed one.
    expect(search(PLAYER).clubs).toEqual(['cert', 'closed', 'named', 'river', 'union']);

    sql(SEARCH_MIGRATION);

    expect(search(PLAYER)).toEqual({
      clubs: ['named', 'river', 'union'],
      games: [2, 2],
      totals: { clubs: 3, tables: 2, tournaments: 2 },
      covered: [3, 2, 2],
    });
    expect(search(CERT)).toEqual({
      clubs: ['cert', 'named', 'river', 'union'],
      games: [3, 3],
      totals: { clubs: 4, tables: 3, tournaments: 3 },
      covered: [4, 3, 3],
    });
  });
}, 240_000);

it('is in none of the daily figures, nor is a club a check has deleted', () => {
  withScratchPostgres('test-club-figures-', ({ sql, one }) => {
    sql(String.raw`${SCHEMA}
      CREATE FUNCTION public.fn_sp_setting(text, numeric) RETURNS numeric LANGUAGE sql STABLE AS $$ SELECT $2 $$;
      CREATE VIEW smarter_private.sp_real_humans AS SELECT id FROM auth.users WHERE email NOT LIKE '%.invalid';
      CREATE TABLE public.chip_ledger(id uuid DEFAULT gen_random_uuid(), category text, from_type text, to_type text,
        club_id uuid, amount numeric, from_entity_id uuid, to_entity_id uuid, from_label text, created_at timestamptz);
      CREATE TABLE public.rake_attributions(player_id uuid, club_id uuid, rake_amount numeric, created_at timestamptz);
      CREATE TABLE public.bbj_pools(main_balance numeric, backup_balance numeric, promo_balance numeric, merged_into_pool_id uuid);
      CREATE TABLE public.ca_supply_snapshots(taken_at timestamptz, unexplained numeric);
      CREATE TABLE public.club_rake_daily_user(day date, rake_amount numeric);
      CREATE TABLE public.hand_history(tournament_id uuid, has_human boolean, pot_size numeric, big_blind numeric,
        table_id uuid, created_at timestamptz);
      CREATE TABLE public.ca_horse_fleet_heartbeat(id bigint, beat_at timestamptz, degraded boolean, horses_stuck integer, horses_seated integer);
      CREATE TABLE public.lightning_hand(formed_at timestamptz);
      CREATE TABLE public.horse_daily_nets(day date, net_bb numeric, rake_bb numeric);
      CREATE TABLE public.cashout_requests(club_id uuid, amount numeric, created_at timestamptz, completed_at timestamptz);
      CREATE TABLE public.credit_invoices(created_at timestamptz);
      CREATE TABLE public.settlement_invoices(club_id uuid, invoice_type text, created_at timestamptz);
      CREATE TABLE public.club_wallet_transactions(club_id uuid, amount numeric, type text, created_at timestamptz);
      CREATE TABLE public.agent_commission_settlements(club_id uuid, amount numeric, paid_at timestamptz);
      CREATE TABLE public.ca_promo_play_through_grants(id uuid DEFAULT gen_random_uuid(), club_id uuid, user_id uuid,
        amount numeric, remaining numeric, funded_from_type text, funded_from_id uuid, source_ledger_id uuid,
        source_ref text, granted_at timestamptz, closed_at timestamptz);
      CREATE TABLE public.ca_promo_notice_milestones(grant_id uuid, principal_amount numeric, milestone text, created_at timestamptz);
      CREATE TABLE public.ca_promo_unlock_receipts(grant_id uuid, chips numeric, step text, unlocked_at timestamptz);
      CREATE TABLE public.ca_promo_principal_return_receipts(grant_id uuid, amount numeric, reason text, created_at timestamptz);
      CREATE TABLE public.ca_promo_integrity_cases(id uuid DEFAULT gen_random_uuid(), hand_id uuid, source_club_id uuid, source_user_id uuid, created_at timestamptz);
      CREATE TABLE public.ca_promo_integrity_source_grants(hand_id uuid, club_id uuid, user_id uuid, amount numeric, funded_from_type text, funded_from_id uuid);
      -- The same day for each: a real club, its union, a test club, a deleted test club, and a row that names none.
      CREATE TABLE who(club uuid, n integer);
      INSERT INTO who VALUES ('${REAL}', 1), ('${UNION}', 10), ('${TEST}', 100), ('${GONE}', 1000), (NULL, 10000);
      CREATE TABLE day AS SELECT (now() AT TIME ZONE 'America/Chicago')::date - 1 AS d,
        (((now() AT TIME ZONE 'America/Chicago')::date - 1)::timestamp + interval '12 hours') AT TIME ZONE 'America/Chicago' AS t;
      INSERT INTO public.chip_ledger(category, from_type, to_type, club_id, amount, created_at)
        SELECT c, f, x, club, n, t FROM who, day, (VALUES ('mint', 'issuance_reserve', 'club_treasury'),
          ('burn', 'club_treasury', 'chip_retirement'), ('burn', 'table_stack', 'chip_retirement'),
          ('commission', 'club_treasury', 'agent_wallet')) v(c, f, x);
      INSERT INTO public.rake_attributions SELECT '${PLAYER}', club, n, t FROM who, day;
      INSERT INTO public.tournaments(name, club_id, status, tournament_type, prize_pool, started_at, ended_at, updated_at)
        SELECT 'T' || n, club, s, 'MTT', n, t, t, t FROM who, day, unnest(ARRAY['COMPLETED', 'CANCELLED']) s;
      INSERT INTO public.cashout_requests SELECT club, n, t, t FROM who, day;
      INSERT INTO public.settlement_invoices SELECT club, 'cashier_cashout', t FROM who, day;
      INSERT INTO public.club_wallet_transactions SELECT club, n, 'agent_send', t FROM who, day;
      INSERT INTO public.agent_commission_settlements SELECT club, n, t FROM who, day;
      INSERT INTO public.ca_promo_play_through_grants(club_id, user_id, amount, remaining, source_ref, granted_at)
        SELECT club, '${PLAYER}', n, n, 'weekly_rakeback:1', t FROM who, day WHERE club IS NOT NULL;
      INSERT INTO public.ca_promo_integrity_cases(source_club_id, created_at) SELECT club, t FROM who, day WHERE club IS NOT NULL;
      ${FIGURES};
      ${PROMO}
      REVOKE ALL ON FUNCTION public.fn_sp_daily_metrics_compute(date), public.fn_ca_promo_daily_digest(date) FROM PUBLIC;`);

    /** The three sections that count what clubs did, run from the function's own text. */
    const figures = () => {
      const body = one(
        `SELECT prosrc FROM pg_proc WHERE oid = 'public.fn_sp_daily_metrics_compute(date)'::regprocedure`
      );
      const declares = body.slice(0, body.indexOf('BEGIN\n'));
      const section = (from: string, to: string) => cut(body, from, to);
      sql(`CREATE OR REPLACE FUNCTION public.sections(p_day date) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER AS $sections$
        ${declares} BEGIN
        ${section('  -- MONEY', ') INTO m;')}
        ${section('  -- CLUB ARENA PLAY', ') INTO pl;')}
        ${section('  -- AGENTS AND CASHOUTS', ') INTO ag;')}
        RETURN m || pl || ag; END $sections$`);
      const all = JSON.parse(one('SELECT public.sections(d) FROM day'));
      return {
        cashRake: all.cash_rake,
        minted: all.minted,
        burned: all.burned,
        commissions: all.commissions_paid,
        humansRake: all.rake_paid_by_humans,
        byClub: all.rake_by_club.map((row: { club: string }) => row.club),
        started: all.tournaments_started.MTT,
        completed: all.tournaments_completed.MTT,
        cancelled: all.tournaments_cancelled,
        biggest: all.biggest_prize_pool.name,
        cashouts: all.cashouts_requested,
        paidOut: all.cashouts_completed,
        invoices: all.invoices_issued.cashier_cashout,
        funding: all.agent_funding,
        settlements: all.commission_settlements.count,
      };
    };
    const promo = () => {
      const all = JSON.parse(one('SELECT public.fn_ca_promo_daily_digest(d) FROM day'));
      return ['funding_owners', 'clubs', 'rakeback_promo', 'club_flags'].map((list) =>
        all[list].map((row: { club_id: string }) => row.club_id).sort()
      );
    };
    expect(figures()).toMatchObject({ minted: 11111, cashouts: { count: 5, amount: 11111 } });
    expect(promo()[1]).toContain(TEST);

    sql(FIGURES_MIGRATION);

    expect(figures()).toEqual({
      cashRake: 10011,
      minted: 10011,
      burned: 20022,
      commissions: 10011,
      humansRake: 11,
      byClub: ['River Union', 'River Club'],
      started: 6,
      completed: 3,
      cancelled: 3,
      biggest: 'T10000',
      cashouts: { count: 3, amount: 10011 },
      paidOut: 3,
      invoices: 3,
      funding: 10011,
      settlements: 3,
    });
    expect(promo()).toEqual([1, 2, 3, 4].map(() => [REAL, UNION]));
    for (const role of ['anon', 'authenticated'])
      expect(
        one(
          `SELECT has_function_privilege('${role}', 'smarter_private.sp_counted_club_ids()', 'EXECUTE')`
        )
      ).toBe('f');
  });
}, 240_000);
