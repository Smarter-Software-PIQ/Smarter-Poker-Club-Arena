#!/usr/bin/env python3
"""holdemreads20 fit (development data only: NLH cash people hands Nov 1 - Dec 13 2026 morning; nothing from the grade
window, which starts Dec 14 00:00 Chicago). Writes the option's table JSON and prints development metrics.
  python3 fit.py ../data/ev.pkl <out.json> [--until <epoch>]
Every population number counts each player once (mean of per-player rates) and refuses a cell one player holds > 30%.
"""
import pickle, sys, math, json, collections, hashlib

D = pickle.load(open(sys.argv[1], 'rb'))
OUT = sys.argv[2]
UNTIL = float(sys.argv[sys.argv.index('--until') + 1]) if '--until' in sys.argv else 1e18
HORSE = D['horse']
REC_HL = 7 * 86400.0
WIN_DECAY = 0.5 ** (1 / 30)
CAP = 0.30
lg = lambda p: math.log(p / (1 - p))
sg = lambda x: 1 / (1 + math.exp(-x))
clip = lambda p: min(1 - 1e-4, max(1e-4, p))

def once(groups, minp=4):
    """groups: uid -> list of values (0/1 or vectors). mean of per-player means; None when refused."""
    ns = {u: len(v) for u, v in groups.items() if v}
    tot = sum(ns.values())
    if len(ns) < minp or tot == 0 or max(ns.values()) / tot > CAP: return None
    return sum(sum(v) / len(v) for v in groups.values() if v) / len(ns), len(ns), tot

# ---------- F1: flop people cells (region shares), each person once ----------
R = 6
bets = [b for b in D['bets'] if b['t'] < UNTIL]
cells = collections.defaultdict(lambda: collections.defaultdict(list))
for b in bets:
    if b['horse'] or b['cls'] is None or b['street'] != 'f': continue
    vec = [0] * R; vec[b['cls']] = 1
    for size in (b['size'], 'all'):
        for line in (b['line'], 'all'):
            for pot in (b['pot'], 'all'):
                cells[f"flop|cash|{size}|{line}|{pot}"][b['uid']].append(vec)
flop = {}
for k, g in cells.items():
    ns = {u: len(v) for u, v in g.items()}
    tot = sum(ns.values())
    if len(ns) < 4 or max(ns.values()) / tot > CAP: continue
    m = [0.0] * R
    for v in g.values():
        for i in range(R): m[i] += sum(x[i] for x in v) / len(v)
    flop[k] = [round(x, 4) for x in m]          # counts: per-player shares summed = players
print('flop cells kept', len(flop), 'e.g.', {k: flop[k] for k in list(flop)[:3]})
# between-bettor prior strength of the not-top share (ICC by method of moments), people flop and turn
def icc_strength(street):
    g = collections.defaultdict(list)
    for b in bets:
        if b['horse'] or b['cls'] is None or b['street'] != street: continue
        g[b['uid']].append(1 if b['cls'] >= 3 else 0)
    g = {u: v for u, v in g.items() if len(v) >= 2}
    N = sum(len(v) for v in g.values()); k = len(g)
    if k < 4: return None
    p = sum(sum(v) for v in g.values()) / N
    msb = sum(len(v) * (sum(v) / len(v) - p) ** 2 for v in g.values()) / (k - 1)
    msw = sum(sum((x - sum(v) / len(v)) ** 2 for x in v) for v in g.values()) / (N - k)
    n0 = (N - sum(len(v) ** 2 for v in g.values()) / N) / (k - 1)
    s2b = max(1e-6, (msb - msw) / n0)
    rho = s2b / (s2b + msw)
    return dict(bettors=k, bets=N, notTop=round(p, 4), priorStrength=round((1 - rho) / rho, 1))
own = {'flop': icc_strength('f'), 'turn': icc_strength('t')}
print('ownShown', own)

# ---------- population rates (people, each once) ----------
freq_pop = {}
for st in 'ftr':
    for ln in ('stab', 'lead'):
        g = collections.defaultdict(list)
        for u, evs in D['freq'].items():
            if HORSE.get(u, False): continue
            for (t, s, l, hit) in evs:
                if t < UNTIL and s == st and l == ln: g[u].append(hit)
        r = once(g)
        freq_pop[f"{st}.{ln}.hu"] = round(r[0], 4) if r else None
vs_pop = {}
for st in 'ft':
    for ln in ('stab', 'lead'):
        for z in ('sm', 'bg'):
            g = collections.defaultdict(list)
            for u, evs in D['vs'].items():
                if HORSE.get(u, False): continue
                for (t, s, l, zz, hit) in evs:
                    if t < UNTIL and s == st and l == ln and zz == z: g[u].append(hit)
            r = once(g, 3)
            vs_pop[f"vs.{st}.{ln}.{z}"] = round(r[0], 4) if r else None
scope_pop = {}
for sc in ('hu', 'short', 'full'):
    g = collections.defaultdict(list)
    for u, evs in D['bc'].items():
        if HORSE.get(u, False): continue
        for (t, s, hs) in evs:
            if t < UNTIL and s == sc: g[u].extend(hs)
    r = once(g)
    scope_pop[sc] = round(r[0], 4) if r else None
print('freq_pop', freq_pop); print('vs_pop', vs_pop); print('scope_pop', scope_pop)

# ---------- F5: table-size shift between scopes (relative log-odds), each person once ----------
def rel(s, n, p, k=6):
    return lg(clip((s + k * p) / (n + k))) - lg(clip(p))
shift = {}
for a in ('hu', 'short', 'full'):
    for b in ('hu', 'short', 'full'):
        if a == b: continue
        ds = []
        for u, evs in D['bc'].items():
            if HORSE.get(u, False): continue
            A = [h for (t, s, hs) in evs if t < UNTIL and s == a for h in hs]
            B = [h for (t, s, hs) in evs if t < UNTIL and s == b for h in hs]
            if len(A) >= 20 and len(B) >= 20:
                ds.append(rel(sum(B), len(B), scope_pop[b]) - rel(sum(A), len(A), scope_pop[a]))
        if len(ds) >= 4:
            m = sum(ds) / len(ds); v = sum((x - m) ** 2 for x in ds) / max(1, len(ds) - 1)
            shift[f"{a}>{b}"] = dict(mean=round(m, 4), var=round(v, 4), players=len(ds))
print('scope shift', shift)
# between-player variance of relative log-odds (frequency and shown value), people each once
def between_var(groups, p):
    xs = []; noise = []
    for u, v in groups.items():
        if len(v) < 10: continue
        xs.append(rel(sum(v), len(v), p)); noise.append(1 / (len(v) * p * (1 - p)))
    if len(xs) < 4: return None
    m = sum(xs) / len(xs)
    return max(0.02, sum((x - m) ** 2 for x in xs) / (len(xs) - 1) - sum(noise) / len(noise))
gF = collections.defaultdict(list)
for u, evs in D['freq'].items():
    if HORSE.get(u, False): continue
    for (t, s, l, hit) in evs:
        if t < UNTIL and s in 'ft': gF[u].append(hit)
pF = sum(sum(v) / len(v) for v in gF.values()) / len(gF)
s2f = between_var(gF, pF)
gV = collections.defaultdict(list)
for u, evs in D['vs'].items():
    if HORSE.get(u, False): continue
    for e in evs:
        if e[0] < UNTIL: gV[u].append(e[4])
pV = sum(sum(v) / len(v) for v in gV.values()) / len(gV)
s2v = between_var(gV, pV)
print('between var freq', s2f, 'shown', s2v)

# ---------- the read (python port of HorseHoldemChangeAwareRead.ts) ----------
def layer_rel(s, n, p):
    """relative log-odds of a layer and its variance (beta shrunk with 2 pseudo-obs at p)"""
    q = clip((s + 2 * p) / (n + 2))
    return lg(q) - lg(clip(p)), 1 / ((n + 2) * q * (1 - q))
def detect(rr, vr, ro, vo, pi0, tau2):
    """P(same) and the change-aware relative read; rr/vr recent, ro/vo older (None when empty)"""
    if ro is None and rr is None: return 0.0, 1e9, None
    if ro is None: return rr, vr, 0.0
    if rr is None: return ro, vo, 1.0
    d = rr - ro; V = vr + vo
    l0 = math.exp(-d * d / (2 * V)) / math.sqrt(V); l1 = math.exp(-d * d / (2 * (V + tau2))) / math.sqrt(V + tau2)
    P = pi0 * l0 / (pi0 * l0 + (1 - pi0) * l1)
    wp = 1 / vr + 1 / vo; pool = (rr / vr + ro / vo) / wp
    r = P * pool + (1 - P) * rr
    v = P * (1 / wp) + (1 - P) * vr + P * (1 - P) * (pool - rr) ** 2
    return r, v, P
def shrink(r, v, s2):
    if r is None: return 0.0, s2
    return r * s2 / (s2 + v), s2 * v / (s2 + v)

# ---------- B3 dev: targets = people's classified flop/turn first bets; features at bet time ----------
freqs = D['freq']; vss = D['vs']; bcs = D['bc']
def feats(b, pi0, tau2, mode):
    u, t = b['uid'], b['t']
    st = b['street']; ln = b['hline']; z = b['z']
    # frequency long (HUD life of st.ln.hu) / rec layer
    pf = freq_pop.get(f"{st}.{ln}.hu") or pF
    L = Rr = 0.0; Ln = Rn = 0.0
    for (tt, s, l, hit) in freqs.get(u, []):
        if tt >= t: break
        if s == st and l == ln:
            w = 0.5 ** ((t - tt) / REC_HL); L += hit; Ln += 1; Rr += w * hit; Rn += w
    # window: ExploitCounters betCheckedTo by scope (30-hand half-life on hands with an opportunity)
    win = {}
    for (tt, sc, hs) in bcs.get(u, []):
        if tt >= t: break
        s_, n_ = win.get(sc, (0.0, 0.0))
        win[sc] = (s_ * WIN_DECAY + sum(hs), n_ * WIN_DECAY + len(hs))
    sc = b['scope']; ps = scope_pop[sc]
    if mode == 'today':
        # the HUD's fixed blend (0.25 lifetime + 0.75 recency) for the frequency, the scope window alone (no borrow)
        n = 0.25 * Ln + 0.75 * Rn; s = 0.25 * L + 0.75 * Rr
        rf = layer_rel(s, n, pf)[0] if n > 0 else 0.0
        vsL = vsR = vsLn = vsRn = 0.0
        for (tt, s_, l, zz, hit) in vss.get(u, []):
            if tt >= t: break
            if s_ == st and l == ln and zz == z:
                w = 0.5 ** ((t - tt) / REC_HL); vsL += hit; vsLn += 1; vsR += w * hit; vsRn += w
        pv = vs_pop.get(f"vs.{st}.{ln}.{z}") or pV
        n = 0.25 * vsLn + 0.75 * vsRn; s = 0.25 * vsL + 0.75 * vsR
        rv = layer_rel(s, n, pv)[0] if n > 0 else 0.0
        return shrink(rf, 1 / max(1e-9, n * pf * (1 - pf)) if n > 0 else 1e9, s2f)[0], rv, None
    # option: recent = window at this table size (borrowing his other sizes when thin), older = HUD life - rec
    s_, n_ = win.get(sc, (0.0, 0.0))
    if n_ < 15:
        for o in ('hu', 'short', 'full'):
            if o == sc or o not in win: continue
            so, no = win[o]
            if no <= 0: continue
            sh = shift.get(f"{o}>{sc}")
            if not sh: continue
            # his other size, moved by the measured shift, its weight cut by the shift's own spread
            ro, vo = layer_rel(so, no, scope_pop[o])
            r_adj = ro + sh['mean']; v_adj = vo + sh['var']
            # convert to pseudo-counts at this scope
            q = clip(sg(lg(ps) + r_adj)); neq = min(no, 1 / (v_adj * q * (1 - q)))
            s_ += q * neq; n_ += neq
    rr, vr = layer_rel(s_, n_, ps) if n_ > 0 else (None, None)
    oS, oN = L - Rr, Ln - Rn
    ro, vo = layer_rel(oS, oN, pf) if oN > 0.5 else (None, None)
    r, v, P = detect(rr, vr, ro, vo, pi0, tau2)
    rf, _ = shrink(r, v, s2f)
    vsL = vsR = vsLn = vsRn = 0.0
    for (tt, s2, l, zz, hit) in vss.get(u, []):
        if tt >= t: break
        if s2 == st and l == ln and zz == z:
            w = 0.5 ** ((t - tt) / REC_HL); vsL += hit; vsLn += 1; vsR += w * hit; vsRn += w
    pv = vs_pop.get(f"vs.{st}.{ln}.{z}") or pV
    rr2, vr2 = layer_rel(vsR, vsRn, pv) if vsRn > 0.05 else (None, None)
    ro2, vo2 = layer_rel(vsL - vsR, vsLn - vsRn, pv) if vsLn - vsRn > 0.5 else (None, None)
    r2, v2, P2 = detect(rr2, vr2, ro2, vo2, pi0, tau2)
    rv = r2 if r2 is not None else 0.0
    return rf, rv, (P, P2)

def cell_top(b):
    if b['street'] == 'f':
        for k in (f"flop|cash|{b['size']}|{b['line']}|{b['pot']}", f"flop|cash|{b['size']}|{b['line']}|all", f"flop|cash|{b['size']}|all|all", "flop|cash|all|all|all"):
            if k in flop: c = flop[k]; return sum(c[:3]) / sum(c)
    return TURN_TOP.get(b['size'], 0.35)
import os
TT = json.load(open('/Volumes/SmarterWork/agent-work/extreme-capacity/plo-lead16-01BNteGa/holdemreads20/wt/server/src/engine/HorseHoldemFacingBetPeoplePriorTables.json'))
TURN_TOP = {}
for sz in ('a<40', 'b40-70', 'c70-110', 'd>110'):
    c = TT['cells'].get(f"turn|cash|{sz}|all|all") or TT['cells'].get(f"turn|any|{sz}|all|all")
    TURN_TOP[sz] = sum(c[:3]) / sum(c)
targets = [b for b in bets if not b['horse'] and b['cls'] is not None]
hsh = lambda u: int(hashlib.md5(u.encode()).hexdigest()[:4], 16) % 2
def loss(rows, a, be, mode, pi0, tau2, cache=None):
    per = collections.defaultdict(list)
    for b in rows:
        rf, rv, _ = cache[id(b)] if cache is not None else feats(b, pi0, tau2, mode)
        p = clip(sg(lg(clip(cell_top(b))) + a * rv - be * rf))
        y = 1 if b['cls'] < 3 else 0
        per[b['uid']].append(-(y * math.log(p) + (1 - y) * math.log(1 - p)))
    vals = [sum(v) / len(v) for v in per.values()]
    return sum(vals) / len(vals), len(vals), vals, per
fitset = [b for b in targets if hsh(b['uid']) == 0]
holdset = [b for b in targets if hsh(b['uid']) == 1]
print('targets', len(targets), 'fit', len(fitset), 'held', len(holdset))
best = None
for mode in ('today', 'option'):
    grid = [(0.5, 1.0)] if mode == 'today' else [(pi0, tau2) for pi0 in (0.5, 0.7, 0.85, 0.95) for tau2 in (0.25, 0.5, 1.0, 2.0)]
    res = []
    for (pi0, tau2) in grid:
        cache = {id(b): feats(b, pi0, tau2, mode) for b in targets}
        for a in (0, 0.25, 0.5, 0.75, 1.0):
            for be in (0, 0.25, 0.5, 0.75, 1.0):
                l, n, _, _ = loss(fitset, a, be, mode, pi0, tau2, cache)
                res.append((l, pi0, tau2, a, be))
    res.sort()
    l, pi0, tau2, a, be = res[0]
    cache = {id(b): feats(b, pi0, tau2, mode) for b in targets}
    lh, nh, vals, _ = loss(holdset, a, be, mode, pi0, tau2, cache)
    l0, _, vals0, _ = loss(holdset, 0, 0, mode, pi0, tau2, cache)
    print(mode, 'fit loss', round(l, 5), 'params pi0', pi0, 'tau2', tau2, 'a', a, 'beta', be, '| held-out players', nh, 'loss', round(lh, 5), 'cell-only', round(l0, 5))
    if mode == 'today': today = (a, be, vals)
    else: best = dict(pi0=pi0, tau2=tau2, a=a, beta=be); optvals = vals
d = [x - y for x, y in zip(optvals, today[2])]
m = sum(d) / len(d); se = math.sqrt(sum((x - m) ** 2 for x in d) / max(1, len(d) - 1) / len(d))
print('DEV B3 held-out players: option - today per-player log-loss', round(m, 5), '+/-', round(se, 5), 'n players', len(d))
out = dict(version='v1-2026-12-13-holdemreads20', note='holdemReadIsChangeAwareOnFlopAndTurn tables: fitted on NLH cash people hands Nov 1 - Dec 13 2026 (development data; the grade window starts Dec 14 00:00 Chicago). src: lane folder holdemreads20/src/fit.py; every population number counts each person once (mean of per-person rates) and refuses a cell one person holds above 30%.',
           flopCells=flop, ownShown=own, freqPop=freq_pop, vsPop=vs_pop, scopePop=scope_pop, scopeShift=shift,
           betweenVar=dict(freq=round(s2f, 4), shown=round(s2v, 4)), popFreq=round(pF, 4), popShown=round(pV, 4),
           detector=dict(pi0=0.99, tau2=8.0, note='all development people bets (fit5.py): best per-player log loss at pi0 0.99 tau2 8 (flat in tau2)'),
           map=dict(shown=0.2, freq=0.0, note='fit5.py: shown-strength relative log-odds -> top share slope 0.2 (all-data MLE; 2-fold by player 0.0 / 0.3); frequency -> top share slope fitted -0.4, the dilution sign is >= 0, so 0: a bettor who bets more often did not bet less value (49 people, 368 bets); his frequency prices the later streets instead'),
           today=dict(shown=today[0], freq=today[1]),
           laterStreetCost=dict(flop=0.1759, turn=0.1065, note='share of (pot + call) the one-street price over-values a call by, real Horse calls of people\'s heads-up first bets Nov 1 - Dec 6 (nlh7-cash priced2.csv history rows): flop 0.176 +/- 0.079 (n 362), turn 0.107 +/- 0.054 (n 248)'),
           window=dict(thinOpps=15, recentHalfLifeDays=7, hudLifetimeFloor=0.25))
json.dump(out, open(OUT, 'w'), indent=1, sort_keys=True)
print('wrote', OUT)
