-- @live-proof: (SELECT prosrc LIKE '%promo-disburse-op:%' FROM pg_proc WHERE oid = 'public.fn_promo_disburse(text,uuid,text,uuid,numeric,text,uuid,uuid)'::regprocedure)
--
-- 20261211012506_promo_disbursement_holds_its_retry_key_before_it_reads_the_r.sql
--
-- Version reserved by scripts/new-migration.mjs.
--
-- PROMO DISBURSEMENT HOLDS ITS RETRY KEY BEFORE IT READS THE RECEIPT
-- (2026-12-10, security lane W1-C: abuse and race resistance of the money
-- paths). The definition below was read from production's catalog on
-- 2026-12-10 and its md5(pg_get_functiondef) is pinned: if it has changed
-- since, nothing here installs.
--
-- WHAT WAS WRONG:
--   fn_promo_disburse (executable by every signed-in account; it pays only for
--   the union owner, a club owner or co-owner, or the server) is idempotent on
--   its op id by READING chip_transactions for a promo_disbursement row with
--   that op id, and it read that receipt before taking any lock. Nothing
--   unique backs the read (chip_transactions has no unique index on a
--   promo_disbursement op id). Two calls with the same op id - a double click
--   on the owner's send, a retried request, two server jobs replaying the
--   same award - could both read "no receipt"; the club lane is a
--   pg_try_advisory_xact_lock, so the second either failed busy or, when the
--   first had committed in between, went on to debit the promo wallet and
--   credit the player a second time under the same op id.
--
-- WHAT THIS CHANGES:
--   When the caller supplies an op id, the function takes a transaction
--   advisory lock on that op id (blocking) before it reads the receipt. A
--   second call with the same key waits for the first to commit or roll back
--   and then reads its receipt and returns it as a replay. Calls without an op
--   id get a fresh random one and are unaffected. Nothing else in the body
--   changes: authority, amounts, ledger legs and the response are identical.
--   Horses are players: no rule here reads is_horse.
--   Grants are unchanged: CREATE OR REPLACE keeps the installed ACL
--   (authenticated and service_role), so this file states none. Not restating
--   them also keeps it out of the messenger chain's ACL guard
--   (scripts/ci/test-message-notification-intent.py), which it does not touch.
--
-- PROOF: tests/sql/money-races-2026-12-10/run.sh races two sessions with
-- the same op id against a real PostgreSQL, before and after this file.
--
-- WHY NOT THE WINDOW: one function body, no table altered, no table lock.
-- periodic-work: none added.

BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '10s';

DO $pin$
BEGIN
  IF md5(pg_get_functiondef('public.fn_promo_disburse(text,uuid,text,uuid,numeric,text,uuid,uuid)'::regprocedure))
     IS DISTINCT FROM '05904c3ee91fd2929cc9e7acadfa0796' THEN
    RAISE EXCEPTION 'MONEY_RACES_PREIMAGE_CHANGED: fn_promo_disburse is no longer the definition this migration read'
      USING ERRCODE = '55000';
  END IF;
END
$pin$;

CREATE OR REPLACE FUNCTION public.fn_promo_disburse(p_source_kind text, p_source_id uuid, p_target_kind text, p_target_id uuid, p_amount numeric, p_note text DEFAULT NULL::text, p_club_id uuid DEFAULT NULL::uuid, p_op_id uuid DEFAULT NULL::uuid) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
DECLARE
  v_actor    uuid := auth.uid();
  v_service  boolean := public.fn_caller_is_engine();
  v_amt      numeric := round(COALESCE(p_amount, 0), 2);
  v_op       uuid := COALESCE(p_op_id, gen_random_uuid());
  v_src      text := lower(COALESCE(p_source_kind, ''));
  v_tgt      text := lower(COALESCE(p_target_kind, ''));
  v_avail    numeric;
  v_after    numeric;
  v_to_after numeric;
  v_club     uuid;
  v_union    uuid;
  v_prior    record;
  v_tx       uuid;
  v_lands_as text;
  v_member_skip text := current_setting('app.ledger_autoskip_club_members', true);
BEGIN
  IF v_actor IS NULL AND NOT v_service THEN
    RETURN jsonb_build_object('success', false, 'error', 'Not Authenticated');
  END IF;
  IF v_src NOT IN ('union', 'club') THEN
    RETURN jsonb_build_object('success', false, 'error', 'source must be union or club');
  END IF;
  IF v_tgt NOT IN ('club', 'player') THEN
    RETURN jsonb_build_object('success', false, 'error', 'target must be club or player');
  END IF;
  IF v_src = 'club' AND v_tgt = 'club' THEN
    RETURN jsonb_build_object('success', false, 'error', 'a club disburses promo to its players, not to a club');
  END IF;
  IF p_source_id IS NULL OR p_target_id IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'source and target are required');
  END IF;

  -- ONE DISBURSEMENT PER RETRY KEY (2026-12-10). The receipt read below used
  -- to run before any lock, so a second call with the same op id that read
  -- "no receipt" while the first was still open, and then took the club lane
  -- after the first committed, paid a second time. The key is now held first:
  -- the second call waits here for the first to finish and then reads its
  -- receipt (each statement of a read-committed caller takes a new snapshot).
  IF p_op_id IS NOT NULL THEN
    PERFORM pg_advisory_xact_lock(hashtextextended('promo-disburse-op:' || v_op::text, 0));
  END IF;

  SELECT id, amount, metadata INTO v_prior
    FROM chip_transactions
   WHERE transaction_type = 'promo_disbursement'
     AND metadata ->> 'op_id' = v_op::text
   LIMIT 1;
  IF FOUND THEN
    RETURN jsonb_build_object('success', true, 'replayed', true,
      'transaction_id', v_prior.id, 'amount', v_prior.amount,
      'source_after', (v_prior.metadata ->> 'source_after')::numeric,
      'recipient_after', (v_prior.metadata ->> 'recipient_after')::numeric);
  END IF;

  IF v_amt <= 0 THEN
    RETURN jsonb_build_object('success', false, 'error', 'Amount Must Be Greater Than Zero');
  END IF;
  IF v_amt <> round(v_amt, 2) THEN
    RETURN jsonb_build_object('success', false, 'error', 'Chips Move In Hundredths At Most');
  END IF;
  IF v_amt > 1e9 THEN
    RETURN jsonb_build_object('success', false, 'error', 'Amount Exceeds The Single Send Limit');
  END IF;

  IF v_src = 'union' THEN
    v_union := p_source_id;
    IF NOT v_service AND NOT EXISTS (
         SELECT 1 FROM unions u WHERE u.id = v_union AND u.owner_id = v_actor) THEN
      RETURN jsonb_build_object('success', false, 'error', 'Only The Union Owner May Disburse Union Promo');
    END IF;
  ELSE
    v_club := p_source_id;
    IF NOT v_service AND NOT EXISTS (
         SELECT 1 FROM clubs c WHERE c.id = v_club AND c.owner_id = v_actor)
       AND NOT EXISTS (
         SELECT 1 FROM club_members m
          WHERE m.club_id = v_club AND m.user_id = v_actor
            AND m.role IN ('owner', 'co_owner')) THEN
      RETURN jsonb_build_object('success', false, 'error', 'Only The Club Owner May Disburse Club Promo');
    END IF;
  END IF;

  IF v_tgt = 'club' THEN
    IF NOT EXISTS (SELECT 1 FROM union_clubs uc
                    WHERE uc.union_id = v_union AND uc.club_id = p_target_id) THEN
      RETURN jsonb_build_object('success', false, 'error', 'That Club Is Not In This Union');
    END IF;
    v_club := p_target_id;
  ELSE
    IF v_src = 'union' THEN
      v_club := p_club_id;
      IF v_club IS NULL THEN
        SELECT m.club_id INTO v_club
          FROM club_members m
         WHERE (EXISTS(SELECT 1 FROM union_clubs uc WHERE uc.club_id=m.club_id AND uc.union_id=v_union)
                 OR (m.club_id=v_union AND EXISTS(SELECT 1 FROM clubs c WHERE c.id=v_union AND c.union_id=v_union AND c.is_union IS TRUE)))
           AND m.user_id = p_target_id
           AND COALESCE(m.status, 'active') IN ('active', 'approved')
         ORDER BY m.updated_at DESC NULLS LAST
         LIMIT 1;
      END IF;
      IF v_club IS NULL THEN
        RETURN jsonb_build_object('success', false, 'error', 'That Player Is Not In Any Club Of This Union');
      END IF;
      IF NOT EXISTS (SELECT 1 FROM union_clubs uc
                      WHERE uc.union_id = v_union AND uc.club_id = v_club)
         AND NOT (v_club=v_union AND EXISTS(SELECT 1 FROM clubs c
                    WHERE c.id=v_union AND c.union_id=v_union AND c.is_union IS TRUE)) THEN
        RETURN jsonb_build_object('success', false, 'error', 'That Club Is Not In This Union');
      END IF;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM club_members m
                    WHERE m.club_id = v_club AND m.user_id = p_target_id
                      AND COALESCE(m.status, 'active') IN ('active', 'approved')) THEN
      RETURN jsonb_build_object('success', false, 'error', 'That Player Is Not An Active Member Of That Club');
    END IF;
  END IF;

  IF NOT pg_try_advisory_xact_lock(hashtextextended('agent-agreement:'||v_club::text,0)) OR NOT pg_try_advisory_xact_lock(hashtextextended('cashier-hierarchy:'||v_club::text,0)) THEN RAISE EXCEPTION 'promo_cashier_lane_busy' USING ERRCODE='55P03'; END IF;

  IF v_src = 'union' THEN
    SELECT COALESCE(promo_wallet, 0) INTO v_avail
      FROM union_wallets WHERE union_id = v_union FOR UPDATE;
    IF v_avail IS NULL THEN
      RETURN jsonb_build_object('success', false, 'error', 'Union Wallet Not Found');
    END IF;
    IF v_avail < v_amt THEN
      RETURN jsonb_build_object('success', false, 'error', 'Insufficient Promo Balance',
                                'available', v_avail, 'requested', v_amt);
    END IF;

    PERFORM public.fn_ca_declare_ledger('promo', 'union_wallet', v_union, NULL,
                                        'promo_disburse:' || v_op::text, ARRAY['union_wallets']);
    PERFORM set_config('app.ledger_counterparty_label', 'union_wallets.promo_wallet', true);
    PERFORM set_config('app.ledger_correlation', v_op::text, true);

    UPDATE union_wallets
       SET promo_wallet = promo_wallet - v_amt, updated_at = now()
     WHERE union_id = v_union
     RETURNING round(promo_wallet, 2) INTO v_after;
  ELSE
    SELECT COALESCE(promo_balance, 0) INTO v_avail
      FROM clubs WHERE id = v_club FOR UPDATE;
    IF v_avail IS NULL THEN
      RETURN jsonb_build_object('success', false, 'error', 'Club Not Found');
    END IF;
    IF v_avail < v_amt THEN
      RETURN jsonb_build_object('success', false, 'error', 'Insufficient Promo Balance',
                                'available', v_avail, 'requested', v_amt);
    END IF;

    PERFORM public.fn_ca_declare_ledger('promo', 'promo_wallet', v_club, NULL,
                                        'promo_disburse:' || v_op::text, ARRAY['clubs']);
    PERFORM set_config('app.ledger_counterparty_label', 'clubs.promo_balance', true);
    PERFORM set_config('app.ledger_correlation', v_op::text, true);

    UPDATE clubs
       SET promo_balance = promo_balance - v_amt, updated_at = now()
     WHERE id = v_club
     RETURNING round(promo_balance, 2) INTO v_after;
  END IF;

  IF v_tgt = 'club' THEN
    v_lands_as := 'club_promo_wallet';
    UPDATE clubs
       SET promo_balance = COALESCE(promo_balance, 0) + v_amt, updated_at = now()
     WHERE id = v_club
     RETURNING round(promo_balance, 2) INTO v_to_after;
  ELSE
    v_lands_as := 'ordinary_chips';
    -- The common member writer has no source-column label. This promo door
    -- owns its exact union-promo leg; leave every other caller's writer alone.
    IF v_src = 'union' THEN
      PERFORM set_config('app.ledger_autoskip_club_members', '1', true);
    END IF;
    UPDATE club_members
       SET chip_balance = COALESCE(chip_balance, 0) + v_amt, updated_at = now()
     WHERE club_id = v_club AND user_id = p_target_id
     RETURNING round(chip_balance, 2) INTO v_to_after;
    IF v_src = 'union' THEN
      INSERT INTO public.chip_ledger
        (performed_by,from_type,from_entity_id,from_label,to_type,to_entity_id,to_label,
         amount,category,club_id,union_id,description,
         pre_from_balance,post_from_balance,pre_to_balance,post_to_balance)
      VALUES
        (COALESCE(v_actor,'2d1cd6c3-5700-4af9-a271-d4863fdab20d'::uuid),
         'union_wallet',v_union,'union_wallets.promo_wallet',
         'player_wallet',p_target_id,'club_members.chip_balance',
         v_amt,'promo',v_club,v_union,'Union Promo Disbursement',
         v_avail,v_after,v_to_after-v_amt,v_to_after);
      PERFORM set_config('app.ledger_autoskip_club_members',COALESCE(v_member_skip,''),true);
    END IF;
  END IF;

  PERFORM set_config('app.ledger_autoskip_union_wallets', '', true);
  PERFORM set_config('app.ledger_autoskip_clubs', '', true);

  IF v_to_after IS NULL THEN
    RAISE EXCEPTION 'promo disbursement credit found no row: % %', v_tgt, p_target_id;
  END IF;

  INSERT INTO chip_transactions
    (club_id, from_user_id, to_user_id, amount, transaction_type, notes, metadata, balance_after)
  VALUES
    (v_club, v_actor,
     CASE WHEN v_tgt = 'player' THEN p_target_id END,
     v_amt, 'promo_disbursement',
     COALESCE(NULLIF(btrim(p_note), ''), 'Promo Disbursement'),
     jsonb_build_object('op_id', v_op,
                        'source_kind', v_src, 'source_id', p_source_id,
                        'target_kind', v_tgt, 'target_id', p_target_id,
                        'authorised_by', v_actor,
                        'source_after', v_after,
                        'recipient_after', v_to_after,
                        'lands_as', v_lands_as),
     v_to_after)
  RETURNING id INTO v_tx;

  IF v_src = 'union' THEN
    INSERT INTO union_wallet_transactions
      (union_id, club_id, wallet, direction, amount, balance_after, tx_type, notes, created_by)
    VALUES
      (v_union, v_club, 'promo_wallet', 'debit', v_amt, v_after, 'promo_disbursement',
       COALESCE(NULLIF(btrim(p_note), ''), 'Promo disbursed by the union owner')
         || ' (' || v_tgt || ')',
       v_actor);
  END IF;

  RETURN jsonb_build_object('success', true, 'replayed', false,
    'transaction_id', v_tx, 'op_id', v_op, 'amount', v_amt,
    'source_kind', v_src, 'target_kind', v_tgt, 'club_id', v_club,
    'source_after', v_after, 'recipient_after', v_to_after,
    'lands_as', v_lands_as);
END
$$;

-- The post-image, so a later migration that pins this body is checked against
-- what is really installed.
DO $post_images$
BEGIN
 IF md5(pg_get_functiondef('public.fn_promo_disburse(text,uuid,text,uuid,numeric,text,uuid,uuid)'::regprocedure)) IS DISTINCT FROM '91880852805660c5ef7e83eb7a0f6dbb' THEN
  RAISE EXCEPTION 'Post-image differs for public.fn_promo_disburse(text,uuid,text,uuid,numeric,text,uuid,uuid)'; END IF;
END $post_images$;

-- The probe runs the new body through the op-id lock and the receipt read with
-- a fresh key, then stops at the union membership check (a random club is not
-- in the union): no wallet row is locked or written. Always undone.
-- @probe-for: public.fn_promo_disburse
DO $probe$
DECLARE
  v_res jsonb;
BEGIN
  v_res := public.fn_promo_disburse('union', 'fade0000-0000-0000-0000-000000000001'::uuid, 'player',
    gen_random_uuid(), 1, 'migration probe', gen_random_uuid(), gen_random_uuid());
  IF v_res ->> 'error' IS DISTINCT FROM 'That Club Is Not In This Union' THEN
    RAISE EXCEPTION 'fn_promo_disburse probe answered %', v_res USING ERRCODE = 'P0002';
  END IF;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;


COMMIT;
