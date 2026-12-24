"""Step 2, the dataset: every first-in decision (folded to, not the big blind) of a Horse at 6..30 bb effective in an NLH tournament hand. Chips in bb.
gain = luck-adjusted chips won from the decision on, against folding (= 0). Written from hand_history actions only; Horse classes only."""
import gzip, json, glob, pickle, collections
HOR = set(open('horses.txt').read().split()); T = {}
for l in open('tours.jsonl'): x = json.loads(l); T[x['id']] = x
VOL = {'fold', 'check', 'call', 'bet', 'raise', 'all_in'}; R = []; c = collections.Counter(); seen = set()
for p in sorted(glob.glob('raw/*.jsonl.gz')):
    for l in gzip.open(p, 'rt'):
        h = json.loads(l)
        if h['id'] in seen: continue
        seen.add(h['id']); c['hands'] += 1; n0 = h.get('n0'); t = T.get(h['tid'])
        if not n0 or not n0.get('seats') or not h['act'] or not h['pl']: c['no node'] += 1; continue
        if t and t['aof']: c['aof'] += 1; continue
        bb = float(h['bb']); rows = {s[0]: s for s in n0['seats']}; s2u = {x[0]: x[1] for x in h['pl']}; pre = [a for a in h['act'] if a[3] == 'p']
        if any(int(s[6] or 0) for s in n0['seats']) : c['someone all in on a post'] += 1; continue
        bbs = [a[0] for a in pre if a[1] == 'bb']; sbs = [a[0] for a in pre if a[1] == 'sb']
        if len(bbs) != 1 or bbs[0] not in rows: c['no bb'] += 1; continue
        seats = sorted(rows); i = seats.index(bbs[0]); ring = seats[i + 1:] + seats[:i + 1]; fx = {f[0]: f for f in h['f'] or []}; ts = n0['ts'] or {}
        acts = [a for a in pre if a[1] in VOL and a[4] != 'fo']
        for k, a in enumerate(acts):
            s = a[0]
            if s == bbs[0] or s not in rows or s not in s2u: break
            me = rows[s]; j = ring.index(s); beh = ring[j + 1:]; u = s2u[s]
            hc = float(me[1]) + float(me[2]); eff = min(hc, max(float(rows[q][1]) + float(rows[q][2]) for q in beh)) / bb
            if u in HOR and 3 <= eff <= 30 and s in fx and fx[s][7]:
                f = fx[s]; ev = f[2] if f[2] is not None else f[1]; resp = [b for b in acts[k + 1:]]
                r1 = {}
                for b in resp:
                    if b[0] == s: break
                    if b[0] in beh and b[0] not in r1: r1[b[0]] = b[1]
                    if b[1] in ('raise', 'all_in', 'bet'): break
                R.append(dict(h=h['id'], tid=h['tid'], ca=h['ca'][:19], u=u, s=s, act=a[1], amt=float(a[2] or 0) / bb, cls=f[7], eff=eff, dep=hc / bb, nb=len(beh), n=len(seats), pos='SB' if (sbs and s == sbs[0]) else 'x',
                    btn=s == h['btn'], sbdead=not sbs, gain=(float(ev) + float(me[3])) / bb, raw=(float(f[1]) + float(me[3])) / bb, ai=f[3], ais=f[4], posted=float(me[2]) / bb, pot=float(a[5] or 0) / bb if a[5] is not None else None,
                    live=any(s2u.get(q) not in HOR for q in beh), people=[s2u.get(q) for q in beh if s2u.get(q) not in HOR], stk=[round((float(rows[q][1]) + float(rows[q][2])) / bb, 2) for q in beh], uu=[s2u.get(q) for q in beh], r1=r1, ts=ts, ty=(t or {}).get('ty'), bty=bool(ts.get('isBounty') or ts.get('isPko') or ts.get('isMysteryBounty')), ante=float(n0['ante'] or 0) / bb, at=n0['at']))
                c['dec'] += 1
            if a[1] != 'fold': break
pickle.dump(R, open('ds.pkl', 'wb')); print(c, len(R), min(r['ca'] for r in R), max(r['ca'] for r in R))
