-- First deposit inbox. Additive fields on the existing private promotion
-- records only. No change to claim, payout, wallet or messaging permissions.
-- No historical sends at installation. Existing notifications own push.
-- @replaces-md5: public.fn_club_promo_deposit_request(uuid,uuid)=b38f97c5c1465dd5772d12ab319bb901
-- @live-proof: to_regprocedure('public.fn_manage_deposit_requests(uuid,text,jsonb)') IS NOT NULL AND position('deposit_deliver' IN pg_get_functiondef('public.fn_club_promo_deposit_request(uuid,uuid)'::regprocedure))>0 AND NOT has_function_privilege('anon','public.fn_my_first_deposit_threads()','execute') AND NOT has_function_privilege('authenticated','smarter_private.deposit_deliver(uuid)','execute')
BEGIN;
SET LOCAL lock_timeout='2s';
SET LOCAL statement_timeout='12s';
ALTER TABLE smarter_private.promo_deposit_requests
 ADD COLUMN terms jsonb,
 ADD COLUMN assigned_id uuid,
 ADD COLUMN contacted_at timestamptz,
 ADD COLUMN owner_note text CHECK(length(owner_note)<=500),
 ADD COLUMN note_at timestamptz,
 ADD COLUMN attempted_at timestamptz,
 ADD COLUMN dm_error text,
 ADD COLUMN notice_id uuid,
 ADD COLUMN seen_by jsonb NOT NULL DEFAULT '{}',
 ADD COLUMN request_history jsonb NOT NULL DEFAULT '[]',
 ADD COLUMN updated_at timestamptz NOT NULL DEFAULT clock_timestamp();
ALTER TABLE smarter_private.promo_deposit_hosts
 ADD COLUMN available boolean NOT NULL DEFAULT true,
 ADD COLUMN backup_id uuid,
 ADD COLUMN summary_id uuid,
 ADD COLUMN test_at timestamptz,
 ADD COLUMN test_notice uuid;

-- State comes from authoritative deposits, claims and actual replies.
-- A returned transfer does not count. Never treat a text draft as a DM.
CREATE FUNCTION smarter_private.deposit_progress(q smarter_private.promo_deposit_requests)
RETURNS TABLE(status text,deposit_amount numeric,bonus_amount numeric,answered_at timestamptz,
              conversation_id uuid,delivery text,read_at timestamptz,paid_at timestamptz)
LANGUAGE sql STABLE SET search_path TO 'pg_catalog','public' AS $fn$
 SELECT CASE WHEN k.id IS NOT NULL THEN 'claimed' WHEN d.id IS NOT NULL THEN 'deposited'
             WHEN least(q.contacted_at,a.at) IS NOT NULL THEN 'answered' ELSE 'waiting' END,
   d.amount-d.returned,k.amount,least(q.contacted_at,a.at),m.conversation_id,
   CASE WHEN p.read_receipts_enabled AND p.last_read_at>=m.created_at THEN 'read'
        WHEN m.id IS NOT NULL AND p.user_id IS NOT NULL THEN 'delivered'
        WHEN q.dm_message_id IS NOT NULL THEN 'sent'
        WHEN q.terms IS NULL THEN 'legacy' WHEN q.dm_error IS NOT NULL THEN 'failed' ELSE 'pending' END,
   CASE WHEN p.read_receipts_enabled AND p.last_read_at>=m.created_at THEN p.last_read_at END,k.paid_at
 FROM smarter_private.promo_campaigns c
 LEFT JOIN LATERAL (SELECT x.id,x.amount,x.paid_at FROM smarter_private.promo_campaign_claims x
    WHERE x.campaign_id=q.campaign_id AND x.club_id=q.club_id AND x.user_id=q.user_id
     AND x.state='paid' AND x.created_at>=q.asked_at AND x.period=q.period
    ORDER BY x.created_at LIMIT 1) k ON true
 LEFT JOIN LATERAL (SELECT t.id,t.amount,t.returned FROM smarter_private.promo_deposits(q.user_id) t
    WHERE t.club_id=q.club_id AND t.created_at>=q.asked_at
      AND t.amount-t.returned>=coalesce((q.terms->>'min_deposit')::numeric,c.min_deposit)
    ORDER BY t.created_at,t.id LIMIT 1) d ON true
 LEFT JOIN public.social_messages m ON m.id=q.dm_message_id AND m.sender_id=q.user_id AND NOT coalesce(m.is_deleted,false)
 LEFT JOIN public.social_conversation_participants p ON p.conversation_id=m.conversation_id AND p.user_id=q.dm_recipient
 LEFT JOIN LATERAL (SELECT min(r.created_at) AS at FROM public.social_messages r
    WHERE r.conversation_id=m.conversation_id AND r.sender_id=q.dm_recipient
      AND r.created_at>m.created_at AND NOT coalesce(r.is_deleted,false)) a ON m.id IS NOT NULL
 WHERE c.id=q.campaign_id;
$fn$;

CREATE FUNCTION smarter_private.deposit_recipient(p_club uuid,p_scope text,p_host uuid)
RETURNS uuid LANGUAGE sql STABLE SET search_path TO 'pg_catalog','public' AS $fn$
 SELECT CASE WHEN p_scope='club' AND p_host=p_club THEN (SELECT owner_id FROM public.clubs WHERE id=p_club)
             WHEN p_scope='agent' AND smarter_private.promo_host_scope(p_club,p_host)='agent' THEN p_host END;
$fn$;

-- Check the existing player protection and contact controls. Never infer
-- consent for promotional follow-ups from opening an SMS draft.
CREATE FUNCTION smarter_private.deposit_contact(p_player uuid,p_host uuid,p_followup boolean)
RETURNS boolean LANGUAGE sql STABLE SET search_path TO 'pg_catalog','public' AS $fn$
 SELECT p_player IS NOT NULL AND p_host IS NOT NULL AND p_player<>p_host
    AND NOT EXISTS(SELECT 1 FROM public.responsible_gaming_limits g WHERE g.user_id=p_player
      AND (g.self_excluded_until>now() OR g.cooling_off_until>now()))
    AND NOT EXISTS(SELECT 1 FROM public.ca_player_restrictions r WHERE r.status='active'
      AND (r.expires_at IS NULL OR r.expires_at>now()) AND
        ((r.user_id=p_player AND r.scope IN ('account','cash','transfers','social')) OR
         (r.user_id=p_host AND r.scope IN ('account','social'))))
    AND NOT EXISTS(SELECT 1 FROM public.messenger_blocked b WHERE
      (b.blocker_id=p_host AND b.blocked_id=p_player) OR (b.blocker_id=p_player AND b.blocked_id=p_host))
    AND (NOT p_followup OR (
      NOT EXISTS(SELECT 1 FROM public.notification_preferences n WHERE n.user_id=p_player
         AND (n.marketing_enabled IS FALSE OR n.mute_all IS TRUE))
      AND NOT EXISTS(SELECT 1 FROM public.user_notification_preferences n WHERE n.user_id=p_player AND n.messenger_alerts IS FALSE)));
$fn$;

CREATE FUNCTION smarter_private.deposit_push_ready(p_user uuid)
RETURNS boolean LANGUAGE sql STABLE SET search_path TO 'pg_catalog','public' AS $fn$
 SELECT EXISTS(SELECT 1 FROM public.push_subscriptions s WHERE s.user_id=p_user AND s.is_active)
    AND NOT EXISTS(SELECT 1 FROM public.notification_preferences n WHERE n.user_id=p_user
      AND (n.push_enabled IS FALSE OR n.mute_all IS TRUE OR n.browser_push IS FALSE))
    AND NOT EXISTS(SELECT 1 FROM public.user_notification_preferences n WHERE n.user_id=p_user AND n.messenger_alerts IS FALSE);
$fn$;

-- Private function. The sender, recipient, words and club derive exclusively
-- from the request. Retries cannot reroute, pay, or impersonate a legacy tap.
CREATE FUNCTION smarter_private.deposit_deliver(p_id uuid)
RETURNS boolean LANGUAGE plpgsql SET search_path TO 'pg_catalog','public' AS $fn$
DECLARE
 q smarter_private.promo_deposit_requests%ROWTYPE;
 v_conversation uuid; v_message uuid; v_actor uuid; v_recipient uuid;
 p_club_id uuid;
BEGIN
 SELECT * INTO STRICT q FROM smarter_private.promo_deposit_requests WHERE id=p_id FOR UPDATE;
 IF q.dm_message_id IS NOT NULL THEN RETURN true; END IF;
 IF q.terms IS NULL OR q.dismissed_at IS NOT NULL OR q.last_asked_at < now()-interval '7 days'
    OR q.attempted_at > now()-interval '1 minute' THEN RETURN false; END IF;
 v_actor:=q.user_id; v_recipient:=q.dm_recipient; p_club_id:=q.club_id;
 IF v_recipient IS DISTINCT FROM smarter_private.deposit_recipient(q.club_id,q.scope,q.host_id)
    OR NOT smarter_private.deposit_contact(v_actor,v_recipient,false)
 THEN RETURN false; END IF;
 UPDATE smarter_private.promo_deposit_requests SET attempted_at=clock_timestamp(),updated_at=clock_timestamp() WHERE id=q.id;
 BEGIN
   PERFORM public.fn_ca_assert_player_action(least(v_actor,v_recipient),'social','first_deposit_request');
   PERFORM public.fn_ca_assert_player_action(greatest(v_actor,v_recipient),'social','first_deposit_request');
   PERFORM pg_advisory_xact_lock(hashtextextended('club-welcome-pair:'||least(v_actor::text,v_recipient::text)||':'||greatest(v_actor::text,v_recipient::text),0));
      SELECT t.id INTO v_conversation FROM public.social_conversations t
       WHERE NOT t.is_group AND NOT t.is_request AND t.context_entity_id IS NULL
         AND (SELECT count(*) FROM public.social_conversation_participants p WHERE p.conversation_id=t.id)=2
         AND (SELECT count(DISTINCT p.user_id) FROM public.social_conversation_participants p
              WHERE p.conversation_id=t.id AND p.context_entity_id IS NULL AND p.user_id IN (v_actor,v_recipient))=2
       ORDER BY t.last_message_at DESC NULLS LAST,t.id LIMIT 1 FOR UPDATE;
      IF v_conversation IS NULL THEN
        INSERT INTO public.social_conversations(is_group,is_request) VALUES(false,false) RETURNING id INTO v_conversation;
        INSERT INTO public.social_conversation_participants(conversation_id,user_id)
          VALUES(v_conversation,v_actor),(v_conversation,v_recipient);
      END IF;
      INSERT INTO public.social_messages(conversation_id,sender_id,content,message_type,media_metadata)
      VALUES(v_conversation,v_actor,
        'I would like to request the '||trim_scale((q.terms->>'match_percent')::numeric)::text||'% First Deposit Bonus for '||
        (SELECT b.name FROM public.clubs b WHERE b.id=p_club_id)||'. My player number is '||
        COALESCE((SELECT p.player_number::text FROM public.profiles p WHERE p.id=v_actor),'unavailable')||'.',
        'text',jsonb_build_object('source','promo_deposit_request','request_id',q.id,'club_id',p_club_id))
      RETURNING id INTO v_message;
      IF v_message IS NULL THEN RAISE EXCEPTION 'No Messenger receipt'; END IF;

   UPDATE smarter_private.promo_deposit_requests SET dm_message_id=v_message,dm_sent_at=clock_timestamp(),dm_error=NULL,
    request_history=request_history||jsonb_build_array(jsonb_build_object('event','delivered','at',clock_timestamp(),'message',v_message))
    WHERE id=q.id;
   RETURN true;
 EXCEPTION WHEN OTHERS THEN
   -- The subtransaction discards an incomplete conversation. A real receipt
   -- is the only success. Preserve the SQL state, never the sensitive detail.
   UPDATE smarter_private.promo_deposit_requests SET dm_error=SQLSTATE,
     request_history=request_history||jsonb_build_array(jsonb_build_object('event','delivery_failed','at',clock_timestamp(),'code',SQLSTATE))
    WHERE id=q.id;
   RAISE WARNING 'Deposit request % retained after delivery failure (%)',q.id,SQLSTATE;
   RETURN false;
 END;
END
$fn$;

-- The existing notification mirror enqueues one privacy-safe push, subject to
-- device, quiet-hours and preference gates. A muted conversation stays muted.
CREATE FUNCTION smarter_private.deposit_notice(p_id uuid,p_to uuid,p_kind text)
RETURNS uuid LANGUAGE plpgsql SET search_path TO 'pg_catalog','public' AS $fn$
DECLARE q smarter_private.promo_deposit_requests%ROWTYPE; v_conv uuid; v_notice uuid; v_muted boolean;
BEGIN
 SELECT * INTO STRICT q FROM smarter_private.promo_deposit_requests WHERE id=p_id;
 IF p_to IS NULL OR smarter_private.promo_host_scope(q.club_id,p_to) IS DISTINCT FROM q.scope
    OR (q.scope='agent' AND q.host_id<>p_to) THEN RETURN NULL; END IF;
 SELECT p.conversation_id,p.is_muted INTO v_conv,v_muted FROM public.social_messages m
   JOIN public.social_conversation_participants p ON p.conversation_id=m.conversation_id AND p.user_id=p_to
   WHERE m.id=q.dm_message_id AND m.sender_id=q.user_id AND NOT coalesce(m.is_deleted,false);
 INSERT INTO public.notifications(user_id,type,title,message,data,action_url)
 VALUES(p_to,CASE WHEN v_conv IS NULL THEN 'bonus' ELSE 'new_message' END,
   CASE WHEN q.terms IS NULL THEN 'Player Wants To Make A Deposit' ELSE 'New Club Request' END,
   CASE WHEN v_conv IS NULL THEN 'Open Promotions To Review A Club Request.' ELSE 'Open Your Inbox To Review A Club Request.' END,
   jsonb_strip_nulls(jsonb_build_object('source','promo_deposit_request','request_id',q.id,'club_id',q.club_id,
    'campaign_id',q.campaign_id,'reason',p_kind,'conversationId',v_conv,
    'message_id',CASE WHEN v_conv IS NOT NULL THEN q.dm_message_id END,
    '_push',CASE WHEN v_muted OR NOT smarter_private.deposit_push_ready(p_to) THEN 'off' END)),
   CASE WHEN v_conv IS NULL THEN '/hub/club-arena/clubs/'||q.club_id::text||'/promotions'
        ELSE '/hub/messenger?conversation='||v_conv::text||'&message='||q.dm_message_id::text END)
 RETURNING id INTO v_notice;
 RETURN v_notice;
EXCEPTION WHEN OTHERS THEN
 RAISE WARNING 'Request % retained after notification error (%)',p_id,SQLSTATE;
 RETURN NULL;
END
$fn$;

CREATE FUNCTION smarter_private.deposit_player_view(q smarter_private.promo_deposit_requests)
RETURNS jsonb LANGUAGE sql STABLE SET search_path TO 'pg_catalog','public' AS $fn$
 SELECT jsonb_build_object('request_id',q.id,'recorded',true,'messaged',q.dm_message_id IS NOT NULL,
   'conversation_id',p.conversation_id,'message_id',q.dm_message_id,'delivery',p.delivery,
   'status',CASE WHEN q.dismissed_at IS NOT NULL AND p.status NOT IN ('deposited','claimed') THEN 'dismissed' ELSE p.status END,
   'terms',q.terms,'delivered_at',q.dm_sent_at,'answered_at',p.answered_at,'asked_at',q.last_asked_at,
   'retry_at',CASE WHEN q.dm_message_id IS NULL AND q.terms IS NOT NULL THEN q.attempted_at+interval '1 minute' END)
 FROM smarter_private.deposit_progress(q) p;
$fn$;

CREATE OR REPLACE FUNCTION public.fn_club_promo_deposit_request(p_club_id uuid,p_campaign_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'pg_catalog','public' SET lock_timeout TO '3s' AS $fn$
DECLARE
 v_actor uuid := auth.uid();
 c smarter_private.promo_campaigns%ROWTYPE;
 q smarter_private.promo_deposit_requests%ROWTYPE;
 h smarter_private.promo_deposit_hosts%ROWTYPE;
 v jsonb; v_host jsonb; v_to uuid; v_handler uuid; v_notice uuid; v_terms jsonb; v_period text; v_new boolean; v_daily boolean;
BEGIN
 IF v_actor IS NULL OR public.fn_caller_session_is_live() IS NOT TRUE THEN
   RAISE EXCEPTION 'Sign In Required' USING ERRCODE='28000';
 END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('promo-deposit-request:'||v_actor::text,0));
 SELECT * INTO c FROM smarter_private.promo_campaigns WHERE id=p_campaign_id;
 IF NOT FOUND OR c.kind NOT IN ('deposit_match','deposit_reload') THEN RETURN jsonb_build_object('recorded',false,'state','hidden'); END IF;
 v:=smarter_private.promo_campaign_verdict(c,v_actor,p_club_id);
 IF v->>'state' IS DISTINCT FROM 'deposit' THEN RETURN jsonb_build_object('recorded',false,'state',v->>'state'); END IF;
 v_host:=smarter_private.promo_deposit_host(c.id,c.max_bonus,v_actor,p_club_id,'player');
 SELECT * INTO STRICT h FROM smarter_private.promo_deposit_hosts
   WHERE club_id=p_club_id AND host_id=(v_host->>'host_id')::uuid AND scope=v_host->>'scope' AND enabled;
 v_to:=smarter_private.deposit_recipient(p_club_id,h.scope,h.host_id);
 IF c.kind='deposit_match' AND (NOT smarter_private.deposit_contact(v_actor,v_to,false)
     OR public.fn_rg_check_deposit(v_actor,c.min_deposit)->>'ok' IS DISTINCT FROM 'true') THEN
   RAISE EXCEPTION 'Messaging Unavailable' USING ERRCODE='42501';
 END IF;
 v_period:=smarter_private.promo_campaign_period(c.cadence,now());
 SELECT * INTO q FROM smarter_private.promo_deposit_requests
   WHERE campaign_id=c.id AND club_id=p_club_id AND user_id=v_actor AND period=v_period AND scope=h.scope AND host_id=h.host_id FOR UPDATE;
 v_daily:=q.notified_at IS NULL OR q.notified_at<=now()-interval '24 hours';
 v_new:=NOT FOUND OR (q.dismissed_at IS NOT NULL AND q.last_asked_at<=now()-interval '1 minute') OR (q.last_asked_at<=now()-interval '1 minute' AND (c.kind='deposit_reload' OR q.last_asked_at<=now()-interval '24 hours'))
   OR (c.kind='deposit_match' AND ((q.terms IS NULL AND q.dm_message_id IS NULL) OR q.dm_recipient IS DISTINCT FROM v_to));
 IF v_new THEN
   v_handler:=CASE WHEN NOT h.available AND h.scope='club' AND smarter_private.promo_host_scope(p_club_id,h.backup_id)='club'
      THEN h.backup_id ELSE v_to END;
   IF c.kind='deposit_match' THEN
     v_terms:=jsonb_build_object('title',c.title,'min_deposit',c.min_deposit,'max_bonus',v->'max_bonus',
       'match_percent',c.match_percent,'starts_at',c.starts_at,'ends_at',c.ends_at,
       'play_through',(SELECT multiplier FROM public.ca_promo_play_through_settings WHERE id AND enforced_from<=now()),
       'winnings_play_through',smarter_private.promo_winnings_play_through());
   END IF;
   INSERT INTO smarter_private.promo_deposit_requests AS r
    (campaign_id,club_id,user_id,period,scope,host_id,dm_recipient,terms,assigned_id,request_history)
   VALUES(c.id,p_club_id,v_actor,v_period,h.scope,h.host_id,v_to,v_terms,v_handler,
     jsonb_build_array(jsonb_build_object('event','requested','at',now(),'terms',v_terms,'assigned',v_handler)))
   ON CONFLICT ON CONSTRAINT promo_deposit_request_once DO UPDATE SET
     times=least(1000,r.times+1),last_asked_at=now(),dismissed_at=NULL,dismissed_by=NULL,updated_at=clock_timestamp(),
     contacted_at=NULL,dm_recipient=v_to,terms=v_terms,dm_error=NULL,attempted_at=NULL,dm_message_id=NULL,dm_sent_at=NULL,
     assigned_id=CASE WHEN r.dismissed_at IS NULL AND smarter_private.promo_host_scope(p_club_id,r.assigned_id)=h.scope
                   THEN r.assigned_id ELSE v_handler END,
     notice_id=CASE WHEN r.dm_recipient=v_to AND NOT v_daily THEN r.notice_id END,seen_by='{}',request_history=r.request_history||excluded.request_history
   RETURNING * INTO q;
   PERFORM smarter_private.promo_reached(c.id,v_actor,p_club_id,'started');
   IF c.kind='deposit_match' THEN PERFORM smarter_private.deposit_deliver(q.id); END IF;
 END IF;
 IF q.notice_id IS NULL OR q.notified_at<=now()-interval '24 hours' THEN
   v_notice:=smarter_private.deposit_notice(q.id,v_to,'request');
   IF q.assigned_id<>v_to THEN PERFORM smarter_private.deposit_notice(q.id,q.assigned_id,'assigned'); END IF;
   UPDATE smarter_private.promo_deposit_requests SET notice_id=v_notice,
      notified_at=CASE WHEN v_daily AND v_notice IS NOT NULL THEN now() ELSE notified_at END WHERE id=q.id;
 END IF;
 SELECT * INTO STRICT q FROM smarter_private.promo_deposit_requests r WHERE r.id=q.id;
 RETURN smarter_private.deposit_player_view(q)||jsonb_build_object('notified',v_notice IS NOT NULL AND v_daily);
END
$fn$;

CREATE FUNCTION public.fn_my_first_deposit_request(p_club_id uuid,p_campaign_id uuid)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'pg_catalog','public' AS $fn$
DECLARE
 v_actor uuid := auth.uid();
 c smarter_private.promo_campaigns%ROWTYPE;
 q smarter_private.promo_deposit_requests%ROWTYPE;
 h smarter_private.promo_deposit_hosts%ROWTYPE;
 v_host jsonb; v_to uuid; v_can boolean; v jsonb;
BEGIN
 IF v_actor IS NULL OR public.fn_caller_session_is_live() IS NOT TRUE THEN
   RAISE EXCEPTION 'Sign In Required' USING ERRCODE='28000';
 END IF;
 SELECT * INTO c FROM smarter_private.promo_campaigns WHERE id=p_campaign_id AND kind='deposit_match';
 IF NOT FOUND OR NOT EXISTS(SELECT FROM public.club_members m WHERE m.club_id=p_club_id AND m.user_id=v_actor
    AND m.role='player' AND coalesce(m.is_active,true) AND coalesce(m.status,'active') IN ('approved','active')
    AND coalesce(m.membership_lifecycle_status::text,'active')='active')
 THEN RETURN jsonb_build_object('can_request',false); END IF;
 v:=smarter_private.promo_campaign_verdict(c,v_actor,p_club_id);
 v_host:=smarter_private.promo_deposit_host(c.id,c.max_bonus,v_actor,p_club_id,'player');
 SELECT * INTO h FROM smarter_private.promo_deposit_hosts
   WHERE club_id=p_club_id AND host_id=(v_host->>'host_id')::uuid AND scope=v_host->>'scope';
 v_to:=smarter_private.deposit_recipient(p_club_id,h.scope,h.host_id);
 v_can:=v->>'state'='deposit' AND smarter_private.deposit_contact(v_actor,v_to,false)
     AND public.fn_rg_check_deposit(v_actor,c.min_deposit)->>'ok'='true';
 SELECT * INTO q FROM smarter_private.promo_deposit_requests r WHERE r.user_id=v_actor AND r.club_id=p_club_id
    AND r.campaign_id=c.id AND r.host_id=h.host_id AND r.scope=h.scope AND (r.dm_recipient IS NULL OR r.dm_recipient=v_to)
    ORDER BY last_asked_at DESC LIMIT 1;
 RETURN (CASE WHEN q.id IS NULL THEN '{}'::jsonb ELSE smarter_private.deposit_player_view(q) END)
  ||jsonb_build_object('can_request',coalesce(v_can,false),'available',h.available,
    'host_name',CASE WHEN v_can OR q.id IS NOT NULL THEN public.fn_player_display_name(v_to) END);
END
$fn$;

CREATE FUNCTION public.fn_retry_first_deposit_message(p_request_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'pg_catalog','public' SET lock_timeout TO '3s' AS $fn$
DECLARE v_actor uuid := auth.uid(); q smarter_private.promo_deposit_requests%ROWTYPE; v jsonb;
BEGIN
 IF v_actor IS NULL OR public.fn_caller_session_is_live() IS NOT TRUE THEN
   RAISE EXCEPTION 'Sign In Required' USING ERRCODE='28000';
 END IF;
 SELECT * INTO q FROM smarter_private.promo_deposit_requests WHERE id=p_request_id AND user_id=v_actor FOR UPDATE;
 IF NOT FOUND OR q.terms IS NULL THEN RETURN jsonb_build_object('recorded',false); END IF;
 v:=public.fn_my_first_deposit_request(q.club_id,q.campaign_id);
 IF v->>'request_id'=q.id::text AND v->>'can_request'='true' AND q.dm_message_id IS NULL THEN
   PERFORM smarter_private.deposit_deliver(q.id);
   RETURN public.fn_my_first_deposit_request(q.club_id,q.campaign_id);
 END IF;
 RETURN v;
END
$fn$;

-- Match receipts rather than trusting client-supplied message metadata.
CREATE FUNCTION public.fn_my_first_deposit_threads()
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'pg_catalog','public' AS $fn$
DECLARE v_actor uuid := auth.uid();
BEGIN
 IF v_actor IS NULL OR public.fn_caller_session_is_live() IS NOT TRUE THEN
   RAISE EXCEPTION 'Sign In Required' USING ERRCODE='28000';
 END IF;
 RETURN (SELECT coalesce(jsonb_agg(jsonb_build_object('request_id',q.id,'message_id',q.dm_message_id,
    'conversation_id',d.conversation_id,'club_id',q.club_id,'player_id',q.user_id,'username',p.username,'player_number',p.player_number,
    'recipient_id',v_actor,'status',CASE WHEN q.dismissed_at IS NOT NULL THEN 'dismissed' ELSE d.status END,
    'unread',r.last_read_at IS NULL OR r.last_read_at<m.created_at) ORDER BY q.last_asked_at DESC),'[]'::jsonb)
   FROM smarter_private.promo_deposit_requests q
   JOIN public.social_messages m ON m.id=q.dm_message_id AND m.sender_id=q.user_id AND NOT coalesce(m.is_deleted,false)
   JOIN public.social_conversation_participants r ON r.user_id=v_actor AND r.conversation_id=m.conversation_id
   JOIN public.profiles p ON p.id=q.user_id
   CROSS JOIN LATERAL smarter_private.deposit_progress(q) d
   WHERE q.dm_recipient=v_actor AND smarter_private.promo_host_scope(q.club_id,v_actor)=q.scope
     AND smarter_private.deposit_recipient(q.club_id,q.scope,q.host_id)=v_actor
     AND public.fn_messenger_message_visible_to(m.id,v_actor));
END
$fn$;

-- A test is addressed to the requesting host only. Historical SMS summaries
-- use the existing verified platform-to-owner thread, never player identities.
CREATE FUNCTION smarter_private.deposit_host_message(p_club uuid,p_actor uuid,p_summary boolean)
RETURNS text LANGUAGE plpgsql SET search_path TO 'pg_catalog','public' AS $fn$
DECLARE
 h smarter_private.promo_deposit_hosts%ROWTYPE; cfg public.bug_report_routing%ROWTYPE;
 v_id uuid; v_notice uuid; v_body text; v_list text; v_title text; v_count int;
BEGIN
 SELECT * INTO h FROM smarter_private.promo_deposit_hosts
  WHERE club_id=p_club AND ((host_id=p_club AND scope='club' AND EXISTS(SELECT FROM public.clubs WHERE id=p_club AND owner_id=p_actor))
    OR (scope='agent' AND host_id=p_actor AND smarter_private.promo_host_scope(p_club,p_actor)='agent')) FOR NO KEY UPDATE OF promo_deposit_hosts;
 IF NOT FOUND THEN RAISE EXCEPTION 'Only The Configured Host Can Send A Test Or Summary' USING ERRCODE='42501'; END IF;
 SELECT * INTO cfg FROM public.bug_report_routing WHERE id AND recipient_user_id=p_actor;
 IF p_summary THEN
   IF h.summary_id IS NOT NULL THEN RETURN 'Summary Already Sent'; END IF;
   IF cfg.conversation_id IS NULL OR h.scope<>'club' THEN RETURN 'Owner Inbox Is Not Configured'; END IF;
   SELECT count(*),string_agg(left(public.fn_player_display_name(q.user_id),50)||' (#'||coalesce(p.player_number::text,'-')||')',
        E'\n' ORDER BY q.last_asked_at) INTO v_count,v_list
     FROM smarter_private.promo_deposit_requests q
     JOIN smarter_private.promo_campaigns c ON c.id=q.campaign_id AND c.kind='deposit_match'
     JOIN public.profiles p ON p.id=q.user_id
     CROSS JOIN LATERAL smarter_private.deposit_progress(q) d
    WHERE q.club_id=p_club AND q.scope='club' AND q.host_id=p_club AND q.dismissed_at IS NULL
     AND q.terms IS NULL AND q.dm_message_id IS NULL AND d.status='waiting'
     AND q.last_asked_at<'2026-12-27 00:00:00 America/Chicago';
   IF v_count=0 THEN RETURN 'No Earlier Requests Waiting'; END IF;
   v_title:='Earlier First Deposit Requests';
   v_body:=v_title||E'\n'||(SELECT name FROM public.clubs WHERE id=p_club)||' • '||v_count||
      E' waiting\nThese players opened a text draft. Sending was not confirmed.\n\n'||v_list;
 ELSE
   IF h.test_at>now()-interval '1 minute' THEN RETURN 'Test Already Requested. Please Wait One Minute.'; END IF;
   v_title:='Club Inbox Test'; v_body:='This Is A Test Of Your Club Inbox. No Player Requested A Bonus.';
 END IF;
 IF cfg.conversation_id IS NOT NULL AND EXISTS(
    SELECT 1 FROM public.social_conversations c JOIN public.social_conversation_participants p ON p.conversation_id=c.id
     WHERE c.id=cfg.conversation_id AND NOT c.is_group AND NOT c.is_request AND c.context_entity_id IS NULL
     GROUP BY c.id HAVING count(*)=2 AND count(DISTINCT p.user_id) FILTER(WHERE p.user_id IN (cfg.sender_user_id,p_actor) AND p.context_entity_id IS NULL)=2)
    AND NOT EXISTS(SELECT 1 FROM public.messenger_blocked b WHERE
     (b.blocker_id=p_actor AND b.blocked_id=cfg.sender_user_id) OR (b.blocker_id=cfg.sender_user_id AND b.blocked_id=p_actor))
 THEN
   INSERT INTO public.social_messages(conversation_id,sender_id,content,message_type,media_metadata)
    VALUES(cfg.conversation_id,cfg.sender_user_id,v_body,'text',
      jsonb_build_object('source',CASE WHEN p_summary THEN 'deposit_draft_summary' ELSE 'deposit_inbox_test' END,'club_id',p_club))
    RETURNING id INTO STRICT v_id;
 ELSIF p_summary THEN RETURN 'Owner Inbox Is Not Available';
 END IF;
 INSERT INTO public.notifications(user_id,type,title,message,action_url,data)
 VALUES(p_actor,'new_message','Club Inbox','Open Your Club Inbox.',
    CASE WHEN v_id IS NULL THEN '/hub/club-arena/clubs/'||p_club::text||'/promotions'
         ELSE '/hub/messenger?conversation='||cfg.conversation_id::text||'&message='||v_id::text END,
    jsonb_strip_nulls(jsonb_build_object('source','deposit_host_inbox','club_id',p_club,
    'conversationId',CASE WHEN v_id IS NOT NULL THEN cfg.conversation_id END,'message_id',v_id,
    '_push',CASE WHEN NOT smarter_private.deposit_push_ready(p_actor) OR EXISTS(
       SELECT FROM public.social_conversation_participants p WHERE p.conversation_id=cfg.conversation_id
        AND p.user_id=p_actor AND p.is_muted) THEN 'off' END)))
 RETURNING id INTO v_notice;
 UPDATE smarter_private.promo_deposit_hosts SET
   summary_id=CASE WHEN p_summary THEN v_id ELSE summary_id END,
   test_at=CASE WHEN p_summary THEN test_at ELSE now() END,
   test_notice=CASE WHEN p_summary THEN test_notice ELSE v_notice END
 WHERE club_id=h.club_id AND host_id=h.host_id AND scope=h.scope;
 RETURN (CASE WHEN p_summary THEN 'Summary Sent. ' WHEN v_id IS NULL THEN 'No System DM Thread. ' ELSE 'Test DM Sent. ' END)
  ||CASE WHEN EXISTS(SELECT FROM public.push_outbox WHERE related_entity_id=v_notice AND recipient_user_id=p_actor AND status IN ('pending','processing','sent'))
         THEN 'Push Submitted.' ELSE 'Push Not Queued. Check Notification Settings.' END;
END
$fn$;

CREATE FUNCTION smarter_private.deposit_staff_row(q smarter_private.promo_deposit_requests,p_actor uuid,p_admin boolean,p_unread boolean)
RETURNS jsonb LANGUAGE sql STABLE SET search_path TO 'pg_catalog','public' AS $fn$
 SELECT jsonb_build_object(
   'id',q.id,'user_id',q.user_id,'title',c.title,'kind',c.kind,
   'player',coalesce(public.fn_player_display_name(q.user_id),'Player'),'player_number',p.player_number,
   'asked_at',q.asked_at,'last_asked_at',q.last_asked_at,'times',q.times,'registered_at',p.created_at,
   'status',d.status,'delivery',d.delivery,'read_at',d.read_at,'unread',p_unread,
   'answered_at',d.answered_at,'delivered_at',q.dm_sent_at,'dismissed_at',q.dismissed_at,
   'assigned_id',q.assigned_id,'assigned_name',CASE WHEN q.assigned_id IS NOT NULL THEN public.fn_player_display_name(q.assigned_id) END,
   'agent_name',CASE WHEN q.scope='agent' THEN public.fn_player_display_name(q.host_id) END,
   'updated_at',q.updated_at,'note',CASE WHEN q.note_at>=now()-interval '90 days' THEN q.owner_note END,
   'can_edit',p_admin OR q.assigned_id IS NULL OR q.assigned_id=p_actor
     OR smarter_private.promo_host_scope(q.club_id,q.assigned_id) IS DISTINCT FROM q.scope,
   'can_contact',(q.assigned_id IS NULL OR q.assigned_id=p_actor) AND q.dismissed_at IS NULL
     AND smarter_private.deposit_contact(q.user_id,p_actor,true) AND d.status NOT IN ('claimed','deposited'),
   'can_retry',q.dm_recipient=p_actor AND q.terms IS NOT NULL AND q.dm_message_id IS NULL AND q.last_asked_at>=now()-interval '7 days',
   'conversation_id',CASE WHEN q.dm_recipient=p_actor THEN d.conversation_id END,
   'message_id',CASE WHEN q.dm_recipient=p_actor THEN q.dm_message_id END,
   'deposit_amount',d.deposit_amount,'bonus_amount',d.bonus_amount,'paid_at',d.paid_at,
   'eligible',smarter_private.promo_campaign_verdict(c,q.user_id,q.club_id)->>'state' IN ('deposit','open','verify_phone')
     AND smarter_private.deposit_contact(q.user_id,p_actor,false),
   'last_error',CASE WHEN q.dm_error IS NOT NULL THEN 'Message Not Delivered' END,
   'push',CASE WHEN q.dm_recipient IS DISTINCT FROM p_actor THEN 'unknown'
       WHEN o.status IN ('pending','processing') THEN 'queued' WHEN o.status='sent' THEN 'sent'
       WHEN o.status='failed' THEN 'failed' WHEN o.status='skipped' OR EXISTS(SELECT FROM public.notifications n WHERE n.id=q.notice_id AND n.data->>'_push' IS NOT NULL) OR NOT smarter_private.deposit_push_ready(p_actor) THEN 'off'
       WHEN q.terms IS NOT NULL AND o.status IS NULL THEN 'failed' ELSE 'unknown' END,
   'terms',q.terms,'history',q.request_history)
 FROM smarter_private.promo_campaigns c LEFT JOIN public.profiles p ON p.id=q.user_id
 CROSS JOIN LATERAL smarter_private.deposit_progress(q) d
 LEFT JOIN LATERAL (SELECT x.status FROM public.push_outbox x WHERE x.related_entity_id=q.notice_id AND x.recipient_user_id=p_actor LIMIT 1) o ON true
 WHERE c.id=q.campaign_id;
$fn$;

-- The sole staff write boundary. The caller never supplies actor, role,
-- conversation, player, notice text or a financial amount.
CREATE FUNCTION public.fn_manage_deposit_requests(p_club_id uuid,p_action text,p_payload jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'pg_catalog','public' SET lock_timeout TO '3s' AS $fn$
DECLARE
 v_actor uuid := auth.uid(); v_scope text; v_host uuid; v_primary uuid;
 v_admin boolean; v_staff jsonb; v_result jsonb; v_feedback text; v_target uuid;
 v_edit boolean; v_notice uuid; v_old uuid; v_note text; v_ok boolean;
 q smarter_private.promo_deposit_requests%ROWTYPE;
 h smarter_private.promo_deposit_hosts%ROWTYPE;
 v_filter text:=coalesce(p_payload->>'filter','open'); v_oldest boolean:=coalesce(p_payload->>'sort'='oldest',false);
 v_offset int:=greatest(0,(p_payload->>'offset')::int); v_find text:=lower(left(trim(coalesce(p_payload->>'search','')),80));
BEGIN
 IF v_actor IS NULL OR public.fn_caller_session_is_live() IS NOT TRUE THEN
   RAISE EXCEPTION 'Sign In Required' USING ERRCODE='28000';
 END IF;
 v_scope:=smarter_private.promo_host_scope(p_club_id,v_actor);
 IF v_scope IS NULL THEN RETURN jsonb_build_object('allowed',false); END IF;
 v_host:=CASE WHEN v_scope='club' THEN p_club_id ELSE v_actor END;
 v_primary:=smarter_private.deposit_recipient(p_club_id,v_scope,v_host);
 v_admin:=coalesce(v_actor=v_primary,false);
 IF p_action IS NULL OR p_action NOT IN ('read','count','seen','assign','note','contacted','dismiss','restore','retry','availability','backup','summary','test') THEN
   RAISE EXCEPTION 'Unknown Action' USING ERRCODE='22023';
 END IF;
 IF p_action='count' THEN
   RETURN (SELECT jsonb_build_object('allowed',true,'unread',count(*) FILTER(WHERE NOT(r.seen_by ? v_actor::text)
        AND d.status='waiting' AND d.delivery<>'read'),
        'waiting',count(*) FILTER(WHERE d.status='waiting'))
     FROM smarter_private.promo_deposit_requests r CROSS JOIN LATERAL smarter_private.deposit_progress(r) d
     WHERE r.club_id=p_club_id AND r.scope=v_scope AND r.host_id=v_host AND r.dismissed_at IS NULL);
 END IF;
 IF p_action IN ('availability','backup','summary','test') THEN
   IF NOT v_admin THEN RAISE EXCEPTION 'Only The Host Can Change This' USING ERRCODE='42501'; END IF;
   IF p_action IN ('summary','test') THEN
     v_feedback:=smarter_private.deposit_host_message(p_club_id,v_actor,p_action='summary');
   ELSIF p_action='availability' THEN
     UPDATE smarter_private.promo_deposit_hosts SET available=(p_payload->>'available')::boolean,updated_by=v_actor,updated_at=clock_timestamp()
       WHERE club_id=p_club_id AND scope=v_scope AND host_id=v_host;
     IF NOT FOUND THEN RAISE EXCEPTION 'Set Up Your Bonus First'; END IF;
   ELSE
     v_target:=nullif(p_payload->>'backup_id','')::uuid;
     IF v_scope<>'club' OR (v_target IS NOT NULL AND (v_target=v_actor OR smarter_private.promo_host_scope(p_club_id,v_target) IS DISTINCT FROM 'club'))
     THEN RAISE EXCEPTION 'Invalid Backup' USING ERRCODE='42501'; END IF;
     UPDATE smarter_private.promo_deposit_hosts SET backup_id=v_target,updated_by=v_actor,updated_at=clock_timestamp()
       WHERE club_id=p_club_id AND scope=v_scope AND host_id=v_host;
     IF NOT FOUND THEN RAISE EXCEPTION 'Set Up Your Bonus First'; END IF;
   END IF;
 ELSIF p_action<>'read' THEN
   SELECT * INTO q FROM smarter_private.promo_deposit_requests r WHERE r.id=(p_payload->>'request_id')::uuid
      AND r.club_id=p_club_id AND r.scope=v_scope AND r.host_id=v_host FOR UPDATE;
   IF NOT FOUND THEN RAISE EXCEPTION 'Request Unavailable' USING ERRCODE='42501'; END IF;
   IF p_action='seen' THEN
     UPDATE smarter_private.promo_deposit_requests SET seen_by=seen_by||jsonb_build_object(v_actor::text,clock_timestamp())
       WHERE id=q.id AND NOT (seen_by ? v_actor::text);
   ELSE
     IF q.updated_at IS DISTINCT FROM (p_payload->>'updated_at')::timestamptz THEN
        RAISE EXCEPTION 'Request Changed. Refresh Before Continuing.' USING ERRCODE='P0001';
     END IF;
     v_edit:=v_admin OR q.assigned_id IS NULL OR q.assigned_id=v_actor OR smarter_private.promo_host_scope(p_club_id,q.assigned_id) IS DISTINCT FROM v_scope;
     IF NOT v_edit OR (p_action='restore') IS DISTINCT FROM (q.dismissed_at IS NOT NULL) THEN
       RAISE EXCEPTION 'Request Not Available For This Action' USING ERRCODE='42501';
     END IF;
     v_old:=q.assigned_id;
     IF p_action='assign' THEN
       v_target:=(p_payload->>'assignee_id')::uuid;
       IF v_target IS NULL OR smarter_private.promo_host_scope(p_club_id,v_target) IS DISTINCT FROM v_scope
         OR (v_scope='agent' AND v_target<>v_actor) THEN RAISE EXCEPTION 'Invalid Assignment' USING ERRCODE='42501'; END IF;
       q.assigned_id:=v_target;
       IF v_target<>v_actor AND v_old IS DISTINCT FROM v_target THEN
         v_notice:=smarter_private.deposit_notice(q.id,v_target,'handoff');
         IF v_notice IS NULL THEN v_feedback:='Assigned. Notification Not Confirmed.'; END IF;
       END IF;
     ELSIF p_action='note' THEN
       v_note:=nullif(trim(p_payload->>'note'),'');
       IF length(v_note)>500 THEN RAISE EXCEPTION 'Note Too Long'; END IF;
       q.owner_note:=v_note; q.note_at:=clock_timestamp();
     ELSIF p_action='contacted' THEN
       IF q.assigned_id IS DISTINCT FROM v_actor OR NOT smarter_private.deposit_contact(q.user_id,v_actor,true)
         THEN RAISE EXCEPTION 'Contact Unavailable' USING ERRCODE='42501'; END IF;
       q.contacted_at:=coalesce(q.contacted_at,clock_timestamp());
     ELSIF p_action='dismiss' THEN
       q.dismissed_at:=clock_timestamp(); q.dismissed_by:=v_actor;
     ELSIF p_action='restore' THEN
       q.dismissed_at:=NULL; q.dismissed_by:=NULL;
     ELSIF p_action='retry' THEN
       IF q.terms IS NULL OR q.dm_message_id IS NOT NULL OR q.dm_recipient IS DISTINCT FROM v_actor
          OR NOT EXISTS(SELECT FROM smarter_private.promo_campaigns c
            WHERE c.id=q.campaign_id AND c.kind='deposit_match'
             AND smarter_private.promo_campaign_verdict(c,q.user_id,p_club_id)->>'state'='deposit'
             AND smarter_private.promo_deposit_host(c.id,c.max_bonus,q.user_id,p_club_id,'player')->>'host_id'=q.host_id::text
             AND public.fn_rg_check_deposit(q.user_id,c.min_deposit)->>'ok'='true')
          THEN RAISE EXCEPTION 'Retry Unavailable' USING ERRCODE='42501'; END IF;
       v_ok:=smarter_private.deposit_deliver(q.id);
       v_feedback:=CASE WHEN v_ok THEN 'Message Delivered' ELSE 'Still Waiting For Delivery' END;
     END IF;
     UPDATE smarter_private.promo_deposit_requests SET assigned_id=q.assigned_id,contacted_at=q.contacted_at,
       dismissed_at=q.dismissed_at,dismissed_by=q.dismissed_by,owner_note=q.owner_note,note_at=q.note_at,
       updated_at=clock_timestamp(),
       request_history=request_history||jsonb_build_array(jsonb_build_object('event',p_action,'actor',v_actor,'at',clock_timestamp(),'target',v_target))
      WHERE id=q.id;
   END IF;
 END IF;

 SELECT * INTO h FROM smarter_private.promo_deposit_hosts WHERE club_id=p_club_id AND scope=v_scope AND host_id=v_host;
 SELECT coalesce(jsonb_agg(jsonb_build_object('id',s.user_id,'name',coalesce(public.fn_player_display_name(s.user_id),'Host'))
     ORDER BY s.user_id),'[]') INTO v_staff
 FROM (SELECT w.user_id FROM smarter_private.promo_club_owners(p_club_id) w WHERE v_scope='club'
       UNION SELECT v_actor) s WHERE smarter_private.promo_host_scope(p_club_id,s.user_id)=v_scope;

 -- A note is never in audit payloads and expires on access. Preserve the
 -- request and financial links even after archiving.
 IF p_action='read' THEN
   UPDATE smarter_private.promo_deposit_requests SET owner_note=NULL,note_at=NULL,updated_at=clock_timestamp()
     WHERE club_id=p_club_id AND host_id=v_host AND scope=v_scope AND note_at<now()-interval '90 days';
 END IF;
 WITH mine AS MATERIALIZED (
    SELECT r AS rowdata,d.*,p.player_number,p.created_at AS registered_at,coalesce(public.fn_player_display_name(r.user_id),'Player') AS player,
      (r.dismissed_at IS NULL AND d.status='waiting' AND d.delivery<>'read' AND NOT(r.seen_by ? v_actor::text)) AS unread
    FROM smarter_private.promo_deposit_requests r
    CROSS JOIN LATERAL smarter_private.deposit_progress(r) d
    LEFT JOIN public.profiles p ON p.id=r.user_id
    WHERE r.club_id=p_club_id AND r.host_id=v_host AND r.scope=v_scope
 ), filtered AS (
    SELECT * FROM mine WHERE (v_filter='all' OR ((rowdata).dismissed_at IS NOT NULL)=(v_filter='archived'))
      AND (v_find='' OR strpos(lower(player||' '||coalesce(player_number::text,'')),v_find)>0)
 ), page AS (
   SELECT * FROM filtered ORDER BY CASE WHEN v_oldest THEN (rowdata).last_asked_at END,
     (rowdata).last_asked_at DESC,(rowdata).id LIMIT 100 OFFSET v_offset
 )
 SELECT jsonb_build_object('allowed',true,'scope',v_scope,'actor_id',v_actor,'staff',v_staff,
   'available',coalesce(h.available,true),'backup_id',h.backup_id,'can_manage_backup',v_admin AND v_scope='club',
   'can_manage_host',v_admin,'feedback',v_feedback,'offset',v_offset,'total',(SELECT count(*) FROM filtered),
   'has_more',(SELECT count(*) FROM filtered)>v_offset+100,
   'health',jsonb_build_object('messenger',v_primary IS NOT NULL AND NOT EXISTS(
      SELECT 1 FROM mine WHERE delivery='failed' AND (rowdata).dismissed_at IS NULL),
      'push',smarter_private.deposit_push_ready(v_actor) AND (h.test_at IS NULL OR EXISTS(SELECT 1 FROM public.push_outbox o
          WHERE o.related_entity_id=h.test_notice AND o.recipient_user_id=v_actor AND o.status IN ('pending','processing','sent')))),
   'waiting',count(*) FILTER(WHERE status='waiting' AND (rowdata).dismissed_at IS NULL),
   'unread',count(*) FILTER(WHERE unread),
   'stats',jsonb_build_object('requests',count(*),'deposited',count(deposit_amount),
     'deposit_amount',coalesce(sum(deposit_amount),0),'bonus_amount',coalesce(sum(bonus_amount),0),
     'avg_seconds',round(avg(greatest(0,extract(epoch FROM answered_at-(rowdata).last_asked_at))) FILTER(WHERE answered_at IS NOT NULL))),
   'requests',(SELECT coalesce(jsonb_agg(smarter_private.deposit_staff_row(x.rowdata,v_actor,v_admin,x.unread)
     ORDER BY CASE WHEN v_oldest THEN (x.rowdata).last_asked_at END,(x.rowdata).last_asked_at DESC,(x.rowdata).id),'[]'::jsonb) FROM page x))
 INTO v_result FROM mine;
 RETURN v_result;
END
$fn$;

REVOKE ALL ON FUNCTION smarter_private.deposit_progress(smarter_private.promo_deposit_requests) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION smarter_private.deposit_recipient(uuid, text, uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION smarter_private.deposit_contact(uuid, uuid, boolean) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION smarter_private.deposit_push_ready(uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION smarter_private.deposit_deliver(uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION smarter_private.deposit_notice(uuid, uuid, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION smarter_private.deposit_player_view(smarter_private.promo_deposit_requests) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.fn_club_promo_deposit_request(uuid, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_club_promo_deposit_request(uuid, uuid) TO authenticated;
REVOKE ALL ON FUNCTION public.fn_my_first_deposit_request(uuid, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_my_first_deposit_request(uuid, uuid) TO authenticated;
REVOKE ALL ON FUNCTION public.fn_retry_first_deposit_message(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_retry_first_deposit_message(uuid) TO authenticated;
REVOKE ALL ON FUNCTION public.fn_my_first_deposit_threads() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_my_first_deposit_threads() TO authenticated;
REVOKE ALL ON FUNCTION smarter_private.deposit_host_message(uuid, uuid, boolean) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION smarter_private.deposit_staff_row(smarter_private.promo_deposit_requests, uuid, boolean, boolean) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.fn_manage_deposit_requests(uuid, text, jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_manage_deposit_requests(uuid, text, jsonb) TO authenticated;

-- @probe-for: public.fn_club_promo_deposit_request
DO $probe$
BEGIN
  PERFORM set_config('request.jwt.claim.sub', '', true);
  PERFORM set_config('request.jwt.claims', '{}', true);
  BEGIN
    PERFORM public.fn_club_promo_deposit_request(gen_random_uuid(), gen_random_uuid());
    RAISE EXCEPTION 'Signed Out Call Succeeded';
  EXCEPTION WHEN invalid_authorization_specification THEN
    IF SQLERRM <> 'Sign In Required' THEN RAISE; END IF;
  END;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_my_first_deposit_request
DO $probe$
BEGIN
  PERFORM set_config('request.jwt.claim.sub', '', true);
  PERFORM set_config('request.jwt.claims', '{}', true);
  BEGIN
    PERFORM public.fn_my_first_deposit_request(gen_random_uuid(), gen_random_uuid());
    RAISE EXCEPTION 'Signed Out Call Succeeded';
  EXCEPTION WHEN invalid_authorization_specification THEN
    IF SQLERRM <> 'Sign In Required' THEN RAISE; END IF;
  END;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_retry_first_deposit_message
DO $probe$
BEGIN
  PERFORM set_config('request.jwt.claim.sub', '', true);
  PERFORM set_config('request.jwt.claims', '{}', true);
  BEGIN
    PERFORM public.fn_retry_first_deposit_message(gen_random_uuid());
    RAISE EXCEPTION 'Signed Out Call Succeeded';
  EXCEPTION WHEN invalid_authorization_specification THEN
    IF SQLERRM <> 'Sign In Required' THEN RAISE; END IF;
  END;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_my_first_deposit_threads
DO $probe$
BEGIN
  PERFORM set_config('request.jwt.claim.sub', '', true);
  PERFORM set_config('request.jwt.claims', '{}', true);
  BEGIN
    PERFORM public.fn_my_first_deposit_threads();
    RAISE EXCEPTION 'Signed Out Call Succeeded';
  EXCEPTION WHEN invalid_authorization_specification THEN
    IF SQLERRM <> 'Sign In Required' THEN RAISE; END IF;
  END;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_manage_deposit_requests
DO $probe$
BEGIN
  PERFORM set_config('request.jwt.claim.sub', '', true);
  PERFORM set_config('request.jwt.claims', '{}', true);
  BEGIN
    PERFORM public.fn_manage_deposit_requests(gen_random_uuid(), 'read', '{}'::jsonb);
    RAISE EXCEPTION 'Signed Out Call Succeeded';
  EXCEPTION WHEN invalid_authorization_specification THEN
    IF SQLERRM <> 'Sign In Required' THEN RAISE; END IF;
  END;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;
COMMIT;
