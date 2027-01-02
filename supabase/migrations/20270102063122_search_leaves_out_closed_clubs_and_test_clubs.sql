-- 20270102063122_search_leaves_out_closed_clubs_and_test_clubs.sql
--
-- SEARCH LEAVES OUT CLOSED CLUBS AND TEST CLUBS (2027-01-02).
--
-- WHY. /search told every player that it covers 219 clubs. Fourteen were open: 8 players' clubs and
-- 6 that the release checks had running. The rest were closed, 197 of them opened by the checks
-- themselves, and typing "cert" listed them. Two causes, both here:
--   1. A closed club keeps status 'active'; what closes it is lifecycle_status. Search read the
--      first and never the second.
--   2. Nothing in search knew a club kept to test the platform from a player's club.
--
-- WHAT. A closed club is never a result and never counted. A club owned by a test account is
-- neither, and its tables and tournaments are neither, unless the one searching is a test account
-- (ca_viewer_sees_certification_identities, as the rosters already do). Whose club it is decides,
-- never its name: fn_ca_is_fixture_account(owner). What search says of any other club, table or
-- tournament does not change.
--
-- MEASURED on production on 2027-01-02 (read only): 220 clubs, 206 retired, 6 open test clubs, none
-- of them public, 8 real open clubs.
--
-- @replaces-md5: public.fn_community_search(text,text,integer)=7f8231f05f40b535892c6f9ff7a18c65
-- @live-proof: md5(pg_get_functiondef('public.fn_community_search(text,text,integer)'::regprocedure)) = '6ee272d7df799079ae717dd223ae969d'
-- @live-proof: has_function_privilege('authenticated','public.fn_community_search(text,text,integer)','EXECUTE') AND NOT has_function_privilege('anon','public.fn_community_search(text,text,integer)','EXECUTE')

BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

DO $patch$
DECLARE
  c_fn constant regprocedure := 'public.fn_community_search(text,text,integer)'::regprocedure;
  v_def text := pg_get_functiondef(c_fn);
  v_acl aclitem[] := (SELECT proacl FROM pg_proc WHERE oid = c_fn);
  r record;
BEGIN
  IF md5(v_def) IS DISTINCT FROM '7f8231f05f40b535892c6f9ff7a18c65' THEN
    RAISE EXCEPTION 'SEARCH_TEST_CLUBS: fn_community_search is not the definition this was proved against';
  END IF;
  FOR r IN SELECT * FROM (VALUES
    ($o0$  v_health jsonb;
BEGIN
$o0$, $n0$  v_health jsonb;
  v_hidden uuid[] := '{}'::uuid[];
BEGIN
$n0$),
    ($o1$  -- Index health is measured on every call. It is what "Live Indexes" shows.
$o1$, $n1$  -- A club kept to test the platform is nobody's search result, and neither are its
  -- games. The accounts that run the tests still find what they made.
  IF NOT public.ca_viewer_sees_certification_identities() THEN
    SELECT coalesce(array_agg(c.id), '{}'::uuid[]) INTO v_hidden
      FROM public.clubs c
     WHERE c.lifecycle_status IS DISTINCT FROM 'retired'
       AND coalesce(public.fn_ca_is_fixture_account(c.owner_id), false);
  END IF;

  -- Index health is measured on every call. It is what "Live Indexes" shows.
$n1$),
    ($o2$(SELECT count(*) FROM public.clubs c WHERE coalesce(c.status, 'active') = 'active'),
$o2$, $n2$(
      SELECT count(*) FROM public.clubs c
       WHERE coalesce(c.status, 'active') = 'active' AND c.lifecycle_status IS DISTINCT FROM 'retired'
         AND c.id <> ALL (v_hidden)
    ),
$n2$),
    ($o3$       WHERE t.is_deleted = false AND t.status <> 'closed' AND t.tournament_id IS NULL
    ),
$o3$, $n3$       WHERE t.is_deleted = false AND t.status <> 'closed' AND t.tournament_id IS NULL
         AND (t.club_id IS NULL OR t.club_id <> ALL (v_hidden))
    ),
$n3$),
    ($o4$       WHERE t.status IN ('ANNOUNCED', 'REGISTERING', 'RUNNING')
    )
$o4$, $n4$       WHERE t.status IN ('ANNOUNCED', 'REGISTERING', 'RUNNING')
         AND (t.club_id IS NULL OR t.club_id <> ALL (v_hidden))
    )
$n4$),
    ($o5$       WHERE coalesce(c.status, 'active') = 'active'
    ),
    ranked$o5$, $n5$       WHERE coalesce(c.status, 'active') = 'active' AND c.lifecycle_status IS DISTINCT FROM 'retired'
         AND c.id <> ALL (v_hidden)
    ),
    ranked$n5$),
    ($o6$         AND coalesce(t.is_template, false) = false
$o6$, $n6$         AND coalesce(t.is_template, false) = false
         AND (t.club_id IS NULL OR t.club_id <> ALL (v_hidden))
$n6$),
    ($o7$       WHERE t.status IN ('ANNOUNCED', 'REGISTERING', 'RUNNING')
         AND (
$o7$, $n7$       WHERE t.status IN ('ANNOUNCED', 'REGISTERING', 'RUNNING')
         AND (t.club_id IS NULL OR t.club_id <> ALL (v_hidden))
         AND (
$n7$)
  ) AS x(was, now_is) LOOP
    IF (length(v_def) - length(replace(v_def, r.was, ''))) / length(r.was) <> 1 THEN
      RAISE EXCEPTION 'SEARCH_TEST_CLUBS: a line of fn_community_search did not match exactly once: %', left(r.was, 80);
    END IF;
    v_def := replace(v_def, r.was, r.now_is);
  END LOOP;
  EXECUTE v_def;
  IF (SELECT proacl FROM pg_proc WHERE oid = c_fn) IS DISTINCT FROM v_acl THEN
    RAISE EXCEPTION 'SEARCH_TEST_CLUBS: fn_community_search changed who may call it';
  END IF;
  IF md5(pg_get_functiondef(c_fn)) IS DISTINCT FROM '6ee272d7df799079ae717dd223ae969d' THEN
    RAISE EXCEPTION 'SEARCH_TEST_CLUBS: fn_community_search post-image mismatch: %', md5(pg_get_functiondef(c_fn));
  END IF;
END $patch$;

-- @probe-for: public.fn_community_search
DO $probe$
DECLARE v_answer jsonb; v_open integer;
BEGIN
  PERFORM set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-000000000001","role":"authenticated"}', true);
  v_answer := public.fn_community_search('');
  SELECT count(*) INTO v_open FROM public.clubs c
   WHERE coalesce(c.status, 'active') = 'active' AND c.lifecycle_status IS DISTINCT FROM 'retired'
     AND NOT coalesce(public.fn_ca_is_fixture_account(c.owner_id), false);
  IF (v_answer -> 'index_health' ->> 'clubs')::integer IS DISTINCT FROM v_open THEN
    RAISE EXCEPTION 'SEARCH_TEST_CLUBS: search counts % clubs, % are open', v_answer -> 'index_health' ->> 'clubs', v_open;
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;
