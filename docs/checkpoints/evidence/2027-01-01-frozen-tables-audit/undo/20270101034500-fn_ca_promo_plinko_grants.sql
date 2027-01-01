CREATE OR REPLACE FUNCTION public.fn_ca_promo_plinko_grants(p_award uuid)
 RETURNS SETOF public.ca_promo_play_through_grants
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
 -- A game has at most one hundred balls; every step is a unique-index lookup.
 SELECT g.* FROM generate_series(1,100) n
  JOIN public.chip_ledger l ON l.idempotency_key='plinko-drop:'||p_award::text||':'||n::text
  JOIN public.ca_promo_play_through_grants g ON g.source_ref='chip_ledger:'||l.id::text
$function$;
