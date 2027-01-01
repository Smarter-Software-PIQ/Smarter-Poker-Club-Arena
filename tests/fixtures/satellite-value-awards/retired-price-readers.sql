-- The three reporting readers are outside this financial catalog. Each stand-in
-- holds production's exact arrival gate once (read 2027-01-01), so the real
-- migration patches it and the scene can read what it then counts.
CREATE TABLE IF NOT EXISTS public.ca_promo_principal_custody(grant_id uuid, kind text, entity_id uuid, amount numeric);
CREATE OR REPLACE FUNCTION public.fn_tournament_conservation_delta(p_tournament_id uuid) RETURNS numeric
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $f$
 SELECT COALESCE(sum(k.value),0) FROM public.tournament_tickets k WHERE k.source_tournament_id=p_tournament_id
  AND (k.id IS NULL OR (k.status = 'redeemed' AND NOT EXISTS (SELECT 1 FROM public.chip_ledger cl WHERE cl.idempotency_key = 'ticket:' || k.id::text || ':closed-target-cash' AND cl.category = 'ticket_redeem')))
$f$;
CREATE OR REPLACE FUNCTION public.fn_tournament_conservation_deltas(p_since timestamptz,p_until timestamptz) RETURNS numeric
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $f$
 SELECT COALESCE(sum(k.value),0) FROM public.tournament_tickets k WHERE k.created_at BETWEEN p_since AND p_until
  AND (k.id IS NULL OR (k.status = 'redeemed' AND NOT EXISTS (SELECT 1 FROM public.chip_ledger cl WHERE cl.idempotency_key = 'ticket:' || k.id::text || ':closed-target-cash' AND cl.category = 'ticket_redeem')))
$f$;
CREATE OR REPLACE FUNCTION public.fn_pay_backed_payout_shortfalls(p_apply boolean,p_limit integer) RETURNS numeric
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $f$
 SELECT COALESCE(sum(k.value),0) FROM public.tournament_tickets k
 WHERE (k.id IS NULL OR (k.status = 'redeemed' AND NOT EXISTS (SELECT 1 FROM public.chip_ledger cl WHERE cl.idempotency_key = 'ticket:' || k.id::text || ':closed-target-cash' AND cl.category = 'ticket_redeem')))
$f$;
