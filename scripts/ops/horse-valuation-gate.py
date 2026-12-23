#!/usr/bin/env python3
"""horse-valuation-gate.py (reshove22, 2026-12-21; in the repository since muckaudit24, 2026-12-22): a grade that values an UNPLAYED action with a model may not start unless that
model was checked against realised answers by the dimensions the option prices on, before the bars were hashed.

WHY. reshove21's grade (2026-12-21) valued every unplayed all in with a call share read from hand strength alone, pooled over
every re-shove size: against 30,204 played jams it was 1.19 bb per jam too kind (deep 1.65). It could fail a right option or pass
a wrong one, and nothing checked it. Root cause: docs/horse-root-causes.d/a-grade-valued-unplayed-all-ins-with-a-size-blind-response.md.

HOW. The job's bars name a check file (JSON):
  {"model": "...", "files": {"<path>": "<sha256>", ...},          # the valuation model's files, frozen
   "requiredDimensions": ["size", "role"],                        # the dimensions the option prices on (at least these two)
   "minN": 300, "tolerance": {"abs": 0.02, "se": 2.0},            # |realised - predicted| <= abs + se x SE, classes with n >= minN
   "knownLimits": ["role:caller"],                                # exceptions, each named in the bars
   "checks": [{"dimension": "size", "class": "add 15+", "n": 16943, "diff": -0.0018, "se": 0.0009}, ...],
   "barsSha256": "<sha256 of the bars file>"}
A FOLD VALUED AS A CALL (muckaudit24, 2026-12-22). A shown hand is a bet that was called; the bets a Horse folded to are never
shown, so a fold priced on shown hands overstates calling. Every check file therefore also declares
   "foldToCall": {"valued": false}                                                   # no fold is valued as a call, or
   "foldToCall": {"valued": true, "opponentCards": "actual" | "public" | "shown",    # whose cards / answers price it
                  "shownBias": {"report": "shown-hands-bias.json", "sha256": "...",  # required for "shown"
                                "cells": [{"cell": "cash|t|bet_big|top15", "applied": 0.19}, ...]}}
"actual": every opponent's cards were known and allowed (Horses, or people who showed); "public": answers only, no card. For
"shown" the report is horse-shown-hands-bias.py's, every priced cell is listed with the correction the valuation takes off the
call (share of the final pot, 0 when none), and each must hold n >= 100 folds, SE <= 0.04, and |measured bias - applied| <= 0.02 + 2 SE.
The four check files whose bars were hashed before this rule are named in BEFORE_RULE and keep their old contract.
The gate exits 0 only if: every file hash matches; the bars file's sha256 matches barsSha256 and the bars text names every
known limit; every required dimension has at least one class with n >= minN; every class with n >= minN outside knownLimits is
inside the tolerance. Exit 0 PASS, 2 FAIL (prints why), 64 usage. It reads no hand and writes nothing.
Usage: horse-valuation-gate.py <check.json> <bars.md>"""
import sys, json, hashlib, os
# bars sha256 -> why its valuation is not a fold priced on shown hands
BEFORE_RULE = {
    '669374423d793b318c5b7150ea9c7a1e104bbefe743546f1804c2d804e279d78': 'reshove22: values all ins, people cards never selected',
    'a84ba46638a3cb52cbdb880bd2e638b54c5bc59e7c9cd4204e46e3e047213c75': 'shortcalls24: the waiting cost of a fold',
    '5500c21e44ce8abb4d5b06d158a908bba44cc685f5ac8e2b1e59f6eced10a83c': 'shortfix24: the waiting cost of a fold',
    'ba8b2bf7b015d16f9c6a5738aaac1490d10d0a192c455589df3bcb810eaab618': 'rivbluff24: the value of a river check',
}
BIAS_SCHEMA, BIAS_MIN_N, BIAS_MAX_SE, BIAS_ABS = 'horse-shown-hands-bias/v1', 100, 0.04, 0.02
def fold_to_call(C, base):
    """Why the declared valuation of a fold as a call is refused (empty: allowed)."""
    d = C.get('foldToCall')
    if d is None:
        return [] if C.get('barsSha256') in BEFORE_RULE else ['foldToCall not declared (does this valuation price a fold as a call, and on whose cards?)']
    if not isinstance(d, dict) or not isinstance(d.get('valued'), bool): return ['foldToCall.valued must be true or false']
    if not d['valued']: return []
    if d.get('opponentCards') in ('actual', 'public'): return []
    if d.get('opponentCards') != 'shown': return ['foldToCall.opponentCards must be actual, public or shown']
    b = d.get('shownBias') or {}; p = os.path.join(base, str(b.get('report') or ''))
    if not b.get('report') or not os.path.isfile(p): return ['a fold priced on shown hands has no shown-hands bias report (horse-shown-hands-bias.py)']
    if sha(p) != b.get('sha256'): return ['the shown-hands bias report changed after the check']
    R = json.load(open(p))
    if R.get('schema') != BIAS_SCHEMA: return ['not a shown-hands bias report']
    why = []; cells = b.get('cells') or []
    if not cells: why.append('no shown-hands bias cell is listed')
    for c in cells:
        k = c.get('cell'); m = (R.get('cells') or {}).get(f'{k}|fold')
        if not m or m.get('bias') is None or m.get('se') is None or m['n'] < BIAS_MIN_N or m['se'] > BIAS_MAX_SE:
            why.append(f'shown-hands bias {k}: not measured well enough (n {(m or {}).get("n", 0)}, needs {BIAS_MIN_N} folds and SE <= {BIAS_MAX_SE})'); continue
        a = c.get('applied')
        if not isinstance(a, (int, float)): why.append(f'shown-hands bias {k}: no applied correction'); continue
        if abs(m['bias'] - a) > BIAS_ABS + 2 * m['se']:
            why.append(f"shown-hands bias {k}: pricing on shown hands overstates calling by {m['bias']:+.3f} +/- {m['se']:.3f} of the pot, {a:+.3f} is taken off")
    return why
def sha(p): return hashlib.sha256(open(p, 'rb').read()).hexdigest()
def main(a):
    if len(a) != 2: print(__doc__); return 64
    C = json.load(open(a[0])); bars = a[1]; base = os.path.dirname(os.path.abspath(a[0])); why = []
    for p, h in (C.get('files') or {}).items():
        q = p if os.path.isabs(p) else os.path.join(base, p)
        if not os.path.exists(q): why.append(f'model file missing: {p}')
        elif sha(q) != h: why.append(f'model file changed: {p}')
    if not C.get('files'): why.append('no model files declared')
    if sha(bars) != C.get('barsSha256'): why.append('bars sha256 differs from the check file (bars changed or a different bars file)')
    text = open(bars, encoding='utf8').read()
    for k in C.get('knownLimits') or []:
        d, _, cl = k.partition(':')
        if cl not in text: why.append(f'known limit {k} is not named in the bars')
    req = C.get('requiredDimensions') or []
    for d in ('size', 'role'):
        if d not in req: why.append(f'required dimension {d} not declared')
    minN = C.get('minN', 300); tol = C.get('tolerance') or {}; ab = tol.get('abs'); k = tol.get('se')
    if ab is None or k is None: why.append('no tolerance declared')
    chk = C.get('checks') or []
    for d in req:
        if not any(c['dimension'] == d and c['n'] >= minN for c in chk): why.append(f'dimension {d}: no class with n >= {minN}')
    why += fold_to_call(C, base)
    lim = set(C.get('knownLimits') or [])
    for c in chk:
        if c['n'] < minN or f"{c['dimension']}:{c['class']}" in lim: continue
        if ab is not None and abs(c['diff']) > ab + k * c['se']:
            why.append(f"{c['dimension']} {c['class']}: realised minus predicted {c['diff']:+.4f} +/- {c['se']:.4f} (n {c['n']}) outside {ab} + {k} SE")
    if why:
        print('VALUATION GATE: FAIL'); [print('  ' + w) for w in why]; return 2
    print(f"VALUATION GATE: PASS ({C.get('model')}; {len(chk)} classes checked; known limits {sorted(lim)})"); return 0
if __name__ == '__main__':
    sys.exit(main(sys.argv[1:]))
