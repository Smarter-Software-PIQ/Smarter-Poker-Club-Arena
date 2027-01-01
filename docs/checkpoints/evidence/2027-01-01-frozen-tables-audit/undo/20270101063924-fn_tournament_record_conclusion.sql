CREATE OR REPLACE FUNCTION public.fn_tournament_record_conclusion()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $fn$
BEGIN
  UPDATE public.accepted_event_operations
     SET concluded_at = now(),
         conclusion = CASE NEW.status WHEN 'COMPLETED' THEN 'completed' ELSE 'cancelled' END
   WHERE event_kind = 'tournament'
     AND event_id = NEW.id
     AND concluded_at IS NULL;
  RETURN NULL;
END
$fn$;
