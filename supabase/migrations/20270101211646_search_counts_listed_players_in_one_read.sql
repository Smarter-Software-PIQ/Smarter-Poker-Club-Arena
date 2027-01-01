-- 20270101211646_search_counts_listed_players_in_one_read.sql
--
-- SEARCH COUNTS THE LISTED PLAYERS IN ONE READ (2027-01-01, alert 465970).
--
-- WHY. /search prints how many players it covers. 20261230021509 made that count ask
-- public.fn_ca_listed_player(uuid) once for every profile, on every search: 8,122 ms on
-- 2026-12-30. 20261231085938 made each ask cheap and the count was read at 401 ms the
-- same day. It is still about 11,500 asks a search, and it grows with every account.
--
-- WHAT. smarter_private.fn_ca_listed_player_ids() applies the same rule to all profiles in
-- one read, and the count uses it. Who is listed, who may search and what a search returns
-- do not change, for a person or for a certification account.
--
-- MEASURED on PostgreSQL 16 with production's bodies and 11,472 accounts, the count alone:
-- 203 ms before, 167 ms asking the private rule directly, 39 ms in one read. Not measured
-- on production.
--
-- The rule is now written twice. This file compares both on every live profile before COMMIT,
-- and tests/search-counts-listed-players-in-one-read.pg.law.test.ts compares them on every kind
-- of account and refuses a later migration that changes one without the other.
--
-- @replaces-md5: public.fn_community_search(text,text,integer)=1cecbb7903ef64a3379aafcfa6d17b60
-- @replaces-md5: smarter_private.fn_ca_listed_player_ids()=none
-- @live-proof: md5(pg_get_functiondef('public.fn_community_search(text,text,integer)'::regprocedure)) = '7f8231f05f40b535892c6f9ff7a18c65'
-- @live-proof: md5(pg_get_functiondef('smarter_private.fn_ca_listed_player_ids()'::regprocedure)) = 'b376eb9ea941dd3814e75929733862c3'
-- @live-proof: md5(pg_get_functiondef('smarter_private.fn_ca_listed_player(uuid)'::regprocedure)) = '858b60d25a5494534a10fe766c08d9b1'
-- @live-proof: NOT has_function_privilege('anon','smarter_private.fn_ca_listed_player_ids()','EXECUTE') AND NOT has_function_privilege('authenticated','smarter_private.fn_ca_listed_player_ids()','EXECUTE') AND NOT has_function_privilege('service_role','smarter_private.fn_ca_listed_player_ids()','EXECUTE')

BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

DO $pre$
BEGIN
  IF md5(pg_get_functiondef('smarter_private.fn_ca_listed_player(uuid)'::regprocedure))
       IS DISTINCT FROM '858b60d25a5494534a10fe766c08d9b1' THEN
    RAISE EXCEPTION 'SEARCH_COUNT: the listing rule changed; copy the new rule here first';
  END IF;
END $pre$;

CREATE FUNCTION smarter_private.fn_ca_listed_player_ids()
RETURNS SETOF uuid
LANGUAGE sql
STABLE SECURITY DEFINER
SET search_path TO 'pg_catalog', 'pg_temp'
AS $$
  SELECT p.id
    FROM public.profiles p
    JOIN auth.users a ON a.id = p.id
   WHERE p.status IS DISTINCT FROM 'deleted'
     AND a.deleted_at IS NULL
     AND (a.banned_until > now()) IS NOT TRUE
     AND (btrim(p.username) ~* '^deleted([ _-]account|[-_][a-f0-9]{8,}|$)') IS NOT TRUE
     AND (btrim(p.alias) ~* '^deleted([ _-]account|[-_][a-f0-9]{8,}|$)') IS NOT TRUE
     AND (btrim(p.display_name) ~* '^deleted([ _-]account|[-_][a-f0-9]{8,}|$)') IS NOT TRUE
     AND lower(COALESCE(a.email, '')) <> 'demo@clubjaqk.com'
     AND lower(COALESCE(a.raw_user_meta_data->>'is_demo_sandbox', 'false')) <> 'true'
     AND (jsonb_typeof(a.raw_app_meta_data) = 'object' AND a.raw_app_meta_data::text ~* 'true' AND EXISTS (
           SELECT 1 FROM jsonb_each_text(CASE WHEN jsonb_typeof(a.raw_app_meta_data) = 'object'
                                              THEN a.raw_app_meta_data END) AS flag(key, value)
            WHERE (flag.key IN ('is_test','is_test_account','qa_account','is_demo_sandbox')
                   OR flag.key ~ '(^|_)fixture$')
              AND lower(flag.value) = 'true')) IS NOT TRUE
     AND (COALESCE(p.is_horse, false) OR (
         a.email IS NOT NULL
         AND NOT public.is_system_user(lower(a.email))
         AND lower(a.email) NOT IN ('reels-qa@smarter.poker','reels-qa-target@smarter.poker',
                                    'system@smarter.poker','developer@smarter.poker')
         -- Every reserved certification email ends in .invalid, so only those are asked about.
         AND (p.email LIKE '%.invalid' AND public.fn_ca_reserved_certification_identity(p.id)) IS NOT TRUE
       )
       -- The certification viewer's exception. Who is asking is read once.
       OR ((SELECT auth.uid() IS NOT NULL
                   AND public.ca_is_reserved_certification_identity(auth.uid()))
           AND public.ca_is_reserved_certification_identity(p.id)))
$$;

REVOKE ALL ON FUNCTION smarter_private.fn_ca_listed_player_ids() FROM PUBLIC, anon, authenticated, service_role;
COMMENT ON FUNCTION smarter_private.fn_ca_listed_player_ids() IS
  'Every listed player in one read. The same rule as smarter_private.fn_ca_listed_player(uuid); change both together.';

DO $patch$
DECLARE
  c_fn constant regprocedure := 'public.fn_community_search(text,text,integer)'::regprocedure;
  v_def text := pg_get_functiondef(c_fn);
  v_acl aclitem[] := (SELECT proacl FROM pg_proc WHERE oid = c_fn);
  c_old constant text := $a$      SELECT count(*)
        FROM public.profiles p
        LEFT JOIN public.player_search_preferences sp ON sp.user_id = p.id
       WHERE coalesce(sp.discoverable, true) AND public.fn_ca_listed_player(p.id)
$a$;
  c_new constant text := $a$      -- One read. Never the per-player rule here: it is asked once per profile.
      SELECT count(*)
        FROM smarter_private.fn_ca_listed_player_ids() AS listed(id)
        LEFT JOIN public.player_search_preferences sp ON sp.user_id = listed.id
       WHERE coalesce(sp.discoverable, true)
$a$;
BEGIN
  IF md5(v_def) IS DISTINCT FROM '1cecbb7903ef64a3379aafcfa6d17b60' THEN
    RAISE EXCEPTION 'SEARCH_COUNT: fn_community_search is not the definition this was proved against';
  END IF;
  IF (length(v_def) - length(replace(v_def, c_old, ''))) / length(c_old) <> 1 THEN
    RAISE EXCEPTION 'SEARCH_COUNT: the player count did not match exactly once';
  END IF;
  EXECUTE replace(v_def, c_old, c_new);
  IF (SELECT proacl FROM pg_proc WHERE oid = c_fn) IS DISTINCT FROM v_acl THEN
    RAISE EXCEPTION 'SEARCH_COUNT: fn_community_search changed who may call it';
  END IF;
END $patch$;

-- Both spellings of the rule, on every profile there is.
DO $verify$
DECLARE v_wrong integer;
BEGIN
  SELECT count(*) INTO v_wrong
    FROM public.profiles p
    LEFT JOIN smarter_private.fn_ca_listed_player_ids() AS l(id) ON l.id = p.id
   WHERE smarter_private.fn_ca_listed_player(p.id) IS DISTINCT FROM (l.id IS NOT NULL);
  IF v_wrong > 0 THEN
    RAISE EXCEPTION 'SEARCH_COUNT: the one read disagrees with the listing rule on % profiles', v_wrong;
  END IF;
END $verify$;

-- @probe-for: public.fn_community_search
DO $probe$
BEGIN
  PERFORM set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-000000000001","role":"authenticated"}', true);
  IF (public.fn_community_search('') -> 'index_health' ->> 'players') IS NULL THEN
    RAISE EXCEPTION 'SEARCH_COUNT: search no longer reports its player count';
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

DO $post$
BEGIN
  IF md5(pg_get_functiondef('public.fn_community_search(text,text,integer)'::regprocedure)) IS DISTINCT FROM '7f8231f05f40b535892c6f9ff7a18c65'
     OR md5(pg_get_functiondef('smarter_private.fn_ca_listed_player_ids()'::regprocedure)) IS DISTINCT FROM 'b376eb9ea941dd3814e75929733862c3' THEN
    RAISE EXCEPTION 'SEARCH_COUNT: post-image mismatch: % %',
      md5(pg_get_functiondef('public.fn_community_search(text,text,integer)'::regprocedure)),
      md5(pg_get_functiondef('smarter_private.fn_ca_listed_player_ids()'::regprocedure));
  END IF;
END $post$;

COMMIT;
