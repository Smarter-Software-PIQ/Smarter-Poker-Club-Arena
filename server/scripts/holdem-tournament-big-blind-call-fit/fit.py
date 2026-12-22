#!/usr/bin/env python3
"""Fit for holdemTournamentBigBlindCallIsPricedAtEffectiveDepth (PLO lead-24 worker bbcall24, 2026-12-22).
Input: a pickle of public events made by the lane's read-only export (hole cards of Horses only; no card of a person is in it):
 opens  {g seat group, dep raiser's chips bb, c class, u player}     first-in non-all-in raises, Horse openers
 jams   {og, add chips the opener must add bb, fold 0/1, u opener}    the opener's answer to a big blind's all in over a raise to 2.5 bb or less
 calls  {og, eff, own, dep, c class, P pot after the call, call, ret what came back + the call counted (value + call), cv equity noise term, u}
Fit window: hands dealt before 2026-12-11 00:00 Chicago. Each player counts once in a cell (n events weigh 1/n each); an own cell needs 10
players and no player above 30% of its events, else its parent. Shares are pulled toward the parent by their measured weight (tau2/(tau2+se2), tau2 by DerSimonian-Laird).
Usage: fit.py <events.pkl> <reference.json (classes, order, class equities written from the engine)> <out dir>   writes tables.json (tables + fit sample) ; gen_data.py turns it into the .data.ts"""
import sys, json, pickle, math, collections, os
RK = 'AKQJT98765432'; GROUPS = ('ep', 'hj', 'co', 'btn', 'sb'); DEPTH = [8, 12, 18, 25, 40]; ADD = [6, 10, 15]; MINP, TOP = 10, 0.30
SHAPES = ('pair22-66', 'pair77+', 'A-suited', 'A-off', 'broadway-suited', 'broadway-off', 'connected-suited', 'connected-off', 'K/Q-high-suited', 'K/Q-high-off', 'junk-suited', 'junk-off')
def shape(c):
    if len(c) == 2: return 'pair22-66' if RK.index(c[0]) >= 8 else 'pair77+'
    a, b = RK.index(c[0]), RK.index(c[1]); s = 'suited' if c[2] == 's' else 'off'
    if a == 0: return 'A-' + s
    if b <= 4: return 'broadway-' + s
    if b - a <= 2 and b <= 10: return 'connected-' + s
    if a <= 2: return 'K/Q-high-' + s
    return 'junk-' + s
bucket = lambda x, e: sum(x > k for k in e)
def main(evf, ref, out):
    E = pickle.load(open(evf, 'rb')); REF = json.load(open(ref)); CL = REF['classes']; EQ = REF['equity']; ORDER = REF['order']; CI = {c: i for i, c in enumerate(CL)}
    NC = [6 if len(c) == 2 else 4 if c[2] == 's' else 12 for c in CL]
    def okc(us): c = collections.Counter(us); return len(c) >= MINP and max(c.values()) / sum(c.values()) <= TOP, len(c), (max(c.values()) / sum(c.values()) if c else 1)
    # opening ranges: per-class share of each player's opens, averaged over players
    ranges = {}
    def cell(rows):
        by = collections.Counter(r['u'] for r in rows); s = [0.0] * 169
        for r in rows: s[CI[r['c']]] += 1 / by[r['u']]
        n = len(by); return [x / n for x in s]
    for k, f in [('all', lambda o: True)] + [(g, (lambda g: lambda o: o['g'] == g)(g)) for g in GROUPS] + [(f'{g}|{d}', (lambda g, d: lambda o: o['g'] == g and bucket(o['dep'], DEPTH) == d)(g, d)) for g in GROUPS for d in range(6)]:
        rows = [o for o in E['opens'] if f(o)]; good, npl, top = okc([o['u'] for o in rows]) if rows else (False, 0, 1); own = good and len(rows) >= 100
        ranges[k] = dict(own=own, n=len(rows), players=npl, top=round(top, 3), shares=[round(x, 6) for x in cell(rows)] if own else None)
    def rng(g, dep):
        for k in (f'{g}|{bucket(dep, DEPTH)}', g, 'all'):
            if ranges[k]['own']: return ranges[k]['shares']
    def eq(c, w): h = CI[c]; t = sum(w); return sum(EQ[h][i] * w[i] for i in range(169) if w[i]) / t
    memo = {}
    # fold of the opener to a big blind's all in: mean of players' own rates
    folds = {}
    def rate(rows):
        by = collections.defaultdict(list); [by[r['u']].append(r['fold']) for r in rows]; m = [sum(v) / len(v) for v in by.values()]; mu = sum(m) / len(m); return mu, (math.sqrt(sum((x - mu) ** 2 for x in m) / max(1, len(m) - 1) / len(m)) if len(m) > 1 else 1)
    for k, f in [('all', lambda o: True)] + [(str(a), (lambda a: lambda o: bucket(o['add'], ADD) == a)(a)) for a in range(4)] + [(f'{g}|{a}', (lambda g, a: lambda o: o['og'] == g and bucket(o['add'], ADD) == a)(g, a)) for g in GROUPS for a in range(4)]:
        rows = [o for o in E['jams'] if f(o)]; good, npl, top = okc([o['u'] for o in rows]) if rows else (False, 0, 1); m, se = rate(rows) if rows else (None, None)
        folds[k] = dict(own=good, n=len(rows), players=npl, top=round(top, 3), fold=round(m, 5) if good else None, raw=m and round(m, 5), se=se and round(se, 5))
    # realised share of a really played call: base + blind against blind + 12 bb or less + shape, each player once
    C = E['calls']; cnt = collections.Counter(c['u'] for c in C); W = [1 / cnt[c['u']] for c in C]
    for c in C:
        k = (c['c'], c['og'], bucket(c['dep'], DEPTH)); memo[k] = memo.get(k) or eq(c['c'], rng(c['og'], c['dep'])); c['e'] = memo[k]
    D = [c['e'] * c['P'] for c in C]; Y = [c['ret'] - c['cv'] for c in C]
    def ratio(ix, R):
        d = sum(W[i] * D[i] for i in ix); m = sum(W[i] * R[i] for i in ix) / d; g = collections.defaultdict(float)
        for i in ix: g[C[i]['u']] += W[i] * (R[i] - m * D[i])
        return m, math.sqrt(sum(z * z for z in g.values())) / d
    allix = range(len(C)); base, bse = ratio(allix, Y); res = [Y[i] - base * D[i] for i in allix]; share = dict(base=round(base, 5), baseSe=round(bse, 5), n=len(C), players=len(cnt)); fitS = {}
    for name, keyf, keys in (('blindOpener', lambda c: c['og'] == 'sb', (False, True)), ('shape', lambda c: shape(c['c']), SHAPES), ('short', lambda c: c['eff'] <= 12, (False, True))):
        raw = {}
        for k in keys:
            ix = [i for i in allix if keyf(C[i]) == k]; good, npl, top = okc([C[i]['u'] for i in ix]); m, se = ratio(ix, res); raw[k] = (m, se, len(ix), npl, round(top, 3), good)
        # between-cell variance beyond noise (DerSimonian-Laird: precision-weighted, so one thin cell cannot hide the rest)
        v = [1 / (s * s) for m, s, *_ in raw.values()]; mu = sum(q * r[0] for q, r in zip(v, raw.values())) / sum(v); Q = sum(q * (r[0] - mu) ** 2 for q, r in zip(v, raw.values()))
        t2 = max(0.0, (Q - (len(raw) - 1)) / (sum(v) - sum(q * q for q in v) / sum(v))); share[name] = {}
        for k, (m, se, n, npl, top, good) in raw.items():
            w = t2 / (t2 + se * se) if good and t2 > 0 else 0.0; share[name][str(k)] = round(w * m, 5); fitS[f'{name}:{k}'] = dict(raw=round(m, 5), se=round(se, 5), n=n, players=npl, top=top, weight=round(w, 4))
        res = [res[i] - share[name][str(keyf(C[i]))] * D[i] for i in allix]
    small = sum(o['small'] for o in E['opensize']) / len(E['opensize'])
    json.dump(dict(window=E['window'], depthEdges=DEPTH, addEdges=ADD, ranges=ranges, folds=folds, share=share, shareFit=fitS, smallOpenShare=round(small, 4), counts=dict(opens=len(E['opens']), openers=len({o['u'] for o in E['opens']}), jams=len(E['jams']), answerers=len({o['u'] for o in E['jams']}), peopleAnswerers=E['peopleAnswerers'], peopleAnswers=E['peopleAnswers'], calls=len(C), callers=len(cnt))), open(out + '/tables.json', 'w'), indent=1)
    print(json.dumps(share)); print({k: v['fold'] for k, v in folds.items()})
if __name__ == '__main__': main(sys.argv[1], sys.argv[2], sys.argv[3]); sys.exit(0)
