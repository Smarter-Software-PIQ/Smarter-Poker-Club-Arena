#!/usr/bin/env python3
"""rangeclass24 fit6 (fit5 + BARS-AMEND-1 2d2cb833: C1 exact position count, C2 moments on the strength profile, C6 opener-hand association): per-hand-class re-raiser ranges (holdemTournamentReraisedOpenerIsPricedByHandClass; BARS.md 93fb2aa8).
C1 cells: raise: kind -> depth -> seat -> size (edges 2.6, 3.4) -> opener position (players acting after the open, edges 4, 6);
   jam: kind -> depth -> seat. Each re-raiser counted once per cell; a cell needs MIN_PLAYERS players and no player over TOP of its hands,
   else it is refused (own false; the engine uses its parent).
C2 shrinkage: p = (n p_hat + a_L parent) / (n + a_L), n = players; a_L = v_L / T_L per level by the method of moments:
   v_L = the mean, over the level's measurable cells, of the per-player spread of class shares (sum over classes of the player-level
   variance); T_L = the mean over those cells of (|p_hat - parent|^2 - that spread / n), the spread beyond chance. T_L <= 0: a_L infinite.
C3 each re-raise weighted NC(x) / combos of x left after the opener's class (prior before card removal); table weight = share / NC.
C5 realisation (luck removed, calls with play left) refitted on the per-class equities; same cells and 20-player pull as fit4.
Usage: fit5.py <out.json> <calib.json> <nodes.pkl> ...  env FIT_CUT (UTC, default 2026-12-19T06:00:00), FIT_POS (pos.pkl), FIT_CARDS (dir)."""
import sys, json, pickle, collections, math, os, glob
import numpy as np
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from model import *
from scipy.optimize import minimize_scalar
ORD = np.array(ORDER)
LP = np.log(PLACE); G = LP - (LP * NC).sum() / NC.sum()   # C6 score g(c)
CUT = os.environ.get('FIT_CUT', '2026-12-19T06:00:00')
HERE = os.path.dirname(os.path.abspath(__file__))
POS = pickle.load(open(os.environ.get('FIT_POS', HERE + '/work/pos.pkl'), 'rb'))
LUCK = {}
for _f in glob.glob(os.path.join(os.environ.get('FIT_CARDS', HERE + '/cards'), 'luck*.pkl')): LUCK.update(pickle.load(open(_f, 'rb')))
MIN_PLAYERS = 10; TOP = 0.30; K_R = 20.0; R_SE_MAX = 0.15
SIZE_EDGES = [2.6, 3.4]; POS_EDGES = [2, 3, 4, 5, 6, 7, 8]
STRONG = {'AA', 'KK', 'QQ', 'AKs', 'AKo'}
# class-level card removal: AV[h, v] = combos of class v left after hero class h's canonical cards (suit-permutation invariant)
AV = np.zeros((169, 169))
for h in range(169):
    k0, k1 = canon(CLASSES[h])
    for v in range(169): AV[h, v] = sum(1 for a, b in COMBOS[v] if a not in (k0, k1) and b not in (k0, k1))
AVEQ = AV * EQ
def eq_all(rng):
    """the engine's equityVsRange at class level for every hero class at once (card removal applied once, here)"""
    den = AV @ rng; return np.where(den > 0, (AVEQ @ rng) / np.where(den > 0, den, 1), np.nan)
seen = set(); nodes = []
for p in sys.argv[3:]:
    for n in pickle.load(open(p, 'rb')):
        if n['id'] in seen or not n['t'] < CUT: continue
        seen.add(n['id']); nodes.append(n)
st = collections.Counter()
for n in nodes:
    n['xci'] = CI.get(norm_cls(n['xc'])) if n['xc'] else None
    n['oci'] = CI.get(norm_cls(n['oc'])) if n['oc'] else None
    n['d'] = dbin(n['eff'])
    n['z'] = None if n['jam3'] or not n['o_amt'] > 0 else sbin(n['x_amt'] / n['o_amt'], SIZE_EDGES)
    b = POS.get(n['id']); n['behind'] = b
    n['p'] = None if (b is None or n['jam3'] or b < 1) else sbin(b, POS_EDGES)
    n['w'] = 1.0
    if n['xci'] is not None and n['oci'] is not None and AV[n['oci'], n['xci']] > 0: n['w'] = NC[n['xci']] / AV[n['oci'], n['xci']]
def keys_of(n):
    """the node's cell key at every level, root first"""
    kind = 'jam' if n['jam3'] else 'raise'; ks = [kind, f"{kind}|{n['d']}", f"{kind}|{n['d']}|{n['seat3']}"]
    if not n['jam3'] and n['z'] is not None:
        ks.append(f"{ks[-1]}|{n['z']}")
        if n['p'] is not None: ks.append(f"{ks[-1]}|{n['p']}")
    return ks
R3 = [n for n in nodes if n['xci'] is not None and n['x_uid']]
st['reraises'] = len(nodes); st['reraises_with_class'] = len(R3)
st['raise_no_position'] = sum(1 for n in R3 if not n['jam3'] and n['p'] is None)
CELLS = collections.defaultdict(list)
for n in R3:
    for k in keys_of(n): CELLS[k].append(n)
def stats(rows):
    by = collections.defaultdict(lambda: np.zeros(169)); hands = collections.Counter()
    for r in rows: by[r['x_uid']][r['xci']] += r['w']; hands[r['x_uid']] += 1
    S = np.array([v / v.sum() for v in by.values()])          # one unit per player
    npl = len(by); top = max(hands.values()) / sum(hands.values())
    phat = S.mean(0); V = np.cumsum(S[:, ORD], 1)   # C2': each player's strength profile
    spread = float(V.var(0, ddof=1).sum()) if npl > 1 else float('nan')   # per-player variance of the profile, summed
    return dict(phat=phat, n=npl, top=top, hands=len(rows), spread=spread, good=npl >= MIN_PLAYERS and top <= TOP)
LEVELS = {'raise': ['depth', 'seat', 'size', 'position'], 'jam': ['depth', 'seat']}
def children(key):
    return sorted(k for k in CELLS if k.startswith(key + '|') and k.count('|') == key.count('|') + 1)
OUT = dict(version='holdem-tournament-reraised-opener-by-class-v2', cut=CUT, depth_edges=DEPTH_EDGES, spr_edges=SPR_EDGES, size_edges=SIZE_EDGES,
           pos_edges=POS_EDGES, g=[float(f'{x:.6g}') for x in G], beta={}, min_players=MIN_PLAYERS, top=TOP, classes=CLASSES, alpha={}, ranges={}, refused=[], realisation={}, counts={})
FINAL = {}
for kind in ('raise', 'jam'):
    s = stats(CELLS[kind]); FINAL[kind] = s['phat']
    OUT['ranges'][kind] = dict(own=True, players=s['n'], hands=s['hands'], top=round(s['top'], 4), level='root')
    frontier = [kind]
    for li, lev in enumerate(LEVELS[kind]):
        kids = [(par, c) for par in frontier for c in children(par)]
        S = {c: stats(CELLS[c]) for _, c in kids}
        good = [(par, c) for par, c in kids if S[c]['good']]
        v = np.mean([S[c]['spread'] for _, c in good]) if good else float('nan')
        T = np.mean([float(((np.cumsum(S[c]['phat'][ORD]) - np.cumsum(FINAL[par][ORD])) ** 2).sum()) - S[c]['spread'] / S[c]['n'] for par, c in good]) if good else float('nan')
        a = float('inf') if not (T > 0) else float(v / T)
        OUT['alpha'][f'{kind}|{lev}'] = dict(a=None if a == float('inf') else round(a, 3), v=round(float(v), 6), T=round(float(T), 8), cells=len(good), of=len(kids))
        for par, c in kids:
            sc = S[c]
            if sc['good']:
                FINAL[c] = FINAL[par] if a == float('inf') else (sc['n'] * sc['phat'] + a * FINAL[par]) / (sc['n'] + a)
                own = True
            else:
                FINAL[c] = FINAL[par]; own = False; OUT['refused'].append(dict(cell=c, players=sc['n'], hands=sc['hands'], top=round(sc['top'], 4)))
            OUT['ranges'][c] = dict(own=own, players=sc['n'], hands=sc['hands'], top=round(sc['top'], 4), level=lev)
        frontier = [c for _, c in kids]
def table(p):
    r = p / NC; m = r.max(); return r / m
for k, c in OUT['ranges'].items():
    if c['own']: c['w'] = [float(f'{x:.5g}') for x in table(FINAL[k])]
TBL = {k: np.array(c['w']) for k, c in OUT['ranges'].items() if c['own']}
def cell_of(n):
    for k in reversed(keys_of(n)):
        if k in TBL: return k
    return 'jam' if n['jam3'] else 'raise'
# ---- C6: one association beta per kind, maximum likelihood, each re-raiser counted once ----
GG = np.outer(G, G)
for kind in ('raise', 'jam'):
    rows = [n for n in R3 if (n['jam3'] == (kind == 'jam')) and n['oci'] is not None]
    cnt = collections.Counter(n['x_uid'] for n in rows); Wt = np.array([1.0 / cnt[n['x_uid']] for n in rows])
    O = np.array([n['oci'] for n in rows]); X = np.array([n['xci'] for n in rows])
    keys = sorted({cell_of(n) for n in rows}); KI = {k: i for i, k in enumerate(keys)}; Fm = np.array([TBL[k] for k in keys])
    Kx = np.array([KI[cell_of(n)] for n in rows])
    def nll(beta):
        T = np.exp(beta * GG); tot = 0.0
        for i in range(0, len(rows), 20000):
            sl = slice(i, i + 20000); M = Fm[Kx[sl]] * AV[O[sl]] * T[O[sl]]
            tot += (Wt[sl] * (np.log(M[np.arange(M.shape[0]), X[sl]]) - np.log(M.sum(1)))).sum()
        return -tot
    res = minimize_scalar(nll, bounds=(-5, 5), method='bounded', options=dict(xatol=1e-7))
    OUT['beta'][kind] = float(f'{res.x:.6g}')
    st[f'beta_{kind}_nll0'] = round(nll(0.0), 3); st[f'beta_{kind}_nll'] = round(res.fun, 3)
def eq_tilted(w, kind):
    M = w[None, :] * np.exp(OUT['beta'][kind] * GG)   # r_o for every opener class o (rows)
    return (AVEQ * M).sum(1) / (AV * M).sum(1)
EQA = {k: eq_tilted(r, k.split('|')[0]) for k, r in TBL.items()}
# ---- H4 calibration fixture: every own cell at every level, its fit sample's opener classes and observed class-level equity ----
CAL = {}
for k in TBL:
    rows = [n for n in CELLS[k] if n['oci'] is not None]
    if not rows: continue
    h = collections.Counter(n['oci'] for n in rows)
    obs = np.array([EQ[n['oci'], n['xci']] for n in rows])
    by = collections.defaultdict(list)
    for n, e in zip(rows, obs): by[n['x_uid']].append(e - obs.mean())
    se = math.sqrt(sum(sum(v) ** 2 for v in by.values())) / len(rows)   # clustered by re-raiser
    pred = sum(c * EQA[k][o] for o, c in h.items()) / len(rows)
    bands = {}
    for bi, (lo, hi) in enumerate(((0, 0.05), (0.05, 0.20), (0.20, 1.01))):   # the opener's strength band (H1 b)
        idx = [j for j, n in enumerate(rows) if lo <= PLACE[n['oci']] < hi]
        if len(idx) < 2: continue
        ob = obs[idx]; byb = collections.defaultdict(list)
        for j in idx: byb[rows[j]['x_uid']].append(obs[j] - ob.mean())
        hb = collections.Counter(rows[j]['oci'] for j in idx)
        bands[str(bi)] = dict(n=len(idx), obs=round(float(ob.mean()), 6), se=round(math.sqrt(sum(sum(v) ** 2 for v in byb.values())) / len(idx), 6), hist={CLASSES[o]: c for o, c in sorted(hb.items())})
    CAL[k] = dict(players=OUT['ranges'][k]['players'], hist={CLASSES[o]: c for o, c in sorted(h.items())}, obs=round(float(obs.mean()), 6), se=round(se, 6), n=len(rows), pred=round(float(pred), 6), bands=bands)
# the fit nodes each own cell actually PRICES (the node's most specific own cell), by the opener's strength band
PRICED = collections.defaultdict(list)
for n in R3:
    if n['oci'] is not None: PRICED[cell_of(n)].append(n)
CALP = {}
for k, rows in PRICED.items():
    obs = np.array([EQ[n['oci'], n['xci']] for n in rows]); bands = {}
    for bi, (lo, hi) in enumerate(((0, 0.05), (0.05, 0.20), (0.20, 1.01))):
        idx = [j for j, n in enumerate(rows) if lo <= PLACE[n['oci']] < hi]
        if not idx: continue
        ob = obs[idx]; byb = collections.defaultdict(list)
        for j in idx: byb[rows[j]['x_uid']].append(obs[j] - ob.mean())
        hb = collections.Counter(rows[j]['oci'] for j in idx)
        bands[str(bi)] = dict(n=len(idx), obs=round(float(ob.mean()), 6), se=round(math.sqrt(sum(sum(v) ** 2 for v in byb.values())) / len(idx), 6), hist={CLASSES[o]: c for o, c in sorted(hb.items())})
    CALP[k] = bands
json.dump(dict(version=OUT['version'], cut=CUT, cells=CAL, priced=CALP), open(sys.argv[2], 'w'), separators=(',', ':'))
bad = [(k, c['obs'] - c['pred'], c['se']) for k, c in CAL.items() if abs(c['obs'] - c['pred']) > 2 * c['se'] + 0.003]
st['calib_cells'] = len(CAL); st['calib_cells_failing'] = len(bad)
# ---- C5 realisation ----
CALLS = []
for n in nodes:
    if n['jam3'] or n['kind'] != 'C' or n['oci'] is None or n['o_net'] is None or not n['o_uid']: continue
    if n['behind_after_call'] <= 1e-9: continue
    k = cell_of(n); e = EQA[k][n['oci']]
    pa = n['pot'] + n['call']; spr = max(0.0, min(n['behind_after_call'], n['x_tot'] - n['x_amt'])) / pa
    lk = LUCK.get(n['id'])
    if lk is None or lk.get('st') == 'no_row': st['calls_excluded_no_row'] += 1; continue
    if lk['st'] == 'cards_missing': st['calls_excluded_cards_missing'] += 1; continue
    luck = lk['luck'] if lk['st'] == 'luck' else 0.0
    realised = n['o_net'] + n['committed'] - luck
    CALLS.append(dict(u=n['o_uid'], pos='ip' if n['ip'] else 'oop', sb=sbin(spr, SPR_EDGES), e=e, pa=pa, call=n['call'], realised=realised, t=n['t']))
st['opener_calls_non_all_in'] = len(CALLS)
def ok_cell(rows, uid):
    c = collections.Counter(uid(r) for r in rows)
    if not c: return False, 0, 1.0
    return (len(c) >= MIN_PLAYERS and max(c.values()) / sum(c.values()) <= TOP), len(c), max(c.values()) / sum(c.values())
def boot_ratio(rows, num, den, ukey):
    cnt = collections.Counter(r[ukey] for r in rows)
    w = np.array([1.0 / cnt[r[ukey]] for r in rows]); num = np.array(num); den = np.array(den)
    val = float((w * num).sum() / (w * den).sum())
    rng = np.random.default_rng(11); us = list(cnt); idx = collections.defaultdict(list)
    for j, r in enumerate(rows): idx[r[ukey]].append(j)
    bs = []
    for _ in range(200):
        pick = rng.choice(len(us), len(us)); js = [j for p in pick for j in idx[us[p]]]
        bs.append((w[js] * num[js]).sum() / (w[js] * den[js]).sum())
    return val, float(np.std(bs))
def r_cell(rows, parent):
    good, npl, top = ok_cell(rows, lambda r: r['u'])
    good = good and len(rows) >= 100
    if not rows: return dict(r=parent, raw=None, se=None, players=0, calls=0, own=False, top=1.0)
    Rr, se = boot_ratio(rows, [r['realised'] + r['call'] for r in rows], [r['e'] * r['pa'] for r in rows], 'u')
    good = good and se <= R_SE_MAX
    if parent is None: out = Rr; own = True
    elif not good: out = parent; own = False
    else: out = (npl * Rr + K_R * parent) / (npl + K_R); own = True
    return dict(r=round(out, 5), raw=round(Rr, 4), se=round(se, 4), players=npl, calls=len(rows), own=bool(own), top=round(top, 3))
root = r_cell(CALLS, None); OUT['realisation']['all'] = root
for pos in ('ip', 'oop'):
    rp = [c for c in CALLS if c['pos'] == pos]; cp = r_cell(rp, root['r']); OUT['realisation'][pos] = cp
    for b in range(len(SPR_EDGES) + 1):
        OUT['realisation'][f'{pos}|{b}'] = r_cell([c for c in rp if c['sb'] == b], cp['r'])
OUT['counts'] = dict(st)
OUT['counts']['window'] = [min(n['t'] for n in nodes), max(n['t'] for n in nodes)]
OUT['counts']['reraiser_players'] = len({n['x_uid'] for n in R3})
json.dump(OUT, open(sys.argv[1], 'w'), separators=(',', ':'))
print(json.dumps(OUT['counts'])); print('alpha', json.dumps(OUT['alpha']))
print('refused', len(OUT['refused']), [r['cell'] for r in OUT['refused']])
for k, c in OUT['ranges'].items(): print('range', k, c['players'], c['hands'], c['own'], c['top'])
for k, c in OUT['realisation'].items(): print('R', k, c)
print('calib failing', len(bad), bad[:20])
sys.stdout.flush(); os._exit(0)
