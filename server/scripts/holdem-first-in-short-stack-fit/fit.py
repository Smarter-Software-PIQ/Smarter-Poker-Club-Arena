"""Step 4 (frozen 2026-12-22, PLO lead-24 worker firstin24): every really played first-in small open (2.0-3.05 bb) and shove of a Horse, 3+ dealt, ante in play, 5-26 bb effective, NLH tournaments, hands dealt 2026-12-14 .. 2026-12-21 (Chicago).
Writes table.json (engine table), valuation-check.part.json (two-fold held out by event), prints the played-minus-priced table."""
from frame import *; import feat, json, sys
from outcomes import rows, softmax, mfit
import warnings; warnings.filterwarnings('ignore')
D = pd.read_pickle('D2.pkl'); D['cov'] = (D.dep > D.eff + .01).astype(float); D['eqv'] = pd.read_pickle('eq.pkl').reindex(D.index).values; D = D[D.hu == False]
for c in ('playersLeft', 'spotsPaid', 'entrants'): D[c] = D[c].astype(float)
far = (D.playersLeft - D.spotsPaid) / D.entrants.clip(lower=1); op = D.reentryOpen.eq(True) | D.lateRegistrationOpen.eq(True) | D.rebuyOpen.eq(True)
D['stage'] = np.select([D.playersLeft.isna(), op, D.playersLeft <= D.spotsPaid, far <= .02, far <= .1], ['no stage recorded', 'entry open', 'paid', 'within 2%', 'within 10%'], 'far')
ALL = D[(D.eff > 5) & (D.eff <= 26) & (D.ante > 0) & D.pot.notna()].copy(); T = ALL.tid.astype('category').cat.codes.values; ALL['half'] = np.random.default_rng(5).integers(0, 2, T.max() + 1)[T]
X = lambda d: feat.X(d.ci.values, d.eff, d.nb, (d.pos == 'SB').astype(float), np.zeros(len(d)), d['cov'], d.dep)
keep = [i for i in range(X(ALL.iloc[:5]).shape[1]) if i != 14 * 5 + 1]
def vf(d): t = (d.eff - d.posted).values; sb = (d.pos == 'SB').values.astype(float); C = feat.CF[d.ci.values]; return np.column_stack([np.ones(len(t)), t, sb, np.log(d.nb.values), d['cov'].values, C[:, 2], C[:, 1], t * sb / 10, t * C[:, 2] / 10, t * d['cov'].values / 10, C[:, 4]])
LAM = 200.; out = {}; checks = []; r5 = lambda a: [float(f'{v:.6g}') for v in np.ravel(a)]
for k in 'OS':
    d = ALL[ALL.k == k]; x = X(d)[:, keep]; y = d.gain.values; h = d.half.values; u = np.unique(d.u, return_inverse=True)[1]
    def lin(m):
        z = x[m]; P = np.eye(z.shape[1]) * LAM; P[0, 0] = 0; mu = z.mean(0); sd = z.std(0); sd[sd < 1e-9] = 1; mu[0] = 0; sd[0] = 1; z = (z - mu) / sd; I = np.linalg.inv(z.T @ z + P); b = I @ z.T @ y[m]; e = y[m] - z @ b; Z = np.zeros((u.max() + 1, z.shape[1])); np.add.at(Z, u[m], z * e[:, None]); return b, I @ (Z.T @ Z) @ I, mu, sd
    p = np.zeros(len(d))
    for a in (0, 1): b, V, mu, sd = lin(h != a); p[h == a] = (x[h == a] - mu) / sd @ b
    b, V, mu, sd = lin(np.ones(len(d), bool)); z = (x - mu) / sd
    i, yy, w, v = rows(d); K = 6; cnt = np.zeros((len(d), K)); np.add.at(cnt, (i, yy), w); use = [q for q in range(K) if cnt[:, q].sum() > 50]; B = mfit(z, cnt[:, use], 5.); F = vf(d); val = {}
    for q in range(2, 6): m = yy == q; A = F[i[m]]; val[q] = np.linalg.solve((A * w[m][:, None]).T @ A + np.eye(A.shape[1]) * 3, (A * w[m][:, None]).T @ v[m])
    # folded into raw features: beta on x directly (b0 absorbs the centring)
    braw = b / sd; braw[0] = b[0] - (b[1:] * mu[1:] / sd[1:]).sum(); Braw = B / sd[:, None]; Braw[0] = B[0] - (B[1:] * (mu[1:] / sd[1:])[:, None]).sum(0)
    L = np.linalg.cholesky(V + np.eye(len(b)) * 1e-12)  # se(x) = |L' z|
    P = softmax(z @ B); print(k, len(d), 'shape: predicted v real shares', P.mean(0).round(3), (cnt[:, use].sum(0) / cnt.sum()).round(3))
    for q in (2, 3): print('  outcome', q, 'by depth', [(lo, round(P[g][:, use.index(q)].mean(), 3), round(cnt[g][:, q].mean(), 3)) for lo, hi in ((5, 10), (10, 15), (15, 20), (20, 26)) for g in [((d.eff > lo) & (d.eff <= hi)).values] if g.sum() > 200], 'by stage', {s: (round(P[g][:, use.index(q)].mean(), 3), round(cnt[g][:, q].mean(), 3)) for s in d.stage.unique() for g in [(d.stage == s).values]})
    out['open' if k == 'O' else 'shove'] = dict(n=len(d), horses=int(u.max() + 1), beta=r5(braw), mean=r5(mu), sd=r5(sd), chol=[r5(L[j, :j + 1]) for j in range(len(b))], outcomes=use, logit=[r5(Braw[:, q]) for q in range(len(use))], values={str(q): r5(val[q]) for q in range(2, 6)})
    d = d.assign(r=y - p, p=p, size=pd.cut(d.eff, [5, 8, 10, 12, 15, 20, 26]).astype(str), role=d.sg + np.where(d['cov'] == 1, ' covers', ' covered'), hand=pd.read_pickle('cg.pkl').reindex(d.index)); nm = 'open' if k == 'O' else 'shove'
    for dim in ('size', 'role', 'stage', 'hand', 'bty', 'live'):
        for key, t in d.groupby(dim):
            a, s, n = cl(t.r, t.u); bad = n >= 300 and abs(a) > .1 + 2 * s; checks.append(dict(dimension=dim, **{'class': f'{nm} {key}'}, n=n, diff=round(a, 4), se=round(s, 4), realised=round(t.gain.mean(), 3))); print(f'  {nm} {dim} {key}: n {n} played {t.gain.mean():+.2f} priced {t.p.mean():+.2f} diff {a:+.3f} +/- {s:.3f}', '** OUT' if bad else '')
json.dump(checks, open('valuation-check.part.json', 'w'), indent=1)
# evidence: which class in which cell was really played (B: opened by at least 15% as well)
band = lambda e: np.select([e <= 10, e <= 12.001, e <= 15.001, e <= 20.001, e <= 25], [0, 1, 2, 3, 4], 9); D['band'] = band(D.eff); ev = {}
E = D[(D.ante > 0) & (D.eff > 10) & (D.eff <= 25)].copy(); E['late'] = E.sg.isin(['CO', 'BTN', 'SB']) & (E['cov'] == 1)
# a covering Horse in the three late seats: classes are counted over the three seats and 10-15 bb as one cell (few hands per class); every other cell by itself.
E['cc'] = np.where(E.late, 'late|1|' + np.where(E.band <= 2, '12', E.band.astype(str)), E.sg + '|' + E['cov'].astype(int).astype(str) + '|' + E.band.astype(str)); E['key'] = E.sg + '|' + E['cov'].astype(int).astype(str) + '|' + E.band.astype(str)
agg = dict(o=lambda v: int((v == 'O').sum()), f=lambda v: int((v == 'F').sum()), s=lambda v: int((v == 'S').sum())); C1 = E.groupby(['cc', 'ci']).k.agg(**agg).reset_index(); C2 = E.groupby(['key', 'cc']).k.agg(**agg).reset_index()
A, BB = {}, {}
for r in C2.itertuples():
    sg, cv, bd = r.key.split('|'); c = C1[C1.cc == r.cc]
    if r.o < 100: continue
    if cv == '1' and sg in ('CO', 'BTN', 'SB') and int(bd) <= (2 if sg == 'CO' else 3) and r.s >= 50: A[r.key] = set(c[(c.o >= 10) & (c.s >= 3)].ci)
    q = set(c[(c.o >= 10) & (c.o / (c.o + c.f) >= .15)].ci)
    if q: BB[r.key] = q
hx = lambda s: ''.join('%x' % sum((1 << b) for b in range(4) if q * 4 + b in s) for q in range(43))
print('evidence A', {k: len(v) for k, v in A.items()}); print('evidence B', {k: len(v) for k, v in BB.items()})
json.dump(dict(schema='horse-first-in-short-stack-price/v1', window='hands dealt 2026-12-14 .. 2026-12-21 (Chicago)', classFeatures=[r5(c) for c in feat.CF], open=out['open'], shove=out['shove'], playedAgainstShove={k: hx(v) for k, v in sorted(A.items())}, playedAgainstFold={k: hx(v) for k, v in sorted(BB.items())}), open('table.json', 'w'))
import os; print('table bytes', os.path.getsize('table.json'))
