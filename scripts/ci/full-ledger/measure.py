#!/usr/bin/env python3
"""What the calls a player waits for READ, on a full-size ledger (2026-12-26).

Production's schema is rehearsed with no rows, where a read of a member's whole history costs nothing: 20261226023818
passed every check and made a promo-closing add-on read 4,000 ledger rows. This plays each call in paths.json against the
invented world in world.sql and adds up what PostgreSQL itself says every statement inside it read (auto_explain, nested
statements included): 8 KB pages, and rows fetched by a scan. Neither number depends on how busy the machine is, so a
runner that is slow today gives the same answer. Milliseconds are printed and never judged.

  measure.py load TABLE-STATS.json       put the world into the throwaway copy
  measure.py paths OUT.json              play every path, write what each read
  measure.py install FILE.sql OUT.json   install one migration as `postgres` does, write what it read, here and on
                                         production's rows (production_volume.py)
  measure.py compare BEFORE.json AFTER.json [INSTALL.json ...] [--accepted MIGRATION.sql ...]
  measure.py analyze-new                 statistics for the tables an install created

REHEARSAL_ADMIN_PSQL is a superuser psql prefix for the throwaway copy. Never a production URL.

THREE ANSWERS, NEVER ONE FOR ANOTHER. compare exits 0 (fine), 1 (slower) or 3 (could not tell). A path that does not
play, before or after, was not measured: that is could not tell, and it is said even when every other path is fine.
"""
import functools
import json
import os
import re
import shlex
import subprocess
import sys
import time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from production_volume import production_reads  # noqa: E402

HERE = Path(__file__).resolve().parent
FINE, SLOWER, UNKNOWN = 0, 1, 3

# WHAT IS JUDGED: the pages a path's scans touch, with every 100 rows they fetch counted as one page more, which is
# PostgreSQL's own price for a row (cpu_tuple_cost 0.01 against seq_page_cost 1). A scan of a whole table is charged
# the pages that table has in PRODUCTION (table-stats.json), because the world holds only a sample of it.
ROWS_PER_PAGE = 100
# THE LIMIT. A path is slower when one function inside it reads over MORE pages more than it did, and over TIMES what it
# did, and the path as a whole reads that much more too (work that only moved to another function is not new work).
# 1,000 pages: production read 1,496 of them from disk in 4.3 s on December 26, so this is about three seconds of waiting.
# One busy member's history in the world costs 3,300, so one new history read for one player is always seen, and a new
# indexed question (tens of rows, a few pages) never is. Three measurements of one unchanged copy moved by under 100.
# It is asked of each function because an add-on batch already reads 30,000 pages, where a new 3,000 would be 10 percent.
MORE, TIMES = 1000, 1.5
# A Seq Scan that fetched fewer rows than this stopped early, or the world holds none of that table: it is not scaled up.
WHOLE = 1000
# An install has no "before". Its own time limit is 8 s and the world holds under 1/90 of production's ledger, so an
# install that reads more than this here cannot finish there. Building an index is not counted (its own guard has it).
INSTALL = 50_000
# 2026-12-31. A scan of PostgreSQL's own catalog (pg_proc and the like) is outside that comparison: the copy holds
# production's whole schema, so such a read is already full size here and there is nothing to scale. It is still
# charged to PRODUCTION_INSTALL and still runs under the 8 s limit. #15407 was refused for 81,736 pages of pg_proc read
# by the lane proof that tests/the-lane-doctrine-names-the-rematch-registration-copy.law.test.ts orders every such
# migration to run (1.2 s on production), so no migration could satisfy both rules.
# 2026-12-26. What an install reads on PRODUCTION's rows (production_volume.py), in the same units: four self-checks
# that read almost nothing here were refused at production's 8 s limit. Measured on the drain of 2026-12-26 13:12 UTC
# (run 51952513389), against this copy's model of each file: 20261226024124 at 233,152 took 7.4 s of wall clock where
# the files around it took 2.5 to 3.5 s, about 4 s of real work out of 8; 20261226012415, fixed, at 32,622 took 4.7 s.
# The refused files model at 2,599,451 (20261218141053) and 7,087,622 (20261218170931). Over this, the install would
# spend more than about half of production's limit, and is refused before it merges.
PRODUCTION_INSTALL = 300_000

WATCH = """
SET auto_explain.log_min_duration = 0; SET auto_explain.log_analyze = on; SET auto_explain.log_buffers = on;
SET auto_explain.log_timing = off; SET auto_explain.log_nested_statements = on; SET auto_explain.log_format = json;
SET auto_explain.log_level = notice; SET auto_explain.sample_rate = 1; SET client_min_messages = notice;
"""
QUIET = "SET auto_explain.log_min_duration = -1;"


def psql(sql, user=None, timeout=600, verbose=False):
    prefix = shlex.split(os.environ["REHEARSAL_ADMIN_PSQL"])
    if user:
        prefix[prefix.index("-U") + 1] = user
    return subprocess.run([*prefix, "-X", "-qAt", "-v", "ON_ERROR_STOP=1", "-v", "SHOW_CONTEXT=always",
                           *(["-v", "VERBOSITY=verbose"] if verbose else []), "-f", "-"],
                          input=sql, text=True, capture_output=True, timeout=timeout)


MESSAGE = re.compile(r"^(?:psql:\S+: )?(NOTICE|WARNING|INFO|LOG|ERROR|FATAL|DEBUG):  ", re.M)
CALLER = re.compile(r'^(?:CONTEXT:  )?(?:PL/pgSQL function ([\w."$]+)[( ]|SQL function "([^"]+)")', re.M)


def nodes(plan):
    yield plan
    for child in plan.get("Plans", []):
        yield from nodes(child)


@functools.cache
def production_pages():
    run = psql("SELECT json_object_agg(relname, rel_pages) FROM fullsize.stat;")
    return json.loads(run.stdout or "null") or {}


def cost(f):
    return f["pages"] + f["rows"] // ROWS_PER_PAGE


def scaled(got):
    """What an install read of tables the copy holds a share of: everything but the catalog, which is whole here."""
    return cost(got) - cost(got.get("catalog", {"pages": 0, "rows": 0}))


def touched(node):
    return node.get("Shared Hit Blocks", 0) + node.get("Shared Read Blocks", 0)


def reads(output, production):
    """Every statement the output reports, as (function, pages its scans touched, rows they fetched, its worst scan,
    pages and rows of those that are the catalog's own).

    Only scans are counted: catalog lookups and planning belong to the session, not to the change. A statement's plan
    includes the pages of every function it called, and those report their own statements, so they are taken off.
    """
    starts = [m.start() for m in MESSAGE.finditer(output)] + [len(output)]
    done, waiting = [], []
    for a, b in zip(starts, starts[1:]):
        text = output[a:b]
        found = re.search(r"duration: [\d.]+ ms  plan:\s*\n", text)
        if not found:
            continue
        plan, end = json.JSONDecoder().raw_decode(text[found.end():].lstrip())
        plan = plan["Plan"]
        callers = [x or y for x, y in CALLER.findall(text[found.end() + end:])]
        pages = touched(plan)
        # PostgreSQL reports a statement when it ends, so what it called is already in the list, one level deeper.
        inside = [w for w in waiting if w[0] > len(callers)]
        waiting = [w for w in waiting if w[0] <= len(callers)] + [(len(callers), pages)]
        rows, scanned, extra, worst = 0, 0, 0, (0, "")
        own_catalog, catalog_rows = 0, 0
        for n in nodes(plan):
            if "Relation Name" not in n or n["Node Type"] in ("ModifyTable", "Bitmap Index Scan"):
                continue
            got = round((n.get("Actual Rows", 0) + n.get("Rows Removed by Filter", 0)
                         + n.get("Rows Removed by Index Recheck", 0)) * n.get("Actual Loops", 1))
            rows += got
            own = touched(n) - sum(touched(c) for c in n.get("Plans", []) if "Relation Name" in c)
            whole = n["Node Type"] == "Seq Scan" and got >= WHOLE * n["Actual Loops"]
            if n["Relation Name"].startswith("pg_"):
                own_catalog += own
                catalog_rows += got
            scanned += max(own, production.get(n["Relation Name"], 0) * n["Actual Loops"] if whole else 0)
            extra += max(0, production.get(n["Relation Name"], 0) * n["Actual Loops"] - own) if whole else 0
            worst = max(worst, (got, f"{n['Node Type']} on {n['Relation Name']}"
                                + (f" using {n['Index Name']}" if n.get("Index Name") else "")))
        mine = max(0, pages - sum(w[1] for w in inside))
        # A function called from a catalog scan's filter reports its own statements, so its pages are never the catalog's.
        done.append((callers[0] if callers else "(the call itself)", min(scanned, mine + extra), rows, worst,
                     {"pages": min(own_catalog, mine), "rows": catalog_rows}))
    return done


def total(output):
    by, catalog = {}, {"pages": 0, "rows": 0}
    for name, pages, rows, worst, own_catalog in reads(output, production_pages()):
        catalog = {k: catalog[k] + own_catalog[k] for k in catalog}
        f = by.setdefault(name, {"statements": 0, "pages": 0, "rows": 0, "worst": [0, ""]})
        f["statements"] += 1
        f["pages"] += pages
        f["rows"] += rows
        f["worst"] = max(f["worst"], list(worst))
    return {"pages": sum(f["pages"] for f in by.values()), "rows": sum(f["rows"] for f in by.values()), "functions": by,
            "catalog": catalog}


def why_not(run):
    error = re.search(r"(?:ERROR|FATAL):  .*", run.stderr)
    said = error.group(0) if error else run.stderr.strip()[-300:] or f"psql exit {run.returncode}"
    return re.sub(r"^(ERROR|FATAL):  [0-9A-Z]{5}: ", r"\1:  ", said)[:400]


def shape_sql(path):
    """Production's share of NULLs and of each named state per column (scripts/ci/sql/column-shape.sql), as rows."""
    sql = "CREATE TABLE fullsize.shape (rel text, att text, null_frac float8, vals text[], freqs float8[]);\n"
    if not path.is_file():
        return sql, 0
    rows = []
    for r in json.loads(path.read_text() or "[]"):
        if not (re.fullmatch(r"\w+", r.get("relname", "")) and re.fullmatch(r"\w+", r.get("attname", ""))):
            continue
        vals, freqs = r.get("vals"), r.get("freqs")
        if not vals or not freqs or len(vals) != len(freqs):
            vals, freqs = None, None
        lit = lambda xs, q: "NULL" if xs is None else "ARRAY[" + ",".join(q(x) for x in xs) + "]"
        rows.append(f"INSERT INTO fullsize.shape VALUES ('{r.get('schemaname', 'public')}.{r['relname']}', '{r['attname']}', "
                    f"{float(r.get('null_frac') or 0)}, {lit(vals, lambda v: chr(39) + str(v).replace(chr(39), chr(39) * 2) + chr(39))}::text[], "
                    f"{lit(freqs, lambda f: repr(float(f)))}::float8[]);\n")
    return sql + "".join(rows), len(rows)


def load(stats):
    counts = "CREATE TABLE fullsize.stat (schemaname text, relname text, est_rows bigint, rel_pages bigint);\n" + "".join(
        f"INSERT INTO fullsize.stat VALUES ('{r['schemaname']}', '{r['relname']}', {int(r['est_rows'])}, {int(r['rel_pages'])});\n"
        for r in json.loads(Path(stats).read_text()) if re.fullmatch(r"\w+", r["relname"]))
    # Captured beside table-stats.json by the same trusted job. Without it the invented rows keep the old shape (every
    # nullable column NULL, every state its first allowed value), and that is said, because a self-check then selects
    # a different share of the copy than of production.
    shape, n = shape_sql(Path(stats).with_name("column-shape.json"))
    print(f"  column shape: {n:,} columns of production's large tables" if n else
          "  column shape: NOT CAPTURED, so the invented rows do not hold production's NULLs and states", flush=True)
    counts += shape
    for step, sql in (("world.sql", (HERE / "world.sql").read_text()),
                      ("fill.sql", "BEGIN;" + counts + "COMMIT;" + (HERE / "fill.sql").read_text()),
                      # Statistics are taken once and then left alone: a plan must not change because a worker woke up.
                      ("statistics", "ALTER SYSTEM SET autovacuum = off;\nSELECT pg_reload_conf();\nVACUUM (ANALYZE);")):
        began = time.time()
        run = psql(sql)
        if run.returncode:
            print(f"COULD NOT TELL: the full-size world does not load ({step}): {why_not(run)}")
            return UNKNOWN
        print(f"  {step}: {time.time() - began:.0f} s", flush=True)
    print("  " + psql("""SELECT (SELECT count(*) FROM chip_ledger) || ' ledger rows; ' || (SELECT count(*) FROM fullsize.filled)
        || ' more large tables filled, ' || (SELECT count(DISTINCT rel) FROM fullsize.unfilled) || ' not (their own rules refuse invented rows)'""").stdout.strip())
    return FINE


def play(path):
    # Once to warm the session (its plans and catalog reads would otherwise be counted), then once for the answer.
    call = f"{path['call']}\nSET CONSTRAINTS ALL IMMEDIATE;"
    run = psql(f"""SET search_path = public, extensions; SET statement_timeout = '120s'; BEGIN;
{path['setup']}
SAVEPOINT ready; {call} ROLLBACK TO ready;
\\echo MEASURED
\\warn MEASURED
{WATCH}
{call}
{QUIET}
\\echo ANSWER
{path['ok']};
ROLLBACK;""")
    if run.returncode:
        return {"error": why_not(run)}
    if run.stdout.strip().rsplit("ANSWER", 1)[-1].strip() != "t":
        return {"error": "the call returned, but what it should have written is not there"}
    return total(run.stderr.split("MEASURED", 1)[1])


def paths(out):
    result = {}
    for path in json.loads((HERE / "paths.json").read_text())["paths"]:
        began = time.time()
        got = play(path)
        got["ms"] = round((time.time() - began) * 1000)
        if path.get("asks") and "error" not in got:
            got["asks"] = {path["asks"]: path["asks"] in got["functions"]}
        result[path["name"]] = got
        print(f"  {path['name']}: " + (f"NOT MEASURED ({got['error']})" if "error" in got else
              f"{got['rows']:,} rows, {got['pages']:,} pages"), flush=True)
    Path(out).write_text(json.dumps(result, indent=1))


def needs_live_rows(sql, stderr=""):
    """Why a migration cannot install on a copy without production's rows, or None.

    The line is the one the two required rehearsals read (rehearsalSchemaOnlyExemptReason in window-queue-rehearsal.mjs):
    `-- @rehearsal-schema-only-exempt: <reason of 20 characters or more>`. There it excuses the install. Here it is not
    enough: a file that did not install was not in the copy when the paths were played again, so a function, trigger,
    index or setting in it was measured by nobody. It counts only for a file that holds nothing but BEGIN, COMMIT, SET
    LOCAL and calls of functions that exist already, with plain values.

    Or (2026-12-28, #14910, which pays two named winners) for a repair of named rows, when all of this holds: it has no
    schema command, no statement built from text and no settings table, so it cannot change what a path runs; and
    PostgreSQL's answer (`stderr`, verbose) is a RAISE written in the file's own DO block. A missing column, a
    permission, a time limit, or a refusal by a function of ours that it called is a fault nobody expected.
    Anything else stays "could not tell"."""
    said = LIVE_ROWS.search(sql)
    if not said or len(said.group(1).strip()) < 20:
        return None
    # one pass over quotes and comments together: a "--" inside a quoted text is not a comment
    bare = re.sub(r"--[^\n]*|'(?:[^']|'')*'", lambda m: "" if m[0][0] == "-" else "''", sql)
    statements = [" ".join(x.split()) for x in bare.split(";") if x.strip()]
    if any(CALL.fullmatch(x) for x in statements) and all(CALL.fullmatch(x) or FRAME.fullmatch(x) for x in statements):
        return said.group(1).strip()
    # Words inside a quoted text are no command here, because EXECUTE is not allowed at all.
    code = QUOTED_OR_SAID.sub(" ", sql)
    first = re.search(r"(?:ERROR|FATAL):  ", stderr)
    if first and OWN_RAISE.match(stderr, first.start()) and not CHANGES_MORE_THAN_ROWS.search(code):
        return said.group(1).strip()
    return None


def install(file, out):
    name = Path(file).name
    began = time.time()
    # A migration runs as `postgres`, which may not switch the watch on for itself: the superuser sets it on the role.
    names = dict(re.findall(r"SET (auto_explain\.\w+) = ([\w-]+);", WATCH))
    psql("".join(f"ALTER ROLE postgres SET {k} = '{v}';" for k, v in names.items()))
    try:
        run = psql(Path(file).read_text(), user="postgres", verbose=True)
    finally:
        psql("".join(f"ALTER ROLE postgres RESET {k};" for k in names))
    got = {"file": name, **total(run.stderr), "ms": round((time.time() - began) * 1000)}
    volume = sizes()
    got["production"] = production_reads(run.stderr, volume["production_rows"], volume["production_pages"], volume["copy_rows"])
    why = VOLUME_OK.search(Path(file).read_text())
    if why:
        got["volume_ok"] = why.group(1).strip()
    if run.returncode:
        got["error"] = why_not(run)
        why = needs_live_rows(Path(file).read_text(), run.stderr)
        if why:
            got["needs_live_rows"] = why
        got["timeout"] = "statement timeout" in run.stderr
    Path(out).write_text(json.dumps(got, indent=1))
    print(f"  install {name}: {got['rows']:,} rows, {got['pages']:,} pages; on production's rows about "
          f"{got['production']['cost']:,}" + (f", {got['error']}" if run.returncode else ""), flush=True)


@functools.cache
def sizes():
    """Production's rows and pages per relation (table-stats.json, as loaded), and the copy's rows (its statistics)."""
    run = psql("""SELECT json_build_object(
      'production_rows', (SELECT COALESCE(json_object_agg(relname, est_rows), '{}') FROM (SELECT relname, max(est_rows) AS est_rows FROM fullsize.stat GROUP BY 1) s),
      'production_pages', (SELECT COALESCE(json_object_agg(relname, rel_pages), '{}') FROM (SELECT relname, max(rel_pages) AS rel_pages FROM fullsize.stat GROUP BY 1) s),
      'copy_rows', (SELECT COALESCE(json_object_agg(relname, n), '{}') FROM (SELECT c.relname, max(GREATEST(c.reltuples, 0))::bigint AS n
         FROM pg_class c JOIN pg_namespace s ON s.oid = c.relnamespace
        WHERE s.nspname IN ('public', 'smarter_private') AND c.relkind IN ('r', 'p', 'm') GROUP BY 1) k));""")
    if run.returncode:
        raise SystemExit(f"COULD NOT TELL: the copy's sizes could not be read: {why_not(run)}")
    return json.loads(run.stdout)


NONE = {"pages": 0, "rows": 0}


def slower_in(was, now):
    """The functions that read over the limit more than they did; none when the path as a whole does not."""
    if cost(now) - cost(was) <= MORE:
        return []
    before = {name: cost(f) for name, f in was["functions"].items()}
    return [name for name, f in now["functions"].items() if cost(f) - before.get(name, 0) > MORE and cost(f) > before.get(name, 0) * TIMES]


def blame(was, now):
    """The three functions whose reads grew most, and the scan to look at in each."""
    lines = []
    for name, f in now["functions"].items():
        b = was["functions"].get(name, NONE)
        if cost(f) - cost(b) > MORE / 20:
            lines.append((cost(f) - cost(b), f"    {name}: {f['pages'] - b['pages']:+,} pages, {f['rows'] - b['rows']:+,} rows; "
                                             f"its largest read is {f['worst'][0]:,} rows by {f['worst'][1]}"))
    return [line for _, line in sorted(lines, reverse=True)[:3]]


def compare(before, after, installs=(), accepted=None):
    accepted = accepted or {}
    slower, unknown, say = [], [], []
    for name, now in after.items():
        was = before.get(name, {"error": "it was not played before the change"})
        for when, got in (("before", was), ("with", now)):
            if "error" in got:
                unknown.append(name)
                say.append(f"COULD NOT TELL  {name}: it did not play {when} the change: {got['error']}")
                break
        else:
            # selftest.sh proves this check can fail by taking the indexes away from a read a path makes. When the path
            # stops making it the proof measures nothing (issue 14866), and nobody else is told.
            for f, asked in was.get("asks", {}).items():
                if asked and not now.get("asks", {}).get(f):
                    unknown.append(name)
                    say.append(f"COULD NOT TELL  {name}: with the change it no longer asks {f}, the read selftest.sh proves this check "
                               "on. Name another read there and in paths.json in the same pull request.")
            line = (f"{name}: {was['pages']:,} pages and {was['rows']:,} rows before, {now['pages']:,} and {now['rows']:,} with the "
                    f"change ({was['ms']} ms and {now['ms']} ms of wall clock, not judged)")
            more = bool(slower_in(was, now))
            if more and name not in accepted:
                slower.append(name)
            say.append(("fine            " if not more else "slower, accepted " if name in accepted else "SLOWER          ") + line)
            if more:
                say += blame(was, now) + ([f"    the migration accepts it: {accepted[name]}"] if name in accepted else [])
    for got in installs:
        line = f"install of {got['file']}: {got['pages']:,} pages and {got['rows']:,} rows ({got['ms']} ms, not judged)"
        there = got.get("production")
        if there is None:
            # An install measured before production_volume.py existed has no answer for production's rows.
            unknown.append(got["file"])
            say.append(f"COULD NOT TELL  {line}: what it reads on production's rows was not measured")
            continue
        line += f"; on production's rows about {there['cost']:,}, most in {there['worst'][1] or 'nothing'}"
        heavy = there["cost"] > PRODUCTION_INSTALL
        if heavy and got.get("volume_ok") and not got.get("timeout") and scaled(got) <= INSTALL:
            say.append(f"heavy, accepted {line}")
            say.append(f"    the migration accepts it: {got['volume_ok']}")
        elif got.get("timeout") or scaled(got) > INSTALL or heavy:
            slower.append(got["file"])
            say.append(f"SLOWER          {line}" + (f"; {got['error']}" if "error" in got else ""))
            say += blame({"functions": {}}, got)
            if heavy:
                say.append(f"    on production's rows it reads about {there['cost']:,} (limit {PRODUCTION_INSTALL:,}); by function: "
                           + ", ".join(f"{k} {v:,}" for k, v in there["functions"].items()))
                say.append("    A self-check reads every row it is pointed at, there as here. Sample it (LIMIT on the read of the large table, "
                           "not on the answer), key it by an index, or read a whole-floor answer once. If production's reads are the "
                           "point, say why in the file: `-- @install-volume-ok: <why this install may read this much>`.")
        elif there["unknown"]:
            unknown.append(got["file"])
            say.append(f"COULD NOT TELL  {line}: it reads all of {', '.join(there['unknown'])}, which is large in production "
                       "and holds too few rows here to scale")
        elif "error" in got and got.get("needs_live_rows"):
            say.append(f"NOT INSTALLED   {line}: {got['error']}")
            say.append(f"    the file says so: {got['needs_live_rows']}")
            say.append("    It brings no function, trigger, index or setting of its own, so no path below runs different code because of it. "
                       "What it reads on production's rows is NOT measured.")
        elif "error" in got:
            unknown.append(got["file"])
            say.append(f"COULD NOT TELL  {line}: it did not install on the full copy: {got['error']}")
        else:
            say.append(f"fine            {line}")
    if not after:
        unknown.append("every path")
        say.append("COULD NOT TELL  no path was played")
    answer = SLOWER if slower else UNKNOWN if unknown else FINE
    head = {FINE: "FINE: no path a player waits on reads much more than it did.",
            SLOWER: f"SLOWER: {', '.join(slower)}.",
            UNKNOWN: f"COULD NOT TELL: {', '.join(unknown)}. Nothing measured got slower, and that is not the same as fine."}[answer]
    if slower:
        say.append("")
        say.append(f"A path is slower when a function in it reads over {MORE:,} pages more than it did ({ROWS_PER_PAGE} rows count as a page) and over {TIMES} times as much. "
                   "Give the read named above an index it can use, ask it only when its answer matters, or ask it outside the call. "
                   "If the extra work is the point of the change, say in the migration `-- @full-ledger-cost-ok: <path>: <why the player should wait>`.")
    if slower and unknown:
        say.append(f"Also could not tell: {', '.join(unknown)}.")
    return answer, [head, *say]


ACCEPT = re.compile(r"^-- @full-ledger-cost-ok:\s*([^:\n]+):\s*(\S.{19,})$", re.M)
# An install whose own reads on production's rows are the point of the change says so, with a reason, in its own file.
VOLUME_OK = re.compile(r"^-- @install-volume-ok:\s*(\S.{19,})$", re.M)
# A migration whose guard reads live rows says so (2026-12-28, needs_live_rows). The first line decides, as in
# window-queue-rehearsal.mjs, and the two expressions are the same.
LIVE_ROWS = re.compile(r"^[ \t]*--[ \t]*@rehearsal-schema-only-exempt:[ \t]*(.+)$", re.M | re.I)
# With every quoted text emptied: a call of an existing function with plain values, and what may stand around it.
_VALUE = r"(?:''|-?\d+(?:\.\d+)?|true|false|null|ARRAY\[(?:''(?:, ?'')*)?\])(?:::\w+(?:\[\])?)?"
CALL = re.compile(rf"SELECT (?:public|smarter_private)\.\w+ ?\( ?(?:{_VALUE}(?: ?, ?{_VALUE})*)? ?\)", re.I)
QUOTED_OR_SAID = re.compile(r"\b[eE]'(?:\\.|''|[^'\\])*'|'(?:''|[^'])*'|--[^\n]*|/\*.*?\*/", re.S)
CHANGES_MORE_THAN_ROWS = re.compile(
    r"\b(?:CREATE(?!\s+(?:LOCAL\s+)?TEMP(?:ORARY)?\s+TABLE\b)|ALTER|DROP|TRUNCATE|GRANT|REVOKE|REINDEX|EXECUTE|REFRESH|IMPORT|LABEL"
    r"|(?!set_config\b)\w*(?:settings|policy|policies|config|contract|cutover|flags|switch(?:es)?|options?)\w*)\b", re.I)
OWN_RAISE = re.compile(r"(?:ERROR|FATAL):  P0001: (?:(?!^CONTEXT:).)*^CONTEXT:  PL/pgSQL function inline_code_block line \d+ at RAISE$", re.M | re.S)
FRAME = re.compile(r"BEGIN|COMMIT|SET LOCAL [\w.]+ ?(?:=|TO) ?(?:''|\d+)", re.I)


def main(argv):
    if argv[:1] == ["load"] and len(argv) == 2:
        return load(argv[1])
    if argv[:1] == ["paths"] and len(argv) == 2:
        paths(argv[1])
        return FINE
    if argv == ["analyze-new"]:
        # A table the change created has no statistics yet; production's autovacuum would have taken them.
        run = psql("""SELECT format('ANALYZE %s;', relid::regclass) FROM pg_stat_user_tables WHERE last_analyze IS NULL AND n_live_tup > 0 \\gexec""")
        return UNKNOWN if run.returncode else FINE
    if argv[:1] == ["install"] and len(argv) == 3:
        install(argv[1], argv[2])
        return FINE
    if argv[:1] == ["compare"] and len(argv) >= 3:
        at = argv.index("--accepted") if "--accepted" in argv else len(argv)
        accepted = {m[0].strip(): m[1].strip() for f in argv[at + 1:] for m in ACCEPT.findall(Path(f).read_text())}
        got = [json.loads(Path(f).read_text()) for f in argv[1:at]]
        answer, lines = compare(got[0], got[1], got[2:], accepted)
        print("\n".join(lines))
        return answer
    print(__doc__)
    return 2


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
