#!/usr/bin/env python3
"""Native PostgreSQL proof of the promo engine (first deposit bonus, chip drops,
micro tasks, spotlights) on a throwaway cluster, never production. Runs
tests/sql/promo-engine.sql over the maintained fn_promo_disburse.

Usage: python3 -B scripts/ci/test-promo-engine.py --pg-bin /usr/lib/postgresql/17/bin
"""
import argparse
import os
import shutil
import subprocess
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
VERDICT = "PROMO ENGINE PROOF PASSED"


def only(pattern: str) -> Path:
    found = list((ROOT / "supabase/migrations").glob(pattern))
    if len(found) != 1:
        raise SystemExit(f"expected one migration for {pattern}, found {len(found)}")
    return found[0]


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--pg-bin", default=os.environ.get("PG_BIN", "/usr/lib/postgresql/17/bin"))
    pg = Path(parser.parse_args().pg_bin)
    work = Path(tempfile.mkdtemp(prefix="promo-engine-"))
    data = work / "d"
    try:
        subprocess.run([pg / "initdb", "-D", data, "-A", "trust", "-U", "postgres"], check=True, stdout=subprocess.DEVNULL)
        subprocess.run([pg / "pg_ctl", "-D", data, "-w", "-l", work / "log", "-o",
                        f"-p 5599 -k {work} -c listen_addresses=", "start"], check=True, stdout=subprocess.DEVNULL)
        run = subprocess.run(
            [pg / "psql", "-X", "-qAt", "-h", work, "-p", "5599", "-U", "postgres", "-d", "postgres", "-v", "ON_ERROR_STOP=1",
             "-v", f"transfer_file={only('20261213024000_*.sql')}", "-v", f"ready_file={only('20261222012853_*.sql')}",
             "-v", f"engine_file={only('*_promo_engine_and_first_deposit_bonus.sql')}", 
             "-v", f"host_file={only('*_first_deposit_bonus_is_turned_on_by_its_host.sql')}", "-f", ROOT / "tests/sql/promo-engine.sql"],
            capture_output=True, text=True)
        if run.returncode != 0 or not run.stdout.strip().endswith(VERDICT):
            raise SystemExit(f"promo engine proof FAILED\n{run.stderr[-4000:]}")
        print(VERDICT)
    finally:
        subprocess.run([pg / "pg_ctl", "-D", data, "-m", "immediate", "stop"], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        shutil.rmtree(work, ignore_errors=True)


if __name__ == "__main__":
    main()
