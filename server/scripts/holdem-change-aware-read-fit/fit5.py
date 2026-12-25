import sys, math
sys.argv = ['fit.py', '../data/ev.pkl', '/tmp/hr20-t.json']
exec(open('fit.py').read().split("fitset = ")[0])
A = [x * 0.1 for x in range(0, 31)]
def best_a(rows, mode, pi0, tau2, cache):
    return min((loss(rows, a, 0.0, mode, pi0, tau2, cache)[0], a) for a in A)
out = {}
for mode, grid in (('today', [(0.5, 1.0)]), ('option', [(p, t) for p in (0.5, 0.8, 0.9, 0.95, 0.99) for t in (0.5, 1.0, 2.0, 4.0, 8.0)])):
    cands = []
    for (pi0, tau2) in grid:
        cache = {id(b): feats(b, pi0, tau2, mode) for b in targets}
        l, a = best_a(targets, mode, pi0, tau2, cache)
        cands.append((l, pi0, tau2, a))
    cands.sort(); print(mode, 'all-data best', cands[:3])
    l, pi0, tau2, a = cands[0]
    cache = {id(b): feats(b, pi0, tau2, mode) for b in targets}
    # 2-fold by player: fit a on one half, score the other
    cv = {}
    for k in (0, 1):
        fit = [b for b in targets if hsh(b['uid']) == k]; ev_ = [b for b in targets if hsh(b['uid']) != k]
        _, ak = best_a(fit, mode, pi0, tau2, cache)
        _, _, vals, per = loss(ev_, ak, 0.0, mode, pi0, tau2, cache)
        for u, v in per.items(): cv[u] = sum(v) / len(v)
        print(mode, 'fold', k, 'a', ak)
    out[mode] = cv
    print(mode, 'CV mean per-player loss', round(sum(cv.values()) / len(cv), 5), 'players', len(cv))
cc = {id(b): feats(b, 0.5, 1.0, 'option') for b in targets}
_, _, _, per0 = loss(targets, 0, 0, 'option', 0.5, 1.0, cc)
cell = {u: sum(v) / len(v) for u, v in per0.items()}
for m in ('today', 'option'):
    d = [out[m][u] - cell[u] for u in cell]; mm = sum(d) / len(d); se = math.sqrt(sum((x - mm) ** 2 for x in d) / (len(d) - 1) / len(d))
    print(m, 'minus cell-only', round(mm, 5), '+/-', round(se, 5))
d = [out['option'][u] - out['today'][u] for u in cell]; mm = sum(d) / len(d); se = math.sqrt(sum((x - mm) ** 2 for x in d) / (len(d) - 1) / len(d))
print('option minus today (CV, players)', round(mm, 5), '+/-', round(se, 5), len(d))
