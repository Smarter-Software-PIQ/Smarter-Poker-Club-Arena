#!/usr/bin/env python3
"""reraise20: parse the fit export (fit/sql/export.sql rows) into opener-facing-a-re-raise nodes.
One node per hand: folds, ONE first-in non-all-in raise (the open), folds, ONE re-raise (raise index 2), folds, then the opener answers.
Usage: parse.py <glob of export json files> <out.pkl>. The rows hold hand classes: the output stays in the private work folder."""
import sys, json, glob, pickle, collections
EPS = 1e-9
def parse_row(r):
    acts = r.get('acts') or []
    if r.get('aof') or len(acts) < 3: return None, 'aof_or_short'
    seats0 = r.get('seats0') or []
    if len(seats0) < 3: return None, 'dealt<3'
    bb = float(r['bb'])
    if not bb > 0: return None, 'bb'
    io = next((i for i, a in enumerate(acts) if a[1] != 'fold'), None)
    if io is None or acts[io][1] != 'raise': return None, 'open_not_raise'
    o = acts[io]; so = o[0]; orow = o[6]; o_tot = float(orow[1]) + float(orow[2]); o_amt = float(o[2])
    if o_amt >= o_tot - EPS: return None, 'open_all_in'
    ir = next((i for i in range(io + 1, len(acts)) if acts[i][1] != 'fold'), None)
    if ir is None or acts[ir][1] not in ('raise', 'all_in'): return None, 'no_reraise'
    x = acts[ir]; s3 = x[0]; xrow = x[6]; x_tot = float(xrow[1]) + float(xrow[2]); x_amt = float(x[2])
    if x[1] == 'all_in' and x_tot <= o_amt + EPS: return None, 'reraise_is_call'
    jam3 = x[1] == 'all_in' or x_amt >= x_tot - EPS
    ia = next((i for i in range(ir + 1, len(acts)) if acts[i][0] == so), None)
    if ia is None: return None, 'opener_no_answer'
    if any(a[1] != 'fold' for a in acts[ir + 1:ia]): return None, 'multiway'
    a = acts[ia]; arow = a[6]; a_tot = float(arow[1]) + float(arow[2])
    level = float(a[5]); pot = float(a[3]); tocall = float(a[4])
    if a[1] == 'fold': kind = 'F'
    elif a[1] == 'call': kind = 'C'
    elif a[1] == 'all_in' and a_tot <= level + EPS: kind = 'C'
    elif a[1] == 'all_in' or float(a[2]) >= a_tot - EPS: kind = 'J'
    elif a[1] == 'raise': kind = 'R'
    else: kind = 'X'
    if jam3 and kind in ('J', 'R'): kind = 'C'   # over an all-in re-raise, any all in or raise is the call
    resp = None
    if kind in ('J', 'R'):
        nxt = next((b for b in acts[ia + 1:] if b[0] == s3), None)
        if nxt is not None: resp = 'fold' if nxt[1] == 'fold' else 'call' if nxt[1] in ('call', 'all_in') else 'rr'
    sbs, bbs = r.get('sbs'), r.get('bbs')
    seat3 = 'sb' if s3 == sbs else 'bb' if s3 == bbs else 'other'
    op_blind = 'sb' if so == sbs else 'bb' if so == bbs else None
    # postflop position of the opener against the re-raiser
    if seat3 in ('sb', 'bb'): ip = not (op_blind == 'sb' and seat3 == 'bb')
    else: ip = False
    facts = {f[0]: f for f in (r.get('facts') or [])}
    fo, fx = facts.get(so), facts.get(s3)
    eff = min(a_tot, x_tot)
    call_amt = min(tocall, float(arow[1]))
    committed = float(arow[3])  # the opener's chips in this hand before the decision (public row)
    st = r.get('st') or [None] * 14
    return dict(id=r['id'], t=str(r['t'])[:19].replace(' ', 'T'), bb=bb, tid=r.get('tid'), so=so, s3=s3, seat3=seat3, op_blind=op_blind, ip=ip,
                jam3=jam3, kind=kind, resp=resp, eff=eff / bb, o_amt=o_amt / bb, x_amt=x_amt / bb, pot=pot / bb, call=call_amt / bb,
                committed=committed / bb, o_tot=a_tot / bb, x_tot=x_tot / bb, behind_after_call=(float(arow[1]) - call_amt) / bb,
                ndealt=len(seats0), ante=float(r.get('ante') or 0) / bb,
                o_uid=fo[1] if fo else None, o_horse=(bool(fo[2]) if fo and fo[2] is not None else None), oc=fo[3] if fo else None,
                o_net=(float(fo[4]) / bb if fo and fo[4] is not None else None), o_inv=(float(fo[5]) / bb if fo and fo[5] is not None else None),
                x_uid=fx[1] if fx else None, x_horse=(bool(fx[2]) if fx and fx[2] is not None else None), xc=fx[3] if fx else None,
                x_net=(float(fx[4]) / bb if fx and fx[4] is not None else None),
                people=[f[1] for f in (r.get('facts') or []) if f[2] is False],
                fmt=st[0], pko=st[1] == 'true', bounty=st[2] == 'true', mystery=st[3] == 'true', sat=st[4] == 'true', itm=st[5] == 'true',
                ft=st[6] == 'true', bubble=st[7] == 'true'), None
if __name__ == '__main__':
    out = []; st = collections.Counter(); seen = set()
    for f in sorted(glob.glob(sys.argv[1])):
        for l in open(f):
            l = l.strip()
            if not l: continue
            r = json.loads(l)
            if r['id'] in seen: continue
            seen.add(r['id'])
            n, why = parse_row(r)
            if n is None: st[why] += 1; continue
            st['node'] += 1; out.append(n)
    pickle.dump(out, open(sys.argv[2], 'wb'))
    print(dict(st))
    print('kinds', collections.Counter((n['jam3'], n['kind']) for n in out))
