#!/usr/bin/env python3
"""THE REPOSITORY FIT OF server/src/engine/HorseHoldemFirstInShortStackPrice.data.ts (fit 'holdem-first-in-short-stack' of
scripts/ops/horse-measured-table-fits.mjs; PLO lead-24 firstin24, 2026-12-22). Runs the scripts of this folder, in the order the
table was built, on pages of the pull kind 'nlh-tournament-first-in' (first-in-export.sql), into a scratch work folder only:
  1 pages -> raw/rows.jsonl.gz (hand time, then id), horses.txt, tours.jsonl   2 class-equity.json (committed; eqtable.py made it)
  3 dataset.py (first-in decisions)   4 frame.py (actions, hand types, all-in equities)   5 fit.py (table.json)   6 gen_data.py
Usage: refit.py --pages <dir> --work <dir> [--from <ISO> --to <ISO>]"""
import argparse, glob, gzip, json, os, shutil, subprocess, sys
H = os.path.dirname(os.path.abspath(__file__)); ap = argparse.ArgumentParser()
for a in ('--pages', '--work'): ap.add_argument(a, required=True)
for a in ('--from', '--to'): ap.add_argument(a)
A = ap.parse_args(); W = os.path.abspath(A.work); os.makedirs(W + '/raw', exist_ok=True)
for f in ('cards', 'eqtable', 'feat', 'dataset', 'frame', 'outcomes', 'fit', 'gen_data'): shutil.copy(f'{H}/{f}.py', W)
rows = [r if not isinstance(r, str) else json.loads(r) for p in sorted(glob.glob(os.path.join(os.path.abspath(A.pages), '*.json'))) if not p.endswith('WINDOW') for r in json.load(open(p))]
rows.sort(key=lambda r: (r['ca'], r['id'])); hz, tr = set(), {}
with gzip.open(W + '/raw/rows.jsonl.gz', 'wt', compresslevel=3) as g:
    for r in rows: hz |= set(r.pop('hz', None) or []); tr[r['tid']] = dict(id=r['tid'], ty=r.pop('ty', None), aof=bool(r.pop('aof', False))); g.write(json.dumps(r) + '\n')
open(W + '/horses.txt', 'w').write('\n'.join(sorted(hz))); open(W + '/tours.jsonl', 'w').write('\n'.join(json.dumps(t) for t in tr.values())); print('hands', len(rows), 'horses', len(hz), flush=True)
def run(*a):
    if subprocess.run([sys.executable, *a], cwd=W).returncode: sys.exit(f'refit: step failed: {a[0]}')
shutil.copy(f'{H}/class-equity.json', W)
run('dataset.py'); run('frame.py'); run('fit.py'); run('gen_data.py', 'table.json', 'out.data.ts'); print('refit: wrote', W + '/out.data.ts')
