"""Outcome model: P(outcome | class, seat, depth, cover) by L2 multinomial logit, for small opens (O) and shoves (S); outcome values in bb against folding.
outcomes: 0 nobody continues (+pot) 1 the open is lost, nothing more (O) 2 stack lost 3 stack won 4 partial loss 5 partial win. An all in with a known equity is split into its two ends."""
from frame import *
from scipy.optimize import minimize
def rows(d):
    """-> list idx, outcome, weight, value"""
    raw, ev, eff, pot, amt, post = (d[c].values.astype(float) for c in ('raw', 'gain', 'eff', 'pot', 'amt', 'posted')); isO = (d.k == 'O').values; fx = d.eqv.values; I, Y, W, V = [], [], [], []
    def cls(v, i):
        if abs(v - pot[i]) < .03: return 0
        if isO[i] and abs(v + (amt[i] - post[i])) < .03: return 1
        r = v / (eff[i] - post[i])
        return 2 if r <= -.93 else 3 if r >= .9 else 4 if v < 0 else 5
    for i in range(len(raw)):
        e = fx[i]
        if e == e and .02 < e < .98 and abs(raw[i] - ev[i]) > 1e-9:
            win = raw[i] > ev[i]; o = (ev[i] - (e if win else 1 - e) * raw[i]) / ((1 - e) if win else e)
            if -eff[i] - 1.5 <= o <= 3 * eff[i] + 5:
                for v, w in ((raw[i], e if win else 1 - e), (o, 1 - e if win else e)): I.append(i); Y.append(cls(v, i)); W.append(w); V.append(v)
                continue
        I.append(i); Y.append(cls(raw[i], i)); W.append(1.); V.append(raw[i])
    return np.array(I), np.array(Y), np.array(W), np.array(V)
def softmax(a): a = a - a.max(1, keepdims=True); a = np.exp(a); return a / a.sum(1, keepdims=True)
def mfit(z, cnt, lam, b0=None):
    n, p = z.shape; K = cnt.shape[1]
    def f(b):
        B = b.reshape(p, K); P = softmax(z @ B); l = -(cnt * np.log(P + 1e-12)).sum() + lam * (B[1:] ** 2).sum() / 2 + 1e-3 * (B[0] ** 2).sum(); g = z.T @ (P * cnt.sum(1, keepdims=True) - cnt); g[1:] += lam * B[1:]; g[0] += 2e-3 * B[0]; return l, g.ravel()
    r = minimize(f, np.zeros(p * K) if b0 is None else b0, jac=True, method='L-BFGS-B', options=dict(maxiter=400, maxcor=20)); return r.x.reshape(p, K)
