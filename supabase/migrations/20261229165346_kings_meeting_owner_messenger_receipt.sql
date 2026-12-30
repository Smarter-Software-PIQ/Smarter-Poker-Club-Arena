-- Keep the same private thread. The booking agent sends the automatic
-- receipt so the owner receives an incoming message instead of an echo.
-- @live-proof: SELECT md5(pg_get_functiondef('public.fn_kings_meeting_to_talk(uuid,timestamptz)'::regprocedure)) = '3659d1d2fc1e3239b70e3f9386e54429'
BEGIN;
SET LOCAL lock_timeout='1s';
SET LOCAL statement_timeout='8s';
DO $guard$
BEGIN
 IF md5(pg_get_functiondef('public.fn_kings_meeting_to_talk(uuid,timestamptz)'::regprocedure)) <> '82942b5c8720264ba2d9182db8f1be20' THEN
   RAISE EXCEPTION 'Review changed booking function';
 END IF;
END $guard$;

CREATE OR REPLACE FUNCTION public.fn_kings_meeting_to_talk(p_account uuid, p_slot timestamp with time zone DEFAULT NULL::timestamp with time zone)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
DECLARE
 cid constant uuid:='a41434bb-8d0c-400a-8f0d-e8b3d65afed4';
 uid uuid:=auth.uid();
 meeting smarter_private.kings_agent_meetings%ROWTYPE;
 tz constant text:='America/Chicago';
 today date;
 slots timestamptz[];
 sent jsonb;
 screen_name text;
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
 -- Use the Arena handle only. Both parties see one automatic receipt in
 -- the private conversation, incoming for the host who needs the alert.
 SELECT coalesce(nullif(btrim(p.alias),''),nullif(btrim(p.username),''))
 INTO screen_name FROM public.profiles p WHERE p.id=uid;
 IF screen_name IS NULL THEN RAISE EXCEPTION 'Agent screen name unavailable'; END IF;
 sent:=public.fn_send_club_welcome_text(cid,meeting.host,uid,
    'Meeting to Talk · Automatic confirmation' || chr(10) ||
    regexp_replace(screen_name,'[[:cntrl:]]+',' ','g') || ' booked a 1:1 for ' ||
    to_char(p_slot AT TIME ZONE tz,'FMDay, FMMonth FMDD, YYYY "at" FMHH12:MI AM') ||
    ' Central time (15 minutes). Meet here in Messenger.',1,'kings_agent_meeting_confirmed');
 IF sent->>'status' IS DISTINCT FROM 'sent' THEN RAISE EXCEPTION 'Messenger confirmation unavailable'; END IF;
 UPDATE smarter_private.kings_agent_meetings SET confirmation=sent WHERE player=uid;
 RETURN jsonb_build_object('invited',true,'booked',p_slot);
END $function$;
REVOKE ALL ON FUNCTION public.fn_kings_meeting_to_talk(uuid,timestamptz) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.fn_kings_meeting_to_talk(uuid,timestamptz) TO authenticated;

-- @probe-for: public.fn_kings_meeting_to_talk
DO $probe$
BEGIN
 BEGIN
  PERFORM public.fn_kings_meeting_to_talk(NULL,NULL);
  RAISE EXCEPTION 'Missing booking identity accepted';
 EXCEPTION WHEN SQLSTATE '28000' THEN NULL;
 END;
 RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
 IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;
COMMIT;
