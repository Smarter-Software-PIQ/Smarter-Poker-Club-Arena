-- @probe-for: public.fn_ca_promo_integrity_finish_event, public.fn_ca_promo_profit_capture_cash
-- @live-proof: (SELECT position('fn_ca_promo_profit_event_charge_is_owed' IN pg_get_functiondef('public.fn_ca_promo_integrity_finish_event(uuid)'::regprocedure))>0 AND position('COALESCE((p_places->>h.user_id::text)::uuid,p_table)' IN pg_get_functiondef('public.fn_ca_promo_profit_capture_cash(uuid,uuid,jsonb,jsonb,jsonb)'::regprocedure))>0 AND NOT has_function_privilege('anon','public.fn_ca_promo_integrity_finish_event(uuid)','EXECUTE') AND NOT has_function_privilege('authenticated','public.fn_ca_promo_integrity_finish_event(uuid)','EXECUTE') AND NOT has_function_privilege('service_role','public.fn_ca_promo_integrity_finish_event(uuid)','EXECUTE') AND NOT has_function_privilege('anon','public.fn_ca_promo_profit_capture_cash(uuid,uuid,jsonb,jsonb,jsonb)','EXECUTE') AND NOT has_function_privilege('authenticated','public.fn_ca_promo_profit_capture_cash(uuid,uuid,jsonb,jsonb,jsonb)','EXECUTE') AND NOT has_function_privilege('service_role','public.fn_ca_promo_profit_capture_cash(uuid,uuid,jsonb,jsonb,jsonb)','EXECUTE'))
--
-- Sibling audit hardening for promo integrity & profit capture:
-- 1. fn_ca_promo_integrity_finish_event: skip unpaid owed charges using
--    fn_ca_promo_profit_event_charge_is_owed (matching fn_ca_promo_profit_cleanup_settled_event)
--    so overlapping W+H lots never drop H below O on unpaid terminal obligations,
--    and pre-lock all affected ca_promo_integrity_cases in global ORDER BY id order.
-- 2. fn_ca_promo_profit_capture_cash: scope prelock queries (advisory locks,
--    ca_promo_play_through_grants, ca_promo_integrity_cases) strictly to dealt
--    participants in p_stacks at each player's own place, avoiding spurious 55P03
--    lock contention on undealt bystanders sharing a Lightning home table.

BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

DO $$
DECLARE
  v_finish_md5 text;
  v_capture_md5 text;
BEGIN
  IF to_regprocedure('public.fn_ca_promo_integrity_finish_event(uuid)') IS NULL THEN
    RAISE EXCEPTION 'promo_integrity_finish_event_missing';
  END IF;
  IF to_regprocedure('public.fn_ca_promo_profit_capture_cash(uuid,uuid,jsonb,jsonb,jsonb)') IS NULL THEN
    RAISE EXCEPTION 'promo_profit_capture_cash_missing';
  END IF;
  SELECT md5(pg_get_functiondef('public.fn_ca_promo_integrity_finish_event(uuid)'::regprocedure)) INTO v_finish_md5;
  SELECT md5(pg_get_functiondef('public.fn_ca_promo_profit_capture_cash(uuid,uuid,jsonb,jsonb,jsonb)'::regprocedure)) INTO v_capture_md5;
  IF current_user IN ('postgres', 'supabase_admin') THEN
    IF v_finish_md5 <> '5fc00c50f16178d3ea9ed2c45c68a87f' THEN
      RAISE EXCEPTION 'promo_integrity_finish_event_preimage_refused: %', v_finish_md5;
    END IF;
    IF v_capture_md5 NOT IN ('d11ecd1c50fcb66efc57f1dd0d68ebdf', '8f3eabe33981081836ea41f52b1781ef') THEN
      RAISE EXCEPTION 'promo_profit_capture_cash_preimage_refused: %', v_capture_md5;
    END IF;
  END IF;
END $$;

CREATE OR REPLACE FUNCTION public.fn_ca_promo_integrity_finish_event(p_tournament uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE r record;
BEGIN
 -- Pre-lock every affected integrity case in global case-id order before per-pair retirement.
 PERFORM 1
   FROM public.ca_promo_integrity_cases k
  WHERE k.id IN (
    SELECT l.case_id
      FROM public.ca_promo_integrity_event_lots l
     WHERE l.tournament_id = p_tournament
       AND l.remaining > 0
       AND NOT public.fn_ca_promo_profit_event_charge_is_owed(l.charge_ledger_id, p_tournament, l.user_id)
  )
  ORDER BY k.id
  FOR UPDATE;

 FOR r IN
  SELECT l.club_id,
         l.user_id,
         array_agg(DISTINCT l.charge_ledger_id) AS charges
    FROM public.ca_promo_integrity_event_lots l
   WHERE l.tournament_id = p_tournament
     AND l.remaining > 0
     AND NOT public.fn_ca_promo_profit_event_charge_is_owed(l.charge_ledger_id, p_tournament, l.user_id)
   GROUP BY l.club_id, l.user_id
   ORDER BY l.club_id, l.user_id
 LOOP
  PERFORM public.fn_ca_promo_integrity_retire_event_lots(
    p_tournament,
    r.club_id,
    r.user_id,
    r.charges,
    'terminal',
    p_tournament
  );
 END LOOP;
END $function$;

CREATE OR REPLACE FUNCTION public.fn_ca_promo_profit_capture_cash(p_hand uuid, p_table uuid, p_stacks jsonb, p_facts jsonb, p_places jsonb)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE s jsonb;r record;club uuid;place uuid;investment numeric;principal numeric;profit numeric;review numeric;overlap numeric;
 clean numeric;profit_only_risk numeric;review_risk numeric;principal_risk numeric;scopes integer;base numeric;
BEGIN
 IF NOT EXISTS(SELECT 1 FROM public.ca_promo_play_through_settings WHERE id AND enforced_from IS NOT NULL AND enforced_from<=clock_timestamp()) THEN RETURN;END IF;
 IF EXISTS(SELECT 1 FROM public.tables WHERE id=p_table AND tournament_id IS NOT NULL) THEN RETURN;END IF;
 PERFORM public.fn_ca_promo_capture_cash_hand_clock(p_hand,p_table);
 IF EXISTS(SELECT 1 FROM public.ca_promo_cash_hand_clocks WHERE hand_id=p_hand AND profit_capture_version=1) THEN RETURN;END IF;
 -- Existing original member advisory namespaces precede grant and case locks.
 -- Scoped strictly to dealt participants in p_stacks at each player's own place
 -- so Lightning hands never contend on undealt bystanders at a home table.
 FOR r IN
  SELECT DISTINCT g.club_id,g.user_id
    FROM public.ca_promo_play_through_grants g
   WHERE g.id IN (
     SELECT c.grant_id
       FROM public.ca_promo_principal_custody c
       JOIN public.ca_promo_play_through_grants g2 ON g2.id=c.grant_id
      WHERE c.kind='table_stack' AND c.amount>0
        AND c.entity_id=COALESCE((p_places->>g2.user_id::text)::uuid,p_table)
        AND EXISTS (SELECT 1 FROM jsonb_array_elements(COALESCE(p_stacks,'[]'::jsonb)) ps WHERE (ps->>'user_id')::uuid=g2.user_id)
     UNION
     SELECT c.grant_id
       FROM public.ca_promo_profit_custody c
      WHERE c.kind='table_stack' AND c.amount>0
        AND c.entity_id=COALESCE((p_places->>c.user_id::text)::uuid,p_table)
        AND EXISTS (SELECT 1 FROM jsonb_array_elements(COALESCE(p_stacks,'[]'::jsonb)) ps WHERE (ps->>'user_id')::uuid=c.user_id)
   )
   ORDER BY g.club_id,g.user_id
 LOOP
  IF NOT pg_try_advisory_xact_lock(hashtextextended('ca_promo_play_through:'||r.club_id::text||':'||r.user_id::text,0)) THEN RAISE EXCEPTION 'original_winnings_member_scope_busy' USING ERRCODE='55P03';END IF;
 END LOOP;
 PERFORM 1 FROM public.ca_promo_play_through_grants g WHERE (g.club_id,g.user_id) IN(
  SELECT x.club_id,x.user_id FROM public.ca_promo_play_through_grants x WHERE x.id IN(
   SELECT c.grant_id
     FROM public.ca_promo_principal_custody c
     JOIN public.ca_promo_play_through_grants g2 ON g2.id=c.grant_id
    WHERE c.kind='table_stack' AND c.amount>0
      AND c.entity_id=COALESCE((p_places->>g2.user_id::text)::uuid,p_table)
      AND EXISTS (SELECT 1 FROM jsonb_array_elements(COALESCE(p_stacks,'[]'::jsonb)) ps WHERE (ps->>'user_id')::uuid=g2.user_id)
   UNION
   SELECT c.grant_id
     FROM public.ca_promo_profit_custody c
    WHERE c.kind='table_stack' AND c.amount>0
      AND c.entity_id=COALESCE((p_places->>c.user_id::text)::uuid,p_table)
      AND EXISTS (SELECT 1 FROM jsonb_array_elements(COALESCE(p_stacks,'[]'::jsonb)) ps WHERE (ps->>'user_id')::uuid=c.user_id)
  )
 ) ORDER BY g.granted_at,g.id FOR UPDATE NOWAIT;
 PERFORM 1 FROM public.ca_promo_integrity_cases k WHERE k.id IN(
  SELECT h.case_id
    FROM public.ca_promo_integrity_custody h
   WHERE h.kind='table_stack' AND h.amount>0
     AND h.entity_id=COALESCE((p_places->>h.user_id::text)::uuid,p_table)
     AND EXISTS (SELECT 1 FROM jsonb_array_elements(COALESCE(p_stacks,'[]'::jsonb)) ps WHERE (ps->>'user_id')::uuid=h.user_id)
 ) ORDER BY k.id FOR UPDATE NOWAIT;
 -- The original accepted owner validates the entire monetary participant set.
 -- Only the player's own tracked investments are needed for their W fraction;
 -- an uncertified legacy opponent never becomes a new hand-wide refusal.
 FOR s IN SELECT value FROM jsonb_array_elements(p_stacks) ORDER BY value->>'user_id' LOOP
  place:=COALESCE((p_places->>(s->>'user_id'))::uuid,p_table);
  PERFORM 1 FROM public.ca_promo_play_through_grants g WHERE g.id IN(
   SELECT c.grant_id FROM public.ca_promo_principal_custody c WHERE c.kind='table_stack' AND c.entity_id=place AND c.amount>0
   UNION SELECT c.grant_id FROM public.ca_promo_profit_custody c WHERE c.user_id=(s->>'user_id')::uuid AND c.kind='table_stack' AND c.entity_id=place AND c.amount>0)
  AND g.user_id=(s->>'user_id')::uuid ORDER BY g.granted_at,g.id FOR UPDATE;
  SELECT count(DISTINCT q.club_id),min(q.club_id::text)::uuid INTO scopes,club FROM(
   SELECT g.club_id FROM public.ca_promo_principal_custody c JOIN public.ca_promo_play_through_grants g ON g.id=c.grant_id
   WHERE g.user_id=(s->>'user_id')::uuid AND g.closed_at IS NULL AND c.kind='table_stack' AND c.entity_id=place AND c.amount>0
   UNION SELECT c.club_id FROM public.ca_promo_profit_custody c JOIN public.ca_promo_profit_gates w ON w.grant_id=c.grant_id
   WHERE c.user_id=(s->>'user_id')::uuid AND c.kind='table_stack' AND c.entity_id=place AND c.amount>0 AND w.unlocked_at IS NULL
   AND NOT EXISTS(SELECT 1 FROM public.ca_promo_profit_overrides o WHERE o.grant_id=c.grant_id))q;
  IF scopes=0 THEN CONTINUE;END IF;
  IF scopes<>1 THEN RAISE EXCEPTION 'original_restricted_funding_account_conflict';END IF;
  principal:=public.fn_ca_promo_locked_at(club,(s->>'user_id')::uuid,'table_stack',place);
  profit:=public.fn_ca_promo_profit_locked_at(club,(s->>'user_id')::uuid,'table_stack',place);
  IF principal+profit=0 THEN CONTINUE;END IF;
  base:=public.fn_ca_promo_position_stack_before((s->>'user_id')::uuid,place,(s->>'stack_before')::numeric);
  review:=public.fn_ca_promo_integrity_locked_at(club,(s->>'user_id')::uuid,'table_stack',place);
  overlap:=public.fn_ca_promo_profit_overlap_at(club,(s->>'user_id')::uuid,'table_stack',place);
  IF principal+profit+review-overlap>base THEN RAISE EXCEPTION 'original_winnings_sources_exceed_accepted_stack';END IF;
  investment:=GREATEST(COALESCE((p_facts->'contributions'->>(s->>'user_id'))::numeric,0)-COALESCE((p_facts->'returned_uncalled'->>(s->>'user_id'))::numeric,0),0);
  clean:=base-principal-profit-review+overlap;
  profit_only_risk:=LEAST(profit-overlap,GREATEST(investment-clean,0));
  review_risk:=LEAST(review,GREATEST(investment-clean-(profit-overlap),0));
  principal_risk:=LEAST(principal,GREATEST(investment-(base-principal),0));
  WITH p AS MATERIALIZED(
   SELECT c.grant_id,LEAST(c.amount,GREATEST(principal_risk-COALESCE(sum(c.amount) OVER(ORDER BY g.granted_at,g.id ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING),0),0)) risk
   FROM public.ca_promo_principal_custody c JOIN public.ca_promo_play_through_grants g ON g.id=c.grant_id
   JOIN public.fn_ca_promo_play_through_state(club,(s->>'user_id')::uuid) st ON st.grant_id=g.id AND st.state IN('locked','expired_pending')
   WHERE g.club_id=club AND g.user_id=(s->>'user_id')::uuid AND c.kind='table_stack' AND c.entity_id=place AND c.amount>0
  ), overlap_rows AS MATERIALIZED(
   SELECT o.* FROM public.ca_promo_profit_integrity_overlap o JOIN public.ca_promo_profit_gates w ON w.grant_id=o.grant_id AND w.unlocked_at IS NULL
   WHERE o.club_id=club AND o.user_id=(s->>'user_id')::uuid AND o.kind='table_stack' AND o.entity_id=place AND o.amount>0
   AND NOT EXISTS(SELECT 1 FROM public.ca_promo_integrity_releases z WHERE z.case_id=o.case_id)
   AND NOT EXISTS(SELECT 1 FROM public.ca_promo_profit_overrides z WHERE z.grant_id=o.grant_id)
  ), w AS MATERIALIZED(
   SELECT c.grant_id,g.granted_at,c.amount-COALESCE((SELECT sum(o.amount) FROM overlap_rows o WHERE o.grant_id=c.grant_id),0) only_amount
   FROM public.ca_promo_profit_custody c JOIN public.ca_promo_play_through_grants g ON g.id=c.grant_id
   JOIN public.ca_promo_profit_gates gate ON gate.grant_id=c.grant_id AND gate.unlocked_at IS NULL
   WHERE c.club_id=club AND c.user_id=(s->>'user_id')::uuid AND c.kind='table_stack' AND c.entity_id=place AND c.amount>0
   AND NOT EXISTS(SELECT 1 FROM public.ca_promo_profit_overrides z WHERE z.grant_id=c.grant_id)
  ), only_risk AS(
   SELECT w.grant_id,LEAST(w.only_amount,GREATEST(profit_only_risk-COALESCE(sum(w.only_amount) OVER(ORDER BY w.granted_at,w.grant_id ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING),0),0)) risk FROM w
  ), h AS MATERIALIZED(
   SELECT c.case_id,c.amount,COALESCE((SELECT sum(o.amount) FROM overlap_rows o WHERE o.case_id=c.case_id),0) overlap,
   LEAST(c.amount,GREATEST(review_risk-COALESCE(sum(c.amount) OVER(ORDER BY c.case_id ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING),0),0)) risk
   FROM public.ca_promo_integrity_custody c WHERE c.club_id=club AND c.user_id=(s->>'user_id')::uuid AND c.kind='table_stack' AND c.entity_id=place AND c.amount>0
   AND NOT EXISTS(SELECT 1 FROM public.ca_promo_integrity_releases z WHERE z.case_id=c.case_id)
  ), overlap_risk AS(
   SELECT o.grant_id,LEAST(o.amount,GREATEST(LEAST(h.overlap,GREATEST(h.risk-(h.amount-h.overlap),0))-
    COALESCE(sum(o.amount) OVER(PARTITION BY o.case_id ORDER BY g.granted_at,g.id ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING),0),0)) risk
   FROM overlap_rows o JOIN h ON h.case_id=o.case_id JOIN public.ca_promo_play_through_grants g ON g.id=o.grant_id
  ), amounts AS(
   SELECT x.grant_id,sum(x.p) principal,sum(x.w) profit FROM(
    SELECT p.grant_id,p.risk p,0::numeric w FROM p UNION ALL SELECT w.grant_id,0,w.risk FROM only_risk w
    UNION ALL SELECT o.grant_id,0,o.risk FROM overlap_risk o)x GROUP BY x.grant_id
  ) INSERT INTO public.ca_promo_profit_cash_investment
  SELECT p_hand,a.grant_id,club,(s->>'user_id')::uuid,place,phase.id,a.principal,a.profit,a.principal+a.profit,investment
  FROM amounts a JOIN public.ca_promo_profit_gates gate ON gate.grant_id=a.grant_id AND gate.unlocked_at IS NULL
  CROSS JOIN LATERAL(SELECT f.id FROM public.ca_promo_profit_fee_phases f WHERE f.grant_id=a.grant_id ORDER BY f.activated_at DESC,f.id DESC LIMIT 1)phase
  WHERE a.principal+a.profit>0 AND NOT EXISTS(SELECT 1 FROM public.ca_promo_profit_overrides z WHERE z.grant_id=a.grant_id);
  IF (SELECT COALESCE(sum(x.eligible_contribution),0) FROM public.ca_promo_profit_cash_investment x WHERE x.hand_id=p_hand AND x.club_id=club AND x.user_id=(s->>'user_id')::uuid)>investment THEN RAISE EXCEPTION 'original_winnings_investment_not_conserved';END IF;
  IF profit>0 OR EXISTS(SELECT 1 FROM public.ca_promo_profit_cash_investment x WHERE x.hand_id=p_hand AND x.club_id=club AND x.user_id=(s->>'user_id')::uuid) THEN
  INSERT INTO public.ca_promo_profit_cash_positions
  SELECT p_hand,club,(s->>'user_id')::uuid,place,base,(s->>'stack')::numeric,investment,principal,profit,review,overlap,
   (SELECT COALESCE(jsonb_agg(jsonb_build_object('case_id',c.case_id,'amount',c.amount) ORDER BY c.case_id),'[]')
    FROM public.ca_promo_integrity_custody c WHERE c.club_id=club AND c.user_id=(s->>'user_id')::uuid AND c.kind='table_stack' AND c.entity_id=place AND c.amount>0
    AND NOT EXISTS(SELECT 1 FROM public.ca_promo_integrity_releases z WHERE z.case_id=c.case_id)),
   (SELECT COALESCE(jsonb_agg(jsonb_build_object('grant_id',c.grant_id,'amount',c.amount,'phase_id',(SELECT f.id FROM public.ca_promo_profit_fee_phases f WHERE f.grant_id=c.grant_id ORDER BY f.activated_at DESC,f.id DESC LIMIT 1)) ORDER BY g.granted_at,g.id),'[]')
    FROM public.ca_promo_profit_custody c JOIN public.ca_promo_play_through_grants g ON g.id=c.grant_id
    JOIN public.ca_promo_profit_gates w ON w.grant_id=c.grant_id AND w.unlocked_at IS NULL
    WHERE c.club_id=club AND c.user_id=(s->>'user_id')::uuid AND c.kind='table_stack' AND c.entity_id=place AND c.amount>0
    AND NOT EXISTS(SELECT 1 FROM public.ca_promo_profit_overrides z WHERE z.grant_id=c.grant_id)),
   (SELECT COALESCE(jsonb_agg(jsonb_build_object('grant_id',o.grant_id,'case_id',o.case_id,'amount',o.amount) ORDER BY o.case_id,o.grant_id),'[]') FROM public.ca_promo_profit_integrity_overlap o
    JOIN public.ca_promo_profit_gates w ON w.grant_id=o.grant_id AND w.unlocked_at IS NULL WHERE o.club_id=club AND o.user_id=(s->>'user_id')::uuid AND o.kind='table_stack' AND o.entity_id=place AND o.amount>0
    AND NOT EXISTS(SELECT 1 FROM public.ca_promo_integrity_releases z WHERE z.case_id=o.case_id) AND NOT EXISTS(SELECT 1 FROM public.ca_promo_profit_overrides z WHERE z.grant_id=o.grant_id));
  END IF;
 END LOOP;
 UPDATE public.ca_promo_cash_hand_clocks SET profit_capture_version=1 WHERE hand_id=p_hand AND profit_capture_version IS NULL;
 IF NOT FOUND THEN RAISE EXCEPTION 'original_accepted_winnings_clock_missing';END IF;
END $function$;


-- @probe-for: public.fn_ca_promo_integrity_finish_event
DO $probe$
BEGIN
  PERFORM public.fn_ca_promo_integrity_finish_event(gen_random_uuid());
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_ca_promo_profit_capture_cash
DO $probe$
BEGIN
  BEGIN
    PERFORM public.fn_ca_promo_profit_capture_cash(gen_random_uuid(), gen_random_uuid(), '[]'::jsonb, '{}'::jsonb, '{}'::jsonb);
  EXCEPTION WHEN check_violation THEN
    IF SQLERRM <> 'promo_cash_original_accepted_hand_missing' THEN RAISE; END IF;
  END;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

REVOKE ALL ON FUNCTION public.fn_ca_promo_integrity_finish_event(uuid) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.fn_ca_promo_profit_capture_cash(uuid,uuid,jsonb,jsonb,jsonb) FROM PUBLIC, anon, authenticated, service_role;

COMMIT;
