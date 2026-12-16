-- Add restrictions to existing administrative authorities. Nothing in this
-- migration grants permission to create a game, spend, pay out or refund.
-- Only administrative writes create records. A replay returning a stored
-- receipt, a dealer, a player's own refund and automated settlement never do.
-- @live-proof: (SELECT relrowsecurity FROM pg_class WHERE oid='smarter_private.mtt_operator_actions'::regclass) AND NOT has_table_privilege('authenticated','smarter_private.mtt_operator_actions','SELECT') AND NOT has_table_privilege('service_role','smarter_private.mtt_operator_actions','INSERT')
-- @live-proof: has_function_privilege('authenticated','public.mtt_operator_policy(uuid,uuid,jsonb)','EXECUTE') AND NOT has_function_privilege('anon','public.mtt_operator_policy(uuid,uuid,jsonb)','EXECUTE') AND NOT has_function_privilege('authenticated','smarter_private.mtt_admin_action(uuid,uuid,uuid,text[],jsonb,jsonb)','EXECUTE')
-- @live-proof: (SELECT count(*)=6 FROM pg_trigger WHERE tgenabled='O' AND (tgrelid,tgfoid) IN (('public.tournaments'::regclass,'smarter_private.mtt_operator_event()'::regprocedure),('public.tournament_schedules'::regclass,'smarter_private.mtt_operator_schedule()'::regprocedure),('public.managed_game_schedules'::regclass,'smarter_private.mtt_operator_close_schedule()'::regprocedure),('public.tournament_stage_transitions'::regclass,'smarter_private.mtt_operator_stage()'::regprocedure),('smarter_private.mtt_artwork_changes'::regclass,'smarter_private.mtt_operator_library()'::regprocedure)))
-- @live-proof: (SELECT prosrc LIKE '%mtt_admin_action%fn_ca_unregister_tournament_player_exact%' AND NOT has_function_privilege('authenticated',oid,'EXECUTE') AND NOT has_function_privilege('anon',oid,'EXECUTE') AND has_function_privilege('service_role',oid,'EXECUTE') FROM pg_proc WHERE oid='public.fn_admin_remove_tournament_player(uuid,uuid)'::regprocedure)
BEGIN;
SET LOCAL lock_timeout='1s';
SET LOCAL statement_timeout='5s';

-- Scope is the authoritative owner namespace, including historical XMTT
-- hosts. A club id that also names a union never aliases a club policy.
CREATE TABLE smarter_private.mtt_operator_actions (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  scope_id uuid NOT NULL,
  union_scope boolean NOT NULL,
  actor_id uuid NOT NULL,
  changed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  target_id uuid NOT NULL,
  action text NOT NULL,
  prior jsonb,
  updated jsonb,
  allowed text[],
  CHECK ((action='permissions') = (allowed IS NOT NULL))
);
CREATE INDEX mtt_operator_history ON smarter_private.mtt_operator_actions(scope_id, union_scope, id DESC);
CREATE INDEX mtt_operator_versions ON smarter_private.mtt_operator_actions(scope_id, union_scope, target_id, id DESC)
  WHERE action='permissions';
ALTER TABLE smarter_private.mtt_operator_actions ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON smarter_private.mtt_operator_actions FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION smarter_private.mtt_rights(p_scope uuid,p_union boolean,p_actor uuid) RETURNS text[]
LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $fn$
  SELECT COALESCE((SELECT a.allowed FROM smarter_private.mtt_operator_actions a
    WHERE a.scope_id=p_scope AND a.union_scope=p_union AND a.action='permissions'
      AND a.target_id=p_actor ORDER BY a.id DESC LIMIT 1),
    ARRAY['create','edit','guarantee','artwork','publish','cancel','refund','recurring'])
$fn$;
REVOKE ALL ON FUNCTION smarter_private.mtt_rights(uuid,boolean,uuid) FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION public.mtt_operator_policy(p_club uuid,p_union uuid,p_change jsonb DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $fn$
DECLARE
  actor uuid := auth.uid();
  scope uuid := COALESCE(p_union,p_club);
  league boolean := p_union IS NOT NULL;
  proprietor uuid;
  selected uuid;
  rights text[];
  previous text[];
  current_version bigint;
  staff jsonb;
  history jsonb := '[]';
BEGIN
  IF actor IS NULL OR NOT COALESCE(public.fn_caller_session_is_live(),false) THEN
    RAISE EXCEPTION 'not_authenticated' USING ERRCODE='42501';
  END IF;
  IF p_club IS NULL OR p_club IS DISTINCT FROM scope
     OR NOT EXISTS (SELECT 1 FROM public.fn_club_union_context(p_club) c
       WHERE c.own_union_id IS NOT DISTINCT FROM p_union AND c.member_union_id IS NULL)
     OR NOT EXISTS (SELECT 1 FROM public.clubs c WHERE c.id=p_club AND c.lifecycle_status='active'
       AND c.asset::text IS DISTINCT FROM 'diamonds')
     OR NOT (COALESCE(public.fn_can_create_games(p_club,actor),false)
       OR COALESCE(public.fn_can_manage_tournament_schedule(p_union,p_club,actor),false)) THEN
    RAISE EXCEPTION 'not_authorised' USING ERRCODE='42501';
  END IF;

  IF p_change IS NOT NULL THEN
    IF league THEN SELECT u.owner_id INTO proprietor FROM public.unions u WHERE u.id=scope FOR SHARE;
    ELSE SELECT c.owner_id INTO proprietor FROM public.clubs c WHERE c.id=scope FOR SHARE; END IF;
    IF actor IS DISTINCT FROM proprietor THEN RAISE EXCEPTION 'owner_only' USING ERRCODE='42501'; END IF;
    PERFORM pg_advisory_xact_lock(hashtextextended('mtt-operator:'||scope::text,0));
  ELSE
    proprietor := smarter_private.mtt_branding_owner(p_club,p_union);
  END IF;
  IF proprietor IS NULL THEN RAISE EXCEPTION 'not_authorised' USING ERRCODE='42501'; END IF;
  SELECT COALESCE(max(a.id),0) INTO current_version FROM smarter_private.mtt_operator_actions a
    WHERE a.scope_id=scope AND a.union_scope=league AND a.action='permissions';

  IF p_change IS NOT NULL THEN
    IF p_change->>'version' IS DISTINCT FROM current_version::text THEN
      RAISE EXCEPTION 'mtt_operator_policy_stale';
    END IF;
    IF jsonb_typeof(p_change->'allowed') IS DISTINCT FROM 'array'
       OR p_change - ARRAY['version','userId','allowed'] <> '{}'::jsonb THEN
      RAISE EXCEPTION 'invalid_operator_policy' USING ERRCODE='22023';
    END IF;
    selected := (p_change->>'userId')::uuid;
    IF selected IS NULL OR selected=proprietor OR NOT (
      COALESCE(public.fn_can_create_games(p_club,selected),false)
      OR COALESCE(public.fn_can_manage_tournament_schedule(p_union,p_club,selected),false)
    ) OR NOT (
      EXISTS (SELECT 1 FROM public.club_members cm WHERE cm.club_id=p_club AND cm.user_id=selected
        AND cm.role IN ('owner','co_owner','admin') AND COALESCE(cm.status,'active') IN ('active','approved'))
      OR (league AND EXISTS (SELECT 1 FROM public.union_admins ua WHERE ua.union_id=scope AND ua.user_id=selected))
    ) THEN RAISE EXCEPTION 'invalid_operator' USING ERRCODE='22023'; END IF;

    rights := ARRAY(SELECT DISTINCT x FROM jsonb_array_elements_text(p_change->'allowed') x ORDER BY x);
    IF cardinality(rights) <> jsonb_array_length(p_change->'allowed')
       OR NOT rights <@ smarter_private.mtt_rights(NULL,false,NULL) THEN
      RAISE EXCEPTION 'invalid_operator_policy' USING ERRCODE='22023';
    END IF;
    previous := smarter_private.mtt_rights(scope,league,selected);
    INSERT INTO smarter_private.mtt_operator_actions(scope_id,union_scope,actor_id,target_id,action,prior,updated,allowed)
      VALUES(scope,league,actor,selected,'permissions',jsonb_build_object('allowed',previous),
        jsonb_build_object('allowed',rights),rights) RETURNING id INTO current_version;
  END IF;

  SELECT COALESCE(jsonb_agg(jsonb_build_object('id',r.user_id,'name',
     COALESCE(NULLIF(trim(p.display_name),''),NULLIF(trim(p.username),''),'Manager'),
     'allowed',smarter_private.mtt_rights(scope,league,r.user_id)) ORDER BY r.user_id),'[]')
    INTO staff FROM (
      SELECT cm.user_id FROM public.club_members cm WHERE actor=proprietor AND cm.club_id=p_club
        AND cm.role IN ('owner','co_owner','admin') AND COALESCE(cm.status,'active') IN ('active','approved')
      UNION SELECT ua.user_id FROM public.union_admins ua WHERE actor=proprietor AND league AND ua.union_id=scope
      UNION SELECT actor WHERE actor<>proprietor
    ) r LEFT JOIN public.profiles p ON p.id=r.user_id
   WHERE r.user_id<>proprietor AND (public.fn_can_create_games(p_club,r.user_id)
       OR public.fn_can_manage_tournament_schedule(p_union,p_club,r.user_id));
  IF actor=proprietor THEN
    SELECT COALESCE(jsonb_agg(jsonb_build_object('actor',h.actor_id,'at',h.changed_at,'target',h.target_id,
      'action',h.action,'before',h.prior,'after',h.updated) ORDER BY h.id DESC),'[]') INTO history
    FROM (SELECT * FROM smarter_private.mtt_operator_actions a
       WHERE a.scope_id=scope AND a.union_scope=league ORDER BY a.id DESC LIMIT 50) h;
  END IF;
  RETURN jsonb_build_object('owner',actor=proprietor,'version',current_version,'staff',staff,'history',history);
END
$fn$;
REVOKE ALL ON FUNCTION public.mtt_operator_policy(uuid,uuid,jsonb) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.mtt_operator_policy(uuid,uuid,jsonb) TO authenticated;
-- @probe-for: public.mtt_operator_policy
DO $probe$
BEGIN
  BEGIN
    PERFORM public.mtt_operator_policy(gen_random_uuid(),NULL);
    RAISE EXCEPTION 'Anonymous permission read accepted';
  EXCEPTION WHEN insufficient_privilege THEN IF SQLERRM <> 'not_authenticated' THEN RAISE; END IF; END;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- Existing RPCs own positive authority. This private check can only remove
-- permissions. The shared lock lasts through commit so revoking an operator
-- cannot race between the permission check and the audit record.
CREATE FUNCTION smarter_private.mtt_admin_action(p_club uuid,p_union uuid,p_target uuid,p_required text[],p_before jsonb,p_after jsonb)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $fn$
DECLARE
  actor uuid := auth.uid();
  league uuid;
  scope uuid;
BEGIN
  IF actor IS NULL OR p_club IS NULL OR cardinality(p_required)=0 THEN RETURN; END IF;
  IF NOT COALESCE(public.fn_caller_session_is_live(),false) THEN
    RAISE EXCEPTION 'not_authenticated' USING ERRCODE='42501';
  END IF;
  IF EXISTS (SELECT 1 FROM public.clubs c WHERE c.id=p_club AND c.asset::text='diamonds') THEN RETURN; END IF;
  SELECT COALESCE(c.own_union_id,c.member_union_id) INTO league FROM public.fn_club_union_context(p_club) c;
  -- Do not let an operator substitute an unrelated union to avoid a restriction
  -- or make administrative records visible to another organization's owner.
  IF p_union IS NOT NULL AND p_union IS DISTINCT FROM league THEN
    RAISE EXCEPTION 'mtt_operator_scope_changed' USING ERRCODE='42501';
  END IF;
  scope := COALESCE(league,p_club);
  PERFORM pg_advisory_xact_lock_shared(hashtextextended('mtt-operator:'||scope::text,0));
  IF actor IS DISTINCT FROM smarter_private.mtt_branding_owner(scope,league)
     AND NOT p_required <@ smarter_private.mtt_rights(scope,league IS NOT NULL,actor) THEN
    RAISE EXCEPTION 'mtt_operator_permission_denied' USING ERRCODE='42501';
  END IF;
  IF p_before IS NULL AND p_after IS NULL THEN RETURN; END IF;
  INSERT INTO smarter_private.mtt_operator_actions(scope_id,union_scope,actor_id,target_id,action,prior,updated)
    VALUES(scope,league IS NOT NULL,actor,p_target,array_to_string(p_required,','),p_before,p_after);
END
$fn$;
REVOKE ALL ON FUNCTION smarter_private.mtt_admin_action(uuid,uuid,uuid,text[],jsonb,jsonb) FROM PUBLIC,anon,authenticated,service_role;
-- @probe-for: smarter_private.mtt_admin_action
DO $probe$
BEGIN
  PERFORM smarter_private.mtt_admin_action(NULL,NULL,NULL,ARRAY[]::text[],NULL,NULL);
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- Restrict the final persisted values. In particular fn_owner_start_tournament_now
-- sets start_time=now(), and managed cancellation has its own transaction
-- marker. A normal engine state transition is never an administrative cancel.
CREATE FUNCTION smarter_private.mtt_operator_event() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $fn$
DECLARE
  needed text[] := '{}';
  prior jsonb;
  updated jsonb;
  fields text[] := ARRAY['name','start_time','max_players','guaranteed_prize','game_type','variant',
    'buy_in_amount','buy_in_fee','is_private','status','tournament_type','starting_chips','min_players',
    'table_size','payout_percent','late_reg_levels','rebuy_levels','addon_levels','satellite_seats',
    'short_description','blind_structure','mtt_artwork'];
BEGIN
  IF auth.uid() IS NULL OR NEW.club_id IS NULL OR NEW.tournament_type::text NOT IN ('MTT','XMTT') THEN RETURN NEW; END IF;
  IF TG_WHEN='BEFORE' THEN
    -- Only explicit insert artwork reaches this guard. The default and
    -- schedule snapshot are assigned later by guard_mtt_artwork.
    PERFORM smarter_private.mtt_admin_action(NEW.club_id,NEW.union_id,NEW.id,ARRAY['artwork'],NULL,NULL);
    RETURN NEW;
  END IF;
  IF TG_OP='INSERT' THEN
    needed := ARRAY['create','publish'];
    IF COALESCE(NEW.guaranteed_prize,0)>0 THEN needed := array_append(needed,'guarantee'); END IF;
  ELSE
    -- Managed commands currently expose only name, capacity and time. Also
    -- protect authored terms if a later approved editor exposes them. Never
    -- gate a changing entrant count, payout reprice, player stack or blind clock.
    IF (OLD.name,OLD.max_players,OLD.start_time,OLD.buy_in_amount,OLD.buy_in_fee,OLD.starting_chips,
        OLD.min_players,OLD.table_size,OLD.short_description,OLD.blind_structure,OLD.game_type,OLD.is_private)
       IS DISTINCT FROM
       (NEW.name,NEW.max_players,NEW.start_time,NEW.buy_in_amount,NEW.buy_in_fee,NEW.starting_chips,
        NEW.min_players,NEW.table_size,NEW.short_description,NEW.blind_structure,NEW.game_type,NEW.is_private) THEN
      needed := ARRAY['edit'];
      IF OLD.start_time IS DISTINCT FROM NEW.start_time THEN needed := array_append(needed,'publish'); END IF;
    END IF;
    IF OLD.guaranteed_prize IS DISTINCT FROM NEW.guaranteed_prize THEN needed := array_append(needed,'guarantee'); END IF;
    IF OLD.status IS DISTINCT FROM NEW.status AND NEW.status='CANCELLED'
        AND current_setting('app.managed_game_lifecycle',true)='on' THEN needed := array_append(needed,'cancel'); END IF;
    IF cardinality(needed)>0 THEN
      SELECT jsonb_object_agg(k,v) INTO prior FROM jsonb_each(to_jsonb(OLD)) e(k,v) WHERE k=ANY(fields);
    END IF;
    IF OLD.mtt_artwork IS DISTINCT FROM NEW.mtt_artwork THEN
      PERFORM smarter_private.mtt_admin_action(NEW.club_id,NEW.union_id,NEW.id,ARRAY['artwork'],OLD.mtt_artwork,NEW.mtt_artwork);
    END IF;
  END IF;
  IF cardinality(needed)>0 THEN
    SELECT jsonb_object_agg(k,v) INTO updated FROM jsonb_each(to_jsonb(NEW)) e(k,v) WHERE k=ANY(fields);
    PERFORM smarter_private.mtt_admin_action(NEW.club_id,NEW.union_id,NEW.id,needed,prior,updated);
  END IF;
  RETURN NEW;
END $fn$;
REVOKE ALL ON FUNCTION smarter_private.mtt_operator_event() FROM PUBLIC,anon,authenticated,service_role;

-- Administrative history uses a positive list. Never copy a free-form
-- schedule payload, private entry credentials or request/session information.
CREATE FUNCTION smarter_private.mtt_schedule_snapshot(p_row jsonb) RETURNS jsonb
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $fn$
  SELECT (SELECT jsonb_object_agg(k,v) FROM jsonb_each(p_row) e(k,v)
          WHERE k IN ('name','description','active','days_of_week','start_times_utc','interval_minutes','time_zone'))
    || jsonb_build_object('config',(SELECT jsonb_object_agg(k,v) FROM jsonb_each(p_row->'config') e(k,v)
      WHERE k IN ('type','gameVariant','gameType','guaranteedPrize','guaranteed_prize','buyIn','buyInFee',
       'buyInAmount','startingStack','minPlayers','maxPlayers','tableSize','payoutPercent','lateRegLevels',
       'lateRegistrationLevels','lateRegistrationMinutes','rebuyLevels','addonLevels','isPrivate',
       'isRebuy','isReentry','maxRebuys','maxReentries','rebuyCost','rebuyChips','addonCost','addonChips',
       'isBounty','bountyAmount','freeBuy','satelliteSeats','satelliteTargetId','blindStructure','payoutStructure','mttArtwork')))
$fn$;
REVOKE ALL ON FUNCTION smarter_private.mtt_schedule_snapshot(jsonb) FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION smarter_private.mtt_operator_schedule() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $fn$
DECLARE
  needed text[] := '{}';
  prior jsonb;
  old_config jsonb := '{}';
  was_mtt boolean;
  is_mtt boolean;
  config jsonb := COALESCE(NEW.config,'{}');
BEGIN
  IF auth.uid() IS NULL OR NEW.club_id IS NULL THEN RETURN NEW; END IF;
  IF TG_OP='UPDATE' THEN
    -- A governance trigger (e.g. joining a union) disables existing schedules
    -- as a condition of the membership transition. No staff edit is involved.
    IF pg_trigger_depth()>1 AND OLD.active AND NOT NEW.active
       AND to_jsonb(OLD)-ARRAY['active','updated_at']=to_jsonb(NEW)-ARRAY['active','updated_at'] THEN
      RETURN NEW;
    END IF;
    old_config := COALESCE(OLD.config,'{}');
  END IF;
  -- A target-linked fixed label can actually spawn a satellite. Apply the
  -- canonical upsert's target classification even on a change of type.
  SELECT bool_or(is_old AND eligible),bool_or(NOT is_old AND eligible) INTO was_mtt,is_mtt
    FROM (SELECT is_old,lower(COALESCE(cfg->>'type','mtt')) NOT IN ('spin','sng')
          OR public.fn_ca_is_new_mtt(jsonb_build_object(
            'satellite_target_id',cfg->'satellite_target_id','satelliteTargetId',cfg->'satelliteTargetId',
            'satellite_target',cfg->'satellite_target','satelliteTarget',cfg->'satelliteTarget')) AS eligible
          FROM (VALUES(false,config),(true,old_config)) x(is_old,cfg)) formats;
  IF NOT is_mtt AND (TG_OP='INSERT' OR NOT was_mtt) THEN RETURN NEW; END IF;
  IF TG_OP='INSERT' THEN
    needed := ARRAY['create','recurring'];
  ELSE
    IF OLD.club_id IS DISTINCT FROM NEW.club_id OR OLD.union_id IS DISTINCT FROM NEW.union_id THEN
      RAISE EXCEPTION 'mtt_operator_scope_changed' USING ERRCODE='42501';
    END IF;
    prior := smarter_private.mtt_schedule_snapshot(to_jsonb(OLD));
    IF (to_jsonb(OLD)-ARRAY['updated_at','config']) IS DISTINCT FROM (to_jsonb(NEW)-ARRAY['updated_at','config'])
       OR (old_config-'mttArtwork') IS DISTINCT FROM (config-'mttArtwork') THEN
      needed := ARRAY['recurring'];
      IF NOT was_mtt AND is_mtt THEN needed := array_append(needed,'create'); END IF;
    END IF;
  END IF;
  IF cardinality(needed)>0 AND NEW.active THEN needed := array_append(needed,'publish'); END IF;
  IF COALESCE(old_config->>'guaranteedPrize','0') IS DISTINCT FROM COALESCE(config->>'guaranteedPrize','0')
     OR COALESCE(old_config->>'guaranteed_prize','0') IS DISTINCT FROM COALESCE(config->>'guaranteed_prize','0') THEN
    needed := array_append(needed,'guarantee');
  END IF;
  IF COALESCE(old_config->'mttArtwork','{}') IS DISTINCT FROM COALESCE(config->'mttArtwork','{}') THEN
    needed := array_append(needed,'artwork');
  END IF;
  IF cardinality(needed)>0 THEN
    PERFORM smarter_private.mtt_admin_action(NEW.club_id,NEW.union_id,NEW.id,needed,prior,
      smarter_private.mtt_schedule_snapshot(to_jsonb(NEW)));
  END IF;
  RETURN NEW;
END $fn$;
REVOKE ALL ON FUNCTION smarter_private.mtt_operator_schedule() FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION smarter_private.mtt_operator_library() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $fn$
BEGIN
  PERFORM smarter_private.mtt_admin_action(NEW.club_id,NEW.union_id,NEW.entity_id,ARRAY['artwork'],
    NEW.previous,NEW.artwork);
  RETURN NEW;
END $fn$;
REVOKE ALL ON FUNCTION smarter_private.mtt_operator_library() FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION smarter_private.mtt_operator_close_schedule() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $fn$
DECLARE
  host uuid;
  league uuid;
  prior jsonb;
BEGIN
  IF NEW.game_kind<>'tournament' OR NEW.status NOT IN ('scheduled','cancelled') OR auth.uid() IS NULL THEN RETURN NEW; END IF;
  SELECT t.club_id,t.union_id INTO host,league FROM public.tournaments t WHERE t.id=NEW.game_id
    AND t.tournament_type::text IN ('MTT','XMTT');
  IF FOUND THEN
    IF TG_OP='UPDATE' THEN prior := jsonb_build_object('scheduledClose',OLD.execute_at,'state',OLD.status); END IF;
    PERFORM smarter_private.mtt_admin_action(host,league,NEW.game_id,ARRAY['cancel'],prior,
      jsonb_build_object('scheduledClose',NEW.execute_at,'state',NEW.status));
  END IF;
  RETURN NEW;
END $fn$;
REVOKE ALL ON FUNCTION smarter_private.mtt_operator_close_schedule() FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION smarter_private.mtt_operator_stage() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $fn$
DECLARE
  host uuid;
  league uuid;
BEGIN
  IF auth.uid() IS NULL THEN RETURN NEW; END IF;
  SELECT t.club_id,t.union_id INTO host,league FROM public.tournaments t WHERE t.id=NEW.tournament_id
    AND t.tournament_type::text IN ('MTT','XMTT');
  IF FOUND THEN
    IF NEW.kind='seal' THEN
      PERFORM smarter_private.mtt_admin_action(host,league,NEW.tournament_id,ARRAY['create','publish'],NULL,NEW.facts);
    ELSE
      PERFORM smarter_private.mtt_admin_action(host,league,NEW.tournament_id,ARRAY['edit','publish'],
        jsonb_build_object('stage',NEW.stage_no,'start',NEW.facts->'previous_start_utc'),
        jsonb_build_object('stage',NEW.stage_no,'start',NEW.facts->'scheduled_start_utc'));
    END IF;
  END IF;
  RETURN NEW;
END $fn$;
REVOKE ALL ON FUNCTION smarter_private.mtt_operator_stage() FROM PUBLIC,anon,authenticated,service_role;

-- Preserve the service-only ACL from 20261211013933. This is the voluntary
-- administrator removal adapter, never self-unregistration, cancellation,
-- launch release or the exact payment authority. The latter owns the amounts.
DO $check$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_proc p
       WHERE p.oid='public.fn_admin_remove_tournament_player(uuid,uuid)'::regprocedure
         AND p.prosecdef AND md5(p.prosrc)='b2480df4bdf869e573d831a203e980c9'
         AND NOT has_function_privilege('authenticated',p.oid,'EXECUTE')
         AND NOT has_function_privilege('anon',p.oid,'EXECUTE')
         AND has_function_privilege('service_role',p.oid,'EXECUTE')) THEN
    RAISE EXCEPTION 'admin_removal_authority_changed';
  END IF;
END $check$;

CREATE OR REPLACE FUNCTION public.fn_admin_remove_tournament_player(
  p_tournament_id uuid,p_user_id uuid
)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $fn$
DECLARE
  v_uid uuid:=auth.uid();
  v_club_id uuid;
  v_union_id uuid;
  v_mtt boolean;
  v_result jsonb;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'fn_admin_remove_tournament_player requires an authenticated caller'
      USING ERRCODE='28000';
  END IF;
  IF NOT COALESCE(public.fn_caller_session_is_live(),false) THEN
    RAISE EXCEPTION 'fn_admin_remove_tournament_player requires a live session'
      USING ERRCODE='28000';
  END IF;
  SELECT t.club_id,t.union_id,t.tournament_type::text IN ('MTT','XMTT')
    INTO v_club_id,v_union_id,v_mtt FROM public.tournaments t WHERE t.id=p_tournament_id;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok',false,'reason','tournament_not_found');
  END IF;
  IF NOT COALESCE(public.fn_can_create_games(v_club_id,v_uid),false) THEN
    RETURN jsonb_build_object('ok',false,'reason','not_authorized');
  END IF;
  IF v_mtt THEN
    PERFORM smarter_private.mtt_admin_action(v_club_id,v_union_id,p_tournament_id,ARRAY['refund'],NULL,NULL);
  END IF;
  v_result := public.fn_ca_unregister_tournament_player_exact(
    p_tournament_id,p_user_id,NULL,'Administrator tournament removal refund');
  IF v_mtt AND v_result->'ok'='true'::jsonb AND v_result->'replayed'='false'::jsonb THEN
    PERFORM smarter_private.mtt_admin_action(v_club_id,v_union_id,p_tournament_id,ARRAY['refund'],
      jsonb_build_object('registered',true,'userId',p_user_id),
      jsonb_build_object('registered',false,'userId',p_user_id,'registrationId',v_result->'registration_id'));
  END IF;
  RETURN v_result;
END $fn$;
REVOKE ALL ON FUNCTION public.fn_admin_remove_tournament_player(uuid,uuid) FROM PUBLIC,anon,authenticated;
-- @probe-for: public.fn_admin_remove_tournament_player
DO $probe$
BEGIN
  BEGIN
    PERFORM public.fn_admin_remove_tournament_player(NULL,NULL);
    RAISE EXCEPTION 'Anonymous removal accepted';
  EXCEPTION WHEN SQLSTATE '28000' THEN
    IF SQLERRM<>'fn_admin_remove_tournament_player requires an authenticated caller' THEN RAISE; END IF;
  END;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- Acquire table DDL locks only at the end. No gameplay or wallet rows change.
CREATE TRIGGER mtt_operator_library AFTER INSERT ON smarter_private.mtt_artwork_changes
  FOR EACH ROW WHEN (NEW.entity IN ('design','default')) EXECUTE FUNCTION smarter_private.mtt_operator_library();
CREATE TRIGGER mtt_operator_schedule AFTER INSERT OR UPDATE ON public.tournament_schedules
  FOR EACH ROW EXECUTE FUNCTION smarter_private.mtt_operator_schedule();
CREATE TRIGGER mtt_operator_close_schedule AFTER INSERT OR UPDATE ON public.managed_game_schedules
  FOR EACH ROW WHEN (NEW.game_kind='tournament') EXECUTE FUNCTION smarter_private.mtt_operator_close_schedule();
CREATE TRIGGER mtt_operator_stage AFTER INSERT ON public.tournament_stage_transitions
  FOR EACH ROW WHEN (NEW.kind IN ('seal','reschedule')) EXECUTE FUNCTION smarter_private.mtt_operator_stage();
INSERT INTO public.ca_declared_money_triggers(table_name,trigger_name,note) VALUES
 ('tournaments','check_mtt_operator_artwork','Restrict explicit staff insert artwork before automatic inheritance. No gameplay or ledger changes.'),
 ('tournaments','mtt_operator_event','Restrict and audit staff creation, publication, copy, guarantee and artwork. No ledger, player, entry or payout changes.');
CREATE TRIGGER check_mtt_operator_artwork BEFORE INSERT ON public.tournaments
 FOR EACH ROW WHEN (NEW.mtt_artwork <> '{}'::jsonb) EXECUTE FUNCTION smarter_private.mtt_operator_event();
CREATE TRIGGER mtt_operator_event AFTER INSERT OR UPDATE OF name,start_time,max_players,guaranteed_prize,status,mtt_artwork,
 buy_in_amount,buy_in_fee,starting_chips,min_players,table_size,short_description,blind_structure,game_type,is_private
 ON public.tournaments FOR EACH ROW EXECUTE FUNCTION smarter_private.mtt_operator_event();
COMMIT;
