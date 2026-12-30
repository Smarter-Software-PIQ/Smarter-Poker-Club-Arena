CREATE OR REPLACE FUNCTION public.fn_ca_ledger_finished_days()
 RETURNS SETOF date
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
 SET "TimeZone" TO 'UTC'
AS $function$
  WITH RECURSIVE d AS (
    SELECT (SELECT min(created_at) FROM public.chip_ledger)::date AS day
    UNION ALL
    SELECT (SELECT min(created_at) FROM public.chip_ledger
             WHERE created_at >= (d.day + 1)::timestamptz)::date
      FROM d WHERE d.day IS NOT NULL
  )
  SELECT day FROM d WHERE day IS NOT NULL AND day < CURRENT_DATE ORDER BY day
$function$
