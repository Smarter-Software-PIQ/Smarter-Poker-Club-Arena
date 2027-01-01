-- 20261231203646_an_events_add_on_batches_sell_side_by_side.sql
--
-- An event sold its add-ons one at a time. The engine already sends two batches at once, but the second could only wait:
-- every purchase took the event's purchase line for itself, locked the event's row for writing, and rewrote four rows the
-- whole event shares (the event, its escrow, its club-day report, its manager wake). Every money row it wrote also held the
-- event's row for share, so two batches could never both reach their end.
--
-- Now a batch of Horse add-ons (a "pass") shares the line with the event's other passes, adds up what it owes those four
-- rows, and writes each once, at its end, in one order. On a copy of production's functions two passes at once bought a
-- 270-player field about 40 percent faster, and wallets, stacks, ledger, escrow, promo custody, reports and the prize pool
-- were identical to the one-at-a-time result.
--
-- WHY A FINISHED EVENT'S BOOKS ARE AS SAFE AS BEFORE. The four guards that keep a finished event unchangeable read its
-- status and hold its row for share. Inside a pass, and only there, they hold it for key share. A pass commits only after
-- it takes the row for writing itself and finds the event still open with its pool not final; otherwise all of it is undone.
-- The close of the period, a rebuy, a re-entry and a person's add-on still take the line alone, so they wait for the
-- passes and keep them out. A batch waits less than the deadlock check at its end, so against a hand it is the batch that
-- gives way, whole, and the engine asks again. One table belongs to one pass at a time.
--
-- The check that no add-on mints chips read what was bought and what is on the felt in two steps; with two passes the other
-- could commit between them and a paid Horse be refused. It now reads both in one statement.
--
-- Who pays, how much, the receipts, the refusals and every single purchase outside a batch are unchanged.
-- @replaces-md5: public.fn_ca_share_tournament_lane_for_rebuy(uuid,uuid)=004125787ce2db12d8f3e8d68ab6da94
-- @replaces-md5: public.process_tournament_rebuy(uuid,uuid,text,numeric,numeric,integer,text)=663f5e1754b2d14660af725a206fc952
-- @replaces-md5: public.fn_ca_process_tournament_chip_purchase_money_v1(uuid,uuid,text,numeric,numeric,integer,text)=64cade885d7bbd49b26065a71f734e84
-- @replaces-md5: public.fn_ca_escrow_on_wallet_tx()=ff49b681d06f7d9ca57e846ae4578acb
-- @replaces-md5: public.trg_ca_reporting_wallet_insert()=780b6bd0d89f30284a38aec739500397
-- @replaces-md5: public.fn_terminal_tournament_evidence_is_immutable()=1b3ab2bd7823977943d1baa0816997d0
-- @replaces-md5: public.fn_terminal_wallet_transaction_is_immutable()=bcdd12571b044b395523e648eecab2a3
-- @replaces-md5: public.fn_terminal_credit_key_is_immutable()=4d3f57fb72c06ce081734e00155e0951
-- @replaces-md5: public.fn_satellite_transfer_ledger_is_immutable()=b4012023e95bf3ee041776a03bd2d731
-- @replaces-md5: public.fn_process_tournament_horse_addons_batch(uuid,uuid[],integer)=3739332b560b411fc8fca35569200931
-- @replaces-md5: public.fn_ca_assert_tournament_chip_grant(uuid,uuid,uuid,numeric,text)=c49fa16f6be47ed9ca2e72b2f2b9da07
-- @replaces-md5: smarter_private.launch_typed209_source_correction_proof(uuid)=1e84786172400901cd0b3382a50afb67
-- @seat-before-table: public.process_tournament_rebuy unchanged here: a tournament purchase takes its table's own advisory lock before the seat, and it never writes a cash seat
-- @live-proof: position('fn_ca_addon_pass_is_open' in pg_get_functiondef('public.fn_ca_share_tournament_lane_for_rebuy(uuid,uuid)'::regprocedure)) > 0 AND position('fn_ca_addon_pass_collect' in pg_get_functiondef('public.process_tournament_rebuy(uuid,uuid,text,numeric,numeric,integer,text)'::regprocedure)) > 0 AND position('fn_ca_addon_pass_is_open' in pg_get_functiondef('public.fn_ca_process_tournament_chip_purchase_money_v1(uuid,uuid,text,numeric,numeric,integer,text)'::regprocedure)) > 0 AND position('escrow_gross' in pg_get_functiondef('public.fn_ca_escrow_on_wallet_tx()'::regprocedure)) > 0 AND position('fn_ca_addon_pass_collect' in pg_get_functiondef('public.trg_ca_reporting_wallet_insert()'::regprocedure)) > 0 AND position('fn_ca_addon_pass_is_open' in pg_get_functiondef('public.fn_terminal_tournament_evidence_is_immutable()'::regprocedure)) > 0 AND position('fn_ca_addon_pass_is_open' in pg_get_functiondef('public.fn_terminal_wallet_transaction_is_immutable()'::regprocedure)) > 0 AND position('fn_ca_addon_pass_is_open' in pg_get_functiondef('public.fn_terminal_credit_key_is_immutable()'::regprocedure)) > 0 AND position('fn_ca_addon_pass_is_open' in pg_get_functiondef('public.fn_satellite_transfer_ledger_is_immutable()'::regprocedure)) > 0 AND position('escrow_gross' in pg_get_functiondef('public.fn_process_tournament_horse_addons_batch(uuid,uuid[],integer)'::regprocedure)) > 0 AND position('INTO v_supply, v_felt' in pg_get_functiondef('public.fn_ca_assert_tournament_chip_grant(uuid,uuid,uuid,numeric,text)'::regprocedure)) > 0 AND NOT has_function_privilege('authenticated', 'public.fn_ca_addon_pass_is_open(uuid)', 'EXECUTE') AND NOT has_function_privilege('anon', 'public.fn_ca_addon_pass_is_open(uuid)', 'EXECUTE') AND NOT has_function_privilege('authenticated', 'public.fn_ca_addon_pass_collect(uuid,text,numeric)', 'EXECUTE') AND NOT has_function_privilege('anon', 'public.fn_ca_addon_pass_collect(uuid,text,numeric)', 'EXECUTE') AND NOT has_function_privilege('authenticated', 'public.fn_ca_share_tournament_lane_for_rebuy(uuid,uuid)', 'EXECUTE') AND NOT has_function_privilege('anon', 'public.fn_ca_share_tournament_lane_for_rebuy(uuid,uuid)', 'EXECUTE') AND NOT has_function_privilege('authenticated', 'public.fn_ca_process_tournament_chip_purchase_money_v1(uuid,uuid,text,numeric,numeric,integer,text)', 'EXECUTE') AND NOT has_function_privilege('anon', 'public.fn_ca_process_tournament_chip_purchase_money_v1(uuid,uuid,text,numeric,numeric,integer,text)', 'EXECUTE') AND NOT has_function_privilege('authenticated', 'public.fn_ca_escrow_on_wallet_tx()', 'EXECUTE') AND NOT has_function_privilege('anon', 'public.fn_ca_escrow_on_wallet_tx()', 'EXECUTE') AND NOT has_function_privilege('authenticated', 'public.trg_ca_reporting_wallet_insert()', 'EXECUTE') AND NOT has_function_privilege('anon', 'public.trg_ca_reporting_wallet_insert()', 'EXECUTE') AND NOT has_function_privilege('authenticated', 'public.fn_terminal_tournament_evidence_is_immutable()', 'EXECUTE') AND NOT has_function_privilege('anon', 'public.fn_terminal_tournament_evidence_is_immutable()', 'EXECUTE') AND NOT has_function_privilege('authenticated', 'public.fn_terminal_wallet_transaction_is_immutable()', 'EXECUTE') AND NOT has_function_privilege('anon', 'public.fn_terminal_wallet_transaction_is_immutable()', 'EXECUTE') AND NOT has_function_privilege('authenticated', 'public.fn_terminal_credit_key_is_immutable()', 'EXECUTE') AND NOT has_function_privilege('anon', 'public.fn_terminal_credit_key_is_immutable()', 'EXECUTE') AND NOT has_function_privilege('authenticated', 'public.fn_satellite_transfer_ledger_is_immutable()', 'EXECUTE') AND NOT has_function_privilege('anon', 'public.fn_satellite_transfer_ledger_is_immutable()', 'EXECUTE') AND NOT has_function_privilege('authenticated', 'public.fn_process_tournament_horse_addons_batch(uuid,uuid[],integer)', 'EXECUTE') AND NOT has_function_privilege('anon', 'public.fn_process_tournament_horse_addons_batch(uuid,uuid[],integer)', 'EXECUTE') AND NOT has_function_privilege('authenticated', 'public.fn_ca_assert_tournament_chip_grant(uuid,uuid,uuid,numeric,text)', 'EXECUTE') AND NOT has_function_privilege('anon', 'public.fn_ca_assert_tournament_chip_grant(uuid,uuid,uuid,numeric,text)', 'EXECUTE') AND position(md5(pg_get_functiondef('public.fn_terminal_tournament_evidence_is_immutable()'::regprocedure)) in pg_get_functiondef('smarter_private.launch_typed209_source_correction_proof(uuid)'::regprocedure)) > 0
BEGIN;
SET LOCAL lock_timeout = '1s';
SET LOCAL statement_timeout = '8s';

INSERT INTO public.ca_money_rpc_registry(proname, status, notes) VALUES
 ('fn_ca_addon_pass_collect', 'system', 'Adds one purchase to the transaction-local total an add-on batch books once at its end. Moves no money itself.'),
 ('fn_ca_addon_pass_is_open', 'system', 'Reads whether this transaction is an add-on batch of the event. Writes nothing.')
ON CONFLICT (proname) DO NOTHING;

CREATE OR REPLACE FUNCTION public.fn_ca_addon_pass_is_open(p_tournament_id uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE
 SET search_path TO 'public', 'pg_temp'
AS $function$
  -- True only inside an add-on pass of this event, in the transaction that opened it.
  SELECT COALESCE((SELECT p.j->>'event' = p_tournament_id::text AND p.j->>'txid' = txid_current()::text
    FROM (SELECT NULLIF(current_setting('ca.addon_pass_pool', true), '')::jsonb AS j) p), false)
$function$;
REVOKE ALL ON FUNCTION public.fn_ca_addon_pass_is_open(uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.fn_ca_addon_pass_is_open(uuid) TO service_role;

CREATE OR REPLACE FUNCTION public.fn_ca_addon_pass_collect(p_tournament_id uuid, p_what text, p_amount numeric)
 RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $function$
-- Inside an add-on pass of this event in this transaction, add p_amount to what the pass writes at its end and answer
-- true. Anywhere else answer false: the caller writes its row itself. The sum is transaction-local, so a purchase that
-- fails takes its own part back out with its subtransaction.
DECLARE v_pass jsonb;
BEGIN
  v_pass := NULLIF(current_setting('ca.addon_pass_pool', true), '')::jsonb;
  IF v_pass IS NULL OR v_pass->>'event' IS DISTINCT FROM p_tournament_id::text OR v_pass->>'txid' IS DISTINCT FROM txid_current()::text THEN RETURN false; END IF;
  PERFORM set_config('ca.addon_pass_pool', (v_pass || jsonb_build_object(p_what, COALESCE((v_pass->>p_what)::numeric, 0) + COALESCE(p_amount, 0)))::text, true);
  RETURN true;
END $function$;
REVOKE ALL ON FUNCTION public.fn_ca_addon_pass_collect(uuid,text,numeric) FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public.fn_ca_assert_tournament_chip_grant(p_tournament_id uuid, p_user_id uuid, p_seat_id uuid, p_new_stack numeric, p_source text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_felt numeric;
  v_own numeric;
  v_supply numeric;
  v_after numeric;
BEGIN
  IF p_tournament_id IS NULL OR p_new_stack IS NULL THEN
    RAISE EXCEPTION 'tournament chip grant assertion needs a tournament and a stack'
      USING ERRCODE='22023';
  END IF;
  IF p_new_stack::text IN ('NaN','Infinity','-Infinity') OR p_new_stack<0 THEN
    RAISE EXCEPTION 'TOURNAMENT_CHIP_GRANT_INVALID: % proposed stack %',
      COALESCE(p_source,'grant'),p_new_stack
      USING ERRCODE='22023';
  END IF;

  -- One statement, so both come from one moment: another add-on pass of the event may commit between two of them, and its
  -- chips would be on the felt here without its purchases being counted.
  SELECT public.fn_ca_tournament_chip_supply(p_tournament_id), public.fn_ca_tournament_felt_total(p_tournament_id) INTO v_supply, v_felt;
  SELECT COALESCE(ts.stack,0) INTO v_own
    FROM public.table_seats ts
   WHERE ts.id=p_seat_id AND ts.left_at IS NULL;
  v_after:=v_felt-COALESCE(v_own,0)+p_new_stack;

  IF v_after>v_felt AND v_after>v_supply THEN
    RAISE EXCEPTION
      'TOURNAMENT_CHIP_GRANT_WOULD_MINT: % for player % would leave % chips on the felt in tournament % against % ever bought in (felt now %, this seat holds %) - Aborting So No Charge Is Made',
      COALESCE(p_source,'grant'),p_user_id,v_after,p_tournament_id,v_supply,
      v_felt,COALESCE(v_own,0)
      USING ERRCODE='55000';
  END IF;
END;
$function$;
REVOKE ALL ON FUNCTION public.fn_ca_assert_tournament_chip_grant(uuid,uuid,uuid,numeric,text) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.fn_ca_share_tournament_lane_for_rebuy(p_tournament_id uuid, p_user_id uuid)
 RETURNS void
 LANGUAGE plpgsql
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_held text := COALESCE(current_setting('ca.tournament_rebuy_lane', true), '');
  v_marker text;
BEGIN
  /* THE SHARED REBUY LANE (20261118191946, incident 075013fd lane R). Dan,
     2026-08-30: "REBUYS IN A TOURNAMENT SHOULD NOT PAUSE THE ACTION." A
     rebuy, re-entry or add-on of one event: R(id) exclusive first (one
     purchase of this event at a time; nothing that holds G, F, B or T ever
     waits for R), then G and T(id) SHARED, so every table of the event keeps
     dealing while it runs. The event's exclusive authorities (balancing
     moves, breaks, final table, terminal settlement) hold T(id) or G
     exclusive and so still exclude it; a hand of its destination table is
     fenced by that table's row. The transaction-bound marker is read by
     smarter_private.tournament_rebuy_lane_held, never trusted alone. */
  IF p_tournament_id IS NULL OR p_user_id IS NULL THEN
    RAISE EXCEPTION 'a rebuy lane needs its event and its player' USING ERRCODE = '22004';
  END IF;
  v_marker := p_tournament_id::text || ':' || p_user_id::text || ':' || txid_current()::text;
  IF v_held <> '' AND v_held <> v_marker THEN
    RAISE EXCEPTION 'a rebuy lane is already held in this transaction for %, refused for %', v_held, v_marker
      USING ERRCODE = '55000';
  END IF;
  -- An add-on pass shares R(id) with the event's other passes (it writes the event's own rows once, at its end). Every
  -- other purchase and the close of the period still take it exclusively, and so wait for the passes and exclude them.
  IF public.fn_ca_addon_pass_is_open(p_tournament_id) THEN
    PERFORM pg_advisory_xact_lock_shared(hashtextextended('ca:tournament-rebuy-lane:v1:' || p_tournament_id::text, 0));
  ELSE
    PERFORM pg_advisory_xact_lock(hashtextextended('ca:tournament-rebuy-lane:v1:' || p_tournament_id::text, 0));
  END IF;
  PERFORM pg_advisory_xact_lock_shared(
    hashtextextended('ca:tournament-terminal-settlement:v1', 0));
  PERFORM pg_advisory_xact_lock_shared(
    hashtextextended('ca:tournament-terminal-settlement:v1:' || p_tournament_id::text, 0));
  PERFORM set_config('ca.tournament_rebuy_lane', v_marker, true);
END;
$function$;
REVOKE ALL ON FUNCTION public.fn_ca_share_tournament_lane_for_rebuy(uuid,uuid) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.process_tournament_rebuy(p_tournament_id uuid, p_user_id uuid, p_rebuy_type text, p_cost numeric, p_chips numeric, p_current_level integer DEFAULT NULL::integer, p_client_token text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
 SET statement_timeout TO '30s'
AS $function$
DECLARE
  v_promo_generation_prior text;
  v_type text:=lower(btrim(COALESCE(p_rebuy_type,'')));
  v_effective_token text;
  v_receipt_key text;
  v_request jsonb;
  v_existing_request jsonb;
  v_existing_response jsonb;
  v_claim jsonb;
  v_response jsonb;
  v_recorded jsonb;
  v_gate jsonb;
  v_choice jsonb;
  v_lane_shared boolean:=false;
  v_settle_lock_timeout text;
  v_assignment jsonb;
  v_t public.tournaments%ROWTYPE;
  v_player public.tournament_players%ROWTYPE;
  v_candidate_peek public.tournament_knockout_candidates%ROWTYPE;
  v_candidate public.tournament_knockout_candidates%ROWTYPE;
  v_live public.table_seats%ROWTYPE;
  v_final_seat public.table_seats%ROWTYPE;
  v_table_id uuid;
  v_seat_number integer;
  v_live_count integer;
  v_pending_count integer;
  v_rebuy_window jsonb;
  v_bounty_settlement jsonb;
  v_bounty_obligation_id uuid;
  v_no_bounty_head boolean:=false;
  v_rows integer;
  v_wake_id bigint;
  v_expected_club_id uuid;
  v_expected_horse_id uuid;
  v_previous_money_path text:=current_setting('app.money_path',true);
BEGIN
  IF NOT public.fn_caller_session_is_live() THEN
    RAISE EXCEPTION
      'SESSION_REVOKED: this session is signed out - sign in again'
      USING ERRCODE='28000';
  END IF;
  IF p_tournament_id IS NULL OR p_user_id IS NULL THEN
    RAISE EXCEPTION 'tournament and player are required'
      USING ERRCODE='22023';
  END IF;
  IF v_type NOT IN ('rebuy','reentry','addon') THEN
    RAISE EXCEPTION 'Invalid rebuy type: %',p_rebuy_type
      USING ERRCODE='22023';
  END IF;
  IF COALESCE(auth.role(),'service_role')<>'service_role'
     AND (auth.uid() IS NULL OR auth.uid()<>p_user_id) THEN
    RAISE EXCEPTION
      'process_tournament_rebuy: caller may only transact for themselves'
      USING ERRCODE='42501';
  END IF;
  IF p_client_token IS NOT NULL
     AND (length(btrim(p_client_token))=0
          OR length(btrim(p_client_token))>128) THEN
    RAISE EXCEPTION 'rebuy prompt token is invalid'
      USING ERRCODE='22023';
  END IF;
  IF v_type<>'addon'
     AND COALESCE(auth.role(),'service_role')<>'service_role'
     AND p_client_token IS NULL THEN
    RAISE EXCEPTION 'a rebuy prompt token is required'
      USING ERRCODE='22023';
  END IF;

  -- Every chip purchase can change the tournament pool, even an add-on that
  -- does not acquire a new chair. Join terminal settlement and maintenance at
  -- their common root before claiming a receipt; an already-committed receipt
  -- can still replay after either boundary without rerunning money.
  -- A REBUY NEVER PAUSES THE TOURNAMENT, IN ANY FORMAT (20261118191946,
  -- 20261119011750; incident 075013fd lanes R and R2; Dan 2026-08-30:
  -- "REBUYS IN A TOURNAMENT SHOULD NOT PAUSE THE ACTION"). Every rebuy,
  -- re-entry and add-on shares its event's lane: R(id) exclusive (one change
  -- of this event's field at a time), then G and T(id) SHARED, so every table
  -- of the event keeps dealing. The event's exclusive authorities still
  -- exclude it through T(id); a hand of a table it writes is fenced by that
  -- table's row. A bounty, PKO or mystery generation is settled inside the
  -- same lane: its nested authorities take the lane as already held, and it
  -- locks the tables its claimants sit at before their rows.
  -- 20261119175942: immutable completed receipts (add-ons and explicit prompt
  -- tokens) replay HERE before promo work and before the event's exclusive
  -- rebuy key R(id), so delayed transport retries never queue behind active
  -- purchases. Uncommitted or absent receipts fall through into R(id).
  IF v_type='addon' THEN
    v_receipt_key:='tourney:'||p_tournament_id::text||':addon:'||
      p_user_id::text;
    v_request:=jsonb_build_object(
      'version','v1','tournament_id',p_tournament_id,'user_id',p_user_id,
      'rebuy_type',v_type,'idempotency_key',v_receipt_key);
  ELSIF p_client_token IS NOT NULL
        AND length(btrim(p_client_token))>0 THEN
    v_effective_token:=btrim(p_client_token);
    v_receipt_key:='tourney:'||p_tournament_id::text||':'||v_type||':'||
      p_user_id::text||':tok:'||v_effective_token;
  END IF;
  IF v_receipt_key IS NOT NULL THEN
    SELECT r.request,r.response
      INTO v_existing_request,v_existing_response
      FROM public.entry_purchase_idempotency_receipts r
     WHERE r.key_domain='tournament_chip_purchase'
       AND r.idempotency_key=v_receipt_key
       AND r.response IS NOT NULL;
    IF FOUND THEN
      IF v_existing_request->>'version'<>'v1'
         OR v_existing_request->>'tournament_id'<>p_tournament_id::text
         OR v_existing_request->>'user_id'<>p_user_id::text
         OR v_existing_request->>'rebuy_type'<>v_type
         OR v_existing_request->>'idempotency_key'<>v_receipt_key
         OR v_existing_response->>'success'<>'true'
         OR v_existing_response->>'seated'<>'true'
         OR v_existing_response->>'atomic_tournament_chip_purchase'<>'v1'
         OR v_existing_response->>'rebuy_type'<>v_type
         OR v_existing_response->>'table_id' IS NULL
         OR v_existing_response->>'seat_id' IS NULL
         OR v_existing_response->>'stack' IS NULL
         OR (v_type='addon' AND v_existing_request ? 'candidate_id')
         OR (v_type<>'addon' AND (
           v_existing_request->>'candidate_id' IS NULL
           OR v_existing_response->>'candidate_id'<>
              v_existing_request->>'candidate_id'
           OR v_existing_response->>'candidate_state'<>'rebought')) THEN
        RAISE EXCEPTION
          'IDEMPOTENCY_RECEIPT_UNBOUND: historical response is not an atomic tournament purchase proof'
          USING ERRCODE='55000';
      END IF;
      RETURN v_existing_response;
    END IF;
  END IF;

  -- 20261119054539 / 20261119175942: bring the hourly promo snapshot current
  -- BEFORE R(id) only when the buyer actually holds open-grant principal
  -- custody in player_wallet (event-bound Free Buy grants no longer scan fee
  -- history inside R(id) either). Holds no lane.
  PERFORM public.fn_ca_promo_fee_state_ensure(tp.club_id,p_user_id)
     FROM public.tournament_players tp
    WHERE tp.tournament_id=p_tournament_id AND tp.user_id=p_user_id
      AND EXISTS(SELECT 1 FROM public.ca_promo_play_through_settings s
                  WHERE s.id AND s.enforced_from<=clock_timestamp())
      AND EXISTS(SELECT 1 FROM public.ca_promo_principal_custody c
                   JOIN public.ca_promo_play_through_grants g ON g.id=c.grant_id
                  WHERE g.club_id=tp.club_id AND g.user_id=p_user_id
                    AND g.closed_at IS NULL AND c.kind='player_wallet'
                    AND c.entity_id=p_user_id AND c.amount>0);
  PERFORM public.fn_ca_share_tournament_lane_for_rebuy(p_tournament_id,p_user_id);
  v_lane_shared:=true;
  PERFORM pg_advisory_xact_lock_shared(530090,1);

  IF v_type='addon' THEN
    -- Add-ons never create a chair, but their committed receipt must remain
    -- replayable across the maintenance boundary.
    v_receipt_key:='tourney:'||p_tournament_id::text||':addon:'||
      p_user_id::text;
    v_request:=jsonb_build_object(
      'version','v1','tournament_id',p_tournament_id,'user_id',p_user_id,
      'rebuy_type',v_type,'idempotency_key',v_receipt_key);
  ELSIF p_client_token IS NOT NULL
        AND length(btrim(p_client_token))>0 THEN
    v_effective_token:=btrim(p_client_token);
    v_receipt_key:='tourney:'||p_tournament_id::text||':'||v_type||':'||
      p_user_id::text||':tok:'||v_effective_token;
  END IF;

  -- An explicit prompt token names its historical purchase independently of
  -- whichever hand is current now. Read that immutable receipt first, so a
  -- delayed transport retry after later play returns the original answer
  -- instead of trying to bind the token to a newer knockout generation.
  IF v_receipt_key IS NOT NULL THEN
    SELECT r.request,r.response
      INTO v_existing_request,v_existing_response
      FROM public.entry_purchase_idempotency_receipts r
     WHERE r.key_domain='tournament_chip_purchase'
       AND r.idempotency_key=v_receipt_key;
    IF FOUND THEN
      IF v_existing_response IS NULL
         OR v_existing_request->>'version'<>'v1'
         OR v_existing_request->>'tournament_id'<>p_tournament_id::text
         OR v_existing_request->>'user_id'<>p_user_id::text
         OR v_existing_request->>'rebuy_type'<>v_type
         OR v_existing_request->>'idempotency_key'<>v_receipt_key
         OR v_existing_response->>'success'<>'true'
         OR v_existing_response->>'seated'<>'true'
         OR v_existing_response->>'atomic_tournament_chip_purchase'<>'v1'
         OR v_existing_response->>'rebuy_type'<>v_type
         OR v_existing_response->>'table_id' IS NULL
         OR v_existing_response->>'seat_id' IS NULL
         OR v_existing_response->>'stack' IS NULL
         OR (v_type='addon' AND v_existing_request ? 'candidate_id')
         OR (v_type<>'addon' AND (
           v_existing_request->>'candidate_id' IS NULL
           OR v_existing_response->>'candidate_id'<>
              v_existing_request->>'candidate_id'
           OR v_existing_response->>'candidate_state'<>'rebought')) THEN
        RAISE EXCEPTION
          'IDEMPOTENCY_RECEIPT_UNBOUND: historical response is not an atomic tournament purchase proof'
          USING ERRCODE='55000';
      END IF;
      RETURN v_existing_response;
    END IF;
  END IF;

  IF v_type<>'addon' THEN
    -- A rebuy can acquire/revive a chair, so it joins the same global root as
    -- every registration, move and terminal settlement before observing a
    -- candidate. The nonlocking peek derives only an immutable identity; the
    -- exact latest row is re-read under tournament/candidate locks below.
    SELECT * INTO v_candidate_peek
      FROM public.tournament_knockout_candidates c
     WHERE c.id=public.fn_ca_latest_committed_knockout_candidate(
       p_tournament_id,p_user_id);
    IF v_candidate_peek.id IS NULL THEN
      RAISE EXCEPTION
        'REBUY_KNOCKOUT_GENERATION_REQUIRED: no immutable bust authorizes this purchase'
        USING ERRCODE='55000';
    END IF;
    IF v_effective_token IS NULL THEN
      v_effective_token:='candidate:'||v_candidate_peek.id::text;
      v_receipt_key:='tourney:'||p_tournament_id::text||':'||v_type||':'||
        p_user_id::text||':tok:'||v_effective_token;
    END IF;
    v_request:=jsonb_build_object(
      'version','v1','tournament_id',p_tournament_id,'user_id',p_user_id,
      'rebuy_type',v_type,'candidate_id',v_candidate_peek.id,
      'idempotency_key',v_receipt_key);
  END IF;

  v_claim:=public.fn_claim_entry_purchase_receipt(
    'tournament_chip_purchase',v_receipt_key,v_request);
  IF COALESCE((v_claim->>'claimed')::boolean,false) IS NOT TRUE THEN
    v_response:=v_claim->'response';
    IF v_response IS NULL
       OR v_response->>'atomic_tournament_chip_purchase'<>'v1'
       OR v_response->>'success'<>'true'
       OR v_response->>'seated'<>'true'
       OR v_response->>'rebuy_type'<>v_type
       OR v_response->>'table_id' IS NULL
       OR v_response->>'seat_id' IS NULL
       OR v_response->>'stack' IS NULL
       OR (v_type<>'addon' AND
           (v_response->>'candidate_id'<>v_candidate_peek.id::text
            OR v_response->>'candidate_state'<>'rebought')) THEN
      RAISE EXCEPTION
        'IDEMPOTENCY_RECEIPT_UNBOUND: historical response is not an atomic tournament purchase proof'
        USING ERRCODE='55000';
    END IF;
    RETURN v_response;
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.wallet_credit_idempotency k
     WHERE k.key=v_receipt_key) THEN
    RAISE EXCEPTION
      'IDEMPOTENCY_RECEIPT_UNBOUND: chip key predates its exact transaction receipt'
      USING ERRCODE='55000';
  END IF;

  IF v_type='addon' THEN
    IF public.fn_entry_purchases_frozen() THEN
      RAISE EXCEPTION
        'PLATFORM_FROZEN: scheduled maintenance has closed add-ons; no chips moved'
        USING ERRCODE='55006';
    END IF;
    SELECT s.table_id INTO v_table_id
      FROM public.table_seats s
      JOIN public.tables tb ON tb.id=s.table_id
     WHERE tb.tournament_id=p_tournament_id
       AND s.user_id=p_user_id AND s.left_at IS NULL
     ORDER BY s.id
     LIMIT 1;
    IF v_table_id IS NULL THEN
      RAISE EXCEPTION 'Add-on requires one live tournament table'
        USING ERRCODE='55000';
    END IF;
    -- The accepted-hand boundary owns this same table key. During a rolling
    -- database cutover it prevents the old hand body from settling over a paid
    -- grant; after 14534, the hand also takes the terminal root shared before
    -- this key, preserving root -> table -> rows on both paths.
    -- 20261119013430: a hand commit takes the tournament row (FOR SHARE)
    -- BEFORE this key; on the shared lane an add-on takes the row first too,
    -- or a hand of this table and the add-on each wait for the other.
    -- An add-on pass writes the row once, at its end, and takes the write lock and re-checks the event there.
    IF public.fn_ca_addon_pass_is_open(p_tournament_id) THEN
      SELECT * INTO v_t FROM public.tournaments t WHERE t.id=p_tournament_id FOR KEY SHARE;
    ELSE
      SELECT * INTO v_t FROM public.tournaments t WHERE t.id=p_tournament_id FOR NO KEY UPDATE;
    END IF;
    IF NOT FOUND THEN RAISE EXCEPTION 'Tournament not found'; END IF;
    PERFORM pg_advisory_xact_lock(
      hashtextextended('atomic-table:'||v_table_id::text,0));
    IF COALESCE(v_t.prize_pool_finalized,false)
       -- Owner 2026-10-31: no early add-ons, including legacy Free Buy offers.
       -- Historical receipts returned above remain replayable without charging.
       OR upper(COALESCE(v_t.status::text,'')) <> 'RUNNING'
       OR v_t.current_level IS NULL
       OR v_t.current_level<COALESCE(v_t.late_reg_levels,v_t.rebuy_levels,0)
       OR (COALESCE(v_t.late_reg_levels,v_t.rebuy_levels,0)<=0
           AND COALESCE(v_t.late_reg_mins,0)>0
           AND (v_t.started_at IS NULL OR
                clock_timestamp()<v_t.started_at+make_interval(mins=>v_t.late_reg_mins)))
       OR (COALESCE(v_t.addon_from_start,false)
           AND v_t.addon_period_ends_at-v_t.addon_period_started_at>interval '60 seconds')
       OR NOT COALESCE(v_t.add_on_available,false)
       OR NOT COALESCE(v_t.addon_period_triggered,false)
       OR v_t.addon_period_started_at IS NULL
       OR v_t.addon_period_ends_at IS NULL
       OR clock_timestamp()<v_t.addon_period_started_at
       OR NOT public.fn_ca_addon_was_asked_in_time(p_tournament_id,p_user_id,v_t.addon_period_ends_at) THEN
      RAISE EXCEPTION 'Add-On Period Is Closed Or The Prize Pool Is Already Finalized'
        USING ERRCODE='55000';
    END IF;
    SELECT * INTO v_player FROM public.tournament_players tp
     WHERE tp.tournament_id=p_tournament_id AND tp.user_id=p_user_id
     FOR UPDATE;
    IF NOT FOUND OR v_player.status::text<>'playing'
       OR COALESCE(v_player.chips,0)<=0 OR COALESCE(v_player.add_on,false) THEN
      RAISE EXCEPTION 'Only one live positive tournament entry may take an add-on'
        USING ERRCODE='55000';
    END IF;
    PERFORM s.id
      FROM public.table_seats s JOIN public.tables tb ON tb.id=s.table_id
     WHERE tb.tournament_id=p_tournament_id AND s.user_id=p_user_id
       AND s.left_at IS NULL
     ORDER BY s.id FOR UPDATE OF s; -- @lifecycle-exclusive-lock: the same seat lock as before this file
    SELECT count(*)::integer INTO v_live_count
      FROM public.table_seats s JOIN public.tables tb ON tb.id=s.table_id
     WHERE tb.tournament_id=p_tournament_id AND s.user_id=p_user_id
       AND s.left_at IS NULL;
    IF v_live_count<>1 THEN
      RAISE EXCEPTION 'Add-on requires exactly one locked live tournament seat'
        USING ERRCODE='55000';
    END IF;
    SELECT s.* INTO v_live
      FROM public.table_seats s JOIN public.tables tb ON tb.id=s.table_id
     WHERE tb.tournament_id=p_tournament_id AND s.user_id=p_user_id
       AND s.left_at IS NULL FOR UPDATE OF s; -- @lifecycle-exclusive-lock: the same seat lock as before this file
    IF v_live.table_id IS DISTINCT FROM v_table_id THEN
      RAISE EXCEPTION 'Add-on live table changed after its atomic-table lock'
        USING ERRCODE='55000';
    END IF;

    -- The Diamond charge's existing order is custody -> profile. Preserve it
    -- without holding the tournament lane behind an unrelated reward claim.
    -- Invalid/missing/closed custody and disabled arenas retain the original
    -- charge's exact refusal; this is only admission for its valid add-on path.
    IF public.fn_ca_tournament_unit_cents(p_tournament_id)=100
       AND v_t.union_id IS NULL
       AND EXISTS (SELECT 1 FROM public.ca_arena_settings a
         WHERE a.id=1 AND a.club_id=v_t.club_id AND a.tournaments_enabled)
       AND (SELECT count(*) FROM public.poker_diamond_custody c
         WHERE c.user_id=p_user_id AND c.purpose='tournament_entry'
           AND c.target_id=p_tournament_id AND c.state<>'released')=1
       AND EXISTS (SELECT 1 FROM public.poker_diamond_custody c
         WHERE c.user_id=p_user_id AND c.purpose='tournament_entry'
           AND c.target_id=p_tournament_id AND c.state='active') THEN
      PERFORM c.id FROM public.poker_diamond_custody c
       WHERE c.user_id=p_user_id AND c.purpose='tournament_entry'
         AND c.target_id=p_tournament_id AND c.state='active'
       FOR UPDATE NOWAIT;
      IF FOUND THEN
        PERFORM 1 FROM public.profiles p WHERE p.id=p_user_id FOR UPDATE NOWAIT; -- @lifecycle-exclusive-lock: the same player lock as before this file, and it never waits
      END IF;
    END IF;
    v_response:=public.fn_ca_process_tournament_chip_purchase_money_v1(
      p_tournament_id,p_user_id,v_type,p_cost,p_chips,v_t.current_level,
      v_receipt_key);
    IF COALESCE((v_response->>'success')::boolean,false) IS NOT TRUE
       OR COALESCE((v_response->>'idempotent')::boolean,false) THEN
      RAISE EXCEPTION 'tournament add-on money core did not commit a new purchase'
        USING ERRCODE='P0404';
    END IF;
    SELECT * INTO v_player FROM public.tournament_players tp
     WHERE tp.tournament_id=p_tournament_id AND tp.user_id=p_user_id;
    SELECT s.* INTO v_final_seat FROM public.table_seats s
     WHERE s.id=v_live.id;
    IF v_player.status::text<>'playing' OR NOT COALESCE(v_player.add_on,false)
       OR v_final_seat.left_at IS NOT NULL
       OR v_final_seat.user_id IS DISTINCT FROM p_user_id
       OR v_final_seat.stack IS DISTINCT FROM v_player.chips::numeric
       OR v_final_seat.stack<=0 OR v_final_seat.stack<>trunc(v_final_seat.stack) THEN
      RAISE EXCEPTION 'atomic add-on seat/roster proof is not exact'
        USING ERRCODE='P0404';
    END IF;
    IF NOT public.fn_ca_addon_pass_collect(p_tournament_id,'wakes',1) THEN
      v_wake_id:=public.fn_emit_tournament_manager_wake(p_tournament_id,'addon');
    END IF;
    v_response:=v_response||jsonb_build_object(
      'success',true,'seated',true,'atomic_tournament_chip_purchase','v1',
      'rebuy_type',v_type,'seat_id',v_final_seat.id,
      'table_id',v_final_seat.table_id,
      'seat_number',v_final_seat.seat_number,'stack',v_final_seat.stack,
      'manager_wake_id',v_wake_id);
  ELSE
    v_table_id:=NULL;
    -- 20261119013430: the candidate table's 'atomic-table:' key is taken
    -- after the seat root below, in a hand commit's own order.
    -- Preserve the complete acquisition order and refusal precedence before
    -- nonblocking player admission. The original helper reenters these locks.
    PERFORM pg_advisory_xact_lock_shared(530093);
    IF NOT EXISTS(SELECT 1 FROM public.ca_operator_floor_hold h JOIN public.ca_launch_operator_scopes m ON m.operation_id=h.operation_id JOIN public.tournaments t ON t.id=p_tournament_id WHERE h.mode='park' AND (t.club_id=ANY(m.club_ids) OR t.union_id=ANY(m.club_ids)) AND NOT EXISTS(SELECT 1 FROM public.tournament_players tp WHERE tp.tournament_id=t.id AND tp.user_id=p_user_id)) THEN
      PERFORM pg_advisory_xact_lock_shared(530090,1);
      PERFORM public.fn_ca_lock_mtt_admission_contract();
      IF NOT public.fn_entry_purchases_frozen() THEN
        IF NOT pg_try_advisory_xact_lock(hashtextextended('table_cap:' || p_user_id::text, 0)) THEN
          RAISE EXCEPTION 'TOURNAMENT_PURCHASE_PLAYER_BUSY: retry this same purchase request'
            USING ERRCODE='55P03';
        END IF;
        -- THE SEAT ROOT'S TABLE CAP BEFORE DAILY MISSIONS (20261126233144).
        -- Every seat root takes this two-int key, then daily-missions; the
        -- rebuy's root below takes it too. Tried here, in that order, the
        -- rebuy never holds daily-missions while it waits for this key
        -- (deadlock 2026-11-26 15:23:23 with a seat acquisition).
        IF NOT pg_try_advisory_xact_lock(hashtext('table_cap'), hashtext(p_user_id::text)) THEN
          RAISE EXCEPTION 'TOURNAMENT_PURCHASE_PLAYER_BUSY: retry this same purchase request'
            USING ERRCODE='55P03';
        END IF;
        IF NOT pg_try_advisory_xact_lock(hashtextextended('daily-missions-user:' || p_user_id::text, 0)) THEN
          RAISE EXCEPTION 'TOURNAMENT_PURCHASE_PLAYER_BUSY: retry this same purchase request'
            USING ERRCODE='55P03';
        END IF;
        IF public.fn_ca_tournament_unit_cents(p_tournament_id)=100 THEN
          -- Its existing custody-add later needs this strongest wallet mode.
          -- Admit it now or refuse before any held KEY SHARE can queue an upgrade.
          PERFORM 1 FROM public.profiles p WHERE p.id=p_user_id FOR UPDATE NOWAIT; -- @lifecycle-exclusive-lock: the same player lock as before this file, and it never waits
        ELSE
          PERFORM 1 FROM public.profiles p WHERE p.id=p_user_id FOR NO KEY UPDATE NOWAIT;
        END IF;
      END IF;
    END IF;
    -- Only lock the historical bust table when the player STILL occupies a
    -- live zero-stack chair in this tournament (legacy pod zero-seat). Seatless
    -- busts (left_at IS NOT NULL) choose a fresh table after funding, so
    -- locking the departed table blocked its next hand retention/commit.
    SELECT s.table_id INTO v_table_id
      FROM public.table_seats s
      JOIN public.tables tb ON tb.id=s.table_id
     WHERE tb.tournament_id=p_tournament_id
       AND s.user_id=p_user_id
       AND s.left_at IS NULL
     ORDER BY (s.id=v_candidate_peek.seat_id) DESC, s.id
     LIMIT 1;
    v_gate:=public.fn_ca_lock_tournament_rebuy_acquisition(
      p_tournament_id,v_table_id,p_user_id);
    IF COALESCE((v_gate->>'ok')::boolean,false) IS NOT TRUE THEN
      RAISE EXCEPTION 'tournament rebuy root refused: %',
        COALESCE(v_gate->>'reason','unknown') USING ERRCODE='55000';
    END IF;
    IF v_table_id IS NOT NULL THEN
      PERFORM pg_advisory_xact_lock(
        hashtextextended('atomic-table:'||v_table_id::text,0));
    END IF;
    SELECT * INTO v_t FROM public.tournaments t
     WHERE t.id=p_tournament_id;
    IF COALESCE(v_t.prize_pool_finalized,false)
       OR upper(COALESCE(v_t.status::text,''))<>'RUNNING' THEN
      RAISE EXCEPTION 'Tournament is not accepting rebuys or re-entries'
        USING ERRCODE='55000';
    END IF;
    v_rebuy_window:=public.fn_ca_tournament_rebuy_window(p_tournament_id);
    IF COALESCE((v_rebuy_window->>'open')::boolean,false) IS NOT TRUE THEN
      RAISE EXCEPTION 'Rebuy period is closed: %',
        COALESCE(v_rebuy_window->>'reason','unknown') USING ERRCODE='55000';
    END IF;

    SELECT * INTO v_player FROM public.tournament_players tp
     WHERE tp.tournament_id=p_tournament_id AND tp.user_id=p_user_id
     FOR UPDATE;
    IF NOT FOUND OR v_player.status::text NOT IN ('playing','eliminated')
       OR COALESCE(v_player.chips,0)>0 OR COALESCE(v_player.prize,0)>0 THEN
      RAISE EXCEPTION 'Only the exact unpaid zero-stack entry may rebuy'
        USING ERRCODE='55000';
    END IF;

    PERFORM c.id FROM public.tournament_knockout_candidates c
     WHERE c.tournament_id=p_tournament_id
       AND c.eliminated_user_id=p_user_id
     ORDER BY c.hand_number,c.id FOR UPDATE;
    SELECT count(*) FILTER (WHERE c.state='pending')::integer
      INTO v_pending_count
      FROM public.tournament_knockout_candidates c
     WHERE c.tournament_id=p_tournament_id
       AND c.eliminated_user_id=p_user_id;
    SELECT * INTO v_candidate
      FROM public.tournament_knockout_candidates c
     WHERE c.id=public.fn_ca_latest_committed_knockout_candidate(
       p_tournament_id,p_user_id);
    IF v_candidate.id IS DISTINCT FROM v_candidate_peek.id
       OR v_candidate.state NOT IN ('pending','eliminated')
       OR (v_candidate.state='pending' AND
           (v_pending_count<>1 OR v_player.status::text<>'playing'))
       OR (v_candidate.state='eliminated' AND
           (v_pending_count<>0 OR v_player.status::text<>'eliminated'))
       OR EXISTS (
         SELECT 1 FROM public.tournament_knockout_candidates prior
          WHERE prior.tournament_id=p_tournament_id
            AND prior.eliminated_user_id=p_user_id
            AND (prior.hand_number,prior.id)<
                (v_candidate.hand_number,v_candidate.id)
            AND prior.state<>'rebought') THEN
      RAISE EXCEPTION 'UNRESOLVED_KNOCKOUT_GENERATION_CHAIN'
        USING ERRCODE='P0404';
    END IF;
    IF v_candidate.state='pending'
       -- 20261227061845: an unrecorded bust is still this player's to
       -- answer; the event's own rebuy window above is the limit.
       AND v_candidate.rebuy_prompt_until IS NULL THEN
      RAISE EXCEPTION 'Rebuy or re-entry decision window has closed'
        USING ERRCODE='55000';
    END IF;
    IF COALESCE(v_t.is_bounty,false) OR COALESCE(v_t.is_pko,false)
       OR COALESCE(v_t.is_mystery_bounty,false) THEN
      -- THE SETTLE NEVER WAITS IN A CYCLE (20261119013430). Below the 1 s
      -- deadlock_timeout, a wait that could close a cycle aborts this
      -- idempotent purchase, never a hand, and the caller retries it.
      v_settle_lock_timeout:=current_setting('lock_timeout');
      PERFORM set_config('lock_timeout','500ms',true);
      BEGIN
        v_bounty_settlement:=
          public.fn_ca_settle_bounty_rebuy_generation_v1(
            p_tournament_id,p_user_id,v_candidate.id);
      EXCEPTION WHEN lock_not_available THEN
        RAISE EXCEPTION 'TOURNAMENT_PURCHASE_PLAYER_BUSY: retry this same purchase request'
          USING ERRCODE='55P03',
                DETAIL='the prior bounty generation waited over 500 ms for a lock';
      END;
      PERFORM set_config('lock_timeout',v_settle_lock_timeout,true);
      -- A MYSTERY REBUY BEFORE THE MONEY HAS NO HEAD TO SETTLE (2026-10-24):
      -- only that exact answer, on a mystery event, may stand in for an
      -- obligation. Every other answer still needs a settled, marked one.
      v_no_bounty_head:=
        COALESCE(v_t.is_mystery_bounty,false)
        AND COALESCE(v_bounty_settlement->>'no_bounty_head','false')='true'
        AND v_bounty_settlement->>'mode'='mystery_pre'
        AND COALESCE(v_bounty_settlement->>'obligation_id','')='';
      BEGIN
        v_bounty_obligation_id:=
          (v_bounty_settlement->>'obligation_id')::uuid;
      EXCEPTION WHEN OTHERS THEN
        RAISE EXCEPTION 'Bounty settlement returned no exact generation id'
          USING ERRCODE='P0404';
      END;
      IF COALESCE((v_bounty_settlement->>'ok')::boolean,false) IS NOT TRUE
         OR COALESCE(v_bounty_settlement->>'marker_verified','false')<>'true'
         OR COALESCE(v_bounty_settlement->>'old_head_cleared','false')<>'true'
         OR NOT v_no_bounty_head AND NOT EXISTS (
           SELECT 1 FROM public.tournament_bounty_obligations o
            WHERE o.id=v_bounty_obligation_id
              AND o.tournament_id=p_tournament_id
              AND o.eliminated_user_id=p_user_id
              AND o.hand_number=v_candidate.hand_number
              AND o.hand_id=v_candidate.hand_id
              AND o.state='settled'
              AND public.fn_bounty_obligation_has_complete_marker(o.id)) THEN
        RAISE EXCEPTION
          'Bounty Settlement Pending - Rebuy Or Re-Entry Cannot Replace This Entry Generation Yet'
          USING ERRCODE='55000';
      END IF;
    END IF;
    IF EXISTS (
      SELECT 1 FROM public.tournament_obligations o
       WHERE o.tournament_id=p_tournament_id AND o.user_id=p_user_id
         AND o.kind='bubble_protection' AND o.amount_paid=o.amount_owed
         AND o.amount_paid>0 AND o.settled_at IS NOT NULL) THEN
      RAISE EXCEPTION
        'Bubble Protection Already Paid - This Result Cannot Be Resurrected'
        USING ERRCODE='55000';
    END IF;

    PERFORM s.id
      FROM public.table_seats s JOIN public.tables tb ON tb.id=s.table_id
     WHERE tb.tournament_id=p_tournament_id AND s.user_id=p_user_id
       AND s.left_at IS NULL
     ORDER BY s.id FOR UPDATE OF s; -- @lifecycle-exclusive-lock: the same seat lock as before this file
    SELECT count(*)::integer INTO v_live_count
      FROM public.table_seats s JOIN public.tables tb ON tb.id=s.table_id
     WHERE tb.tournament_id=p_tournament_id AND s.user_id=p_user_id
       AND s.left_at IS NULL;
    IF v_live_count>1 THEN
      RAISE EXCEPTION 'tournament rebuy found multiple live seats'
        USING ERRCODE='P0404';
    ELSIF v_live_count=1 THEN
      IF v_table_id IS NULL THEN
        RAISE EXCEPTION 'TOURNAMENT_PURCHASE_PLAYER_BUSY: retry this same purchase request'
          USING ERRCODE='55P03';
      END IF;
      SELECT s.* INTO v_live
        FROM public.table_seats s JOIN public.tables tb ON tb.id=s.table_id
       WHERE tb.tournament_id=p_tournament_id AND s.user_id=p_user_id
         AND s.left_at IS NULL FOR UPDATE OF s; -- @lifecycle-exclusive-lock: the same seat lock as before this file
      IF v_live.id IS DISTINCT FROM v_candidate.seat_id
         OR v_live.table_id IS DISTINCT FROM v_candidate.table_id
         OR v_live.joined_at IS DISTINCT FROM v_candidate.seat_joined_at
         OR COALESCE(v_live.stack,0)<>0 THEN
        RAISE EXCEPTION 'knockout generation has a different live seat'
          USING ERRCODE='P0404';
      END IF;
      v_table_id:=v_live.table_id;
      v_seat_number:=v_live.seat_number;
    END IF;

    IF public.fn_ca_tournament_unit_cents(p_tournament_id)=1 THEN PERFORM public.fn_ca_promo_retire_busted_entry(p_tournament_id,p_user_id,v_candidate.id,v_effective_token); END IF;
    v_promo_generation_prior:=current_setting('app.ca_promo_profit_admission',true);
    IF public.fn_ca_tournament_unit_cents(p_tournament_id)=1 AND EXISTS(SELECT 1 FROM public.ca_promo_play_through_settings WHERE id AND enforced_from IS NOT NULL) THEN
      PERFORM set_config('app.ca_promo_profit_admission',public.fn_ca_promo_profit_admission_context(p_tournament_id,p_user_id,v_candidate.id,v_effective_token),true);
    ELSE PERFORM set_config('app.ca_promo_profit_admission','',true);END IF;
    v_response:=public.fn_ca_process_tournament_chip_purchase_money_v1(
      p_tournament_id,p_user_id,v_type,p_cost,p_chips,v_t.current_level,
      v_effective_token);
    IF COALESCE((v_response->>'success')::boolean,false) AND NULLIF(current_setting('app.ca_promo_profit_admission',true),'') IS NOT NULL THEN
      PERFORM public.fn_ca_promo_profit_apply_generation((current_setting('app.ca_promo_profit_admission',true)::jsonb->>'registration_id')::uuid,current_setting('app.ca_promo_profit_admission',true)::jsonb);
    END IF;
    PERFORM set_config('app.ca_promo_profit_admission',COALESCE(v_promo_generation_prior,''),true);
    IF COALESCE((v_response->>'success')::boolean,false) IS NOT TRUE
       OR COALESCE((v_response->>'idempotent')::boolean,false) THEN
      RAISE EXCEPTION 'tournament rebuy money core did not commit a new purchase'
        USING ERRCODE='P0404';
    END IF;

    -- A seatless eliminated entry is not counted as active capacity until the
    -- money core promotes it. Choose the chair only after that in-transaction
    -- promotion; any capacity/assignment failure below aborts the debit and
    -- every pool leg with it, so a purchase can never commit seatless.
    IF v_live_count=0 THEN
      v_choice:=public.fn_ca_choose_tournament_seat_locked(
        p_tournament_id,p_user_id,v_candidate.table_id,
        (SELECT s.seat_number FROM public.table_seats s
          WHERE s.id=v_candidate.seat_id));
      v_table_id:=(v_choice->>'table_id')::uuid;
      v_seat_number:=(v_choice->>'seat_number')::integer;
    END IF;

    UPDATE public.tournament_knockout_candidates c
       SET state='rebought',resolved_at=clock_timestamp()
     WHERE c.id=v_candidate.id AND c.state=v_candidate.state
       AND c.state IN ('pending','eliminated');
    GET DIAGNOSTICS v_rows=ROW_COUNT;
    IF v_rows<>1 THEN
      RAISE EXCEPTION 'exact knockout generation did not close with its purchase'
        USING ERRCODE='55000';
    END IF;
    UPDATE public.tournament_players tp
       SET rebuy_prompt_until=NULL
     WHERE tp.tournament_id=p_tournament_id AND tp.user_id=p_user_id;

    -- An old-pod zero seat can still be live during the rolling window. The
    -- money core fills that locked chair; advancing joined_at begins the new
    -- paid entry generation so a later same-chair bust has a new identity. A
    -- new paid generation is also playable state: clear only lifecycle flags
    -- owned by the expired generation while preserving this player's persisted
    -- time bank and auto-rebuy preference. Naming user_id deliberately reruns
    -- the canonical horse and club stamp triggers for the same occupant.
    IF v_live_count=1 THEN
      v_expected_club_id:=public.fn_seat_club_for_user(
        p_user_id,v_live.table_id,v_player.club_id);
      SELECT CASE WHEN COALESCE(p.is_horse,false) THEN p.id ELSE NULL END
        INTO v_expected_horse_id
        FROM public.profiles p
       WHERE p.id=p_user_id;
      UPDATE public.table_seats s
         SET user_id=p_user_id,player_id=NULL,member_id=NULL,
             joined_at=clock_timestamp(),status='active',
             is_sitting_out=false,is_away=false,leave_pending=false,
             sit_out_at=NULL,scheduled_leave_hands=NULL,
             horse_id=v_expected_horse_id,club_id=v_expected_club_id,
             entry_hold=NULL,entry_post_agreed=false
       WHERE s.id=v_live.id AND s.left_at IS NULL
         AND s.user_id=p_user_id
         AND s.joined_at=v_candidate.seat_joined_at;
      GET DIAGNOSTICS v_rows=ROW_COUNT;
      IF v_rows<>1 THEN
        RAISE EXCEPTION 'rebuy could not advance the live seat generation'
          USING ERRCODE='55000';
      END IF;
    END IF;

    v_assignment:=public.fn_ca_assign_tournament_player_seat_locked(
      p_tournament_id,p_user_id,v_table_id,v_seat_number);
    IF COALESCE((v_assignment->>'ok')::boolean,false) IS NOT TRUE THEN
      RAISE EXCEPTION 'paid rebuy could not commit its chosen seat: %',
        COALESCE(v_assignment->>'reason','unknown') USING ERRCODE='55000';
    END IF;

    PERFORM s.id
      FROM public.table_seats s JOIN public.tables tb ON tb.id=s.table_id
     WHERE tb.tournament_id=p_tournament_id AND s.user_id=p_user_id
       AND s.left_at IS NULL
     ORDER BY s.id FOR UPDATE OF s; -- @lifecycle-exclusive-lock: the same seat lock as before this file
    SELECT count(*)::integer INTO v_live_count
      FROM public.table_seats s JOIN public.tables tb ON tb.id=s.table_id
     WHERE tb.tournament_id=p_tournament_id AND s.user_id=p_user_id
       AND s.left_at IS NULL;
    SELECT s.* INTO v_final_seat
      FROM public.table_seats s JOIN public.tables tb ON tb.id=s.table_id
     WHERE tb.tournament_id=p_tournament_id AND s.user_id=p_user_id
       AND s.left_at IS NULL;
    SELECT * INTO v_player FROM public.tournament_players tp
     WHERE tp.tournament_id=p_tournament_id AND tp.user_id=p_user_id;
    v_expected_club_id:=public.fn_seat_club_for_user(
      p_user_id,v_final_seat.table_id,v_player.club_id);
    SELECT CASE WHEN COALESCE(p.is_horse,false) THEN p.id ELSE NULL END
      INTO v_expected_horse_id
      FROM public.profiles p
     WHERE p.id=p_user_id;
    IF v_live_count<>1 OR v_final_seat.id IS NULL
       OR v_final_seat.stack IS NULL OR v_final_seat.stack<=0
       OR v_final_seat.stack<>trunc(v_final_seat.stack)
       OR v_final_seat.stack IS DISTINCT FROM v_player.chips::numeric
       OR v_final_seat.status::text<>'active'
       OR COALESCE(v_final_seat.is_sitting_out,false)
       OR COALESCE(v_final_seat.is_away,false)
       OR COALESCE(v_final_seat.leave_pending,false)
       OR v_final_seat.sit_out_at IS NOT NULL
       OR v_final_seat.scheduled_leave_hands IS NOT NULL
       OR v_final_seat.entry_hold IS NOT NULL
       OR v_final_seat.entry_post_agreed
       OR v_final_seat.player_id IS NOT NULL
       OR v_final_seat.member_id IS NOT NULL
       OR v_final_seat.horse_id IS DISTINCT FROM v_expected_horse_id
       OR v_final_seat.club_id IS DISTINCT FROM v_expected_club_id
       OR v_player.status::text<>'playing'
       OR v_player.table_id IS DISTINCT FROM v_final_seat.table_id
       OR v_player.seat_number IS DISTINCT FROM v_final_seat.seat_number
       OR ((COALESCE(v_t.is_bounty,false) OR COALESCE(v_t.is_pko,false)
            OR COALESCE(v_t.is_mystery_bounty,false)) AND (
         (v_bounty_obligation_id IS NULL AND NOT v_no_bounty_head)
         OR round(COALESCE(v_player.current_bounty,0),2) IS DISTINCT FROM
              round(COALESCE((v_response->>'bounty_head_funded')::numeric,0),2)
         OR NOT v_no_bounty_head AND NOT EXISTS (
           SELECT 1 FROM public.tournament_bounty_obligations o
            WHERE o.id=v_bounty_obligation_id AND o.state='settled'
              AND public.fn_bounty_obligation_has_complete_marker(o.id))))
       OR NOT EXISTS (
         SELECT 1 FROM public.tournament_knockout_candidates c
          WHERE c.id=v_candidate.id AND c.state='rebought')
       OR EXISTS (
         SELECT 1 FROM public.tournament_knockout_candidates c
          WHERE c.tournament_id=p_tournament_id
            AND c.eliminated_user_id=p_user_id AND c.state='pending')
       OR NOT EXISTS (
         SELECT 1 FROM public.tables tb
          WHERE tb.id=v_final_seat.table_id
            AND tb.current_players=(
              SELECT count(*) FROM public.table_seats s
               WHERE s.table_id=tb.id AND s.left_at IS NULL)) THEN
      RAISE EXCEPTION 'atomic rebuy candidate/seat/roster proof is not exact'
        USING ERRCODE='P0404';
    END IF;
    v_wake_id:=public.fn_emit_tournament_manager_wake(p_tournament_id,v_type);
    v_response:=v_response||jsonb_build_object(
      'success',true,'seated',true,'atomic_tournament_chip_purchase','v1',
      'rebuy_type',v_type,'candidate_id',v_candidate.id,
      'candidate_state','rebought','seat_id',v_final_seat.id,
      'table_id',v_final_seat.table_id,
      'seat_number',v_final_seat.seat_number,'stack',v_final_seat.stack,
      'prior_bounty_obligation_id',v_bounty_obligation_id,
      'prior_bounty_marker_verified',
        CASE WHEN v_bounty_obligation_id IS NULL THEN NULL ELSE true END,
      'manager_wake_id',v_wake_id);
  END IF;

  v_recorded:=public.fn_record_entry_purchase_receipt(
    'tournament_chip_purchase',v_receipt_key,v_request,v_response);
  IF v_recorded IS DISTINCT FROM v_response THEN
    RAISE EXCEPTION 'atomic tournament chip-purchase receipt changed at commit'
      USING ERRCODE='P0404';
  END IF;
  PERFORM set_config(
    'app.money_path',COALESCE(v_previous_money_path,''),true);
  -- Enqueued in the purchase transaction: rollback publishes nothing.
  -- Receipt replay returns earlier and cannot create a second purchase signal.
  IF v_type='addon' THEN
    PERFORM realtime.send('{}'::jsonb,'purchase_committed',
      'tournament-purchases:'||p_tournament_id::text,true);
  END IF;
  RETURN v_recorded;
EXCEPTION WHEN OTHERS THEN
  PERFORM set_config(
    'app.money_path',COALESCE(v_previous_money_path,''),true);
  RAISE;
END;
$function$;
REVOKE ALL ON FUNCTION public.process_tournament_rebuy(uuid,uuid,text,numeric,numeric,integer,text) FROM PUBLIC, anon;

CREATE OR REPLACE FUNCTION public.fn_ca_process_tournament_chip_purchase_money_v1(p_tournament_id uuid, p_user_id uuid, p_rebuy_type text, p_cost numeric, p_chips numeric, p_current_level integer, p_client_token text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
 SET statement_timeout TO '30s'
AS $function$
DECLARE
  v_original_entitlement uuid; v_original_wallet uuid;
  v_t record;
  v_p record;
  v_unit integer := public.fn_ca_tournament_unit_cents(p_tournament_id);  -- DIAMOND PHASE 8
  v_dia jsonb;                                                              -- DIAMOND PHASE 8
  v_balance numeric;
  v_ratio numeric;
  v_is_bounty boolean;
  v_bounty_head numeric;
  v_base numeric;
  v_fee numeric;
  v_total numeric;
  v_add integer;
  v_new_chips integer;
  v_seat record;
  v_key text;
  v_inserted integer;
  v_cat text;
  v_club uuid;
  v_stack_after numeric;
  v_expected numeric;
  v_fee_ratio numeric;
  v_was_seated boolean:=false;
  v_rows integer;
  v_led_cat text;
  v_led_cp text;
  v_led_ent text;
  v_led_tid text;
  v_pass jsonb;
  v_prev_promo_debit text:=current_setting('app.ca_promo_wallet_debit',true);
BEGIN
  IF NOT (COALESCE(auth.role(),'service_role')='service_role')
     AND (auth.uid() IS NULL OR auth.uid()<>p_user_id) THEN
    RAISE EXCEPTION
      'process_tournament_rebuy: caller may only transact for themselves'
      USING ERRCODE='42501';
  END IF;
  IF p_rebuy_type NOT IN ('rebuy','reentry','addon') THEN
    RAISE EXCEPTION 'Invalid rebuy type: %',p_rebuy_type
      USING ERRCODE='22023';
  END IF;
  IF p_client_token IS NULL OR length(btrim(p_client_token))=0
     OR length(btrim(p_client_token))>128 THEN
    RAISE EXCEPTION 'exact tournament chip-purchase token is required'
      USING ERRCODE='22023';
  END IF;

  IF p_rebuy_type='addon' AND public.fn_ca_addon_pass_is_open(p_tournament_id) THEN
  SELECT id,name,club_id,status,buy_in_amount,buy_in_fee,starting_chips,
         is_rebuy,is_reentry,add_on_available,addon_period_triggered,
         rebuy_cost,rebuy_chips,rebuy_levels,late_reg_levels,max_rebuys,
         max_reentries,addon_cost,addon_chips,addon_levels,current_level,
         prize_pool,is_bounty,is_pko,is_mystery_bounty,bounty_amount
    INTO v_t
    FROM public.tournaments
   WHERE id=p_tournament_id
   FOR KEY SHARE;
  ELSE
  SELECT id,name,club_id,status,buy_in_amount,buy_in_fee,starting_chips,
         is_rebuy,is_reentry,add_on_available,addon_period_triggered,
         rebuy_cost,rebuy_chips,rebuy_levels,late_reg_levels,max_rebuys,
         max_reentries,addon_cost,addon_chips,addon_levels,current_level,
         prize_pool,is_bounty,is_pko,is_mystery_bounty,bounty_amount
    INTO v_t
    FROM public.tournaments
   WHERE id=p_tournament_id
   FOR NO KEY UPDATE;
  END IF;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Tournament not found' USING ERRCODE='P0002';
  END IF;
  IF v_t.status NOT IN ('RUNNING','REGISTERING','ANNOUNCED') THEN
    RAISE EXCEPTION 'Tournament is not accepting chip purchases (status %)',v_t.status;
  END IF;

  SELECT id,chips,status,prize,rebuys,add_on,table_id,club_id
    INTO v_p
    FROM public.tournament_players
   WHERE tournament_id=p_tournament_id AND user_id=p_user_id
   FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Player not registered in this tournament';
  END IF;
  IF v_p.status='eliminated' AND COALESCE(v_p.prize,0)>0 THEN
    RAISE EXCEPTION
      'Finishing Place Already Paid - A Rebuy Cannot Resurrect A Settled Result';
  END IF;
  v_club:=v_p.club_id;
  IF v_club IS NULL THEN
    RAISE EXCEPTION
      'Tournament entry funding club is missing; refusing a substituted wallet'
      USING ERRCODE='P0404';
  END IF;

  v_cat:=CASE WHEN p_rebuy_type='addon' THEN 'addon' ELSE 'rebuy' END;
  v_key:=CASE WHEN p_rebuy_type='addon'
    THEN 'tourney:'||p_tournament_id::text||':addon:'||p_user_id::text
    ELSE 'tourney:'||p_tournament_id::text||':'||p_rebuy_type||':'||
         p_user_id::text||':tok:'||btrim(p_client_token)
  END;

  IF p_rebuy_type='addon' THEN
    PERFORM 1
      FROM public.table_seats s
      JOIN public.tables tb ON tb.id=s.table_id
     WHERE s.user_id=p_user_id AND s.left_at IS NULL
       AND tb.tournament_id=p_tournament_id
     LIMIT 1;
    IF NOT FOUND THEN
      RAISE EXCEPTION
        'No Live Seat For This % - Aborting So No Charge Is Made',p_rebuy_type;
    END IF;
    IF NOT COALESCE(v_t.add_on_available,false) THEN
      RAISE EXCEPTION 'Add-ons are not offered in this tournament';
    END IF;
    IF COALESCE(v_p.add_on,false) THEN
      RAISE EXCEPTION 'Add-on already taken';
    END IF;
    v_base:=COALESCE(NULLIF(v_t.addon_cost,0),v_t.buy_in_amount,0);
    v_add:=COALESCE(NULLIF(v_t.addon_chips,0),v_t.starting_chips,0)::integer;
  ELSE
    IF p_rebuy_type='rebuy' AND NOT COALESCE(v_t.is_rebuy,false) THEN
      RAISE EXCEPTION 'Rebuys are not offered in this tournament';
    END IF;
    IF p_rebuy_type='reentry' AND NOT COALESCE(v_t.is_reentry,false) THEN
      RAISE EXCEPTION 'Re-entries are not offered in this tournament';
    END IF;
    IF p_rebuy_type='rebuy' AND v_t.max_rebuys IS NOT NULL
       AND public.fn_flight_purchase_count(p_tournament_id,p_user_id,'rebuy',COALESCE(v_p.rebuys,0))>=v_t.max_rebuys THEN
      RAISE EXCEPTION 'Rebuy limit reached (% of %)',v_p.rebuys,v_t.max_rebuys;
    END IF;
    IF p_rebuy_type='reentry' AND v_t.max_reentries IS NOT NULL
       AND public.fn_flight_purchase_count(p_tournament_id,p_user_id,'reentry',COALESCE(v_p.rebuys,0))>=v_t.max_reentries THEN
      RAISE EXCEPTION
        'Re-entry limit reached (% of %)',v_p.rebuys,v_t.max_reentries;
    END IF;
    IF p_rebuy_type='rebuy'
       AND COALESCE(v_p.chips,0)>COALESCE(v_t.starting_chips,0) THEN
      RAISE EXCEPTION 'Stack too high for a rebuy';
    END IF;
    /* CONSERVATION (a) 2026-09-11. A re-entry REPLACES the seat stack below
       (stack = v_add) while the roster gains rebuys + 1, so the conservation
       check's expected side gains rebuy_chips at the same moment. Taken while
       the entry still holds chips, that destroys them AND inflates expected.
       A re-entry follows a bust, so the live population for this is zero; it
       is refused rather than left to silently unbalance the event. */
    IF p_rebuy_type='reentry' AND COALESCE(v_p.chips,0)>0 THEN
      RAISE EXCEPTION
        'A Re-Entry Starts A New Stack And This Entry Still Holds % Chips - Aborting So No Charge Is Made',
        v_p.chips
        USING ERRCODE='55000';
    END IF;
    v_base:=COALESCE(NULLIF(v_t.rebuy_cost,0),v_t.buy_in_amount,0);
    v_add:=COALESCE(NULLIF(v_t.rebuy_chips,0),v_t.starting_chips,0)::integer;
  END IF;

  v_fee_ratio:=public.fn_ca_tournament_purchase_fee_ratio(
    v_t.buy_in_amount,v_t.buy_in_fee,v_unit);
  IF public.fn_ca_midway_free_buy_format(p_tournament_id) IS NOT NULL THEN v_fee_ratio:=0; END IF;
  v_ratio:=CASE WHEN p_rebuy_type='addon' THEN 0 ELSE v_fee_ratio END;
  v_total:=round(v_base::numeric);
  v_fee:=CASE WHEN v_ratio>0 AND v_total>0
    THEN public.fn_ca_recovery_fee_cents(
           round(v_total*100)::bigint,v_ratio,
           public.fn_ca_tournament_unit_cents(p_tournament_id))::numeric/100    ELSE 0
  END;
  v_base:=round(v_total-v_fee,2);
  v_is_bounty:=COALESCE(v_t.is_bounty,false)
    OR COALESCE(v_t.is_pko,false)
    OR COALESCE(v_t.is_mystery_bounty,false);
  IF v_is_bounty AND (p_rebuy_type<>'addon'
     OR public.fn_ca_midway_free_buy_format(p_tournament_id)='mystery') THEN
    v_bounty_head:=public.fn_ca_unit_floor_cents(
      round(LEAST(GREATEST(0,round(COALESCE(v_t.bounty_amount,0),2)),
                  v_base)*100)::bigint,
      public.fn_ca_tournament_unit_cents(p_tournament_id))::numeric/100;
    v_base:=v_base-v_bounty_head;
  ELSE
    v_bounty_head:=0;
  END IF;
  IF p_cost IS NOT NULL AND abs(p_cost-v_total)>0.01 THEN
    RAISE EXCEPTION
      'Price mismatch: client quoted %, server computed %',p_cost,v_total
      USING ERRCODE='22023';
  END IF;
  IF v_add<=0 OR v_total<0 OR v_fee<0 OR v_base<0 OR v_bounty_head<0
     OR round(v_base+v_bounty_head+v_fee,2)<>round(v_total,2) THEN
    RAISE EXCEPTION 'Tournament chip-purchase quote does not conserve'
      USING ERRCODE='P0404';
  END IF;

  INSERT INTO public.wallet_credit_idempotency(key,user_id,amount)
  VALUES(v_key,p_user_id,v_total)
  ON CONFLICT(key) DO NOTHING;
  GET DIAGNOSTICS v_inserted=ROW_COUNT;
  IF v_inserted=0 THEN
    RETURN jsonb_build_object(
      'success',true,'idempotent',true,'new_stack',v_p.chips,
      'rebuy_type',p_rebuy_type);
  END IF;

  IF v_unit = 100 THEN
    -- DIAMOND PHASE 8: the purchase reserves settled Diamonds into the entry's
    -- custody row. The chip-wallet debit below is the chip estate's.
    v_dia := public.fn_poker_diamond_tournament_charge(
      p_user_id, p_tournament_id, p_rebuy_type, v_total, v_base, v_bounty_head, v_fee, v_p.id, v_key);
    v_balance := 0;
  ELSE
  PERFORM public.fn_ensure_club_wallet(p_user_id,v_club);
  SELECT chip_balance INTO v_balance
    FROM public.club_members
   WHERE user_id=p_user_id AND club_id=v_club
   FOR UPDATE;
  IF v_balance IS NULL OR v_balance<v_total THEN
    RAISE EXCEPTION 'Insufficient club chips: need %, have %',
      v_total,COALESCE(v_balance,0);
  END IF;

  v_led_cat:=current_setting('app.ledger_category',true);
  v_led_cp:=current_setting('app.ledger_counterparty',true);
  v_led_ent:=current_setting('app.ledger_counterparty_entity',true);
  v_led_tid:=current_setting('app.ledger_tournament',true);
  PERFORM set_config('app.ledger_category',v_cat,true);
  PERFORM set_config('app.ledger_counterparty','prize_liability',true);
  PERFORM set_config(
    'app.ledger_counterparty_entity',p_tournament_id::text,true);
  PERFORM set_config('app.ledger_tournament',p_tournament_id::text,true);
  PERFORM set_config('app.pnl_tournament_entitlement','',true);
  PERFORM set_config('app.ca_promo_wallet_debit',jsonb_build_object('user_id',p_user_id,'club_id',v_club,'amount',v_total,'balance_before',v_balance,'category',v_cat,'tournament_id',p_tournament_id,'operation_key',v_key,'context_token',gen_random_uuid())::text,true);
  UPDATE public.club_members
     SET chip_balance=chip_balance-v_total,updated_at=now()
   WHERE user_id=p_user_id AND club_id=v_club;
  GET DIAGNOSTICS v_rows=ROW_COUNT;
  PERFORM set_config('app.ca_promo_wallet_debit',COALESCE(v_prev_promo_debit,''),true);
  v_original_entitlement:=NULLIF(current_setting('app.pnl_tournament_entitlement',true),'')::uuid;
  IF v_rows<>1 THEN
    RAISE EXCEPTION 'Exact tournament funding wallet changed during debit'
      USING ERRCODE='55000';
  END IF;
  END IF; -- DIAMOND PHASE 8: end of the chip-wallet branch
  PERFORM set_config('app.ledger_category',COALESCE(v_led_cat,''),true);
  PERFORM set_config('app.ledger_counterparty',COALESCE(v_led_cp,''),true);
  PERFORM set_config(
    'app.ledger_counterparty_entity',COALESCE(v_led_ent,''),true);
  PERFORM set_config('app.ledger_tournament',COALESCE(v_led_tid,''),true);

  IF p_rebuy_type='reentry' THEN
    UPDATE public.tournament_players
       SET chips=v_add,status='playing',eliminated_at=NULL,position=NULL,
           rebuys=COALESCE(rebuys,0)+1
     WHERE tournament_id=p_tournament_id AND user_id=p_user_id
     RETURNING chips INTO v_new_chips;
  ELSIF p_rebuy_type='addon' THEN
    UPDATE public.tournament_players
       SET chips=COALESCE(chips,0)+v_add,add_on=true
     WHERE tournament_id=p_tournament_id AND user_id=p_user_id
     RETURNING chips INTO v_new_chips;
  ELSE
    UPDATE public.tournament_players
       SET chips=COALESCE(chips,0)+v_add,status='playing',
           eliminated_at=NULL,position=NULL,
           rebuys=COALESCE(rebuys,0)+1
     WHERE tournament_id=p_tournament_id AND user_id=p_user_id
     RETURNING chips INTO v_new_chips;
  END IF;
  IF v_new_chips IS NULL THEN
    RAISE EXCEPTION 'Locked tournament roster changed during chip grant'
      USING ERRCODE='55000';
  END IF;

  IF v_bounty_head>0 THEN
    UPDATE public.tournament_players
       SET current_bounty=CASE WHEN p_rebuy_type='reentry'
         THEN v_bounty_head
         ELSE COALESCE(current_bounty,0)+v_bounty_head END
     WHERE tournament_id=p_tournament_id AND user_id=p_user_id;
  END IF;

  SELECT s.id,s.stack INTO v_seat
    FROM public.table_seats s
    JOIN public.tables tb ON tb.id=s.table_id
   WHERE s.user_id=p_user_id AND s.left_at IS NULL
     AND tb.tournament_id=p_tournament_id
   ORDER BY (tb.status IS DISTINCT FROM 'closed') DESC,
            s.joined_at DESC NULLS LAST,s.id DESC
   LIMIT 1;
  IF FOUND THEN
    v_was_seated:=true;
    v_expected:=CASE WHEN p_rebuy_type='reentry'
      THEN v_add ELSE COALESCE(v_seat.stack,0)+v_add END;
    /* CONSERVATION (b) 2026-09-11. The roster above has already booked this
       purchase, so the supply this is measured against already contains the
       chips being bought. The felt must land inside it. An event that is
       already over its cap keeps playing; it may not get further over.
       See ca_drift_incidents 8b8fe26c and this migration's header. */
    PERFORM public.fn_ca_assert_tournament_chip_grant(
      p_tournament_id,p_user_id,v_seat.id,v_expected,
      'tournament '||p_rebuy_type);
    UPDATE public.table_seats
       SET stack=CASE WHEN p_rebuy_type='reentry'
         THEN v_add ELSE COALESCE(stack,0)+v_add END
     WHERE id=v_seat.id
     RETURNING stack INTO v_stack_after;
    IF v_stack_after IS NULL OR v_stack_after<>v_expected THEN
      RAISE EXCEPTION
        'Chip Grant Did Not Land: % Expected Stack %, Seat % Holds % - Aborting So No Charge Is Made',
        p_rebuy_type,v_expected,v_seat.id,v_stack_after;
    END IF;
    UPDATE public.tournament_players
       SET chips=(SELECT stack FROM public.table_seats WHERE id=v_seat.id)::integer
     WHERE tournament_id=p_tournament_id AND user_id=p_user_id
     RETURNING chips INTO v_new_chips;
  ELSIF p_rebuy_type='addon' THEN
    RAISE EXCEPTION
      'Seat Disappeared During % - Aborting So No Charge Is Made',p_rebuy_type;
  END IF;

  -- ONE ADD-ON PASS, ONE POOL WRITE. Inside a pass the event row is already locked to its commit, so the pass sums the
  -- pool here and writes it once at its end, in this same transaction. The sum lives in a transaction-local setting: a
  -- purchase that fails takes its own part back out with its subtransaction.
  v_pass:=NULLIF(current_setting('ca.addon_pass_pool',true),'')::jsonb;
  IF p_rebuy_type='addon' AND v_fee=0 AND v_pass->>'event'=p_tournament_id::text
     AND v_pass->>'txid'=txid_current()::text THEN
    PERFORM set_config('ca.addon_pass_pool',(v_pass||jsonb_build_object(
      'prize',(v_pass->>'prize')::numeric+v_base,
      'bounty',(v_pass->>'bounty')::numeric+v_bounty_head,
      'purchases',(v_pass->>'purchases')::integer+1))::text,true);
  ELSE
    UPDATE public.tournaments
       SET prize_pool=COALESCE(prize_pool,0)+v_base,
           bounty_pool=COALESCE(bounty_pool,0)+v_bounty_head
     WHERE id=p_tournament_id;
    GET DIAGNOSTICS v_rows=ROW_COUNT;
    IF v_rows<>1 THEN
      RAISE EXCEPTION 'Tournament vanished during chip-purchase pool booking'
        USING ERRCODE='55000';
    END IF;
  END IF;

  IF v_fee>0 AND v_t.club_id IS NOT NULL AND v_unit = 100 THEN
    -- DIAMOND PHASE 8: the fee stays in custody until the event settles.
    UPDATE public.tournaments
       SET total_rake=COALESCE(total_rake,0)+v_fee
     WHERE id=p_tournament_id;
  ELSIF v_fee>0 AND v_t.club_id IS NOT NULL THEN
    INSERT INTO public.rake_records(
      hand_id,table_id,club_id,rake_amount,pot_size,num_players,
      bbj_contribution,is_tournament,tournament_id,source,metadata)
    VALUES(
      NULL,NULL,v_t.club_id,v_fee,v_fee,1,0,true,p_tournament_id,
      'process_tournament_rebuy',jsonb_build_object(
        'kind','tournament_'||p_rebuy_type||'_fee','user_id',p_user_id,
        'entry_club_id',v_club));
    UPDATE public.tournaments
       SET total_rake=COALESCE(total_rake,0)+v_fee
     WHERE id=p_tournament_id;
  END IF;

  IF v_unit = 1 THEN -- DIAMOND PHASE 8: wallet_transactions is the chip receipt
  INSERT INTO public.wallet_transactions(
    user_id,wallet_type,type,amount,category,description,
    related_entity_id,balance_after)
  VALUES(
    p_user_id,'PLAYER','debit',v_total,v_cat,
    'Tournament '||p_rebuy_type||': '||COALESCE(v_t.name,'tournament')||
      ' ('||v_base||' prize + '||v_bounty_head||' bounty + '||v_fee||
      ' fee) [club wallet]',
    p_tournament_id,v_balance-v_total) RETURNING id INTO v_original_wallet;
  END IF; -- DIAMOND PHASE 8

  PERFORM public.fn_ca_record_tournament_participant_funding(v_p.id,p_rebuy_type,v_key,
    v_total,CASE WHEN v_unit=100 THEN 'diamonds' ELSE 'chips' END,
    v_original_entitlement,v_original_wallet,v_dia);

  RETURN jsonb_build_object(
    'success',true,'new_stack',v_new_chips,'rebuy_type',p_rebuy_type,
    'chips_added',v_add,'cost',v_total,'fee',v_fee,'seated',v_was_seated,
    'bounty_head_funded',v_bounty_head);
END;
$function$;
REVOKE ALL ON FUNCTION public.fn_ca_process_tournament_chip_purchase_money_v1(uuid,uuid,text,numeric,numeric,integer,text) FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public.fn_ca_escrow_on_wallet_tx()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_cat text := lower(COALESCE(NEW.category,''));
  v_amt numeric := round(COALESCE(NEW.amount,0),2);
  v_bounty numeric;
  v_split record;
  v_ent_count bigint;
  v_ent_amount numeric;
  v_wallet_count bigint;
  v_wallet_amount numeric;
  v_exact_token uuid := NULLIF(
    current_setting('app.ca_exact_refund_token',true),'')::uuid;
  v_authorization public.tournament_refund_authorizations%ROWTYPE;
  v_rows integer;
  v_credit_ledger_id uuid;
BEGIN
  IF NEW.related_entity_id IS NULL OR v_amt = 0 THEN RETURN NULL; END IF;
  IF NEW.type = 'debit' AND v_cat IN ('tournament_buyin','rebuy','addon') THEN
    SELECT * INTO v_split FROM public.fn_ca_tournament_charge_split(
      NEW.related_entity_id,v_cat,v_amt);
    SELECT count(*),round(COALESCE(sum(e.gross),0),2)
      INTO v_ent_count,v_ent_amount
      FROM public.tournament_refund_entitlements e
     WHERE e.tournament_id=NEW.related_entity_id AND e.user_id=NEW.user_id
       AND e.entitlement_kind='wallet_charge'
       AND e.charge_category=v_cat;
    SELECT count(*),round(COALESCE(sum(w.amount),0),2)
      INTO v_wallet_count,v_wallet_amount
      FROM public.wallet_transactions w
     WHERE w.related_entity_id=NEW.related_entity_id AND w.user_id=NEW.user_id
       AND w.type='debit' AND lower(w.category)=v_cat;
    IF v_ent_count IS DISTINCT FROM v_wallet_count
       OR v_ent_amount IS DISTINCT FROM v_wallet_amount THEN
      RAISE EXCEPTION
        'tournament wallet debit has no exact immutable charge entitlement'
        USING ERRCODE = 'P0404';
    END IF;
    v_bounty := v_split.refund_bounty;
    IF v_cat='addon' AND public.fn_ca_addon_pass_collect(NEW.related_entity_id,'escrow_gross',v_amt) THEN
      PERFORM public.fn_ca_addon_pass_collect(NEW.related_entity_id,'escrow_bounty',v_bounty);
    ELSE
      PERFORM public.fn_ca_escrow_apply(
        NEW.related_entity_id,v_cat,p_gross_in => v_amt,p_bounty_in => v_bounty);
    END IF;
  ELSIF NEW.type = 'credit' AND v_cat = 'prize' THEN
    PERFORM public.fn_ca_escrow_apply(
      NEW.related_entity_id,'prize',p_prize_out => v_amt);
  ELSIF NEW.type = 'debit' AND v_cat IN ('prize','prize_reversal') THEN
    PERFORM public.fn_ca_escrow_apply(
      NEW.related_entity_id,'prize reversal',p_prize_out => -v_amt);
  ELSIF NEW.type = 'credit' AND v_cat = 'bounty' THEN
    PERFORM public.fn_ca_escrow_apply(
      NEW.related_entity_id,'bounty',p_bounty_out => v_amt);
  ELSIF NEW.type = 'credit' AND v_cat IN ('refund','tournament_refund') THEN
    IF v_exact_token IS NULL THEN
      RAISE EXCEPTION
        'tournament refund credits require the one-use exact refund authority'
        USING ERRCODE = '42501';
    ELSE
      SELECT * INTO v_authorization
        FROM public.tournament_refund_authorizations a
       WHERE a.token = v_exact_token FOR UPDATE;
      IF v_authorization.token IS NULL
         OR v_authorization.tournament_id IS DISTINCT FROM NEW.related_entity_id
         OR v_authorization.user_id IS DISTINCT FROM NEW.user_id
         OR v_authorization.amount_paid_now IS DISTINCT FROM v_amt
         OR v_authorization.description IS DISTINCT FROM NEW.description
         OR NOT EXISTS (
           SELECT 1 FROM public.tournament_refund_entitlements e
            WHERE e.id=v_authorization.entitlement_id
              AND e.tournament_id=NEW.related_entity_id
              AND e.user_id=NEW.user_id
              AND e.refund_wallet_club_id=
                    v_authorization.source_wallet_club_id
              AND e.gross=v_authorization.amount_paid_now
              AND e.refund_prize=v_authorization.refund_prize
              AND e.refund_bounty=v_authorization.refund_bounty
              AND e.refund_fee=v_authorization.refund_fee)
         OR NOT EXISTS (
           SELECT 1 FROM public.tournament_obligations o
            WHERE o.id = v_authorization.obligation_id
              AND o.tournament_id = NEW.related_entity_id
              AND o.kind = 'refund' AND o.place IS NULL
              AND o.user_id = NEW.user_id
              AND o.amount_paid IS NOT DISTINCT FROM
                    v_authorization.amount_paid_before)
         OR NOT EXISTS (
           SELECT 1 FROM public.wallet_credit_idempotency k
            WHERE k.key = v_authorization.idempotency_key
              AND k.user_id = NEW.user_id AND k.amount = v_amt) THEN
        RAISE EXCEPTION 'wallet refund has no exact authorized component tranche'
          USING ERRCODE = 'P0404';
      END IF;
      DELETE FROM public.tournament_refund_authorizations a
       WHERE a.token = v_exact_token;
      GET DIAGNOSTICS v_rows = ROW_COUNT;
      IF v_rows <> 1 THEN
        RAISE EXCEPTION 'exact refund authorization was not consumed once'
          USING ERRCODE = '55000';
      END IF;
      SELECT count(*),min(l.id::text)::uuid
        INTO v_rows,v_credit_ledger_id
        FROM public.chip_ledger l
       WHERE l.idempotency_key = v_authorization.idempotency_key
         AND l.tournament_id = NEW.related_entity_id
         AND l.club_id = v_authorization.source_wallet_club_id
         AND l.category = 'refund'
         AND l.from_type = 'prize_liability'
         AND l.from_entity_id = NEW.related_entity_id
         AND l.to_type = 'player_wallet'
         AND l.to_entity_id = NEW.user_id
         AND l.amount = v_amt;
      IF v_rows <> 1 OR v_credit_ledger_id IS NULL THEN
        RAISE EXCEPTION
          'wallet refund has no single exact source-club journal credit'
          USING ERRCODE = 'P0404';
      END IF;
      INSERT INTO public.tournament_refund_tranches(
        wallet_transaction_id,idempotency_key,tournament_id,obligation_id,user_id,
        source_wallet_club_id,entitlement_id,credit_ledger_id,
        amount_paid_before,amount_paid_now,refund_prize,refund_bounty,refund_fee,
        source,description,created_at)
      VALUES(
        NEW.id,v_authorization.idempotency_key,NEW.related_entity_id,
        v_authorization.obligation_id,NEW.user_id,
        v_authorization.source_wallet_club_id,
        v_authorization.entitlement_id,v_credit_ledger_id,
        v_authorization.amount_paid_before,v_amt,
        v_authorization.refund_prize,v_authorization.refund_bounty,
        v_authorization.refund_fee,v_authorization.source,
        NEW.description,transaction_timestamp());
      PERFORM public.fn_ca_escrow_apply_exact_refund(
        NEW.related_entity_id,'authorized exact refund',
        v_authorization.refund_prize,v_authorization.refund_bounty,
        v_authorization.refund_fee);
    END IF;
  END IF;
  RETURN NULL;
END;
$function$;
REVOKE ALL ON FUNCTION public.fn_ca_escrow_on_wallet_tx() FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.trg_ca_reporting_wallet_insert()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_club uuid; v_union uuid; v_table_club uuid; v_is_tournament_table boolean; v_day date;
  v_cash numeric:=0; v_tournament numeric:=0; r record; v_table_row_club uuid;
BEGIN
  -- 2026-09-04: a table add-on (top-up), a rebuy and a refund move cash-table
  -- money too, and a tournament add-on, rebuy, refund or prize reversal moves
  -- tournament money; this knew buy-in, cash-out, tournament buy-in, prize
  -- and bounty alone. A row with a table is cash; a row with a tournament and
  -- no table is tournament. The sign is the row's own type, never its name.
  IF NOT ((NEW.category IN('buyin','cashout','addon','rebuy','refund') AND NEW.table_id IS NOT NULL)
    OR (NEW.category IN('tournament_buyin','prize','bounty','addon','rebuy','refund','prize_reversal')
        AND NEW.related_entity_id IS NOT NULL AND NEW.table_id IS NULL))
    THEN RETURN NULL; END IF;
  /* SHARED, not exclusive (20260906152215). The exclusive form serialised
     every chip movement on the platform behind one lock and held it to
     commit: 2,731 waits over a second in one day, 2,916 statement timeouts,
     and the deadlock cycles that failed prize credits. Shared holders never
     block each other; only the range rebuilds take the exclusive lock, and
     they still wait for every in-flight trigger before they delete a day. */
  PERFORM pg_advisory_xact_lock_shared(918273645);
  v_day:=(NEW.created_at AT TIME ZONE 'UTC')::date;
  IF NEW.table_id IS NOT NULL THEN
    SELECT t.union_id,t.club_id,(t.tournament_id IS NOT NULL)
      INTO v_union,v_table_club,v_is_tournament_table
      FROM public.tables t WHERE t.id=NEW.table_id;
    IF v_is_tournament_table THEN RETURN NULL; END IF;
    /* 20261017204111: the club the chips moved through - this row's own
       ledger leg, else the seat at THIS table - and only then the
       union-scoped last resort (a standalone table's own club). */
    v_club:=COALESCE(
      public.fn_ca_ledger_leg_club(NEW.user_id,NEW.amount,NEW.type,NEW.created_at,NEW.table_id),
      public.fn_ca_cash_table_reporting_club(v_union,v_table_club,NEW.user_id,NEW.table_id));
    v_cash:=CASE WHEN NEW.type='credit' THEN NEW.amount
                 WHEN NEW.type='debit' THEN -NEW.amount ELSE 0 END;
    IF v_club IS NOT NULL AND public.fn_ca_launch_reporting_wallet_accepts(v_club,NEW.created_at,NEW.category,NULL,NEW.user_id) THEN
      INSERT INTO public.ca_club_player_daily AS d
        (club_id,user_id,stat_date,cash_net,tournament_net,updated_at)
      VALUES(v_club,NEW.user_id,v_day,v_cash,0,now())
      ON CONFLICT(club_id,user_id,stat_date) DO UPDATE
       SET cash_net=d.cash_net+EXCLUDED.cash_net,updated_at=now();
    END IF;
    /* 2026-10-15: the live writer for the Club Data cash table rows. Same
       club as the player rollup above (20261017204111). Its
       own block, so a failure here never costs the player rollup above. */
    BEGIN
      v_table_row_club := COALESCE(v_club, v_table_club);
      IF v_table_row_club IS NOT NULL
         AND public.fn_ca_launch_reporting_wallet_accepts(v_table_row_club,NEW.created_at,NEW.category,NULL,NEW.user_id) THEN
        INSERT INTO public.club_table_daily AS d
          (club_id,table_id,stat_date,union_id,rake,hands,players,buyins,cashouts,net,source_rows,updated_at)
        VALUES(v_table_row_club,NEW.table_id,v_day,v_union,0,0,0,
               CASE WHEN NEW.type='debit' THEN NEW.amount ELSE 0 END,
               CASE WHEN NEW.type='credit' THEN NEW.amount ELSE 0 END,
               v_cash,0,now())
        ON CONFLICT(club_id,table_id,stat_date) DO UPDATE
         SET buyins=d.buyins+EXCLUDED.buyins,
             cashouts=d.cashouts+EXCLUDED.cashouts,
             net=d.net+EXCLUDED.net,
             union_id=COALESCE(d.union_id,EXCLUDED.union_id),
             updated_at=now();
      END IF;
    EXCEPTION WHEN OTHERS THEN /* A CONCURRENCY REFUSAL REFUSES ITS MONEY TOO (20261123072817) */ IF smarter_private.bank_refusal_is_transient(SQLSTATE) THEN RAISE; END IF;
      RAISE WARNING 'Club Data cash table rollup failed for tx %: %',NEW.id,SQLERRM;
    END;
  ELSE
    v_tournament:=CASE WHEN NEW.type='credit' THEN NEW.amount
                       WHEN NEW.type='debit' THEN -NEW.amount ELSE 0 END;
    /* ORDER BY club_id: two credits to players of the same event upsert the
       shared ca_club_tournament_daily rows in one order, so they wait on each
       other instead of cycling. */
    /* 20261017204111: ONE club - the entry's own, else this row's ledger
       leg - never every club the player belongs to, which counted one prize
       once per union and once per standalone club. */
    FOR r IN SELECT x.club_id FROM (SELECT public.fn_ca_tournament_reporting_club(
                NEW.related_entity_id,NEW.user_id,NEW.amount,NEW.type,NEW.created_at) AS club_id OFFSET 0) x
              WHERE x.club_id IS NOT NULL LOOP
      IF NOT public.fn_ca_launch_reporting_wallet_accepts(r.club_id,NEW.created_at,NEW.category,NEW.related_entity_id,NEW.user_id) THEN CONTINUE; END IF;
      INSERT INTO public.ca_club_player_daily AS d
        (club_id,user_id,stat_date,cash_net,tournament_net,updated_at)
      VALUES(r.club_id,NEW.user_id,v_day,0,v_tournament,now())
      ON CONFLICT(club_id,user_id,stat_date) DO UPDATE
       SET tournament_net=d.tournament_net+EXCLUDED.tournament_net,updated_at=now();
      IF NOT (NEW.category='addon' AND public.fn_ca_addon_pass_collect(
                NEW.related_entity_id,'day:'||v_day::text||':'||r.club_id::text,v_tournament)) THEN
        INSERT INTO public.ca_club_tournament_daily AS d
          (club_id,tournament_id,stat_date,winnings,updated_at)
        VALUES(r.club_id,NEW.related_entity_id,v_day,v_tournament,now())
        ON CONFLICT(club_id,tournament_id,stat_date) DO UPDATE
         SET winnings=d.winnings+EXCLUDED.winnings,updated_at=now();
      END IF;
      INSERT INTO public.ca_club_tournament_player_daily
        (club_id,tournament_id,user_id,stat_date,updated_at)
      VALUES(r.club_id,NEW.related_entity_id,NEW.user_id,v_day,now())
      ON CONFLICT(club_id,tournament_id,user_id,stat_date) DO UPDATE SET updated_at=now();
    END LOOP;
  END IF;
  RETURN NULL;
EXCEPTION WHEN OTHERS THEN /* A CONCURRENCY REFUSAL REFUSES ITS MONEY TOO (20261123072817) */ IF smarter_private.bank_refusal_is_transient(SQLSTATE) THEN RAISE; END IF;
  RAISE WARNING 'Club Data wallet rollup failed for tx %: %',NEW.id,SQLERRM;
  RETURN NULL;
END;
$function$;
REVOKE ALL ON FUNCTION public.trg_ca_reporting_wallet_insert() FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.fn_terminal_tournament_evidence_is_immutable()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_tournament_id uuid;
  v_status text;
  v_receipted boolean := false;
  v_old_marker timestamptz;
  v_new_marker timestamptz;
BEGIN
 IF TG_OP='INSERT' AND TG_TABLE_NAME='chip_ledger' AND to_jsonb(NEW)->'metadata'->>'entry_kind'='launch_closing_position' THEN RETURN NEW; END IF;
  IF TG_OP<>'DELETE' AND public.fn_ca_legacy_fee_resolution_write_is_exact(TG_TABLE_NAME,TG_OP,CASE WHEN TG_OP='INSERT' THEN NULL ELSE to_jsonb(OLD) END,to_jsonb(NEW)) THEN RETURN NEW; END IF;
  IF TG_OP = 'INSERT' THEN
    v_tournament_id := NULLIF(to_jsonb(NEW)->>'tournament_id','')::uuid;
  ELSIF TG_OP = 'UPDATE' THEN
    IF NULLIF(to_jsonb(NEW)->>'tournament_id','')::uuid IS DISTINCT FROM
       NULLIF(to_jsonb(OLD)->>'tournament_id','')::uuid THEN
      RAISE EXCEPTION '% rows cannot move between tournaments',TG_TABLE_NAME
        USING ERRCODE = '55000';
    END IF;
    v_tournament_id := NULLIF(to_jsonb(OLD)->>'tournament_id','')::uuid;
  ELSE
    v_tournament_id := NULLIF(to_jsonb(OLD)->>'tournament_id','')::uuid;
  END IF;

  IF v_tournament_id IS NULL THEN
    IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
    RETURN NEW;
  END IF;
  IF TG_OP <> 'INSERT' AND to_jsonb(OLD) ? 'terminal_closed_at' THEN
    v_old_marker := NULLIF(to_jsonb(OLD)->>'terminal_closed_at','')::timestamptz;
  END IF;
  IF TG_OP <> 'DELETE' AND to_jsonb(NEW) ? 'terminal_closed_at' THEN
    v_new_marker := NULLIF(to_jsonb(NEW)->>'terminal_closed_at','')::timestamptz;
  END IF;
  IF TG_OP = 'INSERT' AND v_new_marker IS NOT NULL THEN
    RAISE EXCEPTION '% rows cannot supply a terminal marker',TG_TABLE_NAME
      USING ERRCODE = '55000';
  END IF;
  IF TG_OP <> 'INSERT' AND v_old_marker IS NOT NULL THEN
    RAISE EXCEPTION 'terminal tournament % has immutable % evidence',
      v_tournament_id,TG_TABLE_NAME USING ERRCODE = '55000';
  END IF;
  IF TG_OP = 'UPDATE' AND v_new_marker IS DISTINCT FROM v_old_marker THEN
    IF public.fn_ca_terminal_marker_transition_is_exact(
         to_jsonb(OLD),to_jsonb(NEW),v_tournament_id) THEN
      RETURN NEW;
    END IF;
    RAISE EXCEPTION '% terminal marker transition is not canonical',TG_TABLE_NAME
      USING ERRCODE = '55000';
  END IF;
  -- A journal row is durable testimony from the instant it names a
  -- tournament. Refuse its UPDATE/DELETE without taking a child-to-parent
  -- lock; a row trigger already owns the child tuple at this point. INSERT is
  -- the only operation that takes the root lock, which preserves the
  -- parent-to-child order used by both terminal authorities.
  IF TG_TABLE_NAME = 'chip_ledger' AND TG_OP <> 'INSERT' THEN
    RAISE EXCEPTION 'tournament chip ledger evidence is append-only'
      USING ERRCODE = '55000';
  END IF;
  IF TG_OP = 'INSERT' THEN
    -- An add-on pass holds the event for key share while it buys, so the event's other passes can book their totals. It
    -- gives up nothing: a pass commits only after it locks this row itself, at its end, and finds the event still open.
    IF public.fn_ca_addon_pass_is_open(v_tournament_id) THEN
      SELECT upper(COALESCE(t.status::text,'')) INTO v_status FROM public.tournaments t WHERE t.id = v_tournament_id FOR KEY SHARE;
    ELSE
      SELECT upper(COALESCE(t.status::text,'')) INTO v_status FROM public.tournaments t WHERE t.id = v_tournament_id FOR SHARE; -- @lifecycle-exclusive-lock: outside a batch, the same lock this guard has always taken
    END IF;
  ELSE
    SELECT upper(COALESCE(t.status::text,'')) INTO v_status
      FROM public.tournaments t
     WHERE t.id = v_tournament_id;
  END IF;
  SELECT EXISTS (
           SELECT 1 FROM public.tournament_terminal_settlements h
            WHERE h.tournament_id = v_tournament_id)
      OR EXISTS (
           SELECT 1 FROM public.tournament_satellite_settlements h
            WHERE h.tournament_id = v_tournament_id)
      OR EXISTS (
           SELECT 1 FROM public.tournament_cancellation_receipts h
            WHERE h.tournament_id = v_tournament_id)
    INTO v_receipted;
  IF v_status IN ('COMPLETED','CANCELLED','CANCELED')
     AND (TG_OP = 'INSERT' OR v_receipted) THEN
    RAISE EXCEPTION
      'terminal tournament % has immutable % evidence',
      v_tournament_id,TG_TABLE_NAME USING ERRCODE = '55000';
  END IF;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END;
$function$;
REVOKE ALL ON FUNCTION public.fn_terminal_tournament_evidence_is_immutable() FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public.fn_terminal_wallet_transaction_is_immutable()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_old_tournament_id uuid;
  v_new_tournament_id uuid;
  v_old_marker timestamptz;
  v_new_marker timestamptz;
  v_new_status text;
BEGIN
  IF TG_OP = 'UPDATE'
     AND NEW.related_entity_id IS DISTINCT FROM OLD.related_entity_id THEN
    RAISE EXCEPTION 'wallet transaction ownership is immutable'
      USING ERRCODE = '55000';
  END IF;
  IF TG_OP <> 'INSERT' THEN
    SELECT t.id INTO v_old_tournament_id FROM public.tournaments t
     WHERE t.id = OLD.related_entity_id;
  END IF;
  IF TG_OP <> 'DELETE' THEN
    SELECT t.id INTO v_new_tournament_id FROM public.tournaments t
     WHERE t.id = NEW.related_entity_id;
  END IF;
  IF TG_OP <> 'INSERT' THEN v_old_marker := OLD.terminal_closed_at; END IF;
  IF TG_OP <> 'DELETE' THEN v_new_marker := NEW.terminal_closed_at; END IF;
  IF TG_OP = 'INSERT' AND v_new_marker IS NOT NULL THEN
    RAISE EXCEPTION 'new wallet transaction cannot supply a terminal marker'
      USING ERRCODE = '55000';
  END IF;
  IF TG_OP <> 'INSERT' AND v_old_marker IS NOT NULL THEN
    RAISE EXCEPTION 'terminal wallet transaction evidence is immutable'
      USING ERRCODE = '55000';
  END IF;
  IF TG_OP = 'UPDATE' AND v_new_marker IS DISTINCT FROM v_old_marker THEN
    IF public.fn_ca_terminal_marker_transition_is_exact(
         to_jsonb(OLD),to_jsonb(NEW),v_old_tournament_id) THEN
      RETURN NEW;
    END IF;
    RAISE EXCEPTION 'wallet transaction terminal marker transition is not canonical'
      USING ERRCODE = '55000';
  END IF;
  IF TG_OP = 'INSERT' AND v_new_tournament_id IS NOT NULL THEN
    -- An add-on pass holds the event for key share while it buys, so the event's other passes can book their totals. It
    -- gives up nothing: a pass commits only after it locks this row itself, at its end, and finds the event still open.
    IF public.fn_ca_addon_pass_is_open(v_new_tournament_id) THEN
      SELECT upper(COALESCE(t.status::text,'')) INTO v_new_status FROM public.tournaments t WHERE t.id = v_new_tournament_id FOR KEY SHARE;
    ELSE
      SELECT upper(COALESCE(t.status::text,'')) INTO v_new_status FROM public.tournaments t WHERE t.id = v_new_tournament_id FOR SHARE; -- @lifecycle-exclusive-lock: outside a batch, the same lock this guard has always taken
    END IF;
    IF v_new_status IN ('COMPLETED','CANCELLED','CANCELED') THEN
      RAISE EXCEPTION 'terminal wallet transaction evidence is immutable'
        USING ERRCODE = '55000';
    END IF;
  END IF;
  IF public.fn_ca_has_committed_tournament_receipt(v_old_tournament_id)
     OR public.fn_ca_has_committed_tournament_receipt(v_new_tournament_id) THEN
    RAISE EXCEPTION 'terminal wallet transaction evidence is immutable'
      USING ERRCODE = '55000';
  END IF;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END;
$function$;
REVOKE ALL ON FUNCTION public.fn_terminal_wallet_transaction_is_immutable() FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public.fn_terminal_credit_key_is_immutable()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_old_tournament_id uuid;
  v_new_tournament_id uuid;
  v_new_status text;
BEGIN
  IF TG_OP = 'UPDATE' AND NEW.key IS DISTINCT FROM OLD.key THEN
    RAISE EXCEPTION 'wallet credit idempotency keys are immutable'
      USING ERRCODE = '55000';
  END IF;
  IF TG_OP <> 'INSERT' THEN
    v_old_tournament_id := public.fn_ca_tournament_id_from_credit_key(OLD.key);
  END IF;
  IF TG_OP <> 'DELETE' THEN
    v_new_tournament_id := public.fn_ca_tournament_id_from_credit_key(NEW.key);
  END IF;
  -- Recognized payout claims are append-only financial evidence. An existing
  -- row is already locked before this row trigger runs, so UPDATE/DELETE must
  -- refuse immediately instead of reversing the terminal root lock order.
  IF TG_OP <> 'INSERT'
     AND COALESCE(v_old_tournament_id,v_new_tournament_id) IS NOT NULL THEN
    RAISE EXCEPTION 'tournament wallet credit claims are append-only'
      USING ERRCODE = '55000';
  END IF;
  IF TG_OP = 'INSERT' AND v_new_tournament_id IS NOT NULL THEN
    -- An add-on pass holds the event for key share while it buys, so the event's other passes can book their totals. It
    -- gives up nothing: a pass commits only after it locks this row itself, at its end, and finds the event still open.
    IF public.fn_ca_addon_pass_is_open(v_new_tournament_id) THEN
      SELECT upper(COALESCE(t.status::text,'')) INTO v_new_status FROM public.tournaments t WHERE t.id = v_new_tournament_id FOR KEY SHARE;
    ELSE
      SELECT upper(COALESCE(t.status::text,'')) INTO v_new_status FROM public.tournaments t WHERE t.id = v_new_tournament_id FOR SHARE; -- @lifecycle-exclusive-lock: outside a batch, the same lock this guard has always taken
    END IF;
    IF v_new_status IN ('COMPLETED','CANCELLED','CANCELED') THEN
      RAISE EXCEPTION 'terminal wallet credit key evidence is immutable'
        USING ERRCODE = '55000';
    END IF;
  END IF;
  IF v_new_tournament_id IS NOT NULL
     AND v_new_tournament_id IS DISTINCT FROM v_old_tournament_id THEN
    IF public.fn_ca_addon_pass_is_open(v_new_tournament_id) THEN
      PERFORM 1 FROM public.tournaments t WHERE t.id = v_new_tournament_id FOR KEY SHARE;
    ELSE
      PERFORM 1 FROM public.tournaments t WHERE t.id = v_new_tournament_id FOR SHARE; -- @lifecycle-exclusive-lock: outside a batch, the same lock this guard has always taken
    END IF;
  END IF;
  IF public.fn_ca_has_committed_tournament_receipt(v_old_tournament_id)
     OR public.fn_ca_has_committed_tournament_receipt(v_new_tournament_id) THEN
    RAISE EXCEPTION 'terminal wallet credit key evidence is immutable'
      USING ERRCODE = '55000';
  END IF;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END;
$function$;
REVOKE ALL ON FUNCTION public.fn_terminal_credit_key_is_immutable() FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public.fn_satellite_transfer_ledger_is_immutable()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_source_ids uuid[] := ARRAY[]::uuid[];
  v_source_id uuid;
  v_target_id uuid;
  v_text text;
  v_row jsonb;
  v_status text;
BEGIN
 IF TG_OP='INSERT' AND TG_TABLE_NAME='chip_ledger' AND to_jsonb(NEW)->'metadata'->>'entry_kind'='launch_closing_position' THEN RETURN NEW; END IF;
  IF TG_OP<>'DELETE' AND public.fn_ca_legacy_fee_resolution_write_is_exact(TG_TABLE_NAME,TG_OP,CASE WHEN TG_OP='INSERT' THEN NULL ELSE to_jsonb(OLD) END,to_jsonb(NEW)) THEN RETURN NEW; END IF;
  IF TG_OP = 'UPDATE'
     AND (NEW.tournament_id IS DISTINCT FROM OLD.tournament_id
       OR NEW.from_entity_id IS DISTINCT FROM OLD.from_entity_id
       OR NEW.to_entity_id IS DISTINCT FROM OLD.to_entity_id
       OR NEW.idempotency_key IS DISTINCT FROM OLD.idempotency_key
       OR (NEW.metadata->>'satellite_id') IS DISTINCT FROM
          (OLD.metadata->>'satellite_id')) THEN
    RAISE EXCEPTION 'satellite transfer journal ownership is immutable'
      USING ERRCODE = '55000';
  END IF;
  FOREACH v_row IN ARRAY ARRAY[
    CASE WHEN TG_OP = 'INSERT' THEN NULL ELSE to_jsonb(OLD) END,
    CASE WHEN TG_OP = 'DELETE' THEN NULL ELSE to_jsonb(NEW) END
  ] LOOP
    IF v_row IS NULL THEN CONTINUE; END IF;
    v_text := v_row->>'tournament_id';
    IF v_text ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
      v_source_ids := array_append(v_source_ids,v_text::uuid);
    END IF;
    IF v_row->>'from_type' = 'prize_liability' THEN
      v_text := v_row->>'from_entity_id';
      IF v_text ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
        v_source_ids := array_append(v_source_ids,v_text::uuid);
      END IF;
    END IF;
    v_text := split_part(COALESCE(v_row->>'idempotency_key',''),':',2);
    IF COALESCE(v_row->>'idempotency_key','') LIKE 'tourney:%:seat:%:pool_transfer'
       AND v_text ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
      v_source_ids := array_append(v_source_ids,v_text::uuid);
    END IF;
    v_text := v_row->'metadata'->>'satellite_id';
    IF v_text ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
      v_source_ids := array_append(v_source_ids,v_text::uuid);
    END IF;
  END LOOP;
  IF TG_OP <> 'INSERT' AND cardinality(v_source_ids) > 0 THEN
    RAISE EXCEPTION 'satellite transfer journal is append-only'
      USING ERRCODE = '55000';
  END IF;
  IF TG_OP = 'INSERT' AND NEW.to_type = 'prize_liability' THEN
    SELECT t.id INTO v_target_id FROM public.tournaments t
     WHERE t.id = NEW.to_entity_id;
    IF v_target_id IS NOT NULL THEN
      -- The transfer's AFTER trigger writes target escrow, so own the target
      -- before any source root exactly as fn_settle_satellite_tournament does.
      -- An add-on pass holds the event for key share while it buys, so the event's other passes can book their totals. It
      -- gives up nothing: a pass commits only after it locks this row itself, at its end, and finds the event still open.
      IF public.fn_ca_addon_pass_is_open(v_target_id) THEN
        SELECT upper(COALESCE(t.status::text,'')) INTO v_status FROM public.tournaments t WHERE t.id = v_target_id FOR KEY SHARE;
      ELSE
        SELECT upper(COALESCE(t.status::text,'')) INTO v_status FROM public.tournaments t WHERE t.id = v_target_id FOR SHARE; -- @lifecycle-exclusive-lock: outside a batch, the same lock this guard has always taken
      END IF;
      IF v_status IN ('COMPLETED','CANCELLED','CANCELED') THEN
        RAISE EXCEPTION 'terminal target cannot accept a satellite transfer journal'
          USING ERRCODE = '55000';
      END IF;
    END IF;
  END IF;
  FOR v_source_id IN
    SELECT DISTINCT source.id FROM unnest(v_source_ids) source(id)
     WHERE source.id IS NOT NULL ORDER BY source.id
  LOOP
    IF TG_OP = 'INSERT' AND v_source_id IS DISTINCT FROM v_target_id THEN
      IF public.fn_ca_addon_pass_is_open(v_source_id) THEN
        SELECT upper(COALESCE(t.status::text,'')) INTO v_status FROM public.tournaments t WHERE t.id = v_source_id FOR KEY SHARE;
      ELSE
        SELECT upper(COALESCE(t.status::text,'')) INTO v_status FROM public.tournaments t WHERE t.id = v_source_id FOR SHARE; -- @lifecycle-exclusive-lock: outside a batch, the same lock this guard has always taken
      END IF;
      IF v_status IN ('COMPLETED','CANCELLED','CANCELED') THEN
        RAISE EXCEPTION 'completed satellite transfer journal is immutable'
          USING ERRCODE = '55000';
      END IF;
    END IF;
    IF public.fn_ca_has_committed_tournament_receipt(v_source_id) THEN
      RAISE EXCEPTION 'completed satellite transfer journal is immutable'
        USING ERRCODE = '55000';
    END IF;
  END LOOP;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END;
$function$;
REVOKE ALL ON FUNCTION public.fn_satellite_transfer_ledger_is_immutable() FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public.fn_process_tournament_horse_addons_batch( p_tournament_id uuid, p_horse_ids uuid[], p_current_level integer DEFAULT NULL ) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp'
AS $fn_horse_addons_batch$
DECLARE
  v_trn_club_id uuid;
  v_rec record;
  v_res jsonb;
  v_results jsonb := '[]'::jsonb;
  v_taken integer := 0;
  v_completed integer := 0;
  v_ok_flag boolean;
  v_sqlstate text;
  v_sqlerrm text;
  v_pass jsonb;
  v_rows integer;
  v_held boolean := false;
  v_day record;
  v_lock_timeout text;
BEGIN
  IF NOT public.fn_caller_is_engine() THEN RAISE EXCEPTION 'fn_process_tournament_horse_addons_batch is engine-only' USING ERRCODE = '28000';
  END IF;
  IF p_tournament_id IS NULL THEN RAISE EXCEPTION 'p_tournament_id is required' USING ERRCODE = '22004';
  END IF;
  IF p_horse_ids IS NULL OR cardinality(p_horse_ids) = 0 THEN RETURN jsonb_build_object( 'ok', true, 'taken', 0, 'completed', 0, 'results', '[]'::jsonb );
  END IF;
  SELECT trn.club_id INTO v_trn_club_id FROM public.tournaments trn WHERE trn.id = p_tournament_id;
  -- The pool this pass collects is written once, below, instead of once a Horse: every write of the event row runs its
  -- twenty-odd guards, its management event and its own index entries.
  PERFORM set_config('ca.addon_pass_pool', jsonb_build_object( 'event', p_tournament_id, 'txid', txid_current()::text, 'prize', 0, 'bounty', 0, 'purchases', 0 )::text, true);
  FOR v_rec IN WITH dedup AS ( SELECT DISTINCT u.horse_id FROM unnest(p_horse_ids) AS u(horse_id) WHERE u.horse_id IS NOT NULL ), bounded AS (
      SELECT d.horse_id FROM dedup d JOIN public.profiles pr ON pr.id = d.horse_id AND pr.is_horse IS TRUE ORDER BY d.horse_id ASC LIMIT 32 ),
    eligible AS ( SELECT b.horse_id, COALESCE( tp.tp_club_id, seat.seat_club_id, CASE WHEN seat.table_id IS NOT NULL THEN public.fn_seat_club_for_user(b.horse_id, seat.table_id, v_trn_club_id) END, v_trn_club_id ) AS paying_club_id, seat.table_id
        FROM bounded b LEFT JOIN LATERAL ( SELECT x.club_id AS tp_club_id FROM public.tournament_players x WHERE x.tournament_id = p_tournament_id AND x.user_id = b.horse_id LIMIT 1 ) tp ON true LEFT JOIN LATERAL (
          SELECT ts.table_id, ts.club_id AS seat_club_id FROM public.table_seats ts JOIN public.tables tb ON tb.id = ts.table_id
           WHERE tb.tournament_id = p_tournament_id AND ts.user_id = b.horse_id AND ts.left_at IS NULL ORDER BY ts.table_id ASC LIMIT 1
        ) seat ON true ) SELECT e.horse_id, e.table_id FROM eligible e ORDER BY e.table_id ASC NULLS LAST, e.paying_club_id ASC NULLS LAST, e.horse_id ASC LOOP
    -- Return what is bought before the 8 s limit cancels the call and undoes all of it. A Horse not in the answer has
    -- not been served, and the engine asks for it again at once.
    EXIT WHEN jsonb_array_length(v_results) > 0 AND clock_timestamp() - statement_timestamp() > interval '4 seconds';
    -- One table belongs to one pass at a time. The first is waited for while nothing else is held; any later one that is
    -- busy is left out of the answer, so two passes can never each hold a table the other waits for.
    IF v_rec.table_id IS NOT NULL THEN
      IF v_held THEN
        CONTINUE WHEN NOT pg_try_advisory_xact_lock(hashtextextended('atomic-table:' || v_rec.table_id::text, 0));
      ELSE
        PERFORM pg_advisory_xact_lock(hashtextextended('atomic-table:' || v_rec.table_id::text, 0));
        v_held := true;
      END IF;
    END IF;
    PERFORM set_config('ca.tournament_rebuy_lane', '', true);
    BEGIN
      v_res := public.process_tournament_rebuy( p_tournament_id, v_rec.horse_id, 'addon', NULL, NULL, p_current_level, NULL );
      v_ok_flag := COALESCE((v_res->>'success')::boolean, false);
      v_completed := v_completed + 1;
      IF v_ok_flag THEN v_taken := v_taken + 1;
      END IF;
      v_results := v_results || jsonb_build_array( jsonb_build_object( 'horse_id', v_rec.horse_id, 'ok', true, 'success', v_ok_flag, 'result', v_res, 'sqlstate', NULL, 'error', NULL ) );
    EXCEPTION WHEN query_canceled THEN PERFORM set_config('ca.tournament_rebuy_lane', '', true);
        RAISE;
      WHEN OTHERS THEN GET STACKED DIAGNOSTICS v_sqlstate = RETURNED_SQLSTATE, v_sqlerrm = MESSAGE_TEXT;
        v_results := v_results || jsonb_build_array( jsonb_build_object( 'horse_id', v_rec.horse_id, 'ok', false, 'success', false, 'result', NULL, 'sqlstate', v_sqlstate, 'error', v_sqlerrm ) );
    END;
    PERFORM set_config('ca.tournament_rebuy_lane', '', true);
  END LOOP;
  v_pass := current_setting('ca.addon_pass_pool', true)::jsonb;
  PERFORM set_config('ca.addon_pass_pool', '', true);
  IF (v_pass->>'purchases')::integer > 0 THEN
    -- THE EVENT'S OWN ROWS, ONCE, LAST, IN THE PURCHASE'S OWN ORDER: event, escrow, club day, wake. A pass waits here less
    -- than the one-second deadlock check, so against a hand save it is always the pass that gives way and is asked again.
    v_lock_timeout := current_setting('lock_timeout', true);
    PERFORM set_config('lock_timeout', '900ms', true);
    PERFORM 1 FROM public.tournaments t WHERE t.id = p_tournament_id AND t.status IN ('RUNNING', 'REGISTERING', 'ANNOUNCED') AND NOT COALESCE(t.prize_pool_finalized, false) FOR NO KEY UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'the event closed while its add-on pass was open' USING ERRCODE = '55000';
    END IF;
    UPDATE public.tournaments SET prize_pool = COALESCE(prize_pool, 0) + (v_pass->>'prize')::numeric, bounty_pool = COALESCE(bounty_pool, 0) + (v_pass->>'bounty')::numeric
     WHERE id = p_tournament_id;
    GET DIAGNOSTICS v_rows = ROW_COUNT;
    IF v_rows <> 1 THEN RAISE EXCEPTION 'Tournament vanished during add-on pass pool booking' USING ERRCODE = '55000';
    END IF;
    IF COALESCE((v_pass->>'escrow_gross')::numeric, 0) <> 0 THEN
      PERFORM public.fn_ca_escrow_apply( p_tournament_id, 'addon', p_gross_in => (v_pass->>'escrow_gross')::numeric, p_bounty_in => COALESCE((v_pass->>'escrow_bounty')::numeric, 0) );
    END IF;
    FOR v_day IN SELECT split_part(e.key, ':', 2)::date AS stat_date, split_part(e.key, ':', 3)::uuid AS club_id, e.value::numeric AS winnings FROM jsonb_each_text(v_pass) e WHERE e.key LIKE 'day:%' ORDER BY 2, 1 LOOP
      INSERT INTO public.ca_club_tournament_daily AS d (club_id, tournament_id, stat_date, winnings, updated_at) VALUES (v_day.club_id, p_tournament_id, v_day.stat_date, v_day.winnings, now())
      ON CONFLICT (club_id, tournament_id, stat_date) DO UPDATE SET winnings = d.winnings + EXCLUDED.winnings, updated_at = now();
    END LOOP;
    PERFORM public.fn_emit_tournament_manager_wake(p_tournament_id, 'addon');
    PERFORM set_config('lock_timeout', COALESCE(NULLIF(v_lock_timeout, ''), '0'), true);
  END IF;
  RETURN jsonb_build_object( 'ok', true, 'taken', v_taken, 'completed', v_completed, 'results', v_results );
END;
$fn_horse_addons_batch$;
REVOKE ALL ON FUNCTION public.fn_process_tournament_horse_addons_batch(uuid,uuid[],integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_process_tournament_horse_addons_batch(uuid,uuid[],integer) TO service_role;

-- That proof recognises October's repaired hands only while these guards read exactly as it remembers. They are the same
-- guards outside a batch, so it follows them here, in the same transaction.
DO $pins$
DECLARE v_was text := pg_get_functiondef('smarter_private.launch_typed209_source_correction_proof(uuid)'::regprocedure); v_now text := v_was; r record;
BEGIN
  FOR r IN SELECT * FROM (VALUES ('public.fn_terminal_tournament_evidence_is_immutable()', '1b3ab2bd7823977943d1baa0816997d0'), ('public.fn_satellite_transfer_ledger_is_immutable()', 'b4012023e95bf3ee041776a03bd2d731')) AS p(fn, old) LOOP
    IF (length(v_now) - length(replace(v_now, r.old, ''))) / 32 <> 1 THEN RAISE EXCEPTION 'the proof does not name % once', r.fn USING ERRCODE = '55000'; END IF;
    v_now := replace(v_now, r.old, md5(pg_get_functiondef(r.fn::regprocedure)));
  END LOOP;
  EXECUTE v_now;
END $pins$;

-- @probe-for: smarter_private.launch_typed209_source_correction_proof
DO $probe$
DECLARE v_proof jsonb;
BEGIN
  v_proof := smarter_private.launch_typed209_source_correction_proof('00000000-0000-4000-8000-000000000099'::uuid);
  IF v_proof IS NOT NULL THEN
    RAISE EXCEPTION 'a hand that does not exist was recognised' USING ERRCODE = '55000'; END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_ca_assert_tournament_chip_grant
DO $probe$
BEGIN
  -- An event that does not exist holds nothing, so a stack of nothing is allowed.
  PERFORM public.fn_ca_assert_tournament_chip_grant('00000000-0000-4000-8000-000000000099'::uuid,
    '00000000-0000-4000-8000-000000000098'::uuid, '00000000-0000-4000-8000-000000000097'::uuid, 0, 'probe');
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_ca_addon_pass_collect
DO $probe$
BEGIN
  IF public.fn_ca_addon_pass_collect('00000000-0000-4000-8000-000000000099'::uuid, 'escrow_gross', 5) THEN
    RAISE EXCEPTION 'collected outside a pass' USING ERRCODE = '55000'; END IF;
  PERFORM set_config('ca.addon_pass_pool', jsonb_build_object('event', '00000000-0000-4000-8000-000000000099', 'txid', txid_current()::text)::text, true);
  IF NOT public.fn_ca_addon_pass_collect('00000000-0000-4000-8000-000000000099'::uuid, 'escrow_gross', 5)
     OR public.fn_ca_addon_pass_is_open('00000000-0000-4000-8000-000000000098'::uuid)
     OR (current_setting('ca.addon_pass_pool')::jsonb->>'escrow_gross')::numeric IS DISTINCT FROM 5 THEN
    RAISE EXCEPTION 'a pass did not collect for its own event only' USING ERRCODE = '55000'; END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.process_tournament_rebuy
DO $probe$
BEGIN
  PERFORM set_config('request.jwt.claim.role', 'service_role', true);
  PERFORM set_config('request.jwt.claims', '{"role":"service_role"}', true);
  -- An event that does not exist is refused, so nothing is ever bought here.
  BEGIN
    PERFORM public.process_tournament_rebuy('00000000-0000-4000-8000-000000000099'::uuid,
      '00000000-0000-4000-8000-000000000098'::uuid, 'addon', NULL, NULL, 1, NULL);
    RAISE EXCEPTION 'an add-on was bought in an event that does not exist' USING ERRCODE = 'XX000';
  EXCEPTION WHEN SQLSTATE '55000' THEN NULL;
  END;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_ca_process_tournament_chip_purchase_money_v1
DO $probe$
BEGIN
  PERFORM set_config('request.jwt.claim.role', 'service_role', true);
  PERFORM set_config('request.jwt.claims', '{"role":"service_role"}', true);
  -- The core refuses an event that does not exist, so nothing is ever bought here.
  BEGIN
    PERFORM public.fn_ca_process_tournament_chip_purchase_money_v1('00000000-0000-4000-8000-000000000099'::uuid,
      '00000000-0000-4000-8000-000000000098'::uuid, 'addon', NULL, NULL, 1, 'probe');
    RAISE EXCEPTION 'the money core bought an add-on in an event that does not exist' USING ERRCODE = '55000';
  EXCEPTION WHEN no_data_found THEN NULL;
  END;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_process_tournament_horse_addons_batch
DO $probe$
DECLARE
  v_res jsonb;
BEGIN
  PERFORM set_config('request.jwt.claim.role', 'service_role', true);
  PERFORM set_config('request.jwt.claims', '{"role":"service_role"}', true);
  v_res := public.fn_process_tournament_horse_addons_batch(
    '00000000-0000-4000-8000-000000000099'::uuid, ARRAY['00000000-0000-4000-8000-000000000098'::uuid], 1);
  IF v_res->>'ok' IS DISTINCT FROM 'true' OR jsonb_array_length(v_res->'results') <> 0 THEN
    RAISE EXCEPTION 'fn_process_tournament_horse_addons_batch probe mismatch: %', v_res;
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;
COMMIT;
