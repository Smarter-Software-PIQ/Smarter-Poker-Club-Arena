"""rows.py: hands (pull.sql) -> the first raise over the street's first wager on a flop or turn, and the answers to it."""
import collections, glob, gzip, json, os, re, subprocess, tempfile
import numpy as np
S = '23456789TJQKA'; SU = 'cdhs'; HERE = os.path.dirname(os.path.abspath(__file__))
def bc(x):
    m = re.match(r'(10|[2-9TJQKA])(\w)', x); return S.index(m[1].replace('10', 'T')) * 4 + SU.index(m[2].lower())
def hc(x):
    x = (x or '').replace('10', 'T'); return [S.index(x[i]) * 4 + SU.index(x[i + 1].lower()) for i in (0, 2)] if len(x) == 4 else None
def hands(d):
    seen = {}
    for f in sorted(glob.glob(d + '/*.json*')):
        for h in json.load(gzip.open(f, 'rt') if f.endswith('.gz') else open(f)): seen[h['id']] = h
    return sorted(seen.values(), key=lambda h: (h['t'], h['id']))   # the answer never depends on the paging
def rake(k, F, n, bb):
    k = k or {}; c = float(k.get('cap', 0) or 0)
    for m, v in k.get('playerCountCaps') or []:
        if m == min(n, 4): c = v
    return min(float(k.get('percent', 0) or 0) / 100 * F, c / bb)
def rows(d):
    """R: answers to a wager on the flop or turn (nw: which wager of the street it is; live opponents, closing flag, cards
    when known, and `state`: the public state the decision was made in, in big blinds); B: the raises."""
    R, B = [], []
    for h in hands(d):
        if not h['s0'] or not h['board'] or len(h['board']) > 5 or any(a[4] for a in h['act']): continue
        pl = {p[0]: p for p in h['pl']}; bb = float(h['bb']); bd = [bc(c) for c in h['board']]
        hole = {u: hc(c) for u, c in (h['hole'] or {}).items()}; shown = set(h['shown'] or [])
        won = collections.defaultdict(float)
        for u, a in h['aw'] or []: won[u] += float(a or 0)
        com = {s[0]: float(s[2]) for s in h['s0']}; tot = {s[0]: float(s[3]) for s in h['s0']}
        S0 = {s[0]: float(s[1]) + float(s[3]) for s in h['s0']}
        folded = set(); cur = max(com.values()); stg = 'p'; nw = 0; ag = None; mine = []; hist = []
        for s, act, amt, sg, _ in h['act']:
            if act not in ('fold', 'check', 'call', 'bet', 'raise', 'all_in') or s not in com: continue
            if sg != stg: com = {x: 0. for x in com}; cur = 0; stg = sg; nw = 0; ag = None; hist = []
            amt = float(amt or 0); tc = min(max(0, cur - com[s]), S0[s] - tot[s]); tgt = None
            if act in ('bet', 'raise'): tgt = max(amt, com[s])
            if act == 'all_in': tgt = com[s] + S0[s] - tot[s]
            k = act if act in ('fold', 'check', 'call') else ('raise' if tgt > cur + 1e-9 else 'call')
            pot = sum(tot.values()); live = [x for x in com if x != s and x not in folded]
            if sg in 'ft' and nw >= 1 and ag[0] != s:
                owed = cur - com[s]; F = (pot - max(0, owed - tc) + tc) / bb
                eff = min(S0[s] - tot[s] - tc, S0[ag[0]] - tot[ag[0]]) / bb
                mine.append(dict(id=h['id'], t=h['t'], st=sg, uid=pl[s][1], horse=pl[s][2], ruid=pl[ag[0]][1], rhorse=pl[ag[0]][2],
                    act=k, nw=nw, N=len(live), closing=eff <= .01, spr=max(0, eff) / F, C=tc / bb, F=F, rk=rake(h['rk'], F, len(com), bb),
                    cards=hole.get(pl[s][1]), rc=hole.get(pl[ag[0]][1]), board=bd[:3 if sg == 'f' else 4], seat=s, tots=tot[s], bb=bb,
                    state=dict(pot=pot / bb, cur=cur / bb, players=[[x, (S0[x] - tot[x]) / bb, com[x] / bb, x in folded] for x in com], hist=list(hist), rake=h['rk'])))
            hist.append([s, act, (tgt if k == 'raise' else com[s] + tc if act == 'all_in' else tc if k == 'call' else 0) / bb])
            if k == 'raise':
                opp = max([S0[x] - tot[x] + com[x] for x in live] or [0])
                if sg in 'ft' and nw >= 1:
                    B.append(dict(st=sg, uid=pl[s][1], horse=pl[s][2], nw=nw + 1, closing=S0[s] - tot[s] - (tgt - com[s]) <= .01 * bb or tgt >= opp - .01 * bb,
                        board=bd[:3 if sg == 'f' else 4], cards=hole.get(pl[s][1]), shown=pl[s][1] in shown))
                ag = (s,); nw += 1; cur = tgt; tot[s] += tgt - com[s]; com[s] = tgt
            elif k == 'call':
                add = tc if act == 'all_in' else min(amt, S0[s] - tot[s]); tot[s] += add; com[s] += add
            elif k == 'fold': folded.add(s)
        mx = sorted(tot.values()); fin = {x: min(v, mx[-2]) for x, v in tot.items()}   # an uncalled wager goes back
        for r in mine: r['gain'] = (won[r['uid']] - fin[r['seat']] + r['tots']) / bb
        R += mine
    return R, B
idx = lambda c: (lambda i, j: j * (j - 1) // 2 + i)(*sorted(c))
def grid(items):
    """[(board, hero or None)] -> for each: hero percentile, region / percentile / hero win share of every holding (ev.c)."""
    tmp = tempfile.TemporaryDirectory(); ev = tmp.name + '/ev'; subprocess.check_call(['cc', '-O2', '-w', '-o', ev, HERE + '/ev.c'])
    for i in range(0, len(items), 200):
        s = '\n'.join(' '.join(map(str, [len(b)] + b + [0] * (5 - len(b)) + (h or [-1, -1]))) for b, h in items[i:i + 200]) + '\n'
        a = np.frombuffer(subprocess.run([ev], input=s.encode(), capture_output=True).stdout, 'f4').reshape(-1, 3979)
        for z in a: yield z[0], z[1:].reshape(3, 1326)
def cl(v, u):
    """mean and standard error clustered by u"""
    v = np.array(v, float); n = len(v)
    if n < 2: return (float(v.mean()) if n else 0.), float('inf')
    m = v.mean(); g = collections.defaultdict(float)
    for x, k in zip(v, u): g[k] += x - m
    return float(m), float((sum(x * x for x in g.values()) * len(g) / max(1, len(g) - 1)) ** .5 / n)
