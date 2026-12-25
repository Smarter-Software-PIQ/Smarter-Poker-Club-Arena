#!/usr/bin/env python3
"""holdemreads20: parse NLH cash people hands (lane exports) into per-player event streams.
Read-only on local files. Output: pickled dict of lists. No outcome values are used for any fit except realization (F6).
Definitions mirror the engine's:
  freq events  {f,t}.{stab,lead}.hu : first wager on an unopened street with 2 live players (stab: someone checked
               before him on the street; lead: he is first to act), hit = bet/all-in (HUD OpponentHudProfile).
  vs events    vs.{f,t}.{stab,lead}.{sm,bg}: each of his flop/turn first wagers when he SHOWED at a showdown,
               hit = final made hand >= straight (HUD STRONG_MIN = 4).
  bc  events   ExploitCounters betCheckedTo per table-size scope (hu = 2 dealt, short = 3-5, full = 6+): every
               unopened postflop action that is not a fold, hit = aggressive.
  bets         heads-up flop/turn FIRST bets with size cell, line (b/c/x from the previous street), pot type, and
               the bettor's hand class on that street's board: region (shown), 4 (mucked at showdown), 5 (gave up:
               called, later folded), None (uncalled or raised: hidden, not counted).
"""
import gzip, json, glob, sys, os, pickle, datetime, collections
sys.path.insert(0, '/Volumes/SmarterWork/agent-work/extreme-capacity/plo-lead16-01BNteGa/nlh7-cash/src')
from ev7 import ev, parse as cparse, board_card

L = '/Volumes/SmarterWork/agent-work/extreme-capacity/plo-lead16-01BNteGa/'
REGION_FROM = [0.95, 0.9, 0.8, 0.7, 0.5, 0]


def size_cell(r):
    return 'a<40' if r < 0.4 else 'b40-70' if r < 0.7 else 'c70-110' if r <= 1.1 else 'd>110'


def beats_share(hole, board):
    dead = set(hole) | set(board)
    mine = ev(list(hole) + list(board))
    w = t = n = 0
    for a in range(52):
        if a in dead: continue
        for b in range(a + 1, 52):
            if b in dead: continue
            v = ev([a, b] + list(board))
            n += 1
            if mine > v: w += 1
            elif mine == v: t += 1
    return (w + 0.5 * t) / n


def region(p):
    for i, f in enumerate(REGION_FROM):
        if p >= f: return i
    return 5


def ts(s):
    return datetime.datetime.fromisoformat(s.replace('Z', '+00:00')).timestamp()


def hands():
    seen = set()
    files = sorted(glob.glob(L + 'holdem-cash-audit/data/p-*.jsonl.gz')) + sorted(glob.glob(L + 'nlh7-cash/data/p-*.jsonl.gz'))
    for extra in filter(None, os.environ.get('HR20_EXTRA', '').split(':')):
        files += sorted(glob.glob(os.path.join(extra, 'p-*.jsonl.gz')))
    for f in files:
        for line in gzip.open(f, 'rt'):
            h = json.loads(line)
            if h['id'] in seen: continue
            seen.add(h['id'])
            yield h


AGG = ('bet', 'raise', 'all_in')


def main(out):
    ev_freq = collections.defaultdict(list)   # uid -> [(t, street, line, hit)]
    ev_vs = collections.defaultdict(list)     # uid -> [(t, street, line, z, hit)]
    ev_bc = collections.defaultdict(list)     # uid -> [(t, scope, opp_hit_list)] one entry per hand
    bets = []
    horse = {}
    nh = 0
    for h in hands():
        nh += 1
        t = ts(h['ca'])
        pl = h.get('pl') or []
        seat2u = {p[0]: p[1] for p in pl}
        for p in pl: horse[p[1]] = bool(p[2])
        dealt = len(pl)
        scope = 'hu' if dealt <= 2 else 'short' if dealt <= 5 else 'full'
        acts = [a for a in (h.get('act') or []) if a[3] in ('p', 'f', 't', 'r') and a[1] in ('fold', 'call', 'check', 'bet', 'raise', 'all_in')]
        board = [board_card(x) for x in (h.get('board') or [])]
        hole = {}
        for u, s in (h.get('hole') or {}).items():
            try:
                c = cparse(s)
                if len(c) == 2: hole[u] = c
            except Exception:
                pass
        folded = set()
        allin = set()
        street_acts = collections.defaultdict(list)
        for a in acts: street_acts[a[3]].append(a)
        # who folded when
        fold_at = {}
        for a in acts:
            if a[1] == 'fold' and a[0] not in fold_at: fold_at[a[0]] = a[3]
        alive_end = [s for s in seat2u if s not in fold_at]
        showdown = len(alive_end) >= 2 and len(board) == 5
        # last preflop aggressor and pot type
        pf = street_acts['p']
        raises = sum(1 for a in pf if a[1] in ('raise', 'bet') or (a[1] == 'all_in' and False))
        raises = sum(1 for a in pf if a[1] in ('raise', 'bet', 'all_in') and (a[1] != 'all_in' or (a[7] is not None and a[2] is not None and a[2] > (a[7] or 0) * 0.99)))
        pot_type = 'limped' if raises == 0 else 'single' if raises == 1 else 'reraised'
        prev_last = None
        for a in pf:
            if a[1] in ('raise', 'bet', 'all_in'): prev_last = a[0]
        bc_hits = collections.defaultdict(list)
        order = ['p', 'f', 't', 'r']
        dead_seats = set()
        for si, st in enumerate(['f', 't', 'r']):
            sa = street_acts[st]
            live = [s for s in seat2u if s not in fold_at or order.index(fold_at[s]) > order.index(st)]
            live = [s for s in live if s not in allin]
            first_bet = None
            checked = False
            for i, a in enumerate(sa):
                s = a[0]
                u = seat2u.get(s)
                if u is None: continue
                if first_bet is None:
                    if a[1] != 'fold': bc_hits[u].append(1 if a[1] in AGG else 0)
                    if len(live) == 2:
                        line = 'stab' if checked else 'lead'
                        ev_freq[u].append((t, st, line, 1 if a[1] in AGG else 0))
                    if a[1] in AGG:
                        first_bet = (i, a)
                    elif a[1] == 'check':
                        checked = True
                if a[1] == 'all_in': allin.add(s)
            last = None
            for a in sa:
                if a[1] in AGG: last = a[0]
            if first_bet is not None and st in ('f', 't') and len(live) == 2:
                i, a = first_bet
                s = a[0]; u = seat2u.get(s)
                pot = a[5]
                amt = a[2] or 0
                if pot and pot > 0 and amt > 0:
                    ratio = amt / pot
                    line = 'x' if prev_last is None else ('b' if prev_last == s else 'c')
                    if st == 'f' and raises == 0: line = 'x'
                    resp = None; resp_horse = None
                    for b in sa[i + 1:]:
                        if b[0] != s: resp = b[1]; resp_horse = horse.get(seat2u.get(b[0])); break
                    cls = None
                    nb = 3 if st == 'f' else 4
                    if resp == 'call':
                        if s in fold_at and order.index(fold_at[s]) > order.index(st):
                            cls = 5
                        elif showdown and s not in fold_at:
                            if u in hole and len(board) >= nb:
                                cls = region(beats_share(hole[u], board[:nb]))
                            else:
                                cls = 4
                    z = 'sm' if ratio <= 0.7 else 'bg'
                    shown_strong = None
                    if showdown and s not in fold_at and u in hole and len(board) == 5:
                        shown_strong = 1 if (ev(hole[u] + board) >> 20) >= 4 else 0
                    bets.append(dict(hid=h['id'], t=t, uid=u, horse=horse.get(u, False), street=st, line=line,
                                     hline='stab' if any(b[1] == 'check' for b in sa[:i]) else 'lead',
                                     size=size_cell(ratio), ratio=ratio, z=z, pot=pot_type, resp=resp, cls=cls,
                                     scope=scope, strong=shown_strong, bb=h.get('bb'), resp_horse=resp_horse))
            prev_last = last
        # vs events: each flop/turn first wager of a shower (HUD: his wagers, any; we keep first wagers + raises)
        if showdown:
            for st in ('f', 't'):
                sa = street_acts[st]
                checked = False
                for i, a in enumerate(sa):
                    if a[1] == 'check': checked = True
                    if a[1] in AGG:
                        u = seat2u.get(a[0])
                        if u in hole and a[0] not in fold_at and a[5]:
                            z = 'sm' if (a[2] or 0) / a[5] <= 0.7 else 'bg'
                            ev_vs[u].append((t, st, 'stab' if checked else 'lead', z, 1 if (ev(hole[u] + board) >> 20) >= 4 else 0))
                        break
        for u, hs in bc_hits.items(): ev_bc[u].append((t, scope, hs))
    print('hands', nh, 'bets', len(bets), 'classified', sum(1 for b in bets if b['cls'] is not None))
    pickle.dump(dict(freq=dict(ev_freq), vs=dict(ev_vs), bc=dict(ev_bc), bets=bets, horse=horse), open(out, 'wb'))


if __name__ == '__main__':
    main(sys.argv[1])
