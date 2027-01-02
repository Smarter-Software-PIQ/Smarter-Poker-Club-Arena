-- 20270102132720_a_money_finding_of_any_real_club_reaches_the_owner.sql
--
-- A MONEY FINDING OF ANY REAL CLUB REACHES THE OWNER (2027-01-02).
--
-- WHY. fn_ca_raise_drift_incident, the one door of every money finding, asked fn_ca_is_midway_scope first, and
-- that function held a list: Midway Union and its clubs, and Deep Stack Society. A finding about any other club
-- was dropped without a row, a warning or a count. Two checks that ask the same function skipped those clubs too.
--
-- WHAT WAS DROPPED, counted on production read only before this was written. In the 30 days to January 2, the two
-- places that keep what they send to the door held 5 such findings: 1 about a real club, 4 about test clubs.
-- The real one (December 30, 6:36 PM Chicago) was an event of Alaska Aces that had dealt nothing for 201 minutes.
-- It dealt again three minutes later, finished at 7:12 PM and paid its 36.00. For the checks that keep nothing,
-- their own questions were asked again for the 16 real clubs outside the list, for as far back as each row
-- goes, up to 30 days: balances below zero, unsettled seats, stuck settlements, ledger writes that failed,
-- expired holds, 346 finished or cancelled events, 896 raked hands and events, rakeback, tickets, insurance,
-- jackpot banks and the nightly ledger replay. Not one finding. So nothing waits behind this door.
--
-- WHAT. No list. A finding is left out only when every place it names belongs to the release checks, asked of
-- whose club it is: smarter_private.club_is_a_test, now the one rule for the owner's daily figures as well
-- (sp_counted_club_ids). That figure missed test clubs whose temporary owner had been deleted: 11, all closed.
-- The weekly alarm drill proved the door by naming a club that no longer exists. It names a test club now.
--
-- Nothing is filed by installing this, and no row is changed.
--
-- @standalone-clubs: this is what lets them in. Nobody is turned away by it: a finding of a standalone club is filed and told exactly as a union club's, and only a club of the release checks is left out.
--
-- @replaces-md5: public.fn_ca_is_midway_scope(uuid,uuid,uuid,uuid,jsonb)=a5a8bb3048872ea4c8acf58f1f64390d
-- @replaces-md5: smarter_private.sp_counted_club_ids()=ac1b5a598a4b396cfe20fba64589b5ec
-- @replaces-md5: public.fn_ca_alarm_drill()=a3b31564bc4b8306d0f1053478170e7b
-- @replaces-md5: smarter_private.club_is_a_test(uuid)=none
-- @live-proof: md5(pg_get_functiondef('public.fn_ca_is_midway_scope(uuid,uuid,uuid,uuid,jsonb)'::regprocedure)) = '0351fdfac1f613c76cf535268c058b1a'
-- @live-proof: md5(pg_get_functiondef('smarter_private.sp_counted_club_ids()'::regprocedure)) = 'c3c03c1efa3f50884062da1e4cbd81c6'
-- @live-proof: md5(pg_get_functiondef('public.fn_ca_alarm_drill()'::regprocedure)) = '6aa7ddf171c47e931f479bfda43a3079'
-- @live-proof: NOT has_function_privilege('authenticated','smarter_private.club_is_a_test(uuid)','EXECUTE') AND NOT has_function_privilege('service_role','smarter_private.club_is_a_test(uuid)','EXECUTE')

BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

-- Whose club is it. A temporary owner is deleted when a release check ends, and then only the reserved
-- identity is left to say so; a club that cannot be found is not a test.
CREATE FUNCTION smarter_private.club_is_a_test(p_club_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE SECURITY DEFINER
SET search_path TO 'pg_catalog', 'pg_temp'
AS $$
  SELECT COALESCE((SELECT COALESCE(public.fn_ca_is_fixture_account(c.owner_id), false)
                          OR smarter_private.fn_accounting_party_is_certification_only('club', c.id)
                     FROM public.clubs c WHERE c.id = p_club_id), false)
$$;
REVOKE ALL ON FUNCTION smarter_private.club_is_a_test(uuid) FROM PUBLIC, anon, authenticated, service_role;
COMMENT ON FUNCTION smarter_private.club_is_a_test(uuid) IS
  'True when a club belongs to the release checks, by whose club it is and never by its name or a list.';

DO $pin$
BEGIN
  IF md5(pg_get_functiondef('public.fn_ca_is_midway_scope(uuid,uuid,uuid,uuid,jsonb)'::regprocedure)) IS DISTINCT FROM 'a5a8bb3048872ea4c8acf58f1f64390d' THEN
    RAISE EXCEPTION 'EVERY_CLUBS_FINDING: fn_ca_is_midway_scope is not the definition this was proved against';
  END IF;
END $pin$;

CREATE OR REPLACE FUNCTION public.fn_ca_is_midway_scope(p_union_id uuid DEFAULT NULL::uuid, p_club_id uuid DEFAULT NULL::uuid, p_table_id uuid DEFAULT NULL::uuid, p_tournament_id uuid DEFAULT NULL::uuid, p_metadata jsonb DEFAULT '{}'::jsonb)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  -- EVERY REAL CLUB (20270102132720). This used to name Midway Union and Deep Stack Society, and a finding
  -- about any other club was thrown away unread. A finding is left out only when every place it names is a
  -- test: a club or a union that belongs to the release checks. A finding that names no place is about the
  -- platform, and a place that cannot be found is never taken for a test.
  -- The name is from 2026-08-31, when Midway was the only union with findings.
  SELECT NOT COALESCE((
    SELECT bool_and(place.is_a_test) FROM (
      SELECT smarter_private.club_is_a_test(named.club_id) AS is_a_test FROM (
        SELECT p_club_id AS club_id WHERE p_club_id IS NOT NULL
        UNION ALL
        SELECT (SELECT t.club_id FROM public.tables t WHERE t.id = p_table_id) WHERE p_table_id IS NOT NULL
        UNION ALL
        SELECT (SELECT t.club_id FROM public.tournaments t WHERE t.id = p_tournament_id) WHERE p_tournament_id IS NOT NULL
        UNION ALL
        SELECT CASE WHEN pg_input_is_valid(p_metadata->>'club_id', 'uuid') THEN (p_metadata->>'club_id')::uuid END WHERE pg_input_is_valid(p_metadata->>'club_id', 'uuid')
      ) named
      UNION ALL
      SELECT COALESCE((SELECT public.fn_ca_is_fixture_account(u.owner_id) FROM public.unions u WHERE u.id = named.union_id), false) FROM (
        SELECT p_union_id AS union_id WHERE p_union_id IS NOT NULL
        UNION ALL
        SELECT CASE WHEN pg_input_is_valid(p_metadata->>'union_id', 'uuid') THEN (p_metadata->>'union_id')::uuid END WHERE pg_input_is_valid(p_metadata->>'union_id', 'uuid')
      ) named
    ) place), false);
$function$;

DO $pin$
BEGIN
  IF md5(pg_get_functiondef('public.fn_ca_is_midway_scope(uuid,uuid,uuid,uuid,jsonb)'::regprocedure)) IS DISTINCT FROM '0351fdfac1f613c76cf535268c058b1a' THEN
    RAISE EXCEPTION 'EVERY_CLUBS_FINDING: fn_ca_is_midway_scope post-image mismatch: %', md5(pg_get_functiondef('public.fn_ca_is_midway_scope(uuid,uuid,uuid,uuid,jsonb)'::regprocedure));
  END IF;
END $pin$;

DO $patch$
DECLARE
  c_fn constant regprocedure := 'smarter_private.sp_counted_club_ids()'::regprocedure;
  v_def text := pg_get_functiondef(c_fn);
  v_acl aclitem[] := (SELECT proacl FROM pg_proc WHERE oid = c_fn);
  r record;
BEGIN
  IF md5(v_def) IS DISTINCT FROM 'ac1b5a598a4b396cfe20fba64589b5ec' THEN
    RAISE EXCEPTION 'EVERY_CLUBS_FINDING: sp_counted_club_ids is not the definition this was proved against';
  END IF;
  FOR r IN SELECT * FROM (VALUES
    ($o0$WHERE NOT coalesce(public.fn_ca_is_fixture_account(c.owner_id), false)$o0$, $n0$WHERE NOT smarter_private.club_is_a_test(c.id)$n0$)
  ) AS x(was, now_is) LOOP
    IF (length(v_def) - length(replace(v_def, r.was, ''))) / length(r.was) <> 1 THEN
      RAISE EXCEPTION 'EVERY_CLUBS_FINDING: a part of sp_counted_club_ids did not match exactly once: %', left(r.was, 80);
    END IF;
    v_def := replace(v_def, r.was, r.now_is);
  END LOOP;
  EXECUTE v_def;
  IF (SELECT proacl FROM pg_proc WHERE oid = c_fn) IS DISTINCT FROM v_acl THEN
    RAISE EXCEPTION 'EVERY_CLUBS_FINDING: sp_counted_club_ids changed who may call it';
  END IF;
  IF md5(pg_get_functiondef(c_fn)) IS DISTINCT FROM 'c3c03c1efa3f50884062da1e4cbd81c6' THEN
    RAISE EXCEPTION 'EVERY_CLUBS_FINDING: sp_counted_club_ids post-image mismatch: %', md5(pg_get_functiondef(c_fn));
  END IF;
END $patch$;

DO $patch$
DECLARE
  c_fn constant regprocedure := 'public.fn_ca_alarm_drill()'::regprocedure;
  v_def text := pg_get_functiondef(c_fn);
  v_acl aclitem[] := (SELECT proacl FROM pg_proc WHERE oid = c_fn);
  c_was1 constant text := $w1$  c_other_club constant uuid := 'd08cf7f1-d50b-4e44-851c-8369ebbb706f';
$w1$;
  c_now1 constant text := $n1$  c_other_club constant uuid := 'd08cf7f1-d50b-4e44-851c-8369ebbb706f';
  -- Only a club of the release checks is left out now (20270102132720), so the probe below names one.
  c_test_club  constant uuid := (SELECT c.id FROM public.clubs c WHERE smarter_private.club_is_a_test(c.id) ORDER BY c.id LIMIT 1);
$n1$;
  c_was2 constant text := $w2$          NULL, NULL, 'ledger', 'drill', NULL, c_other_club);
$w2$;
  c_now2 constant text := $n2$          NULL, NULL, 'ledger', 'drill', NULL, COALESCE(c_test_club, c_other_club));
$n2$;
  c_was3 constant text := $w3$v_ok := v_n = 0;  -- the other-club raise must be filtered$w3$;
  c_now3 constant text := $n3$v_ok := v_n = 0;  -- the test-club raise must be filtered$n3$;
BEGIN
  IF md5(v_def) IS DISTINCT FROM 'a3b31564bc4b8306d0f1053478170e7b' THEN
    RAISE EXCEPTION 'EVERY_CLUBS_FINDING: fn_ca_alarm_drill is not the definition this was proved against';
  END IF;
  IF (length(v_def) - length(replace(v_def, c_was1, ''))) / length(c_was1) <> 1 THEN
    RAISE EXCEPTION 'EVERY_CLUBS_FINDING: part 1 did not match exactly once';
  END IF;
  v_def := replace(v_def, c_was1, c_now1);
  IF (length(v_def) - length(replace(v_def, c_was2, ''))) / length(c_was2) <> 1 THEN
    RAISE EXCEPTION 'EVERY_CLUBS_FINDING: part 2 did not match exactly once';
  END IF;
  v_def := replace(v_def, c_was2, c_now2);
  IF (length(v_def) - length(replace(v_def, c_was3, ''))) / length(c_was3) <> 1 THEN
    RAISE EXCEPTION 'EVERY_CLUBS_FINDING: part 3 did not match exactly once';
  END IF;
  v_def := replace(v_def, c_was3, c_now3);
  EXECUTE v_def;
  IF (SELECT proacl FROM pg_proc WHERE oid = c_fn) IS DISTINCT FROM v_acl THEN
    RAISE EXCEPTION 'EVERY_CLUBS_FINDING: fn_ca_alarm_drill changed who may call it';
  END IF;
  IF md5(pg_get_functiondef(c_fn)) IS DISTINCT FROM '6aa7ddf171c47e931f479bfda43a3079' THEN
    RAISE EXCEPTION 'EVERY_CLUBS_FINDING: fn_ca_alarm_drill post-image mismatch: %', md5(pg_get_functiondef(c_fn));
  END IF;
END $patch$;

-- As installed: the server alone may ask it.
REVOKE ALL ON FUNCTION public.fn_ca_is_midway_scope(uuid, uuid, uuid, uuid, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_is_midway_scope(uuid, uuid, uuid, uuid, jsonb) TO service_role;
COMMENT ON FUNCTION public.fn_ca_is_midway_scope(uuid, uuid, uuid, uuid, jsonb) IS
  'False only when every place a finding names belongs to the release checks. Every real club and union is in.';

-- The guard watch hears this change from the migration itself, so no notice is opened for it.
DO $declare$
BEGIN
  PERFORM public.fn_ca_declare_guard_redefinition('fn_ca_is_midway_scope', 'migration 20270102132720_a_money_finding_of_any_real_club_reaches_the_owner');
END $declare$;

-- @probe-exempt: public.fn_ca_alarm_drill takes minutes and raises real pages before it unwinds; its changed arm is run from the installed text by tests/a-money-finding-of-any-real-club-reaches-the-owner.pg.law.test.ts
-- @probe-for: smarter_private.club_is_a_test
-- @probe-for: public.fn_ca_is_midway_scope
-- @probe-for: smarter_private.sp_counted_club_ids
DO $probe$
BEGIN
  IF smarter_private.club_is_a_test(gen_random_uuid()) OR smarter_private.club_is_a_test(NULL) THEN
    RAISE EXCEPTION 'EVERY_CLUBS_FINDING: a club nobody can find was taken for a test';
  END IF;
  IF NOT public.fn_ca_is_midway_scope() OR NOT public.fn_ca_is_midway_scope(p_club_id => gen_random_uuid())
     OR NOT public.fn_ca_is_midway_scope(p_table_id => gen_random_uuid(), p_metadata => '{"club_id": "not an id"}') THEN
    RAISE EXCEPTION 'EVERY_CLUBS_FINDING: a finding would still be dropped';
  END IF;
  IF EXISTS (SELECT 1 FROM public.clubs c WHERE public.fn_ca_is_midway_scope(NULL, c.id) = smarter_private.club_is_a_test(c.id)) THEN
    RAISE EXCEPTION 'EVERY_CLUBS_FINDING: a club is neither in nor a test';
  END IF;
  IF EXISTS (SELECT 1 FROM public.clubs c WHERE c.id = ANY (smarter_private.sp_counted_club_ids()) AND smarter_private.club_is_a_test(c.id)
              AND NOT EXISTS (SELECT 1 FROM public.unions u WHERE u.id = c.id)) THEN
    RAISE EXCEPTION 'EVERY_CLUBS_FINDING: a test club is still counted';
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;
