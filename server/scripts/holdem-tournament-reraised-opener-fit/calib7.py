#!/usr/bin/env python3
"""reraise25: the calibration fixture of the law: per pricing cell of fit7.json, its fit nodes' opener-class counts and, pooled by depth and by the opener's
strength band, the observed class-level equity against the re-raiser's real class (SE clustered by re-raiser). Counts and equities only.
Usage: calib7.py <fit7.json> <nodes.pkl> <out.calib.json>"""
import json, pickle, sys, os, math, collections
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from model import *
F = json.load(open(sys.argv[1])); own = {k for k, c in F['ranges'].items() if c['own']}; H = collections.defaultdict(collections.Counter); A = collections.defaultdict(list)
for n in pickle.load(open(sys.argv[2], 'rb')):
    if n['jam3'] or not n['o_amt'] > 0 or not F['cut_from'] <= n['t'] < F['cut']: continue
    o, x = CI.get(norm_cls(n['oc'] or '')), CI.get(norm_cls(n['xc'] or ''))
    if o is None or x is None: continue
    d = dbin(n['eff']); b = f"raise|{d}|{n['seat3']}|{sbin(n['x_amt'] / n['o_amt'], F['size_edges'])}"; p = n['behind']
    ks = ([f"{b}|{sbin(p, F['pos_edges'])}"] if p is not None and p >= 1 else []) + [b, b.rsplit('|', 1)[0], f'raise|{d}', 'raise']; k = next(q for q in ks if q in own)
    H[k][CLASSES[o]] += 1
    band = sbin(PLACE[o], [0.05, 0.20]); A[f'depth {d}'].append((n['x_uid'], EQ[o, x])); A[f'band {band}'].append((n['x_uid'], EQ[o, x]))
P = {}
for g, r in A.items():
    m = sum(e for _, e in r) / len(r); by = collections.defaultdict(float)
    for u, e in r: by[u] += e - m
    P[g] = dict(n=len(r), obs=round(m, 6), se=round(math.sqrt(sum(v * v for v in by.values())) / len(r), 6))
json.dump(dict(source='reraise25/fit/calib7.py', cut=F['cut'], pooled=P, hist={k: dict(v) for k, v in sorted(H.items())}), open(sys.argv[3], 'w'), separators=(',', ':')); print(P, len(H))
