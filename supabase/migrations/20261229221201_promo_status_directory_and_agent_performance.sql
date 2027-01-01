-- Read-only. The roster requests flags for known visible members; staff can
-- also page through the same facts for the club report. No write on play.
-- @live-proof: to_regprocedure('public.fn_ca_promo_status_directory(uuid,uuid[],uuid)') IS NOT NULL AND has_function_privilege('authenticated','public.fn_ca_promo_status_directory(uuid,uuid[],uuid)','execute') AND NOT has_function_privilege('anon','public.fn_ca_promo_status_directory(uuid,uuid[],uuid)','execute')
BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

CREATE FUNCTION public.fn_ca_promo_status_directory(p_club_id uuid, p_user_ids uuid[], p_after uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
DECLARE
  dashboard boolean := p_user_ids IS NULL;
  results jsonb := '[]'::jsonb;
  as_of timestamptz := statement_timestamp();
  ids uuid[];
  member_id uuid;
  status_row jsonb;
  agent uuid;
  flags jsonb;
  remaining_fees numeric;
  target numeric;
  freed numeric;
  returned numeric;
  principal numeric;
  expiry timestamptz;
  denied constant jsonb := '{"success":false,"error":"Promo Directory Unavailable"}'::jsonb;
BEGIN
  IF auth.uid() IS NULL OR p_club_id IS NULL OR public.fn_caller_session_is_live() IS NOT TRUE
    OR (NULLIF(current_setting('request.headers',true),'')::jsonb->>'x-ca-promo-request') IS DISTINCT FROM 'explicit'
    OR (dashboard AND public.fn_ca_is_club_staff(p_club_id,auth.uid()) IS NOT TRUE)
    OR (NOT dashboard AND (cardinality(p_user_ids) NOT BETWEEN 1 AND 20 OR p_after IS NOT NULL))
  THEN RETURN denied; END IF;

  IF dashboard THEN
    -- The extra id proves another page exists without a separate count.
    SELECT ARRAY(
      SELECT DISTINCT g.user_id FROM public.ca_promo_play_through_grants g
      JOIN public.club_members m ON m.club_id=g.club_id AND m.user_id=g.user_id
      JOIN public.profiles p ON p.id=m.user_id
      WHERE g.club_id=p_club_id AND (p_after IS NULL OR g.user_id>p_after)
        AND COALESCE(m.status,'active') IN ('active','approved') AND COALESCE(m.is_active,true)
        AND p.is_horse IS NOT TRUE AND p.status IS DISTINCT FROM 'deleted'
      ORDER BY g.user_id LIMIT 21
    ) INTO ids;
  ELSE
    SELECT ARRAY(SELECT DISTINCT unnest(p_user_ids)) INTO ids;
  END IF;

  FOREACH member_id IN ARRAY ids[1:20] LOOP
    IF COALESCE(public.ca_club_roster_access(p_club_id,member_id),'none') NOT IN ('staff','downline')
      OR NOT EXISTS (SELECT 1 FROM public.club_members m
                       WHERE m.club_id=p_club_id AND m.user_id=member_id AND COALESCE(m.is_active,true))
    THEN
      IF dashboard THEN RETURN denied; END IF;
      CONTINUE;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM public.ca_promo_play_through_grants g
                   WHERE g.club_id=p_club_id AND g.user_id=member_id) THEN CONTINUE; END IF;
    status_row := public.fn_ca_member_promo_status(p_club_id,member_id);
    IF (status_row->>'success') IS DISTINCT FROM 'true' THEN RETURN denied; END IF;
    IF (status_row->>'verified') IS DISTINCT FROM 'true' THEN
      results := results || jsonb_build_array(jsonb_build_object('id',member_id,'verified',false));
      CONTINUE;
    END IF;
    remaining_fees := (status_row->>'total_fees_remaining')::numeric;
    target := (status_row->>'fee_target')::numeric + (status_row->>'winnings_fee_target')::numeric;
    principal := (status_row->>'locked')::numeric;
    expiry := (status_row->>'next_expiry_at')::timestamptz;
    flags := jsonb_build_object(
      'id',member_id,'verified',true,
      'active',principal>0 OR COALESCE((status_row->>'profit_locked')::numeric,0)>0 OR remaining_fees>0,
      'fees',remaining_fees>0,
      'near',remaining_fees>0 AND remaining_fees<=target*0.1,
      'eligible',COALESCE((status_row->>'available_now')::numeric,0)>0,
      'expiring',expiry IS NOT NULL AND expiry>as_of AND expiry<=as_of+interval '48 hours',
      'review',COALESCE((status_row->>'integrity_total_held')::numeric,0)>0
    );
    IF dashboard THEN
      -- A recipient contributes to exactly one CURRENT downline. Never count
      -- fees once per grant or equate a spent chip with a released chip.
      SELECT m.agent_id INTO agent FROM public.club_members m
       WHERE m.club_id=p_club_id AND m.user_id=member_id;
      SELECT COALESCE(sum(CASE WHEN g.close_reason='override' THEN g.amount
                   ELSE COALESCE((SELECT sum(u.chips) FROM public.ca_promo_unlock_receipts u
                                  WHERE u.grant_id=g.id AND u.step<>'winnings'),
                                 CASE WHEN g.close_reason='met' THEN g.amount ELSE 0 END) END),0),
             COALESCE(sum((SELECT sum(r.amount) FROM public.ca_promo_principal_return_receipts r
                           WHERE r.grant_id=g.id AND r.reason IN ('expired','returned','left_club'))),0)
        INTO freed, returned
        FROM public.ca_promo_play_through_grants g WHERE g.club_id=p_club_id AND g.user_id=member_id;
      flags := flags || jsonb_build_object(
        'agent_id',agent,'agent_name',CASE WHEN agent IS NOT NULL THEN public.fn_notify_display_name(agent) END,
        'issued',status_row->'promo_received','locked',principal,'unlocked',freed,
        'returned',returned,'qualifying',status_row->'qualifying_fees','remaining',remaining_fees);
    END IF;
    results := results || jsonb_build_array(flags);
  END LOOP;
  RETURN jsonb_build_object('success',true,'rows',results,'computed_at',as_of,
          'next',CASE WHEN dashboard AND cardinality(ids)>20 THEN ids[20] END);
END;
$function$;
REVOKE ALL ON FUNCTION public.fn_ca_promo_status_directory(uuid,uuid[],uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_promo_status_directory(uuid,uuid[],uuid) TO authenticated;
INSERT INTO public.ca_browser_definer_allowlist (proname, reason)
VALUES ('fn_ca_promo_status_directory','Live explicit roster flags limited to 20 authorized members. Only club staff may page current promo recipients for the club report.')
ON CONFLICT (proname) DO NOTHING;

-- @probe-for: public.fn_ca_promo_status_directory
DO $probe$
BEGIN
  IF (public.fn_ca_promo_status_directory(NULL,NULL,NULL)->>'success') IS DISTINCT FROM 'false' THEN
    RAISE EXCEPTION 'Missing scope exposed promo report';
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;
COMMIT;
