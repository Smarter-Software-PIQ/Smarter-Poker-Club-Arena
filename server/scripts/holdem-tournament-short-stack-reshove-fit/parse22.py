#!/usr/bin/env python3
"""reshove22 parser (extends reshove21/fit/parse.py; read-only export rows -> events). People's cards are never used:
cards are kept only for a seat whose facts row says is_horse (the reshove22 export does not even select them).
 resp : every live player's first answer to the FIRST all-in re-raise over a single non-all-in first-in open (+ flat callers),
        while nobody has called it yet: role, add (bb), price add/(pot+add), stot (his chips, bb), frac = add/stot capped,
        nrem = live players still to answer after him, pos = answer order index, xdep (shover's chips, bb), open group,
        his cards (Horse only), uid (player), tid, hand id, t.
 nodes: the option's node (non-blind first action after folds, one non-all-in open, only non-all-in calls), eff <= 25 bb:
        kind F/C/J/R, hero cards (Horse only), pot, call, comm, net (realised, bb), raiser group/depth, ncall, the answerers a
        jam would face in table order (role, total, bet, horse, cards if Horse, uid), bounty flag, stage.
 calls: non-blind flat calls of the open (depth, class if Horse), opens: first-in opens (group, depth, class if Horse)."""
import sys, json, glob, pickle, collections
EPS = 1e-9
RANKS = 'AKQJT98765432'
RK = {'A':'A','K':'K','Q':'Q','J':'J','T':'T','10':'T','9':'9','8':'8','7':'7','6':'6','5':'5','4':'4','3':'3','2':'2'}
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
    bb = float(r['bb'])
    if not bb > 0: return out, 'bb'
    total = {int(s[0]): float(s[1]) + float(s[2]) for s in seats0}
    bet0 = {int(s[0]): float(s[2]) for s in seats0}
    seats = sorted(total)
    d = r.get('btn'); sbs, bbs = r.get('sbs'), r.get('bbs')
    if d not in seats: return out, 'nodealer'
    n = len(seats); di = seats.index(d)
    order = [seats[(di + 1 + k) % n] for k in range(n)]   # small blind first, button last
    def group(s):
        if s == sbs: return 'sb'
        if s == bbs: return 'bb'
        k = n - 1 - order.index(s)
        return 'btn' if k == 0 else 'co' if k == 1 else 'hj' if k == 2 else 'ep'
    facts = {int(f[0]): f for f in (r.get('facts') or [])}
    def horse(s): f = facts.get(s); return bool(f and f[2] is True)
    def fcards(s):
        f = facts.get(s); return cards(f[5]) if (f and f[2] is True) else None   # Horse cards only
    def uid(s): f = facts.get(s); return f[1] if f else None
    def isblind(s): return s == sbs or s == bbs
    bounty = st[1] == 'true' or st[2] == 'true' or st[3] == 'true'
    stage = dict(itm=st[5] == 'true', ft=st[6] == 'true', bubble=st[7] == 'true', left=int(st[8]) if st[8] not in (None, '') else None,
                 paid=int(st[9]) if st[9] not in (None, '') else None, bounty=bounty, fmt=st[0])
    io = next((i for i, a in enumerate(acts) if a[1] != 'fold'), None)
    if io is None or acts[io][1] != 'raise': return out, 'open_not_raise'
    o = acts[io]; so = o[0]; o_amt = float(o[2])
    if o_amt >= total.get(so, 0) - EPS: return out, 'open_all_in'
    out['opens'].append(dict(grp=group(so), dep=total[so] / bb, c=cls(fcards(so)), u=uid(so), t=r['t']))
    folded = set(a[0] for a in acts[:io] if a[1] == 'fold'); callers = []; acted = set(a[0] for a in acts[:io + 1])
    level = o_amt; shove = None
    bet = dict(bet0); bet[so] = o_amt
    for i in range(io + 1, len(acts)):
        a = acts[i]; s = a[0]; act = a[1]; amt = float(a[2] or 0); row = a[6] or [s, 0, 0, 0]
        stot = float(row[1]) + float(row[2]); pot = float(a[3] or 0); tocall = float(a[4] or 0)
        first = s not in acted
        live_other = [x for x in seats if x != s and x not in folded]
        eff = min(stot, max([total[x] for x in live_other] or [0])) / bb
        if first and not isblind(s) and s != so:
            kind = 'F' if act == 'fold' else 'C' if act == 'call' else ('J' if (act == 'all_in' or amt >= stot - EPS) else 'R') if act in ('raise', 'all_in') else 'X'
            if act == 'all_in' and stot <= level + EPS: kind = 'C'
            f = facts.get(s)
            if eff <= 25.0001:
                hi = order.index(s); rot = order[hi + 1:] + order[:hi]
                ans = []
                for x in rot:
                    if x in folded or x == s: continue
                    if x not in total: continue
                    role = 'raiser' if x == so else 'caller' if x in callers else ('behind_blind' if isblind(x) else 'behind_other')
                    ans.append(dict(role=role, total=total[x] / bb, bet=bet.get(x, 0.0) / bb, horse=horse(x), cc=fcards(x), u=uid(x),
                                    grp=group(x)))
                out['nodes'].append(dict(hid=r['id'], t=r['t'], tid=r.get('tid'), eff=eff, dep=stot / bb, kind=kind, hc=fcards(s), horse=horse(s),
                                         u=uid(s), rgrp=group(so), rdep=total[so] / bb, ncall=len(callers), pot=pot / bb,
                                         call=min(tocall, float(row[1])) / bb, tot=stot / bb, mybet=float(row[2]) / bb,
                                         net=(float(f[3]) / bb if f and f[3] is not None else None), comm=float(row[3] or 0) / bb,
                                         stage=stage, hh=r.get('hh'), ans=ans, rc=fcards(so),
                                         people=sum(1 for x in (r.get('facts') or []) if x[2] is False)))
        if act == 'fold': folded.add(s); acted.add(s); continue
        if act == 'call' or (act == 'all_in' and stot <= level + EPS):
            if act == 'all_in' or amt >= stot - EPS: return out, 'caller_all_in'
            if not isblind(s): out['calls'].append(dict(dep=stot / bb, c=cls(fcards(s)), u=uid(s), t=r['t']))
            callers.append(s); acted.add(s); bet[s] = level; continue
        if act in ('raise', 'all_in'):
            if act == 'all_in' or amt >= stot - EPS: shove = (i, s, stot)
            break
        break
    if shove:
        i0, sx, xtot = shove; done = set(); ncalled = 0
        hi = order.index(sx); rot = [x for x in order[hi + 1:] + order[:hi] if x not in folded and x != sx]
        k = 0
        for a in acts[i0 + 1:]:
            s = a[0]
            if s in done or s == sx: continue
            done.add(s)
            if s in folded: continue
            act = a[1]; row = a[6] or [s, 0, 0, 0]; stot = float(row[1]) + float(row[2]); b = float(row[2])
            add = min(xtot, stot) - b; pot = float(a[3] or 0)
            role = 'raiser' if s == so else 'caller' if s in callers else ('behind_blind' if isblind(s) else 'behind_other')
            ansr = 'fold' if act == 'fold' else 'call'
            nrem = sum(1 for x in rot if x not in done)
            out['resp'].append(dict(t=r['t'], hid=r['id'], tid=r.get('tid'), role=role, add=add / bb, price=add / max(EPS, pot + add),
                                    stot=stot / bb, frac=min(1.0, add / max(EPS, stot - b)), nrem=nrem, pos=k, ans=ansr,
                                    cc=fcards(s), c=cls(fcards(s)), u=uid(s), horse=horse(s), ogrp=group(so), rdep=total[so] / bb,
                                    xdep=xtot / bb, pot=pot / bb, hh=r.get('hh'), bounty=bounty, ncalled=ncalled,
                                    covers=1 if stot >= xtot - EPS else 0))
            k += 1
            if ansr == 'call':
                ncalled += 1
                if act != 'all_in' and stot > xtot + EPS and act == 'raise': break   # a re-raise over the jam: stop
            if ncalled >= 2: break
    return out, None
if __name__ == '__main__':
    agg = dict(opens=[], calls=[], nodes=[], resp=[]); stt = collections.Counter(); seen = set()
    for pat in sys.argv[1:-1]:
        for fpath in sorted(glob.glob(pat)):
            for l in open(fpath):
                l = l.strip()
                if not l: continue
                r = json.loads(l)
                if r['id'] in seen: continue
                seen.add(r['id'])
                t = str(r['t'])[:19].replace(' ', 'T')
                if t >= '2026-12-21T06:00:00': stt['after_dec20_dropped'] += 1; continue   # data rule: nothing from Dec 21 Chicago
                o, why = parse_row(r)
                stt[why or 'ok'] += 1
                for k in agg: agg[k].extend(o[k])
    pickle.dump(agg, open(sys.argv[-1], 'wb'))
    print(dict(stt)); print({k: len(v) for k, v in agg.items()})
    sys.exit(0)
