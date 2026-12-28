-- 20261228145929_a_direct_install_names_its_saved_file.sql
--
-- Version reserved by scripts/new-migration.mjs.
--
-- WHAT WAS WRONG. On 2026-12-27 twelve schema changes reached production
-- through the Supabase migration endpoint (MCP apply_migration) with no file
-- on any main; six were named as probes. The endpoint is the documented
-- install route of World Hub (with Trivia) and Club Commander, which install
-- before their file merges, so it cannot be closed. Nothing at install time
-- asked for the file: the check that notices reads GitHub hours later
-- (issue #14742), after the session that made the change has ended.
--
-- WHAT THIS CHANGES. An install through that endpoint starts with one line
-- naming the pushed file it is:
--   -- @file: world-hub <40-character commit> supabase/migrations/<file>.sql
-- (or `commander`). Before the first DDL command takes any lock, the database
-- reads that file from GitHub at that commit and requires its whole text in
-- what was sent (spaces and line breaks aside). No line, no such file, or
-- different text: the whole transaction is refused, with the steps to take.
-- The file does not have to be merged, only pushed, so those repositories
-- still install first and merge after. A commit is asked for, not a branch,
-- because GitHub serves a branch's files from a cache for minutes.
--
-- WHAT IT NEVER DOES. It judges only that endpoint: the protected applier,
-- the window installer, psql, pg_cron, Supabase's roles and the engine never
-- reach the read. When GitHub cannot be read (anything but a found or a
-- missing file) the install goes ahead with a warning and the hourly audit
-- stays the reader. The recorded override of rule 8 admits an emergency:
-- SET LOCAL ca.break_window_migration_override = '<why>'; right after BEGIN.
-- Club Arena is not a name it accepts: its files install by merging
-- (CLAUDE.md section 2, rule 11). A migration that only changes rows runs no
-- DDL, so no event trigger sees it; the hourly audit still does.
--
-- Native proof: scripts/ci/test-manual-ddl-is-refused-postgres.py, section 8.
-- Law: tests/a-direct-install-names-its-saved-file.law.test.ts.
-- @live-proof: (SELECT count(*) FROM pg_catalog.pg_event_trigger WHERE evtname = 'ca_mgmt_api_ddl_names_its_file' AND evtevent = 'ddl_command_start' AND evtenabled = 'O') = 1 AND smarter_private.fn_ca_declared_migration_file('x') IS NULL

BEGIN;

SET LOCAL lock_timeout = '1s';
SET LOCAL statement_timeout = '5s';

DO $preimage$
BEGIN
  IF to_regprocedure('public.fn_ca_break_window_governs(text,text)') IS NULL
     OR to_regclass('public.ca_break_window_migration_overrides') IS NULL
     OR NOT EXISTS (SELECT 1 FROM pg_catalog.pg_event_trigger WHERE evtname = 'ca_manual_ddl_refused') THEN
    RAISE EXCEPTION 'direct install guard preimage drift: the manual DDL guard is not installed';
  END IF;
  IF to_regprocedure('smarter_private.fn_ca_mgmt_api_ddl_names_its_file()') IS NOT NULL THEN
    RAISE EXCEPTION 'direct install guard preimage drift: already present';
  END IF;
END
$preimage$;

-- {repository, commit, path} from the declaration line, or NULL.
CREATE FUNCTION smarter_private.fn_ca_declared_migration_file(p_query text)
RETURNS text[]
LANGUAGE sql
IMMUTABLE
SET search_path = pg_catalog, pg_temp
AS $fn$
  SELECT regexp_match(coalesce(p_query, ''),
    '(?:^|\n)[ \t]*--[ \t]*@file:[ \t]+(world-hub|commander)[ \t]+([0-9a-f]{40})[ \t]+(supabase/migrations/[0-9]{8,14}_[A-Za-z0-9_.-]+[.]sql)[ \t]*(?:\r?\n|$)');
$fn$;
REVOKE ALL ON FUNCTION smarter_private.fn_ca_declared_migration_file(text)
  FROM PUBLIC, anon, authenticated, service_role;

-- @probe-for: smarter_private.fn_ca_declared_migration_file
DO $probe$
DECLARE
  c text := repeat('a1', 20);
BEGIN
  IF smarter_private.fn_ca_declared_migration_file(E'begin;\n-- @file: world-hub ' || c || E' supabase/migrations/20261228000000_x.sql\nSELECT 1;')
       IS DISTINCT FROM ARRAY['world-hub', c, 'supabase/migrations/20261228000000_x.sql']
     OR smarter_private.fn_ca_declared_migration_file('-- @file: club-arena ' || c || ' supabase/migrations/20261228000000_x.sql') IS NOT NULL
     OR smarter_private.fn_ca_declared_migration_file('-- @file: world-hub main supabase/migrations/20261228000000_x.sql') IS NOT NULL
     OR smarter_private.fn_ca_declared_migration_file('-- @file: world-hub ' || c || ' supabase/migrations/../x.sql') IS NOT NULL
     OR smarter_private.fn_ca_declared_migration_file('CREATE TABLE public.x (i int)') IS NOT NULL THEN
    RAISE EXCEPTION 'fn_ca_declared_migration_file misreads a declaration' USING ERRCODE = '55000';
  END IF;
END
$probe$;

-- One read of one public file at one commit. status NULL means GitHub did not answer.
-- @probe-exempt: smarter_private.fn_ca_pushed_migration_file reads GitHub through extensions.http, which a rolled-back probe must not do; its caller is proved with a stand-in by scripts/ci/test-manual-ddl-is-refused-postgres.py
CREATE FUNCTION smarter_private.fn_ca_pushed_migration_file(p_declared text[], OUT status integer, OUT body text)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $fn$
BEGIN
  PERFORM extensions.http_set_curlopt('CURLOPT_TIMEOUT_MS', '8000');
  SELECT h.status, h.content INTO status, body
    FROM extensions.http((
      'GET',
      format('https://raw.githubusercontent.com/Smarter-Poker/%s/%s/%s',
             CASE p_declared[1] WHEN 'world-hub' THEN 'Smarter-Poker-World-Hub' WHEN 'commander' THEN 'smarter-poker-commander' END,
             p_declared[2], p_declared[3]),
      ARRAY[extensions.http_header('User-Agent', 'club-arena-direct-install-guard')],
      NULL, NULL)::extensions.http_request) h;
EXCEPTION WHEN OTHERS THEN
  status := NULL;
  body := NULL;
END
$fn$;
REVOKE ALL ON FUNCTION smarter_private.fn_ca_pushed_migration_file(text[])
  FROM PUBLIC, anon, authenticated, service_role;

-- @probe-exempt: smarter_private.fn_ca_mgmt_api_ddl_names_its_file event trigger function, never called directly; it fires on ddl_command_start and is proved natively by scripts/ci/test-manual-ddl-is-refused-postgres.py
CREATE FUNCTION smarter_private.fn_ca_mgmt_api_ddl_names_its_file()
RETURNS event_trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $fn$
DECLARE
  -- The management API migration endpoint wraps every migration in this.
  c_envelope CONSTANT text := 'begin;' || chr(10) || chr(10) || '-- apply sql from post body' || chr(10);
  v_query    text;
  v_declared text[];
  v_file     record;
  v_override text;
  v_why      text;
BEGIN
  IF coalesce(current_setting('application_name', true), '') <> 'mgmt-api' THEN
    RETURN;
  END IF;
  v_query := coalesce(current_query(), '');
  IF left(v_query, length(c_envelope)) <> c_envelope
     OR NOT coalesce(public.fn_ca_break_window_governs(session_user::text, 'mgmt-api'), true) THEN
    RETURN;
  END IF;
  -- Answered once per transaction, before its first command.
  IF current_setting('ca.saved_file_answered', true) = txid_current()::text THEN
    RETURN;
  END IF;

  v_override := btrim(coalesce(current_setting('ca.break_window_migration_override', true), ''));
  IF v_override <> '' AND lower(v_override) NOT IN ('on', 'off', 'true', 'false', 't', 'f', 'yes', 'no', 'y', 'n', '1', '0') THEN
    INSERT INTO public.ca_break_window_migration_overrides
      (txid, reason, session_role, application_name, first_command, query_snippet)
    VALUES
      (txid_current(), 'no saved file: ' || v_override, session_user::text, 'mgmt-api', TG_TAG, left(v_query, 500));
    PERFORM set_config('ca.saved_file_answered', txid_current()::text, true);
    RETURN;
  END IF;

  v_declared := smarter_private.fn_ca_declared_migration_file(v_query);
  IF v_declared IS NULL THEN
    v_why := 'it does not say which pushed file it is';
  ELSE
    SELECT f.status, f.body INTO v_file FROM smarter_private.fn_ca_pushed_migration_file(v_declared) f;
    IF v_file.status = 200 AND btrim(coalesce(v_file.body, ''), E' \t\r\n') <> '' THEN
      IF strpos(regexp_replace(v_query, '\s+', ' ', 'g'),
                btrim(regexp_replace(v_file.body, '\s+', ' ', 'g'))) = 0 THEN
        v_why := format('the text sent is not the text of %s at %s', v_declared[3], left(v_declared[2], 8));
      END IF;
    ELSIF v_file.status = 404 THEN
      v_why := format('GitHub has no %s in %s at %s (push the commit first)', v_declared[3], v_declared[1], left(v_declared[2], 8));
    ELSE
      RAISE WARNING 'direct install: % could not be checked, GitHub answered %; going ahead',
        v_declared[3], coalesce(v_file.status::text, 'nothing');
    END IF;
  END IF;

  IF v_why IS NOT NULL THEN
    RAISE EXCEPTION USING
      ERRCODE = '55000',
      MESSAGE = 'migration refused: ' || v_why,
      DETAIL  = 'Nothing was applied. On December 27 twelve changes reached production this way with no saved file.',
      HINT    = 'Commit the migration file, push the branch (it need not be merged), then send the exact file with this line above it: '
                '-- @file: world-hub <40-character commit> supabase/migrations/<file>.sql (or commander instead of world-hub). '
                'A trial needs no production: use temporary objects or a copy. Club Arena files install by merging. '
                'An outage that cannot wait: SET LOCAL ca.break_window_migration_override = ''<why>''; right after BEGIN; (recorded). '
                'club-arena CLAUDE.md, Production DDL policy, rule 12.';
  END IF;
  PERFORM set_config('ca.saved_file_answered', txid_current()::text, true);
END
$fn$;
REVOKE ALL ON FUNCTION smarter_private.fn_ca_mgmt_api_ddl_names_its_file() FROM PUBLIC, anon, authenticated, service_role;

CREATE EVENT TRIGGER ca_mgmt_api_ddl_names_its_file ON ddl_command_start
  EXECUTE FUNCTION smarter_private.fn_ca_mgmt_api_ddl_names_its_file();

DO $post$
DECLARE
  f text;
BEGIN
  FOREACH f IN ARRAY ARRAY['smarter_private.fn_ca_mgmt_api_ddl_names_its_file()',
                           'smarter_private.fn_ca_pushed_migration_file(text[])'] LOOP
    IF NOT (SELECT p.prosecdef FROM pg_catalog.pg_proc p WHERE p.oid = f::regprocedure)
       OR has_function_privilege('authenticated', f, 'EXECUTE') OR has_function_privilege('anon', f, 'EXECUTE') THEN
      RAISE EXCEPTION '% must be SECURITY DEFINER and closed to clients', f USING ERRCODE = '55000';
    END IF;
  END LOOP;
END
$post$;

COMMIT;
