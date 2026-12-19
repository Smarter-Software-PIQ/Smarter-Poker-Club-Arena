#!/usr/bin/env python3
"""The measured jam range by role (HorseHoldemTournamentJamByRole.data.ts), step 1: the per-player class lists.
Lane lead-23 worker bounty4, 2026-12-18. The same measurement the lane's bounty graders judge a call by (lane file
bounty3/job/fit.py, unchanged in what it counts): every preflop all-in RAISE in a No Limit Hold'em tournament hand (no bomb
pot, no All-In-Or-Fold) with known cards (a Horse's dealt cards; a person's cards only when shown at showdown), by role
(first-in jam with no caller before it / re-jam over one raise / jam over a 3-bet) x the jammer's effective depth (10 bb
or less / 10-15 / over 15) and, for a first-in jam, the players still to act behind him (1 / 2 / 3+).
Usage: fit.py <export dir> <out dir> <from ISO> <to ISO> <day suffixes csv> <out name>
The export dir is a read-only lane export (hands_<day>.jsonl, facts_<day>.jsonl, meta.jsonl; scripts in the lane folder).
HOLDS CARDS in memory; writes class indices per player (a pickle outside the repo), never printed. Needs the lane's
cards.py on PYTHONPATH (argument LANE_ENG in the environment)."""
import sys, json, pickle, collections, os
E=os.environ['LANE_ENG']; sys.path.insert(0,E)
from cards import parse_cards, class_of
D=sys.argv[1]
O=sys.argv[2]
A,B=sys.argv[3],sys.argv[4]
HOR=set()
for l in open(D+'/meta.jsonl'):
    m=json.loads(l)
    if m['kind']=='u' and m['horse']: HOR.add(m['id'])
VOL={'fold','check','call','raise','all_in','bet'}
def jdb(x): return 0 if x<=10 else 1 if x<=15 else 2
def cdb(x): return 0 if x<=8 else 1 if x<=12 else 2
def nbb(n): return 1 if n<=1 else 2 if n==2 else 3
JAM=collections.defaultdict(lambda: collections.defaultdict(list))      # (role, depth, nb) -> uid -> [class]
JAMN=collections.defaultdict(lambda: collections.Counter())             # (role, depth, nb) -> uid -> jams (cards known or not)
CALL=collections.defaultdict(lambda: collections.defaultdict(lambda:[0,0]))  # (kind, depth) -> uid -> [opps, calls]
CRANGE=collections.defaultdict(lambda: collections.defaultdict(list))   # (kind, depth) -> uid -> [class]
st=collections.Counter(); seen=set()
for d in sys.argv[5].split(','):
    facts=collections.defaultdict(dict)
    for l in open(f'{D}/facts_{d}.jsonl'):
        r=json.loads(l); c=parse_cards(r['c'])
        if len(c)==2: facts[r['h']][r['u']]=c
    for l in open(f'{D}/hands_{d}.jsonl'):
        h=json.loads(l)
        if not (A<=h['t'][:19]<B) or h['id'] in seen: continue
        seen.add(h['id']); st['hands']+=1
        acts=h['actions'] or []
        if h.get('bomb'): continue
        pns=[a.get('publicNode') for a in acts if a.get('publicNode')]
        if not pns or pns[0].get('allInOrFold'): st['skip']+=1; continue
        bb=float(h['bb']); uid={p['seat']:p['userId'] for p in h['players']}
        bbseat=next((a['seat'] for a in acts if a.get('action')=='bb'),None); sbseat=next((a['seat'] for a in acts if a.get('action')=='sb'),None)
        folded={a['seat'] for a in acts if a.get('action')=='fold'}
        seats0=[s[0] for s in pns[0]['seats']]
        if bbseat is None or bbseat not in seats0: st['no_bb']+=1; continue
        s=sorted(seats0); i=s.index(bbseat); order=s[i+1:]+s[:i+1]
        shown={x for x in seats0 if x not in folded}
        showdown=len(shown)>=2
        nraise=0; callers=0; acted=set(); openjam=None; hc=facts.get(h['id'],{})
        for a in acts:
            if a.get('stage')!='preflop':
                if a.get('stage') in ('flop','turn','river'): break
                continue
            act=a.get('action')
            if act not in VOL or a.get('origin')=='forced': continue
            pn=a.get('publicNode'); seat=a['seat']
            if not pn: acted.add(seat); st['vol_no_pn']+=1; openjam=None; continue
            row={x[0]:x for x in pn['seats']}; me=row[seat]; reach=me[1]+me[2]; amt=float(a.get('amount') or 0)
            u=uid.get(seat) or a.get('userId'); horse=u in HOR
            israise = (act=='all_in' and amt>pn['currentBet']+1e-9 and reach>pn['currentBet']+1e-9) or (act in ('raise','bet'))
            isjam = israise and (act=='all_in' or amt>=reach-1e-9)
            iscall = act in ('call',) or (act=='all_in' and not israise)
            # response to a first-in jam (first caller only)
            if openjam is not None and nraise==1 and callers==0 and act in ('fold','call','all_in','raise'):
                jt=openjam['total']
                eff=min(jt, reach)/bb
                kind='bb' if seat==bbseat else 'sb' if seat==sbseat else 'other'
                key=(kind,cdb(eff)); called = act!='fold'
                CALL[key][u][0]+=1; CALL[key][u][1]+= 1 if called else 0
                if called and hc.get(u): CRANGE[key][u].append(class_of(*hc[u]))
            if isjam:
                live=[x for x in pn['seats'] if not (int(x[6])&1) and x[0]!=seat]
                eff=min(reach, max((x[1]+x[2] for x in live), default=0))/bb
                role='open' if (nraise==0 and callers==0) else 'rejam' if nraise==1 else 'over3' if nraise>=2 else None
                if role:
                    pos=order.index(seat)
                    behind=[x for x in order[pos+1:] if x in row and not (int(row[x][6])&1) and not (int(row[x][6])&2) and not (int(row[x][6])&4) and x not in acted]
                    key=(role, jdb(eff), nbb(len(behind)) if role=='open' else 0)
                    JAMN[key][u]+=1
                    known = hc.get(u) and (horse or (showdown and seat in shown))
                    if known: JAM[key][u].append(class_of(*hc[u]))
                    st['jam_'+role]+=1; st['jam_known_'+role]+= 1 if known else 0
                if nraise==0 and callers==0 and reach/bb<=15+1e-9: openjam=dict(seat=seat,total=reach)
                else: openjam=None
            if israise: nraise+=1
            elif iscall:
                if nraise>=1 and openjam is not None and callers==0: pass
                callers+=1 if act!='fold' else 0
            acted.add(seat)
pickle.dump(dict(JAM={k:dict(v) for k,v in JAM.items()}, JAMN={k:dict(v) for k,v in JAMN.items()}, CALL={k:{u:list(x) for u,x in v.items()} for k,v in CALL.items()}, CRANGE={k:dict(v) for k,v in CRANGE.items()}, stat=dict(st)), open(O+'/'+sys.argv[6],'wb'))
print(dict(st))
def desc(name, cells, cnt):
    for k in sorted(cells):
        per=cnt(cells[k]); n=sum(per.values()); mx=max(per.values()) if per else 0
        print(name, k, 'players', len(per), 'events', n, 'max share %.1f%%' % (100*mx/n if n else 0))
desc('JAM', JAM, lambda v:{u:len(x) for u,x in v.items()})
desc('CALL', CALL, lambda v:{u:x[0] for u,x in v.items()})
desc('CRANGE', CRANGE, lambda v:{u:len(x) for u,x in v.items()})
