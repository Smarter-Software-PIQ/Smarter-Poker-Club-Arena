/**
 * LAW: a search counts the listed players in one read, and the count follows the listing rule
 * (2027-01-01, alert 465970).
 *
 * The count on /search asked the listing rule once for every profile, on every search. It now reads
 * smarter_private.fn_ca_listed_player_ids(), the same rule over all profiles. So the rule is written
 * twice. On real PostgreSQL, from the bodies production runs (checked by md5), this compares the two
 * on every kind of account the rule tells apart, for a person, a certification account and nobody,
 * and compares whole search answers before and after.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { expect, it } from 'vitest';
import { withScratchPostgres } from './helpers/clubDoorsPostgres';

const DIR = resolve(__dirname, '../supabase/migrations');
const files = readdirSync(DIR)
  .filter((file) => file.endsWith('.sql'))
  .sort();
const read = (version: string) =>
  readFileSync(resolve(DIR, files.find((file) => file.startsWith(version))!), 'utf8');
const cut = (text: string, from: string, to: string) => {
  const start = text.indexOf(from);
  const end = text.indexOf(to, start);
  if (start < 0 || end < 0) throw new Error(`not found: ${from}`);
  return text.slice(start, end + to.length);
};

const VERSION = '20270101211646';
const RULE_VERSION = '20261231085938';
const MIGRATION = read(VERSION);
const WRAPPER = read('20261230065237');
const INSTALLED = [
  cut(
    read('20260905040000'),
    'CREATE OR REPLACE FUNCTION public.fn_community_search_score',
    '\n$$;\n'
  ),
  cut(
    read(RULE_VERSION),
    'CREATE OR REPLACE FUNCTION smarter_private.fn_ca_listed_player',
    '\n$$;\n'
  ),
  cut(WRAPPER, 'CREATE OR REPLACE VIEW public.ca_listed_profiles', ';\n'),
  cut(WRAPPER, 'CREATE OR REPLACE FUNCTION public.fn_ca_listed_player', '\n$$;\n'),
  cut(
    read('20270101041527'),
    'CREATE OR REPLACE FUNCTION public.fn_community_search(',
    '\n$function$;\n'
  ),
].join('\n');

/* Production's helpers of 2026-12-31; the tables hold the columns these functions read. */
const SCHEMA = String.raw`
  CREATE SCHEMA auth; CREATE SCHEMA smarter_private; CREATE SCHEMA extensions;
  CREATE EXTENSION pg_trgm SCHEMA extensions;
  CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
  SET check_function_bodies = off;
  CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$
    SELECT (nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'sub')::uuid $$;
  CREATE TABLE auth.users(id uuid PRIMARY KEY, email varchar, deleted_at timestamptz, banned_until timestamptz,
    raw_user_meta_data jsonb, raw_app_meta_data jsonb);
  CREATE TABLE public.profiles(id uuid PRIMARY KEY, username text, alias text, display_name text, email text,
    status text, is_horse boolean, is_admin boolean, display_name_preference text, use_real_name boolean,
    arena_avatar_url text, created_at timestamptz, avatar_url text, level integer, is_vip boolean, vip_tier text,
    vip_expires_at timestamptz);
  CREATE TABLE public.player_search_preferences(user_id uuid PRIMARY KEY, discoverable boolean);
  CREATE TABLE public.clubs(id uuid PRIMARY KEY, name text, slug text, code text, club_id integer, tagline text,
    description text, logo_url text, avatar_url text, logo text, card_image_url text, status text, is_union boolean,
    union_id uuid, member_count integer, online_count integer, level integer, is_public boolean,
    requires_approval boolean, owner_id uuid);
  CREATE TABLE public.union_clubs(union_id uuid, club_id uuid);
  CREATE TABLE public.club_members(club_id uuid, user_id uuid, status text);
  CREATE TABLE public.tables(id uuid, name text, game_variant text, game_type text, stakes text, small_blind numeric,
    big_blind numeric, current_players integer, max_players integer, status text, club_id uuid, union_id uuid,
    is_featured boolean, label_as_new boolean, hide_club_name boolean, created_at timestamptz, tournament_id uuid,
    is_template boolean, is_private boolean, is_deleted boolean DEFAULT false);
  CREATE TABLE public.tournaments(id uuid, name text, status text, tournament_type text, variant text, game_type text,
    buy_in_amount numeric, buy_in_fee numeric, guaranteed_prize numeric, prize_pool numeric, current_players integer,
    max_players integer, format_contract text, start_time timestamptz, club_id uuid, union_id uuid, is_bounty boolean,
    is_pko boolean, is_mystery_bounty boolean, is_turbo boolean, hide_club_name boolean, is_private boolean);
  CREATE TABLE public.tournament_players(tournament_id uuid, user_id uuid, status text);
  CREATE FUNCTION public.fn_batch_club_realtime_member_counts(uuid[]) RETURNS TABLE(club_id uuid, member_count integer)
    LANGUAGE sql STABLE AS $$ SELECT x, 7 FROM unnest($1) x $$;
  CREATE FUNCTION public.fn_batch_union_realtime_member_counts(uuid[]) RETURNS TABLE(club_id uuid, member_count integer)
    LANGUAGE sql STABLE AS $$ SELECT x, 9 FROM unnest($1) x $$;
  CREATE FUNCTION public.is_club_member(c uuid, u uuid) RETURNS boolean LANGUAGE sql STABLE AS $$
    SELECT EXISTS (SELECT 1 FROM public.club_members WHERE club_id = c AND user_id = u AND status = 'active') $$;
  CREATE FUNCTION public.fn_union_oversees_club(uuid, uuid) RETURNS boolean LANGUAGE sql STABLE AS $$ SELECT false $$;
  CREATE FUNCTION smarter_private.caller_may_see_club(c uuid) RETURNS boolean LANGUAGE sql STABLE AS $$
    SELECT c IS NULL OR public.is_club_member(c, auth.uid()) $$;
  CREATE FUNCTION public.is_system_user(email text) RETURNS boolean LANGUAGE sql IMMUTABLE SET search_path TO '' AS $$
    SELECT email IS NULL OR email LIKE '%@hydra.bot' OR email LIKE '%@probe.smarter.poker'
        OR email LIKE '%@probe.smarter.local' OR email LIKE '%.invalid' OR email LIKE '%@example.com'
        OR email LIKE '%@example.org' OR email LIKE '%@example.net' OR email LIKE '%@test.local'
        OR email LIKE 'horse_%@%' OR email LIKE 'samson-%@%' $$;
  CREATE FUNCTION public.fn_ca_reserved_certification_identity(p_user_id uuid) RETURNS boolean
    LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
    SELECT EXISTS (SELECT 1 FROM public.profiles p WHERE p.id = p_user_id
       AND (p.email LIKE 'ca-customization-cert-postdeploy-%@example.invalid'
         OR p.email LIKE 'club-create-cert-%@smarter-poker.invalid')
       AND NOT COALESCE(p.is_horse, false) AND NOT COALESCE(p.is_admin, false)) $$;
  CREATE FUNCTION public.ca_is_reserved_certification_identity(p_user_id uuid) RETURNS boolean
    LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
    SELECT EXISTS (SELECT 1 FROM auth.users au WHERE au.id = p_user_id
       AND au.email ~* '^(ca-customization-cert-postdeploy-|club-create-cert-).*\.invalid$') $$;`;

/* Every mix of what the rule reads. The profile's email differs from the login's on some accounts,
   because the certification check reads the first and everything else reads the second. */
const ACCOUNTS = String.raw`
  CREATE TABLE shape AS
  SELECT md5(row_number() OVER ()::text)::uuid AS id, row_number() OVER () AS n, *
    FROM unnest(ARRAY['person@gmail.com', 'Horse_1@hydra.bot', 'Demo@clubjaqk.com', 'reels-qa@smarter.poker',
           'ca-customization-cert-postdeploy-1@example.invalid', 'club-create-cert-3@smarter-poker.invalid', NULL]) login,
         unnest(ARRAY['same', 'club-create-cert-9@smarter-poker.invalid']) contact,
         unnest(ARRAY['Ann', 'deleted', ' Deleted_account 9', 'deleted-0a1b2c3d', 'deleted-ace', NULL]) name,
         unnest(ARRAY['{}', '{"qa_account":true}', '{"ui_fixture":"TRUE"}', '{"is_test":false}', '{"note":"true"}',
           '[true]', NULL]::jsonb[]) app,
         unnest(ARRAY['{"is_demo_sandbox":true}', NULL]::jsonb[]) own,
         (VALUES (NULL::timestamptz, NULL::timestamptz), ('2020-01-01', NULL), (NULL, '2020-01-01'),
           (NULL, '2999-01-01')) gone(deleted_at, banned_until),
         unnest(ARRAY[true, NULL]) horse, unnest(ARRAY['active', 'deleted', NULL]) status;
  INSERT INTO auth.users SELECT id, login, deleted_at, banned_until, own, app FROM shape;
  INSERT INTO public.profiles(id, email, username, alias, display_name, status, is_horse, is_admin)
    SELECT id, CASE contact WHEN 'same' THEN login ELSE contact END, CASE n % 3 WHEN 0 THEN name END,
           CASE n % 3 WHEN 1 THEN name END, CASE n % 3 WHEN 2 THEN name END, status, horse, n % 5 = 0
      FROM shape;
  INSERT INTO public.profiles(id, username) VALUES ('00000000-0000-0000-0000-0000000000ff', 'no login');
  INSERT INTO public.player_search_preferences SELECT id, n % 2 = 0 FROM shape WHERE n % 7 = 0;
  ANALYZE;`;

const [OPEN, CLOSED, UNION] = [1, 2, 3].map((n) => `10000000-0000-0000-0000-00000000000${n}`);
const GAMES = `
  INSERT INTO public.clubs(id, name, slug, status, is_union, is_public, member_count) VALUES
    ('${OPEN}', 'River Club', 'river', 'active', false, true, 5),
    ('${CLOSED}', 'River Private', 'hidden', 'active', false, false, 3),
    ('${UNION}', 'River Union', 'union', NULL, true, NULL, 9);
  INSERT INTO public.union_clubs VALUES ('${UNION}', '${OPEN}');
  INSERT INTO public.tables(id, name, status, club_id, current_players)
    SELECT md5(c || n)::uuid, 'River Game ' || n, 'running', c::uuid, n
      FROM unnest(ARRAY['${OPEN}', '${CLOSED}']) c, generate_series(1, 3) n;
  INSERT INTO public.tournaments(id, name, status, club_id, buy_in_amount)
    SELECT md5('t' || c)::uuid, 'River Cup', 'REGISTERING', c::uuid, 5 FROM unnest(ARRAY['${OPEN}', '${CLOSED}']) c;`;

const RULE = 'smarter_private.fn_ca_listed_player';
const SEARCH = 'public.fn_community_search(text,text,integer)';

it('counts the same players in one read, and nothing else about a search changes', () => {
  withScratchPostgres('search-count-', ({ sql, one }) => {
    sql(`${SCHEMA} ${INSTALLED}
      REVOKE ALL ON FUNCTION ${SEARCH} FROM PUBLIC;
      GRANT EXECUTE ON FUNCTION ${SEARCH} TO authenticated, service_role;
      ${ACCOUNTS} ${GAMES}`);
    const md5 = (signature: string) =>
      one(`SELECT md5(pg_get_functiondef('${signature}'::regprocedure))`);
    expect(md5(SEARCH)).toBe('1cecbb7903ef64a3379aafcfa6d17b60');
    expect(md5(`${RULE}(uuid)`)).toBe('858b60d25a5494534a10fe766c08d9b1');
    expect(md5('public.fn_ca_listed_player(uuid)')).toBe('81665373ae96277b7505bd3f124caf34');

    const account = (login: string) =>
      one(
        `SELECT id FROM shape WHERE login LIKE '${login}' AND contact = 'same' ORDER BY n LIMIT 1`
      );
    const person = account('person@%');
    const certification = account('ca-customization%');
    sql(`INSERT INTO public.club_members VALUES ('${CLOSED}', '${certification}', 'active')`);
    const as = (who: string, question: string) =>
      one(
        `SELECT set_config('request.jwt.claims', '${JSON.stringify(who ? { sub: who } : {})}', false); ${question}`
      )
        .split('\n')
        .slice(1);
    /** Whole answers, and how often the per-player rule ran for the first of them. */
    const searches = (who: string) =>
      [`''`, `'river'`, `'rivr', 'tables'`, `'river', 'clubs', 1`, `'nobody has this'`].map(
        (ask) => as(who, `SELECT public.fn_community_search(${ask})`)[0]
      );
    const asked = (who: string) =>
      Number(
        as(
          who,
          `SET track_functions = 'all'; SELECT 1 FROM public.fn_community_search('') s;
           SELECT COALESCE(sum(calls), 0) FROM pg_stat_xact_user_functions WHERE funcname = 'fn_ca_listed_player'`
        ).at(-1)
      );
    const profiles = Number(one('SELECT count(*) FROM public.profiles'));
    const before = [person, certification].map(searches);
    const players = before.map((answers) => JSON.parse(answers[0]).index_health.players);
    expect(players[0]).toBeGreaterThan(0);
    expect(players[1], 'a certification account sees more').toBeGreaterThan(players[0]);
    expect(asked(person)).toBeGreaterThanOrEqual(profiles);

    sql(MIGRATION);

    expect([person, certification].map(searches)).toEqual(before);
    expect(asked(person)).toBe(0);
    for (const who of ['', person, certification])
      expect(
        as(
          who,
          `SELECT count(*) FROM public.profiles p LEFT JOIN ${RULE}_ids() l(id) ON l.id = p.id
            WHERE ${RULE}(p.id) IS DISTINCT FROM (l.id IS NOT NULL)`
        ),
        `both spellings, asked by ${who || 'nobody'}`
      ).toEqual(['0']);
    for (const role of ['anon', 'authenticated', 'service_role'])
      expect(one(`SELECT has_function_privilege('${role}', '${RULE}_ids()', 'EXECUTE')`)).toBe('f');
    expect(one(`SELECT has_function_privilege('authenticated', '${SEARCH}', 'EXECUTE')`)).toBe('t');
    expect(one(`SELECT has_function_privilege('anon', '${SEARCH}', 'EXECUTE')`)).toBe('f');
    expect(() => sql(MIGRATION)).toThrow(/already exists|not the definition/);

    // A list that forgot part of the rule is refused by the install itself.
    const slip = MIGRATION.replace('     AND a.deleted_at IS NULL\n', '');
    expect(slip).not.toBe(MIGRATION);
    sql(`DROP FUNCTION ${RULE}_ids(); ${INSTALLED}`);
    expect(() => sql(slip)).toThrow(/disagrees with the listing rule/);
  });
}, 240_000);

it('a later migration that changes the rule changes the one-read list with it', () => {
  const defines = (sql: string, name: string) =>
    new RegExp(
      `CREATE\\s+(OR\\s+REPLACE\\s+)?FUNCTION\\s+smarter_private\\.${name}\\s*\\(`,
      'i'
    ).test(sql);
  expect(defines(MIGRATION, 'fn_ca_listed_player_ids')).toBe(true);
  expect(defines(read(RULE_VERSION), 'fn_ca_listed_player')).toBe(true);
  for (const file of files.filter((name) => name.slice(0, 14) > VERSION)) {
    const sql = readFileSync(resolve(DIR, file), 'utf8');
    if (defines(sql, 'fn_ca_listed_player'))
      expect(defines(sql, 'fn_ca_listed_player_ids'), file).toBe(true);
  }
});
