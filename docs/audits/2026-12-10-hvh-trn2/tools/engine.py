"""HVH-TRN2 preflop EV engine (METHOD.md sections 3-6)."""
import math, numpy as np
from cards import combos, class_of
import icm

MINBAND = 0.003  # a band never narrower than 0.3% of hands (an observed action with ~0 measured frequency)

class Ranges:
    def __init__(self, E):
        self.E = E
        w = np.array([len(combos(i)) for i in range(169)], float)
        vr = (E * w).sum(1) / w.sum()
        self.order = np.argsort(-vr)
        cw = w[self.order] / w.sum()
        self.c1 = np.cumsum(cw); self.c0 = self.c1 - cw
        self.combos = [combos(i) for i in range(169)]
    def weights(self, lo, hi, dead):
        if hi - lo < MINBAND:
            mid = lo
            lo, hi = max(0.0, mid - MINBAND / 2), min(1.0, mid + MINBAND / 2)
            if hi - lo < MINBAND:
                lo, hi = (0.0, MINBAND) if lo == 0 else (1 - MINBAND, 1.0)
        ov = np.clip(np.minimum(self.c1, hi) - np.maximum(self.c0, lo), 0, None) / (self.c1 - self.c0)
        w = np.zeros(169)
        for k, ci in enumerate(self.order):
            if ov[k] > 0:
                av = sum(1 for a, b in self.combos[ci] if a not in dead and b not in dead)
                w[ci] = ov[k] * av
        return w
    def equity(self, cards, band):
        w = self.weights(band[0], band[1], set(cards))
        hc = class_of(*cards)
        s = w.sum()
        return float((w * self.E[hc]).sum() / s) if s > 0 else 0.5

class Freq:
    def __init__(self, table):
        self.t = table
    @staticmethod
    def keys(cell):
        pool, L, fa, role, sz, nb, d = cell
        return [(0, pool, L, fa, role, sz, nb, d), (1, pool, L, fa, role, sz, d), (2, pool, L, fa, role, sz, 0 if d <= 2 else 1),
                (3, pool, L, fa, role, sz), (4, pool, L, fa, role)]
    def get(self, cell, uid):
        """-> (freq vector f,p,r,j ; level ; 'pool'|'own') or None (refused at every level)"""
        for k in self.keys(cell):
            e = self.t.get(k)
            if not e or e['nplayers'] < 8 or e['maxshare'] > 0.3:
                continue
            p = e['freq']
            own = e['own'].get(uid)
            if own is not None and own.sum() >= 10:
                n = own.sum(); o = own / n
                for pv, ov in ((p[2] + p[3], o[2] + o[3]), (p[0], o[0])):
                    se = math.sqrt(max(pv * (1 - pv), 1e-9) / n)
                    if abs(ov - pv) > 2 * se:
                        return o, k[0], 'own'
            return p, k[0], 'pool'
        return None

def dbucket(x):
    return 0 if x <= 10 else 1 if x <= 15 else 2 if x <= 25 else 3 if x <= 40 else 4
def nbbucket(n):
    return n if n <= 3 else 4 if n <= 5 else 5
def szbucket(m):
    return 1 if m < 2.25 else 2 if m < 3 else 3
def sprb(x):
    return 0 if x < 1 else 1 if x < 3 else 2 if x < 6 else 3 if x < 12 else 4

class Refuse(Exception):
    pass

def band_of(hist_s, freq):
    lo, hi = 0.0, 1.0
    for cell, cat, uid in hist_s:
        g = freq.get(cell, uid)
        if g is None:
            raise Refuse('range_cell_refused')
        f = g[0]; a = f[2] + f[3]; w = hi - lo
        if cat >= 2:
            hi = lo + a * w
        elif cat == 1:
            lo, hi = lo + a * w, lo + (a + f[1]) * w
    return lo, hi

def sub_band(b, frac_lo, frac_hi):
    w = b[1] - b[0]
    return b[0] + frac_lo * w, b[0] + frac_hi * w

class Node:
    """Everything needed to price one decision. ctx: dict(freq, ranges, R, value) where value(stacks, bounty) -> utility"""
    def __init__(self, d, ctx, horses):
        self.d = d; self.ctx = ctx; self.H = horses
        pn = d['pn']
        self.pn = pn
        self.row = {s[0]: s for s in pn['seats']}
        self.me = self.row[d['seat']]
        self.bb = d['bb']
        self.P0 = float(pn['pot'])
        self.hb, self.hc, self.hh = float(self.me[1]), float(self.me[2]), float(self.me[3])
        self.Xh = self.hh + self.hb
        self.tc = min(float(pn['toCall']), self.hb)
        self.cards = d['cards']
        self.order = d['order']
        btn = d['btn']
        seats = sorted(self.row)
        self.post_rank = {s: (s - btn - 1) % 100 for s in seats}
        self.live = [s for s in seats if not (int(self.row[s][6]) & 1)]
        self.allin = {s for s in seats if int(self.row[s][6]) & 2}
    def pool(self, s):
        return 'H' if self.d['uidmap'].get(s) in self.H else 'P'
    def eff_bb(self, s):
        st = self.d['start']
        oth = [st[x] for x in self.live if x != s]
        return min(st[s], max(oth) if oth else 0) / self.bb
    def ip(self, s_opp):
        return self.post_rank[self.d['seat']] > self.post_rank[s_opp]
    def R(self, spr, s_opp):
        if spr <= 1e-9:
            return 1.0
        return self.ctx['R'].get((sprb(spr), self.ip(s_opp)), 1.0)
    def band(self, s):
        return band_of(self.d['hist'].get(s, []), self.ctx['freq'])
    def eq(self, band):
        return self.ctx['ranges'].equity(self.cards, band)
    def role(self, s):
        h = self.d['hist'].get(s, [])
        return 1 if any(c >= 2 for _, c, _u in h) else 2 if any(c == 1 for _, c, _u in h) else 0
    def resp(self, s, L, fa, nb, mult=None):
        sz = 0 if (L == 0 or fa or mult is None) else szbucket(mult)
        g = self.ctx['freq'].get((self.pool(s), min(L, 3), fa, self.role(s), sz, nbbucket(nb), dbucket(self.eff_bb(s))), self.d['uidmap'].get(s))
        if g is None:
            raise Refuse('range_cell_refused')
        return g[0]

    # ---- branch outcomes: (prob, {seat: final stack}, bounty $ to hero) ----
    def base(self):
        return {s: float(self.row[s][1]) for s in self.row}
    def showdown(self, s, e, extra_dead=0.0):
        """hero all-in vs seat s all-in-capable: hero total Xh vs Xo; dead = pot minus both hand commitments"""
        o = self.row[s]; Xo = float(o[3] + o[1])
        D = self.P0 - self.hh - float(o[3]) + extra_dead
        M = min(self.Xh, Xo)
        bw = self.ctx['bounty'](s) if Xo <= self.Xh else 0.0
        st_w = self.base(); st_w[self.d['seat']] = self.Xh + M + D; st_w[s] = Xo - M
        st_l = self.base(); st_l[self.d['seat']] = self.Xh - M; st_l[s] = Xo + M + D
        return [(e, st_w, bw), (1 - e, st_l, 0.0)]
    def lose_to(self, s, hero_put, s_add=0.0):
        """hero folds after putting hero_put more; seat s collects the pot"""
        st = self.base(); st[self.d['seat']] = self.hb - hero_put
        st[s] = float(self.row[s][1]) + self.P0 + hero_put + s_add
        return st
    def postflop(self, s, hero_in, s_in, band):
        o = self.row[s]; Xo = float(o[3] + o[1])
        D = self.P0 - self.hh - float(o[3])
        Pf = D + hero_in + s_in
        rem = min(self.Xh - hero_in, Xo - s_in)
        e = self.eq(band)
        if rem <= 1e-9:
            return self.showdown(s, e)
        r = self.R(rem / Pf, s)
        st = self.base(); st[self.d['seat']] = max(0.0, self.Xh - hero_in + r * e * Pf); st[s] = max(0.0, Xo - s_in + (1 - r * e) * Pf)
        return [(1.0, st, 0.0)]

    def U(self, branches):
        return sum(p * self.ctx['value'](st, b) for p, st, b in branches if p > 0)

    def best_vs_jam(self, s, band, hero_put_before):
        """hero facing an all-in (or a re-raise treated as all-in) from s with range band: max(fold, call off)"""
        fold = [(1.0, self.lose_to(s, hero_put_before), 0.0)]
        call = self.showdown(s, self.eq(band))
        return fold if self.U(fold) >= self.U(call) else call

    # ---- actions ----
    def act_fold(self):
        A = self.d['lastagg']
        tgt = A if A is not None and A in self.live else self.d['bbseat']
        if tgt == self.d['seat']:
            tgt = next(s for s in self.live if s != self.d['seat'])
        st = self.base(); st[tgt] = float(self.row[tgt][1]) + self.P0
        return [(1.0, st, 0.0)]

    def opp_main(self):
        A = self.d['lastagg']
        if A is not None and A in self.live and A != self.d['seat']:
            return A
        return None

    def act_call(self):
        A = self.opp_main(); put = self.tc
        behind = [s for s in self.d['behind'] if s in self.live and s not in self.allin]
        if A is not None:
            bA = self.band(A)
            if A in self.allin or put >= self.hb - 1e-9:
                return self.showdown(A, self.eq(bA))
            nopp, nopp_band = A, bA
        else:
            # limp: postflop opponent is the big blind (checks with the band below its attack band)
            bbs = self.d['bbseat']
            f = self.resp(bbs, self.d['nraise'], False, 0)
            nopp, nopp_band = bbs, (f[2] + f[3], 1.0)
        out = []
        pnone = 1.0
        for k, b in enumerate(behind):
            bets = self.d['bets']
            f = self.resp(b, self.d['nraise'], False, len(behind) - k - 1, bets[-1] / bets[-2] if len(bets) >= 2 else None)
            a = f[2] + f[3]
            if a > 0:
                br = self.best_vs_jam(b, (0.0, a), put)
                out += [(pnone * a * p, st, bo) for p, st, bo in br]
            pnone *= (1 - a)
        if A is None and nopp in behind:
            pass  # BB's attack already counted above; its check is the no-attack branch
        hero_in = self.hh + put
        s_in = float(self.row[nopp][3])
        out += [(pnone * p, st, bo) for p, st, bo in self.postflop(nopp, hero_in, s_in, nopp_band)]
        return out

    def responders(self):
        behind = [s for s in self.d['behind'] if s in self.live and s not in self.allin]
        A = self.opp_main()
        rs = list(behind)
        if A is not None and A not in self.allin and A not in rs:
            rs.append(A)
        return rs

    def act_raise(self, S, jam=False):
        A = self.opp_main()
        if A is not None and A in self.allin:
            return self.act_call()  # facing an all-in: a raise is priced as the call (players behind assumed to fold, METHOD 5)
        hero_put = (self.Xh - self.hh) if jam else (S - self.hc)
        rs = self.responders()
        out = []; pnone = 1.0
        L = self.d['nraise'] + 1
        for k, s in enumerate(rs):
            f = self.resp(s, L, jam, len(rs) - k - 1, None if jam else S / float(self.pn['currentBet']))
            prior = self.band(s) if s == A else (0.0, 1.0)
            a = f[2] + f[3]; c = f[1]
            if jam:
                cont = 1 - f[0]
                if cont > 0:
                    out += [(pnone * cont * p, st, bo) for p, st, bo in self.showdown(s, self.eq(sub_band(prior, 0, cont)))]
            else:
                if a > 0:
                    br = self.best_vs_jam(s, sub_band(prior, 0, a), hero_put)
                    out += [(pnone * a * p, st, bo) for p, st, bo in br]
                if c > 0:
                    o = self.row[s]
                    s_in = float(o[3]) + min(S - float(o[2]), float(o[1]))
                    br = self.postflop(s, self.hh + hero_put, s_in, sub_band(prior, a, a + c))
                    out += [(pnone * c * p, st, bo) for p, st, bo in br]
                cont = a + c
            pnone *= (1 - cont) if jam else f[0]
        st = self.base(); st[self.d['seat']] = self.hb + self.P0
        out.append((pnone, st, 0.0))
        return out
