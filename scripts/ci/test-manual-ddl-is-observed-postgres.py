#!/usr/bin/env python3
"""A manual DDL is observed before it is refused (2026-12-03, follow-up to incident 77e30480).

Native proof, on a throwaway PostgreSQL, of
  *_a_manual_ddl_is_observed_before_it_is_refused.sql
which records, and never refuses, each DDL a later refuse rule would refuse:
a postgres-family login that is not a superuser, not pg_cron, not a
GRANT/REVOKE, not temporary and not the claimed migration applier.

The production guards it must sit beside are installed first, exactly as
written: 20261119053515 (live tables, applier claim), 20261202233707
(smarter_private), and the break-window guard with production's own body
(prosrc md5 pinned below), its two event triggers, and a stub refusal clock
a session can set. Every refusal those guards give is captured, the new
migration is installed, and the same refusals are asked again: they must be
byte-identical. Every case runs through TCP.

Cases:
  * manual CREATE FUNCTION, CREATE TABLE, DROP TABLE, ALTER TABLE DROP COLUMN
    by postgres (Supavisor, mgmt-api) and by a postgres member are recorded
    once each, with role, application, pid, backend start, txid, tag,
    objects, schemas and statement start, AND succeed;
  * temporary objects, GRANT/REVOKE, pg_cron, a superuser and the claimed
    applier's bound transaction are not recorded;
  * an induced internal error (the observer's insert refused) never aborts
    the DDL: recorded as could_not_tell, and when even that insert fails,
    the DDL still succeeds with no row;
  * the 60 s growth bound: the same pid repeating the same DDL is recorded
    once, a second pid is recorded, and past 60 s it is recorded again;
  * the summary reader counts per application and schema; clients cannot
    read the table;
  * the live-table, smarter_private and break-window refusals are unchanged.

Prints "PASS  every manual-DDL observer assertion held" and writes evidence JSON.
"""
from pathlib import Path
import argparse, json, os, re, shutil, socket, subprocess, sys, tempfile, time

R = Path(__file__).resolve().parents[2]
MIGRATIONS = R / 'supabase/migrations'
GUARD = MIGRATIONS / '20261119053515_a_manual_session_never_locks_the_live_tables.sql'
BREAK_GUARD_SOURCE = MIGRATIONS / '20261028062855_recovery_contract_recognizes_the_exact_privilege_only_ddl_gu.sql'
GOVERNS_SOURCE = MIGRATIONS / '20260910154446_the_database_refuses_migrations_inside_the_break_window.sql'
APPLIER = R / 'scripts/ci/apply-recorded-migration.mjs'
BINDER = R / 'scripts/ci/migration-session-identity.mjs'
# Production, read 2026-12-03: md5(prosrc) of public.fn_ca_break_window_ddl_guard().
BREAK_GUARD_PROSRC_MD5 = '4e3eef75bb738bc9edf42148ffbb84df'
# Production, read 2026-12-03: md5(pg_get_functiondef) of the applier claim reader.
CLAIMED_DEF_MD5 = '74f410285c4ea87e7aab9a0c91ab60ca'


def one(pattern):
    found = sorted(MIGRATIONS.glob(pattern))
    assert len(found) == 1, f'{pattern}: {found}'
    return found[0]


def cut(path, head, tail):
    m = re.search(re.escape(head) + r'[\s\S]*?' + re.escape(tail) + r'\s*;', path.read_text())
    assert m, f'{head} not found in {path.name}'
    return m.group(0)


FIXTURE = r"""
CREATE ROLE postgres LOGIN;
CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
CREATE ROLE ops_member LOGIN IN ROLE postgres;
ALTER DATABASE postgres OWNER TO postgres;
CREATE SCHEMA smarter_private AUTHORIZATION postgres;
CREATE SCHEMA supabase_migrations;
CREATE TABLE supabase_migrations.schema_migrations (version text PRIMARY KEY, name text, statements text[]);
GRANT USAGE ON SCHEMA supabase_migrations TO postgres;
GRANT ALL ON supabase_migrations.schema_migrations TO postgres;
GRANT ALL ON SCHEMA public TO postgres;
GRANT USAGE ON SCHEMA smarter_private TO service_role;
INSERT INTO supabase_migrations.schema_migrations VALUES ('20261001000000', 'an_earlier_migration', ARRAY['SELECT 1;']);
SET ROLE postgres;
CREATE TABLE public.tournaments (id uuid PRIMARY KEY DEFAULT gen_random_uuid());
CREATE TABLE public.tables (id uuid PRIMARY KEY DEFAULT gen_random_uuid());
CREATE TABLE public.hand_history (id uuid PRIMARY KEY DEFAULT gen_random_uuid());
CREATE TABLE public.scratch_notes (id integer, gone integer);
CREATE TABLE public.ca_break_window_migration_overrides (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, txid bigint, reason text, session_role text,
  application_name text, first_command text, query_snippet text, created_at timestamptz DEFAULT now());
-- The break clock, stubbed: a session refuses itself by setting test.break_refusal.
CREATE FUNCTION public.fn_ca_break_window_refuses_migrations(p_at timestamptz) RETURNS text
  LANGUAGE sql STABLE AS $s$ SELECT nullif(current_setting('test.break_refusal', true), '') $s$;
CREATE FUNCTION public.fn_ca_stage_b_ledger_bootstrap_allowed(p_query text, p_app text, p_role text) RETURNS boolean
  LANGUAGE sql STABLE AS $s$ SELECT false $s$;
RESET ROLE;
"""

AFTER = r"""
SET ROLE postgres;
CREATE TABLE smarter_private.hand_submission_dispositions (table_id uuid, hand_number bigint);
CREATE FUNCTION smarter_private.fn_trg_noop() RETURNS trigger LANGUAGE plpgsql AS $t$ BEGIN RETURN NEW; END $t$;
RESET ROLE;
CREATE EVENT TRIGGER ca_break_window_refuses_ddl ON ddl_command_end EXECUTE FUNCTION public.fn_ca_break_window_ddl_guard();
CREATE EVENT TRIGGER ca_break_window_refuses_drops ON sql_drop EXECUTE FUNCTION public.fn_ca_break_window_ddl_guard();
"""

HSD = 'smarter_private.hand_submission_dispositions'
T = 'public.ca_manual_ddl_would_refuse'

# Each existing refusal, asked before and after the observer is installed.
REFUSALS = {
    'live table, before its lock (ddl_command_start)': "ALTER TABLE public.tournaments ADD COLUMN manual_added integer;",
    'live table, held lock backstop (ddl_command_end)':
        "DO $d$ BEGIN EXECUTE 'ALTER TABLE public.tour' || 'naments ADD COLUMN dyn integer'; END $d$;",
    'smarter_private table, before its lock': f"DROP TRIGGER IF EXISTS t ON {HSD};",
    'break window, a create (ddl_command_end)':
        "SET test.break_refusal = 'inside the test break';\nCREATE FUNCTION public.fn_break_probe() RETURNS int LANGUAGE sql AS 'SELECT 1';",
    'break window, a drop (sql_drop)':
        "SET test.break_refusal = 'inside the test break';\nDROP TABLE public.scratch_notes;",
}


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--pg-bin', type=Path, default=Path(os.environ.get('PG_BIN', '/usr/lib/postgresql/16/bin')))
    ap.add_argument('--out', type=Path, default=R / 'artifacts/manual-ddl-guard/manual-ddl-observed-evidence.json')
    a = ap.parse_args()
    pg = a.pg_bin
    if not (pg / 'initdb').exists():
        sys.exit(f'FAIL  no PostgreSQL at {pg}')
    observer = one('*_a_manual_ddl_is_observed_before_it_is_refused.sql')
    registry = one('*_a_manual_session_never_locks_smarter_private.sql')
    root = os.geteuid() == 0
    as_server = ['runuser', '-u', 'postgres', '--'] if root else []
    work = Path(tempfile.mkdtemp(prefix='manual-ddl-observed-'))
    if root:
        shutil.chown(work, 'postgres', 'postgres')
    data = work / 'data'
    s = socket.socket(); s.bind(('127.0.0.1', 0)); port = s.getsockname()[1]; s.close()
    env = {k: v for k, v in os.environ.items() if not k.startswith('PG')}
    env.update(PGHOST='127.0.0.1', PGPORT=str(port), PGDATABASE='postgres', PGSSLMODE='disable')
    cases = {}
    sessions = []

    def run(cmd, **kw):
        return subprocess.run([str(c) for c in cmd], text=True, capture_output=True, env=env, timeout=120, **kw)

    def psql(sql, user='postgres', app='Supavisor'):
        f = work / f'q{len(cases)}-{time.monotonic_ns()}.sql'
        f.write_text(sql)
        if root:
            shutil.chown(f, 'postgres', 'postgres')
        e = dict(env, PGUSER=user, PGAPPNAME=app)
        x = subprocess.run([str(pg / 'psql'), '-XAtq', '-v', 'ON_ERROR_STOP=1', '-f', str(f)],
                           text=True, capture_output=True, env=e, timeout=120)
        return x.returncode, x.stdout.strip(), x.stderr.strip()

    def su(sql):
        code, out, err = psql(sql, user='supabase_admin', app='fixture')
        assert code == 0, err
        return out

    def check(name, ok, detail):
        cases[name] = {'ok': bool(ok), 'detail': detail}
        print(('ok    ' if ok else 'FAIL  ') + name + ('' if ok else f'  {detail}'))

    def rows():
        return int(su(f'SELECT count(*) FROM {T}'))

    def last(n=1):
        return su(f"SELECT string_agg(r, ' ; ' ORDER BY id) FROM (SELECT id, verdict || '|' || coalesce(command_tag, '') || '|' || "
                  f"coalesce(application_name, '') || '|' || coalesce(session_role, '') || '|' || coalesce(object_identities::text, '') || '|' || "
                  f"coalesce(schema_names::text, '') AS r FROM {T} ORDER BY id DESC LIMIT {n}) x")

    def observed(name, sql, expect_rows, user='postgres', app='Supavisor', proof=None):
        before = rows()
        code, out, err = psql(sql, user=user, app=app)
        after = rows()
        applied = proof is None or su(proof) == 't'
        check(name, code == 0 and applied and after - before == expect_rows,
              {'exit': code, 'applied': applied, 'new_rows': after - before, 'error': err[-400:],
               'rows': last(expect_rows) if expect_rows else None})
        return after - before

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

    def refusals():
        out = {}
        for k, q in REFUSALS.items():
            code, _, err = psql(q)
            # psql prefixes each error with its own script path and line; the server's words follow.
            out[k] = {'exit': code, 'error': re.sub(r'^psql:[^\n]*?:[0-9]+: ', '', err, flags=re.M)}
        return out

    try:
        x = run(as_server + [pg / 'initdb', '-D', data, '-U', 'supabase_admin', '-A', 'trust', '--no-locale', '-E', 'UTF8'])
        assert x.returncode == 0, x.stderr
        with open(data / 'postgresql.conf', 'a') as conf:
            conf.write(f"\nlisten_addresses='127.0.0.1'\nport={port}\nunix_socket_directories=''\nshared_buffers='16MB'\n")
        x = run(as_server + [pg / 'pg_ctl', '-D', data, '-l', work / 'server.log', '-w', 'start'])
        assert x.returncode == 0, x.stderr + x.stdout
        version = su('SHOW server_version')
        su(FIXTURE)
        su(cut(GOVERNS_SOURCE, 'CREATE OR REPLACE FUNCTION public.fn_ca_break_window_governs(', '$fn$'))
        su(cut(BREAK_GUARD_SOURCE, 'CREATE OR REPLACE FUNCTION public.fn_ca_break_window_ddl_guard()', '$function$'))
        su(GUARD.read_text())
        su(AFTER)
        su(registry.read_text())
        check('the guards beside it are production\'s own: break-window guard body and applier claim reader match the live md5',
              su("SELECT md5(prosrc) FROM pg_proc WHERE oid='public.fn_ca_break_window_ddl_guard()'::regprocedure") == BREAK_GUARD_PROSRC_MD5
              and su("SELECT md5(pg_get_functiondef('smarter_private.fn_ca_migration_applier_claimed()'::regprocedure))") == CLAIMED_DEF_MD5,
              'md5 pins')

        before = refusals()
        check('every existing guard refuses before the observer exists',
              all(v['exit'] != 0 for v in before.values())
              and 'live-table DDL refused: ALTER TABLE names public.tournaments' in before['live table, before its lock (ddl_command_start)']['error']
              and 'left this session holding AccessExclusiveLock on public.tournaments' in before['live table, held lock backstop (ddl_command_end)']['error']
              and f'live-table DDL refused: DROP TRIGGER names {HSD}' in before['smarter_private table, before its lock']['error']
              and 'migration refused: inside the test break' in before['break window, a create (ddl_command_end)']['error']
              and 'migration refused: inside the test break' in before['break window, a drop (sql_drop)']['error'],
              before)

        su(observer.read_text())
        check('the migration installs exactly as written: table, two enabled event triggers, the summary reader',
              su(f"SELECT to_regclass('{T}') IS NOT NULL") == 't'
              and su("SELECT count(*) FROM pg_event_trigger WHERE evtname IN ('ca_manual_ddl_observed','ca_manual_ddl_observed_drops') AND evtenabled='O'") == '2'
              and su("SELECT to_regprocedure('smarter_private.fn_ca_manual_ddl_would_refuse_summary(interval)') IS NOT NULL") == 't'
              and rows() == 0, 'installed, no rows')
        order = su("SELECT string_agg(evtname, ',' ORDER BY evtname) FROM pg_event_trigger WHERE evtevent='ddl_command_end' AND evtname LIKE 'ca_%'")
        check('it fires after the live-table backstop and the break-window guard on ddl_command_end (name order)',
              order == 'ca_break_window_refuses_ddl,ca_live_tables_refuse_manual_ddl_held,ca_manual_ddl_observed', order)

        after = refusals()
        check('every existing refusal is byte-identical with the observer present', after == before,
              {k: (before[k]['error'][-200:], after[k]['error'][-200:]) for k in before if before[k] != after[k]})
        check('a refused DDL leaves no observation (its transaction rolled back)', rows() == 0, last(3))

        # Recorded, and applied.
        observed('a manual CREATE FUNCTION by postgres through Supavisor is recorded once and succeeds',
                 "CREATE FUNCTION public.fn_manual_one() RETURNS int LANGUAGE sql AS 'SELECT 1';", 1,
                 proof="SELECT to_regprocedure('public.fn_manual_one()') IS NOT NULL")
        detail = su(f"SELECT session_role || '|' || application_name || '|' || (pid > 0) || '|' || (backend_start IS NOT NULL) || '|' || "
                    f"(txid > 0) || '|' || command_tag || '|' || object_identities::text || '|' || schema_names::text || '|' || "
                    f"statement_start || '|' || claimed || '|' || verdict FROM {T} ORDER BY id DESC LIMIT 1")
        check('the row names role, application, pid, backend start, txid, tag, objects, schemas and statement start',
              detail == "postgres|Supavisor|true|true|true|CREATE FUNCTION|{public.fn_manual_one()}|{public}|"
                        "CREATE FUNCTION public.fn_manual_one() RETURNS int LANGUAGE sql AS 'SELECT 1';|false|would_refuse", detail)
        observed('a manual CREATE TABLE through the management API is recorded once and succeeds',
                 'CREATE TABLE public.manual_notes (id integer, gone integer);', 1, app='mgmt-api',
                 proof="SELECT to_regclass('public.manual_notes') IS NOT NULL")
        observed('ALTER TABLE ... DROP COLUMN is recorded once (by the end trigger, not twice) and succeeds',
                 'ALTER TABLE public.manual_notes DROP COLUMN gone;', 1, app='mgmt-api',
                 proof="SELECT count(*) = 0 FROM pg_attribute WHERE attrelid = 'public.manual_notes'::regclass AND attname = 'gone' AND NOT attisdropped")
        observed('a manual DROP TABLE is recorded once (by the drop trigger) and succeeds',
                 'DROP TABLE public.manual_notes;', 1, app='mgmt-api', proof="SELECT to_regclass('public.manual_notes') IS NULL")
        check('the DROP row is the drop trigger\'s', last(1) == 'would_refuse|DROP TABLE|mgmt-api|postgres|{public.manual_notes}|{public}', last(1))
        observed('a postgres member login is governed too: recorded and succeeds',
                 "CREATE FUNCTION public.fn_member_one() RETURNS int LANGUAGE sql AS 'SELECT 1';", 1, user='ops_member', app='antigravity-sql-push',
                 proof="SELECT to_regprocedure('public.fn_member_one()') IS NOT NULL")
        observed('a manual DDL in smarter_private that no guard refuses is recorded and succeeds',
                 'CREATE TABLE smarter_private.manual_private_notes (id integer);', 1,
                 proof="SELECT to_regclass('smarter_private.manual_private_notes') IS NOT NULL")

        # Not recorded.
        observed('a temporary table, its index and its drop are not recorded, and succeed',
                 'CREATE TEMP TABLE scratch (id integer);\nCREATE INDEX ON scratch (id);\nDROP TABLE scratch;', 0)
        observed('GRANT and REVOKE are not recorded, and succeed',
                 'GRANT SELECT ON public.scratch_notes TO service_role;\nREVOKE SELECT ON public.scratch_notes FROM service_role;', 0)
        observed('pg_cron is not recorded, and succeeds',
                 "CREATE FUNCTION public.fn_cron_one() RETURNS int LANGUAGE sql AS 'SELECT 1';\nDROP FUNCTION public.fn_cron_one();", 0, app='pg_cron')
        observed('a superuser is not recorded, and succeeds',
                 "CREATE FUNCTION public.fn_super_one() RETURNS int LANGUAGE sql AS 'SELECT 1';\nDROP FUNCTION public.fn_super_one();", 0,
                 user='supabase_admin', app='psql')
        src = ("-- Fixture: the applier creates and drops a function.\nBEGIN;\nSET LOCAL lock_timeout = '3s';\n"
               "CREATE FUNCTION public.fn_applier_one() RETURNS int LANGUAGE sql AS 'SELECT 1';\n"
               "CREATE TABLE public.applier_notes (id integer);\nDROP TABLE public.applier_notes;\nCOMMIT;\n")
        observed('the claimed migration applier\'s bound transaction is not recorded, and installs',
                 applier_tx('20991231000300', 'a_fixture_the_applier_installs', src), 0, app='apply-recorded-migration',
                 proof="SELECT to_regprocedure('public.fn_applier_one()') IS NOT NULL")
        observed('a session that only SETs the claim marker without the claim is still recorded',
                 "BEGIN;\nSET LOCAL ca.migration_applier_claim = '00000000-0000-4000-8000-000000000000';\n"
                 "CREATE FUNCTION public.fn_forged_claim() RETURNS int LANGUAGE sql AS 'SELECT 1';\nCOMMIT;", 1,
                 proof="SELECT to_regprocedure('public.fn_forged_claim()') IS NOT NULL")

        # The 60 s growth bound.
        observed('the same pid repeating the same DDL within 60 s is recorded once',
                 "CREATE OR REPLACE FUNCTION public.fn_repeat() RETURNS int LANGUAGE sql AS 'SELECT 1';\n"
                 "CREATE OR REPLACE FUNCTION public.fn_repeat() RETURNS int LANGUAGE sql AS 'SELECT 2';\n"
                 "CREATE OR REPLACE FUNCTION public.fn_repeat() RETURNS int LANGUAGE sql AS 'SELECT 3';", 1,
                 proof="SELECT prosrc = 'SELECT 3' FROM pg_proc WHERE oid = 'public.fn_repeat()'::regprocedure")
        observed('a second pid sending the same DDL is recorded',
                 "CREATE OR REPLACE FUNCTION public.fn_repeat() RETURNS int LANGUAGE sql AS 'SELECT 4';", 1)
        e = dict(env, PGUSER='postgres', PGAPPNAME='Supavisor-held')
        held = subprocess.Popen([str(pg / 'psql'), '-XAtq'], stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                                stderr=subprocess.PIPE, text=True, env=e)
        sessions.append(held)

        def send(sql, want):
            held.stdin.write(sql + '\n'); held.stdin.flush()
            for _ in range(100):
                if int(su(f"SELECT count(*) FROM {T} WHERE application_name='Supavisor-held'")) >= want and \
                   su("SELECT count(*) FROM pg_stat_activity WHERE application_name='Supavisor-held' AND state='idle'") == '1':
                    break
                time.sleep(0.1)
            time.sleep(0.3)
            return int(su(f"SELECT count(*) FROM {T} WHERE application_name='Supavisor-held'"))

        n1 = send("CREATE OR REPLACE FUNCTION public.fn_held() RETURNS int LANGUAGE sql AS 'SELECT 1';", 1)
        n2 = send("CREATE OR REPLACE FUNCTION public.fn_held() RETURNS int LANGUAGE sql AS 'SELECT 2';", 2)
        su(f"UPDATE {T} SET observed_at = observed_at - interval '61 seconds' WHERE application_name='Supavisor-held'")
        n3 = send("CREATE OR REPLACE FUNCTION public.fn_held() RETURNS int LANGUAGE sql AS 'SELECT 3';", 2)
        check('one held session: recorded, deduplicated inside 60 s, recorded again past 60 s', (n1, n2, n3) == (1, 1, 2), (n1, n2, n3))
        held.stdin.write('\\q\n'); held.stdin.flush(); held.wait(10)

        # An induced internal error never aborts the DDL.
        su(f"ALTER TABLE {T} ADD CONSTRAINT induced_error CHECK (verdict <> 'would_refuse') NOT VALID")
        observed('an induced internal error does not abort the DDL: it is recorded as could_not_tell',
                 "CREATE FUNCTION public.fn_induced_one() RETURNS int LANGUAGE sql AS 'SELECT 1';", 1,
                 proof="SELECT to_regprocedure('public.fn_induced_one()') IS NOT NULL")
        check('the induced row is could_not_tell with what was known', last(1).startswith('could_not_tell|CREATE FUNCTION|Supavisor|postgres|{public.fn_induced_one()}'), last(1))
        observed('an induced internal error on a DROP does not abort it either: could_not_tell',
                 'DROP FUNCTION public.fn_induced_one();', 1, proof="SELECT to_regprocedure('public.fn_induced_one()') IS NULL")
        su(f"ALTER TABLE {T} DROP CONSTRAINT induced_error; ALTER TABLE {T} ADD CONSTRAINT induced_error CHECK (false) NOT VALID")
        observed('when even the could_not_tell insert fails, the DDL still succeeds and nothing is recorded',
                 "CREATE FUNCTION public.fn_induced_two() RETURNS int LANGUAGE sql AS 'SELECT 1';\nDROP TABLE public.scratch_notes;", 0,
                 proof="SELECT to_regprocedure('public.fn_induced_two()') IS NOT NULL AND to_regclass('public.scratch_notes') IS NULL")
        su(f"ALTER TABLE {T} DROP CONSTRAINT induced_error")
        su('REVOKE EXECUTE ON FUNCTION public.fn_ca_break_window_governs(text, text) FROM PUBLIC')
        su('ALTER FUNCTION public.fn_ca_break_window_governs(text, text) RENAME TO fn_ca_break_window_governs_moved')
        code, _, err = psql("CREATE FUNCTION public.fn_induced_three() RETURNS int LANGUAGE sql AS 'SELECT 1';")
        su('ALTER FUNCTION public.fn_ca_break_window_governs_moved(text, text) RENAME TO fn_ca_break_window_governs')
        # The break-window guard is fail-open on its own missing helper (its own rule); the observer must not add a refusal.
        check('a missing helper the observer calls does not abort the DDL', code == 0, err[-300:])

        # The reader and privileges.
        summary = su("SET ROLE service_role; SELECT string_agg(application_name || '/' || schema_name || '/' || verdict || '=' || observed, ',' "
                     "ORDER BY application_name, schema_name, verdict) FROM smarter_private.fn_ca_manual_ddl_would_refuse_summary('1 hour')")
        check('the summary counts each application and schema (service_role can read it)',
              'mgmt-api/public/would_refuse=3' in summary and 'Supavisor/public/could_not_tell=2' in summary
              and 'Supavisor/smarter_private/would_refuse=1' in summary and 'antigravity-sql-push/public/would_refuse=1' in summary, summary)
        denied = [psql(f'SET ROLE {r}; SELECT count(*) FROM {T};', user='supabase_admin', app='fixture')[0] != 0 for r in ('anon', 'authenticated')]
        check('anon and authenticated cannot read the observations', all(denied), denied)
    finally:
        for p in sessions:
            try:
                p.kill()
            except OSError:
                pass
        run(as_server + [pg / 'pg_ctl', '-D', data, '-m', 'immediate', 'stop'])

    a.out.parent.mkdir(parents=True, exist_ok=True)
    a.out.write_text(json.dumps({'postgres': locals().get('version'), 'cases': cases}, indent=2) + '\n')
    failed = [k for k, v in cases.items() if not v['ok']]
    if failed or not cases:
        print(f'FAIL  {len(failed)} of {len(cases)} assertions failed')
        sys.exit(1)
    print(f'PASS  every manual-DDL observer assertion held ({len(cases)} assertions)')


if __name__ == '__main__':
    main()
