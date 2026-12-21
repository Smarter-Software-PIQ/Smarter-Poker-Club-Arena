#!/usr/bin/env python3
"""rangeclass24 B1 independent calculation for the law test: reads ONLY fit6.json (the fit output the data file is generated from) and the
class equity table; imports no engine code. Writes the .indep.json (cell lookups, tilted per-class equities, realisation cells; not real hands)
and the .calib.json (H4: per own cell at every level, the fit sample's opener-class counts and observed class-level equity)."""
import json, sys, math, os, itertools
import numpy as np
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from model import CLASSES, CI, EQ, NC, PLACE, COMBOS, canon
F = json.load(open(sys.argv[1])); CAL = json.load(open(sys.argv[2])); OUT_I, OUT_C = sys.argv[3], sys.argv[4]
r4 = lambda x: float(f'{x:.4g}')
W = {k: np.array([r4(x) for x in c['w']]) for k, c in F['ranges'].items() if c['own']}
LP = np.log(PLACE); G = LP - (LP * NC).sum() / NC.sum()
def bucket(x, e):
    for i, v in enumerate(e):
        if x < v: return i
    return len(e)
def cell(kind, depth, seat, ratio, acted):
    d = bucket(depth, F['depth_edges']); keys = [f'{kind}|{d}|{seat}', f'{kind}|{d}']
    if kind == 'raise' and ratio is not None:
        z = bucket(ratio, F['size_edges']); keys.insert(0, f'{kind}|{d}|{seat}|{z}')
        if acted is not None and acted >= 1: keys.insert(0, f'{kind}|{d}|{seat}|{z}|{bucket(acted, F["pos_edges"])}')
    return next((k for k in keys if k in W), kind)
def eq(cellk, hero):
    kind = 'jam' if cellk.startswith('jam') else 'raise'
    r = W[cellk] * np.exp(F['beta'][kind] * G[hero] * G); r = r / r.max()
    k0, k1 = canon(CLASSES[hero]); num = den = 0.0
    for v in range(169):
        if not r[v] > 0: continue
        n = sum(1 for a, b in COMBOS[v] if a not in (k0, k1) and b not in (k0, k1))
        num += r[v] * n * EQ[hero, v]; den += r[v] * n
    return num / den
H = lambda h: [int(h.get(c, 0)) for c in CLASSES]   # opener-class counts in class order
cells = []
for kind, depth, seat, ratio, acted in itertools.product(('raise', 'jam'), (8, 18, 30, 55), ('sb', 'bb', 'other'), (None, 2.2, 3.0, 4.1), (None, 1, 3, 5, 8, 9)):
    if kind == 'jam' and (ratio is not None or acted is not None): continue
    cells.append(dict(kind=kind, depth=depth, seat=seat, ratio=ratio, acted=acted, cell=cell(kind, depth, seat, ratio, acted)))
eqs = []
keys = sorted(W); hs = [CI[c] for c in ('AA', 'KK', 'JJ', 'TT', 'AQs', 'AJo', 'KQs', 'T9s', '77', 'A5s', 'K9o', '54s', '22', '72o', 'J8o')]
for i, k in enumerate(keys):
    for h in (hs if i % 7 == 0 else hs[i % len(hs):i % len(hs) + 2]): eqs.append(dict(cell=k, hero=CLASSES[h], equity=round(eq(k, h), 12)))
real = []
for ip, spr in itertools.product((True, False), (0.0, 0.8, 1.6, 2.9, 4.0, 7.5, 20.0)):
    pos = 'ip' if ip else 'oop'; b = bucket(spr, F['spr_edges'])
    k = next((k for k in (f'{pos}|{b}', pos) if F['realisation'][k]['own']), 'all'); real.append(dict(ip=ip, spr=spr, cell=k, r=F['realisation'][k]['r']))
json.dump(dict(source='rangeclass24/fit/indep6.py from fit6.json (no engine code)', classes=CLASSES, g=[round(float(x), 12) for x in G], beta=F['beta'],
               cells=cells, equities=eqs, realisation=real), open(OUT_I, 'w'), indent=1)
json.dump(dict(source='rangeclass24/fit/fit6.py (fit sample of every own cell: opener-class counts, observed class-level equity of his real class, SE clustered by re-raiser)',
               cut=CAL['cut'], classes=CLASSES, cells={k: dict(n=c['n'], players=c['players'], obs=c['obs'], se=c['se'], hist=H(c['hist'])) for k, c in CAL['cells'].items()},
               priced={k: {bi: dict(n=b['n'], obs=b['obs'], se=b['se'], hist=H(b['hist'])) for bi, b in bands.items()} for k, bands in CAL['priced'].items()}),
          open(OUT_C, 'w'), separators=(',', ':'))
print(len(cells), len(eqs), len(real), len(CAL['cells']))
sys.stdout.flush(); os._exit(0)
