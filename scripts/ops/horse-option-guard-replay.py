#!/usr/bin/env python3
"""Option guard, replay layer: value what one Horse option changed against people (READ-ONLY, local files).

  horse-option-guard-replay.py mkjob --ext ext/people.jsonl.gz --out job-people.json
  horse-option-guard-replay.py value --replay <dir> --full <dir> --option <name> --since <ISO> --mix-since <ISO> [--json out]
  horse-option-guard-replay.py selftest

Inputs come from scripts/ops/horse-option-guard-replay.sh: a memory-ON replay whose `off` arm is
production without the option and whose `on` arm adds it (seeds 1, 7, 42; majority kind per arm).

Every changed decision (off kind != on kind) is valued ON minus OFF, in big blinds, from the changed
decision onward:
  - the live hand took the ON action: realised Horse chips from the decision on (ca_hand_facts:
    returned - invested + invested before the decision), when the OFF action is a fold (worth 0);
  - the live hand took the OFF action and ON calls where OFF folded (facing a person's turn or river
    bet, heads-up): estimated call value against the bettor's OWN called-and-shown bets of the SAME
    cell (street x bet-or-raise x size bucket; bets and raises are never pooled), each shown hand
    placed on THIS board at its board-relative strength and the Horse's equity against it counted
    exactly over the remaining cards (river: one comparison; turn: every river card). EV = eq x
    (pot + call) - call, no further betting. Multiway spots and spots without a shown range are not
    priced;
  - ON folds where the live Horse called: minus the realised chips from the call on;
  - anything else is counted as changed and left unvalued (the replay arms cannot say what it was
    worth), and reported.
RECONCILE (2026-12-18). A replay figure is a result only when the replay reproduces what the live engine
did on the same hands. For an option that is ON live, every job hand in the window is compared two ways:
the option's own live per-hand receipt (the `rec` rows of the full hands, "<option>:<from>><to>") against the replay's
ON arm firing one of the option's acted receipts (scripts/ops/horse-option-acted-receipts.json) and playing
the action the live hand recorded. When the hands that disagree are more than RECONCILE_TOLERANCE of the
hands either side names (and more than one hand), the verdict is UNKNOWN: the header and every count say
UNKNOWN where a number would stand, guard.json carries reconcile.status "UNKNOWN", and the exit code is 75.
A zero is printed only for an option the replay reproduces. Measured Dec 14-16: the cheap-call option's 12
live-receipt hands are all reproduced (its live receipt "none>call" says the option ACTED, not that the
action changed, and the replay's 0 changed is true); the river-bluff option's 5 live hands and the replay's
6 share only 2, and the old output printed "0 changed vs people" for it.
PRE-EMPTED OPTIONS (dead24, 2026-12-21). An option can act before another ON option on the same decision
(docs/horse-option-preemption.json): omahaRiverBluffIsPricedOnPeopleFolds turns the heads-up river check into the bet
omahaRiverBluffIsPricedOnRangeAdvantage would make. The old OFF arm turned only the option off, so where the range
option then made the same bet the replay saw "no change" (Dec 14-17: people-folds bet at 6 nodes, the OFF arm bet the
same at 2 of them through the range option; "changed 4"). horse-option-guard-replay.sh now turns the option AND the ON
options it is declared to pre-empt off in the base arm `off` (neither), adds them back in the arm `fallback`
(production without the option) and in `on` (production). "Changed" is ON against FALLBACK (what switching the option
off changes live); the PAIR line is ON against NEITHER (what the option and the options it pre-empts do together) and
counts the nodes the fallback makes the same (covered). A run without a `fallback` arm reads as before.
MEMORY line (replayaudit24, 2026-12-21): the replay output's header names the opponent memory it decided from
(meta.memoryArm); it is copied into guard.txt and guard.json (memory_arm). Any arm but per-horse, an unnamed one
included, is NOT JUDGEABLE: until Dec 21 the guard gave every Horse one pooled 18-day memory and nothing said so.
SELF-CHECK BY GAME AND FORMAT (replay35, 2026-12-25): the live arm is compared with the live actions per game, format and
street ("plo5 cash river"), never per game family. A cell is judged only when it, its game and format over the option's
streets, and its game and format over every street all reproduce by the one unchanged bar; status PART means some of the
option's cells are judged and some are not: every count and value is then of the judged cells ALONE and the others are
named with their reason. A PART verdict ends exit 10 (tc40, 2026-12-25; scripts/ops/ops-report-exit-codes.mjs: 10 = report
written, flags to watch), never 0: until then a chain that read exit 0 took "some cells judged" for "every cell judged".
Exit 0 is PASS alone; read verdict.not_judgeable_cells on a 10. A node whose live record carries the draw seed (`rs`)
is replayed on it and compared exactly (LIVE DRAW line).
VERDICT line: JUDGED when the reconcile reproduces the live receipts (or does not apply); otherwise NOT JUDGEABLE with
the reason, and the disagreeing hands split into those where the replay's seeds disagree at a node (the decision
mixes at random upstream: a replay cannot follow the live draw) and those where all seeds agree (the replay's inputs
differ from what the live worker held).

"vs people" (same date): a decision that faces no bet (a river opening bluff) used to be filed "not facing a
person" whoever was in the pot, so a bluff into a person could never be counted against people. It is now
"vs people" when a person is still in the hand at the decision.

The legacy tripwire figure (Dec 10 lane tripwire.sh, "method A": the Horse's hand class at the bet
against the bettor's shown hand class, bets and raises pooled, one board) is printed beside it for
comparison only: it overstated folds (turn-gap, Dec 10) and is never used for the verdict.
"""
import argparse, collections, datetime, gzip, itertools, json, math, os, random, re, sys, zlib

RK = '23456789TJQKA'
SUIT = {'c': 'clubs', 'd': 'diamonds', 'h': 'hearts', 's': 'spades'}
DECK = [(r, s) for r in range(13) for s in 'cdhs']


def ts(s):
    s = s.replace(' ', 'T')
    if '.' in s: s = s.split('.')[0] + '+00:00'
    if s.endswith('Z'): s = s[:-1] + '+00:00'
    if re.search(r'[+-]\d\d$', s): s += ':00'
    return datetime.datetime.fromisoformat(s).timestamp()


def cst(t): return datetime.datetime.fromtimestamp(t, datetime.timezone(datetime.timedelta(hours=-6)))


def central_of(iso):
    """an ISO instant as Central time text (the guard's own clock, cst), or the text itself when it does not parse."""
    try: return cst(datetime.datetime.fromisoformat(str(iso).replace('Z', '+00:00')).timestamp()).strftime('%b %d %I:%M %p CST')
    except Exception: return str(iso)


def card(c):
    if isinstance(c, dict): r, s = c['rank'], c['suit'][0]
    else:
        c = str(c)
        for su in ('spades', 'hearts', 'diamonds', 'clubs'):
            if c.endswith(su): r, s = c[:-len(su)], su[0]; break
        else: r, s = c[:-1], c[-1].lower()
    r = 'T' if r == '10' else r.upper()
    return (RK.index(r), s)


def e5(c):
    rs = sorted((r for r, _ in c), reverse=True); fl = len(set(s for _, s in c)) == 1
    u = sorted(set(rs), reverse=True); st = None
    if len(u) == 5:
        if u[0] - u[4] == 4: st = u[0]
        elif u == [12, 3, 2, 1, 0]: st = 3
    cnt = collections.Counter(rs); g = sorted(cnt.items(), key=lambda kv: (-kv[1], -kv[0])); k = tuple(x for x, _ in g)
    if st is not None and fl: return (8, st)
    if g[0][1] == 4: return (7,) + k
    if g[0][1] == 3 and g[1][1] == 2: return (6,) + k
    if fl: return (5,) + tuple(rs)
    if st is not None: return (4, st)
    if g[0][1] == 3: return (3,) + k
    if g[0][1] == 2 and g[1][1] == 2: return (2,) + k
    if g[0][1] == 2: return (1,) + k
    return (0,) + tuple(rs)


def omaha(hole, board):
    best = None
    for h2 in itertools.combinations(hole, 2):
        for b3 in itertools.combinations(board, 3):
            v = e5(h2 + b3)
            if best is None or v > best: best = v
    return best


def holdem(hole, board):
    return max(e5(c) for c in itertools.combinations(list(hole) + list(board), 5))


def best(hole, board):
    return holdem(hole, board) if len(hole) == 2 else omaha(hole, board)


INC = {'call', 'sb', 'bb', 'post', 'post_sb', 'post_bb', 'blind', 'straddle', 'ante', 'bomb_ante'}
TO = {'bet', 'raise', 'all_in', 'allin'}
DEAD = {'ante', 'bomb_ante'}


def walk(h):
    """decisions with money state; inv_before = the seat's total invested before the action."""
    inv = collections.defaultdict(float); stc = collections.defaultdict(float); street = None; out = []
    for i, a in enumerate(h['act']):
        s, ac, amt, st = a[0], a[1], float(a[2] or 0), a[3]
        if str(ac).startswith('rit_board'): continue
        if st != street and st in ('preflop', 'flop', 'turn', 'river'): street = st; stc = collections.defaultdict(float)
        tocall = max(list(stc.values()) + [0]) - stc[s]
        d = dict(i=i, seat=s, act=ac, amt=amt, street=st, org=a[4], inv_before=inv[s], tocall=tocall, potb=sum(inv.values()),
                 tc=(a[6] if len(a) > 6 else None))
        if ac == 'return': inv[s] -= amt
        elif ac in DEAD: inv[s] += amt
        elif ac in INC: inv[s] += amt; stc[s] += amt
        elif ac in TO:
            add = amt - stc[s]
            if add < 0: add = amt
            d['added'] = add
            inv[s] += add; stc[s] = max(stc[s], amt)
        out.append(d)
    return out


def size_bucket(f):
    return '<=33' if f <= 0.36 else ('34-55' if f <= 0.58 else ('56-80' if f <= 0.83 else ('81-100' if f <= 1.05 else '>pot')))


def aggressions(out):
    """every bet or raise: (index in out, seat, street, kind bet|raise, size bucket)"""
    res = []
    for j, d in enumerate(out):
        if d['act'] in TO and d['street'] in ('flop', 'turn', 'river') and d.get('added', 0) > d['tocall'] + 1e-9:
            f = (d['added'] - d['tocall']) / max(d['potb'] + d['tocall'], 1e-9)
            res.append((j, d['seat'], d['street'], 'bet' if d['tocall'] <= 1e-9 else 'raise', size_bucket(f)))
    return res


def mse(x):
    n = len(x)
    if n == 0: return (0, 0.0, float('nan'))
    m = sum(x) / n
    return (n, m, math.sqrt(sum((a - m) ** 2 for a in x) / (n - 1) / n) if n > 1 else float('nan'))


# ---------------------------------------------------------------- mkjob
def acted_nodes(base, keys, prefixes):
    """(hand, ord) of every base-replay node where one of an option's acted receipts fired (any seed)."""
    keys = set(keys); prefixes = tuple(prefixes); hit = set()
    op = gzip.open if base.endswith('.gz') else open
    for l in op(base, 'rt'):
        if not l.strip(): continue
        r = json.loads(l)
        arms = r.get('arms')
        if not arms: continue
        for arm in arms.values():
            rc = arm.get('receipts') or []
            if any(x in keys or (prefixes and x.startswith(prefixes)) for x in rc):
                hit.add((r['hand'], r['ord'])); break
    return hit


def load_records(path):
    """{hand id: {(ordinal in hand_history.actions, 0-based, seat): record fields}} from the guard's pull step 3b, or {} when
    the file is absent (a pull from before inputs24). The record's `o` is the 0-based index; the job's `ord` is 1-based."""
    out = {}
    if not path or not os.path.exists(path): return out
    for l in gzip.open(path, 'rt'):
        l = l.strip()
        if not l: continue
        r = json.loads(l)
        out[r['h']] = {(int(d['o']), int(d['s'])): d for d in (r.get('d') or []) if 'o' in d and 's' in d}
    return out


def mkjob(ext, out, only=None, variants=None, tournaments_only=False, records=None):
    def cardobj(x):
        if isinstance(x, str):
            m = re.match(r"^(10|[2-9TJQKA])([cdhs])$", x.strip(), re.I)
            if m:
                r = m.group(1).upper(); r = 'T' if r == '10' else r
                return {'rank': r, 'suit': SUIT[m.group(2).lower()]}
        return x
    hands = []; nodes = 0
    for l in gzip.open(ext, 'rt'):
        l = l.strip()
        if not l: continue
        h = json.loads(l)
        if variants and h.get('variant') not in variants: continue
        if tournaments_only and not h.get('tournamentId'): continue
        hc = h.get('horseHoleCards') or {}
        for k, v in list(hc.items()):
            if isinstance(v, list): hc[k] = [cardobj(c) for c in v]
        ns = [{'seat': a['seat'], 'street': a['stage'], 'ord': a['ord'], 'tag': 'people/' + h['variant']}
              for a in h['actions']
              if a.get('origin') == 'horse_policy' and a.get('stage') in ('preflop', 'flop', 'turn', 'river')
              and isinstance(a.get('publicNode'), dict) and a['publicNode'].get('status') == 'captured' and a.get('userId') in hc]
        if only is not None: ns = [n for n in ns if (h['handId'], n['ord']) in only]
        rec = (records or {}).get(h['handId']) or {}
        for n in ns:
            d = rec.get((n['ord'] - 1, n['seat']))
            if d: n['record'] = {k: d[k] for k in ('a', 'or', 'ov', 'w', 'hi', 'om', 'r', 'b', 'op', 'tc', 'el', 'rs') if k in d}
            # THE TOURNAMENT CONTEXT BLOCK IS STORED ONCE A HAND (tc40, 2026-12-25): a decision whose `tc` carries `r`
            # read the block of the decision of the same hand whose ordinal `o` is r; the node gets the block itself.
            tc = d.get('tc') if d else None
            if isinstance(tc, dict) and 'k' not in tc and isinstance(tc.get('r'), int):
                src = next((x for x in rec.values() if x.get('o') == tc['r'] and isinstance(x.get('tc'), dict) and isinstance(x['tc'].get('k'), dict)), None)
                rest = {k: v for k, v in tc.items() if k != 'r'}
                n['record']['tc'] = dict(rest, k=src['tc']['k']) if src else dict(rest, x=1)
        if ns: hands.append({'hand': h, 'nodes': ns}); nodes += len(ns)
    json.dump({'hands': hands}, open(out, 'w'))
    withrec = sum(1 for x in hands for n in x['nodes'] if 'record' in n)
    print('job hands', len(hands), 'nodes', nodes)
    print('job nodes with a live decision record', withrec)


# ---------------------------------------------------------------- pricing
_PC = {}


def pct(hole, board, k=150):
    """board-relative strength: share of random same-size holdings this hand beats on this board (ties half)."""
    key = (tuple(sorted(hole)), tuple(board))
    if key in _PC: return _PC[key]
    rest = [c for c in DECK if c not in hole and c not in board]; rnd = random.Random(zlib.crc32(repr(key).encode()))
    me = best(hole, board); sc = 0.0
    for _ in range(k):
        o = best(rnd.sample(rest, len(hole)), board); sc += 1.0 if me > o else (0.5 if me == o else 0.0)
    _PC[key] = sc / k; return _PC[key]


def equity_table(hc, board, m=120, seed=7):
    """m random opponent holdings on this board: (strength percentile within the sample, Horse equity vs it, counted exactly)."""
    rnd = random.Random(seed)
    rest = [c for c in DECK if c not in hc and c not in board]
    hs = [rnd.sample(rest, len(hc)) for _ in range(m)]
    st = [best(h, board) for h in hs]
    order = sorted(range(m), key=lambda i: st[i])
    rank = [0.0] * m
    i = 0
    while i < m:
        j = i
        while j + 1 < m and st[order[j + 1]] == st[order[i]]: j += 1
        for q in range(i, j + 1): rank[order[q]] = (i + j) / 2 / max(m - 1, 1)
        i = j + 1
    eq = []
    for h in hs:
        if len(board) == 5:
            a, b = best(hc, board), best(h, board); eq.append(1.0 if a > b else (0.5 if a == b else 0.0))
        else:
            seen = set(hc) | set(h) | set(board); sc = []
            for c in DECK:
                if c in seen: continue
                a, b = best(hc, board + [c]), best(h, board + [c]); sc.append(1.0 if a > b else (0.5 if a == b else 0.0))
            eq.append(sum(sc) / len(sc))
    return list(zip(rank, eq))


def eq_at(table, p, k=8):
    near = sorted(table, key=lambda x: abs(x[0] - p))[:k]
    return sum(e for _, e in near) / len(near)


# ---------------------------------------------------------------- pre-empted options (pair arms)
def pair_counts(rows, norm, maj):
    """rows: replay rows with arms off (neither), fallback (production without the option) and on. -> dict of
    pair_changed (on vs neither), fallback_changed (fallback vs neither), covered (on differs from neither and the
    fallback makes the same decision), covered_hands; None when no row carries a fallback arm (an old two-arm run)."""
    out = dict(pair_changed=0, fallback_changed=0, covered=0, covered_hands=[])
    seen = False
    for r in rows:
        arms = r.get('arms') or {}
        if 'fallback' not in arms: continue
        seen = True
        n, f, o = norm(maj(arms['off'])), norm(maj(arms['fallback'])), norm(maj(arms['on']))
        if o != n: out['pair_changed'] += 1
        if f != n: out['fallback_changed'] += 1
        if o != n and o == f:
            out['covered'] += 1
            if r.get('hand') not in out['covered_hands']: out['covered_hands'].append(r.get('hand'))
    return out if seen else None


def split_by_seeds(hands, rows, acted=lambda r: False, norm=lambda k: k):
    """the disagreeing hands -> (mixed, unanimous). Only the nodes that matter are read: on a street where the option
    acted somewhere in the job (ON arm), a node where the ON arm plays other than the live hand recorded, where the
    option acted, or where the seeds split and one of them plays other than the live hand. A hand is mixed when the ON
    arm's seeds split at such a node (the action is drawn at random there: a replay cannot follow the live draw), and
    unanimous otherwise (every seed plays the same there, so the replay's inputs differ from what the live worker held)."""
    streets = {r.get('street') for r in rows if acted(r)}
    mixed = set()
    for r in rows:
        if r.get('hand') not in hands or (streets and r.get('street') not in streets): continue
        kinds = ((r.get('arms') or {}).get('on') or {}).get('kinds') or {}
        if len(kinds) < 2: continue
        rec = norm(r.get('recorded'))
        if any(norm(k) != rec for k in kinds) or acted(r): mixed.add(r['hand'])
    return sorted(mixed), sorted(set(hands) - mixed)


# ---------------------------------------------------------------- reconcile
RECONCILE_TOLERANCE = 0.20
EXIT_UNKNOWN = 75
# A JUDGED verdict over SOME of the option's cells (self-check PART): the report is written and its figures are the judged
# cells' alone, but cells are left out, so it is 'report written, flags to watch' of scripts/ops/ops-report-exit-codes.mjs
# (EXIT_REPORT_FLAGS), never the 0 that says every cell of the option was judged.
EXIT_PART = 10
_KIND_CLASS = {'bet': 'wager', 'raise': 'wager', 'jam': 'wager', 'call': 'call', 'check': 'check', 'fold': 'fold'}


def same_action(recorded, replayed):
    """the live hand's recorded action kind against a replay arm's: bet and raise are one word here (the replay calls an
    opening bet a raise), and all-in is whichever of call or wager the other side says."""
    a, b = str(recorded), str(replayed)
    if a in ('all_in', 'allin') or b in ('all_in', 'allin'):
        other = b if a in ('all_in', 'allin') else a
        return other in ('all_in', 'allin', 'call', 'bet', 'raise', 'jam')
    return _KIND_CLASS.get(a, a) == _KIND_CLASS.get(b, b)


# LIKE WITH LIKE (checkgap24, 2026-12-22; lead's ruling). The live side of the reconcile is the hand's option receipts: one
# text per decision the option CHANGED. The replay side used to be every hand where one of the option's ACTED counters
# fired, a rule that looked and left the action alone included (holdemTurnBluffIsPricedOnPeople, Dec 20-22: 163 replay hands
# against 37 live ones, 109 of them "priced, below the check"). The replay now carries the same texts, made by the live
# worker's own functions (arms.<arm>.handReceipts, one list per seed), and a receipt that changed nothing counts on neither
# side. Two limits instead of one: the disagreeing hands as before, and the live hands' own floor.
RECONCILE_COVERAGE_FLOOR = 0.80


def receipt_changed(text):
    """`<option>:<before>><after>` names a change: another kind, or the same wager kind (the text keeps no size)."""
    before, _, after = str(text).rpartition(':')[2].partition('>')
    return bool(after) and (before != after or after in ('bet', 'raise', 'all_in'))


def changed_receipts(texts, option):
    return [t for t in (texts or []) if str(t).startswith(option + ':') and receipt_changed(t)]


def replay_receipt_hands(rows, option):
    """-> ({hand: [(recorded, ON kind)]} where any seed carries a changed receipt, {hands where most seeds do})."""
    any_, most = collections.defaultdict(list), set()
    for r in rows:
        on = (r.get('arms') or {}).get('on') or {}
        per = [bool(changed_receipts(x, option)) for x in (on.get('handReceipts') or [])]
        if not any(per): continue
        kinds = [x.get('k') for x, hit in zip(on.get('seeds') or [], per) if hit] or [None]
        any_[r['hand']] += [(r.get('recorded'), k) for k in kinds]
        if 2 * sum(per) > len(per): most.add(r['hand'])
    return dict(any_), most


def reconcile(option, live_state, acted, live_hands, replay_hands, job_hands, tolerance=RECONCILE_TOLERANCE, most=None, texts=True, writer=True, read=0):
    """Does the replay reproduce the option's live receipts?
    live_hands: {hand: [receipt text]} hands in the window with the option's own live per-hand receipt;
    replay_hands: {hand: [(recorded kind, ON-arm kind)]} hands where a seed of the ON arm carries a CHANGED receipt;
    most: the hands where most seeds do (a hand only a minority of seeds change is no evidence against the replay);
    acted: {'keys': [...], 'prefixes': [...]} or None when the option has no entry in the acted-receipt file;
    texts: the replay output carries receipt texts; writer: the live writer records this option's changes;
    read: decisions of the replay where the option's rule was read.
    -> dict(status REPRODUCED | UNKNOWN | NOT_APPLICABLE, reason, counts, the disagreeing hands)."""
    out = dict(option=option, live_state=live_state, tolerance=tolerance, job_hands=len(job_hands))
    if live_state != 'on':
        return dict(out, status='NOT_APPLICABLE', reason=f'the option is {live_state} live: it leaves no live receipt to compare with')
    if not acted or not (acted.get('keys') or acted.get('prefixes')):
        return dict(out, status='UNKNOWN', reason='the option has no acted receipt in horse-option-acted-receipts.json: the replay cannot be compared with its live receipts')
    if not texts:
        return dict(out, status='UNKNOWN', reason='the replay output carries no per-hand receipt texts (an older replay): it cannot be compared with the live receipts; replay again')
    L = {h for h, t in live_hands.items() if h in job_hands and changed_receipts(t, option)}
    A = {h for h in replay_hands if h in job_hands}; M = set(A if most is None else most) & A
    both = L & A
    wrong_action = sorted(h for h in both if not any(same_action(rec, on) for rec, on in replay_hands[h]))
    live_only = sorted(L - A); replay_only = sorted(M - L)
    outside = sorted(h for h in live_hands if h not in job_hands)
    union = L | M; disagree = len(live_only) + len(replay_only) + len(wrong_action)
    allowed = max(1, int(tolerance * len(union)))
    covered = len(both) - len(wrong_action); need = min(len(L), math.ceil(RECONCILE_COVERAGE_FLOOR * len(L)))
    out.update(live_receipt_hands=len(L), replay_acted_hands=len(M), replay_any_seed_hands=len(A), both=len(both), live_only=live_only, replay_only=replay_only,
               wrong_action=wrong_action, live_receipt_hands_not_in_the_job=len(outside), disagree=disagree, allowed=allowed, covered=covered, coverage_needed=need)
    if not writer and read:
        return dict(out, status='UNKNOWN', reason=f'the option keeps no per-hand receipt of its changes: its rule was read at {read} decisions and neither side can show what it changed, so silence is not agreement')
    if covered < need:
        return dict(out, status='UNKNOWN', reason=f'the replay reproduces {covered} of the {len(L)} live hands the option changed (at least {need} needed); {disagree} of {len(union)} hands disagree (allowed {allowed})')
    if disagree > allowed:
        return dict(out, status='UNKNOWN', reason=f'{disagree} of {len(union)} hands disagree (allowed {allowed}): live only {len(live_only)}, replay only {len(replay_only)}, same hand but another action {len(wrong_action)}')
    return dict(out, status='REPRODUCED', reason=f'{disagree} of {len(union)} hands disagree (allowed {allowed}); {covered} of {len(L)} live hands reproduced')


# ---------------------------------------------------------------- memory arm
MEMORY_ARMS = {
    'per-horse': "each decision read the deciding Horse's own observer view, restarted at every engine boot (as live)",
    'pooled': 'every Horse read ONE pooled memory of every history hand, which no live Horse holds',
    'off': 'no opponent memory',
}


def memory_arm_of(rows):
    """the replay output's own header line names the opponent memory it decided from (meta.memoryArm, ReplayMemoryArm.ts).
    -> (arm, sentence); an output without it is 'unrecorded' (replayaudit24, 2026-12-21)."""
    arm = next((r['meta'].get('memoryArm') for r in rows if isinstance(r.get('meta'), dict)), None)
    if arm in MEMORY_ARMS: return arm, MEMORY_ARMS[arm]
    return 'unrecorded', 'the replay output does not say which opponent memory it decided from'


def solver_store_missing(rows, families):
    """a Hold'em replay that ran without the solver open-node store (meta.solverStore, ReplayLiveDecisionInputs.ts) decides
    its decisions with nothing to call as no live Horse does (checkgap24, 2026-12-22). -> True when it must not be judged."""
    meta = next((r['meta'] for r in rows if isinstance(r.get('meta'), dict)), {})
    return 'nlh' in families and (meta.get('solverStore') != 'loaded' or meta.get('pushFoldCharts') != 'loaded')


# ---------------------------------------------------------------- self-check
# THE REPLAY MUST REPRODUCE ITS OWN LIVE ARM (inputs24, 2026-12-21). Before any figure, the arm that equals production
# (the option's live state) is compared with what the live Horses did on the same nodes. A replay whose inputs match the
# live worker's differs from the live action only where the decision draws at random, and then exactly as often as two
# of its own seeds differ: at each node the live action agrees with a replay seed with probability sum_k p_k q_k, and two
# seeds agree with probability sum_k p_k^2; the two are the same when the live draw came from the replay's distribution
# (q = p). EXCESS = mean over nodes of (seed-seed agreement - live-seed agreement): unbiased, needs no extra seeds (3 seeds
# give the same figures as 15 on the Dec 21 job). A cell (game family x street) the option acts in FAILS when its excess
# is above SELF_CHECK_MAX_EXCESS and more than SELF_CHECK_Z standard errors above 0; then the verdict is NOT JUDGEABLE and
# names the input whose nodes carry the excess. Measured Dec 21 01:01Z-15:30Z, 4,300 people cash decisions: excess 7.2%
# overall; PLO preflop 27% (the Horse's own judged VPIP at floored tables, never stored: record field `ov` from this
# date); river with a live HUD packet 12-13% and river without one 0% (the guard installed no packet).
SELF_CHECK_MAX_EXCESS = 0.02
SELF_CHECK_Z = 3.0
SELF_CHECK_MIN_NODES = 30
_CLASS = {'bet': 'wager', 'raise': 'wager', 'jam': 'wager', 'all_in': 'wager', 'allin': 'wager'}


def history_meta(replay_dir):
    """what the pull says about the Horse-only hands of its memory history (history-meta.json, guard pull step 2a), or
    None for a pull from before the file existed."""
    try: return json.load(open(os.path.join(replay_dir, 'history-meta.json')))
    except (OSError, ValueError): return None


TOURNAMENT_CONTEXT_SAYS = ("the live decision read the payout curve, the field's stacks, each seat's feed stack, the average stack and the "
                           "next blind level; the stored stage keeps none of them, so a replayed tournament decision whose record "
                           "carries no tournament context (`tc`, engines from the release after 2026-12-25) is priced without them")


def tournament_context_counts(rows):
    """-> {state: nodes} over the tournament rows of a replay: how each got its tournament context (the replay line's
    `tournamentContext`: recorded | recorded_inexact | block_missing | none_recorded | no_record; a replay from before
    the field prints none, counted 'not_stated')."""
    c = collections.Counter()
    for r in rows: c[r.get('tournamentContext') or 'not_stated'] += 1
    return dict(c)


def tournament_context_line(counts):
    tot = sum(counts.values())
    if not tot: return None
    rec = counts.get('recorded', 0)
    rest = '; '.join(f"{k.replace('_', ' ')} {v}" for k, v in sorted(counts.items()) if k != 'recorded')
    return (f"{rec} of {tot} tournament decisions were replayed on the context their record carries (tc), every input exact"
            + (f"; the others: {rest}" if rest else ''))


def platform_rows_says(state):
    """the platform's shared row of every seated player (the live worker holds it): what the replay output says it did."""
    if state == 'rebuilt': return 'rebuilt from the history, as of each decision (--platform-rows)'
    return ('NOT rebuilt' + ('' if state == 'none' else ' (the replay output does not say: an output from before 2026-12-25)')
            + ': a live worker holds the shared row of every seated player; run the replay with --platform-rows')


def history_says(meta):
    if not isinstance(meta, dict):
        return ("the pull does not say whether its history holds the Horse-only hands (a pull from before 2026-12-25): a live Horse "
                "learns every hand it is dealt, so the replayed memory of a Horse opponent is shorter than the live one; pull again")
    if not meta.get('horseOnlyDays'):
        return "WITHOUT the Horse-only hands (--horse-only-days 0): the replayed memory of a Horse opponent is shorter than the live one"
    return (f"with the Horse-only hands of {meta.get('games')} (tournaments {meta.get('tournaments')}) from {meta['horseOnlyDays']} days before "
            f"--since: {meta.get('horseOnlyHands')} hands")


def live_arm_of(arm_names, live_state):
    """the arm that equals production: `on` when the option is on live (on_shadow acts as on), else `fallback` when the
    run has one (production without the option), else `off`."""
    if live_state in ('on', 'on_shadow'): return 'on'
    return 'fallback' if 'fallback' in arm_names else 'off'


DRAW_EXACT_LABEL = "draw: replayed on the live decision's own seed (record rs): compared exactly"
DRAW_SEEDS_LABEL = "draw: no live seed in the record: the replay's own seeds, compared as rates"


def exact_gap(arm, recorded):
    """0.0 when the arm's decision on the LIVE draw seed (`exact`, from the record's `rs`) is the live action, 1.0 when it
    is another, None when the node carries no live seed or no live action."""
    ex = (arm or {}).get('exact')
    if not isinstance(ex, dict) or not ex.get('k') or not recorded: return None
    return 0.0 if same_action(recorded, ex['k']) else 1.0


def draw_gap(kinds, recorded):
    """(live-seed agreement, seed-seed agreement) at one node, or None with fewer than 2 seeds."""
    n = sum(kinds.values())
    if n < 2 or not recorded: return None
    live = sum(v for k, v in kinds.items() if same_action(recorded, k)) / n
    cls = collections.Counter()
    for k, v in kinds.items(): cls[_CLASS.get(k, k)] += v
    return live, sum(c * (c - 1) for c in cls.values()) / (n * (n - 1))


# A LIVE RECORD THAT IS NOT THE HORSE'S VIEW (membug25, 2026-12-22). Until the release that carries this fix the second
# look stored the worker's process mind in `or` (up to 231,000 hands of a Horse; 710 of 1,291,809 decisions Dec 20-22),
# not the view its decision read. No observer view can hold this many hands of one opponent inside a boot (it starts
# from a 64-hand window), so such a record says nothing about the replay's memory: it gets its own label and is never
# counted as "differs from live" (docs/horse-root-causes.d/a-horses-opponent-count-falls-inside-a-boot.md).
OR_NOT_A_VIEW_HANDS = 5000
OR_NOT_A_VIEW_LABEL = "opponent record (or): LIVE RECORD IS NOT THE HORSE'S VIEW (a count of 5,000 or more: the worker's process mind)"


def node_inputs(r, floored):
    """what is known about the node's inputs against the live record: the labels the self-check splits the excess by."""
    rec_or = (r.get('inputs') or {}).get('recordedOr')
    rep_or = (r.get('inputs') or {}).get('or')
    if rec_or is None: o = 'opponent record (or): no live record'
    elif any(isinstance(p, (list, tuple)) and len(p) == 2 and isinstance(p[1], (int, float)) and p[1] >= OR_NOT_A_VIEW_HANDS for p in rec_or): o = OR_NOT_A_VIEW_LABEL
    else: o = 'opponent record (or): ' + ('as live' if sorted(map(tuple, rec_or)) == sorted(map(tuple, rep_or or [])) else 'differs from live')
    hud = r.get('liveHud')
    if hud is None: h = 'HUD packet: no live record'
    elif not hud: h = 'HUD packet: none live'
    else: h = 'HUD packet: live, ' + ('replayed' if (r.get('hudOpponents') or 0) > 0 else 'NOT replayed (no --hud-asof)')
    # replay33 (2026-12-25): two labels that used to hide inside "floored, NOT in the record". (1) UNREADABLE: the record
    # carries an `ov` and the replay's pin refused it, so the job altered it on the way (the pull once stripped the null of
    # {h: 0, v: null}); whatever the floor, the node was not replayed on what the live decision read. (2) PRE-FIELD: every
    # floored record of the hand's engine build is without `ov`, so that build is older than the field and its floored
    # decisions cannot be reproduced by any replay: the window must start after it (OWN_VPIP_PREFIELD below).
    if r.get('ownVpip') == 'unreadable': v = OWN_VPIP_UNREADABLE_LABEL
    elif not floored: v = 'own VPIP: no floor'
    elif floored == 'prefield': v = OWN_VPIP_PREFIELD_LABEL
    else: v = {'recorded': 'own VPIP: pinned from the record', 'none_recorded': 'own VPIP: floored, NOT in the record',
               'no_record': 'own VPIP: floored, no live record'}.get(r.get('ownVpip'), 'own VPIP: floored, NOT in the record')
    # A LIGHTNING EARLY LOOK (record `el`, replay33): the live decision read the hand before the seats in between acted;
    # the replayed node is the state at its turn. Named apart whenever the two states differ.
    # REBUILT (replay35): the replay now rebuilds the state as of `el` with the engine itself; a rebuilt node (`atTurn` set,
    # the two counts equal) is replayed on the state the decision read and gets its own label, so its excess is read apart.
    el = r.get('earlyLook')
    if isinstance(el, dict) and el.get('saw') != el.get('replayed'): return [o, h, v, EARLY_LOOK_LABEL]
    if isinstance(el, dict) and el.get('atTurn') is not None: return [o, h, v, EARLY_LOOK_REBUILT_LABEL]
    return [o, h, v]


EARLY_LOOK_REBUILT_LABEL = "early look (Lightning): replayed on the state the look read (rebuilt by the engine as of the record's el)"
EARLY_LOOK_LABEL = "early look (Lightning): decided before its turn; the replayed state is the state AT the turn, not the one the decision read"
OWN_VPIP_UNREADABLE_LABEL = "own VPIP: in the record but UNREADABLE by the replay (the job altered the record's ov)"
OWN_VPIP_PREFIELD_LABEL = "own VPIP: floored, the engine build wrote NO ov (a record older than the field: start the window after that build)"
OWN_VPIP_PREFIELD_MIN_NODES = 10


def prefield_builds(rows, floored_of, build_of):
    """the engine builds whose floored records carry no own-VPIP read at all: {build: floored nodes with a record}. A build
    with OWN_VPIP_PREFIELD_MIN_NODES or more floored recorded nodes and not one `ov` is older than the field (after it,
    every floored decision of a seat with a judged row carries one: 8,601 of 8,601 on Dec 21-25)."""
    n = collections.Counter(); has = collections.Counter()
    for r in rows:
        if r.get('ownVpip') in (None, 'no_record') or not floored_of(r): continue
        b = build_of(r); n[b] += 1
        if r.get('ownVpip') in ('recorded', 'unreadable'): has[b] += 1
    return {b: c for b, c in n.items() if b and c >= OWN_VPIP_PREFIELD_MIN_NODES and has[b] == 0}


# BY GAME AND FORMAT (replay35, 2026-12-25). A cell used to be the game FAMILY x street: PLO4, PLO5 and PLO6, cash and
# tournaments, were one "plo" row, so the game that does not reproduce (Dec 21-25: PLO4 cash +2.8%, PLO tournaments +3.4% to
# +6.1%) made every Omaha read NOT JUDGEABLE, the ones that do reproduce included (PLO5 cash +0.7%, PLO6 cash +0.7%). A cell
# is now game x format x street ("plo5 cash river"), and it is JUDGEABLE only when all of these hold, each by the SAME
# unchanged bar (excess above SELF_CHECK_MAX_EXCESS and more than SELF_CHECK_Z standard errors above 0 = FAIL):
#   - the cell itself does not fail;
#   - its game and format over the streets the option acts in does not fail (the small cells of one game read together);
#   - its game and format over EVERY street does not fail (a game whose replay misses an input is not trusted street by
#     street: splitting a failing game into streets must never make it pass on sample size);
#   - that game and format has SELF_CHECK_MIN_NODES live decisions in the option's streets (fewer: unknown, never a pass).
# A cell that is not judgeable stays NOT JUDGEABLE and is named with its reason; nothing is ever pooled to rescue it.
def game_of_hand(h):
    """the self-check's game and format of an extracted hand: 'plo4 cash', 'nlh trn'."""
    return f"{h['variant']} {'trn' if h.get('tournamentId') else 'cash'}"


def game_of_cell(cell):
    """'plo5 cash river' -> 'plo5 cash'."""
    return cell.rsplit(' ', 1)[0]


def self_check(rows, live_arm, cells_of_option, floored_of, game_of):
    """-> dict(status PASS | PART | FAIL | TOO FEW, cells: {cell: figures}, games: {game: {scope, all}}, judged: [cells],
    not_judgeable: {cell: reason}, failing: [...], named: [input labels]). game_of(row) is 'variant format'."""
    per = collections.defaultdict(list); lab = collections.defaultdict(lambda: collections.defaultdict(list)); draw = collections.defaultdict(list)
    for r in rows:
        arm = (r.get('arms') or {}).get(live_arm)
        if not arm: continue
        # THE LIVE DRAW (replay35): a node replayed on the live decision's own draw seed (record `rs`) is compared
        # exactly: 0 when that decision is the live action, 1 when it is not. Its expectation is the same excess (0 when
        # the replay holds what the live worker held), with no draw noise, so both kinds of node share the one bar.
        ex = exact_gap(arm, r.get('recorded'))
        if ex is None:
            g = draw_gap(arm.get('kinds') or {}, r.get('recorded'))
            if g is None: continue
            d = g[1] - g[0]
        else:
            d = ex
        cell = f"{game_of(r)} {r['street']}"
        per[cell].append(d)
        draw[DRAW_EXACT_LABEL if ex is not None else DRAW_SEEDS_LABEL].append(d)
        for l in node_inputs(r, floored_of(r)): lab[cell][l].append(d)
    def fig(v):
        n = len(v); m = sum(v) / n if n else 0.0
        sd = math.sqrt(sum((x - m) ** 2 for x in v) / (n - 1)) if n > 1 else 0.0
        return dict(n=n, excess=m, se=sd / math.sqrt(n) if n else None)
    # se 0 is a real figure (every node off by the same amount): it used to read as "no error known" and pass (replay35)
    fails = lambda f: bool(f['n'] >= SELF_CHECK_MIN_NODES and f['excess'] > SELF_CHECK_MAX_EXCESS and f['se'] is not None and f['excess'] > SELF_CHECK_Z * f['se'])
    cells = {c: fig(v) for c, v in per.items()}
    scope = [c for c in cells if c in cells_of_option] or list(cells)
    games = {}
    for g in sorted({game_of_cell(c) for c in cells}):
        mine = [c for c in cells if game_of_cell(c) == g]
        games[g] = dict(scope=fig([d for c in mine if c in scope for d in per[c]]), all=fig([d for c in mine for d in per[c]]))
    def why_not(c):
        g = games[game_of_cell(c)]
        if fails(cells[c]): return 'FAIL: the cell does not reproduce'
        if fails(g['scope']): return f"FAIL: {game_of_cell(c)} does not reproduce over the option's streets"
        if fails(g['all']): return f"FAIL: {game_of_cell(c)} does not reproduce over every street"
        if (g['scope']['n'] if c in scope else cells[c]['n']) < SELF_CHECK_MIN_NODES: return f"TOO FEW: fewer than {SELF_CHECK_MIN_NODES} live decisions of {game_of_cell(c)}"
        return None
    verdicts = {c: why_not(c) for c in cells}
    judged = sorted(c for c in scope if verdicts[c] is None)
    not_judgeable = {c: verdicts[c] for c in sorted(cells) if verdicts[c] is not None}
    failing = sorted(c for c in scope if (verdicts[c] or '').startswith('FAIL'))
    named = []
    for c in failing:
        # the labels are read at the level that failed: the cell's own nodes, else its game and format over the option's
        # streets, else its game and format over every street
        g = game_of_cell(c)
        level = [c] if fails(cells[c]) else [c2 for c2 in cells if game_of_cell(c2) == g and (c2 in scope or not fails(games[g]['scope']))]
        pool = collections.defaultdict(list)
        for c2 in level:
            for l, v in lab[c2].items(): pool[l] += v
        best = None
        for l, v in pool.items():
            f = fig(v)
            if f['n'] >= 10 and (best is None or f['excess'] > best[1]['excess']): best = (l, f)
        if best: named.append(dict(cell=c, input=best[0], n=best[1]['n'], excess=best[1]['excess'], why=verdicts[c],
                                   splits={l: fig(v) for l, v in pool.items()}))
    open_ = [c for c in scope if verdicts[c] is not None]
    status = 'PASS' if judged and not open_ else ('PART' if judged else ('FAIL' if failing else 'TOO FEW'))
    return dict(status=status, live_arm=live_arm, scope=scope, cells=cells, games=games, judged=judged, not_judgeable=not_judgeable,
                exact_nodes=len(draw[DRAW_EXACT_LABEL]), draw={l: fig(v) for l, v in draw.items() if v},
                failing=failing, named=named, max_excess=SELF_CHECK_MAX_EXCESS, z=SELF_CHECK_Z)


# ---------------------------------------------------------------- value
def boot_total(calls, meth, B=1000, seed=7):
    """total EV of the selected calls, SE by resampling each bettor mix independently (the tripwire's bootstrap).
    A mix is resampled once per round and every call that prices against it reads that same draw. When a call carries
    the ids of its mix entries (meth + 'h'), the mix is the union of the ids of every call under its key, and each call
    reads only the drawn entries it holds: a call's own hand is left out of its own list, so two calls under one key can
    hold lists of different lengths. A call that holds none of the drawn entries keeps its own mean for that round."""
    if not calls: return 0, 0.0, 0.0
    base = sum(sum(d[meth]) / len(d[meth]) for d in calls)
    pops, vals = {}, []
    for d in calls:
        ids = d.get(meth + 'h')
        k = (d[meth + 'key'], None if ids else len(d[meth]))
        pop = pops.setdefault(k, {})
        if ids:
            assert len(ids) == len(d[meth]), 'each mix entry needs one id'
            for i in ids: pop.setdefault(i, len(pop))
            vals.append((k, {pop[i]: x for i, x in zip(ids, d[meth])}, sum(d[meth]) / len(d[meth])))
        else:
            pop.setdefault('n', len(d[meth]))
            vals.append((k, dict(enumerate(d[meth])), None))
    sizes = {k: (p['n'] if k[1] is not None else len(p)) for k, p in pops.items()}
    rnd = random.Random(seed); tots = []
    for _ in range(B):
        idx = {k: [rnd.randrange(n) for _ in range(n)] for k, n in sizes.items()}
        tot = 0.0
        for k, m, own in vals:
            got = [m[i] for i in idx[k] if i in m]
            tot += sum(got) / len(got) if got else own
        tots.append(tot)
    m = sum(tots) / B; se = math.sqrt(sum((x - m) ** 2 for x in tots) / (B - 1))
    return len(calls), base, se


def value(a):
    SINCE = ts(a.since); MIX = ts(a.mix_since)
    F = {}
    for fn in sorted(os.listdir(a.full)):
        if fn.endswith('.jsonl.gz'):
            for l in gzip.open(os.path.join(a.full, fn), 'rt'):
                if l.strip():
                    h = json.loads(l); h['t'] = ts(h['ca']); F[h['id']] = h
    EXT = {}
    for l in gzip.open(os.path.join(a.replay, 'ext/people.jsonl.gz'), 'rt'):
        if l.strip():
            h = json.loads(l); EXT[h['handId']] = h
    rows = [json.loads(l) for l in open(os.path.join(a.replay, 'out/people-onoff.jsonl'))]
    ROWS_META = [r for r in rows if isinstance(r.get('meta'), dict)]
    MARM, MSAYS = memory_arm_of(rows)
    TEXTS = any((r.get('meta') or {}).get('handReceipts') == 'live-writer' and 'handReceiptOptions' in r['meta'] for r in rows if isinstance(r.get('meta'), dict))
    WRITER = any(a.option in ((r.get('meta') or {}).get('handReceiptOptions') or []) for r in rows if isinstance(r.get('meta'), dict))
    NOSTORE = solver_store_missing(rows, {str(h.get('variant')) for h in EXT.values()})
    rows = [r for r in rows if 'arms' in r]
    maj = lambda v: max(v['kinds'].items(), key=lambda kv: kv[1])[0]
    norm = lambda k: {'allin': 'all_in'}.get(k, k)

    # 1. the bettors' called-and-shown bets since --mix-since
    LEG = collections.defaultdict(list)    # (u, street) -> [(vbet, vfin, pbet)]   legacy: bets and raises pooled
    CELL = collections.defaultdict(list)   # (u, street, kind, size) -> [(hand id, strength percentile at the bet)]
    for h in F.values():
        if h['t'] < MIX or not h.get('act'): continue
        seats = {p['s']: p for p in (h['pl'] or [])}
        board = [card(c) for c in (h['cc'] or [])]
        if len(board) != 5: continue
        out = walk(h); ag = {j: (k, sz) for j, _, _, k, sz in aggressions(out)}
        for j, d in enumerate(out):
            s = seats.get(d['seat'])
            if not s or s['h'] or d['street'] not in ('turn', 'river') or d['org'] == 'forced': continue
            shown = (h.get('shown') or {}).get(s['u'])
            if not shown: continue
            hole = [card(c) for c in shown]; nb = 4 if d['street'] == 'turn' else 5
            # the legacy tripwire's reading (bets and raises pooled; publicNode toCall), kept byte-for-byte for comparison
            if a.mix_until is None or h['t'] < ts(a.mix_until):
                if d['act'] in ('bet', 'raise', 'all_in') and (not d['tc'] or d['amt'] > d['tc']):
                    callers = []
                    for e in out[j + 1:]:
                        if e['street'] != d['street'] or e['act'] == 'return': break
                        if seats.get(e['seat'], {}).get('h') and e['act'] in ('call', 'all_in'): callers.append(e)
                        if e['act'] in ('raise', 'bet') or (e['act'] == 'all_in' and e['amt'] > (e['tc'] or 0)): break
                    if callers:
                        vf = best(hole, board); vb = best(hole, board[:4]) if nb == 4 else vf
                        LEG[(s['u'], d['street'])].append((vb, vf, pct(hole, board[:nb])))
            # the cell reading: a bet or raise by its own arithmetic, called by a Horse, shown
            if j in ag:
                called = False
                for e in out[j + 1:]:
                    if e['street'] != d['street'] or e['act'] == 'return': break
                    if seats.get(e['seat'], {}).get('h') and (e['act'] == 'call' or (e['act'] in TO and e.get('added', 0) <= e['tocall'] + 1e-9)):
                        called = True; break
                    if e['act'] in TO and e.get('added', 0) > e['tocall'] + 1e-9: break
                if called:
                    kind, sz = ag[j]
                    CELL[(s['u'], d['street'], kind, sz)].append((h['id'], pct(hole, board[:nb])))

    # 2. changed decisions (and, for the reconcile, where the ON arm fired the option's acted receipts)
    acted_file = a.acted_receipts or os.path.join(os.path.dirname(os.path.abspath(__file__)), 'horse-option-acted-receipts.json')
    try: ACTED = (json.load(open(acted_file)).get('options') or {}).get(a.option)
    except (OSError, ValueError): ACTED = None
    akeys = set((ACTED or {}).get('keys') or []); apref = tuple((ACTED or {}).get('prefixes') or [])
    try: LIVE_STATE = {x['option']: x['state'] for x in json.load(open(os.path.join(a.replay, 'switch-live.json')))}.get(a.option, 'absent')
    except (OSError, ValueError): LIVE_STATE = 'unknown'
    ACTED_NODES = 0; JOB_HANDS = set()
    D = []; NODES = 0
    for r in rows:
        h = EXT.get(r['hand'])
        if not h: continue
        t = ts(h['createdAt'])
        if t < SINCE or (a.until and t >= ts(a.until)): continue
        NODES += 1
        JOB_HANDS.add(r['hand'])
        if any(x in akeys or (apref and x.startswith(apref)) for x in (r['arms']['on'].get('receipts') or [])):
            ACTED_NODES += 1
        off = norm(maj(r['arms'].get('fallback') or r['arms']['off'])); on = norm(maj(r['arms']['on'])); rec = norm(r['recorded'])
        if off == on: continue
        horse = {p['seat']: p['isHorse'] for p in h['players']}; uid = {p['seat']: p['userId'] for p in h['players']}
        acts = sorted(h['actions'], key=lambda x: x['ord'])
        street = None; last = None; me = None
        for x in acts:
            if x['ord'] == r['ord']: me = x; break
            if x.get('origin') == 'forced' or x['action'] == 'return': continue
            if x['stage'] != street: street = x['stage']; last = None
            pn = x.get('publicNode') or {}
            if x['action'] in ('bet', 'raise') or (x['action'] == 'all_in' and (not pn or float(x.get('amount') or 0) > float(pn.get('currentBet') or 0) + 1e-9)):
                last = x['seat']
        if me is None: continue
        pn = me.get('publicNode') or {}; tc = float(pn.get('toCall') or 0); pot = float(pn.get('pot') or 0); bb = float(h['bigBlind'])
        facing = r['street'] != 'preflop' and tc > 0 and last is not None
        bettor = uid.get(last) if facing else None
        g = 'none' if not facing else ('horse' if horse.get(last) else 'person')
        if not facing and r['street'] != 'preflop':
            # no bet faced (an opening bet or a check): against people when a person is still in the hand
            folded = {x['seat'] for x in acts if x['ord'] < r['ord'] and x['action'] == 'fold'}
            still = sorted(str(uid[s2]) for s2 in uid if s2 != r['seat'] and s2 not in folded and not horse.get(s2))
            if still: g = 'person'; bettor = still[0]
        dd = dict(hand=r['hand'], t=t, gv=h['variant'], fmt=('trn' if h.get('tournamentId') else 'cash'), street=r['street'], off=off, on=on, rec=rec, g=g, bettor=bettor,
                  change=off + '>' + on, live=('on' if rec == on else ('off' if rec == off else 'neither')), P=pot / bb, C=tc / bb)
        hf = F.get(r['hand'])
        fx = {x['u']: x for x in ((hf or {}).get('facts') or [])}
        hu = uid.get(r['seat'])
        # realised chips from the decision on, when the live hand took it
        if hf and hu in fx:
            out = walk(hf)
            e = out[r['ord'] - 1] if r['ord'] - 1 < len(out) else None
            if e and e['seat'] == r['seat']:
                dd['fromon'] = (float(fx[hu]['ret']) - (float(fx[hu]['inv']) - e['inv_before'])) / float(hf['bb'])
                ev = fx[hu].get('ev')
                dd['fromon_adj'] = (float(ev) + e['inv_before'] / float(hf['bb'])) if ev is not None else dd['fromon']
        # the estimate of a call the live Horse did not make
        callish = ('call', 'all_in')
        need_est = (dd['live'] == 'off' and off == 'fold' and on in callish) or (dd['live'] == 'on' and on == 'fold' and off in callish)
        if need_est and g == 'person' and r['street'] in ('turn', 'river') and hf:
            hc = [card(c) for c in (h['horseHoleCards'].get(hu) or [])]
            nb = 4 if r['street'] == 'turn' else 5
            board = [card(c) for c in (hf['cc'] or [])][:nb]
            out = walk(hf); seats = {p['s']: p for p in (hf['pl'] or [])}
            j0 = r['ord'] - 1
            ag = [x for x in aggressions(out) if x[0] < j0 and x[2] == r['street'] and x[1] == last]
            folded = {d['seat'] for d in out[:j0] if d['act'] == 'fold'}
            others = [s for s in seats if s not in folded and s != r['seat'] and s != last
                      and any(d['seat'] == s for d in out[:j0] if d['street'] == 'preflop')]
            if not hc or len(board) < nb: dd['why'] = 'no Horse cards or board'
            elif others: dd['why'] = 'multiway: not priced'
            elif not ag: dd['why'] = 'bet not found'
            else:
                _, _, st, kind, sz = ag[-1]
                dd['cell'] = f'{st} {kind} {sz}'
                L = [x for x in CELL.get((bettor, st, kind, sz), []) if x[0] != r['hand']]; src = 'own cell'
                if len(L) < 10:
                    L = [x for (u, s2, k2, _), v in CELL.items() if u == bettor and s2 == st and k2 == kind for x in v if x[0] != r['hand']]; src = 'own street and line'
                if len(L) < 5:
                    L = [x for (u, s2, k2, _), v in CELL.items() if u != bettor and s2 == st and k2 == kind for x in v if x[0] != r['hand']]; src = 'other people, street and line'
                if not L: dd['why'] = 'no shown range'
                else:
                    tab = equity_table(hc, board)
                    P, C = dd['P'], dd['C']
                    sign = 1 if dd['live'] == 'off' else -1
                    dd['X'] = [sign * (eq_at(tab, p) * (P + C) - C) for _, p in L]
                    seen = collections.Counter(); dd['Xh'] = []
                    for hid, _ in L: dd['Xh'].append(f'{hid}#{seen[hid]}'); seen[hid] += 1
                    dd['Xkey'] = (bettor if src.startswith('own') else 'POOL', st, kind, sz if src == 'own cell' else 'ALL')
                    dd['src'] = f'{src} n {len(L)}'
            # legacy method A (tripwire), fold->call only
            if dd['live'] == 'off' and hc and len(board) >= nb:
                v = best(hc, board)
                key = (bettor, r['street'])
                Lg = LEG.get(key, [])
                D.append(dd); dd['_leg'] = (v, Lg, key); continue
        D.append(dd)
    JR = [r for r in rows if r.get('hand') in JOB_HANDS]
    _acted = lambda r: any(x in akeys or (apref and x.startswith(apref)) for x in ((r['arms'].get('on') or {}).get('receipts') or []))
    # THE SELF-CHECK (inputs24): the live arm against the live actions, BEFORE any figure is built. By game and format
    # (replay35): only the changed decisions of a cell that reproduces are counted below; the others are named, not valued.
    arm_names = set()
    for r in JR: arm_names.update((r.get('arms') or {}).keys())
    LA = live_arm_of(arm_names, LIVE_STATE)
    game = lambda r: game_of_hand(EXT[r['hand']])
    def floored_plain(r):
        for x in EXT[r['hand']]['actions']:
            if x['ord'] == r['ord']: return float((x.get('publicNode') or {}).get('vpipFloor') or 0) > 0
        return False
    build_of = lambda r: EXT[r['hand']].get('engineBuild')
    PREFIELD = prefield_builds(JR, floored_plain, build_of)
    floored = lambda r: ('prefield' if build_of(r) in PREFIELD else True) if floored_plain(r) else False
    acted_cells = {f"{game(r)} {r['street']}" for r in JR if _acted(r)}
    SC = self_check(JR, LA, acted_cells, floored, game)
    SC['own_vpip_prefield'] = None
    if PREFIELD:
        later = sorted(EXT[r['hand']].get('endedAt') or '' for r in JR if floored_plain(r) and r.get('ownVpip') == 'recorded')
        last_old = max((EXT[r['hand']].get('endedAt') or '') for r in JR if build_of(r) in PREFIELD)
        SC['own_vpip_prefield'] = dict(builds=sorted(PREFIELD), nodes=sum(PREFIELD.values()), last_old_hand=last_old,
                                       first_hand_with_ov=later[0] if later else None)
    SC['own_vpip_unreadable'] = sum(1 for r in JR if r.get('ownVpip') == 'unreadable')
    SC_OK = SC['status'] in ('PASS', 'PART')
    cell_of = lambda d: f"{d['gv']} {d['fmt']} {d['street']}"
    D_ALL = D
    OUTSIDE = collections.Counter()
    if SC_OK:
        # a changed decision counts only in a cell that reproduces; a cell with no self-check row at all is not one
        OUTSIDE = collections.Counter(cell_of(d) for d in D_ALL if cell_of(d) not in SC['cells'] or cell_of(d) in SC['not_judgeable'])
        D = [d for d in D_ALL if cell_of(d) in SC['cells'] and cell_of(d) not in SC['not_judgeable']]
    SC['changed_outside_the_judged_cells'] = dict(OUTSIDE)
    JUDGED_GAMES = {game_of_cell(c) for c in SC['judged']}
    # the receipt reconcile reads the hands of the games that are judged (PART); every job hand otherwise
    REC_HANDS = {h for h in JOB_HANDS if game_of_hand(EXT[h]) in JUDGED_GAMES} if SC['status'] == 'PART' else JOB_HANDS
    # the dominant person (the bettor in most changed decisions facing a person)
    cnt = collections.Counter(d['bettor'] for d in D if d['g'] == 'person')
    TOP, topn = (cnt.most_common(1)[0] if cnt else (None, 0))
    # legacy pool (other people) and mix choice exactly as the tripwire
    POOL = collections.defaultdict(list)
    for (u, st), L in LEG.items():
        if u != TOP: POOL[st] += L
    for d in D:
        if '_leg' in d:
            v, Lg, (u, st) = d.pop('_leg')
            if u != TOP and len(Lg) < 5: Lg, k = POOL.get(st, []), ('POOL', st)
            else: k = (u, st)
            if Lg:
                d['A'] = [(1.0 if v > x[0] else (0.5 if v == x[0] else 0.0)) * (d['P'] + d['C']) - d['C'] for x in Lg]
                d['Akey'] = k
    # 3. per-decision value
    for d in D:
        if d['live'] == 'on' and d['off'] == 'fold' and 'fromon_adj' in d: d['value'], d['method'] = d['fromon_adj'], 'realised'
        elif d['live'] == 'off' and d['off'] in ('call', 'all_in') and d['on'] == 'fold' and 'fromon_adj' in d: d['value'], d['method'] = -d['fromon_adj'], 'realised'
        elif 'X' in d: d['value'], d['method'] = sum(d['X']) / len(d['X']), 'estimated'
        else: d['method'] = 'unvalued'

    def summary(sel):
        val = [d for d in sel if d['method'] != 'unvalued']
        n, m, se_s = mse([d['value'] for d in val])
        est = [d for d in val if d['method'] == 'estimated']
        _, _, se_mix_tot = boot_total(est, 'X') if est else (0, 0, 0.0)
        se = math.sqrt(se_s ** 2 + (se_mix_tot / n) ** 2) if n > 1 else None
        return dict(changed=len(sel), added=sum(1 for d in sel if d['off'] == 'fold' and d['on'] != 'fold'),
                    removed=sum(1 for d in sel if d['on'] == 'fold' and d['off'] != 'fold'),
                    valued=n, realised=sum(1 for d in val if d['method'] == 'realised'), estimated=len(est),
                    mean=m if n else None, se=se,
                    unvalued=dict(collections.Counter(d.get('why', d['change'] + ' live ' + d['live']) for d in sel if d['method'] == 'unvalued')))
    people = [d for d in D if d['g'] == 'person']
    res = dict(option=a.option, since=a.since, mix_since=a.mix_since, replay_nodes=NODES, changed_total=len(D),
               changes={' '.join(k): v for k, v in collections.Counter((d['gv'], d['g'], d['street'], d['change'], 'live ' + d['live']) for d in D).most_common()},
               top_person_key=(hashlib_key(TOP) if TOP else None), top_share=(topn / len(people) if people else 0),
               people=summary(people), people_without_top=summary([d for d in people if d['bettor'] != TOP]),
               top=summary([d for d in people if d['bettor'] == TOP]),
               not_facing_a_person=summary([d for d in D if d['g'] != 'person']))
    # legacy line (validation against the Dec 10 tripwire)
    leg = {}
    for gv in sorted(set(d['gv'] for d in D)):
        FC = [d for d in D if d['gv'] == gv and d['g'] == 'person' and d['bettor'] == TOP and d['change'] in ('fold>call', 'fold>all_in')
              and d['live'] == 'off' and d['street'] in ('turn', 'river')]
        calls = [d for d in FC if 'A' in d]
        if FC:
            n, tot, se = boot_total(calls, 'A')
            leg[gv] = dict(added_calls=len(FC), turn=sum(d['street'] == 'turn' for d in FC), river=sum(d['street'] == 'river' for d in FC),
                           priced=n, mean=tot / n if n else None, se=se / n if n else None)
    res['legacy_tripwire_method_A_top_person'] = leg
    LIVE = {}
    for hid, hf in F.items():
        if hf['t'] < SINCE or (a.until and hf['t'] >= ts(a.until)): continue
        if SC['status'] == 'PART' and hid in JOB_HANDS and hid not in REC_HANDS: continue
        got = [str(x.get('r')) for x in (hf.get('rec') or []) if str(x.get('r', '')).startswith(a.option + ':')]
        if got: LIVE[hid] = got
    REPLAY_ACTED, REPLAY_MOST = replay_receipt_hands([r for r in rows if r['hand'] in REC_HANDS], a.option)
    rc = reconcile(a.option, LIVE_STATE, ACTED, LIVE, REPLAY_ACTED, REC_HANDS, most=REPLAY_MOST, texts=TEXTS, writer=WRITER, read=ACTED_NODES)
    rc['replay_acted_nodes'] = ACTED_NODES
    res['reconcile'] = rc
    res['self_check'] = SC
    res['memory_arm'] = MARM
    res['solver_store_missing'] = NOSTORE
    UNK = rc['status'] == 'UNKNOWN' or not SC_OK or MARM != 'per-horse' or NOSTORE
    shown = (lambda n: 'UNKNOWN' if UNK else n)
    lines = [f"OPTION GUARD (replay) {a.option}: since {cst(SINCE).strftime('%b %d %I:%M %p')} CST, shown mix since {cst(MIX).strftime('%b %d %I:%M %p')} CST; replay nodes {NODES}, changed {shown(len(D))}"]
    lines.append(f"  MEMORY {MARM}: {MSAYS}")
    # THE HORSE-ONLY HANDS (replay35, 2026-12-25): a live Horse learns every hand it is dealt; a pull that holds the people
    # hands only gives the replay a memory of other Horses many times shorter than the live one. Report only.
    HM = history_meta(a.replay)
    res['history'] = HM
    lines.append('  HISTORY ' + history_says(HM))
    PR = next((r['meta'].get('platformRows') for r in ROWS_META if isinstance(r.get('meta'), dict)), None)
    res['platform_rows'] = PR
    lines.append('  PLATFORM ROWS ' + platform_rows_says(PR))
    pc = lambda f: f"{100 * f['excess']:+.1f}% +/- {100 * (f['se'] or 0):.1f} (n {f['n']})"
    tot = sum(c['n'] for c in SC['cells'].values())
    if SC.get('exact_nodes'):
        lines.append(f"  LIVE DRAW: {SC['exact_nodes']} of {tot} self-check decisions were replayed on the live decision's own draw seed (record rs) and compared exactly; the others as rates over the replay's seeds. " + '; '.join(f"{l.split(':')[1].strip()}: {pc(f)}" for l, f in sorted(SC['draw'].items())))
    lines.append(f"  SELF-CHECK {SC['status']}: the live arm `{LA}` replayed against the live actions on {tot} decisions; excess disagreement "
                 f"(seed-vs-seed agreement minus live-vs-seed, declared at most {100 * SELF_CHECK_MAX_EXCESS:.0f}% or within {SELF_CHECK_Z:.0f} SE) in the option's cells: "
                 + '; '.join(f"{c} {100 * SC['cells'][c]['excess']:+.1f}% +/- {100 * (SC['cells'][c]['se'] or 0):.1f} (n {SC['cells'][c]['n']})" for c in sorted(SC['scope'])))
    for nm in SC['named']:
        lines.append(f"    {nm['cell']} ({nm.get('why') or 'FAIL'}): the excess sits with '{nm['input']}' ({100 * nm['excess']:+.1f}%, n {nm['n']})")
    if SC['games']:
        lines.append('    by game and format, every street: ' + '; '.join(f"{g} {pc(f['all'])}" for g, f in sorted(SC['games'].items())))
    if SC['status'] == 'PART':
        lines.append(f"    JUDGED ONLY IN: {', '.join(SC['judged'])}. Every count and value below is of these cells alone.")
    nj_scope = {c: w for c, w in SC['not_judgeable'].items() if c in SC['scope']}
    if nj_scope and SC_OK:
        lines.append('    NOT JUDGEABLE (no figure of these cells is below): ' + '; '.join(f"{c}: {w}" + (f" [{OUTSIDE[c]} changed decisions left out]" if OUTSIDE.get(c) else '') for c, w in sorted(nj_scope.items())))
    other_out = sum(v for c, v in OUTSIDE.items() if c not in nj_scope)
    if other_out:
        lines.append(f"    {other_out} changed decisions sit in cells the option's own receipts never fire in and that do not reproduce or have no live record: left out, never valued.")
    # A TOURNAMENT DECISION'S CONTEXT IS ONLY PARTLY STORED (replay35, 2026-12-25). The live decision reads the payout curve,
    # the field's stacks, each seat's feed stack, the average stack and the next blind level (ServerTableEngineTurns
    # gameState.tournament); the stored public stage keeps flags and counts only, and no record keeps the rest. Dec 21-25
    # PLO spins and heads-up sit and gos: excess +4.9% (n 1,904); the short-handed first-in rule alone +27.8% +/- 5.0 (n 84),
    # and -0.8% with a context DERIVED from the table's own stacks. Named here so a tournament cell that is NOT JUDGEABLE
    # says which input no replay holds (docs/horse-root-causes.d/a-replayed-tournament-decision-has-no-payout-curve-or-field-stacks.md).
    TRN = sorted(c for c in SC['scope'] if game_of_cell(c).endswith(' trn'))
    res['tournament_context'] = TOURNAMENT_CONTEXT_SAYS if TRN else None
    TCC = tournament_context_counts([r for r in JR if game(r).endswith(' trn')]) if TRN else {}
    res['tournament_context_records'] = TCC or None
    if TRN:
        lines.append(f"  TOURNAMENT CONTEXT ({len(TRN)} tournament cells in the option's scope): {TOURNAMENT_CONTEXT_SAYS}")
        if tournament_context_line(TCC): lines.append(f"    {tournament_context_line(TCC)}")
    if SC.get('own_vpip_prefield'):
        pf = SC['own_vpip_prefield']
        lines.append(f"  WINDOW STARTS BEFORE THE RECORD FIELD: {pf['nodes']} floored decisions of {len(pf['builds'])} engine build(s) "
                     f"({', '.join(b[:10] for b in pf['builds'])}) carry no own-VPIP read (ov) at all: those builds are older than the field and no "
                     f"replay can reproduce their floored decisions. Their last job hand ended {central_of(pf['last_old_hand'])}; the first floored hand "
                     f"WITH the read ended {central_of(pf['first_hand_with_ov']) if pf['first_hand_with_ov'] else '(none in this window)'}. "
                     f"Re-run with --since after the old builds.")
    if SC.get('own_vpip_unreadable'):
        lines.append(f"  RECORD ALTERED ON THE WAY: {SC['own_vpip_unreadable']} decisions carry an own-VPIP read (ov) the replay could not pin; "
                     f"they were replayed without the figure the live decision read. Pull the records again (the pull copies each field whole).")
    if rc['status'] == 'NOT_APPLICABLE':
        lines.append(f"  RECONCILE not applicable: {rc['reason']}")
    else:
        lines.append(f"  RECONCILE {rc['status']}: live receipt hands {rc.get('live_receipt_hands', 'n/a')}, replay hands with a change by the option {rc.get('replay_acted_hands', 'n/a')} (rule read at {ACTED_NODES} nodes), both {rc.get('both', 'n/a')}; {rc['reason']}")
    try: PRE = json.load(open(os.path.join(a.replay, 'preempted.json')))
    except (OSError, ValueError): PRE = []
    PC = pair_counts([r for r in JR if f"{game(r)} {r['street']}" in SC['cells'] and f"{game(r)} {r['street']}" not in SC['not_judgeable']] if SC_OK else JR, norm, maj)
    if PC is not None:
        res['preemption'] = dict(PC, preempted=PRE, option_changed=len(D))
        lines.append(f"  PRE-EMPTION: {a.option} acts first on decisions of {', '.join(PRE) or '(none named)'}; the off arm keeps them on. "
                     f"Changed by {a.option} alone {shown(len(D))}; by the pair together vs neither {shown(PC['pair_changed'])}; "
                     f"of those, made the same by the fallback when {a.option} is off {shown(PC['covered'])}; fallback alone vs neither {shown(PC['fallback_changed'])}")
    # the receipt reconcile's own reading (dead24): the disagreeing hands split by whether the seeds split at the node
    rc_extra = {}; rc_why = rc['reason']
    if rc['status'] not in ('REPRODUCED', 'NOT_APPLICABLE'):
        dis = set(rc.get('live_only') or []) | set(rc.get('replay_only') or []) | set(rc.get('wrong_action') or [])
        mixed, unan = split_by_seeds(dis, JR, _acted, lambda k: {'bet': 'raise', 'allin': 'all_in'}.get(str(k), str(k)))
        rc_extra = dict(mixed_hands=mixed, unanimous_hands=unan)
        if dis:
            rc_why = (f"{rc['reason']}; of the {len(dis)} disagreeing hands in the job, {len(mixed)} have a node the replay's seeds split on "
                      f"at the node that matters (the action is drawn at random there: a replay cannot follow the live draw) and {len(unan)} are the same on every seed there "
                      f"(no split in the replay's seeds at that node; whether the inputs differ is the SELF-CHECK's question, not this split's)")
    if MARM != 'per-horse':
        res['verdict'] = dict(status='NOT JUDGEABLE', reason=f"memory arm {MARM}: {MSAYS}; run the replay on the per-Horse memory", inputs=['opponent memory'], **rc_extra)
    elif NOSTORE:
        res['verdict'] = dict(status='NOT JUDGEABLE', reason="the replay ran without the solver open-node store or the push/fold charts a live Hold'em decision reads; run it with --solver-store and --push-fold-charts", inputs=['solver open-node store', 'push/fold charts'], **rc_extra)
    elif SC['status'] == 'FAIL':
        why = ('the replay does not reproduce its own live arm: ' + '; '.join(f"{nm['cell']} excess {100 * nm['excess']:+.1f}% with {nm['input']}" for nm in SC['named'])
               + f" (cells failing: {', '.join(SC['failing'])}); receipt reconcile {rc['status']}: {rc_why}")
        res['verdict'] = dict(status='NOT JUDGEABLE', reason=why, inputs=[nm['input'] for nm in SC['named']], **rc_extra)
    elif SC['status'] == 'TOO FEW':
        res['verdict'] = dict(status='NOT JUDGEABLE', reason=f"the self-check has fewer than {SELF_CHECK_MIN_NODES} live decisions in the option's cells, so whether the replay reproduces production is unknown; receipt reconcile {rc['status']}: {rc_why}", inputs=[], **rc_extra)
    elif rc['status'] in ('REPRODUCED', 'NOT_APPLICABLE'):
        res['verdict'] = dict(status='JUDGED', reason=rc['reason'] + f"; self-check {SC['status']}", judged_cells=SC['judged'],
                              not_judgeable_cells={c: w for c, w in SC['not_judgeable'].items() if c in SC['scope']})
        if SC['status'] == 'PART':
            res['verdict']['reason'] = (f"in {', '.join(SC['judged'])} ONLY; NOT JUDGEABLE in "
                                        + '; '.join(f"{c} ({w})" for c, w in sorted(res['verdict']['not_judgeable_cells'].items())) + '; ' + res['verdict']['reason'])
    else:
        res['verdict'] = dict(status='NOT JUDGEABLE', reason=rc_why, **rc_extra)
    lines.append(f"  VERDICT: {res['verdict']['status']}: {res['verdict']['reason']}")
    PART_JUDGED = res['verdict']['status'] == 'JUDGED' and SC['status'] == 'PART'
    res['exit'] = EXIT_UNKNOWN if UNK else (EXIT_PART if PART_JUDGED else 0)
    if PART_JUDGED and not UNK:
        lines.append(f"  PART: judged in {len(SC['judged'])} of {len(SC['scope'])} cells of the option; the others are named above and no figure of theirs is below. Exit {EXIT_PART} (report written, flags to watch), not 0.")
    if UNK:
        lines.append(f"  UNKNOWN: {'the replay did not decide from the per-Horse memory a live Horse holds; ' if MARM != 'per-horse' else ''}the replay does not reproduce {'its own live arm (SELF-CHECK) and ' if not SC_OK else ''}{'this option' + chr(39) + 's live receipts' if rc['status'] == 'UNKNOWN' else 'what production did'}, so NOTHING below is a result (the replay counted {len(D_ALL)} changed; that number, a zero included, proves nothing). Exit {EXIT_UNKNOWN}.")
        for k in ('live_only', 'replay_only', 'wrong_action'):
            if rc.get(k): lines.append(f"    {k.replace('_', ' ')}: {' '.join(x[:8] for x in rc[k][:12])}")
    for k, lab in (('people', 'vs people'), ('people_without_top', 'vs people without the top person'), ('top', 'vs the top person'), ('not_facing_a_person', 'not facing a person')):
        s = res[k]
        ms = (f"{s['mean']:+.1f} +/- {s['se']:.1f} bb" if s['se'] is not None else f"{s['mean']:+.1f} bb (one decision)") if s['valued'] else 'n/a'
        lines.append(f"  {lab:34s} changed {shown(s['changed'])} (added {s['added']}, removed {s['removed']}); valued {s['valued']} (realised {s['realised']}, estimated {s['estimated']}): {ms}; unvalued {s['unvalued']}")
    lines.append(f"  top person {res['top_person_key']} share of changed decisions vs people {100 * res['top_share']:.0f}%")
    for gv, l in leg.items():
        ms = f"mean {l['mean']:+.1f} +/- {l['se']:.1f}" if l['priced'] else 'n=0'
        lines.append(f"  legacy tripwire method A ({gv}, top person, never the verdict): added turn/river calls n={l['added_calls']} (turn {l['turn']}, river {l['river']}); priced {l['priced']} {ms}")
    print('\n'.join(lines))
    if a.json:
        json.dump(dict(res, decisions=[{k: v for k, v in d.items() if k not in ('X', 'Xh', 'A', 'Xkey', 'Akey', 'bettor')} | {'bettor_key': hashlib_key(d['bettor']) if d['bettor'] else None} for d in D]),
                  open(a.json, 'w'), default=str, indent=1)
    return res['exit']


def hashlib_key(u):
    import hashlib
    return hashlib.md5(str(u).encode()).hexdigest()[:10]


def selftest():
    hc = [card(c) for c in ('As', 'Ad', 'Kh', 'Kc')]
    board = [card(c) for c in ('2s', '7d', '9c', 'Jh', '3s')]
    tab = equity_table(hc, board, m=60)
    assert len(tab) == 60 and all(0 <= p <= 1 and 0 <= e <= 1 for p, e in tab)
    assert eq_at(tab, 0.0) > eq_at(tab, 1.0)     # beats the weakest holdings more often than the strongest
    assert best([card('As'), card('Ks')], [card(c) for c in ('Qs', 'Js', 'Ts', '2d', '3c')])[0] == 8
    assert omaha(hc, board)[0] == 1                # one pair: aces (Omaha uses exactly two hole cards)
    h = {'act': [[1, 'sb', 1, 'preflop', 'forced'], [2, 'bb', 2, 'preflop', 'forced'], [1, 'call', 1, 'preflop', 'player'],
                 [2, 'check', 0, 'preflop', 'horse_policy'], [1, 'bet', 3, 'flop', 'player'], [2, 'raise', 12, 'flop', 'horse_policy']]}
    out = walk(h); ag = aggressions(out)
    assert [(x[1], x[3], x[4]) for x in ag] == [(1, 'bet', '56-80'), (2, 'raise', '81-100')], ag
    n, tot, se = boot_total([{'X': [1.0, 3.0], 'Xkey': 'a'}, {'X': [2.0], 'Xkey': 'b'}], 'X', B=200)
    assert n == 2 and abs(tot - 4.0) < 1e-9 and se > 0
    # two calls priced against one bettor cell h1..h4: the first call's own hand h1 is in the cell and left out of its
    # list, the second call's own hand is not, so their lists differ in length (main read past the shorter one)
    one = {'X': [1.0, 2.0, 3.0], 'Xh': ['h2#0', 'h3#0', 'h4#0'], 'Xkey': ('p', 'river', 'bet', '81-100')}
    two = {'X': [5.0, 1.0, 2.0, 3.0], 'Xh': ['h1#0', 'h2#0', 'h3#0', 'h4#0'], 'Xkey': ('p', 'river', 'bet', '81-100')}
    for calls in ([one, two], [two, one]):
        n, tot, se = boot_total(calls, 'X', B=300)
        assert n == 2 and abs(tot - (2.0 + 2.75)) < 1e-9 and 0 < se < 3, (tot, se)
    lone = {'X': [7.0], 'Xh': ['h9#0'], 'Xkey': 'q'}   # a one-entry list keeps its value whatever the draw
    assert boot_total([lone, {'X': [1.0], 'Xh': ['h8#0'], 'Xkey': 'q'}], 'X', B=50)[1] == 8.0
    # reconcile: an option that is not on live has nothing to compare; one with no acted receipt cannot be compared
    A = {'keys': ['k'], 'prefixes': []}
    assert reconcile('o', 'off', A, {}, {}, set())['status'] == 'NOT_APPLICABLE'
    assert reconcile('o', 'on', None, {}, {}, set())['status'] == 'UNKNOWN'
    assert reconcile('o', 'on', {'keys': [], 'prefixes': []}, {}, {}, set())['status'] == 'UNKNOWN'
    job = {f'h{i}' for i in range(20)}
    # nothing live, nothing in the replay: a true zero
    assert reconcile('o', 'on', A, {}, {}, job)['status'] == 'REPRODUCED'
    # the cheap-call shape (Dec 14-16): 12 live hands all in the replay with the same action, one replay-only hand
    live = {f'h{i}': ['o:none>call'] for i in range(12)}; rep_ = {f'h{i}': [('call', 'call')] for i in range(13)}
    r = reconcile('o', 'on', A, live, rep_, job); assert r['status'] == 'REPRODUCED' and r['disagree'] == 1 and r['allowed'] == 2, r
    # the river-bluff shape: 5 live, 6 replay, 2 shared
    live = {f'h{i}': ['o:check>bet'] for i in range(5)}; rep_ = {f'h{i}': [('raise', 'raise')] for i in range(3, 9)}
    r = reconcile('o', 'on', A, live, rep_, job); assert r['status'] == 'UNKNOWN' and r['disagree'] == 7 and r['both'] == 2, r
    # the same hands but the replay's ON arm plays another action than the live hand recorded
    live = {f'h{i}': ['o:check>bet'] for i in range(6)}; rep_ = {f'h{i}': [('raise', 'check')] for i in range(6)}
    r = reconcile('o', 'on', A, live, rep_, job); assert r['status'] == 'UNKNOWN' and len(r['wrong_action']) == 6, r
    # a live receipt hand outside the job is reported, never counted as a disagreement
    r = reconcile('o', 'on', A, {'zz': ['o:none>call']}, {}, job); assert r['status'] == 'REPRODUCED' and r['live_receipt_hands_not_in_the_job'] == 1, r
    # like with like (checkgap24): a receipt that changed nothing counts on neither side, a size change does
    assert receipt_changed('o:check>bet') and receipt_changed('o:none>call') and receipt_changed('o:bet>bet') and not receipt_changed('o:check>check') and not receipt_changed('o:fold>fold')
    assert reconcile('o', 'on', A, {'h1': ['o:check>check']}, {}, job)['live_receipt_hands'] == 0
    node = lambda h, per, ks: {'hand': h, 'recorded': 'raise', 'arms': {'on': {'handReceipts': per, 'seeds': [{'k': k} for k in ks]}}}
    any_, most = replay_receipt_hands([node('h1', [['o:check>bet'], [], []], ['raise', 'check', 'check']), node('h2', [['o:check>bet'], ['o:check>bet'], ['p:check>bet']], ['raise'] * 3), node('h3', [['o:check>check']] * 3, ['check'] * 3)], 'o')
    assert set(any_) == {'h1', 'h2'} and most == {'h2'} and any_['h1'] == [('raise', 'raise')], (any_, most)
    # live coverage has its own floor: 7 of 10 live hands is refused although 3 of 40 disagreements are within the tolerance
    big = {f'h{i}' for i in range(60)}; live = {f'h{i}': ['o:check>bet'] for i in range(10)}
    rep_ = {f'h{i}': [('raise', 'raise')] for i in range(3, 10)}
    r = reconcile('o', 'on', A, live, rep_, big); assert r['status'] == 'UNKNOWN' and r['covered'] == 7 and r['coverage_needed'] == 8 and 'reproduces 7 of the 10' in r['reason'], r
    # an option that keeps no per-hand receipt is never reproduced by silence, whether or not the replay changed a decision
    r = reconcile('o', 'on', A, {}, {}, job, writer=False, read=4); assert r['status'] == 'UNKNOWN' and 'keeps no per-hand receipt' in r['reason'], r
    assert reconcile('o', 'on', A, {}, {}, job, read=4)['status'] == 'REPRODUCED'
    # an output from before the texts is not compared
    assert reconcile('o', 'on', A, {}, {}, job, texts=False)['status'] == 'UNKNOWN'
    assert same_action('bet', 'raise') and same_action('all_in', 'call') and same_action('raise', 'all_in') and not same_action('check', 'raise') and not same_action('all_in', 'fold')
    # pair arms: the option bets at 3 nodes; the pre-empted option makes the same bet at 1 when the option is off
    nm = lambda x: x
    mj = lambda arm: max(arm['kinds'], key=arm['kinds'].get)
    arm = lambda k: {'kinds': {k: 3}}
    rows = [{'hand': 'a', 'arms': {'off': arm('check'), 'fallback': arm('check'), 'on': arm('raise')}},
            {'hand': 'b', 'arms': {'off': arm('check'), 'fallback': arm('check'), 'on': arm('raise')}},
            {'hand': 'c', 'arms': {'off': arm('check'), 'fallback': arm('raise'), 'on': arm('raise')}},
            {'hand': 'd', 'arms': {'off': arm('check'), 'fallback': arm('check'), 'on': arm('check')}}]
    pc = pair_counts(rows, nm, mj)
    assert pc == dict(pair_changed=3, fallback_changed=1, covered=1, covered_hands=['c']), pc
    assert pair_counts([{'hand': 'a', 'arms': {'off': arm('check'), 'on': arm('raise')}}], nm, mj) is None
    # only the option's streets are read, and a split there counts only where a seed plays other than the live hand
    ac = lambda r: 'k' in (r['arms']['on'].get('receipts') or [])
    rs = [{'hand': 'a', 'street': 'river', 'recorded': 'raise', 'arms': {'on': {'kinds': {'raise': 2, 'check': 1}}}},
          {'hand': 'b', 'street': 'river', 'recorded': 'raise', 'arms': {'on': arm('check')}},
          {'hand': 'c', 'street': 'preflop', 'recorded': 'call', 'arms': {'on': {'kinds': {'call': 2, 'fold': 1}}}},
          {'hand': 'd', 'street': 'river', 'recorded': 'check', 'arms': {'on': {'kinds': {'raise': 3}, 'receipts': ['k']}}}]
    assert split_by_seeds({'a', 'b', 'c', 'd'}, rs, ac) == (['a'], ['b', 'c', 'd']), split_by_seeds({'a', 'b', 'c', 'd'}, rs, ac)
    # the self-check (inputs24): the live arm against the live actions
    assert draw_gap({'check': 3}, 'check') == (1.0, 1.0)
    lg, sg = draw_gap({'check': 2, 'raise': 1}, 'bet'); assert abs(lg - 1 / 3) < 1e-9 and abs(sg - 1 / 3) < 1e-9
    assert draw_gap({'check': 1}, 'check') is None
    assert live_arm_of({'off', 'on'}, 'on') == 'on' and live_arm_of({'off', 'fallback', 'on'}, 'off') == 'fallback'
    assert live_arm_of({'off', 'on'}, 'shadow') == 'off' and live_arm_of({'off', 'on'}, 'on_shadow') == 'on'
    def mkrow(i, kinds, rec, hud):
        return {'hand': f'h{i}', 'ord': 2, 'street': 'river', 'recorded': rec, 'arms': {'on': {'kinds': kinds}},
                'liveHud': hud, 'inputs': {'or': [[1, 4]], 'recordedOr': [[1, 4]]}, 'ownVpip': 'none_recorded'}
    fam = lambda r: 'plo'; nofloor = lambda r: False
    # a live record that carried the worker's process mind (membug25): its own label, never "differs from live"
    big = mkrow(1, {'check': 3}, 'check', False); big['inputs'] = {'or': [[1, 4]], 'recordedOr': [[1, 163549], [2, 78]]}
    assert node_inputs(big, False)[0] == OR_NOT_A_VIEW_LABEL, node_inputs(big, False)
    assert node_inputs(mkrow(2, {'check': 3}, 'check', False), False)[0] == 'opponent record (or): as live'
    # replay33: an own-VPIP read the replay could not pin and a floored build older than the field each get their own label
    unread = mkrow(3, {'check': 3}, 'check', False); unread['ownVpip'] = 'unreadable'
    assert node_inputs(unread, False)[2] == OWN_VPIP_UNREADABLE_LABEL and node_inputs(unread, True)[2] == OWN_VPIP_UNREADABLE_LABEL
    assert node_inputs(mkrow(4, {'check': 3}, 'check', False), 'prefield')[2] == OWN_VPIP_PREFIELD_LABEL
    assert node_inputs(mkrow(4, {'check': 3}, 'check', False), True)[2] == 'own VPIP: floored, NOT in the record'
    early = mkrow(5, {'call': 3}, 'fold', False); early['earlyLook'] = {'saw': 4, 'replayed': 6}
    assert node_inputs(early, False)[3] == EARLY_LOOK_LABEL
    early['earlyLook'] = {'saw': 6, 'replayed': 6}; assert len(node_inputs(early, False)) == 3
    early['earlyLook'] = {'saw': 4, 'replayed': 4, 'atTurn': 6, 'checked': 5}; assert node_inputs(early, False)[3] == EARLY_LOOK_REBUILT_LABEL
    early['earlyLook'] = {'saw': 4, 'replayed': 6, 'refused': 'the engine differs at action 3: pot 5 v 6'}; assert node_inputs(early, False)[3] == EARLY_LOOK_LABEL
    oldb = [dict(mkrow(2000 + i, {'call': 3}, 'call', False), build='old') for i in range(12)]
    newb = [dict(mkrow(3000 + i, {'call': 3}, 'call', False), build='new', ownVpip='recorded' if i else 'none_recorded') for i in range(12)]
    few = [dict(mkrow(4000 + i, {'call': 3}, 'call', False), build='few') for i in range(3)]
    assert prefield_builds(oldb + newb + few, lambda r: True, lambda r: r['build']) == {'old': 12}
    assert prefield_builds(oldb, lambda r: False, lambda r: r['build']) == {}
    assert central_of('2026-12-22T04:06:09.394+00:00') == 'Dec 21 10:06 PM CST' and central_of('x') == 'x'
    # a random 50/50 node the live Horse drew either way: no excess, PASS
    ok = [mkrow(i, {'check': 2, 'raise': 1} if i % 2 else {'check': 1, 'raise': 2}, 'check' if i % 3 else 'bet', False) for i in range(200)]
    sc = self_check(ok, 'on', {'plo river'}, nofloor, fam); assert sc['status'] == 'PASS', sc['cells']
    # the live Horse bet where every seed checks, at nodes with a live HUD packet the replay did not install: FAIL, named
    bad = ok + [mkrow(1000 + i, {'check': 3}, 'bet', True) for i in range(60)]
    sc = self_check(bad, 'on', {'plo river'}, nofloor, fam)
    assert sc['status'] == 'FAIL' and sc['failing'] == ['plo river'], sc
    assert sc['named'][0]['input'] == 'HUD packet: live, NOT replayed (no --hud-asof)', sc['named']
    # a cell the option never acts in does not decide (scope), and too few nodes is TOO FEW, never PASS
    assert self_check(bad, 'on', {'plo flop'}, nofloor, fam)['status'] == 'FAIL'  # no acted cell found: every cell is in scope
    assert self_check(ok[:10], 'on', {'plo river'}, nofloor, fam)['status'] == 'TOO FEW'
    # BY GAME AND FORMAT (replay35): a game that reproduces is judged beside one that does not, which stays NOT JUDGEABLE.
    # The old family cell pooled the two: 200 clean PLO5 nodes and 60 broken PLO4 nodes read as one failing "plo river".
    gm = lambda r: r['game']
    p5 = [dict(r, game='plo5 cash') for r in ok]; p4 = [dict(mkrow(1000 + i, {'check': 3}, 'bet', True), game='plo4 cash') for i in range(60)]
    sc = self_check(p5 + p4, 'on', {'plo5 cash river', 'plo4 cash river'}, nofloor, gm)
    assert sc['status'] == 'PART' and sc['judged'] == ['plo5 cash river'] and sc['failing'] == ['plo4 cash river'], sc
    assert sc['not_judgeable']['plo4 cash river'].startswith('FAIL') and sc['named'][0]['cell'] == 'plo4 cash river', sc
    assert self_check(p5 + p4, 'on', {'plo5 cash river'}, nofloor, gm)['status'] == 'PASS'      # the option never acts in PLO4
    assert self_check(p5 + p4, 'on', {'plo4 cash river'}, nofloor, gm)['status'] == 'FAIL'
    # the bar is the same one: the pooled family of the old reading fails on these rows exactly as it did
    assert self_check(p5 + p4, 'on', {'plo river'}, nofloor, fam)['status'] == 'FAIL'
    # a failing game is never rescued by its streets: 20 broken nodes on each of four streets (each street under the
    # 30-node floor on its own) fail together as the game, and every one of its cells is NOT JUDGEABLE
    thin = [dict(mkrow(5000 + i, {'check': 3}, 'bet', False), game='plo4 trn', street=st) for st in ('preflop', 'flop', 'turn', 'river') for i in range(20)]
    sc = self_check(p5 + thin, 'on', {'plo5 cash river', 'plo4 trn river'}, nofloor, gm)
    assert sc['status'] == 'PART' and sc['judged'] == ['plo5 cash river'] and 'over every street' in sc['not_judgeable']['plo4 trn river'], sc
    assert sc['failing'] == ['plo4 trn river'] and sc['named'] and sc['named'][0]['n'] == 80, sc['named']
    # a game with too few live decisions is unknown, never a pass, and does not stop the game beside it
    sc = self_check(p5 + [dict(r, game='plo6 trn') for r in ok[:10]], 'on', {'plo5 cash river', 'plo6 trn river'}, nofloor, gm)
    assert sc['status'] == 'PART' and sc['not_judgeable']['plo6 trn river'].startswith('TOO FEW') and sc['failing'] == [], sc
    # every node wrong the same way has a standard error of 0: that is a FAIL, not "no error known"
    assert self_check(p4, 'on', {'plo4 cash river'}, nofloor, gm)['status'] == 'FAIL'
    # THE LIVE DRAW (replay35): a node with the live seed is compared exactly, whatever the replay's own seeds drew
    assert exact_gap({'exact': {'k': 'raise'}}, 'bet') == 0.0 and exact_gap({'exact': {'k': 'check'}}, 'bet') == 1.0
    assert exact_gap({'kinds': {'check': 3}}, 'bet') is None and exact_gap({'exact': {'k': 'check'}}, None) is None
    mix = [dict(mkrow(7000 + i, {'check': 2, 'raise': 1}, 'bet', False), game='plo5 cash') for i in range(60)]
    for r in mix: r['arms']['on']['exact'] = {'k': 'raise', 'bb': 3}
    sc = self_check(mix, 'on', {'plo5 cash river'}, nofloor, gm)      # the live seed bets where two of three seeds check
    assert sc['status'] == 'PASS' and sc['exact_nodes'] == 60 and sc['cells']['plo5 cash river']['excess'] == 0.0, sc
    for r in mix: r['arms']['on'] = {'kinds': {'raise': 3}, 'exact': {'k': 'check', 'bb': None}}
    sc = self_check(mix, 'on', {'plo5 cash river'}, nofloor, gm)      # every seed agrees with live; the live seed does not
    assert sc['status'] == 'FAIL' and sc['draw'][DRAW_EXACT_LABEL] == dict(n=60, excess=1.0, se=0.0) and DRAW_SEEDS_LABEL not in sc['draw'], sc
    assert platform_rows_says('rebuilt').startswith('rebuilt') and platform_rows_says('none').startswith('NOT rebuilt:') and 'does not say' in platform_rows_says(None)
    assert 'pull again' in history_says(None) and 'WITHOUT the Horse-only hands' in history_says({'horseOnlyDays': 0})
    assert history_says({'horseOnlyDays': 4, 'horseOnlyHands': 109789, 'games': 'plo4,plo5,plo6', 'tournaments': 'no'}).endswith('109789 hands')
    assert game_of_hand({'variant': 'plo6', 'tournamentId': 't'}) == 'plo6 trn' and game_of_hand({'variant': 'nlh'}) == 'nlh cash' and game_of_cell('nlh trn flop') == 'nlh trn'
    # the memory arm is read off the replay output's own header, never assumed
    assert memory_arm_of([{'meta': {'memoryArm': 'per-horse'}}, {'arms': {}}])[0] == 'per-horse'
    assert memory_arm_of([{'meta': {'memoryArm': 'pooled'}}])[0] == 'pooled'
    assert memory_arm_of([{'meta': {'memory': 'on'}}])[0] == 'unrecorded' and memory_arm_of([])[0] == 'unrecorded'
    # a Hold'em replay without the solver open-node store is never judged; a PLO one needs none
    assert solver_store_missing([{'meta': {'solverStore': 'none'}}], {'nlh', 'plo4'}) and solver_store_missing([{'meta': {}}], {'nlh'})
    assert solver_store_missing([{'meta': {'solverStore': 'loaded'}}], {'nlh'}) and not solver_store_missing([{'meta': {'solverStore': 'loaded', 'pushFoldCharts': 'loaded'}}], {'nlh'}) and not solver_store_missing([{'meta': {}}], {'plo4'})
    # THE TOURNAMENT CONTEXT (tc40, 2026-12-25): the job gives each node the block its record points to, and the valuation
    # counts how the tournament decisions got their context
    import tempfile
    with tempfile.TemporaryDirectory() as td:
        ext = os.path.join(td, 'people.jsonl.gz'); rec = os.path.join(td, 'records.jsonl.gz'); job = os.path.join(td, 'job.json')
        pn = {'status': 'captured'}
        acts = [{'seat': s, 'stage': 'preflop', 'ord': o, 'origin': 'horse_policy', 'publicNode': pn, 'userId': f'u{s}'} for o, s in ((1, 1), (2, 2), (3, 3))]
        with gzip.open(ext, 'wt') as f:
            f.write(json.dumps({'handId': 'h1', 'variant': 'plo4', 'tournamentId': 't1', 'actions': acts,
                                'horseHoleCards': {'u1': ['As', 'Kd', '7c', '2h'], 'u2': ['Qs', 'Jd', '9c', '3h'], 'u3': ['Ts', '8d', '6c', '4h']}}) + '\n')
        with gzip.open(rec, 'wt') as f:
            f.write(json.dumps({'h': 'h1', 'd': [{'o': 0, 's': 1, 'a': 'fold', 'tc': {'v': 1, 'f': 'spin', 'k': {'pl': 3, 'sk': [600, 500, 400], 'pc': [100]}, 'h': {'ag': 10}}},
                                               {'o': 1, 's': 2, 'a': 'call', 'tc': {'v': 1, 'f': 'spin', 'r': 0, 'h': {'ag': 900}}},
                                               {'o': 2, 's': 3, 'a': 'check', 'tc': {'v': 1, 'f': 'spin', 'r': 7}}]}) + '\n')
        import io, contextlib
        with contextlib.redirect_stdout(io.StringIO()): mkjob(ext, job, records=load_records(rec))
        ns = json.load(open(job))['hands'][0]['nodes']
        assert ns[0]['record']['tc']['k']['sk'] == [600, 500, 400], ns[0]
        # a reference gets the block of the decision it names and keeps its own decision part
        assert ns[1]['record']['tc'] == {'v': 1, 'f': 'spin', 'h': {'ag': 900}, 'k': {'pl': 3, 'sk': [600, 500, 400], 'pc': [100]}}, ns[1]
        # a reference that names no decision of the hand is a block left out, never another hand's
        assert ns[2]['record']['tc'] == {'v': 1, 'f': 'spin', 'x': 1}, ns[2]
    tcc = tournament_context_counts([{'tournamentContext': 'recorded'}, {'tournamentContext': 'recorded'}, {'tournamentContext': 'none_recorded'}, {}])
    assert tcc == {'recorded': 2, 'none_recorded': 1, 'not_stated': 1}, tcc
    assert tournament_context_line(tcc).startswith('2 of 4 tournament decisions were replayed on the context their record carries (tc)') and 'none recorded 1' in tournament_context_line(tcc)
    assert tournament_context_line({}) is None
    print('selftest ok')


if __name__ == '__main__':
    ap = argparse.ArgumentParser()
    sub = ap.add_subparsers(dest='cmd', required=True)
    m = sub.add_parser('mkjob'); m.add_argument('--ext', required=True); m.add_argument('--out', required=True)
    m.add_argument('--base', help='a base replay output: keep only the nodes where an acted receipt fired')
    m.add_argument('--keys', default='', help='acted receipt keys, comma separated (with --base)')
    m.add_argument('--prefixes', default='', help='acted receipt prefixes, comma separated (with --base)')
    m.add_argument('--variants', default='', help='keep only hands of these game variants, comma separated')
    m.add_argument('--tournaments-only', action='store_true', help='keep only tournament hands')
    m.add_argument('--records', help='the live decision records of the job hands (guard pull step 3b): attached to each node')
    v = sub.add_parser('value'); v.add_argument('--replay', required=True); v.add_argument('--full', required=True)
    v.add_argument('--option', required=True); v.add_argument('--since', required=True); v.add_argument('--mix-since', required=True)
    v.add_argument('--json')
    v.add_argument('--until', help='value only decisions before this instant')
    v.add_argument('--mix-until', help='end of the legacy shown mix (reproduce a past tripwire run only)')
    v.add_argument('--acted-receipts', help='the acted-receipt file (default: horse-option-acted-receipts.json beside this script)')
    sub.add_parser('selftest')
    a = ap.parse_args()
    if a.cmd == 'mkjob':
        only = None
        if a.base:
            only = acted_nodes(a.base, [k for k in a.keys.split(',') if k], [k for k in a.prefixes.split(',') if k])
            print('acted nodes', len(only))
        mkjob(a.ext, a.out, only, [v for v in a.variants.split(',') if v] or None, a.tournaments_only, load_records(a.records))
    elif a.cmd == 'value': sys.exit(value(a))
    else: selftest()
