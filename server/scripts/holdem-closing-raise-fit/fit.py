#!/usr/bin/env python3
"""fit.py: the range table of holdemFlopTurnClosingRaiseCallIsPriced and the tests of what it may pool.
USAGE: python3 fit.py PULL_DIR OUT.json   (PULL_DIR: JSON arrays from pull.sql; needs cc, numpy)
Range: people's SHOWN first raises that close the betting (flop + turn), each player once. Checks on hands where every
card is known (Horse raisers): what shown hands miss, and which hand classes, wagers and stack depths may be pooled."""
import json, math, sys, collections
import numpy as np
from rows import rows, grid, idx, cl
R, B = rows(sys.argv[1]); NR = 6; TOP = .85
B = [b for b in B if b['cards'] and (b['horse'] or b['shown'])]
for b, (_, z) in zip(B, grid([(b['board'], None) for b in B])):
    rg = z[0]; n = (rg >= 0).sum(); b['rg'] = int(rg[idx(b['cards'])]); b['base'] = np.array([(rg == g).sum() / n for g in range(NR)])
R = [r for r in R if r['nw'] >= 2 and r['horse'] and r['rhorse'] and r['cards'] and r['rc'] and r['N'] == 1 and r['act'] != 'raise']
for r, (p, z) in zip(R, grid([(r['board'], r['cards']) for r in R])):
    rg, _, eq = z; r['s1'] = float(p); r['nr'] = np.array([((rg == g) & (eq >= 0)).sum() for g in range(NR)])
    r['w'] = np.array([eq[(rg == g) & (eq >= 0)].mean() if n else 0 for g, n in enumerate(r['nr'])]); r['te'] = float(eq[idx(r['rc'])])
    r['v'] = r['te'] * (r['F'] - r['rk']) - r['C']
def shareSE(q):  # one player is one observation
    u = collections.defaultdict(list)
    for b in q: u[b['uid']].append(np.eye(NR)[b['rg']])
    m = np.array([np.mean(v, 0) for v in u.values()]); return m.std(0, ddof=1) / len(m) ** .5
def shares(q):
    n = collections.Counter(b['uid'] for b in q); s = np.zeros(NR); base = np.zeros(NR)
    for b in q: s[b['rg']] += 1 / n[b['uid']]; base += b['base'] / n[b['uid']]
    return s, base, len(q), len(n), max(n.values()) / len(q)
node = lambda b: b['closing'] and b['nw'] == 2
P = [b for b in B if not b['horse'] and node(b)]; s, base, n, players, topShare = shares(P); dens = s / base
HS = [b for b in B if b['horse'] and b['shown'] and node(b)]; h, hb, *_ = shares(HS); hd = h / hb
E = lambda r, d: float((d * r['nr'] * r['w']).sum() / (d * r['nr']).sum())
for r in R: r['eH'] = E(r, hd); r['eP'] = E(r, dens)
A = [r for r in R if r['closing'] and r['nw'] == 2 and r['s1'] >= TOP]; ru = lambda q: [r['ruid'] for r in q]
shift, sse = cl([r['te'] - r['eH'] for r in A], ru(A))
def chi2p(x, k):  # upper tail of chi-square with k df
    a = k / 2; x = x / 2
    if x <= 0: return 1.
    t = math.exp(-x + a * math.log(x) - math.lgamma(a + 1)); s_ = t; i = 1
    while t > 1e-12 * s_ and i < 5000: t *= x / (a + i); s_ += t; i += 1
    return max(0., 1 - s_)
def same(groups):  # do group means agree? [(mean, se)]
    w = np.array([1 / g[1] ** 2 for g in groups]); m = np.array([g[0] for g in groups]); mu = (w * m).sum() / w.sum(); x = float((w * (m - mu) ** 2).sum())
    return dict(chi2=round(x, 2), df=len(groups) - 1, p=round(chi2p(x, len(groups) - 1), 4))
# people, flop against turn: permute the street over players' raises
def dist(q): z = shares(q)[0]; return z / z.sum()
f = [b for b in P if b['st'] == 'f']; t = [b for b in P if b['st'] == 't']; d0 = np.abs(dist(f) - dist(t)).sum(); rng = np.random.default_rng(7); hit = 0
for _ in range(4000):
    o = rng.permutation(len(P)); hit += np.abs(dist([P[i] for i in o[:len(f)]]) - dist([P[i] for i in o[len(f):]])).sum() >= d0
def grp(name, q): m, e = cl([r['te'] - r['eH'] for r in q], ru(q)); return dict(name=name, n=len(q), raisers=len(set(ru(q))), mean=round(m, 3), se=round(e, 3))
def pool(what, gs, decision, unit='actual win share minus shown-range win share'):
    r = same([(g['mean'], g['se']) for g in gs]); return dict(what=what, unit=unit, groups=gs, **r, pooled=decision)
cls = ((.85, .9), (.9, .93), (.93, .96), (.96, 1.01)); C2 = [r for r in R if r['closing'] and r['nw'] == 2]
def fv(name, q): m, e = cl([r['v'] / r['F'] for r in q], ru(q)); return dict(name=name, n=len(q), raisers=len(set(ru(q))), mean=round(m, 3), se=round(e, 3))
folds = [r for r in C2 if r['act'] == 'fold']
pools = [
  pool('hand class (percentile of holdings beaten)', [grp(f'{a:g}-{min(b, 1):g}', [r for r in A if a <= r['s1'] < b]) for a, b in cls], True),
  dict(what='street (people)', unit='total variation of the region shares, permutation over raises', groups=[dict(name='flop', n=len(f)), dict(name='turn', n=len(t))], stat=round(float(d0), 3), p=round((hit + 1) / 4001, 4), pooled=True),
  pool('hand class, below the 85th percentile', [fv('0.6-0.85', [r for r in folds if .6 <= r['s1'] < TOP]), fv('0.85-1', [r for r in folds if r['s1'] >= TOP])], False, 'value of calling the folded hand at the actual cards, share of the final pot'),
  pool('wager of the street', [grp('2nd', A), grp('3rd or later', [r for r in R if r['closing'] and r['nw'] > 2 and r['s1'] >= TOP])], False),
  pool('chips behind after the call', [fv('none', [r for r in folds if r['s1'] >= TOP]), fv('some', [r for r in R if r['act'] == 'fold' and r['nw'] == 2 and not r['closing'] and r['s1'] >= TOP])], False, 'one-street value of calling the folded hand at the actual cards, share of the final pot'),
]
fc = [r for r in A if r['act'] == 'fold']; m, e = cl([r['v'] for r in fc], ru(fc)); ca = [r for r in C2 if r['act'] == 'call']; g = cl([r['gain'] - r['v'] for r in ca], ru(ca))
out = dict(version='2026-12-22', node='first raise over the street\'s first wager, flop or turn, the call closes the betting',
  regions=dict(what='percentile of all holdings on the board (ties half); below 0.7 split into real draws and the rest', **{'from': [.975, .93, .85, .7]}, names=['top2.5', '93-97.5', '85-93', '70-85', 'draw', 'rest']),
  density=[round(float(x), 4) for x in dens], densitySE=[round(float(x), 4) for x in shareSE(P) * players / base], fit=dict(raises=n, players=players, topPlayerShare=round(topShare, 3), eachPlayerOnce=True, cardsShownOnly=True),
  topClassFrom=TOP, shownHands=dict(what='actual minus shown-range win share, Horse raisers with every card known', shift=round(shift, 4), se=round(sse, 4), n=len(A), raisers=len(set(ru(A)))), marginSE=1, pools=pools,
  development=dict(note='Horse folds at the node valued at the actual cards; in sample, not the grade', folds=len(fc), meanBB=round(m, 1), seBB=round(e, 1), callsRealisedMinusValueBB=round(g[0], 1), callsSeBB=round(g[1], 1), calls=len(ca)))
json.dump(out, open(sys.argv[2], 'w'), indent=1); print(json.dumps(out, indent=1))
