"""Write the frozen pack: HVH-TRN2.nodes.jsonl (--placed format) + HVH-TRN2.job.json (hvh48-audit-nodes.py form).
Usage: pack.py <data> <rows.pkl> <outdir>"""
import sys, json, glob, pickle, collections, os, hashlib
from cards import RANKS
D, RP, OUT = sys.argv[1:4]
rows = pickle.load(open(RP, 'rb'))
SUITN = {0: 'clubs', 1: 'diamonds', 2: 'hearts', 3: 'spades'}
HOR = set(l.strip() for l in open(f'{D}/horses.txt') if l.strip())
facts = collections.defaultdict(dict)
for p in sorted(glob.glob(f'{D}/facts_*.jsonl')):
    for l in open(p):
        r = json.loads(l)
        if r['u'] in HOR: facts[r['h']][r['u']] = r['c']
need = {r['hand'] for r in rows}
hands = {}
for p in sorted(glob.glob(f'{D}/hands_*.jsonl')):
    for l in open(p):
        h = json.loads(l)
        if h['id'] in need: hands[h['id']] = h
os.makedirs(OUT, exist_ok=True)
INFO = ('stratum', 'tags', 'd_bb', 'format', 'people', 'ev_loss_bb', 'mode', 'kinds', 'equivalent')
jobs = collections.defaultdict(list)
with open(f'{OUT}/HVH-TRN2.nodes.jsonl', 'w') as f:
    for r in sorted(rows, key=lambda r: (r['hand'], r['seat'], r['k'])):
        o = dict(hand=r['hand'], seat=r['seat'], street='preflop', k=r['k'],
                 recorded=dict(action=r['recorded']['action'], amount=r['recorded']['amount']),
                 verdict=r['verdict'], cls=r['cls'], better=r['better'], finding=r['stratum'], set='TRN2', id=f"TRN2:{r['hand']}:{r['seat']}:{r['k']}")
        if r.get('prices'): o['prices'] = r['prices']
        for k in INFO:
            if k in r and r[k] is not None:
                o[k] = {a: float(v) for a, v in r[k].items()} if k == 'kinds' else r[k]
        f.write(json.dumps(o) + '\n')
        if r['cls'] != 'unjudged' or r['verdict'] not in ('UNJUDGED:cards_unknown',):
            h = hands[r['hand']]
            u = next(pl['userId'] for pl in h['players'] if pl['seat'] == r['seat'])
            if facts[r['hand']].get(u):
                jobs[r['hand']].append(dict(ord=r['i'], seat=r['seat'], street='preflop', k=r['k']))
job = dict(set='TRN2', hands=[])
for hid, ns in sorted(jobs.items()):
    h = hands[hid]
    horses_here = {pl['userId'] for pl in h['players'] if pl['userId'] in HOR}
    acts = []
    for i, x in enumerate(h['actions']):
        y = dict(x); y['ord'] = i; y['amount'] = float(x.get('amount') or 0); acts.append(y)
    pn0 = next((x['publicNode'] for x in h['actions'] if x.get('publicNode')), {})
    job['hands'].append(dict(hand=dict(
        handId=hid, variant='nlh', handNumber=h.get('hn'), tournamentId=h.get('tid'), bigBlind=float(h['bb']), smallBlind=float(h['sb']),
        buttonSeat=h.get('btn'), board=h.get('board'), bombPot=bool(h.get('bomb')), runItTwice=bool(h.get('rit')),
        players=[dict(seat=p['seat'], userId=p['userId'], isHorse=p['userId'] in horses_here) for p in h['players']],
        horseHoleCards={u: c for u, c in facts[hid].items() if u in horses_here and c}, actions=acts), nodes=ns))
with open(f'{OUT}/HVH-TRN2.job.json', 'w') as f:
    json.dump(job, f, separators=(',', ':'))
for fn in ('HVH-TRN2.nodes.jsonl', 'HVH-TRN2.job.json'):
    print(fn, os.path.getsize(f'{OUT}/{fn}'), hashlib.sha256(open(f'{OUT}/{fn}', 'rb').read()).hexdigest())
print('job hands', len(job['hands']), 'job nodes', sum(len(x['nodes']) for x in job['hands']))
