-- 20261231155841_an_add_on_costs_a_third_less_inside_its_line.sql
--
-- An event's add-ons are made one at a time while every table waits. On December 29 and 30, 2026 the Nightly 35K sold 543
-- and 534 of them at about 87 ms each and ran 1 and 23 seconds past its 60-second break. Two parts of that time bought nothing:
--
-- 1. The promo lock read an account's grants through a JSON list. Postgres expects a hundred accounts in such a list, so
--    it planned and sorted for thousands of grants to lock one account's. It now asks by account. The same rows are locked,
--    each with NOWAIT, after the same account locks. Table buy-ins and cash-outs take the same lock.
-- 2. Every purchase rewrote the event's row to add its price to the prize pool, and every rewrite ran the row's guards. A
--    batch now adds the pool up and writes it once, in the same transaction. The sum is a transaction-local setting, so a
--    purchase that fails takes its own part back out. A rebuy, a re-entry and a person's add-on still write it themselves.
--
-- On a local copy of production's functions, 270 purchases went from 40 ms to 26 ms each, with the same wallets, stacks,
-- ledger, escrow, promo custody and pool. Who pays, how much, the receipts, the order and the refusals are unchanged.
-- @replaces-md5: public.fn_ca_promo_profit_prelock_source(uuid,uuid,text,uuid)=4fd749a745cdfd71749daf1aa39ca33e
-- @replaces-md5: public.fn_ca_process_tournament_chip_purchase_money_v1(uuid,uuid,text,numeric,numeric,integer,text)=07b01637177e73e809592b933746406c
-- @replaces-md5: public.fn_process_tournament_horse_addons_batch(uuid,uuid[],integer)=ca3eb3204f1745d7cb4c8be93245bfa9
-- @live-proof: position('WHERE g.club_id=r.club_id AND g.user_id=r.user_id' in pg_get_functiondef('public.fn_ca_promo_profit_prelock_source(uuid,uuid,text,uuid)'::regprocedure)) > 0 AND position('ca.addon_pass_pool' in pg_get_functiondef('public.fn_ca_process_tournament_chip_purchase_money_v1(uuid,uuid,text,numeric,numeric,integer,text)'::regprocedure)) > 0 AND position('ca.addon_pass_pool' in pg_get_functiondef('public.fn_process_tournament_horse_addons_batch(uuid,uuid[],integer)'::regprocedure)) > 0 AND NOT has_function_privilege('authenticated', 'public.fn_ca_promo_profit_prelock_source(uuid,uuid,text,uuid)', 'EXECUTE') AND NOT has_function_privilege('anon', 'public.fn_ca_promo_profit_prelock_source(uuid,uuid,text,uuid)', 'EXECUTE') AND NOT has_function_privilege('authenticated', 'public.fn_ca_process_tournament_chip_purchase_money_v1(uuid,uuid,text,numeric,numeric,integer,text)', 'EXECUTE') AND NOT has_function_privilege('anon', 'public.fn_ca_process_tournament_chip_purchase_money_v1(uuid,uuid,text,numeric,numeric,integer,text)', 'EXECUTE') AND NOT has_function_privilege('authenticated', 'public.fn_process_tournament_horse_addons_batch(uuid,uuid[],integer)', 'EXECUTE') AND NOT has_function_privilege('anon', 'public.fn_process_tournament_horse_addons_batch(uuid,uuid[],integer)', 'EXECUTE') AND has_function_privilege('service_role', 'public.fn_process_tournament_horse_addons_batch(uuid,uuid[],integer)', 'EXECUTE')
BEGIN;
SET LOCAL lock_timeout = '1s';
SET LOCAL statement_timeout = '8s';

CREATE OR REPLACE FUNCTION public.fn_ca_promo_profit_prelock_source(p_club uuid, p_user uuid, p_kind text, p_entity uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE scopes jsonb;r record;
BEGIN
 SELECT jsonb_agg(jsonb_build_object('club_id',s.club_id,'user_id',s.user_id) ORDER BY s.club_id,s.user_id) INTO scopes
 FROM(SELECT p_club club_id,p_user user_id UNION
  SELECT g.club_id,g.user_id FROM public.ca_promo_profit_custody c
  JOIN public.ca_promo_profit_gates w ON w.grant_id=c.grant_id AND w.unlocked_at IS NULL
  JOIN public.ca_promo_play_through_grants g ON g.id=c.grant_id
  WHERE c.user_id=p_user AND c.kind=p_kind AND c.entity_id=p_entity AND c.amount>0
   AND (c.club_id=p_club OR p_kind='table_stack')
   AND NOT EXISTS(SELECT 1 FROM public.ca_promo_profit_overrides z WHERE z.grant_id=c.grant_id))s;
 FOR r IN SELECT * FROM jsonb_to_recordset(scopes)x(club_id uuid,user_id uuid) ORDER BY club_id,user_id LOOP
  IF NOT pg_try_advisory_xact_lock(hashtextextended('ca_promo_play_through:'||r.club_id::text||':'||r.user_id::text,0)) THEN
   RAISE EXCEPTION 'original_promo_scope_busy' USING ERRCODE='55P03';END IF;
 END LOOP;
 -- One account at a time, so each read is an index lookup. The same rows are locked, each still NOWAIT.
 FOR r IN SELECT * FROM jsonb_to_recordset(scopes)x(club_id uuid,user_id uuid) ORDER BY club_id,user_id LOOP
  PERFORM 1 FROM public.ca_promo_play_through_grants g WHERE g.club_id=r.club_id AND g.user_id=r.user_id
  ORDER BY g.granted_at,g.id FOR UPDATE OF g NOWAIT;
 END LOOP;
END $function$;
REVOKE ALL ON FUNCTION public.fn_ca_promo_profit_prelock_source(uuid, uuid, text, uuid) FROM PUBLIC, anon, authenticated, service_role;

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

  SELECT id,name,club_id,status,buy_in_amount,buy_in_fee,starting_chips,
         is_rebuy,is_reentry,add_on_available,addon_period_triggered,
         rebuy_cost,rebuy_chips,rebuy_levels,late_reg_levels,max_rebuys,
         max_reentries,addon_cost,addon_chips,addon_levels,current_level,
         prize_pool,is_bounty,is_pko,is_mystery_bounty,bounty_amount
    INTO v_t
    FROM public.tournaments
   WHERE id=p_tournament_id
   FOR NO KEY UPDATE;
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
REVOKE ALL ON FUNCTION public.fn_ca_process_tournament_chip_purchase_money_v1(uuid, uuid, text, numeric, numeric, integer, text) FROM PUBLIC, anon, authenticated, service_role;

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
    eligible AS ( SELECT b.horse_id, COALESCE( tp.tp_club_id, seat.seat_club_id, CASE WHEN seat.table_id IS NOT NULL THEN public.fn_seat_club_for_user(b.horse_id, seat.table_id, v_trn_club_id) END, v_trn_club_id ) AS paying_club_id
        FROM bounded b LEFT JOIN LATERAL ( SELECT x.club_id AS tp_club_id FROM public.tournament_players x WHERE x.tournament_id = p_tournament_id AND x.user_id = b.horse_id LIMIT 1 ) tp ON true LEFT JOIN LATERAL (
          SELECT ts.table_id, ts.club_id AS seat_club_id FROM public.table_seats ts JOIN public.tables tb ON tb.id = ts.table_id
           WHERE tb.tournament_id = p_tournament_id AND ts.user_id = b.horse_id AND ts.left_at IS NULL ORDER BY ts.table_id ASC LIMIT 1
        ) seat ON true ) SELECT e.horse_id FROM eligible e ORDER BY e.paying_club_id ASC NULLS LAST, e.horse_id ASC LOOP
    -- Return what is bought before the 8 s limit cancels the call and undoes all of it. A Horse not in the answer has
    -- not been served, and the engine asks for it again at once.
    EXIT WHEN jsonb_array_length(v_results) > 0 AND clock_timestamp() - statement_timestamp() > interval '4 seconds';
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
    UPDATE public.tournaments SET prize_pool = COALESCE(prize_pool, 0) + (v_pass->>'prize')::numeric, bounty_pool = COALESCE(bounty_pool, 0) + (v_pass->>'bounty')::numeric
     WHERE id = p_tournament_id;
    GET DIAGNOSTICS v_rows = ROW_COUNT;
    IF v_rows <> 1 THEN RAISE EXCEPTION 'Tournament vanished during add-on pass pool booking' USING ERRCODE = '55000';
    END IF;
  END IF;
  RETURN jsonb_build_object( 'ok', true, 'taken', v_taken, 'completed', v_completed, 'results', v_results );
END;
$fn_horse_addons_batch$;
REVOKE ALL ON FUNCTION public.fn_process_tournament_horse_addons_batch(uuid, uuid[], integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_process_tournament_horse_addons_batch(uuid, uuid[], integer) TO service_role;

-- @probe-for: public.fn_ca_promo_profit_prelock_source
DO $probe$
BEGIN
  PERFORM public.fn_ca_promo_profit_prelock_source('00000000-0000-4000-8000-000000000097'::uuid,
    '00000000-0000-4000-8000-000000000098'::uuid, 'player_wallet', '00000000-0000-4000-8000-000000000098'::uuid);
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
