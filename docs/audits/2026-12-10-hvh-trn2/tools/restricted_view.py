"""HVH-TRN2 restricted view (derived; the frozen pack is read, never changed).

Usage: python3 restricted_view.py <HVH-TRN2.nodes.jsonl> <out.restricted.nodes.jsonl>

The full view judges each decision over fold, call, every raise size on the grid and all-in.
A non-all-in raise is priced on the pool's measured fold rates to that size, which is an
exploit price, not an equilibrium one. The restricted view keeps only fold / call / all-in:
  - a decision whose recorded action is a non-all-in raise is UNJUDGED:restricted_raise_size;
  - every other judged decision is re-judged with the pack's own numbers over {fold, call, all_in}
    only: recorded EV = max(kinds) - ev_loss_bb, same tolerance (prices.tol), MISTAKE when the
    recorded EV is more than tol below the best restricted kind; better = restricted kinds above
    recorded EV + tol; raise prices are dropped from prices.raise except the all-in point;
  - UNJUDGED rows of the full view stay UNJUDGED unchanged.
No equity, range, ICM or price is recomputed. The full-view verdict is kept as full_verdict.
Self-check: the full verdict is reproduced from the stored numbers for every judged row first.
"""
import sys, json, hashlib, collections
src, dst = sys.argv[1:3]
EPS = 1e-6
stat = collections.Counter()
out = []
for line in open(src):
    o = json.loads(line)
    if o['cls'] == 'unjudged':
        r = dict(o, view='restricted', full_verdict=o['verdict']); out.append(r); stat['unjudged_full'] += 1; continue
    k, tol = o['kinds'], o['prices']['tol']
    evr = max(k.values()) - o['ev_loss_bb']
    full_bad = evr < max(k.values()) - tol - EPS
    assert full_bad == (o['cls'] == 'bad'), ('full verdict not reproduced', o['id'])
    rw = o['recorded']['action']
    if rw == 'raise':
        r = dict(o, verdict='UNJUDGED:restricted_raise_size', cls='unjudged', better=[], view='restricted', full_verdict=o['verdict'])
        out.append(r); stat['excluded_recorded_raise_' + o['cls']] += 1; continue
    rk = {a: v for a, v in k.items() if a in ('fold', 'call', 'all_in')}
    best = max(rk.values())
    bad = evr < best - tol - EPS
    better = sorted(a for a, v in rk.items() if v > evr + tol + EPS) if bad else []
    pr = dict(o['prices'])
    if 'raise' in pr:
        pr['raise'] = pr['raise'][-1:] if 'all_in' in k else []
        if not pr['raise']: pr.pop('raise')
    r = dict(o, verdict='MISTAKE' if bad else 'CORRECT', cls='bad' if bad else 'ok', better=better, kinds=rk,
             ev_loss_bb=round(best - evr, 4), prices=pr, view='restricted', full_verdict=o['verdict'])
    r.pop('equivalent', None)
    if o.get('equivalent'):
        eq = [a for a in o['equivalent'] if a in rk]
        if eq: r['equivalent'] = eq
    out.append(r); stat[f"{o['cls']}->{r['cls']}"] += 1
with open(dst, 'w') as f:
    for r in out: f.write(json.dumps(r) + '\n')
print(json.dumps(dict(stat), sort_keys=True))
print('restricted judged', sum(1 for r in out if r['cls'] != 'unjudged'), 'bad', sum(1 for r in out if r['cls'] == 'bad'), 'ok', sum(1 for r in out if r['cls'] == 'ok'), 'unjudged', sum(1 for r in out if r['cls'] == 'unjudged'))
print('sha256', hashlib.sha256(open(dst, 'rb').read()).hexdigest())
