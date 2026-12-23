-- 20261221040413_promo_play_through_member_fee_reads_during_cash_settlement.sql
-- @live-proof: (SELECT md5(pg_get_functiondef(oid))='ec6f04bb42c190f8a64767bf2c128ed7' AND prosecdef AND proowner='postgres'::regrole AND proacl::text='{postgres=X/postgres}' FROM pg_proc WHERE oid='public.fn_ca_promo_original_entry_fee_events(uuid,uuid,timestamptz,timestamptz)'::regprocedure) AND (SELECT count(*)=2 FROM pg_index WHERE indexrelid IN ('public.ca_promo_member_rake_history_cover'::regclass,'public.ca_promo_hand_accepted_cover'::regclass) AND indisvalid AND indisready AND indislive)
--
-- The cash-out must settle current progress. The clock window and missing
-- clock checks still read the same earned fees. Cover the two member-path
-- probes without blocking concurrent attribution or hand-clock writers.
CREATE INDEX CONCURRENTLY IF NOT EXISTS ca_promo_hand_accepted_cover
  ON public.ca_promo_cash_hand_clocks (hand_id) INCLUDE (accepted_at);

CREATE INDEX CONCURRENTLY IF NOT EXISTS ca_promo_member_rake_history_cover
  ON public.rake_attributions (player_id, club_id, created_at) INCLUDE (hand_id, rake_amount);

BEGIN;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '10s';

DO $verify$
BEGIN
 IF NOT (SELECT count(*)=2 FROM pg_index
   WHERE indisvalid AND indisready AND indislive AND indexprs IS NULL AND indpred IS NULL
   AND ((indexrelid='public.ca_promo_member_rake_history_cover'::regclass
     AND indrelid='public.rake_attributions'::regclass
     AND pg_get_indexdef(indexrelid) LIKE '% USING btree (player_id, club_id, created_at) INCLUDE (hand_id, rake_amount)')
    OR (indexrelid='public.ca_promo_hand_accepted_cover'::regclass
     AND indrelid='public.ca_promo_cash_hand_clocks'::regclass
     AND pg_get_indexdef(indexrelid) LIKE '% USING btree (hand_id) INCLUDE (accepted_at)'))) THEN
   RAISE EXCEPTION 'member fee history cover missing, invalid or mismatched';
 END IF;
 IF md5(pg_get_functiondef('public.fn_ca_promo_original_entry_fee_events(uuid,uuid,timestamptz,timestamptz)'::regprocedure))
    IS DISTINCT FROM '4e0c8985004b73d3a19cfce17c38eddf' THEN
   RAISE EXCEPTION 'entry fee owner changed since review';
 END IF;
END
$verify$;

-- A unique ledger lookup per receipt cost 635 disk reads for 415 fees.
-- Keep the filtered inputs ordered separately so PostgreSQL can merge
-- the two member histories using the December 17 covering indexes. Preserve
-- both ledger and entitlement identities and the original refund rules.
CREATE OR REPLACE FUNCTION public.fn_ca_promo_original_entry_fee_events(p_club uuid,p_user uuid,p_from timestamptz,p_to timestamptz)
RETURNS TABLE(earned_at timestamptz,fee_credit numeric)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path='public','pg_temp' AS $$
 SELECT fee.earned_at,greatest(0,fee.gross_fee-GREATEST(COALESCE((SELECT sum(tr.refund_fee) FROM public.tournament_refund_tranches tr
  WHERE tr.entitlement_id=e.id AND tr.tournament_id=e.tournament_id AND tr.user_id=e.user_id AND tr.source_wallet_club_id=e.refund_wallet_club_id),0),
  COALESCE((SELECT r.fee FROM public.ca_promo_profit_ticket_fee_returns r WHERE r.entitlement_id=e.id AND r.charge_ledger_id=fee.charge_ledger_id),0)))
 FROM (
  SELECT fee.player_id,fee.earned_at,fee.gross_fee,fee.entitlement_id,fee.charge_ledger_id
  FROM public.ca_promo_event_fee_consumption_receipts fee
  WHERE fee.club_id=p_club AND fee.player_id=p_user AND fee.earned_at>=p_from AND fee.earned_at<p_to
  ORDER BY fee.charge_ledger_id OFFSET 0
 ) fee JOIN (
  SELECT e.id,e.tournament_id,e.user_id,e.refund_wallet_club_id,e.source_ledger_id
  FROM public.tournament_refund_entitlements e WHERE e.user_id=p_user
  ORDER BY e.source_ledger_id OFFSET 0
 ) e ON e.id=fee.entitlement_id AND e.source_ledger_id=fee.charge_ledger_id AND e.user_id=fee.player_id;
$$;

REVOKE ALL ON FUNCTION public.fn_ca_promo_original_entry_fee_events(uuid,uuid,timestamptz,timestamptz) FROM PUBLIC,anon,authenticated,service_role;

-- @probe-for: public.fn_ca_promo_original_entry_fee_events
DO $probe$
BEGIN
  PERFORM public.fn_ca_promo_original_entry_fee_events(
    gen_random_uuid(), gen_random_uuid(), now() - interval '1 hour', now());
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;
