"""Second, independent equity evaluator: treys Monte Carlo on hero's EXACT cards vs the exact opponent combos of the
band (combo weights from the same band definition), no class table."""
import random
from treys import Card, Evaluator
from cards import RANKS, SUITS
EV = Evaluator()
TC = [Card.new(RANKS[c // 4] + SUITS[c % 4]) for c in range(52)]

class TreysRanges:
    def __init__(self, base, n):
        self.b = base; self.n = n; self.cache = {}
    def equity(self, cards, band):
        key = (tuple(cards), round(band[0], 6), round(band[1], 6))
        if key in self.cache: return self.cache[key]
        dead = set(cards)
        w = self.b.weights(band[0], band[1], dead)
        cl = []; cw = []
        for ci in range(169):
            if w[ci] > 0:
                for a, b in self.b.combos[ci]:
                    if a not in dead and b not in dead:
                        cl.append((a, b)); cw.append(w[ci])
        rng = random.Random(hash(key) & 0xffffffff)
        h = [TC[cards[0]], TC[cards[1]]]
        tot = 0.0
        picks = rng.choices(cl, weights=cw, k=self.n)
        for a, b in picks:
            used = dead | {a, b}
            deck = [c for c in range(52) if c not in used]
            bd = [TC[c] for c in rng.sample(deck, 5)]
            x = EV.evaluate(bd, h); y = EV.evaluate(bd, [TC[a], TC[b]])
            tot += 1.0 if x < y else 0.5 if x == y else 0.0
        e = tot / self.n
        self.cache[key] = e
        return e
