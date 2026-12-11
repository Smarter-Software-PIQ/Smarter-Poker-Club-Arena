#!/usr/bin/env python3
"""Corrected cell tables (PLAN.md): the opener's answer to one all-in re-raise, keyed (pool, players behind at his open 1/2/3/4+, price bucket).
Each player once (the audit's rule); stored in the audit's freq.pkl entry shape. usage: mkcell.py <out.pkl> <t_from> <t_to> [<t_from2> <t_to2>] -- <pull dirs...>
Times are UTC ISO strings compared with the event time. Public actions only."""
import sys, json, glob, pickle, collections
import numpy as np
args = sys.argv[1:]; i = args.index('--'); out = args[0]; wins = args[1:i]; dirs = args[i + 1:]
W = [(wins[k], wins[k + 1]) for k in range(0, len(wins), 2)]
EDG = [0.28, 0.30, 0.32, 0.34, 0.36, 0.38, 0.40, 0.42, 0.44]
def pb(p):
    for k, e in enumerate(EDG):
        if p < e: return k
    return len(EDG)
ev = {}
for d in dirs:
    for f in sorted(glob.glob(f'{d}/w-*.json')):
        for e in json.load(open(f)): ev[e['id']] = e
agg = collections.defaultdict(lambda: collections.defaultdict(lambda: np.zeros(2)))
st = collections.Counter()
for e in ev.values():
    t = str(e['t']).replace(' ', 'T')[:19]
    if not any(a <= t < b for a, b in W): st['outside_window'] += 1; continue
    if e['aof'] or e['seats'] < 3 or e['r_seat'] != e['o_seat']: st['skip'] += 1; continue
    orow, jrow = e['o_row'], e['j_row']
    ot, jt = orow[1] + orow[2], jrow[1] + jrow[2]
    if e['o_amt'] >= ot - 1e-9 or e['j_amt'] <= e['o_amt'] + 1e-9 or e['o_behind'] < 1: st['skip'] += 1; continue
    matched = min(ot, jt); ar, ah, pot = matched - e['o_amt'], matched - jrow[2], e['j_pot']
    if ar <= 0: st['skip'] += 1; continue
    pool = 'H' if e['o_horse'] else 'P'; g = min(int(e['o_behind']), 4); b = pb(ar / (pot + ah + ar)); fold = e['r_act'] == 'fold'
    for k in ((0, pool, g, b), (1, pool, b)):
        agg[k][e['o_uid']] += np.array([1.0, 0.0]) if fold else np.array([0.0, 1.0])
    st['used'] += 1; st['used_' + pool] += 1
table = {}
for k, per in agg.items():
    n = np.array([v.sum() for v in per.values()]); tot = n.sum()
    fr = np.array([v / v.sum() for v in per.values()]).mean(0)
    table[k] = dict(nplayers=len(per), nobs=int(tot), maxshare=float(n.max() / tot), fold=float(fr[0]), own={u: v.copy() for u, v in per.items()})
pickle.dump(dict(table=table, edges=EDG, windows=W, stat=dict(st)), open(out, 'wb'))
print(out, dict(st), 'cells', len(table), 'usable', sum(1 for v in table.values() if v['nplayers'] >= 8 and v['maxshare'] <= 0.3))
for g in (1, 2, 3, 4):
    print('H behind', g, [(table[(0, 'H', g, b)]['nplayers'], round(table[(0, 'H', g, b)]['fold'], 3)) if (0, 'H', g, b) in table else None for b in range(10)])
print('P price only', [(table[(1, 'P', b)]['nplayers'], round(table[(1, 'P', b)]['fold'], 3)) if (1, 'P', b) in table else None for b in range(10)])
