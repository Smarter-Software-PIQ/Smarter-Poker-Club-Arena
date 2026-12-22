"""Step 3: the decision table: S = a shove (all in, or a raise of at least 80% of the effective stack), O = a small open (at most 3.05 bb), F = a fold; hand type; the all-in equity where the hand was all in."""
import pickle, numpy as np, pandas as pd, collections, math
from cards import CLASSES, class_name
CI = {class_name(i): i for i in range(169)}; NC = np.array([6 if a == b else 4 if s else 12 for a, b, s in CLASSES], float); E = np.load('eq169_16k.npy')
def cl(v, k):
    v = np.asarray(v, float); n = len(v)
    if n < 2: return (v.mean() if n else np.nan), np.nan, n
    m = v.mean(); _, g = np.unique(np.asarray(k), return_inverse=True); s = np.bincount(g, v - m); G = len(s); return m, math.sqrt((s ** 2).sum() * G / max(1, G - 1)) / n, n
def grp(ci):
    hi, lo, s = CLASSES[ci]
    if hi == lo: return 'TT+' if hi >= 8 else '66-99' if hi >= 4 else '22-55'
    if hi == 12: return 'AK/AQ' if lo >= 10 else 'AJ/AT' if lo >= 8 else ('Axs' if s else 'Axo')
    if lo >= 8: return 'BWs' if s else 'BWo'
    return 'suited rest' if s else 'offsuit rest'
if __name__ == '__main__':
    import glob, gzip, json
    R = pickle.load(open('ds.pkl', 'rb')); D = pd.DataFrame([{k: v for k, v in r.items() if k not in ('ts', 'uu', 'people', 'stk', 'r1')} for r in R])
    for k in ('format', 'entrants', 'playersLeft', 'spotsPaid', 'reentryOpen', 'lateRegistrationOpen', 'rebuyOpen', 'finalTable', 'satellite', 'inMoney'): D[k] = [r['ts'].get(k) for r in R]
    D['ci'] = D.cls.map(CI).astype(int); D['hu'] = D.n == 2
    D['sg'] = np.where(D.hu, 'HU', np.where(D.pos == 'SB', 'SB', np.where(D.nb <= 2, 'BTN', np.where(D.nb == 3, 'CO', np.where(D.nb == 4, 'HJ', np.where(D.nb == 5, 'LJ', 'EP'))))))
    D['k'] = np.where((D.act == 'all_in') | ((D.act == 'raise') & (D.amt >= .8 * D.eff)), 'S', np.where((D.act == 'raise') & (D.amt <= 3.05), 'O', np.where(D.act == 'raise', 'R', np.where(D.act == 'call', 'L', 'F')))); D.to_pickle('D2.pkl')
    pd.Series([grp(c) for c in D.ci], index=D.index).to_pickle('cg.pkl'); need = {(r['h'], r['s']): i for i, r in enumerate(R) if r['ai'] and r['act'] in ('all_in', 'raise')}; q = {}
    for p in glob.glob('raw/*.gz'):
        for l in gzip.open(p, 'rt'):
            h = json.loads(l)
            for f in h['f'] or []:
                j = need.get((h['id'], f[0]))
                if j is not None and f[5] is not None: q[j] = float(f[5])
    pd.Series(q).to_pickle('eq.pkl')
