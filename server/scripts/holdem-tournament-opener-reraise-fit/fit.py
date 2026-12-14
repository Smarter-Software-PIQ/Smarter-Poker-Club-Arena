#!/usr/bin/env python3
"""reraise20 fit: (1) the re-raiser's measured re-raise range (all-in and non-all-in apart) by depth and seat group, (2) his
measured fold to the opener's all-in 4-bet, (3) the measured realisation of the opener's call of a non-all-in re-raise,
(4) the grader's response model (re-raiser facing an all-in 4-bet: call share by his REAL hand tier; grade only, never the engine).
Each player counted once; a cell needs MIN_PLAYERS players and no player over 30% of the cell's hands, else its parent.
Usage: fit.py <nodes.pkl> <out.json>   (FIT window: hands before 2026-12-14 00:00 Chicago only)"""
import sys, json, pickle, collections, math, hashlib
import numpy as np
sys.path.insert(0, __import__('os').path.dirname(__import__('os').path.abspath(__file__)))
from model import *
CUT = '2026-12-14T06:00:00'
MIN_PLAYERS = 10; TOP = 0.30; K = 20.0
R_SE_MAX = 0.15   # a realisation cell is read only where its player-bootstrap SE is 0.15 or less (and 100+ calls), else its parent
nodes = [n for n in pickle.load(open(sys.argv[1], 'rb')) if n['t'] < CUT]
st = collections.Counter()
for n in nodes:
    n['xci'] = CI.get(norm_cls(n['xc'])) if n['xc'] else None
    n['oci'] = CI.get(norm_cls(n['oc'])) if n['oc'] else None
    n['d'] = dbin(n['eff'])
def ok_cell(rows, uid):
    c = collections.Counter(uid(r) for r in rows)
    if not c: return False, 0, 1.0
    return (len(c) >= MIN_PLAYERS and max(c.values()) / sum(c.values()) <= TOP), len(c), max(c.values()) / sum(c.values())
OUT = dict(version='holdem-tournament-opener-reraise-v1', cut=CUT, bin_edges=BIN_EDGES, depth_edges=DEPTH_EDGES, spr_edges=SPR_EDGES,
           min_players=MIN_PLAYERS, top=TOP, k=K, ranges={}, fold_to_jam={}, realisation={}, tier_response={}, counts={})
# ---- (1) ranges ----
def shares_of(rows):
    by = collections.defaultdict(list)
    for r in rows: by[r['x_uid']].append(r)
    sh = np.zeros(len(BIN_EDGES))
    for u, rs in by.items():
        for r in rs: sh[binof(PLACE[r['xci']])] += 1.0 / len(rs)
    return sh / len(by) if by else None
def range_cell(rows, parent):
    good, npl, top = ok_cell(rows, lambda r: r['x_uid'])
    sh = shares_of(rows) if rows else None
    if parent is None: out = sh; own = True
    elif not good or sh is None: out = np.array(parent); own = False
    else: out = (npl * sh + K * np.array(parent)) / (npl + K); own = True
    mean_place = float(np.mean([PLACE[r['xci']] for r in rows])) if rows else None
    return dict(shares=[round(float(x), 5) for x in out], players=npl, hands=len(rows), own=bool(own), top=round(top, 3),
                mean_place=None if mean_place is None else round(mean_place, 4))
R3 = [n for n in nodes if n['xci'] is not None and n['x_uid']]
st['reraises_with_class'] = len(R3); st['reraises'] = len(nodes)
for kind, jam in (('raise', False), ('jam', True)):
    rows = [n for n in R3 if n['jam3'] == jam]
    root = range_cell(rows, None); OUT['ranges'][kind] = root
    for d in range(len(DEPTH_EDGES) + 1):
        rd = [n for n in rows if n['d'] == d]; cd = range_cell(rd, root['shares']); OUT['ranges'][f'{kind}|{d}'] = cd
        for s in ('sb', 'bb', 'other'):
            OUT['ranges'][f'{kind}|{d}|{s}'] = range_cell([n for n in rd if n['seat3'] == s], cd['shares'])
def cell_range(kind, d, s):
    for k in (f'{kind}|{d}|{s}', f'{kind}|{d}', kind):
        c = OUT['ranges'].get(k)
        if c and c['own']: return k, range_from_shares(c['shares'])
    k = f'{kind}|{d}|{s}'; return k, range_from_shares(OUT['ranges'][k]['shares'])
# ---- (2) fold to the opener's all-in 4-bet (non-all-in re-raises only) ----
def rate_cell(rows, parent, val):
    good, npl, top = ok_cell(rows, lambda r: r['x_uid'])
    by = collections.defaultdict(list)
    for r in rows: by[r['x_uid']].append(val(r))
    m = float(np.mean([np.mean(v) for v in by.values()])) if by else None
    se = float(np.std([np.mean(v) for v in by.values()], ddof=1) / math.sqrt(len(by))) if len(by) > 1 else None
    if parent is None: out = m; own = True
    elif not good or m is None: out = parent; own = False
    else: out = (npl * m + K * parent) / (npl + K); own = True
    return dict(fold=round(out, 5), raw=None if m is None else round(m, 4), se=None if se is None else round(se, 4), players=npl, events=len(rows), own=bool(own), top=round(top, 3))
J4 = [n for n in nodes if not n['jam3'] and n['kind'] == 'J' and n['resp'] in ('fold', 'call') and n['x_uid']]
st['opener_jams_answered'] = len(J4)
fv = lambda r: 1.0 if r['resp'] == 'fold' else 0.0
root = rate_cell(J4, None, fv); OUT['fold_to_jam']['all'] = root
for d in range(len(DEPTH_EDGES) + 1):
    rd = [n for n in J4 if n['d'] == d]; cd = rate_cell(rd, root['fold'], fv); OUT['fold_to_jam'][f'{d}'] = cd
    for s in ('sb', 'bb', 'other'):
        OUT['fold_to_jam'][f'{d}|{s}'] = rate_cell([n for n in rd if n['seat3'] == s], cd['fold'], fv)
# ---- (3) realisation of the opener's call of a non-all-in re-raise ----
EQC = {}
def eq_cls(oci, key, rng):
    k = (oci, key)
    if k not in EQC: EQC[k] = eq_vs_range(canon(CLASSES[oci]), rng)
    return EQC[k]
CALLS = []
for n in nodes:
    if n['jam3'] or n['kind'] != 'C' or n['oci'] is None or n['o_net'] is None or not n['o_uid']: continue
    key, rng = cell_range('raise', n['d'], n['seat3'])
    e = eq_cls(n['oci'], key, rng)
    pa = n['pot'] + n['call']
    spr = max(0.0, min(n['behind_after_call'], n['x_tot'] - n['x_amt'])) / pa
    realised = n['o_net'] + n['committed']   # chips from the decision onward (chips already in are sunk)
    CALLS.append(dict(u=n['o_uid'], pos='ip' if n['ip'] else 'oop', sb=sbin(spr, SPR_EDGES), e=e, pa=pa, call=n['call'], realised=realised, t=n['t'], key=key))
st['opener_calls_non_all_in'] = len(CALLS)
def r_cell(rows, parent):
    good, npl, top = ok_cell(rows, lambda r: r['u'])
    good = good and len(rows) >= 100
    if not rows: return dict(r=parent, raw=None, se=None, players=0, calls=0, own=False, top=1.0)
    cnt = collections.Counter(r['u'] for r in rows)
    w = np.array([1.0 / cnt[r['u']] for r in rows]); num = np.array([r['realised'] + r['call'] for r in rows]); den = np.array([r['e'] * r['pa'] for r in rows])
    Rr = float((w * num).sum() / (w * den).sum())
    # player bootstrap SE
    rng = np.random.default_rng(11); us = list(cnt); idx = collections.defaultdict(list)
    for j, r in enumerate(rows): idx[r['u']].append(j)
    bs = []
    for _ in range(200):
        pick = rng.choice(len(us), len(us)); js = [j for p in pick for j in idx[us[p]]]
        bs.append((w[js] * num[js]).sum() / (w[js] * den[js]).sum())
    se = float(np.std(bs))
    good = good and se <= R_SE_MAX
    if parent is None: out = Rr; own = True
    elif not good: out = parent; own = False
    else:
        # inverse-variance pull toward the parent: the cell's own estimate weighted by its players against K pseudo-players
        out = (npl * Rr + K * parent) / (npl + K); own = True
    return dict(r=round(out, 5), raw=round(Rr, 4), se=round(se, 4), players=npl, calls=len(rows), own=bool(own), top=round(top, 3))
root = r_cell(CALLS, None); OUT['realisation']['all'] = root
for pos in ('ip', 'oop'):
    rp = [c for c in CALLS if c['pos'] == pos]; cp = r_cell(rp, root['r']); OUT['realisation'][pos] = cp
    for b in range(len(SPR_EDGES) + 1):
        OUT['realisation'][f'{pos}|{b}'] = r_cell([c for c in rp if c['sb'] == b], cp['r'])
# halves (stability, reported)
ts = sorted(c['t'] for c in CALLS); mid = ts[len(ts) // 2] if ts else None
if mid:
    OUT['realisation_halves'] = {'early': r_cell([c for c in CALLS if c['t'] < mid], None)['raw'], 'late': r_cell([c for c in CALLS if c['t'] >= mid], None)['raw']}
# ---- (4) grader response model: re-raiser facing the opener's all-in 4-bet, call share by his REAL hand tier ----
def tier(p): return sbin(p, TIER_EDGES)
J4c = [n for n in J4 if n['xci'] is not None]
for tr in range(len(TIER_EDGES) + 1):
    rows = [n for n in J4c if tier(PLACE[n['xci']]) == tr]
    by = collections.defaultdict(list)
    for r in rows: by[r['x_uid']].append(1.0 if r['resp'] == 'call' else 0.0)
    OUT['tier_response'][str(tr)] = dict(call=round(float(np.mean([np.mean(v) for v in by.values()])), 4) if by else None, players=len(by), events=len(rows))
pooled = collections.defaultdict(list)
for r in J4c: pooled[r['x_uid']].append(1.0 if r['resp'] == 'call' else 0.0)
OUT['tier_response']['pooled'] = dict(call=round(float(np.mean([np.mean(v) for v in pooled.values()])), 4) if pooled else None, players=len(pooled), events=len(J4c))
OUT['counts'] = dict(st)
OUT['counts']['window'] = [min(n['t'] for n in nodes), max(n['t'] for n in nodes)]
OUT['counts']['people_reraisers'] = len({n['x_uid'] for n in R3 if n['x_horse'] is False})
OUT['counts']['reraiser_players'] = len({n['x_uid'] for n in R3})
json.dump(OUT, open(sys.argv[2], 'w'), indent=1)
print(json.dumps(OUT['counts']))
for k, c in OUT['ranges'].items(): print('range', k, c['players'], c['hands'], c['own'], c['top'], c['mean_place'])
for k, c in OUT['fold_to_jam'].items(): print('foldjam', k, c)
for k, c in OUT['realisation'].items(): print('R', k, c)
print('R halves', OUT.get('realisation_halves')); print('tiers', OUT['tier_response'])
