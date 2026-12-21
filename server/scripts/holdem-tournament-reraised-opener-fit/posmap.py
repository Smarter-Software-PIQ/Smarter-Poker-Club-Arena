"""opener position count per fit node: players acting after the open, before the opener's answer (public preflop actions)."""
import json, glob, pickle, collections
P = {}; st = collections.Counter()
for f in glob.glob('pull/p*.json'):
    for r in json.load(open(f)) or []:
        hid, pat, seats = r
        if not pat or not seats: st['empty'] += 1; continue
        seats = seats.split(','); io = next((i for i, c in enumerate(pat) if c != 'f'), None)
        if io is None: st['no_open'] += 1; continue
        ia = next((i for i in range(io + 1, len(pat)) if seats[i] == seats[io]), None)
        if ia is None: st['no_answer'] += 1; continue
        P[hid] = ia - io - 1; st['ok'] += 1
pickle.dump(P, open('work/pos.pkl', 'wb')); print(dict(st), len(P), collections.Counter(min(v, 9) for v in P.values()))
