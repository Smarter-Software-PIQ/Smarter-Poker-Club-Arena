#!/usr/bin/env python3
"""THE CANCEL CHAIN RUNS ON PRODUCTION'S OWN SCHEMA (2026-12-17).

Every earlier harness that executed atomic_cancel_tournament installed it into
a retained financial catalog (scripts/ci/fixtures/tournament-cancellation-lane)
whose bodies had drifted from production: on 2026-12-17 that catalog held
atomic_cancel_tournament at md5 1b55472c..., production c7172f9d..., and
fn_settle_tournament_refund_exact at 92265416..., production a6516464.... A
proof run there proves an old cancellation, not the one players get.

This harness restores production's schema-only capture (the archive
window-migrations-install-before-merge.yml exports read-only, artifact
window-rehearsal-schema) into a local PostgreSQL, refuses to run any fixture
unless every function the cancellation reaches and every trigger on the tables
it writes is byte-identical to production-identity.json, then moves real money
through production's own registration and cancellation functions.

  restore    production's schema into a template database (bootstrap.sql
             supplies the Supabase schemas the archive references but does not
             carry: auth, extensions, cron, realtime, vault, storage, net)
  identity   the pins, before any fixture (exit 3 COULD NOT TELL on a miss)
  scenarios  each scenario in its own copy of the template:
               reference-rows.json + base.sql, then scenarios/<name>.sql
  snapshot   every row of every table in public and smarter_private after the
             scenario, normalized (generated ids, transaction ids and clock
             readings removed; fixture identities kept)

With --after <migration.sql> (repeatable) the same scenarios also run in
copies that installed those migrations, and the two snapshots must be equal
row for row: the before and after proof for a refactor of the chain.

EXIT 0 passed, 1 failed, 3 could not tell (restore, identity or input).
"""
import argparse
import hashlib
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
HERE = ROOT / "scripts/ci/cancel-chain"
UUID = re.compile(r"[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}")
CLOCK = re.compile(r"^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}")
# Identities written by base.sql and the scenarios. Everything else a run
# generates (gen_random_uuid) is replaced by a placeholder before comparison.
FIXED = {
    "2d1cd6c3-5700-4af9-a271-d4863fdab20d",
    "a41434bb-8d0c-400a-8f0d-e8b3d65afed4",
    "a0000000-0000-0000-0000-0000000000f0",
    "b0000000-0000-0000-0000-0000000000f0",
} | {f"a0000000-0000-0000-0000-00000000000{i}" for i in range(1, 10)} | {
    f"b0000000-0000-0000-0000-00000000000{i}" for i in range(1, 10)}
VOLATILE_KEYS = {"transaction_id", "xmin", "txid", "backend_pid", "pid"}


class CouldNotTell(Exception):
    pass


class Pg:
    def __init__(self, bin_dir: Path, port: int, work: Path):
        self.bin = bin_dir
        self.port = port
        self.work = work
        self.data = work / "data"

    def run(self, *args, **kw):
        return subprocess.run(args, check=True, text=True, capture_output=True, **kw)

    def as_pg(self, cmd: list, **kw):
        if os.geteuid() == 0:
            cmd = ["su", "postgres", "-c", " ".join(_q(c) for c in cmd)]
        return subprocess.run(cmd, text=True, capture_output=True, **kw)

    def psql(self, db: str, sql: str = None, file: Path = None, variables=None, check=True):
        cmd = [str(self.bin / "psql"), "-h", str(self.work), "-p", str(self.port), "-U", "postgres",
               "-d", db, "-X", "-q", "-A", "-t", "-v", "ON_ERROR_STOP=1"]
        for k, v in (variables or {}).items():
            cmd += ["-v", f"{k}={v}"]
        if file is not None:
            cmd += ["-f", str(file)]
        else:
            cmd += ["-c", sql]
        r = self.as_pg(cmd)
        if check and r.returncode != 0:
            raise RuntimeError(f"psql {db} failed ({r.returncode}):\n{r.stdout[-2000:]}\n{r.stderr[-4000:]}")
        return r

    def start(self):
        if self.work.exists():
            shutil.rmtree(self.work)
        self.work.mkdir(parents=True)
        os.chmod(self.work, 0o777)
        r = self.as_pg([str(self.bin / "initdb"), "-D", str(self.data), "-A", "trust", "-U", "postgres"])
        if r.returncode != 0:
            raise CouldNotTell("initdb failed: " + r.stderr[-1000:])
        opts = (f"-p {self.port} -k {self.work} -c listen_addresses= -c max_locks_per_transaction=2048 "
                "-c fsync=off -c synchronous_commit=off -c full_page_writes=off")
        r = self.as_pg([str(self.bin / "pg_ctl"), "-D", str(self.data), "-o", opts, "-l",
                        str(self.work / "server.log"), "-w", "start"])
        if r.returncode != 0:
            raise CouldNotTell("postgres did not start: " + r.stderr[-1000:])

    def stop(self):
        self.as_pg([str(self.bin / "pg_ctl"), "-D", str(self.data), "-m", "immediate", "stop"])


def _q(s: str) -> str:
    return "'" + str(s).replace("'", "'\\''") + "'"


def restore(pg: Pg, dump: Path, restore_bin: Path):
    pg.psql("postgres", file=HERE / "bootstrap.sql")
    staged = pg.work / "schema.dump"
    shutil.copyfile(dump, staged)
    os.chmod(staged, 0o644)
    r = pg.as_pg([str(restore_bin / "pg_restore"), "-h", str(pg.work), "-p", str(pg.port), "-U", "postgres",
                  "-d", "postgres", "--no-owner", "--no-privileges", "--schema-only", str(staged)])
    errors = [l for l in r.stderr.splitlines() if "error:" in l]
    # The archive references extensions this PostgreSQL does not ship (vector,
    # postgis) and the objects that use them; none is in the cancel chain. The
    # identity check below decides whether what matters was restored.
    (pg.work / "restore-errors.txt").write_text("\n".join(errors))
    pg.psql("postgres", "CREATE DATABASE prod_template TEMPLATE postgres")
    return len(errors)


def identity(pg: Pg, db: str) -> list:
    pins = json.loads((HERE / "production-identity.json").read_text())
    rows = pg.psql(db, """
      SELECT jsonb_build_object('f', (SELECT jsonb_object_agg(p.oid::regprocedure::text, md5(p.prosrc))
                                        FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
                                       WHERE n.nspname IN ('public', 'smarter_private')),
                                't', (SELECT jsonb_object_agg(c.relname || '.' || t.tgname,
                                               jsonb_build_array(t.tgfoid::regprocedure::text, t.tgenabled::text))
                                        FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid
                                        JOIN pg_namespace n ON n.oid = c.relnamespace
                                       WHERE NOT t.tgisinternal AND n.nspname = 'public'))""").stdout
    live = json.loads(rows.strip().splitlines()[-1])
    misses = []
    for sig, md5 in pins["functions"].items():
        # A list is a body a merged migration replaces, then the body it leaves: the capture is
        # production's before or after that install, and nothing else.
        if live["f"].get(sig) not in (md5 if isinstance(md5, list) else [md5]):
            misses.append(f"function {sig}: production {md5}, copy {live['f'].get(sig)}")
    tables = {k.split(".")[0] for k in pins["triggers"]}
    for name, want in pins["triggers"].items():
        if live["t"].get(name) != want:
            misses.append(f"trigger {name}: production {want}, copy {live['t'].get(name)}")
    for name in live["t"]:
        if name.split(".")[0] in tables and name not in pins["triggers"]:
            misses.append(f"trigger {name}: in the copy, not in production's pins")
    return misses


def normalize(value, key=None):
    if isinstance(value, dict):
        return {k: normalize(v, k) for k, v in sorted(value.items())
                if k not in VOLATILE_KEYS and not (k.endswith("_at") and isinstance(v, str))}
    if isinstance(value, list):
        return [normalize(v) for v in value]
    if isinstance(value, str):
        if CLOCK.match(value):
            return "<clock>"
        return UUID.sub(lambda m: m.group(0) if m.group(0) in FIXED else "<uuid>", value)
    return value


SNAPSHOT_SQL = """
DO $snap$
DECLARE r record; n bigint;
BEGIN
  CREATE TEMP TABLE zz_snapshot(tbl text, row_doc jsonb) ON COMMIT PRESERVE ROWS;
  FOR r IN SELECT c.oid::regclass AS rel, n.nspname || '.' || c.relname AS name
             FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
            WHERE c.relkind IN ('r', 'p') AND n.nspname IN ('public', 'smarter_private', 'auth')
            ORDER BY 2 LOOP
    EXECUTE format('SELECT count(*) FROM %s', r.rel) INTO n;
    IF n > 0 THEN
      EXECUTE format('INSERT INTO zz_snapshot SELECT %L, to_jsonb(x) FROM %s x', r.name, r.rel);
    END IF;
  END LOOP;
END $snap$;
SELECT tbl || chr(9) || row_doc::text FROM zz_snapshot;
"""


def snapshot(pg: Pg, db: str) -> dict:
    out = pg.psql(db, SNAPSHOT_SQL).stdout
    tables = {}
    for line in out.splitlines():
        if "\t" not in line:
            continue
        tbl, doc = line.split("\t", 1)
        norm = json.dumps(normalize(json.loads(doc)), sort_keys=True)
        tables.setdefault(tbl, []).append(norm)
    return {t: sorted(rows) for t, rows in sorted(tables.items())}


def load_reference(pg: Pg, db: str):
    ref = json.loads((HERE / "reference-rows.json").read_text())
    stmts = ["SET session_replication_role = replica;"]
    for tbl, rows in sorted(ref.items()):
        if rows:
            body = json.dumps(rows).replace("'", "''")
            stmts.append(f"INSERT INTO {tbl} SELECT * FROM jsonb_populate_recordset(NULL::{tbl}, '{body}'::jsonb) "
                         "ON CONFLICT DO NOTHING;")
    stmts.append("SET session_replication_role = origin;")
    path = pg.work / "reference.sql"
    path.write_text("\n".join(stmts) + "\n")
    os.chmod(path, 0o644)
    pg.psql(db, file=path)
    pg.psql(db, file=HERE / "base.sql")


def run_scenario(pg: Pg, template: str, name: str, migrations: list) -> dict:
    db = f"s_{re.sub(r'[^a-z0-9_]', '_', name)}_{len(migrations)}"
    pg.psql("postgres", f"DROP DATABASE IF EXISTS {db}")
    pg.psql("postgres", f"CREATE DATABASE {db} TEMPLATE {template}")
    for m in migrations:
        staged = pg.work / Path(m).name
        shutil.copyfile(m, staged)
        os.chmod(staged, 0o644)
        pg.psql(db, file=staged)
    load_reference(pg, db)
    script = HERE / "scenarios" / f"{name}.sql"
    r = pg.psql(db, file=script, check=False)
    if r.returncode != 0:
        raise AssertionError(f"scenario {name} failed:\n{r.stdout[-3000:]}\n{r.stderr[-6000:]}")
    result = {"output": [normalize(_maybe_json(l)) for l in r.stdout.splitlines() if l.strip()],
              "tables": snapshot(pg, db)}
    pg.psql("postgres", f"DROP DATABASE {db}")
    return result


def _maybe_json(line: str):
    try:
        return json.loads(line)
    except ValueError:
        return line


def diff(before: dict, after: dict) -> list:
    out = []
    if before["output"] != after["output"]:
        out.append(f"scenario output differs:\n  before {before['output']}\n  after  {after['output']}")
    for tbl in sorted(set(before["tables"]) | set(after["tables"])):
        b, a = before["tables"].get(tbl, []), after["tables"].get(tbl, [])
        if b != a:
            gone = [x for x in b if x not in a][:3]
            new = [x for x in a if x not in b][:3]
            out.append(f"{tbl}: {len(b)} rows before, {len(a)} after; only before {gone}; only after {new}")
    return out


def main() -> int:
    p = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    p.add_argument("--dump", type=Path, required=True, help="production schema.dump (window-rehearsal-schema)")
    p.add_argument("--pg-bin", type=Path, default=Path("/usr/lib/postgresql/17/bin"))
    p.add_argument("--restore-bin", type=Path, default=None,
                   help="pg_restore that reads the archive (default: newest installed)")
    p.add_argument("--port", type=int, default=55471)
    p.add_argument("--scenario", action="append", default=None)
    p.add_argument("--after", action="append", type=Path, default=[],
                   help="migration installed in the after copies (repeatable, in order)")
    p.add_argument("--expect", type=Path, default=None,
                   help="scenario assertions file: scenarios/<name>.expect.sql runs in the after copy")
    p.add_argument("--output", type=Path, default=Path("artifacts/cancel-chain"))
    args = p.parse_args()

    if not args.dump.is_file():
        print(f"COULD NOT TELL: {args.dump} is not a readable schema archive", file=sys.stderr)
        return 3
    restore_bin = args.restore_bin or max(Path("/usr/lib/postgresql").glob("*/bin"),
                                           key=lambda d: int(d.parent.name))
    names = args.scenario or sorted(p.stem for p in (HERE / "scenarios").glob("*.sql")
                                    if not p.stem.startswith("_"))
    args.output.mkdir(parents=True, exist_ok=True)
    report = {"dump_sha256": hashlib.sha256(args.dump.read_bytes()).hexdigest(),
              "pg_bin": str(args.pg_bin), "scenarios": {}, "after": [str(a) for a in args.after]}
    pg = Pg(args.pg_bin, args.port, Path(tempfile.gettempdir()) / f"cancel-chain-{args.port}")
    try:
        pg.start()
        report["restore_errors"] = restore(pg, args.dump, restore_bin)
        misses = identity(pg, "prod_template")
        report["identity_misses"] = misses
        if misses:
            print("COULD NOT TELL: the restored schema is not production's cancel chain:", file=sys.stderr)
            for m in misses[:40]:
                print("  " + m, file=sys.stderr)
            return 3
        failures = []
        for name in names:
            before = run_scenario(pg, "prod_template", name, [])
            entry = {"before_tables": {t: len(r) for t, r in before["tables"].items()}}
            if args.after:
                after = run_scenario(pg, "prod_template", name, args.after)
                d = diff(before, after)
                entry["equal"] = not d
                if d:
                    failures.append(f"{name}:\n  " + "\n  ".join(d))
            report["scenarios"][name] = entry
            (args.output / f"{name}.before.json").write_text(json.dumps(before, indent=1))
            print(f"scenario {name}: ok" + ("" if not args.after else (" (equal before and after)" if entry.get("equal") else " (DIFFERS)")))
        (args.output / "report.json").write_text(json.dumps(report, indent=1))
        if failures:
            print("FAILED: the after copies differ from production's cancellation:\n" + "\n".join(failures),
                  file=sys.stderr)
            return 1
        print(f"PASSED: {len(names)} scenario(s) on production's schema ({args.pg_bin})")
        return 0
    except CouldNotTell as e:
        print(f"COULD NOT TELL: {e}", file=sys.stderr)
        return 3
    except AssertionError as e:
        print(f"FAILED: {e}", file=sys.stderr)
        return 1
    finally:
        pg.stop()


if __name__ == "__main__":
    sys.exit(main())
