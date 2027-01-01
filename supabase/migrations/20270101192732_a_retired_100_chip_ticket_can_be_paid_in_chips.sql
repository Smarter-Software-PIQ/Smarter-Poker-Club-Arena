-- 20270101192732_a_retired_100_chip_ticket_can_be_paid_in_chips.sql
--
-- Owner, 2027-01-01 13:21 Chicago: "convert 100 chip tickets, into regular chips."
--
-- WHY. A satellite winner who could not take a seat holds a reusable ticket good
-- for an entry of exactly the same price (owner, 2026-10-29; never cash). The 100
-- chip Mystery Bounty became 25 chips today (20270101165646), and it was the last
-- scheduled event that cost 100, so its tickets have nowhere to go.
--
-- WHAT. One door pays such a ticket to its holder in chips, from the ticket's own
-- escrow, in the club it was won in, once. Every other value ticket keeps the
-- October 29 rule: fn_ca_value_ticket_price_is_retired names only the tickets of
-- the 100 chip Mystery Bounty, and only once their own event is closed.
--
-- THE KEY is 'ticket:<id>:value-ticket-chips', not the older cash door's key:
-- fn_ca_assert_satellite_value_ticket refuses that one on a value ticket, and its
-- source is pinned by the weekly accounting. With this key the proof still holds
-- for a converted ticket (redeemed, one escrow leg of its full value), so the
-- satellite's receipt stays readable.
--
-- THE THREE READINGS that count a redeemed ticket as a seat arriving at its event
-- (both conservation readings and the backed shortfall sweep) leave this key out,
-- exactly as they leave out the older cash door's (20261015100003).
--
-- Horses are paid exactly as people are: nothing here reads who the holder is.
--
-- periodic-work: none added.
-- @live-proof: to_regprocedure('public.fn_ca_pay_retired_value_ticket_in_chips(uuid,text)') IS NOT NULL AND (SELECT count(*) FROM pg_proc WHERE pronamespace = 'public'::regnamespace AND proname IN ('fn_ca_satellite_entry_ticket_is_guarded','fn_tournament_conservation_delta','fn_tournament_conservation_deltas','fn_pay_backed_payout_shortfalls') AND prosrc LIKE '%:value-ticket-chips%') = 4

BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '10s';

CREATE FUNCTION public.fn_ca_value_ticket_price_is_retired(p_ticket_id uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT EXISTS (
    SELECT 1
      FROM public.tournament_tickets tk
      JOIN public.tournaments t ON t.id = tk.source_tournament_id
     WHERE tk.id = p_ticket_id
       AND tk.value = 100
       AND t.club_id = t.union_id  -- run by the union itself, never one club's own event
       AND t.name LIKE '100 Chip Mystery Bounty%'
       AND round(COALESCE(t.buy_in_amount, 0) + COALESCE(t.buy_in_fee, 0), 2) = 100);
$function$;
REVOKE ALL ON FUNCTION public.fn_ca_value_ticket_price_is_retired(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_value_ticket_price_is_retired(uuid) TO service_role;

-- Registered first: production refuses a money function that is not on this list.
INSERT INTO public.ca_money_rpc_registry(proname, status, notes) VALUES
  ('fn_ca_pay_retired_value_ticket_in_chips', 'approved',
   'Pays one unused 100 chip Mystery Bounty value ticket from its own escrow to its holder in the ticket club, in chips, once, after its event closed (owner 2027-01-01). Full issue proof required; durable ticket key, one named ledger leg, exact balance delta; service role only.');

CREATE FUNCTION public.fn_ca_pay_retired_value_ticket_in_chips(p_ticket_id uuid, p_source text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_tk public.tournament_tickets%ROWTYPE;
  v_key text := 'ticket:' || p_ticket_id::text || ':value-ticket-chips';
  v_source text := lower(btrim(COALESCE(p_source, '')));
  v_context jsonb;
  v_setting text;
  v_before numeric;
  v_after numeric;
  v_ledger_id uuid;
  v_rows integer;
BEGIN
  IF p_ticket_id IS NULL OR v_source = '' THEN
    RAISE EXCEPTION 'a retired ticket payment needs a ticket and a source' USING ERRCODE = '22004';
  END IF;
  SELECT * INTO v_tk FROM public.tournament_tickets tk WHERE tk.id = p_ticket_id FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'ticket_not_found', 'ticket_id', p_ticket_id);
  END IF;
  IF v_tk.status = 'redeemed' THEN
    SELECT l.id INTO v_ledger_id FROM public.chip_ledger l WHERE l.idempotency_key = v_key;
    IF v_ledger_id IS NULL THEN
      RETURN jsonb_build_object('ok', false, 'reason', 'ticket_already_used', 'ticket_id', v_tk.id);
    END IF;
    RETURN jsonb_build_object('ok', true, 'replayed', true, 'ticket_id', v_tk.id,
      'ledger_id', v_ledger_id, 'amount', v_tk.value);
  END IF;
  IF v_tk.status IS DISTINCT FROM 'issued'
     OR NOT public.fn_ca_satellite_value_ticket_marked(v_tk.id)
     OR NOT public.fn_ca_value_ticket_price_is_retired(v_tk.id) THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'value_ticket_remains_reusable', 'ticket_id', v_tk.id);
  END IF;
  IF NOT public.fn_ca_satellite_ticket_target_is_closed(v_tk.source_tournament_id) THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'target_still_admits', 'ticket_id', v_tk.id);
  END IF;
  -- The ticket's whole issue is proven, and it is a chip ticket, never Diamonds.
  IF public.fn_ca_assert_satellite_value_ticket(v_tk.id) IS DISTINCT FROM 'chips' THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'not_a_chip_ticket', 'ticket_id', v_tk.id);
  END IF;
  -- Promo chips inside a ticket owe their play-through; this door does not carry it.
  IF EXISTS (SELECT 1 FROM public.ca_promo_principal_custody c WHERE c.entity_id = v_tk.id AND c.amount <> 0) THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'ticket_holds_promo_chips', 'ticket_id', v_tk.id);
  END IF;

  SELECT m.chip_balance INTO v_before FROM public.club_members m
   WHERE m.club_id = v_tk.club_id AND m.user_id = v_tk.holder_id
     AND COALESCE(m.status, 'active') IN ('active', 'approved')
   FOR NO KEY UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'holder_not_a_member_of_ticket_club', 'ticket_id', v_tk.id);
  END IF;
  v_before := COALESCE(v_before, 0);

  SELECT jsonb_object_agg(k, COALESCE(current_setting(k, true), '')) INTO v_context
    FROM unnest(ARRAY['app.ledger_category','app.ledger_counterparty','app.ledger_counterparty_entity',
      'app.ledger_counterparty_label','app.ledger_tournament','app.ledger_idempotency_key',
      'app.ledger_autoskip_club_members','app.ca_value_ticket_chips']) settings(k);

  PERFORM set_config('app.ledger_tournament', '', true);
  PERFORM public.fn_ca_declare_ledger(
    'ticket_redeem', 'escrow', v_tk.id, NULL, v_key, ARRAY['club_members']);
  INSERT INTO public.chip_ledger(
    performed_by, from_type, from_entity_id, from_label, to_type, to_entity_id, to_label,
    amount, category, club_id, tournament_id, idempotency_key, settlement_id, actor_service,
    description, metadata, pre_from_balance, post_from_balance, pre_to_balance, post_to_balance)
  VALUES(
    COALESCE(auth.uid(), '2d1cd6c3-5700-4af9-a271-d4863fdab20d'::uuid),
    'escrow', v_tk.id, 'satellite tournament entry ticket',
    'player_wallet', v_tk.holder_id, 'player wallet',
    v_tk.value, 'ticket_redeem', v_tk.club_id, NULL, v_key, 'ticket-chips:' || v_tk.id::text,
    'fn_ca_pay_retired_value_ticket_in_chips',
    'Tournament ticket paid in chips because no event costs its price',
    jsonb_build_object('kind', 'retired_value_ticket_chips', 'ticket_id', v_tk.id,
      'holder_id', v_tk.holder_id, 'source_satellite_id', v_tk.source_satellite_id,
      'source_tournament_id', v_tk.source_tournament_id,
      'award_place', v_tk.source_satellite_award_place, 'source', v_source),
    v_tk.value, 0, v_before, round(v_before + v_tk.value, 2))
  RETURNING id INTO v_ledger_id;

  UPDATE public.club_members
     SET chip_balance = round(COALESCE(chip_balance, 0) + v_tk.value, 2), updated_at = now()
   WHERE club_id = v_tk.club_id AND user_id = v_tk.holder_id
     AND COALESCE(status, 'active') IN ('active', 'approved')
   RETURNING chip_balance INTO v_after;
  IF v_after IS DISTINCT FROM round(v_before + v_tk.value, 2) THEN
    RAISE EXCEPTION 'ticket % chip credit did not land exactly', v_tk.id USING ERRCODE = '55000';
  END IF;

  PERFORM set_config('app.ca_value_ticket_chips', v_tk.id::text, true);
  UPDATE public.tournament_tickets
     SET status = 'redeemed', redeemed_at = transaction_timestamp()
   WHERE id = v_tk.id AND status = 'issued';
  GET DIAGNOSTICS v_rows = ROW_COUNT;
  IF v_rows <> 1 THEN
    RAISE EXCEPTION 'ticket % changed while it was paid in chips', v_tk.id USING ERRCODE = '55000';
  END IF;

  INSERT INTO public.chip_transactions(
    club_id, from_user_id, to_user_id, amount, transaction_type, notes, balance_after, metadata)
  VALUES(
    v_tk.club_id, NULL, v_tk.holder_id, v_tk.value, 'tournament_ticket_redeem',
    'Tournament Ticket Paid In Chips', v_after,
    jsonb_build_object('ticket_id', v_tk.id, 'issuer_id', v_tk.issued_by, 'holder_id', v_tk.holder_id,
      'escrow_action', 'release_to_holder', 'reason', 'ticket_price_retired',
      'source_tournament_id', v_tk.source_tournament_id, 'source_satellite_id', v_tk.source_satellite_id,
      'source_award_place', v_tk.source_satellite_award_place, 'ledger_id', v_ledger_id,
      'idempotency_key', v_key, 'holder_balance_after', v_after));
  INSERT INTO public.wallet_transactions(
    user_id, wallet_type, type, amount, category, description, balance_after)
  VALUES(
    v_tk.holder_id, 'PLAYER', 'credit', v_tk.value, 'transfer', 'Tournament Ticket Paid In Chips', v_after);

  FOR v_setting IN SELECT jsonb_object_keys(v_context) LOOP
    PERFORM set_config(v_setting, v_context->>v_setting, true);
  END LOOP;
  RETURN jsonb_build_object('ok', true, 'replayed', false, 'ticket_id', v_tk.id,
    'holder_id', v_tk.holder_id, 'club_id', v_tk.club_id, 'amount', v_tk.value,
    'ledger_id', v_ledger_id, 'balance_before', v_before, 'balance_after', v_after);
END;
$function$;
REVOKE ALL ON FUNCTION public.fn_ca_pay_retired_value_ticket_in_chips(uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_ca_pay_retired_value_ticket_in_chips(uuid, text) TO service_role;

DO $patch$
DECLARE
  v_guard constant regprocedure := 'public.fn_ca_satellite_entry_ticket_is_guarded()'::regprocedure;
  v_old_guard constant text := $a$      IF NOT (OLD.status='issued' AND NEW.status='redeemed'
              AND v_token IS NOT NULL$a$;
  v_new_branch constant text := $b$      /* A RETIRED PRICE IS PAID IN CHIPS (2027-01-01). Only
         fn_ca_pay_retired_value_ticket_in_chips names this ticket here, after
         writing its exact escrow-to-wallet leg in this transaction. */
      IF OLD.status='issued' AND NEW.status='redeemed'
         AND NULLIF(current_setting('app.ca_value_ticket_chips',true),'')=OLD.id::text
         AND public.fn_ca_satellite_value_ticket_marked(OLD.id)
         AND public.fn_ca_value_ticket_price_is_retired(OLD.id)
         AND public.fn_ca_satellite_ticket_target_is_closed(OLD.source_tournament_id)
         AND OLD.redeemed_at IS NULL
         AND NEW.redeemed_at=transaction_timestamp()
         AND (SELECT count(*) FROM public.chip_ledger l
               WHERE l.idempotency_key='ticket:'||OLD.id::text||':value-ticket-chips'
                 AND l.from_type='escrow' AND l.from_entity_id=OLD.id
                 AND l.to_type='player_wallet' AND l.to_entity_id=OLD.holder_id
                 AND l.amount=OLD.value AND l.club_id=OLD.club_id
                 AND l.category='ticket_redeem' AND l.tournament_id IS NULL)=1 THEN
        RETURN NEW;
      END IF;
$b$;
  v_old_gate constant text := $a$cl.idempotency_key = 'ticket:' || k.id::text || ':closed-target-cash'$a$;
  v_new_gate constant text := $b$cl.idempotency_key IN ('ticket:' || k.id::text || ':closed-target-cash', 'ticket:' || k.id::text || ':value-ticket-chips')$b$;
  v_fn regprocedure;
  v_old text;
  v_new text;
  v_src text;
  v_meta text;
  v_after text;
BEGIN
  FOREACH v_fn IN ARRAY ARRAY[v_guard,
    'public.fn_tournament_conservation_delta(uuid)'::regprocedure,
    'public.fn_tournament_conservation_deltas(timestamptz,timestamptz)'::regprocedure,
    'public.fn_pay_backed_payout_shortfalls(boolean,integer)'::regprocedure]
  LOOP
    IF v_fn = v_guard THEN
      v_old := v_old_guard; v_new := v_new_branch || v_old_guard;
    ELSE
      v_old := v_old_gate; v_new := v_new_gate;
    END IF;
    SELECT p.prosrc, format('%s|%s|%s|%s|%s', p.proowner::regrole, p.proacl, p.proconfig, p.prosecdef, p.provolatile)
      INTO v_src, v_meta FROM pg_proc p WHERE p.oid = v_fn;
    IF (length(v_src) - length(replace(v_src, v_old, ''))) / length(v_old) <> 1 THEN
      RAISE EXCEPTION 'RETIRED_TICKET_ANCHOR_CHANGED: %', v_fn;
    END IF;
    EXECUTE replace(pg_get_functiondef(v_fn), v_old, v_new);
    SELECT p.prosrc, format('%s|%s|%s|%s|%s', p.proowner::regrole, p.proacl, p.proconfig, p.prosecdef, p.provolatile)
      INTO v_after, v_meta FROM pg_proc p WHERE p.oid = v_fn AND
        format('%s|%s|%s|%s|%s', p.proowner::regrole, p.proacl, p.proconfig, p.prosecdef, p.provolatile) = v_meta;
    IF v_after IS DISTINCT FROM replace(v_src, v_old, v_new) THEN
      RAISE EXCEPTION 'RETIRED_TICKET_PATCH_DID_NOT_LAND: %', v_fn;
    END IF;
  END LOOP;
END
$patch$;

-- Pays one real unused ticket end to end, through the guard above, then undoes it.
-- A copy of the schema holds no ticket; there the door's own refusal is what runs.
-- @probe-for: public.fn_ca_pay_retired_value_ticket_in_chips
DO $probe$
DECLARE
  v_id uuid;
  v_result jsonb;
BEGIN
  SELECT k.id INTO v_id FROM public.tournament_tickets k
   WHERE k.status = 'issued' AND k.value = 100
     AND public.fn_ca_value_ticket_price_is_retired(k.id)
     AND public.fn_ca_satellite_value_ticket_marked(k.id)
     AND public.fn_ca_satellite_ticket_target_is_closed(k.source_tournament_id)
   LIMIT 1;
  v_result := public.fn_ca_pay_retired_value_ticket_in_chips(COALESCE(v_id, gen_random_uuid()), 'install probe');
  IF (v_id IS NOT NULL AND v_result->>'ok' IS DISTINCT FROM 'true')
     OR (v_id IS NULL AND v_result->>'reason' IS DISTINCT FROM 'ticket_not_found') THEN
    RAISE EXCEPTION 'RETIRED_TICKET_PROBE_FAILED: %', v_result;
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;
