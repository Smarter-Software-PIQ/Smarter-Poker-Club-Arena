-- A withdrawal closes admission. It does not invalidate a previously accepted
-- tournament's custody agreement. Never derive this authority from a parent
-- tournament, an unsealed request, a current switch or a player's mutable stack.
-- Does not change readiness. No data backfill, table DDL or new browser grants.
-- @live-proof: (SELECT has_function_privilege('service_role','public.fn_can_continue_multi_day(uuid)','EXECUTE') AND NOT has_function_privilege('authenticated','public.fn_can_continue_multi_day(uuid)','EXECUTE') AND NOT has_function_privilege('anon','public.fn_can_continue_multi_day(uuid)','EXECUTE') AND NOT public.fn_can_continue_multi_day(NULL))
-- @live-proof: (SELECT count(*) = 7 FROM pg_catalog.pg_proc WHERE pronamespace='public'::regnamespace AND proname IN ('fn_begin_stage_end','fn_bag_tournament_stage','fn_reschedule_tournament_stage','fn_begin_stage_resume','fn_seat_stage_entitlement','fn_complete_stage_resume','fn_operator_reschedule_stage') AND prosecdef AND prosrc LIKE '%public.fn_can_continue_multi_day(p_tournament_id)%')
-- @live-proof: (SELECT prosrc LIKE '%LEFT JOIN LATERAL%LIMIT 1) w ON true%w.written IS DISTINCT FROM s.stack%' FROM pg_catalog.pg_proc WHERE oid='public.fn_bag_tournament_stage(uuid,uuid,integer,jsonb)'::regprocedure)
-- @live-proof: (SELECT count(*) = 2 AND bool_or(prosrc LIKE '%acceptance_version_missing%') FROM pg_catalog.pg_proc WHERE pronamespace='public'::regnamespace AND proname IN ('fn_seal_tournament_stage_plan','fn_operator_seal_stage_plan') AND prosrc LIKE '%IF NOT public.fn_capability_available(%' AND prosrc NOT LIKE '%fn_can_continue_multi_day%')

-- @live-proof: (SELECT prosrc LIKE '%IF v_existed AND v_sealed%capability_unavailable%p.plan = p_plan%r.receipt = v_created%' FROM pg_catalog.pg_proc WHERE oid='public.fn_create_staged_tournament_request(uuid,jsonb,uuid,uuid,jsonb)'::regprocedure)
-- @live-proof: (SELECT prosrc LIKE '%fn_can_create_games(v_t.club_id, v_uid)%original_start_utc%v_plan.plan%' FROM pg_catalog.pg_proc WHERE oid='public.fn_tournament_stage_view(uuid)'::regprocedure)

BEGIN;
SET LOCAL lock_timeout = '1s';
SET LOCAL statement_timeout = '5s';

CREATE FUNCTION public.fn_can_continue_multi_day(p_tournament_id uuid)
RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $body$
  SELECT EXISTS (
    SELECT 1
      FROM public.tournament_stage_plans p
      JOIN public.tournaments t ON t.id = p.tournament_id
      JOIN public.accepted_event_operations a ON a.event_kind = 'tournament' AND a.event_id = t.id
      JOIN public.tournament_stage_transitions s
        ON s.tournament_id = t.id AND s.kind = 'seal' AND s.stage_no = 1
       AND s.idempotency_key = 'seal:' || t.id::text AND s.facts ->> 'plan_hash' = p.plan_hash
     WHERE p.tournament_id = p_tournament_id
       AND p.capability_id = 'tournament.multi_day.single_flight'
       AND p.rule_version = 'multi-day-v1'
       AND p.plan_hash = md5(p.plan::text)
       AND a.capability_versions ->> p.capability_id = p.rule_version
       AND a.club_id IS NOT DISTINCT FROM t.club_id
       AND a.union_id IS NOT DISTINCT FROM t.union_id
       AND a.parent_event_id IS NOT DISTINCT FROM t.parent_tournament_id
       AND a.continuation = 'through_conclusion' AND a.concluded_at IS NULL
       AND t.status NOT IN ('COMPLETED','CANCELLED')
  );
$body$;

REVOKE ALL ON FUNCTION public.fn_can_continue_multi_day(uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.fn_can_continue_multi_day(uuid) TO service_role;

-- Preserve every receipt, lock, freeze, settlement, roster, lease, permission
-- and conservation check. Pin complete source including 20261012061427's SQLSTATE
-- corrections. Abort rather than modifying any function that has since drifted.
DO $install$
DECLARE
  r record;
  definition text;
  gate constant text := $gate$IF NOT public.fn_capability_available('tournament.multi_day.single_flight') THEN$gate$;
  continuation constant text := $gate$IF NOT public.fn_capability_available('tournament.multi_day.single_flight')
     AND NOT public.fn_can_continue_multi_day(p_tournament_id) THEN$gate$;
BEGIN
  FOR r IN SELECT * FROM (VALUES
      ('public.fn_seal_tournament_stage_plan(uuid,jsonb)', '7d41b8e3b192cf4d9ec4f13ed34a72f1'),
      ('public.fn_begin_stage_end(uuid,uuid,integer,integer)', 'd5044fdc7a362a130bac4df2a54e83aa'),
      ('public.fn_bag_tournament_stage(uuid,uuid,integer,jsonb)', 'af9e6505c3d5d693034931d6740ea7a2'),
      ('public.fn_reschedule_tournament_stage(uuid,integer,timestamptz,bigint,text)', '5f9c291915e42686678b1998ef448e86'),
      ('public.fn_begin_stage_resume(uuid,integer,uuid,bigint,uuid,jsonb)', '3e6dd1e3bdbe313d568fe8e33fbc296b'),
      ('public.fn_seat_stage_entitlement(uuid,uuid,uuid,uuid,uuid,integer)', '0aa25a10d5c38f8ae8f864a4610d2a3f'),
      ('public.fn_complete_stage_resume(uuid,uuid,uuid)', '2bee1358debf82a4a40f92b26a1b33ad'),
      ('public.fn_operator_reschedule_stage(uuid,integer,timestamptz,bigint,text)', '30d6df6f3ed0d8ccdc8f888e358ab360')
    ) AS inputs(signature, expected)
  LOOP
    SELECT pg_get_functiondef(p.oid) INTO definition FROM pg_catalog.pg_proc p
     WHERE p.oid = r.signature::regprocedure AND p.prosecdef AND md5(p.prosrc) = r.expected;
    IF NOT FOUND OR position(gate IN definition) = 0 THEN
      RAISE EXCEPTION 'STAGE_SOURCE_CHANGED: %', r.signature;
    END IF;

    IF r.signature LIKE 'public.fn_seal_tournament_stage_plan(%' THEN
      -- Serialize final admission against readiness withdrawal. Never grant a
      -- plan whose original acceptance cannot support its eventual continuation.
      definition := replace(definition, 'IF v_t.status NOT IN', $admit$PERFORM 1 FROM public.platform_capabilities c
    WHERE c.capability_id = 'tournament.multi_day.single_flight'
      AND c.readiness IN ('deployed','production_verified') AND c.rule_version = 'multi-day-v1'
    FOR SHARE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'capability_unavailable');
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.accepted_event_operations a
     WHERE a.event_kind = 'tournament' AND a.event_id = p_tournament_id
       AND a.club_id IS NOT DISTINCT FROM v_t.club_id
       AND a.union_id IS NOT DISTINCT FROM v_t.union_id
       AND a.parent_event_id IS NOT DISTINCT FROM v_t.parent_tournament_id
       AND a.continuation = 'through_conclusion' AND a.concluded_at IS NULL
       AND a.capability_versions ->> 'tournament.multi_day.single_flight' = 'multi-day-v1'
  ) THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'acceptance_version_missing');
  END IF;

  IF v_t.status NOT IN$admit$);
    ELSIF r.signature LIKE 'public.fn_operator_reschedule_stage(%' THEN
      -- Do not disclose the existence of a sealed event to non-operators
      -- through the reason code when admission is closed.
      definition := replace(definition, gate, $operator$IF NOT public.fn_capability_available('tournament.multi_day.single_flight')
     AND NOT EXISTS (
       SELECT 1 FROM public.tournaments t WHERE t.id = p_tournament_id
         AND t.club_id IS NOT NULL AND public.fn_can_create_games(t.club_id, v_uid)
         AND public.fn_can_continue_multi_day(p_tournament_id)
     ) THEN$operator$);
    ELSE
      definition := replace(definition, gate, continuation);
    END IF;

    IF r.signature LIKE 'public.fn_bag_tournament_stage(%' THEN
      -- The old CROSS JOIN dropped a seat with no accepted hand from the
      -- mismatch set. Retain it with NULL evidence so IS DISTINCT FROM refuses.
      definition := replace(definition, 'CROSS JOIN LATERAL (', 'LEFT JOIN LATERAL (');
      definition := replace(definition, 'LIMIT 1) w', 'LIMIT 1) w ON true');
    END IF;
    EXECUTE definition;
  END LOOP;
END
$install$;

-- The creation adapter already serializes requests, revalidates the subject,
-- session, club and payload (including the whole plan), and verifies the
-- tournament still exists in that club. On withdrawal, a lost acknowledgement
-- may read the matching sealed receipt, never attempt a second admission.
DO $receipt$
DECLARE
  definition text;
  original constant text := 'v_sealed:=public.fn_operator_seal_stage_plan(v_id,p_plan);';
BEGIN
  SELECT pg_get_functiondef(p.oid) INTO definition FROM pg_catalog.pg_proc p
   WHERE p.oid = 'public.fn_create_staged_tournament_request(uuid,jsonb,uuid,uuid,jsonb)'::regprocedure
     AND p.prosecdef AND md5(p.prosrc) = 'f78e6c61b54039125982bc3facf698a6';
  IF NOT FOUND OR position(original IN definition) = 0 THEN
    RAISE EXCEPTION 'STAGED_REQUEST_SOURCE_CHANGED';
  END IF;
  EXECUTE replace(definition, original, original || $replay$
    -- A receipt is historical evidence, not permission to advance an event.
    -- Its original plan remains provable after a reschedule or conclusion.
    IF v_existed AND v_sealed->>'reason' = 'capability_unavailable' THEN
      v_sealed := COALESCE((
        SELECT jsonb_build_object('ok', true, 'replay', true, 'tournament_id', p.tournament_id,
                                  'plan_hash', p.plan_hash, 'stage_count', p.stage_count)
          FROM public.tournament_stage_plans p
          JOIN smarter_private.tournament_create_receipts r ON r.tournament_id = p.tournament_id
          JOIN public.tournaments t ON t.id = p.tournament_id
          JOIN public.accepted_event_operations a ON a.event_kind = 'tournament' AND a.event_id = t.id
          JOIN public.tournament_stage_transitions s
            ON s.tournament_id = t.id AND s.kind = 'seal' AND s.stage_no = 1
           AND s.idempotency_key = 'seal:' || t.id::text AND s.facts ->> 'plan_hash' = p.plan_hash
         WHERE p.tournament_id = v_id AND p.plan = p_plan
           AND p.capability_id = 'tournament.multi_day.single_flight' AND p.rule_version = 'multi-day-v1'
           AND a.capability_versions ->> p.capability_id = p.rule_version
           AND a.club_id = p_club_id AND t.club_id = p_club_id
           AND a.union_id IS NOT DISTINCT FROM t.union_id
           AND a.parent_event_id IS NOT DISTINCT FROM t.parent_tournament_id
           AND r.request_id = p_request_id AND r.actor_id = v_uid AND r.club_id = p_club_id
           AND r.payload = (p_config || jsonb_build_object('stagePlan', p_plan))
           AND r.receipt = v_created
      ), v_sealed);
    END IF;$replay$);
END
$receipt$;

-- A reschedule changes the live start, not the operator's original creation
-- receipt. Only a signed-in, authorized creator reading this event can compare
-- against that original value. Never return the private plan document.
DO $view$
DECLARE
  definition text;
BEGIN
  SELECT pg_get_functiondef(p.oid) INTO definition FROM pg_catalog.pg_proc p
   WHERE p.oid = 'public.fn_tournament_stage_view(uuid)'::regprocedure
     AND p.prosecdef AND md5(p.prosrc) = 'ed36a480e0dd88ca96c0a512725feef0';
  IF NOT FOUND THEN RAISE EXCEPTION 'STAGE_VIEW_SOURCE_CHANGED'; END IF;
  definition := replace(definition, 'v_stages jsonb;', 'v_stages jsonb; v_creator boolean;');
  definition := replace(definition, 'SELECT jsonb_agg(jsonb_build_object(
           ''stage_no'', s.stage_no,', $read$v_creator := v_t.club_id IS NOT NULL AND public.fn_can_create_games(v_t.club_id, v_uid);
  SELECT jsonb_agg(jsonb_build_object(
           'stage_no', s.stage_no,
           'original_start_utc', CASE WHEN v_creator THEN
             v_plan.plan -> 'stages' -> (s.stage_no - 1) ->> 'scheduled_start_utc' END,$read$);
  EXECUTE definition;
END
$view$;

-- @probe-for: public.fn_tournament_stage_view
DO $probe$
BEGIN
  PERFORM set_config('request.jwt.claims', '{}', true);
  PERFORM set_config('request.jwt.claim.sub', '', true);
  IF (public.fn_tournament_stage_view(NULL) ->> 'reason') IS DISTINCT FROM 'not_authenticated' THEN
    RAISE EXCEPTION 'Unauthenticated stage view accepted';
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END
$probe$;

-- @probe-for: public.fn_create_staged_tournament_request
DO $probe$
BEGIN
  IF (public.fn_create_staged_tournament_request(NULL, NULL, NULL, NULL, NULL) ->> 'error')
     IS DISTINCT FROM 'not_authenticated' THEN
    RAISE EXCEPTION 'Missing staged request identity accepted';
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END
$probe$;

-- @probe-for: public.fn_can_continue_multi_day
DO $probe$
BEGIN
  IF public.fn_can_continue_multi_day(gen_random_uuid()) IS DISTINCT FROM false THEN
    RAISE EXCEPTION 'Unexpected custody for unknown tournament';
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END
$probe$;

-- Call each rewritten function on the refusal path. NULL identifiers cannot
-- reach an event or take a settlement lock, even after admission reopens.
-- @probe-for: public.fn_seal_tournament_stage_plan
DO $probe$
BEGIN
  IF (public.fn_seal_tournament_stage_plan(NULL, NULL) -> 'ok') IS DISTINCT FROM 'false'::jsonb THEN
    RAISE EXCEPTION 'fn_seal_tournament_stage_plan accepted NULL';
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END
$probe$;

-- @probe-for: public.fn_begin_stage_end
DO $probe$
BEGIN
  IF (public.fn_begin_stage_end(NULL, NULL, NULL, NULL) -> 'ok') IS DISTINCT FROM 'false'::jsonb THEN
    RAISE EXCEPTION 'fn_begin_stage_end accepted NULL';
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END
$probe$;

-- @probe-for: public.fn_bag_tournament_stage
DO $probe$
BEGIN
  IF (public.fn_bag_tournament_stage(NULL, NULL, NULL, NULL) -> 'ok') IS DISTINCT FROM 'false'::jsonb THEN
    RAISE EXCEPTION 'fn_bag_tournament_stage accepted NULL';
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END
$probe$;

-- @probe-for: public.fn_reschedule_tournament_stage
DO $probe$
BEGIN
  IF (public.fn_reschedule_tournament_stage(NULL, NULL, NULL, NULL, NULL) -> 'ok') IS DISTINCT FROM 'false'::jsonb THEN
    RAISE EXCEPTION 'fn_reschedule_tournament_stage accepted NULL';
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END
$probe$;

-- @probe-for: public.fn_begin_stage_resume
DO $probe$
BEGIN
  IF (public.fn_begin_stage_resume(NULL, NULL, NULL, NULL, NULL, NULL) -> 'ok') IS DISTINCT FROM 'false'::jsonb THEN
    RAISE EXCEPTION 'fn_begin_stage_resume accepted NULL';
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END
$probe$;

-- @probe-for: public.fn_seat_stage_entitlement
DO $probe$
BEGIN
  IF (public.fn_seat_stage_entitlement(NULL, NULL, NULL, NULL, NULL, NULL) -> 'ok') IS DISTINCT FROM 'false'::jsonb THEN
    RAISE EXCEPTION 'fn_seat_stage_entitlement accepted NULL';
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END
$probe$;

-- @probe-for: public.fn_complete_stage_resume
DO $probe$
BEGIN
  IF (public.fn_complete_stage_resume(NULL, NULL, NULL) -> 'ok') IS DISTINCT FROM 'false'::jsonb THEN
    RAISE EXCEPTION 'fn_complete_stage_resume accepted NULL';
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END
$probe$;

-- @probe-for: public.fn_operator_reschedule_stage
DO $probe$
BEGIN
  PERFORM set_config('request.jwt.claims', '{}', true);
  PERFORM set_config('request.jwt.claim.sub', '', true);
  BEGIN
    PERFORM public.fn_operator_reschedule_stage(NULL, NULL, NULL, NULL, NULL);
    RAISE EXCEPTION 'Unauthenticated stage reschedule accepted';
  EXCEPTION WHEN SQLSTATE '28000' THEN
    IF SQLERRM <> 'Authentication required' THEN RAISE; END IF;
  END;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END
$probe$;
COMMIT;
