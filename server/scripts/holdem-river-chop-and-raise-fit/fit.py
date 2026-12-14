#!/usr/bin/env python3
"""Fit of HorseHoldemRiverChopAndRaiseTables.json (holdemRiverChopBetAndRaiseCallArePriced, default OFF).

Two measurements on no-limit hold'em hands with a person, one board, no bomb pot, created before the grade window:

RAISES: people's SHOWN river raises (the second or later river wager, by a person): where the raiser's holding stood
among every two-card holding the board leaves (share beaten, ties half), by the six regions of the river bet prior.
Each player is counted once (his raises of a cell are averaged into one distribution); a cell in which one player made
over MAX_PLAYER_SHARE of the raises is refused (share null). The engine reads a cell only when it holds at least
MIN_PLAYERS distinct players. Cells: <line>|<size>, <line>|all, all|all; line xr = the raiser had checked the river,
r = he had not; size bg = the raise's increment is 0.7 pots or more of the pot after a call, sm = less.

TIES: how a person plays a holding that TIES the bettor, facing the first river wager heads-up:
  continuation (call / raise) of a tying holding: both hands shown at the showdown and equal;
  fold of a tying holding: spots where the bettor is a Horse whose own hand beats no holding the person can have (its
  cards are the Horse's own record, ca_hand_facts); then every holding of the person ties or beats it, and a folded
  holding is counted as a tying one (a better holding folding is counted as a tie: the fold read is an upper bound).
  Each player counted once (per-player rates averaged), a player over MAX_PLAYER_SHARE of the spots refused the cell.

Input: directories of gzip JSON-lines hand rows (read-only export: id, created_at, tournament_id, community_cards,
community_cards2, bomb_pot, rit_boards, players, actions with publicNode, hole_cards (cards revealed at showdown only),
showdown, horse map) and optionally --facts <json: {hand_id: {user_id: cards}}> holding the HORSES' own cards only.
Only cards revealed at the showdown are read for people. Prints counts only; writes the table.

  python3 fit.py --to 2026-12-14T06:00:00Z --out <table.json> [--facts f.json] [--candidates c.txt] <dir> [<dir> ...]
"""
import sys, gzip, json, glob, os, re, itertools, collections, argparse

MIN_PLAYERS = 30
MAX_PLAYER_SHARE = 0.3
REGION_FROM = [0.95, 0.9, 0.8, 0.7, 0.5, 0.0]
BIG_FROM = 0.7
RANKS = {r: i for i, r in enumerate('23456789TJQKA', 2)}


def card(s):
    if isinstance(s, dict):
        r, su = str(s['rank']), str(s['suit'])
    else:
        m = re.match(r'^(10|[2-9TJQKA])([a-z]+)$', str(s))
        if not m:
            return None
        r, su = m.group(1), m.group(2)
    r = 'T' if r == '10' else r
    return (RANKS[r], su[0]) if r in RANKS else None


def score5(cs):
    rs = sorted((c[0] for c in cs), reverse=True)
    flush = len({c[1] for c in cs}) == 1
    cnt = collections.Counter(rs)
    groups = sorted(cnt.items(), key=lambda kv: (-kv[1], -kv[0]))
    uniq = sorted(set(rs), reverse=True)
    straight = 0
    if len(uniq) == 5:
        if uniq[0] - uniq[4] == 4:
            straight = uniq[0]
        elif uniq == [14, 5, 4, 3, 2]:
            straight = 5
    order = [g[0] for g in groups]
    shape = [g[1] for g in groups]
    if straight and flush:
        return (8, straight)
    if shape == [4, 1]:
        return (7, *order)
    if shape == [3, 2]:
        return (6, *order)
    if flush:
        return (5, *rs)
    if straight:
        return (4, straight)
    if shape == [3, 1, 1]:
        return (3, *order)
    if shape == [2, 2, 1]:
        return (2, *order)
    if shape == [2, 1, 1, 1]:
        return (1, *order)
    return (0, *rs)


def score7(cs):
    return max(score5(c) for c in itertools.combinations(cs, 5))


def region_of(hole, board):
    dead = set(hole) | set(board)
    deck = [(r, s) for r in range(2, 15) for s in 'cdhs' if (r, s) not in set(board)]
    mine = score7(list(hole) + list(board))
    below = ties = n = 0
    for a, b in itertools.combinations(deck, 2):
        if a in hole or b in hole:
            # the raiser's own cards are not among the holdings he is compared with
            if a in hole and b in hole:
                continue
            continue
        v = score7([a, b] + list(board))
        n += 1
        if v < mine:
            below += 1
        elif v == mine:
            ties += 1
    p = (below + ties / 2) / max(1, n)
    for i, f in enumerate(REGION_FROM):
        if p >= f:
            return i
    return len(REGION_FROM) - 1


def wager_word(a, pn):
    act = a.get('action')
    if act in ('bet', 'raise'):
        return True
    if act == 'all_in':
        row = next((s for s in pn['seats'] if s[0] == a.get('seat')), None)
        reach = row[1] + row[2] if row else float('inf')
        amount = float(a.get('amount') or 0)
        if pn['toCall'] > 0 and (reach <= pn['currentBet'] + 1e-9 or amount <= pn['currentBet'] + 1e-9):
            return False
        return True
    return False


def F_STRONG(board):
    return score5(list(board))[0] >= 4


def beats_any(hole, board):
    """True when the hand beats at least one two-card holding the board and its own cards leave."""
    mine = score7(list(hole) + list(board))
    if mine == score5(list(board)):
        return False
    dead = set(hole) | set(board)
    deck = [(r, s) for r in range(2, 15) for s in 'cdhs' if (r, s) not in dead]
    for a, b in itertools.combinations(deck, 2):
        if score7([a, b] + list(board)) < mine:
            return True
    return False


def once(per):
    """Each player counted once: per-player shares averaged; (players, n, maxShare, shares|None)."""
    n = sum(sum(v) for v in per.values())
    if not n:
        return 0, 0, 0.0, None
    mx = max(sum(v) for v in per.values()) / n
    k = len(per[next(iter(per))])
    share = [0.0] * k
    for v in per.values():
        t = sum(v)
        for i in range(k):
            share[i] += v[i] / t / len(per)
    return len(per), n, mx, share


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--from', dest='t0', default='2026-10-15T06:00:00Z')
    ap.add_argument('--to', dest='t1', required=True)
    ap.add_argument('--out', required=True)
    ap.add_argument('--facts', default=None)
    ap.add_argument('--candidates', default=None, help='write the hand ids whose Horse bettor cards are needed')
    ap.add_argument('dirs', nargs='+')
    o = ap.parse_args()
    norm = lambda t: str(t).replace('T', ' ').replace('Z', '')[:19]
    t0, t1 = norm(o.t0), norm(o.t1)
    facts = json.load(open(o.facts)) if o.facts else {}
    seen = set()
    st = collections.Counter()
    cells = collections.defaultdict(lambda: collections.defaultdict(lambda: [0] * 6))
    # tie play: player -> [fold, call, raise] of a tying holding; cont = shown tying continuations only
    tie_fold = collections.defaultdict(lambda: [0, 0, 0, 0])  # horse chop-only bettor: fold, tie-cont, better-cont, unknown-cont
    tie_cont = collections.defaultdict(lambda: [0, 0])  # shown tie vs the bettor: call, raise
    s_fold = collections.defaultdict(lambda: [0, 0])  # board straight or better: fold, shown board-playing continuation
    cand = set()
    for d in o.dirs:
        for p in sorted(glob.glob(os.path.join(d, '*.jsonl.gz'))):
            for line in gzip.open(p, 'rt'):
                h = json.loads(line)
                if h['id'] in seen:
                    continue
                seen.add(h['id'])
                ca = norm(h['created_at'])
                if not (t0 <= ca < t1):
                    continue
                st['hands'] += 1
                if h.get('bomb_pot') or h.get('community_cards2') or h.get('rit_boards'):
                    continue
                board = [card(c) for c in (h.get('community_cards') or [])]
                if len(board) != 5 or None in board:
                    continue
                trn = bool(h.get('tournament_id'))
                st['river_boards_trn' if trn else 'river_boards_cash'] += 1
                horse_map = h.get('horse') or {}
                acts = h.get('actions') or []
                horse_ids = {u for u, v in horse_map.items() if v} | {
                    a.get('userId') for a in acts if str(a.get('origin', '')).startswith('horse')}
                river = [a for a in acts if a.get('stage') == 'river' and a.get('publicNode')]
                sd = h.get('showdown') if isinstance(h.get('showdown'), list) else []
                shown = {e.get('user_id') or e.get('userId') for e in sd if e and e.get('mucked') is not True}
                hc = h.get('hole_cards') if isinstance(h.get('hole_cards'), dict) else {}

                def shown_hole(uid):
                    if uid not in shown or not hc.get(uid):
                        return None
                    hole = [card(c) for c in hc[uid]]
                    return tuple(hole) if len(hole) == 2 and None not in hole else None

                wagers = 0
                checked = set()
                first = None  # (bettor uid, bettor seat)
                for a in river:
                    pn = a['publicNode']
                    uid = a.get('userId')
                    live = [s for s in pn['seats'] if not (int(s[6]) & 1)]
                    if wagers == 1 and first and len(live) == 2 and a.get('seat') != first[1] and uid not in horse_ids \
                            and a.get('action') in ('fold', 'call', 'raise', 'all_in'):
                        # a person facing the first river wager heads-up
                        resp = 'fold' if a['action'] == 'fold' else ('call' if not wager_word(a, pn) else 'raise')
                        bh = shown_hole(first[0])
                        mh = shown_hole(uid)
                        if F_STRONG(board):
                            # a board that is itself a straight or better: a holding that beats it (a higher straight,
                            # a flush, a full house...) does not fold to one bet, so a fold here is a holding that plays
                            # the board; a shown continuation is counted when it plays the board
                            if resp == 'fold':
                                s_fold[uid][0] += 1
                            elif mh and score7(list(mh) + board) == score5(board):
                                s_fold[uid][1] += 1
                        if bh and mh and resp != 'fold':
                            if score7(list(bh) + board) == score7(list(mh) + board):
                                tie_cont[uid][0 if resp == 'call' else 1] += 1
                                st[f'tie_shown_{resp}_{"trn" if trn else "cash"}'] += 1
                        if first[0] in horse_ids:
                            cand.add(h['id'])
                            fc = (facts.get(h['id']) or {}).get(first[0])
                            if fc:
                                hh = [card(c) for c in (fc if isinstance(fc, list) else re.findall(r'(?:10|[2-9TJQKA])[cdhs]', str(fc)))]
                                if len(hh) == 2 and None not in hh and not beats_any(tuple(hh), tuple(board)):
                                    st['horse_chop_only_bet_faced_by_person'] += 1
                                    if resp == 'fold':
                                        tie_fold[uid][0] += 1
                                    elif mh:
                                        same = score7(list(mh) + board) == score7(list(hh) + board)
                                        tie_fold[uid][1 if same else 2] += 1
                                    else:
                                        tie_fold[uid][3] += 1
                    if a.get('action') == 'check':
                        checked.add(a.get('seat'))
                        continue
                    if not wager_word(a, pn):
                        continue
                    wagers += 1
                    if wagers == 1:
                        first = (uid, a.get('seat'))
                        continue
                    st['river_raises'] += 1
                    if uid in horse_ids:
                        st['river_raises_by_horse'] += 1
                        continue
                    st['river_raises_by_person'] += 1
                    hole = shown_hole(uid)
                    if not hole:
                        st['person_raise_not_shown'] += 1
                        continue
                    me = next(s for s in live if s[0] == a.get('seat'))
                    others = [s for s in live if s[0] != a.get('seat')]
                    opp = max(others, key=lambda s: s[2]) if others else None
                    if opp is None:
                        continue
                    to = min(float(a.get('amount') or 0), me[1] + me[2])
                    add = to - me[2]
                    owed = to - opp[2]
                    to_call = min(owed, opp[1])
                    winnable = float(pn['pot']) + add - (owed - to_call)
                    if not (to_call > 0 and winnable > to_call):
                        st['person_raise_unpriceable'] += 1
                        continue
                    size = 'bg' if to_call / (winnable - to_call) >= BIG_FROM else 'sm'
                    line_ = 'xr' if a.get('seat') in checked else 'r'
                    g = region_of(hole, tuple(board))
                    hu = len(live) == 2
                    st[f'person_raise_shown_{"hu" if hu else "multi"}_{"trn" if trn else "cash"}'] += 1
                    for key in (f'{line_}|{size}', f'{line_}|all', 'all|all'):
                        cells[key][uid][g] += 1
    if o.candidates:
        open(o.candidates, 'w').write('\n'.join(sorted(cand)) + '\n')
    out_cells = {}
    for key in sorted(cells):
        players, raises, mx, share = once(cells[key])
        ok = mx <= MAX_PLAYER_SHARE + 1e-12
        out_cells[key] = dict(players=players, raises=raises, maxShare=round(mx, 4),
                              share=[round(x, 6) for x in share] if ok and share else None)
    # 1) the fold of a holding that plays the board, on boards that are themselves a straight or better (heads-up)
    sp, sn, smx, ssh = once(s_fold) if s_fold else (0, 0, 0.0, None)
    s_pooled = sum(v[0] for v in s_fold.values()) / max(1, sn)
    s_ok = bool(ssh) and smx <= MAX_PLAYER_SHARE + 1e-12
    # 2) the raise of a continuing holding that ties the bettor (both shown)
    cp, cn, cmx, csh = once(tie_cont) if tie_cont else (0, 0, 0.0, None)
    c_pooled = sum(v[1] for v in tie_cont.values()) / max(1, cn)
    c_ok = bool(csh) and cmx <= MAX_PLAYER_SHARE + 1e-12
    raise_c = csh[1] if c_ok else 0.0
    # the engine reads fold/raise: a refused cell falls to a tying holding's dominant reply (a call returns half the
    # pot), i.e. fold 0; the simulated opponents read simFold/raiseOfContinue (the point estimate of actual play)
    fold = ssh[0] if s_ok else 0.0
    # 3) reported only: Horse bettors whose hand beats no holding, a person answering (a fold counted as a tie)
    per = {}
    for u, (f, tc, bc, uc) in tie_fold.items():
        known = tc + bc
        tie_u = uc * (tc / known) if known else uc
        if f + tc + tie_u > 0:
            per[u] = [f, tc + tie_u]
    fp, fn, fmx, fsh = once(per) if per else (0, 0, 0.0, None)
    tie = {'fold': round(fold, 4), 'raise': round((1 - fold) * raise_c, 4), **dict(
        foldCell=dict(players=sp, n=sn, maxShare=round(smx, 4), refused=not s_ok, onceFold=round(ssh[0], 4) if ssh else None,
                      pooledFold=round(s_pooled, 4)),
        simFold=round(s_pooled, 4), raiseOfContinue=round(raise_c, 4),
        continueCell=dict(players=cp, n=cn, maxShare=round(cmx, 4), refused=not c_ok, pooledRaise=round(c_pooled, 4)),
        horseChopOnlyBets=dict(players=fp, n=round(fn, 1), maxShare=round(fmx, 4),
                               foldUpperBound=round(fsh[0], 4) if fsh else None))}
    table = dict(
        version=f'nlh-river-chop-and-raise-people-once-{t0[:10]}-{t1[:10]}',
        note='people-only SHOWN river raises in NLH (cash and tournament, any table size at the raise), each player '
             f'counted once, a cell with one player over {MAX_PLAYER_SHARE:.0%} of its raises refused (share null); the '
             f'engine reads a cell only from {MIN_PLAYERS} distinct players; regions [nut, strong, good, upper middle, '
             'lower middle, bottom] by the share of holdings beaten (ties half). tie: how a person plays a holding '
             'that ties the bettor facing the first river wager heads-up; fold measured on boards that are a straight '
             'or better (a refused cell reads 0: a call returns half the pot); raise of a continuing tie from shown '
             'ties; each player once',
        source=dict(script='server/scripts/holdem-river-chop-and-raise-fit/fit.py', frm=o.t0, to=o.t1, counts=dict(st)),
        regions={'from': REGION_FROM, 'top': 3},
        minPlayers=MIN_PLAYERS, maxPlayerShare=MAX_PLAYER_SHARE, bigFrom=BIG_FROM, cells=out_cells, tie=tie)
    json.dump(table, open(o.out, 'w'), indent=2)
    open(o.out, 'a').write('\n')
    print(json.dumps(dict(st), indent=1))
    for k, c in out_cells.items():
        print(k, c)
    print('tie', tie)


if __name__ == '__main__':
    main()
