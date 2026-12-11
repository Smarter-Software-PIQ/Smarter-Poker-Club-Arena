"""Build (1) the response-frequency lookup (each player counted once, refusal + fallback, own-record override) and
(2) the realisation model R(SPR bucket, IP/OOP) from Horse-vs-Horse two-way flops. Usage: model.py <data dir>"""
import sys, pickle, itertools, hashlib, collections, json
import numpy as np
from phevaluator import evaluate_cards

D = sys.argv[1]
P = pickle.load(open(f'{D}/parsed.pkl', 'rb'))
counts = P['counts']

# ---- frequency levels ----
def lv_keys(cell):
    pool, L, fa, role, sz, nb, d = cell
    return [(0, pool, L, fa, role, sz, nb, d), (1, pool, L, fa, role, sz, d), (2, pool, L, fa, role, sz, 0 if d <= 2 else 1),
            (3, pool, L, fa, role, sz), (4, pool, L, fa, role)]

agg = collections.defaultdict(lambda: collections.defaultdict(lambda: np.zeros(4)))
for cell, per in counts.items():
    for k in lv_keys(cell):
        for u, c in per.items():
            agg[k][u] += np.array(c, float)
table = {}
for k, per in agg.items():
    n = np.array([v.sum() for v in per.values()])
    tot = n.sum()
    freqs = np.array([v / v.sum() for v in per.values()])
    table[k] = dict(nplayers=len(per), nobs=int(tot), maxshare=float(n.max() / tot), freq=freqs.mean(0),
                    own={u: v.copy() for u, v in per.items()})
pickle.dump(table, open(f'{D}/freq.pkl', 'wb'))
ok = sum(1 for v in table.values() if v['nplayers'] >= 8 and v['maxshare'] <= 0.3)
print('freq keys', len(table), 'usable', ok)

# ---- realisation fit ----
def flop_equity(a, b, flop):
    dead = set(a) | set(b) | set(flop)
    rest = [c for c in range(52) if c not in dead]
    w = 0.0; n = 0
    for t, r in itertools.combinations(rest, 2):
        x = evaluate_cards(a[0], a[1], *flop, t, r); y = evaluate_cards(b[0], b[1], *flop, t, r)
        w += 1.0 if x < y else 0.5 if x == y else 0.0; n += 1
    return w / n

def sprb(x):
    return 0 if x < 1 else 1 if x < 3 else 2 if x < 6 else 3 if x < 12 else 4

rows = []
for r in P['rfit']:
    if None in r['end']:
        continue
    e0 = flop_equity(r['cards'][0], r['cards'][1], r['flop'])
    spr = min(r['behind']) / r['pot']
    for i in (0, 1):
        e = e0 if i == 0 else 1 - e0
        W = (r['end'][i] - r['behind'][i]) / r['pot']
        ip = r['seats'][i] != r['first']
        rows.append((r['hand'], sprb(spr), ip, e, W))
half = lambda h: int(hashlib.sha256(('half' + h).encode()).hexdigest()[0], 16) < 8
R = {}; rep = []
rng = np.random.default_rng(3)
for b in range(5):
    for ip in (False, True):
        sel = [x for x in rows if x[1] == b and x[2] == ip]
        if not sel:
            continue
        e = np.array([x[3] for x in sel]); W = np.array([x[4] for x in sel])
        r_all = W.sum() / e.sum()
        hands = sorted(set(x[0] for x in sel))
        idx = collections.defaultdict(list)
        for j, x in enumerate(sel):
            idx[x[0]].append(j)
        boots = []
        for _ in range(400):
            pick = rng.choice(len(hands), len(hands))
            js = [j for p in pick for j in idx[hands[p]]]
            boots.append(W[js].sum() / e[js].sum())
        A = [j for j, x in enumerate(sel) if half(x[0])]; B = [j for j, x in enumerate(sel) if not half(x[0])]
        rA = W[A].sum() / e[A].sum() if A else float('nan')
        oos = (float((W[B] - rA * e[B]).mean()), float((W[B] - rA * e[B]).std() / max(1, np.sqrt(len(B))))) if B else None
        R[(b, ip)] = float(r_all)
        rep.append(dict(spr=b, ip=ip, n=len(sel), R=round(r_all, 3), se=round(float(np.std(boots)), 3), R_halfA=round(rA, 3), oos_mean_resid=oos, nB=len(B)))
# pooled fallback across IP for thin cells
for x in rep:
    print(x)
pickle.dump(dict(R=R, rep=rep), open(f'{D}/rfit.pkl', 'wb'))
json.dump(rep, open(f'{D}/rfit.json', 'w'), indent=1)
