import collections, json
def load_meta(D):
    T = {}; PAY = collections.defaultdict(list); B = collections.defaultdict(list); HOR = set()
    for l in open(f'{D}/meta.jsonl'):
        x = json.loads(l)
        if x['kind'] == 't': T[x['id']] = x
        elif x['kind'] == 'p': PAY[x['tid']].append(float(x['amt']))
        elif x['kind'] == 'b': B[x['tid']].append(x)
        elif x['kind'] == 'u' and x['horse']: HOR.add(x['id'])
    for k in PAY: PAY[k].sort(reverse=True)
    return T, PAY, B, HOR

def fmt_of(d, T):
    t = T.get(d['tid'], {})
    ty = (t.get('type') or '').upper()
    sat = bool((t.get('sat_seats') or 0) > 0 or t.get('sat_target'))
    if ty == 'SPIN': f = 'spin'
    elif ty == 'SNG': f = 'sng'
    elif t.get('mystery'): f = 'mystery'
    elif t.get('pko'): f = 'pko'
    elif t.get('bounty'): f = 'bounty'
    else: f = 'mtt'
    if sat: f = 'sat_' + f
    return f

def classify(d, T, HOR):
    """-> (stratum or None, tags list, reason-if-unjudged or None)"""
    pn = d['pn']; row = {s[0]: s for s in pn['seats']}; me = row[d['seat']]
    hb = float(me[1]); tc = min(float(pn['toCall']), hb)
    eff = d['eff']; nr = d['nraise']; ent = d['ent']
    order = d['order']; seat = d['seat']
    blind = seat == d['bbseat'] or (len(order) >= 2 and seat == order[-2])
    st = None
    if nr >= 1 and tc > 0:
        if d['fa'] or tc >= hb - 1e-9: st = 'FJ'
        elif nr == 1 and eff <= 25: st = 'FRB' if blind else 'FR25'
        elif 25 < eff <= 40: st = 'FR40'
        elif eff > 40: st = 'FRD'
    elif nr == 0 and tc > 0 and not ent and seat != d['bbseat']:
        if eff <= 15: st = 'FI15'
        elif eff <= 25: st = 'FI25'
    if st is None:
        return None, [], None
    ts = d['ts'] or {}
    tags = []
    if d['ndealt'] == 2: tags.append('HU')
    if d['ndealt'] == 3: tags.append('3H')
    pl, sp = ts.get('playersLeft'), ts.get('spotsPaid')
    f = fmt_of(d, T)
    if f.startswith('sat') and pl and ts.get('satelliteSeats') and pl <= 2 * ts['satelliteSeats']: tags.append('SAT')
    if pl and sp and (pl <= 2 * sp or ts.get('finalTable') or ts.get('nearBubble') or ts.get('inMoney')): tags.append('PAY')
    live = [s[0] for s in pn['seats'] if not (int(s[6]) & 1) and s[0] != seat]
    if any(d['uidmap'].get(s) not in HOR for s in live): tags.append('PEOPLE')
    tags.append(f)
    reason = None
    if d['cards'] is None: reason = 'cards_unknown'
    elif len(ent) >= 2: reason = 'multiway'
    elif ts.get('mysteryBountyStage') == 'active' or (ts.get('isMysteryBounty') and ts.get('mysteryBountyStage') not in (None, 'none', 'pending')): reason = 'mystery_active'
    return st, tags, reason
