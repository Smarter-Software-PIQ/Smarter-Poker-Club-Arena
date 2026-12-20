#!/usr/bin/env python3
"""rangefix24 fit4 = reraise22b fit3 + S5 (BARS-AMEND-3, proposed): a non-all-in re-raise's range gets one more cell level under the size level,
the OPENER'S POSITION: the number of players who act after the open and before the opener's answer (public actions; node key 'behind'), in
classes with edges POS_EDGES (<=3, 4-5, 6+). A node without that count (its hand row no longer stored) counts at the levels above only.
reraise22b fit3 = reraise22 fit2 + S3 (ranges counted before card removal) + S4 (realisation on luck-removed results; BARS-AMEND-2).
reraise22 fit (successor of reraise20/fit/fit.py; same method, two additions):
 (1) non-all-in re-raises get a SIZE level under kind / depth / seat (re-raise-to over open-to, edges 2.6 and 3.4) in the range
     and in the fold to the opener's all-in 4-bet; the realisation of the call is fitted on the equities of those ranges;
 (2) FOUR_BET_LINE: the realised value of production non-all-in 4-bets over the pot at the decision, by depth and opener tier.
Each player counted once; a cell needs MIN_PLAYERS players and no player over 30% of its hands, else its parent (the 4-bet line has
no parent: an unmeasured cell is absent). Usage: fit2.py <out.json> <nodes.pkl> [<nodes.pkl> ...]   (hands before CUT only)"""
import sys, json, pickle, collections, math, os
import numpy as np
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from model import *
CUT = os.environ.get('FIT_CUT', '2026-12-19T06:00:00')   # UTC; default = 2026-12-19 00:00 Chicago (all pre-window). B4d: FIT_CUT=2026-12-14T06:00:00
import glob
LUCK = {}
for _f in glob.glob(os.path.join(os.environ.get('FIT_CARDS', os.path.join(os.path.dirname(os.path.abspath(__file__)), 'cards')), 'luck*.pkl')): LUCK.update(pickle.load(open(_f, 'rb')))
MIN_PLAYERS = 10; TOP = 0.30; K = 20.0; R_SE_MAX = 0.15
SIZE_EDGES = [2.6, 3.4]; POS_EDGES = [4, 6]; LINE_DEPTH_EDGES = [15, 25, 40, 70]; LINE_TIER_EDGES = [0.02, 0.05, 0.10]; LINE_MIN_EVENTS = 100
seen = set(); nodes = []
for p in sys.argv[2:]:
    for n in pickle.load(open(p, 'rb')):
        if n['id'] in seen or not n['t'] < CUT: continue
        seen.add(n['id']); nodes.append(n)
st = collections.Counter()
for n in nodes:
    n['xci'] = CI.get(norm_cls(n['xc'])) if n['xc'] else None
    n['oci'] = CI.get(norm_cls(n['oc'])) if n['oc'] else None
    n['d'] = dbin(n['eff'])
    n['z'] = None if n['jam3'] or not n['o_amt'] > 0 else sbin(n['x_amt'] / n['o_amt'], SIZE_EDGES)
    n['p'] = None if n.get('behind') is None else sbin(n['behind'], POS_EDGES)   # S5
    n['w'] = 1.0   # S3: the re-raise was dealt after the opener's cards: count it as the prior before card removal
    if n['xci'] is not None and n['oci'] is not None:
        _k0, _k1 = canon(CLASSES[n['oci']]); _av = sum(1 for a, b in COMBOS[n['xci']] if a not in (_k0, _k1) and b not in (_k0, _k1))
        if _av > 0: n['w'] = NC[n['xci']] / _av
def ok_cell(rows, uid):
    c = collections.Counter(uid(r) for r in rows)
    if not c: return False, 0, 1.0
    return (len(c) >= MIN_PLAYERS and max(c.values()) / sum(c.values()) <= TOP), len(c), max(c.values()) / sum(c.values())
OUT = dict(version='holdem-tournament-reraised-opener-v4', cut=CUT, bin_edges=BIN_EDGES, depth_edges=DEPTH_EDGES, spr_edges=SPR_EDGES, size_edges=SIZE_EDGES, pos_edges=POS_EDGES,
           line_depth_edges=LINE_DEPTH_EDGES, line_tier_edges=LINE_TIER_EDGES, min_players=MIN_PLAYERS, top=TOP, k=K,
           ranges={}, fold_to_jam={}, realisation={}, four_bet_line={}, tier_response={}, counts={})
def shares_of(rows):
    by = collections.defaultdict(list)
    for r in rows: by[r['x_uid']].append(r)
    sh = np.zeros(len(BIN_EDGES))
    for u, rs in by.items():
        W = sum(r['w'] for r in rs)
        for r in rs: sh[binof(PLACE[r['xci']])] += r['w'] / W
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
st['reraises_with_class'] = len(R3); st['reraises'] = len(nodes); st['reraises_no_position'] = sum(1 for n in R3 if n['p'] is None and not n['jam3'])
for kind, jam in (('raise', False), ('jam', True)):
    rows = [n for n in R3 if n['jam3'] == jam]
    root = range_cell(rows, None); OUT['ranges'][kind] = root
    for d in range(len(DEPTH_EDGES) + 1):
        rd = [n for n in rows if n['d'] == d]; cd = range_cell(rd, root['shares']); OUT['ranges'][f'{kind}|{d}'] = cd
        for s in ('sb', 'bb', 'other'):
            rs = [n for n in rd if n['seat3'] == s]; cs = range_cell(rs, cd['shares']); OUT['ranges'][f'{kind}|{d}|{s}'] = cs
            if not jam:
                for z in range(len(SIZE_EDGES) + 1):
                    rz = [n for n in rs if n['z'] == z]; cz = range_cell(rz, cs['shares']); OUT['ranges'][f'{kind}|{d}|{s}|{z}'] = cz
                    for q in range(len(POS_EDGES) + 1):   # S5: the opener's position under the size level
                        OUT['ranges'][f'{kind}|{d}|{s}|{z}|{q}'] = range_cell([n for n in rz if n['p'] == q], cz['shares'])
def cell_range(kind, d, s, z, q=None):
    ks = ([f'{kind}|{d}|{s}|{z}|{q}'] if z is not None and q is not None else []) + ([f'{kind}|{d}|{s}|{z}'] if z is not None else []) + [f'{kind}|{d}|{s}', f'{kind}|{d}']
    for k in ks:
        c = OUT['ranges'].get(k)
        if c and c['own']: return k, range_from_shares(c['shares'])
    return kind, range_from_shares(OUT['ranges'][kind]['shares'])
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
        rs = [n for n in rd if n['seat3'] == s]; cs = rate_cell(rs, cd['fold'], fv); OUT['fold_to_jam'][f'{d}|{s}'] = cs
        for z in range(len(SIZE_EDGES) + 1):
            OUT['fold_to_jam'][f'{d}|{s}|{z}'] = rate_cell([n for n in rs if n['z'] == z], cs['fold'], fv)
EQC = {}
def eq_cls(oci, key, rng):
    k = (oci, key)
    if k not in EQC: EQC[k] = eq_vs_range(canon(CLASSES[oci]), rng)
    return EQC[k]
CALLS = []
for n in nodes:
    if n['jam3'] or n['kind'] != 'C' or n['oci'] is None or n['o_net'] is None or not n['o_uid']: continue
    key, rng = cell_range('raise', n['d'], n['seat3'], n['z'], n['p'])
    e = eq_cls(n['oci'], key, rng)
    pa = n['pot'] + n['call']
    spr = max(0.0, min(n['behind_after_call'], n['x_tot'] - n['x_amt'])) / pa
    if n['behind_after_call'] <= 1e-9: continue   # the call ends the betting: realisation 1 by definition, not a realisation event
    raw = n['o_net'] + n['committed']
    lk = LUCK.get(n['id'])
    if lk is None or lk.get('st') == 'no_row': st['calls_excluded_no_row'] += 1; continue   # hand row no longer stored (retention, Nov 29 - Dec 3): showdown and cards unknown
    if lk['st'] == 'cards_missing': st['calls_excluded_cards_missing'] += 1; continue
    luck = lk['luck'] if lk['st'] == 'luck' else 0.0
    st['calls_with_runout'] += lk['st'] == 'luck'
    realised = raw - luck   # S4: run-out luck removed
    CALLS.append(dict(raw=raw, luck=luck, u=n['o_uid'], pos='ip' if n['ip'] else 'oop', sb=sbin(spr, SPR_EDGES), e=e, pa=pa, call=n['call'], realised=realised, t=n['t'], key=key))
st['opener_calls_non_all_in'] = len(CALLS)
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
    else: out = (npl * Rr + K * parent) / (npl + K); own = True
    return dict(r=round(out, 5), raw=round(Rr, 4), se=round(se, 4), players=npl, calls=len(rows), own=bool(own), top=round(top, 3))
root = r_cell(CALLS, None); OUT['realisation']['all'] = root
for pos in ('ip', 'oop'):
    rp = [c for c in CALLS if c['pos'] == pos]; cp = r_cell(rp, root['r']); OUT['realisation'][pos] = cp
    for b in range(len(SPR_EDGES) + 1):
        OUT['realisation'][f'{pos}|{b}'] = r_cell([c for c in rp if c['sb'] == b], cp['r'])
ts = sorted(c['t'] for c in CALLS); mid = ts[len(ts) // 2] if ts else None
if mid:
    OUT['realisation_halves'] = {'early': r_cell([c for c in CALLS if c['t'] < mid], None)['raw'], 'late': r_cell([c for c in CALLS if c['t'] >= mid], None)['raw']}
    OUT['realisation_by_period'] = {lab: r_cell([c for c in CALLS if lo <= c['t'] < hi], None) for lab, lo, hi in (('to Dec 13', '0', '2026-12-14T06'), ('Dec 14 on', '2026-12-14T06', '9'))}
# ---- FOUR_BET_LINE ----
R4 = [n for n in nodes if not n['jam3'] and n['kind'] == 'R' and n['o_net'] is not None and n['oci'] is not None and n['o_uid'] and n['pot'] > 0]
st['opener_four_bets'] = len(R4); st['opener_four_bets_reraiser_person'] = sum(1 for n in R4 if n['x_horse'] is False)
for d in range(len(LINE_DEPTH_EDGES) + 1):
    for t in range(len(LINE_TIER_EDGES) + 1):
        rows = [n for n in R4 if sbin(n['eff'], LINE_DEPTH_EDGES) == d and sbin(PLACE[n['oci']], LINE_TIER_EDGES) == t]
        good, npl, top = ok_cell(rows, lambda r: r['o_uid'])
        if not (good and len(rows) >= LINE_MIN_EVENTS): 
            OUT['four_bet_line'][f'{d}|{t}'] = dict(own=False, players=npl, events=len(rows)); continue
        v, se = boot_ratio(rows, [n['o_net'] + n['committed'] for n in rows], [n['pot'] for n in rows], 'o_uid')
        folds = [n['resp'] == 'fold' for n in rows if n['resp']]
        OUT['four_bet_line'][f'{d}|{t}'] = dict(own=True, value=round(v, 5), se=round(se, 5), low=round(v - 2 * se, 5), players=npl, events=len(rows), top=round(top, 3), he_folds=round(float(np.mean(folds)), 4) if folds else None)
# ---- grader response model ----
TIER_EDGES = [0.02, 0.05, 0.10, 0.20]
J4c = [n for n in J4 if n['xci'] is not None]
for tr in range(len(TIER_EDGES) + 1):
    rows = [n for n in J4c if sbin(PLACE[n['xci']], TIER_EDGES) == tr]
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
OUT['counts']['people_non_all_in_reraises'] = sum(1 for n in R3 if n['x_horse'] is False and not n['jam3'])
json.dump(OUT, open(sys.argv[1], 'w'), indent=1)
print(json.dumps(OUT['counts']))
for k, c in OUT['ranges'].items(): print('range', k, c['players'], c['hands'], c['own'], c['top'], c['mean_place'])
for k, c in OUT['fold_to_jam'].items(): print('foldjam', k, c)
for k, c in OUT['realisation'].items(): print('R', k, c)
print('R halves', OUT.get('realisation_halves'), OUT.get('realisation_by_period'))
for k, c in OUT['four_bet_line'].items(): print('line', k, c)
print('tiers', OUT['tier_response'])
