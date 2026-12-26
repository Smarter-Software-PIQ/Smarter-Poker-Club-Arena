#!/usr/bin/env python3
"""horse-hidable-bias.py (sweepC, 2026-12-25): can the instrument of a finished grade tell its effect from its own error?

WHY. The option guard's calibration gate passes any line whose error is within ONE standard error, over the whole line type. On
Dec 25 it could hide 17.8 bb between a preflop raise and a call, and a multiway bluff grade read weak hands 13.7 bb too low while
its pool over all hands looked fine. A MET whose effect is smaller than what its instrument can hide is NOT SHOWN: watch-only at most.

  horse-hidable-bias.py check <grade folder> [--input FILE] [--json OUT]
      <grade folder> holds STARTED (or GRADED) and RESULT.txt / VERDICT.json / verdict.txt / verdict.json with MET or NOT MET, itself
      or in grade/. A window nobody has graded (no mark, no verdict, NOT YET, NOT JUDGEABLE) is refused before any value is read.
  horse-hidable-bias.py cites <folder> [--since YYYY-MM-DD]
      every grade job under <folder> (a RUN-GRADE.sh or RUN-*.sh launcher) first written on or after that date must name this check
      in its launcher or its bars. Exit 10 lists those that do not.

INPUT (hidable-input.json in the grade folder, or --input), schema horse-hidable-input/v1:
  {"schema", "option", "instrument", "resultSha256": sha256 of the verdict file it belongs to,
   "groundFit": "none" | "forward",
   "decisions": [{"hand", "who", "game", "street", "change": "check>bet", "cls", "value", "estimated": ["bet", ...]}],
   "ground":    [{"hand", "game", "street", "line": "bet", "cls", "err": predicted minus realised, bb}]}
  estimated = the lines of this decision whose chips came from a model (at most two); a fold, or an arm the hand really played, is
  exact and not listed. ground = decisions where that line WAS played, priced out of sample.
  groundFit = how the prices of the ground rows were corrected with measured results: not at all, or on EARLIER hands only. Two halves that
  correct each other cancel by arithmetic (sweepD, 2026-12-25: "zero for everything" read as calibrated), so any other fit, or none
  named, is no known ground: unlimited.
A cell = game x street x change x hand class. Hidable: one estimated line |mean err| + 2 SE; two |difference| + 2 sqrt(SE1^2 + SE2^2); none
0; fewer than 30 rows of known ground in that very game, street, line and class = unlimited, never a wider pool in its place.
SHOWN = effect above the hidable bias and above 0 by more than 2 SE (a loss as certain is named as one, never as shown),
on 20 decisions or more from 8 people or more. The SE is the larger of the one clustered by person and the one by hand: with one person in most
of the decisions the first alone is close to 0 by arithmetic.
A guard job may give a decision its "hides" (bb, from scripts/ops/horse-calibration-lib.mjs) in place of ground rows: that figure is then used. This can never turn a NOT MET into a pass.
Exit 0 only when the grade is MET and SHOWN over all its valued decisions; 1 otherwise; 10 (cites) some job does not cite; 64 refused.
Reads local files only, prints no person id, writes only --json."""
import argparse, collections, datetime, glob, hashlib, json, math, os, re, sys

SCHEMA, MIN_GROUND = 'horse-hidable-input/v1', 30
MIN_N, MIN_PEOPLE = 20, 8   # sweep41 common bars: a class is read from 20 decisions (S5), an effect from 8 people (S2)
HONEST_FITS = ('none', 'forward')
VERDICT_FILES = ('RESULT.txt', 'VERDICT.json', 'verdict.json', 'verdict.txt')
CITE = 'horse-hidable-bias'


def refuse(why):
    print('REFUSED: ' + why); sys.exit(64)


def mse(rows):
    """mean and SE of [(value, cluster)], clustered (None under two clusters)"""
    n = len(rows)
    if not n: return None, None
    m = sum(v for v, _ in rows) / n; by = collections.defaultdict(float)
    for v, c in rows: by[c] += v - m
    k = len(by)
    return m, (math.sqrt(k / (k - 1) * sum(x * x for x in by.values())) / n if k > 1 else None)


def verdict_of(text):
    """MET / NOT MET / other of a verdict text or json: the LAST statement that names a verdict"""
    try: j = json.loads(text)
    except ValueError: j = None
    if isinstance(j, dict): said = [str(j.get('verdict') or j.get('VERDICT') or '')]
    else: said = [l.split('VERDICT', 1)[1] for l in text.split('\n') if 'VERDICT' in l]
    if not said: return None
    s = said[-1]
    for w in ('NOT JUDGEABLE', 'NOT YET', 'NOT MET', 'MET'):
        if re.search(r'\b' + w + r'\b', s): return w
    return None


def finished(folder):
    """(verdict, its file) of a finished grade, or a refusal before any value is read"""
    if not os.path.isdir(folder): refuse(f'{folder} is not a folder')
    dirs = [d for d in (folder, os.path.join(folder, 'grade')) if os.path.isdir(d)]
    if not any(os.path.exists(os.path.join(d, m)) for d in dirs for m in ('STARTED', 'GRADED')):
        refuse('no STARTED or GRADED mark: nobody has graded this window')
    for d in dirs:
        for f in VERDICT_FILES:
            p = os.path.join(d, f)
            if os.path.isfile(p):
                v = verdict_of(open(p, encoding='utf8').read())
                if v in ('MET', 'NOT MET'): return v, p
                refuse(f'{f} says {v or "no verdict"}: nothing was graded')
    refuse('no verdict file: the grade is not finished')


def judge(decisions, ground):
    """(cells, overall): the effect, the hidable bias and SHOWN or not"""
    G = collections.defaultdict(list)
    for g in ground: G[(g['game'], g['street'], g['line'], g['cls'])].append((float(g['err']), g['hand']))
    stat = {}
    for k, r in G.items():
        m, se = mse(r); stat[k] = (m, se, len(r))
    def hidable(game, street, cls, lines):
        if not lines: return 0.0, 'every arm exact'
        got = []
        for l in lines:
            m, se, n = stat.get((game, street, l, cls), (None, None, 0))
            if n < MIN_GROUND or se is None: return math.inf, f'{l}: known ground n {n}, under {MIN_GROUND}'
            got.append((m, se, n, l))
        words = '; '.join(f'{l} error {m:+.2f} +/- {se:.2f} (n {n})' for m, se, n, l in got)
        if len(got) == 1: return abs(got[0][0]) + 2 * got[0][1], words
        if len(got) == 2: return abs(got[0][0] - got[1][0]) + 2 * math.hypot(got[0][1], got[1][1]), words
        return math.inf, 'more than two estimated lines'
    hid_of = lambda ds, key: (sum(float(d['hides']) for d in ds) / len(ds), 'as the guard judged each decision') if ds and all(d.get('hides') is not None for d in ds) else hidable(*key)
    cells = collections.defaultdict(list)
    for d in decisions: cells[(d['game'], d['street'], d['change'], d['cls'], tuple(sorted(d['estimated'])))].append(d)
    def read(ds, hid):
        m, by_person = mse([(float(d['value']), d['who'] or d['hand']) for d in ds]); by_hand = mse([(float(d['value']), d['hand']) for d in ds])[1]
        se = None if by_person is None or by_hand is None else max(by_person, by_hand); people = len({d['who'] or d['hand'] for d in ds})
        why = []; few = len(ds) < MIN_N or people < MIN_PEOPLE
        if few: why.append(f'{len(ds)} decisions from {people} people, under {MIN_N} from {MIN_PEOPLE}')
        if hid == math.inf: why.append('hidable bias unlimited')
        elif not m > hid: why.append('effect does not exceed the hidable bias')
        if se is None or not m > 2 * se: why.append('effect within 2 SE of 0 or below it')
        loss = not few and hid != math.inf and se is not None and m < -hid and m < -2 * se   # as certain as a gain has to be: never SHOWN, but said
        return dict(n=len(ds), people=people, effect=m, se=se, hidable=None if hid == math.inf else hid, shown=not why, loss=loss, why='; '.join(why))
    out = []; tot = 0.0
    for (game, street, change, cls, est), ds in sorted(cells.items(), key=lambda kv: -len(kv[1])):
        h, words = hid_of(ds, (game, street, cls, est)); tot += h * len(ds)
        out.append(dict(game=game, street=street, change=change, cls=cls, estimated=list(est), ground=words, **read(ds, h)))
    allr = read(decisions, tot / len(decisions)) if decisions else dict(n=0, effect=None, se=None, hidable=None, shown=False, loss=False, why='no valued decision')
    allr['ungrounded'] = sum(c['n'] for c in out if c['hidable'] is None)
    return out, allr


def check(a):
    v, vf = finished(a.folder); sha = hashlib.sha256(open(vf, 'rb').read()).hexdigest()
    print(f'GRADE {vf}: {v} (sha256 {sha[:12]})')
    cand = [a.input] if a.input else [os.path.join(d, 'hidable-input.json') for d in (a.folder, os.path.join(a.folder, 'grade'))]
    p = next((x for x in cand if os.path.isfile(x)), None)
    if a.input and not p: refuse(f'{a.input} not found')
    if p is None:
        print('HIDABLE BIAS: NOT SHOWN: the folder holds no hidable-input.json (the valued decisions and the known ground of the lines it estimated), '
              'so what its instrument can hide is unknown. Watch-only at most.'); return 1
    I = json.load(open(p))
    if I.get('schema') != SCHEMA: refuse(f'{p} is not {SCHEMA}')
    if I.get('resultSha256') != sha: refuse(f'{p} belongs to another result ({str(I.get("resultSha256"))[:12]}), not to this one')
    D = [d for d in I['decisions'] if d.get('value') is not None]
    for d in D:
        if not isinstance(d.get('estimated'), list): refuse(f'{p}: a valued decision does not say which of its lines were estimated')
    honest = I.get('groundFit') in HONEST_FITS
    if not honest: print(f"KNOWN GROUND NOT USED: its fit is {I.get('groundFit') or 'not named'}, not one of {', '.join(HONEST_FITS)}: errors of halves that correct each other cancel by arithmetic")
    cells, al = judge(D, I['ground'] if honest else [])
    f = lambda x: 'unlimited' if x is None else f'{x:.2f}'
    e = lambda r: 'none' if r['effect'] is None else f"{r['effect']:+.2f} +/- {'n/a' if r['se'] is None else format(r['se'], '.2f')} bb (n {r['n']})"
    print(f"INSTRUMENT {I.get('instrument')}; valued decisions {len(D)} of {len(I['decisions'])}; rows of known ground {len(I['ground'])}")
    for c in cells:
        print(f"  {c['game']} {c['street']} {c['change']} [{c['cls']}]: effect {e(c)}; can hide {f(c['hidable'])} bb; {'SHOWN' if c['shown'] else 'A LOSS IS SHOWN' if c['loss'] else 'NOT SHOWN: ' + c['why']} | {c['ground']}")
    part = [c for c in cells if c['shown']]
    state = 'SHOWN' if al['shown'] else ('SHOWN IN PART' if part else 'NOT SHOWN')
    print(f"ALL: effect {e(al)}; can hide {f(al['hidable'])} bb; {al['ungrounded']} valued decisions without known ground: {state}{'' if al['shown'] else ' (' + al['why'] + ')'}")
    if state == 'SHOWN IN PART': print('  shown only in: ' + '; '.join(f"{c['game']} {c['street']} {c['change']} [{c['cls']}]" for c in part))
    if v == 'NOT MET': print('HIDABLE BIAS: the grade is NOT MET and stays so; this check adds nothing to it.')
    elif al['shown']: print('HIDABLE BIAS: SHOWN: the MET may go to its independent review.')
    else: print(f'HIDABLE BIAS: {state}: the MET is watch-only at most.')
    if a.json: json.dump(dict(option=I.get('option'), grade=v, resultSha256=sha, state=state, overall=al, cells=cells), open(a.json, 'w'), indent=1)
    return 0 if v == 'MET' and al['shown'] else 1


def cites(a):
    since = datetime.datetime.strptime(a.since, '%Y-%m-%d').timestamp(); bad = []; n = 0
    if not os.path.isdir(a.folder): refuse(f'{a.folder} is not a folder')
    for root, dirs, files in os.walk(a.folder):
        dirs[:] = [d for d in dirs if d not in ('node_modules', '.git', 'server', 'closed', 'pull', 'runs')]
        if root[len(a.folder):].count(os.sep) >= 3: dirs[:] = []
        for f in files:
            if not re.match(r'RUN-.*\.sh$', f): continue
            p = os.path.join(root, f); st = os.stat(p)
            if getattr(st, 'st_birthtime', st.st_mtime) < since: continue
            n += 1; texts = [p] + glob.glob(os.path.join(root, '*.md')) + glob.glob(os.path.join(root, 'job', '*'))
            if not any(os.path.isfile(t) and CITE in open(t, encoding='utf8', errors='ignore').read() for t in texts): bad.append(p)
    for p in bad: print(f'NOT CITED {p}: a new grade job names {CITE} in its bars and writes hidable-input.json')
    print(f'{n} grade job(s) since {a.since}, {len(bad)} do not cite the hidable-bias check')
    return 10 if bad else 0


if __name__ == '__main__':
    ap = argparse.ArgumentParser(); sp = ap.add_subparsers(dest='cmd', required=True)
    c = sp.add_parser('check'); c.add_argument('folder'); c.add_argument('--input'); c.add_argument('--json')
    c = sp.add_parser('cites'); c.add_argument('folder'); c.add_argument('--since', default='2026-12-26')
    a = ap.parse_args(); sys.exit(check(a) if a.cmd == 'check' else cites(a))
