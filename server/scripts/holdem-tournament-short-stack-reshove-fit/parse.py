#!/usr/bin/env python3
"""reshove20: parse the fit export (fit/sql/export.sql rows) into four event lists (no ids of cards leave the private work folder):
 opens    : one per hand: the first-in non-all-in raise (nobody limped before it): raiser seat group (btn/co/hj/ep/sb/bb), his depth,
            his class where his cards are known.
 calls    : non-blind players who CALL that open (not all in) before any re-raise: depth, class (the flat-call range), and, for the
            realisation, net from the decision onward, chips in before, pot, callers before, behind-after-call, raiser behind.
 nodes    : the option's node: a non-blind seat's first voluntary action after folds, one first-in non-all-in open, only non-all-in
            calls / folds; effective depth <= 25 bb (min(own chips, largest other live stack)); kind F / C / J (all in) / R (re-raise).
 resp     : after such an open (and callers), the FIRST re-raise is an all in by a player X: every live player's first answer to it while
            nobody has called it yet: role (raiser / caller / behind_blind / behind_other), chips to add, price, fold or call, class.
Usage: parse.py '<glob>' <out.pkl>"""
import sys, json, glob, pickle, collections
EPS = 1e-9
RK = {'A':'A','K':'K','Q':'Q','J':'J','T':'T','10':'T','9':'9','8':'8','7':'7','6':'6','5':'5','4':'4','3':'3','2':'2'}
RANKS = 'AKQJT98765432'
def card(c):
    if isinstance(c, dict): r, s = str(c.get('rank')), str(c.get('suit'))
    else: c = str(c); r, s = c[:-1], c[-1]
    r = RK.get(r.upper() if r != '10' else '10'); s = s[0].lower() if s else None
    if r is None or s not in 'cdhs': return None
    return RANKS.index(r) * 4 + 'cdhs'.index(s)
def cards(x):
    if not x or len(x) != 2: return None
    a = [card(c) for c in x]
    return None if None in a or a[0] == a[1] else tuple(a)
def cls(cc):
    if not cc: return None
    r0, r1 = cc[0] // 4, cc[1] // 4; hi, lo = min(r0, r1), max(r0, r1)
    return RANKS[hi] + RANKS[lo] + ('' if hi == lo else ('s' if cc[0] % 4 == cc[1] % 4 else 'o'))
def parse_row(r):
    out = dict(opens=[], calls=[], nodes=[], resp=[])
    acts = r.get('acts') or []
    if r.get('aof'): return out, 'aof'
    st = r.get('st') or [None] * 10
    if st[4] == 'true': return out, 'satellite'
    seats0 = r.get('seats0') or []
    if len(seats0) < 3 or not acts: return out, 'short'
    bb = float(r['bb']);
    if not bb > 0: return out, 'bb'
    total = {int(s[0]): float(s[1]) + float(s[2]) for s in seats0}
    seats = sorted(total)
    d = r.get('btn'); sbs, bbs = r.get('sbs'), r.get('bbs')
    if d not in seats: return out, 'nodealer'
    n = len(seats); di = seats.index(d)
    rank = {s: (seats.index(s) - di - 1) % n for s in seats}  # 0 = first after the button
    def group(s):
        if s == sbs: return 'sb'
        if s == bbs: return 'bb'
        k = n - 1 - rank[s]   # seats to the button
        return 'btn' if k == 0 else 'co' if k == 1 else 'hj' if k == 2 else 'ep'
    facts = {int(f[0]): f for f in (r.get('facts') or [])}
    def fcards(s):
        f = facts.get(s); return cards(f[5]) if f else None
    def isblind(s): return s == sbs or s == bbs
    io = next((i for i, a in enumerate(acts) if a[1] != 'fold'), None)
    if io is None or acts[io][1] != 'raise': return out, 'open_not_raise'
    o = acts[io]; so = o[0]; o_amt = float(o[2])
    if o_amt >= total.get(so, 0) - EPS: return out, 'open_all_in'
    oc = fcards(so)
    out['opens'].append(dict(grp=group(so), dep=total[so] / bb, c=cls(oc), u=(facts.get(so) or [None, None])[1], t=r['t']))
    folded = set(a[0] for a in acts[:io] if a[1] == 'fold'); callers = []; acted = set(a[0] for a in acts[:io + 1])
    level = o_amt; shove = None
    for i in range(io + 1, len(acts)):
        a = acts[i]; s = a[0]; act = a[1]; amt = float(a[2] or 0); row = a[6] or [s, 0, 0, 0]
        stot = float(row[1]) + float(row[2]); pot = float(a[3] or 0); tocall = float(a[4] or 0)
        first = s not in acted
        live_other = [x for x in seats if x != s and x not in folded]
        eff = min(stot, max([total[x] for x in live_other] or [0])) / bb
        if first and not isblind(s) and s != so:
            kind = 'F' if act == 'fold' else 'C' if act == 'call' else ('J' if (act == 'all_in' or amt >= stot - EPS) else 'R') if act in ('raise', 'all_in') else 'X'
            if act == 'all_in' and stot <= level + EPS: kind = 'C'
            cc = fcards(s); f = facts.get(s)
            out['nodes'].append(dict(t=r['t'], eff=eff, dep=stot / bb, kind=kind, c=cls(cc), u=f[1] if f else None, horse=(f[2] if f else None),
                                     rgrp=group(so), rdep=total[so] / bb, ncall=len(callers), pot=pot / bb, call=min(tocall, float(row[1])) / bb,
                                     ip=True, people=[x[1] for x in (r.get('facts') or []) if x[2] is False], hh=r.get('hh'),
                                     net=(float(f[3]) / bb if f and f[3] is not None else None), comm=float(row[3] or 0) / bb,
                                     behind_after=(float(row[1]) - min(tocall, float(row[1]))) / bb,
                                     rbehind=(total[so] - o_amt) / bb, pko=st[1] == 'true' or st[2] == 'true' or st[3] == 'true'))
        if act == 'fold': folded.add(s); acted.add(s); continue
        if act == 'call' or (act == 'all_in' and stot <= level + EPS):
            if act == 'all_in' or amt >= stot - EPS: return out, 'caller_all_in'
            if not isblind(s):
                cc = fcards(s); f = facts.get(s)
                out['calls'].append(dict(dep=stot / bb, c=cls(cc), u=f[1] if f else None, t=r['t']))
            callers.append(s); acted.add(s); continue
        if act in ('raise', 'all_in'):
            if act == 'all_in' or amt >= stot - EPS: shove = (i, s, stot)
            break
        break
    if shove:
        i0, sx, xtot = shove; called = False; done = set()
        for a in acts[i0 + 1:]:
            s = a[0]
            if s in done or s == sx: continue
            done.add(s)
            if s in folded: continue
            act = a[1]; row = a[6] or [s, 0, 0, 0]; stot = float(row[1]) + float(row[2]); bet = float(row[2])
            add = min(xtot, stot) - bet; pot = float(a[3] or 0)
            role = 'raiser' if s == so else 'caller' if s in callers else ('behind_blind' if isblind(s) else 'behind_other')
            ans = 'fold' if act == 'fold' else 'call' if act in ('call', 'all_in') else 'raise'
            if ans == 'raise': ans = 'call'
            cc = fcards(s); f = facts.get(s)
            out['resp'].append(dict(t=r['t'], role=role, add=add / bb, price=add / max(EPS, pot + add), ans=ans, c=cls(cc),
                                    u=f[1] if f else None, horse=(f[2] if f else None), first_open_grp=group(so), rdep=total[so] / bb,
                                    xdep=xtot / bb, hh=r.get('hh')))
            if ans == 'call': break
    return out, None
if __name__ == '__main__':
    agg = dict(opens=[], calls=[], nodes=[], resp=[]); stt = collections.Counter(); seen = set()
    for fpath in sorted(glob.glob(sys.argv[1])):
        for l in open(fpath):
            l = l.strip()
            if not l: continue
            r = json.loads(l)
            if r['id'] in seen: continue
            seen.add(r['id'])
            o, why = parse_row(r)
            stt[why or 'ok'] += 1
            for k in agg: agg[k].extend(o[k])
    pickle.dump(agg, open(sys.argv[2], 'wb'))
    print(dict(stt)); print({k: len(v) for k, v in agg.items()})
    print('node kinds', collections.Counter((n['kind'], n['eff'] <= 25) for n in agg['nodes']))
    print('resp', collections.Counter((x['role'], x['ans']) for x in agg['resp']))
