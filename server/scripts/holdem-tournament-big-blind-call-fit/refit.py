#!/usr/bin/env python3
"""THE REPOSITORY FIT OF server/src/engine/HorseHoldemTournamentBigBlindCall.data.ts (fit 'holdem-tournament-big-blind-call' of
scripts/ops/horse-measured-table-fits.mjs; bbcall24, 2026-12-22). In a scratch folder only: the engine's class equity table (the
re-shove fit's dump_eq.mts), the pulled pages as rows, parse.py, fit.py, gen_data.py. Rows are sorted by hand time and id.
Usage: refit.py --pages <dir> --work <dir> --from <ISO> --to <ISO> --repo <repo root>"""
import argparse, json, os, subprocess, sys
H = os.path.dirname(os.path.abspath(__file__)); ap = argparse.ArgumentParser()
for a in ('--pages', '--work', '--from', '--to', '--repo'): ap.add_argument(a, required=True)
A = vars(ap.parse_args()); W = os.path.abspath(A['work']); REPO = os.path.abspath(A['repo'])
if W.startswith(os.path.join(REPO, 'server')): sys.exit('refit: the work folder is never under server/')
os.makedirs(W, exist_ok=True); at = lambda f: os.path.join(W, f)
def run(args, **kw):
    if subprocess.run(args, **kw).returncode != 0: sys.exit(f'refit: step failed: {os.path.basename(args[1])}')
with open(at('eq.json'), 'w') as f: run([os.path.join(REPO, 'server/node_modules/.bin/tsx'), os.path.join(H, '../holdem-tournament-short-stack-reshove-fit/dump_eq.mts'), REPO], cwd=os.path.join(REPO, 'server'), stdout=f)
E = json.load(open(at('eq.json'))); json.dump(dict(classes=E['classes'], order=E['order'], equity=[E['eq'][169 * i:169 * i + 169] for i in range(169)]), open(at('reference.json'), 'w'))
rows = []
for n in sorted(os.listdir(A['pages'])):
    if n.endswith('.json'): rows += [json.loads(r) if isinstance(r, str) else r for r in json.load(open(os.path.join(A['pages'], n)))]
rows.sort(key=lambda r: (str(r['t']), str(r['id'])))
with open(at('rows.ndjson'), 'w') as o:
    for r in rows: o.write(json.dumps(r) + '\n')
run([sys.executable, os.path.join(H, 'parse.py'), at('rows.ndjson'), at('events.pkl'), A['from'].replace(' ', 'T')[:19], A['to'].replace(' ', 'T')[:19]])
run([sys.executable, os.path.join(H, 'fit.py'), at('events.pkl'), at('reference.json'), W]); run([sys.executable, os.path.join(H, 'gen_data.py'), at('tables.json'), at('reference.json'), at('out.data.ts')]); sys.exit(0)
