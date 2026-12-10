"""Parse exported hands into (1) per-player preflop response counts per cell, (2) Horse preflop decision
candidates with their features, (3) Horse-vs-Horse two-way flop samples for the realisation fit.
Usage: parse.py <data dir> <horses.txt>   (horses.txt = one Horse user id per line)"""
import sys, json, glob, pickle, hashlib, collections
from cards import parse_cards

D = sys.argv[1]
HORSES = set(l.strip() for l in open(sys.argv[2]) if l.strip())
VOL = {'fold', 'check', 'call', 'raise', 'all_in', 'bet'}

def dbucket(x):
    return 0 if x <= 10 else 1 if x <= 15 else 2 if x <= 25 else 3 if x <= 40 else 4
def nbbucket(n):
    return n if n <= 3 else 4 if n <= 5 else 5
def szbucket(m):
    return 1 if m < 2.25 else 2 if m < 3 else 3
def fit_hand(hid):
    return hashlib.sha256(hid.encode()).hexdigest()[0] in '0123'

counts = collections.defaultdict(lambda: collections.defaultdict(lambda: [0, 0, 0, 0]))  # cell -> uid -> f,p,r,j
decs = []
rfit = []
stat = collections.Counter()
facts = collections.defaultdict(dict)
for p in sorted(glob.glob(f'{D}/facts_*.jsonl')):
    for l in open(p):
        r = json.loads(l)
        c = parse_cards(r['c'])
        if len(c) == 2:
            facts[r['h']][r['u']] = c

def preflop_order(seats, bbseat):
    s = sorted(seats)
    i = s.index(bbseat)
    return s[i + 1:] + s[:i + 1]

for p in sorted(glob.glob(f'{D}/hands_*.jsonl')):
    for l in open(p):
        h = json.loads(l)
        stat['hands'] += 1
        acts = h['actions'] or []
        if h.get('bomb') not in (None, False, {}, 'null') and h.get('bomb'):
            stat['bomb'] += 1; continue
        pns = [a.get('publicNode') for a in acts if a.get('publicNode')]
        if not pns:
            stat['no_pn'] += 1; continue
        pn0 = pns[0]
        bb = float(h['bb'])
        start = {s[0]: s[1] + s[3] for s in pn0['seats']}
        uid = {pl['seat']: pl['userId'] for pl in h['players']}
        end = {pl['seat']: pl['stack'] for pl in h['players']}
        # chip conservation check (antes/blinds included in handCommitted)
        if abs(sum(start.values()) - sum(end.get(s, 0) for s in start)) > 1e-6:
            stat['chip_mismatch'] += 1
        bbseat = next((a['seat'] for a in acts if a.get('action') == 'bb'), None)
        if bbseat is None or bbseat not in start:
            stat['no_bb'] += 1; continue
        order = preflop_order(list(start), bbseat)
        btn = pn0.get('dealerSeat', h.get('btn'))
        ts = pn0.get('tournamentStage') or {}
        hk = h['id']
        nraise = 0
        acted = set()          # seats that made a voluntary preflop action
        hist = collections.defaultdict(list)  # seat -> [(cellkey, cat)]
        lastagg = None
        vol_idx = collections.Counter()
        prev_allin_raiser = False
        bets = [bb]
        for i, a in enumerate(acts):
            if a.get('stage') != 'preflop':
                if a.get('stage') in ('flop', 'turn', 'river'):
                    break
                continue
            act = a.get('action')
            if act not in VOL or a.get('origin') == 'forced':
                continue
            pnx = a.get('publicNode')
            seat = a['seat']
            if not pnx:
                stat['vol_no_pn'] += 1; acted.add(seat); continue
            row = {s[0]: s for s in pnx['seats']}
            me = row[seat]
            reach = me[1] + me[2]
            amt = float(a.get('amount') or 0)
            live = [s for s in pnx['seats'] if not (int(s[6]) & 1)]
            others = [s for s in live if s[0] != seat]
            eff = min(start[seat], max((start[s[0]] for s in others), default=0)) / bb
            # players behind: live, not all-in, not yet acted voluntarily, after me in preflop order
            pos = order.index(seat)
            behind = [s for s in order[pos + 1:] if s in row and not (int(row[s][6]) & 1) and not (int(row[s][6]) & 2) and s not in acted]
            fa = bool(lastagg is not None and (int(row[lastagg][6]) & 2))
            role = 1 if any(c >= 2 for _, c, _u in hist.get(seat, [])) else 2 if any(c == 1 for _, c, _u in hist.get(seat, [])) else 0
            szb = 0 if (nraise == 0 or fa or len(bets) < 2) else szbucket(bets[-1] / bets[-2])
            cell = (min(nraise, 3), fa, role, szb, nbbucket(len(behind)), dbucket(eff))
            if act == 'fold':
                cat = 0
            elif act in ('check', 'call'):
                cat = 1
            elif act == 'all_in':
                cat = 3 if amt > pnx['currentBet'] + 1e-9 and reach > pnx['currentBet'] + 1e-9 else 1
            else:  # raise
                cat = 3 if amt >= reach - 1e-9 else 2
                if pnx['toCall'] > 0 and fa and not any(not (int(s[6]) & 2) for s in others):
                    cat = 1  # raise over an all-in nobody can answer = call
            u = uid.get(seat) or a.get('userId')
            pool = 'H' if u in HORSES else 'P'
            counts[(pool,) + cell][u][cat] += 1
            k = vol_idx[seat]; vol_idx[seat] += 1
            if a.get('origin') == 'horse_policy' and pool == 'H':
                # entrants before me: voluntary callers/raisers still live (excluding me)
                ent = [s for s in hist if s != seat and s in row and not (int(row[s][6]) & 1) and any(c >= 1 for _, c, _u in hist[s])]
                decs.append(dict(
                    hand=hk, i=i, seat=seat, k=k, uid=u, cards=facts.get(hk, {}).get(u), act=act, amt=amt, cat=cat,
                    pn=pnx, start=start, uidmap=uid, order=order, bbseat=bbseat, btn=btn, bb=bb,
                    nraise=nraise, fa=fa, bets=list(bets), role=role, lastagg=lastagg, behind=behind, eff=eff, cell=cell,
                    hist={s: list(v) for s, v in hist.items()}, ent=ent, tid=h['tid'], t=h['t'], hum=h['hum'],
                    fit=fit_hand(hk), ts=ts, ndealt=len(start)))
            hist[seat].append(((pool,) + cell, cat, u))
            acted.add(seat)
            if cat >= 2:
                nraise += 1; lastagg = seat; bets.append(max(amt, bets[-1]))
        # realisation fit sample: HvH two-way flop with both cards known, chips behind
        if fit_hand(hk) and not h.get('rit'):
            fl = [a for a in acts if a.get('stage') == 'flop' and a.get('publicNode')]
            if fl:
                pf = fl[0]['publicNode']
                lv = [s for s in pf['seats'] if not (int(s[6]) & 1)]
                if len(lv) == 2 and all(s[1] > 0 for s in lv):
                    us = [uid.get(s[0]) for s in lv]
                    cs = [facts.get(hk, {}).get(x) for x in us]
                    brd = parse_cards(h.get('board') if h.get('board') else h.get('cc'))
                    if all(x in HORSES for x in us) and all(cs) and len(brd) >= 3:
                        first = fl[0]['seat']
                        rfit.append(dict(hand=hk, seats=[s[0] for s in lv], behind=[s[1] for s in lv], pot=pf['pot'],
                                         cards=cs, flop=brd[:3], end=[end.get(s[0]) for s in lv], first=first, bb=bb))
        stat['parsed'] += 1

cnt = {k: dict(v) for k, v in counts.items()}
pickle.dump(dict(counts=cnt, decs=decs, rfit=rfit, stat=dict(stat)), open(f'{D}/parsed.pkl', 'wb'))
print(dict(stat), 'cells', len(cnt), 'decisions', len(decs), 'rfit', len(rfit))
