#!/usr/bin/env python3
"""Fit of HorseHoldemRiverRaisePeopleTables.json (holdemRiverRaiseIsPricedWithTies, default OFF).

People's SHOWN river raises in no-limit hold'em cash, heads-up at the raise, one board, no bomb pot: where the raiser's
holding stood among every two-card holding the board leaves (the share it beats, ties half), by the six regions of the
river bet prior. Each player is counted once (his raises of a cell are averaged into one distribution); a cell fewer
than MIN_PLAYERS players hold, or in which one player made over MAX_PLAYER_SHARE of the raises, is refused (share null).
Cells: <line>|<size>, <line>|all, all|all; line xr = the raiser had checked the river, r = he had not; size bg = the
raise's increment is 0.7 pots or more of the pot after a call, sm = less.

Input: directories of gzip JSON-lines hand rows (read-only export of hand_history: id, created_at, tournament_id,
game_variant, community_cards, community_cards2, bomb_pot, actions with publicNode, hole_cards, showdown). Only cards
REVEALED at the showdown are read (hole_cards of the showdown list's non-mucked entries); a raise by a Horse (action
origin horse*) never enters a cell. Prints counts only; writes the table.

  python3 fit.py --from 2026-10-15T06:00:00Z --to 2026-11-20T06:00:00Z --out <table.json> <dir> [<dir> ...]
"""
import sys, gzip, json, glob, os, re, itertools, collections, argparse, hashlib

REGION_FROM = [0.95, 0.9, 0.8, 0.7, 0.5, 0.0]
MIN_PLAYERS = 4
MAX_PLAYER_SHARE = 0.3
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


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--from', dest='t0', required=True)
    ap.add_argument('--to', dest='t1', required=True)
    ap.add_argument('--out', required=True)
    ap.add_argument('dirs', nargs='+')
    o = ap.parse_args()
    norm = lambda t: t.replace('T', ' ').replace('Z', '')[:19]
    t0, t1 = norm(o.t0), norm(o.t1)
    seen = set()
    st = collections.Counter()
    # cell -> player -> [counts by region]
    cells = collections.defaultdict(lambda: collections.defaultdict(lambda: [0] * 6))
    for d in o.dirs:
        for p in sorted(glob.glob(os.path.join(d, '*.jsonl.gz'))):
            for line in gzip.open(p, 'rt'):
                h = json.loads(line)
                if h['id'] in seen:
                    continue
                seen.add(h['id'])
                ca = norm(str(h['created_at']))
                if not (t0 <= ca < t1) or h.get('game_variant') != 'nlh':
                    continue
                st['hands'] += 1
                if h.get('tournament_id') or h.get('bomb_pot') or h.get('community_cards2') or h.get('rit_boards'):
                    continue
                board = [card(c) for c in (h.get('community_cards') or [])]
                if len(board) != 5 or None in board:
                    continue
                st['cash_river_boards'] += 1
                river = [a for a in (h.get('actions') or []) if a.get('stage') == 'river' and a.get('publicNode')]
                wagers = 0
                checked = set()
                sd = h.get('showdown') if isinstance(h.get('showdown'), list) else []
                shown = {e.get('user_id') or e.get('userId') for e in sd if e and e.get('mucked') is not True}
                hc = h.get('hole_cards') if isinstance(h.get('hole_cards'), dict) else {}
                for a in river:
                    pn = a['publicNode']
                    if a.get('action') == 'check':
                        checked.add(a.get('seat'))
                        continue
                    if not wager_word(a, pn):
                        continue
                    wagers += 1
                    if wagers < 2:
                        continue
                    st['river_raises'] += 1
                    if str(a.get('origin', '')).startswith('horse'):
                        st['river_raises_by_horse'] += 1
                        continue
                    st['river_raises_by_person'] += 1
                    live = [s for s in pn['seats'] if not (int(s[6]) & 1)]
                    if len(live) != 2:
                        st['person_raise_not_heads_up'] += 1
                        continue
                    uid = a.get('userId')
                    if uid not in shown or not hc.get(uid):
                        st['person_raise_not_shown'] += 1
                        continue
                    hole = [card(c) for c in hc[uid]]
                    if len(hole) != 2 or None in hole:
                        continue
                    me = next(s for s in live if s[0] == a.get('seat'))
                    opp = next(s for s in live if s[0] != a.get('seat'))
                    to = min(float(a.get('amount') or 0), me[1] + me[2])
                    add = to - me[2]
                    owed = to - opp[2]
                    to_call = min(owed, opp[1])
                    winnable = float(pn['pot']) + add - (owed - to_call)
                    if not (to_call > 0 and winnable > to_call):
                        st['person_raise_unpriceable'] += 1
                        continue
                    dd = winnable - to_call
                    size = 'bg' if to_call / dd >= BIG_FROM else 'sm'
                    line_ = 'xr' if a.get('seat') in checked else 'r'
                    g = region_of(tuple(hole), tuple(board))
                    st['person_raise_shown_heads_up'] += 1
                    for key in (f'{line_}|{size}', f'{line_}|all', 'all|all'):
                        cells[key][uid][g] += 1
    out_cells = {}
    for key in sorted(cells):
        per = cells[key]
        raises = sum(sum(v) for v in per.values())
        mx = max(sum(v) for v in per.values()) / raises
        ok = len(per) >= MIN_PLAYERS and mx <= MAX_PLAYER_SHARE + 1e-12
        share = None
        if ok:
            share = [0.0] * 6
            for v in per.values():
                t = sum(v)
                for i in range(6):
                    share[i] += v[i] / t / len(per)
            share = [round(x, 6) for x in share]
        out_cells[key] = dict(players=len(per), raises=raises, maxShare=round(mx, 4), share=share)
    table = dict(
        version=f'nlh-cash-river-raise-people-once-{t0[:10]}-{t1[:10]}',
        note='people-only SHOWN river raises, NLH cash, heads-up at the raise; each player counted once; a cell under '
             f'{MIN_PLAYERS} players or with one player over {MAX_PLAYER_SHARE:.0%} of its raises is refused (share null); '
             'regions [nut, strong, good, upper middle, lower middle, bottom] by the share of holdings beaten (ties half)',
        source=dict(script='server/scripts/holdem-river-raise-people-fit/fit.py', frm=o.t0, to=o.t1, counts=dict(st)),
        regions={'from': REGION_FROM, 'top': 3},
        minPlayers=MIN_PLAYERS, maxPlayerShare=MAX_PLAYER_SHARE, bigFrom=BIG_FROM, cells=out_cells)
    json.dump(table, open(o.out, 'w'), indent=2)
    open(o.out, 'a').write('\n')
    print(json.dumps(dict(st), indent=1))
    for k, c in out_cells.items():
        print(k, c)


if __name__ == '__main__':
    main()
