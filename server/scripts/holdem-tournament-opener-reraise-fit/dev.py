"""reraise20 DEVELOPMENT check (in-sample, fit window): how often the price would change the recorded opener answer (class-level, no own record, bubble 1). Not a grade."""
import pickle, json, collections, sys
import numpy as np
from model import *
F = json.load(open('out/fit.json')); N = pickle.load(open('work/nodes.pkl', 'rb'))
def rcell(kind, d, s):
    for k in (f'{kind}|{d}|{s}', f'{kind}|{d}'):
        if F['ranges'].get(k, {}).get('own'): return k
    return kind
def fcell(d, s):
    for k in (f'{d}|{s}', f'{d}'):
        if F['fold_to_jam'].get(k, {}).get('own'): return F['fold_to_jam'][k]['fold']
    return F['fold_to_jam']['all']['fold']
def realis(ip, spr):
    pos = 'ip' if ip else 'oop'; b = sbin(spr, SPR_EDGES)
    for k in (f'{pos}|{b}', pos):
        if F['realisation'].get(k, {}).get('own'): return F['realisation'][k]['r']
    return F['realisation']['all']['r']
RC = {}; EC = {}
c = collections.Counter(); byd = collections.Counter()
for n in N:
    oc = norm_cls(n['oc']) if n['oc'] else None
    if not oc or n['kind'] not in ('F', 'C', 'J'): continue
    kind = 'jam' if n['jam3'] else 'raise'; d = dbin(n['eff']); key = rcell(kind, d, n['seat3'])
    if key not in RC: RC[key] = range_from_shares(F['ranges'][key]['shares'])
    rng = RC[key]
    if (oc, key) not in EC: EC[(oc, key)] = eq_vs_range(canon(oc), rng)
    e = EC[(oc, key)]
    ends = n['jam3'] or n['behind_after_call'] <= 1e-9
    P = n['pot'] - max(0.0, n['x_amt'] - n['o_tot']); C = n['call']
    Rr = 1.0 if ends else realis(n['ip'], max(0, min(n['behind_after_call'], n['x_tot'] - n['x_amt'])) / (n['pot'] + C))
    jam = None
    if not ends and n['eff'] <= 40:
        f = fcell(d, n['seat3']); kk = (oc, key, round(f, 4))
        if kk not in EC: EC[kk] = eq_vs_range(canon(oc), top_of_range(rng, 1 - f))
        allin = min(n['o_tot'], n['x_tot']); jam = dict(f=f, e=EC[kk], V=allin - n['x_amt'], H=allin - (n['o_tot'] - n['behind_after_call'] - C))
    ev = ev_actions(P, C, e, Rr, 1.0, ends, jam)
    off = {'F': 'fold', 'C': 'call', 'J': 'all_in'}[n['kind']]
    if ends and off == 'all_in': off = 'call'
    if off not in ev: c['off_not_priced'] += 1; continue
    best = max(ev, key=lambda a: ev[a])
    ch = best != off and ev[best] - ev[off] > 1e-12
    c['priced'] += 1; c[f"{'jam3' if n['jam3'] else 'raise3'} {off}->{best if ch else off}"] += 1
    if ch: c['changed'] += 1; byd[(d, f'{off}->{best}')] += 1
print(dict(c)); print(sorted(byd.items()))
# ---- in-sample value of the changed decisions (class-vs-class equity of the two REAL classes; realised where played) ----
TIER_EDGES = [0.02, 0.05, 0.10, 0.20]
def tcall(xc):
    i = CI.get(norm_cls(xc)); t = F['tier_response'][str(sbin(PLACE[i], TIER_EDGES))]; return t['call']
vals = collections.defaultdict(list)
for n in N:
    oc = norm_cls(n['oc']) if n['oc'] else None; xc = norm_cls(n['xc']) if n['xc'] else None
    if not oc or not xc or n['kind'] not in ('F', 'C', 'J') or n['o_net'] is None: continue
    kind = 'jam' if n['jam3'] else 'raise'; d = dbin(n['eff']); key = rcell(kind, d, n['seat3']); rng = RC.get(key)
    if rng is None: continue
    e = EC.get((oc, key)); 
    if e is None: continue
    ends = n['jam3'] or n['behind_after_call'] <= 1e-9
    P = n['pot'] - max(0.0, n['x_amt'] - n['o_tot']); C = n['call']
    Rr = 1.0 if ends else realis(n['ip'], max(0, min(n['behind_after_call'], n['x_tot'] - n['x_amt'])) / (n['pot'] + C))
    jam = None
    if not ends and n['eff'] <= 40:
        f = fcell(d, n['seat3']); allin = min(n['o_tot'], n['x_tot']); H = allin - (n['o_tot'] - n['behind_after_call'] - C); V = allin - n['x_amt']
        jam = dict(f=f, e=EC[(oc, key, round(f, 4))], V=V, H=H)
    ev = ev_actions(P, C, e, Rr, 1.0, ends, jam)
    off = {'F': 'fold', 'C': 'call', 'J': 'all_in'}[n['kind']]
    if ends and off == 'all_in': off = 'call'
    if off not in ev: continue
    best = max(ev, key=lambda a: ev[a])
    if not (best != off and ev[best] - ev[off] > 1e-12): continue
    er = EQ[CI[oc], CI[xc]]; realised = n['o_net'] + n['committed']
    def val(a):
        if a == 'fold': return 0.0
        if a == 'call':
            if ends: return er * P - (1 - er) * C
            return realised if off == 'call' else Rr * er * P - (1 - Rr * er) * C
        if a == 'all_in':
            if off == 'all_in': return realised
            p = tcall(xc); allin = min(n['o_tot'], n['x_tot']); H = allin - (n['o_tot'] - n['behind_after_call'] - C); V = allin - n['x_amt']
            return (1 - p) * P + p * (er * (P + V) - (1 - er) * H)
    vals[f'{off}->{best}'].append(val(best) - val(off)); vals['ALL'].append(val(best) - val(off))
for k, v in sorted(vals.items()):
    v = np.array(v); print('DEV in-sample', k, 'n', len(v), 'mean %+.3f +/- %.3f' % (v.mean(), v.std(ddof=1) / np.sqrt(len(v))))
