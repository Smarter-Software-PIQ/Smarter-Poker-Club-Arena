#!/usr/bin/env python3
"""horse-shown-hands-bias.py: how much does pricing a FOLD on the hands bettors SHOWED overstate calling?
(PLO lead-24 worker muckaudit24, 2026-12-22; extended from raisecheck24/src/shownbias.py: river, tournaments, sizes.)

WHY. A shown hand is a bet that was called, or that nobody made fold; the bets a Horse folded to are never shown. A
fold priced against "what this kind of bet showed" is therefore priced against a different set of hands. This measures
the difference where every card is known: Horse bettors, Horse folds, hands without a person.

WHAT. No-limit hold'em, cash and tournament hands of Horses only. For every Horse fold (and call, for reading) facing a
flop, turn or river bet or raise with a hand in the top 30 percent of the board's holdings:
  naive = value of calling with the bettor's range built only from the hands such bettors SHOWED (this bettor left out,
          each bettor weighted n^-0.5), the way a person's bet can be priced;
  true  = the same formula against the bettor's ACTUAL two cards.
  bias  = (naive - true) as a share of the final pot, per cell game|street|kind_size|band (small under 0.7 pot; a raise's
          size is the raise over the pot after calling; band = the folded hand's place), standard error clustered by bettor.
A call is priced as if no more chips went in after it, in both arms.

PEOPLE. A hand with a person in it is dropped before anything else is read (the row's hh flag and its player list), and
no card of a person is selected by --print-sql. Rule: scripts/ops/shown-cards-condition.sql.

USAGE
  horse-shown-hands-bias.py --print-sql cash|tournament YYYY-MM-DD   the read-only SELECT of one UTC-06 day (one JSON row a hand)
  horse-shown-hands-bias.py --out DIR --cash DIR[:DIR...] --tournament DIR[:DIR...]
      each DIR holds h-*.jsonl.gz (rows of --print-sql) and, for rows without their own `own` cards, fh-*.csv.gz
      (hand,user,is_horse=t,...,cards last). Writes DIR/shown-hands-bias.json (schema horse-shown-hands-bias/v1), which
      horse-valuation-gate.py reads, and prints the table. Needs cc and numpy; at most 4 processes, nice 10.
"""
import argparse, collections, glob, gzip, hashlib, json, os, re, subprocess, sys
from concurrent.futures import ThreadPoolExecutor

HERE = os.path.dirname(os.path.abspath(__file__))
RANKS, SUITS = '23456789TJQKA', 'cdhs'
STREETS = 'ftr'
BIG = 0.7
MIN_SHOWN = 40        # a cell with fewer shown bets reads its kind over both sizes
POOL = 1500           # bets per street and type in the density pools
VOLUNTARY = ('fold', 'check', 'call', 'bet', 'raise', 'all_in')

SQL = """select row_to_json(t) from (select h.id, h.has_human hh, h.big_blind bb, h.community_cards board,
 (select jsonb_agg(jsonb_build_array((p->>'seat')::int, p->>'userId', coalesce(pr.is_horse, false))) from jsonb_array_elements(h.players) p
   left join public.profiles pr on pr.id = case when p->>'userId' ~ '^[0-9a-f-]{36}$' then (p->>'userId')::uuid end) pl,
 (select jsonb_agg(jsonb_build_array((a->>'seat')::int, a->>'action', a->'amount', left(a->>'stage', 1)) order by o)
   from jsonb_array_elements(h.actions) with ordinality x(a, o)) act,
 (select jsonb_build_object('seats', a->'publicNode'->'seats', 'ded', a->'publicNode'->'deductions'->'rake')
   from jsonb_array_elements(h.actions) with ordinality x(a, o) where a ? 'publicNode' order by o limit 1) n0,
 (select jsonb_agg(sd->>'user_id') from jsonb_array_elements(case when jsonb_typeof(h.showdown) = 'array' then h.showdown else '[]'::jsonb end) sd
   where sd->>'mucked' = 'false') shown,
 (select jsonb_object_agg(f.user_id, (select string_agg((c->>'rank') || left(c->>'suit', 1), '') from jsonb_array_elements(f.hole_cards) c))
   from public.ca_hand_facts f join public.profiles hp on hp.id = f.user_id and hp.is_horse is true
   where f.hand_id = h.id and jsonb_typeof(f.hole_cards) = 'array') own
 from public.hand_history h where h.has_human is false and h.tournament_id is __MODE__ and h.game_variant = 'nlh'
  and h.created_at >= timestamptz '__DAY__ 06:00+00' and h.created_at < timestamptz '__DAY__ 06:00+00' + interval '1 day'
  and ('x' || substr(md5(h.id::text), 1, 4))::bit(16)::int < 6554) t"""


def sql_for(mode, day):
    if mode not in ('cash', 'tournament') or not re.fullmatch(r'\d{4}-\d\d-\d\d', day):
        raise ValueError('mode is cash or tournament, day is YYYY-MM-DD')
    return SQL.replace('__MODE__', 'null' if mode == 'cash' else 'not null').replace('__DAY__', day)


def board_card(x):
    m = re.match(r'(10|[2-9TJQKA])(\w)', x)
    return RANKS.index(m[1].replace('10', 'T')) * 4 + SUITS.index(m[2].lower())


def hole(x):
    if not x: return None
    x = x.replace('10', 'T')
    return [RANKS.index(x[i]) * 4 + SUITS.index(x[i + 1].lower()) for i in (0, 2)] if len(x) == 4 else None


def combo(c):
    i, j = sorted(c)
    return j * (j - 1) // 2 + i


def has_person(h):
    """True unless the row says no person is in the hand AND every listed player is a Horse."""
    return h.get('hh') is not False or any(p[2] is not True for p in h.get('pl') or [[0, '', None]])


def wager_type(raises, target, current, committed, pot):
    if raises: return 'raise_big' if (target - current) / max(pot + current - committed, 1e-9) >= BIG else 'raise_small'
    return 'bet_big' if (target - committed) / max(pot, 1e-9) >= BIG else 'bet_small'


def decisions(h, cards, game='cash'):
    """('B', bet) for every postflop bet or raise of a Horse, ('R', response) for every fold / call / raise facing one."""
    if has_person(h) or any(str(a[1]).startswith('bomb') for a in h['act'] or []): return
    n0 = h.get('n0') or {}
    if not n0.get('seats'): return
    player = {p[0]: p[1] for p in h['pl']}; bb = float(h['bb'])
    stack = {s[0]: float(s[1]) + float(s[3]) for s in n0['seats']}
    if any(x not in player for x in stack): return
    total = {s[0]: float(s[3]) for s in n0['seats']}; committed = {s[0]: float(s[2]) for s in n0['seats']}
    board = [board_card(c) for c in h.get('board') or []]
    shown = set(h['shown'] or []) if 'shown' in h else set((h.get('hole') or {}).keys())
    own = h.get('own') or {}
    card_of = lambda u: hole(own.get(u)) if own else cards.get((h['id'], u))
    folded = set(); rake = n0.get('ded') or {}
    for si, s in enumerate('p' + STREETS):
        if s != 'p': committed = {x: 0. for x in stack}
        current = max(committed.values()); raises = 0; aggressor = None
        for a in h['act']:
            x, act, amount = a[0], a[1], float(a[2] or 0)
            if a[3] != s or x not in stack or act not in VOLUNTARY: continue
            pot = sum(total.values()); left = stack[x] - total[x]; to_call = min(max(0, current - committed[x]), left); target = None
            if act in ('bet', 'raise'): target = max(amount, committed[x])
            if act == 'all_in': target = committed[x] + left
            kind = {'fold': 'fold', 'check': 'check', 'call': 'call'}.get(act) or ('raise' if target > current + 1e-9 else 'call')
            u = player[x]
            if s != 'p' and len(board) >= si + 2:
                base = dict(id=h['id'], game=game, st=s, uid=u, cards=card_of(u), board=board[:si + 2], act=kind, shown=u in shown)
                if kind == 'raise': yield 'B', dict(base, t=wager_type(raises, target, current, committed[x], pot))
                if aggressor and to_call > 0:
                    excess = max(0, current - committed[x] - to_call); cap = rake.get('cap', 0) or 0
                    for n, c in rake.get('playerCountCaps') or []:
                        if n == min(len(stack), 4): cap = c
                    final = (pot - excess + to_call) / bb; au = player[aggressor[0]]
                    yield 'R', dict(base, t=aggressor[1], C=to_call / bb, F=final, u=au, vc=card_of(au),
                                    rk=min((rake.get('percent', 0) or 0) / 100 * final, cap / bb))
            if kind == 'fold': folded.add(x)
            elif kind == 'call':
                add = min(to_call if act == 'all_in' else amount, left); total[x] += add; committed[x] += add
            elif kind == 'raise':
                aggressor = (x, wager_type(raises, target, current, committed[x], pot) if s != 'p' else 'raise_big')
                raises += 1; current = target; total[x] += target - committed[x]; committed[x] = target
        if len(stack) - len(folded) < 2: break


def clustered(values, keys):
    n = len(values)
    if n < 2: return (values[0] if n else None), None
    m = sum(values) / n; g = collections.defaultdict(float)
    for x, u in zip(values, keys): g[u] += x - m
    return m, (sum(x * x for x in g.values()) * len(g) / max(1, len(g) - 1)) ** .5 / n


def read(dirs, game):
    seen = set(); people = 0
    for d in dirs:
        cards = {}
        for f in glob.glob(d + '/fh-*.csv.gz'):
            for line in gzip.open(f, 'rt'):
                p = line.rstrip('\n').split(',')
                if len(p) >= 12 and p[2] == 't' and p[-1]: cards[p[0], p[1]] = hole(p[-1])
        for f in sorted(glob.glob(d + '/h-*.jsonl.gz')):
            for line in gzip.open(f, 'rt'):
                h = json.loads(line)
                if h['id'] in seen: continue
                seen.add(h['id'])
                if has_person(h): people += 1; continue
                yield from decisions(h, cards, game)
    print(f'{game}: hands {len(seen)}, dropped for a person in the hand {people}', flush=True)


def measure(out, sources):
    import numpy as np
    exe = os.path.join(out, 'ev')
    subprocess.check_call(['cc', '-O2', '-o', exe, os.path.join(HERE, 'horse-shown-hands-bias.c')])
    edges, nb = [.5, .7, .85, .93, .975], 7

    def one(a):
        items, hero = a
        s = '\n'.join(' '.join(map(str, [len(d['board'])] + d['board'] + [0] * (5 - len(d['board'])) + (d['cards'] if hero else [-1, -1]))) for d in items) + '\n'
        r = subprocess.run(['nice', '-n', '10', exe], input=s.encode(), capture_output=True, check=True).stdout
        return np.frombuffer(r, 'f4').reshape(len(items), 3, 1326)

    def run(items, hero):
        with ThreadPoolExecutor(4) as e: return np.concatenate(list(e.map(one, [(items[i:i + 50], hero) for i in range(0, len(items), 50)])))

    bins = lambda a, b: np.where((a < .7) & (b - a > .2), 6, np.digitize(a, edges))
    done = []
    for game, dirs in sources.items():
        bets, resp = [], []
        for k, d in read(dirs, game): (bets if k == 'B' else resp).append(d)
        bets = [d for d in bets if d['cards']]
        resp = [d for d in resp if d['cards'] and d['vc'] and d['act'] in ('fold', 'call')]
        rng = np.random.default_rng(7); pool = []
        for st in STREETS:
            for t in ('raise_big', 'raise_small', 'bet_big', 'bet_small'):
                x = [b for b in bets if b['st'] == st and b['t'] == t]; rng.shuffle(x); pool += x[:POOL]
        print(f'{game}: bets {len(bets)}, responses {len(resp)}, pool {len(pool)}', flush=True)
        for i in range(0, len(pool), 2000):
            q = pool[i:i + 2000]
            for d, z in zip(q, run(q, False)):
                j = combo(d['cards']); d['b'] = int(bins(z[0][j], z[1][j])); ok = z[0] >= 0
                d['sh'] = np.bincount(bins(z[0][ok], z[1][ok]), minlength=nb) / ok.sum()
        memo = {}

        def density(st, t, uid):
            if (st, t, uid) not in memo:
                cell = [b for b in pool if b['st'] == st and b['t'] == t and b['shown'] and b['uid'] != uid]
                if len(cell) < MIN_SHOWN: cell = [b for b in pool if b['st'] == st and b['t'].split('_')[0] == t.split('_')[0] and b['shown'] and b['uid'] != uid]
                if not cell: memo[st, t, uid] = None
                else:
                    n = collections.Counter(b['uid'] for b in cell); w = np.array([n[b['uid']] ** -.5 for b in cell]); base = np.mean([b['sh'] for b in cell], 0)
                    c = np.bincount([b['b'] for b in cell], weights=w, minlength=nb); memo[st, t, uid] = (c + 2 * base) / (c.sum() + 2) / np.maximum(base, 1e-9)
            return memo[st, t, uid]

        for i in range(0, len(resp), 2000):
            q = resp[i:i + 2000]
            for d, z in zip(q, run(q, True)):
                s1 = float(z[0][combo(d['cards'])])
                if s1 < .7: continue
                r = density(d['st'], d['t'], d['u'])
                if r is None: continue
                ok = (z[0] >= 0) & (z[2] >= 0); w = r[bins(z[0][ok], z[1][ok])]
                naive, true = float((w * z[2][ok]).sum() / w.sum()), float(z[2][combo(d['vc'])])
                if true < 0: continue
                net = d['F'] - d['rk']
                done.append(dict(game=game, st=d['st'], t=d['t'], act=d['act'], u=d['u'], top15=s1 >= .85, share=(naive - true) * net / d['F'], naive=naive * net - d['C'], true=true * net - d['C']))
            print(game, i, len(done), flush=True)
    return done


def report(done, sources):
    """Cells game|street|type|band|act; band = the folder's hand on this board: top15, 15-30 (percent), all. A strong hand's
    fold is overstated more than a middling one's, so a valuation names the band it prices."""
    cells = {}
    for game in sources:
        for st in STREETS:
            for t in ('bet_small', 'bet_big', 'raise_small', 'raise_big'):
                for act in ('fold', 'call'):
                    for band in ('top15', '15-30', 'all'):
                        x = [d for d in done if (d['game'], d['st'], d['t'], d['act']) == (game, st, t, act) and (band == 'all' or d['top15'] == (band == 'top15'))]
                        u = [d['u'] for d in x]; m, se = clustered([d['share'] for d in x], u)
                        naive, true = (clustered([d[k] for d in x], u)[0] for k in ('naive', 'true'))
                        cells[f'{game}|{st}|{t}|{band}|{act}'] = dict(n=len(x), bettors=len(set(u)), bias=m, se=se, naiveBb=naive, trueBb=true)
                        if len(x) > 1: print(f"{game:10s} {st} {t:11s} {band:5s} {act:4s} n {len(x):5d} bettors {len(set(u)):4d} | naive {naive:+7.2f} bb true {true:+7.2f} bb | bias/pot {m:+.3f} +/- {se:.3f}")
    return cells


def main(argv=None):
    a = argparse.ArgumentParser(); a.add_argument('--print-sql', nargs=2); a.add_argument('--out'); a.add_argument('--cash'); a.add_argument('--tournament')
    o = a.parse_args(argv)
    if o.print_sql: print(sql_for(*o.print_sql)); return 0
    sources = {g: v.split(':') for g, v in (('cash', o.cash), ('tournament', o.tournament)) if v}
    if not o.out or not sources: print(__doc__); return 64
    os.makedirs(o.out, exist_ok=True)
    cells = report(measure(o.out, sources), sources)
    sha = lambda p: hashlib.sha256(open(os.path.join(HERE, p), 'rb').read()).hexdigest()
    json.dump(dict(schema='horse-shown-hands-bias/v1', tool={p: sha(p) for p in ('horse-shown-hands-bias.py', 'horse-shown-hands-bias.c')}, cells=cells),
              open(os.path.join(o.out, 'shown-hands-bias.json'), 'w'), indent=1)
    return 0


if __name__ == '__main__': sys.exit(main())
