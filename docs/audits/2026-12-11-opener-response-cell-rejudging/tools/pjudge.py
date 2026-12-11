#!/usr/bin/env python3
"""Run the auditor's judge.py UNCHANGED via runpy with ONE lookup replaced (PLAN.md): when the hero's all-in is priced and the responder is
the first-in, non-all-in opener with nobody else in, his fold share comes from the corrected cell table. CELL=none runs fully unpatched.
Usage (cwd = data dir): [SUBSET=keys.txt] CELL=<table.pkl|none> pjudge.py <toolsdir> <eq.npy> <out.pkl>. Writes <out.pkl>.cell.pkl (per node: the cell used)."""
import sys, os, runpy, pickle, math
import numpy as np
TD, EQ, OUT = sys.argv[1:4]
sys.path.insert(0, TD)
import engine
CELL = os.environ.get('CELL', 'none')
log = {}
if CELL != 'none':
    C = pickle.load(open(CELL, 'rb')); TAB = C['table']; EDG = C['edges']
    def pb(p):
        for k, e in enumerate(EDG):
            if p < e: return k
        return len(EDG)
    orig = engine.Node.resp
    def resp(self, s, L, fa, nb, mult=None):
        key = f"{self.d['hand']}:{self.d['seat']}:{self.d['k']}"
        if fa and s == self.opp_main() and s not in self.allin and self.d['nraise'] == 1 and not [x for x in self.d['ent'] if x != s]:
            h = self.d['hist'].get(s, [])
            if len(h) == 1 and h[0][1] == 2 and h[0][0][1] == 0:
                nbk = h[0][0][5]
                o = self.row[s]; me = self.me
                matched = min(float(me[1]) + float(me[2]), float(o[1]) + float(o[2]))
                ar = matched - float(o[2]); ah = matched - float(me[2])
                if nbk >= 1 and ar > 0:
                    price = ar / (self.P0 + ah + ar); b = pb(price); g = min(int(nbk), 4); pool = self.pool(s); uid = self.d['uidmap'].get(s)
                    try: old = round(float(orig(self, s, L, fa, nb, mult)[0]), 4)
                    except Exception: old = None
                    for k in ((0, pool, g, b), (1, pool, b)):
                        e = TAB.get(k)
                        if not e or e['nplayers'] < 8 or e['maxshare'] > 0.3: continue
                        p = e['fold']; src = 'pool'
                        own = e['own'].get(uid)
                        if own is not None and own.sum() >= 10:
                            n = own.sum(); ov = own[0] / n
                            if abs(ov - p) > 2 * math.sqrt(max(p * (1 - p), 1e-9) / n): p = float(ov); src = 'own'
                        log[key] = dict(level=k[0], pool=pool, group=g, bucket=b, price=round(price, 4), fold=round(p, 4), players=e['nplayers'], src=src, old_fold=old)
                        return np.array([p, 1 - p, 0.0, 0.0])
                    g0 = orig(self, s, L, fa, nb, mult)
                    log[key] = dict(level='fallback_original', pool=pool, group=g, bucket=b, price=round(price, 4), fold=round(float(g0[0]), 4))
                    return g0
        return orig(self, s, L, fa, nb, mult)
    engine.Node.resp = resp
sys.argv = ['judge.py', '.', EQ, OUT]
runpy.run_path(f'{TD}/judge.py', run_name='__main__')
pickle.dump(log, open(OUT + '.cell.pkl', 'wb'))
