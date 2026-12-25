"""Judge the selected decisions (METHOD 3-6) and write the pack rows (unfrozen). Usage: judge.py <data> <eq.npy> <out.pkl>"""
import sys, pickle, json, collections, datetime, math
import numpy as np
from engine import Ranges, Freq, Node, Refuse
from classify import load_meta, fmt_of
import icm

D, EQ, OUT = sys.argv[1], sys.argv[2], sys.argv[3]
T, PAY, BNT, HOR = load_meta(D)
S = pickle.load(open(f'{D}/selected.pkl', 'rb'))['sel']
freq = Freq(pickle.load(open(f'{D}/freq.pkl', 'rb')))
R = pickle.load(open(f'{D}/rfit.pkl', 'rb'))['R']
ranges = Ranges(np.load(EQ))
ts_ = lambda s: datetime.datetime.fromisoformat(s.replace('Z', '+00:00')).timestamp()

# other-table stacks per tournament, for field reconstruction
FIELD = collections.defaultdict(list)
for l in open(f'{D}/field.jsonl'):
    x = json.loads(l)
    FIELD[x['tid']].append((ts_(x['t']), x['table'], x['p']))
for k in FIELD:
    FIELD[k].sort(key=lambda z: z[0])

def head(tid, uid, t):
    tt = T.get(tid, {}); tb = float(tt.get('tb') or 0)
    return tb + sum(float(b['add'] or 0) for b in BNT.get(tid, []) if b['col'] == uid and ts_(b['t']) < t)

def recon_field(d, table_uids):
    t = ts_(d['t']); latest = {}
    for tt, table, players in FIELD.get(d['tid'], []):
        if tt >= t: break
        latest[table] = (tt, players)
    seen = {}
    for table, (tt, players) in latest.items():
        for p in players or []:
            u, s = p['u'], float(p['s'] or 0)
            if u in table_uids or s <= 0: continue
            if u not in seen or seen[u][0] < tt: seen[u] = (tt, s)
    return [s for _, s in seen.values()]

def recorded_word(d):
    pn = d['pn']; act = d['act']; amt = d['amt']
    if act in ('fold', 'check', 'call'): return act
    me = next(s for s in pn['seats'] if s[0] == d['seat'])
    reach = me[1] + me[2]
    if act == 'all_in':
        if pn['toCall'] > 0 and (reach <= pn['currentBet'] + 1e-9 or amt <= pn['currentBet'] + 1e-9): return 'call'
        return 'all_in'
    return 'raise' if pn['toCall'] > 0 else 'bet'

import os
if os.environ.get('SUBSET'):
    keep = set(l.strip() for l in open(os.environ['SUBSET']) if l.strip())
    S = [d for d in S if f"{d['hand']}:{d['seat']}:{d['k']}" in keep]
if os.environ.get('TREYS'):
    from treys_eq import TreysRanges
    ranges = TreysRanges(ranges, int(os.environ.get('TREYS_N', '3000')))
if os.environ.get('ICM_MC'):
    _eq = icm.equity
    icm.equity = lambda st, pays, hero, exact_max=0: _eq(st, pays, hero, exact_max=0)
rows = []; stat = collections.Counter()
for d in S:
    base = dict(hand=d['hand'], seat=d['seat'], street='preflop', k=d['k'], stratum=d['stratum'], tags=d['tags'],
                d_bb=round(d['eff'], 2), reserve=d.get('reserve', False), sk=d['sk'], format=fmt_of(d, T), people='PEOPLE' in d['tags'], i=d['i'])
    rw = recorded_word(d); bb = d['bb']
    base['recorded'] = dict(action=rw, amount=round(d['amt'] / bb, 4), chips=d['amt'])
    if d['reason']:
        rows.append(dict(base, verdict='UNJUDGED:' + d['reason'], cls='unjudged', better=[])); stat['unj_' + d['reason']] += 1; continue
    ts = d['ts'] or {}; tid = d['tid']; tt = T.get(tid, {})
    f = fmt_of(d, T)
    icm_mode = 'PAY' in d['tags'] or 'SAT' in d['tags']
    pays = PAY.get(tid, [])
    seat = d['seat']; uidmap = d['uidmap']
    table_seats = sorted(s for s in d['start'] if d['start'][s] > 0)
    others = []
    reason = None
    if icm_mode:
        if not pays:
            reason = 'icm_field_missing'
        elif not ('sng' in f or 'spin' in f) and ts.get('playersLeft') != len(table_seats):
            others = recon_field(d, {uidmap.get(s) for s in table_seats})
            need = ts.get('playersLeft', 0) - len(table_seats)
            if need <= 0 or abs(len(others) - need) > 0.15 * ts.get('playersLeft', 1):
                reason = 'icm_field_missing'
            else:
                if len(others) < need:
                    others += [float(np.mean(others))] * (need - len(others)) if others else []
                others = sorted(others, reverse=True)[:need]
    if reason:
        rows.append(dict(base, verdict='UNJUDGED:' + reason, cls='unjudged', better=[])); stat['unj_' + reason] += 1; continue
    # bounty value of eliminating seat s ($)
    isp = bool(ts.get('isPko', tt.get('pko'))); isb = bool(ts.get('isBounty', tt.get('bounty'))); ism = bool(ts.get('isMysteryBounty', tt.get('mystery')))
    t_dec = ts_(d['t'])
    def bounty_usd(s):
        if ism or not isb: return 0.0
        if isp:
            h = head(tid, uidmap.get(s), t_dec); return 0.5 * h + 0.5 * 0.5 * h
        return float(tt.get('tb') or 0)
    entrants = ts.get('entrants') or len(table_seats)
    sc = float(tt.get('sc') or 0)
    buyin, tb = float(tt.get('buyin') or 0), float(tt.get('tb') or 0)
    if buyin - tb > 0 and sc > 0:
        chips_per_usd = sc / (buyin - tb)
    elif pays and sc > 0:
        chips_per_usd = entrants * sc / sum(pays); stat['bounty_conv_fallback'] += 1
    else:
        chips_per_usd = 0.0
    if icm_mode:
        tbl = table_seats
        hero_idx = tbl.index(seat)
        total = sum(d['start'][s] for s in tbl) + sum(others)
        dpc = sum(pays) / total
        def value(st, b):
            stacks = [st[s] for s in tbl] + others
            return icm.equity(stacks, pays, hero_idx) + b
        unit = dpc * bb
    else:
        hb = None
        def value(st, b, _seat=seat, _cpu=chips_per_usd):
            return st[_seat] + b * _cpu
        unit = bb
    ctx = dict(freq=freq, ranges=ranges, R=R, value=value, bounty=bounty_usd)
    try:
        n = Node(d, ctx, HOR)
        pn = n.pn; legal = set(pn.get('legalActions') or [])
        U0 = n.U(n.act_fold())
        ev = {}
        ev['fold'] = 0.0
        ev['call'] = (n.U(n.act_call()) - U0) / unit
        grid = []
        reach = n.hb + n.hc
        cb = float(pn['currentBet']); mn = float(pn.get('minRaiseTo') or 0); mx = float(pn.get('maxRaiseTo') or reach)
        can_raise = 'raise' in legal and reach > cb + 1e-9
        if can_raise:
            if d['nraise'] == 0: sizes = [mn, 2.2 * bb, 2.5 * bb, 3 * bb]
            else: sizes = [mn, 2.2 * cb, 3 * cb]
            if rw == 'raise': sizes.append(d['amt'])
            sizes = sorted(set(round(x, 6) for x in sizes if mn - 1e-9 <= x < min(mx, reach) - 1e-9))
            for x in sizes:
                grid.append([x / bb, (n.U(n.act_raise(x)) - U0) / unit])
        jam_is_raise = ('all_in' in legal or 'raise' in legal) and reach > cb + 1e-9
        if jam_is_raise:
            grid.append([reach / bb, (n.U(n.act_raise(reach, jam=True)) - U0) / unit])
    except Refuse as e:
        rows.append(dict(base, verdict='UNJUDGED:' + str(e), cls='unjudged', better=[])); stat['unj_' + str(e)] += 1; continue
    # recorded EV
    if rw == 'fold': evr = ev['fold']
    elif rw in ('call', 'check'): evr = ev['call']
    elif rw == 'all_in': evr = grid[-1][1] if jam_is_raise else ev['call']
    else:
        pts = [g for g in grid if abs(g[0] - d['amt'] / bb) < 1e-6]
        evr = pts[0][1] if pts else None
    if evr is None:
        rows.append(dict(base, verdict='UNJUDGED:no_public_node', cls='unjudged', better=[])); stat['unj_size'] += 1; continue
    kinds = {'fold': ev['fold'], 'call': ev['call']}
    if grid:
        if can_raise and len(grid) > (1 if jam_is_raise else 0):
            kinds['raise'] = max(g[1] for g in (grid[:-1] if jam_is_raise else grid))
        if jam_is_raise: kinds['all_in'] = grid[-1][1]
    if 'fold' not in legal: kinds.pop('fold', None)
    best = max(kinds.values())
    pot_after = (n.P0 + n.tc) / bb
    tol = max(0.5, 0.05 * pot_after)
    better = sorted(k for k, v in kinds.items() if v > evr + tol)
    bad = evr < best - tol
    # equivalent kinds (raise over an all-in nobody can answer prices as the call)
    eqv = []
    A = n.opp_main()
    if A is not None and A in n.allin and not [s for s in d['behind'] if s in n.live and s not in n.allin]:
        eqv = [k for k in ('call', 'raise', 'all_in') if k != rw and k in kinds]
    prices = dict(tol=round(tol, 4), oneStreet=dict(fold=0.0, call=round(ev['call'], 4)), twoStreet=dict(fold=0.0, call=round(ev['call'], 4)))
    if 'fold' not in legal:
        prices['oneStreet'].pop('fold'); prices['twoStreet'].pop('fold')
    if grid:
        prices['raise'] = [[round(a, 4), round(v, 4), round(v, 4)] for a, v in grid]
    row = dict(base, verdict='MISTAKE' if bad else 'CORRECT', cls='bad' if bad else 'ok', better=better if bad else [],
               finding=d['stratum'], prices=prices, ev_loss_bb=round(best - evr, 4), mode='icm' if icm_mode else 'chip',
               kinds={k: round(v, 4) for k, v in kinds.items()}, cards=d['cards'], hb=n.hb, bbchips=bb, nfield=(len(table_seats) + len(others)) if icm_mode else None, bounty=bool(isb and not ism), tid=tid)
    if eqv: row['equivalent'] = eqv
    rows.append(row); stat['judged'] += 1; stat['bad' if bad else 'ok'] += 1
# top-up (METHOD 2 quotas are judged counts): per stratum, main-selection rows first, then reserve rows in order
# until the stratum's judged count reaches its quota; reserve rows that stay unjudged or exceed the quota are dropped
if not os.environ.get('SUBSET'):
    QUOTA = dict(FJ=900, FRB=1000, FR25=600, FR40=600, FRD=600, FI15=800, FI25=500)
    final = [r for r in rows if not r['reserve']]
    nj = collections.Counter(r['stratum'] for r in final if r['cls'] != 'unjudged')
    for r in sorted([r for r in rows if r['reserve'] and r['cls'] != 'unjudged'], key=lambda r: r['sk']):
        if nj[r['stratum']] < QUOTA[r['stratum']]:
            final.append(r); nj[r['stratum']] += 1
    rows = final
    stat = collections.Counter(); 
    for r in rows: stat[r['cls']] += 1
pickle.dump(rows, open(OUT, 'wb'))
print(dict(stat))
