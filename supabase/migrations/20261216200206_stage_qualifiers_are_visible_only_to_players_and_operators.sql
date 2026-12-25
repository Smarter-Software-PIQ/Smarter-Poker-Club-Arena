-- Stage view intentionally shows only ten chip leaders. A full qualification
-- list is a separate event-scoped read, never a leaderboard. Verify each seat
-- right against the committed bag before disclosing even a display name.
-- Neither the read nor a later capability withdrawal creates or removes rights.
-- @live-proof: (SELECT p.prosecdef AND p.provolatile='s' AND has_function_privilege('authenticated',p.oid,'EXECUTE') AND NOT has_function_privilege('anon',p.oid,'EXECUTE') AND NOT has_function_privilege('service_role',p.oid,'EXECUTE') AND p.prosrc LIKE '%fn_poker_can_read_games%tournament_qualification_entitlements%' FROM pg_proc p WHERE p.oid='public.fn_tournament_stage_qualifiers(uuid,integer,integer)'::regprocedure)
BEGIN;
SET LOCAL lock_timeout='1s';
SET LOCAL statement_timeout='5s';
CREATE FUNCTION public.fn_tournament_stage_qualifiers(p_tournament_id uuid,p_stage_no integer,p_offset integer DEFAULT 0)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $fn$
DECLARE
  actor uuid:=auth.uid();
  total bigint;
  names jsonb;
  expected text;
BEGIN
  IF actor IS NULL OR public.fn_caller_session_is_live() IS NOT TRUE THEN
    RETURN jsonb_build_object('ok',false,'reason','not_authenticated');
  END IF;
  IF p_tournament_id IS NULL OR p_stage_no IS NULL OR p_stage_no NOT BETWEEN 1 AND 13
      OR p_offset IS NULL OR p_offset<0 THEN
    RETURN jsonb_build_object('ok',false,'reason','invalid_request');
  END IF;
  -- Keep stage-view visibility as the outer bound. A public event, a known
  -- id, or a registration in another tournament is not a participant grant.
  IF NOT EXISTS (
    SELECT 1 FROM public.tournaments t WHERE t.id=p_tournament_id
      AND ((t.club_id IS NULL AND t.union_id IS NULL)
        OR public.fn_poker_can_read_games(COALESCE(t.union_id,t.club_id)) IS TRUE)
      AND ((t.club_id IS NOT NULL AND public.fn_can_create_games(t.club_id,actor) IS TRUE)
        OR EXISTS (SELECT 1 FROM public.tournament_players p
           WHERE p.tournament_id=t.id AND p.user_id=actor AND p.status::text IN ('playing','eliminated','winner')))
  ) THEN
    RETURN jsonb_build_object('ok',false,'reason','tournament_not_found');
  END IF;

  -- Read the historical qualification, including consumed seats. Do not
  -- infer a seat right from an active registration or an unfinished stage.
  WITH qualified AS MATERIALIZED (
    SELECT b.id,COALESCE(NULLIF(btrim(p.username),''),'Player') AS label,b.user_id=actor AS mine,r.facts->>'players' AS players
      FROM public.tournament_stage_plans plan
      JOIN public.tournament_stage_bags b ON b.tournament_id=plan.tournament_id
      JOIN public.tournament_stage_transitions r ON r.id=b.bag_id AND r.kind='bag'
        AND r.tournament_id=b.tournament_id AND r.stage_no=b.stage_no
        AND r.idempotency_key='bag:'||b.tournament_id::text||':'||b.stage_no::text
        AND r.facts->>'next_stage_no'=(b.stage_no+1)::text
      JOIN public.tournament_qualification_entitlements q ON q.source_bag_row_id=b.id
        AND q.tournament_id=b.tournament_id AND q.source_stage_no=b.stage_no
        AND q.target_stage_no=b.stage_no+1 AND q.source_registration_id=b.registration_id
        AND q.user_id=b.user_id AND q.stack=b.stack AND q.state IN ('active','consumed')
      JOIN public.tournament_players p ON p.tournament_id=b.tournament_id
        AND p.user_id=b.user_id AND p.id=b.registration_id
     WHERE plan.capability_id='tournament.multi_day.single_flight' AND plan.rule_version='multi-day-v1'
       AND b.tournament_id=p_tournament_id AND b.stage_no=p_stage_no
  )
  SELECT count(*),min(players),
    (SELECT jsonb_agg(jsonb_build_object('display_name',label,'is_self',mine) ORDER BY label COLLATE "C",id)
       FROM (SELECT id,label,mine FROM qualified ORDER BY label COLLATE "C",id LIMIT 50 OFFSET p_offset) page)
    INTO total,expected,names FROM qualified;
  IF total=0 OR expected IS DISTINCT FROM total::text THEN
    RETURN jsonb_build_object('ok',false,'reason','qualification_unavailable');
  END IF;
  RETURN jsonb_build_object('ok',true,'tournament_id',p_tournament_id,'stage_no',p_stage_no,
    'target_stage_no',p_stage_no+1,'total',total,'offset',p_offset,'qualifiers',COALESCE(names,'[]'::jsonb));
END $fn$;
REVOKE ALL ON FUNCTION public.fn_tournament_stage_qualifiers(uuid,integer,integer) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.fn_tournament_stage_qualifiers(uuid,integer,integer) TO authenticated;
-- @probe-for: public.fn_tournament_stage_qualifiers
DO $probe$
BEGIN
  IF public.fn_tournament_stage_qualifiers(NULL,1)->>'reason' IS DISTINCT FROM 'not_authenticated' THEN
    RAISE EXCEPTION 'anonymous qualifier lookup accepted';
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN IF SQLERRM<>'probe-unwind' THEN RAISE; END IF;
END $probe$;
COMMIT;
