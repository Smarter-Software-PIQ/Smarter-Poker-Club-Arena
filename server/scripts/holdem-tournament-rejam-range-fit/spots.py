#!/usr/bin/env python3
"""Places every voluntary decision of the exported NLH tournament hands into spot rows (lane nlh-decisions / nlh-rejam).
Output work/spots.jsonl (HOLDS CARDS: stays in work/). One row per voluntary decision (Horse or person)."""
import json, gzip, glob, os, re, itertools, collections, sys
RANKS = "23456789TJQKA"; RV = {r: i for i, r in enumerate(RANKS)}; RV['10'] = RV['T']
SU = {'c': 0, 'd': 1, 'h': 2, 's': 3, 'clubs': 0, 'diamonds': 1, 'hearts': 2, 'spades': 3}
def cards_of(v):
    if not v: return []
    out = []
    if isinstance(v, list):
        for c in v:
            if isinstance(c, dict): out.append((RV[str(c['rank']).upper()], SU[c['suit']]))
            elif isinstance(c, str):
                m = re.match(r'(10|[2-9TJQKA])([cdhs])', c.replace('10', 'T'), re.I)
                if m: out.append((RV[m.group(1).upper()], SU[m.group(2).lower()]))
        return out
    if isinstance(v, str):
        return [(RV[r.upper()], SU[s.lower()]) for r, s in re.findall(r'(10|[2-9TJQKA])([cdhs])', v.replace('10', 'T'), re.I)]
    return []
def cls(cs):
    if len(cs) != 2: return None
    a, b = sorted(cs, reverse=True)
    if a[0] == b[0]: return RANKS[a[0]] * 2
    return RANKS[a[0]] + RANKS[b[0]] + ('s' if a[1] == b[1] else 'o')
def ev7(cs):
    rc = [0] * 13; sc = [0] * 4
    for r, s in cs: rc[r] += 1; sc[s] += 1
    fl = -1
    for s in range(4):
        if sc[s] >= 5: fl = s
    def straight(rs):
        m = 0
        for r in rs: m |= 1 << r
        if m & (1 << 12): m2 = (m << 1) | 1
        else: m2 = m << 1
        for hi in range(13, 3, -1):
            if (m2 >> (hi - 4)) & 31 == 31: return hi
        return 0
    if fl >= 0:
        fr = sorted([r for r, s in cs if s == fl], reverse=True)
        st = straight(fr)
        if st: return (8, st)
    quads = [r for r in range(12, -1, -1) if rc[r] == 4]
    trips = [r for r in range(12, -1, -1) if rc[r] == 3]
    pairs = [r for r in range(12, -1, -1) if rc[r] == 2]
    if quads:
        k = max(r for r in range(13) if rc[r] and r != quads[0]); return (7, quads[0], k)
    if trips and (len(trips) > 1 or pairs):
        p = max(trips[1:] + pairs); return (6, trips[0], p)
    if fl >= 0: return (5, *fr[:5])
    st = straight([r for r in range(13) if rc[r]])
    if st: return (4, st)
    singles = [r for r in range(12, -1, -1) if rc[r] == 1]
    if trips: return (3, trips[0], *singles[:2])
    if len(pairs) >= 2:
        k = max([r for r in range(13) if rc[r] and r not in pairs[:2]]); return (2, pairs[0], pairs[1], k)
    if pairs: return (1, pairs[0], *singles[:3])
    return (0, *singles[:5])
import random
def equity(h, v, board, rng):
    """hero equity vs one known villain hand; exact on turn/river, exact on flop (990), n/a preflop."""
    dead = set(h) | set(v) | set(board)
    deck = [(r, s) for r in range(13) for s in range(4) if (r, s) not in dead]
    need = 5 - len(board)
    if need == 0: runs = [()]
    elif need <= 2: runs = itertools.combinations(deck, need)
    else: runs = [tuple(rng.sample(deck, need)) for _ in range(400)]
    w = n = 0.0
    for r in runs:
        b = list(board) + list(r); a = ev7(list(h) + b); c = ev7(list(v) + b)
        w += 1.0 if a > c else 0.5 if a == c else 0.0; n += 1
    return w / n
PULL = sys.argv[1] if len(sys.argv) > 1 else 'work/pull'; OUTP = sys.argv[2] if len(sys.argv) > 2 else 'work/'
def main():
    out = open(OUTP + 'spots.jsonl', 'w'); rng = random.Random(7); st = collections.Counter(); seen = set()
    hands_out = open(OUTP + 'handsum.jsonl', 'w')
    for p in sorted(glob.glob(PULL + '/hands-*.jsonl.gz')):
        for line in gzip.open(p, 'rt'):
            h = json.loads(line)
            if h['id'] in seen: continue
            seen.add(h['id']); st['hands'] += 1
            acts = h.get('actions') or []; players = h.get('players') or []
            hm = h.get('horse') or {}
            horses = {u for u, v in hm.items() if v} | {a.get('userId') for a in acts if str(a.get('origin', '')).startswith('horse')}
            horses.discard(None)
            su = {p_['seat']: p_['userId'] for p_ in players}
            facts = h.get('facts') or {}
            holes = {u: cards_of(f.get('c')) for u, f in facts.items() if f and f.get('c')}
            bb = float(h['big_blind']) or 1.0
            pn0 = next((a['publicNode'] for a in acts if a.get('publicNode')), None)
            if not pn0: st['no_pn'] += 1; continue
            ts = pn0.get('tournamentStage') or {}
            ctx = dict(fmt=ts.get('format'), aof=bool(pn0.get('allInOrFold')), sat=bool(ts.get('satellite')), pko=bool(ts.get('isPko')), bounty=bool(ts.get('isBounty')),
                       mystery=bool(ts.get('isMysteryBounty')), left=ts.get('playersLeft'), paid=ts.get('spotsPaid'), itm=bool(ts.get('inMoney')), nearb=bool(ts.get('nearBubble')),
                       ft=bool(ts.get('finalTable')), hfh=bool(ts.get('handForHand')), rebuy=bool(ts.get('rebuyOpen')), latereg=bool(ts.get('lateRegistrationOpen')), level=ts.get('currentLevel'),
                       entrants=ts.get('entrants'), ante=float(pn0.get('ante') or 0) / bb, antetype=pn0.get('anteType'), ndealt=len(pn0['seats']))
            hs = dict(hand=h['id'], t=h['created_at'], tid=h['tournament_id'], bb=bb, build=(h.get('engine_build') or '')[:10], **ctx,
                      persons=[u for u in su.values() if u not in horses],
                      net={u: f.get('net_bb') for u, f in facts.items() if f}, eff={u: f.get('eff') for u, f in facts.items() if f}, pos={u: f.get('pos') for u, f in facts.items() if f},
                      sd=bool(h.get('showdown')), pot=float(h.get('pot_size') or 0) / bb, winners=[w.get('userId') for w in (h.get('winners') or [])])
            # street trackers
            rejam_seen = False; street = None; raises = 0; limpers = 0; callers = 0; first_raiser = None; last_raiser = None; last_raise_allin = False; acted = set()
            last_agg = None; pf_agg = None; nbets = 0; vol_idx = collections.Counter(); ended_street = 'preflop'
            for i, a in enumerate(acts):
                stg = a.get('stage'); act = a.get('action'); org = a.get('origin')
                if stg not in ('preflop', 'flop', 'turn', 'river'): continue
                if stg != street:
                    if street == 'preflop': pf_agg = last_raiser
                    street = stg; nbets = 0; last_agg = None; acted_st = set()
                    if stg != 'preflop': raises_st = 0
                ended_street = stg
                if act in ('sb', 'bb', 'ante', 'return', 'straddle') or act is None: continue
                if act not in ('fold', 'check', 'call', 'bet', 'raise', 'all_in'): continue
                seat = a.get('seat'); uid = a.get('userId') or su.get(seat); pn = a.get('publicNode')
                is_horse = uid in horses
                vol = org in ('horse_policy', 'player', 'horse_fallback')
                row = None
                if pn and vol:
                    seats = {s[0]: s for s in pn['seats']}
                    me = seats.get(seat)
                    if me:
                        live = [s for s in pn['seats'] if s[0] != seat and int(s[6]) != 1]
                        live_can = [s for s in live if int(s[6]) == 0]
                        toCall = float(pn.get('toCall') or 0); pot = float(pn.get('pot') or 0); cb = float(pn.get('currentBet') or 0)
                        my = me[1] + me[2]
                        opp_max = max([s[1] + s[2] for s in live] or [0])
                        eff = min(my, opp_max) / bb
                        call_amt = min(toCall, me[1])
                        amt = float(a.get('amount') or 0)
                        word = act
                        if act == 'all_in':
                            word = 'call' if (toCall > 0 and my <= cb + 1e-9) else 'all_in'
                        # order: seats behind hero preflop (yet to act, not folded) approximated by acted set
                        row = dict(hand=h['id'], i=i, street=stg, seat=seat, uid=uid, horse=is_horse, org=org, act=word, amt=amt / bb, toCall=toCall / bb, call=call_amt / bb, pot=pot / bb,
                                   stack=my / bb, eff=eff, nlive=len(live) + 1, ncan=len(live_can), cls=cls(holes.get(uid, [])), known=bool(holes.get(uid)),
                                   raises=raises, limpers=limpers, callers=callers, cb=cb / bb, legal=pn.get('legalActions'))
                        if stg == 'preflop':
                            row['unopened'] = (raises == 0 and limpers == 0)
                            row['isbb'] = (me[2] >= bb - 1e-9 and raises == 0 and toCall == 0) or (abs(me[2] - bb) < 1e-9)
                            row['issb'] = (0 < me[2] < bb)
                            row['acted_before'] = seat in acted
                            row['first_raiser'] = first_raiser; row['last_raiser'] = last_raiser; row['lr_allin'] = last_raise_allin
                            if last_raiser is not None:
                                lu = su.get(last_raiser); row['lr_horse'] = lu in horses; row['lr_uid'] = lu; row['lr_cls'] = cls(holes.get(lu, []))
                                ls = seats.get(last_raiser); row['lr_total'] = (ls[1] + ls[2]) / bb if ls else None
                            # seats still to act behind hero when unopened: live seats that have not acted and are not hero
                            row['rejam_in'] = rejam_seen
                            row['behind'] = len([s for s in live if s[0] not in acted and int(s[6]) == 0])
                        else:
                            row['bettor'] = last_agg; row['pf_agg'] = pf_agg
                            if last_agg is not None:
                                lu = su.get(last_agg); row['b_horse'] = lu in horses; row['b_uid'] = lu
                            row['hu'] = len(live) == 1
                        # exact equity vs the single live opponent when both hands known (facing a wager, heads-up at node)
                        if toCall > 0 and len(live) == 1:
                            vu = su.get(live[0][0]); row['v_uid'] = vu; row['v_horse'] = vu in horses; row['v_allin'] = int(live[0][6]) == 2
                            row['v_cls'] = cls(holes.get(vu, []))
                            if stg != 'preflop' and holes.get(uid) and holes.get(vu):
                                brd = cards_of((pn.get('boards') or [''])[0])
                                if len(brd) >= 3:
                                    try: row['eq'] = round(equity(holes[uid], holes[vu], brd, rng), 4)
                                    except Exception: st['eq_err'] += 1
                        out.write(json.dumps(row) + '\n'); st['rows'] += 1
                # update trackers
                if stg == 'preflop':
                    acted.add(seat)
                    if act in ('raise', 'bet') or (act == 'all_in' and pn and float(a.get('amount') or 0) > float(pn.get('currentBet') or 0) + 1e-9) or (act == 'all_in' and not pn and True):
                        if act == 'all_in' and raises >= 1: rejam_seen = True
                        raises += 1; last_raiser = seat; last_raise_allin = (act == 'all_in')
                        if first_raiser is None: first_raiser = seat
                    elif act in ('call',) or act == 'all_in':
                        if raises == 0: limpers += 1
                        else: callers += 1
                else:
                    if act in ('bet', 'raise') or (act == 'all_in' and pn and float(a.get('amount') or 0) > float(pn.get('currentBet') or 0) + 1e-9):
                        last_agg = seat
            hs['end'] = ended_street
            hands_out.write(json.dumps(hs) + '\n')
    print(json.dumps(st))
main()
