#!/usr/bin/env python3
"""reraise25 fit7: the tables of holdemTournamentReraisedOpenerAllInIsRobustlyPriced (all-in 4-bet of a non-all-in re-raise). From fit6 (rangeclass24)
with: Horses only; no all-in re-raise cells; the re-raiser's answer to the all in per hand class and price; the people's
measured fold; the call's realisation refitted on the same equities. Usage: fit7.py <out.json> [cut UTC]"""
import sys, json, pickle, collections, math, os
import numpy as np
from scipy.optimize import minimize
HERE = os.path.dirname(os.path.abspath(__file__)); sys.path.insert(0, HERE); sys.dont_write_bytecode = True
from model import *
CUT = sys.argv[2] if len(sys.argv) > 2 else '2026-12-22T06:00:00'
ORD = np.array(ORDER); LP = np.log(PLACE); G = LP - (LP * NC).sum() / NC.sum()
MIN_PLAYERS = 10; TOP = 0.30; K_R = 20.0; R_SE_MAX = 0.15; JAM_MAX = 40.0
SIZE_EDGES = [2.6, 3.4]; POS_EDGES = [2, 3, 4, 5, 6, 7, 8]
AV = np.zeros((169, 169))
for h in range(169):
    k0, k1 = canon(CLASSES[h])
    for v in range(169): AV[h, v] = sum(1 for a, b in COMBOS[v] if a not in (k0, k1) and b not in (k0, k1))
PEOPLE = dict(folds=10, answers=172)   # public answers of people to a 4-bet in no-limit hold'em, Oct 15 - Dec 21 (diag SQL in LOG.md)
nodes = []
for n in pickle.load(open(HERE + '/work/nodes7.pkl', 'rb')):
    if not n['t'] < CUT or n['jam3'] or not n['o_amt'] > 0: continue
    n['xci'] = CI.get(norm_cls(n['xc'] or '')); n['oci'] = CI.get(norm_cls(n['oc'] or ''))
    if n['xci'] is None or n['oci'] is None or not n['x_uid']: continue
    n['d'] = dbin(n['eff']); n['z'] = sbin(n['x_amt'] / n['o_amt'], SIZE_EDGES); b = n['behind']; n['p'] = None if b is None or b < 1 else sbin(b, POS_EDGES)
    n['w'] = NC[n['xci']] / AV[n['oci'], n['xci']] if AV[n['oci'], n['xci']] > 0 else 1.0
    nodes.append(n)
def keys_of(n):
    ks = ['raise', f"raise|{n['d']}", f"raise|{n['d']}|{n['seat3']}", f"raise|{n['d']}|{n['seat3']}|{n['z']}"]
    return ks + ([f"{ks[-1]}|{n['p']}"] if n['p'] is not None else [])
CELLS = collections.defaultdict(list)
for n in nodes:
    for k in keys_of(n): CELLS[k].append(n)
def stats(rows):
    by = collections.defaultdict(lambda: np.zeros(169)); hands = collections.Counter(); ld = collections.defaultdict(list)
    for r in rows: by[r['x_uid']][r['xci']] += r['w']; hands[r['x_uid']] += 1; ld[r['x_uid']].append(math.log(r['eff']))
    S = np.array([v / v.sum() for v in by.values()]); npl = len(by); top = max(hands.values()) / sum(hands.values()); V = np.cumsum(S[:, ORD], 1)
    return dict(phat=S.mean(0), n=npl, top=top, hands=len(rows), ld=float(np.mean([np.mean(v) for v in ld.values()])),
                spread=float(V.var(0, ddof=1).sum()) if npl > 1 else float('nan'), good=npl >= MIN_PLAYERS and top <= TOP)
OUT = dict(version='holdem-tournament-reraised-opener-all-in-v1', cut=CUT, depth_edges=DEPTH_EDGES, spr_edges=SPR_EDGES, size_edges=SIZE_EDGES, pos_edges=POS_EDGES,
           classes=CLASSES, alpha={}, ranges={}, refused=[], realisation={}, counts={}, people=dict(PEOPLE, fold=round(PEOPLE['folds'] / PEOPLE['answers'], 5)))
s = stats(CELLS['raise']); FINAL = {'raise': s['phat']}; OUT['ranges']['raise'] = dict(own=True, players=s['n'], hands=s['hands'], top=round(s['top'], 4), ld=round(s['ld'], 5)); frontier = ['raise']
for lev in ('depth', 'seat', 'size', 'position'):
    kids = [(p, k) for p in frontier for k in sorted(CELLS) if k.startswith(p + '|') and k.count('|') == p.count('|') + 1]; S = {c: stats(CELLS[c]) for _, c in kids}
    good = [(p, c) for p, c in kids if S[c]['good']]; v = np.mean([S[c]['spread'] for _, c in good])
    T = np.mean([float(((np.cumsum(S[c]['phat'][ORD]) - np.cumsum(FINAL[p][ORD])) ** 2).sum()) - S[c]['spread'] / S[c]['n'] for p, c in good])
    a = float('inf') if not T > 0 else float(v / T); OUT['alpha'][lev] = dict(a=None if a == float('inf') else round(a, 3), cells=len(good), of=len(kids))
    for p, c in kids:
        sc = S[c]; own = bool(sc['good'])
        FINAL[c] = FINAL[p] if (not own or a == float('inf')) else (sc['n'] * sc['phat'] + a * FINAL[p]) / (sc['n'] + a)
        if not own: OUT['refused'].append(c)
        OUT['ranges'][c] = dict(own=own, players=sc['n'], hands=sc['hands'], top=round(sc['top'], 4), ld=round(sc['ld'], 5))
    frontier = [c for _, c in kids]
for k, c in OUT['ranges'].items():
    if c['own']: r = FINAL[k] / NC; c['w'] = [float(f'{x:.5g}') for x in r / r.max()]
TBL = {k: np.array(c['w']) for k, c in OUT['ranges'].items() if c['own']}
cell_of = lambda n: next(k for k in reversed(keys_of(n)) if k in TBL)
cnt = collections.Counter(n['x_uid'] for n in nodes); Wt = np.array([1 / cnt[n['x_uid']] for n in nodes]); Wt /= Wt.mean()
O = np.array([n['oci'] for n in nodes]); X = np.array([n['xci'] for n in nodes]); KS = sorted(TBL); KI = {k: i for i, k in enumerate(KS)}; FM = np.array([TBL[k] for k in KS])
cells = [cell_of(n) for n in nodes]; KX = np.array([KI[k] for k in cells]); DL = np.array([math.log(n['eff']) - OUT['ranges'][k]['ld'] for n, k in zip(nodes, cells)])
def nll(th):
    tot = 0.0; gr = np.zeros(2)
    for i in range(0, len(nodes), 20000):
        sl = slice(i, i + 20000); t = th[0] * G[O[sl]] + th[1] * DL[sl]
        M = FM[KX[sl]] * AV[O[sl]] * np.exp(t[:, None] * G[None, :]); den = M.sum(1); mg = (M @ G) / den; r = np.arange(len(den)); w = Wt[sl]
        tot += (w * (np.log(M[r, X[sl]]) - np.log(den))).sum(); d = w * (G[X[sl]] - mg); gr += [(d * G[O[sl]]).sum(), (d * DL[sl]).sum()]
    return -tot, -gr
# a within-cell depth tilt was tested (th[1]) and is not used: the likelihood does not support it (tilt_nll, last figure)
f2 = minimize(nll, np.zeros(2), jac=True, method='BFGS'); fr = minimize(lambda t: (lambda a: (a[0], a[1][:1]))(nll(np.array([t[0], 0.0]))), np.zeros(1), jac=True, method='BFGS'); OUT['beta'] = float(f'{fr.x[0]:.6g}')
OUT['counts']['tilt_nll'] = [round(nll(np.array(t))[0], 2) for t in ([0, 0], [fr.x[0], 0], list(f2.x))]
def rng_of(n):
    k = cell_of(n); return TBL[k] * np.exp(OUT['beta'] * G[n['oci']] * G), k
# ---- the re-raiser's answer to the all in: logistic in the price he gets and his class, each re-raiser counted once ----
def geo(n):
    H = n['eff'] - n['o_amt']; V = n['eff'] - n['x_amt']; P = n['pot']; return P, H, V, V / (P + H + V)
def feat(od, lp, ratio):
    lp = np.asarray(lp, float); o = np.ones_like(lp); return np.stack([o, od * o, lp, od * lp, lp * lp, math.log(ratio) * o], -1)
J = [n for n in nodes if n['kind'] == 'J' and n['resp'] in ('fold', 'call') and n['eff'] <= JAM_MAX and n['behind_after_call'] > 1e-9]
jc = collections.Counter(n['x_uid'] for n in J); jw = np.array([1 / jc[n['x_uid']] for n in J]); jw /= jw.mean()
JX = np.concatenate([feat(geo(n)[3], [LP[n['xci']]], n['x_amt'] / n['o_amt']) for n in J]); jy = np.array([n['resp'] == 'call' for n in J], float)
fb = lambda b: (-(jw * (jy * (JX @ b) - np.logaddexp(0, JX @ b))).sum() + 5e-4 * (b @ b), -(JX.T @ (jw * (jy - 1 / (1 + np.exp(-JX @ b))))) + 1e-3 * b)
rb = minimize(fb, np.zeros(6), jac=True, method='BFGS', options=dict(maxiter=2000)); OUT['answer'] = [float(f'{x:.8g}') for x in rb.x]
OUT['counts'].update(jams=len(J), jam_reraisers=len(jc))
# ---- the call's realisation (as fit6) ----
CALLS = []
for n in nodes:
    if n['kind'] != 'C' or n['o_net'] is None or n['behind_after_call'] <= 1e-9 or n['luck'] is None: continue
    r, k = rng_of(n); a = r * AV[n['oci']]; e = float((a * EQ[n['oci']]).sum() / a.sum()); pa = n['pot'] + n['call']
    CALLS.append(dict(u=n['o_uid'], pos='ip' if n['ip'] else 'oop', sb=sbin(max(0.0, min(n['behind_after_call'], n['x_tot'] - n['x_amt'])) / pa, SPR_EDGES), num=n['o_net'] + n['committed'] - n['luck'] + n['call'], den=e * pa))
def r_cell(rows, parent):
    c = collections.Counter(r['u'] for r in rows); npl = len(c); top = max(c.values()) / len(rows); w = np.array([1 / c[r['u']] for r in rows]); a = np.array([r['num'] for r in rows]); d = np.array([r['den'] for r in rows])
    val = float((w * a).sum() / (w * d).sum()); q = np.random.default_rng(11); us = list(c); idx = collections.defaultdict(list)
    for j, r in enumerate(rows): idx[r['u']].append(j)
    ua = np.array([(w[idx[u]] * a[idx[u]]).sum() for u in us]); ud = np.array([(w[idx[u]] * d[idx[u]]).sum() for u in us]); bs = [ua[i].sum() / ud[i].sum() for i in (q.choice(npl, npl) for _ in range(200))]; se = float(np.std(bs))
    good = npl >= MIN_PLAYERS and top <= TOP and len(rows) >= 100 and se <= R_SE_MAX
    out = val if parent is None else (npl * val + K_R * parent) / (npl + K_R) if good else parent
    return dict(r=round(out, 5), raw=round(val, 4), se=round(se, 4), players=npl, calls=len(rows), own=bool(parent is None or good), top=round(top, 3))
R = OUT['realisation']; R['all'] = r_cell(CALLS, None)
for p in ('ip', 'oop'):
    rp = [c for c in CALLS if c['pos'] == p]; R[p] = r_cell(rp, R['all']['r'])
    for b in range(len(SPR_EDGES) + 1): R[f'{p}|{b}'] = r_cell([c for c in rp if c['sb'] == b], R[p]['r'])
OUT['counts'].update(nodes=len(nodes), reraisers=len(cnt), calls=len(CALLS), window=[min(n['t'] for n in nodes), max(n['t'] for n in nodes)], own_cells=len(TBL))
json.dump(OUT, open(sys.argv[1], 'w'), separators=(',', ':'))
print(json.dumps(OUT['counts']), OUT['beta'], OUT['answer'], OUT['alpha'], len(OUT['refused'])); print({k: (v['r'], v['own']) for k, v in R.items()})
sys.stdout.flush(); os._exit(0)
