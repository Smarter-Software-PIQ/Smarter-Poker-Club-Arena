import pickle, collections, json, sys, pickle
rows = pickle.load(open(sys.argv[1], 'rb'))
sel = pickle.load(open('data/selected.pkl', 'rb'))['counts']
ST = ['FJ', 'FRB', 'FR25', 'FR40', 'FRD', 'FI15', 'FI25']
def tab(key):
    c = collections.defaultdict(collections.Counter)
    for r in rows:
        for k in key(r):
            c[k][r['cls']] += 1
            if r['cls'] == 'unjudged': c[k][r['verdict']] += 1
    return {str(k): dict(v) for k, v in sorted(c.items(), key=lambda x: str(x[0]))}
J = [r for r in rows if r['cls'] != 'unjudged']
# sensitivity: best among fold / call / all-in only (no non-all-in raise sizes)
sens = collections.Counter()
for r in J:
    ks = {k: v for k, v in r['kinds'].items() if k != 'raise'}
    rec = r['recorded']['action']; rk = 'call' if rec in ('call', 'check') else rec
    if rk == 'raise':
        sens['recorded_raise'] += 1; continue
    evr = ks.get(rk, r['kinds'].get('call'))
    tol = r['prices']['tol']
    sens['bad' if evr < max(ks.values()) - tol else 'ok'] += 1
rec = collections.Counter((r['recorded']['action'], r['cls']) for r in J)
better = collections.Counter(b for r in J if r['cls'] == 'bad' for b in r['better'])
loss = sorted(r['ev_loss_bb'] for r in J if r['cls'] == 'bad')
out = dict(
    by_stratum=tab(lambda r: [r['stratum']]),
    by_tag=tab(lambda r: [t for t in r['tags'] if t in ('PEOPLE', 'HU', '3H', 'SAT', 'PAY')] + (['no PEOPLE'] if 'PEOPLE' not in r['tags'] else [])),
    by_format=tab(lambda r: [r['format']]),
    by_mode=tab(lambda r: [r.get('mode', 'n/a')]),
    by_recorded=sorted([list(k) + [v] for k, v in rec.items()]),
    better_kinds=dict(better),
    mistake_loss_bb=dict(n=len(loss), median=loss[len(loss) // 2] if loss else None, p25=loss[len(loss) // 4] if loss else None, p75=loss[3 * len(loss) // 4] if loss else None),
    sensitivity_no_raise_sizes=dict(sens),
    population_in_strata={f'{k[0]}|{k[1]}': v for k, v in sorted(sel.items())},
)
print(json.dumps(out, indent=1))
json.dump(out, open(sys.argv[2], 'w'), indent=1)
