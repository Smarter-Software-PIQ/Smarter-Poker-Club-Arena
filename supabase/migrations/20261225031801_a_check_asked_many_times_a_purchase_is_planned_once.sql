-- 20261225031801_a_check_asked_many_times_a_purchase_is_planned_once.sql
--
-- On December 24 the Nightly 35K closed its 90-second add-on break with 115 Horses unserved. One purchase takes about
-- 0.14 s and the event serves one at a time. A rolled-back purchase, read function by function, spent 30% of that time
-- in LANGUAGE sql functions. Postgres plans every query of such a function again on every call. These three are the most
-- called and return one value: the promo fee fingerprint (4 calls a purchase, 3.4 ms each), "does this event have a
-- final receipt" (9 calls) and "is this a chip event" (5 calls).
--
-- They become plpgsql with the same query, which keeps its plan for the session. Same arguments, same answer, same
-- owner, search path and privileges. Every buy-in, rebuy and hand that asks them gains the same way.
-- @replaces-md5: public.fn_ca_promo_fee_state_signature(uuid,uuid)=a3a2857c69b709dace74eeb482e05916
-- @replaces-md5: public.fn_ca_has_committed_tournament_receipt(uuid)=9158c2424a5ae75e3ca9fcdb13339d12
-- @replaces-md5: public.fn_ca_tournament_counts(uuid)=86e9255968e9dbf6e114b41b22f3649a
-- @live-proof: (SELECT count(*) = 3 FROM pg_catalog.pg_proc p JOIN pg_catalog.pg_language l ON l.oid = p.prolang WHERE l.lanname = 'plpgsql' AND p.oid IN ('public.fn_ca_promo_fee_state_signature(uuid,uuid)'::regprocedure, 'public.fn_ca_has_committed_tournament_receipt(uuid)'::regprocedure, 'public.fn_ca_tournament_counts(uuid)'::regprocedure))
BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

DO $declare$ BEGIN
  PERFORM public.fn_ca_declare_guard_redefinition('fn_ca_tournament_counts', 'migration 20261225031801_a_check_asked_many_times_a_purchase_is_planned_once');
END $declare$;

CREATE OR REPLACE FUNCTION public.fn_ca_promo_fee_state_signature(p_club uuid, p_user uuid)
 RETURNS text
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
 RETURN (
SELECT md5(
   'v4_quarters|' ||
   (SELECT count(*)::text FROM public.ca_promo_unlock_receipts u JOIN public.ca_promo_play_through_grants x ON x.id = u.grant_id
     WHERE x.club_id = p_club AND x.user_id = p_user) || '|' ||
   -- Entries whose event has not started: when one starts, its fee begins to count.
   (SELECT count(*)::text FROM public.ca_promo_event_fee_consumption_receipts f
      JOIN public.tournament_refund_entitlements e ON e.id = f.entitlement_id
      JOIN public.tournaments t ON t.id = e.tournament_id
     WHERE f.club_id = p_club AND f.player_id = p_user AND f.earned_at > clock_timestamp() - interval '7 days'
       AND t.started_at IS NULL AND t.status IN ('ANNOUNCED', 'REGISTERING')) || '|' ||
   COALESCE(
     (SELECT sum(c.amount)::text
        FROM public.ca_promo_profit_custody c
        JOIN public.ca_promo_profit_gates w ON w.grant_id = c.grant_id
       WHERE c.club_id = p_club
         AND c.user_id = p_user
         AND c.amount > 0
         AND w.unlocked_at IS NULL
         AND NOT EXISTS (SELECT 1 FROM public.ca_promo_profit_overrides o WHERE o.grant_id = c.grant_id)),
     '0'
   ) || '|' ||
   COALESCE(string_agg(jsonb_build_array(
     g.id, g.amount, g.fee_target, g.closed_at, g.close_reason, g.expires_at,
     w.unlocked_at, o.overridden_at, p.id, p.source_kind, p.activated_at, p.closed_at,
     CASE WHEN g.expires_at <= clock_timestamp()
          THEN EXISTS(SELECT 1 FROM public.ca_promo_profit_custody c WHERE c.grant_id = g.id AND c.amount > 0)
     END)::text,
     ';' ORDER BY p.activated_at, p.id), '')
 )
 FROM public.ca_promo_profit_fee_phases p
 JOIN public.ca_promo_play_through_grants g ON g.id = p.grant_id
 JOIN public.ca_promo_profit_gates w ON w.grant_id = g.id
 LEFT JOIN public.ca_promo_profit_overrides o ON o.grant_id = g.id
 WHERE g.club_id = p_club AND g.user_id = p_user
 );
END;
$function$;

CREATE OR REPLACE FUNCTION public.fn_ca_has_committed_tournament_receipt(p_tournament_id uuid)
 RETURNS boolean
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
BEGIN
 RETURN (
SELECT COALESCE((
    SELECT (upper(COALESCE(t.status::text,'')) = 'COMPLETED'
       AND (EXISTS (
              SELECT 1 FROM public.tournament_terminal_settlements h
               WHERE h.tournament_id = t.id)
         OR EXISTS (
              SELECT 1 FROM public.tournament_satellite_settlements h
               WHERE h.tournament_id = t.id)))
       OR (upper(COALESCE(t.status::text,'')) IN ('CANCELLED','CANCELED')
       AND EXISTS (
              SELECT 1 FROM public.tournament_cancellation_receipts h
               WHERE h.tournament_id = t.id))
      FROM public.tournaments t
     WHERE t.id = p_tournament_id
  ),false)
 );
END;
$function$;

CREATE OR REPLACE FUNCTION public.fn_ca_tournament_counts(p_tournament uuid)
 RETURNS boolean
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
BEGIN
 RETURN (
/* Exactly fn_ca_supply_snapshot's tournament_liability scope: an event whose
     club is the Diamond Arena holds Diamonds in custody, never chips. */
  SELECT NOT EXISTS (
    SELECT 1
      FROM public.tournaments t
      JOIN public.clubs c ON c.id = t.club_id
     WHERE t.id = p_tournament
       AND c.asset = 'diamonds')
 );
END;
$function$;

-- Already closed to browsers; stated again so this file says who may ask.
REVOKE ALL ON FUNCTION public.fn_ca_promo_fee_state_signature(uuid,uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.fn_ca_has_committed_tournament_receipt(uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.fn_ca_tournament_counts(uuid) FROM PUBLIC, anon, authenticated;

-- @probe-for: public.fn_ca_promo_fee_state_signature
-- @probe-for: public.fn_ca_has_committed_tournament_receipt
-- @probe-for: public.fn_ca_tournament_counts
DO $probe$
BEGIN
  IF public.fn_ca_promo_fee_state_signature(gen_random_uuid(), gen_random_uuid()) IS DISTINCT FROM md5('v4_quarters|0|0|0|')
     OR public.fn_ca_has_committed_tournament_receipt(gen_random_uuid()) IS DISTINCT FROM false
     OR public.fn_ca_tournament_counts(gen_random_uuid()) IS DISTINCT FROM true THEN
    RAISE EXCEPTION 'a purchase check answers differently for an unknown player or event';
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;
COMMIT;
