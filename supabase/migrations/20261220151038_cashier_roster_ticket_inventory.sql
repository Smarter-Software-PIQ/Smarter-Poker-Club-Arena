-- Cashier can inspect only the same members whose balances it can read.
-- No notes, sender identity or financial actions are exposed to the roster.
-- @live-proof: has_function_privilege('authenticated','public.fn_cashier_recipient_tickets(uuid,uuid[],text,uuid)','EXECUTE') AND NOT has_function_privilege('anon','public.fn_cashier_recipient_tickets(uuid,uuid[],text,uuid)','EXECUTE') AND (SELECT provolatile='s' AND prosecdef FROM pg_proc WHERE oid='public.fn_cashier_recipient_tickets(uuid,uuid[],text,uuid)'::regprocedure)
BEGIN;
SET LOCAL lock_timeout = '1s';
SET LOCAL statement_timeout = '5s';

CREATE OR REPLACE FUNCTION public.fn_cashier_recipient_tickets(
  p_club_id uuid, p_user_ids uuid[], p_status text DEFAULT NULL, p_after uuid DEFAULT NULL
) RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp
AS $function$
DECLARE
  allowed uuid[];
  result jsonb;
  page jsonb;
  after_created timestamptz;
BEGIN
  IF auth.uid() IS NULL OR public.fn_caller_session_is_live() IS NOT TRUE THEN
    RAISE EXCEPTION 'A Live Cashier Session Is Required' USING ERRCODE='42501';
  END IF;
  IF p_club_id IS NULL OR p_user_ids IS NULL OR cardinality(p_user_ids) NOT BETWEEN 1 AND 25
     OR array_ndims(p_user_ids) <> 1 OR array_position(p_user_ids,NULL) IS NOT NULL
     OR (p_status IS NULL AND p_after IS NOT NULL)
     OR (p_status IS NOT NULL AND (cardinality(p_user_ids) <> 1 OR p_status NOT IN ('issued','redeemed','cancelled'))) THEN
    RAISE EXCEPTION 'Invalid Ticket Selection' USING ERRCODE='22023';
  END IF;

  -- One authorization owner for staff, downline, membership and self.
  SELECT array_agg(DISTINCT m.user_id) INTO allowed
    FROM jsonb_to_recordset(public.fn_cashier_recipient_wallet_balances(p_club_id,p_user_ids)) m(user_id uuid)
   WHERE m.user_id=ANY(p_user_ids)
     AND (m.user_id=auth.uid() OR NOT public.fn_ca_reserved_certification_identity(m.user_id));
  IF cardinality(allowed) IS DISTINCT FROM cardinality(p_user_ids) THEN
    RAISE EXCEPTION 'Cashier Member Unavailable' USING ERRCODE='42501';
  END IF;

  SELECT jsonb_agg(to_jsonb(b)) INTO result FROM (
    SELECT u.user_id,
      count(*) FILTER (WHERE t.status='issued') AS issued,
      coalesce(sum(t.value) FILTER (WHERE t.status='issued'),0)::text AS value,
      count(*) FILTER (WHERE t.status='redeemed') AS redeemed,
      count(*) FILTER (WHERE t.status='cancelled') AS cancelled
    FROM unnest(allowed) u(user_id)
    LEFT JOIN public.tournament_tickets t ON t.club_id=p_club_id AND t.holder_id=u.user_id
    GROUP BY u.user_id
  ) b;

  IF p_status IS NOT NULL THEN
    IF p_after IS NOT NULL THEN
      SELECT t.created_at INTO after_created FROM public.tournament_tickets t
       WHERE t.id=p_after AND t.club_id=p_club_id AND t.holder_id=allowed[1] AND t.status=p_status;
      IF NOT FOUND THEN RAISE EXCEPTION 'Ticket List Changed' USING ERRCODE='22023'; END IF;
    END IF;
    WITH tickets AS MATERIALIZED (
      SELECT t.* FROM public.tournament_tickets t
       WHERE t.club_id=p_club_id AND t.holder_id=allowed[1] AND t.status=p_status
         AND (p_after IS NULL OR (t.created_at,t.id)<(after_created,p_after))
       ORDER BY t.created_at DESC,t.id DESC LIMIT 21
    )
    SELECT jsonb_agg(jsonb_build_object(
      'id',t.id,'status',t.status,'value',t.value::text,'issued_at',t.created_at,
      'closed_at',CASE WHEN t.status='redeemed' THEN t.redeemed_at WHEN t.status='cancelled' THEN t.cancelled_at END,
      'entry_only',t.redemption_mode='tournament_entry_only',
      'targeted',b.ticket_id IS NOT NULL,'event_name',e.name,
      'promo',EXISTS(SELECT 1 FROM public.chip_ledger l WHERE l.club_id=t.club_id
        AND l.to_entity_id=t.id AND l.to_type='escrow' AND l.from_type='promo_wallet'
        AND l.from_entity_id=t.issued_by AND l.amount=t.value AND l.category='ticket_issue'
        AND coalesce(l.status,'posted')='posted')
    ) ORDER BY t.created_at DESC,t.id DESC) INTO page
    FROM tickets t
    LEFT JOIN public.tournament_ticket_entry_targets b ON b.ticket_id=t.id AND b.club_id=t.club_id AND b.holder_id=t.holder_id
    LEFT JOIN public.tournaments e ON e.id=coalesce(b.tournament_id,t.source_tournament_id) AND e.club_id=t.club_id;
  END IF;
  RETURN jsonb_build_object('balances',result,'tickets',coalesce(page,'[]'::jsonb));
END
$function$;
REVOKE ALL ON FUNCTION public.fn_cashier_recipient_tickets(uuid,uuid[],text,uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.fn_cashier_recipient_tickets(uuid,uuid[],text,uuid) TO authenticated;

-- @probe-for: public.fn_cashier_recipient_tickets
DO $probe$
BEGIN
  BEGIN
    PERFORM public.fn_cashier_recipient_tickets(NULL,NULL,NULL,NULL);
    RAISE EXCEPTION 'Invalid ticket read accepted';
  EXCEPTION WHEN insufficient_privilege OR invalid_parameter_value THEN NULL;
  END;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END
$probe$;
COMMIT;
