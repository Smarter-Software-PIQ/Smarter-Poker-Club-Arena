#!/usr/bin/env python3
"""Two batches of hand numbers never deadlock (alert row 463447, 2026-12-24).

Runs fn_f06_allocate_hand_numbers_batch under real concurrency in a throwaway
PostgreSQL cluster, never a shared or production database, with the single
allocator it calls, both exactly as the latest migration writes them. Beside
the batches, single asks put the floor ABOVE the sequence, so the setval path
runs while batches are open.

  replaced  - the 20261223151500 body. It MUST deadlock, or this proves nothing.
  installed - the latest body. No call may fail, no number may be issued twice,
              and every batch must rise from at or above its floor.

Exit 0 holds, 1 does not hold, 3 could not run.
Usage: PG_BIN=/usr/lib/postgresql/17/bin test-hand-number-batch-lock-postgres.py
"""
import os
import re
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
MIGRATIONS = ROOT / "supabase" / "migrations"
REPLACED = "20261223151500_primetime_batch_doors_f06_fusion_triggers_and_rule_holds.sql"
PG_BIN = Path(os.environ.get("PG_BIN", "/usr/lib/postgresql/17/bin"))
CLIENTS, BATCHES, SINGLES = 16, 60, 60
START = 14800000
# Raising the floor runs ALTER SEQUENCE, which writes the sequence to a new file.
# An unlocked read of it at that instant is refused by PostgreSQL, before any
# number is taken. The singles here raise the floor dozens of times a second to
# exercise that path; production raised none of these in the 24 hours read on
# 2026-12-24. It ends that client, so it is counted apart, never hidden.
REWRITTEN = "ERROR:  could not read blocks 0..0 in file"


def definition(sql, name):
    found = re.search(
        r"CREATE (?:OR REPLACE )?FUNCTION " + re.escape(name)
        + r"\(.*?AS (\$[a-z_]*\$).*?\1;", sql, re.S)
    return found.group(0) if found else None


def latest(name):
    for path in sorted(MIGRATIONS.glob("*.sql"), reverse=True):
        body = definition(path.read_text(), name)
        if body:
            return body.replace("CREATE FUNCTION", "CREATE OR REPLACE FUNCTION", 1)
    raise SystemExit(f"no migration defines {name}")


def main():
    if not (PG_BIN / "initdb").exists() or not (PG_BIN / "pgbench").exists():
        print(f"COULD NOT TELL: initdb or pgbench is missing from {PG_BIN}")
        return 3
    home = Path(tempfile.mkdtemp(prefix="hand-number-batch."))
    env = {**os.environ, "LC_ALL": "C", "LANG": "C"}
    link = ["-h", str(home), "-p", "5432", "-U", "postgres"]

    def psql(sql):
        return subprocess.run(
            [PG_BIN / "psql", "-XqAt", "-F", " ", "-v", "ON_ERROR_STOP=1", *link, "postgres"],
            input=sql, text=True, capture_output=True, check=True, env=env).stdout.strip()

    try:
        subprocess.run([PG_BIN / "initdb", "-D", home / "data", "-U", "postgres", "-A", "trust",
                        "--no-locale", "-E", "UTF8"], check=True, capture_output=True, env=env)
        subprocess.run([PG_BIN / "pg_ctl", "-D", home / "data", "-l", home / "log", "-w", "-o",
                        f"-k {home} -c listen_addresses='' -c max_connections=100 -c fsync=off "
                        "-c deadlock_timeout=50ms", "start"], check=True, capture_output=True, env=env)
        psql("CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;"
             "CREATE SCHEMA smarter_private;"
             "CREATE FUNCTION public.fn_caller_is_engine() RETURNS boolean LANGUAGE sql AS 'SELECT true';"
             + latest("smarter_private.f06_allocate_number_above"))
        batch = "public.fn_f06_allocate_hand_numbers_batch"
        # A short hold before COMMIT stands in for the commit flush.
        (home / "batch.sql").write_text(
            "BEGIN;\nINSERT INTO issued SELECT 1000000, " + batch + "(1000000, 32);\n"
            "SELECT pg_sleep(0.002);\nCOMMIT;\n")
        (home / "single.sql").write_text(
            # ALTER SEQUENCE rewrites the sequence, so a read beside it can find no row for an instant.
            f"BEGIN;\nSELECT COALESCE((SELECT last_value FROM global_hand_number_seq), {START}) + 5 AS fl \\gset\n"
            "INSERT INTO issued SELECT :fl, ARRAY[smarter_private.f06_allocate_number_above(:fl)];\n"
            "COMMIT;\n")

        def run(body):
            psql("DROP TABLE IF EXISTS issued; DROP SEQUENCE IF EXISTS global_hand_number_seq;"
                 f"CREATE SEQUENCE global_hand_number_seq START {START} CACHE 1 NO CYCLE;"
                 "CREATE TABLE issued(fl bigint, n bigint[]);" + body)
            before = int(psql("SELECT deadlocks FROM pg_stat_database WHERE datname='postgres'"))
            jobs = [subprocess.Popen(
                [PG_BIN / "pgbench", "-n", "-c", str(clients), "-j", "4", "-t", str(count),
                 "-f", home / script, *link, "postgres"],
                stdout=subprocess.DEVNULL, stderr=subprocess.PIPE, text=True, env=env)
                for clients, count, script in
                ((CLIENTS, BATCHES, "batch.sql"), (2, SINGLES, "single.sql"))]
            errors = "".join(job.communicate(timeout=100)[1] for job in jobs)
            deadlocks = int(psql("SELECT pg_stat_force_next_flush(); SELECT deadlocks FROM "
                                 "pg_stat_database WHERE datname='postgres'").split()[-1]) - before
            rows, twice, wrong, jumps = map(int, psql(
                "SELECT count(*), (SELECT count(*) - count(DISTINCT v) FROM issued, unnest(n) v),"
                "count(*) FILTER (WHERE n[1] < fl OR n <> (SELECT array_agg(DISTINCT v ORDER BY v)"
                " FROM unnest(n) v)), count(*) FILTER (WHERE cardinality(n) = 1 AND n[1] = fl)"
                " FROM issued").split())
            return dict(calls=rows, deadlocks=max(deadlocks, errors.count("deadlock detected")),
                        errors=errors.count("ERROR:") - errors.count(REWRITTEN), rewritten=errors.count(REWRITTEN), twice=twice, wrong=wrong, setvals=jumps)

        replaced = run(definition((MIGRATIONS / REPLACED).read_text(), batch))
        installed = run(latest(batch))
        print("replaced ", replaced)
        print("installed", installed)
        problems = []
        if not replaced["deadlocks"]:
            problems.append("the replaced body did not deadlock, so this proves nothing")
        short = installed["calls"] != CLIENTS * BATCHES + 2 * SINGLES
        if installed["errors"] or (short and not installed["rewritten"]) or installed["calls"] < CLIENTS * BATCHES // 2:
            problems.append(f"a call failed under the installed body: {installed}")
        if installed["deadlocks"] or installed["twice"] or installed["wrong"]:
            problems.append("the installed body deadlocked, repeated a number or broke its floor")
        if not installed["setvals"]:
            problems.append("no single ask reached the setval path, so it was not tested")
        for problem in problems:
            print("FAIL:", problem)
        if not problems:
            print("HOLDS")
        return 1 if problems else 0
    finally:
        subprocess.run([PG_BIN / "pg_ctl", "-D", home / "data", "-m", "immediate", "stop"],
                       capture_output=True, env=env)
        shutil.rmtree(home, ignore_errors=True)


if __name__ == "__main__":
    sys.exit(main())
