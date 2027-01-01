-- Production bodies, dumped 2026-12-31 (read-only). Each md5 is md5(pg_get_functiondef(oid)).
-- fn_accounting_agreement_capture() 746fab25cd56f6ad761325e7c0d525d5
CREATE OR REPLACE FUNCTION public.fn_accounting_agreement_capture()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE b jsonb; a jsonb; identity_row jsonb; identity_key text; moved boolean;
BEGIN
 b:=CASE WHEN TG_OP='INSERT' THEN NULL ELSE public.fn_accounting_agreement_terms(TG_TABLE_NAME,to_jsonb(OLD)) END;
 a:=CASE WHEN TG_OP='DELETE' THEN NULL ELSE public.fn_accounting_agreement_terms(TG_TABLE_NAME,to_jsonb(NEW)) END;
 IF b IS NOT DISTINCT FROM a THEN RETURN COALESCE(NEW,OLD); END IF;
 identity_row:=COALESCE(b,a);
 identity_key:=CASE WHEN TG_TABLE_NAME='club_members' THEN identity_row->>'club_id'||':'||(identity_row->>'user_id') ELSE identity_row->>'id' END;
 moved:=TG_OP='UPDATE' AND (b->>'id' IS DISTINCT FROM a->>'id'
   OR b->>'club_id' IS DISTINCT FROM a->>'club_id' OR b->>'user_id' IS DISTINCT FROM a->>'user_id');
 INSERT INTO public.accounting_agreement_history(entity_type,entity_key,club_id,subject_user_id,event_type,actor_id,before_terms,after_terms)
 VALUES(TG_TABLE_NAME,identity_key,(identity_row->>'club_id')::uuid,(identity_row->>'user_id')::uuid,TG_OP,auth.uid(),b,CASE WHEN moved THEN NULL ELSE a END);
 -- A moved identity closes its original key and establishes the new key too.
 -- Both changes are observed in this transaction; neither is backdated.
 IF moved THEN
   identity_key:=CASE WHEN TG_TABLE_NAME='club_members' THEN a->>'club_id'||':'||(a->>'user_id') ELSE a->>'id' END;
   INSERT INTO public.accounting_agreement_history(entity_type,entity_key,club_id,subject_user_id,event_type,actor_id,before_terms,after_terms)
   VALUES(TG_TABLE_NAME,identity_key,(a->>'club_id')::uuid,(a->>'user_id')::uuid,'UPDATE',auth.uid(),NULL,a);
 END IF;
 RETURN COALESCE(NEW,OLD);
END $function$;

-- fn_accounting_agreement_terms(text,jsonb) cbdfa5ee62c71e62a03560c09bf526bd
CREATE OR REPLACE FUNCTION public.fn_accounting_agreement_terms(p_entity_type text, p_row jsonb)
 RETURNS jsonb
 LANGUAGE sql
 IMMUTABLE
 SET search_path TO 'public'
AS $function$
 SELECT CASE WHEN p_row IS NULL THEN NULL ELSE
  (SELECT jsonb_object_agg(e.key,e.value) FROM jsonb_each(p_row) e
    WHERE e.key=ANY(CASE p_entity_type
      WHEN 'agents' THEN ARRAY['id','club_id','user_id','parent_agent_id','role','status','commission_rate','player_rakeback_rate','is_prepaid']
      WHEN 'club_members' THEN ARRAY['club_id','user_id','agent_id','parent_agent_id','role','status','is_active','commission_rate','rakeback_rate','player_rakeback_pct','player_rakeback_explicit']
      WHEN 'union_clubs' THEN ARRAY['id','club_id','union_id','club_commission_rate','rate_cash','rate_mtt','rate_sng','rate_spin','rate_satellite']
      ELSE ARRAY[]::text[] END)) END;
$function$;

-- fn_accounting_earning_contract(uuid,uuid,numeric,uuid,timestamp with time zone) 62bd1db4a493c3f86ca90f32eaca456a
CREATE OR REPLACE FUNCTION public.fn_accounting_earning_contract(p_club_id uuid, p_player_id uuid, p_rake numeric, p_game_union_id uuid, p_terms_at timestamp with time zone)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE member jsonb;agent jsonb;terms jsonb;chain jsonb;remaining numeric;rate numeric;amount numeric;
 seen uuid[];agent_id uuid;parent_id uuid;agent_user uuid;direct_user uuid;union_count int;coordinator_union uuid;union_agreement jsonb;union_house boolean;
BEGIN
 -- Private EXECUTE grants admit only trusted source owners, including the
 -- registration trigger running for a human. Public wrappers verify actors.
 IF p_club_id IS NULL OR p_player_id IS NULL OR p_terms_at IS NULL OR NOT isfinite(p_terms_at) OR p_terms_at>clock_timestamp()
  OR p_rake IS NULL OR p_rake<0 OR p_rake<>round(p_rake,2) OR p_rake::text IN('NaN','Infinity','-Infinity')
 THEN RAISE EXCEPTION 'invalid_accounting_earning_contract' USING ERRCODE='22023'; END IF;
  SELECT count(*),(array_agg((uc.after_terms->>'union_id')::uuid))[1],
   (jsonb_agg(jsonb_build_object('history_id',uc.id,'observed_at',uc.observed_at,'terms',uc.after_terms)))->0
   INTO union_count,coordinator_union,union_agreement FROM (
    SELECT DISTINCT ON(h.entity_key) h.id,h.observed_at,h.after_terms FROM public.accounting_agreement_history h
     WHERE h.entity_type='union_clubs' AND h.club_id=p_club_id AND h.observed_at<=p_terms_at
     ORDER BY h.entity_key,h.observed_at DESC,h.id DESC) uc
    WHERE uc.after_terms IS NOT NULL AND uc.after_terms->>'club_id'=p_club_id::text;
  SELECT EXISTS(SELECT 1 FROM public.clubs c WHERE c.id=p_club_id AND c.is_union IS TRUE
   AND p_game_union_id IS NOT NULL AND (c.id=p_game_union_id OR c.union_id=p_game_union_id)) INTO union_house;
  IF union_house THEN coordinator_union:=p_game_union_id;union_agreement:=NULL; END IF;
  IF union_count>1 OR (p_game_union_id IS NOT NULL AND NOT union_house AND (union_count<>1 OR coordinator_union IS DISTINCT FROM p_game_union_id))
  THEN RAISE EXCEPTION 'cash_commission_earning_club_not_observed' USING ERRCODE='23514'; END IF;
  member:=public.fn_accounting_terms_at('club_members',p_club_id::text||':'||p_player_id::text,p_terms_at);
  terms:=member->'terms';
  IF terms IS NULL OR terms='null'::jsonb OR terms->>'club_id' IS DISTINCT FROM p_club_id::text OR terms->>'user_id' IS DISTINCT FROM p_player_id::text
   OR (terms->>'status' IS NULL OR terms->>'status' NOT IN('active','approved')) OR COALESCE((terms->>'is_active')::boolean,true)=false
  THEN RAISE EXCEPTION 'cash_commission_membership_not_active_at_earning' USING ERRCODE='23514'; END IF;
  direct_user:=NULLIF(terms->>'agent_id','')::uuid; agent:=NULL;
  -- An agent's own historical agreement covers their playing account too.
  -- A promotion without its observed agent row still uses the original upline.
  IF terms->>'role' IN ('super_agent','agent','sub_agent') AND NOT COALESCE(
    (terms->>'player_rakeback_pct')::numeric=0.70 AND EXISTS(SELECT 1 FROM public.clubs owner_club
      WHERE owner_club.id=p_club_id AND owner_club.owner_id=direct_user),false) THEN
   BEGIN agent:=public.fn_accounting_agent_terms_at(p_club_id,p_player_id,p_terms_at);
   EXCEPTION WHEN SQLSTATE '55000' THEN
    IF SQLERRM IN('accounting_terms_not_observed','accounting_terms_not_active') THEN agent:=NULL; ELSE RAISE; END IF;
   END;
  END IF;
  IF agent IS NOT NULL AND agent->'terms' IS NOT NULL AND agent->'terms'<>'null'::jsonb THEN
   NULL; -- The unchanged hierarchy loop validates the own agreement and parents.
  ELSIF (terms->>'player_rakeback_pct')::numeric=0.70 AND EXISTS(
    SELECT 1 FROM public.clubs owner_club WHERE owner_club.id=p_club_id AND owner_club.owner_id=direct_user
  ) THEN
   -- Explicit direct-owner seventy percent deals are club-funded.
   agent:=NULL;
  ELSIF direct_user IS NOT NULL THEN
   BEGIN agent:=public.fn_accounting_agent_terms_at(p_club_id,direct_user,p_terms_at);
   EXCEPTION WHEN SQLSTATE '55000' THEN
    -- An owner is not required to carry an agent agreement. Retain the real
    -- observed player deal during reassignment as well as after its rate edit.
    IF SQLERRM IN('accounting_terms_not_observed','accounting_terms_not_active')
       AND EXISTS(SELECT 1 FROM public.clubs owner_club
         WHERE owner_club.id=p_club_id AND owner_club.owner_id=direct_user)
    THEN agent:=NULL; ELSE RAISE; END IF;
   END;
  ELSE
   BEGIN agent:=public.fn_accounting_agent_terms_at(p_club_id,p_player_id,p_terms_at);
   EXCEPTION WHEN SQLSTATE '55000' THEN
    IF SQLERRM IN('accounting_terms_not_observed','accounting_terms_not_active') THEN agent:=NULL; ELSE RAISE; END IF; END;
  END IF;
  remaining:=p_rake;chain:='[]';seen:=ARRAY[]::uuid[];
  WHILE agent IS NOT NULL AND agent->'terms' IS NOT NULL AND agent->'terms'<>'null'::jsonb LOOP
   terms:=agent->'terms'; agent_id:=(terms->>'id')::uuid;agent_user:=(terms->>'user_id')::uuid;
   IF agent_id IS NULL OR agent_user IS NULL OR agent_id=ANY(seen) OR cardinality(seen)>=64
    OR terms->>'club_id' IS DISTINCT FROM p_club_id::text OR terms->>'status' IS DISTINCT FROM 'active'
    OR terms->>'role' IS NULL OR terms->>'role' NOT IN('super_agent','agent','sub_agent')
   THEN RAISE EXCEPTION 'cash_commission_hierarchy_invalid_at_earning' USING ERRCODE='23514'; END IF;
   seen:=array_append(seen,agent_id);
   rate:=(terms->>'commission_rate')::numeric;
   IF rate>1 THEN rate:=rate/100; END IF;
   IF rate IS NULL OR rate<0 OR rate>1 OR rate::text IN('NaN','Infinity','-Infinity')
   THEN RAISE EXCEPTION 'cash_commission_rate_invalid_at_earning' USING ERRCODE='23514'; END IF;
   -- Preserve the installed agreement model: each upline rate applies to the
   -- remaining rake after the preceding tier. Round each payable to cents.
   amount:=round(remaining*rate,2);
   chain:=chain||jsonb_build_array(jsonb_build_object('agent_id',agent_id,'user_id',agent_user,
    'role',terms->>'role','depth',cardinality(seen),'rake_basis',p_rake,'remaining_basis',remaining,
    'rate',rate,'amount',amount,'agreement',agent));
   remaining:=remaining-amount;
   parent_id:=NULLIF(terms->>'parent_agent_id','')::uuid;
   IF parent_id IS NULL THEN agent:=NULL; ELSE agent:=public.fn_accounting_terms_at('agents',parent_id::text,p_terms_at); END IF;
  END LOOP;
 RETURN jsonb_build_object('player_id',p_player_id,'club_id',p_club_id,'union_id',p_game_union_id,
  'coordinator_union_id',coordinator_union,'rake_credit',p_rake,'membership',member,'tiers',chain,
  'club_residual',remaining,'union_agreement',union_agreement,'is_union_house',union_house,'terms_at',p_terms_at);
END $function$;

-- fn_accounting_terms_at(text,text,timestamp with time zone) 3752cf9b57688dab0bf32acd2b43e3a3
CREATE OR REPLACE FUNCTION public.fn_accounting_terms_at(p_entity_type text, p_entity_key text, p_at timestamp with time zone)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE h public.accounting_agreement_history%ROWTYPE;
BEGIN
 -- Service-only EXECUTE ACL also permits private source-owner triggers.
 IF p_entity_type NOT IN('agents','club_members','union_clubs') OR p_entity_type IS NULL
    OR p_entity_key IS NULL OR p_entity_key='' OR p_at IS NULL OR NOT isfinite(p_at) OR p_at>transaction_timestamp()
 THEN RAISE EXCEPTION 'invalid_accounting_terms_request' USING ERRCODE='22023'; END IF;
 SELECT hist.* INTO h FROM public.accounting_agreement_history hist
  WHERE hist.entity_type=p_entity_type AND hist.entity_key=p_entity_key AND hist.observed_at<=p_at AND (hist.transaction_id=txid_current_if_assigned() OR NOT EXISTS(
   SELECT 1 FROM public.accounting_agreement_history later
   WHERE later.transaction_id=hist.transaction_id AND later.observed_at>p_at))
  ORDER BY hist.observed_at DESC,hist.id DESC LIMIT 1;
 IF NOT FOUND THEN RAISE EXCEPTION 'accounting_terms_not_observed' USING ERRCODE='55000'; END IF;
 RETURN jsonb_build_object('history_id',h.id,'observed_at',h.observed_at,'terms',h.after_terms);
END $function$;

-- fn_accounting_week_clubs(uuid,uuid,timestamp with time zone,timestamp with time zone) e5ec460a159bfb46735d99be1a0738a3
CREATE OR REPLACE FUNCTION public.fn_accounting_week_clubs(p_union_id uuid, p_club_id uuid, p_from timestamp with time zone, p_to timestamp with time zone)
 RETURNS TABLE(club_id uuid)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE v_key text; v_lock bigint; v_held boolean; v_clubs uuid[];
BEGIN
 IF NOT public.fn_caller_is_engine() THEN RAISE EXCEPTION 'service_role_required' USING ERRCODE='42501'; END IF;
 IF (p_union_id IS NULL)=(p_club_id IS NULL) OR p_from IS NULL OR p_to IS NULL OR NOT isfinite(p_from) OR NOT isfinite(p_to) OR p_to<=p_from
 THEN RAISE EXCEPTION 'invalid_accounting_scope' USING ERRCODE='22023'; END IF;
 IF p_club_id IS NOT NULL THEN
  IF NOT EXISTS(SELECT 1 FROM public.clubs c WHERE c.id=p_club_id AND c.is_union IS NOT TRUE) THEN
   RAISE EXCEPTION 'accounting_club_not_found' USING ERRCODE='22023'; END IF;
  RETURN QUERY SELECT p_club_id;
 ELSE
  -- A WEEK'S CLUBS ARE READ ONCE PER CLOSE ATTEMPT (20261016000241). Inside
  -- one union close attempt (job 272's chunked tick, the attempt's memo and
  -- deadline set by fn_weekly_accounting_attempt_begin) and only while this
  -- transaction holds the week's exclusive close lock, which every writer of
  -- this week's cash and tournament sources must share, the answer is kept
  -- for the rest of that attempt: no source of the week can be written while
  -- the lock is held. Everywhere else the week is read on every call.
  v_key:=p_union_id::text||'|'||p_from::text||'|'||p_to::text||'|'||COALESCE(current_setting('app.weekly_accounting_scope_deadline',true),'');
  v_lock:=hashtextextended('union-accounting:'||p_union_id::text||':'||extract(epoch FROM p_from)::text||':'||extract(epoch FROM p_to)::text,0);
  v_held:=COALESCE(current_setting('app.weekly_accounting_chunked',true),'')='on'
   AND current_setting('app.accounting_close_memo',true)='on'
   AND NULLIF(current_setting('app.weekly_accounting_scope_deadline',true),'') IS NOT NULL
   AND EXISTS(SELECT 1 FROM pg_catalog.pg_locks l WHERE l.locktype='advisory' AND l.pid=pg_backend_pid() AND l.granted
    AND l.mode='ExclusiveLock' AND l.objsubid=1 AND l.database=(SELECT d.oid FROM pg_catalog.pg_database d WHERE d.datname=current_database())
    AND l.classid=((v_lock>>32)&4294967295)::oid AND l.objid=(v_lock&4294967295)::oid);
  IF v_held AND split_part(COALESCE(current_setting('app.accounting_week_clubs_memo',true),''),'=',1)=v_key THEN
   RETURN QUERY SELECT m.id::uuid FROM unnest(string_to_array(NULLIF(split_part(current_setting('app.accounting_week_clubs_memo',true),'=',2),''),',')) WITH ORDINALITY m(id,n) ORDER BY m.n;
   RETURN;
  END IF;
  -- PER CLUB (20261016000241): the week's cash sources are grouped per club,
  -- and a tournament club is accepted by one indexed existence test of its
  -- own rows, instead of materialising every accepted earning (2.5 million
  -- rows for the 2026-10-05 Midway week) to UNION them down to their clubs.
  -- The tests are the per-row tests, unchanged: with no launch cutoff, any
  -- cash row or any earned tournament row; with a cutoff, a cash row earned
  -- at or after it, or an earned tournament row both charged and recognized
  -- at or after it (finite instants only).
  SELECT COALESCE(array_agg(w.id ORDER BY w.id),ARRAY[]::uuid[]) INTO v_clubs FROM (WITH cash_clubs AS MATERIALIZED (
 SELECT w.club_id,latest.earned_at AS latest FROM (WITH RECURSIVE cash_walk(club_id) AS ((SELECT s.club_id FROM public.accounting_cash_rake_sources s WHERE s.club_id IS NOT NULL ORDER BY s.club_id LIMIT 1) UNION ALL SELECT n.club_id FROM cash_walk w CROSS JOIN LATERAL (SELECT s.club_id FROM public.accounting_cash_rake_sources s WHERE s.club_id>w.club_id ORDER BY s.club_id LIMIT 1) n) SELECT cash_walk.club_id FROM cash_walk) w CROSS JOIN LATERAL (SELECT s.earned_at FROM public.accounting_cash_rake_sources s WHERE s.club_id=w.club_id AND s.coordinator_union_id=p_union_id AND s.earned_at>=p_from AND s.earned_at<p_to ORDER BY s.earned_at DESC LIMIT 1 OFFSET 0) latest
), tournament_clubs AS MATERIALIZED (
 SELECT w.club_id FROM (WITH RECURSIVE walk(club_id) AS ((SELECT s.club_id FROM public.accounting_tournament_fee_sources s WHERE s.coordinator_union_id=p_union_id AND s.club_id IS NOT NULL ORDER BY s.club_id LIMIT 1) UNION ALL SELECT n.club_id FROM walk w CROSS JOIN LATERAL (SELECT s.club_id FROM public.accounting_tournament_fee_sources s WHERE s.coordinator_union_id=p_union_id AND s.club_id>w.club_id ORDER BY s.club_id LIMIT 1) n) SELECT walk.club_id FROM walk) w
), earning_clubs AS MATERIALIZED (
 SELECT e.club_id FROM (SELECT c.club_id FROM cash_clubs c UNION ALL SELECT t.club_id FROM tournament_clubs t)e GROUP BY e.club_id
), earning_cutoffs AS MATERIALIZED (
 SELECT c.club_id,public.fn_ca_launch_accounting_cutoff('club',c.club_id) AS cutoff FROM earning_clubs c
), accepted_cash AS MATERIALIZED (
 SELECT c.club_id FROM cash_clubs c LEFT JOIN earning_cutoffs b ON b.club_id=c.club_id
 WHERE CASE WHEN b.cutoff IS NULL THEN true ELSE c.latest>=b.cutoff END
), tournament_candidates AS MATERIALIZED (
 SELECT t.club_id FROM tournament_clubs t WHERE NOT EXISTS(SELECT FROM accepted_cash ac WHERE ac.club_id=t.club_id)
), accepted_earnings AS (
 SELECT c.club_id FROM accepted_cash c
 UNION ALL
 SELECT t.club_id FROM tournament_candidates t LEFT JOIN earning_cutoffs b ON b.club_id=t.club_id
 WHERE EXISTS(SELECT 1 FROM public.accounting_tournament_fee_recognitions r JOIN LATERAL (SELECT 1 FROM (SELECT s.* FROM public.accounting_tournament_fee_sources s WHERE s.coordinator_union_id=p_union_id AND s.club_id=t.club_id AND s.tournament_id=r.tournament_id OFFSET 0) s JOIN public.accounting_tournament_recognized_sources rs ON rs.source_id=s.id AND rs.tournament_id=s.tournament_id
  WHERE s.tournament_id=r.tournament_id AND s.coordinator_union_id=p_union_id AND s.club_id=t.club_id AND rs.recognized_at>=p_from AND rs.recognized_at<p_to
   AND CASE WHEN b.cutoff IS NULL THEN true ELSE s.charged_at IS NOT NULL AND isfinite(s.charged_at) AND s.charged_at>=b.cutoff END
   AND CASE WHEN b.cutoff IS NULL THEN true ELSE rs.recognized_at IS NOT NULL AND isfinite(rs.recognized_at) AND rs.recognized_at>=b.cutoff END
   AND rs.disposition='earned' AND r.status='recognized'
   AND rs.rake_credit=s.rake_credit AND rs.recognized_at=r.recognized_at
   AND NOT s.union_id IS DISTINCT FROM r.union_id LIMIT 1 OFFSET 0) witness ON true WHERE r.status='recognized' AND r.recognized_at>=p_from AND r.recognized_at<p_to LIMIT 1 OFFSET 0)
), initial AS (
   SELECT DISTINCT ON(h.entity_key) h.after_terms FROM public.accounting_agreement_history h
    WHERE h.entity_type='union_clubs' AND h.observed_at<=p_from ORDER BY h.entity_key,h.observed_at DESC,h.id DESC
  ), members_during_week AS (
   SELECT after_terms FROM initial UNION ALL SELECT h.after_terms FROM public.accounting_agreement_history h
    WHERE h.entity_type='union_clubs' AND h.observed_at>p_from AND h.observed_at<p_to
  ) SELECT x.id FROM (
   SELECT (m.after_terms->>'club_id')::uuid AS id FROM members_during_week m WHERE m.after_terms->>'union_id'=p_union_id::text
   UNION SELECT s.club_id FROM accepted_earnings s
   UNION SELECT c.club_id FROM public.accounting_rakeback_period_calculations c
    WHERE c.coordinator_union_id=p_union_id AND c.period_start=(p_from AT TIME ZONE 'America/Los_Angeles')::date
     AND c.period_end=(p_to AT TIME ZONE 'America/Los_Angeles')::date-1
   UNION SELECT sp.club_id FROM public.settlement_periods sp WHERE sp.union_id=p_union_id AND sp.start_at=p_from AND sp.end_at=p_to
  )x WHERE x.id IS NOT NULL AND x.id<>p_union_id ORDER BY x.id) w;
  IF v_held THEN
   PERFORM set_config('app.accounting_week_clubs_memo',v_key||'='||array_to_string(v_clubs,','),true);
  END IF;
  RETURN QUERY SELECT m.id FROM unnest(v_clubs) WITH ORDINALITY m(id,n) ORDER BY m.n;
 END IF;
END $function$;

-- fn_apply_union_ladder(uuid) f89ed554327651823c3abad9a6969811
CREATE OR REPLACE FUNCTION public.fn_apply_union_ladder(p_union_id uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_members bigint;
  v_level   smallint;
  v_clubs integer; v_admins integer; v_supers integer; v_agents integer;
  v_units numeric; v_units_up integer; v_hlevel integer; v_cursor integer;
BEGIN
  IF p_union_id IS NULL THEN RETURN; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.unions WHERE id = p_union_id) THEN RETURN; END IF;

  SELECT member_count INTO v_members
    FROM public.fn_batch_union_realtime_member_counts(ARRAY[p_union_id]);
  v_members := COALESCE(v_members, 0);
  v_level := public.fn_club_level_for_members(v_members::integer);

  SELECT count(DISTINCT uc.club_id),
         COALESCE(sum(c.admin_count), 0),
         COALESCE(sum(c.super_agent_count), 0),
         COALESCE(sum(c.agent_count), 0)
    INTO v_clubs, v_admins, v_supers, v_agents
    FROM public.union_clubs uc
    JOIN public.clubs c ON c.id = uc.club_id
   WHERE uc.union_id = p_union_id;
  v_units := (v_admins * 1.00) + (v_supers * 1.00) + (v_agents * 0.25);
  v_units_up := CEIL(v_units);
  v_hlevel := 1;
  FOR v_cursor IN 1..50 LOOP
    IF v_units_up >= ROUND(2 * POWER(1.086, v_cursor - 1)) THEN v_hlevel := v_cursor; ELSE EXIT; END IF;
  END LOOP;

  UPDATE public.unions SET
    member_count               = v_members,
    total_players              = v_members,
    club_count                 = v_clubs,
    level                      = v_level,
    player_level               = v_level,
    player_threshold_current   = public.fn_club_level_min_members(v_level),
    player_threshold_next      = public.fn_club_level_min_members(v_level + 1),
    total_admins               = v_admins,
    total_super_agents         = v_supers,
    total_agents               = v_agents,
    hierarchy_units            = v_units,
    hierarchy_units_rounded_up = v_units_up,
    hierarchy_level            = v_hlevel,
    hierarchy_threshold_current = ROUND(2 * POWER(1.086, v_hlevel - 1)),
    hierarchy_threshold_next    = ROUND(2 * POWER(1.086, LEAST(v_hlevel, 49))),
    updated_at                 = now()
  WHERE id = p_union_id;
END;
$function$;

-- fn_batch_union_realtime_member_counts(uuid[]) 0a1293119a48dafffe65085e2eaafb63
CREATE OR REPLACE FUNCTION public.fn_batch_union_realtime_member_counts(p_union_ids uuid[])
 RETURNS TABLE(union_id uuid, member_count bigint)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
  -- One person is one member, however many of the union's clubs they belong
  -- to (2026-10-18), plus the display boost of each member club.
  SELECT requested.union_id,
         ((SELECT count(DISTINCT cm.user_id)
             FROM public.union_clubs uc
             JOIN public.club_members cm ON cm.club_id = uc.club_id
              AND (cm.status IS NULL OR cm.status IN ('active', 'approved'))
            WHERE uc.union_id = requested.union_id)
          + COALESCE((SELECT sum(b.boost)
                        FROM public.union_clubs uc
                        JOIN public.club_display_member_boost b ON b.club_id = uc.club_id
                       WHERE uc.union_id = requested.union_id), 0))::bigint
    FROM (SELECT DISTINCT r.union_id FROM unnest(p_union_ids) r(union_id)) requested;
$function$;

-- fn_bbj_parked_reserve(uuid,text) 0422448da8762dedc060b3e1ddc9857d
CREATE OR REPLACE FUNCTION public.fn_bbj_parked_reserve(p_pool_id uuid, p_bank text)
 RETURNS numeric
 LANGUAGE sql
 SET search_path TO 'public'
AS $function$
  -- A parked refund remains in this bank but is already owed, not spendable.
  -- Financial callers must hold bbj_pools FOR UPDATE before reading it.
  SELECT COALESCE(sum(u.amount),0) FROM public.bbj_unclaimed_shares u
  JOIN public.bbj_payouts p ON p.id=u.payout_id
  WHERE u.pool_id=p_pool_id AND u.paid_at IS NULL
    AND (CASE WHEN p.kind='mini' THEN 'backup' ELSE 'main' END)=p_bank;
$function$;

-- fn_bbj_pool_for_club(uuid) 537fde2b00717419a1eeee56966ce7db
CREATE OR REPLACE FUNCTION public.fn_bbj_pool_for_club(p_club_id uuid)
 RETURNS TABLE(pool_id uuid, main_balance numeric, backup_balance numeric, promo_balance numeric, is_union_pool boolean, union_id uuid)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
 WITH club AS (
  SELECT c.id,c.union_id,c.asset,c.is_platform FROM public.clubs c WHERE c.id=p_club_id
 ), pools AS (
  SELECT bp.id AS pool_id,bp.main_balance,bp.backup_balance,bp.promo_balance,
    bp.union_id IS NOT NULL AS is_union_pool,bp.union_id
  FROM public.bbj_pools bp,club
  WHERE bp.status='active' AND club.asset IS DISTINCT FROM 'diamonds'
    AND ((club.union_id IS NOT NULL AND bp.union_id=club.union_id)
      OR (club.union_id IS NULL AND bp.club_id=club.id))
  UNION ALL
  SELECT j.id,public.fn_poker_diamond_jackpot_bank(j.id,'main')::numeric,
    public.fn_poker_diamond_jackpot_bank(j.id,'backup')::numeric,
    public.fn_poker_diamond_jackpot_bank(j.id,'promotional')::numeric,false,NULL::uuid
  FROM public.poker_diamond_jackpot_pools j,club
  WHERE club.asset='diamonds' AND club.is_platform IS TRUE AND club.union_id IS NULL
    AND j.arena_id=club.id AND j.status='active'
    AND public.fn_ca_diamond_economic_on('bbj_enabled')
 )
 SELECT p.pool_id,p.main_balance,p.backup_balance,p.promo_balance,p.is_union_pool,p.union_id
 FROM pools p ORDER BY p.is_union_pool DESC LIMIT 1;
$function$;

-- fn_bbj_set_club_mini_enabled(uuid,boolean) 575a3d20ec905473ed2902d817abfeb8
CREATE OR REPLACE FUNCTION public.fn_bbj_set_club_mini_enabled(p_club_id uuid, p_enabled boolean)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_union uuid; v_pool uuid; v_now boolean; v_actor uuid;
BEGIN
  IF p_club_id IS NULL OR p_enabled IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'club_and_state_required');
  END IF;

  /* WHO IS ASKING, named here rather than only inside fn_is_club_admin_uid.
     It comes from the session, never from a parameter: a caller-supplied id is
     a caller-supplied answer. */
  v_actor := auth.uid();
  IF v_actor IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'not_signed_in');
  END IF;

  SELECT c.union_id INTO v_union FROM public.clubs c WHERE c.id = p_club_id;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'club_not_found');
  END IF;

  /* WHO MAY SET IT. Dan, 2026-09-11: "club admin, owner or co owner have
     access to all features and details like that, create a table, edit
     settings etc." fn_is_club_admin_uid is exactly that set - read, not
     assumed: role IN ('owner','co_owner','admin','manager') AND an active
     membership - and it reads auth.uid(), the same actor named above. */
  IF NOT public.fn_is_club_admin_uid(p_club_id) THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'not_a_club_admin');
  END IF;

  /* A UNION CLUB DOES NOT OWN THIS SWITCH. AFTER the authorization checks,
     deliberately: a stranger must not learn a club's union shape from a
     refusal. */
  IF v_union IS NOT NULL THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'union_club_follows_the_union',
                              'union_id', v_union);
  END IF;

  SELECT id INTO v_pool FROM public.bbj_pools
   WHERE club_id = p_club_id AND union_id IS NULL AND status = 'active'
   ORDER BY created_at LIMIT 1;

  /* NO POOL YET IS NOT AN ERROR, and it must not silently drop the setting. */
  IF v_pool IS NULL THEN
    INSERT INTO public.bbj_pools
      (club_id, pool_amount, main_balance, backup_balance, promo_balance,
       hands_contributed, status, mini_enabled)
    VALUES (p_club_id, 0, 0, 0, 0, 0, 'active', p_enabled)
    RETURNING id INTO v_pool;
  ELSE
    UPDATE public.bbj_pools
       SET mini_enabled = p_enabled, updated_at = now()
     WHERE id = v_pool;
  END IF;

  SELECT COALESCE(mini_enabled, true) INTO v_now FROM public.bbj_pools WHERE id = v_pool;
  RETURN jsonb_build_object('ok', true, 'pool_id', v_pool, 'mini_enabled', v_now);
END;
$function$;

-- fn_ca_autoledger() ceb53c916648f025bdae6fe0e03e5e8b
CREATE OR REPLACE FUNCTION public.fn_ca_autoledger()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  spec text; col text; acct text;
  o jsonb; nn jsonb;
  d numeric; oldv numeric; newv numeric;
  cat text; cp text; cpid uuid; cplbl text;
  v_club uuid; v_union uuid; v_entity uuid; v_guc_club uuid;
  actor uuid;
  v_st text; v_msg text;
BEGIN
  IF current_setting('app.ledger_autoskip_' || TG_TABLE_NAME, true) = '1' THEN
    RETURN NEW;
  END IF;

  o  := CASE WHEN TG_OP = 'INSERT' THEN '{}'::jsonb ELSE to_jsonb(OLD) END;
  nn := to_jsonb(NEW);

  cat := COALESCE(NULLIF(current_setting('app.ledger_category', true), ''), 'adjustment');
  cp  := COALESCE(NULLIF(current_setting('app.ledger_counterparty', true), ''), 'settlement_suspense');
  BEGIN
    cpid := NULLIF(current_setting('app.ledger_counterparty_entity', true), '')::uuid;
  EXCEPTION WHEN OTHERS THEN cpid := NULL;
  END;
  /* THE COUNTERPARTY NAMES ITS COLUMN (2026-10-04). A union wallet holds six
     balances and a promo bank lives on three kinds of owner, so the side this
     trigger writes for a declared union_wallet or promo_wallet counterparty
     carries the column the caller declared on app.ledger_counterparty_label.
     A label that cannot belong to the declared counterparty is not written:
     a stale declaration never names the wrong account. */
  cplbl := NULLIF(current_setting('app.ledger_counterparty_label', true), '');
  cplbl := CASE
    WHEN cp = 'union_wallet' AND cplbl LIKE 'union_wallets.%' THEN cplbl
    WHEN cp = 'bbj_pool' AND cplbl = 'bbj_pools.main_balance' THEN cplbl
    WHEN cp = 'promo_wallet' AND cplbl IN ('clubs.promo_balance', 'agents.promo_wallet_balance',
                                           'union_wallets.promo_wallet') THEN cplbl
    ELSE NULL END;
  actor := COALESCE(auth.uid(), '2d1cd6c3-5700-4af9-a271-d4863fdab20d'::uuid);

  /* THE JOURNAL LEG NAMES THE CLUB THE MONEY LANDED IN (2026-09-20).
     union_wallets and unions are the only autoledgered tables with no
     club_id column - `nn ? 'club_id'` is key EXISTENCE, so a table
     that has the column takes the arm above even when it is NULL. Before
     today every leg journalled from those two was written club-less, and
     fn_chip_drift_since_baseline filters movements on club_id IS NOT
     NULL while counting the balance they explain, so correctly paid
     union-hosted prizes were reported as member drift.
     A payer that knows the club declares it on
     app.ledger_autoledger_club_id, transaction-scoped, and clears it
     beside the autoskips. It is deliberately NOT app.ledger_club_id:
     that name is taken and decides which club a WALLET credit is paid
     into (atomic_credit_wallet_and_log, atomic_deduct_wallet_and_log,
     log_wallet_transaction), so borrowing it would let a rakeback
     close's club leak onto a union leg and would move real money when
     cleared. Read through an exception guard exactly as cpid is above:
     a malformed value must never abort a chip movement. */
  BEGIN
    v_guc_club := NULLIF(current_setting('app.ledger_autoledger_club_id', true), '')::uuid;
  EXCEPTION WHEN OTHERS THEN v_guc_club := NULL;
  END;
  v_club := CASE
    WHEN TG_TABLE_NAME = 'clubs' THEN (nn->>'id')::uuid
    WHEN nn ? 'club_id' THEN NULLIF(nn->>'club_id','')::uuid
    ELSE v_guc_club END;
  v_union := CASE
    WHEN TG_TABLE_NAME = 'unions' THEN (nn->>'id')::uuid
    WHEN nn ? 'union_id' THEN NULLIF(nn->>'union_id','')::uuid
    ELSE NULL END;
  v_entity := CASE
    WHEN TG_TABLE_NAME = 'agents' THEN NULLIF(nn->>'user_id','')::uuid
    WHEN TG_TABLE_NAME = 'club_members' THEN NULLIF(nn->>'user_id','')::uuid
    ELSE COALESCE(NULLIF(nn->>'id','')::uuid, v_club, v_union) END;

  FOR i IN 0 .. TG_NARGS - 1 LOOP
    spec := TG_ARGV[i];
    col  := split_part(spec, '=', 1);
    acct := split_part(spec, '=', 2);
    oldv := COALESCE(NULLIF(o->>col,'')::numeric, 0);
    newv := COALESCE(NULLIF(nn->>col,'')::numeric, 0);
    d := round(newv - oldv, 2);
    CONTINUE WHEN d = 0;
    /* THE AUTOLEDGER NEVER JOURNALS AN ACCOUNT TO ITSELF (2026-10-15). A leg
       whose counterparty is this very account, unlabelled, is from and to the
       same account (2026-10-06 15:42 KF player to three club treasuries;
       2026-09-17 16:39/16:41 treasury to promo). It nets to zero in every
       tally, so it is not written. A bbj_pool, a union_wallet and a promo bank
       off a club hold more than one column under one key, and their bare
       self-legs are the only record of which column moved: kept. */
    CONTINUE WHEN cp = acct AND cpid IS NOT DISTINCT FROM v_entity AND cplbl IS NULL
              AND acct NOT IN ('bbj_pool', 'union_wallet')
              AND (acct <> 'promo_wallet' OR TG_TABLE_NAME = 'clubs');

    BEGIN
      INSERT INTO public.chip_ledger
        (performed_by, from_type, from_entity_id, from_label,
         to_type, to_entity_id, to_label,
         amount, category, club_id, union_id, description,
         pre_from_balance, post_from_balance, pre_to_balance, post_to_balance)
      VALUES (actor,
        CASE WHEN d > 0 THEN cp   ELSE acct END,
        CASE WHEN d > 0 THEN cpid ELSE v_entity END,
        CASE WHEN d > 0 THEN cplbl ELSE TG_TABLE_NAME || '.' || col END,
        CASE WHEN d > 0 THEN acct ELSE cp END,
        CASE WHEN d > 0 THEN v_entity ELSE cpid END,
        CASE WHEN d > 0 THEN TG_TABLE_NAME || '.' || col ELSE cplbl END,
        abs(d), cat, v_club, v_union,
        'auto-ledgered ' || TG_TABLE_NAME || '.' || col || ' delta ' || d::text,
        CASE WHEN d < 0 THEN oldv END, CASE WHEN d < 0 THEN newv END,
        CASE WHEN d > 0 THEN oldv END, CASE WHEN d > 0 THEN newv END);
    EXCEPTION WHEN OTHERS THEN
      -- A journal failure must abort the enclosing chip movement.
      -- Preserve SQLSTATE so the existing caller can retry the whole operation.
      RAISE;
    END;
  END LOOP;

  RETURN NEW;
END $function$;

-- fn_ca_declare_ledger(text,text,uuid,uuid,text,text[]) 2eb458ce27b0116d2f7ad4603ca719dd
CREATE OR REPLACE FUNCTION public.fn_ca_declare_ledger(p_category text, p_counterparty text, p_counterparty_entity uuid DEFAULT NULL::uuid, p_settlement_id uuid DEFAULT NULL::uuid, p_idempotency_key text DEFAULT NULL::text, p_autoskip_tables text[] DEFAULT NULL::text[])
 RETURNS void
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$
DECLARE
  v_t text;
BEGIN
  -- validate against the LIVE vocabulary so this can never lag a CHECK change
  IF p_category IS NULL OR NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conrelid = 'public.chip_ledger'::regclass
       AND conname = 'chip_ledger_category_check'
       AND pg_get_constraintdef(oid) LIKE '%''' || p_category || '''%') THEN
    RAISE EXCEPTION 'fn_ca_declare_ledger: category % is not in the ledger vocabulary - add it to chip_ledger_category_check FIRST, then declare it', p_category;
  END IF;
  IF p_counterparty IS NULL OR NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conrelid = 'public.chip_ledger'::regclass
       AND conname = 'chip_ledger_from_type_check'
       AND pg_get_constraintdef(oid) LIKE '%''' || p_counterparty || '''%') THEN
    RAISE EXCEPTION 'fn_ca_declare_ledger: counterparty % is not in the ledger vocabulary - add it to the from/to type CHECKs FIRST, then declare it', p_counterparty;
  END IF;

  PERFORM set_config('app.ledger_category', p_category, true);
  PERFORM set_config('app.ledger_counterparty', p_counterparty, true);
  PERFORM set_config('app.ledger_counterparty_entity',
                     COALESCE(p_counterparty_entity::text, ''), true);
  /* A COUNTERPARTY NAMES ITS COLUMN, AND A NEW DECLARATION FORGETS THE LAST
     ONE'S (2026-10-04). A union wallet holds six balances; the caller whose
     counterparty is one of them names it on app.ledger_counterparty_label
     after this call, and fn_ca_autoledger writes it on that side. */
  PERFORM set_config('app.ledger_counterparty_label', '', true);
  IF p_settlement_id IS NOT NULL THEN
    PERFORM set_config('app.ledger_settlement', p_settlement_id::text, true);
  END IF;
  IF p_idempotency_key IS NOT NULL THEN
    PERFORM set_config('app.ledger_idempotency_key', p_idempotency_key, true);
  END IF;
  IF p_autoskip_tables IS NOT NULL THEN
    FOREACH v_t IN ARRAY p_autoskip_tables LOOP
      IF v_t !~ '^[a-z_]+$' THEN
        RAISE EXCEPTION 'fn_ca_declare_ledger: bad autoskip table name %', v_t;
      END IF;
      PERFORM set_config('app.ledger_autoskip_' || v_t, '1', true);
    END LOOP;
  END IF;
END $function$;

-- fn_ca_ledger_declaration_restore(jsonb) ead8093832ebe1845217bbe91ba81361
CREATE OR REPLACE FUNCTION public.fn_ca_ledger_declaration_restore(p_saved jsonb)
 RETURNS void
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$
DECLARE
  r record;
BEGIN
  FOR r IN SELECT key, value FROM jsonb_each_text(COALESCE(p_saved, '{}'::jsonb)) LOOP
    IF r.key !~ '^app\.ledger_(category|counterparty|counterparty_entity|counterparty_label|autoskip_[a-z_]+)$' THEN
      RAISE EXCEPTION 'fn_ca_ledger_declaration_restore: % is not a ledger declaration setting', r.key;
    END IF;
    PERFORM set_config(r.key, COALESCE(r.value, ''), true);
  END LOOP;
END $function$;

-- fn_ca_ledger_declaration_save(text[]) a11c4a4d59384037d4fdc62a1c9ba899
CREATE OR REPLACE FUNCTION public.fn_ca_ledger_declaration_save(p_autoskip_tables text[] DEFAULT NULL::text[])
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE
 SET search_path TO 'public'
AS $function$
DECLARE
  v jsonb;
  t text;
BEGIN
  v := jsonb_build_object(
    'app.ledger_category',            COALESCE(current_setting('app.ledger_category', true), ''),
    'app.ledger_counterparty',        COALESCE(current_setting('app.ledger_counterparty', true), ''),
    'app.ledger_counterparty_entity', COALESCE(current_setting('app.ledger_counterparty_entity', true), ''),
    'app.ledger_counterparty_label',  COALESCE(current_setting('app.ledger_counterparty_label', true), ''));
  IF p_autoskip_tables IS NOT NULL THEN
    FOREACH t IN ARRAY p_autoskip_tables LOOP
      IF t !~ '^[a-z_]+$' THEN
        RAISE EXCEPTION 'fn_ca_ledger_declaration_save: bad autoskip table name %', t;
      END IF;
      v := v || jsonb_build_object('app.ledger_autoskip_' || t,
                                   COALESCE(current_setting('app.ledger_autoskip_' || t, true), ''));
    END LOOP;
  END IF;
  RETURN v;
END $function$;

-- fn_ca_union_join_removes_club_games() 854e044e7726e9009b5115254bfce9e2
CREATE OR REPLACE FUNCTION public.fn_ca_union_join_removes_club_games()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_blocking integer;
  v_tables jsonb;
  r record;
BEGIN
  IF NEW.club_id IS NULL OR NEW.club_id = NEW.union_id THEN
    RETURN NEW;
  END IF;
  IF TG_OP = 'UPDATE' AND NEW.club_id IS NOT DISTINCT FROM OLD.club_id
     AND NEW.union_id IS NOT DISTINCT FROM OLD.union_id THEN
    RETURN NEW;
  END IF;

  -- Club events that cannot be removed without moving players' money.
  SELECT count(*) INTO v_blocking
    FROM public.tournaments t
   WHERE (t.club_id = NEW.club_id
          OR t.schedule_id IN (SELECT s.id FROM public.tournament_schedules s WHERE s.club_id = NEW.club_id))
     AND upper(coalesce(t.status, '')) NOT IN ('COMPLETED','COMPLETING','CANCELLED','CANCELED','FAILED')
     AND (upper(coalesce(t.status, '')) IN ('RUNNING','STARTING','PAUSED','FINAL_TABLE','BREAK')
          OR EXISTS (SELECT 1 FROM public.tournament_players p WHERE p.tournament_id = t.id));
  IF v_blocking > 0 THEN
    RAISE EXCEPTION USING
      ERRCODE = 'check_violation',
      MESSAGE = 'This club still has tournaments with players and cannot join a union yet.',
      DETAIL  = format('%s club tournament(s) are running or have entrants.', v_blocking),
      HINT    = 'Every club cash game and tournament is removed before a club joins a union. Let them finish or cancel them first.';
  END IF;

  UPDATE public.tournament_schedules
     SET active = false
   WHERE club_id = NEW.club_id AND active;

  -- Every not-started club event goes through the one cancellation authority,
  -- which writes the immutable receipt (none of these has an entrant).
  FOR r IN
    SELECT t.id FROM public.tournaments t
     WHERE (t.club_id = NEW.club_id
            OR t.schedule_id IN (SELECT s.id FROM public.tournament_schedules s WHERE s.club_id = NEW.club_id))
       AND upper(coalesce(t.status, '')) NOT IN ('COMPLETED','COMPLETING','CANCELLED','CANCELED','FAILED')
     ORDER BY t.id
  LOOP
    BEGIN
      PERFORM set_config('app.managed_game_lifecycle', 'on', true);
      PERFORM public.atomic_cancel_tournament(r.id, NULL);
      PERFORM set_config('app.managed_game_lifecycle', '', true);
    EXCEPTION WHEN OTHERS THEN
      RAISE EXCEPTION USING
        ERRCODE = 'check_violation',
        MESSAGE = 'A club tournament could not be removed, so the club cannot join a union yet.',
        DETAIL  = format('tournament %s: %s', r.id, SQLERRM),
        HINT    = 'Every club cash game and tournament is removed before a club joins a union. Cancel it first.';
    END;
  END LOOP;

  -- Closing tables marks them deleted: the sanctioned managed-game lifecycle
  -- door (fn_guard_managed_game_lifecycle), open for this step only.
  PERFORM set_config('app.managed_game_lifecycle', 'on', true);
  v_tables := public.fn_union_close_club_tables_for_join(NEW.club_id);
  IF NOT coalesce((v_tables->>'success')::boolean, false) THEN
    RAISE EXCEPTION 'Club cash games could not be closed before the union join: %', v_tables
      USING ERRCODE = 'check_violation';
  END IF;
  PERFORM set_config('app.managed_game_lifecycle', '', true);

  RETURN NEW;
END
$function$;

-- fn_ca_union_member_schedule_cannot_spawn() 3aa3bf02e7e3029aa84defd44541e72c
CREATE OR REPLACE FUNCTION public.fn_ca_union_member_schedule_cannot_spawn()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
  IF NEW.schedule_id IS NOT NULL AND EXISTS (
       SELECT 1 FROM public.tournament_schedules s
         JOIN public.union_clubs uc ON uc.club_id = s.club_id AND uc.club_id <> uc.union_id
        WHERE s.id = NEW.schedule_id) THEN
    RAISE EXCEPTION USING
      ERRCODE = 'check_violation',
      MESSAGE = 'A club in a union cannot spawn events from its own schedule.';
  END IF;
  RETURN NEW;
END
$function$;

-- fn_ca_union_member_schedule_stays_off() a81048d5f0e4f0bce8b5970f83a75b1a
CREATE OR REPLACE FUNCTION public.fn_ca_union_member_schedule_stays_off()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
  IF NEW.active AND EXISTS (SELECT 1 FROM public.union_clubs uc
                             WHERE uc.club_id = NEW.club_id AND uc.club_id <> uc.union_id) THEN
    RAISE EXCEPTION USING
      ERRCODE = 'check_violation',
      MESSAGE = 'A club in a union cannot run its own tournament schedule.',
      HINT    = 'Club games stop when a club joins a union; the union runs the schedule.';
  END IF;
  RETURN NEW;
END
$function$;

-- fn_close_club_wallets_on_union_join(uuid,uuid) 419e7065873b03e51b2532db2f7e4a70
CREATE OR REPLACE FUNCTION public.fn_close_club_wallets_on_union_join(p_club_id uuid, p_union_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_spin jsonb;
  v_bbj_main numeric := 0; v_bbj_backup numeric := 0; v_bbj_promo numeric := 0;
  v_bbj_total numeric := 0; v_club_promo numeric := 0;
  v_keep_main numeric; v_keep_backup numeric; v_pool_id uuid; v_union_pool uuid; v_after numeric; v_treasury numeric;
  v_saved jsonb;
BEGIN
  IF p_club_id IS NULL OR p_union_id IS NULL OR p_club_id = p_union_id THEN
    RETURN jsonb_build_object('ok', true, 'reason', 'nothing_to_close');
  END IF;

  v_spin := public.fn_spin_absorb_club_pool_into_union(p_club_id, p_union_id);

  SELECT id, COALESCE(main_balance,0), COALESCE(backup_balance,0), COALESCE(promo_balance,0)
    INTO v_pool_id, v_bbj_main, v_bbj_backup, v_bbj_promo
    FROM public.bbj_pools
   WHERE club_id = p_club_id AND union_id IS NULL
   FOR UPDATE;

  IF v_pool_id IS NOT NULL THEN
    v_keep_main := public.fn_bbj_parked_reserve(v_pool_id,'main');
    v_keep_backup := public.fn_bbj_parked_reserve(v_pool_id,'backup');
    v_bbj_main := v_bbj_main-v_keep_main;
    v_bbj_backup := v_bbj_backup-v_keep_backup;
    IF v_bbj_main<0 OR v_bbj_backup<0 THEN
      RAISE EXCEPTION 'club jackpot bank cannot cover its parked obligations';
    END IF;
    v_bbj_total := v_bbj_main + v_bbj_backup + v_bbj_promo;
    SELECT id INTO v_union_pool FROM public.bbj_pools WHERE union_id = p_union_id LIMIT 1;

    /* THE JACKPOT BANK PAYS THE TREASURY, BY NAME (2026-10-02,
       20261002140203). One leg, BBJ pool -> club treasury; the pool's own
       journal stands down for the sweep below instead of booking a second
       leg. */
    v_saved := public.fn_ca_ledger_declaration_save(ARRAY['bbj_pools']);
    PERFORM public.fn_ca_declare_ledger('treasury_transfer', 'bbj_pool', v_pool_id,
                                        NULL, NULL, ARRAY['bbj_pools']);

    IF v_bbj_total > 0 THEN
      v_after := public.fn_spin_move_owner_wallet(p_club_id, 'club', 'chip_treasury', v_bbj_total);
      IF v_after IS NULL THEN
        RAISE EXCEPTION 'cannot pay the % BBJ balance of club % into its treasury', v_bbj_total, p_club_id;
      END IF;

      -- bbj_promo_sweep so fn_bbj_conservation_check counts this as OUTFLOW.
      -- Without this row the gap moves by exactly v_bbj_total and a correct
      -- transfer reads as a money leak.
      INSERT INTO public.chip_transactions
        (id, club_id, amount, transaction_type, notes, balance_after, metadata)
      VALUES (gen_random_uuid(), p_club_id, v_bbj_total, 'bbj_promo_sweep',
              format('BBJ, backup and promo closed into the club main bank on joining union %s - the club keeps these funds. Play moves to the union pool; this money does not.', p_union_id),
              v_after,
              jsonb_build_object('reason','union_join','union_id',p_union_id,
                                 'bbj_main',v_bbj_main,'bbj_backup',v_bbj_backup,
                                 'bbj_promo',v_bbj_promo,'club_pool_id',v_pool_id));
    END IF;

    UPDATE public.bbj_pools
       SET main_balance = v_keep_main, backup_balance = v_keep_backup, promo_balance = 0,
           status = 'retired',
           merged_into_pool_id = COALESCE(merged_into_pool_id, v_union_pool),
           updated_at = now()
     WHERE id = v_pool_id;

    PERFORM public.fn_ca_ledger_declaration_restore(v_saved);
  END IF;

  SELECT COALESCE(promo_balance,0) INTO v_club_promo
    FROM public.clubs WHERE id = p_club_id FOR UPDATE;

  IF v_club_promo > 0 THEN
    /* THE PROMO FLOAT PAYS THE TREASURY, BY NAME (2026-10-02,
       20261002140203). Two statements so each column is journalled once:
       the promo float is emptied under a declared club_treasury counterparty
       (one leg, promo wallet -> club treasury), then the treasury is
       credited with the clubs journal stood down. */
    v_saved := public.fn_ca_ledger_declaration_save(ARRAY['clubs']);
    PERFORM public.fn_ca_declare_ledger('treasury_transfer', 'club_treasury', p_club_id);

    UPDATE public.clubs
       SET promo_balance = 0
     WHERE id = p_club_id;

    PERFORM set_config('app.ledger_autoskip_clubs', '1', true);

    UPDATE public.clubs
       SET chip_treasury = COALESCE(chip_treasury,0) + v_club_promo
     WHERE id = p_club_id
     RETURNING chip_treasury INTO v_treasury;

    PERFORM public.fn_ca_ledger_declaration_restore(v_saved);

    INSERT INTO public.chip_transactions
      (id, club_id, amount, transaction_type, notes, balance_after, metadata)
    VALUES (gen_random_uuid(), p_club_id, v_club_promo, 'promo_closed_on_union_join',
            format('Club promo float closed into the main bank on joining union %s - the club keeps these funds to disburse at its own discretion', p_union_id),
            v_treasury,
            jsonb_build_object('reason','union_join','union_id',p_union_id));
  END IF;

  RETURN jsonb_build_object('ok', true, 'club_id', p_club_id, 'union_id', p_union_id,
    'spins', v_spin, 'bbj_swept', v_bbj_total, 'club_promo_swept', v_club_promo,
    'club_treasury_after', COALESCE(v_treasury, v_after));
END;
$function$;

-- fn_club_level_for_members(integer) 29da4c29ea51c677561ab6f1d2e7fc84
CREATE OR REPLACE FUNCTION public.fn_club_level_for_members(p_members integer)
 RETURNS smallint
 LANGUAGE sql
 STABLE
 SET search_path TO 'public'
AS $function$
  SELECT COALESCE(
    (SELECT MAX(level) FROM public.club_level_thresholds
      WHERE min_members <= GREATEST(COALESCE(p_members, 0), 0)),
    1::smallint);
$function$;

-- fn_club_level_min_members(integer) 1167d5120f25757905fc266edf4d39f1
CREATE OR REPLACE FUNCTION public.fn_club_level_min_members(p_level integer)
 RETURNS integer
 LANGUAGE sql
 STABLE
 SET search_path TO 'public'
AS $function$
  SELECT COALESCE(
    (SELECT min_members FROM public.club_level_thresholds
      WHERE level = LEAST(GREATEST(COALESCE(p_level, 1), 1),
                          (SELECT MAX(level) FROM public.club_level_thresholds))),
    0);
$function$;

-- fn_club_settlement_floor_week(uuid) 9e7e293af19b244b2176c27e62f678e4
CREATE OR REPLACE FUNCTION public.fn_club_settlement_floor_week(p_club_id uuid)
 RETURNS timestamp with time zone
 LANGUAGE sql
 STABLE
 SET search_path TO 'public'
AS $function$
  SELECT CASE
    WHEN public.fn_union_week_start(f.earliest_period_start) < f.earliest_period_start
      THEN public.fn_union_week_start(public.fn_union_week_start(f.earliest_period_start)+interval '8 days')
    ELSE public.fn_union_week_start(f.earliest_period_start)
  END
  FROM public.club_settlement_floor f
  WHERE f.club_id = p_club_id
$function$;

-- fn_club_union_join_blockers(uuid) 1231e7223d37d07fa5f50d4501418acc
CREATE OR REPLACE FUNCTION public.fn_club_union_join_blockers(p_club_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_treasury    numeric := 0;
  v_club_promo  numeric := 0;
  v_people      numeric := 0;
  v_people_n    int     := 0;
  v_horses      numeric := 0;
  v_horses_n    int     := 0;
  v_agents      numeric := 0;
  v_agents_n    int     := 0;
  v_felt        numeric := 0;
  v_felt_n      int     := 0;
  v_bbj         numeric := 0;
  v_total       numeric := 0;
BEGIN
  SELECT COALESCE(chip_treasury, 0), COALESCE(promo_balance, 0)
    INTO v_treasury, v_club_promo
    FROM clubs WHERE id = p_club_id;

  SELECT COALESCE(SUM(bal), 0), COUNT(*) FILTER (WHERE bal <> 0)
    INTO v_people, v_people_n
    FROM (
      SELECT COALESCE(cm.chip_balance,0) + COALESCE(cm.held_chips,0)
           + COALESCE(cm.locked_chips,0) + COALESCE(cm.promo_balance,0) AS bal
        FROM club_members cm
        LEFT JOIN profiles p ON p.id = cm.user_id
       WHERE cm.club_id = p_club_id
         AND NOT COALESCE(cm.is_bot, false)
         AND NOT COALESCE(p.is_horse, false)
    ) s;

  -- Reported, never blocking. Dan 2026-08-26: "horses keep all there chips."
  SELECT COALESCE(SUM(bal), 0), COUNT(*) FILTER (WHERE bal <> 0)
    INTO v_horses, v_horses_n
    FROM (
      SELECT COALESCE(cm.chip_balance,0) + COALESCE(cm.held_chips,0)
           + COALESCE(cm.locked_chips,0) + COALESCE(cm.promo_balance,0) AS bal
        FROM club_members cm
        LEFT JOIN profiles p ON p.id = cm.user_id
       WHERE cm.club_id = p_club_id
         AND (COALESCE(cm.is_bot, false) OR COALESCE(p.is_horse, false))
    ) s;

  SELECT COALESCE(SUM(bal), 0), COUNT(*) FILTER (WHERE bal <> 0)
    INTO v_agents, v_agents_n
    FROM (
      SELECT COALESCE(a.business_balance,0) + COALESCE(a.player_balance,0)
           + COALESCE(a.promo_balance,0) AS bal
        FROM agents a WHERE a.club_id = p_club_id
    ) s;

  -- Chips on the felt still block: a hand in progress is a player's money.
  -- A horse's seat is excluded along with the rest of its bankroll.
  SELECT COALESCE(SUM(ts.stack), 0), COUNT(*)
    INTO v_felt, v_felt_n
    FROM table_seats ts
    JOIN tables t ON t.id = ts.table_id
    LEFT JOIN profiles p ON p.id = ts.user_id
   WHERE t.club_id = p_club_id
     AND ts.left_at IS NULL
     AND COALESCE(ts.stack, 0) <> 0
     AND NOT COALESCE(p.is_horse, false);

  SELECT COALESCE(SUM(COALESCE(main_balance,0) + COALESCE(backup_balance,0)
                    + COALESCE(promo_balance,0)), 0)
    INTO v_bbj
    FROM bbj_pools WHERE club_id = p_club_id AND union_id IS NULL;

  -- v_horses is deliberately absent from this sum.
  v_total := v_treasury + v_club_promo + v_people + v_agents + v_felt + v_bbj;

  RETURN jsonb_build_object(
    'club_id',         p_club_id,
    'is_empty',        (v_total = 0),
    'total',           v_total,
    'club_treasury',   v_treasury,
    'club_promo',      v_club_promo,
    'member_wallets',  v_people,
    'member_count',    v_people_n,
    'horse_wallets',   v_horses,
    'horse_count',     v_horses_n,
    'horses_block',    false,
    'agent_wallets',   v_agents,
    'agent_count',     v_agents_n,
    'chips_on_felt',   v_felt,
    'open_seats',      v_felt_n,
    'bbj_pool',        v_bbj
  );
END;
$function$;

-- fn_enforce_club_enters_union_empty() 65a9db0989537c0a56ca6818fbbc79ee
CREATE OR REPLACE FUNCTION public.fn_enforce_club_enters_union_empty()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  b jsonb;
BEGIN
  IF NEW.club_id = NEW.union_id THEN
    RETURN NEW;
  END IF;

  -- Match the mint's row lock before checking the balances the union receives.
  PERFORM 1 FROM public.clubs WHERE id = NEW.club_id FOR UPDATE;
  b := public.fn_club_union_join_blockers(NEW.club_id);

  IF (b->>'is_empty')::boolean THEN
    RETURN NEW;
  END IF;

  RAISE EXCEPTION USING
    ERRCODE = 'check_violation',
    MESSAGE = 'This club still holds chips and cannot join a union yet.',
    DETAIL  = format(
      'treasury %s, club promo %s, member wallets %s across %s members, horse bankrolls %s across %s horses, agent wallets %s across %s agents, %s on the felt in %s open seats, BBJ pool %s. Total %s.',
      b->>'club_treasury', b->>'club_promo',
      b->>'member_wallets', b->>'member_count',
      b->>'horse_wallets', b->>'horse_count',
      b->>'agent_wallets', b->>'agent_count',
      b->>'chips_on_felt', b->>'open_seats',
      b->>'bbj_pool', b->>'total'),
    HINT    = 'Cash your players and agents down to zero, close the tables and empty the treasury first. Once the club is in the union, the union funds it.';
END;
$function$;

-- fn_enforce_table_union_ownership_update() 210f773b42237b874226747b29e672b3
CREATE OR REPLACE FUNCTION public.fn_enforce_table_union_ownership_update()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE v_union uuid;
BEGIN
  IF COALESCE(NEW.is_private, false) THEN
    NEW.union_id := NULL;
    RETURN NEW;
  END IF;
  IF NEW.club_id IS NOT NULL THEN
    SELECT uc.union_id INTO v_union FROM union_clubs uc WHERE uc.club_id = NEW.club_id LIMIT 1;
    IF v_union IS NOT NULL AND NEW.union_id IS DISTINCT FROM v_union THEN
      NEW.union_id := v_union;
    END IF;
  END IF;
  IF NEW.union_id IS NOT NULL
     AND EXISTS (SELECT 1 FROM clubs c WHERE c.id = NEW.union_id) THEN
    NEW.club_id := NEW.union_id;
  END IF;
  RETURN NEW;
END $function$;

-- fn_enforce_tournament_union_ownership_update() 5c7ea135e9566b108e96ed3af5a9f5d2
CREATE OR REPLACE FUNCTION public.fn_enforce_tournament_union_ownership_update()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE v_union uuid;
BEGIN
  IF COALESCE(NEW.is_private, false) THEN
    NEW.union_id := NULL;
    RETURN NEW;
  END IF;
  IF NEW.club_id IS NOT NULL THEN
    SELECT uc.union_id INTO v_union FROM union_clubs uc WHERE uc.club_id = NEW.club_id LIMIT 1;
    IF v_union IS NOT NULL AND NEW.union_id IS DISTINCT FROM v_union THEN
      NEW.union_id := v_union;
    END IF;
  END IF;
  IF NEW.union_id IS NOT NULL
     AND EXISTS (SELECT 1 FROM clubs c WHERE c.id = NEW.union_id) THEN
    NEW.club_id := NEW.union_id;
  END IF;
  RETURN NEW;
END $function$;

-- fn_guard_managed_game_lifecycle() 904ddd89157efa46894cb6e8e48f8d54
CREATE OR REPLACE FUNCTION public.fn_guard_managed_game_lifecycle()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$
DECLARE
  v_is_engine boolean := COALESCE(auth.role(), '') = 'service_role';
  v_managed_command boolean :=
    COALESCE(current_setting('app.managed_game_lifecycle', true), '') = 'on';
  v_protected_tournament_keys text[] := ARRAY[
    'name', 'start_time', 'max_players', 'buy_in_amount', 'buy_in_fee',
    'guaranteed_prize', 'late_reg_mins', 'starting_chips', 'blind_structure',
    'payout_structure', 'game_type', 'variant', 'tournament_type', 'is_rebuy',
    'rebuy_cost', 'rebuy_chips', 'rebuy_levels', 'add_on_available',
    'addon_cost', 'addon_chips', 'is_bounty', 'bounty_amount', 'is_pko',
    'is_mystery_bounty', 'mystery_bounty_min', 'mystery_bounty_max',
    'description', 'short_description', 'min_players', 'late_reg_levels',
    'is_reentry', 'max_rebuys', 'max_reentries', 'addon_levels',
    'addon_break_minutes', 'is_private', 'is_vip_only', 'ban_chat',
    'all_in_or_fold', 'label_as_new', 'hide_club_name', 'is_pinned',
    'action_time_seconds', 'table_size', 'accelerated_mtt', 'big_blind_ante',
    'authorized_to_register', 'early_bird_enabled', 'early_bird_chips',
    'bubble_protection', 'final_table_deal_enabled', 'restart_every_minutes',
    'synchronized_breaks', 'is_multi_day', 'total_days', 'is_xmtt',
    'union_id', 'satellite_target_id', 'satellite_seats', 'spin_type',
    'mystery_bounty_profile', 'mystery_bounty_activation',
    'mystery_bounty_activation_value', 'mystery_bounty_pool_percent',
    'mystery_bounty_top_percent', 'settings'
  ];
  v_original_abort_admission boolean := false;
  v_key text;
  v_new_document jsonb;
  v_old_document jsonb;
BEGIN
  IF TG_TABLE_NAME='tournaments' AND TG_OP='UPDATE' THEN
    IF public.fn_ca_owner_nightly_20k_admitted(OLD, NEW) THEN RETURN NEW; END IF;
  END IF;
  IF TG_TABLE_NAME='tournaments' THEN
    IF session_user='postgres' AND current_user='postgres'
       AND coalesce(current_setting('role',true),'none') IN ('none','postgres')
       AND auth.role() IS NULL
       AND current_setting('application_name')='apply-recorded-migration'
       AND OLD.late_reg_levels=12 AND NEW.late_reg_levels=10
       AND to_jsonb(NEW)=to_jsonb(public.fn_ca_ten_level_late_registration(OLD)) THEN
      RETURN NEW;
    END IF;
  END IF;
  IF TG_TABLE_NAME='tournaments' AND session_user='postgres' AND current_user='postgres'
     AND coalesce(current_setting('role',true),'none') IN ('none','postgres') AND auth.role() IS NULL
     AND NEW.status='CANCELLED' THEN
    SELECT EXISTS(SELECT 1 FROM smarter_private.tournament_abort_targets a
      JOIN public.engine_tournament_leases l ON l.tournament_id=a.tournament_id
      JOIN public.tournament_escrow e ON e.tournament_id=a.tournament_id
      WHERE a.tournament_id=NEW.id AND a.state='quiesced'
        AND ((a.receipt->>'mode'='started_operator_abort_admission' AND OLD.status IN ('RUNNING','BREAK','LATE_REG'))
          OR (a.receipt->>'mode'='owner_retirement_admission' AND OLD.status='COMPLETING'))
        AND (a.receipt->>'transaction_id')::bigint=txid_current()
        AND l.protocol_version=2 AND l.heartbeat_at>=clock_timestamp()-make_interval(secs=>public.fn_engine_lease_stale_seconds())
        AND a.quiescence->>'generation'=l.lease_generation::text
        AND e.enforced AND e.closed_at IS NOT NULL
        AND e.prize_balance=0 AND e.bounty_balance=0 AND e.fee_balance=0)
    INTO v_original_abort_admission;
  END IF;
  IF current_user = 'postgres' THEN
    IF TG_TABLE_NAME='tournaments' AND public.fn_ca_midway_free_buy_conversion_transition(to_jsonb(OLD),to_jsonb(NEW)) THEN RETURN NEW; END IF;
  END IF;

  IF TG_TABLE_NAME='tournaments' THEN
  IF current_user='postgres'
     AND OLD.id='6b72abc3-bd16-488c-aea5-54b1eace98d5'::uuid
     AND OLD.status='RUNNING' AND NEW.status='RUNNING'
     AND OLD.prize_pool=5000 AND NEW.prize_pool=4050
     AND OLD.guaranteed_prize=5000 AND NEW.guaranteed_prize=5000
     AND OLD.bounty_pool=950 AND NEW.bounty_pool=950
     AND OLD.prize_pool_finalized AND NEW.prize_pool_finalized
     AND (to_jsonb(NEW)-ARRAY['prize_pool','payout_structure'])
       =(to_jsonb(OLD)-ARRAY['prize_pool','payout_structure'])
     AND current_setting('app.owner_bounty_guarantee_correction',true)=
       'tourney:6b72abc3-bd16-488c-aea5-54b1eace98d5:owner_bounty_guarantee_20261102'
     AND EXISTS (
       SELECT 1 FROM public.chip_ledger l
       WHERE l.idempotency_key=current_setting('app.owner_bounty_guarantee_correction',true)
         AND l.tournament_id=OLD.id AND l.category='reversal' AND l.amount=950
         AND l.from_type='prize_liability' AND l.from_entity_id=OLD.id
         AND l.to_type='union_bank'
         AND l.to_entity_id='fade0000-0000-0000-0000-000000000001'::uuid
         AND l.metadata->>'kind'='owner_bounty_guarantee_correction'
         AND l.metadata->'tournament_before'=to_jsonb(OLD)
         AND l.metadata->'tournament_after'=to_jsonb(NEW)
         AND l.metadata->>'overlay_after'='1580'
         AND l.metadata->>'owner_instruction'=
           'go through and manually change the payout to the corrected 5000 prize pool and pay the overlay'
     ) THEN
    RETURN NEW;
  END IF;
  END IF;
  IF TG_TABLE_NAME = 'tables' THEN
    IF lower(COALESCE(NEW.status, '')) IN ('closed', 'deleted')
       AND lower(COALESCE(OLD.status, '')) NOT IN ('closed', 'deleted')
       AND EXISTS (
         SELECT 1
         FROM public.table_seats ts
         WHERE ts.table_id = NEW.id
           AND ts.left_at IS NULL
       ) THEN
      RAISE EXCEPTION 'This table cannot be closed while players are seated'
        USING ERRCODE = 'P0001';
    END IF;

    IF NOT v_is_engine
       AND NOT v_managed_command
       AND (
         lower(COALESCE(NEW.status, '')) = 'deleted'
         AND lower(COALESCE(OLD.status, '')) <> 'deleted'
         OR COALESCE(NEW.is_deleted, false) AND NOT COALESCE(OLD.is_deleted, false)
       ) THEN
      RAISE EXCEPTION 'Table lifecycle changes must use fn_close_managed_game'
        USING ERRCODE = '42501';
    END IF;
    RETURN NEW;
  END IF;

  IF TG_TABLE_NAME = 'tournaments'
     AND EXISTS (
       SELECT 1
       FROM public.tournament_players tp
       WHERE tp.tournament_id = NEW.id
     ) THEN
    IF NOT v_is_engine
       AND NOT v_original_abort_admission
       AND upper(COALESCE(NEW.status, '')) IN ('CANCELLED', 'CANCELED')
       AND upper(COALESCE(OLD.status, '')) NOT IN ('CANCELLED', 'CANCELED')
       AND COALESCE(current_setting('app.poker_diamond_staff_cancel', true), '') IS DISTINCT FROM NEW.id::text THEN
      RAISE EXCEPTION 'This tournament cannot be cancelled after a player has registered'
        USING ERRCODE = 'P0001';
    END IF;

    IF NOT v_is_engine THEN
      v_new_document := to_jsonb(NEW);
      v_old_document := to_jsonb(OLD);
      FOREACH v_key IN ARRAY v_protected_tournament_keys LOOP
        CONTINUE WHEN v_key = 'guaranteed_prize'
          AND current_user = 'postgres'
          AND COALESCE(current_setting('app.owner_remove_guarantee_over_1k', true), '') = 'on'
          AND upper(COALESCE(OLD.status, '')) IN ('ANNOUNCED', 'REGISTERING', 'SCHEDULED', 'PENDING')
          AND NOT COALESCE(OLD.prize_pool_finalized, false)
          AND COALESCE(OLD.guaranteed_prize, 0) > 1000
          AND COALESCE(NEW.guaranteed_prize, 0) = 0;
        CONTINUE WHEN v_key IN ('name', 'short_description', 'description')
          AND jsonb_typeof(v_old_document -> v_key) = 'string'
          AND (v_new_document ->> v_key) IS NOT DISTINCT FROM
              public.fn_ca_text_without_dollar(v_old_document ->> v_key);
        CONTINUE WHEN v_key = 'name'
          AND public.fn_ca_satellite_display_name(NEW.satellite_target_id, NEW.satellite_target) IS NOT NULL
          AND ((v_new_document ->> v_key) = public.fn_ca_satellite_display_name(NEW.satellite_target_id, NEW.satellite_target)
               OR (left(v_new_document ->> v_key, length(public.fn_ca_satellite_display_name(NEW.satellite_target_id, NEW.satellite_target)) + 2)
                     = public.fn_ca_satellite_display_name(NEW.satellite_target_id, NEW.satellite_target) || ' #'
                   AND substr(v_new_document ->> v_key, length(public.fn_ca_satellite_display_name(NEW.satellite_target_id, NEW.satellite_target)) + 3) ~ '^[0-9]+$'));
        CONTINUE WHEN v_key IN ('name', 'short_description', 'description')
          AND NEW.club_id IS NOT DISTINCT FROM OLD.club_id
          AND EXISTS (SELECT 1 FROM public.clubs c WHERE c.id = NEW.club_id AND c.asset = 'diamonds')
          AND jsonb_typeof(v_old_document -> v_key) = 'string'
          AND (v_new_document ->> v_key) IS NOT DISTINCT FROM
              public.fn_ca_diamond_guarantee_copy(v_old_document ->> v_key);
        CONTINUE WHEN v_key IN ('blind_structure', 'late_reg_mins', 'late_reg_levels', 'rebuy_levels')
          AND current_user = 'postgres'
          AND COALESCE(current_setting('app.lock_level_clock', true), '') = 'on'
          AND upper(COALESCE(OLD.status, '')) IN ('ANNOUNCED', 'REGISTERING', 'SCHEDULED', 'PENDING');
        CONTINUE WHEN v_key IN ('is_rebuy', 'is_reentry', 'rebuy_cost', 'rebuy_chips', 'rebuy_levels', 'max_rebuys', 'max_reentries')
          AND current_user = 'postgres'
          AND COALESCE(current_setting('app.bounty_rebuy_rule', true), '') = 'on'
          AND COALESCE(NEW.is_rebuy, false)
          AND upper(COALESCE(OLD.status, '')) IN ('ANNOUNCED', 'REGISTERING');
        CONTINUE WHEN v_key IN ('mystery_bounty_pool_percent', 'mystery_bounty_activation', 'mystery_bounty_activation_value', 'short_description')
          AND current_user = 'postgres'
          AND COALESCE(current_setting('app.mystery_terms_rule', true), '') = 'on'
          AND upper(COALESCE(OLD.status, '')) IN ('ANNOUNCED', 'REGISTERING');
        CONTINUE WHEN v_key='late_reg_mins' AND current_user='postgres'
          AND NEW.club_id IS NOT DISTINCT FROM OLD.club_id
          AND OLD.tournament_type='MTT' AND OLD.late_reg_mins=8
          AND OLD.late_reg_levels>0 AND NOT COALESCE(OLD.prize_pool_finalized,false)
          AND (OLD.status IN ('ANNOUNCED','REGISTERING') OR
               (OLD.status='RUNNING' AND COALESCE(OLD.current_level,0)<OLD.late_reg_levels))
          AND EXISTS(SELECT 1 FROM public.clubs c WHERE c.id=OLD.club_id AND c.asset='diamonds' AND c.is_platform IS TRUE)
          AND NEW.late_reg_mins=public.fn_ca_mtt_late_registration_minutes(OLD.blind_structure::jsonb,OLD.late_reg_levels);
        -- Operator display-name rename (name column only) before the event starts.
        CONTINUE WHEN v_key = 'name'
          AND current_user = 'postgres'
          AND COALESCE(current_setting('app.display_rename_rule', true), '') = 'on'
          AND NEW.club_id IS NOT DISTINCT FROM OLD.club_id
          AND jsonb_typeof(v_new_document -> v_key) = 'string'
          AND btrim(v_new_document ->> v_key) <> ''
          AND upper(COALESCE(OLD.status, '')) IN ('ANNOUNCED', 'REGISTERING');
        CONTINUE WHEN v_key = 'addon_break_minutes'
          AND current_user = 'postgres'
          AND COALESCE(current_setting('app.addon_break_rule', true), '') = 'on'
          AND NEW.addon_break_minutes = 1
          AND upper(COALESCE(OLD.status, '')) IN ('ANNOUNCED', 'REGISTERING');
        CONTINUE WHEN v_key = 'payout_structure'
          AND NOT COALESCE(OLD.prize_pool_finalized, false)
          AND NOT COALESCE(NEW.prize_pool_finalized, false)
          AND public.fn_safe_jsonb_array(NEW.payout_structure::text)
              IS NOT DISTINCT FROM public.fn_ca_provisional_payout_structure(NEW.id);
        IF (v_new_document -> v_key) IS DISTINCT FROM (v_old_document -> v_key) THEN
          RAISE EXCEPTION 'This tournament cannot be modified after a player has registered'
            USING ERRCODE = 'P0001';
        END IF;
      END LOOP;
    END IF;
  END IF;

  IF NOT v_is_engine
     AND NOT v_original_abort_admission
     AND NOT v_managed_command
     AND upper(COALESCE(NEW.status, '')) IN ('CANCELLED', 'CANCELED')
     AND upper(COALESCE(OLD.status, '')) NOT IN ('CANCELLED', 'CANCELED') THEN
    RAISE EXCEPTION 'Tournament lifecycle changes must use fn_close_managed_game'
      USING ERRCODE = '42501';
  END IF;

  RETURN NEW;
END;
$function$;

-- fn_live_table_count(uuid) 470b2aa27b72558cdbabccd4c16d5d48
CREATE OR REPLACE FUNCTION public.fn_live_table_count(p_club_id uuid)
 RETURNS integer
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  SELECT count(*)::int
    FROM tables t
   WHERE t.tournament_id IS NULL
     AND t.is_deleted IS NOT TRUE
     AND t.status NOT IN ('closed', 'deleted')
     AND (
       -- the club's own games (private club games included)
       t.club_id = p_club_id
       -- plus the union's games, if this club belongs to one
       OR t.union_id = (SELECT uc.union_id FROM union_clubs uc
                         WHERE uc.club_id = p_club_id LIMIT 1)
       -- the union's own container row: its games are keyed by union_id
       OR t.union_id = p_club_id
     );
$function$;

-- fn_receipted_tournament_is_immutable() 961aa627ed8cb88d11b4750ef3464be5
CREATE OR REPLACE FUNCTION public.fn_receipted_tournament_is_immutable()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
BEGIN
  IF upper(COALESCE(OLD.status::text,'')) IN
       ('COMPLETED','CANCELLED','CANCELED') THEN
    RAISE EXCEPTION 'terminal tournament % is immutable after closure',OLD.id
      USING ERRCODE = '55000';
  END IF;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END;
$function$;

-- fn_recompute_union_level_on_club_change() 102d867367cdc4e88cba99ecc53763c9
CREATE OR REPLACE FUNCTION public.fn_recompute_union_level_on_club_change()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$
DECLARE v_union_id uuid;
BEGIN
  IF TG_OP = 'DELETE' THEN v_union_id := OLD.union_id;
  ELSE                     v_union_id := NEW.union_id;
  END IF;
  BEGIN
    PERFORM public.recompute_union_levels(v_union_id);
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING 'fn_recompute_union_level_on_club_change failed for union=%: % (%)',
      v_union_id, SQLERRM, SQLSTATE;
  END;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END;
$function$;

-- fn_resolve_bbj_pool(uuid,uuid) fb66d9f2fb54713549bf48bce6633356
CREATE OR REPLACE FUNCTION public.fn_resolve_bbj_pool(p_table_id uuid, p_club_id uuid)
 RETURNS uuid
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$
DECLARE
  v_club uuid; v_union uuid; v_pool uuid; v_private boolean := false;
BEGIN
  SELECT t.club_id, t.union_id, COALESCE(t.is_private, false)
    INTO v_club, v_union, v_private
    FROM public.tables t WHERE t.id = p_table_id;
  v_club := COALESCE(v_club, p_club_id);

  -- UNION LAW: a private club game's BBJ never touches the union pool.
  IF v_private THEN
    v_union := NULL;
  ELSIF v_union IS NULL AND v_club IS NOT NULL THEN
    SELECT c.union_id INTO v_union FROM public.clubs c WHERE c.id = v_club;
  END IF;

  IF v_union IS NOT NULL THEN
    SELECT id INTO v_pool FROM public.bbj_pools
     WHERE club_id IS NULL AND union_id = v_union AND status = 'active';
    IF v_pool IS NULL THEN
      INSERT INTO public.bbj_pools (club_id, union_id, pool_amount, main_balance, backup_balance, promo_balance, hands_contributed, status)
      VALUES (NULL, v_union, 0, 0, 0, 0, 0, 'active')
      ON CONFLICT DO NOTHING;
      SELECT id INTO v_pool FROM public.bbj_pools
       WHERE club_id IS NULL AND union_id = v_union AND status = 'active';
    END IF;
  ELSIF v_club IS NOT NULL THEN
    SELECT id INTO v_pool FROM public.bbj_pools
     WHERE club_id = v_club AND status = 'active' ORDER BY created_at LIMIT 1;
    IF v_pool IS NULL THEN
      INSERT INTO public.bbj_pools (club_id, pool_amount, main_balance, backup_balance, promo_balance, hands_contributed, status)
      VALUES (v_club, 0, 0, 0, 0, 0, 'active')
      ON CONFLICT DO NOTHING;
      SELECT id INTO v_pool FROM public.bbj_pools
       WHERE club_id = v_club AND status = 'active' ORDER BY created_at LIMIT 1;
    END IF;
    IF v_pool IS NULL THEN
      -- Club pool exists but was retired when its balance was swept to the
      -- union. Revive it (at its current zero balance) for private-game BBJ.
      UPDATE public.bbj_pools SET status = 'active', updated_at = now()
       WHERE club_id = v_club
      RETURNING id INTO v_pool;
    END IF;
  ELSE
    RAISE EXCEPTION 'BBJ contribution with no resolvable club or union (table %)', p_table_id;
  END IF;

  RETURN v_pool;
END;
$function$;

-- fn_spin_absorb_club_pool_into_union(uuid,uuid) 8e5ae3e81141ac672da66413f61275e2
CREATE OR REPLACE FUNCTION public.fn_spin_absorb_club_pool_into_union(p_club_id uuid, p_union_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_bal numeric; v_seed numeric; v_after numeric; v_pool_id uuid; v_saved jsonb;
BEGIN
  IF p_club_id IS NULL OR p_union_id IS NULL OR p_club_id = p_union_id THEN
    RETURN jsonb_build_object('ok', true, 'reason', 'nothing_to_absorb');
  END IF;

  SELECT id, balance, seeded_amount INTO v_pool_id, v_bal, v_seed
    FROM public.spin_bonus_pools WHERE club_id = p_club_id FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', true, 'reason', 'club_had_no_pool');
  END IF;

  /* A pool below zero owes the house; paying it "into" the treasury would
     book a negative payment. No pool has ever been below zero (0 of 49 on
     2026-10-02); refuse by name rather than invent the rule here. */
  IF COALESCE(v_bal,0) < 0 THEN
    RAISE EXCEPTION 'spin_pool_below_zero_cannot_be_absorbed: club % pool %', p_club_id, v_bal
      USING ERRCODE = '23514';
  END IF;

  /* THE POOL PAYS THE TREASURY, BY NAME (2026-10-02, 20261002140203). One
     leg, spin reserve (this pool) -> club treasury; the pool's own journal
     stands down for the zeroing below instead of booking a second leg. */
  v_saved := public.fn_ca_ledger_declaration_save(ARRAY['spin_bonus_pools']);
  PERFORM public.fn_ca_declare_ledger('treasury_transfer', 'spin_reserve', v_pool_id,
                                      NULL, NULL, ARRAY['spin_bonus_pools']);

  IF COALESCE(v_bal,0) > 0 THEN
    v_after := public.fn_spin_move_owner_wallet(p_club_id, 'club', 'chip_treasury', v_bal);
    IF v_after IS NULL THEN
      RAISE EXCEPTION 'cannot return the % Spins balance of club % to its treasury', v_bal, p_club_id;
    END IF;

    INSERT INTO public.spin_reserve_ledger (club_id, kind, amount, balance_after, note)
    VALUES (p_club_id, 'merge', -v_bal, 0,
            format('Spins wallet closed on joining union %s - entire balance (including %s of outstanding seed) paid to the club main bank, to keep or disburse at its own discretion',
                   p_union_id, COALESCE(v_seed,0)));
  END IF;

  UPDATE public.spin_bonus_pools
     SET balance = 0, seeded_amount = 0, required_seed_at_activation = 0,
         seed_source_wallet = NULL, offered_max_stake = 0,
         is_active = false, deactivated_at = now(), updated_at = now()
   WHERE club_id = p_club_id;

  PERFORM public.fn_ca_ledger_declaration_restore(v_saved);

  RETURN jsonb_build_object('ok', true, 'club_id', p_club_id, 'union_id', p_union_id,
    'paid_to_main_bank', COALESCE(v_bal,0), 'club_treasury_after', v_after);
END;
$function$;

-- fn_spin_activate(uuid,numeric,numeric,text,uuid) 05a8ad6cc740da6add15819d185e8c91
CREATE OR REPLACE FUNCTION public.fn_spin_activate(p_club_id uuid, p_seed_amount numeric, p_offered_max_stake numeric, p_source_wallet text, p_actor uuid DEFAULT NULL::uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_owner uuid; v_kind text; v_required numeric; v_seed numeric;
  v_wallet_after numeric; v_bal numeric; v_active boolean; v_activated timestamptz;
  v_outstanding numeric; v_prev_wallet text; v_still_needed numeric;
  v_pool_id uuid; v_saved jsonb;
BEGIN
  IF COALESCE(p_offered_max_stake,0) <= 0 THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'max_stake_must_be_positive');
  END IF;

  v_owner    := public.fn_spin_reserve_pool(p_club_id);
  v_kind     := public.fn_spin_owner_kind(v_owner);
  v_required := public.fn_spin_required_seed(p_offered_max_stake);

  IF v_required <= 0 THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'max_stake_too_small',
      'offered_max_stake', p_offered_max_stake);
  END IF;

  v_seed := round(COALESCE(p_seed_amount, 0), 2);

  SELECT id, is_active, activated_at, seeded_amount, seed_source_wallet
    INTO v_pool_id, v_active, v_activated, v_outstanding, v_prev_wallet
    FROM public.spin_bonus_pools WHERE club_id = v_owner FOR UPDATE;

  IF COALESCE(v_active,false) AND v_activated IS NOT NULL THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'already_active', 'owner_id', v_owner);
  END IF;

  IF COALESCE(v_outstanding,0) > 0
     AND v_prev_wallet IS NOT NULL
     AND v_prev_wallet <> p_source_wallet THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'seed_outstanding_to_another_wallet',
      'outstanding', v_outstanding, 'owed_to', v_prev_wallet, 'owner_id', v_owner);
  END IF;

  -- An outstanding seed is already IN the pool doing the job the seed exists
  -- to do. Charging for it again is charging twice for the same protection.
  v_still_needed := GREATEST(v_required - COALESCE(v_outstanding, 0), 0);

  IF v_seed < v_still_needed THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'seed_below_required',
      'required_seed', v_required, 'already_outstanding', COALESCE(v_outstanding,0),
      'still_needed', v_still_needed, 'offered', v_seed,
      'owner_id', v_owner, 'owner_kind', v_kind);
  END IF;

  /* THE SEED LEAVES THE OWNER'S WALLET FOR THE POOL, BY NAME (2026-10-02,
     20261002140203). When a caller has already declared this movement (the
     club welcome package declares its opening_setup allocation), its
     declaration stands, as fn_spin_move_owner_wallet already honours. When
     nobody has, the counterparty is this pool: one leg owner wallet -> spin
     reserve, and the pool's own journal stands down instead of booking a
     second leg out of an anonymous spin_reserve. */
  IF NULLIF(current_setting('app.ledger_counterparty', true), '') IS NULL THEN
    v_saved := public.fn_ca_ledger_declaration_save(ARRAY['spin_bonus_pools']);
    PERFORM public.fn_ca_declare_ledger('overlay', 'spin_reserve', v_pool_id,
                                        NULL, NULL, ARRAY['spin_bonus_pools']);
  END IF;

  -- Zero is a legitimate top-up when the outstanding seed already covers the
  -- bar; skip the wallet move entirely rather than book a no-op transfer.
  IF v_seed > 0 THEN
    v_wallet_after := public.fn_spin_move_owner_wallet(
                        v_owner, v_kind, p_source_wallet, -v_seed);
    IF v_wallet_after IS NULL THEN
      IF v_saved IS NOT NULL THEN PERFORM public.fn_ca_ledger_declaration_restore(v_saved); END IF;
      RETURN jsonb_build_object('ok', false, 'reason', 'insufficient_funds_or_no_wallet',
        'wallet', p_source_wallet, 'owner_id', v_owner, 'owner_kind', v_kind);
    END IF;
  END IF;

  UPDATE public.spin_bonus_pools
     SET balance            = balance + v_seed,
         seeded_amount      = seeded_amount + v_seed,
         seed_source_wallet = p_source_wallet,
         offered_max_stake  = p_offered_max_stake,
         highest_stake      = GREATEST(highest_stake, p_offered_max_stake),
         -- GREATEST only while something is owed. See the reset in settle:
         -- once the seed is repaid this drops to 0 and the next activation
         -- sets it fresh, so a retired 20,000 bar cannot strand a later 200.
         required_seed_at_activation = GREATEST(required_seed_at_activation, v_required),
         ceiling_amount     = 0,
         owner_kind         = v_kind,
         is_active          = true,
         activated_at       = now(),
         activated_by       = p_actor,
         deactivated_at     = NULL,
         updated_at         = now()
   WHERE club_id = v_owner RETURNING balance INTO v_bal;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'spin pool row vanished for owner % after debiting % from %',
      v_owner, v_seed, p_source_wallet;
  END IF;

  IF v_saved IS NOT NULL THEN
    PERFORM public.fn_ca_ledger_declaration_restore(v_saved);
  END IF;

  IF v_seed > 0 THEN
    INSERT INTO public.spin_reserve_ledger (club_id, kind, amount, balance_after, note)
    VALUES (v_owner, 'seed', v_seed, v_bal,
            format('activation seed from %s %s (repayable at %s%s)',
                   v_kind, p_source_wallet, v_required,
                   CASE WHEN COALESCE(v_outstanding,0) > 0
                        THEN format(', %s already outstanding', v_outstanding)
                        ELSE '' END));
  END IF;

  INSERT INTO public.spin_reserve_ledger (club_id, kind, amount, balance_after, note)
  VALUES (v_owner, 'activation', 0, v_bal,
          format('Spins activated, max stake %s, required seed %s, charged %s',
                 p_offered_max_stake, v_required, v_seed));

  RETURN jsonb_build_object('ok', true, 'owner_id', v_owner, 'owner_kind', v_kind,
    'balance', v_bal, 'seeded_amount', COALESCE(v_outstanding,0) + v_seed,
    'charged', v_seed, 'required_seed', v_required,
    'source_wallet', p_source_wallet, 'source_wallet_after', v_wallet_after,
    'offered_max_stake', p_offered_max_stake);
END;
$function$;

-- fn_spin_move_owner_wallet(uuid,text,text,numeric) 1cbfcf55f0abf1475f76d2861b96b71e
CREATE OR REPLACE FUNCTION public.fn_spin_move_owner_wallet(p_owner_id uuid, p_owner_kind text, p_wallet text, p_delta numeric)
 RETURNS numeric
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE v_after numeric;
BEGIN
  /* ZERO-DRIFT phase 6: declare the ledger identity of the spin margin flow.
     Positive delta = spin margin landing with the owner (rake, from the spin
     reserve); negative delta = the owner funding the spin pool (overlay). */
  /* NON-DESTRUCTIVE DECLARATION. A caller that has already said what
     this movement is knows more than this function does: fn_spin_settle_game
     declares treasury_transfer / club_treasury / <club> and autoskips clubs,
     because the seed return is ONE transfer represented by two balance-store
     updates. Overwriting that unconditionally is what wrote
     e23f4387-495a-4530-8b5d-eef334869ec3 -- spin_reserve -> spin_reserve with
     no destination entity, 2624.78 leaving the pool and arriving nowhere --
     and left Deep Stack Society reading +2,624.78 of treasury drift from
     2026-09-18. fn_ca_declare_ledger set_config's ALL THREE GUCs every call,
     including the counterparty entity, so the caller lost the entity too.
     The default below stays 'spin_reserve': this function moves the OWNER's
     wallet, whose counterparty genuinely is the spin reserve. */
  IF NULLIF(current_setting('app.ledger_counterparty', true), '') IS NULL THEN
    PERFORM public.fn_ca_declare_ledger(
      CASE WHEN p_delta >= 0 THEN 'rake' ELSE 'overlay' END, 'spin_reserve');
  END IF;

  IF p_owner_kind = 'union' THEN
    IF p_wallet NOT IN ('chip_balance','promo_wallet','rake_wallet','spin_reserve_wallet') THEN
      RAISE EXCEPTION 'unknown union wallet %', p_wallet;
    END IF;

    PERFORM set_config('app.uwt_selfjournal', '1', true);

    EXECUTE format(
      'UPDATE public.union_wallets SET %I = %I + $1, updated_at = now()
        WHERE union_id = $2 AND %I + $1 >= 0 RETURNING %I',
      p_wallet, p_wallet, p_wallet, p_wallet)
      INTO v_after USING p_delta, p_owner_id;

    IF v_after IS NOT NULL AND round(p_delta, 2) <> 0 THEN
      INSERT INTO public.union_wallet_transactions
        (union_id, wallet, direction, amount, balance_after, tx_type, notes)
      VALUES
        (p_owner_id, p_wallet,
         CASE WHEN p_delta > 0 THEN 'credit' ELSE 'debit' END,
         abs(round(p_delta, 2)), v_after,
         CASE WHEN p_delta > 0 THEN 'spin_seed_return' ELSE 'spin_pool_funding' END,
         CASE WHEN p_delta > 0
              THEN 'Spin reserve seed instalment returned to the union '
                || p_wallet || ' (fn_spin_move_owner_wallet)'
              ELSE 'Union ' || p_wallet || ' funded the spin reserve '
                || '(fn_spin_move_owner_wallet)' END);
    END IF;

    PERFORM set_config('app.uwt_selfjournal', '', true);
  ELSE
    IF p_wallet NOT IN ('chip_treasury','promo_balance') THEN
      RAISE EXCEPTION 'unknown club wallet %', p_wallet;
    END IF;
    EXECUTE format(
      'UPDATE public.clubs SET %I = COALESCE(%I,0) + $1
        WHERE id = $2 AND COALESCE(%I,0) + $1 >= 0 RETURNING %I',
      p_wallet, p_wallet, p_wallet, p_wallet)
      INTO v_after USING p_delta, p_owner_id;
  END IF;
  RETURN v_after;
END;
$function$;

-- fn_spin_owner_kind(uuid) da7ca584fafe6bf8a128994c568c70cc
CREATE OR REPLACE FUNCTION public.fn_spin_owner_kind(p_owner_id uuid)
 RETURNS text
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT CASE WHEN EXISTS (SELECT 1 FROM public.unions u WHERE u.id = p_owner_id)
              THEN 'union' ELSE 'club' END;
$function$;

-- fn_spin_pool_follows_union_membership() e75fb18ad642da209188ab5347b9fa82
CREATE OR REPLACE FUNCTION public.fn_spin_pool_follows_union_membership()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
  IF NEW.union_id IS NOT NULL AND OLD.union_id IS DISTINCT FROM NEW.union_id THEN
    PERFORM public.fn_close_club_wallets_on_union_join(NEW.id, NEW.union_id);
  END IF;
  RETURN NEW;
END;
$function$;

-- fn_spin_required_seed(numeric) 9f9d5dd9d72dd078a49d4096a6fe71f2
CREATE OR REPLACE FUNCTION public.fn_spin_required_seed(p_offered_max_stake numeric)
 RETURNS numeric
 LANGUAGE sql
 IMMUTABLE
 SET search_path TO 'public'
AS $function$
  SELECT round(GREATEST(COALESCE(p_offered_max_stake, 0), 0) * 100 * 2, 2);
$function$;

-- fn_spin_reserve_owner(uuid) 6c28a9dbb936d147b30ca543c573d5eb
CREATE OR REPLACE FUNCTION public.fn_spin_reserve_owner(p_club_id uuid)
 RETURNS uuid
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT COALESCE(
    (SELECT c.union_id FROM public.clubs c WHERE c.id = p_club_id),
    p_club_id
  );
$function$;

-- fn_spin_reserve_pool(uuid) 282f2677f0e95b0a455251b6f4d93a31
CREATE OR REPLACE FUNCTION public.fn_spin_reserve_pool(p_club_id uuid)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE v_owner uuid;
BEGIN
  v_owner := public.fn_spin_reserve_owner(p_club_id);

  -- A LOOKUP NEVER WRITES AN EXISTING POOL (20261126215837). An INSERT ...
  -- ON CONFLICT DO NOTHING still fires the BEFORE ROW triggers (the
  -- retired-club guard key-share-locks the club row), and the Spin draw calls
  -- this once per recent Spin, so an existing pool is answered by a read.
  IF EXISTS (SELECT 1 FROM public.spin_bonus_pools p WHERE p.club_id = v_owner) THEN
    RETURN v_owner;
  END IF;

  INSERT INTO public.spin_bonus_pools (club_id, owner_kind)
  VALUES (v_owner,
          CASE WHEN EXISTS (SELECT 1 FROM public.unions u WHERE u.id = v_owner)
               THEN 'union' ELSE 'club' END)
  ON CONFLICT (club_id) DO NOTHING;

  RETURN v_owner;
END; $function$;

-- fn_stamp_table_union_ownership() adf012b27a178a70603ee15e92f87c0d
CREATE OR REPLACE FUNCTION public.fn_stamp_table_union_ownership()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE v_union uuid;
BEGIN
  IF COALESCE(NEW.is_private, false) THEN
    NEW.union_id := NULL;               -- private games are never union-visible
    RETURN NEW;
  END IF;

  IF NEW.union_id IS NULL AND NEW.club_id IS NOT NULL THEN
    SELECT uc.union_id INTO v_union FROM union_clubs uc WHERE uc.club_id = NEW.club_id LIMIT 1;
    IF v_union IS NULL THEN
      -- The union's OWN house club is not a union_clubs member; it carries the
      -- union on its clubs row. Without this, house-club games are unstamped
      -- and therefore invisible in every club lobby.
      SELECT c.union_id INTO v_union FROM clubs c WHERE c.id = NEW.club_id;
    END IF;
    IF v_union IS NOT NULL THEN NEW.union_id := v_union; END IF;
  END IF;

  -- A union game belongs to the UNION, not to whichever member club happened to
  -- create it. Point club_id at the union's own container row so every surface
  -- agrees on who runs the game.
  IF NEW.union_id IS NOT NULL
     AND EXISTS (SELECT 1 FROM clubs c WHERE c.id = NEW.union_id) THEN
    NEW.club_id := NEW.union_id;
  END IF;

  RETURN NEW;
END $function$;

-- fn_stamp_tournament_union_ownership() feb3b58d1e4af815e6d499d8ed8d6c6c
CREATE OR REPLACE FUNCTION public.fn_stamp_tournament_union_ownership()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE v_union uuid;
BEGIN
  IF COALESCE(NEW.is_private, false) THEN
    NEW.union_id := NULL;
    RETURN NEW;
  END IF;

  IF NEW.union_id IS NULL AND NEW.club_id IS NOT NULL THEN
    SELECT uc.union_id INTO v_union FROM union_clubs uc WHERE uc.club_id = NEW.club_id LIMIT 1;
    IF v_union IS NULL THEN
      SELECT c.union_id INTO v_union FROM clubs c WHERE c.id = NEW.club_id;
    END IF;
    IF v_union IS NOT NULL THEN NEW.union_id := v_union; END IF;
  END IF;

  IF NEW.union_id IS NOT NULL
     AND EXISTS (SELECT 1 FROM clubs c WHERE c.id = NEW.union_id) THEN
    NEW.club_id := NEW.union_id;
  END IF;

  RETURN NEW;
END $function$;

-- fn_sync_club_union_mirror() 119b0030a566ae5701cdecfa81aee13e
CREATE OR REPLACE FUNCTION public.fn_sync_club_union_mirror()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
BEGIN
  IF TG_OP = 'INSERT' THEN
    UPDATE clubs
       SET union_id = NEW.union_id,
           club_commission_rate = COALESCE(NEW.club_commission_rate, club_commission_rate)
     WHERE id = NEW.club_id;
    RETURN NEW;
  ELSIF TG_OP = 'DELETE' THEN
    UPDATE clubs SET union_id = NULL
     WHERE id = OLD.club_id AND union_id = OLD.union_id;
    RETURN OLD;
  END IF;
  RETURN NULL;
END $function$;

-- fn_sync_union_membership_table_counts() d0f49fa15340884a978759cfaf54ab88
CREATE OR REPLACE FUNCTION public.fn_sync_union_membership_table_counts()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE v_unions uuid[]; v_clubs uuid[];
BEGIN
  v_unions := array_remove(ARRAY[
    CASE WHEN TG_OP <> 'DELETE' THEN NEW.union_id END,
    CASE WHEN TG_OP <> 'INSERT' THEN OLD.union_id END
  ], NULL);
  v_clubs := array_remove(ARRAY[
    CASE WHEN TG_OP <> 'DELETE' THEN NEW.club_id END,
    CASE WHEN TG_OP <> 'INSERT' THEN OLD.club_id END
  ], NULL);

  UPDATE clubs SET table_count = fn_live_table_count(id)
   WHERE id = ANY(v_clubs)
      OR id = ANY(v_unions)
      OR id IN (SELECT club_id FROM union_clubs WHERE union_id = ANY(v_unions));
  RETURN NULL;
END $function$;

-- fn_union_close_club_tables_for_join(uuid) a838f6f5205d526c29b94074065f1d3b
CREATE OR REPLACE FUNCTION public.fn_union_close_club_tables_for_join(p_club_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  r record;
  v_tables int := 0;
  v_seats int := 0;
  v_refunded numeric := 0;
  v_live_tourneys int;
  v_closed jsonb := '[]'::jsonb;
BEGIN
  IF p_club_id IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'missing_club_id');
  END IF;

  -- Live NON-PRIVATE tournaments cannot be auto-migrated: they must finish or
  -- be cancelled by a human before the club can join.
  SELECT count(*) INTO v_live_tourneys
    FROM tournaments
   WHERE club_id = p_club_id
     AND COALESCE(is_private, false) = false
     AND status IN ('ANNOUNCED','SCHEDULED','REGISTERING','LATE_REG','RUNNING');

  IF v_live_tourneys > 0 THEN
    RETURN jsonb_build_object('success', false, 'error', 'live_tournaments',
                              'live_tournaments', v_live_tourneys);
  END IF;

  -- Refund every seated player from their ACTUAL stack, then vacate, then
  -- close. All inside this function's single transaction.
  FOR r IN
    SELECT t.id AS table_id, t.name
      FROM tables t
     WHERE t.club_id = p_club_id
       AND t.tournament_id IS NULL
       AND COALESCE(t.is_private, false) = false   -- private club games are kept
       AND COALESCE(t.is_deleted, false) = false
       AND t.status NOT IN ('closed','deleted')
     FOR UPDATE
  LOOP
    FOR r IN
      SELECT ts.id AS seat_id, ts.user_id, ts.stack, ts.table_id
        FROM table_seats ts
       WHERE ts.table_id = r.table_id AND ts.left_at IS NULL AND ts.stack > 0
       FOR UPDATE
    LOOP
      PERFORM atomic_credit_wallet_and_log(
        r.user_id, r.stack, 'cashout',
        'Table closed: club joined a union',
        r.table_id, NULL, r.seat_id, 'cashout:' || r.seat_id::text
      );
      v_seats := v_seats + 1;
      v_refunded := v_refunded + r.stack;
    END LOOP;
  END LOOP;

  UPDATE table_seats ts
     SET left_at = now()
    FROM tables t
   WHERE t.id = ts.table_id
     AND t.club_id = p_club_id
     AND t.tournament_id IS NULL
     AND COALESCE(t.is_private, false) = false
     AND COALESCE(t.is_deleted, false) = false
     AND t.status NOT IN ('closed','deleted')
     AND ts.left_at IS NULL;

  -- is_deleted is what makes the closure survive the engine boot sweep and
  -- the fleet name-match reactivation.
  WITH closed AS (
    UPDATE tables
       SET status = 'closed', current_players = 0, is_deleted = true
     WHERE club_id = p_club_id
       AND tournament_id IS NULL
       AND COALESCE(is_private, false) = false
       AND COALESCE(is_deleted, false) = false
       AND status NOT IN ('closed','deleted')
    RETURNING id, name
  )
  SELECT count(*), COALESCE(jsonb_agg(jsonb_build_object('id', id, 'name', name)), '[]'::jsonb)
    INTO v_tables, v_closed FROM closed;

  RETURN jsonb_build_object(
    'success', true,
    'tables_closed', v_tables,
    'seats_refunded', v_seats,
    'chips_refunded', v_refunded,
    'tables', v_closed
  );
END $function$;

-- fn_union_club_exit_blockers(uuid,uuid) f009f3e11197ce47b839611e59817e53
CREATE OR REPLACE FUNCTION public.fn_union_club_exit_blockers(p_union_id uuid, p_club_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_seated bigint; v_entries bigint; v_unsettled numeric; v_credit numeric;
BEGIN
  IF NOT public.fn_caller_is_engine() AND (auth.uid() IS NULL OR ( NOT public.fn_is_union_overseer(p_union_id, auth.uid()))) THEN RAISE EXCEPTION 'not_authorised'; END IF;
  SELECT count(*) INTO v_seated
    FROM table_seats ts JOIN tables t ON t.id = ts.table_id
   WHERE ts.left_at IS NULL AND ts.club_id = p_club_id AND t.union_id = p_union_id;

  SELECT count(*) INTO v_entries
    FROM tournament_players tp JOIN tournaments t ON t.id = tp.tournament_id
   WHERE tp.club_id = p_club_id AND t.union_id = p_union_id
     AND t.status IN ('ANNOUNCED','SCHEDULED','REGISTERING','LATE_REG','RUNNING');

  SELECT COALESCE(SUM(amount),0) INTO v_unsettled
    FROM union_wallet_transactions
   WHERE union_id = p_union_id AND club_id = p_club_id
     AND wallet = 'rake_wallet' AND direction = 'credit' AND tx_type = 'rake'
     AND created_at >= public.fn_union_week_start(now());

  SELECT COALESCE(SUM(credit_used),0) INTO v_credit
    FROM agents WHERE club_id = p_club_id AND status = 'active';

  RETURN jsonb_build_object(
    'players_seated_in_union_games', v_seated,
    'live_tournament_entries', v_entries,
    'unsettled_rake_this_period', round(v_unsettled,2),
    'agent_credit_outstanding', round(v_credit,2),
    'clear_to_exit', (v_seated = 0 AND v_entries = 0 AND v_unsettled = 0 AND v_credit = 0)
  );
END $function$;

-- fn_union_clubs_owner_joins_the_club() 4297967cf77bed05cd69a1eefa18b679
CREATE OR REPLACE FUNCTION public.fn_union_clubs_owner_joins_the_club()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
BEGIN
  IF TG_OP = 'UPDATE'
     AND (NEW.union_id, NEW.club_id) IS NOT DISTINCT FROM (OLD.union_id, OLD.club_id) THEN
    RETURN NULL;
  END IF;
  PERFORM public.fn_union_owner_holds_membership(NEW.union_id, NEW.club_id);
  RETURN NULL;
END;
$function$;

-- fn_union_expel_club(uuid,uuid,text,boolean) 424eb8cbf35e820bbc548675f2c1887e
CREATE OR REPLACE FUNCTION public.fn_union_expel_club(p_union_id uuid, p_club_id uuid, p_reason text DEFAULT NULL::text, p_force boolean DEFAULT false)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE v_blockers jsonb; v_is_member boolean;
BEGIN
  -- A dead session moves no money and changes no role (20261211015845).
  IF NOT public.fn_caller_session_is_live() THEN
    RAISE EXCEPTION 'SESSION_REVOKED: this session is signed out - sign in again' USING ERRCODE = '28000';
  END IF;
  IF NOT public.fn_is_union_overseer(p_union_id, auth.uid()) AND NOT public.fn_caller_is_engine() THEN
    RAISE EXCEPTION 'not_authorised';
  END IF;

  SELECT EXISTS (SELECT 1 FROM union_clubs WHERE union_id = p_union_id AND club_id = p_club_id)
    INTO v_is_member;
  IF NOT v_is_member THEN
    RETURN jsonb_build_object('success', false, 'error', 'club_not_in_union');
  END IF;

  v_blockers := public.fn_union_club_exit_blockers(p_union_id, p_club_id);

  IF NOT (v_blockers->>'clear_to_exit')::boolean AND NOT p_force THEN
    RETURN jsonb_build_object('success', false, 'error', 'club_not_quiet',
                              'blockers', v_blockers,
                              'hint', 'settle and empty the club, or call with p_force => true');
  END IF;

  DELETE FROM union_clubs WHERE union_id = p_union_id AND club_id = p_club_id;
  UPDATE clubs SET union_id = NULL, updated_at = now()
   WHERE id = p_club_id AND union_id = p_union_id;

  -- The club stops hosting union games; its own private games are unaffected.
  UPDATE tables SET union_id = NULL, updated_at = now()
   WHERE club_id = p_club_id AND union_id = p_union_id;
  UPDATE tournaments SET union_id = NULL, updated_at = now()
   WHERE club_id = p_club_id AND union_id = p_union_id;

  UPDATE unions SET club_count = GREATEST(COALESCE(club_count,1) - 1, 0), updated_at = now()
   WHERE id = p_union_id;

  INSERT INTO audit_trail (actor_id, actor_role, action, target_type, target_id, reason)
  VALUES (auth.uid(), 'union_owner', 'expel_club_from_union', 'club', p_club_id,
          COALESCE(p_reason,'no reason given')
            || CASE WHEN p_force THEN ' [FORCED over blockers: ' || v_blockers::text || ']' ELSE '' END);

  INSERT INTO financial_alerts (severity, source, message, context)
  VALUES (CASE WHEN p_force THEN 'critical' ELSE 'warning' END,
          'fn_union_expel_club',
          'Club removed from union' || CASE WHEN p_force THEN ' (FORCED)' ELSE '' END,
          jsonb_build_object('union_id', p_union_id, 'club_id', p_club_id,
                             'reason', p_reason, 'blockers', v_blockers));

  RETURN jsonb_build_object('success', true, 'club_id', p_club_id,
                            'forced', p_force, 'blockers_at_exit', v_blockers);
END $function$;

-- fn_union_owner_holds_membership(uuid,uuid) 95bb3c776be5cb6bd29df85af15669c8
CREATE OR REPLACE FUNCTION public.fn_union_owner_holds_membership(p_union_id uuid, p_club_id uuid)
 RETURNS text
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_owner uuid;
  v_is_union boolean;
  v_asset text;
  v_row public.club_members%ROWTYPE;
  v_exists boolean;
  v_prev_source text := COALESCE(current_setting('app.club_membership_source', true), '');
  v_prev_lifecycle text := COALESCE(current_setting('app.club_membership_lifecycle_write', true), '');
  v_result text;
BEGIN
  -- Serialize a join with ownership transfer before choosing the owner.
  -- Without this row lock, a transfer can miss an uncommitted club link and
  -- the join can still insert the previous owner's membership afterward.
  SELECT u.owner_id INTO v_owner FROM public.unions u WHERE u.id = p_union_id FOR SHARE;
  IF v_owner IS NULL THEN
    RETURN 'no_owner';
  END IF;

  SELECT COALESCE(c.is_union, false), c.asset INTO v_is_union, v_asset
    FROM public.clubs c WHERE c.id = p_club_id;
  IF NOT FOUND OR v_is_union OR p_club_id = p_union_id OR v_asset = 'diamonds' THEN
    RETURN 'not_a_member_club';
  END IF;

  -- The cap's own lock, then the row: the same order as Join A Club.
  PERFORM public.fn_club_membership_lock(v_owner);
  SELECT * INTO v_row FROM public.club_members cm
   WHERE cm.club_id = p_club_id AND cm.user_id = v_owner
   FOR UPDATE;
  v_exists := FOUND;

  IF v_exists THEN
    IF v_row.membership_lifecycle_status = 'active'
       AND COALESCE(v_row.status, 'active') IN ('active', 'approved')
       AND COALESCE(v_row.is_active, true) THEN
      RETURN 'kept';
    END IF;
    IF v_row.membership_lifecycle_status = 'active' AND v_row.status = 'banned' THEN
      RAISE EXCEPTION 'UNION_OWNER_BANNED_IN_CLUB: The Union Owner Is Banned In This Club, So It Cannot Join The Union'
        USING ERRCODE = 'check_violation',
              HINT = 'The club unbans the union owner first; a ban is never lifted silently.';
    END IF;
    IF v_row.membership_lifecycle_status = 'active' AND v_row.status = 'suspended' THEN
      RAISE EXCEPTION 'UNION_OWNER_SUSPENDED_IN_CLUB: The Union Owner Is Suspended In This Club, So It Cannot Join The Union'
        USING ERRCODE = 'check_violation',
              HINT = 'The club reinstates the union owner first; a suspension is never lifted silently.';
    END IF;
  END IF;

  PERFORM set_config('app.club_membership_source', 'union_owner_membership', true);
  PERFORM set_config('app.club_membership_lifecycle_write', 'rejoin', true);
  BEGIN
    IF v_exists THEN
      -- Pending, inactive or departed: activated, role kept, exactly as the
      -- ordinary rejoin (fn_join_club) keeps it.
      UPDATE public.club_members cm
         SET membership_lifecycle_status = 'active',
             status = 'active',
             is_active = true,
             departed_at = NULL,
             departed_by = NULL,
             departure_reason = NULL,
             updated_at = clock_timestamp()
       WHERE cm.club_id = p_club_id
         AND cm.user_id = v_owner;
      v_result := 'activated';
    ELSE
      INSERT INTO public.club_members (club_id, user_id, role, status, is_active, chip_balance)
      VALUES (p_club_id, v_owner, 'player', 'active', true, 0);
      v_result := 'inserted';
    END IF;
  EXCEPTION WHEN OTHERS THEN
    PERFORM set_config('app.club_membership_source', v_prev_source, true);
    PERFORM set_config('app.club_membership_lifecycle_write', v_prev_lifecycle, true);
    RAISE;
  END;
  PERFORM set_config('app.club_membership_source', v_prev_source, true);
  PERFORM set_config('app.club_membership_lifecycle_write', v_prev_lifecycle, true);
  RETURN v_result;
END;
$function$;

-- fn_union_owner_membership_is_kept() 033446b62c65f4f0ade7c19e392f92cc
CREATE OR REPLACE FUNCTION public.fn_union_owner_membership_is_kept()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
BEGIN
  IF TG_OP = 'UPDATE' THEN
    -- Only a change that ends or moves an ACTIVE membership matters; a role
    -- change, a balance or a reactivation is not a removal.
    IF NOT (OLD.membership_lifecycle_status = 'active'
            AND COALESCE(OLD.status, 'active') IN ('active', 'approved')
            AND COALESCE(OLD.is_active, true)) THEN
      RETURN NEW;
    END IF;
    IF NEW.club_id = OLD.club_id AND NEW.user_id = OLD.user_id
       AND NEW.membership_lifecycle_status = 'active'
       AND COALESCE(NEW.status, 'active') IN ('active', 'approved')
       AND COALESCE(NEW.is_active, true) THEN
      RETURN NEW;
    END IF;
  ELSIF NOT EXISTS (SELECT 1 FROM public.clubs c WHERE c.id = OLD.club_id)
     OR NOT EXISTS (SELECT 1 FROM public.profiles p WHERE p.id = OLD.user_id) THEN
    -- The club or the person itself is being deleted (ON DELETE CASCADE).
    RETURN OLD;
  END IF;

  IF EXISTS (SELECT 1 FROM public.union_clubs uc
               JOIN public.unions u ON u.id = uc.union_id
              WHERE uc.club_id = OLD.club_id
                AND u.owner_id = OLD.user_id) THEN
    RAISE EXCEPTION 'UNION_OWNER_MEMBERSHIP_REQUIRED: The Union Owner Must Stay A Member Of Every Club In The Union'
      USING ERRCODE = 'check_violation',
            HINT = 'Take the club out of the union, or transfer the union, before this membership can end.';
  END IF;
  RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
END;
$function$;

-- fn_union_prev_week_start(timestamp with time zone) 538130fb95504d2854a9c6e8b75214cc
CREATE OR REPLACE FUNCTION public.fn_union_prev_week_start(p_at timestamp with time zone DEFAULT now())
 RETURNS timestamp with time zone
 LANGUAGE sql
 IMMUTABLE
 SET search_path TO 'public', 'extensions'
AS $function$
  SELECT (date_trunc('week', (p_at AT TIME ZONE 'America/Los_Angeles')) - interval '7 days')
           AT TIME ZONE 'America/Los_Angeles';
$function$;

-- fn_union_week_start(timestamp with time zone) 103f192a228084dad0e4268c36c82c4b
CREATE OR REPLACE FUNCTION public.fn_union_week_start(p_at timestamp with time zone DEFAULT now())
 RETURNS timestamp with time zone
 LANGUAGE sql
 IMMUTABLE
 SET search_path TO 'public', 'extensions'
AS $function$
  SELECT date_trunc('week', (p_at AT TIME ZONE 'America/Los_Angeles'))
           AT TIME ZONE 'America/Los_Angeles';
$function$;

-- recompute_union_levels(uuid,boolean) 4197ced0e46129a2fb9baad118f05e1d
CREATE OR REPLACE FUNCTION public.recompute_union_levels(p_union_id uuid DEFAULT NULL::uuid, p_force boolean DEFAULT false)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE v_id uuid;
BEGIN
  FOR v_id IN SELECT id FROM public.unions WHERE p_union_id IS NULL OR id = p_union_id LOOP
    PERFORM public.fn_apply_union_ladder(v_id);
  END LOOP;
END;
$function$;

-- smarter_private.guard_member_club_standalone_game() 25473fc8b6947747779c03611cd163e1
CREATE OR REPLACE FUNCTION smarter_private.guard_member_club_standalone_game()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog'
AS $function$
DECLARE
  closed text[]:=ARRAY['CLOSED','DELETED','COMPLETED','CANCELLED','CANCELED','FAILED'];
BEGIN
  IF NEW.club_id IS NULL THEN RETURN NEW; END IF;
  IF TG_TABLE_NAME='union_clubs' THEN
    IF NEW.club_id=NEW.union_id THEN RETURN NEW; END IF;
    IF TG_WHEN='BEFORE' THEN
      IF NEW.joined_at IS NULL THEN
        IF TG_OP='UPDATE' THEN NEW.joined_at:=OLD.joined_at; END IF;
        NEW.joined_at:=coalesce(NEW.joined_at,transaction_timestamp());
      END IF;
      PERFORM pg_advisory_xact_lock(hashtextextended('club-game-ownership:'||NEW.club_id::text,0));
    ELSIF EXISTS(SELECT FROM public.cash_games WHERE club_id=NEW.club_id AND (enabled OR state<>'dormant'))
      OR EXISTS(SELECT FROM public.tables WHERE club_id=NEW.club_id AND is_private AND NOT coalesce(is_deleted,false) AND NOT coalesce(upper(status)=ANY(closed),false))
      OR EXISTS(SELECT FROM public.tournament_schedules WHERE club_id=NEW.club_id AND active) THEN
      RAISE EXCEPTION 'Close club cash games and schedules before joining a union' USING ERRCODE='23514';
    END IF;
    RETURN NEW;
  END IF;
  IF TG_TABLE_NAME='cash_games' THEN
    IF NEW.enabled IS FALSE AND NEW.state='dormant' THEN RETURN NEW; END IF;
  ELSIF TG_TABLE_NAME='tournament_schedules' THEN
    IF NEW.active IS NOT TRUE THEN RETURN NEW; END IF;
  ELSE
    IF upper(NEW.status)=ANY(closed) THEN RETURN NEW; END IF;
    IF TG_OP='UPDATE' THEN
      IF (OLD.club_id,OLD.union_id,OLD.is_private) IS NOT DISTINCT FROM (NEW.club_id,NEW.union_id,NEW.is_private)
         AND NOT coalesce(upper(OLD.status)=ANY(closed),false) THEN RETURN NEW; END IF;
    END IF;
  END IF;
  PERFORM pg_advisory_xact_lock_shared(hashtextextended('club-game-ownership:'||NEW.club_id::text,0));
  IF EXISTS(SELECT FROM public.union_clubs m WHERE m.club_id=NEW.club_id AND m.union_id<>m.club_id) THEN
    RAISE EXCEPTION 'A union member club cannot operate a standalone cash game or tournament' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END
$function$;

-- smarter_private.standalone_week_belongs_to_union(uuid,timestamp with time zone) e6c5b03a162b2824dd9f541664515d50
CREATE OR REPLACE FUNCTION smarter_private.standalone_week_belongs_to_union(p_club uuid, p_from timestamp with time zone)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog'
AS $function$
 SELECT EXISTS(SELECT FROM public.union_clubs m WHERE m.club_id=p_club AND m.union_id<>m.club_id AND coalesce(m.joined_at,(SELECT min(h.observed_at) FROM public.accounting_agreement_history h WHERE h.entity_type='union_clubs' AND h.entity_key=m.id::text))<=p_from)
$function$;

-- smarter_private.union_owner_leaves_with_the_union() 6dff7b608f10855c2cc1802127d90cbf
CREATE OR REPLACE FUNCTION smarter_private.union_owner_leaves_with_the_union()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog'
AS $function$
DECLARE
  v_owner uuid;
  v_row public.club_members%ROWTYPE;
  v_previous text := COALESCE(current_setting('app.club_membership_lifecycle_write', true), '');
BEGIN
  IF TG_OP = 'UPDATE'
     AND (NEW.union_id, NEW.club_id) IS NOT DISTINCT FROM (OLD.union_id, OLD.club_id) THEN
    RETURN NULL;
  END IF;

  SELECT u.owner_id INTO v_owner FROM public.unions u WHERE u.id = OLD.union_id;
  IF v_owner IS NULL
     -- The club itself is being deleted, or it is his own club.
     OR NOT EXISTS (SELECT 1 FROM public.clubs c
                     WHERE c.id = OLD.club_id AND c.owner_id IS DISTINCT FROM v_owner)
     -- Still in a union he owns.
     OR EXISTS (SELECT 1 FROM public.union_clubs uc JOIN public.unions u ON u.id = uc.union_id
                 WHERE uc.club_id = OLD.club_id AND u.owner_id = v_owner) THEN
    RETURN NULL;
  END IF;

  SELECT * INTO v_row FROM public.club_members cm
   WHERE cm.club_id = OLD.club_id AND cm.user_id = v_owner
   FOR UPDATE;
  IF NOT FOUND
     OR v_row.membership_lifecycle_status <> 'active'
     OR COALESCE(v_row.status, 'active') NOT IN ('active', 'approved')
     OR v_row.role IS DISTINCT FROM 'player'
     -- A member before the club ever entered the union: his own choice.
     OR v_row.joined_at IS NULL OR OLD.joined_at IS NULL OR v_row.joined_at < OLD.joined_at
     OR abs(COALESCE(v_row.chip_balance, 0)) + abs(COALESCE(v_row.promo_balance, 0))
        + abs(COALESCE(v_row.held_chips, 0)) + abs(COALESCE(v_row.locked_chips, 0))
        + abs(COALESCE(v_row.credit_used, 0)) + abs(COALESCE(v_row.diamonds, 0)) <> 0
     OR EXISTS (SELECT 1 FROM public.agents a
                 WHERE a.club_id = OLD.club_id AND a.user_id = v_owner)
     OR EXISTS (SELECT 1 FROM public.club_members d
                 WHERE d.club_id = OLD.club_id AND d.membership_lifecycle_status = 'active'
                   AND (d.agent_id = v_owner OR d.parent_agent_id = v_owner))
     OR EXISTS (SELECT 1 FROM public.table_seats ts JOIN public.tables t ON t.id = ts.table_id
                 WHERE t.club_id = OLD.club_id AND ts.user_id = v_owner AND ts.left_at IS NULL)
     OR EXISTS (SELECT 1 FROM public.tournament_players tp
                  JOIN public.tournaments tr ON tr.id = tp.tournament_id
                 WHERE tr.club_id = OLD.club_id AND tp.user_id = v_owner
                   AND lower(COALESCE(tp.status::text, '')) IN ('registered', 'playing')) THEN
    RETURN NULL;
  END IF;

  INSERT INTO public.audit_trail(
    actor_id, actor_role, action, target_type, target_id, club_id, before_state, after_state, reason
  ) VALUES (
    COALESCE(auth.uid(), v_owner), 'system', 'depart_club_member', 'membership', v_owner, OLD.club_id,
    jsonb_build_object('role', v_row.role, 'status', v_row.status, 'membership_lifecycle_status', 'active'),
    jsonb_build_object('departed', true, 'membership_lifecycle_status', 'departed'),
    'The Club Left The Union, So The Union Owner''s Membership Ended'
  );

  PERFORM set_config('app.club_membership_lifecycle_write', 'depart', true);
  UPDATE public.club_members cm
     SET status = 'suspended',
         is_active = false,
         membership_lifecycle_status = 'departed',
         departed_at = clock_timestamp(),
         departed_by = v_owner,
         departure_reason = 'The Club Left The Union',
         updated_at = clock_timestamp()
   WHERE cm.club_id = OLD.club_id AND cm.user_id = v_owner;
  PERFORM set_config('app.club_membership_lifecycle_write', v_previous, true);
  RETURN NULL;
END;
$function$;
