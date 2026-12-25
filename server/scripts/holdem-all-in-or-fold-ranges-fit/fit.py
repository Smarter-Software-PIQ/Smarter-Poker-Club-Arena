#!/usr/bin/env python3
"""HorseAllInOrFoldRanges.data.ts from the pages of the pull kind nlh-all-in-or-fold (scripts/ops/horse-measured-table-pull.mjs).
How often each hand class goes all in at an All-In-Or-Fold table, by place: first in (players behind x depth), over one all-in (the first
shover's seat x the size to match x the big blind) and over two or more; each without and with an ante. Every player counts once in a cell (his decisions there share
one weight). A Horse's class is known on every decision. A person's folds are counted but his folded class is never read: his rate
for a class is his all-in share x the share of that class among his shown all-ins / the share of that class dealt.
Also writes the node sample solve.ts plays the equilibrium on (stacks and places only; no player, no card).
Usage: fit.py --pages <dir> --out <table.ts> --nodes <nodes.txt> [--from <iso> --to <iso>]"""
import base64, collections, glob, json, os, sys
import numpy as np
A = dict(zip(sys.argv[1::2], sys.argv[2::2]))
R = 'AKQJT98765432'
CLASSES = [(R[r] + R[c] + ('' if r == c else 's')) if r <= c else R[c] + R[r] + 'o' for r in range(13) for c in range(13)]
IX = {c: i for i, c in enumerate(CLASSES)}; COMBOS = np.array([6 if len(c) == 2 else 4 if c[2] == 's' else 12 for c in CLASSES], float)
DEPTH = [3, 4, 5, 6.5, 8, 10, 12, 15, 18, 22, 28, 40]; SIZE = [2, 3, 4, 5, 6.5, 8, 10, 12, 15, 18, 22, 28, 40]
nD, nS = len(DEPTH) + 1, len(SIZE) + 1
bucket = lambda x, e: sum(x > v for v in e)
group = lambda b: 0 if b <= 1 else 1 if b == 2 else 2 if b == 3 else 3 if b <= 5 else 4
rows, seen, span, events = [], set(), [None, None], set()
for p in sorted(glob.glob(A['--pages'] + '/*.json')):
    for h in json.load(open(p)):
        if h['id'] in seen or not h.get('seats') or not h.get('acts') or not h.get('who'): continue
        if ('--from' in A and h['at'] < A['--from']) or ('--to' in A and h['at'] >= A['--to']): continue
        seen.add(h['id']); events.add(h['t']); span = [min(span[0] or h['at'], h['at']), max(span[1] or h['at'], h['at'])]; bb = float(h['bb'])
        own, live, dead = {}, {}, {}
        for s in h['seats']: live[s[0]] = float(s[2]) / bb; dead[s[0]] = float(s[4] or 0) / bb; own[s[0]] = (float(s[1]) + float(s[3])) / bb - dead[s[0]]
        who = {w[0]: w[1:] for w in h['who']}; acts = [a for a in h['acts'] if a[0] in own]; order = [a[0] for a in acts]
        if len(set(order)) != len(order): continue
        # a walk: the big blind never had to act but was behind everybody
        order += [q for q in own if q not in order and own[q] - live[q] > 1e-9]
        out, shoved, place = set(), [], {}; behind_first = 0
        blind_in = [q for q in own if q not in order]
        for s, a, origin in acts:
            rest = [q for q in own if q != s and q not in out]; nb = sum(q in order and q not in shoved for q in rest)
            depth = min(own[s], max([own[q] for q in rest] or [0])); size = min(own[s], max([own[q] for q in shoved + blind_in if q != s] or [0]))
            big = int(nb == 0 and live[s] >= 1 - 1e-9); w = who.get(s); ante = int(sum(dead.values()) > 1e-9)
            if len(shoved) == 0: t, c = 0, ante * 8 * nD + (max(1, min(8, nb)) - 1) * nD + bucket(depth, DEPTH); pl = (0, nb, depth)
            elif len(shoved) == 1: t, c = 1, ante * 10 * nS + (group(behind_first) * nS + bucket(size, SIZE)) * 2 + big; pl = (1, behind_first, size, big)
            else: t, c = 2, ante * 2 * nS + bucket(size, SIZE) * 2 + big; pl = (2, 0, size, big)
            node = None
            if w and origin in ('horse_policy', 'player') and rest:
                inpot = [(*place.get(q, (3, 0, 0, 0)), own[q]) for q in shoved + blind_in if q != s]
                beh = [q for q in order if q in rest and q not in shoved]
                pot = sum(dead.values()) + sum(own[q] if q in shoved or q in blind_in else live[q] for q in own)
                node = (own[s], live[s], pot, ante, behind_first, inpot, [(own[q], live[q], int(i == len(beh) - 1 and live[q] >= 1 - 1e-9)) for i, q in enumerate(beh)])
                rows.append((t, c, w[0], bool(w[1]), IX.get(w[2] or '', -1), a != 'fold', node, h['id'], s))
            if a == 'fold': out.add(s)
            else:
                if not shoved: behind_first = nb
                shoved.append(s); place[s] = pl if len(pl) == 4 else (*pl, 0)
T = np.array([r[0] for r in rows]); C = np.array([r[1] for r in rows]); _, U = np.unique([r[2] for r in rows], return_inverse=True)
HORSE = np.array([r[3] for r in rows]); K = np.array([r[4] for r in rows]); ALLIN = np.array([r[5] for r in rows], float); DEALT = COMBOS / 1326
def rates(mask, key, cells, parent=None, parents=None, prior=6.0):
    rate, dec, players = np.zeros((cells, 169)), np.zeros(cells, int), np.zeros(cells, int)
    for q in range(cells):
        m = mask & (key == q); dec[q] = m.sum()
        if not dec[q]:
            if parents is not None: rate[q] = parents[parent[q]]
            continue
        n = np.bincount(U[m], minlength=U.max() + 1); players[q] = (n > 0).sum(); w = 1 / np.maximum(1, n)[U]; mean = players[q] / dec[q]
        horse = m & HORSE & (K >= 0); num = np.bincount(K[horse], (w * ALLIN)[horse], 169); den = np.bincount(K[horse], w[horse], 169)
        person = m & ~HORSE
        if person.any():
            went = (w * ALLIN)[person].sum(); shown = person & (ALLIN > 0) & (K >= 0); s = np.bincount(K[shown], w[shown], 169)
            if s.sum() > 0: num = num + s * went / s.sum()
            if s.sum() > 0 or went == 0: den = den + w[person].sum() * DEALT
        if parents is None: base, k = np.full(169, min(1, 1.6 * (w * ALLIN)[m].sum() / players[q])), 2 * mean
        else: base, k = parents[parent[q]], prior * mean
        rate[q] = (num + k * base) / (den + k)
    return np.clip(rate, 0, 1), dec, players
first = T == 0; one = T == 1; two = T == 2
F, O, W = 8 * nD, 10 * nS, 2 * nS  # cells without an ante; the same again with one
pf, _, _ = rates(first, C // F * nD + C % nD, 2 * nD); FI = rates(first, C, 2 * F, [q // F * nD + q % nD for q in range(2 * F)], pf)
po, _, _ = rates(one, C // O * W + C % W, 2 * W); A1 = rates(one, C, 2 * O, [q // O * W + q % W for q in range(2 * O)], po)
pt, _, _ = rates(two, C // 2, 2 * nS); A2 = rates(two, C, 2 * W, [q // 2 for q in range(2 * W)], pt)
if '--json' in A: json.dump({'open': FI[0].tolist(), 'ans1': A1[0].tolist(), 'ans2': A2[0].tolist(), 'players': [x[2].tolist() for x in (FI, A1, A2)]}, open(A['--json'], 'w'))
def b64(name, doc, rate):
    s = base64.b64encode(np.round(rate * 250).astype(np.uint8).tobytes()).decode()
    return f'/** {doc} */\nexport const {name}: string = [\n' + ''.join(f"  '{s[i:i + 96]}',\n" for i in range(0, len(s), 96)) + "].join('');\n"
arr = lambda x: '[' + ', '.join(str(int(v)) for v in x) + ']'
people = len({r[2] for r in rows if not r[3]}); horses = len({r[2] for r in rows if r[3]})
with open(A['--out'], 'w') as f:
    f.write(f'''/**
 * GENERATED by server/scripts/holdem-all-in-or-fold-ranges-fit/fit.py (PLO lead-24 worker aof24, 2026-12-22) for
 * holdemAllInOrFoldIsPricedOnMeasuredRanges. Do not edit by hand; refit: all-in-or-fold-ranges (scripts/ops/horse-measured-table-fits.mjs).
 * Source: the read-only pull kind nlh-all-in-or-fold: {len(seen)} hands of {len(events)} No Limit Hold'em All-In-Or-Fold tournaments dealt
 * {span[0]} to {span[1]}; {len(rows)} decisions of {horses} Horses and {people} people, each player once in a cell. A person's class is read only
 * where he showed it (hand_history.showdown, mucked = false).
 *
 * One byte a class (HOLDEM_CLASSES order), 0 to 250 = never to always all in. Every table twice: hands without an ante, then hands with one (an
 * all-in of the same size is answered 2% of the time without and 13% with). FIRST_IN: players behind (1 to 8) x depth. ANSWER_ONE: the first
 * shover's players behind (1, 2, 3, 4 to 5, 6 or more) x the size to match x (anyone else, the big blind). ANSWER_TWO: size x (anyone else,
 * the big blind). Sizes and depths in big blinds; a cell leans on its parent (all seats at that depth or size) with the weight of six decisions.
 */
/** Upper edges of the depth cells, big blinds. */
export const ALL_IN_OR_FOLD_DEPTH_EDGES: readonly number[] = {DEPTH};
/** Upper edges of the cells of the size to match, big blinds. */
export const ALL_IN_OR_FOLD_SIZE_EDGES: readonly number[] = {SIZE};
''')
    f.write(b64('ALL_IN_OR_FOLD_FIRST_IN', 'First in.', FI[0]) + b64('ALL_IN_OR_FOLD_ANSWER_ONE', 'Over one all-in.', A1[0]) + b64('ALL_IN_OR_FOLD_ANSWER_TWO', 'Over two or more.', A2[0]))
    f.write('/** Players behind each cell. */\nexport const ALL_IN_OR_FOLD_CELL_COUNTS: Readonly<Record<\'firstIn\' | \'answerOne\' | \'answerTwo\', readonly number[]>> = {\n' + ''.join(f'  {k}: {arr(x[2])},\n' for k, x in (('firstIn', FI), ('answerOne', A1), ('answerTwo', A2))) + '};\n')
    f.write('/** Decisions behind each cell. */\nexport const ALL_IN_OR_FOLD_CELL_DECISIONS: Readonly<Record<\'firstIn\' | \'answerOne\' | \'answerTwo\', readonly number[]>> = {\n' + ''.join(f'  {k}: {arr(x[1])},\n' for k, x in (('firstIn', FI), ('answerOne', A1), ('answerTwo', A2))) + '};\n')
if '--nodes' in A:
    # the same few real states of every cell for everyone: the first 8 by a hash of the hand and the seat
    import hashlib
    per = collections.defaultdict(list)
    for i, r in enumerate(rows): per[(r[0], r[1])].append((hashlib.md5(f'{r[7]}{r[8]}'.encode()).hexdigest(), i))
    g = lambda x: ('%.3f' % x).rstrip('0').rstrip('.')
    with open(A['--nodes'], 'w') as f:
        for (t, c), l in sorted(per.items()):
            for _, i in sorted(l)[:8]:
                own, bet, pot, ante, fb, inpot, beh = rows[i][6]
                f.write(f"{t},{c}|{g(own)}|{g(bet)}|{g(pot)}|{ante}|{fb}|" + ';'.join(','.join([str(x[0]), g(x[1]), g(x[2]), str(x[3]), g(x[4])]) for x in inpot) + '|' + ';'.join(f'{g(x[0])},{g(x[1])},{x[2]}' for x in beh) + '\n')
print(len(seen), 'hands', len(rows), 'decisions', people, 'people', horses, 'Horses', 'thinnest', int(FI[2].min()), int(A1[2].min()), int(A2[2].min()), file=sys.stderr)
