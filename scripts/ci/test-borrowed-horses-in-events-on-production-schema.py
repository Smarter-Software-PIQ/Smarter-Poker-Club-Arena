#!/usr/bin/env python3
"""BORROWED HORSES IN EVENTS, ON PRODUCTION'S OWN SCHEMA (2027-01-02).

A club outside a union borrows Horses for its Sit & Gos, Heads Up, Spins and
tournaments (migration 20270102073255). Nothing here is a stand-in for the money:
production's own functions and triggers register, charge, launch, pay, refund and
cancel, on the newest schema-only capture (artifact window-rehearsal-schema,
restored by test-cancel-chain-on-production-schema.py). Each case in
borrowed-horses-in-events/cases has its own copy of one seeded club.

What is not real: the people and the club (seed.sql), the hands (the winner is
written and the rest are out), and time, which seed.sql moves for a person's entry
and for a tournament's start. Nothing here reaches production.

Why it exists: on the first run of the first case the event could not be finished.
The fee book reads an entrant's membership as it stood when the entry was charged,
and a Horse that joined and paid in one transaction had none. No fixture of a few
tables would have said so.

EXIT 0 passed, 1 a case failed, 3 could not tell.
"""
import argparse
import importlib.util
import os
import shutil
import sys
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
HERE = Path(__file__).resolve().parent
CASES = HERE / "borrowed-horses-in-events"
MIGRATIONS = ROOT / "supabase/migrations"
# What the capture may not hold yet, in order, and how to tell.
NEEDED = [
    ("20270102062114", "to_regprocedure('smarter_private.club_horses_word_broken(uuid)')"),
    ("20270102063633", "to_regprocedure('public.fn_club_horse_record(uuid,integer)')"),
    ("20270102073255", "to_regprocedure('public.fn_club_horses_arrive_at_events(uuid[])')"),
    # A new body, not a new name: null while the old one is installed.
    ("20270102082624", "(SELECT 1 FROM pg_proc WHERE oid = to_regprocedure('public.fn_club_horse_record(uuid,integer)') AND prosrc LIKE '%t.total_rake%')"),
    ("20270102181104", "(SELECT 1 FROM pg_proc WHERE oid = to_regprocedure('public.fn_ca_short_event_notice(uuid)') AND prosrc LIKE '%waits for no fleet%')"),
]
spec = importlib.util.spec_from_file_location("production_schema", HERE / "test-cancel-chain-on-production-schema.py")
schema = importlib.util.module_from_spec(spec)
spec.loader.exec_module(schema)


def main() -> int:
    p = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    p.add_argument("--dump", type=Path, required=True, help="production schema.dump (window-rehearsal-schema)")
    p.add_argument("--pg-bin", type=Path, default=Path("/usr/lib/postgresql/17/bin"))
    p.add_argument("--port", type=int, default=55473)
    p.add_argument("--case", action="append", help="the start of a case's file name (repeatable; default every case)")
    args = p.parse_args()
    if not args.dump.is_file():
        print(f"COULD NOT TELL: {args.dump} is not a readable schema archive", file=sys.stderr)
        return 3
    os.environ["LC_ALL"] = "C"
    # The server's own user reads these files, wherever the checkout is.
    files = Path(tempfile.mkdtemp(prefix="horses-in-events-"))
    shutil.copytree(CASES, files / "cases-and-seed")
    shutil.copytree(HERE / "cancel-chain", files / "cancel-chain")
    for path in [files, *files.rglob("*")]:
        path.chmod(0o755 if path.is_dir() else 0o644)
    schema.HERE = files / "cancel-chain"
    here = files / "cases-and-seed"
    cases = [c for c in sorted((here / "cases").glob("*.sql")) if not args.case or c.name.startswith(tuple(args.case))]
    if not cases:
        print("COULD NOT TELL: no such case", file=sys.stderr)
        return 3
    pg = schema.Pg(args.pg_bin, args.port, Path("/tmp") / f"horses-in-events-{args.port}")
    try:
        pg.start()
        schema.restore(pg, args.dump, args.pg_bin)
        pg.psql("postgres", "CREATE DATABASE seeded TEMPLATE prod_template")
        for version, installed in NEEDED:
            if pg.psql("seeded", f"SELECT {installed} IS NULL").stdout.strip() == "t":
                staged = files / f"{version}.sql"
                shutil.copyfile(next(MIGRATIONS.glob(f"{version}_*.sql")), staged)
                staged.chmod(0o644)
                pg.psql("seeded", file=staged)
                print(f"installed {version}: the capture is older")
        schema.load_reference(pg, "seeded")
        pg.psql("seeded", file=here / "seed.sql")
        failed = 0
        for case in cases:
            pg.psql("postgres", "DROP DATABASE IF EXISTS one_case")
            pg.psql("postgres", "CREATE DATABASE one_case TEMPLATE seeded")
            r = pg.psql("one_case", file=case, check=False)
            failed += r.returncode != 0
            print(f"{'FAILED' if r.returncode else 'ok'}  {case.stem}")
            if r.returncode:
                print("\n".join(l for l in r.stderr.splitlines() if "signal failed" not in l)[-3000:], file=sys.stderr)
        print(f"{len(cases) - failed} of {len(cases)} cases passed")
        return 1 if failed else 0
    except (schema.CouldNotTell, RuntimeError) as e:
        print(f"COULD NOT TELL: {e}", file=sys.stderr)
        return 3
    finally:
        pg.stop()
        shutil.rmtree(files, ignore_errors=True)
        shutil.rmtree(pg.work, ignore_errors=True)


if __name__ == "__main__":
    sys.exit(main())
