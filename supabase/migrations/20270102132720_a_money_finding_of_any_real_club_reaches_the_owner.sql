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
-- @live-proof: md5(pg_get_functiondef('public.fn_ca_is_midway_scope(uuid,uuid,uuid,uuid,jsonb)'::regprocedure)) = 'ffa43fab325d5564417d54137aea6d21'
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

DO $patch$
DECLARE
  c_fn constant regprocedure := 'public.fn_ca_is_midway_scope(uuid,uuid,uuid,uuid,jsonb)'::regprocedure;
  v_def text := pg_get_functiondef(c_fn);
  v_acl aclitem[] := (SELECT proacl FROM pg_proc WHERE oid = c_fn);
  r record;
BEGIN
  IF md5(v_def) IS DISTINCT FROM 'a5a8bb3048872ea4c8acf58f1f64390d' THEN
    RAISE EXCEPTION 'EVERY_CLUBS_FINDING: fn_ca_is_midway_scope is not the definition this was proved against';
  END IF;
  FOR r IN SELECT * FROM (VALUES
    ($o0$
  SELECT COALESCE((
    -- THE FOUR ESTATES (Dan, 2026-09-03): Midway Union with Club JAQK and
    -- SHARK CLUB inside it, and Deep Stack Society standing alone. Until
    -- chip standard Phase 4.3 (2026-09-04) this scope was Midway only, so an
    -- incident about Deep Stack Society's money - its jackpot reserve running
    -- dry, a payout that could not reconcile - was dropped before it was
    -- filed. Deep Stack is an estate; its incidents file.
    -- platform-substrate incidents: no entity dimension anywhere = global
    -- checks (supply, suspense, guards, crons, diamonds) that protect every
    -- union including Midway. These always file.
    (p_union_id IS NULL AND p_club_id IS NULL AND p_table_id IS NULL
     AND p_tournament_id IS NULL
     AND COALESCE(p_metadata->>'union_id','') = ''
     AND COALESCE(p_metadata->>'club_id','') = '')
    OR p_union_id = 'fade0000-0000-0000-0000-000000000001'::uuid
    OR p_club_id IN ('fade0000-0000-0000-0000-000000000001'::uuid, '2a1132b9-5ba2-42e6-9f01-30a7fcffebe3'::uuid)
    OR EXISTS (
      SELECT 1 FROM public.clubs c
       WHERE c.id = p_club_id
         AND c.union_id = 'fade0000-0000-0000-0000-000000000001'::uuid
    )
    OR EXISTS (
      SELECT 1 FROM public.union_clubs uc
       WHERE uc.club_id = p_club_id
         AND uc.union_id = 'fade0000-0000-0000-0000-000000000001'::uuid
    )
    OR EXISTS (
      SELECT 1 FROM public.tables t
      JOIN public.clubs c ON c.id = t.club_id
       WHERE t.id = p_table_id
         AND (
           c.id IN ('fade0000-0000-0000-0000-000000000001'::uuid, '2a1132b9-5ba2-42e6-9f01-30a7fcffebe3'::uuid)
           OR c.union_id = 'fade0000-0000-0000-0000-000000000001'::uuid
           OR EXISTS (
             SELECT 1 FROM public.union_clubs uc
              WHERE uc.club_id = c.id
                AND uc.union_id = 'fade0000-0000-0000-0000-000000000001'::uuid
           )
         )
    )
    OR EXISTS (
      SELECT 1 FROM public.tournaments t
      JOIN public.clubs c ON c.id = t.club_id
       WHERE t.id = p_tournament_id
         AND (
           c.id IN ('fade0000-0000-0000-0000-000000000001'::uuid, '2a1132b9-5ba2-42e6-9f01-30a7fcffebe3'::uuid)
           OR c.union_id = 'fade0000-0000-0000-0000-000000000001'::uuid
           OR EXISTS (
             SELECT 1 FROM public.union_clubs uc
              WHERE uc.club_id = c.id
                AND uc.union_id = 'fade0000-0000-0000-0000-000000000001'::uuid
           )
         )
    )
    OR COALESCE(p_metadata->>'union_id', '') = 'fade0000-0000-0000-0000-000000000001'
    OR EXISTS (
      SELECT 1 FROM public.clubs c
       WHERE c.id::text = COALESCE(p_metadata->>'club_id', '')
         AND (
           c.id IN ('fade0000-0000-0000-0000-000000000001'::uuid, '2a1132b9-5ba2-42e6-9f01-30a7fcffebe3'::uuid)
           OR c.union_id = 'fade0000-0000-0000-0000-000000000001'::uuid
           OR EXISTS (
             SELECT 1 FROM public.union_clubs uc
              WHERE uc.club_id = c.id
                AND uc.union_id = 'fade0000-0000-0000-0000-000000000001'::uuid
           )
         )
    )), false);
$o0$, $n0$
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
        SELECT (p_metadata->>'club_id')::uuid WHERE pg_input_is_valid(NULLIF(p_metadata->>'club_id', ''), 'uuid')
      ) named
      UNION ALL
      SELECT COALESCE((SELECT public.fn_ca_is_fixture_account(u.owner_id) FROM public.unions u WHERE u.id = named.union_id), false) FROM (
        SELECT p_union_id AS union_id WHERE p_union_id IS NOT NULL
        UNION ALL
        SELECT (p_metadata->>'union_id')::uuid WHERE pg_input_is_valid(NULLIF(p_metadata->>'union_id', ''), 'uuid')
      ) named
    ) place), false);
$n0$)
  ) AS x(was, now_is) LOOP
    IF (length(v_def) - length(replace(v_def, r.was, ''))) / length(r.was) <> 1 THEN
      RAISE EXCEPTION 'EVERY_CLUBS_FINDING: a part of fn_ca_is_midway_scope did not match exactly once: %', left(r.was, 80);
    END IF;
    v_def := replace(v_def, r.was, r.now_is);
  END LOOP;
  EXECUTE v_def;
  IF (SELECT proacl FROM pg_proc WHERE oid = c_fn) IS DISTINCT FROM v_acl THEN
    RAISE EXCEPTION 'EVERY_CLUBS_FINDING: fn_ca_is_midway_scope changed who may call it';
  END IF;
  IF md5(pg_get_functiondef(c_fn)) IS DISTINCT FROM 'ffa43fab325d5564417d54137aea6d21' THEN
    RAISE EXCEPTION 'EVERY_CLUBS_FINDING: fn_ca_is_midway_scope post-image mismatch: %', md5(pg_get_functiondef(c_fn));
  END IF;
END $patch$;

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
    ($o1$WHERE NOT coalesce(public.fn_ca_is_fixture_account(c.owner_id), false)$o1$, $n1$WHERE NOT smarter_private.club_is_a_test(c.id)$n1$)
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
  r record;
BEGIN
  IF md5(v_def) IS DISTINCT FROM 'a3b31564bc4b8306d0f1053478170e7b' THEN
    RAISE EXCEPTION 'EVERY_CLUBS_FINDING: fn_ca_alarm_drill is not the definition this was proved against';
  END IF;
  FOR r IN SELECT * FROM (VALUES
    ($o2$  c_other_club constant uuid := 'd08cf7f1-d50b-4e44-851c-8369ebbb706f';
$o2$, $n2$  c_other_club constant uuid := 'd08cf7f1-d50b-4e44-851c-8369ebbb706f';
  -- Only a club of the release checks is left out now (20270102132720), so the probe below names one.
  c_test_club  constant uuid := (SELECT c.id FROM public.clubs c WHERE smarter_private.club_is_a_test(c.id) ORDER BY c.id LIMIT 1);
$n2$),
    ($o3$          NULL, NULL, 'ledger', 'drill', NULL, c_other_club);
$o3$, $n3$          NULL, NULL, 'ledger', 'drill', NULL, COALESCE(c_test_club, c_other_club));
$n3$),
    ($o4$v_ok := v_n = 0;  -- the other-club raise must be filtered$o4$, $n4$v_ok := v_n = 0;  -- the test-club raise must be filtered$n4$)
  ) AS x(was, now_is) LOOP
    IF (length(v_def) - length(replace(v_def, r.was, ''))) / length(r.was) <> 1 THEN
      RAISE EXCEPTION 'EVERY_CLUBS_FINDING: a part of fn_ca_alarm_drill did not match exactly once: %', left(r.was, 80);
    END IF;
    v_def := replace(v_def, r.was, r.now_is);
  END LOOP;
  EXECUTE v_def;
  IF (SELECT proacl FROM pg_proc WHERE oid = c_fn) IS DISTINCT FROM v_acl THEN
    RAISE EXCEPTION 'EVERY_CLUBS_FINDING: fn_ca_alarm_drill changed who may call it';
  END IF;
  IF md5(pg_get_functiondef(c_fn)) IS DISTINCT FROM '6aa7ddf171c47e931f479bfda43a3079' THEN
    RAISE EXCEPTION 'EVERY_CLUBS_FINDING: fn_ca_alarm_drill post-image mismatch: %', md5(pg_get_functiondef(c_fn));
  END IF;
END $patch$;

COMMENT ON FUNCTION public.fn_ca_is_midway_scope(uuid, uuid, uuid, uuid, jsonb) IS
  'False only when every place a finding names belongs to the release checks. Every real club and union is in.';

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
