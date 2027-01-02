#!/usr/bin/env python3
"""Manual DDL is refused outside the protected route (2026-12-17).

Native proof of
supabase/migrations/20261217153456_manual_ddl_is_refused_outside_the_protected_route.sql
on a throwaway PostgreSQL (17 by default; --pg-bin for another major). The
applier claim it trusts is installed from its own migration
(20261119053515_a_manual_session_never_locks_the_live_tables.sql) exactly as
written; the break-window governed test and the override record are copied
from production. The guard migration is installed exactly as written by a
superuser (vanilla PostgreSQL lets only a superuser create event triggers;
Supabase lets postgres), and every case runs as the login role postgres
through TCP, the way the pooler, the MCP and psql reach production. The
applier's transaction is built from the applier's own history template
(apply-recorded-migration.mjs historyStatement) and bound by the real
bindMigrationSession (migration-session-identity.mjs).

Prints "PASS  every manual-DDL refusal assertion held" and writes evidence JSON.
"""
from pathlib import Path
import argparse, json, os, re, shutil, socket, subprocess, sys, tempfile, time

R = Path(__file__).resolve().parents[2]
MIGRATION = R / 'supabase/migrations/20261217153456_manual_ddl_is_refused_outside_the_protected_route.sql'
SAVED_FILE_MIGRATION = next((R / 'supabase/migrations').glob('*_a_direct_install_names_its_saved_file.sql'))
CLAIM_MIGRATION = R / 'supabase/migrations/20261119053515_a_manual_session_never_locks_the_live_tables.sql'
APPLIER = R / 'scripts/ci/apply-recorded-migration.mjs'
BINDER = R / 'scripts/ci/migration-session-identity.mjs'
ROUTE = 'Apply Merged Migration (scripts/ci/apply-recorded-migration.mjs'
REFUSED = 'manual DDL refused'
ENVELOPE = 'begin;\n\n-- apply sql from post body\n'

FIXTURE = r"""
CREATE ROLE postgres LOGIN;
CREATE ROLE authenticator LOGIN;
CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
CREATE SCHEMA smarter_private;
CREATE SCHEMA supabase_migrations AUTHORIZATION postgres;
CREATE TABLE supabase_migrations.schema_migrations (version text PRIMARY KEY, name text, statements text[]);
ALTER TABLE supabase_migrations.schema_migrations OWNER TO postgres;
GRANT USAGE ON SCHEMA smarter_private TO postgres;
GRANT ALL ON SCHEMA public TO postgres, authenticator;
GRANT CREATE ON DATABASE postgres TO postgres;
INSERT INTO supabase_migrations.schema_migrations VALUES ('20261001000000', 'an_earlier_migration', ARRAY['SELECT 1;']);
-- Copied from production (20260910154446 and its successors).
CREATE FUNCTION public.fn_ca_break_window_governs(p_session_role text, p_application text)
RETURNS boolean LANGUAGE sql STABLE SET search_path TO 'pg_catalog', 'pg_temp' AS $function$
  SELECT coalesce(p_application, '') <> 'pg_cron'
     AND EXISTS (
           SELECT 1
             FROM pg_catalog.pg_roles r
            WHERE r.rolname = p_session_role
              AND NOT r.rolsuper
              AND pg_catalog.pg_has_role(r.oid, 'postgres', 'MEMBER')
         );
$function$;
CREATE TABLE public.ca_break_window_migration_overrides (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  occurred_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  txid bigint NOT NULL,
  reason text NOT NULL CHECK (btrim(reason) <> ''),
  session_role text NOT NULL,
  application_name text,
  first_command text NOT NULL,
  query_snippet text);
ALTER TABLE public.ca_break_window_migration_overrides ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ca_break_window_migration_overrides OWNER TO postgres;
SET ROLE postgres;
CREATE TABLE public.tournaments (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), is_pko boolean DEFAULT false);
CREATE TABLE public.tables (id uuid PRIMARY KEY DEFAULT gen_random_uuid());
CREATE TABLE public.hand_history (id uuid PRIMARY KEY DEFAULT gen_random_uuid());
CREATE TABLE public.clubs (id uuid PRIMARY KEY DEFAULT gen_random_uuid());
CREATE TABLE public.profiles (id uuid PRIMARY KEY DEFAULT gen_random_uuid());
CREATE TABLE public.scratch (id integer, note text, gone integer);
CREATE TABLE public.to_be_dropped (id integer);
CREATE MATERIALIZED VIEW public.board AS SELECT 1 AS n;
RESET ROLE;
"""


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--pg-bin', type=Path, default=Path(os.environ.get('PG_BIN', '/usr/lib/postgresql/17/bin')))
    ap.add_argument('--out', type=Path, default=R / 'artifacts/manual-ddl-guard/refused.json')
    a = ap.parse_args()
    pg = a.pg_bin
    if not (pg / 'initdb').exists():
        sys.exit(f'FAIL  no PostgreSQL at {pg}')
    root = os.geteuid() == 0
    as_server = ['runuser', '-u', 'postgres', '--'] if root else []
    work = Path(tempfile.mkdtemp(prefix='manual-ddl-refused-'))
    if root:
        shutil.chown(work, 'postgres', 'postgres')
    data = work / 'data'
    s = socket.socket(); s.bind(('127.0.0.1', 0)); port = s.getsockname()[1]; s.close()
    env = {k: v for k, v in os.environ.items() if not k.startswith('PG')}
    env.update(PGHOST='127.0.0.1', PGPORT=str(port), PGDATABASE='postgres', PGSSLMODE='disable')
    cases = {}

    def run(cmd, **kw):
        return subprocess.run([str(c) for c in cmd], text=True, capture_output=True, env=env, timeout=120, **kw)

    def psql(sql, user='postgres', app='Supavisor', stop=True, one_query=False):
        """-f sends statement by statement (psql, the pooler); one_query sends the whole text as one query (the management API)."""
        e = dict(env, PGUSER=user, PGAPPNAME=app)
        t0 = time.monotonic()
        if one_query:
            cmd = [str(pg / 'psql'), '-XAtq', '-v', f'ON_ERROR_STOP={1 if stop else 0}', '-c', sql]
        else:
            f = work / f'q{len(cases)}-{time.monotonic_ns()}.sql'
            f.write_text(sql)
            if root:
                shutil.chown(f, 'postgres', 'postgres')
            cmd = [str(pg / 'psql'), '-XAtq', '-v', f'ON_ERROR_STOP={1 if stop else 0}', '-f', str(f)]
        x = subprocess.run(cmd, text=True, capture_output=True, env=e, timeout=120)
        return x.returncode, x.stdout.strip(), x.stderr.strip(), time.monotonic() - t0

    def su(sql):
        code, out, err, _ = psql(sql, user='supabase_admin', app='fixture')
        assert code == 0, err
        return out

    def check(name, ok, detail):
        cases[name] = {'ok': bool(ok), 'detail': detail}
        print(('ok    ' if ok else 'FAIL  ') + name + ('' if ok else f'  {detail}'))

    def refused(name, sql, needle=REFUSED, app='Supavisor', user='postgres', one_query=False, also=None):
        code, out, err, secs = psql(sql, app=app, user=user, one_query=one_query)
        ok = code != 0 and needle in err and (also is None or also in err)
        check(name, ok, {'exit': code, 'seconds': round(secs, 3), 'error': err[-900:]})
        return err

    def allowed(name, sql, app='Supavisor', user='postgres', one_query=False):
        code, out, err, secs = psql(sql, app=app, user=user, one_query=one_query)
        check(name, code == 0, {'exit': code, 'seconds': round(secs, 3), 'stdout': out[-300:], 'error': err[-900:]})
        return out, err

    def exists(regclass):
        return su(f"SELECT to_regclass('{regclass}') IS NOT NULL") == 't'

    def overrides():
        return int(su('SELECT count(*) FROM public.ca_break_window_migration_overrides'))

    def applier_tx(version, slug, source):
        """The applier's owning transaction: its history template, then the real binder."""
        template = re.search(r'const historyStatement = `([\s\S]*?)`;', APPLIER.read_text()).group(1)
        tag = '$ca_file_history_' + version + '$'
        history = template.replace('${version}', version).replace('${slug}', slug).replace('${exactSQLLiteral}', tag + source + tag)
        atomic = re.sub(r'COMMIT\s*;\s*$', lambda m: history + '\nCOMMIT;', source)
        assert atomic != source
        js = ("import {bindMigrationSession} from " + json.dumps(BINDER.as_uri()) +
              "; import fs from 'node:fs'; process.stdout.write(bindMigrationSession(fs.readFileSync(0, 'utf8'), 12000));")
        x = subprocess.run(['node', '--input-type=module', '-e', js], input=atomic, text=True, capture_output=True, timeout=60)
        assert x.returncode == 0, x.stderr
        bound = x.stdout
        assert 'fn_ca_migration_applier_claim' in bound
        if int(su('SHOW server_version_num')) < 170000:
            bound = bound.replace("SET LOCAL transaction_timeout = '12000ms';", '')
        return bound

    try:
        x = run(as_server + [pg / 'initdb', '-D', data, '-U', 'supabase_admin', '-A', 'trust', '--no-locale', '-E', 'UTF8'])
        assert x.returncode == 0, x.stderr
        with open(data / 'postgresql.conf', 'a') as conf:
            conf.write(f"\nlisten_addresses='127.0.0.1'\nport={port}\nunix_socket_directories=''\nshared_buffers='16MB'\n")
        x = run(as_server + [pg / 'pg_ctl', '-D', data, '-l', work / 'server.log', '-w', 'start'])
        assert x.returncode == 0, x.stderr + x.stdout
        version = su('SHOW server_version')
        su(FIXTURE)
        su(CLAIM_MIGRATION.read_text())
        su(MIGRATION.read_text())
        check('install the guard migration exactly as written',
              su("SELECT count(*) FROM pg_event_trigger WHERE evtname LIKE 'ca_manual_ddl_refused%' AND evtenabled='O'") == '3',
              'three enabled event triggers')

        # 1. A manual session is refused, with the protected route named, and leaves nothing.
        err = refused('a manual CREATE TABLE from a postgres session is refused and names the protected route',
                      'CREATE TABLE public.manual_probe (id integer);', also=ROUTE)
        check('the refusal names the window installer and the override too',
              'install-window-migrations.mjs' in err and 'ca.break_window_migration_override' in err, err[-600:])
        check('the refused CREATE TABLE left nothing behind', not exists('public.manual_probe'), 'no table')
        refused('a manual CREATE OR REPLACE FUNCTION is refused',
                'CREATE OR REPLACE FUNCTION public.manual_fn() RETURNS int LANGUAGE sql AS $$ SELECT 1 $$;')
        refused('a manual ALTER TABLE on an ordinary table is refused', 'ALTER TABLE public.scratch ADD COLUMN manual_col integer;')
        refused('a manual ALTER TABLE ... DROP COLUMN is refused', 'ALTER TABLE public.scratch DROP COLUMN gone;')
        refused('a manual DROP TABLE is refused', 'DROP TABLE public.to_be_dropped;', needle='manual DDL refused: DROP TABLE public.to_be_dropped')
        refused('a manual COMMENT is refused', "COMMENT ON TABLE public.scratch IS 'manual';")
        refused('dynamic DDL in a DO block is refused', "DO $d$ BEGIN EXECUTE 'CREATE TABLE public.' || 'dyn_probe (i int)'; END $d$;")
        check('nothing the refused sessions sent was applied',
              exists('public.to_be_dropped') and not exists('public.dyn_probe')
              and su("SELECT count(*) FROM pg_attribute WHERE attrelid='public.scratch'::regclass AND attname IN ('manual_col') AND NOT attisdropped") == '0'
              and su("SELECT count(*) FROM pg_attribute WHERE attrelid='public.scratch'::regclass AND attname='gone' AND NOT attisdropped") == '1'
              and su("SELECT to_regprocedure('public.manual_fn()') IS NULL") == 't'
              and su("SELECT obj_description('public.scratch'::regclass, 'pg_class') IS NULL") == 't',
              'no table, function, column change or comment')
        refused('the management API execute_sql (no migration envelope) is refused',
                'CREATE TABLE public.mgmt_query_probe (id integer);', app='mgmt-api', one_query=True)
        refused('the Supabase CLI and dashboard style sessions are refused', 'CREATE TABLE public.cli_probe (id integer);', user='postgres', app='supabase_cli')
        refused('a forged applier application_name and claim marker do not make a session the applier',
                "BEGIN;\nSET LOCAL application_name = 'apply-recorded-migration';\n"
                "SET LOCAL ca.migration_applier_claim = '00000000-0000-4000-8000-000000000000';\n"
                'CREATE TABLE public.forged_probe (id integer);\nCOMMIT;', app='apply-recorded-migration')
        t0 = time.monotonic()
        refused('a manual CREATE INDEX CONCURRENTLY is refused before it builds anything',
                'CREATE INDEX CONCURRENTLY scratch_manual_cic ON public.scratch (id);',
                needle='manual DDL refused: CREATE INDEX CONCURRENTLY')
        refused('a manual DROP INDEX CONCURRENTLY is refused before it drops anything',
                'DROP INDEX CONCURRENTLY IF EXISTS public.scratch_pkey_missing;', needle='manual DDL refused: DROP INDEX CONCURRENTLY')
        check('the refused concurrent build left no index, valid or not',
              su("SELECT count(*) FROM pg_class WHERE relname='scratch_manual_cic'") == '0', 'no index')
        check('nothing the refused sessions sent was applied (forged, CLI, execute_sql)',
              not exists('public.forged_probe') and not exists('public.cli_probe') and not exists('public.mgmt_query_probe'), 'no tables')

        # 2. The protected route installs.
        v1, s1 = '20991231000200', 'a_fixture_installs_through_the_applier'
        src1 = ("-- Fixture: the applier's ordinary migration.\nBEGIN;\nSET LOCAL lock_timeout = '3s';\n"
                "CREATE TABLE public.applier_made (id integer);\n"
                "CREATE FUNCTION public.applier_fn() RETURNS int LANGUAGE sql AS $f$ SELECT 2 $f$;\n"
                "ALTER TABLE public.scratch ADD COLUMN applier_col integer;\n"
                "CREATE INDEX scratch_applier_col_idx ON public.scratch (applier_col);\n"
                "DROP TABLE public.to_be_dropped;\n"
                "COMMENT ON TABLE public.applier_made IS 'installed through the protected route';\nCOMMIT;\n")
        allowed('the protected applier\'s claimed transaction installs CREATE, ALTER, INDEX, DROP and COMMENT',
                applier_tx(v1, s1, src1), app='Supavisor')
        check('the applier\'s install changed the schema and recorded its exact history and claim',
              exists('public.applier_made') and not exists('public.to_be_dropped')
              and su("SELECT to_regprocedure('public.applier_fn()') IS NOT NULL") == 't'
              and su(f"SELECT count(*) FROM supabase_migrations.schema_migrations WHERE version='{v1}' AND name='{s1}' AND statements=ARRAY[$h${src1}$h$]") == '1'
              and su(f"SELECT count(*) FROM smarter_private.ca_migration_applier_claims WHERE version='{v1}'") == '1',
              'table, function, drop, history and claim')
        probe = re.search(r'DO \$refusal_probe\$[\s\S]*?\$refusal_probe\$;', MIGRATION.read_text()).group(0)
        v2, s2 = '20991231000201', 'a_fixture_carries_the_live_refusal_probe'
        src2 = 'BEGIN;\n' + probe + '\nCREATE TABLE public.after_probe (id integer);\nCOMMIT;\n'
        out, err = allowed('the migration\'s live refusal probe, sent inside the applier\'s claimed transaction, is refused and the install still commits',
                           applier_tx(v2, s2, src2), app='Supavisor')
        check('the live probe was refused by this guard, left no table and restored the claim for the rest of the install',
              'a live unclaimed CREATE TABLE was refused and left nothing' in err
              and not exists('public.ca_manual_ddl_refusal_probe') and exists('public.after_probe')
              and su(f"SELECT count(*) FROM supabase_migrations.schema_migrations WHERE version='{v2}'") == '1',
              {'notice': err[-400:]})
        # The pull request rehearsal installs every file as plain psql with no
        # claim. The probe must hand back exactly what the session held (here,
        # nothing) instead of demanding a claim it never had (2026-12-17).
        out, err = allowed('the live refusal probe sent as plain psql with no claim (the pull request rehearsal) completes',
                           'BEGIN;\n' + probe + '\nCOMMIT;\n', app='Supavisor')
        check('the unclaimed probe was refused by this guard and left nothing',
              'a live unclaimed CREATE TABLE was refused and left nothing' in err
              and not exists('public.ca_manual_ddl_refusal_probe'),
              {'notice': err[-400:]})
        allowed('the applier\'s concurrent index preamble is admitted before it builds',
                '-- preamble\nCREATE INDEX CONCURRENTLY IF NOT EXISTS scratch_applier_cic ON public.scratch (note);',
                app='apply-recorded-migration')
        check('the applier\'s concurrent index is built and valid',
              su("SELECT count(*) FROM pg_index i JOIN pg_class c ON c.oid=i.indexrelid WHERE c.relname='scratch_applier_cic' AND i.indisvalid") == '1',
              'valid index')

        # 3. The management API migration endpoint (other repositories' route).
        allowed('the management API migration endpoint (its envelope) installs',
                ENVELOPE + 'CREATE TABLE public.via_mgmt_migration (id integer);\nCOMMENT ON TABLE public.via_mgmt_migration IS \'hub\';\ncommit;',
                app='mgmt-api', one_query=True)
        check('the envelope install applied', exists('public.via_mgmt_migration'), 'table exists')
        refused('the envelope from any other application is refused',
                ENVELOPE + 'CREATE TABLE public.envelope_elsewhere (id integer);\ncommit;', app='Supavisor', one_query=True)
        allowed('the management API history bootstrap (its own supabase_migrations table) is admitted',
                'begin; create schema if not exists supabase_migrations; '
                'alter table supabase_migrations.schema_migrations add column if not exists created_by text; commit;',
                app='mgmt-api', one_query=True)
        refused('the same history-table DDL from any other application is refused',
                'ALTER TABLE supabase_migrations.schema_migrations ADD COLUMN IF NOT EXISTS rollback text[];', app='Supavisor')

        # 4. The override works once and is recorded.
        before = overrides()
        out, err = allowed('the documented override admits one emergency transaction',
                           "BEGIN;\nSET LOCAL ca.break_window_migration_override = 'outage 123: hand save fix cannot wait';\n"
                           'CREATE TABLE public.override_one (id integer);\nALTER TABLE public.override_one ADD COLUMN b integer;\nCOMMIT;')
        rows = su("SELECT reason || '|' || first_command || '|' || session_role FROM public.ca_break_window_migration_overrides ORDER BY id DESC LIMIT 1")
        check('the override is recorded exactly once with its reason and first command',
              exists('public.override_one') and overrides() == before + 1
              and rows == 'manual DDL: outage 123: hand save fix cannot wait|CREATE TABLE public.override_one|postgres'
              and 'manual DDL override' in err, {'row': rows, 'count': overrides() - before, 'warning': err[-300:]})
        code, out, err, secs = psql("SET ca.break_window_migration_override = 'outage 124: once only';\n"
                                    'CREATE TABLE public.override_session_a (id integer);\n'
                                    'CREATE TABLE public.override_session_b (id integer);', stop=False)
        check('a session-level override is honoured for one transaction and cleared, so the next DDL is refused',
              exists('public.override_session_a') and not exists('public.override_session_b') and REFUSED in err
              and overrides() == before + 2, {'error': err[-600:]})
        refused('an override that is a switch, not a reason, is refused',
                "BEGIN;\nSET LOCAL ca.break_window_migration_override = 'on';\nCREATE TABLE public.override_switch (id integer);\nCOMMIT;",
                needle='which is a switch, not a reason')
        check('the switch wrote no override row', overrides() == before + 2 and not exists('public.override_switch'), overrides() - before)

        # 5. What is never refused.
        allowed('temporary objects pass (table, index, alter, view, function, trigger, drop)',
                'CREATE TEMP TABLE t_scratch (id integer);\nCREATE INDEX ON t_scratch (id);\n'
                'ALTER TABLE t_scratch ADD COLUMN x integer;\nCREATE TEMP VIEW t_view AS SELECT * FROM t_scratch;\n'
                'CREATE FUNCTION pg_temp.t_fn() RETURNS trigger LANGUAGE plpgsql AS $f$ BEGIN RETURN NEW; END $f$;\n'
                'CREATE TRIGGER t_trg BEFORE INSERT ON t_scratch FOR EACH ROW EXECUTE FUNCTION pg_temp.t_fn();\n'
                'DROP TRIGGER t_trg ON t_scratch;\nDROP VIEW t_view;\nDROP TABLE t_scratch CASCADE;\nDROP FUNCTION pg_temp.t_fn();')
        allowed('SELECTs pass, read-only or not',
                'SELECT count(*) FROM public.scratch;\nBEGIN READ ONLY;\nSELECT count(*) FROM pg_class;\nCOMMIT;')
        allowed('GRANT and REVOKE pass', 'GRANT SELECT ON public.scratch TO service_role;\nREVOKE SELECT ON public.scratch FROM service_role;')
        allowed('REFRESH MATERIALIZED VIEW passes', 'REFRESH MATERIALIZED VIEW public.board;')
        allowed('IF NOT EXISTS on what exists changes nothing and passes', 'CREATE TABLE IF NOT EXISTS public.scratch (id integer);')
        allowed('pg_cron passes', 'CREATE TABLE public.cron_made (id integer);\nDROP TABLE public.cron_made;', app='pg_cron')
        allowed('a role that is not a member of postgres passes (PostgREST, the engine roles)',
                'CREATE TABLE public.authenticator_made (id integer);\nDROP TABLE public.authenticator_made;', user='authenticator')
        allowed('a superuser (Supabase\'s own platform role) passes',
                'CREATE TABLE public.platform_made (id integer);\nDROP TABLE public.platform_made;', user='supabase_admin')

        # 8. A direct install names its saved file (2026-12-28, issue #14742).
        su(SAVED_FILE_MIGRATION.read_text())
        # The one function that reads GitHub is replaced by a stand-in; `status` picks its answer.
        su("""CREATE TABLE smarter_private.fake_github (path text PRIMARY KEY, status integer, body text);
              CREATE TABLE smarter_private.fake_reads (at timestamptz DEFAULT clock_timestamp());
              CREATE OR REPLACE FUNCTION smarter_private.fn_ca_pushed_migration_file(p_declared text[], OUT status integer, OUT body text)
              LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $f$
              BEGIN
                INSERT INTO smarter_private.fake_reads DEFAULT VALUES;
                SELECT g.status, g.body INTO status, body FROM smarter_private.fake_github g WHERE g.path = array_to_string(p_declared, '/');
                IF NOT FOUND THEN status := 404; END IF;
              END $f$;""")
        sha = 'ab' * 20
        saved = '-- why\nBEGIN;\nCREATE TABLE public.saved_first (id integer);\nCREATE INDEX saved_first_id ON public.saved_first (id);\nCOMMIT;\n'

        def github(name, status, body):
            su(f"INSERT INTO smarter_private.fake_github VALUES ('world-hub/{sha}/supabase/migrations/{name}.sql', {status}, $b${body}$b$)")
            return f'-- @file: world-hub {sha} supabase/migrations/{name}.sql\n'

        def direct(sql):
            return dict(sql=ENVELOPE + sql + '\ncommit;', app='mgmt-api', one_query=True)

        reads = lambda: int(su('SELECT count(*) FROM smarter_private.fake_reads'))
        # The very shape that reached production twelve times on December 27.
        err = refused('a direct install that names no saved file is refused, with the line to add',
                      needle='does not say which pushed file it is', also='-- @file: world-hub', **direct('CREATE TABLE public.nobody_saved (id integer);'))
        line = github('20261228000000_saved_first', 200, saved)
        allowed('a direct install whose file is pushed goes in before it is merged', **direct(line + saved.replace('\n', '\r\n  ')))
        check('it was applied and GitHub was read once for the whole transaction', exists('public.saved_first') and reads() == 1, reads())
        refused('a file that is not on GitHub at that commit is refused', needle='push the commit first',
                **direct(line.replace('saved_first', 'never_pushed') + 'CREATE TABLE public.never_pushed (id integer);'))
        refused('text that is not the text of the file is refused', needle='the text sent is not the text of',
                **direct(line + 'CREATE TABLE public.other_text (id integer);'))
        refused('a Club Arena file is not installed this way', needle='does not say which pushed file it is',
                **direct(line.replace('world-hub', 'club-arena') + saved))
        refused('dropping something is asked the same question', needle='does not say which pushed file it is',
                **direct('DROP TABLE public.saved_first;'))
        check('nothing the refused installs sent was applied',
              exists('public.saved_first') and not any(exists('public.' + t) for t in ('nobody_saved', 'never_pushed', 'other_text')), 'no tables')
        for status, name in (('NULL', 'silent_github'), ('503', 'broken_github'), ('429', 'busy_github')):
            sql = f'CREATE TABLE public.{name} (id integer);'
            out, err = allowed(f'when GitHub cannot be read ({status}) the install goes ahead and says so',
                               **direct(github(f'20261228000001_{name}', status, 'x') + sql))
            check(f'the unread file ({status}) was a warning, not a pass in silence',
                  exists(f'public.{name}') and 'could not be checked' in err, err[-300:])
        before = overrides()
        allowed('the recorded override admits an outage fix with no saved file',
                **direct("SET LOCAL ca.break_window_migration_override = 'outage 125: sign-in is down';\nCREATE TABLE public.outage_fix (id integer);\nCREATE TABLE public.outage_fix_b (id integer);"))
        check('the override is recorded once, as an install with no saved file',
              overrides() == before + 1 and su('SELECT reason FROM public.ca_break_window_migration_overrides ORDER BY id DESC LIMIT 1')
              == 'no saved file: outage 125: sign-in is down', overrides() - before)
        refused('a switch is not a reason', needle='does not say which pushed file it is',
                **direct("SET LOCAL ca.break_window_migration_override = 'on';\nCREATE TABLE public.switched (id integer);"))
        n = reads()
        v3, s3 = '20991231000202', 'the_applier_is_never_asked'
        allowed('the protected applier is never asked for a file, and GitHub is not read',
                applier_tx(v3, s3, 'BEGIN;\nCREATE TABLE public.applier_unasked (id integer);\nCOMMIT;\n'))
        allowed('the endpoint\'s own history bootstrap is never asked',
                'begin; alter table supabase_migrations.schema_migrations add column if not exists created_by text; commit;', app='mgmt-api', one_query=True)
        allowed('pg_cron is never asked', 'CREATE TABLE public.cron_unasked (id integer);\nDROP TABLE public.cron_unasked;', app='pg_cron')
        check('none of those read GitHub', reads() == n, reads() - n)
    finally:
        run(as_server + [pg / 'pg_ctl', '-D', data, '-m', 'immediate', 'stop'])

    a.out.parent.mkdir(parents=True, exist_ok=True)
    a.out.write_text(json.dumps({'postgres': locals().get('version'), 'cases': cases}, indent=2) + '\n')
    failed = [k for k, v in cases.items() if not v['ok']]
    if failed or not cases:
        print(f'FAIL  {len(failed)} of {len(cases)} assertions failed')
        sys.exit(1)
    print('PASS  every manual-DDL refusal assertion held')


if __name__ == '__main__':
    main()
