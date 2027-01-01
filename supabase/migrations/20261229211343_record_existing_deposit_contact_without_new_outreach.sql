-- Record a host's explicit confirmation of earlier contact, including an
-- unassigned SMS draft. No backfill, notification, change to opt-outs or award.
-- @replaces-md5: public.fn_manage_deposit_requests(uuid,text,jsonb)=cde8153ff823d935aeaf952cd9fb38d8
-- @live-proof: position('q.assigned_id:=v_actor' IN pg_get_functiondef('public.fn_manage_deposit_requests(uuid,text,jsonb)'::regprocedure))>0 AND NOT has_function_privilege('anon','public.fn_manage_deposit_requests(uuid,text,jsonb)','execute')
BEGIN;
SET LOCAL lock_timeout='2s';
SET LOCAL statement_timeout='12s';
CREATE OR REPLACE FUNCTION public.fn_manage_deposit_requests(p_club_id uuid,p_action text,p_payload jsonb)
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
       -- Prior contact is an internal record only. Do not call a sender,
       -- grant contact permission, or infer a reply from an unrelated DM.
       IF (q.assigned_id IS NOT NULL AND q.assigned_id<>v_actor)
          OR NOT EXISTS(SELECT FROM smarter_private.deposit_progress(q) d WHERE d.status='waiting')
         THEN RAISE EXCEPTION 'Contact Unavailable' USING ERRCODE='42501'; END IF;
       q.assigned_id:=v_actor;
       q.contacted_at:=clock_timestamp();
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
REVOKE ALL ON FUNCTION public.fn_manage_deposit_requests(uuid, text, jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_manage_deposit_requests(uuid, text, jsonb) TO authenticated;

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
