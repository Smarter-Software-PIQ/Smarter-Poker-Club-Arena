#!/usr/bin/env python3
"""reshove22 fit for holdemTournamentShortStackReshoveIsPricedOnMeasuredAnswers (the successor of
holdemTournamentShortStackReshoveIsPricedOnEveryAnswer). Read-only export (people's cards never selected: the export takes hole
cards only where profiles.is_horse), no-limit hold'em tournament hands, three or more dealt, not All-In-Or-Fold, not satellites,
preflop starting folds then a first-in raise. Fit window: hands dealt FROM to CUT (Chicago midnights; default 2026-12-04 00:00 to
2026-12-21 00:00, all read before the grade window of 2026-12-23).
 (1) OPEN_RANGES  the first-in raiser's hand by strength bin, seat group (btn/co/hj/ep) and depth (Horse openers: only their cards
     are read); (2) CALL_RANGES the non-blind flat caller's hand by depth (Horse callers); (3) REALISATION a non-blind Horse's call
     of a single open at 25 bb or less: realised chips + call over equity x (pot + call), by callers before and stack-to-pot;
 (4) RESPONSE the FIRST answer to an all-in re-shove over a single open (every player, public actions): fold rate by role, the
     OPENER's seat group, chips to add and the answerer's stack share (covered / half or more / less than half); parents
     role|group|add -> role|add -> role -> all.  (5) OVERCALL: the answer of a player still to act after someone called that
     all in: call rate by role and chips to add.
Each player counts once in a cell (a player with n events gives each 1/n); a cell needs 10 players and no player over 30% of its
events, else its parent; a cell's own measurement is pulled toward its parent with the weight of 20 players.
Writes the table JSON and, for the self-calibration law, every cell's fit-sample measurement (per-player mean and its SE).
Usage: fit22.py <events.pkl> <out.json> [FROM_UTC CUT_UTC]"""
import sys, json, pickle, collections, math, os
import numpy as np
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from model import CLASSES, CI, PLACE, BIN_EDGES, binof, range_from_shares, eq_vs_range, canon, sbin
T0 = sys.argv[3] if len(sys.argv) > 4 else '2026-12-04T06:00:00'; CUT = sys.argv[4] if len(sys.argv) > 4 else '2026-12-21T06:00:00'
MIN_PLAYERS = 10; TOP = 0.30; K = 20.0; R_SE_MAX = 0.15; R_MIN_CALLS = 100
DEPTH_EDGES = [10, 15, 25, 40]; SPR_EDGES = [1.5, 3, 6]; ADD_EDGES = [3, 6, 10, 15]
GROUPS = ('btn', 'co', 'hj', 'ep'); OGROUPS = ('btn', 'co', 'hj', 'ep', 'sb'); ROLES = ('raiser', 'caller', 'behind_blind', 'behind_other')
SHARES = ('c', 'h', 'l')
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
OUT = dict(version='holdem-tournament-short-stack-reshove-measured-answers-v1', fit_from=T0, cut=CUT, bin_edges=BIN_EDGES,
           depth_edges=DEPTH_EDGES, spr_edges=SPR_EDGES, add_edges=ADD_EDGES, min_players=MIN_PLAYERS, top=TOP, k=K,
           open_ranges={}, call_ranges={}, realisation={}, response={}, overcall={}, counts={})
def shares_of(rows):
    """per-class shares (169, sum 1): each player's own class frequencies, averaged over players (each player once)"""
    by = collections.defaultdict(list)
    for r in rows: by[r['u']].append(r)
    sh = np.zeros(169)
    for u, rs in by.items():
        for r in rs: sh[r['ci']] += 1.0 / len(rs)
    return sh / len(by) if by else None
def mean_place(rows):
    by = collections.defaultdict(list)
    for r in rows: by[r['u']].append(PLACE[r['ci']])
    v = [np.mean(x) for x in by.values()]
    return (float(np.mean(v)), float(np.std(v, ddof=1) / math.sqrt(len(v))) if len(v) > 1 else None) if v else (None, None)
def mp_of(sh): return float((np.array(sh) * PLACE).sum() / np.array(sh).sum())
def eb_weight(tau2, se, diff=None):
    """the measured shrinkage: normal-normal posterior weight on the cell's own measurement (tau2: the level's between-cell
    variance beyond noise, method of moments; se: the cell's own SE, clustered by player; se 0 -> 1), with limited translation
    (Efron-Morris): no cell is moved more than one of its own SEs from its own measurement (diff = own - parent)."""
    if se is None: return 0.0
    if se <= 0: return 1.0
    w = tau2 / (tau2 + se * se)
    if diff is not None and abs(diff) > 0 and (1 - w) * abs(diff) > se: w = 1 - se / abs(diff)
    return w
def tau2_of(pairs):
    """pairs: (own measurement, parent final, se) of the level's eligible cells"""
    if not pairs: return 0.0
    return max(0.0, float(np.mean([(m - p) ** 2 - (se or 0) ** 2 for m, p, se in pairs])))
def range_level(cells, parents):
    """cells: {key: rows}; parents: {key: parent final shares}. Each eligible cell is pulled toward its parent with the
    level's measured weight (eb_weight on the mean strength place); a refused cell is its parent."""
    raw = {}
    for k, rows in cells.items():
        good, npl, top = ok_cell(rows); sh = shares_of(rows) if rows else None; mp, mse = mean_place(rows)
        raw[k] = (good, npl, top, sh, mp, mse, len(rows))
    tau2 = tau2_of([(r[4], mp_of(parents[k]), r[5]) for k, r in raw.items() if r[0] and parents[k] is not None])
    out = {}
    for k, (good, npl, top, sh, mp, mse, n) in raw.items():
        par = parents[k]
        if par is None: fin, own, w = sh, True, 1.0
        elif not good or sh is None: fin, own, w = np.array(par), False, 0.0
        else:
            w = eb_weight(tau2, mse, mp - mp_of(par)); fin, own = w * sh + (1 - w) * np.array(par), True
        out[k] = dict(shares=[round(float(x), 6) for x in fin], players=npl, hands=n, own=bool(own), top=round(top, 3), weight=round(w, 4),
                      sample=dict(meanPlace=None if mp is None else round(mp, 5), meanPlaceSe=None if mse is None else round(mse, 5)))
    return out, tau2
dbin = lambda d: sbin(d, DEPTH_EDGES)
O = [o for o in E['opens'] if o['ci'] is not None and o['u'] and o['grp'] in GROUPS]
OUT['tau2'] = {}
lv0, _ = range_level({'all': O}, {'all': None}); OUT['open_ranges'].update(lv0)
lv1, OUT['tau2']['open_depth'] = range_level({f'{d}': [o for o in O if dbin(o['dep']) == d] for d in range(len(DEPTH_EDGES) + 1)},
                                             {f'{d}': OUT['open_ranges']['all']['shares'] for d in range(len(DEPTH_EDGES) + 1)})
OUT['open_ranges'].update(lv1)
lv2, OUT['tau2']['open_seat_depth'] = range_level({f'{g}|{d}': [o for o in O if dbin(o['dep']) == d and o['grp'] == g] for d in range(len(DEPTH_EDGES) + 1) for g in GROUPS},
                                                  {f'{g}|{d}': OUT['open_ranges'][f'{d}']['shares'] for d in range(len(DEPTH_EDGES) + 1) for g in GROUPS})
OUT['open_ranges'].update(lv2)
from model import NC
def range_of_class_shares(sh):
    r = np.array(sh) / NC; m = r.max(); return r / m if m > 0 else None
def open_range(g, dep):
    d = dbin(dep)
    for k in (f'{g}|{d}', f'{d}', 'all'):
        c = OUT['open_ranges'][k]
        if c['own']: return k, range_of_class_shares(c['shares'])
    return 'all', range_of_class_shares(OUT['open_ranges']['all']['shares'])
Cc = [c for c in E['calls'] if c['ci'] is not None and c['u']]
lv0, _ = range_level({'all': Cc}, {'all': None}); OUT['call_ranges'].update(lv0)
lv1, OUT['tau2']['call_depth'] = range_level({f'{d}': [c for c in Cc if dbin(c['dep']) == d] for d in range(len(DEPTH_EDGES) + 1)},
                                             {f'{d}': OUT['call_ranges']['all']['shares'] for d in range(len(DEPTH_EDGES) + 1)})
OUT['call_ranges'].update(lv1)
EQC = {}
def eqc(ci, key, rng):
    k = (ci, key)
    if k not in EQC: EQC[k] = eq_vs_range(canon(CLASSES[ci]), rng)
    return EQC[k]
CALLS = []
for n in E['nodes']:
    if n['kind'] != 'C' or n['eff'] > 25 or not n.get('hc') or n['net'] is None or not n['u'] or n['horse'] is not True: continue
    ci = CI.get(n['c']) if n.get('c') else None
    if ci is None:
        from model import RANKS
        a, b = n['hc']; r0, r1 = a // 4, b // 4; hi, lo = min(r0, r1), max(r0, r1)
        ci = CI[RANKS[hi] + RANKS[lo] + ('' if hi == lo else ('s' if a % 4 == b % 4 else 'o'))]
    key, rng = open_range(n['rgrp'], n['rdep'])
    pa = n['pot'] + n['call']
    behind_after = n['tot'] - n['mybet'] - n['call']; rbehind = n['rdep'] - (n['pot'] and 0)
    raiser = next((a for a in n['ans'] if a['role'] == 'raiser'), None)
    rb = (raiser['total'] - raiser['bet']) if raiser else behind_after
    spr = max(0.0, min(behind_after, rb)) / max(1e-9, pa)
    CALLS.append(dict(u=n['u'], nc=1 if n['ncall'] > 0 else 0, sb=sbin(spr, SPR_EDGES), e=eqc(ci, key, rng), pa=pa, call=n['call'],
                      realised=n['net'] + n['comm'], t=str(n['t'])))
def r_raw(rows):
    good, npl, top = ok_cell(rows); good = good and len(rows) >= R_MIN_CALLS
    if not rows: return dict(raw=None, se=None, players=0, calls=0, good=False, top=1.0)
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
    return dict(raw=Rr, se=se, players=npl, calls=len(rows), good=good, top=top)
def r_level(cells, parents):
    raw = {k: r_raw(rows) for k, rows in cells.items()}
    tau2 = tau2_of([(r['raw'], parents[k], r['se']) for k, r in raw.items() if r['good'] and parents[k] is not None])
    out = {}
    for k, r in raw.items():
        par = parents[k]
        if par is None: fin, own, w = r['raw'], True, 1.0
        elif not r['good']: fin, own, w = par, False, 0.0
        else: w = eb_weight(tau2, r['se'], r['raw'] - par); fin, own = w * r['raw'] + (1 - w) * par, True
        out[k] = dict(r=round(fin, 5), raw=None if r['raw'] is None else round(r['raw'], 5), se=None if r['se'] is None else round(r['se'], 5),
                      players=r['players'], calls=r['calls'], own=bool(own), top=round(r['top'], 3), weight=round(w, 4))
    return out, tau2
lv, _ = r_level({'all': CALLS}, {'all': None}); OUT['realisation'].update(lv)
lv, OUT['tau2']['realisation_callers'] = r_level({f'{nc}': [c for c in CALLS if c['nc'] == nc] for nc in (0, 1)}, {f'{nc}': OUT['realisation']['all']['r'] for nc in (0, 1)})
OUT['realisation'].update(lv)
lv, OUT['tau2']['realisation_spr'] = r_level({f'{nc}|{b}': [c for c in CALLS if c['nc'] == nc and c['sb'] == b] for nc in (0, 1) for b in range(len(SPR_EDGES) + 1)},
                                            {f'{nc}|{b}': OUT['realisation'][f'{nc}']['r'] for nc in (0, 1) for b in range(len(SPR_EDGES) + 1)})
OUT['realisation'].update(lv)
ts = sorted(c['t'] for c in CALLS); mid = ts[len(ts) // 2]
OUT['realisation_halves'] = {'early': r_raw([c for c in CALLS if c['t'] < mid])['raw'], 'late': r_raw([c for c in CALLS if c['t'] >= mid])['raw']}
def rate_raw(rows, field):
    good, npl, top = ok_cell(rows)
    by = collections.defaultdict(list)
    for r in rows: by[r['u']].append(1.0 if r['ans'] == field else 0.0)
    m = float(np.mean([np.mean(v) for v in by.values()])) if by else None
    se = float(np.std([np.mean(v) for v in by.values()], ddof=1) / math.sqrt(len(by))) if len(by) > 1 else None
    return dict(m=m, se=se, good=good, players=npl, events=len(rows), top=top)
def rate_level(cells, parents, field):
    raw = {k: rate_raw(rows, field) for k, rows in cells.items()}
    tau2 = tau2_of([(r['m'], parents[k], r['se']) for k, r in raw.items() if r['good'] and r['m'] is not None and parents[k] is not None])
    out = {}
    for k, r in raw.items():
        par = parents[k]
        if par is None: fin, own, w = r['m'], True, 1.0
        elif not r['good'] or r['m'] is None: fin, own, w = par, False, 0.0
        else: w = eb_weight(tau2, r['se'], r['m'] - par); fin, own = w * r['m'] + (1 - w) * par, True
        out[k] = {field: round(fin, 5), 'raw': None if r['m'] is None else round(r['m'], 5), 'se': None if r['se'] is None else round(r['se'], 5),
                  'players': r['players'], 'events': r['events'], 'own': bool(own), 'top': round(r['top'], 3), 'weight': round(w, 4)}
    return out, tau2
abin = lambda a: sbin(a, ADD_EDGES)
def share(x): return 'c' if x['frac'] >= 0.999 else 'h' if x['frac'] >= 0.5 else 'l'
RS = [x for x in E['resp'] if x['u'] and x.get('ncalled', 0) == 0]
R_ = OUT['response']; A = range(len(ADD_EDGES) + 1)
lv, _ = rate_level({'all': RS}, {'all': None}, 'fold'); R_.update(lv)
lv, OUT['tau2']['response_role'] = rate_level({ro: [x for x in RS if x['role'] == ro] for ro in ROLES}, {ro: R_['all']['fold'] for ro in ROLES}, 'fold'); R_.update(lv)
lv, OUT['tau2']['response_role_add'] = rate_level({f'{ro}|{a}': [x for x in RS if x['role'] == ro and abin(x['add']) == a] for ro in ROLES for a in A},
                                                 {f'{ro}|{a}': R_[ro]['fold'] for ro in ROLES for a in A}, 'fold'); R_.update(lv)
lv, OUT['tau2']['response_role_seat_add'] = rate_level({f'{ro}|{g}|{a}': [x for x in RS if x['role'] == ro and abin(x['add']) == a and x['ogrp'] == g] for ro in ROLES for a in A for g in OGROUPS},
                                                      {f'{ro}|{g}|{a}': R_[f'{ro}|{a}']['fold'] for ro in ROLES for a in A for g in OGROUPS}, 'fold'); R_.update(lv)
lv, OUT['tau2']['response_role_seat_add_share'] = rate_level({f'{ro}|{g}|{a}|{sh}': [x for x in RS if x['role'] == ro and abin(x['add']) == a and x['ogrp'] == g and share(x) == sh] for ro in ROLES for a in A for g in OGROUPS for sh in SHARES},
                                                            {f'{ro}|{g}|{a}|{sh}': R_[f'{ro}|{g}|{a}']['fold'] for ro in ROLES for a in A for g in OGROUPS for sh in SHARES}, 'fold'); R_.update(lv)
OV = [x for x in E['resp'] if x['u'] and x.get('ncalled', 0) >= 1]
V_ = OUT['overcall']
lv, _ = rate_level({'all': OV}, {'all': None}, 'call'); V_.update(lv)
lv, OUT['tau2']['overcall_role'] = rate_level({ro: [x for x in OV if x['role'] == ro] for ro in ROLES}, {ro: V_['all']['call'] for ro in ROLES}, 'call'); V_.update(lv)
lv, OUT['tau2']['overcall_role_add'] = rate_level({f'{ro}|{a}': [x for x in OV if x['role'] == ro and abin(x['add']) == a] for ro in ROLES for a in A},
                                                 {f'{ro}|{a}': V_[ro]['call'] for ro in ROLES for a in A}, 'call'); V_.update(lv)
OUT['counts'] = dict(opens=len(O), openers=len({o['u'] for o in O}), calls_with_class=len(Cc), node_calls_for_realisation=len(CALLS),
                     responses=len(RS), responders=len({x['u'] for x in RS}), people_responses=sum(1 for x in RS if not x['horse']),
                     people_responders=len({x['u'] for x in RS if not x['horse']}), overcalls=len(OV), overcallers=len({x['u'] for x in OV}),
                     created_min=min(str(x['t']) for x in E['opens']), created_max=max(str(x['t']) for x in E['opens']))
json.dump(OUT, open(sys.argv[2], 'w'), indent=1)
print(json.dumps(OUT['counts'])); print('own response cells', sum(1 for c in OUT['response'].values() if c['own']), 'of', len(OUT['response']))
sys.exit(0)
