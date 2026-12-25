-- 20261217153456_manual_ddl_is_refused_outside_the_protected_route
--
-- Reserved by scripts/reserve-migration-version.sh on 2026-12-17 15:34:56 UTC.
--
-- MANUAL DDL IS REFUSED, NOT ONLY OBSERVED (2026-12-17, follow-up to
-- incident 77e30480 and to the observe-only draft in PR #12613, which this
-- supersedes).
--
-- WHAT WAS WRONG. Production refused a manual session's DDL only in three
-- narrow cases: inside the hourly break window (20260910154446), inside the
-- nightly release freeze (20261124085047), and on a live table or a live
-- schema (20261119053515, 20261202233707). Everywhere else a postgres session
-- that was not the protected applier could still create, replace or drop any
-- table, function, view, trigger or policy: through the pooler, psql, the
-- Supabase CLI, the dashboard, or the management API's execute_sql. The
-- release-freeze guard also trusted application_name alone, so a session that
-- set application_name = 'apply-recorded-migration' passed it.
--
-- WHAT WAS MEASURED FIRST (public.ca_ddl_events, the DDL watchdog, last 14
-- days, non-GRANT non-temporary commands, all as login role postgres):
--   apply-recorded-migration (the protected applier, claimed)  1,767
--   mgmt-api, the management API migration endpoint             1,174
--     (MCP apply_migration: every statement arrives inside the endpoint's
--     own envelope "begin; -- apply sql from post body", and the endpoint
--     records a supabase_migrations history row. It is the documented install
--     route of Smarter-Poker-World-Hub, Trivia, Home Games and Commander,
--     which share this database: 20 to 90 DDL commands a day.)
--   pg_cron (REFRESH MATERIALIZED VIEW, weekly accounting DROP RULE)   902
--   Supavisor (direct pooler: hand probes and hand fixes)                17
--   mgmt-api without the envelope (execute_sql CREATE INDEX
--     CONCURRENTLY by hand)                                               3
-- Nothing else issued DDL: no engine role, no PostgREST role, no Supabase
-- platform role reached a governed session.
--
-- WHAT THIS CHANGES. Three event triggers refuse every non-temporary DDL
-- command from a governed session (public.fn_ca_break_window_governs: a login
-- role that is a member of postgres and not a superuser, never pg_cron) unless
-- it comes from:
--   1. the protected applier: smarter_private.fn_ca_migration_applier_claimed()
--      (scripts/ci/apply-recorded-migration.mjs and the daily window installer
--      scripts/ci/install-window-migrations.mjs, whose transaction claims the
--      exact history row it records; never application_name alone);
--   2. the applier's CREATE INDEX CONCURRENTLY preamble and its own
--      failed-build cleanup, which no transaction can carry: a single
--      CONCURRENTLY index statement is decided before it starts, and only the
--      applier's session (application_name apply-recorded-migration) may send
--      one. A refusal at ddl_command_end would come after the index was
--      already built and committed;
--   3. the management API migration endpoint (application_name mgmt-api and
--      the endpoint's envelope, or its own supabase_migrations history table),
--      for the repositories above. Its execute_sql is NOT admitted;
--   4. the documented emergency override,
--      SET LOCAL ca.break_window_migration_override = '<why>' (a reason, not a
--      switch), honoured for that one transaction and recorded in
--      public.ca_break_window_migration_overrides as 'manual DDL: <why>'. The
--      setting is cleared when it is used, so it never outlives its
--      transaction; an override already honoured by the break-window guard in
--      the same transaction (ca.break_window_override_in_force) is not
--      recorded twice.
-- Never refused: temporary objects (pg_temp), GRANT and REVOKE (no PostgREST
-- reload, owner rule 5), REFRESH MATERIALIZED VIEW (data, not schema),
-- Supabase's own roles, superusers, pg_cron, PostgREST (authenticator) and the
-- engine roles (none is governed), and sessions that issue no DDL (every
-- SELECT, read-only or not). A refused statement raises, so its whole
-- transaction rolls back: nothing is applied, nothing reloads, no row is
-- written.
--
-- FAILURE MODE. The guard fails closed for an unproven session: if the
-- governed test or the object read raises, the command is treated as governed
-- and non-temporary, and the applier claim, the management API envelope and
-- the override still admit it. An override that cannot be recorded refuses.
--
-- FIRING ORDER. ca_manual_ddl_refused sorts after ca_break_window_refuses_ddl
-- (whose recorded override this guard honours) and before
-- ca_release_freeze_refuses_ddl (which honours the marker this guard sets).
-- No existing guard function is redefined.
--
-- Native proof: scripts/ci/test-manual-ddl-is-refused-postgres.py (PostgreSQL
-- 16 and 17, .github/workflows/manual-ddl-guard-proof.yml).
-- Law: tests/manual-ddl-is-refused-outside-the-protected-route.law.test.ts.
-- Write-up: docs/changelog/2026-12-17-manual-ddl-is-refused-outside-the-protected-route.md.
--
-- @live-proof: (SELECT count(*) FROM pg_catalog.pg_event_trigger WHERE evtname IN ('ca_manual_ddl_refused', 'ca_manual_ddl_refused_drops', 'ca_manual_ddl_refused_concurrent') AND evtenabled = 'O') = 3 AND smarter_private.fn_ca_ddl_is_single_concurrent_index('CREATE INDEX CONCURRENTLY IF NOT EXISTS i ON public.t (c)') AND NOT smarter_private.fn_ca_ddl_is_single_concurrent_index('CREATE INDEX i ON public.t (c)')

BEGIN;

SET LOCAL lock_timeout = '1s';
SET LOCAL statement_timeout = '5s';

DO $preimage$
BEGIN
  IF to_regprocedure('public.fn_ca_break_window_governs(text,text)') IS NULL
     OR to_regprocedure('smarter_private.fn_ca_migration_applier_claimed()') IS NULL
     OR to_regclass('public.ca_break_window_migration_overrides') IS NULL THEN
    RAISE EXCEPTION 'manual DDL guard preimage drift: governed test, applier claim or override record missing';
  END IF;
  IF to_regprocedure('smarter_private.fn_ca_manual_ddl_guard()') IS NOT NULL
     OR to_regprocedure('smarter_private.fn_ca_manual_concurrent_ddl_guard()') IS NOT NULL
     OR to_regprocedure('smarter_private.fn_ca_ddl_is_single_concurrent_index(text)') IS NOT NULL
     OR EXISTS (SELECT 1 FROM pg_catalog.pg_event_trigger
                 WHERE evtname IN ('ca_manual_ddl_refused', 'ca_manual_ddl_refused_drops',
                                   'ca_manual_ddl_refused_concurrent',
                                   'ca_manual_ddl_observed', 'ca_manual_ddl_observed_drops')) THEN
    RAISE EXCEPTION 'manual DDL guard preimage drift: already present';
  END IF;
END
$preimage$;

-- One statement that is a CONCURRENTLY index build, drop or reindex, outside
-- comments. PostgreSQL refuses CONCURRENTLY inside a transaction block or a
-- multi-statement query, so this is the only shape one can arrive in.
CREATE FUNCTION smarter_private.fn_ca_ddl_is_single_concurrent_index(p_query text)
RETURNS boolean
LANGUAGE sql
IMMUTABLE
SET search_path = pg_catalog, pg_temp
AS $fn$
  SELECT q !~ ';'
     AND q ~* '^(create[[:space:]]+(unique[[:space:]]+)?index|drop[[:space:]]+index|reindex[[:space:]]+[a-z]+)[[:space:]]+concurrently([[:space:]]|$)'
    FROM (SELECT pg_catalog.btrim(
                   pg_catalog.regexp_replace(
                     pg_catalog.regexp_replace(coalesce(p_query, ''), '/\*.*?\*/', ' ', 'g'),
                     '--[^\n]*', ' ', 'g'),
                   E' \t\r\n;') AS q) s;
$fn$;
REVOKE ALL ON FUNCTION smarter_private.fn_ca_ddl_is_single_concurrent_index(text)
  FROM PUBLIC, anon, authenticated, service_role;

-- @probe-for: smarter_private.fn_ca_ddl_is_single_concurrent_index
DO $probe$
BEGIN
  IF NOT smarter_private.fn_ca_ddl_is_single_concurrent_index('CREATE INDEX CONCURRENTLY IF NOT EXISTS i ON public.t (c)')
     OR NOT smarter_private.fn_ca_ddl_is_single_concurrent_index(E'-- the applier preamble\ncreate unique index concurrently i on t (c);')
     OR NOT smarter_private.fn_ca_ddl_is_single_concurrent_index('DROP INDEX CONCURRENTLY IF EXISTS public.i')
     OR NOT smarter_private.fn_ca_ddl_is_single_concurrent_index('REINDEX INDEX CONCURRENTLY public.i')
     OR smarter_private.fn_ca_ddl_is_single_concurrent_index('CREATE INDEX i ON public.t (c)')
     OR smarter_private.fn_ca_ddl_is_single_concurrent_index('CREATE INDEX CONCURRENTLY i ON t (c); CREATE TABLE x (i int)')
     OR smarter_private.fn_ca_ddl_is_single_concurrent_index('/* CREATE INDEX CONCURRENTLY */ CREATE TABLE concurrently (i int)') THEN
    RAISE EXCEPTION 'fn_ca_ddl_is_single_concurrent_index misreads a statement' USING ERRCODE = '55000';
  END IF;
END
$probe$;

-- @probe-exempt: smarter_private.fn_ca_manual_concurrent_ddl_guard event trigger function, never called directly; it fires on ddl_command_start and is proved natively by scripts/ci/test-manual-ddl-is-refused-postgres.py
CREATE FUNCTION smarter_private.fn_ca_manual_concurrent_ddl_guard()
RETURNS event_trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $fn$
DECLARE
  v_app      text := coalesce(current_setting('application_name', true), '');
  v_governed boolean := true;
BEGIN
  IF TG_TAG NOT IN ('CREATE INDEX', 'DROP INDEX', 'REINDEX') THEN
    RETURN;
  END IF;
  BEGIN
    v_governed := coalesce(public.fn_ca_break_window_governs(session_user::text, v_app), true);
  EXCEPTION WHEN OTHERS THEN
    v_governed := true;
  END;
  IF NOT v_governed THEN
    RETURN;
  END IF;
  -- The applier's concurrent preamble and its own failed-build cleanup; any
  -- index command inside its claimed transaction is judged at ddl_command_end.
  IF v_app = 'apply-recorded-migration' THEN
    RETURN;
  END IF;
  -- Every other index command is decided at ddl_command_end, with its objects.
  IF NOT smarter_private.fn_ca_ddl_is_single_concurrent_index(current_query()) THEN
    RETURN;
  END IF;
  RAISE EXCEPTION USING
    ERRCODE = '55000',
    MESSAGE = format('manual DDL refused: %s CONCURRENTLY is not from the protected migration route', TG_TAG),
    DETAIL  = format('Login role %s, application %s. Nothing was built or dropped. Production installs schema changes only through '
                     'Apply Merged Migration (scripts/ci/apply-recorded-migration.mjs), whose concurrent index preamble is the one '
                     'session allowed to send this, or the daily 04:00 America/Chicago window installer.',
                     session_user, coalesce(nullif(v_app, ''), 'none')),
    HINT    = 'Put CREATE INDEX CONCURRENTLY IF NOT EXISTS before the BEGIN; of a migration file and merge it to main. '
              'club-arena CLAUDE.md, Production DDL policy, rule 12.';
END
$fn$;
REVOKE ALL ON FUNCTION smarter_private.fn_ca_manual_concurrent_ddl_guard() FROM PUBLIC, anon, authenticated, service_role;

-- @probe-exempt: smarter_private.fn_ca_manual_ddl_guard event trigger function, never called directly; it fires on ddl_command_end and sql_drop and is proved natively by scripts/ci/test-manual-ddl-is-refused-postgres.py
CREATE FUNCTION smarter_private.fn_ca_manual_ddl_guard()
RETURNS event_trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $fn$
DECLARE
  -- The management API migration endpoint wraps every migration in this.
  c_envelope CONSTANT text := 'begin;' || chr(10) || chr(10) || '-- apply sql from post body' || chr(10);
  v_app      text := coalesce(current_setting('application_name', true), '');
  v_query    text := coalesce(current_query(), '');
  v_governed boolean := true;
  v_what     text;
  v_history  boolean := false;
  v_claimed  boolean := false;
  v_override text;
  v_switch   boolean := false;
BEGIN
  BEGIN
    v_governed := coalesce(public.fn_ca_break_window_governs(session_user::text, v_app), true);
  EXCEPTION WHEN OTHERS THEN
    v_governed := true;
  END;
  IF NOT v_governed THEN
    RETURN;
  END IF;
  -- Privileges and data refreshes change no served schema.
  IF TG_TAG IN ('GRANT', 'REVOKE', 'REFRESH MATERIALIZED VIEW') THEN
    RETURN;
  END IF;
  -- An ALTER that drops a column or constraint is judged once, at ddl_command_end.
  IF TG_EVENT = 'sql_drop' AND TG_TAG NOT LIKE 'DROP %' THEN
    RETURN;
  END IF;
  -- Decided before it started (fn_ca_manual_concurrent_ddl_guard).
  IF TG_TAG IN ('CREATE INDEX', 'DROP INDEX', 'REINDEX')
     AND smarter_private.fn_ca_ddl_is_single_concurrent_index(v_query) THEN
    RETURN;
  END IF;

  BEGIN
    IF TG_EVENT = 'sql_drop' THEN
      SELECT 'DROP ' || upper(d.object_type) || coalesce(' ' || d.object_identity, '')
        INTO v_what
        FROM pg_catalog.pg_event_trigger_dropped_objects() d
       WHERE NOT d.is_temporary
         -- A temporary view's _RETURN rule is not flagged temporary.
         AND d.schema_name IS DISTINCT FROM 'pg_temp'
         AND coalesce(d.object_identity, '') !~ '(^|[[:space:]])pg_temp\.'
       ORDER BY d.original DESC
       LIMIT 1;
    ELSE
      SELECT c.command_tag || coalesce(' ' || c.object_identity, '')
        INTO v_what
        FROM pg_catalog.pg_event_trigger_ddl_commands() c
       WHERE c.schema_name IS DISTINCT FROM 'pg_temp'
         AND coalesce(c.object_identity, '') !~ '(^|[[:space:]])pg_temp\.'
       LIMIT 1;
      -- The management API's own history table (the MCP's bootstrap before
      -- apply_migration and list_migrations), and nothing else.
      v_history := v_what IS NOT NULL AND NOT EXISTS (
        SELECT 1
          FROM pg_catalog.pg_event_trigger_ddl_commands() c
         WHERE c.schema_name IS DISTINCT FROM 'pg_temp'
           AND coalesce(c.object_identity, '') !~ '(^|[[:space:]])pg_temp\.'
           AND NOT (c.schema_name = 'supabase_migrations'
                    OR c.object_identity = 'supabase_migrations'
                    OR c.object_identity LIKE 'supabase_migrations.%'));
    END IF;
  EXCEPTION WHEN OTHERS THEN
    v_what := TG_TAG || ' (its objects could not be read: ' || SQLSTATE || ')';
    v_history := false;
  END;

  -- Every object temporary, or nothing changed (IF NOT EXISTS on what exists).
  IF v_what IS NULL THEN
    RETURN;
  END IF;

  -- 1. The protected applier: a claim bound to this backend and transaction
  --    that commits only with its exact history row.
  BEGIN
    v_claimed := coalesce(smarter_private.fn_ca_migration_applier_claimed(), false);
  EXCEPTION WHEN OTHERS THEN
    v_claimed := false;
  END;
  IF v_claimed THEN
    RETURN;
  END IF;

  -- 2. The management API migration endpoint (other repositories' route).
  IF v_app = 'mgmt-api' AND (left(v_query, length(c_envelope)) = c_envelope OR v_history) THEN
    RETURN;
  END IF;

  -- 3. The documented emergency override: one transaction, one audit row.
  IF current_setting('ca.break_window_override_in_force', true) = txid_current()::text THEN
    RETURN;
  END IF;
  v_override := nullif(btrim(coalesce(current_setting('ca.break_window_migration_override', true), '')), '');
  v_switch := lower(coalesce(v_override, '')) IN ('on', 'off', 'true', 'false', 't', 'f', 'yes', 'no', 'y', 'n', '1', '0');
  IF v_override IS NOT NULL AND NOT v_switch THEN
    PERFORM set_config('ca.break_window_override_in_force', txid_current()::text, true);
    PERFORM set_config('ca.break_window_migration_override', '', false);
    INSERT INTO public.ca_break_window_migration_overrides
      (txid, reason, session_role, application_name, first_command, query_snippet)
    VALUES
      (txid_current(), 'manual DDL: ' || v_override, session_user::text, nullif(v_app, ''), v_what,
       left(v_query, 500));
    RAISE WARNING 'manual DDL override: % allowed outside the protected migration route. Reason: %', v_what, v_override;
    RETURN;
  END IF;

  RAISE EXCEPTION USING
    ERRCODE = '55000',
    MESSAGE = format('manual DDL refused: %s is not from the protected migration route', v_what),
    DETAIL  = format('Login role %s, application %s. Nothing in this transaction was applied. Production installs schema changes '
                     'only through Apply Merged Migration (scripts/ci/apply-recorded-migration.mjs, a claimed transaction that '
                     'records its own history) or the daily 04:00 America/Chicago window installer '
                     '(scripts/ci/install-window-migrations.mjs).',
                     session_user, coalesce(nullif(v_app, ''), 'none')),
    HINT    = CASE
      WHEN v_switch THEN format(
        'ca.break_window_migration_override is %L, which is a switch, not a reason. Say why this cannot wait for a merged migration.',
        v_override)
      ELSE
        'Merge the change as a migration file on main; it installs itself. Temporary objects need nothing. '
        'An emergency that cannot wait: BEGIN; SET LOCAL ca.break_window_migration_override = ''<why>''; <DDL>; COMMIT; '
        '(one transaction, recorded in public.ca_break_window_migration_overrides). '
        'club-arena CLAUDE.md, Production DDL policy, rule 12.'
    END;
END
$fn$;
REVOKE ALL ON FUNCTION smarter_private.fn_ca_manual_ddl_guard() FROM PUBLIC, anon, authenticated, service_role;

-- Postimage, asserted before the triggers go live.
DO $post$
DECLARE
  f text;
BEGIN
  FOREACH f IN ARRAY ARRAY['smarter_private.fn_ca_manual_ddl_guard()', 'smarter_private.fn_ca_manual_concurrent_ddl_guard()'] LOOP
    IF NOT (SELECT p.prosecdef FROM pg_catalog.pg_proc p WHERE p.oid = f::regprocedure) THEN
      RAISE EXCEPTION '% must be SECURITY DEFINER', f USING ERRCODE = '55000';
    END IF;
    IF has_function_privilege('authenticated', f, 'EXECUTE') OR has_function_privilege('anon', f, 'EXECUTE') THEN
      RAISE EXCEPTION '% must not be callable by clients', f USING ERRCODE = '55000';
    END IF;
  END LOOP;
END
$post$;

CREATE EVENT TRIGGER ca_manual_ddl_refused ON ddl_command_end
  EXECUTE FUNCTION smarter_private.fn_ca_manual_ddl_guard();
CREATE EVENT TRIGGER ca_manual_ddl_refused_drops ON sql_drop
  EXECUTE FUNCTION smarter_private.fn_ca_manual_ddl_guard();
CREATE EVENT TRIGGER ca_manual_ddl_refused_concurrent ON ddl_command_start
  EXECUTE FUNCTION smarter_private.fn_ca_manual_concurrent_ddl_guard();

-- THE LIVE REFUSAL PROBE, through this very install. When the installing
-- session is governed (production: the protected applier, logged in as
-- postgres), a subtransaction drops this session's applier claim and any
-- override, sends a manual CREATE TABLE, and requires the refusal that names
-- the protected route. The subtransaction's rollback restores the claim and
-- leaves no table, no history and no reload. A superuser install (a schema
-- copy, a native fixture) is not governed and skips it; the native proof sends
-- this block inside the applier's real claimed transaction.
DO $refusal_probe$
DECLARE
  v_msg    text;
  v_detail text;
  -- What this session held before the probe: the applier's claim in
  -- production, nothing in the pull request rehearsal (plain psql, no claim).
  -- The subtransaction's rollback must give back exactly this, whichever it is.
  v_claim  text := coalesce(current_setting('ca.migration_applier_claim', true), '');
BEGIN
  IF NOT public.fn_ca_break_window_governs(session_user::text, coalesce(current_setting('application_name', true), '')) THEN
    RETURN;
  END IF;
  BEGIN
    PERFORM pg_catalog.set_config('ca.migration_applier_claim', '', true);
    PERFORM pg_catalog.set_config('ca.break_window_migration_override', '', true);
    PERFORM pg_catalog.set_config('ca.break_window_override_in_force', '', true);
    EXECUTE 'CREATE TABLE public.ca_manual_ddl_refusal_probe (id integer)';
    RAISE EXCEPTION 'manual DDL guard admitted an unclaimed CREATE TABLE' USING ERRCODE = 'P0001';
  EXCEPTION WHEN SQLSTATE '55000' THEN
    GET STACKED DIAGNOSTICS v_msg = MESSAGE_TEXT, v_detail = PG_EXCEPTION_DETAIL;
    IF v_msg NOT LIKE 'manual DDL refused: CREATE TABLE public.ca_manual_ddl_refusal_probe%'
       OR v_detail NOT LIKE '%Apply Merged Migration (scripts/ci/apply-recorded-migration.mjs%' THEN
      RAISE EXCEPTION 'the manual DDL probe was refused by something else: % / %', v_msg, v_detail USING ERRCODE = 'P0001';
    END IF;
  END;
  IF to_regclass('public.ca_manual_ddl_refusal_probe') IS NOT NULL THEN
    RAISE EXCEPTION 'the refused manual DDL probe left its table behind' USING ERRCODE = 'P0001';
  END IF;
  IF coalesce(current_setting('ca.migration_applier_claim', true), '') IS DISTINCT FROM v_claim THEN
    RAISE EXCEPTION 'the refused probe did not restore the applier claim' USING ERRCODE = 'P0001';
  END IF;
  RAISE NOTICE 'manual DDL guard: a live unclaimed CREATE TABLE was refused and left nothing (%).', v_msg;
END
$refusal_probe$;

COMMIT;
