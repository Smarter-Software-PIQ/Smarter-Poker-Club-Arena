-- 20261231210010_a_promo_balance_is_proven_once_a_purchase.sql
--
-- Spending from a wallet that holds promo chips reads the account's play-through totals from a saved copy, and proves the
-- copy with a signature over the account's grants, custody and fees. One purchase proved it four times: before its line,
-- when it settled the account, when it asked whether an unlock was due, and when it read what was still locked. The last
-- three happen one after another under the account's own lock with nothing written between them, so the second proof is
-- the third and the fourth. On a copy of production's functions a signature is about 1 ms of a 24 ms add-on.
--
-- The proof is a transaction-local setting that names the transaction, the club and the player. It is kept only from the
-- settle to the very next read, is cleared before any custody moves and before anything is unlocked, and a refused purchase
-- takes it back out with its subtransaction. The saved copy's own expiry is still checked every time. The first check,
-- before the purchase's line, is unchanged. Tables, tournaments and every other spend share this path. No amount changes.
-- @replaces-md5: public.fn_ca_promo_fee_state_is_current(uuid,uuid)=8362ccd15795205e0293e0078fba5248
-- @replaces-md5: public.fn_ca_promo_play_through_settle(uuid,uuid)=cc15f5044cd8767dda0492434ac6e256
-- @replaces-md5: public.fn_ca_promo_fund_from_balance(uuid,numeric,text,uuid,numeric)=d07ede85479193db67d8e78d12bd3222
-- @live-proof: position('ca.promo_fee_proven' in pg_get_functiondef('public.fn_ca_promo_fee_state_is_current(uuid,uuid)'::regprocedure)) > 0 AND NOT has_function_privilege('authenticated', 'public.fn_ca_promo_fee_state_is_current(uuid,uuid)', 'EXECUTE') AND NOT has_function_privilege('anon', 'public.fn_ca_promo_fee_state_is_current(uuid,uuid)', 'EXECUTE') AND position('ca.promo_fee_proven' in pg_get_functiondef('public.fn_ca_promo_play_through_settle(uuid,uuid)'::regprocedure)) > 0 AND NOT has_function_privilege('authenticated', 'public.fn_ca_promo_play_through_settle(uuid,uuid)', 'EXECUTE') AND NOT has_function_privilege('anon', 'public.fn_ca_promo_play_through_settle(uuid,uuid)', 'EXECUTE') AND position('ca.promo_fee_proven' in pg_get_functiondef('public.fn_ca_promo_fund_from_balance(uuid,numeric,text,uuid,numeric)'::regprocedure)) > 0 AND NOT has_function_privilege('authenticated', 'public.fn_ca_promo_fund_from_balance(uuid,numeric,text,uuid,numeric)', 'EXECUTE') AND NOT has_function_privilege('anon', 'public.fn_ca_promo_fund_from_balance(uuid,numeric,text,uuid,numeric)', 'EXECUTE')
BEGIN;
SET LOCAL lock_timeout = '1s';
SET LOCAL statement_timeout = '8s';

CREATE OR REPLACE FUNCTION public.fn_ca_promo_fee_state_is_current(p_club uuid, p_user uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
 SELECT COALESCE(current_setting('app.ca_promo_fee_state',true),'') IS DISTINCT FROM 'live'
  AND EXISTS(SELECT 1 FROM public.ca_promo_fee_state_cache k
   WHERE k.club_id=p_club AND k.user_id=p_user
    AND k.valid_until>clock_timestamp()
    AND k.computed_at>clock_timestamp()-interval '2 hours'
    -- Proven a moment ago in this transaction, under this account's lock, with nothing written since (settle, below).
    AND (COALESCE(current_setting('ca.promo_fee_proven',true),'')='yes:'||txid_current()::text||':'||p_club::text||':'||p_user::text
     OR k.signature=public.fn_ca_promo_fee_state_signature(p_club,p_user)));
$function$;
REVOKE ALL ON FUNCTION public.fn_ca_promo_fee_state_is_current(uuid,uuid) FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public.fn_ca_promo_play_through_settle(p_club_id uuid, p_user_id uuid)
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_closed integer := 0;
  v_mode text := COALESCE(current_setting('app.ca_promo_fee_state', true), '');
  v_key text := txid_current()::text || ':' || p_club_id::text || ':' || p_user_id::text;
  v_asked boolean := COALESCE(current_setting('ca.promo_fee_proven', true), '') = 'ask:' || v_key;
  v_due boolean;
BEGIN
  IF p_club_id IS NULL OR p_user_id IS NULL THEN
    RETURN 0;
  END IF;

  PERFORM 1 FROM public.club_members m
   WHERE m.club_id = p_club_id AND m.user_id = p_user_id
     FOR NO KEY UPDATE;

  -- Only an open grant can be met.
  IF NOT EXISTS (SELECT 1 FROM public.ca_promo_play_through_grants g
                  WHERE g.club_id = p_club_id AND g.user_id = p_user_id AND g.closed_at IS NULL) THEN
    RETURN 0;
  END IF;

  IF v_mode <> 'live' THEN
    -- Prove the saved totals once. The answer below reads them again with nothing written in between, so the proof is
    -- kept for it, and for a caller that asked (its own next read). It never outlives that: anything paid clears it.
    IF public.fn_ca_promo_fee_state_is_current(p_club_id, p_user_id) OR public.fn_ca_promo_fee_state_refresh(p_club_id, p_user_id) THEN
      PERFORM set_config('ca.promo_fee_proven', 'yes:' || v_key, true);
    ELSE
      PERFORM set_config('ca.promo_fee_proven', '', true);
    END IF;
    -- Cheap answer first: is a whole promo, or a quarter whose chips are here, paid for?
    v_due := public.fn_ca_promo_unlock_is_due(p_club_id, p_user_id, false);
    IF v_due OR NOT v_asked THEN PERFORM set_config('ca.promo_fee_proven', '', true); END IF;
    IF NOT v_due THEN
      RETURN 0;
    END IF;
    PERFORM set_config('app.ca_promo_fee_state', 'live', true);
  END IF;

  v_closed := (public.fn_ca_promo_unlock_paid(p_club_id, p_user_id, false) ->> 'closed')::integer;

  IF v_mode <> 'live' THEN
    PERFORM set_config('app.ca_promo_fee_state', v_mode, true);
  END IF;

  RETURN v_closed;
END;
$function$;
REVOKE ALL ON FUNCTION public.fn_ca_promo_play_through_settle(uuid,uuid) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.fn_ca_promo_fund_from_balance(p_ledger uuid, p_before numeric, p_kind text, p_entity uuid, p_covered numeric DEFAULT 0)
 RETURNS numeric
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE ticket_receipt uuid; ticket_grant uuid;
 l public.chip_ledger%ROWTYPE;prior public.ca_promo_funding_custody_receipts%ROWTYPE;
 ids uuid[];active_ids uuid[];expired_ids uuid[];locked numeric:=0;expired numeric:=0;requested numeric;moved numeric:=0;
BEGIN
 SELECT * INTO STRICT l FROM public.chip_ledger WHERE id=p_ledger;
 IF l.from_type NOT IN('player_wallet','agent_wallet') OR l.amount<=0 OR l.club_id IS NULL
  OR COALESCE(l.status,'posted')<>'posted' OR p_before IS NULL OR p_before<l.amount
  OR p_before::text IN('NaN','Infinity','-Infinity') OR p_entity IS NULL
  OR p_covered IS NULL OR p_covered<0 OR p_covered>l.amount THEN
  RAISE EXCEPTION 'original_promo_funding_balance_required'; END IF;
 SELECT * INTO prior FROM public.ca_promo_funding_custody_receipts WHERE ledger_id=l.id;
 IF FOUND THEN
  IF prior.source_balance_before IS DISTINCT FROM p_before OR prior.destination_kind IS DISTINCT FROM p_kind
   OR prior.destination_id IS DISTINCT FROM p_entity OR prior.covered_amount IS DISTINCT FROM p_covered THEN RAISE EXCEPTION 'original_promo_funding_receipt_conflict'; END IF;
  RETURN prior.principal_moved;
 END IF;
 PERFORM public.fn_ca_promo_profit_prelock_source(l.club_id,l.from_entity_id,l.from_type,l.from_entity_id);
 -- 20261119175942: when the source wallet holds zero open-grant principal custody,
 -- locked = expired = moved = 0 identically; skip settle and fee-history scan.
 IF EXISTS(SELECT 1 FROM public.ca_promo_play_through_settings WHERE id AND enforced_from<=clock_timestamp())
  AND EXISTS(SELECT 1 FROM public.ca_promo_principal_custody c
   JOIN public.ca_promo_play_through_grants g ON g.id=c.grant_id
   WHERE g.club_id=l.club_id AND g.user_id=l.from_entity_id
    AND g.closed_at IS NULL AND c.kind=l.from_type
    AND c.entity_id=l.from_entity_id AND c.amount>0) THEN
  -- The account's lock is held (prelock, above) and nothing is written between the settle and the read of its state, so
  -- the settle's proof of the saved totals serves that read too. It is cleared before any custody moves.
  PERFORM set_config('ca.promo_fee_proven','ask:'||txid_current()::text||':'||l.club_id::text||':'||l.from_entity_id::text,true);
  PERFORM public.fn_ca_promo_play_through_settle(l.club_id,l.from_entity_id);
  SELECT array_agg(s.grant_id),array_agg(s.grant_id) FILTER(WHERE s.state='locked'),
   array_agg(s.grant_id) FILTER(WHERE s.state='expired_pending') INTO ids,active_ids,expired_ids
   FROM public.fn_ca_promo_play_through_state(l.club_id,l.from_entity_id) s
   WHERE s.state IN('locked','expired_pending');
  PERFORM set_config('ca.promo_fee_proven','',true);
  SELECT COALESCE(sum(c.amount),0),COALESCE(sum(c.amount) FILTER(WHERE c.grant_id=ANY(expired_ids)),0)
   INTO locked,expired FROM public.ca_promo_principal_custody c
   WHERE c.grant_id=ANY(ids) AND c.kind=l.from_type AND c.entity_id=l.from_entity_id;
  -- Table exits remain unconditional. A new admission cannot renew expired
  -- principal while its original fund return awaits the bounded expiry tick.
  IF p_kind IN('table_stack','pending_addon','event') AND l.amount>p_before-expired THEN
   RAISE EXCEPTION 'Expired Promo Is Awaiting Return To Its Original Fund. Use Your Cashable Chips Or Unexpired Promo For A New Entry.'
    USING ERRCODE='P0001',HINT='expired_promo_cannot_fund_new_play';
  END IF;
  IF p_kind='event' AND l.category='tournament_buyin' THEN
   ticket_receipt:=NULLIF(current_setting('app.ca_promo_ticket_receipt',true),'')::uuid;
  END IF;
  IF ticket_receipt IS NOT NULL THEN
   -- A context value alone is never proof. Require the holder's exact admission
   -- receipt, its live grant and the escrow release for this ticket.
   SELECT g.id INTO STRICT ticket_grant FROM public.chip_transactions r
   JOIN public.ca_promo_play_through_grants g
     ON g.source_ref='promo_ticket_redeem:'||(r.metadata->>'ticket_id')
   JOIN public.chip_ledger x ON x.id=g.source_ledger_id
   WHERE r.id=ticket_receipt AND r.transaction_type='tournament_ticket_redeem'
    AND r.metadata->>'reason'='tournament_entry' AND r.metadata->>'promo_chip_buy_in'='true'
    AND r.metadata->>'target_tournament_id'=p_entity::text AND l.to_entity_id=p_entity
    AND r.club_id=l.club_id AND r.to_user_id=l.from_entity_id AND r.amount=l.amount
    AND l.from_type='player_wallet' AND l.to_type='prize_liability'
    AND g.user_id=r.to_user_id AND g.club_id=r.club_id AND g.amount=r.amount
    AND g.source_kind='promo_ticket_redeem' AND g.id=ANY(active_ids)
    AND x.category='ticket_redeem' AND x.from_type='escrow'
    AND x.from_entity_id::text=r.metadata->>'ticket_id' AND x.to_type=l.from_type
    AND x.to_entity_id=r.to_user_id AND x.club_id=r.club_id AND x.amount=l.amount;
   active_ids:=ARRAY[ticket_grant];
   requested:=l.amount;
  ELSE
   requested:=LEAST(locked,GREATEST(l.amount-GREATEST(p_before-locked,0),0));
  END IF;
  moved:=public.fn_ca_promo_move_selected_custody(l.club_id,l.from_entity_id,l.from_type,l.from_entity_id,p_kind,p_entity,requested,'spent',
   CASE WHEN p_kind IN('table_stack','pending_addon','event') THEN active_ids ELSE ids END);
 END IF;
 IF ticket_receipt IS NOT NULL AND moved IS DISTINCT FROM l.amount THEN
  RAISE EXCEPTION 'incomplete_promo_ticket_principal';
 END IF;
 INSERT INTO public.ca_promo_funding_custody_receipts(ledger_id,source_balance_before,amount,covered_amount,destination_kind,destination_id,principal_before,principal_moved)
  VALUES(l.id,p_before,l.amount,p_covered,p_kind,p_entity,locked,moved);
 RETURN moved;
END $function$;
REVOKE ALL ON FUNCTION public.fn_ca_promo_fund_from_balance(uuid,numeric,text,uuid,numeric) FROM PUBLIC, anon, authenticated, service_role;

-- @probe-for: public.fn_ca_promo_play_through_settle
DO $probe$
BEGIN
  IF public.fn_ca_promo_play_through_settle('00000000-0000-4000-8000-000000000097'::uuid, '00000000-0000-4000-8000-000000000098'::uuid) <> 0
     OR COALESCE(current_setting('ca.promo_fee_proven', true), '') <> '' THEN
    RAISE EXCEPTION 'an account with no promo was settled' USING ERRCODE = '55000'; END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_ca_promo_fund_from_balance
DO $probe$
BEGIN
  -- A ledger row that does not exist is refused, so nothing is ever moved here.
  BEGIN
    PERFORM public.fn_ca_promo_fund_from_balance('00000000-0000-4000-8000-000000000099'::uuid, 1, 'event', '00000000-0000-4000-8000-000000000099'::uuid, 0);
    RAISE EXCEPTION 'promo funded a purchase that does not exist' USING ERRCODE = '55000';
  EXCEPTION WHEN no_data_found THEN NULL;
  END;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;
COMMIT;
