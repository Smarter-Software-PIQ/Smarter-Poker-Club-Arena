"""169x169 preflop all-in equity table (phevaluator Monte Carlo). E[i][j] = equity of class i vs class j
(ties count half), averaged over uniformly drawn compatible combo pairs and boards. Usage: eqtable.py class-equity.json 16000 (needs phevaluator; its answer is committed, a refit does not run it)"""
import sys, random, numpy as np
from multiprocessing import Pool
from phevaluator import evaluate_cards
from cards import CLASSES, combos

N = int(sys.argv[2]) if len(sys.argv) > 2 else 4000
CB = [combos(i) for i in range(169)]

def row(i):
    rng = random.Random(1000 + i)
    out = np.zeros(169)
    for j in range(i, 169):
        pairs = [(a, b) for a in CB[i] for b in CB[j] if not (set(a) & set(b))]
        w = 0.0
        for _ in range(N):
            a, b = pairs[rng.randrange(len(pairs))]
            dead = set(a) | set(b)
            bd = []
            while len(bd) < 5:
                c = rng.randrange(52)
                if c not in dead:
                    dead.add(c); bd.append(c)
            x = evaluate_cards(a[0], a[1], *bd); y = evaluate_cards(b[0], b[1], *bd)
            w += 1.0 if x < y else (0.5 if x == y else 0.0)
        out[j] = w / N
    return i, out

if __name__ == '__main__':
    E = np.zeros((169, 169))
    with Pool(4) as p:
        for i, r in p.imap_unordered(row, range(169)):
            for j in range(i, 169):
                E[i, j] = r[j]; E[j, i] = 1 - r[j]
            E[i, i] = 0.5
    # class-equity.json: what feat.py reads (against any hand, the best 10% and the best 30%)
    import json
    n = np.array([len(c) for c in CB], float); any_ = (E * n).sum(1) / n.sum(); o = np.argsort(-any_); cw = np.cumsum(n[o]) / 1326
    def vs(top): w = np.zeros(169); q = o[cw <= top + 1e-9]; w[q] = n[q]; return (E * w).sum(1) / w.sum()
    json.dump(dict(any=[float(v) for v in any_], best10=[float(v) for v in vs(.10)], best30=[float(v) for v in vs(.30)]), open(sys.argv[1], 'w'))
    print('done')
