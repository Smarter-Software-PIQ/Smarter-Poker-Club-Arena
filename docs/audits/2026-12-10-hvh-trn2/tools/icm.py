"""Malmuth-Harville prize equity. Players with 0 chips take the lowest places (in the order given)."""
import numpy as np

def harville_exact(stacks, payouts):
    """Exact Harville by subset DP over the top places. stacks: list>0, payouts: desc list. Returns $ per player."""
    n = len(stacks); m = min(len(payouts), n)
    S = float(sum(stacks))
    eq = np.zeros(n)
    layer = {0: 1.0}
    for place in range(m):
        nxt = {}
        for mask, p in layer.items():
            rem = S - sum(stacks[i] for i in range(n) if mask >> i & 1)
            if rem <= 0:
                continue
            for j in range(n):
                if not (mask >> j & 1):
                    q = p * stacks[j] / rem
                    eq[j] += q * payouts[place]
                    nm = mask | (1 << j)
                    nxt[nm] = nxt.get(nm, 0.0) + q
        layer = nxt
    return eq

class HarvilleMC:
    """Exponential race: T_i = E_i / s_i, ascending T = finishing order 1..n (Harville). Common random numbers."""
    def __init__(self, n, draws=20000, seed=7):
        self.E = np.random.default_rng(seed).exponential(size=(draws, n))
    def equity(self, stacks, payouts):
        s = np.asarray(stacks, float); n = len(s)
        T = self.E[:, :n] / s
        order = np.argsort(T, axis=1)
        pay = np.zeros(n); pay[:min(len(payouts), n)] = payouts[:n]
        eq = np.zeros(n)
        for place in range(min(len(payouts), n)):
            eq += np.bincount(order[:, place], minlength=n) * pay[place]
        return eq / T.shape[0]

_mc = {}
def equity(stacks, payouts, hero, exact_max=11):
    """$ equity of index `hero` given the full field's stacks (some may be 0 = busted this hand)."""
    alive = [i for i, x in enumerate(stacks) if x > 0]
    dead = [i for i, x in enumerate(stacks) if x <= 0]
    n = len(stacks)
    if hero in dead:
        place = n - dead.index(hero) - (0)  # first listed dead takes the lowest place
        place = n - dead.index(hero)
        return payouts[place - 1] if place - 1 < len(payouts) else 0.0
    st = [stacks[i] for i in alive]
    pays = list(payouts[:len(alive)])
    h = alive.index(hero)
    if len(alive) <= exact_max:
        return float(harville_exact(st, pays)[h])
    k = len(alive)
    if k not in _mc:
        _mc[k] = HarvilleMC(k)
    return float(_mc[k].equity(st, pays)[h])

if __name__ == '__main__':
    st = [5000, 3000, 2000, 1500, 1000, 700, 400]; pay = [50, 30, 20]
    ex = harville_exact(st, pay); mc = HarvilleMC(len(st), 200000).equity(st, pay)
    print(np.round(ex, 3), np.round(mc, 3), ex.sum())
