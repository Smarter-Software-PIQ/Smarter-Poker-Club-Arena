#!/usr/bin/env python3
"""The measured re-jam range of holdemTournamentRejamCallReadsMeasuredRange (lane nlh-rejam, 2026-12-10): the fit.

Run order, from a private work folder (the export rows hold hole cards; nothing here is committed but the table):
  1. rejam-range-export.sql, keyset paged, into <pull>/hands-NNNN.jsonl.gz (one JSON row per line)
  2. python3 spots.py <pull> <prefix>        -> <prefix>spots.jsonl, <prefix>handsum.jsonl (one row per decision)
  3. npx tsx dump_order.mts <repo> > ../ref/strength_pct.json   (the engine's STRENGTH_ORDER place of each class)
  4. python3 fit.py <prefix>[,<prefix2>...]  -> runs/rejam-prior.json (shares and counts only, no cards)
  5. python3 gen_data.py <repo>/server/src/engine/HorseHoldemTournamentRejamRange.data.ts ; prettier --write it

FIT PART ONLY: hands before SPLIT (the grade ran on SPLIT onward). Shown hands only. Each player counts once, weighted
by his own shrunk re-jam rate at the depth; a cell one player dominates (over 30% of the weight) is refused. The
REPORT cells (Horses, people, halves) are printed for the record and are not written into the engine table."""
import json, sys, collections, math
SPLIT = '2026-12-02 06:00'
PCT = json.load(open('../ref/strength_pct.json'))
EDGES = [0.02, 0.04, 0.07, 0.10, 0.14, 0.19, 0.26, 0.36, 0.50, 1.0]
DEPTH = [8, 12, 17, 25]   # jammer depth buckets (bb): <8, 8-12, 12-17, 17-25, 25+
K = 20.0                  # players of pseudo-weight toward the parent cell
MIN_PLAYERS = 10
def binof(x):
    for i, e in enumerate(EDGES):
        if x < e: return i
    return len(EDGES) - 1
def dbin(d):
    for i, e in enumerate(DEPTH):
        if d < e: return i
    return len(DEPTH)
ev = []; st = collections.Counter()
OPP = collections.defaultdict(lambda: [0, 0])   # (uid, depth bucket | 'all') -> [opportunities, re-jams] facing one non-all-in raise
for pre in sys.argv[1].split(','):
    H = {}
    for l in open(pre + 'handsum.jsonl'):
        h = json.loads(l); H[h['hand']] = h
    for l in open(pre + 'spots.jsonl'):
        r = json.loads(l)
        if r['street'] != 'preflop': continue
        h = H[r['hand']]
        if h['t'] >= SPLIT or h['aof']: continue
        if r['raises'] == 1 and not r.get('lr_allin') and r['toCall'] > 0 and r['act'] in ('fold', 'call', 'raise', 'all_in') and (not r.get('acted_before') or r.get('isbb') or r.get('issb')):
            for k in (dbin(r['eff']), 'all'):
                o = OPP[(r['uid'], k)]; o[0] += 1; o[1] += r['act'] == 'all_in'
        if r['act'] != 'all_in': continue
        if r['raises'] not in (1, 2) or r.get('lr_allin') or r['limpers'] > 0 and r['raises'] == 0: continue
        if not (r['toCall'] > 0): continue
        st['jams_idx%d' % (r['raises'] + 1)] += 1
        if not h['sd'] or not r.get('cls'): st['not_shown'] += 1; continue
        pos = 'bb' if r.get('isbb') else 'sb' if r.get('issb') else 'other'
        # the first raise's size: the level before this jam when one raise was in (cb), else unknown for 4-bet jams
        ev.append(dict(idx=r['raises'] + 1, uid=r['uid'], horse=r['horse'], b=binof(PCT[r['cls']]), x=PCT[r['cls']], d=dbin(r['eff']), pos=pos,
                       open='small' if r['cb'] <= 2.25 else 'big', t=h['t']))
PSEUDO = 10.0   # opportunities of pseudo-weight toward the pooled rate
def rate_of(uid, dkey):
    """his own re-jam rate at this depth, shrunk toward the pooled rate of the bucket (public actions only)."""
    tot = [0, 0]
    for (u, k), o in OPP.items():
        if k == dkey: tot[0] += o[0]; tot[1] += o[1]
    mu = tot[1] / tot[0] if tot[0] else 0.07
    o = OPP.get((uid, dkey), [0, 0])
    return (o[1] + mu * PSEUDO) / (o[0] + PSEUDO)
RATE = {}
def weight(uid, dkey, idx):
    if idx != 2: return 1.0          # jams over a 3-bet: too few opportunities per player to rate; equal weights
    if (uid, dkey) not in RATE: RATE[(uid, dkey)] = rate_of(uid, dkey)
    return RATE[(uid, dkey)]
def cell(rows, parent, dkey='all', idx=2):
    by = collections.defaultdict(list)
    for e in rows: by[e['uid']].append(e)
    n = len(by)
    ws = {u: weight(u, dkey, idx) for u in by}; tw = sum(ws.values())
    sh = [0.0] * len(EDGES)
    for u, es in by.items():
        for e in es: sh[e['b']] += ws[u] / len(es)
    if tw > 0: sh = [s / tw for s in sh]
    top = (max(ws.values()) / tw) if tw > 0 else 1.0
    neff = (tw * tw / sum(w * w for w in ws.values())) if tw > 0 else 0.0
    own = n >= MIN_PLAYERS and top <= 0.30
    if parent is None:
        out = sh
    elif not own:
        out = list(parent)
    else:
        out = [(neff * s + K * p) / (neff + K) for s, p in zip(sh, parent)]
    mean_x = (sum(ws[u] * sum(e['x'] for e in es) / len(es) for u, es in by.items()) / tw) if tw > 0 else None
    return dict(players=n, hands=len(rows), own=bool(own or parent is None), top_share=round(top, 4), n_eff=round(neff, 1), shares=[round(s, 5) for s in out], mean_pct=None if mean_x is None else round(mean_x, 4),
                horses=len({u for u, es in by.items() if es[0]['horse']}), people=len({u for u, es in by.items() if not es[0]['horse']}),
                people_weight=round(sum(ws[u] for u, es in by.items() if not es[0]['horse']) / tw, 4) if tw > 0 else None)
OUT = dict(version='holdem-tournament-rejam-range-v1', weights='each player once, weighted by his own re-jam rate at the depth (shrunk, 10 pseudo-opportunities)', split=SPLIT, edges=EDGES, depth_edges=DEPTH, k=K, min_players=MIN_PLAYERS, counts=dict(st), cells={})
for idx in (2, 3):
    rows = [e for e in ev if e['idx'] == idx]
    root = cell(rows, None, 'all', idx); OUT['cells'][f'{idx}'] = root
    if root['players'] < MIN_PLAYERS: continue
    for d in range(len(DEPTH) + 1):
        rd = [e for e in rows if e['d'] == d]; cd = cell(rd, root['shares'], d, idx); OUT['cells'][f'{idx}|{d}'] = cd
        for pos in ('bb', 'sb', 'other'):
            rp = [e for e in rd if e['pos'] == pos]; cp = cell(rp, cd['shares'], d, idx); OUT['cells'][f'{idx}|{d}|{pos}'] = cp
            if idx == 2:
                for o in ('small', 'big'):
                    OUT['cells'][f'{idx}|{d}|{pos}|{o}'] = cell([e for e in rp if e['open'] == o], cp['shares'], d, idx)
# separate people / Horses (reported only; the engine may not key on it)
for kind, f in (('horses', True), ('people', False)):
    rows = [e for e in ev if e['idx'] == 2 and e['horse'] == f]
    OUT['cells'][f'REPORT|{kind}'] = cell(rows, None, 'all', 3)
    for d in range(len(DEPTH) + 1): OUT['cells'][f'REPORT|{kind}|{d}'] = cell([e for e in rows if e['d'] == d], None, d, 3)
# stability: first vs second half of the fit window by time
ts = sorted(e['t'] for e in ev if e['idx'] == 2)
if ts:
    mid = ts[len(ts) // 2]
    OUT['cells']['REPORT|early_half'] = cell([e for e in ev if e['idx'] == 2 and e['t'] < mid], None, 'all', 3); OUT['cells']['REPORT|late_half'] = cell([e for e in ev if e['idx'] == 2 and e['t'] >= mid], None, 'all', 3)
json.dump(OUT, open('runs/rejam-prior.json', 'w'), indent=1)
print(json.dumps(OUT['counts']))
for k, c in OUT['cells'].items():
    if k.count('|') <= 1 or k.startswith('REPORT'): print(k, c['players'], c['hands'], c['own'], 'top', c['top_share'], 'neff', c['n_eff'], 'pw', c['people_weight'], c['mean_pct'], c['shares'])
print('own leaf cells', sum(1 for k, c in OUT['cells'].items() if k.count('|') == 3 and c['own']), 'of', sum(1 for k in OUT['cells'] if k.count('|') == 3))
print('own pos cells', sum(1 for k, c in OUT['cells'].items() if k.count('|') == 2 and c['own'] and not k.startswith('REPORT')), 'of', sum(1 for k in OUT['cells'] if k.count('|') == 2 and not k.startswith('REPORT')))
