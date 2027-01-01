-- KINGS CLUB weekly opt-in. Existing certificates, balances, membership offers
-- and previous sources remain untouched. The club pays the new program.
-- @live-proof: SELECT md5(pg_get_functiondef('public.fn_club_set_member_role(uuid,uuid,text,uuid,numeric,numeric,boolean,numeric)'::regprocedure)) = 'ed541e3330c03cdbb914e8c12d7ca8c9'
-- @live-proof: SELECT md5(pg_get_functiondef('public.fn_reassign_club_members(uuid,uuid[],uuid,uuid,uuid)'::regprocedure)) = 'e5dbd4b2c7a37b9e9540986d75c935af'
-- @live-proof: SELECT to_regprocedure('public.fn_kings_weekly_rakeback(uuid,boolean,text)') IS NOT NULL AND NOT has_function_privilege('anon','public.fn_kings_weekly_rakeback(uuid,boolean,text)','EXECUTE')
-- @live-proof: SELECT md5(pg_get_functiondef('public.fn_club_staff_notice_role_event()'::regprocedure)) = '62795fd64d47c4ec88bb606b6e320889'
BEGIN;
SET LOCAL lock_timeout='1s';
SET LOCAL statement_timeout='8s';

CREATE TABLE smarter_private.kings_weekly_program (
 singleton boolean PRIMARY KEY DEFAULT true CHECK(singleton),
 owner_id uuid NOT NULL,
 starts_at timestamptz NOT NULL
);
CREATE TABLE smarter_private.kings_weekly_choices (
 player uuid NOT NULL, effective_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 enabled boolean NOT NULL, revision uuid NOT NULL DEFAULT gen_random_uuid(),
 PRIMARY KEY(player,effective_at), UNIQUE(revision)
);
CREATE TABLE smarter_private.kings_weekly_referrers (
 player uuid PRIMARY KEY, qualified_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
REVOKE ALL ON smarter_private.kings_weekly_program,smarter_private.kings_weekly_choices,smarter_private.kings_weekly_referrers FROM PUBLIC,anon,authenticated,service_role;

-- NULL delegates to the original agreement. Zero explicitly turns off the
-- fallback. Preserve a better outside offer even while the club plan is off.
CREATE FUNCTION smarter_private.kings_weekly_rate(p_player uuid,p_at timestamptz,m jsonb,d jsonb)
RETURNS numeric LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,smarter_private AS $rate$
DECLARE
 program smarter_private.kings_weekly_program%ROWTYPE;
 deal numeric:=coalesce((m->>'player_rakeback_pct')::numeric,0);
 offered numeric:=0;
 tier numeric:=0;
BEGIN
 IF coalesce(m->>'role','') NOT IN ('player','member') THEN RETURN NULL; END IF;
 SELECT * INTO STRICT program FROM smarter_private.kings_weekly_program;
 IF p_at < program.starts_at THEN RETURN NULL; END IF;
 IF deal>0 OR coalesce((m->>'player_rakeback_explicit')::boolean,false) THEN
   offered:=deal;
 ELSIF (m->>'agent_id')::uuid <> program.owner_id THEN
   offered:=coalesce((d#>>'{agreement,terms,player_rakeback_rate}')::numeric,0);
 END IF;
 IF (SELECT enabled FROM smarter_private.kings_weekly_choices
       WHERE player=p_player AND effective_at<=p_at ORDER BY effective_at DESC LIMIT 1) THEN
   tier:=CASE WHEN EXISTS(SELECT FROM smarter_private.kings_weekly_referrers WHERE player=p_player AND qualified_at<=p_at)
     THEN 0.20 ELSE 0.10 END;
 END IF;
 IF offered>0.10 AND (d->>'rate')::numeric>0 THEN
   offered:=least(offered,greatest((d->>'rate')::numeric-0.10,0));
 END IF;
 IF offered>0.10 AND offered>=tier THEN RETURN NULL; END IF;
 RETURN tier;
END $rate$;
REVOKE ALL ON FUNCTION smarter_private.kings_weekly_rate(uuid,timestamptz,jsonb,jsonb) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION smarter_private.kings_weekly_rate(uuid,timestamptz,jsonb,jsonb) TO service_role;

CREATE FUNCTION public.fn_kings_weekly_rakeback(p_account uuid,p_enabled boolean DEFAULT NULL,p_revision text DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $choice$
DECLARE
 uid uuid:=auth.uid();
 cid constant uuid:='a41434bb-8d0c-400a-8f0d-e8b3d65afed4';
 choice smarter_private.kings_weekly_choices%ROWTYPE;
 verified integer;
BEGIN
 IF uid IS NULL OR uid IS DISTINCT FROM p_account OR public.fn_caller_session_is_live() IS NOT TRUE THEN
   RAISE EXCEPTION 'Sign in again' USING ERRCODE='28000';
 END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('kings-weekly:'||uid::text,0));
 IF NOT EXISTS(SELECT FROM public.club_members WHERE club_id=cid AND user_id=uid AND role IN ('member','player')
       AND status IN ('active','approved') AND is_active AND membership_lifecycle_status='active')
    OR EXISTS(SELECT FROM public.agents WHERE club_id=cid AND user_id=uid AND status='active') THEN
   RETURN jsonb_build_object('eligible',false);
 END IF;
 SELECT * INTO choice FROM smarter_private.kings_weekly_choices WHERE player=uid ORDER BY effective_at DESC LIMIT 1;
 IF p_enabled IS NOT NULL AND p_enabled<>coalesce(choice.enabled,false) THEN
   IF p_revision IS DISTINCT FROM coalesce(choice.revision::text,'initial') THEN
     RAISE EXCEPTION 'Rakeback changed. Reload before changing it again.' USING ERRCODE='P0001';
   END IF;
   INSERT INTO smarter_private.kings_weekly_choices(player,enabled) VALUES(uid,p_enabled) RETURNING * INTO choice;
 END IF;
 SELECT count(*) INTO verified FROM public.club_members cm
   CROSS JOIN LATERAL smarter_private.user_email_and_phone_verified(cm.user_id) v
   WHERE cm.club_id=cid AND cm.invited_by=uid AND cm.user_id<>uid
     AND cm.status IN ('active','approved','automatic') AND v.fully_verified IS TRUE
     AND NOT smarter_private.users_share_verified_phone(uid,cm.user_id);
 RETURN jsonb_build_object('eligible',true,'enabled',coalesce(choice.enabled,false),
   'revision',coalesce(choice.revision::text,'initial'),'verified',verified,
   'rate',public.fn_player_rakeback_rate(uid,cid,0));
END $choice$;
REVOKE ALL ON FUNCTION public.fn_kings_weekly_rakeback(uuid,boolean,text) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.fn_kings_weekly_rakeback(uuid,boolean,text) TO authenticated;

DO $edit$
DECLARE f record; body text;
BEGIN
 FOR f IN SELECT * FROM (VALUES ('public.fn_player_rakeback_rate(uuid,uuid,numeric)','b3e9c2946f419b0e134a3bf5d0c7fdf2')) AS targets(sig,expected) LOOP
   body:=pg_get_functiondef(f.sig::regprocedure);
   IF md5(body)<>f.expected THEN RAISE EXCEPTION 'Review changed predecessor %', f.sig; END IF;
   body:=replace(body,$old$  -- 1. the player$old$,$new$  IF p_club_id='a41434bb-8d0c-400a-8f0d-e8b3d65afed4'::uuid THEN
    SELECT smarter_private.kings_weekly_rate(cm.user_id,clock_timestamp(),to_jsonb(cm),
      jsonb_build_object('rate',v_upline_rate,'agreement',jsonb_build_object('terms',jsonb_build_object('player_rakeback_rate',v_agent_default))))
      INTO v_rate FROM public.club_members cm WHERE cm.club_id=p_club_id AND cm.user_id=p_user_id;
    IF NOT FOUND THEN RETURN 0; END IF;
    IF v_rate IS NOT NULL THEN RETURN v_rate; END IF;
  END IF;
  -- 1. the player$new$);
   IF md5(body)=f.expected THEN RAISE EXCEPTION 'No change to %', f.sig; END IF;
   EXECUTE body;
 END LOOP;
END $edit$;

DO $edit$
DECLARE f record; body text;
BEGIN
 FOR f IN SELECT * FROM (VALUES ('public.ca_club_members_page(uuid,text,text,text,jsonb,integer)','9c1e9a4e7c9978965b4387de716f29e1')) AS targets(sig,expected) LOOP
   body:=pg_get_functiondef(f.sig::regprocedure);
   IF md5(body)<>f.expected THEN RAISE EXCEPTION 'Review changed predecessor %', f.sig; END IF;
   body:=replace(body,$old$WHEN rb.is_agent_or_owner THEN 0::numeric$old$,$new$WHEN rb.is_agent_or_owner THEN 0::numeric
             WHEN rb.management_club_id='a41434bb-8d0c-400a-8f0d-e8b3d65afed4'::uuid THEN public.fn_player_rakeback_rate(rb.user_id,rb.management_club_id,0)$new$);
   IF md5(body)=f.expected THEN RAISE EXCEPTION 'No change to %', f.sig; END IF;
   EXECUTE body;
 END LOOP;
END $edit$;

DO $edit$
DECLARE f record; body text;
BEGIN
 FOR f IN SELECT * FROM (VALUES ('public.fn_calculate_cash_rakeback_periods(uuid,date,date,uuid[])','15ec06cce006c02f7ca3b07e017ed668'),
  ('public.fn_rakeback_split_check(uuid,date,date,uuid[])','c20e05ce485ba8253c2bb21aca91781d'),
  ('public.fn_rakeback_split_write(uuid,date,date,uuid[])','2f1f220d3a6f0299e8db26a9136e5347')) AS targets(sig,expected) LOOP
   body:=pg_get_functiondef(f.sig::regprocedure);
   IF md5(body)<>f.expected THEN RAISE EXCEPTION 'Review changed predecessor %', f.sig; END IF;
   body:=replace(body,$old$SELECT p.*,CASE WHEN COALESCE((p.member$old$,$new$SELECT p.*,CASE WHEN p_club_id='a41434bb-8d0c-400a-8f0d-e8b3d65afed4'::uuid AND NOT p.own_play THEN
       smarter_private.kings_weekly_rate(p.player_id,p.earned_at,p.member,p.direct) END AS club_rate,
     CASE WHEN COALESCE((p.member$new$);
   body:=replace(body,$old$SELECT r.*,CASE WHEN r.own_play THEN 0::numeric$old$,$new$SELECT r.*,CASE WHEN r.club_rate IS NULL THEN r.member_agent END AS funding_agent,
    CASE WHEN r.own_play THEN 0::numeric WHEN r.club_rate IS NOT NULL THEN r.club_rate$new$);
   body:=replace(body,$old$COALESCE(e.member_agent::text,'club')$old$,$new$COALESCE(e.funding_agent::text,'club')$new$);
   body:=replace(body,$old$min(e.member_agent::text)$old$,$new$min(e.funding_agent::text)$new$);
   body:=replace(body,$old$'payer_kind',CASE WHEN e.member_agent IS NULL$old$,$new$'payer_kind',CASE WHEN e.funding_agent IS NULL$new$);
   body:=replace(body,$old$'payer_user_id',e.member_agent)$old$,$new$'payer_user_id',e.funding_agent)$new$);
   IF md5(body)=f.expected THEN RAISE EXCEPTION 'No change to %', f.sig; END IF;
   EXECUTE body;
 END LOOP;
END $edit$;

DO $edit$
DECLARE f record; body text;
BEGIN
 FOR f IN SELECT * FROM (VALUES ('public.fn_settle_accounting_rakeback_stage(text,uuid,timestamp with time zone,timestamp with time zone)','8d2e7d260dbea0ac8054772dcecff89b'),
  ('public.fn_settle_accounting_rakeback_window(uuid,uuid,timestamp with time zone,timestamp with time zone)','972a500c104aa969b2358887dc1a9407')) AS targets(sig,expected) LOOP
   body:=pg_get_functiondef(f.sig::regprocedure);
   IF md5(body)<>f.expected THEN RAISE EXCEPTION 'Review changed predecessor %', f.sig; END IF;
   body:=replace(body,$old$CASE WHEN (((rs.contract#>>'{membership,terms,player_rakeback_pct}')$old$,$new$CASE WHEN rs.club_id='a41434bb-8d0c-400a-8f0d-e8b3d65afed4'::uuid AND smarter_private.kings_weekly_rate(rs.player_id,rs.earned_at,rs.contract#>'{membership,terms}',rs.contract->'tiers'->0) IS NOT NULL THEN NULL::uuid WHEN (((rs.contract#>>'{membership,terms,player_rakeback_pct}')$new$);
   IF md5(body)=f.expected THEN RAISE EXCEPTION 'No change to %', f.sig; END IF;
   EXECUTE body;
 END LOOP;
END $edit$;


-- Each earned promotion has a single invitation and one exclusive slot.
CREATE TABLE smarter_private.kings_agent_meetings (
 player uuid PRIMARY KEY, host uuid NOT NULL, promotion uuid NOT NULL UNIQUE,
 starts_at timestamptz UNIQUE, invited_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 invitation jsonb NOT NULL, confirmation jsonb, CHECK(host<>player)
);
REVOKE ALL ON smarter_private.kings_agent_meetings FROM PUBLIC,anon,authenticated,service_role;
CREATE FUNCTION public.fn_kings_meeting_to_talk(p_account uuid,p_slot timestamptz DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $meet$
DECLARE
 cid constant uuid:='a41434bb-8d0c-400a-8f0d-e8b3d65afed4';
 uid uuid:=auth.uid();
 meeting smarter_private.kings_agent_meetings%ROWTYPE;
 tz constant text:='America/Chicago';
 today date;
 slots timestamptz[];
 sent jsonb;
BEGIN
 IF uid IS NULL OR uid IS DISTINCT FROM p_account OR public.fn_caller_session_is_live() IS NOT TRUE THEN
   RAISE EXCEPTION 'Sign in again' USING ERRCODE='28000';
 END IF;
 SELECT * INTO meeting FROM smarter_private.kings_agent_meetings WHERE player=uid FOR UPDATE;
 IF NOT FOUND OR NOT EXISTS(SELECT FROM public.agents a JOIN public.clubs c ON c.id=a.club_id
    WHERE a.club_id=cid AND a.user_id=uid AND a.status='active' AND c.owner_id=meeting.host)
    OR NOT public.fn_cashier_member_is_active(cid,uid) THEN
    RETURN jsonb_build_object('invited',false);
 END IF;
 IF meeting.starts_at IS NOT NULL THEN
   RETURN jsonb_build_object('invited',true,'booked',meeting.starts_at);
 END IF;
 IF p_slot IS NOT NULL THEN PERFORM pg_advisory_xact_lock(hashtextextended('kings-meetings',0)); END IF;
 today:=(clock_timestamp() AT TIME ZONE tz)::date;
 SELECT array_agg(slot ORDER BY slot) INTO slots FROM (
    SELECT ((today+day_offset)+time '10:00'+n*interval '15 minutes') AT TIME ZONE tz AS slot
    FROM generate_series(0,1) day_offset CROSS JOIN generate_series(0,47) n
 ) possible WHERE slot>clock_timestamp() AND NOT EXISTS(
   SELECT FROM smarter_private.kings_agent_meetings booked WHERE booked.starts_at=slot);
 IF p_slot IS NULL OR (p_slot=ANY(slots)) IS NOT TRUE THEN
   RETURN jsonb_build_object('invited',true,'slots',coalesce(slots,ARRAY[]::timestamptz[]),'taken',p_slot IS NOT NULL);
 END IF;
 UPDATE smarter_private.kings_agent_meetings SET starts_at=p_slot WHERE player=uid;
 sent:=public.fn_send_club_welcome_text(cid,uid,meeting.host,
    'Meeting to Talk confirmed for '||to_char(p_slot AT TIME ZONE tz,'FMDay, FMMonth FMDD, YYYY "at" FMHH12:MI AM')||
    ' Central time. We’ll chat here in Messenger for 15 minutes.',1,'kings_agent_meeting_confirmed');
 IF sent->>'status' IS DISTINCT FROM 'sent' THEN RAISE EXCEPTION 'Messenger confirmation unavailable'; END IF;
 UPDATE smarter_private.kings_agent_meetings SET confirmation=sent WHERE player=uid;
 RETURN jsonb_build_object('invited',true,'booked',p_slot);
END $meet$;
REVOKE ALL ON FUNCTION public.fn_kings_meeting_to_talk(uuid,timestamptz) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.fn_kings_meeting_to_talk(uuid,timestamptz) TO authenticated;

-- Share exactly the existing role and assignment transactions. Public entry
-- points retain their authentication, second factor, session, authority and
-- agreement locks. Only the database can invoke the inner routines. An automatic
-- promotion records the beneficiary and a system action, never a staff login.
DO $extract$
DECLARE src text; pos integer; inner_src text; outer_src text;
BEGIN
 src:=pg_get_functiondef('public.fn_club_set_member_role(uuid,uuid,text,uuid,numeric,numeric,boolean,numeric)'::regprocedure);
 IF md5(src)<>'f8804e9af75ba470d28ea6729390f27c' THEN RAISE EXCEPTION 'Review role transaction'; END IF;
 pos:=strpos(src,'  IF p_role IS NULL OR p_role NOT IN');
 IF pos=0 THEN RAISE EXCEPTION 'Role boundary missing'; END IF;
 inner_src:=replace(split_part(src,'  -- Staff action:',1),
  'public.fn_club_set_member_role(', 'smarter_private.apply_club_role(p_system boolean, ')||
  '  v_actor:=p_actor_user_id;'||chr(10)||substr(src,pos);
 inner_src:=replace(inner_src,$a$VALUES (v_actor, COALESCE(v_actor_role, 'platform_admin'), 'set_member_role',$a$,
  $a$VALUES (CASE WHEN p_system THEN p_user_id ELSE v_actor END, CASE WHEN p_system THEN 'system' ELSE COALESCE(v_actor_role,'platform_admin') END, 'set_member_role',$a$);
 inner_src:=replace(inner_src,$a$'Role changed via fn_club_set_member_role'$a$,
  $a$CASE WHEN p_system THEN 'KINGS CLUB verified referral milestone' ELSE 'Role changed via fn_club_set_member_role' END$a$);
 EXECUTE inner_src;
 outer_src:=left(src,pos-1)||$a$  RETURN smarter_private.apply_club_role(false,p_club_id,p_user_id,p_role,v_actor,p_commission_rate,p_player_rakeback_rate,p_is_prepaid,p_credit_limit);
END;
$function$$a$;
 EXECUTE outer_src;

 src:=pg_get_functiondef('public.fn_reassign_club_members(uuid,uuid[],uuid,uuid,uuid)'::regprocedure);
 IF md5(src)<>'b1fb5210eff14d383bc205f25b09bfa6' THEN RAISE EXCEPTION 'Review assignment transaction'; END IF;
 pos:=strpos(src,' IF p_op_id IS NULL');
 IF pos=0 THEN RAISE EXCEPTION 'Assignment boundary missing'; END IF;
 inner_src:=replace(split_part(src,'  -- A dead session',1),
   'public.fn_reassign_club_members(', 'smarter_private.apply_club_assignment(p_system boolean, p_actor uuid, ')||
   replace(substr(src,pos),'auth.uid()','p_actor');
 inner_src:=replace(inner_src,$a$COALESCE(public.fn_club_bank_role(p_club_id),'union_overseer')$a$,
   $a$CASE WHEN p_system THEN 'system' ELSE COALESCE(public.fn_club_bank_role(p_club_id),'union_overseer') END$a$);
 EXECUTE inner_src;
 outer_src:=left(src,pos-1)||$a$ RETURN smarter_private.apply_club_assignment(false,auth.uid(),p_club_id,p_member_user_ids,p_agent_user_id,p_op_id,p_expected_agent_user_id);
END;
$function$$a$;
 EXECUTE outer_src;
END $extract$;
REVOKE ALL ON FUNCTION smarter_private.apply_club_role(boolean,uuid,uuid,text,uuid,numeric,numeric,boolean,numeric),
 smarter_private.apply_club_assignment(boolean,uuid,uuid,uuid[],uuid,uuid,uuid) FROM PUBLIC,anon,authenticated,service_role;

-- A promotion is recorded separately from the original 40% application.
-- Never change the terms that were requested or rewrite a reviewed decision.
ALTER TABLE public.club_referral_agent_requests
 DROP CONSTRAINT club_referral_agent_requests_requested_commission_rate_check,
 ADD CONSTRAINT club_referral_agent_requests_requested_commission_rate_check
 CHECK (requested_commission_rate=0.4000 OR
   (club_id='a41434bb-8d0c-400a-8f0d-e8b3d65afed4' AND requested_commission_rate=0.3000 AND status='approved')) NOT VALID;
ALTER TABLE public.club_referral_agent_requests VALIDATE CONSTRAINT club_referral_agent_requests_requested_commission_rate_check;

CREATE FUNCTION smarter_private.kings_verified_milestone(p_player uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $promote$
DECLARE
 cid constant uuid:='a41434bb-8d0c-400a-8f0d-e8b3d65afed4';
 host_id uuid;
 verified int;
 result jsonb;
 promotion_id uuid:=gen_random_uuid();
 players uuid[];
 invite jsonb;
BEGIN
 IF p_player IS NULL OR public.fn_ca_is_fixture_account(p_player) OR
    NOT EXISTS(SELECT FROM public.club_members WHERE club_id=cid AND user_id=p_player AND role IN ('member','player')
      AND status IN ('active','approved') AND is_active AND membership_lifecycle_status='active') THEN RETURN; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('kings-weekly:'||p_player::text,0));
 SELECT owner_id INTO STRICT host_id FROM public.clubs WHERE id=cid;
 IF p_player=host_id OR EXISTS(SELECT FROM public.agents WHERE club_id=cid AND user_id=p_player AND status='active')
   OR EXISTS(SELECT FROM smarter_private.kings_agent_meetings WHERE player=p_player) THEN RETURN; END IF;
 SELECT count(*) INTO verified FROM public.club_members m
 CROSS JOIN LATERAL smarter_private.user_email_and_phone_verified(m.user_id) v
 WHERE m.club_id=cid AND m.invited_by=p_player AND m.user_id<>p_player
   AND m.status IN ('active','approved','automatic') AND v.fully_verified IS TRUE
   AND NOT smarter_private.users_share_verified_phone(p_player,m.user_id);
 IF verified=0 THEN RETURN; END IF;
 IF NOT EXISTS(SELECT FROM smarter_private.user_email_and_phone_verified(p_player) WHERE fully_verified IS TRUE) THEN RETURN; END IF;
 INSERT INTO smarter_private.kings_weekly_referrers(player) VALUES(p_player) ON CONFLICT DO NOTHING;
 IF verified<4 THEN RETURN; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('agent-agreement:'||cid::text,0));
 PERFORM 1 FROM public.club_members WHERE club_id=cid AND user_id=p_player AND role IN ('member','player')
   AND status IN ('active','approved') AND is_active AND membership_lifecycle_status='active' FOR UPDATE;
 IF NOT FOUND OR EXISTS(SELECT FROM public.agents WHERE club_id=cid AND user_id=p_player AND status IS DISTINCT FROM 'inactive') THEN RETURN; END IF;

 result:=smarter_private.settle_one_club_referrer_rake(cid,p_player,'pre_promotion',NULL);
 IF (result->>'success')::boolean IS NOT TRUE AND coalesce(result->>'code','') NOT IN ('nothing_to_claim','pending_downline_verification') THEN
   RAISE EXCEPTION 'Referral settlement refused: %',result->>'code';
 END IF;
 result:=smarter_private.apply_club_role(true,cid,p_player,'agent',host_id,0.30,0,true,0);
 IF (result->>'success')::boolean IS NOT TRUE OR NOT EXISTS(SELECT FROM public.agents
    WHERE club_id=cid AND user_id=p_player AND status='active' AND commission_rate=0.30 AND is_prepaid AND credit_limit=0) THEN
    RAISE EXCEPTION 'Verified referral promotion refused: %',result->>'error';
 END IF;
 SELECT array_agg(cm.user_id ORDER BY cm.user_id) INTO players FROM public.club_members cm
 WHERE cm.club_id=cid AND cm.invited_by=p_player AND cm.user_id<>p_player AND cm.role IN ('member','player')
   AND (cm.agent_id IS NULL OR cm.agent_id=host_id) AND public.fn_cashier_member_is_active(cid,cm.user_id);
 IF cardinality(players)>0 THEN
    PERFORM smarter_private.apply_club_assignment(true,p_player,cid,players,p_player,promotion_id,NULL);
 END IF;
 UPDATE public.club_referral_agent_requests SET status='declined',reviewed_at=clock_timestamp(),
   review_note='Previous 40% offer declined. Replaced by automatic 30% status.'
 WHERE club_id=cid AND user_id=p_player AND status='pending';
 INSERT INTO public.club_referral_agent_requests(id,club_id,user_id,referral_count_at_request,
    requested_commission_rate,approved_commission_rate,status,reviewed_at,review_note,made_agent)
 VALUES(promotion_id,cid,p_player,verified,0.30,0.30,'approved',clock_timestamp(),'Automatic verified referral milestone',true);
 invite:=public.fn_send_club_welcome_text(cid,p_player,host_id,
   'Meeting to Talk' || chr(10) || 'Welcome to KINGS CLUB agent status! Your 30% commission replaces personal rakeback and referral rewards. Pick a 15-minute one-on-one chat with me here in Messenger today or tomorrow, 10 AM to 10 PM Central.' || chr(10) ||
   'https://smarter.poker/hub/club-arena/rakeback?club=a41434bb-8d0c-400a-8f0d-e8b3d65afed4&meeting=1',1,'kings_agent_meeting');
 INSERT INTO smarter_private.kings_agent_meetings(player,host,promotion,invitation)
 VALUES(p_player,host_id,promotion_id,invite);
END $promote$;
REVOKE ALL ON FUNCTION smarter_private.kings_verified_milestone(uuid) FROM PUBLIC,anon,authenticated,service_role;

DO $edit$
DECLARE f record; body text;
BEGIN
 FOR f IN SELECT * FROM (VALUES ('smarter_private.notify_owners_for_referred_user(uuid)','3eb5e5f5ee46edfd285891d97f9a3543')) AS targets(sig,expected) LOOP
   body:=pg_get_functiondef(f.sig::regprocedure);
   IF md5(body)<>f.expected THEN RAISE EXCEPTION 'Review changed predecessor %', f.sig; END IF;
   body:=replace(body,$old$  FOR v_rec IN$old$,$new$  IF EXISTS(SELECT FROM public.club_members WHERE club_id='a41434bb-8d0c-400a-8f0d-e8b3d65afed4'::uuid AND invited_by=p_user_id) THEN
    PERFORM smarter_private.kings_verified_milestone(p_user_id);
  END IF;
  FOR v_rec IN$new$);
   body:=replace(body,$old$    PERFORM smarter_private.notify_owner_on_referral_milestone(v_rec.club_id, v_rec.invited_by);$old$,$new$    IF v_rec.club_id='a41434bb-8d0c-400a-8f0d-e8b3d65afed4'::uuid THEN
      PERFORM smarter_private.kings_verified_milestone(v_rec.invited_by);
    ELSE
      PERFORM smarter_private.notify_owner_on_referral_milestone(v_rec.club_id, v_rec.invited_by);
    END IF;$new$);
   IF md5(body)=f.expected THEN RAISE EXCEPTION 'No change to %', f.sig; END IF;
   EXECUTE body;
 END LOOP;
END $edit$;

DO $edit$
DECLARE f record; body text;
BEGIN
 FOR f IN SELECT * FROM (VALUES ('public.fn_request_club_agent_from_referrals(uuid)','ae294d84dd3473e9f2d736eeffd8607f')) AS targets(sig,expected) LOOP
   body:=pg_get_functiondef(f.sig::regprocedure);
   IF md5(body)<>f.expected THEN RAISE EXCEPTION 'Review changed predecessor %', f.sig; END IF;
   body:=replace(body,$old$  IF p_club_id IS NULL THEN$old$,$new$  IF p_club_id='a41434bb-8d0c-400a-8f0d-e8b3d65afed4'::uuid THEN
    RETURN jsonb_build_object('success',false,'code','automatic','error','Agent status starts automatically at four verified referrals.');
  END IF;
  IF p_club_id IS NULL THEN$new$);
   IF md5(body)=f.expected THEN RAISE EXCEPTION 'No change to %', f.sig; END IF;
   EXECUTE body;
 END LOOP;
END $edit$;

DO $edit$
DECLARE f record; body text;
BEGIN
 FOR f IN SELECT * FROM (VALUES ('public.fn_club_referral_rake_summary(uuid)','224c627fc2bae9766b9de209b6adac02')) AS targets(sig,expected) LOOP
   body:=pg_get_functiondef(f.sig::regprocedure);
   IF md5(body)<>f.expected THEN RAISE EXCEPTION 'Review changed predecessor %', f.sig; END IF;
   body:=replace(body,$old$'agent_goal_rate_pct', 40,$old$,$new$'agent_goal_rate_pct', CASE WHEN p_club_id='a41434bb-8d0c-400a-8f0d-e8b3d65afed4'::uuid THEN 30 ELSE 40 END,$new$);
   IF md5(body)=f.expected THEN RAISE EXCEPTION 'No change to %', f.sig; END IF;
   EXECUTE body;
 END LOOP;
END $edit$;

-- A deferred staff event runs once per reassigned member. Keep its access
-- notification, but refresh the whole group only for staff eligibility changes.
DO $guard$
BEGIN
 IF md5(pg_get_functiondef('public.fn_club_staff_notice_role_event()'::regprocedure))<>'126bd8daecaf02c5c3789db4a14777f6' THEN
   RAISE EXCEPTION 'Review staff event predecessor';
 END IF;
END $guard$;
CREATE OR REPLACE FUNCTION public.fn_club_staff_notice_role_event()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
DECLARE
 -- This trigger receives three different row types. Read only the fields
 -- belonging to the event's relation, including the nullable upline.
 prior jsonb:=to_jsonb(OLD);
 current_row jsonb:=to_jsonb(NEW);
BEGIN
 IF TG_TABLE_NAME='clubs' THEN
  PERFORM public.fn_sync_club_staff_notice_group((current_row->>'id')::uuid);
  PERFORM public.fn_publish_club_notice_access((current_row->>'id')::uuid,(prior->>'owner_id')::uuid);
  PERFORM public.fn_publish_club_notice_access((current_row->>'id')::uuid,(current_row->>'owner_id')::uuid);
  RETURN NULL;
 END IF;
 IF TG_OP<>'DELETE' THEN
  -- Changing only the upline cannot change staff group membership.
  -- A transfer still publishes the individual member's current access.
  IF TG_TABLE_NAME='club_members' AND TG_OP='UPDATE' THEN
   IF (prior->>'agent_id')::uuid IS DISTINCT FROM (current_row->>'agent_id')::uuid AND
      ((prior->>'club_id')::uuid,(prior->>'user_id')::uuid,(prior->>'role'),(prior->>'status'),(prior->>'is_active'),(prior->>'membership_lifecycle_status'))
      IS NOT DISTINCT FROM
      ((current_row->>'club_id')::uuid,(current_row->>'user_id')::uuid,(current_row->>'role'),(current_row->>'status'),(current_row->>'is_active'),(current_row->>'membership_lifecycle_status')) THEN
    PERFORM public.fn_publish_club_notice_access((current_row->>'club_id')::uuid,(current_row->>'user_id')::uuid);
    RETURN NULL;
   END IF;
  END IF;
  PERFORM public.fn_sync_club_staff_notice_group((current_row->>'club_id')::uuid);
  PERFORM public.fn_publish_club_notice_access((current_row->>'club_id')::uuid,(current_row->>'user_id')::uuid);
 END IF;
 IF TG_OP='DELETE' OR (TG_OP='UPDATE' AND ((prior->>'club_id')::uuid,(prior->>'user_id')::uuid) IS DISTINCT FROM ((current_row->>'club_id')::uuid,(current_row->>'user_id')::uuid)) THEN
  PERFORM public.fn_sync_club_staff_notice_group((prior->>'club_id')::uuid);
  PERFORM public.fn_publish_club_notice_access((prior->>'club_id')::uuid,(prior->>'user_id')::uuid);
 END IF;
 RETURN NULL;
END $function$;


REVOKE EXECUTE ON FUNCTION public.fn_club_staff_notice_role_event() FROM PUBLIC, anon, authenticated;

INSERT INTO smarter_private.kings_weekly_program(owner_id,starts_at)
 SELECT owner_id,clock_timestamp() FROM public.clubs WHERE id='a41434bb-8d0c-400a-8f0d-e8b3d65afed4'::uuid;
DO $existing$
DECLARE ref uuid;
BEGIN
 FOR ref IN SELECT DISTINCT invited_by FROM public.club_members WHERE club_id='a41434bb-8d0c-400a-8f0d-e8b3d65afed4'::uuid
   AND invited_by IS NOT NULL AND status IN ('active','approved','automatic') ORDER BY invited_by
 LOOP
  PERFORM smarter_private.kings_verified_milestone(ref);
 END LOOP;
END $existing$;
-- @probe-for: smarter_private.kings_weekly_rate
DO $probe$
DECLARE v_rate numeric;
BEGIN
  SELECT smarter_private.kings_weekly_rate(gen_random_uuid(),now(),'{"role":"agent"}','{}') INTO v_rate;
  IF v_rate IS NOT NULL THEN RAISE EXCEPTION 'Unexpected agent override'; END IF;
  IF EXISTS (SELECT FROM smarter_private.kings_weekly_program) THEN IF
     smarter_private.kings_weekly_rate(gen_random_uuid(),clock_timestamp(),'{"role":"player"}','{}') IS DISTINCT FROM 0 THEN
    RAISE EXCEPTION 'Default must be off';
  END IF; END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: smarter_private.kings_verified_milestone
DO $probe$
BEGIN
  PERFORM smarter_private.kings_verified_milestone(gen_random_uuid());
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_club_set_member_role
DO $probe$
DECLARE v_result jsonb;
BEGIN
  BEGIN
    SELECT public.fn_club_set_member_role(NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL) INTO v_result;
    IF (v_result->>'success')::boolean IS DISTINCT FROM false THEN RAISE EXCEPTION 'Missing actor accepted'; END IF;
  EXCEPTION WHEN SQLSTATE '28000' OR insufficient_privilege THEN NULL;
  END;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_kings_weekly_rakeback
DO $probe$
BEGIN
  BEGIN
    PERFORM public.fn_kings_weekly_rakeback(NULL,NULL,NULL);
    RAISE EXCEPTION 'Unauthenticated request accepted';
  EXCEPTION WHEN SQLSTATE '28000' THEN NULL;
  END;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_kings_meeting_to_talk
DO $probe$
BEGIN
  BEGIN
    PERFORM public.fn_kings_meeting_to_talk(NULL,NULL);
    RAISE EXCEPTION 'Unauthenticated request accepted';
  EXCEPTION WHEN SQLSTATE '28000' THEN NULL;
  END;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_reassign_club_members
DO $probe$
BEGIN
  BEGIN
    PERFORM public.fn_reassign_club_members(NULL,NULL,NULL,NULL,NULL);
    RAISE EXCEPTION 'Unauthenticated request accepted';
  EXCEPTION WHEN SQLSTATE '28000' OR insufficient_privilege THEN NULL;
  END;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;
