import pickle, json, glob, re, sys, itertools, random, hashlib
RV = {r: i for i, r in enumerate('23456789TJQKA')}; SV = {'clubs': 0, 'diamonds': 1, 'hearts': 2, 'spades': 3, 'c': 0, 'd': 1, 'h': 2, 's': 3}
def pc(c):
    if isinstance(c, dict): return (RV[str(c['rank']).upper().replace('10', 'T')], SV[str(c['suit']).lower()])
    m = re.match(r'^(10|[2-9TJQKA])\s*(?:of\s*)?(clubs|diamonds|hearts|spades|[cdhs])$', str(c).strip(), re.I)
    return (RV[m.group(1).upper().replace('10', 'T')], SV[m.group(2).lower()])
def ev7(cs):
    rc = [0] * 13; sc = [0] * 4
    for r, s in cs: rc[r] += 1; sc[s] += 1
    fl = -1
    for s in range(4):
        if sc[s] >= 5: fl = s
    def straight(rs):
        m = 0
        for r in rs: m |= 1 << r
        m2 = (m << 1) | 1 if m & (1 << 12) else m << 1
        for hi in range(13, 3, -1):
            if (m2 >> (hi - 4)) & 31 == 31: return hi
        return 0
    if fl >= 0:
        fr = sorted([r for r, s in cs if s == fl], reverse=True); s8 = straight(fr)
        if s8: return (8, s8)
    quads = [r for r in range(12, -1, -1) if rc[r] == 4]; trips = [r for r in range(12, -1, -1) if rc[r] == 3]; pairs = [r for r in range(12, -1, -1) if rc[r] == 2]
    if quads: return (7, quads[0], max(r for r in range(13) if rc[r] and r != quads[0]))
    if trips and (len(trips) > 1 or pairs): return (6, trips[0], max(trips[1:] + pairs))
    if fl >= 0: return (5, *fr[:5])
    s4 = straight([r for r in range(13) if rc[r]])
    if s4: return (4, s4)
    singles = [r for r in range(12, -1, -1) if rc[r] == 1]
    if trips: return (3, trips[0], *singles[:2])
    if len(pairs) >= 2: return (2, pairs[0], pairs[1], max([r for r in range(13) if rc[r] and r not in pairs[:2]]))
    if pairs: return (1, pairs[0], *singles[:3])
    return (0, *singles[:5])
def share(h, v, b): a = ev7(h + b); c = ev7(v + b); return 1.0 if a > c else 0.5 if a == c else 0.0
def eq_exact(h, v, board):
    dead = set(h) | set(v) | set(board); deck = [(r, s) for r in range(13) for s in range(4) if (r, s) not in dead]; k = 5 - len(board)
    if k == 0: return share(h, v, board)
    tot = 0.0; n = 0
    for add in itertools.combinations(deck, k): tot += share(h, v, board + list(add)); n += 1
    return tot / n
def eq_mc(hid, h, v, N=1500):
    dead = set(h) | set(v); deck = [(r, s) for r in range(13) for s in range(4) if (r, s) not in dead]; rng = random.Random(int(hashlib.sha256(hid.encode()).hexdigest()[:12], 16))
    return sum(share(h, v, rng.sample(deck, 5)) for _ in range(N)) / N

part, nparts = int(sys.argv[1]), int(sys.argv[2])
SEATS = {}
for p in ['../reraise20/fit/work/nodes.pkl', '../reraise22/fit/work/nodes_new.pkl', 'fit/work/nodes_d18.pkl']:
    for n in pickle.load(open(p, 'rb')): SEATS.setdefault(n['id'], (n['so'], n['s3']))
ids = set(open('fit/cards/ids.txt').read().split())
H = {}
for f in glob.glob('fit/cards/h*.json'):
    for h in json.load(open(f)) or []: H[h['id']] = h
out = {}
for i, hid in enumerate(sorted(ids)):
    if i % nparts != part: continue
    h = H.get(hid)
    if h is None: out[hid] = dict(st='no_row'); continue
    acts = [a for a in (h['a'] or []) if a[2] in ('check', 'bet', 'call', 'raise', 'fold', 'all_in')]
    last = acts[-1][0] if acts else 'preflop'
    sd = bool(h['sd']); pot = sum(float(a) for u, a in (h['w'] or [])) / float(h['bb'])
    if not sd or last == 'river': out[hid] = dict(st='no_luck', sd=sd, last=last); continue
    so, s3 = SEATS[hid]
    try:
        hole = {s: [pc(c) for c in cs] for s, cs in (h['f'] or []) if cs}
        a, b = hole[so], hole[s3]; board = [pc(c) for c in (h['cc'] or [])]
        assert len(a) == 2 and len(b) == 2 and len(board) == 5 and len(set(a + b + board)) == 9
    except Exception:
        out[hid] = dict(st='cards_missing', last=last); continue
    k = {'preflop': 0, 'flop': 3, 'turn': 4}[last]
    eq = eq_mc(hid, a, b, 4000) if k == 0 else eq_exact(a, b, board[:k])
    sh = share(a, b, board)
    out[hid] = dict(st='luck', last=last, eq=eq, share=sh, pot=pot, luck=(sh - eq) * pot)
pickle.dump(out, open(f'fit/cards/luck{part}.pkl', 'wb')); print('done', len(out), flush=True)
