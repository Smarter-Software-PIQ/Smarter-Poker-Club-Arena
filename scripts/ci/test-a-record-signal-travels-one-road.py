#!/usr/bin/env python3
"""A changed record is announced once, by NOTIFY, and never stored inside a hand save.

The dispatcher is the one 20261019152515 installed. Before 20261227192352 a
signal is a NOTIFY and a stored row; after it, the NOTIFY alone. A road that is
not ready refuses the change and leaves both on.
"""
import os
import pathlib
import shutil
import socket
import subprocess
import tempfile

ROOT = pathlib.Path(__file__).resolve().parents[2]
MIG = ROOT / "supabase" / "migrations"
BRIDGE = (MIG / "20261019152515_private_record_notifies_the_existing_engine_transport.sql").read_text()
TARGET = MIG / "20261227192352_a_record_signal_travels_one_road.sql"
DISPATCH = BRIDGE[
    BRIDGE.index("CREATE FUNCTION public.fn_dispatch_private_record_signal") : BRIDGE.index(
        "REVOKE ALL ON FUNCTION public.fn_dispatch_private_record_signal"
    )
]
READY = BRIDGE[
    BRIDGE.index("CREATE FUNCTION public.fn_private_record_transport_ready") : BRIDGE.index(
        "REVOKE ALL ON FUNCTION public.fn_private_record_transport_ready"
    )
]
ID = "11111111-0000-4000-8000-000000000000"
SCHEMA = f"""
CREATE SCHEMA realtime;
CREATE TABLE stored(topic text);
CREATE FUNCTION realtime.send(payload jsonb, event text, topic text, private boolean) RETURNS void LANGUAGE sql AS
$$ INSERT INTO public.stored VALUES (topic) $$;
CREATE TABLE ca_private_record_transport_state(singleton boolean PRIMARY KEY, supabase_enabled boolean NOT NULL DEFAULT true,
  source_fingerprints jsonb);
{DISPATCH}
{READY}
CREATE FUNCTION a() RETURNS int LANGUAGE sql AS 'SELECT 1'; CREATE FUNCTION b() RETURNS int LANGUAGE sql AS 'SELECT 2';
CREATE FUNCTION c() RETURNS int LANGUAGE sql AS 'SELECT 3'; CREATE FUNCTION d() RETURNS int LANGUAGE sql AS 'SELECT 4';
"""
STATE = """
INSERT INTO ca_private_record_transport_state SELECT true, true, jsonb_object_agg(s, md5(pg_get_functiondef(s::regprocedure)))
  FROM unnest(ARRAY['public.fn_dispatch_private_record_signal(text,jsonb)','public.a()','public.b()','public.c()','public.d()']) s;
"""
HAND = f"""LISTEN ca_private_record_changes;
TRUNCATE stored;
BEGIN;
SELECT fn_dispatch_private_record_signal('member-record:{ID}:{ID}', '{{}}');
SELECT fn_dispatch_private_record_signal('club-roster:{ID}', '{{}}');
COMMIT;
SELECT 'stored=' || count(*) FROM stored;"""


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
    work = pathlib.Path(tempfile.mkdtemp(prefix="rs"))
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

    def hand():
        out = sql(HAND).stdout
        return out.count("Asynchronous notification"), int(out.split("stored=")[1].split()[0])

    try:
        run(binaries / "initdb", "-D", work / "d", "-U", "postgres", "-A", "trust", "--no-sync")
        run(binaries / "pg_ctl", "-D", work / "d", "-l", work / "log", "-w", "-o",
            f"-k {work} -p {port} -c listen_addresses= -c fsync=off", "start")
        sql(SCHEMA)
        sql(TARGET.read_text())  # a schema-only copy: nothing to turn, no error
        sql("INSERT INTO ca_private_record_transport_state VALUES (true, true, '{\"invented\": \"1\"}')")
        sql(TARGET.read_text())  # a copy filled with invented rows: the same
        sql("DELETE FROM ca_private_record_transport_state")
        sql(STATE)
        assert hand() == (2, 2), "before: both roads"
        sql("CREATE OR REPLACE FUNCTION a() RETURNS int LANGUAGE sql AS 'SELECT 9'")
        refused = sql(TARGET.read_text(), check=False)
        assert refused.returncode and "not ready" in refused.stderr, refused.stderr
        assert hand() == (2, 2), "a refusal leaves both roads on"
        sql("CREATE OR REPLACE FUNCTION a() RETURNS int LANGUAGE sql AS 'SELECT 1'")
        sql(TARGET.read_text())
        assert hand() == (2, 0), "after: announced, not stored"
        sql(TARGET.read_text())  # again: the same answer
        assert hand() == (2, 0)
        print("a-record-signal-travels-one-road-passed")
    finally:
        run(binaries / "pg_ctl", "-D", work / "d", "-m", "immediate", "stop", check=False)
        shutil.rmtree(work, ignore_errors=True)


main()
