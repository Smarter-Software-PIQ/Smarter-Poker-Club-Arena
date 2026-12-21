#!/usr/bin/env python3
"""reshove22: the self-calibration fixture (B9) from the fit sample: for the response table, every fine cell (role, opener seat,
add bin, stack share, price bin) with its answer count, folds, mean add and mean price (counts and means only: no hand, no
player), and per stratum (role x opener seat x size class) the realised fold and its SE clustered by player. Also checks, in
Python, every own cell of every table against its own sample and the pooled strata through the table lookup (mirror of the
engine path), and the predecessor's table on the same strata. Usage: calib22.py fit22.json events.pkl out.calib.json [predecessor fit.json]"""
import sys, json, pickle, math, collections, numpy as np
sys.path.insert(0, '.')
from model import PLACE, CI, NC
T = json.load(open(sys.argv[1])); E = pickle.load(open(sys.argv[2], 'rb'))
OLD = json.load(open(sys.argv[4])) if len(sys.argv) > 4 else None  # the predecessor's fit.json (lane reshove21/fit/out), for the comparison only
LO, HI = T['fit_from'], T['cut']
inw = lambda x: LO <= str(x['t'])[:19].replace(' ', 'T') < HI
def sbin(x, e):
    for i, v in enumerate(e):
        if x < v: return i
    return len(e)
AE = T['add_edges']; PE = [0.3, 0.4, 0.5]
def share(x): return 'c' if x['frac'] >= 0.999 else 'h' if x['frac'] >= 0.5 else 'l'
def size(a): return 's' if a < 6 else 'm' if a < 15 else 'd'
def newfold(role, g, a, s):
    ab = sbin(max(0, a), AE); R = T['response']
    for k in (f'{role}|{g}|{ab}|{s}', f'{role}|{g}|{ab}', f'{role}|{ab}', role):
        c = R.get(k)
        if c and c['own']: return c['fold']
    return R['all']['fold']
def oldfold(role, a, p):
    ab = sbin(max(0, a), OLD['add_edges']); pb = sbin(max(0, p), OLD['price_edges']); R = OLD['response']
    for k in (f'{role}|{ab}|{pb}', f'{role}|{ab}', role):
        c = R.get(k)
        if c and c['own']: return c['fold']
    return R['all']['fold']
F = [x for x in E['resp'] if x['u'] and x.get('ncalled', 0) == 0 and inw(x)]
fine = collections.defaultdict(lambda: dict(n=0, folds=0, add=0.0, price=0.0))
for x in F:
    k = (x['role'], x['ogrp'], sbin(max(0, x['add']), AE), share(x), sbin(max(0, x['price']), PE))
    c = fine[k]; c['n'] += 1; c['folds'] += x['ans'] == 'fold'; c['add'] += x['add']; c['price'] += x['price']
cells = []
for k, c in sorted(fine.items(), key=lambda kv: str(kv[0])):
    cells.append(dict(role=k[0], opener=k[1], addBin=k[2], share=k[3], priceBin=k[4], n=c['n'], folds=c['folds'],
                      meanAdd=round(c['add'] / c['n'], 4), meanPrice=round(c['price'] / c['n'], 4)))
strata = collections.defaultdict(list)
for x in F: strata[(x['role'], x['ogrp'], size(x['add']))].append(x)
ST = []
fails_new = []; fails_old = []
for k, rows in sorted(strata.items(), key=lambda kv: str(kv[0])):
    if len(rows) < 300: continue
    real = np.array([1.0 if r['ans'] == 'fold' else 0.0 for r in rows]); m = real.mean()
    g = collections.defaultdict(float)
    for v, r in zip(real, rows): g[r['u']] += v - m
    n = len(rows); G = len(g); se = math.sqrt(sum(v * v for v in g.values()) / (n * n) * G / max(1, G - 1))
    pn = np.mean([newfold(r['role'], r['ogrp'], r['add'], share(r)) for r in rows])
    ST.append(dict(role=k[0], opener=k[1], size=k[2], n=n, players=G, fold=round(float(m), 5), se=round(se, 5)))
    # the fixture-based mirror of the law: predicted through cell means of add/price (what the law can compute)
    if abs(pn - m) > 2 * se + 0.003: fails_new.append((k, n, round(m, 4), round(pn, 4), round(se, 4)))
    if OLD:
        po = np.mean([oldfold(r['role'], r['add'], r['price']) for r in rows])
        if abs(po - m) > 2 * se + 0.003: fails_old.append((k, n, round(m, 4), round(po, 4), round(se, 4)))
print('strata', len(ST), 'NEW table fails', len(fails_new), fails_new[:8])
print('OLD table fails', len(fails_old), fails_old[:12])
# own cells vs own sample
bad = []
for sec, fld in (('response', 'fold'), ('overcall', 'call')):
    for k, c in T[sec].items():
        if c['own'] and c['raw'] is not None and c['se'] is not None and abs(c[fld] - c['raw']) > 2 * c['se'] + 0.003: bad.append((sec, k, c[fld], c['raw'], c['se'], c['players']))
for k, c in T['realisation'].items():
    if c['own'] and c.get('raw') is not None and abs(c['r'] - c['raw']) > 2 * (c['se'] or 0) + 0.003: bad.append(('realisation', k, c['r'], c['raw'], c['se']))
def rmp(shares):
    sh = np.array(shares); return float((sh * PLACE).sum() / sh.sum())
for sec in ('open_ranges', 'call_ranges'):
    for k, c in T[sec].items():
        s = c['sample']
        if c['own'] and s['meanPlace'] is not None and s['meanPlaceSe'] is not None:
            d = rmp(c['shares']) - s['meanPlace']
            if abs(d) > 2 * s['meanPlaceSe'] + 0.003: bad.append((sec, k, round(rmp(c['shares']), 4), s['meanPlace'], s['meanPlaceSe'], c['players']))
print('own cells off their own sample:', len(bad))
for b in bad[:40]: print('  ', b)
own = []
for sec, fld in (('response', 'fold'), ('overcall', 'call')):
    for k, c in T[sec].items():
        if c['own'] and k != 'all': own.append(dict(table=sec, key=k, raw=c['raw'], se=c['se'], players=c['players'], top=c['top']))
for k, c in T['realisation'].items():
    if c['own'] and k != 'all': own.append(dict(table='realisation', key=k, raw=c['raw'], se=c['se'], players=c['players'], top=c['top']))
for sec in ('open_ranges', 'call_ranges'):
    for k, c in T[sec].items():
        if c['own'] and k != 'all': own.append(dict(table=sec, key=k, raw=c['sample']['meanPlace'], se=c['sample']['meanPlaceSe'], players=c['players'], top=c['top']))
json.dump(dict(note='reshove22 B9 self-calibration fixture (calib22.py): fit-sample counts, means and SEs only (no hand, no player). own: every own cell but each root, its fit-sample measurement (ranges: mean strength place; realisation: the raw ratio; response / overcall: the per-player mean rate) and SE clustered by player; cells: the first answers by role x opener seat x add bin x stack share x price bin; strata: role x opener seat x size class (s < 6, m 6-15, d 15+ bb), realised fold per answer and its player-clustered SE (n >= 300).',
               fitFrom=LO, cut=HI, own=own, cells=cells, strata=ST),
          open(sys.argv[3], 'w'))
sys.exit(0)
