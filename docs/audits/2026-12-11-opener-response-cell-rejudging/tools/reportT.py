import json, collections, statistics as S
def load(p): return {(n['hand'], n['seat'], n['k']): n for n in map(json.loads, open(p))}
out = {}
for view, fn in (('full', 'HVH-TRN2.nodes.jsonl'), ('restricted', 'HVH-TRN2.restricted.nodes.jsonl')):
    A = load(f'work/T0/{fn}'); B = load(f'work/T1/{fn}')
    fl = collections.Counter(); by = collections.defaultdict(collections.Counter); rec = collections.defaultdict(collections.Counter); newbetter = collections.Counter(); dj = []
    for k, a in A.items():
        b = B[k]
        if a['cls'] == 'unjudged' or b['cls'] == 'unjudged':
            if a['cls'] != b['cls']: fl['judged_status_changed'] += 1
            continue
        key = f"{a['cls']}>{b['cls']}"; fl[key] += 1; by[a['finding']][key] += 1; rec[a['recorded']['action']][key] += 1
        if a['cls'] == 'ok' and b['cls'] == 'bad': newbetter[','.join(b['better'])] += 1
        if 'all_in' in a['kinds'] and 'all_in' in b['kinds']:
            d = b['kinds']['all_in'] - a['kinds']['all_in']
            if abs(d) > 0.01: dj.append(d)
    n = sum(v for k, v in fl.items() if '>' in k); bad0 = fl['bad>bad'] + fl['bad>ok']; bad1 = fl['bad>bad'] + fl['ok>bad']
    ad = sorted(abs(x) for x in dj)
    out[view] = dict(judged=n, flips=dict(fl), mistake_before=bad0, mistake_after=bad1, share_before=round(bad0 / n, 4), share_after=round(bad1 / n, 4), ratio=round(bad1 / bad0, 3),
                     flipped=fl['ok>bad'] + fl['bad>ok'], flipped_share=round((fl['ok>bad'] + fl['bad>ok']) / n, 4),
                     by_stratum={s: dict(c) for s, c in sorted(by.items())}, by_recorded={s: dict(c) for s, c in sorted(rec.items())}, ok_to_bad_better=dict(newbetter),
                     allin_price_moved=len(dj), moved_up=sum(1 for x in dj if x > 0), moved_down=sum(1 for x in dj if x < 0), abs_median=round(ad[len(ad) // 2], 3) if ad else None, abs_p90=round(ad[int(len(ad) * 0.9)], 3) if ad else None)
json.dump(out, open('T-result.json', 'w'), indent=1)
for v, o in out.items():
    print(v, json.dumps({k: o[k] for k in o if k not in ('by_stratum', 'by_recorded')}))
    print('  by stratum', json.dumps(o['by_stratum'])); print('  by recorded', json.dumps(o['by_recorded']))
