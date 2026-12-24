#!/usr/bin/env python3
"""Pulled rows (big-blind-call-export.sql) -> the public events fit.py reads. People's cards are never in the rows; a card is
kept only where the facts row says is_horse. Hands whose button seat holds no player are skipped (the seat group is counted from it).
 opens  first-in non-all-in raises of Horses, hands of the 1-in-4 md5 sample only; satellites included (one open is one open)
 jams   the opener's answer to a big blind's all in over a raise to 2.5 bb or less, nobody else in; no satellites; every opener
 calls  a big-blind Horse's flat call of such a raise at 25 bb effective or less: what came back + the call, and the equity noise term
        (1.3 x (equity against the opener's real Horse cards - equity against his class range) x pot, added by fit.py), which only removes noise
Usage: parse.py <rows.ndjson> <events.pkl> <from ISO> <to ISO>"""
import sys, json, hashlib, pickle
RK = 'AKQJT98765432'
def ids(v):
    if not v or len(v) != 2: return None
    o = []
    for c in v:
        r, s = (str(c['rank']), str(c['suit'])) if isinstance(c, dict) else (str(c)[:-1], str(c)[-1])
        o.append(RK.index('T' if r == '10' else r.upper()) * 4 + 'cdhs'.index(s[0].lower()))
    return o if o[0] != o[1] else None
def cls(a):
    if not a: return None
    p, q = sorted((a[0] // 4, a[1] // 4)); return RK[p] + RK[q] + ('' if p == q else 's' if a[0] % 4 == a[1] % 4 else 'o')
def main(rows, out, t0, t1):
    E = dict(opens=[], jams=[], calls=[], opensize=[]); people = set(); pans = 0; seen = set()
    for l in open(rows):
        r = json.loads(l); t = str(r['t'])[:19].replace(' ', 'T'); A = r.get('acts') or []; S = r.get('seats0') or []; st = r.get('st') or [None] * 10
        if r['id'] in seen or not t0[:19] <= t < t1[:19]: continue
        seen.add(r['id'])
        if r.get('aof') or len(S) < 3 or not A: continue
        bb = float(r['bb']); tot = {int(s[0]): (float(s[1]) + float(s[2])) / bb for s in S}; seats = sorted(tot); d, sbs, bbs = r.get('btn'), r.get('sbs'), r.get('bbs')
        if d not in seats: continue
        order = [s for s in seats if s > d] + [s for s in seats if s <= d]
        io = next((i for i, a in enumerate(A) if a[1] != 'fold'), None)
        if io is None or A[io][1] != 'raise': continue
        so = A[io][0]; to = float(A[io][2]) / bb
        if to >= tot[so] - 1e-9 or so == bbs: continue
        k = len(order) - 1 - order.index(so); g = 'sb' if so == sbs else ['btn', 'co', 'hj'][k] if k < 3 else 'ep'
        F = {int(f[0]): f for f in r.get('facts') or []}; horse = lambda s: s in F and F[s][2] is True; card = lambda s: ids(F[s][5]) if horse(s) else None; uid = lambda s: F[s][1] if s in F else None
        sat = st[4] == 'true'
        if hashlib.md5(str(r['id']).encode()).hexdigest()[0] in '0123' and horse(so) and card(so) and uid(so):
            E['opens'].append(dict(g=g, dep=tot[so], c=cls(card(so)), u=uid(so)))
            if tot[so] <= 25: E['opensize'].append(dict(small=to <= 2.5 + 1e-6))
        nx = next((i for i in range(io + 1, len(A)) if A[i][1] != 'fold'), None)
        if nx is None or A[nx][0] != bbs or sat or to > 2.5 + 1e-6 or not A[nx][6]: continue
        a = A[nx]; me = a[6]; stack = (float(me[1]) + float(me[2])) / bb; eff = min(stack, tot[so])
        if eff > 25 or not uid(bbs): continue
        if a[1] == 'all_in' and stack > to + 1e-9:
            an = next((x[1] for x in A[nx + 1:] if x[0] == so), None)
            if an and eff - to > 1e-9 and uid(so):
                E['jams'].append(dict(og=g, add=eff - to, fold=float(an == 'fold'), u=uid(so)))
                if not horse(so): people.add(uid(so)); pans += 1
        elif a[1] == 'call' and horse(bbs) and card(bbs) and F[bbs][3] is not None:
            call = min(float(a[4]), float(me[1])) / bb
            if call >= float(me[1]) / bb - 1e-9: continue
            E['calls'].append(dict(og=g, eff=eff, dep=tot[so], c=cls(card(bbs)), oc=cls(card(so)), P=float(a[3]) / bb + call, call=call, ret=(float(F[bbs][3]) + float(me[3] or 0)) / bb + call, u=uid(bbs)))
    E['window'] = [t0, t1]; E['peopleAnswers'] = pans; E['peopleAnswerers'] = len(people)
    pickle.dump(E, open(out, 'wb')); print({k: len(v) for k, v in E.items() if isinstance(v, list)})
if __name__ == '__main__': main(sys.argv[1], sys.argv[2], sys.argv[3], sys.argv[4]); sys.exit(0)
