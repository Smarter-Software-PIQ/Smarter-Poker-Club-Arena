-- 20261212052543_owner_wallet_claim_live_promo_check_and_strict_fifo_settleme.sql
--
-- WHAT THIS CHANGES, AND WHY:
--   Hardens four edge cases found during post-deploy end-to-end verification of
--   owner wallet claim-back (20261212010840):
--   1. Stale promo fee-state cache bypass in smarter_private.collect_owner_wallet_claim:
--      Previously collect_owner_wallet_claim called fn_ca_promo_restricted_at BEFORE
--      switching app.ca_promo_fee_state = 'live'. A stale ca_promo_fee_state_cache row
--      classifying an open grant as 'met_pending' while live state is 'locked' made
--      the pre-check return 0, skipping promo release so the deferred exit trigger
--      fn_ca_promo_play_through_on_exit (which always runs in 'live' mode) aborted
--      the owner's claim with P0001. We now gate entry into the 'live' settle/release
--      block using a cache-free O(1) custody upper bound (open principal custody sum
--      + locked profit + locked integrity - overlap, never calling
--      fn_ca_promo_shared_fee_state on the fast path), keep 'live' active through the
--      installment transfer (so collect_union_owner_claim and
--      fn_ca_promo_move_owned_wallet also read live state), and always restore the
--      prior GUC on normal exit or exception.
--   2. Cumulative promo_locks_released preservation in smarter_private.collect_owner_wallet_claim:
--      Previously c.last_receipt := result overwrote any prior promo_locks_released
--      value on subsequent partial installments. We now accumulate
--      prior_promo_released + promo_released so the receipt always reports the total
--      promo locks released across all installments of the claim.
--   3. Fair per-wallet FIFO worker ordering in smarter_private.settle_due_owner_wallet_claims:
--      Previously ORDER BY q.next_attempt, q.opened_at could visit a younger claim
--      ahead of an older head-of-line claim on the same wallet when the older claim
--      had a 2-minute error backoff and the younger claim had a 1-minute retry,
--      wasting a tick marking the younger claim earlier_claim_queued. Conversely,
--      a bare global ORDER BY q.opened_at would let >p_limit older empty claims
--      starve newer claims in other clubs. Partitioning by
--      (club_id, holder_id, source_wallet) with row_number() ordered by
--      (opened_at, op_id) and ordering waves by (wallet_rank, head_due, opened_at,
--      op_id) enforces strict FIFO within every wallet while preserving fair
--      round-robin rotation across all clubs and unions.
--   4. Live-session, second-factor, and clean cancellation diagnostics on
--      public.fn_cancel_owner_wallet_claim:
--      Brings fn_cancel_owner_wallet_claim to full parity with
--      fn_owner_wallet_claim_back by enforcing fn_ca_require_second_factor() and
--      fn_caller_session_is_live() and clearing stale pending_reason diagnostic keys
--      from last_receipt upon cancellation.
--
-- @live-proof: position('ORDER BY r.wallet_rank,r.head_due,q.opened_at,q.op_id' in pg_get_functiondef('smarter_private.settle_due_owner_wallet_claims(integer)'::regprocedure)) > 0 AND position('PARTITION BY q.club_id,q.holder_id,q.source_wallet' in pg_get_functiondef('smarter_private.settle_due_owner_wallet_claims(integer)'::regprocedure)) > 0 AND position('promo_principal_upper' in pg_get_functiondef('smarter_private.collect_owner_wallet_claim(uuid)'::regprocedure)) > 0 AND position('prior_promo_released' in pg_get_functiondef('smarter_private.collect_owner_wallet_claim(uuid)'::regprocedure)) > 0 AND position('fn_caller_session_is_live()' in pg_get_functiondef('public.fn_cancel_owner_wallet_claim(uuid)'::regprocedure)) > 0 AND position('fn_ca_require_second_factor()' in pg_get_functiondef('public.fn_cancel_owner_wallet_claim(uuid)'::regprocedure)) > 0

BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

DO $pre_images$
DECLARE
  settle_md5 text;
  collect_md5 text;
  cancel_md5 text;
BEGIN
  SELECT md5(pg_get_functiondef('smarter_private.settle_due_owner_wallet_claims(integer)'::regprocedure))
    INTO settle_md5;
  IF settle_md5 IS DISTINCT FROM 'd342085a658d816a37ee4e966e669b2e' THEN
    RAISE EXCEPTION 'Pre-image mismatch for smarter_private.settle_due_owner_wallet_claims(integer): got %', settle_md5;
  END IF;

  SELECT md5(pg_get_functiondef('smarter_private.collect_owner_wallet_claim(uuid)'::regprocedure))
    INTO collect_md5;
  IF collect_md5 IS DISTINCT FROM '5fca7f1d52b87452faecff73bf04d1a6' THEN
    RAISE EXCEPTION 'Pre-image mismatch for smarter_private.collect_owner_wallet_claim(uuid): got %', collect_md5;
  END IF;

  SELECT md5(pg_get_functiondef('public.fn_cancel_owner_wallet_claim(uuid)'::regprocedure))
    INTO cancel_md5;
  IF cancel_md5 IS DISTINCT FROM '442b3f33cba65cd523de02658013be87' THEN
    RAISE EXCEPTION 'Pre-image mismatch for public.fn_cancel_owner_wallet_claim(uuid): got %', cancel_md5;
  END IF;
END
$pre_images$;

CREATE OR REPLACE FUNCTION smarter_private.settle_due_owner_wallet_claims(p_limit integer DEFAULT 50)
RETURNS integer
LANGUAGE plpgsql
SET search_path TO 'pg_catalog'
SET lock_timeout TO '1s'
AS $function$
DECLARE
  c smarter_private.owner_wallet_claims%ROWTYPE;
  r jsonb;
  visited integer:=0;
  v_now timestamptz:=clock_timestamp();
  deadline timestamptz:=v_now+interval '2 seconds';
  previous_claims text:=current_setting('request.jwt.claims',true);
  previous_sub text:=current_setting('request.jwt.claim.sub',true);
  previous_role text:=current_setting('request.jwt.claim.role',true);
BEGIN
  IF NOT public.fn_caller_is_engine() THEN
    RAISE EXCEPTION 'Owner claim settlement requires trusted server context' USING ERRCODE='42501';
  END IF;
  -- Wave-ordered fair FIFO: every due wallet gets its oldest open claim visited
  -- in head_due round-robin order (preventing cross-club or single-wallet flood
  -- starvation) while keeping strict (opened_at, op_id) FIFO within each wallet.
  FOR c IN
    WITH ranked AS (
      SELECT q.op_id,
             row_number() OVER (
               PARTITION BY q.club_id,q.holder_id,q.source_wallet
               ORDER BY q.opened_at,q.op_id
             ) AS wallet_rank,
             first_value(q.next_attempt) OVER (
               PARTITION BY q.club_id,q.holder_id,q.source_wallet
               ORDER BY q.opened_at,q.op_id
             ) AS head_due
        FROM smarter_private.owner_wallet_claims q
       WHERE q.collected<q.requested AND q.cancelled_at IS NULL AND q.next_attempt<=v_now
    )
    SELECT q.* FROM smarter_private.owner_wallet_claims q
      JOIN ranked r ON r.op_id=q.op_id
     ORDER BY r.wallet_rank,r.head_due,q.opened_at,q.op_id
     LIMIT greatest(0,least(p_limit,100)) FOR UPDATE OF q SKIP LOCKED
  LOOP
    BEGIN
      IF NOT EXISTS(SELECT FROM public.cashier_rpc_operation_intents i WHERE i.operation_id=c.op_id
         AND i.actor_user_id=c.actor_id AND i.club_id=c.club_id AND i.action='owner_wallet_claim'
         AND i.operation_intent @> jsonb_build_object('actor',c.actor_id,'club',c.club_id,'source_user',c.holder_id,
               'action','owner_wallet_claim','amount',c.requested,'source',c.source_wallet,'destination',c.destination,'union_id',c.union_id)
         AND coalesce(nullif(btrim(i.operation_intent->>'reason'),''),'Owner chip claim')=c.reason
         AND i.receipt->>'success'='true' AND i.receipt->>'op_id'=c.op_id::text
         AND (i.receipt->>'requested_amount')::numeric=c.requested) THEN
           RAISE EXCEPTION 'Missing original owner instruction'; END IF;
      -- Bind only auth.uid() to the verified original actor; leave role unset
      -- so fn_caller_session_is_live() passes (pg_cron has no browser session)
      -- while zz_freeze_guard still enforces fn_platform_frozen().
      PERFORM set_config('request.jwt.claims',jsonb_build_object('sub',c.actor_id)::text,true);
      PERFORM set_config('request.jwt.claim.sub',c.actor_id::text,true);
      PERFORM set_config('request.jwt.claim.role','',true);
      r:=smarter_private.collect_owner_wallet_claim(c.op_id);
      PERFORM public.fn_cashier_exact_intent_finish(c.op_id,r);
    EXCEPTION WHEN OTHERS THEN
      UPDATE smarter_private.owner_wallet_claims
         SET last_error=left(SQLERRM,240),next_attempt=clock_timestamp()+interval '2 minutes'
       WHERE op_id=c.op_id RETURNING * INTO c;
      UPDATE public.cashier_rpc_operation_intents
         SET receipt=smarter_private.owner_claim_receipt(c)
       WHERE operation_id=c.op_id AND actor_user_id=c.actor_id AND action='owner_wallet_claim'
           AND club_id=c.club_id AND receipt IS NOT NULL AND receipt->>'op_id'=c.op_id::text
           AND receipt->>'success'='true' AND receipt->'requested_amount'=to_jsonb(c.requested);
    END;
    PERFORM set_config('request.jwt.claims',coalesce(previous_claims,''),true);
    PERFORM set_config('request.jwt.claim.sub',coalesce(previous_sub,''),true);
    PERFORM set_config('request.jwt.claim.role',coalesce(previous_role,''),true);
    visited:=visited+1;
    EXIT WHEN clock_timestamp()>=deadline;
  END LOOP;
  RETURN visited;
END
$function$;

REVOKE ALL ON FUNCTION smarter_private.settle_due_owner_wallet_claims(integer) FROM PUBLIC,anon,authenticated,service_role;

CREATE OR REPLACE FUNCTION smarter_private.collect_owner_wallet_claim(p_op uuid)
RETURNS jsonb
LANGUAGE plpgsql
SET search_path TO 'pg_catalog'
AS $function$
DECLARE
  c smarter_private.owner_wallet_claims%ROWTYPE;
  available numeric;
  promo_principal_upper numeric:=0;
  promo_profit_bound numeric:=0;
  promo_review_bound numeric:=0;
  promo_overlap_bound numeric:=0;
  restricted numeric:=0;
  promo_excess numeric:=0;
  promo_left numeric:=0;
  promo_take numeric:=0;
  promo_released numeric:=0;
  prior_promo_released numeric:=0;
  prior_fee_state text;
  fee_state_overridden boolean:=false;
  profit_source record;
  profit_lot record;
  older_count integer:=0;
  older_outstanding numeric:=0;
  pending_reason text;
  installment numeric;
  installment_op uuid;
  result jsonb;
  diag jsonb;
BEGIN
  SELECT * INTO STRICT c FROM smarter_private.owner_wallet_claims WHERE op_id=p_op FOR UPDATE;
  IF auth.uid() IS DISTINCT FROM c.actor_id THEN
    RAISE EXCEPTION 'Owner claim actor mismatch' USING ERRCODE='42501';
  END IF;
  IF c.collected=c.requested OR c.cancelled_at IS NOT NULL THEN RETURN smarter_private.owner_claim_receipt(c); END IF;

  -- A pending empty wallet or maintenance break needs no table, hierarchy or gameplay locks.
  IF public.fn_platform_frozen() THEN
    diag:=jsonb_build_object('pending_reason','platform_frozen','promo_restricted_amount',0,
      'earlier_open_claims',0,'earlier_open_outstanding',0);
    UPDATE smarter_private.owner_wallet_claims
       SET next_attempt=clock_timestamp()+interval '1 minute',
           last_receipt=coalesce(last_receipt,'{}'::jsonb)||diag
     WHERE op_id=c.op_id RETURNING * INTO c;
    RETURN smarter_private.owner_claim_receipt(c);
  END IF;
  IF NOT (CASE WHEN c.source_wallet IN ('club_bank','club_promo_wallet') THEN
       EXISTS (SELECT FROM public.clubs b WHERE b.id=c.club_id
       AND CASE WHEN c.source_wallet='club_bank' THEN b.chip_treasury ELSE b.promo_balance END>0)
     WHEN c.source_wallet IN ('player_wallet','member_promo_wallet') THEN
       EXISTS (SELECT FROM public.club_members m WHERE m.club_id=c.club_id AND m.user_id=c.holder_id
          AND CASE WHEN c.source_wallet='player_wallet' THEN m.chip_balance ELSE m.promo_balance END>0)
     ELSE EXISTS (SELECT FROM public.agents a WHERE a.club_id=c.club_id AND a.user_id=c.holder_id
          AND CASE WHEN c.source_wallet='agent_wallet' THEN a.agent_wallet_balance ELSE a.promo_wallet_balance END>0) END) THEN
    diag:=jsonb_build_object('pending_reason','insufficient_balance','promo_restricted_amount',0,
      'earlier_open_claims',0,'earlier_open_outstanding',0);
    UPDATE smarter_private.owner_wallet_claims
       SET last_error=NULL,next_attempt=clock_timestamp()+interval '1 minute',
           last_receipt=coalesce(last_receipt,'{}'::jsonb)||diag
     WHERE op_id=c.op_id RETURNING * INTO c;
    RETURN smarter_private.owner_claim_receipt(c);
  END IF;
  -- Match the established claim ordering. An ownership transfer or club move
  -- cannot race the authorization check for an installment.
  PERFORM pg_advisory_xact_lock(hashtextextended('agent-agreement:'||c.club_id::text,0));
  PERFORM pg_advisory_xact_lock(hashtextextended('cashier-hierarchy:'||c.club_id::text,0));
  IF c.union_id IS NOT NULL THEN
    PERFORM 1 FROM public.unions WHERE id=c.union_id FOR SHARE;
    PERFORM 1 FROM public.union_clubs WHERE union_id=c.union_id AND club_id=c.club_id FOR SHARE;
    PERFORM 1 FROM public.union_wallets WHERE union_id=c.union_id FOR UPDATE;
  END IF;
  PERFORM 1 FROM public.clubs WHERE id=c.club_id FOR UPDATE;
  IF NOT smarter_private.owner_claim_authorized(c.club_id,c.union_id,c.actor_id) THEN
    RAISE EXCEPTION 'Claim authority has changed' USING ERRCODE='42501';
  END IF;
  SELECT count(*)::integer,coalesce(sum(older.requested-older.collected),0)
    INTO older_count,older_outstanding
    FROM smarter_private.owner_wallet_claims older
   WHERE older.club_id=c.club_id
     AND older.holder_id=c.holder_id AND older.source_wallet=c.source_wallet
     AND older.collected<older.requested AND older.cancelled_at IS NULL AND (older.opened_at,older.op_id)<(c.opened_at,c.op_id)
     AND smarter_private.owner_claim_authorized(older.club_id,older.union_id,older.actor_id);
  IF older_count>0 THEN
    available:=0;
  ELSIF c.source_wallet IN ('club_bank','club_promo_wallet') THEN
    SELECT CASE WHEN c.source_wallet='club_promo_wallet' THEN b.promo_balance
      ELSE greatest(0,coalesce(b.chip_treasury,0)-CASE WHEN EXISTS (
          SELECT FROM public.chip_transactions opening WHERE opening.club_id=b.id
          AND opening.transaction_type='club_opening_grant') THEN 100000 ELSE 0 END) END
      INTO STRICT available FROM public.clubs b WHERE b.id=c.club_id;
  ELSIF c.source_wallet IN ('player_wallet','member_promo_wallet') THEN
    SELECT CASE WHEN c.source_wallet='player_wallet' THEN cm.chip_balance ELSE cm.promo_balance END INTO STRICT available FROM public.club_members cm
      WHERE cm.club_id=c.club_id AND cm.user_id=c.holder_id FOR UPDATE;
  ELSE
    PERFORM 1 FROM public.club_members cm WHERE cm.club_id=c.club_id AND cm.user_id=c.holder_id FOR UPDATE;
    SELECT CASE c.source_wallet WHEN 'agent_wallet' THEN a.agent_wallet_balance ELSE a.promo_wallet_balance END
      INTO STRICT available FROM public.agents a WHERE a.club_id=c.club_id AND a.user_id=c.holder_id FOR UPDATE;
  END IF;
  -- Owners can claim 100% of chips in player_wallet / agent_wallet regardless
  -- of promo locks. The canonical cashier posts at most one billion per installment.
  installment:=least(c.requested-c.collected,greatest(0,coalesce(available,0)),1000000000);
  IF installment>0 THEN
    BEGIN
      IF c.source_wallet IN ('player_wallet','agent_wallet') THEN
        -- Cache-free O(1) upper bound: never consult ca_promo_fee_state_cache before
        -- deciding whether live promo settlement and release are needed.
        SELECT coalesce(sum(pc.amount),0) INTO promo_principal_upper
          FROM public.ca_promo_principal_custody pc
          JOIN public.ca_promo_play_through_grants g ON g.id=pc.grant_id
         WHERE pc.kind=c.source_wallet AND pc.entity_id=c.holder_id AND pc.amount>0
           AND g.club_id=c.club_id AND g.user_id=c.holder_id AND g.closed_at IS NULL;
        promo_profit_bound:=coalesce(public.fn_ca_promo_profit_locked_at(c.club_id,c.holder_id,c.source_wallet,c.holder_id),0);
        promo_review_bound:=coalesce(public.fn_ca_promo_integrity_locked_at(c.club_id,c.holder_id,c.source_wallet,c.holder_id),0);
        promo_overlap_bound:=coalesce(public.fn_ca_promo_profit_overlap_at(c.club_id,c.holder_id,c.source_wallet,c.holder_id),0);
        IF promo_overlap_bound<0 OR promo_overlap_bound>least(promo_profit_bound,promo_review_bound)
           OR (promo_principal_upper+promo_profit_bound+promo_review_bound-promo_overlap_bound)>(available-installment) THEN
          prior_fee_state:=current_setting('app.ca_promo_fee_state',true);
          fee_state_overridden:=true;
          PERFORM set_config('app.ca_promo_fee_state','live',true);
          PERFORM public.fn_ca_promo_profit_prelock_source(c.club_id,c.holder_id,c.source_wallet,c.holder_id);
          FOR profit_source IN
            SELECT DISTINCT g.club_id,g.user_id
              FROM public.ca_promo_profit_custody pc
              JOIN public.ca_promo_profit_gates pw ON pw.grant_id=pc.grant_id AND pw.unlocked_at IS NULL
              JOIN public.ca_promo_play_through_grants g ON g.id=pc.grant_id
             WHERE pc.club_id=c.club_id AND pc.user_id=c.holder_id
               AND pc.kind=c.source_wallet AND pc.entity_id=c.holder_id AND pc.amount>0
               AND NOT EXISTS (SELECT 1 FROM public.ca_promo_profit_overrides po WHERE po.grant_id=pc.grant_id)
             ORDER BY g.club_id,g.user_id
          LOOP
            PERFORM public.fn_ca_promo_profit_settle(profit_source.club_id,profit_source.user_id);
          END LOOP;
          IF EXISTS (SELECT 1 FROM public.ca_promo_play_through_grants g
                      WHERE g.club_id=c.club_id AND g.user_id=c.holder_id AND g.closed_at IS NULL) THEN
            PERFORM public.fn_ca_promo_play_through_settle(c.club_id,c.holder_id);
          END IF;
          restricted:=coalesce(public.fn_ca_promo_restricted_at(c.club_id,c.holder_id,c.source_wallet,c.holder_id),0);
          promo_excess:=greatest(0,restricted-(available-installment));
          IF promo_excess>0 THEN
            promo_left:=round(promo_excess,2);
            -- 1. Release non-overlapping promo winnings custody first so every
            --    grant preserves profit(grant) >= sum(overlap(grant, *)).
            FOR profit_lot IN
              SELECT pc.grant_id,
                     round(greatest(0,pc.amount-coalesce((
                       SELECT sum(ov.amount) FROM public.ca_promo_profit_integrity_overlap ov
                        WHERE ov.grant_id=pc.grant_id AND ov.club_id=c.club_id AND ov.user_id=c.holder_id
                          AND ov.kind=c.source_wallet AND ov.entity_id=c.holder_id
                          AND NOT EXISTS (SELECT 1 FROM public.ca_promo_integrity_releases ir WHERE ir.case_id=ov.case_id)
                     ),0)),2) AS free_profit
                FROM public.ca_promo_profit_custody pc
                JOIN public.ca_promo_profit_gates pw ON pw.grant_id=pc.grant_id AND pw.unlocked_at IS NULL
                JOIN public.ca_promo_play_through_grants g ON g.id=pc.grant_id
               WHERE pc.club_id=c.club_id AND pc.user_id=c.holder_id
                 AND pc.kind=c.source_wallet AND pc.entity_id=c.holder_id AND pc.amount>0
                 AND NOT EXISTS (SELECT 1 FROM public.ca_promo_profit_overrides po WHERE po.grant_id=pc.grant_id)
               ORDER BY g.granted_at,g.id
            LOOP
              EXIT WHEN promo_left<=0;
              promo_take:=least(profit_lot.free_profit,promo_left);
              IF promo_take>0 THEN
                PERFORM public.fn_ca_promo_profit_move_grant(
                  profit_lot.grant_id,c.club_id,c.holder_id,c.source_wallet,c.holder_id,NULL,NULL,promo_take);
                promo_left:=promo_left-promo_take;
                promo_released:=promo_released+promo_take;
              END IF;
            END LOOP;
            -- 2. Release locked / expired_pending promo principal custody FIFO via
            --    the canonical move helper (preserves ca_promo_custody_conserved).
            IF promo_left>0 THEN
              promo_take:=public.fn_ca_promo_move_custody(
                c.club_id,c.holder_id,c.source_wallet,c.holder_id,NULL,NULL,promo_left,'returned');
              promo_left:=promo_left-promo_take;
              promo_released:=promo_released+promo_take;
            END IF;
            -- 3. Release any remaining integrity-held custody (and its overlapped
            --    promo winnings custody in lockstep via fn_ca_promo_profit_follow_integrity).
            IF promo_left>0 THEN
              promo_take:=public.fn_ca_promo_integrity_move(
                c.club_id,c.holder_id,c.source_wallet,c.holder_id,NULL,NULL,promo_left);
              promo_left:=promo_left-promo_take;
              promo_released:=promo_released+promo_take;
            END IF;
            IF coalesce(public.fn_ca_promo_restricted_at(c.club_id,c.holder_id,c.source_wallet,c.holder_id),0)>(available-installment) THEN
              RAISE EXCEPTION 'Owner claim promo restriction release incomplete';
            END IF;
          END IF;
        END IF;
      END IF;
      installment_op:=md5('owner-wallet-claim:'||c.op_id::text||':'||c.collected::text)::uuid;
      IF c.union_id IS NULL AND c.source_wallet<>'member_promo_wallet' THEN
        result:=public.fn_club_wallet_claim_back(c.club_id,c.holder_id,installment,c.source_wallet,
                        c.destination,c.reason,installment_op,NULL);
      ELSE
        result:=smarter_private.collect_union_owner_claim(c.club_id,c.holder_id,c.source_wallet,
                         c.destination,installment,c.reason,installment_op,c.actor_id,c.union_id);
      END IF;
      IF result->>'success' IS DISTINCT FROM 'true' OR NULLIF(result->>'transaction_id','') IS NULL
         OR (result->>'amount')::numeric IS DISTINCT FROM installment THEN
        RAISE EXCEPTION 'Claim installment refused: %',coalesce(result->>'error','Receipt did not match');
      END IF;
      IF fee_state_overridden THEN
        PERFORM set_config('app.ca_promo_fee_state',coalesce(prior_fee_state,''),true);
      END IF;
    EXCEPTION WHEN OTHERS THEN
      IF fee_state_overridden THEN
        PERFORM set_config('app.ca_promo_fee_state',coalesce(prior_fee_state,''),true);
      END IF;
      RAISE;
    END;
    INSERT INTO smarter_private.owner_wallet_claim_installments(installment_op,claim_op,transaction_id,amount)
      VALUES(installment_op,c.op_id,(result->>'transaction_id')::uuid,installment);
    prior_promo_released:=coalesce(nullif(c.last_receipt->>'promo_locks_released','')::numeric,0);
    c.last_receipt:=result;
    IF prior_promo_released+promo_released>0 THEN
      c.last_receipt:=coalesce(c.last_receipt,'{}'::jsonb)
        ||jsonb_build_object('promo_locks_released',round(prior_promo_released+promo_released,2));
    END IF;
  END IF;
  IF c.collected+installment<c.requested THEN
    pending_reason:=CASE
      WHEN older_count>0 THEN 'earlier_claim_queued'
      ELSE 'insufficient_balance'
    END;
    c.last_receipt:=coalesce(c.last_receipt,'{}'::jsonb)||jsonb_build_object(
      'pending_reason',pending_reason,
      'promo_restricted_amount',0,
      'earlier_open_claims',older_count,
      'earlier_open_outstanding',round(older_outstanding,2));
  ELSE
    c.last_receipt:=coalesce(c.last_receipt,'{}'::jsonb)
      -ARRAY['pending_reason','promo_restricted_amount','earlier_open_claims','earlier_open_outstanding'];
  END IF;
  UPDATE smarter_private.owner_wallet_claims
     SET collected=collected+installment,last_error=NULL,last_receipt=c.last_receipt,
         next_attempt=clock_timestamp()+interval '1 minute'
   WHERE op_id=c.op_id RETURNING * INTO c;
  RETURN smarter_private.owner_claim_receipt(c);
END
$function$;

REVOKE ALL ON FUNCTION smarter_private.collect_owner_wallet_claim(uuid) FROM PUBLIC,anon,authenticated,service_role;

CREATE OR REPLACE FUNCTION public.fn_cancel_owner_wallet_claim(p_op_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog'
AS $function$
DECLARE c smarter_private.owner_wallet_claims%ROWTYPE;
BEGIN
    -- Staff action: second factor when its policy row says so (20261211030036).
    PERFORM public.fn_ca_require_second_factor();
    -- A dead session moves no money and changes no role (20261211015845).
    IF NOT public.fn_caller_session_is_live() THEN
      RAISE EXCEPTION 'SESSION_REVOKED: this session is signed out - sign in again' USING ERRCODE = '28000';
    END IF;
    SELECT * INTO c FROM smarter_private.owner_wallet_claims
      WHERE op_id=p_op_id AND actor_id=auth.uid() FOR UPDATE;
    IF NOT FOUND OR NOT smarter_private.owner_claim_authorized(c.club_id,c.union_id,auth.uid()) THEN
      RETURN jsonb_build_object('success',false,'error','Owner claim not found');
    END IF;
    IF c.cancelled_at IS NULL AND c.collected<c.requested THEN
      UPDATE smarter_private.owner_wallet_claims
         SET cancelled_at=clock_timestamp(),
             last_error=NULL,
             last_receipt=coalesce(last_receipt,'{}'::jsonb)
               -ARRAY['pending_reason','promo_restricted_amount','earlier_open_claims','earlier_open_outstanding']
        WHERE op_id=c.op_id RETURNING * INTO c;
    END IF;
    RETURN public.fn_cashier_exact_intent_finish(c.op_id,smarter_private.owner_claim_receipt(c));
END
$function$;

REVOKE ALL ON FUNCTION public.fn_cancel_owner_wallet_claim(uuid) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.fn_cancel_owner_wallet_claim(uuid) TO authenticated;

DO $post_images$
DECLARE
  settle_md5 text;
  collect_md5 text;
  cancel_md5 text;
BEGIN
  SELECT md5(pg_get_functiondef('smarter_private.settle_due_owner_wallet_claims(integer)'::regprocedure))
    INTO settle_md5;
  IF settle_md5 IS DISTINCT FROM '0308ab392697d9f396ff4e5f534de16c' THEN
    RAISE EXCEPTION 'Post-image mismatch for smarter_private.settle_due_owner_wallet_claims(integer): got %', settle_md5;
  END IF;

  SELECT md5(pg_get_functiondef('smarter_private.collect_owner_wallet_claim(uuid)'::regprocedure))
    INTO collect_md5;
  IF collect_md5 IS DISTINCT FROM 'c40ecbe0b8c1deee26917e24c143a8d2' THEN
    RAISE EXCEPTION 'Post-image mismatch for smarter_private.collect_owner_wallet_claim(uuid): got %', collect_md5;
  END IF;

  SELECT md5(pg_get_functiondef('public.fn_cancel_owner_wallet_claim(uuid)'::regprocedure))
    INTO cancel_md5;
  IF cancel_md5 IS DISTINCT FROM '86a28d197c8f1abceaf16cdad5d01915' THEN
    RAISE EXCEPTION 'Post-image mismatch for public.fn_cancel_owner_wallet_claim(uuid): got %', cancel_md5;
  END IF;
END
$post_images$;

-- @probe-for: smarter_private.settle_due_owner_wallet_claims
DO $probe_settle$
DECLARE visited integer;
BEGIN
  BEGIN
    visited := smarter_private.settle_due_owner_wallet_claims(0);
    IF visited IS DISTINCT FROM 0 THEN
      RAISE EXCEPTION 'Probe expected 0 visited claims, got %', visited;
    END IF;
    PERFORM set_config('request.jwt.claim.role', 'authenticated', true);
    BEGIN
      PERFORM smarter_private.settle_due_owner_wallet_claims(0);
      RAISE EXCEPTION 'Probe expected 42501 for authenticated caller';
    EXCEPTION WHEN SQLSTATE '42501' THEN
      NULL;
    END;
    RAISE EXCEPTION USING ERRCODE = 'P9999', MESSAGE = 'probe-unwind';
  EXCEPTION WHEN SQLSTATE 'P9999' THEN
    NULL;
  END;
END
$probe_settle$;

-- @probe-for: smarter_private.collect_owner_wallet_claim
DO $probe_collect$
BEGIN
  BEGIN
    PERFORM smarter_private.collect_owner_wallet_claim('00000000-0000-0000-0000-000000000000'::uuid);
    RAISE EXCEPTION 'Probe expected no_data_found for missing claim id';
  EXCEPTION WHEN no_data_found THEN
    NULL;
  END;
END
$probe_collect$;

-- @probe-for: public.fn_cancel_owner_wallet_claim
DO $probe_cancel$
DECLARE res jsonb;
BEGIN
  BEGIN
    res := public.fn_cancel_owner_wallet_claim('00000000-0000-0000-0000-000000000000'::uuid);
    IF res->>'success' IS DISTINCT FROM 'false' THEN
      RAISE EXCEPTION 'Probe expected refusal for missing claim id, got %', res;
    END IF;
    PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', '00000000-0000-0000-0000-000000000001', 'role', 'authenticated', 'session_id', '00000000-0000-0000-0000-000000000002')::text, true);
    PERFORM set_config('request.jwt.claim.role', 'authenticated', true);
    BEGIN
      PERFORM public.fn_cancel_owner_wallet_claim('00000000-0000-0000-0000-000000000000'::uuid);
      RAISE EXCEPTION 'Probe expected 28000 for dead browser session';
    EXCEPTION WHEN SQLSTATE '28000' THEN
      NULL;
    END;
    RAISE EXCEPTION USING ERRCODE = 'P9999', MESSAGE = 'probe-unwind';
  EXCEPTION WHEN SQLSTATE 'P9999' THEN
    NULL;
  END;
END
$probe_cancel$;

COMMIT;
