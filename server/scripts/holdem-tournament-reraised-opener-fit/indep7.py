#!/usr/bin/env python3
"""reraise25 B1: the option's three prices calculated without engine code, and without the fit's own helpers, from fit7.json, the class equity table and the
law's node list. Usage: indep7.py <fit7.json> <out.indep.json>. Made-up spots, no real hand."""
import json, math, sys, os, itertools
import numpy as np
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from model import CLASSES, CI, EQ, NC, PLACE, ORDER, COMBOS, canon
F = json.load(open(sys.argv[1])); r4 = lambda x: float(f'{x:.4g}')
W = {k: np.array([r4(x) for x in c['w']]) for k, c in F['ranges'].items() if c['own']}
LP = np.log(PLACE); G = LP - (LP * NC).sum() / NC.sum(); cut = lambda x, e: sum(1 for v in e if x >= v)
def price(s):
    d, z, p = cut(s['depthBB'], F['depth_edges']), cut(s['sizeRatio'], F['size_edges']), cut(s['actedAfterOpen'], F['pos_edges']); b = f"raise|{d}"
    cell = next((k for k in (f"{b}|{s['seat']}|{z}|{p}", f"{b}|{s['seat']}|{z}", f"{b}|{s['seat']}", b) if k in W), 'raise')
    h = CI[s['hero']]; k0, k1 = canon(s['hero']); left = np.array([sum(1 for c in COMBOS[v] if k0 not in c and k1 not in c) for v in range(169)], float)
    r = W[cell] * np.exp(F['beta'] * G[h] * G); P, H, V, bf = s['potBB'], s['heroAddBB'], s['villainAddBB'], s['bubbleAllIn']; o = V / (P + H + V); a = F['answer']
    m = r * left / (r * left).sum(); eq = float((m * EQ[h]).sum()); win = EQ[h] * (P + V) - bf * (1 - EQ[h]) * H
    c = np.array([1 / (1 + math.exp(-(a[0] + a[1] * o + a[2] * x + a[3] * o * x + a[4] * x * x + a[5] * math.log(s['sizeRatio'])))) for x in LP])
    horse = float((m * ((1 - c) * P + c * win)).sum()); f = F['people']['fold']; keep = (1 - f) * (r * NC).sum(); t = np.zeros(169)
    for i in ORDER:
        n = min(r[i] * NC[i], keep); t[i] = n / NC[i]; keep -= n
    ep = float((t * left * EQ[h]).sum() / (t * left).sum()); people = f * P + (1 - f) * (ep * (P + V) - bf * (1 - ep) * H)
    pos = 'ip' if s['inPosition'] else 'oop'; R = F['realisation']; rc = next(k for k in (f"{pos}|{cut(s['spr'], F['spr_edges'])}", pos, 'all') if R[k]['own']); q = min(1.0, R[rc]['r'] * eq)
    return dict(horse=horse, people=people, call=q * P - s['bubbleCall'] * (1 - q) * s['callBB'], equityCall=eq, rangeCell=cell, realisationCell=rc)
hs = ['JJ', 'TT', '77', '22', 'AQs', 'AQo', 'AJs', 'ATo', 'A5s', 'KQs', 'KJo', 'QTs', 'T9s', '65s', '72o']; out = []; j = 0
for depth, seat, ratio, acted, bub in itertools.product((12, 17, 24.9, 25, 33, 40), ('sb', 'bb', 'other'), (2.2, 3.0, 4.0), (1, 4, 8), (1.0, 1.6)):
    op = 2.1; to = round(op * ratio, 4)
    if to >= depth - 0.5: continue
    pot = op + to + (1.0 if seat == 'sb' else 0.5 if seat == 'bb' else 1.5) + 1.0; call = to - op; j += 1
    s = dict(hero=hs[j % len(hs)], depthBB=depth, seat=seat, sizeRatio=to / op, actedAfterOpen=acted, potBB=pot, callBB=call, heroAddBB=depth - op, villainAddBB=depth - to, inPosition=seat != 'other', spr=(depth - to) / (pot + call), bubbleCall=1 + (bub - 1) / 2, bubbleAllIn=bub)
    out.append(dict(spot=s, want=price(s)))
json.dump(dict(source='reraise25/fit/indep7.py from fit7.json (no engine code)', peopleFold=F['people'], nodes=out), open(sys.argv[2], 'w'), indent=1); print(len(out))
