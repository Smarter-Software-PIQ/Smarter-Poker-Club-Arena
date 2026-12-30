-- Search counts the listed players in one read, not one call per profile.
--
-- WHY. /search prints how many players it covers. On 2026-12-30 migration
-- 20261230021509 made that count ask public.fn_ca_listed_player(uuid) once for
-- every profile, on every search. Measured the same day: 11,283 calls, 8,122 ms
-- and 132,658 buffers. A search went from about 50 ms to between 5,431 and
-- 6,755 ms on average, against an 8 s limit (operational_alert_events 465970,
-- DatabaseCallNearItsTimeLimit).
-- WHAT. smarter_private.fn_ca_listed_player_ids() applies the same rule to all
-- profiles in one read (133 ms, the same 1,987 players). Only the count changes:
-- who is listed, who may search and what a search returns stay as they are.
-- The two spellings of the rule are held together three ways: the check below
-- compares them on live rows before COMMIT, a law compares their text, and
-- scripts/ci/test-search-counts-listed-players-postgres.py compares their answers.
-- @replaces-md5: public.fn_community_search(text,text,integer)=c230dba7af0b0fb736d271dba75bbd58
-- @live-proof: (SELECT prosecdef AND provolatile = 's' FROM pg_proc WHERE oid='smarter_private.fn_ca_listed_player_ids()'::regprocedure) AND NOT has_function_privilege('anon','smarter_private.fn_ca_listed_player_ids()','EXECUTE') AND NOT has_function_privilege('authenticated','smarter_private.fn_ca_listed_player_ids()','EXECUTE')
-- @live-proof: (SELECT position('smarter_private.fn_ca_listed_player_ids()' in prosrc) > 0 AND position('public.fn_ca_listed_player(p.id)' in prosrc) = 0 FROM pg_proc WHERE oid='public.fn_community_search(text,text,integer)'::regprocedure)
-- @live-proof: (SELECT md5(pg_get_functiondef('public.fn_community_search(text,text,integer)'::regprocedure))) = '6ba61b52b549da81fd7d3c6fcd48b3e1'
-- @live-proof: (SELECT md5(pg_get_functiondef('smarter_private.fn_ca_listed_player(uuid)'::regprocedure))) = 'c4603c1e44f2de09c07bdc9430bf91e5'
BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

DO $guard$
BEGIN
  IF md5(pg_get_functiondef('smarter_private.fn_ca_listed_player(uuid)'::regprocedure))
       IS DISTINCT FROM 'c4603c1e44f2de09c07bdc9430bf91e5' THEN
    RAISE EXCEPTION 'The listing rule changed; copy the new rule into fn_ca_listed_player_ids first';
  END IF;
END
$guard$;

CREATE FUNCTION smarter_private.fn_ca_listed_player_ids()
RETURNS SETOF uuid LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
   SELECT p.id FROM public.profiles p JOIN auth.users a ON a.id=p.id
    WHERE p.status IS DISTINCT FROM 'deleted'
      AND a.deleted_at IS NULL AND (a.banned_until IS NULL OR a.banned_until <= now())
      AND NOT EXISTS (
        SELECT 1 FROM unnest(ARRAY[p.username,p.alias,p.display_name]) n
         WHERE btrim(n) ~* '^deleted([ _-]account|[-_][a-f0-9]{8,}|$)'
      )
      AND lower(coalesce(a.email,'')) <> 'demo@clubjaqk.com'
      AND lower(coalesce(a.raw_user_meta_data->>'is_demo_sandbox','false')) <> 'true'
      AND NOT EXISTS (
        SELECT 1 FROM jsonb_each_text(
          CASE WHEN jsonb_typeof(a.raw_app_meta_data)='object'
               THEN a.raw_app_meta_data ELSE '{}'::jsonb END
        ) AS flag(key,value)
         WHERE (flag.key IN ('is_test','is_test_account','qa_account','is_demo_sandbox')
                OR flag.key ~ '(^|_)fixture$')
           AND lower(flag.value)='true'
      )
      AND (coalesce(p.is_horse,false) OR (
        NOT public.is_system_user(lower(a.email))
        AND lower(a.email) NOT IN ('reels-qa@smarter.poker','reels-qa-target@smarter.poker',
                                   'system@smarter.poker','developer@smarter.poker')
        AND NOT public.fn_ca_reserved_certification_identity(p.id)
      ))
$$;
REVOKE ALL ON FUNCTION smarter_private.fn_ca_listed_player_ids() FROM PUBLIC, anon, authenticated, service_role;
COMMENT ON FUNCTION smarter_private.fn_ca_listed_player_ids() IS
  'Every listed player in one read. The same rule as smarter_private.fn_ca_listed_player(uuid); change both together.';

DO $migration$
DECLARE
  original text := pg_get_functiondef('public.fn_community_search(text,text,integer)'::regprocedure);
  needle constant text := $needle$      SELECT count(*)
        FROM public.profiles p
        LEFT JOIN public.player_search_preferences sp ON sp.user_id = p.id
       WHERE coalesce(sp.discoverable, true) AND public.fn_ca_listed_player(p.id)
$needle$;
  replacement constant text := $replacement$      -- One read. Never public.fn_ca_listed_player(uuid) here: once per profile took 8 s.
      SELECT count(*)
        FROM smarter_private.fn_ca_listed_player_ids() AS listed(id)
        LEFT JOIN public.player_search_preferences sp ON sp.user_id = listed.id
       WHERE coalesce(sp.discoverable, true)
$replacement$;
BEGIN
  IF md5(original) <> 'c230dba7af0b0fb736d271dba75bbd58' THEN
    RAISE EXCEPTION 'Reader definition changed: fn_community_search';
  END IF;
  IF cardinality(string_to_array(original, needle)) <> 2 THEN
    RAISE EXCEPTION 'Missing or ambiguous player count: fn_community_search';
  END IF;
  EXECUTE replace(original, needle, replacement);
END
$migration$;

-- Compare the two spellings on real profiles, some listed and some not.
DO $verify$
DECLARE
  wrong integer;
BEGIN
  WITH listed AS MATERIALIZED (SELECT id FROM smarter_private.fn_ca_listed_player_ids() AS l(id)),
  sample AS (
    (SELECT id, true AS expected FROM listed ORDER BY md5(id::text) LIMIT 300)
    UNION ALL
    (SELECT p.id, false FROM public.profiles p
      WHERE NOT EXISTS (SELECT 1 FROM listed l WHERE l.id = p.id)
      ORDER BY md5(p.id::text) LIMIT 300)
  )
  SELECT count(*) INTO wrong FROM sample
   WHERE smarter_private.fn_ca_listed_player(id) IS DISTINCT FROM expected;
  IF wrong > 0 THEN
    RAISE EXCEPTION 'The one-read list disagrees with the listing rule on % sampled profiles', wrong;
  END IF;
  IF NOT has_function_privilege('authenticated','public.fn_community_search(text,text,integer)','EXECUTE')
     OR has_function_privilege('anon','public.fn_community_search(text,text,integer)','EXECUTE') THEN
    RAISE EXCEPTION 'Search role contract failed';
  END IF;
END
$verify$;
-- @probe-for: public.fn_community_search
DO $probe$
BEGIN
  PERFORM set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-000000000001"}', true);
  IF (public.fn_community_search('') -> 'index_health' ->> 'players') IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = 'P0004', MESSAGE = 'Search no longer reports its player count';
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

DO $postimage$
BEGIN
  IF md5(pg_get_functiondef('public.fn_community_search(text,text,integer)'::regprocedure))
       IS DISTINCT FROM '6ba61b52b549da81fd7d3c6fcd48b3e1' THEN
    RAISE EXCEPTION 'Unexpected search definition';
  END IF;
  IF md5(pg_get_functiondef('smarter_private.fn_ca_listed_player(uuid)'::regprocedure))
       IS DISTINCT FROM 'c4603c1e44f2de09c07bdc9430bf91e5' THEN
    RAISE EXCEPTION 'The listing rule must stay as it was';
  END IF;
END
$postimage$;
COMMIT;
