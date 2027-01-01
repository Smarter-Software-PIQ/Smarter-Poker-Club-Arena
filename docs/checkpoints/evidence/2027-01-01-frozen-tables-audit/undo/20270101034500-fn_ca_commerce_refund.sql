CREATE OR REPLACE FUNCTION public.fn_ca_commerce_refund(p_purchase_id uuid, p_line_index integer, p_amount integer, p_reason text, p_request_key text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_actor uuid := auth.uid();
  v_p public.ca_commerce_purchases;
  v_line jsonb;
  v_line_net integer;
  v_returned integer;
  v_credited integer;
  v_existing public.ca_commerce_refunds;
  v_ref text;
  v_credit jsonb;
  v_tx public.diamond_transactions;
  v_mint public.ca_mint_ledger;
  v_refund public.ca_commerce_refunds;
  v_refund_id uuid;
  v_detail text;
  v_ent public.ca_commerce_entitlements;
  v_restore jsonb := '[]'::jsonb;
  v_left integer;
  v_lot record;
  v_take integer;
  v_debt integer;
  v_full boolean;
BEGIN
  IF COALESCE(auth.role(), '') <> 'service_role' AND NOT public.fn_is_platform_admin() THEN
    RETURN jsonb_build_object('success', false, 'error', 'staff_required');
  END IF;
  -- A refund credits the payer through add_diamonds_to_balance, and the
  -- profile wallet guard admits that write only from a service context or a
  -- named ledgered door. This door is not named there, so a staff member's
  -- browser session cannot complete a refund; say so in JSON before any
  -- work, instead of a raw 42501 from the guard mid-refund. Staff refunds go
  -- through a service-role route. Admitting this door in the guard is a
  -- permission change for the owner to make.
  -- The same test the guard applies, so this refuses exactly when it would.
  IF NOT public.fn_is_service_context() THEN
    RETURN jsonb_build_object('success', false, 'error', 'refund_requires_service_route');
  END IF;
  IF p_request_key IS NULL OR length(p_request_key) < 8 THEN
    RETURN jsonb_build_object('success', false, 'error', 'request_key_required');
  END IF;
  SELECT * INTO v_existing FROM public.ca_commerce_refunds WHERE request_key = p_request_key;
  IF v_existing.id IS NOT NULL THEN
    IF v_existing.purchase_id <> p_purchase_id OR v_existing.line_index <> p_line_index OR v_existing.gross <> p_amount THEN
      RETURN jsonb_build_object('success', false, 'error', 'request_key_reused');
    END IF;
    RETURN jsonb_build_object('success', true, 'is_replay', true, 'refund_id', v_existing.id, 'gross', v_existing.gross,
      'debt_settled', v_existing.debt_settled, 'net_increase', v_existing.net_increase, 'charged_this_attempt', 0);
  END IF;
  IF p_amount IS NULL OR p_amount <= 0 THEN
    RETURN jsonb_build_object('success', false, 'error', 'amount_required');
  END IF;
  SELECT * INTO v_p FROM public.ca_commerce_purchases WHERE id = p_purchase_id;
  IF v_p.id IS NULL THEN RETURN jsonb_build_object('success', false, 'error', 'purchase_not_found'); END IF;
  -- Serialize by original purchase (D40).
  PERFORM pg_advisory_xact_lock(hashtextextended('ca_commerce_refund:' || v_p.id::text, 0));
  PERFORM pg_advisory_xact_lock(hashtextextended('ca_commerce_scope:' || v_p.scope_kind || ':' || v_p.scope_id::text, 0));
  -- A concurrent request with the same key committed while this one waited
  -- for the lock: return its receipt instead of a key collision.
  SELECT * INTO v_existing FROM public.ca_commerce_refunds WHERE request_key = p_request_key;
  IF v_existing.id IS NOT NULL THEN
    IF v_existing.purchase_id <> p_purchase_id OR v_existing.line_index <> p_line_index OR v_existing.gross <> p_amount THEN
      RETURN jsonb_build_object('success', false, 'error', 'request_key_reused');
    END IF;
    RETURN jsonb_build_object('success', true, 'is_replay', true, 'refund_id', v_existing.id, 'gross', v_existing.gross,
      'debt_settled', v_existing.debt_settled, 'net_increase', v_existing.net_increase, 'charged_this_attempt', 0);
  END IF;
  v_line := (SELECT l FROM jsonb_array_elements(v_p.lines) l WHERE (l->>'index')::integer = p_line_index);
  IF v_line IS NULL THEN RETURN jsonb_build_object('success', false, 'error', 'line_not_found'); END IF;
  v_line_net := (v_line->>'net')::integer;
  SELECT COALESCE(SUM(r.gross), 0)::integer INTO v_returned FROM public.ca_commerce_refunds r WHERE r.purchase_id = v_p.id AND r.line_index = p_line_index;
  -- Unused value of this line already credited into an upgrade that
  -- replaced its right is spent: it cannot also come back as a refund (R2 6.4).
  SELECT COALESCE(SUM((l->>'credit')::integer), 0)::integer INTO v_credited
    FROM public.ca_commerce_entitlements e
    JOIN public.ca_commerce_entitlements n ON n.id = e.superseded_by
    JOIN public.ca_commerce_purchases u ON u.id = n.purchase_id
    CROSS JOIN LATERAL jsonb_array_elements(u.lines) l
   WHERE e.purchase_id = v_p.id AND e.line_index = p_line_index
     AND l->>'replaces_entitlement_id' = e.id::text;
  IF v_line_net = 0 THEN
    RETURN jsonb_build_object('success', false, 'error', 'nothing_paid_on_this_line');
  END IF;
  IF p_amount > v_line_net - v_returned - v_credited THEN
    RETURN jsonb_build_object('success', false, 'error', 'exceeds_refundable', 'refundable', GREATEST(v_line_net - v_returned - v_credited, 0), 'credited_to_upgrade', v_credited);
  END IF;
  v_full := (v_returned + p_amount = v_line_net);
  v_refund_id := gen_random_uuid();
  v_ref := 'ca-commerce-refund:' || v_refund_id::text;
  -- The payer's wallet row first, as every canonical writer does.
  PERFORM 1 FROM public.profiles p WHERE p.id = v_p.payer_id FOR UPDATE;

  -- Exact-value door: 'refund' is in the multiplier exception list, is
  -- classified refund and registered as issuance by the existing origin rule.
  PERFORM public.fn_ca_authorize_funded_return('commerce',v_p.id,'diamonds',v_p.payer_id,p_amount,v_ref);
  v_credit := public.add_diamonds_to_balance(v_p.payer_id, p_amount, 'refund',
    'Club And Union Diamond Costs Refund: ' || left(p_reason, 120), v_ref);
  IF NOT COALESCE((v_credit->>'success')::boolean, false) THEN
    RAISE EXCEPTION 'CA_COMMERCE_REFUND_REFUSED' USING DETAIL = COALESCE(v_credit->>'error', 'unknown');
  END IF;
  IF COALESCE((v_credit->>'amount')::integer, -1) <> p_amount THEN
    RAISE EXCEPTION 'CA_COMMERCE_REFUND_NOT_EXACT' USING DETAIL = COALESCE(v_credit->>'amount', 'null');
  END IF;
  SELECT * INTO v_tx FROM public.diamond_transactions t WHERE t.user_id = v_p.payer_id AND t.reference_id = v_ref;
  IF v_tx.id IS NULL OR v_tx.amount <> p_amount OR v_tx.issuance_class <> 'refund' THEN
    RAISE EXCEPTION 'CA_COMMERCE_REFUND_JOURNAL_UNPROVED' USING DETAIL = v_ref;
  END IF;
  SELECT * INTO v_mint FROM public.ca_mint_ledger m WHERE m.diamond_tx_id = v_tx.id;
  IF v_mint.id IS NULL OR v_mint.action <> 'mint' OR v_mint.asset <> 'diamonds' OR v_mint.amount <> p_amount THEN
    RAISE EXCEPTION 'CA_COMMERCE_REFUND_REGISTER_UNPROVED' USING DETAIL = v_ref;
  END IF;
  v_debt := COALESCE((v_credit->>'debt_settled')::integer, 0);

  -- Restore operation-linked lot provenance, bounded by what this purchase
  -- consumed and by each lot's present consumed figure (D39, D65).
  v_left := p_amount;
  FOR v_lot IN SELECT (a->>'lot_id')::uuid AS lot_id, (a->>'consumed_delta')::integer AS delta FROM jsonb_array_elements(v_p.lot_allocation) a ORDER BY 1 LOOP
    EXIT WHEN v_left <= 0;
    SELECT LEAST(v_left, v_lot.delta - COALESCE((SELECT SUM((x->>'restored')::integer) FROM public.ca_commerce_refunds r, jsonb_array_elements(r.lot_restoration) x WHERE r.purchase_id = v_p.id AND x->>'lot_id' = v_lot.lot_id::text), 0), l.consumed)
      INTO v_take FROM public.diamond_purchase_lots l WHERE l.id = v_lot.lot_id FOR UPDATE;
    IF v_take IS NULL OR v_take <= 0 THEN CONTINUE; END IF;
    UPDATE public.diamond_purchase_lots SET consumed = consumed - v_take WHERE id = v_lot.lot_id;
    v_restore := v_restore || jsonb_build_object('lot_id', v_lot.lot_id, 'restored', v_take);
    v_left := v_left - v_take;
  END LOOP;

  INSERT INTO public.ca_commerce_refunds (id, purchase_id, line_index, request_key, requested_by, reason, payer_id, gross, debt_settled, net_increase, diamond_tx_id, mint_op_id, lot_restoration, revoked_entitlement)
  VALUES (v_refund_id, v_p.id, p_line_index, p_request_key, COALESCE(v_actor, v_p.payer_id), p_reason, v_p.payer_id, p_amount, v_debt, p_amount - v_debt, v_tx.id, v_mint.op_id, v_restore, v_full)
  RETURNING * INTO v_refund;

  IF v_full THEN
    UPDATE public.ca_commerce_entitlements SET state = 'revoked', updated_at = now() WHERE purchase_id = v_p.id AND line_index = p_line_index AND state = 'effective' RETURNING * INTO v_ent;
    UPDATE public.ca_commerce_renewal_mandates SET state = 'cancelled', cancelled_at = now(), updated_at = now() WHERE entitlement_id = v_ent.id AND state = 'authorized';
  END IF;
  IF v_p.sponsorship_id IS NOT NULL THEN
    UPDATE public.ca_commerce_sponsorships SET committed = GREATEST(committed - p_amount, 0) WHERE id = v_p.sponsorship_id;
  END IF;

  INSERT INTO public.ca_commerce_events (kind, actor_id, scope_kind, scope_id, reference_id, detail)
  VALUES ('refund_committed', v_actor, v_p.scope_kind, v_p.scope_id, v_refund.id, jsonb_build_object('purchase_id', v_p.id, 'line_index', p_line_index, 'gross', p_amount, 'debt_settled', v_debt, 'net_increase', p_amount - v_debt, 'full', v_full));
  PERFORM public.fn_ca_commerce_notice(v_p.payer_id, 'refund:' || v_refund.id::text, 'club_commerce_refund',
    'Refund: ' || p_amount::text || ' Diamonds',
    'Refund: ' || p_amount::text || ' Diamonds; Applied To Existing Debt: ' || v_debt::text || '; Added To Available Balance: ' || (p_amount - v_debt)::text || '.',
    '/hub/club-arena/' || v_p.scope_kind || 's/' || v_p.scope_id::text || '/diamond-costs', jsonb_build_object('refund_id', v_refund.id));

  RETURN jsonb_build_object('success', true, 'is_replay', false, 'refund_id', v_refund.id, 'gross', p_amount, 'debt_settled', v_debt,
    'net_increase', p_amount - v_debt, 'diamond_tx_id', v_tx.id, 'mint_op_id', v_mint.op_id, 'lot_restoration', v_restore, 'entitlement_revoked', v_full);
EXCEPTION
  WHEN OTHERS THEN
    -- Every write above rolled back, so nothing was credited and nothing is
    -- credited twice on a retry. A refund the wallet cannot receive yet
    -- (balance headroom, D64) is refused whole; the same request key can be
    -- retried once the wallet has room. The owed amount remains provable
    -- from the original receipt and the absence of a refund row.
    GET STACKED DIAGNOSTICS v_detail = PG_EXCEPTION_DETAIL;
    IF SQLERRM LIKE 'CA_COMMERCE_%' THEN
      RETURN jsonb_build_object('success', false, 'error', lower(replace(SQLERRM, 'CA_COMMERCE_', '')), 'detail', v_detail, 'retry_same_request_key', true);
    END IF;
    IF SQLSTATE = '23514' THEN
      RETURN jsonb_build_object('success', false, 'error', 'wallet_cannot_receive_yet', 'detail', SQLERRM, 'retry_same_request_key', true);
    END IF;
    RAISE;
END $function$;
