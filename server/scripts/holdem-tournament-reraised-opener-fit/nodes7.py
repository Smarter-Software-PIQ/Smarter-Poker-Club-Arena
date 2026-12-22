#!/usr/bin/env python3
"""reraise25: every tournament opener-facing-a-re-raise node, Nov 23 - Dec 21 (Central), HORSES ONLY on both seats: a row where the opener or the
re-raiser is a person is dropped before its cards are looked at (his unshown cards are never used). Writes work/nodes7.pkl (hand classes: private)."""
import pickle, json, glob, collections, os, sys
L = '/Volumes/SmarterWork/agent-work/extreme-capacity/plo-lead16-01BNteGa'
POS = pickle.load(open(L + '/rangeclass24/fit/work/pos.pkl', 'rb')); POS.update(pickle.load(open(L + '/reraise25/diag/pos2.pkl', 'rb')))
LUCK = {}
for f in glob.glob(L + '/rangeclass24/fit/cards/luck*.pkl'): LUCK.update(pickle.load(open(f, 'rb')))
RW = {r['id']: r['luck'] for r in pickle.load(open(L + '/reraise25/diag/rows.pkl', 'rb')) if r['src'] != 'd14-18'}
out = []; seen = set(); st = collections.Counter()
def add(n):
    if n['id'] in seen: return
    seen.add(n['id'])
    if n['t'] >= '2026-12-22T06': st['after_cut'] += 1; return
    if n['x_horse'] is not True or n['o_horse'] is not True: st['person_dropped'] += 1; return
    for k in ('o_cards', 'x_cards'): n.pop(k, None)
    n['behind'] = POS.get(n['id']); lk = LUCK.get(n['id'])
    n['luck'] = RW[n['id']] if n['id'] in RW else None if lk is None or lk['st'] in ('no_row', 'cards_missing') else lk.get('luck', 0.0) if lk['st'] == 'luck' else 0.0
    out.append(n)
for p in ['reraise20/fit/work/nodes.pkl', 'reraise22/fit/work/nodes_new.pkl', 'reraise22b/fit/work/nodes_d18.pkl']:
    for n in pickle.load(open(L + '/' + p, 'rb')):
        if n['t'] < '2026-12-19T06': add(n)
for d in ('rangefix24', 'rangeclass24'):
    for l in open(L + f'/{d}/job/work/nodes.jsonl'):
        r = json.loads(l)
        if r.get('node'): add(r['n'])
pickle.dump(out, open(L + '/reraise25/fit/work/nodes7.pkl', 'wb')); print(len(out), dict(st), min(n['t'] for n in out), max(n['t'] for n in out))
