#!/usr/bin/env python3
"""What a migration's install would read on PRODUCTION's rows, from what it read on the full copy (2026-12-26).

WHY. A migration's own self-check (a DO probe, a sample compared with the old body) runs inside the install, under the
applier's 8 s statement limit. Before merge it ran on a copy of production's schema with no rows, or on the full-ledger
copy, where every large table holds about 4,000 invented rows. Production holds 1.1 million tournament tables and 33
million ledger rows. Four self-checks that were instant there were refused at production's limit and held every later
migration and the engine release behind them:

  20261218170931  EXISTS over every tournament table, one function call per table        (two refusals, 13:16 CST)
  20261218141053  every settlement invoice joined to chip_ledger, 200k buffers, 10.7 s    (refused 01:13 UTC)
  20261218212220  the whole-floor read once per open table, about 5 s of 8                (caught by hand)
  20261226012415  a deposit question asked of every promo ever sent, 7.3 s                (refused 10:39 UTC)

WHAT. measure.py records, for every statement the install ran (auto_explain, nested statements included), each scan
and how many rows it looked at. A scan that read (nearly) a whole relation on the copy reads the whole relation on
production: it is charged that relation's production pages and rows. Everything done once per row of such a read is
charged once per production row: the inner side of a nested loop, a correlated subplan, every function the statement
called, and the body of a PL/pgSQL FOR loop over it. A read that stopped early (LIMIT, a keyed index lookup) is charged
what it read, times what its caller is charged. The answer is in the same units as measure.py: pages, and rows of
which every 100 count as one page.

THREE ANSWERS. A whole read of a relation that is large in production and holds no rows on the copy cannot be scaled:
that relation is listed as could not tell, and the install is never called fine because of it.

The model is deliberately one-sided: it may charge a read more than production will (a filter that keeps a larger
share of the copy's rows than of production's), never less for the shapes above. Its limit is in measure.py
(PRODUCTION_INSTALL) and is set from production's own measurements, which are in its comment.
"""
import json
import re

# A statement's text in the server's log, then its plan (auto_explain, log_format json).
MESSAGE = re.compile(r"^(?:psql:\S+: )?(NOTICE|WARNING|INFO|LOG|ERROR|FATAL|DEBUG):  ", re.M)
# One PL/pgSQL or SQL function frame of a CONTEXT, innermost first.
FRAME = re.compile(r'^(?:CONTEXT:  )?(?:PL/pgSQL function ([\w."$]+)(?:\([^)\n]*\))? line (\d+) at ([^\n]+)|'
                   r'SQL function "([^"]+)"(?: statement (\d+))?)', re.M)
ROWS_PER_PAGE = 100
# A page an index lookup reads is read out of order, and on production it costs about three pages read in order:
# 20261218141053's lookups read 200k buffers in 10.7 s (about 19k a second, run 50423467069), while 20261226024124's
# whole read of the tables relation, about 230k pages here, took about 4 s of work (run 51952513389, 58k a second).
RANDOM_PAGE = 3
# A scan that looked at this share of a relation's rows on the copy read all of it.
WHOLE_SHARE = 0.5
# Only a relation this large in production is scaled: a whole read of a smaller one is cheap there too. It is the
# size fill.sql fills (est_rows >= 20000), so every relation this scales has invented rows to scale from.
LARGE = 20_000
# A sample this small says nothing about how a read of a large relation scales; it is could not tell.
SAMPLE = 1_000


def nodes(plan):
    yield plan
    for child in plan.get("Plans", []):
        yield from nodes(child)


def touched(node):
    return node.get("Shared Hit Blocks", 0) + node.get("Shared Read Blocks", 0)


def examined(node):
    """Rows one scan looked at on the copy, over all its loops."""
    return round((node.get("Actual Rows", 0) + node.get("Rows Removed by Filter", 0)
                  + node.get("Rows Removed by Index Recheck", 0)) * node.get("Actual Loops", 1))


class Volume:
    """Production's and the copy's row counts by relation name, and production's pages."""

    def __init__(self, production_rows, production_pages, copy_rows):
        self.prod_rows = production_rows
        self.prod_pages = production_pages
        self.copy_rows = copy_rows
        self.unknown = set()

    def scale(self, node):
        """How many times more rows this scan reads on production than here: 1 unless it read the whole relation."""
        rel = node.get("Relation Name")
        if not rel or node["Node Type"] in ("ModifyTable", "Bitmap Index Scan"):
            return 1.0
        prod, here = self.prod_rows.get(rel, 0), self.copy_rows.get(rel, 0)
        if prod < LARGE or prod <= here:
            return 1.0
        if here < SAMPLE:
            # Empty or nearly empty here, large there: how much of it this read would touch cannot be known from here.
            self.unknown.add(rel)
            return 1.0
        loops = max(1, node.get("Actual Loops", 1))
        if examined(node) / loops >= WHOLE_SHARE * here:
            return max(1.0, prod / here)
        return 1.0


def subtree_scale(plan, volume):
    """How many times more rows this part of a plan produces on production: its largest whole read."""
    return max((volume.scale(n) for n in nodes(plan)), default=1.0)


def plan_cost(plan, volume, mult, worst):
    """Pages and rows of one plan on production, with this plan run `mult` times more often there."""
    pages = rows = 0.0
    s = volume.scale(plan)
    if "Relation Name" in plan and plan["Node Type"] not in ("ModifyTable", "Bitmap Index Scan"):
        own = touched(plan) - sum(touched(c) for c in plan.get("Plans", []) if "Relation Name" in c)
        if s > 1 and plan["Node Type"] == "Seq Scan":
            own_pages = max(own * s, volume.prod_pages.get(plan["Relation Name"], 0) * plan.get("Actual Loops", 1))
        else:
            own_pages = max(own, 0) * s
        if plan["Node Type"] != "Seq Scan":
            own_pages *= RANDOM_PAGE
        own_rows = examined(plan) * s
        pages += own_pages * mult
        rows += own_rows * mult
        here = (own_pages + own_rows / ROWS_PER_PAGE) * mult
        if here > worst[0]:
            worst[:] = [here, f"{plan['Node Type']} on {plan['Relation Name']}"
                        + (f" using {plan['Index Name']}" if plan.get("Index Name") else "")]
    children = plan.get("Plans", [])
    outer = [c for c in children if c.get("Parent Relationship") == "Outer"]
    per_row = 1.0
    if plan["Node Type"] == "Nested Loop" and outer:
        per_row = subtree_scale(outer[0], volume)
    driving = [c for c in children if c.get("Parent Relationship") not in ("SubPlan", "InitPlan")]
    sub_per_row = max((subtree_scale(c, volume) for c in driving), default=1.0)
    for c in children:
        rel = c.get("Parent Relationship")
        if rel == "Inner" and plan["Node Type"] == "Nested Loop":
            m = mult * per_row
        elif rel == "SubPlan":
            m = mult * sub_per_row
        else:
            m = mult
        p, r = plan_cost(c, volume, m, worst)
        pages += p
        rows += r
    return pages, rows


def statements(output):
    """Every statement the log reports, in the order they ended: (depth, frame, line, what, plan)."""
    starts = [m.start() for m in MESSAGE.finditer(output)] + [len(output)]
    out = []
    for a, b in zip(starts, starts[1:]):
        text = output[a:b]
        found = re.search(r"duration: [\d.]+ ms  plan:\s*\n", text)
        if not found:
            continue
        plan, end = json.JSONDecoder().raw_decode(text[found.end():].lstrip())
        frames = [(f[0] or f[3], int(f[1] or f[4] or 0), (f[2] or "").strip()) for f in FRAME.findall(text[found.end() + end:])]
        name, line, what = frames[0] if frames else ("", 0, "")
        out.append({"depth": len(frames), "frame": name, "line": line, "what": what, "plan": plan["Plan"],
                    "text": plan.get("Query Text", ""), "children": []})
    return out


def tree(stmts):
    """A statement's children are the deeper statements that ended while it ran, i.e. since the last one at its depth."""
    pending = {}
    for s in stmts:
        d = s["depth"]
        s["children"] = pending.pop(d + 1, [])
        # Anything deeper still waiting ended inside a call this log did not report; keep it with this statement.
        for deeper in [k for k in pending if k > d + 1]:
            s["children"] += pending.pop(deeper)
        pending.setdefault(d, []).append(s)
    return [s for d in sorted(pending) for s in pending[d]]


def loop_bodies(siblings, volume):
    """Statements of one frame that ran inside a FOR loop are charged once per production row of the loop's query."""
    mult = [1.0] * len(siblings)
    for i, s in enumerate(siblings):
        if not s["what"].startswith("FOR over"):
            continue
        per_row = subtree_scale(s["plan"], volume)
        if per_row <= 1:
            continue
        j = i - 1
        # The loop's body is what this frame ran since its last statement above the FOR line.
        while j >= 0 and siblings[j]["frame"] == s["frame"] and siblings[j]["line"] > s["line"]:
            mult[j] *= per_row
            j -= 1
    return mult


def charge(siblings, volume, mult, worst, by):
    pages = rows = 0.0
    for s, m in zip(siblings, loop_bodies(siblings, volume)):
        here = mult * m
        p, r = plan_cost(s["plan"], volume, here, worst)
        cp, cr = charge(s["children"], volume, here * subtree_scale(s["plan"], volume), worst, by)
        f = by.setdefault(s["frame"] or "(the install itself)", [0.0, 0.0])
        f[0] += p
        f[1] += r
        pages += p + cp
        rows += r + cr
    return pages, rows


def production_reads(output, production_rows, production_pages, copy_rows):
    """The install's reads as production would charge them."""
    volume = Volume(production_rows, production_pages, copy_rows)
    worst, by = [0.0, ""], {}
    pages, rows = charge(tree(statements(output)), volume, 1.0, worst, by)
    return {
        "pages": round(pages),
        "rows": round(rows),
        "cost": round(pages + rows / ROWS_PER_PAGE),
        "worst": [round(worst[0]), worst[1]],
        "functions": {k: round(v[0] + v[1] / ROWS_PER_PAGE) for k, v in sorted(by.items(), key=lambda kv: -(kv[1][0] + kv[1][1] / ROWS_PER_PAGE))[:5]},
        "unknown": sorted(volume.unknown),
    }
