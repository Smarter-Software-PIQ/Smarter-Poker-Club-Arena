-- 20261211030041_sensitive_action_audit_tables_are_append_only.sql
--
-- Version reserved by scripts/new-migration.mjs.
--
-- THE SENSITIVE-ACTION AUDIT TABLES ARE APPEND-ONLY
-- (2026-12-10, security swarm lane W3-B: staff second factor and audit trail)
--
-- WHERE EACH SENSITIVE ACTION IS RECORDED (read from production 2026-12-10):
--   role changes        audit_trail (club_members trigger fn_audit_club_member_change,
--                       fn_club_set_member_role, transfer_club_ownership), role_changes
--   agent terms         accounting_agreement_history (already immutable)
--   chip adjustments    chip_ledger (already append-only, trg_ca_append_only)
--   rake/club settings  audit_trail (clubs trigger fn_audit_club_settings_change),
--                       rake_rate_audit, commission_rate_audit
--   platform admin      admin_audit_log, club_arena_audit_logs
--   Commander staff     commander_audit_logs (PIN resets, staff changes),
--                       commander_activity_log, commander_home_audit_log
--   moderation          live_ban_audit
--
-- THE GAP. None of those ten tables refused an UPDATE or DELETE. The service
-- role could rewrite any of them, and two granted UPDATE and DELETE to every
-- signed-in browser: commander_home_audit_log and live_ban_audit. A trail its
-- subject can edit records nothing. And the club settings trigger did not
-- watch bbj_enabled, the column the BBJ engine actually reads (it watched the
-- retired bbj_rake_enabled), so turning a club's jackpot off left no row.
--
-- THE FIX.
--   1. public.fn_ca_audit_append_only(): a BEFORE UPDATE OR DELETE row
--      trigger and a BEFORE TRUNCATE statement trigger on all ten tables.
--      Refuses with SQLSTATE P0403. Two paths pass, both deliberate:
--        - a foreign-key cascade or SET NULL (pg_trigger_depth() > 1): deleting
--          a club, profile, agent or venue already cascades into some of these
--          tables, and refusing it would make account and club deletion fail;
--        - a named erasure: the transaction set app.audit_erasure to the name
--          of the function doing it. Only the three functions that already
--          erase audit rows set it (step 3); every use is written to
--          public.ca_audit_erasure_log first, so the erasure itself leaves a
--          trace.
--   2. UPDATE, DELETE and TRUNCATE are revoked from anon and authenticated on
--      all ten, and TRUNCATE from service_role. The service role keeps
--      UPDATE/DELETE grants so the trigger, not a missing grant, is what
--      answers (one place to read the rule).
--   3. fn_delete_user_gdpr, cleanup_reserved_certification_account and
--      fn_sweep_test_account get one first statement that names the erasure:
--        PERFORM set_config('app.audit_erasure', '<function>', true);
--      Placed by the same installer shape as 20261211015845 (assert owner,
--      ACL, security and settings unchanged; refuse the install by name if a
--      body cannot be placed; skip one that already carries it).
--   4. fn_audit_club_settings_change watches bbj_enabled as well.
--
-- No app code in Club Arena, World Hub or Commander updates or deletes these
-- tables (searched 2026-12-10); no pg_cron job touches them.
--
-- COST: one CREATE TRIGGER pair per table under a 1 s lock_timeout (none is a
-- hot table; inserts into audit_trail wait at most that second), 4 function
-- rewrites, one transaction.
-- Native proof: tests/sql/staff-second-factor-2026-12-10/run.sh.
-- Pinned by tests/sensitive-action-audit-is-append-only.law.test.ts.
--
-- @live-proof: (SELECT count(*) FROM pg_trigger t WHERE t.tgname = 'zz_ca_audit_append_only' AND NOT t.tgisinternal) = 10

BEGIN;
SET LOCAL lock_timeout = '1s';
SET LOCAL statement_timeout = '8s';

CREATE TABLE IF NOT EXISTS public.ca_audit_erasure_log (
  id          bigserial PRIMARY KEY,
  at          timestamptz NOT NULL DEFAULT now(),
  erased_by   text NOT NULL,
  source_table text NOT NULL,
  operation   text NOT NULL,
  db_role     text NOT NULL DEFAULT current_user,
  old_row     jsonb
);
ALTER TABLE public.ca_audit_erasure_log ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.ca_audit_erasure_log FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON public.ca_audit_erasure_log TO service_role;

CREATE OR REPLACE FUNCTION public.fn_ca_audit_append_only()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public'
AS $function$
DECLARE
  v_erasure text := NULLIF(current_setting('app.audit_erasure', true), '');
BEGIN
  IF TG_OP = 'TRUNCATE' THEN
    RAISE EXCEPTION 'TRUNCATE on % is forbidden: sensitive-action audit tables are append-only', TG_TABLE_NAME
      USING ERRCODE = 'P0403';
  END IF;

  -- A foreign-key cascade or SET NULL from deleting the referenced row.
  IF pg_trigger_depth() > 1 THEN
    IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
    RETURN NEW;
  END IF;

  IF v_erasure IS NOT NULL THEN
    INSERT INTO public.ca_audit_erasure_log (erased_by, source_table, operation, old_row)
    VALUES (v_erasure, TG_TABLE_NAME, TG_OP, to_jsonb(OLD));
    IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
    RETURN NEW;
  END IF;

  RAISE EXCEPTION '% on % is forbidden: sensitive-action audit tables are append-only. Record a correction as a new row.', TG_OP, TG_TABLE_NAME
    USING ERRCODE = 'P0403';
END;
$function$;
REVOKE ALL ON FUNCTION public.fn_ca_audit_append_only() FROM PUBLIC, anon, authenticated;

DO $append_only$
DECLARE
  t text;
  v_n integer := 0;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'audit_trail', 'admin_audit_log', 'role_changes', 'club_arena_audit_logs',
    'commander_audit_logs', 'commander_activity_log', 'commander_home_audit_log',
    'live_ban_audit', 'rake_rate_audit', 'commission_rate_audit'
  ] LOOP
    IF to_regclass('public.' || t) IS NULL THEN
      RAISE NOTICE 'audit append-only: public.% not present, skipped', t;
      CONTINUE;
    END IF;
    EXECUTE format('DROP TRIGGER IF EXISTS zz_ca_audit_append_only ON public.%I', t);
    EXECUTE format('DROP TRIGGER IF EXISTS zz_ca_audit_no_truncate ON public.%I', t);
    EXECUTE format('CREATE TRIGGER zz_ca_audit_append_only BEFORE UPDATE OR DELETE ON public.%I '
                   'FOR EACH ROW EXECUTE FUNCTION public.fn_ca_audit_append_only()', t);
    EXECUTE format('CREATE TRIGGER zz_ca_audit_no_truncate BEFORE TRUNCATE ON public.%I '
                   'FOR EACH STATEMENT EXECUTE FUNCTION public.fn_ca_audit_append_only()', t);
    EXECUTE format('REVOKE UPDATE, DELETE, TRUNCATE ON public.%I FROM anon, authenticated', t);
    EXECUTE format('REVOKE TRUNCATE ON public.%I FROM service_role', t);
    v_n := v_n + 1;
  END LOOP;
  RAISE NOTICE 'audit append-only: % tables guarded', v_n;
END
$append_only$;

-- The three functions that erase audit rows on purpose name themselves.
CREATE TEMP TABLE pg_temp.ca_audit_erasers (sig text PRIMARY KEY, label text NOT NULL) ON COMMIT DROP;
INSERT INTO pg_temp.ca_audit_erasers (sig, label) VALUES
  ('public.fn_delete_user_gdpr(uuid,uuid,text)', 'fn_delete_user_gdpr'),
  ('public.cleanup_reserved_certification_account(uuid)', 'cleanup_reserved_certification_account'),
  ('public.fn_sweep_test_account(uuid)', 'fn_sweep_test_account');

DO $erasers$
DECLARE
  c_header constant text := E'\nAS $function$\n';
  r        record;
  v_oid    oid;
  v_guard  text;
  v_def    text;
  v_head   integer;
  v_body   text;
  v_prefix text;
  v_at     integer;
  v_before record;
  v_after  record;
  v_done   integer := 0;
BEGIN
  FOR r IN SELECT sig, label FROM pg_temp.ca_audit_erasers ORDER BY sig LOOP
    v_oid := to_regprocedure(r.sig);
    IF v_oid IS NULL THEN
      RAISE NOTICE 'audit erasure: % not present, skipped', r.sig;
      CONTINUE;
    END IF;
    v_guard := E'\n  -- This function erases audit rows on purpose; the append-only trigger logs it (20261211030041).\n'
      || format(E'  PERFORM set_config(''app.audit_erasure'', %L, true);', r.label);
    v_def := pg_get_functiondef(v_oid);
    IF strpos(v_def, 'app.audit_erasure') > 0 THEN
      CONTINUE;
    END IF;
    v_head := strpos(v_def, c_header);
    IF v_head = 0 THEN
      RAISE EXCEPTION 'audit erasure: % is not quoted with $function$', r.sig;
    END IF;
    v_head := v_head + length(c_header) - 1;
    v_body := substr(v_def, v_head + 1);
    v_prefix := regexp_replace(v_body, '\mbegin\M[\s\S]*$', '', 'i');
    IF v_prefix = v_body
       OR v_prefix !~* '^\s*(declare\M[\s\S]*)?$'
       OR v_prefix !~ '(^|\n)[ \t]*$'
       OR strpos(v_prefix, '/*') > 0 THEN
      RAISE EXCEPTION 'audit erasure: cannot place the erasure name in % (top-level BEGIN not found where expected)', r.sig;
    END IF;
    v_at := v_head + length(v_prefix) + length('BEGIN');
    SELECT p.proowner, p.proacl::text AS acl, p.prosecdef, p.proconfig::text AS cfg
      INTO v_before FROM pg_proc p WHERE p.oid = v_oid;
    EXECUTE left(v_def, v_at) || v_guard || substr(v_def, v_at + 1);
    SELECT p.proowner, p.proacl::text AS acl, p.prosecdef, p.proconfig::text AS cfg
      INTO v_after FROM pg_proc p WHERE p.oid = v_oid;
    IF v_after IS DISTINCT FROM v_before THEN
      RAISE EXCEPTION 'audit erasure: % changed owner, ACL, security or settings', r.sig;
    END IF;
    v_done := v_done + 1;
  END LOOP;
  RAISE NOTICE 'audit erasure: % functions name their erasure', v_done;
END
$erasers$;

-- The club settings trigger watches the BBJ switch the engine reads.
DO $bbj$
DECLARE
  v_oid  oid := to_regprocedure('public.fn_audit_club_settings_change()');
  v_def  text;
  c_from constant text := '''bbj_rake_enabled'',''spins_enabled''';
  c_to   constant text := '''bbj_enabled'',''bbj_rake_enabled'',''spins_enabled''';
BEGIN
  IF v_oid IS NULL THEN
    RAISE NOTICE 'club settings audit: fn_audit_club_settings_change not present, skipped';
    RETURN;
  END IF;
  v_def := pg_get_functiondef(v_oid);
  IF strpos(v_def, '''bbj_enabled''') > 0 THEN
    RETURN;
  END IF;
  IF (length(v_def) - length(replace(v_def, c_from, ''))) / length(c_from) <> 1 THEN
    RAISE EXCEPTION 'club settings audit: the watched list is not where expected; not changed';
  END IF;
  EXECUTE replace(v_def, c_from, c_to);
  RAISE NOTICE 'club settings audit: bbj_enabled is watched';
END
$bbj$;

-- Proof: an UPDATE of an audit row is refused, inside a subtransaction that
-- would be undone either way. (The native proof covers DELETE and TRUNCATE.)
DO $probe$
DECLARE
  v_refused integer := 0;
BEGIN
  BEGIN
    UPDATE public.audit_trail SET action = action
     WHERE ctid = (SELECT ctid FROM public.audit_trail LIMIT 1);
    IF FOUND THEN
      RAISE EXCEPTION 'audit probe: UPDATE of audit_trail was not refused' USING ERRCODE = 'P0D02';
    END IF;
  EXCEPTION WHEN SQLSTATE 'P0403' THEN
    v_refused := v_refused + 1;
  END;
  RAISE NOTICE 'audit probe: % refusals observed', v_refused;
END
$probe$;

COMMIT;
