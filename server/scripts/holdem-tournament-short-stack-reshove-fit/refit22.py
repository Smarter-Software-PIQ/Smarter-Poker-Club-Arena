#!/usr/bin/env python3
"""THE REPOSITORY FIT OF server/src/engine/HorseHoldemTournamentShortStackReshoveOverCalls.data.ts (fit
'holdem-tournament-short-stack-reshove-over-calls' of scripts/ops/horse-measured-table-fits.mjs; fitfix24, 2026-12-21).

The table was built in the reshove22 lane (2026-12-21) by parse22.py -> fit22.py -> emgen.py -> gen22_data.py on the lane's
read-only export; this driver runs the same four scripts, unchanged in what they compute, on pages of the pull kind
'nlh-tournament-reshove' (scripts/ops/horse-measured-table-pull.mjs, reshove-over-calls-export.sql here), into a scratch work folder only:
  1  the engine's 169 x 169 class equity table (dump_eq.mts through the server's tsx) -> WORK/engine_eq.json
     (model.py reads it through RESHOVE_ENGINE_EQ; nothing under ref/ is committed)
  2  the pulled JSON-array pages -> WORK/rows.ndjson (the lane export's one-row-per-line form), sorted by hand time and id
  3  parse22.py rows.ndjson events.pkl      (each hand once; nothing from Dec 21 Chicago on)
  4  fit22.py events.pkl fit22.json FROM CUT (each player counted once, the 30% one-player rule, measured shrinkage)
  5  emgen.py em.json 4000 2500             (the computed multiway all-in table: no hand data, fixed seed per cell)
  6  gen22_data.py fit22.json em.json out.data.ts
Usage: refit22.py --pages <dir> --work <dir> --from <ISO> --to <ISO> --repo <repo root>
The work folder is never under server/ (the fits module refuses it)."""
import argparse, json, os, subprocess, sys
HERE = os.path.dirname(os.path.abspath(__file__))
ap = argparse.ArgumentParser()
for a in ('--pages', '--work', '--from', '--to', '--repo'): ap.add_argument(a, required=True)
A = ap.parse_args()
work = os.path.abspath(A.work)
if '/server/' in work + '/' and work.startswith(os.path.join(os.path.abspath(A.repo), 'server')):
    sys.exit('refit22: the work folder is never under server/')
os.makedirs(work, exist_ok=True)
iso19 = lambda x: x.replace(' ', 'T')[:19]
env = dict(os.environ, RESHOVE_ENGINE_EQ=os.path.join(work, 'engine_eq.json'))
def run(args, **kw):
    r = subprocess.run(args, env=env, **kw)
    if r.returncode != 0: sys.exit(f'refit22: step failed: {args[:2]}')
eq = os.path.join(work, 'engine_eq.json')
if not os.path.exists(eq):
    with open(eq + '.tmp', 'w') as f:
        run([os.path.join(A.repo, 'server/node_modules/.bin/tsx'), os.path.join(HERE, 'dump_eq.mts'), A.repo],
            cwd=os.path.join(A.repo, 'server'), stdout=f)
    os.replace(eq + '.tmp', eq)
rows = os.path.join(work, 'rows.ndjson')
# rows in a FIXED order (hand time, then id): the export has no ORDER BY, and fit22.py's realisation SE is a bootstrap over
# players in the order they first appear (seed 11), so the database's row order would otherwise move the realisation
# shrinkage weights (the stored table's two realisation cells 0|0 and 0|1 were built in the lane's file order)
allrows = []
for name in sorted(os.listdir(A.pages)):
    if not name.endswith('.json'): continue
    allrows += [r if not isinstance(r, str) else json.loads(r) for r in json.load(open(os.path.join(A.pages, name)))]
allrows.sort(key=lambda r: (str(r['t']), str(r['id'])))
with open(rows, 'w') as out:
    for r in allrows: out.write(json.dumps(r) + '\n')
py = sys.executable
run([py, os.path.join(HERE, 'parse22.py'), rows, os.path.join(work, 'events.pkl')])
run([py, os.path.join(HERE, 'fit22.py'), os.path.join(work, 'events.pkl'), os.path.join(work, 'fit22.json'), iso19(A.__dict__['from']), iso19(A.to)])
if not os.path.exists(os.path.join(work, 'em.json')):
    run([py, os.path.join(HERE, 'emgen.py'), os.path.join(work, 'em.json'), '4000', '2500'])
run([py, os.path.join(HERE, 'gen22_data.py'), os.path.join(work, 'fit22.json'), os.path.join(work, 'em.json'), os.path.join(work, 'out.data.ts')])
print('refit22: wrote', os.path.join(work, 'out.data.ts'))
