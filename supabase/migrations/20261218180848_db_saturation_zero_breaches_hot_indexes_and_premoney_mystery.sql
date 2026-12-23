-- 20261218180848_db_saturation_zero_breaches_hot_indexes_and_premoney_mystery.sql
--
-- Version reserved by scripts/new-migration.mjs against origin/main and every
-- remote branch.
--
-- FULL-STACK PERFORMANCE & RELIABILITY OVERHAUL - DATABASE WAVE 4 (2026-12-18)
--
-- 1. Five bounded-runtime concurrent hot-path indexes (pre-BEGIN, verified
--    indisvalid AND indisready AND indislive inside BEGIN ... COMMIT):
--      * idx_table_chat_table_created_desc on public.table_chat (11 MB):
--        eliminates 18,246 full-table sequential scans (1.30B tuples read,
--        25.19 ms mean) on every table open and chat load.
--      * idx_accounting_conversations_scope_sender_conv and
--        idx_accounting_conversations_scope_recipient_conv on
--        public.accounting_conversations (3.3 MB): eliminates 234,057 seq scans
--        (2.10B tuples read across 922,881 PostgREST calls) where sender_id /
--        recipient_id sat behind issuer_type and issuer_id in the composite PK.
--      * idx_tournament_bounty_awards_open_incl_paid on
--        public.tournament_bounty_awards (3.0 MB): covers
--        fn_tournament_has_pending_bounty_work and fn_mystery_bounty_settle
--        queries filtering status IN ('reserved', 'revealed', 'paid'), closing
--        the 332,879 seq-scan gap left by idx_bounty_awards_table_open (which
--        omitted 'paid').
--      * idx_engine_maintenance_thaws_announced_at on
--        public.engine_maintenance_thaws (2.6 MB): covers announced_at lookups
--        in certified recovery validation.
--
-- 2. Clear all 18 fn_db_saturation_selftest() breaches (18 -> 0):
--      * public.cash_hourly_table_starts (160 kB): replace emergency unthrottled
--        autovacuum_vacuum_cost_delay = 0 with cost_delay = 2 and
--        cost_limit = 1000 while preserving fillfactor = 70 and scale factors.
--      * Wrap all 17 active prune/sweep pg_cron commands lacking an overlap
--        guard in pg_try_advisory_lock / pg_advisory_unlock via command-only
--        cron.alter_job (zero schedule changes, zero cron-roster.tsv drift),
--        upgrading the 3 legacy raw DELETE commands to bounded 10,000-row ctid
--        batches and keeping PROCEDURE ca-promo-profit-hourly-sweep free of
--        EXCEPTION subtransactions so internal COMMIT statements succeed.
--
-- 3. Fix pre-money Mystery Bounty lobby re-entry P0404
--    (public.fn_ca_settle_bounty_rebuy_generation_v1):
--      * When a player busts before Mystery Bounties activate in a chests-only
--        event (mystery_bounty_regular_pool_percent = 0) and lets the 6-second
--        in-table prompt expire before tapping Re-Enter in TournamentDetails,
--        fn_claim_bounty_legacy_candidate_20260907 has already placed the bust
--        (state = 'eliminated', status = 'eliminated') and deliberately written
--        no tournament_bounty_obligations row (mystery_bounties_start_in_the_money:
--        the old head remains in tournaments.bounty_pool as residual).
--      * Previously, fn_ca_settle_bounty_rebuy_generation_v1 only accepted a
--        missing obligation for state = 'pending' and rejected already-closed
--        pre-money Mystery Bounty generations with P0404 ('Bounty rebuy cannot
--        create a missing closed-generation obligation' - 55 live player
--        failures). Now it verifies the exact zero-stack hand_atomic_commits
--        witness predates mystery activation, retires any residual head
--        snapshot (0 or bounty_amount -> 0), and returns the exact mystery_pre
--        no_bounty_head contract expected by process_tournament_rebuy, while
--        every PKO, regular bounty, and post-activation mystery bust without
--        an obligation continues to fail closed with P0404.
--
-- @live-proof: (SELECT (SELECT count(*) FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'public' AND i.indisvalid AND i.indisready AND i.indislive AND c.relname IN ('idx_table_chat_table_created_desc','idx_accounting_conversations_scope_sender_conv','idx_accounting_conversations_scope_recipient_conv','idx_tournament_bounty_awards_open_incl_paid','idx_engine_maintenance_thaws_announced_at')) = 5 AND EXISTS (SELECT 1 FROM pg_class WHERE oid = 'public.cash_hourly_table_starts'::regclass AND reloptions @> ARRAY['fillfactor=70','autovacuum_vacuum_cost_delay=2','autovacuum_vacuum_cost_limit=1000']) AND NOT EXISTS (SELECT 1 FROM cron.job WHERE active AND jobname IN ('prune_idempotency_keys','index-usage-snapshot-prune-daily','ca-hand-facts-prune-daily','ca-op-claims-prune-daily','ca-conservation-sweep-hourly','prune-ca-hand-facts','ca-diamond-prune-history-daily','client-error-events-prune','lightning-alert-sweep-1m','ca-rabbit-hunt-offers-prune','ca-promo-profit-hourly-sweep','ca-cash-hand-chair-clubs-prune-daily','ca-cash-seat-occupancy-history-prune-daily','horse-dealt-hole-cards-prune','ca-engine-lifecycle-logs-prune-daily','retention-sweep','horse-decision-records-prune') AND command NOT ILIKE '%pg_try_advisory_lock%') AND position('A PRE-MONEY MYSTERY LOBBY RE-ENTRY HAS NO OBLIGATION ROW EITHER' IN pg_get_functiondef('public.fn_ca_settle_bounty_rebuy_generation_v1(uuid,uuid,uuid)'::regprocedure)) > 0)

CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_table_chat_table_created_desc
  ON public.table_chat (table_id, created_at DESC);

CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_accounting_conversations_scope_sender_conv
  ON public.accounting_conversations (scope_id, sender_id, conversation_id)
  INCLUDE (recipient_id, last_discussion_at);

CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_accounting_conversations_scope_recipient_conv
  ON public.accounting_conversations (scope_id, recipient_id, conversation_id)
  INCLUDE (sender_id, last_discussion_at);

CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_tournament_bounty_awards_open_incl_paid
  ON public.tournament_bounty_awards (tournament_id, status)
  INCLUDE (table_id, reserved_at)
  WHERE status IN ('reserved', 'revealed', 'paid');

CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_engine_maintenance_thaws_announced_at
  ON public.engine_maintenance_thaws (announced_at);

BEGIN;

SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '8s';

-- ---------------------------------------------------------------------------
-- PART 1: Verify all 5 concurrent hot-path indexes are valid, ready, and live
-- ---------------------------------------------------------------------------
DO $verify_indexes$
DECLARE
  v_idx text;
  v_ok boolean;
  v_indexes text[] := ARRAY[
    'idx_table_chat_table_created_desc',
    'idx_accounting_conversations_scope_sender_conv',
    'idx_accounting_conversations_scope_recipient_conv',
    'idx_tournament_bounty_awards_open_incl_paid',
    'idx_engine_maintenance_thaws_announced_at'
  ];
BEGIN
  FOREACH v_idx IN ARRAY v_indexes LOOP
    SELECT (i.indisvalid AND i.indisready AND i.indislive)
      INTO v_ok
      FROM pg_index i
      JOIN pg_class c ON c.oid = i.indexrelid
      JOIN pg_namespace n ON n.oid = c.relnamespace
     WHERE n.nspname = 'public'
       AND c.relname = v_idx;
    IF v_ok IS NOT TRUE THEN
      RAISE EXCEPTION 'concurrent index public.% missing or invalid (ok=%)', v_idx, v_ok
        USING ERRCODE = '55000';
    END IF;
  END LOOP;
END $verify_indexes$;

-- ---------------------------------------------------------------------------
-- PART 2A: Throttle autovacuum on public.cash_hourly_table_starts
-- ---------------------------------------------------------------------------
DO $throttle_autovacuum$
BEGIN
  IF to_regclass('public.cash_hourly_table_starts') IS NOT NULL THEN
    ALTER TABLE public.cash_hourly_table_starts SET (
      fillfactor = 70,
      autovacuum_vacuum_scale_factor = 0.02,
      autovacuum_analyze_scale_factor = 0.01,
      autovacuum_vacuum_cost_delay = 2,
      autovacuum_vacuum_cost_limit = 1000
    );
  END IF;
END $throttle_autovacuum$;

-- ---------------------------------------------------------------------------
-- PART 2B: Add non-overlapping pg_try_advisory_lock guards to all 17 unguarded
-- prune/sweep pg_cron commands (command-only alter_job; schedules untouched)
-- ---------------------------------------------------------------------------
DO $guard_prune_crons$
DECLARE
  r record;
  v_body text;
  v_lock_key text;
  v_new_cmd text;
  v_target_jobs constant text[] := ARRAY[
    'prune_idempotency_keys',
    'index-usage-snapshot-prune-daily',
    'ca-hand-facts-prune-daily',
    'ca-op-claims-prune-daily',
    'ca-conservation-sweep-hourly',
    'prune-ca-hand-facts',
    'ca-diamond-prune-history-daily',
    'client-error-events-prune',
    'lightning-alert-sweep-1m',
    'ca-rabbit-hunt-offers-prune',
    'ca-promo-profit-hourly-sweep',
    'ca-cash-hand-chair-clubs-prune-daily',
    'ca-cash-seat-occupancy-history-prune-daily',
    'horse-dealt-hole-cards-prune',
    'ca-engine-lifecycle-logs-prune-daily',
    'retention-sweep',
    'horse-decision-records-prune'
  ];
BEGIN
  IF to_regclass('cron.job') IS NULL
     OR to_regprocedure('cron.alter_job(bigint,text,text,text,text,boolean)') IS NULL THEN
    RETURN;
  END IF;

  FOR r IN
    SELECT j.jobid, j.jobname, j.command
      FROM cron.job j
     WHERE j.active IS TRUE
       AND j.jobname = ANY(v_target_jobs)
       AND j.command NOT ILIKE '%pg_try_advisory_lock%'
     ORDER BY j.jobid
  LOOP
    v_lock_key := r.jobname || ':cron';

    IF r.jobname = 'prune_idempotency_keys' THEN
      -- @bounded-cron-delete: bounded 10000-row ctid batch with pg_try_advisory_lock
      v_new_cmd := format(
        'DO $job$ BEGIN IF pg_try_advisory_lock(hashtext(%L)) THEN BEGIN PERFORM set_config(''statement_timeout'', ''60s'', true); PERFORM set_config(''lock_timeout'', ''2s'', true); DELETE FROM public.transaction_idempotency_keys WHERE ctid = ANY(ARRAY(SELECT ctid FROM public.transaction_idempotency_keys WHERE created_at < now() - interval ''30 days'' LIMIT 10000)); EXCEPTION WHEN OTHERS THEN PERFORM pg_advisory_unlock(hashtext(%L)); RAISE; END; PERFORM pg_advisory_unlock(hashtext(%L)); END IF; END $job$;',
        v_lock_key, v_lock_key, v_lock_key
      );
    ELSIF r.jobname = 'ca-hand-facts-prune-daily' THEN
      -- @bounded-cron-delete: bounded 10000-row ctid batch with pg_try_advisory_lock
      v_new_cmd := format(
        'DO $job$ BEGIN IF pg_try_advisory_lock(hashtext(%L)) THEN BEGIN PERFORM set_config(''statement_timeout'', ''60s'', true); PERFORM set_config(''lock_timeout'', ''2s'', true); DELETE FROM public.ca_hand_financial_facts WHERE ctid = ANY(ARRAY(SELECT ctid FROM public.ca_hand_financial_facts WHERE captured_at < now() - interval ''90 days'' LIMIT 10000)); EXCEPTION WHEN OTHERS THEN PERFORM pg_advisory_unlock(hashtext(%L)); RAISE; END; PERFORM pg_advisory_unlock(hashtext(%L)); END IF; END $job$;',
        v_lock_key, v_lock_key, v_lock_key
      );
    ELSIF r.jobname = 'ca-op-claims-prune-daily' THEN
      -- @bounded-cron-delete: bounded 10000-row ctid batch with pg_try_advisory_lock
      v_new_cmd := format(
        'DO $job$ BEGIN IF pg_try_advisory_lock(hashtext(%L)) THEN BEGIN PERFORM set_config(''statement_timeout'', ''30s'', true); PERFORM set_config(''lock_timeout'', ''2s'', true); DELETE FROM public.ca_op_claims WHERE ctid = ANY(ARRAY(SELECT ctid FROM public.ca_op_claims WHERE claimed_at < now() - interval ''14 days'' LIMIT 10000)); EXCEPTION WHEN OTHERS THEN PERFORM pg_advisory_unlock(hashtext(%L)); RAISE; END; PERFORM pg_advisory_unlock(hashtext(%L)); END IF; END $job$;',
        v_lock_key, v_lock_key, v_lock_key
      );
    ELSIF r.command ~* '^\s*CALL\s+' THEN
      -- Stored procedures (such as sp_ca_promo_profit_hourly_sweep) execute
      -- internal COMMIT statements, so must NOT sit inside an EXCEPTION
      -- subtransaction block.
      v_body := rtrim(btrim(r.command), ';');
      v_new_cmd := format(
        'DO $job$ BEGIN IF pg_try_advisory_lock(hashtext(%L)) THEN %s; PERFORM pg_advisory_unlock(hashtext(%L)); END IF; END $job$;',
        v_lock_key, v_body, v_lock_key
      );
    ELSE
      -- Function-call commands ([SET ...;] SELECT schema.fn(...)): convert
      -- top-level SELECT to PL/pgSQL PERFORM while keeping any leading SET
      -- statement_timeout / lock_timeout configuration verbatim.
      v_body := regexp_replace(rtrim(btrim(r.command), ';'), '(^|;\s*)SELECT\s+', '\1PERFORM ', 'i');
      v_new_cmd := format(
        'DO $job$ BEGIN IF pg_try_advisory_lock(hashtext(%L)) THEN BEGIN %s; EXCEPTION WHEN OTHERS THEN PERFORM pg_advisory_unlock(hashtext(%L)); RAISE; END; PERFORM pg_advisory_unlock(hashtext(%L)); END IF; END $job$;',
        v_lock_key, v_body, v_lock_key, v_lock_key
      );
    END IF;

    PERFORM cron.alter_job(r.jobid, command := v_new_cmd);
  END LOOP;

  IF EXISTS (
    SELECT 1
      FROM cron.job j
     WHERE j.active IS TRUE
       AND j.jobname = ANY(v_target_jobs)
       AND j.command NOT ILIKE '%pg_try_advisory_lock%'
  ) THEN
    RAISE EXCEPTION 'one or more target prune/sweep jobs remain without pg_try_advisory_lock'
      USING ERRCODE = '55000';
  END IF;
END $guard_prune_crons$;

-- ---------------------------------------------------------------------------
-- PART 3: Pre-money Mystery Bounty lobby re-entry after 6s table prompt expiry
-- ---------------------------------------------------------------------------
DO $patch_pre_money_mystery_lobby_reentry$
DECLARE
  v_sig constant regprocedure :=
    'public.fn_ca_settle_bounty_rebuy_generation_v1(uuid,uuid,uuid)'::regprocedure;
  v_expected_pre_md5 constant text := '1d249875178e01b1277bf11048b69d15';
  v_marker constant text :=
    'A PRE-MONEY MYSTERY LOBBY RE-ENTRY HAS NO OBLIGATION ROW EITHER';
  v_def text;
  v_src text;
  v_old text;
  v_new text;
BEGIN
  SELECT prosrc INTO v_src FROM pg_proc WHERE oid = v_sig;
  IF position(v_marker IN v_src) > 0 THEN
    RETURN;
  END IF;

  v_def := pg_get_functiondef(v_sig);
  IF md5(v_def) IS DISTINCT FROM v_expected_pre_md5 THEN
    RAISE EXCEPTION
      'fn_ca_settle_bounty_rebuy_generation_v1 pre-image md5 mismatch: expected %, got %',
      v_expected_pre_md5, md5(v_def)
      USING ERRCODE = '55000';
  END IF;

  v_old := $old$  IF NOT FOUND THEN
    -- A new obligation may be born here only for the still-open generation
    -- this purchase is replacing. An already-eliminated generation must carry
    -- its durable outbox; this path never reconstructs one from history.
    IF v_candidate.state<>'pending'
       OR v_player.status::text<>'playing'
       OR v_candidate.rebuy_prompt_until IS NULL
       OR v_candidate.rebuy_prompt_until<=clock_timestamp() THEN
      RAISE EXCEPTION 'Bounty rebuy cannot create a missing closed-generation obligation'
        USING ERRCODE='P0404';
    END IF;$old$;

  IF (length(v_def) - length(replace(v_def, v_old, ''))) <> length(v_old) THEN
    RAISE EXCEPTION 'fn_ca_settle_bounty_rebuy_generation_v1 obligation-missing anchor not found exactly once'
      USING ERRCODE = '55000';
  END IF;

  v_new := $new$  IF NOT FOUND THEN
    -- A PRE-MONEY MYSTERY LOBBY RE-ENTRY HAS NO OBLIGATION ROW EITHER (2026-12-18).
    -- When the 6s in-table prompt expires before the player taps Re-Enter in
    -- TournamentDetails, fn_claim_bounty_legacy_candidate_20260907 has already
    -- placed the bust (state='eliminated', status='eliminated') and deliberately
    -- written no tournament_bounty_obligations row (mystery_bounties_start_in_the_money:
    -- the old head stays in tournaments.bounty_pool as residual). Verify the
    -- exact zero-stack hand_atomic_commits witness predates mystery activation,
    -- retire any remaining old head snapshot (0 or bounty_amount -> 0), and
    -- return the exact mystery_pre no_bounty_head receipt.
    IF v_candidate.state='eliminated'
       AND v_player.status::text='eliminated'
       AND COALESCE(v_t.is_mystery_bounty,false)
       AND NOT COALESCE(v_t.is_pko,false)
       AND COALESCE(v_t.mystery_bounty_regular_pool_percent,50)=0
       AND EXISTS (
         SELECT 1
           FROM public.hand_atomic_commits a
          WHERE a.table_id=v_candidate.table_id
            AND a.hand_id=v_candidate.hand_id
            AND a.hand_number=v_candidate.hand_number
            AND COALESCE(a.stack_result->'written'->>p_user_id::text,'') ~ '^-?[0-9]+([.][0-9]+)?$'
            AND (a.stack_result->'written'->>p_user_id::text)::numeric=0
            AND (
              COALESCE(v_t.mystery_bounty_stage,'pending')='pending'
              OR (
                COALESCE(v_t.mystery_bounty_activation_generation,0)>0
                AND a.committed_at IS NOT NULL
                AND EXISTS (
                  SELECT 1
                    FROM public.tournament_mystery_activation_receipts ar
                   WHERE ar.tournament_id=p_tournament_id
                     AND ar.activation_generation=v_t.mystery_bounty_activation_generation
                     AND ar.activated_at IS NOT NULL
                     AND a.committed_at<ar.activated_at
                )
              )
            )
       ) THEN
      SELECT tp.current_bounty INTO v_head_after
        FROM public.tournament_players tp
       WHERE tp.tournament_id=p_tournament_id AND tp.user_id=p_user_id
       FOR UPDATE;
      IF round(COALESCE(v_head_after,0),2)<>0
         AND round(COALESCE(v_head_after,0),2)<>round(COALESCE(v_t.bounty_amount,0),2) THEN
        RAISE EXCEPTION 'Bounty rebuy old head changed before retirement'
          USING ERRCODE='55000';
      END IF;
      UPDATE public.tournament_players tp
         SET current_bounty=0
       WHERE tp.tournament_id=p_tournament_id AND tp.user_id=p_user_id
         AND round(COALESCE(tp.current_bounty,0),2) IN
               (0,round(COALESCE(v_t.bounty_amount,0),2));
      GET DIAGNOSTICS v_rows=ROW_COUNT;
      IF v_rows<>1 OR EXISTS (
        SELECT 1 FROM public.tournament_players tp
         WHERE tp.tournament_id=p_tournament_id AND tp.user_id=p_user_id
           AND round(COALESCE(tp.current_bounty,0),2)<>0) THEN
        RAISE EXCEPTION 'Bounty rebuy old head was not retired exactly once'
          USING ERRCODE='P0404';
      END IF;
      RETURN jsonb_build_object(
        'ok',true,'obligation_id',NULL,'mode','mystery_pre',
        'no_bounty_head',true,'old_head',round(COALESCE(v_head_after,0),2),
        'marker_verified',true,'old_head_cleared',true);
    END IF;

    -- A new obligation may be born here only for the still-open generation
    -- this purchase is replacing. An already-eliminated generation must carry
    -- its durable outbox; this path never reconstructs one from history.
    IF v_candidate.state<>'pending'
       OR v_player.status::text<>'playing'
       OR v_candidate.rebuy_prompt_until IS NULL
       OR v_candidate.rebuy_prompt_until<=clock_timestamp() THEN
      RAISE EXCEPTION 'Bounty rebuy cannot create a missing closed-generation obligation'
        USING ERRCODE='P0404';
    END IF;$new$;

  EXECUTE replace(v_def, v_old, v_new);

  SELECT prosrc INTO v_src FROM pg_proc WHERE oid = v_sig;
  IF position(v_marker IN v_src) = 0
     OR position('A MYSTERY REBUY BEFORE THE MONEY HAS NO HEAD TO SETTLE' IN v_src) = 0
     OR position('A PRE-MONEY MYSTERY REBUY RETIRES ITS OLD HEAD SNAPSHOT' IN v_src) = 0 THEN
    RAISE EXCEPTION 'patched fn_ca_settle_bounty_rebuy_generation_v1 missing required markers'
      USING ERRCODE = '55000';
  END IF;

  IF NOT EXISTS (
    SELECT 1
      FROM pg_proc p
     WHERE p.oid = v_sig
       AND p.prosecdef
       AND p.proconfig = ARRAY['search_path=public, pg_temp', 'statement_timeout=30s']::text[]
       AND NOT has_function_privilege('service_role', p.oid, 'EXECUTE')
       AND NOT has_function_privilege('authenticated', p.oid, 'EXECUTE')
       AND NOT has_function_privilege('anon', p.oid, 'EXECUTE')
  ) THEN
    RAISE EXCEPTION 'patched fn_ca_settle_bounty_rebuy_generation_v1 lost security definer, proconfig, or owner-only ACL'
      USING ERRCODE = '42501';
  END IF;
END $patch_pre_money_mystery_lobby_reentry$;

-- ---------------------------------------------------------------------------
-- PART 4: Unwound install-time behavioral probe
-- ---------------------------------------------------------------------------
-- @probe-for: public.fn_ca_settle_bounty_rebuy_generation_v1
DO $probe$
BEGIN
  BEGIN
    PERFORM public.fn_ca_settle_bounty_rebuy_generation_v1(
      '00000000-0000-0000-0000-000000000000'::uuid,
      '00000000-0000-0000-0000-000000000000'::uuid,
      '00000000-0000-0000-0000-000000000000'::uuid
    );
    RAISE EXCEPTION 'expected not-claimable refusal';
  EXCEPTION WHEN object_not_in_prerequisite_state THEN
    IF SQLERRM NOT LIKE '%Bounty rebuy generation is not claimable%' THEN
      RAISE;
    END IF;
  END;
  RAISE EXCEPTION 'probe-unwind';
EXCEPTION WHEN raise_exception THEN
  IF SQLERRM <> 'probe-unwind' THEN RAISE; END IF;
END $probe$;

COMMIT;
