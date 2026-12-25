#!/usr/bin/env python3
"""reshove20 fit (hands dealt 2026-11-29 00:00 to 2026-12-14 00:00 Chicago only):
 (1) the raiser's measured first-in opening range by seat group (btn / co / hj / ep) and his depth; (2) the measured flat-call range
 of non-blind callers of an open by depth; (3) the measured realisation of a non-blind Horse's call of a single open (callers before
 0 / 1+, stack-to-pot after the call); (4) the measured fold to an all-in re-shove over a single open, by role, chips to add and price;
 (5) for the grader only (never the engine): the call share facing such a re-shove by the answerer's REAL hand tier.
Each player counted once; a cell needs MIN_PLAYERS players and no player over 30% of the cell's events, else its parent; a cell's own
measurement is pulled toward its parent with the weight of K players.
Usage: fit.py <events.pkl> <out.json>"""
import sys, json, pickle, collections, math, os
import numpy as np
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from model import CLASSES, CI, PLACE, BIN_EDGES, binof, range_from_shares, eq_vs_range, canon, sbin
T0 = '2026-11-29T06:00:00'; CUT = '2026-12-14T06:00:00'
MIN_PLAYERS = 10; TOP = 0.30; K = 20.0; R_SE_MAX = 0.15; R_MIN_CALLS = 100
DEPTH_EDGES = [10, 15, 25, 40]; SPR_EDGES = [1.5, 3, 6]; ADD_EDGES = [3, 6, 10, 15]; PRICE_EDGES = [0.30, 0.40, 0.50]
TIER_EDGES = [0.02, 0.05, 0.10, 0.20]; GROUPS = ('btn', 'co', 'hj', 'ep'); ROLES = ('raiser', 'caller', 'behind_blind', 'behind_other')
E = pickle.load(open(sys.argv[1], 'rb'))
def inwin(x): return T0 <= str(x['t'])[:19].replace(' ', 'T') < CUT
for k in E: E[k] = [x for x in E[k] if inwin(x)]
for k in ('opens', 'calls', 'nodes', 'resp'):
    for x in E[k]: x['ci'] = CI.get(x['c']) if x.get('c') else None
def ok_cell(rows):
    c = collections.Counter(r['u'] for r in rows)
    if not c: return False, 0, 1.0
    top = max(c.values()) / sum(c.values())
    return (len(c) >= MIN_PLAYERS and top <= TOP), len(c), top
OUT = dict(version='holdem-tournament-short-stack-reshove-v1', fit_from=T0, cut=CUT, bin_edges=BIN_EDGES, depth_edges=DEPTH_EDGES,
           spr_edges=SPR_EDGES, add_edges=ADD_EDGES, price_edges=PRICE_EDGES, tier_edges=TIER_EDGES, min_players=MIN_PLAYERS, top=TOP, k=K,
           open_ranges={}, call_ranges={}, realisation={}, response={}, tier_response={}, counts={})
def shares_of(rows):
    by = collections.defaultdict(list)
    for r in rows: by[r['u']].append(r)
    sh = np.zeros(len(BIN_EDGES))
    for u, rs in by.items():
        for r in rs: sh[binof(PLACE[r['ci']])] += 1.0 / len(rs)
    return sh / len(by) if by else None
def range_cell(rows, parent):
    good, npl, top = ok_cell(rows)
    sh = shares_of(rows) if rows else None
    if parent is None: out, own = sh, True
    elif not good or sh is None: out, own = np.array(parent), False
    else: out, own = (npl * sh + K * np.array(parent)) / (npl + K), True
    return dict(shares=[round(float(x), 5) for x in out], players=npl, hands=len(rows), own=bool(own), top=round(top, 3),
                mean_place=round(float(np.mean([PLACE[r['ci']] for r in rows])), 4) if rows else None)
dbin = lambda d: sbin(d, DEPTH_EDGES)
# (1) opening ranges
O = [o for o in E['opens'] if o['ci'] is not None and o['u'] and o['grp'] in GROUPS]
root = range_cell(O, None); OUT['open_ranges']['all'] = root
for d in range(len(DEPTH_EDGES) + 1):
    rd = [o for o in O if dbin(o['dep']) == d]; cd = range_cell(rd, root['shares']); OUT['open_ranges'][f'{d}'] = cd
    for g in GROUPS: OUT['open_ranges'][f'{g}|{d}'] = range_cell([o for o in rd if o['grp'] == g], cd['shares'])
def open_range(g, dep):
    d = dbin(dep)
    for k in (f'{g}|{d}', f'{d}', 'all'):
        c = OUT['open_ranges'][k]
        if c['own']: return k, range_from_shares(c['shares'])
    return 'all', range_from_shares(OUT['open_ranges']['all']['shares'])
# (2) flat-call ranges
Cc = [c for c in E['calls'] if c['ci'] is not None and c['u']]
root = range_cell(Cc, None); OUT['call_ranges']['all'] = root
for d in range(len(DEPTH_EDGES) + 1):
    OUT['call_ranges'][f'{d}'] = range_cell([c for c in Cc if dbin(c['dep']) == d], root['shares'])
# (3) realisation of the node's call
EQC = {}
def eqc(ci, key, rng):
    k = (ci, key)
    if k not in EQC: EQC[k] = eq_vs_range(canon(CLASSES[ci]), rng)
    return EQC[k]
CALLS = []
for n in E['nodes']:
    if n['kind'] != 'C' or n['eff'] > 25 or n['ci'] is None or n['net'] is None or not n['u'] or n['horse'] is not True: continue
    key, rng = open_range(n['rgrp'], n['rdep'])
    pa = n['pot'] + n['call']
    spr = max(0.0, min(n['behind_after'], n['rbehind'])) / max(1e-9, pa)
    CALLS.append(dict(u=n['u'], nc=1 if n['ncall'] > 0 else 0, sb=sbin(spr, SPR_EDGES), e=eqc(n['ci'], key, rng), pa=pa, call=n['call'],
                      realised=n['net'] + n['comm'], t=str(n['t'])))
def r_cell(rows, parent):
    good, npl, top = ok_cell(rows); good = good and len(rows) >= R_MIN_CALLS
    if not rows: return dict(r=parent, raw=None, se=None, players=0, calls=0, own=False, top=1.0)
    cnt = collections.Counter(r['u'] for r in rows)
    w = np.array([1.0 / cnt[r['u']] for r in rows]); num = np.array([r['realised'] + r['call'] for r in rows]); den = np.array([r['e'] * r['pa'] for r in rows])
    Rr = float((w * num).sum() / (w * den).sum())
    g = np.random.default_rng(11); us = list(cnt); idx = collections.defaultdict(list)
    for j, r in enumerate(rows): idx[r['u']].append(j)
    bs = []
    for _ in range(200):
        pick = g.choice(len(us), len(us)); js = [j for p in pick for j in idx[us[p]]]
        bs.append((w[js] * num[js]).sum() / (w[js] * den[js]).sum())
    se = float(np.std(bs)); good = good and se <= R_SE_MAX
    if parent is None: out, own = Rr, True
    elif not good: out, own = parent, False
    else: out, own = (npl * Rr + K * parent) / (npl + K), True
    return dict(r=round(out, 5), raw=round(Rr, 4), se=round(se, 4), players=npl, calls=len(rows), own=bool(own), top=round(top, 3))
root = r_cell(CALLS, None); OUT['realisation']['all'] = root
for nc in (0, 1):
    rn = [c for c in CALLS if c['nc'] == nc]; cn = r_cell(rn, root['r']); OUT['realisation'][f'{nc}'] = cn
    for b in range(len(SPR_EDGES) + 1): OUT['realisation'][f'{nc}|{b}'] = r_cell([c for c in rn if c['sb'] == b], cn['r'])
ts = sorted(c['t'] for c in CALLS)
if ts:
    mid = ts[len(ts) // 2]
    OUT['realisation_halves'] = {'early': r_cell([c for c in CALLS if c['t'] < mid], None)['raw'], 'late': r_cell([c for c in CALLS if c['t'] >= mid], None)['raw']}
# (4) fold to a re-shove
RS = [x for x in E['resp'] if x['u']]
def rate_cell(rows, parent):
    good, npl, top = ok_cell(rows)
    by = collections.defaultdict(list)
    for r in rows: by[r['u']].append(1.0 if r['ans'] == 'fold' else 0.0)
    m = float(np.mean([np.mean(v) for v in by.values()])) if by else None
    se = float(np.std([np.mean(v) for v in by.values()], ddof=1) / math.sqrt(len(by))) if len(by) > 1 else None
    if parent is None: out, own = m, True
    elif not good or m is None: out, own = parent, False
    else: out, own = (npl * m + K * parent) / (npl + K), True
    return dict(fold=round(out, 5), raw=None if m is None else round(m, 4), se=None if se is None else round(se, 4), players=npl, events=len(rows), own=bool(own), top=round(top, 3))
abin = lambda a: sbin(a, ADD_EDGES); pbin = lambda p: sbin(p, PRICE_EDGES)
root = rate_cell(RS, None); OUT['response']['all'] = root
for ro in ROLES:
    rr = [x for x in RS if x['role'] == ro]; cr = rate_cell(rr, root['fold']); OUT['response'][ro] = cr
    for a in range(len(ADD_EDGES) + 1):
        ra = [x for x in rr if abin(x['add']) == a]; ca = rate_cell(ra, cr['fold']); OUT['response'][f'{ro}|{a}'] = ca
        for p in range(len(PRICE_EDGES) + 1):
            OUT['response'][f'{ro}|{a}|{p}'] = rate_cell([x for x in ra if pbin(x['price']) == p], ca['fold'])
# (5) grader-only: call share by the answerer's REAL hand tier
tier = lambda ci: sbin(PLACE[ci], TIER_EDGES)
RT = [x for x in RS if x['ci'] is not None]
for ro in ROLES + ('all',):
    rows_r = [x for x in RT if ro == 'all' or x['role'] == ro]
    for tr in list(range(len(TIER_EDGES) + 1)) + ['pooled']:
        rows = rows_r if tr == 'pooled' else [x for x in rows_r if tier(x['ci']) == tr]
        by = collections.defaultdict(list)
        for r in rows: by[r['u']].append(1.0 if r['ans'] == 'call' else 0.0)
        OUT['tier_response'][f'{ro}|{tr}'] = dict(call=round(float(np.mean([np.mean(v) for v in by.values()])), 4) if by else None, players=len(by), events=len(rows))
st = dict(opens=len(E['opens']), opens_with_class=len(O), open_players=len({o['u'] for o in O}),
          calls_with_class=len(Cc), node_calls_for_realisation=len(CALLS), responses=len(RS), responders=len({x['u'] for x in RS}),
          responses_with_class=len(RT), nodes=len(E['nodes']), nodes_le25=sum(1 for n in E['nodes'] if n['eff'] <= 25),
          nodes_le25_hh=sum(1 for n in E['nodes'] if n['eff'] <= 25 and n['hh']),
          window=[min(str(o['t']) for o in E['opens']), max(str(o['t']) for o in E['opens'])])
OUT['counts'] = st
json.dump(OUT, open(sys.argv[2], 'w'), indent=1)
print(json.dumps(st))
for sec in ('open_ranges', 'call_ranges'):
    for k, c in OUT[sec].items(): print(sec, k, c['players'], c['hands'], c['own'], c['top'], c['mean_place'])
for k, c in OUT['realisation'].items(): print('R', k, c)
print('R halves', OUT.get('realisation_halves'))
for k, c in OUT['response'].items(): print('resp', k, c)
for k, c in OUT['tier_response'].items(): print('tier', k, c)
