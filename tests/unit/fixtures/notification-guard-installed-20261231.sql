-- The installed function, read from production on December 31, 2026.
CREATE OR REPLACE FUNCTION public.fn_notification_delivery_guard()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
DECLARE actor_ uuid:=NEW.actor_id; candidate text;
BEGIN
 IF TG_OP='INSERT' THEN
  IF actor_ IS NULL THEN
    candidate:=coalesce(NEW.data->>'referee_id',NEW.data->>'actor_id',NEW.data->>'newUserId',
      NEW.data->>'sender_id',NEW.data->>'friend_id',NEW.data->>'liker_id',NEW.data->>'commenter_id');
    IF candidate ~* '^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$' THEN actor_:=candidate::uuid; END IF;
  END IF;
  -- Notice Board: only the people a post is about, and club admins.
  IF NEW.type IN ('notice_board_mention','notice_board_reply') AND NOT public.fn_notice_alert_allowed(
    CASE WHEN NEW.data->>'notice_id' ~* '^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$'
     THEN (NEW.data->>'notice_id')::uuid END, NEW.user_id, NEW.actor_id) THEN RETURN NULL; END IF;
  IF actor_ IS NOT NULL AND actor_ IS DISTINCT FROM NEW.user_id
     AND public.fn_ca_is_fixture_account(actor_) AND NOT public.fn_ca_is_fixture_account(NEW.user_id)
  THEN RETURN NULL; END IF;
  IF NEW.type IN ('member_joined','club_invite_joined')
    AND NOT (NEW.type='club_invite_joined' AND COALESCE(NEW.data->>'source','')='club_host_auto_welcome'
             AND NEW.actor_id IS NULL)
    AND NOT EXISTS(
      SELECT FROM public.club_join_deliveries d
      WHERE d.notification_id=NEW.id AND d.recipient_user_id=NEW.user_id
        AND d.member_user_id=NEW.actor_id AND d.club_id::text=NEW.data->>'club_id'
        AND d.admission_id::text=NEW.data->>'admission_id' AND d.state='pending'
        AND NEW.data->>'join_delivery'='true' AND NEW.data->>'membership_status'='active'
    ) THEN RETURN NULL; END IF;
 END IF;
 IF public.fn_is_platform_operational_alert(NEW.type,NEW.title,NEW.data)
  AND NOT public.fn_is_platform_alert_recipient(NEW.user_id) THEN RETURN NULL; END IF;
 IF NEW.type='tournament_blinding_off' THEN
  -- Inline producers already own their push. Unmarked DB producers need the
  -- durable outbox here because returning NULL prevents the AFTER bridge.
  IF NEW.data->>'_push' IS NULL AND NEW.user_id IS NOT NULL
   AND NULLIF(btrim(NEW.title),'') IS NOT NULL
   AND COALESCE(NEW.created_at,now())>=now()-interval '30 minutes' THEN
   INSERT INTO public.push_outbox(recipient_user_id,title,body,url,event,tag,status,related_entity_id)
    VALUES(NEW.user_id,left(NEW.title,120),left(COALESCE(NEW.message,NEW.title),500),
     COALESCE(NULLIF(btrim(NEW.link),''),NULLIF(btrim(NEW.action_url),''),'/hub'),NEW.type,
     'tournament_blinding_off:'||COALESCE(NEW.data->>'tableId',NEW.data->>'table_id',NEW.id::text),
     'pending',NEW.id);
  END IF;
  RETURN NULL;
 END IF;
 RETURN NEW;
END $function$;
