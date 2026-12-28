#!/usr/bin/env python3
"""The API's connections are renewed at every hour of the day.

The body of 20261224043000 and the one that replaces it run in a throwaway
PostgreSQL at noon and at 21:00 Chicago. The clock is moved in the function
text, nothing else is changed.
"""
import os
import pathlib
import shutil
import socket
import subprocess
import sys
import tempfile

ROOT = pathlib.Path(__file__).resolve().parents[2]
MIG = ROOT / "supabase" / "migrations"
OLD = (MIG / "20261224043000_primetime_phase7_indexes_pool_addons_watch_alerts_and_crons.sql").read_text()
OLD = OLD[OLD.index("CREATE OR REPLACE FUNCTION smarter_private.fn_renew_postgrest_pool()") :]
OLD = OLD[: OLD.index("$function$;") + len("$function$;")]
TARGET = (MIG / "20261227194152_the_api_pool_is_renewed_in_prime_time_too.sql").read_text()
SCHEMA = """
CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
CREATE SCHEMA smarter_private;
CREATE TABLE smarter_private.postgrest_pool_renew_state(singleton boolean PRIMARY KEY DEFAULT true,
  last_reloaded_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now());
CREATE TABLE ca_ddl_events(occurred_at timestamptz, triggers_pgrst_reload boolean);
"""


def pg_bin():
    for c in (os.environ.get("PG_BIN"), os.environ.get("PG17_BINDIR"), "/opt/homebrew/opt/postgresql@17/bin",
              *(f"/usr/lib/postgresql/{v}/bin" for v in (17, 18, 16))):
        if c and all((pathlib.Path(c) / t).exists() for t in ("initdb", "pg_ctl", "psql")):
            return pathlib.Path(c)
    return None


def main():
    binaries = pg_bin()
    if binaries is None:
        print("SKIP: no PostgreSQL on this machine")
        return
    work = pathlib.Path(tempfile.mkdtemp(prefix="pr"))
    as_user = ["runuser", "-u", "postgres", "--"] if os.geteuid() == 0 else []
    if as_user:
        shutil.chown(work, "postgres")
    with socket.socket() as probe:
        probe.bind(("127.0.0.1", 0))
        port = probe.getsockname()[1]
    env = {**os.environ, "PGHOST": str(work), "PGPORT": str(port), "PGUSER": "postgres", "PGDATABASE": "postgres"}

    def run(*cmd, check=True):
        return subprocess.run([*as_user, *map(str, cmd)], env=env, text=True, capture_output=True, check=check, cwd="/")

    def sql(text, check=True):
        done = subprocess.run([*as_user, str(binaries / "psql"), "-XAtq", "-v", "ON_ERROR_STOP=1"], input=text, env=env,
                              text=True, capture_output=True, cwd="/")
        if check and done.returncode:
            raise AssertionError(done.stderr)
        return done

    def renew(body, clock, ddl=None):
        """Install `body` with its clock set, call it, and count the reloads PostgREST would hear."""
        assert body.count("clock_timestamp()") == 1
        sql(body.replace("clock_timestamp()", f"timestamptz '{clock}'"))
        event = f"INSERT INTO ca_ddl_events VALUES (timestamptz '{ddl}', true);" if ddl else ""
        out = sql("LISTEN pgrst; DELETE FROM smarter_private.postgrest_pool_renew_state; DELETE FROM ca_ddl_events;"
                  "INSERT INTO smarter_private.postgrest_pool_renew_state VALUES (true, '2026-12-26 12:00-06');"
                  f"{event} SELECT smarter_private.fn_renew_postgrest_pool();").stdout
        return out.count('Asynchronous notification "pgrst"')

    try:
        run(binaries / "initdb", "-D", work / "d", "-U", "postgres", "-A", "trust", "--no-sync")
        run(binaries / "pg_ctl", "-D", work / "d", "-l", work / "log", "-w", "-o",
            f"-k {work} -p {port} -c listen_addresses= -c fsync=off", "start")
        sql(SCHEMA)
        sql(OLD)
        if "--hash" in sys.argv:
            show = "SELECT md5(pg_get_functiondef('smarter_private.fn_renew_postgrest_pool()'::regprocedure));"
            print("before", sql(show).stdout.strip())
            start = TARGET.index("CREATE OR REPLACE FUNCTION")
            sql(TARGET[start : TARGET.index("$function$;", start) + len("$function$;")])
            print("after", sql(show).stdout.strip())
            return
        noon, evening = "2026-12-26 12:12-06", "2026-12-26 21:12-06"
        assert renew(OLD, noon) == 1 and renew(OLD, evening) == 0, "the fault: no renewal in prime time"
        sql(OLD)
        sql(TARGET)  # production's own body in, checked both ways by the file itself
        again = sql(TARGET, check=False)
        assert again.returncode and "not the version this file replaces" in again.stderr, again.stderr
        start = TARGET.index("CREATE OR REPLACE FUNCTION")
        new = TARGET[start : TARGET.index("$function$;", start) + len("$function$;")]
        assert renew(new, noon) == 1 and renew(new, evening) == 1, "renewed at every hour"
        assert renew(new, evening, ddl="2026-12-26 21:07-06") == 0, "a DDL reload five minutes ago already did it"
        assert renew(new, evening, ddl="2026-12-26 21:01-06") == 1
        print("the-api-pool-is-renewed-in-prime-time-passed")
    finally:
        run(binaries / "pg_ctl", "-D", work / "d", "-m", "immediate", "stop", check=False)
        shutil.rmtree(work, ignore_errors=True)


main()
