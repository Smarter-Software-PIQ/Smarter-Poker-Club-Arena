#!/usr/bin/env python3
"""THE MEASURED ALL-IN RE-RAISE RATE (holdemTournamentOpenerCallsAReJamOnItsMeasuredRate; worker spinsfix26, 2026-12-22).

Regenerates server/src/engine/HorseHoldemTournamentOpenerRejamRate.data.ts from pulled pages of the pull kind
'nlh-short-handed-rejam' (scripts/ops/horse-measured-table-pull.mjs; rejam-rate-pull.sql beside this file).

What is counted. A hand of two or three players dealt. Preflop, after folds only, one player makes the first raise and it is
not all in. Every PERSON who then acts with nothing but folds between the raise and him has an opportunity; his answer is an
all-in re-raise (an all in for more than the raise) or anything else. Once anyone calls or raises, the pot is another pot
and nobody after him is counted. Stacks are the
stacks at the first decision of the hand (chips behind plus the street bet), never the stack after the hand.
Cell = format | players dealt | depth band, depth = the smaller of the raiser's and the answerer's stack in big blinds.
Each cell: opportunities n, all-in re-raises jams, people, the largest person's share of n (topWeight), and the RATE with
its standard error: each person weighs his opportunities, cut so that nobody holds more than a third of the cell's weight
(weight = the cell's total after the cut); the rate is the weighted mean of the people's own rates and the error is
clustered by person (small-sample factor people / (people - 1)). One person's habit cannot be a cell.
Public actions only: no card is read.

  python3 fit.py --pages <dir> --from <ISO> --to <ISO> --out <file.data.ts>
"""
import argparse, glob, json, math, os, sys
from collections import defaultdict

DEPTH_EDGES = [6, 10, 15, 20, 25]


def band(depth):
    for i, e in enumerate(DEPTH_EDGES):
        if depth < e:
            return i
    return len(DEPTH_EDGES)


def fmt_of(tt, mp):
    tt = (tt or '').upper()
    if tt == 'SPIN':
        return 'spin'
    if tt == 'MTT':
        return 'mtt'
    return 'hu_sng' if (mp or 0) <= 2 else 'sng'


ONE_PLAYER_SHARE_MAX = 1 / 3


def capped_weights(counts):
    """Each person's weight in a cell: his opportunities, cut so that nobody holds more than a third of the cell's weight
    (the repository's one-player rule, by construction). With fewer than three people no cap can do that: the counts stand
    and the cell is not read (the engine needs five people)."""
    if len(counts) < 3:
        return [float(c) for c in counts]
    cap = float(max(counts))
    for _ in range(200):
        w = [min(float(c), cap) for c in counts]
        tot = sum(w)
        if cap <= ONE_PLAYER_SHARE_MAX * tot + 1e-12:
            return w
        rest = sum(x for x in w if x < cap)
        big = sum(1 for x in w if x >= cap)
        # the cap c with c = (rest + big * c) / 3
        nxt = rest / (1 / ONE_PLAYER_SHARE_MAX - big) if 1 / ONE_PLAYER_SHARE_MAX - big > 0 else min(w)
        cap = min(cap, nxt) if nxt < cap else cap * 0.999
    return [min(float(c), cap) for c in counts]


def opportunities(h):
    """[(format, dealt, depth, user, jam)] of the hand: every PERSON who faces the one first-in raise with only folds between."""
    seats = h.get('seats') or []
    start = {s[0]: float(s[1]) + float(s[2]) for s in seats if float(s[1]) + float(s[2]) > 0}
    dealt = len(start)
    bb = float(h.get('bb') or 0)
    out = []
    if dealt not in (2, 3) or not bb > 0:
        return out
    person = {p['s']: (p['u'] if p.get('h') is False else None) for p in h.get('pl') or []}
    level = bb
    opener = None
    for a in h.get('ac') or []:
        act = a.get('a')
        if act in ('sb', 'bb', 'ante', 'post', 'straddle'):
            continue
        s = a.get('s')
        m = float(a.get('m') or 0)
        if s not in start:
            return out
        raises = act in ('raise', 'bet') or (act == 'all_in' and m > level + 1e-9)
        if opener is None:
            if act == 'fold':
                continue
            if not raises or act == 'all_in' or m >= start[s] - 1e-9:
                return out  # a limp, or a first raise that is all in: another pot
            opener = s
            level = m
            continue
        if s == opener:
            return out
        user = person.get(s)
        if user is not None:
            depth = min(start[opener], start[s]) / bb
            out.append((fmt_of(h.get('tt'), h.get('mp')), dealt, depth, user, act == 'all_in' and raises))
        if act != 'fold':
            return out  # the pot is no longer one raise and folds
    return out


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--pages', required=True)
    ap.add_argument('--from', dest='t0', required=True)
    ap.add_argument('--to', dest='t1', required=True)
    ap.add_argument('--out', required=True)
    a = ap.parse_args()
    per = defaultdict(lambda: defaultdict(lambda: [0, 0]))
    hands = 0
    seen = set()
    first = last = None
    for f in sorted(glob.glob(os.path.join(a.pages, '*.json'))):
        for h in json.load(open(f)):
            if isinstance(h, str):
                h = json.loads(h)
            if h['id'] in seen:
                continue
            seen.add(h['id'])
            hands += 1
            t = h['t']
            first = t if first is None or t < first else first
            last = t if last is None or t > last else last
            for fm, dealt, depth, user, jam in opportunities(h):
                c = per['%s|%d|%d' % (fm, dealt, band(depth))][user]
                c[0] += 1 if jam else 0
                c[1] += 1
    cells = {}
    opps = 0
    for key in sorted(per):
        people = per[key]
        n = sum(v[1] for v in people.values())
        k = sum(v[0] for v in people.values())
        opps += n
        m = len(people)
        w = capped_weights([v[1] for v in people.values()])
        tot = sum(w)
        rate = sum(wi * v[0] / v[1] for wi, v in zip(w, people.values())) / tot
        se = (
            math.sqrt(sum((wi * (v[0] / v[1] - rate)) ** 2 for wi, v in zip(w, people.values()))) / tot * math.sqrt(m / (m - 1))
            if m > 1
            else None
        )
        cells[key] = {
            'n': n,
            'jams': k,
            'players': m,
            'topWeight': round(max(v[1] for v in people.values()) / n, 4),
            'weight': round(tot, 2),
            'rate': round(rate, 4),
            'se': None if se is None else round(se, 4),
        }
    def ts(v):
        if v is None:
            return 'null'
        if isinstance(v, str):
            return "'" + v + "'"
        if isinstance(v, float) and v == int(v):
            return str(int(v))
        return json.dumps(v)
    lines = []
    lines.append('/**')
    lines.append(' * GENERATED by server/scripts/holdem-tournament-opener-rejam-rate-fit/fit.py. Do not edit by hand.')
    lines.append(" * People's first answer to ONE first-in raise that was not all in, two or three players dealt, no-limit hold'em")
    lines.append(' * tournaments: how often it is an all-in re-raise. Cell = format | players dealt | depth band (the smaller of the two')
    lines.append(' * stacks at the first decision, big blinds, bands under the edges below). Public actions only. rate: each person weighs')
    lines.append(' * his opportunities, cut so nobody holds over a third of the cell (weight = the total after the cut); se clustered by')
    lines.append(' * person. Read by holdemTournamentOpenerCallsAReJamOnItsMeasuredRate (default OFF) and applied to every re-jammer alike.')
    lines.append(' */')
    lines.append("export const OPENER_REJAM_RATE_VERSION = 'opener-rejam-rate-v1' as const;")
    lines.append('export const OPENER_REJAM_RATE_DEPTH_EDGES: readonly number[] = %s;' % json.dumps(DEPTH_EDGES))
    lines.append('export interface OpenerRejamRateCell {')
    lines.append('  readonly n: number;')
    lines.append('  readonly jams: number;')
    lines.append('  readonly players: number;')
    lines.append('  readonly topWeight: number;')
    lines.append('  readonly weight: number;')
    lines.append('  readonly rate: number;')
    lines.append('  readonly se: number | null;')
    lines.append('}')
    lines.append('export const OPENER_REJAM_RATE_DATA: {')
    lines.append('  readonly window: { readonly from: string; readonly to: string };')
    lines.append('  readonly source: {')
    lines.append('    readonly hands: number;')
    lines.append('    readonly opportunities: number;')
    lines.append('    readonly first: string | null;')
    lines.append('    readonly last: string | null;')
    lines.append('  };')
    lines.append('  readonly cells: Readonly<Record<string, OpenerRejamRateCell>>;')
    lines.append('} = {')
    lines.append('  window: { from: %s, to: %s },' % (ts(a.t0), ts(a.t1)))
    lines.append('  source: {')
    lines.append('    hands: %d,' % hands)
    lines.append('    opportunities: %d,' % opps)
    lines.append('    first: %s,' % ts(first))
    lines.append('    last: %s,' % ts(last))
    lines.append('  },')
    lines.append('  cells: {')
    for key in sorted(cells):
        c = cells[key]
        row = "    '%s': { n: %d, jams: %d, players: %d, topWeight: %s, weight: %s, rate: %s, se: %s }," % (
            key, c['n'], c['jams'], c['players'], ts(c['topWeight']), ts(c['weight']), ts(c['rate']), ts(c['se']))
        if len(row) > 100:
            row = "    '%s': {\n      n: %d,\n      jams: %d,\n      players: %d,\n      topWeight: %s,\n      weight: %s,\n      rate: %s,\n      se: %s,\n    }," % (
                key, c['n'], c['jams'], c['players'], ts(c['topWeight']), ts(c['weight']), ts(c['rate']), ts(c['se']))
        lines.append(row)
    lines.append('  },')
    lines.append('};')
    open(a.out, 'w').write('\n'.join(lines) + '\n')
    print('hands %d opportunities %d cells %d -> %s' % (hands, opps, len(cells), a.out))


if __name__ == '__main__':
    sys.exit(main())
