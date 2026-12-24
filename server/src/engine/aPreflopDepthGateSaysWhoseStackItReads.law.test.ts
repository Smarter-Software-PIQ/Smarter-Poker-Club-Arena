/**
 * LAW: A PREFLOP DEPTH GATE SAYS WHOSE STACK IT READS (lane bbcall24, 2026-12-22).
 *
 * Why: facing a raise, what can be won or lost is the smaller of the Horse's stack and the raiser's. HorsePreflop.ts gates
 * most of those decisions on `stackBB` (the Horse's own chips) and on the M zones built from it. That is how the big blind
 * came to fold 14,979 callable hands a week (the jam-or-fold zone has no call and the 12-25 bb call bar is raised, both on
 * his own stack; docs/horse-root-causes.d/the-big-blind-read-his-own-stack-where-the-question-was-the-effective-one.md).
 *
 * The register below names every comparison of an own-stack depth in HorsePreflop.ts and what it asks:
 *  own    the question really is about his own chips (first in, a crumb he cannot save, the survival premium);
 *  OPEN   it faces a raise and should read the effective stack: a known finding, in play today, `week` = Horse first
 *         decisions facing one open on Dec 4-10 where the two stacks fall on different sides of the gate.
 * A new comparison, or one more of a listed one, fails here until it is written down with its question. Prefer
 * `Math.min(stackBB, ctx.effectiveStackBB ?? stackBB)`; an effective read needs no entry.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

type Asks = 'own' | 'OPEN';
const REGISTER: Record<string, { n: number; asks: Asks; what: string; week?: number }> = {
  'stackBB <= 2': { n: 2, asks: 'own', what: 'a stack of 2 bb is priced in' },
  'stackBB <= COMMITTED_CRUMBS_BB': { n: 1, asks: 'own', what: 'crumbs left after a call' },
  'stackBB > 150': { n: 2, asks: 'own', what: 'very deep loosening and open size (cash)' },
  'stackBB < 50': { n: 1, asks: 'OPEN', what: 'call bar +0.03 facing a raise', week: 34589 },
  'Math.max(0, stackBB - 12)': { n: 1, asks: 'own', what: 'All-In-Or-Fold tables' },
  'stackBB <= 7': { n: 2, asks: 'own', what: 'first-in jam' },
  'effM < 5': { n: 3, asks: 'own', what: 'first-in jam and commitment by his own orbit cost' },
  'effM < 3': { n: 3, asks: 'own', what: 'the same' },
  'effM >= 5': { n: 3, asks: 'own', what: 'survival premium of his own life' },
  'stackBB <= 12': {
    n: 3,
    asks: 'OPEN',
    what: 'jam-or-fold zone, facing a raise too: the zone has no call at all (the big blind is answered by holdemTournamentBigBlindCallIsPricedAtEffectiveDepth)',
    week: 44,
  },
  'v82HandStartBB <= 12': { n: 1, asks: 'OPEN', what: 'the same zone two- and three-handed' },
  'v82HandStartBB * v82DepthScale < V70_SHORT_HANDED_JAM_MAX_BB': {
    n: 1,
    asks: 'OPEN',
    what: 'the same zone two- and three-handed',
  },
  'effM < 6': { n: 1, asks: 'OPEN', what: 'the jam-or-fold zone by his own M' },
  'effStackBB <= PUSH_FOLD_MAX_BB': { n: 1, asks: 'OPEN', what: 'its depth cap', week: 85782 },
  'effStackBB <= V70_SHORT_HANDED_JAM_MAX_BB': { n: 2, asks: 'OPEN', what: 'its 15 bb caps' },
  'effM < 10': { n: 1, asks: 'own', what: 'first-in orange zone' },
  'stackBB <= 22': {
    n: 2,
    asks: 'OPEN',
    what: 'first-in orange zone, and the re-shove over a middle open',
    week: 85782,
  },
  'stackBB > 0': { n: 1, asks: 'own', what: 'a division guard' },
  'stackBB <= 8': { n: 1, asks: 'own', what: 'Omaha jam-or-fold (ablation path)' },
  'effM < 4': { n: 1, asks: 'own', what: 'Omaha jam-or-fold (ablation path)' },
  'effStackBB >= 16': { n: 1, asks: 'OPEN', what: 're-shove wedge over one open', week: 97628 },
  'effStackBB <= 26': { n: 1, asks: 'OPEN', what: 'the same wedge', week: 97628 },
  'Math.max(0, stackBB - 20)': { n: 1, asks: 'OPEN', what: 're-shove penalty', week: 77300 },
  'stackBB <= 20': { n: 1, asks: 'OPEN', what: 're-shove over a late open', week: 77300 },
  'stackBB <= 25': {
    n: 5,
    asks: 'OPEN',
    what: 'the 12-25 bb call bar +0.05, the big blind -0.02 (two), the Omaha re-shove, the open size',
    week: 97083,
  },
  'effM < 12': { n: 1, asks: 'OPEN', what: 're-shove over a middle open by his own M' },
  'effStackBB >= 35': { n: 1, asks: 'own', what: 'first in' },
  'stackBB <= 30': { n: 1, asks: 'own', what: 'first in, satellite' },
  'stackBB > 25': { n: 1, asks: 'own', what: 'first in, blind against blind' },
  'stackBB > 12': { n: 1, asks: 'OPEN', what: 'the 12-25 bb call bar +0.05', week: 97083 },
  'stackBB >= 25': { n: 1, asks: 'OPEN', what: 'late cold call -0.03', week: 95820 },
  'stackBB >= 16': { n: 1, asks: 'OPEN', what: 'pay-jump flat', week: 89466 },
  'stackBB <= 38': { n: 1, asks: 'OPEN', what: 'pay-jump flat', week: 89466 },
  'stackBB <= 40': { n: 1, asks: 'OPEN', what: 'tournament 3-bet trim', week: 58410 },
  'stackBB <= 55': { n: 1, asks: 'OPEN', what: 'Omaha cold call' },
};
const GATE =
  /(?<![.\w])(?:effStackBB|stackBB|effM|v82HandStartBB(?: \* v82DepthScale)?)\s*(?:<=|<|>=|>)\s*[\w.]+|Math\.max\(0, stackBB - \d+\)/g;
function gates(source: string): Record<string, number> {
  const code = source
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .split('\n')
    .map((l) => l.replace(/(^|\s)\/\/.*$/, ' '))
    .join('\n');
  const out: Record<string, number> = {};
  for (const m of code.matchAll(GATE)) {
    const k = m[0].replace(/\s+/g, ' ');
    out[k] = (out[k] ?? 0) + 1;
  }
  return out;
}

describe('a preflop depth gate says whose stack it reads', () => {
  it('every own-stack gate in HorsePreflop.ts is registered with its question', () => {
    const src = readFileSync(new URL('./HorsePreflop.ts', import.meta.url), 'utf8');
    const want = Object.fromEntries(Object.entries(REGISTER).map(([k, v]) => [k, v.n]));
    expect(gates(src)).toEqual(want);
  });
  it('the scan sees a new gate and ignores comments and effective reads', () => {
    expect(gates('if (stackBB <= 18) x(); // stackBB <= 9\n/* effM < 2 */')).toEqual({
      'stackBB <= 18': 1,
    });
    expect(gates('if (ctx.stackBB <= 18 || Math.min(stackBB, effective) <= 18) x();')).toEqual({});
  });
});
