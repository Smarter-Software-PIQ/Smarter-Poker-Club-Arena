#!/usr/bin/env python3
"""THE REPOSITORY FIT OF server/src/engine/HorseHoldemTournamentReraisedOpenerAllInOwnLine.data.ts (fit 'holdem-tournament-reraised-opener-all-in-own-line'
of scripts/ops/horse-measured-table-fits.mjs; job ownline31, 2026-12-26): the engine's class equity table (dump_eq.mts), the pulled pages of kind
'nlh-tournament-reraise' -> nodes7.py (Horses only on both seats) -> line8.py, in a scratch work folder only (never under server/).
Usage: refit8.py --pages <dir> --work <dir> --from <ISO> --to <ISO> --repo <repo root>"""
import argparse, os, pickle, subprocess, sys
HERE = os.path.dirname(os.path.abspath(__file__)); ap = argparse.ArgumentParser()
for a in ('--pages', '--work', '--from', '--to', '--repo'): ap.add_argument(a, required=True)
A = vars(ap.parse_args()); work, repo = os.path.abspath(A['work']), os.path.abspath(A['repo'])
if (work + '/').startswith(os.path.join(repo, 'server') + '/'): sys.exit('refit8: the work folder is never under server/')
os.makedirs(work, exist_ok=True); eq = os.path.join(work, 'engine_eq.json'); os.environ['RERAISE_ENGINE_EQ'] = eq
if not os.path.exists(eq):
    with open(eq + '.tmp', 'w') as f: subprocess.run([os.path.join(repo, 'server/node_modules/.bin/tsx'), os.path.join(HERE, '../holdem-tournament-short-stack-reshove-fit/dump_eq.mts'), repo], cwd=os.path.join(repo, 'server'), stdout=f, check=True)
    os.replace(eq + '.tmp', eq)
sys.path.insert(0, HERE); sys.dont_write_bytecode = True
from nodes7 import nodes_of
t0, t1 = A['from'].replace(' ', 'T')[:19], A['to'].replace(' ', 'T')[:19]; w = lambda f: os.path.join(work, f)
pickle.dump(nodes_of(A['pages'], t0, t1), open(w('nodes7.pkl'), 'wb'))
for a in (['line8.py', w('nodes7.pkl'), w('line8.json'), t0, t1], ['line8.py', '--gen', w('line8.json'), w('out.data.ts')]): subprocess.run([sys.executable, '-B', os.path.join(HERE, a[0]), *a[1:]], check=True)
print('refit8: wrote', w('out.data.ts'))
