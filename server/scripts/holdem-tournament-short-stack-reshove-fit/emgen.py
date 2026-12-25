#!/usr/bin/env python3
"""reshove22: the multiway all-in tables for holdemTournamentShortStackReshoveIsPricedWithOverCalls.
EM[k][h][cell] = hero class h's share (ties split) of a (k+1)-way all-in pot against k players, each holding a hand from the top
T[i] of all hands (STRENGTH_ORDER, combos weighted, partial last class, card removal applied), k = 2 (E3) and 3 (E4); cells are
the sorted band-index tuples i <= j (<= l). Monte Carlo, a fixed seed per cell, N deals. Pure computation (no hand data).
Usage: emgen.py out.json N3 N4"""
import sys, random, json, itertools, multiprocessing as mp
import os
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))  # model.py (ref/engine_eq.json from dump_eq.mts)
from model import CLASSES, COMBOS, ORDER, NC
class gval:  # the seven-card evaluator (a copy of the lane grader's, reshove22/job/gv/gval.py)
    pass
def ev7(cs):
    rc = [0] * 13; sc = [0] * 4
    for r, s in cs: rc[r] += 1; sc[s] += 1
    fl = -1
    for s in range(4):
        if sc[s] >= 5: fl = s
    def straight(rs):
        m = 0
        for r in rs: m |= 1 << r
        m2 = (m << 1) | 1 if m & (1 << 12) else m << 1
        for hi in range(13, 3, -1):
            if (m2 >> (hi - 4)) & 31 == 31: return hi
        return 0
    if fl >= 0:
        fr = sorted([r for r, s in cs if s == fl], reverse=True); s8 = straight(fr)
        if s8: return (8, s8)
    quads = [r for r in range(12, -1, -1) if rc[r] == 4]; trips = [r for r in range(12, -1, -1) if rc[r] == 3]; pairs = [r for r in range(12, -1, -1) if rc[r] == 2]
    if quads: return (7, quads[0], max(r for r in range(13) if rc[r] and r != quads[0]))
    if trips and (len(trips) > 1 or pairs): return (6, trips[0], max(trips[1:] + pairs))
    if fl >= 0: return (5, *fr[:5])
    s4 = straight([r for r in range(13) if rc[r]])
    if s4: return (4, s4)
    singles = [r for r in range(12, -1, -1) if rc[r] == 1]
    if trips: return (3, trips[0], *singles[:2])
    if len(pairs) >= 2: return (2, pairs[0], pairs[1], max([r for r in range(13) if rc[r] and r not in pairs[:2]]))
    if pairs: return (1, pairs[0], *singles[:3])
    return (0, *singles[:5])
def from_id(k):  # deck id r*4+s with RANKS 'AKQJT98765432' -> (rank 12..0, suit)
    return (12 - k // 4, k % 4)
gval.ev7 = staticmethod(ev7); gval.from_id = staticmethod(from_id)
T = [0.04, 0.08, 0.14, 0.22, 0.35, 0.55, 1.0]
def band(t):
    left = t * 1326.0; out = []
    for i in ORDER:
        if left <= 1e-9: break
        take = min(NC[i], left); w = take / NC[i]
        out += [(c, w) for c in COMBOS[i]]; left -= take
    return out
BANDS = [band(t) for t in T]
N3, N4 = int(sys.argv[2]), int(sys.argv[3])
def cell(args):
    h, idx = args
    k = len(idx); N = N3 if k == 2 else N4
    rng = random.Random(hash((h,) + idx) & 0xffffffff if False else (h * 1000003 + sum(i * 31 ** p for p, i in enumerate(idx)) * 7 + k))
    hc = COMBOS[h][0]
    pools = []
    for i in idx:
        A = [(c, w) for c, w in BANDS[i] if not set(c) & set(hc)]; pools.append(([c for c, w in A], [w for c, w in A]))
    won = 0.0
    for _ in range(N):
        used = set(hc); hands = [hc]
        for cs, ws in pools:
            while True:
                a = rng.choices(cs, weights=ws)[0]
                if not set(a) & used: break
            hands.append(a); used |= set(a)
        deck = [x for x in range(52) if x not in used]
        bd = [gval.from_id(x) for x in rng.sample(deck, 5)]
        s = [gval.ev7([gval.from_id(x[0]), gval.from_id(x[1])] + bd) for x in hands]
        best = max(s); w = [q for q in range(len(s)) if s[q] == best]
        if 0 in w: won += 1.0 / len(w)
    return (h, idx, round(won / N, 4))
if __name__ == '__main__':
    c3 = list(itertools.combinations_with_replacement(range(len(T)), 2)); c4 = list(itertools.combinations_with_replacement(range(len(T)), 3))
    jobs = [(h, c) for h in range(169) for c in c3 + c4]
    with mp.Pool(16) as p: res = p.map(cell, jobs, chunksize=16)
    D = {(h, c): v for h, c, v in res}
    out = dict(T=T, classes=CLASSES, N3=N3, N4=N4, cells3=[list(c) for c in c3], cells4=[list(c) for c in c4],
               e3=[[D[(h, c)] for c in c3] for h in range(169)], e4=[[D[(h, c)] for c in c4] for h in range(169)])
    json.dump(out, open(sys.argv[1], 'w'))
    print('cells', len(res)); sys.exit(0)
