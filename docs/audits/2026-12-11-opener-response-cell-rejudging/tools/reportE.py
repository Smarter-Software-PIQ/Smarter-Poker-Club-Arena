#!/usr/bin/env python3
"""Jobs A and B1 (PLAN.md): the 66 HVH48-E scored nodes, old cell (E0) vs corrected cell (E1). No cards printed."""
import pickle, json, collections
L = '/Volumes/SmarterWork/agent-work/extreme-capacity/plo-lead16-01BNteGa'
R0 = {f"{x['hand']}:{x['seat']}:{x['k']}": x for x in pickle.load(open('E0.rows.pkl', 'rb'))}
R1 = {f"{x['hand']}:{x['seat']}:{x['k']}": x for x in pickle.load(open('E1.rows.pkl', 'rb'))}
CL = pickle.load(open('E1.rows.pkl.cell.pkl', 'rb'))
nodes = json.load(open(L + '/evidence2/job/nodes.json'))
def judge(n, r):
    if r is None or r['cls'] == 'unjudged': return dict(j='unjudged', jr='unjudged', v=(r or {}).get('verdict'))
    K = r['kinds']; tol = r['prices']['tol']; evr = max(K.values()) - r['ev_loss_bb']
    armk = n['arm'] if n['arm'] in K else ('call' if n['arm'] == 'all_in' else n['arm'])
    eva = K.get(armk); best = max(K, key=K.get); RK = {x: v for x, v in K.items() if x in ('fold', 'call', 'all_in')}; rbest = max(RK, key=RK.get)
    return dict(v=r['verdict'], kinds={a: round(v, 2) for a, v in K.items()}, tol=round(tol, 2), best=best, rbest=rbest,
                j='cleared' if K[best] - eva <= tol + 1e-9 else 'confirmed',
                jr=None if armk not in RK else ('cleared' if RK[rbest] - eva <= tol + 1e-9 else 'confirmed'),
                vs='better' if eva - evr > tol else 'worse' if evr - eva > tol else 'equal', d=round(eva - evr, 3))
out = []; lines = []
for n in nodes:
    k = n['key'].replace(':preflop', '')
    a, b = judge(n, R0.get(k)), judge(n, R1.get(k))
    out.append(dict(opt=n['opt'], res=n['res'], key8=k[:8] + k[36:], tr=f"{n['base']}>{n['arm']}", old=a, new=b, cell=CL.get(k)))
json.dump(out, open('E-result.json', 'w'), indent=1)
def summ(sel, tag):
    for name, f in (('old', 'old'), ('new', 'new')):
        J = [o[f] for o in sel]; jd = [x for x in J if x['j'] != 'unjudged']
        print(f"{tag} [{name} cell] n {len(sel)} judged {len(jd)}: full cleared {sum(x['j']=='cleared' for x in jd)} / confirmed {sum(x['j']=='confirmed' for x in jd)}; "
              f"restricted cleared {sum(x['jr']=='cleared' for x in jd)} / confirmed {sum(x['jr']=='confirmed' for x in jd)}; option vs recorded: worse {sum(x['vs']=='worse' for x in jd)} equal {sum(x['vs']=='equal' for x in jd)} better {sum(x['vs']=='better' for x in jd)}")
rb = [o for o in out if o['opt'] == 'robust' and o['res'] == 'newlyWrong']; rf = [o for o in out if o['opt'] == 'robust' and o['res'] == 'fixed']
bd = [o for o in out if o['opt'] == 'blindDefence' and o['res'] == 'newlyWrong']; bf = [o for o in out if o['opt'] == 'blindDefence' and o['res'] == 'fixed']
summ(rb, 'JOB A robust 11 newly wrong'); summ(rf, 'robust 3 fixed'); summ(bd, 'JOB B1 control BlindDefence 59 newly wrong'); summ(bf, 'control 7 fixed')
cf = [o for o in bd if o['tr'] == 'call>fold']
for f in ('old', 'new'): print(f'control call>fold n {len(cf)} [{f}]: worse', sum(o[f].get('vs') == 'worse' for o in cf), 'judged', sum(o[f]['j'] != 'unjudged' for o in cf))
bj = [o for o in bd if o['new']['j'] != 'unjudged']
print('B1 restricted cleared share (new): %d of %d = %.3f' % (sum(o['new']['jr'] == 'cleared' for o in bj), len(bj), sum(o['new']['jr'] == 'cleared' for o in bj) / max(1, len(bj))))
print('\nJOB A per node (key, change, old kinds -> new kinds, tol, old/new restricted, cell):')
for o in rb + rf:
    c = o['cell']
    print(o['res'][:5], o['key8'], o['tr'], '| old', o['old'].get('kinds'), o['old'].get('jr'), o['old'].get('j'), '| new', o['new'].get('kinds'), o['new'].get('jr'), o['new'].get('j'), '| tol', o['new'].get('tol'),
          '| cell', c and (c['level'], c['pool'], c['group'], c['price'], 'fold', c['fold'], 'old', c.get('old_fold'), c.get('players'), c.get('src')))
ch = [o for o in out if o['old'].get('kinds') and o['new'].get('kinds') and abs(o['old']['kinds'].get('all_in', 0) - o['new']['kinds'].get('all_in', 0)) > 0.01]
print('\nnodes of the 66 whose all-in price moved:', len(ch), '; cell levels', collections.Counter(str((o['cell'] or {}).get('level')) for o in out if o['cell']))
