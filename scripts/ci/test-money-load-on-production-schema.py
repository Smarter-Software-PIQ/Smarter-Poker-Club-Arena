#!/usr/bin/env python3
"""MONEY UNDER LOAD, ON PRODUCTION'S OWN SCHEMA (2026-12-30).

Buy-ins, cash-outs, agent sends and claim backs, tournament entries and exits,
and whole cash hands (dealt, settled, their fees and jackpot drops banked) run
through production's own functions and triggers over many connections. Requests
are repeated at the same moment and long afterwards, sessions are killed in the
middle of their work, and some give up on a lock after 40 ms. Then every chip,
every balance against its journal, and every request against its one effect is
checked (money-load/load.mjs lists the checks).

The schema is the capture test-cancel-chain-on-production-schema.py restores
(artifact window-rehearsal-schema, no rows). Nothing here reaches production.

What is not real: people, clubs, tables and prices are synthetic; the Supabase
schemas (auth, realtime, cron, net) are that harness's stand-ins, so live
signals go nowhere; a hand's cards are fixed, and its stacks are computed by
money-load/seed.sql instead of the engine.

EXIT 0 passed, 1 a check failed, 2 the load could not run, 3 could not tell.
"""
import argparse
import importlib.util
import os
import subprocess
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
spec = importlib.util.spec_from_file_location("production_schema", HERE / "test-cancel-chain-on-production-schema.py")
schema = importlib.util.module_from_spec(spec)
spec.loader.exec_module(schema)


def main() -> int:
    p = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    p.add_argument("--dump", type=Path, required=True, help="production schema.dump (window-rehearsal-schema)")
    p.add_argument("--pg-bin", type=Path, default=Path("/usr/lib/postgresql/17/bin"))
    p.add_argument("--pg-module", default="pg", help="the node pg module: a package name or a path to its index.js")
    p.add_argument("--port", type=int, default=55473)
    p.add_argument("--players", type=int, default=60)
    p.add_argument("--tables", type=int, default=8)
    p.add_argument("--seconds", type=int, default=20)
    p.add_argument("--connections", type=int, default=20)
    p.add_argument("--kill-ms", type=int, default=250)
    p.add_argument("--plant-a-cent", action="store_true", help="slip one cent into a wallet: the run must fail")
    args = p.parse_args()
    if not args.dump.is_file():
        print(f"COULD NOT TELL: {args.dump} is not a readable schema archive", file=sys.stderr)
        return 3
    os.environ["LC_ALL"] = "C"  # without a locale the server refuses to start on a Mac
    pg = schema.Pg(args.pg_bin, args.port, Path("/tmp") / f"money-load-{args.port}")
    try:
        pg.start()
        schema.restore(pg, args.dump, args.pg_bin)
        pg.psql("postgres", "CREATE DATABASE money_load TEMPLATE prod_template")
        schema.load_reference(pg, "money_load")
        seed = pg.work / "seed.sql"
        seed.write_text((HERE / "money-load/seed.sql").read_text())
        os.chmod(seed, 0o644)
        pg.psql("money_load", file=seed, variables={"players": args.players, "tables": args.tables})
        command = ["node", str(HERE / "money-load/load.mjs"), "--host", str(pg.work), "--port", str(args.port),
                   "--db", "money_load", "--pg", args.pg_module, "--seconds", str(args.seconds),
                   "--connections", str(args.connections), "--kill-ms", str(args.kill_ms)]
        return subprocess.run(command + (["--plant-a-cent"] if args.plant_a_cent else [])).returncode
    except schema.CouldNotTell as e:
        print(f"COULD NOT TELL: {e}", file=sys.stderr)
        return 3
    finally:
        pg.stop()
        schema.shutil.rmtree(pg.work, ignore_errors=True)


if __name__ == "__main__":
    sys.exit(main())
