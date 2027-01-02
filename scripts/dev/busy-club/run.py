#!/usr/bin/env python3
"""How long a busy standalone club waits for its pages (2027-01-02).

One invented club outside every union: 1,201 members under 30 agents, 60 open tables with six players each, 363,802
ledger rows, 8 weeks of hands and 1,503 events. Every read its pages make (reads.txt) is played as its owner.

  run.py load TABLE-STATS.json       put the club into a throwaway copy (about two minutes)
  run.py time OUT.json [WORD ...]    play every read, or those whose line holds a WORD
  run.py compare BEFORE.json AFTER.json

The copy is the one the full-size ledger check uses: production's schema with no rows, restored by the window-migration
rehearsal. REHEARSAL_ADMIN_PSQL is its superuser psql prefix. It must be a local socket or 127.0.0.1; nothing else is
accepted. The world underneath is scripts/ci/full-ledger, with the club's id replaced: the id there is KINGS CLUB's,
which a few readers answer in their own way.

WHAT IT SAYS. Blocks do not depend on how busy the machine is, so they are what `compare` judges: a read is WORSE when it
touches over 1,000 blocks more and over 1.5 times as many. Milliseconds are one run on this machine and are only printed.
A read that did not answer is COULD NOT TELL, never fine.

WHAT IT DOES NOT SAY. Every row is invented, and one club holds almost all of them: a plan that would use an index on
production may scan here. Its events are not folded into the leaderboard's totals, as older ones are on production. Row
security is not applied, because every read is a function; a table a page reads directly is not in the list. Ask
pg_stat_statements on production before calling a read slow.
"""
import json
import os
import re
import shlex
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

HERE = Path(__file__).resolve().parent
LEDGER = HERE.parents[1] / "ci" / "full-ledger"
KINGS, BUSY = "a41434bb-8d0c-400a-8f0d-e8b3d65afed4", "b5a7c1ab-0000-4000-8000-000000000001"
# Production's planner settings, read 2027-01-02. With just-in-time compiling on, Club Data spent 9 of its 10 s compiling.
SETTINGS = ("SET jit = off; SET random_page_cost = 1.1; SET effective_cache_size = '24GB'; SET work_mem = '20MB'; "
            "SET effective_io_concurrency = 200; SET search_path = public, extensions; SET statement_timeout = '30s';")
MORE, TIMES = 1000, 1.5


def prefix():
    words = shlex.split(os.environ.get("REHEARSAL_ADMIN_PSQL", ""))
    host = words[words.index("-h") + 1] if "-h" in words else ""
    if not words or not (host.startswith("/") or host in ("127.0.0.1", "localhost") or words[0] == "docker"):
        sys.exit("REHEARSAL_ADMIN_PSQL must name a throwaway copy on this machine (-h /socket or 127.0.0.1, or docker exec)")
    return words


def psql(sql):
    return subprocess.run([*prefix(), "-X", "-qAt", "-v", "ON_ERROR_STOP=1", "-f", "-"], input=sql, text=True,
                          capture_output=True)


def load(stats):
    with tempfile.TemporaryDirectory() as tmp:
        ledger = Path(tmp) / "full-ledger"
        shutil.copytree(LEDGER, ledger)
        world = (ledger / "world.sql").read_text()
        if world.count(KINGS) != 1:
            sys.exit("world.sql no longer names the club once: look before replacing its id")
        (ledger / "world.sql").write_text(world.replace(KINGS, BUSY))
        prefix()
        subprocess.run([sys.executable, str(ledger / "measure.py"), "load", str(Path(stats).resolve())], check=True)
    run = psql((HERE / "busy.sql").read_text())
    if run.returncode:
        sys.exit(run.stderr[-2000:])


def reads(words):
    for line in (HERE / "reads.txt").read_text().splitlines():
        if line and (not words or any(w in line for w in words)):
            page, name, call = line.split("|", 2)
            yield page, name, re.sub(r"\bC\b", "fullsize.id('club')", call)


def time(out, words):
    got = {}
    for page, name, call in reads(words):
        run = psql(f"""{SETTINGS} BEGIN;
SELECT set_config('request.jwt.claims', jsonb_build_object('sub', fullsize.u(0), 'role', 'authenticated',
  'session_id', fullsize.id('session0'))::text, true) \\g /dev/null
SELECT json_build_array(count(*), coalesce(sum(length(x::text)), 0)) FROM {call} x;
EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) SELECT * FROM {call} x;
ROLLBACK;""")
        if run.returncode:
            why = re.search(r"(?:ERROR|FATAL):.*", run.stderr)
            got[f"{page}: {name}"] = {"why": why.group(0) if why else run.stderr[-200:]}
            print(f"{page:12}{name:24} COULD NOT TELL  {got[f'{page}: {name}']['why'][:150]}", flush=True)
            continue
        size, plan = run.stdout.split("\n", 1)
        rows, letters = json.loads(size)
        plan = json.loads(plan)[0]
        blocks = plan["Plan"]["Shared Hit Blocks"] + plan["Plan"]["Shared Read Blocks"]
        got[f"{page}: {name}"] = {"ms": round(plan["Execution Time"]), "blocks": blocks, "rows": rows, "kb": letters // 1024}
        print(f"{page:12}{name:24}{plan['Execution Time']:8.0f} ms {blocks:>9,} blocks {rows:>6,} rows {letters // 1024:>5,} KB",
              flush=True)
    Path(out).write_text(json.dumps(got, indent=1) + "\n")


def compare(before, after):
    old, new = (json.loads(Path(p).read_text()) for p in (before, after))
    answer = 0
    for name in old.keys() | new.keys():
        a, b = old.get(name, {}).get("blocks"), new.get(name, {}).get("blocks")
        if a is None or b is None:
            print(f"COULD NOT TELL  {name}")
            answer = answer or 3
        elif b - a > MORE and b > a * TIMES:
            print(f"WORSE           {name}: {a:,} blocks to {b:,}")
            answer = 1
        elif a - b > MORE and a > b * TIMES:
            print(f"better          {name}: {a:,} blocks to {b:,}")
    return answer


if __name__ == "__main__":
    match sys.argv[1:]:
        case ["load", stats]:
            load(stats)
        case ["time", out, *words]:
            time(out, words)
        case ["compare", before, after]:
            sys.exit(compare(before, after))
        case _:
            sys.exit(__doc__)
