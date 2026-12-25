"""Validation: modelled EV of the RECORDED action (bb, vs folding) against realised chips from the decision on
((end stack - stack behind at the decision) / bb), chip-EV nodes without bounties. Usage: realised.py <data> <rows.pkl>"""
import sys, json, glob, pickle, collections, math
D, RP = sys.argv[1], sys.argv[2]
rows = [r for r in pickle.load(open(RP, 'rb')) if r['cls'] != 'unjudged']
need = {r['hand'] for r in rows}
END = {}; ALLPRE = {}
for p in sorted(glob.glob(f'{D}/hands_*.jsonl')):
    for l in open(p):
        if l[8:44] not in need and json.loads(l)['id'] not in need: continue
        h = json.loads(l)
        END[h['id']] = {pl['seat']: pl['stack'] for pl in h['players']}
        ALLPRE[h['id']] = not any(a.get('stage') in ('flop', 'turn', 'river') and a.get('action') in ('check', 'bet', 'call', 'raise', 'all_in', 'fold') for a in h['actions'] or [])
def summ(xs):
    n = len(xs)
    if n < 2: return dict(n=n)
    m = sum(xs) / n; sd = math.sqrt(sum((x - m) ** 2 for x in xs) / (n - 1))
    return dict(n=n, mean=round(m, 3), se=round(sd / math.sqrt(n), 3))
out = {}
grp = collections.defaultdict(list); grp_m = collections.defaultdict(list); grp_r = collections.defaultdict(list)
for r in rows:
    if r['mode'] != 'chip' or r.get('bounty') or r['hand'] not in END: continue
    act = r['recorded']['action']
    if act == 'fold': continue
    k = {'call': 'call', 'check': 'call', 'raise': 'raise', 'all_in': 'all_in'}[act]
    m = r['kinds'][k] if k in r['kinds'] else r['kinds'].get('call')
    if act == 'raise':
        pts = [g for g in r['prices'].get('raise', []) if abs(g[0] - r['recorded']['amount']) < 1e-3]
        if pts: m = pts[0][1]
    real = (END[r['hand']][r['seat']] - r['hb']) / r['bbchips']
    for g in (k, 'all non-fold', ('preflop all-in' if ALLPRE[r['hand']] and k in ('all_in', 'call') and r['stratum'] in ('FJ', 'FI15', 'FI25', 'FR25', 'FRB') else None)):
        if g:
            grp[g].append(real - m); grp_m[g].append(m); grp_r[g].append(real)
for g in grp:
    out[g] = dict(resid=summ(grp[g]), modelled=summ(grp_m[g]), realised=summ(grp_r[g]))
print(json.dumps(out, indent=1))
json.dump(out, open(RP.replace('.pkl', '.realised.json'), 'w'), indent=1)
