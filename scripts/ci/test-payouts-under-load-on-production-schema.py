#!/usr/bin/env python3
"""PAYOUTS UNDER LOAD, ON PRODUCTION'S OWN SCHEMA (2026-12-31).

What test-money-load-on-production-schema.py leaves out: Lightning hands, spins,
jackpots and the Monday rakeback, each paid by production's own functions and
triggers. Every payout is asked for by several connections at once and again
later, while sessions are killed part-way. Then:

  * no chip is made or lost, nobody is paid twice, every repeat gets the first
    answer (payout-load/payouts.mjs; for the rakeback, payout-load/rakeback.mjs
    compares the stormed week with the same week paid quietly in a second copy);
  * one error at a time is planted in the finished world, and at least one
    scheduled money check must report it (payout-load/checks.mjs, plants.mjs).

The schema is the capture test-cancel-chain-on-production-schema.py restores
(artifact window-rehearsal-schema, no rows). Nothing here reaches production.

What is not real: the people, clubs and prices; the Supabase schemas, which are
that harness's stand-ins; the clock, which is moved the way the rakeback runner's
fixture moves it; a spin's hands (the first seat wins) and a Lightning hand's
matching and cards (payout-load/seed-*.sql deal it as rows).

EXIT 0 passed, 1 a check failed, 2 the load could not run, 3 could not tell.
"""
import argparse
import importlib.util
import json
import os
import subprocess
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
LOAD = HERE / "payout-load"
RUNNER = HERE / "fixtures/rakeback-cascade-real-runner"
CHECKS = next((HERE.parents[1] / "supabase/migrations").glob("*_every_payout_is_checked_against_what_was_owed.sql"))
spec = importlib.util.spec_from_file_location("production_schema", HERE / "test-cancel-chain-on-production-schema.py")
schema = importlib.util.module_from_spec(spec)
spec.loader.exec_module(schema)
PATHS = ["lightning", "spins", "jackpots", "rakeback"]
ACTIVITY_CLOCK = r"""
DO $v$BEGIN EXECUTE 'CREATE OR REPLACE VIEW pg_catalog.pg_stat_activity AS '||regexp_replace(pg_get_viewdef('pg_catalog.pg_stat_activity'::regclass),
 '\ms\.xact_start\M','(s.xact_start+pg_catalog.rf_offset()) AS xact_start');END$v$;"""


class World:
    def __init__(self, pg, node):
        self.pg, self.node = pg, node

    def sql(self, db, *parts, variables=None):
        path = self.pg.work / f"{db}.sql"
        path.write_text("\n".join(p.read_text() if isinstance(p, Path) else p for p in parts))
        os.chmod(path, 0o644)
        return self.pg.psql(db, file=path, variables=variables)

    def create(self, db, template="prod_template"):
        self.pg.psql("postgres", f"CREATE DATABASE {db} TEMPLATE {template}")
        self.pg.psql("postgres", f"ALTER DATABASE {db} SET TimeZone='UTC'")

    def clock(self, db, offset):
        self.pg.psql(db, f"DO $$BEGIN EXECUTE format('ALTER DATABASE {db} SET rf.clock_offset=%L',{offset});END$$")

    def base(self, db):
        self.create(db)
        schema.load_reference(self.pg, db)
        self.sql(db, "SET allow_system_table_mods=on;", RUNNER / "clock.sql", ACTIVITY_CLOCK)

    def ready_for_checks(self, db):
        self.sql(db, LOAD / "seed-checks.sql")
        if self.pg.psql(db, "SELECT to_regprocedure('public.fn_ca_jackpot_payout_check(integer)') IS NULL").stdout.strip() == "t":
            self.sql(db, CHECKS)  # the capture is older than this migration

    def run(self, script, db, *extra):
        return subprocess.run(["node", str(LOAD / script), "--host", str(self.pg.work), "--port", str(self.pg.port),
                               "--db", db, "--pg", self.node, *map(str, extra)]).returncode


def simple(world, path, args):
    world.base(path)
    world.sql(path, HERE / "money-load/seed.sql", variables={"players": max(60, args.units + 1), "tables": 8})
    world.sql(path, LOAD / f"seed-{path}.sql")
    world.ready_for_checks(path)
    code = world.run("payouts.mjs", path, "--path", path, "--units", args.units, "--connections", args.connections,
                     "--kill-ms", args.kill_ms)
    world.clock(path, "'1800 seconds'")  # past every check's grace, inside every window
    return code or world.run("checks.mjs", path, "--path", path)


def rakeback(world, args):
    at = "(extract(epoch FROM ('{}'::timestamptz-pg_catalog.rf_real_clock()))::numeric(20,3))::text||' seconds'"
    config = json.loads((RUNNER / "production-config.json").read_text())
    rows = lambda table, values: (f"INSERT INTO {table} SELECT * FROM jsonb_populate_recordset(NULL::{table},"
                                  f"$cfg${json.dumps(values)}$cfg$::jsonb) ON CONFLICT DO NOTHING;")
    world.base("rakeback")
    world.sql("rakeback", "SET session_replication_role=replica;",
              rows("public.ca_ledger_invariant_store_mode", config["store_mode"]),
              rows("smarter_private.weekly_payout_phase_configuration", config["phase_cfg"]),
              rows("smarter_private.weekly_payout_rounds_config", config["rounds_cfg"]),
              rows("public.union_pnl_inventory_capture", [config["pnl_capture"]]))
    world.sql("rakeback", RUNNER / "scenario.sql")
    world.ready_for_checks("rakeback")
    world.clock("rakeback", at.format("2026-11-01 12:00+00"))
    world.sql("rakeback", LOAD / "seed-rakeback-people.sql")
    world.clock("rakeback", at.format("2026-11-16 08:00:10+00"))
    world.sql("rakeback", LOAD / "seed-rakeback-hands.sql")
    world.create("rakeback_quiet", "rakeback")
    code = world.run("rakeback.mjs", "rakeback", "--quiet", "rakeback_quiet", "--kill-ms", args.kill_ms)
    return code or world.run("checks.mjs", "rakeback", "--path", "rakeback")


def main() -> int:
    p = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    p.add_argument("--dump", type=Path, required=True, help="production schema.dump (window-rehearsal-schema)")
    p.add_argument("--pg-bin", type=Path, default=Path("/usr/lib/postgresql/17/bin"))
    p.add_argument("--pg-module", default="pg", help="the node pg module: a package name or a path to its index.js")
    p.add_argument("--port", type=int, default=55475)
    p.add_argument("--path", action="append", choices=PATHS, help="one path only (repeatable; default all four)")
    p.add_argument("--units", type=int, default=24, help="hands, spins or jackpots to pay")
    p.add_argument("--connections", type=int, default=20)
    p.add_argument("--kill-ms", type=int, default=60)
    args = p.parse_args()
    if not args.dump.is_file():
        print(f"COULD NOT TELL: {args.dump} is not a readable schema archive", file=sys.stderr)
        return 3
    os.environ["LC_ALL"] = "C"  # without a locale the server refuses to start on a Mac
    pg = schema.Pg(args.pg_bin, args.port, Path("/tmp") / f"payout-load-{args.port}")
    try:
        pg.start()
        schema.restore(pg, args.dump, args.pg_bin)
        world = World(pg, args.pg_module)
        return max(rakeback(world, args) if path == "rakeback" else simple(world, path, args) for path in args.path or PATHS)
    except schema.CouldNotTell as e:
        print(f"COULD NOT TELL: {e}", file=sys.stderr)
        return 3
    finally:
        pg.stop()
        schema.shutil.rmtree(pg.work, ignore_errors=True)


if __name__ == "__main__":
    sys.exit(main())
