#!/usr/bin/env python3
"""The two samples fit.py reads, from the pages of the pull kind nlh-satellite (scripts/ops/horse-measured-table-pull.mjs).
Public facts only: seats, stacks, actions, who got a seat; players leave as a number of answers, never as a name.
Usage: sample.py --pages <dir> --out <dir>  ->  <out>/seat-outcomes.csv, <out>/jam-answers.csv"""
import bisect, collections, glob, json, os, sys
from datetime import datetime
A = dict(zip(sys.argv[1::2], sys.argv[2::2])); HAND = 43.0; EDGES = [4, 7, 10, 13, 17]
DEAD = ('ante', 'dead_blind'); BLIND = ('sb', 'bb', 'post', 'straddle')
def when(s): return datetime.fromisoformat(s.replace(' ', 'T').replace('Z', '+00:00') if not s.endswith('+00') else s.replace(' ', 'T') + ':00').timestamp()
events, hands = {}, collections.defaultdict(dict)
for p in sorted(glob.glob(A['--pages'] + '/*.json')):
    for r in json.load(open(p)):
        if not isinstance(r, dict): continue
        if r.get('kind') == 'event': events[r['t']] = r
        elif r.get('kind') == 'hand': hands[r['t']][r['id']] = r
def blind_index(levels, bb): return next((i for i, l in enumerate(levels) if l[0] >= bb - 0.01), len(levels) - 1)
curve, answers, n_event = [], collections.defaultdict(lambda: [0, 0]), 0
for t in sorted(events, key=lambda t: (events[t]['started'], t)):
    e = events[t]; close = when(e['closed']); rows = sorted(hands[t].values(), key=lambda h: (when(h['at']), h['id'])); last, first = {}, {}
    place = {u: q for u, q, _ in e['players']}; out = {u: when(x) for u, _, x in e['players'] if x}; line = collections.defaultdict(list)
    for h in rows:
        c = when(h['at']); h['c'] = c; h['s'] = max(last.get(h['tb'], c - 45), c - 90); last[h['tb']] = c
        first.setdefault(h['bb'], h['s']); h['start'] = {s: (u, max(0.0, end - net)) for s, u, end, net in h['pl']}
        for s, u, end, net in h['pl']: line[u] += [(h['s'], 0, h['start'][s][1], h['tb'], s), (c, 1, end, h['tb'], s)]
    for u in line: line[u].sort()
    states = []
    for h in rows:
        if h['c'] < close: continue
        here = {u for u, _ in h['start'].values()}; field = []
        for u in place:
            if u in here or (u in out and out[u] <= h['s'] + 1): continue
            z = line.get(u)
            if not z: field.append((u, e['chips'])); continue
            k = max(bisect.bisect_right([x[0] for x in z], h['s'] + 1) - 1, 0)
            if z[k][2] > 0: field.append((u, z[k][2]))
        table = sorted((s, u, v) for s, (u, v) in h['start'].items() if v > 0.5); field = [x for x in field if x[1] > 0.5]
        if len(table) + len(field) <= e['seats']: continue
        states.append((h, table, field))
        # the answers to a first-in jam (all in, or covering everyone still in)
        put = collections.defaultdict(float); rem = {s: v for s, (_, v) in h['start'].items()}; cur = 0.0; fold = set(); jam = None; called = False; blinds = {}
        for s, a, amt in h['a']:
            if s not in rem: continue
            if a in DEAD or a in BLIND:
                x = min(amt, rem[s]); rem[s] -= x
                if a in BLIND:
                    put[s] += x; blinds.setdefault(a, s)
                    if a != 'sb': cur = max(cur, put[s])
                continue
            if a in ('return', 'show', 'muck', 'win'): continue
            cur = max(cur, h['bb'])
            if jam is not None:
                if s == jam: break
                have = rem[s] + put[s]; cell = min(total, have) / h['bb']; b = sum(cell > x for x in EDGES)
                role = 'bb' if s == blinds.get('bb') else 'sb' if s == blinds.get('sb') else 'open'
                k = answers['over' if called else 'first', role, b, h['start'][s][0]]; k[0] += 1; k[1] += a != 'fold'
                called = called or a != 'fold'
            elif a == 'fold': fold.add(s); continue
            elif a in ('raise', 'bet', 'all_in'):
                total = rem[s] + put[s]; x = min(amt, rem[s]); rest = max((rem[q] + put[q] for q in rem if q != s and q not in fold and h['start'][q][1] > 0), default=0)
                if put[s] + x <= cur + 0.01 or not (rem[s] - x <= 0.01 or put[s] + x >= rest - 0.01): break
                rem[s] -= x; put[s] += x; cur = put[s]; jam = s; continue
            else: break
            if a == 'fold': fold.add(s); continue
            x = min(amt, rem[s]); more = put[s] + x > cur + 0.01; rem[s] -= x; put[s] += x; cur = max(cur, put[s])
            if more: break
    if not states or sum((place.get(u) or 0) <= e['seats'] for u in {u for _, u, _ in states[0][1]} | {u for u, _ in states[0][2]}) > e['seats']: continue
    lv = e['levels']
    for h, table, field in [states[i] for i in sorted({len(states) // 3, 2 * len(states) // 3})]:
        i = blind_index(lv, h['bb']); nxt = lv[min(i + 1, len(lv) - 1)][0] / h['bb']; left = max(5.0, lv[i][1] * 60 - (h['s'] - first[h['bb']])) / HAND
        n = len(table); post = next((x for x, a, _ in h['a'] if a == 'bb'), None); b = next((k for k, x in enumerate(table) if x[0] == post), None); won = lambda u: '+' if (place.get(u) or 0) <= e['seats'] else '-'
        if b is None: continue  # the big blind posted this hand is the only witness of whose turn it was: never the button
        cells = [(f"{round(v / h['bb'] * 10)}{won(u)}{(k - b) % n}") for k, (_, u, v) in enumerate(table)]
        cells += [f"{round(v / h['bb'] * 10)}{won(u)}" for u, v in sorted(field, key=lambda x: (-x[1], won(x[0])))]
        curve.append(f"{n_event},{e['seats']},{round(nxt, 3)},{round(left, 1)},{n}," + ' '.join(cells))
    n_event += 1
os.makedirs(A['--out'], exist_ok=True)
open(A['--out'] + '/seat-outcomes.csv', 'w').write('# two hands of each satellite after entry closed: event,seats,next big blind over this one,hands left at this level (43 s a hand),players at the known table; then every player still in: stack in tenths of a big blind, + when he got a seat (- when not), then the hands until his big blind (0: this hand) where his table is the known one\n' + '\n'.join(curve) + '\n')
o = ['# answers to a first-in jam in a satellite after entry closed: call,role,depth cell (edges 4 7 10 13 17 bb), then answers:calls:players with that count']
for call in ('first', 'over'):
    for role in ('bb', 'sb', 'open'):
        for b in range(6):
            c = collections.Counter(tuple(v) for (x, r, k, _), v in answers.items() if (x, r, k) == (call, role, b)); o.append(f"{call},{role},{b}," + ' '.join(f'{n}:{y}:{m}' for (n, y), m in sorted(c.items())))
open(A['--out'] + '/jam-answers.csv', 'w').write('\n'.join(o) + '\n')
print(f'{len(curve)} hands of {n_event} satellites; {sum(v[0] for v in answers.values())} answers', file=sys.stderr); sys.exit(0)
