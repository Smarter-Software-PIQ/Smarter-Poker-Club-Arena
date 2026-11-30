-- 20261130132056_a_lock_queue_never_stalls_the_schema_cache_and_an_internal_e.sql
--
-- Version reserved by scripts/new-migration.mjs against origin/main and every
-- remote branch, so it cannot collide with another agent's in-flight work.
--
-- A LOCK QUEUE NEVER STALLS THE SCHEMA CACHE, AN INTERNAL ERROR NEVER STRANDS
-- A RAKE, AND A CERTIFICATION CLUB'S STATEMENT NEVER BLOCKS THE WEEKLY CLOSE
--
-- Reliability incidents of 2026-11-30 (Chicago):
--   c26a3152 PokerSettlementBlocked, c47b3df7 authoritative_hand_unreachable,
--   3137e72c hand_history_failed, e8dfb34d HorseFleetThroughputPolicyUnknown,
--   7e27739d PagerDeliveryFailing (one cause, part 1);
--   7afab1ba bank_obligation_terminal_refusal, 6a530715 0.09 chip drift,
--   c01809b7 fn_post_commit_stranded_watchdog (one cause, parts 2 and 3);
--   24cc0da7 weekly_club_accounting (part 4).
--
-- 1. THE 03:22 SCHEMA-CACHE OUTAGE, READ FROM THE POSTGRES LOG.
--    At 09:22:00 UTC the hourly cron union-pnl-inventory-layer-precompute (job
--    507, ':22') reached `TRUNCATE public.union_pnl_inventory_seal_layers, ...`
--    with no lock_timeout. The Monday weekly-union-books run (job 564) was
--    reading those tables, so the TRUNCATE's ACCESS EXCLUSIVE request queued
--    for 177,764 ms ("process 1177485 acquired AccessExclusiveLock on relation
--    94208299 ... after 177764.303 ms"; 94208299 = union_pnl_inventory_seal_layers).
--    A queued ACCESS EXCLUSIVE blocks every new reader. PostgREST's schema-cache
--    query reads every exposed relation, waited behind it, and was cancelled by
--    the authenticator's 8 s lock_timeout every ~10 s: 18,570 PGRST002 "Could
--    not query the database for the schema cache" from 09:22:09 to 09:25:19, and
--    every engine RPC answered 503 for three minutes. That is why hand
--    #61500474 exhausted its 13 identical attempts (it was disposed whole: no
--    hand_history, no commit, no unaccounted seat exit), why seven settlements
--    read as blocked, why the horse admission policy could not be read and why
--    Alertmanager could not reach the operational inbox.
--    The same unbounded TRUNCATE sits in fn_union_pnl_inventory_seal_advance and
--    fn_union_pnl_inventory_snapshot_save. Each now takes its lock first through
--    smarter_private.fn_try_lock_for_truncate, which waits at most 2 s and then
--    gives up, so a busy table delays readers by at most 2 s (under the
--    authenticator's 8 s), never minutes. The precompute then skips the tick
--    (its next hourly run stages the week, its own schedule); the two weekly
--    close steps refuse with 55P03, which their callers already treat as "not
--    now" and retry on the next attempt. Row DELETE was rejected: the snapshot
--    table holds 7.3M rows (4 GB).
--
-- 2. AN INTERNAL ERROR IS NOT A MONEY RULE.
--    Hand d0314319 (table 8cc3373b, #61498287, 08:06:33 UTC) stored a 0.09 rake.
--    fn_ca_bank_pending_cash_rake was refused with "XX000: cannot find parent
--    statement on pldbgapi2 call stack" - plpgsql_check's call-stack hook, which
--    Supabase preloads, failing inside a nested EXCEPTION block (seen before on
--    2026-09-11). bank_refusal_is_transient only knows classes 40/53/57/08 and
--    55P03/55006, so XX000 was held as "a rule no retry can change". An internal
--    error is never a business rule. Both bankers now retry XX000 like a lock
--    timeout for up to 5 attempts; a sixth refusal is held terminal exactly as
--    before, so a genuinely deterministic engine bug still cannot pin a table.
--    bank_refusal_is_transient itself is unchanged: the reporting triggers of
--    20261123072817 use it to refuse their money statement, and that contract
--    is not widened here.
--
-- 3. A HELD OBLIGATION ON A CLOSED TABLE IS STILL ASKED AGAIN.
--    The re-ask after a money-law change (20261118192000) ran only from the next
--    hand of the SAME table. The epoch moved to 3 at 10:16 UTC, but table
--    8cc3373b (a feeder) closed at 08:49, so its 0.09 had no next hand and was
--    stranded for good (the 0.09 drift and the stranded-obligation watchdog).
--    The re-ask now also picks held obligations whose table is closed, from any
--    table's pass, LIMIT 4 as before, through the same banker (FOR UPDATE SKIP
--    LOCKED, idempotent). Installing this file is itself a money-law change, so
--    the held 0.09 is re-asked by the first hand pass after install and banked
--    to its own club through atomic_distribute_rake.
--
-- 4. A CERTIFICATION PARTY HAS NO AUDIENCE.
--    fn_accounting_invoice_party_users deliberately excludes reserved
--    certification identities (fn_ca_reserved_certification_identity). The
--    clubs "Cert HU 58868468", "Cert HU 61667112" and "Cert HU 00375395" are
--    made only of those identities, so their club_weekly_accounting statements
--    resolved to nobody and fn_deliver_accounting_invoice raised
--    accounting_invoice_recipient_missing, failing the weekly club accounting.
--    A party that is empty ONLY because every person of record is a reserved
--    certification identity is now recorded and marked sent with no message,
--    as every record-only invoice already is. A party empty for any other
--    reason (a deleted or departed owner) still refuses as before.
--
-- Preimage pins below refuse the install if any body changed since it was read.
-- Function bodies only: no table lock, no data change.
--
-- @live-proof: (SELECT to_regprocedure('smarter_private.fn_try_lock_for_truncate(regclass[])') IS NOT NULL AND to_regprocedure('smarter_private.fn_accounting_party_is_certification_only(text,uuid)') IS NOT NULL AND position('fn_try_lock_for_truncate' IN pg_get_functiondef('public.fn_union_pnl_inventory_layer_precompute()'::regprocedure)) > 0 AND position('fn_try_lock_for_truncate' IN pg_get_functiondef('public.fn_union_pnl_inventory_seal_advance(timestamptz,boolean)'::regprocedure)) > 0 AND position('fn_try_lock_for_truncate' IN pg_get_functiondef('public.fn_union_pnl_inventory_snapshot_save(timestamptz,timestamptz,bigint,bigint,text,text,bigint)'::regprocedure)) > 0 AND position('bank_refusal_is_retryable_internal' IN pg_get_functiondef('public.fn_ca_bank_pending_cash_rake(uuid)'::regprocedure)) > 0 AND position('bank_refusal_is_retryable_internal' IN pg_get_functiondef('public.fn_ca_bank_pending_hand_obligations(uuid)'::regprocedure)) > 0 AND position('A HELD OBLIGATION ON A CLOSED TABLE' IN pg_get_functiondef('public.fn_project_hand_side_effects(uuid)'::regprocedure)) > 0 AND position('fn_accounting_party_is_certification_only' IN pg_get_functiondef('public.fn_deliver_accounting_invoice(uuid)'::regprocedure)) > 0)

BEGIN;

SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '10s';

DO $preimage$
BEGIN
  IF md5(pg_get_functiondef('public.fn_union_pnl_inventory_layer_precompute()'::regprocedure)) IS DISTINCT FROM '34f2c2f1e87f8eab0e68567563526427' THEN
    RAISE EXCEPTION 'preimage of fn_union_pnl_inventory_layer_precompute changed: re-read before editing' USING ERRCODE = '55000'; END IF;
  IF md5(pg_get_functiondef('public.fn_union_pnl_inventory_seal_advance(timestamptz,boolean)'::regprocedure)) IS DISTINCT FROM 'c2550f8714fede1047ed2efcf396d697' THEN
    RAISE EXCEPTION 'preimage of fn_union_pnl_inventory_seal_advance changed: re-read before editing' USING ERRCODE = '55000'; END IF;
  IF md5(pg_get_functiondef('public.fn_union_pnl_inventory_snapshot_save(timestamptz,timestamptz,bigint,bigint,text,text,bigint)'::regprocedure)) IS DISTINCT FROM '69836c3f54e43cfbdf062c7893f57fed' THEN
    RAISE EXCEPTION 'preimage of fn_union_pnl_inventory_snapshot_save changed: re-read before editing' USING ERRCODE = '55000'; END IF;
  IF md5(pg_get_functiondef('public.fn_ca_bank_pending_cash_rake(uuid)'::regprocedure)) IS DISTINCT FROM 'bfe080a5f8f502c7de1077adef8ca5be' THEN
    RAISE EXCEPTION 'preimage of fn_ca_bank_pending_cash_rake changed: re-read before editing' USING ERRCODE = '55000'; END IF;
  IF md5(pg_get_functiondef('public.fn_ca_bank_pending_hand_obligations(uuid)'::regprocedure)) IS DISTINCT FROM '867823822eec0b2b849e3681f1e4a388' THEN
    RAISE EXCEPTION 'preimage of fn_ca_bank_pending_hand_obligations changed: re-read before editing' USING ERRCODE = '55000'; END IF;
  IF md5(pg_get_functiondef('public.fn_project_hand_side_effects(uuid)'::regprocedure)) IS DISTINCT FROM '1053959db07dd87a835362df2de93951' THEN
    RAISE EXCEPTION 'preimage of fn_project_hand_side_effects changed: re-read before editing' USING ERRCODE = '55000'; END IF;
  -- e548d302 is the body production serves (read 2026-11-30); 24cffb64 is the
  -- post-image 20261020184651 declares. Later in-place edits moved it without
  -- declaring one; the counted text edit below refuses any other body.
  IF md5(pg_get_functiondef('public.fn_deliver_accounting_invoice(uuid)'::regprocedure)) NOT IN ('e548d30278734c910f8f87d4b783142d', '24cffb644a4ccad0daf4de38cbc20887') THEN
    RAISE EXCEPTION 'preimage of fn_deliver_accounting_invoice changed: re-read before editing' USING ERRCODE = '55000'; END IF;
END $preimage$;

-- ---------------------------------------------------------------------------
-- Shared helpers.
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION smarter_private.fn_try_lock_for_truncate(p_relations regclass[])
 RETURNS boolean
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
-- A TRUNCATE needs ACCESS EXCLUSIVE, and a queued ACCESS EXCLUSIVE blocks every
-- new reader of the table, PostgREST's schema-cache load included
-- (20261130132056). Take the lock first, waiting at most 2 s, and restore the
-- caller's lock_timeout either way. true = held until the caller's COMMIT.
DECLARE
  v_prior text := current_setting('lock_timeout');
BEGIN
  IF p_relations IS NULL OR cardinality(p_relations) = 0 THEN RETURN true; END IF;
  PERFORM set_config('lock_timeout', '2s', true);
  BEGIN
    -- One statement, one attempt, every relation at once (never a retry loop).
    EXECUTE format('LOCK TABLE %s IN ACCESS EXCLUSIVE MODE',
      (SELECT string_agg(r::text, ', ') FROM unnest(p_relations) AS r));
  EXCEPTION WHEN lock_not_available THEN
    PERFORM set_config('lock_timeout', v_prior, true);
    RETURN false;
  END;
  PERFORM set_config('lock_timeout', v_prior, true);
  RETURN true;
END
$function$;
REVOKE ALL ON FUNCTION smarter_private.fn_try_lock_for_truncate(regclass[]) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION smarter_private.fn_try_lock_for_truncate(regclass[]) TO service_role;

CREATE OR REPLACE FUNCTION smarter_private.bank_refusal_is_retryable_internal(p_sqlstate text, p_attempts integer)
 RETURNS boolean
 LANGUAGE sql
 IMMUTABLE
 SET search_path TO 'pg_catalog'
AS $function$
  -- XX000 is PostgreSQL's (or a preloaded extension's) internal error, never a
  -- money rule (20261130132056). Retried like a lock timeout for five
  -- attempts; after that it is held terminal like any deterministic refusal.
  SELECT p_sqlstate = 'XX000' AND COALESCE(p_attempts, 0) < 5
$function$;
REVOKE ALL ON FUNCTION smarter_private.bank_refusal_is_retryable_internal(text, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION smarter_private.bank_refusal_is_retryable_internal(text, integer) TO service_role;

CREATE OR REPLACE FUNCTION smarter_private.fn_accounting_party_is_certification_only(p_kind text, p_id uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
  -- The people of record of fn_accounting_invoice_party_users BEFORE its
  -- certification filter: true only when there is at least one and every one
  -- is a reserved certification identity (20261130132056).
  WITH raw AS (
    SELECT DISTINCT p.id FROM public.profiles p WHERE p.status IS DISTINCT FROM 'deleted' AND p.id IN (
      SELECT p_id WHERE p_kind IN ('agent','player')
      UNION SELECT c.owner_id FROM public.clubs c WHERE p_kind = 'club' AND c.id = p_id
      UNION SELECT m.user_id FROM public.club_members m WHERE p_kind = 'club' AND m.club_id = p_id
        AND m.role IN ('owner','co_owner','admin') AND COALESCE(m.status,'active') IN ('active','approved')
        AND m.membership_lifecycle_status = 'active'
      UNION SELECT u.owner_id FROM public.unions u WHERE p_kind = 'union' AND u.id = p_id
      UNION SELECT a.user_id FROM public.union_admins a WHERE p_kind = 'union' AND a.union_id = p_id
        AND public.fn_union_overseer_of_record(p_id, a.user_id)))
  SELECT EXISTS (SELECT 1 FROM raw)
     AND NOT EXISTS (SELECT 1 FROM raw r WHERE NOT public.fn_ca_reserved_certification_identity(r.id))
$function$;
REVOKE ALL ON FUNCTION smarter_private.fn_accounting_party_is_certification_only(text, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION smarter_private.fn_accounting_party_is_certification_only(text, uuid) TO service_role;

-- ---------------------------------------------------------------------------
-- Exact, counted text edits of the live bodies.
-- ---------------------------------------------------------------------------

DO $edits$
DECLARE
  v_def text;
  v_old text;
  v_new text;
  v_edit record;
BEGIN
  FOR v_edit IN SELECT * FROM (VALUES
    -- 1a. precompute: skip the tick rather than queue.
    ('public.fn_union_pnl_inventory_layer_precompute()',
     $o$  TRUNCATE public.union_pnl_inventory_seal_layers, public.union_pnl_inventory_seal_layer_rows, public.union_pnl_inventory_seal_layer_issues;$o$,
     $n$  /* A LOCK QUEUE NEVER STALLS THE SCHEMA CACHE (20261130132056) */
  IF NOT smarter_private.fn_try_lock_for_truncate(ARRAY['public.union_pnl_inventory_seal_layers','public.union_pnl_inventory_seal_layer_rows','public.union_pnl_inventory_seal_layer_issues']::regclass[]) THEN
   RETURN jsonb_build_object('status','skipped','reason','staging_locked','base',v_base);
  END IF;
  TRUNCATE public.union_pnl_inventory_seal_layers, public.union_pnl_inventory_seal_layer_rows, public.union_pnl_inventory_seal_layer_issues;$n$),
    -- 1b. seal advance: refuse "not now"; its caller's next attempt continues.
    ('public.fn_union_pnl_inventory_seal_advance(timestamptz,boolean)',
     $o$  TRUNCATE public.union_pnl_inventory_seal_layers, public.union_pnl_inventory_seal_layer_rows, public.union_pnl_inventory_seal_layer_issues;$o$,
     $n$  /* A LOCK QUEUE NEVER STALLS THE SCHEMA CACHE (20261130132056) */
  IF NOT smarter_private.fn_try_lock_for_truncate(ARRAY['public.union_pnl_inventory_seal_layers','public.union_pnl_inventory_seal_layer_rows','public.union_pnl_inventory_seal_layer_issues']::regclass[]) THEN
   RAISE EXCEPTION 'inventory_staging_locked' USING ERRCODE='55P03';
  END IF;
  TRUNCATE public.union_pnl_inventory_seal_layers, public.union_pnl_inventory_seal_layer_rows, public.union_pnl_inventory_seal_layer_issues;$n$),
    -- 1c. snapshot save.
    ('public.fn_union_pnl_inventory_snapshot_save(timestamptz,timestamptz,bigint,bigint,text,text,bigint)',
     $o$ TRUNCATE public.union_pnl_inventory_seal_snapshot_head,public.union_pnl_inventory_seal_snapshot;$o$,
     $n$ /* A LOCK QUEUE NEVER STALLS THE SCHEMA CACHE (20261130132056) */
 IF NOT smarter_private.fn_try_lock_for_truncate(ARRAY['public.union_pnl_inventory_seal_snapshot_head','public.union_pnl_inventory_seal_snapshot']::regclass[]) THEN
  RAISE EXCEPTION 'inventory_snapshot_locked' USING ERRCODE='55P03';
 END IF;
 TRUNCATE public.union_pnl_inventory_seal_snapshot_head,public.union_pnl_inventory_seal_snapshot;$n$),
    -- 2a. cash rake banker.
    ('public.fn_ca_bank_pending_cash_rake(uuid)',
     $o$  IF smarter_private.bank_refusal_is_transient(v_state) THEN$o$,
     $n$  /* AN INTERNAL ERROR IS NOT A MONEY RULE (20261130132056) */
  IF smarter_private.bank_refusal_is_transient(v_state)
     OR smarter_private.bank_refusal_is_retryable_internal(v_state,
          (SELECT c.attempts FROM public.cash_rake_pending c WHERE c.hand_id = p_hand_id)) THEN$n$),
    -- 2b. hand obligation banker.
    ('public.fn_ca_bank_pending_hand_obligations(uuid)',
     $o$    ELSIF smarter_private.bank_refusal_is_transient(v_state) THEN$o$,
     $n$    /* AN INTERNAL ERROR IS NOT A MONEY RULE (20261130132056) */
    ELSIF smarter_private.bank_refusal_is_transient(v_state)
       OR smarter_private.bank_refusal_is_retryable_internal(v_state,
            (SELECT b.attempts FROM public.hand_bank_obligation_pending b
              WHERE b.hand_id = p_hand_id AND b.kind = k.kind AND b.item_key = k.item_key)) THEN$n$),
    -- 3a/3b. re-ask held obligations of closed tables too.
    ('public.fn_project_hand_side_effects(uuid)',
     $o$       WHERE rp.table_id = v_table_id AND rp.hand_id <> p_hand_id$o$,
     $n$       /* A HELD OBLIGATION ON A CLOSED TABLE IS STILL ASKED AGAIN (20261130132056) */
       WHERE (rp.table_id = v_table_id
              OR NOT EXISTS (SELECT 1 FROM public.tables t WHERE t.id = rp.table_id AND t.status IS DISTINCT FROM 'closed'))
         AND rp.hand_id <> p_hand_id$n$),
    ('public.fn_project_hand_side_effects(uuid)',
     $o$       WHERE bp.table_id = v_table_id AND bp.hand_id <> p_hand_id$o$,
     $n$       WHERE (bp.table_id = v_table_id
              OR NOT EXISTS (SELECT 1 FROM public.tables t WHERE t.id = bp.table_id AND t.status IS DISTINCT FROM 'closed'))
         AND bp.hand_id <> p_hand_id$n$),
    -- 4. certification parties.
    ('public.fn_deliver_accounting_invoice(uuid)',
     $o$ IF COALESCE(cardinality(issuer_users),0)=0 OR COALESCE(cardinality(recipient_users),0)=0
 THEN RAISE EXCEPTION 'accounting_invoice_recipient_missing' USING ERRCODE='23514'; END IF;$o$,
     $n$ IF (COALESCE(cardinality(issuer_users),0)=0
     AND NOT smarter_private.fn_accounting_party_is_certification_only(inv.from_entity_type,issuer_id))
  OR (COALESCE(cardinality(recipient_users),0)=0
     AND NOT smarter_private.fn_accounting_party_is_certification_only(inv.to_entity_type,recipient_id))
 THEN RAISE EXCEPTION 'accounting_invoice_recipient_missing' USING ERRCODE='23514'; END IF;
 /* A CERTIFICATION PARTY HAS NO AUDIENCE (20261130132056): recorded, never messaged. */
 IF COALESCE(cardinality(issuer_users),0)=0 OR COALESCE(cardinality(recipient_users),0)=0 THEN
  IF inv.invoice_number IS NULL THEN
   UPDATE public.settlement_invoices SET invoice_number=public.fn_accounting_next_invoice_number() WHERE id=inv.id RETURNING invoice_number INTO inv.invoice_number;
  END IF;
  UPDATE public.settlement_invoices SET message_sent=true,message_sent_at=COALESCE(message_sent_at,now()) WHERE id=inv.id
    AND inv.invoice_type NOT IN('union_weekly_squareup','union_weekly_credit_note');
  RETURN jsonb_build_object('success',true,'invoice_id',inv.id,'delivered',0,'new_deliveries',0,'delivery','certification_party_record_only');
 END IF;$n$)
  ) e(sig, old_text, new_text)
  LOOP
    v_def := pg_get_functiondef(v_edit.sig::regprocedure);
    IF (length(v_def) - length(replace(v_def, v_edit.old_text, ''))) / length(v_edit.old_text) <> 1 THEN
      RAISE EXCEPTION '% must hold exactly one occurrence of the edited text: re-read before editing', v_edit.sig
        USING ERRCODE = '55000';
    END IF;
    EXECUTE replace(v_def, v_edit.old_text, v_edit.new_text);
  END LOOP;
END
$edits$;

COMMIT;
