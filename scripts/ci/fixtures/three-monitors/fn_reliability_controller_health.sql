CREATE OR REPLACE FUNCTION public.fn_reliability_controller_health()
 RETURNS TABLE(heartbeat_at_unix double precision, heartbeat_age_seconds double precision, notifications_queued bigint, notifications_failed_24h bigint, intake_rejections_24h bigint, mutation_paused boolean, notify_mode text)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'smarter_private'
AS $function$
  SELECT extract(epoch FROM h.tick_at)::double precision,
         CASE WHEN h.tick_at IS NULL THEN NULL
              ELSE greatest(extract(epoch FROM now() - h.tick_at), 0)::double precision END,
         (SELECT count(*) FROM smarter_private.reliability_notifications n WHERE n.state = 'queued'),
         (SELECT count(*) FROM smarter_private.reliability_notifications n
           WHERE n.state = 'failed' AND n.created_at > now() - interval '24 hours'),
         (SELECT count(*) FROM smarter_private.reliability_intake_rejections j
           WHERE j.at > now() - interval '24 hours'),
         s.mutation_paused,
         s.notify_mode
    FROM smarter_private.reliability_heartbeat h
   CROSS JOIN smarter_private.reliability_settings s
$function$
