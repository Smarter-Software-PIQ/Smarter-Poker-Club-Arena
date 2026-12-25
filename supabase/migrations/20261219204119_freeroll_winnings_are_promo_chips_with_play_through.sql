-- 20261219204119_freeroll_winnings_are_promo_chips_with_play_through.sql
--
-- Owner direction (2026-12-19):
--   "make sure that any and all chips that are won in a free roll, are treated
--    and tracked as 'promo chips' they still have the same 2x 4x play through
--    rate on them as any other promo chips awarded."
--
-- WHY THIS WAS MISSING:
--   1. Every freeroll payout (tournament_prize and bounty) moves chips from
--      prize_liability to player_wallet on public.chip_ledger.
--      zz_ca_promo_play_through_grant only fires for from_type IN ('promo_wallet',
--      'union_wallet'), so freeroll winnings never created a promo grant.
--   2. fn_ca_promo_free_buy_funded only granted the deferred $1 Free Buy coupon
--      face when a guarantee fell short; covered guarantees created zero grant,
--      and even when a $1 coupon grant existed, fn_ca_promo_profit_realize_event
--      projected all winnings above $1 as 2x restricted profit on a $1 grant
--      ($2 fee target) instead of tracking all won chips as promo principal with
--      4x principal / 2x future-profit play-through.
--
-- ROOT-CAUSE SOURCE FIX:
--   1. public.fn_ca_promo_is_freeroll_tournament(uuid): canonical freeroll
--      predicate (buy_in_amount <= 0 OR free_buy = true OR lower(tournament_type) = 'freeroll').
--   2. public.fn_ca_promo_record_freeroll_winnings_grant(uuid, text, uuid, uuid, uuid):
--      hot-path safe (no fee-history scan, no fn_ca_promo_play_through_settle).
--      Records a ca_promo_play_through_grants row (default multiplier 4x principal,
--      2x profit gate seeded via ca_promo_profit_seed, custody seeded via
--      ca_promo_seed_custody, 30-day expiry returning to union_wallets.promo_wallet
--      for union freerolls or clubs.promo_balance for club freerolls) for the
--      exact net won amount not already restricted by returning prior promo
--      principal, restricted promo profit, or integrity review custody.
--      Physical wallet conservation (restricted <= chip_balance) holds always.
--   3. public.fn_ca_promo_profit_realize_event: for freeroll winnings, still
--      returns any prior restricted profit capital W put into a rebuy, but skips
--      creating new 2x profit on a $1 coupon/rebuy grant so all net new freeroll
--      winnings become full promo principal (4x principal, 2x future profit).
--   4. public.fn_ca_promo_custody_on_ledger: invokes
--      fn_ca_promo_record_freeroll_winnings_grant on freeroll tournament_prize
--      and bounty payouts to player_wallet (never on refunds).
--   5. public.fn_ca_promo_nonwallet_entry: also tracks freeroll satellite awards
--      (direct seat tournament_buyin or ticket_issue, excluding ticket returns)
--      as promo principal in event/ticket custody.
--   6. Idempotent live reconciliation for BLACKBET's Dec 19 Midday Free Buy
--      winnings (e1631579-b2b2-49a2-9baf-58a4092cb725 in KINGS CLUB): converts
--      the misclassified 2x-only coupon profit custody on grant 5c3a0185 into
--      full 4x/2x promo principal capped safely by current wallet capacity so
--      available cashout reflects actual earned cashable chips on his side.
--
-- LOCK FOOTPRINT: CREATE OR REPLACE FUNCTION + single-member row lock/DML for
--   BLACKBET reconciliation. Zero table, trigger, or index DDL.
--
-- @live-proof: to_regprocedure('public.fn_ca_promo_is_freeroll_tournament(uuid)') IS NOT NULL AND to_regprocedure('public.fn_ca_promo_record_freeroll_winnings_grant(uuid,text,uuid,uuid,uuid)') IS NOT NULL AND position('FREEROLL_WINNINGS_ARE_PROMO_CHIPS_20261219' IN pg_get_functiondef('public.fn_ca_promo_record_freeroll_winnings_grant(uuid,text,uuid,uuid,uuid)'::regprocedure)) > 0 AND position('FREEROLL_WINNINGS_ARE_PROMO_CHIPS_20261219' IN pg_get_functiondef('public.fn_ca_promo_profit_realize_event(uuid,uuid,text,uuid)'::regprocedure)) > 0 AND position('FREEROLL_WINNINGS_ARE_PROMO_CHIPS_20261219' IN pg_get_functiondef('public.fn_ca_promo_custody_on_ledger()'::regprocedure)) > 0 AND position('FREEROLL_WINNINGS_ARE_PROMO_CHIPS_20261219' IN pg_get_functiondef('public.fn_ca_promo_nonwallet_entry()'::regprocedure)) > 0 AND NOT has_function_privilege('anon', 'public.fn_ca_promo_record_freeroll_winnings_grant(uuid,text,uuid,uuid,uuid)', 'EXECUTE') AND NOT has_function_privilege('authenticated', 'public.fn_ca_promo_record_freeroll_winnings_grant(uuid,text,uuid,uuid,uuid)', 'EXECUTE') AND NOT has_function_privilege('service_role', 'public.fn_ca_promo_record_freeroll_winnings_grant(uuid,text,uuid,uuid,uuid)', 'EXECUTE')
-- @probe-exempt: public.fn_ca_promo_custody_on_ledger trigger function cannot be called directly; covered by plpgsql_check and native PG17 proof
-- @probe-exempt: public.fn_ca_promo_nonwallet_entry trigger function cannot be called directly; covered by plpgsql_check and native PG17 proof

BEGIN;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '8s';

DO $precheck$
BEGIN
  IF md5(pg_get_functiondef('public.fn_ca_promo_profit_realize_event(uuid,uuid,text,uuid)'::regprocedure))
     IS DISTINCT FROM 'f323eb392776524f557025581f5ee17b' THEN
    RAISE EXCEPTION 'freeroll-promo-chips: fn_ca_promo_profit_realize_event pre-image drifted from f323eb392776524f557025581f5ee17b';
  END IF;
  IF md5(pg_get_functiondef('public.fn_ca_promo_custody_on_ledger()'::regprocedure))
     IS DISTINCT FROM '552b16760a5f1d9f04cef7dd74845aed' THEN
    RAISE EXCEPTION 'freeroll-promo-chips: fn_ca_promo_custody_on_ledger pre-image drifted from 552b16760a5f1d9f04cef7dd74845aed';
  END IF;
  IF md5(pg_get_functiondef('public.fn_ca_promo_nonwallet_entry()'::regprocedure))
     IS DISTINCT FROM '7aa2e7dba6a7c771d99beb124d4196f3' THEN
    RAISE EXCEPTION 'freeroll-promo-chips: fn_ca_promo_nonwallet_entry pre-image drifted from 7aa2e7dba6a7c771d99beb124d4196f3';
  END IF;
END $precheck$;

-- 1. Canonical freeroll predicate (single PK lookup on public.tournaments).
CREATE OR REPLACE FUNCTION public.fn_ca_promo_is_freeroll_tournament(p_tournament_id uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
  -- FREEROLL_WINNINGS_ARE_PROMO_CHIPS_20261219
  SELECT EXISTS (
    SELECT 1
      FROM public.tournaments t
     WHERE t.id = p_tournament_id
       AND (COALESCE(t.buy_in_amount, 0) <= 0
            OR COALESCE(t.free_buy, false) = true
            OR lower(COALESCE(t.tournament_type, '')) = 'freeroll')
  );
$function$;

REVOKE ALL ON FUNCTION public.fn_ca_promo_is_freeroll_tournament(uuid) FROM PUBLIC, anon, authenticated, service_role;

-- 2. Record a promo play-through grant for any chips won in a freeroll.
--    Hot-path safe: reads no fee history and never calls fn_ca_promo_play_through_settle.
CREATE OR REPLACE FUNCTION public.fn_ca_promo_record_freeroll_winnings_grant(
  p_ledger_id uuid,
  p_dest_kind text,
  p_dest_id   uuid,
  p_club_id   uuid,
  p_user_id   uuid
)
 RETURNS numeric
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  -- FREEROLL_WINNINGS_ARE_PROMO_CHIPS_20261219
  v_settings           public.ca_promo_play_through_settings%ROWTYPE;
  v_ledger             public.chip_ledger%ROWTYPE;
  v_tournament_id      uuid;
  v_t_club_id          uuid;
  v_t_union_id         uuid;
  v_t_buy_in           numeric;
  v_t_free_buy         boolean;
  v_t_type             text;
  v_now                timestamptz := clock_timestamp();
  v_grant_ref          text;
  v_gid                uuid;
  v_returned_principal numeric := 0;
  v_returned_profit    numeric := 0;
  v_returned_integrity numeric := 0;
  v_returned_overlap   numeric := 0;
  v_already_restricted numeric := 0;
  v_grant_amount       numeric := 0;
  v_funded_from_type   text;
  v_funded_from_id     uuid;
  v_cycle_start        timestamptz;
BEGIN
  IF p_ledger_id IS NULL OR p_club_id IS NULL OR p_user_id IS NULL
     OR p_dest_kind IS NULL OR p_dest_kind NOT IN ('player_wallet', 'event', 'ticket')
     OR p_dest_id IS NULL THEN
    RETURN 0;
  END IF;

  SELECT * INTO v_settings FROM public.ca_promo_play_through_settings WHERE id;
  IF NOT FOUND OR v_settings.enforced_from IS NULL OR v_now < v_settings.enforced_from THEN
    RETURN 0;
  END IF;

  SELECT * INTO v_ledger FROM public.chip_ledger WHERE id = p_ledger_id;
  IF NOT FOUND
     OR v_ledger.from_type <> 'prize_liability'
     OR v_ledger.amount IS NULL
     OR v_ledger.amount <= 0
     OR COALESCE(v_ledger.status, 'posted') <> 'posted' THEN
    RETURN 0;
  END IF;

  v_tournament_id := COALESCE(v_ledger.from_entity_id, v_ledger.tournament_id);
  IF v_tournament_id IS NULL THEN
    RETURN 0;
  END IF;

  SELECT t.club_id, t.union_id, t.buy_in_amount, t.free_buy, t.tournament_type
    INTO v_t_club_id, v_t_union_id, v_t_buy_in, v_t_free_buy, v_t_type
    FROM public.tournaments t
   WHERE t.id = v_tournament_id;
  IF NOT FOUND THEN
    RETURN 0;
  END IF;

  IF NOT (COALESCE(v_t_buy_in, 0) <= 0
          OR COALESCE(v_t_free_buy, false) = true
          OR lower(COALESCE(v_t_type, '')) = 'freeroll') THEN
    RETURN 0;
  END IF;

  v_grant_ref := 'freeroll_win:' || v_ledger.id::text;
  IF EXISTS (SELECT 1 FROM public.ca_promo_play_through_grants g WHERE g.source_ref = v_grant_ref) THEN
    RETURN 0;
  END IF;

  SELECT COALESCE(r.principal, 0) INTO v_returned_principal
    FROM public.ca_promo_event_realization_receipts r
   WHERE r.ledger_id = v_ledger.id;
  v_returned_principal := COALESCE(v_returned_principal, 0);

  SELECT COALESCE(w.returned, 0) INTO v_returned_profit
    FROM public.ca_promo_profit_event_winnings_receipts w
   WHERE w.ledger_id = v_ledger.id;
  v_returned_profit := COALESCE(v_returned_profit, 0);

  IF p_dest_kind = 'player_wallet' THEN
    SELECT COALESCE(i.principal, 0) INTO v_returned_integrity
      FROM public.ca_promo_integrity_event_receipts i
     WHERE i.ledger_id = v_ledger.id;
  ELSE
    SELECT COALESCE(f.principal_moved, 0) INTO v_returned_integrity
      FROM public.ca_promo_integrity_funding f
     WHERE f.ledger_id = v_ledger.id;
  END IF;
  v_returned_integrity := COALESCE(v_returned_integrity, 0);

  SELECT COALESCE(sum(o.amount), 0) INTO v_returned_overlap
    FROM public.ca_promo_profit_event_integrity_overlap_returns o
   WHERE o.ledger_id = v_ledger.id;
  v_returned_overlap := COALESCE(v_returned_overlap, 0);

  v_already_restricted := GREATEST(
    v_returned_principal + v_returned_profit + v_returned_integrity - v_returned_overlap,
    0
  );
  v_grant_amount := trunc(GREATEST(v_ledger.amount - v_already_restricted, 0), 2);
  IF v_grant_amount <= 0 THEN
    RETURN 0;
  END IF;

  IF v_t_union_id IS NOT NULL
     AND EXISTS (SELECT 1 FROM public.union_wallets uw WHERE uw.union_id = v_t_union_id) THEN
    v_funded_from_type := 'union_wallet';
    v_funded_from_id := v_t_union_id;
  ELSIF v_t_club_id IS NOT NULL
     AND EXISTS (SELECT 1 FROM public.clubs c WHERE c.id = v_t_club_id) THEN
    v_funded_from_type := 'promo_wallet';
    v_funded_from_id := v_t_club_id;
  ELSIF EXISTS (SELECT 1 FROM public.clubs c WHERE c.id = p_club_id) THEN
    v_funded_from_type := 'promo_wallet';
    v_funded_from_id := p_club_id;
  ELSE
    RAISE EXCEPTION 'freeroll_promo_funding_owner_missing';
  END IF;

  PERFORM 1 FROM public.club_members m
   WHERE m.club_id = p_club_id AND m.user_id = p_user_id
     FOR NO KEY UPDATE;

  SELECT min(g.cycle_started_at) INTO v_cycle_start
    FROM public.ca_promo_play_through_grants g
   WHERE g.club_id = p_club_id
     AND g.user_id = p_user_id
     AND g.closed_at IS NULL;

  INSERT INTO public.ca_promo_play_through_grants (
    club_id, user_id, amount, remaining, multiplier, source_kind, source_ref,
    source_ledger_id, funded_from_type, funded_from_id,
    cycle_started_at, granted_at, expires_at
  ) VALUES (
    p_club_id, p_user_id, v_grant_amount, v_grant_amount,
    v_settings.multiplier,
    'other_promo',
    v_grant_ref,
    v_ledger.id,
    v_funded_from_type,
    v_funded_from_id,
    LEAST(COALESCE(v_cycle_start, v_now), v_now),
    v_now,
    v_now + make_interval(days => v_settings.expiry_days)
  )
  ON CONFLICT ON CONSTRAINT ca_promo_play_through_grants_source_once DO NOTHING
  RETURNING id INTO v_gid;

  IF v_gid IS NULL THEN
    RETURN 0;
  END IF;

  IF p_dest_kind <> 'player_wallet' THEN
    UPDATE public.ca_promo_principal_custody
       SET kind = p_dest_kind,
           entity_id = p_dest_id
     WHERE grant_id = v_gid
       AND kind = 'player_wallet'
       AND entity_id = p_user_id;

    UPDATE public.ca_promo_event_realization_receipts
       SET principal = principal + v_grant_amount
     WHERE ledger_id = v_ledger.id;
  END IF;

  RETURN v_grant_amount;
END;
$function$;

REVOKE ALL ON FUNCTION public.fn_ca_promo_record_freeroll_winnings_grant(uuid, text, uuid, uuid, uuid) FROM PUBLIC, anon, authenticated, service_role;

-- 3. In fn_ca_promo_profit_realize_event, freeroll winnings above returned prior
--    promo/profit/integrity capital become full promo principal grants (4x principal,
--    2x future profits) via fn_ca_promo_record_freeroll_winnings_grant instead of
--    2x-only profit on a small prior coupon/rebuy grant.
CREATE OR REPLACE FUNCTION public.fn_ca_promo_profit_realize_event(p_ledger uuid, p_source uuid, p_destination text, p_destination_id uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE l public.chip_ledger%ROWTYPE;s record;b record;r record;o record;e public.tournament_refund_entitlements%ROWTYPE;v_user uuid;club uuid;earning uuid;source_charge uuid;
 only_before numeric;only_budget numeric;capital numeric;overlap_return numeric;principal_return numeric;n numeric;total numeric:=0;created numeric:=0;new_amount numeric;new_by_grant jsonb:='{}';dest_kind text:=p_destination;dest_id uuid:=p_destination_id;
 v_is_freeroll boolean:=false;
BEGIN
 SELECT * INTO STRICT l FROM public.chip_ledger WHERE id=p_ledger;
 IF EXISTS(SELECT 1 FROM public.ca_promo_profit_event_winnings_receipts WHERE ledger_id=l.id) THEN RETURN;END IF;
 IF l.from_type<>'prize_liability' OR l.amount<=0 OR dest_kind NOT IN('player_wallet','event','ticket') OR dest_id IS NULL THEN RAISE EXCEPTION 'original_winnings_event_credit_required';END IF;
 IF p_source IS NOT NULL THEN
  SELECT * INTO STRICT s FROM public.ca_promo_profit_earning_sources WHERE source_id=p_source;
  IF ROW(s.tournament_id,s.amount) IS DISTINCT FROM ROW(l.from_entity_id,l.amount) OR NOT EXISTS(SELECT 1 FROM public.ca_promo_profit_earning_credit_links x WHERE x.ledger_id=l.id AND x.source_id=p_source) THEN RAISE EXCEPTION 'original_winnings_earning_ledger_mismatch';END IF;
  v_user:=s.user_id;club:=CASE WHEN dest_kind='player_wallet' THEN l.club_id ELSE s.earning_club_id END;
  -- FREEROLL_WINNINGS_ARE_PROMO_CHIPS_20261219
  v_is_freeroll:=public.fn_ca_promo_is_freeroll_tournament(l.from_entity_id);
 ELSE
  source_charge:=NULL;
  IF dest_kind='ticket' AND l.metadata->>'kind'='tournament_entry_ticket_return' THEN
   SELECT * INTO e FROM public.tournament_refund_entitlements WHERE id=NULLIF(l.metadata->>'entitlement_id','')::uuid;
  ELSE
   SELECT * INTO e FROM public.tournament_refund_entitlements WHERE id=NULLIF(current_setting('app.ca_promo_refund_entitlement',true),'')::uuid;
  END IF;
  IF NOT EXISTS(SELECT 1 FROM public.ca_promo_profit_event_lots x JOIN public.ca_promo_profit_gates gate ON gate.grant_id=x.grant_id AND gate.unlocked_at IS NULL
   WHERE x.tournament_id=l.from_entity_id AND x.user_id=COALESCE(e.user_id,NULLIF(l.metadata->>'user_id','')::uuid,l.to_entity_id) AND (e.id IS NULL OR x.charge_ledger_id=e.source_ledger_id) AND x.remaining>0 AND NOT EXISTS(SELECT 1 FROM public.ca_promo_profit_overrides z WHERE z.grant_id=x.grant_id)) THEN
   INSERT INTO public.ca_promo_profit_event_winnings_receipts VALUES(l.id,NULL,COALESCE(e.user_id,NULLIF(l.metadata->>'user_id','')::uuid,l.to_entity_id),l.club_id,dest_kind,dest_id,0,0);RETURN;
  END IF;
  IF e.id IS NULL THEN RAISE EXCEPTION 'original_winnings_refund_identity_required';END IF;
  IF e.tournament_id<>l.from_entity_id OR e.gross<>l.amount OR (dest_kind='player_wallet' AND (l.to_entity_id<>e.user_id OR l.club_id<>e.refund_wallet_club_id)) THEN RAISE EXCEPTION 'original_winnings_refund_ledger_mismatch';END IF;
  v_user:=e.user_id;club:=CASE WHEN dest_kind='player_wallet' THEN l.club_id ELSE (SELECT p.club_id FROM public.ca_promo_event_fee_consumption_receipts p WHERE p.charge_ledger_id=e.source_ledger_id) END;source_charge:=e.source_ledger_id;
 END IF;
 IF (dest_kind='player_wallet' AND (l.to_type<>'player_wallet' OR dest_id<>l.to_entity_id OR v_user<>l.to_entity_id)) OR (dest_kind='event' AND (l.to_type<>'prize_liability' OR dest_id<>l.to_entity_id)) OR (dest_kind='ticket' AND (l.to_type<>'escrow' OR dest_id IS DISTINCT FROM COALESCE(NULLIF(l.metadata->>'ticket_id','')::uuid,l.to_entity_id))) THEN RAISE EXCEPTION 'original_winnings_event_destination_mismatch';END IF;
 FOR b IN SELECT x.earning_receipt_id,x.charge_ledger_id,x.grant_id,sum(x.principal_amount) principal_amount,sum(x.profit_amount-x.overlap_amount) only_amount,sum(x.profit_amount) profit_amount
  FROM public.fn_ca_promo_profit_event_cells(p_source)x WHERE p_source IS NOT NULL AND x.grant_id IS NOT NULL GROUP BY x.earning_receipt_id,x.charge_ledger_id,x.grant_id
  UNION ALL SELECT e.id,w.charge_ledger_id,w.grant_id,0,w.remaining,w.remaining FROM public.ca_promo_profit_event_lots w WHERE p_source IS NULL AND w.charge_ledger_id=source_charge AND w.user_id=e.user_id ORDER BY 1,2,3 LOOP
  SELECT * INTO r FROM public.ca_promo_profit_event_lots WHERE grant_id=b.grant_id AND charge_ledger_id=b.charge_ledger_id FOR UPDATE;
  capital:=0;
  IF FOUND AND r.remaining>0 THEN
   SELECT COALESCE(sum(x.remaining),0) INTO only_before FROM public.ca_promo_profit_event_overlap_lots x WHERE x.grant_id=r.grant_id AND x.charge_ledger_id=r.charge_ledger_id AND NOT EXISTS(SELECT 1 FROM public.ca_promo_integrity_releases z WHERE z.case_id=x.case_id);
   only_before:=r.remaining-only_before;
   IF only_before<0 THEN RAISE EXCEPTION 'original_event_winnings_overlap_exceeds_capital';END IF;
   IF p_source IS NULL THEN overlap_return:=r.remaining-only_before;ELSE SELECT COALESCE(sum(x.amount),0) INTO overlap_return FROM public.ca_promo_profit_event_integrity_overlap_returns x WHERE x.ledger_id=l.id AND x.earning_receipt_id=b.earning_receipt_id AND x.grant_id=b.grant_id AND x.charge_ledger_id=b.charge_ledger_id;END IF;
   capital:=LEAST(b.only_amount,only_before)+overlap_return;
   IF capital>r.remaining THEN RAISE EXCEPTION 'original_event_winnings_capital_return_exceeds_source';END IF;
   IF capital>0 THEN
    UPDATE public.ca_promo_profit_event_lots SET remaining=remaining-capital WHERE grant_id=r.grant_id AND charge_ledger_id=r.charge_ledger_id;
    PERFORM public.fn_ca_promo_profit_move_grant(r.grant_id,r.club_id,r.user_id,'event',r.tournament_id,dest_kind,dest_id,capital,club,v_user);
    INSERT INTO public.ca_promo_profit_event_winnings_returns VALUES(l.id,b.earning_receipt_id,r.grant_id,r.charge_ledger_id,r.club_id,capital);total:=total+capital;
   END IF;
   FOR o IN SELECT x.case_id,CASE WHEN p_source IS NULL THEN x.remaining ELSE COALESCE((SELECT y.amount FROM public.ca_promo_profit_event_integrity_overlap_returns y WHERE y.ledger_id=l.id AND y.earning_receipt_id=b.earning_receipt_id AND y.grant_id=x.grant_id AND y.case_id=x.case_id AND y.charge_ledger_id=x.charge_ledger_id),0) END amount
    FROM public.ca_promo_profit_event_overlap_lots x WHERE x.grant_id=r.grant_id AND x.charge_ledger_id=r.charge_ledger_id AND x.remaining>0 AND NOT EXISTS(SELECT 1 FROM public.ca_promo_integrity_releases z WHERE z.case_id=x.case_id) ORDER BY x.case_id LOOP
    IF o.amount<=0 THEN CONTINUE;END IF;
    UPDATE public.ca_promo_profit_event_overlap_lots SET remaining=remaining-o.amount WHERE grant_id=r.grant_id AND charge_ledger_id=r.charge_ledger_id AND case_id=o.case_id AND remaining>=o.amount;
    IF NOT FOUND THEN RAISE EXCEPTION 'original_event_winnings_overlap_return_missing';END IF;
    UPDATE public.ca_promo_profit_integrity_overlap SET amount=amount-o.amount WHERE grant_id=r.grant_id AND case_id=o.case_id AND club_id=r.club_id AND user_id=r.user_id AND kind='event' AND entity_id=r.tournament_id AND amount>=o.amount;
    IF NOT FOUND THEN RAISE EXCEPTION 'original_event_winnings_overlap_position_missing';END IF;
    INSERT INTO public.ca_promo_profit_integrity_overlap VALUES(r.grant_id,o.case_id,club,v_user,dest_kind,dest_id,o.amount) ON CONFLICT(grant_id,case_id,club_id,user_id,kind,entity_id) DO UPDATE SET amount=public.ca_promo_profit_integrity_overlap.amount+EXCLUDED.amount;
   END LOOP;
  END IF;
  IF p_source IS NOT NULL AND NOT v_is_freeroll THEN
   SELECT COALESCE(sum(x.amount),0) INTO principal_return FROM public.ca_promo_profit_event_principal_returns x WHERE x.ledger_id=l.id AND x.earning_receipt_id=b.earning_receipt_id AND x.grant_id=b.grant_id AND x.charge_ledger_id=b.charge_ledger_id;
   new_amount:=GREATEST(b.principal_amount+b.profit_amount-principal_return-capital,0);
   new_by_grant:=jsonb_set(new_by_grant,ARRAY[b.grant_id::text],to_jsonb(COALESCE((new_by_grant->>b.grant_id::text)::numeric,0)+new_amount));
  END IF;
 END LOOP;
 FOR b IN SELECT key::uuid grant_id,value::numeric amount FROM jsonb_each_text(new_by_grant) ORDER BY key LOOP
  IF b.amount>0 THEN n:=public.fn_ca_promo_profit_credit_owned('tournament_win',l.id,b.grant_id,club,v_user,dest_kind,dest_id,b.amount);created:=created+n;END IF;
 END LOOP;
 INSERT INTO public.ca_promo_profit_event_winnings_receipts VALUES(l.id,p_source,v_user,club,dest_kind,dest_id,total,created);
 IF dest_kind='event' THEN PERFORM public.fn_ca_promo_profit_record_nonwallet_event(l.id,v_user);END IF;
 IF dest_kind='player_wallet' AND public.fn_ca_promo_restrictions_exceed_capacity(club,v_user,dest_kind,dest_id,(SELECT chip_balance FROM public.club_members m WHERE m.club_id=club AND m.user_id=v_user)) THEN RAISE EXCEPTION 'original_event_winnings_restrictions_exceed_physical_wallet';END IF;
 IF dest_kind='ticket' AND public.fn_ca_promo_restrictions_exceed_capacity(club,v_user,dest_kind,dest_id,(SELECT CASE WHEN t.status='issued' THEN t.value ELSE 0 END FROM public.tournament_tickets t WHERE t.id=dest_id AND t.holder_id=v_user)) THEN RAISE EXCEPTION 'original_event_winnings_restrictions_exceed_physical_ticket';END IF;
END $function$;

REVOKE ALL ON FUNCTION public.fn_ca_promo_profit_realize_event(uuid, uuid, text, uuid) FROM PUBLIC, anon, authenticated, service_role;

-- 4. Track every freeroll tournament_prize and bounty wallet payout as promo chips.
CREATE OR REPLACE FUNCTION public.fn_ca_promo_custody_on_ledger()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE uid uuid;dest text;dest_id uuid;debit jsonb;moved numeric:=0;
BEGIN
 IF NEW.amount<=0 OR NEW.club_id IS NULL OR COALESCE(NEW.status,'posted')<>'posted' THEN RETURN NULL; END IF;
 IF NOT EXISTS(SELECT 1 FROM public.ca_promo_play_through_settings WHERE id AND enforced_from<=clock_timestamp()) THEN RETURN NULL; END IF;
 IF NEW.to_type='agent_wallet' AND (NEW.from_type='promo_wallet'
  OR (NEW.from_type='union_wallet' AND NEW.from_label='union_wallets.promo_wallet'))
  AND NEW.category NOT IN('settlement','reversal','refund','correction','adjustment') THEN
  PERFORM public.fn_ca_promo_play_through_record_grant(NEW.club_id,NEW.to_entity_id,NEW.amount,
   'agent_promo','chip_ledger:'||NEW.id,NEW.id,NEW.from_type,NEW.from_entity_id,NULL);
 END IF;
 IF NEW.from_type IN('player_wallet','agent_wallet') THEN
  uid:=NEW.from_entity_id;
  -- Own-wallet and cash-table admissions run at their original balance owner,
  -- which supplies exact source balance. Never guess it from this ledger hook.
  IF NEW.to_type='prize_liability' AND NEW.category IN('tournament_buyin','tournament_rebuy','rebuy','reentry','addon') THEN dest:='event';dest_id:=NEW.to_entity_id;
  END IF;
  IF dest IS NOT NULL THEN
   PERFORM public.fn_ca_promo_profit_prelock_source(NEW.club_id,uid,NEW.from_type,uid);
   -- 20261119175942: dest='event' delegates settle/state once to fn_ca_promo_fund_from_balance
   -- (and only when open-grant principal custody exists in the source wallet).
   IF dest<>'event' THEN
    PERFORM public.fn_ca_promo_play_through_settle(NEW.club_id,uid);
   END IF;
   IF dest='event' THEN
    debit:=NULLIF(current_setting('app.ca_promo_wallet_debit',true),'')::jsonb;
    IF debit->>'user_id' IS DISTINCT FROM uid::text OR debit->>'club_id' IS DISTINCT FROM NEW.club_id::text
     OR debit->>'category' IS DISTINCT FROM NEW.category OR debit->>'tournament_id' IS DISTINCT FROM NEW.to_entity_id::text
     OR (debit->>'amount')::numeric IS DISTINCT FROM NEW.amount
     OR COALESCE(NULLIF(debit->>'operation_key',''),NULLIF(debit->>'context_token','')) IS NULL THEN
     RAISE EXCEPTION 'original_tournament_promo_balance_required'; END IF;
    moved:=public.fn_ca_promo_fund_from_balance(NEW.id,(debit->>'balance_before')::numeric,dest,dest_id);
   ELSE
    moved:=public.fn_ca_promo_move_custody(NEW.club_id,uid,NEW.from_type,uid,dest,dest_id,NEW.amount);
   END IF;
   IF dest='event' THEN
    PERFORM public.fn_ca_promo_record_event_charge(NEW.id);
    PERFORM public.fn_ca_promo_capture_entry_funding(NEW.id,moved);
   END IF;
  END IF;
 ELSIF NEW.to_type='player_wallet' AND NEW.from_type IN('table_stack','prize_liability') THEN
  uid:=NEW.to_entity_id;
  dest:=CASE NEW.from_type WHEN 'table_stack' THEN 'table_stack' ELSE 'event' END;
  -- 20261119175941: tournament prize, bounty and refund credits (dest='event')
  -- never settle promo progress inside a payout; hourly sweep and live cash-out release.
  IF NEW.category='table_cashout' THEN
   PERFORM public.fn_ca_promo_profit_prelock_source(NEW.club_id,uid,'table_stack',NEW.from_entity_id);
   PERFORM public.fn_ca_promo_play_through_settle(NEW.club_id,uid);
  END IF;
  IF dest='event' THEN
   PERFORM public.fn_ca_promo_realize_event_principal(NEW.id);
   PERFORM public.fn_ca_promo_integrity_realize_event(NEW.id);
   IF NEW.category IN('refund','tournament_refund') THEN PERFORM public.fn_ca_promo_profit_realize_event(NEW.id,NULL,'player_wallet',NEW.to_entity_id);END IF;
   -- FREEROLL_WINNINGS_ARE_PROMO_CHIPS_20261219
   IF NEW.category IN('tournament_prize','bounty')
      AND public.fn_ca_promo_is_freeroll_tournament(COALESCE(NEW.from_entity_id,NEW.tournament_id)) THEN
    PERFORM public.fn_ca_promo_record_freeroll_winnings_grant(NEW.id,'player_wallet',NEW.to_entity_id,NEW.club_id,NEW.to_entity_id);
   END IF;
  ELSIF NEW.category='table_cashout' THEN
   PERFORM public.fn_ca_promo_profit_cashout(NEW.id);
   PERFORM public.fn_ca_promo_integrity_move(NEW.club_id,uid,'table_stack',NEW.from_entity_id,'player_wallet',uid,NEW.amount);
   PERFORM public.fn_ca_promo_move_custody(NEW.club_id,uid,dest,NEW.from_entity_id,'player_wallet',uid,NEW.amount);
  END IF;
 END IF;
 RETURN NULL;
END $function$;

REVOKE ALL ON FUNCTION public.fn_ca_promo_custody_on_ledger() FROM PUBLIC, anon, authenticated, service_role;

-- 5. Track freeroll satellite non-wallet awards (direct seats and tickets,
--    excluding refunded ticket returns) as promo principal in event/ticket custody.
CREATE OR REPLACE FUNCTION public.fn_ca_promo_nonwallet_entry()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE uid uuid;promo numeric:=0;earning_club uuid;freeroll_extra numeric:=0;
BEGIN
 IF NOT EXISTS(SELECT 1 FROM public.ca_promo_play_through_settings WHERE id AND enforced_from<=clock_timestamp())
  OR NEW.amount<=0 OR COALESCE(NEW.status,'posted')<>'posted' THEN RETURN NULL; END IF;
 uid:=(NEW.metadata->>'user_id')::uuid;
 IF NEW.from_type='escrow' AND NEW.to_type='prize_liability' AND NEW.category='ticket_redeem' THEN
  IF uid IS NULL OR NOT EXISTS(SELECT 1 FROM public.tournament_tickets t WHERE t.id=NEW.from_entity_id AND t.holder_id=uid AND t.club_id=NEW.club_id) THEN
   RAISE EXCEPTION 'promo_ticket_direct_entry_original_holder_missing'; END IF;
  SELECT scope.club_id INTO earning_club FROM public.fn_ca_promo_entry_charge_identity(NEW.id) scope;
  IF EXISTS (
    SELECT 1
      FROM public.ca_promo_principal_custody c
      JOIN public.ca_promo_play_through_grants g ON g.id = c.grant_id
     WHERE g.club_id = earning_club
       AND g.user_id = uid
       AND g.closed_at IS NULL
       AND c.kind = 'ticket'
       AND c.entity_id = NEW.from_entity_id
       AND c.amount > 0
  ) THEN
    PERFORM public.fn_ca_promo_play_through_settle(earning_club,uid);
  END IF;
  PERFORM public.fn_ca_promo_profit_snapshot_ticket(NEW.id);
  promo:=public.fn_ca_promo_move_custody(earning_club,uid,'ticket',NEW.from_entity_id,'event',NEW.to_entity_id,NEW.amount);
  INSERT INTO public.ca_promo_event_realization_receipts VALUES(NEW.id,NEW.to_entity_id,earning_club,uid,NEW.amount,promo);
  PERFORM public.fn_ca_promo_record_event_charge(NEW.id);
  PERFORM public.fn_ca_promo_integrity_roll_source(NEW.id,uid,promo);
  PERFORM public.fn_ca_promo_profit_apply_ticket(NEW.id,'event',NEW.to_entity_id);
  PERFORM public.fn_ca_promo_capture_entry_funding(NEW.id,promo);
 ELSIF NEW.from_type='prize_liability' AND NEW.to_type='prize_liability' AND NEW.category='tournament_buyin' THEN
  IF uid IS NULL THEN RAISE EXCEPTION 'promo_satellite_entry_original_holder_missing'; END IF;
  promo:=public.fn_ca_promo_roll_event_principal(NEW.id,uid,'event');
  -- FREEROLL_WINNINGS_ARE_PROMO_CHIPS_20261219
  IF public.fn_ca_promo_is_freeroll_tournament(NEW.from_entity_id) THEN
   PERFORM public.fn_ca_promo_integrity_roll_source(NEW.id,uid,promo);
   SELECT r.club_id INTO earning_club FROM public.ca_promo_event_realization_receipts r WHERE r.ledger_id=NEW.id;
   freeroll_extra:=public.fn_ca_promo_record_freeroll_winnings_grant(NEW.id,'event',NEW.to_entity_id,COALESCE(earning_club,NEW.club_id),uid);
   promo:=promo+COALESCE(freeroll_extra,0);
   PERFORM public.fn_ca_promo_record_event_charge(NEW.id);
   PERFORM public.fn_ca_promo_capture_entry_funding(NEW.id,promo);
  ELSE
   PERFORM public.fn_ca_promo_record_event_charge(NEW.id);
   PERFORM public.fn_ca_promo_integrity_roll_source(NEW.id,uid,promo);
   PERFORM public.fn_ca_promo_capture_entry_funding(NEW.id,promo);
  END IF;
 ELSIF NEW.from_type='prize_liability' AND NEW.to_type='escrow' AND NEW.category='ticket_issue' THEN
  IF uid IS NULL THEN RAISE EXCEPTION 'promo_satellite_ticket_original_holder_missing'; END IF;
  promo:=public.fn_ca_promo_roll_event_principal(NEW.id,uid,'ticket');
  PERFORM public.fn_ca_promo_integrity_roll_source(NEW.id,uid,promo);
  IF COALESCE(NEW.metadata->>'kind','')<>'tournament_entry_ticket_return'
     AND public.fn_ca_promo_is_freeroll_tournament(NEW.from_entity_id) THEN
   SELECT r.club_id INTO earning_club FROM public.ca_promo_event_realization_receipts r WHERE r.ledger_id=NEW.id;
   PERFORM public.fn_ca_promo_record_freeroll_winnings_grant(
     NEW.id,'ticket',COALESCE(NULLIF(NEW.metadata->>'ticket_id','')::uuid,NEW.to_entity_id),COALESCE(earning_club,NEW.club_id),uid);
  END IF;
 END IF;
 RETURN NULL;
END $function$;

REVOKE ALL ON FUNCTION public.fn_ca_promo_nonwallet_entry() FROM PUBLIC, anon, authenticated, service_role;

-- @probe-for: public.fn_ca_promo_is_freeroll_tournament
DO $probe$
DECLARE v_res boolean;
BEGIN
  v_res := public.fn_ca_promo_is_freeroll_tournament(gen_random_uuid());
  IF v_res IS DISTINCT FROM false THEN
    RAISE EXCEPTION 'fn_ca_promo_is_freeroll_tournament probe unexpected: %', v_res;
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_ca_promo_record_freeroll_winnings_grant
DO $probe$
DECLARE v_amt numeric;
BEGIN
  v_amt := public.fn_ca_promo_record_freeroll_winnings_grant(
    gen_random_uuid(), 'player_wallet', gen_random_uuid(), gen_random_uuid(), gen_random_uuid()
  );
  IF v_amt IS DISTINCT FROM 0 THEN
    RAISE EXCEPTION 'fn_ca_promo_record_freeroll_winnings_grant probe unexpected: %', v_amt;
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

-- @probe-for: public.fn_ca_promo_profit_realize_event
DO $probe$
BEGIN
  BEGIN
    PERFORM public.fn_ca_promo_profit_realize_event(gen_random_uuid(), NULL, 'player_wallet', gen_random_uuid());
  EXCEPTION WHEN no_data_found THEN
    NULL;
  END;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

DO $postimage$
DECLARE r record;
BEGIN
  FOR r IN SELECT * FROM (VALUES
    ('public.fn_ca_promo_profit_realize_event(uuid,uuid,text,uuid)', '2769650a593fb7162ac28ae2082d6429'),
    ('public.fn_ca_promo_custody_on_ledger()', 'caad24b95c2d7097d7b0e094a832dd34'),
    ('public.fn_ca_promo_nonwallet_entry()', '6bea5d4c989b1546c85319a3dca73106')
  ) AS t(sig, expected) LOOP
    IF md5(pg_get_functiondef(r.sig::regprocedure)) IS DISTINCT FROM r.expected THEN
      RAISE EXCEPTION 'freeroll-promo-chips: post-image drift on % (got %, expected %)',
        r.sig, md5(pg_get_functiondef(r.sig::regprocedure)), r.expected;
    END IF;
  END LOOP;
END $postimage$;

DO $reconcile_blackbet$
DECLARE
  v_club               uuid := 'a41434bb-8d0c-400a-8f0d-e8b3d65afed4';
  v_user               uuid := '88929a60-439f-4a57-ba5e-a79ea2f5b5a9';
  v_coupon_grant       uuid := '5c3a0185-7859-4443-a8d1-5211a085ea7d';
  v_source_ledger      uuid := '9711dc7e-5cf8-4920-837d-a5a8115a9034';
  v_union_id           uuid := 'fade0000-0000-0000-0000-000000000001';
  v_ref                text := 'freeroll_win_reconcile:e1631579-b2b2-49a2-9baf-58a4092cb725:88929a60-439f-4a57-ba5e-a79ea2f5b5a9';
  v_settings           public.ca_promo_play_through_settings%ROWTYPE;
  v_wallet             numeric := 0;
  v_cycle_start        timestamptz;
  v_now                timestamptz := clock_timestamp();
  v_funded_from_type   text;
  v_funded_from_id     uuid;
  v_ledger_id          uuid;
  v_existing_principal numeric := 0;
  v_other_profit       numeric := 0;
  v_other_review       numeric := 0;
  v_other_overlap      numeric := 0;
  v_other_restrictions numeric := 0;
  v_grant_amount       numeric := 0;
BEGIN
  IF EXISTS (SELECT 1 FROM public.ca_promo_play_through_grants g WHERE g.source_ref = v_ref) THEN
    RETURN;
  END IF;

  SELECT * INTO v_settings FROM public.ca_promo_play_through_settings WHERE id;
  IF NOT FOUND OR v_settings.enforced_from IS NULL OR v_now < v_settings.enforced_from THEN
    RETURN;
  END IF;

  SELECT m.chip_balance
    INTO v_wallet
    FROM public.club_members m
   WHERE m.club_id = v_club AND m.user_id = v_user
     FOR UPDATE;
  IF NOT FOUND THEN
    RETURN;
  END IF;

  SELECT g.cycle_started_at
    INTO v_cycle_start
    FROM public.ca_promo_play_through_grants g
   WHERE g.id = v_coupon_grant
     AND g.club_id = v_club
     AND g.user_id = v_user
     AND g.closed_at IS NULL;
  IF NOT FOUND THEN
    RETURN;
  END IF;

  IF EXISTS (SELECT 1 FROM public.union_wallets uw WHERE uw.union_id = v_union_id) THEN
    v_funded_from_type := 'union_wallet';
    v_funded_from_id := v_union_id;
  ELSIF EXISTS (SELECT 1 FROM public.clubs c WHERE c.id = v_club) THEN
    v_funded_from_type := 'promo_wallet';
    v_funded_from_id := v_club;
  ELSE
    RETURN;
  END IF;

  SELECT l.id INTO v_ledger_id
    FROM public.chip_ledger l
   WHERE l.id = v_source_ledger;

  -- Convert misclassified 2x-only coupon profit custody into full 4x/2x promo principal.
  UPDATE public.ca_promo_profit_custody
     SET amount = 0
   WHERE grant_id = v_coupon_grant
     AND club_id = v_club
     AND user_id = v_user
     AND kind = 'player_wallet'
     AND entity_id = v_user
     AND amount > 0;

  SELECT COALESCE(sum(c.amount), 0) INTO v_existing_principal
    FROM public.ca_promo_principal_custody c
    JOIN public.ca_promo_play_through_grants g ON g.id = c.grant_id
   WHERE c.kind = 'player_wallet'
     AND c.entity_id = v_user
     AND c.amount > 0
     AND g.club_id = v_club
     AND g.user_id = v_user
     AND g.closed_at IS NULL;

  v_other_profit := public.fn_ca_promo_profit_locked_at(v_club, v_user, 'player_wallet', v_user);
  v_other_review := public.fn_ca_promo_integrity_locked_at(v_club, v_user, 'player_wallet', v_user);
  v_other_overlap := public.fn_ca_promo_profit_overlap_at(v_club, v_user, 'player_wallet', v_user);
  v_other_restrictions := GREATEST(v_other_profit + v_other_review - v_other_overlap, 0);
  v_grant_amount := trunc(
    LEAST(275.98, GREATEST(COALESCE(v_wallet, 0) - v_existing_principal - v_other_restrictions, 0)),
    2
  );

  IF v_grant_amount > 0 THEN
    INSERT INTO public.ca_promo_play_through_grants (
      club_id, user_id, amount, remaining, multiplier, source_kind, source_ref,
      source_ledger_id, funded_from_type, funded_from_id,
      cycle_started_at, granted_at, expires_at
    ) VALUES (
      v_club, v_user, v_grant_amount, v_grant_amount,
      v_settings.multiplier,
      'other_promo',
      v_ref,
      v_ledger_id,
      v_funded_from_type,
      v_funded_from_id,
      LEAST(COALESCE(v_cycle_start, v_now), v_now),
      v_now,
      v_now + make_interval(days => v_settings.expiry_days)
    )
    ON CONFLICT ON CONSTRAINT ca_promo_play_through_grants_source_once DO NOTHING;
  END IF;

  IF public.fn_ca_promo_restrictions_exceed_capacity(v_club, v_user, 'player_wallet', v_user, COALESCE(v_wallet, 0)) THEN
    RAISE EXCEPTION 'freeroll-promo-chips: blackbet reconciliation exceeded physical wallet capacity';
  END IF;
END $reconcile_blackbet$;

DO $postcheck$
BEGIN
  IF position('FREEROLL_WINNINGS_ARE_PROMO_CHIPS_20261219' IN pg_get_functiondef('public.fn_ca_promo_is_freeroll_tournament(uuid)'::regprocedure)) = 0
     OR position('FREEROLL_WINNINGS_ARE_PROMO_CHIPS_20261219' IN pg_get_functiondef('public.fn_ca_promo_record_freeroll_winnings_grant(uuid,text,uuid,uuid,uuid)'::regprocedure)) = 0
     OR position('FREEROLL_WINNINGS_ARE_PROMO_CHIPS_20261219' IN pg_get_functiondef('public.fn_ca_promo_profit_realize_event(uuid,uuid,text,uuid)'::regprocedure)) = 0
     OR position('FREEROLL_WINNINGS_ARE_PROMO_CHIPS_20261219' IN pg_get_functiondef('public.fn_ca_promo_custody_on_ledger()'::regprocedure)) = 0
     OR position('FREEROLL_WINNINGS_ARE_PROMO_CHIPS_20261219' IN pg_get_functiondef('public.fn_ca_promo_nonwallet_entry()'::regprocedure)) = 0 THEN
    RAISE EXCEPTION 'freeroll-promo-chips: post-check marker missing';
  END IF;
  IF EXISTS (
    SELECT 1
      FROM pg_proc p
     WHERE p.oid IN (
       'public.fn_ca_promo_is_freeroll_tournament(uuid)'::regprocedure,
       'public.fn_ca_promo_record_freeroll_winnings_grant(uuid,text,uuid,uuid,uuid)'::regprocedure,
       'public.fn_ca_promo_profit_realize_event(uuid,uuid,text,uuid)'::regprocedure,
       'public.fn_ca_promo_custody_on_ledger()'::regprocedure,
       'public.fn_ca_promo_nonwallet_entry()'::regprocedure
     )
       AND (NOT p.prosecdef OR p.proacl::text IS DISTINCT FROM '{postgres=X/postgres}')
  ) THEN
    RAISE EXCEPTION 'freeroll-promo-chips: SECURITY DEFINER or ACL post-check failed';
  END IF;
END $postcheck$;

COMMIT;
