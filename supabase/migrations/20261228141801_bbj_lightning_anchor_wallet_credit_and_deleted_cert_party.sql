-- 20261228141801_bbj_lightning_anchor_wallet_credit_and_deleted_cert_party.sql
--
-- Version reserved by scripts/new-migration.mjs against origin/main and every
-- remote branch, so it cannot collide with another agent's in-flight work.
--
-- TWO DEC 28, 2026 MONEY-INTEGRITY INCIDENTS FIXED AT THEIR ROOT CAUSE:
--
-- 1. [A5] Queued bbj_payout claim on Lightning tables failing 25x with
--    LIGHTNING_HAND_IN_PROGRESS (incident 80319638, hand 8c93c07e / #63629027,
--    pending_fee_distributions f7ff3d42-a66c-446d-b343-d6b13ff3a0ac):
--    LightningJackpot.ts deliberately queues seatedUserIds: [] because
--    Lightning players hold anchor seats across the cluster, never static
--    table seats. On re-drive, FeeReconciler.ts queried table_seats WHERE
--    left_at IS NULL and promoted Lightning anchor seats back into
--    seatedUserIds. Inside the database, bbj_credit_one_recipient (and the
--    replay loops of fn_bbj_mini_payout and bbj_atomic_payout_v2) then tried
--    to UPDATE table_seats.stack directly, colliding with
--    fn_table_seats_lightning_anchor_guard (PLT01 LIGHTNING_HAND_IN_PROGRESS)
--    on every retry until all 25 attempts exhausted.
--    Fix: smarter_private.fn_bbj_seat_is_lightning_anchor(table_id, user_id)
--    identifies any active table_seats row that anchors an open
--    lightning_pool_session (exited_at IS NULL). bbj_credit_one_recipient
--    skips on-felt table_seats updates for Lightning anchor seats and falls
--    through to the existing atomic club-wallet credit path (which already
--    uses Lightning-aware fn_bbj_recipient_club from 20261203203053). Both
--    fn_bbj_mini_payout and bbj_atomic_payout_v2 replay loops apply the same
--    guard. Existing pg_temp rollback probes continue to work untouched because
--    the helper lives in smarter_private.
--
-- 2. Weekly club accounting incomplete: accounting_invoice_recipient_missing
--    (SQLSTATE 23514, 30 attempts on Cert RH 42074090 / 9e213314 and
--    Cert RH 42254185 / ab6e87f0):
--    PostDeploy certification runs soft-delete their temporary owner profile
--    (profiles.status = 'deleted') after finishing. Both
--    fn_accounting_invoice_party_users AND
--    smarter_private.fn_accounting_party_is_certification_only filtered
--    WHERE p.status IS DISTINCT FROM 'deleted'. When the only owner of a
--    certification club was soft-deleted, raw was empty, so
--    fn_accounting_party_is_certification_only returned FALSE and
--    fn_deliver_accounting_invoice raised accounting_invoice_recipient_missing.
--    Fix: smarter_private.fn_accounting_party_is_certification_only inspects
--    all recorded party identities (including soft-deleted profiles) and
--    returns TRUE iff at least one identity exists and EVERY identity is a
--    reserved certification identity (fn_ca_reserved_certification_identity).
--    Any real owner/admin (active or deleted) makes it return FALSE, so real
--    clubs with deleted owners still refuse as before.
--
-- Function bodies only: no table lock, no data mutation.
--
-- @live-proof: (SELECT to_regprocedure('smarter_private.fn_bbj_seat_is_lightning_anchor(uuid,uuid)') IS NOT NULL AND position('fn_bbj_seat_is_lightning_anchor' IN pg_get_functiondef('public.bbj_credit_one_recipient(uuid,uuid,uuid,numeric,boolean)'::regprocedure)) > 0 AND position('fn_bbj_seat_is_lightning_anchor' IN pg_get_functiondef('public.fn_bbj_mini_payout(uuid,uuid,bigint,text,uuid,uuid,uuid[],uuid[],jsonb)'::regprocedure)) > 0 AND position('fn_bbj_seat_is_lightning_anchor' IN pg_get_functiondef('public.bbj_atomic_payout_v2(uuid,uuid,bigint,numeric,uuid,uuid,uuid[],uuid[],jsonb)'::regprocedure)) > 0 AND position('raw_all' IN pg_get_functiondef('smarter_private.fn_accounting_party_is_certification_only(text,uuid)'::regprocedure)) > 0)

BEGIN;

SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '10s';

DO $preimage$
BEGIN
  IF md5(pg_get_functiondef('public.bbj_credit_one_recipient(uuid,uuid,uuid,numeric,boolean)'::regprocedure))
       IS DISTINCT FROM '9d3c8f13c55a2262c3f7dd35acdfe086' THEN
    RAISE EXCEPTION 'preimage of bbj_credit_one_recipient changed: re-read before editing' USING ERRCODE = '55000';
  END IF;
  IF md5(pg_get_functiondef('public.fn_bbj_mini_payout(uuid,uuid,bigint,text,uuid,uuid,uuid[],uuid[],jsonb)'::regprocedure))
       IS DISTINCT FROM '0340a2106dcaae261c08986a235b4410' THEN
    RAISE EXCEPTION 'preimage of fn_bbj_mini_payout changed: re-read before editing' USING ERRCODE = '55000';
  END IF;
  IF md5(pg_get_functiondef('public.bbj_atomic_payout_v2(uuid,uuid,bigint,numeric,uuid,uuid,uuid[],uuid[],jsonb)'::regprocedure))
       IS DISTINCT FROM '2b86333787a35b4f950bd4c5942b09fe' THEN
    RAISE EXCEPTION 'preimage of bbj_atomic_payout_v2 changed: re-read before editing' USING ERRCODE = '55000';
  END IF;
  IF md5(pg_get_functiondef('smarter_private.fn_accounting_party_is_certification_only(text,uuid)'::regprocedure))
       IS DISTINCT FROM '62f1f44a99718f586079bc1788ea936a' THEN
    RAISE EXCEPTION 'preimage of fn_accounting_party_is_certification_only changed: re-read before editing' USING ERRCODE = '55000';
  END IF;
END
$preimage$;

CREATE OR REPLACE FUNCTION smarter_private.fn_bbj_seat_is_lightning_anchor(p_table_id uuid, p_user_id uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
  -- True when the recipient's active seat on p_table_id anchors an open
  -- Lightning pool session (20261228141801). Lightning anchor seats belong
  -- exclusively to fn_lightning_settle_hand; BBJ payouts must credit the
  -- player's club wallet instead of mutating table_seats.stack.
  SELECT EXISTS (
    SELECT 1
      FROM public.table_seats s
      JOIN public.lightning_pool_session ps
        ON ps.anchor_seat_id = s.id
       AND ps.exited_at IS NULL
     WHERE s.table_id = p_table_id
       AND s.user_id = p_user_id
       AND s.left_at IS NULL
  )
$function$;
REVOKE ALL ON FUNCTION smarter_private.fn_bbj_seat_is_lightning_anchor(uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION smarter_private.fn_bbj_seat_is_lightning_anchor(uuid, uuid) TO service_role;

CREATE OR REPLACE FUNCTION public.bbj_credit_one_recipient(p_payout_id uuid, p_table_id uuid, p_user_id uuid, p_amount numeric, p_seated boolean)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
DECLARE
  v_claimed integer; v_club uuid; v_after numeric; v_key text; v_park_pool uuid; v_kind text; v_parked numeric; v_paid_at timestamptz;
  v_on_felt boolean := false; v_profit_hand uuid; v_is_lightning_anchor boolean := false;
BEGIN
  IF NOT (current_user IN ('postgres', 'supabase_admin') OR COALESCE(auth.role(), '') = 'service_role') THEN
    RAISE EXCEPTION 'bbj_credit_one_recipient is service only' USING ERRCODE = '42501';
  END IF;
  IF p_amount IS NULL OR p_amount <= 0 THEN
    RETURN false;
  END IF;

  v_profit_hand:=public.fn_ca_promo_profit_prepare_bbj(p_payout_id,p_table_id);
  SELECT bp.pool_id, bp.kind INTO v_park_pool, v_kind
    FROM public.bbj_payouts bp WHERE bp.id=p_payout_id AND bp.table_id=p_table_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'jackpot payout/table identity mismatch'; END IF;
  PERFORM 1 FROM public.bbj_pools WHERE id=v_park_pool FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'jackpot funding pool missing'; END IF;
  SELECT u.amount,u.paid_at INTO v_parked,v_paid_at
    FROM public.bbj_unclaimed_shares u
   WHERE u.payout_id=p_payout_id AND u.user_id=p_user_id FOR UPDATE;
  IF v_parked IS NOT NULL AND v_parked <> p_amount THEN
    RAISE EXCEPTION 'parked jackpot amount cannot change on replay';
  END IF;
  IF v_paid_at IS NOT NULL THEN RETURN false; END IF;

  -- DECIDE FIRST, CLAIM SECOND. Under the pool lock an existing row = already credited.
  IF EXISTS (SELECT 1 FROM public.bbj_payout_recipients r
              WHERE r.payout_id=p_payout_id AND r.user_id=p_user_id) THEN
    RETURN false;
  END IF;

  -- Lightning anchor seats are owned by fn_lightning_settle_hand (20261228141801).
  -- Never mutate table_seats.stack on an open Lightning pool anchor; credit
  -- the recipient's club wallet atomically below instead.
  v_is_lightning_anchor := smarter_private.fn_bbj_seat_is_lightning_anchor(p_table_id, p_user_id);

  IF p_seated AND NOT v_is_lightning_anchor THEN
    IF v_profit_hand IS NULL THEN
    UPDATE table_seats
       SET stack = COALESCE(stack, 0) + p_amount
     WHERE table_id = p_table_id AND user_id = p_user_id AND left_at IS NULL RETURNING club_id INTO v_club;
    ELSE
      WITH locked AS MATERIALIZED (
       SELECT s.ctid FROM public.table_seats s
       WHERE s.table_id=p_table_id AND s.user_id=p_user_id AND s.left_at IS NULL
        AND public.fn_ca_promo_profit_try_member(COALESCE(s.club_id,
         (SELECT x.funding_club_id FROM public.cash_participant_funding_receipts x
          WHERE x.operation_kind='buyin' AND x.table_id=p_table_id AND x.account_entity_id=p_user_id
           AND x.seat_joined_at<=now() ORDER BY x.seat_joined_at DESC,x.recorded_at DESC,x.id DESC LIMIT 1)),p_user_id)
       -- @lifecycle-exclusive-lock: preserves existing promo-profit NOWAIT seat lock in bbj_credit_one_recipient
       FOR UPDATE OF s NOWAIT
      ) UPDATE public.table_seats s SET stack=COALESCE(s.stack,0)+p_amount
       FROM locked l WHERE s.ctid=l.ctid RETURNING s.club_id INTO v_club;
    END IF;
    GET DIAGNOSTICS v_claimed = ROW_COUNT;
    IF v_claimed > 1 THEN RAISE EXCEPTION 'multiple active seats for jackpot recipient'; END IF;
    IF v_claimed = 1 THEN
      v_on_felt := true;
      INSERT INTO public.bbj_payout_recipients (payout_id, user_id, amount)
      VALUES (p_payout_id, p_user_id, p_amount) ON CONFLICT (payout_id, user_id) DO NOTHING;
      GET DIAGNOSTICS v_claimed = ROW_COUNT;
      IF v_claimed = 0 THEN RAISE EXCEPTION 'jackpot recipient claimed concurrently despite the pool lock'; END IF;
    END IF;
  END IF;

  IF NOT v_on_felt THEN
  v_key := 'bbj:' || p_payout_id::text || ':' || p_user_id::text;
  IF EXISTS (SELECT 1 FROM public.wallet_credit_idempotency w WHERE w.key = v_key) THEN
    RETURN false;
  END IF;
  v_club := public.fn_bbj_recipient_club(p_payout_id, p_table_id, p_user_id);

  IF v_club IS NULL THEN
    INSERT INTO public.bbj_unclaimed_shares (payout_id,pool_id,table_id,user_id,amount,reason)
    VALUES (p_payout_id,v_park_pool,p_table_id,p_user_id,p_amount,
      'no member record in the club the hand was played through; share returned once to its funding bank and remains owed')
    ON CONFLICT DO NOTHING;
    GET DIAGNOSTICS v_claimed = ROW_COUNT;
    IF v_claimed = 1 THEN
      PERFORM public.fn_ca_declare_ledger('bbj_payout','table_stack',p_table_id,NULL,
        'bbj_park:' || v_key,NULL);
      UPDATE public.bbj_pools
         SET main_balance=main_balance + CASE WHEN v_kind='mini' THEN 0 ELSE p_amount END,
             backup_balance=backup_balance + CASE WHEN v_kind='mini' THEN p_amount ELSE 0 END,
             total_paid_out=total_paid_out-p_amount, updated_at=now()
       WHERE id=v_park_pool;
      PERFORM set_config('app.ledger_category','',true);
      PERFORM set_config('app.ledger_counterparty','',true);
      PERFORM set_config('app.ledger_counterparty_entity','',true);
      PERFORM set_config('app.ledger_idempotency_key','',true);
      -- The owed share is announced where it is created, not found later by a timer.
      INSERT INTO public.financial_alerts (severity, source, message, context)
      VALUES (CASE WHEN public.fn_ca_is_cert_account(p_user_id) THEN 'info' ELSE 'warning' END,
        'bbj_share_parked',
        format('Bad Beat Jackpot share %s owed to %s is parked: no member record in the club the hand was played through. Funds are back in the jackpot bank; the payout replay redeems it once a receiving club exists.', p_amount, p_user_id),
        jsonb_build_object('payout_id', p_payout_id, 'table_id', p_table_id, 'user_id', p_user_id,
                           'amount', p_amount, 'pool_id', v_park_pool));
    END IF;
    RAISE WARNING 'bbj_credit_one_recipient: parked % for % (no club wallet resolves at table %); the rest of the payout stands',
      p_amount, p_user_id, p_table_id;
    RETURN false;
  END IF;

  INSERT INTO public.wallet_credit_idempotency (key, user_id, amount)
  VALUES (v_key, p_user_id, p_amount)
  ON CONFLICT (key) DO NOTHING;
  GET DIAGNOSTICS v_claimed = ROW_COUNT;
  IF v_claimed = 0 THEN
    RETURN false;
  END IF;
  INSERT INTO public.bbj_payout_recipients (payout_id, user_id, amount)
  VALUES (p_payout_id, p_user_id, p_amount) ON CONFLICT (payout_id, user_id) DO NOTHING;
  GET DIAGNOSTICS v_claimed = ROW_COUNT;
  IF v_claimed = 0 THEN RAISE EXCEPTION 'jackpot recipient claimed concurrently despite the pool lock'; END IF;

  PERFORM public.fn_ensure_club_wallet(p_user_id, v_club);
  PERFORM public.fn_ca_declare_ledger('bbj_payout', 'table_stack', p_table_id, NULL, v_key, NULL);
  IF v_profit_hand IS NULL THEN
  UPDATE public.club_members
     SET chip_balance = COALESCE(chip_balance, 0) + p_amount, updated_at = now()
   WHERE user_id = p_user_id AND club_id = v_club
   RETURNING chip_balance INTO v_after;
  ELSE
    WITH locked AS MATERIALIZED (
     SELECT cm.ctid FROM public.club_members cm WHERE cm.user_id=p_user_id AND cm.club_id=v_club
      AND public.fn_ca_promo_profit_try_member(v_club,p_user_id) FOR UPDATE OF cm NOWAIT
    ) UPDATE public.club_members cm SET chip_balance=COALESCE(cm.chip_balance,0)+p_amount,updated_at=now()
     FROM locked l WHERE cm.ctid=l.ctid RETURNING cm.chip_balance INTO v_after;
  END IF;
  PERFORM set_config('app.ledger_category', '', true);
  PERFORM set_config('app.ledger_counterparty', '', true);
  PERFORM set_config('app.ledger_counterparty_entity', '', true);
  PERFORM set_config('app.ledger_idempotency_key', '', true);
  IF v_after IS NULL THEN
    RAISE EXCEPTION 'bbj_credit_one_recipient: the club wallet for % in % did not take the credit', p_user_id, v_club;
  END IF;
  INSERT INTO public.chip_transactions (club_id, from_user_id, to_user_id, amount, transaction_type, notes, balance_after, table_id)
  VALUES (v_club, NULL, p_user_id, p_amount, 'bbj_payout',
          CASE WHEN v_is_lightning_anchor
               THEN 'Bad Beat Jackpot share paid to your club wallet (Lightning pool)'
               ELSE 'Bad Beat Jackpot share paid to your club wallet (you had left the table)'
          END, v_after, p_table_id);
  END IF;

  IF v_parked IS NOT NULL THEN
    PERFORM public.fn_ca_declare_ledger('bbj_payout','table_stack',p_table_id,NULL,
      'bbj_redeem:' || p_payout_id::text || ':' || p_user_id::text,NULL);
    UPDATE public.bbj_pools
       SET main_balance=main_balance - CASE WHEN v_kind='mini' THEN 0 ELSE p_amount END,
           backup_balance=backup_balance - CASE WHEN v_kind='mini' THEN p_amount ELSE 0 END,
           total_paid_out=total_paid_out+p_amount, updated_at=now()
     WHERE id=v_park_pool
       AND CASE WHEN v_kind='mini' THEN backup_balance ELSE main_balance END >= p_amount;
    IF NOT FOUND THEN RAISE EXCEPTION 'parked jackpot share lacks its original funding'; END IF;
    PERFORM set_config('app.ledger_category','',true);
    PERFORM set_config('app.ledger_counterparty','',true);
    PERFORM set_config('app.ledger_counterparty_entity','',true);
    PERFORM set_config('app.ledger_idempotency_key','',true);
    UPDATE public.bbj_unclaimed_shares SET paid_at=now(),
      paid_note=CASE WHEN v_on_felt THEN 'credited to table seat; funding reclaimed once'
                    ELSE 'credited to club wallet; funding reclaimed once' END
     WHERE payout_id=p_payout_id AND user_id=p_user_id;
  END IF;

  IF v_club IS NULL THEN
    v_club := public.fn_bbj_recipient_club(p_payout_id, p_table_id, p_user_id);
  END IF;
  IF v_club IS NULL THEN RAISE EXCEPTION 'Paid jackpot reporting requires its receiving club'; END IF;
  PERFORM public.fn_ca_promo_profit_realize_bbj(p_payout_id,p_table_id,p_user_id,p_amount,v_club,v_on_felt);
  INSERT INTO public.bbj_recipient_reporting_owners(payout_id,user_id,club_id,game_variant,source)
  SELECT b.id,p_user_id,v_club,lower(coalesce(b.metadata->>'variant',h.game_variant,t.game_variant,t.game_type)),
    CASE WHEN v_on_felt THEN 'committed_seat_credit' ELSE 'committed_wallet_credit' END
  FROM public.bbj_payouts b LEFT JOIN public.hand_history h ON h.id=b.hand_id
  LEFT JOIN public.tables t ON t.id=p_table_id WHERE b.id=p_payout_id;
  PERFORM public.fn_publish_member_record_user(p_user_id);
  RETURN true;
END;
$function$;
REVOKE ALL ON FUNCTION public.bbj_credit_one_recipient(uuid, uuid, uuid, numeric, boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.bbj_credit_one_recipient(uuid, uuid, uuid, numeric, boolean) TO service_role;

CREATE OR REPLACE FUNCTION public.fn_bbj_mini_payout(p_pool_id uuid, p_table_id uuid, p_hand_number bigint, p_tier_id text, p_loser_user_id uuid, p_winner_user_id uuid, p_dealt_in_ids uuid[], p_seated_ids uuid[], p_metadata jsonb DEFAULT '{}'::jsonb)
 RETURNS TABLE(applied boolean, already_paid boolean, refused text, payout_id uuid, total_payout numeric, loser_share numeric, winner_share numeric, table_share numeric, per_player_share numeric, backup_after numeric)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
DECLARE
  v_backup numeric; v_floor numeric; v_amount numeric; v_enabled boolean;
  v_total numeric; v_loser numeric; v_winner numeric; v_table numeric; v_per numeric;
  v_payout_id uuid; v_existing uuid; v_table_ids uuid[]; v_n_table integer;
  v_club_id uuid; v_uid uuid; v_remainder numeric; v_hand_id uuid;
  v_loser_name text; v_winner_name text; v_pending record;
  v_pool_mini_enabled boolean;
BEGIN
  IF NOT (current_user IN ('postgres', 'supabase_admin') OR COALESCE(auth.role(), '') = 'service_role') THEN
    RAISE EXCEPTION 'fn_bbj_mini_payout is service only' USING ERRCODE = '42501';
  END IF;

  IF EXISTS (SELECT 1 FROM public.ca_payout_freeze f
              WHERE f.scope = 'bbj_payouts' AND f.cleared_at IS NULL) THEN
    RAISE EXCEPTION 'payout_frozen: jackpot payouts are frozen by the kill switch (ca_payout_freeze scope bbj_payouts); the engine retries when it is cleared'
      USING ERRCODE = 'P0404';
  END IF;

  IF p_pool_id IS NULL OR p_table_id IS NULL OR p_hand_number IS NULL
     OR p_loser_user_id IS NULL OR p_winner_user_id IS NULL
     OR p_loser_user_id = p_winner_user_id THEN
    RAISE EXCEPTION 'mini jackpot requires a hand and two distinct recipients'
      USING ERRCODE = '22023';
  END IF;

  SELECT COALESCE(backup_balance,0), COALESCE(mini_reserve_floor, 0), club_id,
         COALESCE(mini_enabled, true)
    INTO v_backup, v_floor, v_club_id, v_pool_mini_enabled
    FROM public.bbj_pools WHERE id = p_pool_id FOR UPDATE;
  IF NOT FOUND THEN
    RETURN QUERY SELECT false, false, 'pool_not_found'::text, NULL::uuid,
      0::numeric,0::numeric,0::numeric,0::numeric,0::numeric, 0::numeric;
    RETURN;
  END IF;

  /* IDEMPOTENT ON THE HAND, and BEFORE the switch is tested: a club that turns
     its mini off after a hit was queued must still have that hit's parked
     shares settled. The switch decides whether a NEW mini is owed, never
     whether an owed one is paid. */
  SELECT id INTO v_existing FROM public.bbj_payouts
   WHERE pool_id = p_pool_id AND table_id = p_table_id AND hand_number = p_hand_number LIMIT 1;
  IF v_existing IS NOT NULL THEN
    SELECT bp.total_amount, bp.loser_share, bp.winner_share, bp.table_share, bp.table_player_count
      INTO v_total, v_loser, v_winner, v_table, v_n_table
      FROM public.bbj_payouts bp WHERE bp.id = v_existing;
    FOR v_pending IN SELECT u.user_id,u.amount FROM public.bbj_unclaimed_shares u
      WHERE u.payout_id=v_existing AND u.paid_at IS NULL ORDER BY u.user_id
    LOOP
      PERFORM public.bbj_credit_one_recipient(v_existing,p_table_id,v_pending.user_id,v_pending.amount,
        EXISTS(SELECT 1 FROM public.table_seats s WHERE s.table_id=p_table_id
          AND s.user_id=v_pending.user_id AND s.left_at IS NULL)
        AND NOT smarter_private.fn_bbj_seat_is_lightning_anchor(p_table_id, v_pending.user_id));
    END LOOP;
    SELECT COALESCE(backup_balance,0) INTO v_backup FROM public.bbj_pools WHERE id = p_pool_id;
    RETURN QUERY SELECT false, true, NULL::text, v_existing, v_total, v_loser, v_winner,
      v_table, CASE WHEN v_n_table > 0 THEN v_table / v_n_table ELSE 0::numeric END, v_backup;
    RETURN;
  END IF;

  /* THE CLUB'S OWN SWITCH (Dan 2026-09-11). Read from the row locked above, so
     it cannot change between this test and the debit below. A refusal here is
     recorded as a near miss by the engine, exactly like the floor refusal. */
  IF NOT v_pool_mini_enabled THEN
    RETURN QUERY SELECT false, false, 'mini_disabled_for_club'::text, NULL::uuid,
      0::numeric,0::numeric,0::numeric,0::numeric,0::numeric, v_backup;
    RETURN;
  END IF;

  SELECT amount, enabled INTO v_amount, v_enabled
    FROM public.bbj_mini_tiers WHERE tier_id = p_tier_id;
  IF NOT FOUND THEN
    RETURN QUERY SELECT false, false, 'no_mini_amount_for_tier'::text, NULL::uuid,
      0::numeric,0::numeric,0::numeric,0::numeric,0::numeric, 0::numeric;
    RETURN;
  END IF;
  IF NOT v_enabled THEN
    RETURN QUERY SELECT false, false, 'mini_disabled_for_tier'::text, NULL::uuid,
      0::numeric,0::numeric,0::numeric,0::numeric,0::numeric, 0::numeric;
    RETURN;
  END IF;

  IF v_backup - public.fn_bbj_parked_reserve(p_pool_id,'backup') - v_amount < v_floor THEN
    RETURN QUERY SELECT false, false, 'reserve_at_floor'::text, NULL::uuid,
      0::numeric,0::numeric,0::numeric,0::numeric,0::numeric, v_backup;
    RETURN;
  END IF;

  SELECT COALESCE(array_agg(DISTINCT x ORDER BY x), ARRAY[]::uuid[]) INTO v_table_ids
    FROM unnest(COALESCE(p_dealt_in_ids, ARRAY[]::uuid[])) AS x
   WHERE x IS NOT NULL AND x <> p_loser_user_id AND x <> p_winner_user_id;
  v_n_table := COALESCE(array_length(v_table_ids, 1), 0);

  v_total  := round(v_amount, 2);
  v_loser  := round(v_total * 0.50, 2);
  v_winner := round(v_total * 0.25, 2);
  v_table  := round(v_total - v_loser - v_winner, 2);
  IF v_n_table > 0 THEN
    v_per := round(v_table / v_n_table, 2);
    v_remainder := v_table - v_per * v_n_table;
    v_loser := v_loser + v_remainder;
    v_table := v_per * v_n_table;
  ELSE
    v_per := 0;
    v_loser := round(v_loser + v_table, 2);
    v_table := 0;
  END IF;

  IF v_loser < 0 OR v_winner < 0 OR v_table < 0
     OR v_loser + v_winner + v_table <> v_total THEN
    RAISE EXCEPTION 'mini jackpot allocation does not conserve its funded total';
  END IF;

  SELECT id INTO v_hand_id FROM public.hand_history
   WHERE table_id = p_table_id AND hand_number = p_hand_number
   ORDER BY created_at DESC LIMIT 1;

  PERFORM public.fn_ca_declare_ledger('bbj_payout', 'table_stack', p_table_id, NULL,
            'bbj_mini:' || p_pool_id::text || ':' || p_table_id::text || ':' || p_hand_number::text, NULL);
  UPDATE public.bbj_pools
     SET backup_balance = GREATEST(0, COALESCE(backup_balance,0) - v_total),
         total_paid_out = COALESCE(total_paid_out, 0) + v_total,
         updated_at = now()
   WHERE id = p_pool_id
   RETURNING COALESCE(backup_balance,0) INTO v_backup;
  PERFORM set_config('app.ledger_category', '', true);
  PERFORM set_config('app.ledger_counterparty', '', true);
  PERFORM set_config('app.ledger_counterparty_entity', '', true);
  PERFORM set_config('app.ledger_idempotency_key', '', true);

  INSERT INTO public.bbj_payouts
    (pool_id, hand_id, table_id, hand_number, winner_user_id, loser_user_id,
     total_amount, winner_share, loser_share, table_share, table_player_count, kind, metadata)
  VALUES (p_pool_id, v_hand_id, p_table_id, p_hand_number, p_winner_user_id, p_loser_user_id,
          v_total, v_winner, v_loser, v_table, v_n_table, 'mini',
          COALESCE(p_metadata, '{}'::jsonb) || jsonb_build_object('tier_id', p_tier_id, 'funded_from', 'backup_reserve'))
  RETURNING id INTO v_payout_id;

  PERFORM public.bbj_credit_one_recipient(v_payout_id, p_table_id, p_loser_user_id, v_loser,
            p_loser_user_id = ANY(COALESCE(p_seated_ids, ARRAY[]::uuid[])));
  PERFORM public.bbj_credit_one_recipient(v_payout_id, p_table_id, p_winner_user_id, v_winner,
            p_winner_user_id = ANY(COALESCE(p_seated_ids, ARRAY[]::uuid[])));
  IF v_n_table > 0 AND v_per > 0 THEN
    FOREACH v_uid IN ARRAY v_table_ids LOOP
      PERFORM public.bbj_credit_one_recipient(v_payout_id, p_table_id, v_uid, v_per,
                v_uid = ANY(COALESCE(p_seated_ids, ARRAY[]::uuid[])));
    END LOOP;

  END IF;

  SELECT COALESCE(public.fn_arena_name(pr.alias, pr.username, pr.display_name,
                                       pr.first_name, pr.last_name, pr.full_name),
                  pr.username, 'Player')
    INTO v_loser_name FROM public.profiles pr WHERE pr.id = p_loser_user_id;
  SELECT COALESCE(public.fn_arena_name(pr.alias, pr.username, pr.display_name,
                                       pr.first_name, pr.last_name, pr.full_name),
                  pr.username, 'Player')
    INTO v_winner_name FROM public.profiles pr WHERE pr.id = p_winner_user_id;

  INSERT INTO public.bbj_winners
    (club_id, pool_id, loser_id, winner_id, loser_payout, winner_payout,
     table_share_payout, total_payout, pool_amount_at_hit, stakes_tier,
     table_id, hand_number, awarded_at, winner_display_name, loser_display_name, kind)
  VALUES (v_club_id, p_pool_id, p_loser_user_id, p_winner_user_id, v_loser, v_winner,
          v_table, v_total, v_backup + v_total, p_tier_id,
          p_table_id, p_hand_number, now(), v_winner_name, v_loser_name, 'mini')
  ON CONFLICT (pool_id, table_id, hand_number) DO NOTHING;

  RETURN QUERY SELECT true, false, NULL::text, v_payout_id, v_total, v_loser, v_winner,
    v_table, v_per, v_backup;
END;
$function$;
REVOKE ALL ON FUNCTION public.fn_bbj_mini_payout(uuid, uuid, bigint, text, uuid, uuid, uuid[], uuid[], jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_bbj_mini_payout(uuid, uuid, bigint, text, uuid, uuid, uuid[], uuid[], jsonb) TO service_role;

CREATE OR REPLACE FUNCTION public.bbj_atomic_payout_v2(p_pool_id uuid, p_table_id uuid, p_hand_number bigint, p_payout_total_percent numeric, p_loser_user_id uuid, p_winner_user_id uuid, p_dealt_in_ids uuid[], p_seated_ids uuid[], p_metadata jsonb DEFAULT '{}'::jsonb)
 RETURNS TABLE(applied boolean, already_paid boolean, recovered boolean, payout_id uuid, total_payout numeric, loser_share numeric, winner_share numeric, table_share numeric, per_player_share numeric, balance_after numeric)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
DECLARE
  v_main numeric; v_backup numeric;
  v_total numeric; v_loser numeric; v_winner numeric; v_table numeric;
  v_per numeric; v_remainder numeric; v_payout_id uuid; v_existing uuid;
  v_club_id uuid; v_pre_hit_balance numeric; v_winner_name text; v_loser_name text;
  v_table_ids uuid[]; v_n_table integer; v_recovered boolean := false; v_uid uuid;
  v_hand_id uuid; v_pending record; v_reserved numeric;
BEGIN
  IF NOT (current_user IN ('postgres', 'supabase_admin') OR COALESCE(auth.role(), '') = 'service_role') THEN
    RAISE EXCEPTION 'bbj_atomic_payout_v2 is service only' USING ERRCODE = '42501';
  END IF;
  IF p_payout_total_percent IS NULL OR p_payout_total_percent <= 0 OR p_payout_total_percent > 100 THEN
    RAISE EXCEPTION 'bbj payout percent % out of range (0,100]', p_payout_total_percent;
  END IF;
  /* PHASE 6.2 (2026-09-05): the kill switch. An open freeze on jackpot payouts
     refuses the payout with a message the engine's queue retries (it retries
     everything but 'out of range', 'service only' and 42501), so a jackpot
     hit during a freeze is paid the moment the freeze is cleared. */
  IF EXISTS (SELECT 1 FROM public.ca_payout_freeze f WHERE f.scope = 'bbj_payouts' AND f.cleared_at IS NULL) THEN
    RAISE EXCEPTION 'payout_frozen: jackpot payouts are frozen by the kill switch (ca_payout_freeze scope bbj_payouts); the engine retries when it is cleared'
      USING ERRCODE = 'P0404';
  END IF;

  SELECT COALESCE(array_agg(DISTINCT x ORDER BY x), ARRAY[]::uuid[]) INTO v_table_ids
    FROM unnest(COALESCE(p_dealt_in_ids, ARRAY[]::uuid[])) AS x
   WHERE x IS NOT NULL AND x <> p_loser_user_id AND x <> p_winner_user_id;
  v_n_table := COALESCE(array_length(v_table_ids, 1), 0);

  IF p_pool_id IS NULL OR p_table_id IS NULL OR p_hand_number IS NULL
     OR p_loser_user_id IS NULL OR p_winner_user_id IS NULL
     OR p_loser_user_id = p_winner_user_id THEN
    RAISE EXCEPTION 'main jackpot requires a hand and two distinct recipients' USING ERRCODE='22023';
  END IF;
  -- Allocation and replay share the pool lock before reading the hand key.
  PERFORM 1 FROM public.bbj_pools WHERE id=p_pool_id FOR UPDATE;
  SELECT id INTO v_existing FROM bbj_payouts
   WHERE pool_id = p_pool_id AND table_id = p_table_id AND hand_number = p_hand_number LIMIT 1;

  IF v_existing IS NOT NULL THEN
    SELECT bp.total_amount, bp.loser_share, bp.winner_share, bp.table_share, bp.table_player_count
      INTO v_total, v_loser, v_winner, v_table, v_n_table FROM bbj_payouts bp WHERE bp.id=v_existing;
    v_per := CASE WHEN v_n_table>0 THEN v_table/v_n_table ELSE 0 END;
    -- Only durable unpaid obligations can authorize a recovery credit.
    -- Caller-supplied players/amounts never create recipients on replay.
    FOR v_pending IN SELECT u.user_id,u.amount FROM public.bbj_unclaimed_shares u
      WHERE u.payout_id=v_existing AND u.paid_at IS NULL ORDER BY u.user_id
    LOOP
      IF public.bbj_credit_one_recipient(v_existing,p_table_id,v_pending.user_id,v_pending.amount,
        EXISTS(SELECT 1 FROM public.table_seats s WHERE s.table_id=p_table_id
          AND s.user_id=v_pending.user_id AND s.left_at IS NULL)
        AND NOT smarter_private.fn_bbj_seat_is_lightning_anchor(p_table_id, v_pending.user_id)) THEN v_recovered:=true; END IF;
    END LOOP;

    -- A replay is also the second chance to attach the hand: on the first pass
    -- the hand_history insert may have been the step that failed.
    UPDATE bbj_payouts bp
       SET hand_id = h.id
      FROM public.hand_history h
     WHERE bp.id = v_existing AND bp.hand_id IS NULL
       AND h.table_id = p_table_id AND h.hand_number = p_hand_number;

    RETURN QUERY SELECT false, true, v_recovered, v_existing, v_total, v_loser, v_winner, v_table, v_per, NULL::numeric;
    RETURN;
  END IF;

  SELECT main_balance, COALESCE(backup_balance,0) INTO v_main, v_backup FROM bbj_pools WHERE id = p_pool_id FOR UPDATE;
  v_reserved := public.fn_bbj_parked_reserve(p_pool_id,'main');
  v_main := v_main-v_reserved;
  IF v_main IS NULL OR v_main <= 0 THEN
    RETURN QUERY SELECT false, false, false, NULL::uuid, 0::numeric,0::numeric,0::numeric,0::numeric,0::numeric, COALESCE(v_main,0);
    RETURN;
  END IF;

  v_pre_hit_balance := v_main;
  v_total  := ROUND(v_main * (p_payout_total_percent / 100.0), 2);
  -- CLAMP TO MAIN ONLY. The backup jackpot is a reserve and is never a payout
  -- source (Dan, 2026-08-18). This replaces the earlier LEAST(v_total,
  -- main+backup), which had authorised spending the reserve.
  v_total  := LEAST(v_total, v_main);
  v_loser  := ROUND(v_total * 0.50, 2);
  v_winner := ROUND(v_total * 0.25, 2);
  v_table  := ROUND(v_total - v_loser - v_winner, 2);
  IF v_n_table > 0 THEN v_per := ROUND(v_table / v_n_table, 2); ELSE v_per := 0; END IF;
  v_remainder := ROUND(v_table - (v_per * v_n_table), 2);
  v_loser := v_loser + v_remainder;
  v_table := v_per * v_n_table;

  -- THE HAND. Written before the payout by postHandTasks, so it is normally
  -- here. NULL when that step failed, which is exactly the case worth being
  -- able to see.
  SELECT h.id INTO v_hand_id FROM public.hand_history h
   WHERE h.table_id = p_table_id AND h.hand_number = p_hand_number
   ORDER BY h.created_at DESC LIMIT 1;

  INSERT INTO bbj_payouts (pool_id, hand_id, table_id, hand_number, winner_user_id, loser_user_id,
    total_amount, winner_share, loser_share, table_share, table_player_count, metadata)
  VALUES (p_pool_id, v_hand_id, p_table_id, p_hand_number, p_loser_user_id, p_winner_user_id,
    v_total, v_winner, v_loser, v_table, v_n_table, COALESCE(p_metadata, '{}'::jsonb))
  ON CONFLICT (pool_id, table_id, hand_number) DO NOTHING RETURNING id INTO v_payout_id;

  IF v_payout_id IS NULL THEN
    RETURN QUERY SELECT false, true, false, NULL::uuid, 0::numeric,0::numeric,0::numeric,0::numeric,0::numeric, v_main;
    RETURN;
  END IF;

  /* THE PAYOUT IS DECLARED (chip standard Phase 4.3, 2026-09-04): the main
     jackpot pays the felt of the hitting table. Seated recipients hold their
     share on that felt; a departed recipient's share leaves the felt for the
     wallet in bbj_credit_one_recipient, declared there. Before today this
     debit fell to settlement_suspense. */
  PERFORM public.fn_ca_declare_ledger('bbj_payout', 'table_stack', p_table_id, NULL,
                                      'bbj_payout:' || v_payout_id::text, NULL);
  -- MAIN ONLY. backup_balance is deliberately absent from this statement: a
  -- jackpot payout must never touch the reserve.
  UPDATE bbj_pools
     SET main_balance   = GREATEST(0, main_balance - v_total),
         total_paid_out = COALESCE(total_paid_out, 0) + v_total,
         hit_count      = COALESCE(hit_count, 0) + 1,
         last_hit_at    = now(), last_hit_amount = v_total,
         last_winner_id = p_loser_user_id, last_loser_id = p_winner_user_id, updated_at = now()
   WHERE id = p_pool_id RETURNING main_balance, club_id INTO v_main, v_club_id;
  PERFORM set_config('app.ledger_category', '', true);
  PERFORM set_config('app.ledger_counterparty', '', true);
  PERFORM set_config('app.ledger_counterparty_entity', '', true);
  PERFORM set_config('app.ledger_idempotency_key', '', true);

  -- RESEED (Dan 2026-08-18): the back-up jackpot exists so that when a hit
  -- takes 100% of main, the jackpot does not restart at zero. If main is now
  -- empty, TRANSFER the reserve into it. A transfer, not a payout: no player
  -- is ever paid from the reserve, and chips are conserved. Recorded as a
  -- bank move; an empty reserve raises an incident (Phase 4.3).
  IF v_main <= v_reserved THEN
    v_main := GREATEST(v_main, public.fn_bbj_reseed_main_from_backup(p_pool_id));
  END IF;

  PERFORM public.bbj_credit_one_recipient(v_payout_id, p_table_id, p_loser_user_id, v_loser, p_loser_user_id = ANY(p_seated_ids));
  PERFORM public.bbj_credit_one_recipient(v_payout_id, p_table_id, p_winner_user_id, v_winner, p_winner_user_id = ANY(p_seated_ids));
  FOREACH v_uid IN ARRAY v_table_ids LOOP
    PERFORM public.bbj_credit_one_recipient(v_payout_id, p_table_id, v_uid, v_per, v_uid = ANY(p_seated_ids));
  END LOOP;

  SELECT public.fn_arena_name(alias, username, display_name, first_name, last_name, full_name) INTO v_winner_name FROM profiles WHERE id = p_loser_user_id;
  SELECT public.fn_arena_name(alias, username, display_name, first_name, last_name, full_name) INTO v_loser_name FROM profiles WHERE id = p_winner_user_id;

  /* THE CLUB THE HAND WAS PLAYED IN (BBJ audit 2026-09-05). A union pool has
     no club_id of its own, so v_club_id from the pool row above is NULL for
     every union hit and the Previous Winners row said the jackpot happened
     nowhere. The hitting table always knows its club. */
  SELECT t.club_id INTO v_club_id FROM public.tables t WHERE t.id = p_table_id AND t.club_id IS NOT NULL;
  IF v_club_id IS NULL THEN
    SELECT bp2.club_id INTO v_club_id FROM public.bbj_pools bp2 WHERE bp2.id = p_pool_id;
  END IF;
  INSERT INTO bbj_winners (pool_id, club_id, winner_id, loser_id, winner_display_name, loser_display_name,
    winner_hand, loser_hand, winner_payout, loser_payout, table_share_payout, total_payout,
    pool_amount_at_hit, table_id, hand_number, awarded_at)
  VALUES (p_pool_id, v_club_id, p_loser_user_id, p_winner_user_id, v_winner_name, v_loser_name,
    COALESCE(p_metadata->>'winner_hand_name', 'Unknown'), COALESCE(p_metadata->>'loser_hand_name', 'Unknown'),
    v_loser, v_winner, v_table, v_total, v_pre_hit_balance, p_table_id, p_hand_number, now())
  ON CONFLICT DO NOTHING;

  RETURN QUERY SELECT true, false, false, v_payout_id, v_total, v_loser, v_winner, v_table, v_per, v_main;
END;
$function$;
REVOKE ALL ON FUNCTION public.bbj_atomic_payout_v2(uuid, uuid, bigint, numeric, uuid, uuid, uuid[], uuid[], jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.bbj_atomic_payout_v2(uuid, uuid, bigint, numeric, uuid, uuid, uuid[], uuid[], jsonb) TO service_role;

CREATE OR REPLACE FUNCTION smarter_private.fn_accounting_party_is_certification_only(p_kind text, p_id uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
  -- The people of record of fn_accounting_invoice_party_users BEFORE its
  -- certification filter, including soft-deleted certification accounts
  -- (20261130132056, hardened 20261228141801). PostDeploy certification
  -- runs soft-delete their temporary owner profile (profiles.status='deleted')
  -- when finished; filtering status<>'deleted' here made raw empty and
  -- caused fn_deliver_accounting_invoice to raise
  -- accounting_invoice_recipient_missing on Monday close. A party is
  -- certification-only iff it has at least one recorded identity (active or
  -- deleted) and EVERY recorded identity is a reserved certification identity.
  -- Any real owner/admin (active or deleted) makes this return false, so
  -- real clubs with deleted owners still refuse as before.
  WITH raw_all AS (
    SELECT DISTINCT p.id FROM public.profiles p WHERE p.id IN (
      SELECT p_id WHERE p_kind IN ('agent','player')
      UNION SELECT c.owner_id FROM public.clubs c WHERE p_kind = 'club' AND c.id = p_id
      UNION SELECT m.user_id FROM public.club_members m WHERE p_kind = 'club' AND m.club_id = p_id
        AND m.role IN ('owner','co_owner','admin') AND COALESCE(m.status,'active') IN ('active','approved')
        AND m.membership_lifecycle_status = 'active'
      UNION SELECT u.owner_id FROM public.unions u WHERE p_kind = 'union' AND u.id = p_id
      UNION SELECT a.user_id FROM public.union_admins a WHERE p_kind = 'union' AND a.union_id = p_id
        AND public.fn_union_overseer_of_record(p_id, a.user_id)))
  SELECT EXISTS (SELECT 1 FROM raw_all)
     AND NOT EXISTS (SELECT 1 FROM raw_all r WHERE NOT public.fn_ca_reserved_certification_identity(r.id))
$function$;
REVOKE ALL ON FUNCTION smarter_private.fn_accounting_party_is_certification_only(text, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION smarter_private.fn_accounting_party_is_certification_only(text, uuid) TO service_role;

COMMIT;
