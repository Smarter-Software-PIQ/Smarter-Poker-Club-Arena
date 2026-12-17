-- 20261217154010_a_guard_declaration_settles_at_commit.sql
--
-- Version reserved by scripts/new-migration.mjs against origin/main and every
-- remote branch, so it cannot collide with another agent's in-flight work.
--
-- WHAT THIS CHANGES, AND WHY:
--
-- 1. A GUARD DECLARATION SETTLES AT COMMIT (fixes the two open drift
--    incidents d46e75a3 and febd9c74 at their root).
--
--    fn_ca_declare_guard_redefinition(guard, ref) baselines the guard's
--    definition AS IT STANDS WHEN IT IS CALLED. Installed migration
--    20261216170723_money_integrity_accounting_timeouts_and_disposal_alerts
--    called it for fn_ca_financial_alert_to_incident at the TOP of the DO block
--    that then patched the function by pg_get_functiondef + replace + EXECUTE,
--    so the declaration baselined the OLD text (b771ffd8...) and the real
--    redefinition (402fa9a8...) was undeclared. The same file also set
--    statement_timeout 10s on fn_poker_diamond_cashout by ALTER
--    (86a1c1ed... -> b6a2f1b9...) with no declaration at all. fn_ca_guard_defs_watch did its job at 2026-12-16
--    22:25Z and opened both INFO notices, which "do not close themselves",
--    and they sat past their 20-minute deadline onto the daily digest.
--
--    Why CI let it through: tests/a-declared-guard-change-is-recorded-not-raised
--    skipped any migration containing the word fn_ca_declare_guard_redefinition
--    at all, so one declaration exempted every other guard in the same file,
--    and nothing checked that the declaration came AFTER the redefinition.
--    That test is fixed in the same change (per-guard, order-checked).
--
--    The database fix makes call order irrelevant: a DEFERRABLE INITIALLY
--    DEFERRED constraint trigger on ca_guard_defs re-reads every guard that
--    was declared in the transaction at COMMIT and moves its baseline to the
--    definition the transaction actually leaves behind. The declaring helper
--    itself is unchanged (its md5 3a3746dc... is pinned by CI probes). A
--    redefinition nobody declares still moves the hash away from the baseline
--    and still raises: the trigger only acts on rows whose declared_at was
--    stamped by this transaction.
--
-- 2. THE CASHIER ROSTER READS ITS OWN INDEX (Poker Arena slowness sweep).
--
--    fn_cashier_roster_sort_keys(p_club_id) (cashier page sort keys) filters
--    chip_transactions by club and by a list of 39 transfer types. The partial
--    index idx_chip_tx_club_transfer_created was built for the cashier
--    history lists, which never included the five cashout_* types the roster
--    list added later, so the planner cannot prove the roster's predicate from
--    the index predicate and reads every chip row of the club: KINGS CLUB is
--    1,076,313 rows of which 16,710 match. Measured 2026-12-17: 13.99 s on a
--    cold cache, 241 ms warm (69,316 buffers); 830 ms mean over 1,085 calls.
--    The new partial index's predicate is the UNION of every cashier list
--    (history page/totals/feed/summary and roster), so every one of them is
--    implied by it and the next list change cannot silently fall off it
--    again (pinned by the law test added with this file).
--
-- Built CONCURRENTLY before BEGIN so no chip write waits on it.
--
-- @live-proof: EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'ca_guard_defs_declaration_settles_at_commit' AND tgrelid = 'public.ca_guard_defs'::regclass AND tgdeferrable AND tginitdeferred AND NOT tgisinternal)
-- @live-proof: EXISTS (SELECT 1 FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid WHERE c.relname = 'idx_chip_tx_club_cashier_activity' AND i.indisvalid AND i.indisready)
-- @live-proof: NOT EXISTS (SELECT 1 FROM public.ca_drift_incidents WHERE id IN ('d46e75a3-6c42-4f67-9681-eb21672c7751','febd9c74-654e-42ff-a449-f16b5ef694f5') AND resolved_at IS NULL)

CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_chip_tx_club_cashier_activity
  ON public.chip_transactions (club_id, created_at DESC)
  INCLUDE (from_user_id, to_user_id)
  WHERE transaction_type = ANY ('{agent_wallet_send,agent_wallet_claim_back,agent_wallet_self_stake,club_bank_send,horse_treasury_funding,club_bank_claim,club_bank_reversal,admin_removal,mint,treasury_mint,treasury_burn,treasury_debit,treasury_credit,peer_transfer,promo_wallet_send,club_promo_send,promo_disbursement,club_opening_grant,rakeback,commission_claim,overlay_funding,overlay_rebank,union_transfer,union_transfer_reversal,union_promo_send,union_promo_to_club,union_promo_clawback,union_clawback,leave_club_chip_return,default_mint_correction,promo_closed_on_union_join,tournament_ticket_issue,tournament_ticket_redeem,tournament_ticket_cancel,transfer,cashout_request_escrow,cashout_approved,cashout_denied,cashout_cancelled,cashout_expired_refund}'::text[]);

BEGIN;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '10s';

DO $verify_cashier_index$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid
     WHERE c.relname = 'idx_chip_tx_club_cashier_activity'
       AND i.indrelid = 'public.chip_transactions'::regclass
       AND i.indisvalid AND i.indisready AND i.indislive
  ) THEN
    RAISE EXCEPTION 'idx_chip_tx_club_cashier_activity is not valid; drop it and re-run this file';
  END IF;
END
$verify_cashier_index$;

CREATE OR REPLACE FUNCTION public.fn_ca_guard_declaration_settles_at_commit()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
SET lock_timeout TO '5s'
AS $function$
DECLARE
  v_hash text;
  v_def  text;
BEGIN
  /* A GUARD DECLARATION SETTLES AT COMMIT (2026-12-17).
     fn_ca_declare_guard_redefinition stamps declared_at = now(), the
     transaction timestamp, so only a guard declared in THIS transaction is
     settled here. The watcher's own baseline moves never touch declared_at.
     At commit the baseline becomes the definition the transaction leaves
     behind, whether the declaration ran before or after the redefinition. */
  IF NEW.declared_at IS DISTINCT FROM now() THEN
    RETURN NULL;
  END IF;

  SELECT md5(string_agg(pg_get_functiondef(p.oid), '|' ORDER BY p.oid)),
         string_agg(pg_get_functiondef(p.oid), '|' ORDER BY p.oid)
    INTO v_hash, v_def
    FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
   WHERE n.nspname = 'public' AND p.proname = NEW.proname;

  -- Dropped in the same transaction: the watcher raises guard-def-missing.
  IF v_hash IS NULL THEN
    RETURN NULL;
  END IF;

  IF v_hash IS NOT DISTINCT FROM
     (SELECT g.def_hash FROM public.ca_guard_defs g WHERE g.proname = NEW.proname) THEN
    RETURN NULL;
  END IF;

  INSERT INTO public.ca_guard_def_history (proname, def_hash, def_text)
  VALUES (NEW.proname, v_hash, v_def)
  ON CONFLICT (proname, def_hash) DO NOTHING;

  -- def_hash only: declared_at/declared_ref are untouched, so this UPDATE
  -- does not queue this trigger again.
  UPDATE public.ca_guard_defs
     SET def_hash = v_hash, updated_at = now()
   WHERE proname = NEW.proname;

  RETURN NULL;
END
$function$;

REVOKE ALL ON FUNCTION public.fn_ca_guard_declaration_settles_at_commit() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.fn_ca_guard_declaration_settles_at_commit() FROM anon, authenticated, service_role;

DROP TRIGGER IF EXISTS ca_guard_defs_declaration_settles_at_commit ON public.ca_guard_defs;
CREATE CONSTRAINT TRIGGER ca_guard_defs_declaration_settles_at_commit
  AFTER INSERT OR UPDATE OF declared_at, declared_ref ON public.ca_guard_defs
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW
  EXECUTE FUNCTION public.fn_ca_guard_declaration_settles_at_commit();

-- Record the two redefinitions installed by 20261216170723, after proving the
-- installed migration still names both guards and the live text is exactly the
-- text the watcher recorded (diffs reviewed 2026-12-17: fn_poker_diamond_cashout
-- gained only "SET statement_timeout TO '10s'"; fn_ca_financial_alert_to_incident
-- gained only the warning branch for "atomic hand commit refused (rolled_back):
-- exact seat generation missing or replaced%", a cash hand refused whole before
-- any chip moved).
DO $record_installed_20261216170723$
DECLARE
  v_ref constant text := 'migration 20261216170723_money_integrity_accounting_timeouts_and_disposal_alerts; declaration settled by migration 20261217154010_a_guard_declaration_settles_at_commit';
  r record;
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM supabase_migrations.schema_migrations m
     WHERE m.version = '20261216170723'
       AND EXISTS (SELECT 1 FROM unnest(m.statements) s
                    WHERE strpos(s, 'fn_poker_diamond_cashout(uuid, uuid, integer)') > 0
                      AND strpos(s, 'fn_ca_financial_alert_to_incident()') > 0
                      AND strpos(s, 'exact seat generation missing or replaced') > 0)
  ) THEN
    RAISE EXCEPTION 'installed migration 20261216170723 does not hold the two guard changes this file records';
  END IF;

  FOR r IN
    SELECT * FROM (VALUES
      ('fn_poker_diamond_cashout', 'public.fn_poker_diamond_cashout(uuid,uuid,integer)', 'b6a2f1b9229e7ed96b4757afba22000e'),
      ('fn_ca_financial_alert_to_incident', 'public.fn_ca_financial_alert_to_incident()', '402fa9a83825f4bac746d0a6441da282')
    ) v(guard, sig, expected)
  LOOP
    IF (SELECT md5(string_agg(pg_get_functiondef(p.oid), '|' ORDER BY p.oid))
          FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
         WHERE n.nspname = 'public' AND p.proname = r.guard) IS DISTINCT FROM r.expected THEN
      RAISE EXCEPTION 'live definition of % is not the reviewed %', r.guard, r.expected;
    END IF;
  END LOOP;

  IF public.fn_ca_declare_guard_redefinition('fn_poker_diamond_cashout', v_ref)
     IS DISTINCT FROM 'b6a2f1b9229e7ed96b4757afba22000e' THEN
    RAISE EXCEPTION 'declaration of fn_poker_diamond_cashout did not record the reviewed hash';
  END IF;
  IF public.fn_ca_declare_guard_redefinition('fn_ca_financial_alert_to_incident', v_ref)
     IS DISTINCT FROM '402fa9a83825f4bac746d0a6441da282' THEN
    RAISE EXCEPTION 'declaration of fn_ca_financial_alert_to_incident did not record the reviewed hash';
  END IF;

  UPDATE public.ca_drift_incidents d
     SET status = 'resolved',
         resolved_at = now(),
         closure_basis = 'verified_remeasured',
         auto_repair_status = 'repaired',
         root_cause = 'Installed migration 20261216170723 redefined this guard without an effective declaration: '
                      || 'fn_ca_declare_guard_redefinition ran before the EXECUTE that patched fn_ca_financial_alert_to_incident '
                      || '(baselining the old text) and was never called for the statement_timeout ALTER of '
                      || 'fn_poker_diamond_cashout. The law test skipped any file that declared at least one guard.',
         correction_ref = 'migration 20261217154010_a_guard_declaration_settles_at_commit',
         resolution = 'Reviewed history diff and verified the live hash ' || (d.metadata->>'new_hash')
                      || ' is the reviewed post-image of 20261216170723; declaration recorded; declarations now settle at commit '
                      || '(constraint trigger ca_guard_defs_declaration_settles_at_commit) and the law test checks every guard per file and order.'
   WHERE d.id IN ('d46e75a3-6c42-4f67-9681-eb21672c7751', 'febd9c74-654e-42ff-a449-f16b5ef694f5')
     AND d.resolved_at IS NULL
     AND d.source = 'fn_ca_guard_defs_watch'
     AND d.metadata->>'new_hash' IN ('b6a2f1b9229e7ed96b4757afba22000e', '402fa9a83825f4bac746d0a6441da282');
END
$record_installed_20261216170723$;

COMMIT;
