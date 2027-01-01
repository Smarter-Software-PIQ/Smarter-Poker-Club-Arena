#!/usr/bin/env python3
"""PEOPLE'S ANSWER TO A RAISE OF THEIR SMALL FIRST BET (PLO/NLH lane worker blockraise28, 2026-12-28).

usage: fit.py <folder of pages (json arrays of pull.sql rows)> <out.json> [from] [to]

One answer: no-limit hold'em, flop or turn, two players in the hand; a PERSON made the street's first bet, .10 to .35 of
the pot, not all-in; one raise by a player who acts after him, nobody all-in by it; his next action. SIZE = the chips he
must add to call / the pot after the raiser's call. FOLD SHARE = one logistic curve in log(size), slope shrunk to 0 by a
unit normal (the size effect was first seen in these same hands). Error: the wider of the curve's own and the one with
each person as one unit. Public actions only: no card is pulled.
"""
import collections, glob, json, math, sys

LO, HI, SMALLEST, REF, RIDGE = 0.10, 0.35, 0.45, 0.75, 1.0

def answers(rows):
    out = []
    for h in rows:
        if not h.get('s0') or h.get('btn') is None: continue
        who = {p[0]: (p[1], p[2]) for p in h['pl']}
        start = {s[0]: float(s[1]) + float(s[3]) for s in h['s0']}
        order = sorted(start, key=lambda s: (s - h['btn'] - 1) % 100)
        live, tot, bet = set(start), collections.defaultdict(float), collections.defaultdict(float)
        pot, cur, stage, first, ev = 0.0, 0.0, 'p', False, None
        for seat, a, amt, sg in h['act']:
            if a in ('return', 'win', 'show', 'muck') or seat not in start: continue
            amt = float(amt or 0)
            if sg != stage: stage, cur, first, ev = sg, 0.0, False, None; bet.clear()
            if a in ('sb', 'bb', 'ante', 'straddle', 'post', 'dead', 'post_dead', 'dead_blind'):
                pot += amt; tot[seat] += amt
                if a != 'ante': bet[seat] += amt; cur = max(cur, bet[seat])
                continue
            before = pot
            raises = a in ('bet', 'raise', 'all_in') and bet[seat] + amt > cur + 1e-9
            if ev and ev.get('raised') and seat == ev['seat']:
                r = 'fold' if a == 'fold' else 'raise' if raises else 'call'
                out.append(dict(user=who[seat][0], street=stage, size=ev['size'], fold=int(r == 'fold'), reraise=int(r == 'raise'), trn=bool(h['trn'])))
                ev = None
            pot += amt; tot[seat] += amt; bet[seat] += amt
            jam = tot[seat] >= start[seat] - 1e-6
            if stage in 'ft' and raises and cur <= 1e-9 and not first:
                first = True
                if before > 0 and LO <= round(amt / before, 4) <= HI and not jam and len(live) == 2 and who.get(seat, (0, True))[1] is False:
                    ev = dict(seat=seat, bet=amt, pot=before)
            elif ev and not ev.get('raised') and seat != ev['seat']:
                if raises and not jam and order.index(seat) > order.index(ev['seat']):
                    more, behind = bet[seat] - ev['bet'], start[ev['seat']] - tot[ev['seat']]
                    size = more / (ev['pot'] + 2 * ev['bet'])
                    if more < behind - 1e-6 and size >= SMALLEST: ev.update(raised=True, size=size)
                    else: ev = None
                else: ev = None
            if a == 'fold': live.discard(seat)
            cur = max(cur, bet[seat])
    return out

def curve(rows):
    a = b = 0.0
    for _ in range(80):
        g0 = g1 = h00 = h01 = h11 = 0.0
        for r in rows:
            u = math.log(r['size'] / REF); p = 1 / (1 + math.exp(-(a + b * u))); w = p * (1 - p)
            g0 += r['fold'] - p; g1 += (r['fold'] - p) * u; h00 += w; h01 += w * u; h11 += w * u * u
        g1 -= RIDGE * b; h11 += RIDGE; d = h00 * h11 - h01 * h01
        a += (h11 * g0 - h01 * g1) / d; b += (h00 * g1 - h01 * g0) / d
    own = [h11 / d, -h01 / d, h00 / d]
    s = collections.defaultdict(lambda: [0.0, 0.0])
    for r in rows:
        u = math.log(r['size'] / REF); e = r['fold'] - 1 / (1 + math.exp(-(a + b * u))); s[r['user']][0] += e; s[r['user']][1] += e * u
    m00, m01, m11 = (sum(v[i] * v[j] for v in s.values()) for i, j in ((0, 0), (0, 1), (1, 1)))
    i00, i01, i11 = own
    person = [i00 * i00 * m00 + 2 * i00 * i01 * m01 + i01 * i01 * m11,
              i00 * i01 * m00 + (i00 * i11 + i01 * i01) * m01 + i01 * i11 * m11,
              i01 * i01 * m00 + 2 * i01 * i11 * m01 + i11 * i11 * m11]
    return a, b, max(own, person, key=lambda c: c[0])

def pool(rows, a, b, what, key, names):
    # two groups under the one curve: how far each folds from it, each person one unit; pooled when they do not differ
    G = []
    for k, name in names:
        v = [r for r in rows if r[key] == k]; e = [(r['user'], r['fold'] - 1 / (1 + math.exp(-(a + b * math.log(r['size'] / REF))))) for r in v]
        m = sum(x for _, x in e) / len(e); u = collections.defaultdict(float)
        for w, x in e: u[w] += x - m
        G.append(dict(name=name, n=len(v), players=len(u), mean=round(m, 3), se=round(math.sqrt(sum(x * x for x in u.values())) / len(v), 3)))
    w = [1 / g['se'] ** 2 for g in G]; c = sum(x * g['mean'] for x, g in zip(w, G)) / sum(w)
    chi2 = round(sum(x * (g['mean'] - c) ** 2 for x, g in zip(w, G)), 2); p = round(math.erfc(math.sqrt(chi2 / 2)), 4)
    return dict(what=what, unit='folds less the curve, a person one unit', groups=G, chi2=chi2, df=1, p=p, pooled=p >= .05)

def main(folder, dest, frm='2026-09-20', to='2026-12-17'):
    rows, seen = [], set()
    for f in sorted(glob.glob(folder + '/*.json')):
        for h in json.load(open(f)):
            if h['id'] not in seen: seen.add(h['id']); rows.append(h)
    A = answers(sorted(rows, key=lambda h: (h['ts'], h['id'])))
    a, b, cov = curve(A); users = collections.Counter(r['user'] for r in A); n = len(A); rr = sum(r['reraise'] for r in A)
    cells = {}
    for name, lo, hi in (('under .8', SMALLEST, .8), ('.8 and more', .8, 99)):
        v = [r for r in A if lo <= r['size'] < hi]; c = collections.Counter(r['user'] for r in v); m = sum(r['fold'] for r in v) / len(v)
        e = collections.defaultdict(float)
        for r in v: e[r['user']] += r['fold'] - m
        cells[name] = dict(n=len(v), players=len(c), topShare=round(max(c.values()) / len(v), 4), fold=round(m, 4), se=round(math.sqrt(sum(x * x for x in e.values())) / len(v), 4))
    out = dict(schema='holdem-small-bet-raise-answer/v1',
        source=f'people only, hand_history {frm} to {to} (06:00Z), public actions; {n} answers by {len(users)} people, {sum(r["trn"] for r in A)} of them in tournaments',
        fitWindow={'from': frm, 'to': to}, bet=[LO, HI], sizes=[SMALLEST, round(max(r['size'] for r in A), 4)], reference=REF,
        fold=dict(level=round(a, 4), slope=round(b, 4), cov=[round(x, 5) for x in cov]),
        reraise=dict(n=n, count=rr), players=len(users), topShare=round(max(users.values()) / n, 4), cells=cells,
        pools=[pool(A, a, b, 'street', 'street', (('f', 'flop'), ('t', 'turn'))), pool(A, a, b, 'kind of game', 'trn', ((False, 'cash'), (True, 'tournament')))])
    json.dump(out, open(dest, 'w'), indent=2); open(dest, 'a').write('\n'); print(json.dumps(out))

if __name__ == '__main__': main(*sys.argv[1:])
