#!/usr/bin/env python3
"""rangeclass24 H1 + H2 (BARS.md 93fb2aa8 + BARS-AMEND-1 2d2cb833), computed ONCE (MODE=heldout). FIT_H = out/fit6_h.json (fit6, cut Dec 14 00:00 Chicago).
MODE=check runs the same code on FIT_H's own in-sample hands (before Dec 14 00:00 Chicago) to validate the code; it is not H1/H2.
HELD OUT = hands created 2026-12-14 00:00 to 2026-12-19 00:00 Chicago."""
import pickle, sys, json, math, datetime, glob, os, collections
import numpy as np
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from model import *
MODE = os.environ['MODE']; assert MODE in ('check', 'heldout')
STRONG = {'AA', 'KK', 'QQ', 'AKs', 'AKo'}
POS = pickle.load(open('work/pos.pkl', 'rb'))
LUCK = {}
for f in glob.glob('cards/luck*.pkl'): LUCK.update(pickle.load(open(f, 'rb')))
AV = np.zeros((169, 169))
for h in range(169):
    k0, k1 = canon(CLASSES[h])
    for v in range(169): AV[h, v] = sum(1 for a, b in COMBOS[v] if a not in (k0, k1) and b not in (k0, k1))
AVEQ = AV * EQ
def eq_all(rng):
    den = AV @ rng; return np.where(den > 0, (AVEQ @ rng) / np.where(den > 0, den, 1), np.nan)
seen = set(); HO = []
for p in ['../../reraise20/fit/work/nodes.pkl', '../../reraise22/fit/work/nodes_new.pkl', '../../reraise22b/fit/work/nodes_d18.pkl']:
    for n in pickle.load(open(p, 'rb')):
        if n['id'] in seen: continue
        seen.add(n['id'])
        if MODE == 'heldout' and '2026-12-14T06:00:00' <= n['t'] < '2026-12-19T06:00:00': HO.append(n)
        if MODE == 'check' and n['t'] < '2026-12-14T06:00:00': HO.append(n)
F = json.load(open('out/fit6_h.json')); OLD = json.load(open('../../rangefix24/fit/out/fit_h.json'))
G = np.array(F['g']); GG = np.outer(G, G)
def eq_tilted(w, kind):
    M = w[None, :] * np.exp(F['beta'][kind] * GG)
    return (AVEQ * M).sum(1) / (AV * M).sum(1)
TBL = {k: eq_tilted(np.array(c['w']), k.split('|')[0]) for k, c in F['ranges'].items() if c.get('own')}
OLDT = {}
def keys(n, b):
    d = dbin(n['eff']); s = n['seat3']; z = sbin(n['x_amt'] / n['o_amt'], [2.6, 3.4]); q = None if (b is None or b < 1) else sbin(b, F['pos_edges'])
    q3 = None if (b is None or b < 1) else sbin(b, [4, 6])
    ks = [f'raise|{d}|{s}|{z}|{q}'] if q is not None else []
    return ks + [f'raise|{d}|{s}|{z}', f'raise|{d}|{s}', f'raise|{d}', 'raise'], z, q3
def new_eq(n, b, oci):
    ks, z, q = keys(n, b); k = next(k for k in ks if k in TBL); return TBL[k][oci], k
def old_eq(n, b, oci):
    d = dbin(n['eff']); s = n['seat3']; z = sbin(n['x_amt'] / n['o_amt'], [2.6, 3.4]); q = None if (b is None or b < 1) else sbin(b, [4, 6])
    ks = ([f'raise|{d}|{s}|{z}|{q}'] if q is not None else []) + [f'raise|{d}|{s}|{z}', f'raise|{d}|{s}', f'raise|{d}', 'raise']
    k = next((k for k in ks[:-1] if OLD['ranges'].get(k, {}).get('own')), 'raise')
    if k not in OLDT: OLDT[k] = eq_all(range_from_shares(OLD['ranges'][k]['shares']))
    return OLDT[k][oci]
def msd(x):
    x = np.array(x, float); n = len(x)
    return n, (float(x.mean()) if n else float('nan')), (float(x.std(ddof=1) / math.sqrt(n)) if n > 1 else float('nan'))
def fmt(a): return f"n {a[0]:6d} {a[1]:+.4f} +/- {a[2]:.4f}"
# ---- H1 ----
rows = []
for n in HO:
    if n['jam3'] or not n['o_amt'] > 0: continue
    oc = norm_cls(n['oc']) if n['oc'] else None; xc = norm_cls(n['xc']) if n['xc'] else None
    if oc is None or xc is None: continue
    o, x = CI[oc], CI[xc]; b = POS.get(n['id'])
    e_new, k = new_eq(n, b, o); e_old = old_eq(n, b, o)
    day = (datetime.datetime.fromisoformat(n['t']) - datetime.timedelta(hours=6)).strftime('%m-%d')
    rows.append(dict(r=EQ[o, x] - e_new, ro=EQ[o, x] - e_old, strong=oc in STRONG, place=PLACE[o], q=keys(n, b)[2], z=keys(n, b)[1], day=day, lvl=k.count('|'), b=b))
P = [r for r in rows if not r['strong']]
print(f'MODE {MODE} rows from', min(n['t'] for n in HO), 'to', max(n['t'] for n in HO))
print('== H1 held-out range calibration (class level), FIT_H per-class tables, priced population (strong hands excluded)')
a = msd([r['r'] for r in P]); ok_a = abs(a[1]) <= 2 * a[2] + 0.001
print(f"   (a) overall {fmt(a)}   limit 2 SE + 0.001 = {2*a[2]+0.001:.4f}: {'PASS' if ok_a else 'FAIL'}")
ok = ok_a
for lab, f in (('top 5% (place < 0.05)', lambda r: r['place'] < 0.05), ('5% - 20%', lambda r: 0.05 <= r['place'] < 0.20), ('20% and weaker', lambda r: r['place'] >= 0.20)):
    b = msd([r['r'] for r in P if f(r)]); g = b[0] < 300 or abs(b[1]) <= 2 * b[2] + 0.005; ok = ok and g
    print(f"   (b) band {lab:22s} {fmt(b)}  limit {2*b[2]+0.005:.4f}: {'PASS' if g else 'FAIL'}{' (n<300 not judged)' if b[0] < 300 else ''}")
for q, lab in ((0, '<= 3 behind'), (1, '4-5 behind'), (2, '6+ behind')):
    b = msd([r['r'] for r in P if r['q'] == q]); g = b[0] < 300 or abs(b[1]) <= 2 * b[2] + 0.005; ok = ok and g
    print(f"   (c) group {lab:12s} {fmt(b)}  limit {2*b[2]+0.005:.4f}: {'PASS' if g else 'FAIL'}{' (n<300 not judged)' if b[0] < 300 else ''}")
for bb in range(1, 9): print(f"   reported: exactly {bb}{'+' if bb == 8 else ''} behind", fmt(msd([r['r'] for r in P if r['b'] is not None and min(r['b'], 8) == bb])))
print(f"   reported: position unknown {fmt(msd([r['r'] for r in P if r['q'] is None]))}")
print('H1 VERDICT:', 'PASS' if ok else 'FAIL')
print('   reported: strong hands included', fmt(msd([r['r'] for r in rows])), '| strong only', fmt(msd([r['r'] for r in rows if r['strong']])))
for z in range(3): print(f"   reported: size class {z}", fmt(msd([r['r'] for r in P if r['z'] == z])))
for d in sorted({r['day'] for r in P}): print(f"   reported: day {d}", fmt(msd([r['r'] for r in P if r['day'] == d])))
for l in sorted({r['lvl'] for r in P}): print(f"   reported: cell level used {l}", fmt(msd([r['r'] for r in P if r['lvl'] == l])))
print('   comparison: predecessor FIT_H (rangefix24, 10 bins + position) on the same rows:')
print('      overall', fmt(msd([r['ro'] for r in P])))
for lab, f in (('top 5%', lambda r: r['place'] < 0.05), ('5-20%', lambda r: 0.05 <= r['place'] < 0.20), ('20%+', lambda r: r['place'] >= 0.20), ('<=3', lambda r: r['q'] == 0), ('4-5', lambda r: r['q'] == 1), ('6+', lambda r: r['q'] == 2)):
    print(f"      {lab:7s} new {fmt(msd([r['r'] for r in P if f(r)]))} | old {fmt(msd([r['ro'] for r in P if f(r)]))}")
# ---- H2 (B4d definition) ----
def realis(Fx, ip, spr):
    pos = 'ip' if ip else 'oop'; b = sbin(spr, SPR_EDGES)
    k = next((k2 for k2 in (f'{pos}|{b}', pos) if Fx['realisation'].get(k2, {}).get('own')), 'all'); return Fx['realisation'][k]['r'], f'{pos}|{b}'
def h2(Fx, eqf, label):
    out = []; excl = collections.Counter()
    for n in HO:
        oc = norm_cls(n['oc']) if n['oc'] else None
        if n['jam3'] or n['kind'] != 'C' or oc is None or n['o_net'] is None or n['behind_after_call'] <= 1e-9: continue
        lk = LUCK.get(n['id'], {'st': 'no_row'})
        if lk['st'] in ('no_row', 'cards_missing'): excl[lk['st']] += 1; continue
        luck = lk['luck'] if lk['st'] == 'luck' else 0.0
        e = eqf(n, POS.get(n['id']), CI[oc])
        pa = n['pot'] + n['call']; spr = max(0.0, min(n['behind_after_call'], n['x_tot'] - n['x_amt'])) / pa
        R, cell = realis(Fx, n['ip'], spr); pred = R * e * pa - n['call']; raw = n['o_net'] + n['committed']
        day = (datetime.datetime.fromisoformat(n['t']) - datetime.timedelta(hours=6)).strftime('%m-%d')
        out.append((raw - luck - pred, raw - pred, cell, day))
    lo = [r for r in out if r[2].endswith('|0')]
    A = msd([r[0] for r in out]); Lo = msd([r[0] for r in lo])
    print(f'== {label}  excluded {dict(excl)}')
    print(f"   LUCK-ADJUSTED overall            n {A[0]} {A[1]:+.3f} +/- {A[2]:.3f}")
    print(f"   LUCK-ADJUSTED stack-to-pot < 1.5 n {Lo[0]} {Lo[1]:+.3f} +/- {Lo[2]:.3f}")
    a = msd([r[1] for r in out]); b = msd([r[1] for r in lo]); print(f"   raw overall n {a[0]} {a[1]:+.3f} +/- {a[2]:.3f}; raw low n {b[0]} {b[1]:+.3f} +/- {b[2]:.3f}")
    for c in sorted({r[2] for r in out}): x = msd([r[0] for r in out if r[2] == c]); print(f"     cell {c}: n {x[0]} {x[1]:+.3f} +/- {x[2]:.3f}")
    for d in sorted({r[3] for r in out}): x = msd([r[0] for r in out if r[3] == d]); print(f"     day {d}: n {x[0]} {x[1]:+.3f} +/- {x[2]:.3f}")
    return A, Lo
A, Lo = h2(F, lambda n, b, o: new_eq(n, b, o)[0], 'H2 held-out centring, FIT_H per-class range + FIT_H realisation, Dec 14 - Dec 19 00:00 Chicago')
ok2 = abs(A[1]) <= 2 * A[2] and abs(Lo[1]) <= 2 * Lo[2]
print('H2 VERDICT:', 'CENTRED' if ok2 else 'NOT CENTRED', f'(overall {A[1]:+.3f} vs 2 SE {2*A[2]:.3f}; low {Lo[1]:+.3f} vs 2 SE {2*Lo[2]:.3f})')
sys.stdout.flush(); os._exit(0)
