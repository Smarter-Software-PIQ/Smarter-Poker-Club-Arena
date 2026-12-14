"""reraise20 shared model pieces for the fit, the dev check and the grade (Python mirror of the engine's arithmetic; the
independent check of B1 is job/indep.py, which does not import this).
ref/engine_eq.json is the output of dump_eq.mts (npx tsx dump_eq.mts <repo root> > ref/engine_eq.json): the engine's own 169 x 169 class
equity table, class labels and STRENGTH_ORDER. Run order: opener-reraise-export.sql (3h windows, private folder; rows hold
hand classes) -> parse.py -> fit.py -> gen_data.py -> prettier."""
import json, os, numpy as np
HERE = os.path.dirname(os.path.abspath(__file__))
E = json.load(open(HERE + '/ref/engine_eq.json'))
CLASSES = E['classes']; CI = {c: i for i, c in enumerate(CLASSES)}
EQ = np.array(E['eq']).reshape(169, 169)
ORDER = E['order']
NC = np.array([6 if len(c) == 2 else 4 if c.endswith('s') else 12 for c in CLASSES], float)
PLACE = np.zeros(169); _cum = 0.0
for i in ORDER: PLACE[i] = (_cum + NC[i] / 2) / 1326; _cum += NC[i]
BIN_EDGES = [0.02, 0.04, 0.07, 0.10, 0.14, 0.19, 0.26, 0.36, 0.50, 1.0]
DEPTH_EDGES = [15, 25, 40]
SPR_EDGES = [1.5, 3, 6]
TIER_EDGES = [0.02, 0.05, 0.10, 0.20]
RANKS = 'AKQJT98765432'
def combos(c):
    r1, r2 = RANKS.index(c[0]), RANKS.index(c[1])
    if len(c) == 2: return [(r1 * 4 + a, r2 * 4 + b) for a in range(4) for b in range(a + 1, 4)]
    if c.endswith('s'): return [(r1 * 4 + s, r2 * 4 + s) for s in range(4)]
    return [(r1 * 4 + a, r2 * 4 + b) for a in range(4) for b in range(4) if a != b]
COMBOS = [combos(c) for c in CLASSES]
def canon(c):
    """a canonical combo of a class (pairs h,d; suited h,h; offsuit h,d) for class-level card removal"""
    r1, r2 = RANKS.index(c[0]), RANKS.index(c[1])
    return (r1 * 4 + 0, r2 * 4 + (0 if c.endswith('s') else 1))
def norm_cls(x):
    if not x: return None
    x = x.strip().replace('10', 'T')
    if x in CI: return x
    if len(x) >= 2 and (x[1] + x[0] + x[2:]) in CI: return x[1] + x[0] + x[2:]
    return None
def dbin(d):
    for i, e in enumerate(DEPTH_EDGES):
        if d < e: return i
    return len(DEPTH_EDGES)
def sbin(x, edges):
    for i, e in enumerate(edges):
        if x < e: return i
    return len(edges)
def binof(x):
    for i, e in enumerate(BIN_EDGES):
        if x < e: return i
    return len(BIN_EDGES) - 1
def density_at(shares, x):
    lo = 0.0
    for b, hi in enumerate(BIN_EDGES):
        if x < hi: return shares[b] / (hi - lo)
        lo = hi
    return 0.0
def range_from_shares(shares, scale=1.0):
    r = np.array([density_at(shares, PLACE[i] / scale) for i in range(169)])
    m = r.max()
    return r / m if m > 0 else None
def top_of_range(rng, share):
    out = np.zeros(169); left = (rng * NC).sum() * max(0.0, min(1.0, share))
    for i in ORDER:
        if left <= 0: break
        n = rng[i] * NC[i]
        if n <= 0: continue
        take = min(n, left); out[i] = take / NC[i]; left -= take
    return out
def eq_vs_range(hero_cards, rng):
    """hero_cards: (id, id) deck ids r*4+s with RANKS order; the engine's equityVsRange arithmetic"""
    k0, k1 = hero_cards
    # hero class index
    r0, r1 = k0 // 4, k1 // 4
    hi, lo = min(r0, r1), max(r0, r1)
    c = RANKS[hi] + RANKS[lo] + ('' if hi == lo else ('s' if k0 % 4 == k1 % 4 else 'o'))
    h = CI[c]; num = den = 0.0
    for v in range(169):
        w = rng[v]
        if not w > 0: continue
        n = sum(1 for a, b in COMBOS[v] if a not in (k0, k1) and b not in (k0, k1))
        if n == 0: continue
        num += w * n * EQ[h, v]; den += w * n
    return num / den if den > 0 else None
def ev_actions(P, C, e_call, R, bf, jam3, jam=None):
    """chip (or prize-weighted) EV of fold / call / all in from the decision onward, big blinds.
    P pot now (the Horse's own chips in it included), C the call, e_call equity vs the range, R realisation (1 for an all-in re-raise),
    bf the bubble factor (1 off the prize zone). jam: dict(f, e, V, H) or None."""
    out = {'fold': 0.0}
    q = R * e_call
    out['call'] = q * P - bf * (1 - q) * C
    if jam is not None and not jam3:
        f, e, V, H = jam['f'], jam['e'], jam['V'], jam['H']
        out['all_in'] = f * P + (1 - f) * (e * (P + V) - bf * (1 - e) * H)
    return out
