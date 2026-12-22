"""reraise25: the option's arithmetic in Python (dev checks and the grader's tables). p = prices(F, node): horse, people, call, never-folds, range."""
import json, math, sys, os
import numpy as np
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from model import *
LP = np.log(PLACE); G = LP - (LP * NC).sum() / NC.sum(); STRONG = {'AA', 'KK', 'QQ', 'AKs', 'AKo'}
AV = np.zeros((169, 169))
for h in range(169):
    k0, k1 = canon(CLASSES[h])
    for v in range(169): AV[h, v] = sum(1 for a, b in COMBOS[v] if a not in (k0, k1) and b not in (k0, k1))
def geo(n):
    H = n['eff'] - n['o_amt']; V = n['eff'] - n['x_amt']; P = n['pot']; return P, H, V, V / (P + H + V)
def answer(F, n):
    """P(call the all in) per class"""
    od = geo(n)[3]; q = math.log(n['x_amt'] / n['o_amt']); a = F['answer']; z = a[0] + a[1] * od + a[2] * LP + a[3] * od * LP + a[4] * LP * LP + a[5] * q; return 1 / (1 + np.exp(-z))
def prices(F, n, o):
    d = dbin(n['eff']); z = sbin(n['x_amt'] / n['o_amt'], F['size_edges']); b = n['behind']; s = n['seat3']
    ks = ([f"raise|{d}|{s}|{z}|{sbin(b, F['pos_edges'])}"] if b is not None and b >= 1 else []) + [f'raise|{d}|{s}|{z}', f'raise|{d}|{s}', f'raise|{d}', 'raise']
    k = next(k for k in ks if F['ranges'].get(k, {}).get('own')); w = np.array(F['ranges'][k]['w']) * np.exp(F['beta'] * G[o] * G)
    P, H, V, od = geo(n); r = w * AV[o]; r = r / r.sum(); eq = float((r * EQ[o]).sum()); vs = EQ[o] * (P + V) - (1 - EQ[o]) * H; c = answer(F, n)
    horse = float((r * ((1 - c) * P + c * vs)).sum()); f = F['people']['fold']; t = top_of_range(w, 1 - f) * AV[o]; ep = float((t * EQ[o]).sum() / t.sum())
    people = f * P + (1 - f) * (ep * (P + V) - (1 - ep) * H); pa = P + n['call']; spr = max(0.0, min(n['behind_after_call'], n['x_tot'] - n['x_amt'])) / pa; p = 'ip' if n['ip'] else 'oop'
    R = F['realisation']; rr = next(R[q]['r'] for q in (f'{p}|{sbin(spr, SPR_EDGES)}', p, 'all') if R[q]['own'])
    return dict(horse=horse, people=people, call=rr * eq * pa - n['call'], never=eq * (P + V) - (1 - eq) * H, eq=eq, cell=k, vs=vs, c=c, P=P)
