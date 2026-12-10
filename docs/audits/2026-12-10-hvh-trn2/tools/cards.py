"""Shared card helpers. Card id = rank*4 + suit, ranks 2..A = 0..12, suits c,d,h,s = 0..3 (phevaluator ids)."""
import itertools
RANKS = '23456789TJQKA'
SUITS = 'cdhs'
SUITNAME = {'clubs': 'c', 'diamonds': 'd', 'hearts': 'h', 'spades': 's', 'c': 'c', 'd': 'd', 'h': 'h', 's': 's'}

def cid(rank, suit):
    r = '10' if False else rank
    r = 'T' if rank in ('10', 'T') else rank
    return RANKS.index(r) * 4 + SUITS.index(SUITNAME[suit])

def parse_cards(v):
    """[{'rank','suit'}] or 'As Kd' -> [ids]"""
    if not v:
        return []
    if isinstance(v, list) and v and isinstance(v[0], dict):
        return [cid(c['rank'], c['suit']) for c in v]
    if isinstance(v, list):
        v = ' '.join(v)
    import re
    return [cid(r, s) for r, s in re.findall(r'(10|[2-9TJQKA])([cdhs])', v)]

# 169 classes: index by (hi, lo, suited) ; pairs hi==lo
CLASSES = []
for hi in range(12, -1, -1):
    for lo in range(hi, -1, -1):
        if hi == lo:
            CLASSES.append((hi, lo, False))
        else:
            CLASSES.append((hi, lo, True)); CLASSES.append((hi, lo, False))
CIDX = {c: i for i, c in enumerate(CLASSES)}

def class_name(i):
    hi, lo, s = CLASSES[i]
    return RANKS[hi] + RANKS[lo] + ('' if hi == lo else ('s' if s else 'o'))

def combos(i):
    hi, lo, s = CLASSES[i]
    out = []
    if hi == lo:
        for a, b in itertools.combinations(range(4), 2):
            out.append((hi * 4 + a, lo * 4 + b))
    elif s:
        for a in range(4):
            out.append((hi * 4 + a, lo * 4 + a))
    else:
        for a in range(4):
            for b in range(4):
                if a != b:
                    out.append((hi * 4 + a, lo * 4 + b))
    return out

def class_of(c1, c2):
    r1, r2 = c1 // 4, c2 // 4
    hi, lo = max(r1, r2), min(r1, r2)
    return CIDX[(hi, lo, hi != lo and c1 % 4 == c2 % 4)]
