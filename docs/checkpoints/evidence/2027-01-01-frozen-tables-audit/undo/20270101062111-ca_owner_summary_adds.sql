CREATE OR REPLACE FUNCTION smarter_private.ca_owner_summary_adds(p_inbox_id bigint, p_keys text[])
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
DECLARE
  p smarter_private.ca_owner_pages%ROWTYPE;
  v_games text[];
  v_said jsonb;
  v_messages integer;
  v_bells integer;
BEGIN
  SELECT * INTO p FROM smarter_private.ca_owner_pages x WHERE x.inbox_id = p_inbox_id AND x.games IS NOT NULL FOR UPDATE;
  IF NOT FOUND THEN RETURN false; END IF;
  IF p_keys <@ p.games THEN RETURN true; END IF;
  v_games := ARRAY(SELECT DISTINCT u.game FROM unnest(p_keys) AS u(game) WHERE NOT u.game = ANY (p.games) ORDER BY u.game) || p.games;
  v_said := smarter_private.ca_owner_storm_text(p.kind, v_games);
  UPDATE public.social_messages m
     SET content = upper(v_said ->> 'headline') || E'\n' || (v_said ->> 'detail') || E'\nOpen: https://smarter.poker/hub/club-arena',
         is_edited = true, updated_at = clock_timestamp()
   WHERE m.sender_id = (SELECT rs.system_sender_id FROM smarter_private.reliability_settings rs WHERE rs.id)
     AND m.request_id = md5('owner-real-alert:' || p_inbox_id::text)::uuid
     AND NOT COALESCE(m.is_deleted, false);
  GET DIAGNOSTICS v_messages = ROW_COUNT;
  UPDATE public.notifications n
     SET message = (v_said ->> 'headline') || E'\n' || (v_said ->> 'detail')
   WHERE n.user_id IN (SELECT r.user_id FROM public.ca_incident_recipients r
                        WHERE r.scope = 'platform' AND r.active AND r.senior AND r.user_id IS NOT NULL)
     AND n.created_at > p.paged_at - interval '15 minutes' AND n.created_at <= p.paged_at + interval '1 minute'
     AND n.data ->> 'source' = 'owner-real-alert' AND n.data ->> 'inbox_id' = p_inbox_id::text;
  GET DIAGNOSTICS v_bells = ROW_COUNT;
  IF v_messages + v_bells = 0 THEN RETURN false; END IF;
  UPDATE smarter_private.ca_owner_pages x SET games = v_games, headline = v_said ->> 'headline' WHERE x.inbox_id = p_inbox_id;
  RETURN true;
END;
$function$;
