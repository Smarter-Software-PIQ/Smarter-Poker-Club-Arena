"""reraise25: the pulled pages of kind 'nlh-tournament-reraise' -> the fit's nodes. HORSES ONLY on both seats (a hand where the opener or the re-raiser is a
person is dropped; the pull never selects a person's cards). Adds `behind` (players who acted after the open) and `luck` (run-out luck of a called hand whose
last voluntary action came before the river and that reached a showdown: his share on the board that came minus his equity there, times the pot)."""
import glob, hashlib, itertools, json, os, random, re
from parse import parse_row
RV = {r: i for i, r in enumerate('23456789TJQKA')}; SV = {'c': 0, 'd': 1, 'h': 2, 's': 3}
def card(c):
    if isinstance(c, dict): return RV[str(c['rank']).upper().replace('10', 'T')], SV[str(c['suit']).lower()[0]]
    r, s = re.match(r'^(10|[2-9TJQKA])\s*(?:of\s*)?([cdhs])', str(c).strip(), re.I).groups(); return RV[r.upper().replace('10', 'T')], SV[s.lower()]
def straight(m):
    m = (m << 1) | (m >> 12 & 1); return next((h for h in range(13, 3, -1) if (m >> (h - 4)) & 31 == 31), 0)
def rank7(cs):
    n = [0] * 13; su = [0] * 4
    for r, s in cs: n[r] += 1; su[s] |= 1 << r
    fl = next((m for m in su if bin(m).count('1') >= 5), 0)
    if fl and straight(fl): return (8, straight(fl))
    g = sorted(((c, r) for r, c in enumerate(n) if c), reverse=True); hi = lambda skip, k: tuple([r for r in range(12, -1, -1) if n[r] and r not in skip][:k])
    if g[0][0] == 4: return (7, g[0][1], hi({g[0][1]}, 1))
    if g[0][0] == 3 and len(g) > 1 and g[1][0] >= 2: return (6, g[0][1], g[1][1])
    if fl: return (5, tuple([r for r in range(12, -1, -1) if fl >> r & 1][:5]))
    st = straight(sum(1 << r for r in range(13) if n[r]))
    if st: return (4, st)
    if g[0][0] == 3: return (3, g[0][1], hi({g[0][1]}, 2))
    if g[0][0] == 2 and g[1][0] == 2: return (2, g[0][1], g[1][1], hi({g[0][1], g[1][1]}, 1))
    return (1, g[0][1], hi({g[0][1]}, 3)) if g[0][0] == 2 else (0, hi(set(), 5))
def share(a, b, bd): x, y = rank7(a + bd), rank7(b + bd); return 1.0 if x > y else 0.5 if x == y else 0.0
def equity(hid, a, b, bd):
    dead = set(a + b + bd); deck = [(r, s) for r in range(13) for s in range(4) if (r, s) not in dead]
    if bd: xs = [share(a, b, bd + list(c)) for c in itertools.combinations(deck, 5 - len(bd))]
    else: q = random.Random(int(hashlib.sha256(hid.encode()).hexdigest()[:12], 16)); xs = [share(a, b, q.sample(deck, 5)) for _ in range(4000)]
    return sum(xs) / len(xs)
def luck_of(r, n):
    if not r.get('sd') or r.get('last') == 'river': return 0.0
    own = {f[0]: f[8] for f in r['facts'] or []}
    try:
        a, b, bd = [card(c) for c in own[n['so']]], [card(c) for c in own[n['s3']]], [card(c) for c in r['cc']]; assert len(a) == len(b) == 2 and len(set(a + b + bd)) == 9
    except (AssertionError, KeyError, TypeError, AttributeError): return None
    return (share(a, b, bd) - equity(r['id'], a, b, bd[:{'preflop': 0, 'flop': 3, 'turn': 4}[r['last']]])) * float(r['won'] or 0) / float(r['bb'])
def nodes_of(pages, t0, t1):
    rows = {}
    for p in sorted(glob.glob(os.path.join(pages, '*.json'))):
        if os.path.basename(p) == 'WINDOW': continue
        for r in json.load(open(p)):
            r = json.loads(r) if isinstance(r, str) else r; r = r.get('j', r); rows[r['id']] = r
    out = []; dropped = 0
    for r in sorted(rows.values(), key=lambda r: (str(r['t']), r['id'])):
        n, _ = parse_row(r)
        if n is None or not t0 <= n['t'] < t1: continue
        if n['o_horse'] is not True or n['x_horse'] is not True: dropped += 1; continue
        acts = r['acts']; io = next(i for i, a in enumerate(acts) if a[1] != 'fold'); n['behind'] = next(i for i in range(io + 1, len(acts)) if acts[i][0] == acts[io][0]) - io - 1
        n['luck'] = luck_of(r, n) if n['kind'] == 'C' and not n['jam3'] else None; out.append(n)
    print(f'nodes7: {len(rows)} hands, {len(out)} nodes, {dropped} dropped (a person as opener or re-raiser)'); return out
