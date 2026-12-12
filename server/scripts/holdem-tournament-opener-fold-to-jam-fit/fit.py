#!/usr/bin/env python3
"""The measured fold of an opener to a blind's all-in re-raise (holdemTournamentBlindDefenceJamIsPricedOnMeasuredFolds,
lane bd3, 2026-12-11): the fit.

Run order, from a private work folder (the export rows hold user ids; nothing here is committed but the table):
  1. opener-fold-to-jam-export.sql in 6-hour windows into <pull>/w-*.json (a JSON array of event rows per file)
  2. python3 fit.py <pull> <out.data.ts> ; prettier --write <out.data.ts>

Event: a no-limit hold'em tournament hand dealt to three or more, not All-In-Or-Fold; everybody before the opener
folded; one non-all-in first-in raise; then one all-in re-raise by the small or the big blind with nobody else in; the
opener's answer (fold, or any call). PUBLIC ACTIONS AND AMOUNTS ONLY: no hole card is read.

Cell: the opener's players behind when he opened (1 = the small blind, 2 = the button, 3, 4+; blinds included) x the
price the jam lays him, exactly as the engine reads it: Ar / (P + Ah + Ar), P the pot before the jam, Ah / Ar what the
jammer / the opener add when the matched chips go in. EACH PLAYER COUNTS ONCE: the cell's fold share is the plain mean
of the per-player fold shares. A cell needs MIN_PLAYERS players of its own and no player over 30% of its events, else
it is refused and reads its parent (the same price bucket over every position; own: false). A cell with its own
measurement is pulled toward its parent with the weight of K players. A refused parent gives no number (p: null): the
engine then prices no jam from this table.
The REPORT lines (Horses, people, halves of the window) are printed for the record and are not written into the table.
"""
import json, glob, sys, collections

PRICE_EDGES = [0.28, 0.30, 0.32, 0.34, 0.36, 0.38, 0.40, 0.42, 0.44]  # buckets: <0.28, ..., 0.44+
GROUPS = ['1', '2', '3', '4+']
K = 20.0
MIN_PLAYERS = 10
MAX_SHARE = 0.30


def pbucket(p):
    for i, e in enumerate(PRICE_EDGES):
        if p < e:
            return i
    return len(PRICE_EDGES)


def feature(e):
    if e['aof'] or e['seats'] < 3 or e['r_seat'] != e['o_seat']:
        return None
    bb = float(e['bb'])
    orow, jrow = e['o_row'], e['j_row']
    ot, jt = orow[1] + orow[2], jrow[1] + jrow[2]
    if e['o_amt'] >= ot - 1e-9 or e['j_amt'] <= e['o_amt'] + 1e-9:
        return None
    jb = jrow[2]
    role = 'bb' if abs(jb - bb) < 1e-9 else 'sb' if 0 < jb < bb else 'other'
    matched = min(ot, jt)
    ar, ah, pot = matched - e['o_amt'], matched - jb, e['j_pot']
    if ar <= 0 or role == 'other' or e['o_behind'] < 1:
        return None
    return dict(uid=e['o_uid'], horse=bool(e['o_horse']), g=str(e['o_behind']) if e['o_behind'] < 4 else '4+',
                b=pbucket(ar / (pot + ah + ar)), fold=e['r_act'] == 'fold', t=e['t'])


def cell(xs):
    per = collections.defaultdict(lambda: [0, 0])
    for x in xs:
        per[x['uid']][0] += 1
        per[x['uid']][1] += x['fold']
    n = len(xs)
    if not per:
        return dict(n=0, players=0, p=None, top=None, ok=False)
    top = max(v[0] for v in per.values()) / n
    p = sum(v[1] / v[0] for v in per.values()) / len(per)
    return dict(n=n, players=len(per), p=p, top=top, ok=len(per) >= MIN_PLAYERS and top <= MAX_SHARE)


def main():
    pull, out = sys.argv[1], sys.argv[2]
    ev = []
    files = sorted(glob.glob(f'{pull}/w-*.json'))
    for f in files:
        ev += json.load(open(f))
    F = [x for x in map(feature, ev) if x]
    NB = len(PRICE_EDGES) + 1
    parent = [cell([x for x in F if x['b'] == b]) for b in range(NB)]
    table = {}
    for g in GROUPS:
        row = []
        for b in range(NB):
            c = cell([x for x in F if x['g'] == g and x['b'] == b])
            par = parent[b]
            if c['ok'] and par['ok']:
                p = (c['players'] * c['p'] + K * par['p']) / (c['players'] + K)
                row.append(dict(p=round(p, 4), players=c['players'], n=c['n'], own=True))
            elif c['ok']:
                row.append(dict(p=round(c['p'], 4), players=c['players'], n=c['n'], own=True))
            elif par['ok']:
                row.append(dict(p=round(par['p'], 4), players=c['players'], n=c['n'], own=False))
            else:
                row.append(dict(p=None, players=c['players'], n=c['n'], own=False))
        table[g] = row
    par_out = [dict(p=None if not c['ok'] else round(c['p'], 4), players=c['players'], n=c['n']) for c in parent]
    rep = lambda xs: (lambda c: f"{c['players']} players / {c['n']} events, fold {c['p']:.3f}" if c['n'] else 'none')(cell(xs))
    ts = sorted(x['t'] for x in F)
    mid = ts[len(ts) // 2]
    lines = [
        f"Fit counts: {len(ev)} exported events, {len(F)} used (a blind jammed), {len({x['uid'] for x in F})} openers; windows {files[0].split('w-')[-1][:11]} .. {files[-1].split('w-')[-1][:11]} (UTC, 6 hours each).",
        f"Reported, NOT read by the engine (one rule for every opener; nothing keys on person against Horse): Horses {rep([x for x in F if x['horse']])}; people {rep([x for x in F if not x['horse']])}.",
        f"Stability, price 0.36-0.40: first half of the events {rep([x for x in F if x['t'] < mid and x['b'] in (5, 6)])}; second half {rep([x for x in F if x['t'] >= mid and x['b'] in (5, 6)])}.",
    ]
    for l in lines:
        print(l)
    for g in GROUPS:
        print(g, [(c['players'], c['p'], c['own']) for c in table[g]])
    print('all', [(c['players'], c['p']) for c in par_out])
    body = f"""/**
 * GENERATED by server/scripts/holdem-tournament-opener-fold-to-jam-fit/fit.py (lane bd3, 2026-12-11) from a read-only
 * hand_history export (opener-fold-to-jam-export.sql): no-limit hold'em tournament hands dealt to three or more,
 * All-In-Or-Fold hands excluded, 2026-11-20 00:00 to 2026-12-10 00:00 America/Chicago (the grade of the option ran on
 * hands from 2026-12-10 00:00 onward). Do not edit by hand. PUBLIC ACTIONS AND AMOUNTS ONLY: no hole card was read.
 *
 * What is measured: a first-in, non-all-in opener facing one all-in re-raise by the small or the big blind with
 * nobody else in: the share of the times he FOLDS, by his players behind when he opened (1 = the small blind, 2 = the
 * button, 3, 4+; blinds included) and by the price the jam lays him (the required equity of his call,
 * Ar / (P + Ah + Ar), the engine's own reading). Each PLAYER counts once in a cell (the plain mean of the per-player
 * fold shares). A cell needs {MIN_PLAYERS} players of its own and no player over 30% of its events; a cell with its own
 * measurement is pulled toward its parent (the same price over every position) with the weight of {int(K)} players; a
 * refused cell reads its parent (own: false); a refused parent gives p: null and the engine prices no jam from it.
 *
 * {lines[0]}
 * {lines[1]}
 * {lines[2]}
 * Measured while the Hold'em tournament blind-defence options were OFF or watch-only: re-fit after one is switched on.
 */
export const HOLDEM_TOURNAMENT_OPENER_FOLD_TO_JAM_VERSION =
  'holdem-tournament-opener-fold-to-jam-v1' as const;
/** Upper edges of the price buckets (the opener's required equity): <0.28, 0.28-0.30, ..., 0.44+. */
export const HOLDEM_TOURNAMENT_OPENER_FOLD_TO_JAM_PRICE_EDGES: readonly number[] = {json.dumps(PRICE_EDGES)};
export interface OpenerFoldToJamCell {{
  /** The fold share (each player once); null: refused at every level. */
  p: number | null;
  /** Players and events in the cell itself. */
  players: number;
  n: number;
  /** false: the cell was refused and p is its parent's. */
  own: boolean;
}}
/** By the opener's players behind when he opened ('1', '2', '3', '4+'), then by price bucket. */
export const HOLDEM_TOURNAMENT_OPENER_FOLD_TO_JAM: Readonly<
  Record<string, readonly OpenerFoldToJamCell[]>
> = {json.dumps(table, indent=2)};
/** The same price buckets over every position (the parent row; reported). */
export const HOLDEM_TOURNAMENT_OPENER_FOLD_TO_JAM_ALL: ReadonlyArray<{{
  p: number | null;
  players: number;
  n: number;
}}> = {json.dumps(par_out, indent=2)};
"""
    open(out, 'w').write(body)


main()
