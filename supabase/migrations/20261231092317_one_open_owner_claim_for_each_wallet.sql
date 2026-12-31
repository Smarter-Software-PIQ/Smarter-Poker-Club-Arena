-- 20261231092317_one_open_owner_claim_for_each_wallet.sql
--
-- Version reserved by scripts/new-migration.mjs against origin/main and every
-- remote branch, so it cannot collide with another agent's in-flight work.
--
-- AT MOST ONE ACTIVE OPEN OWNER WALLET CLAIM PER (CLUB, HOLDER, SOURCE WALLET)
-- (2026-12-11, incident on Kings Club / Donkey: 6 stacked open claims totaling
-- 140.69 silently queued on one player_wallet and auto-drained 140.69 on stand-up)
--
-- WHAT BROKE AND WHY:
--   1. smarter_private.owner_wallet_claims (20261206045003) had only a non-unique
--      index owner_claims_source(club_id, holder_id, source_wallet, opened_at)
--      WHERE collected < requested AND cancelled_at IS NULL.
--   2. public.fn_owner_wallet_claim_back never serialized per source wallet or
--      checked for an existing open claim before INSERT. When an owner retried a
--      claim back with a new op_id after seeing zero chips move (while the
--      existing claim was blocked or hidden behind a collapsed drawer), every
--      retry inserted another open standing auto-drain on the exact same wallet.
--
-- THE FIX:
--   1. Verify in $pre$ that no duplicate open claims exist and that
--      public.fn_owner_wallet_claim_back matches its exact production pre-image.
--   2. Add partial unique index smarter_private.owner_claims_one_open_per_wallet
--      on (club_id, holder_id, source_wallet) WHERE collected < requested AND
--      cancelled_at IS NULL so the database itself refuses a second open claim on
--      the same wallet from any path.
--   3. Update public.fn_owner_wallet_claim_back (preserving Statement #1 2FA
--      guard and Statement #2 live-session guard verbatim, plus exact op_id
--      replay via fn_cashier_exact_intent_begin before checking open claims) to:
--        - take pg_advisory_xact_lock('owner-wallet-claim:'||club||':'||holder||':'||source);
--        - lock any existing open claim on (club, holder, source_wallet) FOR UPDATE;
--        - auto-cancel an orphaned open claim whose actor is no longer authorized
--          (after ownership transfer or club leaving union) so the new rightful
--          owner is never wedged;
--        - refuse any second open claim on the same wallet fail-closed with
--          success = false, code = 'open_claim_exists', and structured remaining
--          details scoped to the owning caller;
--        - catch unique_violation on owner_claims_one_open_per_wallet as a
--          defense-in-depth structured refusal.
--
-- COST: one partial unique index, built CONCURRENTLY before the transaction on a
-- table of 29 rows (2026-12-31), and one CREATE OR REPLACE FUNCTION. No writer waits.
-- Landed 2026-12-31 from #13275, on the production body it was written against.
-- Native proof: tests/sql/owner-wallet-claim-single-open-per-wallet/run.sh.
-- Law test: tests/owner-wallet-claim-single-open-per-wallet.law.test.ts.
--
-- ROLLBACK: drop index smarter_private.owner_claims_one_open_per_wallet and
-- restore the 20261211030036/20261211015845 definition of
-- public.fn_owner_wallet_claim_back(uuid,uuid,numeric,text,text,text,uuid,uuid,uuid).
--
-- @replaces-md5: public.fn_owner_wallet_claim_back(uuid,uuid,numeric,text,text,text,uuid,uuid,uuid)=df9628a3bbaed05a9d362930f0b33e8d
-- @live-proof: md5(pg_get_functiondef('public.fn_owner_wallet_claim_back(uuid,uuid,numeric,text,text,text,uuid,uuid,uuid)'::regprocedure)) = '85d33bcef5c8585971cdc981d06a681b'
-- @live-proof: EXISTS (SELECT 1 FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'smarter_private' AND c.relname = 'owner_claims_one_open_per_wallet' AND i.indisunique AND i.indisvalid AND i.indisready)
-- @live-proof: has_function_privilege('authenticated', 'public.fn_owner_wallet_claim_back(uuid,uuid,numeric,text,text,text,uuid,uuid,uuid)', 'EXECUTE') AND NOT has_function_privilege('anon', 'public.fn_owner_wallet_claim_back(uuid,uuid,numeric,text,text,text,uuid,uuid,uuid)', 'EXECUTE') AND NOT has_function_privilege('service_role', 'public.fn_owner_wallet_claim_back(uuid,uuid,numeric,text,text,text,uuid,uuid,uuid)', 'EXECUTE')

CREATE UNIQUE INDEX CONCURRENTLY IF NOT EXISTS owner_claims_one_open_per_wallet
  ON smarter_private.owner_wallet_claims (club_id, holder_id, source_wallet)
  WHERE collected < requested AND cancelled_at IS NULL;

BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

DO $pre$
BEGIN
  IF md5(pg_get_functiondef('public.fn_owner_wallet_claim_back(uuid,uuid,numeric,text,text,text,uuid,uuid,uuid)'::regprocedure))
       IS DISTINCT FROM 'df9628a3bbaed05a9d362930f0b33e8d' THEN
    RAISE EXCEPTION 'Pre-image differs for public.fn_owner_wallet_claim_back(uuid,uuid,numeric,text,text,text,uuid,uuid,uuid)';
  END IF;
  IF EXISTS (
    SELECT 1
      FROM smarter_private.owner_wallet_claims
     WHERE collected < requested
       AND cancelled_at IS NULL
     GROUP BY club_id, holder_id, source_wallet
    HAVING count(*) > 1
  ) THEN
    RAISE EXCEPTION 'PREIMAGE: duplicate open owner wallet claims exist; reconcile before installing owner_claims_one_open_per_wallet';
  END IF;
  IF NOT EXISTS (
    SELECT 1
      FROM pg_index i
      JOIN pg_class c ON c.oid = i.indexrelid
      JOIN pg_namespace n ON n.oid = c.relnamespace
     WHERE n.nspname = 'smarter_private'
       AND c.relname = 'owner_claims_one_open_per_wallet'
       AND i.indrelid = 'smarter_private.owner_wallet_claims'::regclass
       AND i.indisunique
       AND i.indisvalid
       AND i.indisready
       AND i.indislive
       AND pg_get_indexdef(i.indexrelid) = 'CREATE UNIQUE INDEX owner_claims_one_open_per_wallet ON smarter_private.owner_wallet_claims USING btree (club_id, holder_id, source_wallet) WHERE ((collected < requested) AND (cancelled_at IS NULL))'
  ) THEN
    RAISE EXCEPTION 'PREIMAGE: smarter_private.owner_claims_one_open_per_wallet is missing, invalid, or not the reviewed definition';
  END IF;
END
$pre$;

CREATE OR REPLACE FUNCTION public.fn_owner_wallet_claim_back(
  p_club_id uuid,
  p_from_user_id uuid,
  p_amount numeric,
  p_source text,
  p_destination text,
  p_reason text,
  p_op_id uuid,
  p_transaction_id uuid DEFAULT NULL::uuid,
  p_union_id uuid DEFAULT NULL::uuid
)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog'
 SET lock_timeout TO '4s'
AS $function$
DECLARE
  actor uuid:=auth.uid();
  intent jsonb;
  gate jsonb;
  receipt jsonb;
  existing_open smarter_private.owner_wallet_claims%ROWTYPE;
  existing_outstanding numeric(20,2);
  existing_still_active boolean;
  v_constraint text;
BEGIN
  -- Staff action: second factor when its policy row says so (20261211030036).
  PERFORM public.fn_ca_require_second_factor();
  -- A dead session moves no money and changes no role (20261211015845).
  IF NOT public.fn_caller_session_is_live() THEN
    RAISE EXCEPTION 'SESSION_REVOKED: this session is signed out - sign in again' USING ERRCODE = '28000';
  END IF;
  IF NOT smarter_private.owner_claim_authorized(p_club_id,p_union_id,actor) THEN
    RETURN jsonb_build_object('success',false,'error','Only the owner of this club or selected union can claim these chips');
  END IF;
  IF p_op_id IS NULL OR p_op_id='00000000-0000-0000-0000-000000000000'::uuid
     OR p_transaction_id IS NOT NULL OR p_from_user_id IS NULL OR p_amount IS NULL
     OR p_amount<=0 OR p_amount>=1e18 OR p_amount<>round(p_amount,2)
     OR p_source IS NULL OR p_source NOT IN ('player_wallet','agent_wallet','promo_wallet','member_promo_wallet','club_bank','club_promo_wallet')
     OR p_destination IS NULL OR p_destination NOT IN ('club_bank','club_promo_wallet','player_wallet','agent_wallet','promo_wallet','union_bank','union_promo_wallet')
     OR (p_destination IN ('union_bank','union_promo_wallet')) <> (p_union_id IS NOT NULL)
     OR (p_source='promo_wallet' AND p_destination NOT IN ('promo_wallet','club_promo_wallet','union_promo_wallet'))
     OR (p_source='member_promo_wallet' AND p_destination NOT IN ('club_promo_wallet','union_promo_wallet'))
     OR (p_source IN ('club_bank','club_promo_wallet') AND (p_union_id IS NULL OR p_from_user_id<>p_club_id))
     OR (p_source='club_bank' AND p_destination<>'union_bank')
     OR (p_source='club_promo_wallet' AND p_destination<>'union_promo_wallet')
     OR (p_from_user_id=actor AND p_source=p_destination)
     OR length(coalesce(p_reason,''))>1000 THEN
    RETURN jsonb_build_object('success',false,'error','Choose a valid wallet and an exact positive chip amount');
  END IF;
  intent:=jsonb_build_object('action','owner_wallet_claim','actor',actor,'club',p_club_id,'source_user',p_from_user_id,
          'amount',p_amount,'source',p_source,'destination',p_destination,'reason',p_reason,'union_id',p_union_id);
  gate:=public.fn_cashier_exact_intent_begin('owner_wallet_claim',p_club_id,p_op_id,intent);
  IF gate->>'state'='return' THEN RETURN gate->'response'; END IF;
  IF (p_source NOT IN ('club_bank','club_promo_wallet') AND NOT EXISTS (SELECT FROM public.club_members WHERE club_id=p_club_id AND user_id=p_from_user_id))
     OR (p_source IN ('agent_wallet','promo_wallet') AND NOT EXISTS
         (SELECT FROM public.agents WHERE club_id=p_club_id AND user_id=p_from_user_id)) THEN
    RETURN jsonb_build_object('success',false,'error','That wallet does not exist in this club');
  END IF;
  -- Serialize owner claims per (club, holder, source_wallet) so at most one
  -- active open claim can ever exist on a wallet (incident 2026-12-11).
  PERFORM pg_advisory_xact_lock(
    hashtextextended('owner-wallet-claim:'||p_club_id::text||':'||p_from_user_id::text||':'||p_source,0)
  );
  SELECT * INTO existing_open
    FROM smarter_private.owner_wallet_claims
   WHERE club_id=p_club_id
     AND holder_id=p_from_user_id
     AND source_wallet=p_source
     AND collected<requested
     AND cancelled_at IS NULL
   ORDER BY opened_at,op_id
   LIMIT 1
   FOR UPDATE;
  IF FOUND THEN
    IF existing_open.op_id=p_op_id THEN
      RETURN public.fn_cashier_exact_intent_finish(
        p_op_id,
        smarter_private.owner_claim_receipt(existing_open) || jsonb_build_object('replayed',true)
      );
    END IF;
    existing_still_active:=true;
    IF NOT smarter_private.owner_claim_authorized(existing_open.club_id,existing_open.union_id,existing_open.actor_id) THEN
      -- Mirror smarter_private.collect_owner_wallet_claim's exact canonical lock order
      -- (agent-agreement -> cashier-hierarchy -> ordered unions/union_clubs FOR SHARE ->
      -- union_wallets FOR UPDATE -> clubs FOR UPDATE) so orphan cleanup can never
      -- AB-BA deadlock or lock-upgrade deadlock against concurrent cashier traffic.
      PERFORM pg_advisory_xact_lock(hashtextextended('agent-agreement:'||p_club_id::text,0));
      PERFORM pg_advisory_xact_lock(hashtextextended('cashier-hierarchy:'||p_club_id::text,0));
      IF p_union_id IS NOT NULL OR existing_open.union_id IS NOT NULL THEN
        PERFORM 1 FROM public.unions
         WHERE (p_union_id IS NOT NULL AND id=p_union_id)
            OR (existing_open.union_id IS NOT NULL AND id=existing_open.union_id)
         ORDER BY id
         FOR SHARE;
        PERFORM 1 FROM public.union_clubs
         WHERE club_id=p_club_id
           AND ((p_union_id IS NOT NULL AND union_id=p_union_id)
                OR (existing_open.union_id IS NOT NULL AND union_id=existing_open.union_id))
         ORDER BY union_id
         FOR SHARE;
        IF p_union_id IS NOT NULL THEN
          PERFORM 1 FROM public.union_wallets WHERE union_id=p_union_id FOR UPDATE;
        END IF;
      END IF;
      -- @lifecycle-exclusive-lock: orphan cleanup only; the collector below takes this same row FOR UPDATE, so a weaker lock here would be a lock upgrade
      PERFORM 1 FROM public.clubs WHERE id=p_club_id FOR UPDATE;
      IF NOT smarter_private.owner_claim_authorized(p_club_id,p_union_id,actor) THEN
        RETURN jsonb_build_object('success',false,'error','Only the owner of this club or selected union can claim these chips');
      END IF;
      IF NOT smarter_private.owner_claim_authorized(existing_open.club_id,existing_open.union_id,existing_open.actor_id) THEN
        UPDATE smarter_private.owner_wallet_claims
           SET cancelled_at=clock_timestamp(),
               last_error='Claim authority changed'
         WHERE op_id=existing_open.op_id
         RETURNING * INTO existing_open;
        UPDATE public.cashier_rpc_operation_intents i
           SET receipt=smarter_private.owner_claim_receipt(existing_open),
               completed_at=coalesce(i.completed_at,clock_timestamp())
         WHERE i.operation_id=existing_open.op_id
           AND i.actor_user_id=existing_open.actor_id
           AND i.action='owner_wallet_claim'
           AND i.club_id=existing_open.club_id
           AND i.receipt IS NOT NULL
           AND i.receipt->>'op_id'=existing_open.op_id::text
           AND i.receipt->>'success'='true'
           AND i.receipt->'requested_amount'=to_jsonb(existing_open.requested);
        existing_still_active:=false;
      END IF;
    END IF;
    IF existing_still_active THEN
      existing_outstanding:=existing_open.requested-existing_open.collected;
      IF existing_open.actor_id=actor THEN
        RETURN jsonb_build_object(
          'success',false,
          'code','open_claim_exists',
          'error',CASE
            WHEN existing_open.union_id IS NOT DISTINCT FROM p_union_id THEN
              format(
                'An Active Claim For %s Is Already Open On This Wallet. Wait For It To Collect Or Release It Before Starting Another.',
                existing_outstanding::text
              )
            WHEN existing_open.union_id IS NULL THEN
              format(
                'You Already Have An Active Club Claim For %s Open On This Wallet. Wait For It To Collect Or Release It In Club Cashier Before Starting Another.',
                existing_outstanding::text
              )
            ELSE
              format(
                'You Already Have An Active Union Claim For %s Open On This Wallet. Wait For It To Collect Or Release It In Union Wallet Before Starting Another.',
                existing_outstanding::text
              )
          END,
          'existing_op_id',existing_open.op_id,
          'existing_requested_amount',existing_open.requested,
          'existing_collected_amount',existing_open.collected,
          'existing_outstanding_amount',existing_outstanding,
          'existing_requested_amount_text',existing_open.requested::text,
          'existing_collected_amount_text',existing_open.collected::text,
          'existing_outstanding_amount_text',existing_outstanding::text,
          'existing_opened_at',existing_open.opened_at,
          'existing_actor_is_caller',true,
          'existing_same_scope',(existing_open.union_id IS NOT DISTINCT FROM p_union_id)
        );
      ELSE
        RETURN jsonb_build_object(
          'success',false,
          'code','open_claim_exists',
          'error','Another Authorized Owner Already Has An Open Claim On This Wallet. Wait For It To Collect Or Be Released Before Starting Another.',
          'existing_actor_is_caller',false,
          'existing_same_scope',false
        );
      END IF;
    END IF;
  END IF;
  BEGIN
    INSERT INTO smarter_private.owner_wallet_claims
      (op_id,club_id,union_id,actor_id,holder_id,source_wallet,destination,reason,requested)
      VALUES(p_op_id,p_club_id,p_union_id,actor,p_from_user_id,p_source,p_destination,
             coalesce(nullif(btrim(p_reason),''),'Owner chip claim'),p_amount);
  EXCEPTION WHEN unique_violation THEN
    GET STACKED DIAGNOSTICS v_constraint = CONSTRAINT_NAME;
    IF v_constraint='owner_claims_one_open_per_wallet' THEN
      RETURN jsonb_build_object(
        'success',false,
        'code','open_claim_exists',
        'error','An Active Claim Is Already Open On This Wallet. Wait For It To Collect Or Release It Before Starting Another.'
      );
    END IF;
    RAISE;
  END;
  receipt:=smarter_private.collect_owner_wallet_claim(p_op_id);
  RETURN public.fn_cashier_exact_intent_finish(p_op_id,receipt);
END
$function$;

REVOKE ALL ON FUNCTION public.fn_owner_wallet_claim_back(uuid,uuid,numeric,text,text,text,uuid,uuid,uuid) FROM PUBLIC, anon, service_role;
GRANT EXECUTE ON FUNCTION public.fn_owner_wallet_claim_back(uuid,uuid,numeric,text,text,text,uuid,uuid,uuid) TO authenticated;

DO $post_images$
BEGIN
  IF md5(pg_get_functiondef('public.fn_owner_wallet_claim_back(uuid,uuid,numeric,text,text,text,uuid,uuid,uuid)'::regprocedure))
       IS DISTINCT FROM '85d33bcef5c8585971cdc981d06a681b' THEN
    RAISE EXCEPTION 'Post-image differs for public.fn_owner_wallet_claim_back(uuid,uuid,numeric,text,text,text,uuid,uuid,uuid)';
  END IF;
  IF NOT EXISTS (
    SELECT 1
      FROM pg_index i
      JOIN pg_class c ON c.oid = i.indexrelid
      JOIN pg_namespace n ON n.oid = c.relnamespace
     WHERE n.nspname = 'smarter_private'
       AND c.relname = 'owner_claims_one_open_per_wallet'
       AND i.indisunique
       AND i.indisvalid
       AND i.indisready
  ) THEN
    RAISE EXCEPTION 'Missing valid unique index smarter_private.owner_claims_one_open_per_wallet';
  END IF;
END
$post_images$;

-- @probe-for: public.fn_owner_wallet_claim_back
DO $probe$
DECLARE
  probe_op uuid := gen_random_uuid();
  probe_club uuid;
  probe_owner uuid;
  result jsonb;
  prev_claims text := current_setting('request.jwt.claims', true);
  prev_sub text := current_setting('request.jwt.claim.sub', true);
  prev_role text := current_setting('request.jwt.claim.role', true);
BEGIN
  -- 1. Dead browser session must still be refused with SQLSTATE 28000.
  PERFORM set_config(
    'request.jwt.claims',
    jsonb_build_object('sub', gen_random_uuid(), 'role', 'authenticated', 'session_id', gen_random_uuid(), 'aal', 'aal2')::text,
    true
  );
  PERFORM set_config('request.jwt.claim.role', 'authenticated', true);
  BEGIN
    PERFORM public.fn_owner_wallet_claim_back(
      gen_random_uuid(), gen_random_uuid(), 1, 'player_wallet', 'club_bank', 'install probe', probe_op
    );
    RAISE EXCEPTION 'Owner claim accepted a dead authenticated session';
  EXCEPTION WHEN SQLSTATE '28000' THEN
    NULL;
  END;

  -- 2. Trusted probe context: unknown club is refused without writing any obligation.
  PERFORM set_config('request.jwt.claims', '', true);
  PERFORM set_config('request.jwt.claim.sub', '', true);
  PERFORM set_config('request.jwt.claim.role', '', true);
  result := public.fn_owner_wallet_claim_back(
    NULL, gen_random_uuid(), 1, 'player_wallet', 'club_bank', 'install probe', probe_op
  );
  IF result IS DISTINCT FROM jsonb_build_object(
    'success', false,
    'error', 'Only the owner of this club or selected union can claim these chips'
  ) THEN
    RAISE EXCEPTION 'Owner claim accepted an unknown club: %', result;
  END IF;

  -- 3. Valid owner with fractional cents is refused without creating any claim.
  SELECT id, owner_id INTO probe_club, probe_owner
    FROM public.clubs
   WHERE asset = 'chips' AND owner_id IS NOT NULL
   LIMIT 1;
  IF FOUND THEN
    PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', probe_owner)::text, true);
    PERFORM set_config('request.jwt.claim.sub', probe_owner::text, true);
    PERFORM set_config('request.jwt.claim.role', '', true);
    result := public.fn_owner_wallet_claim_back(
      probe_club, gen_random_uuid(), 1.001, 'player_wallet', 'club_bank', 'install probe', probe_op
    );
    IF result IS DISTINCT FROM jsonb_build_object(
      'success', false,
      'error', 'Choose a valid wallet and an exact positive chip amount'
    ) THEN
      RAISE EXCEPTION 'Owner claim accepted fractional cents: %', result;
    END IF;
  END IF;

  IF EXISTS (SELECT FROM smarter_private.owner_wallet_claims WHERE op_id = probe_op) THEN
    RAISE EXCEPTION 'A refused owner claim created an obligation';
  END IF;

  PERFORM set_config('request.jwt.claims', coalesce(prev_claims, ''), true);
  PERFORM set_config('request.jwt.claim.sub', coalesce(prev_sub, ''), true);
  PERFORM set_config('request.jwt.claim.role', coalesce(prev_role, ''), true);
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END
$probe$;

COMMIT;
