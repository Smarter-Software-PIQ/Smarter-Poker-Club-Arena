"""Stratified selection (METHOD 2). Within each primary stratum's quota: tagged decisions (PEOPLE, HU, 3H, SAT, PAY)
first, round-robin across tags in sha256(hand:seat:k) order, capped at 60% of the quota; the rest untagged, then any
remainder from either. Unjudged in-strata decisions: up to 300 per stratum (sha order) go into the pack as UNJUDGED;
all are counted."""
import pickle, hashlib, collections, sys, json
from classify import load_meta, classify, fmt_of
D = sys.argv[1]
QUOTA = dict(FJ=900, FRB=1000, FR25=600, FR40=600, FRD=600, FI15=800, FI25=500)
TAGS = ['PEOPLE', 'HU', '3H', 'SAT', 'PAY']
T, PAY, B, HOR = load_meta(D)
P = pickle.load(open(f'{D}/parsed.pkl', 'rb'))
key = lambda d: hashlib.sha256(f"{d['hand']}:{d['seat']}:{d['k']}".encode()).hexdigest()
elig = collections.defaultdict(list); unj = collections.defaultdict(list); counts = collections.Counter()
for d in P['decs']:
    if d['fit']:
        continue
    st, tags, r = classify(d, T, HOR)
    if st is None:
        continue
    d['stratum'], d['tags'], d['reason'], d['sk'] = st, tags, r, key(d)
    counts[(st, r or 'eligible')] += 1
    (unj if r else elig)[st].append(d)
sel = []
for st, q in QUOTA.items():
    L = sorted(elig[st], key=lambda d: d['sk'])
    taken = set(); out = []
    queues = {t: [d for d in L if t in d['tags']] for t in TAGS}
    cap = int(0.6 * q)
    while len(out) < cap and any(queues.values()):
        for t in TAGS:
            while queues[t] and queues[t][0]['sk'] in taken:
                queues[t].pop(0)
            if queues[t] and len(out) < cap:
                d = queues[t].pop(0); taken.add(d['sk']); out.append(d)
    for d in L:
        if len(out) >= q: break
        if d['sk'] not in taken and not any(t in d['tags'] for t in TAGS):
            taken.add(d['sk']); out.append(d)
    for d in L:
        if len(out) >= q: break
        if d['sk'] not in taken:
            taken.add(d['sk']); out.append(d)
    for d in out: d['reserve'] = False
    sel += out
    for d in [d for d in L if d['sk'] not in taken][:400]:
        d['reserve'] = True; sel.append(d)
    for d in sorted(unj[st], key=lambda d: d['sk'])[:300]:
        d['reserve'] = False; sel.append(d)
pickle.dump(dict(sel=sel, counts=dict(counts)), open(f'{D}/selected.pkl', 'wb'))
c = collections.Counter((d['stratum'], 'reserve' if d['reserve'] else 'unjudged' if d['reason'] else 'selected') for d in sel)
print(sorted(c.items())); print(len(sel))
