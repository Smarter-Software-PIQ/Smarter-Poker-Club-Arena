/**
 * LAW: THE CONVERGED OMAHA READ OF horsePostflopIsPricedNeverRolled IS CHEAPER AND EXACTLY THE SAME
 * (2026-12-13, PLO / Horse strategy lane lead-20, worker prfinish20c; PR #13360).
 *
 * WHY. The tail law (aStagedOmahaOptionHasNoSlowTail.law.test.ts) read the option at tail 1.97-2.23 against its bar of
 * 2 on hosted runners (2.04 on the Mac): on the slowest heads-up PLO4/PLO5 turn nodes its converged equity read (3x
 * the sample, no early exit) and the thin value pool it reads (HorseOmahaThinValueContinuingRange) were the cost. The
 * fix is at the source and changes no number:
 *  1. omahaThinValuePool scores the public board's own triples once per holding, not on every runout (the floor of
 *     omahaFastBestPre carries them into each runout's best);
 *  2. inside withOmahaHeroRunoutScoreMemo (the option's converged read only) simulateEquity scores the hero once per
 *     completed board within the call, and reads ranks, suits and card ids from this module's own tables
 *     (populateBoardTripleCacheOwn and scoreOmahaHiCachedBoardOwn: line for line the shared functions;
 *     placeOmahaBandCombo with cardIdOwn as its card id).
 * This law holds both to the old form: the pool equal to the ten-triple form (kept below as the reference), and
 * every simulateEquity read equal with and without the scope, with the random stream left at the same place.
 */
import { describe, expect, it } from 'vitest';
import {
  fastRandom,
  seedFastRandom,
  simulateEquity,
  variantInfo,
  withOmahaHeroRunoutScoreMemo,
  type OppPostflopRead,
} from './HorseEval.js';
import {
  OMAHA_FAST_PAIR_STRIDE,
  omahaFastBestPre,
  omahaFastCard,
  omahaFastPairsInto,
  omahaFastTriplesPre,
} from './HorseOmahaFastScore.js';
import {
  OMAHA_THIN_VALUE_POOL,
  OMAHA_THIN_VALUE_RUNOUTS,
  omahaThinValuePool,
} from './HorseOmahaThinValueContinuingRange.js';
import type { Card } from '../types.js';

const RANKS = ['2', '3', '4', '5', '6', '7', '8', '9', 'T', 'J', 'Q', 'K', 'A'];
const SUITS = ['clubs', 'diamonds', 'hearts', 'spades'];
const DECK: Card[] = [];
for (const r of RANKS) for (const s of SUITS) DECK.push({ rank: r, suit: s } as Card);

function rng(seed: number): () => number {
  let a = seed >>> 0 || 1;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
function deal(r: () => number, k: number): Card[] {
  const d = DECK.slice();
  for (let i = 0; i < k; i++) {
    const j = i + Math.floor(r() * (d.length - i));
    const t = d[i];
    d[i] = d[j];
    d[j] = t;
  }
  return d.slice(0, k);
}

/** omahaThinValuePool before the fix (every runout scored on its ten triples), the reference. */
function poolReference(hole: readonly Card[], board: readonly Card[], dead: readonly Card[]) {
  const n = hole.length;
  if ((n !== 4 && n !== 5) || (board.length !== 3 && board.length !== 4)) return null;
  const h = hole.map(omahaFastCard);
  const b = board.map(omahaFastCard);
  const d = (dead ?? []).map(omahaFastCard).filter((x) => x >= 0);
  if (h.some((x) => x < 0) || b.some((x) => x < 0)) return null;
  const used = new Set([...h, ...b, ...d]);
  if (new Set([...h, ...b]).size < h.length + b.length) return null;
  const unseen: number[] = [];
  for (let r = 2; r <= 14; r++)
    for (let s = 0; s < 4; s++) if (!used.has(r * 4 + s)) unseen.push(r * 4 + s);
  const m = unseen.length;
  const need = 5 - b.length;
  if (m < n + need + 2) return null;
  let seed = 0x7f4a7c15;
  for (const x of [...h].sort((p, q) => p - q)) seed = Math.imul(seed ^ x, 0x01000193);
  for (const x of [...b].sort((p, q) => p - q)) seed = Math.imul(seed ^ (x + 64), 0x01000193);
  const rnd = rng(seed >>> 0);
  const P = OMAHA_THIN_VALUE_POOL;
  const K = OMAHA_THIN_VALUE_RUNOUTS;
  const pool = new Int32Array(P * n);
  const pick = unseen.slice();
  for (let i = 0; i < P; i++)
    for (let j = 0; j < n; j++) {
      const k = j + Math.floor(rnd() * (m - j));
      const t = pick[j];
      pick[j] = pick[k];
      pick[k] = t;
      pool[i * n + j] = pick[j];
    }
  const pairsPer = (n * (n - 1)) / 2;
  const pairs = new Int32Array(P * pairsPer * OMAHA_FAST_PAIR_STRIDE);
  for (let i = 0; i < P; i++)
    omahaFastPairsInto(pool, i * n, n, pairs, i * pairsPer * OMAHA_FAST_PAIR_STRIDE);
  const heroPairs = new Int32Array(pairsPer * OMAHA_FAST_PAIR_STRIDE);
  omahaFastPairsInto(h, 0, n, heroPairs, 0);
  const strength = new Float64Array(P);
  const seen = new Float64Array(P);
  const won = new Float64Array(P);
  const score = new Float64Array(P);
  const ok = new Uint8Array(P);
  const board5 = [b[0], b[1], b[2], b[3] ?? 0, 0];
  for (let k = 0; k < K; k++) {
    const run: number[] = [];
    for (let guard = 0; guard < 64 && run.length < need; guard++) {
      const c = unseen[Math.floor(rnd() * m)];
      if (!run.includes(c)) run.push(c);
    }
    if (run.length < need) continue;
    for (let j = 0; j < need; j++) board5[b.length + j] = run[j];
    const T5 = omahaFastTriplesPre(board5);
    const me = omahaFastBestPre(heroPairs, 0, pairsPer, T5);
    let valid = 0;
    for (let i = 0; i < P; i++) {
      let clash = false;
      for (let j = 0; j < n && !clash; j++) clash = run.includes(pool[i * n + j]);
      ok[i] = clash ? 0 : 1;
      if (clash) continue;
      valid++;
      score[i] = omahaFastBestPre(pairs, i * pairsPer * OMAHA_FAST_PAIR_STRIDE, pairsPer, T5);
      won[i] += me > score[i] ? 1 : me === score[i] ? 0.5 : 0;
      seen[i] += 1;
    }
    if (valid < 2) continue;
    const sorted: number[] = [];
    for (let i = 0; i < P; i++) if (ok[i]) sorted.push(score[i]);
    sorted.sort((x, y) => x - y);
    for (let i = 0; i < P; i++) {
      if (!ok[i]) continue;
      let lo = 0;
      let hi = sorted.length;
      while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if (sorted[mid] < score[i]) lo = mid + 1;
        else hi = mid;
      }
      let up = lo;
      while (up < sorted.length && sorted[up] === score[i]) up++;
      strength[i] += (lo + (up - lo - 1) / 2) / Math.max(1, sorted.length - 1);
    }
  }
  const idx: number[] = [];
  for (let i = 0; i < P; i++) if (seen[i] > 0) idx.push(i);
  if (idx.length < P / 2) return null;
  idx.sort((x, y) => strength[y] / seen[y] - strength[x] / seen[x] || x - y);
  const eq = idx.map((i) => won[i] / seen[i]);
  let all = 0;
  let matchups = 0;
  for (const i of idx) {
    all += won[i] / seen[i];
    matchups += seen[i];
  }
  return { eq, eqAll: all / idx.length, matchups };
}

const READS: Array<OppPostflopRead | null> = [
  null,
  { aggrW: 0.14, checked: 0, streets: 2, lastFrac: 0.75, raised: false, bigBet: true },
  { aggrW: 0.3, checked: 1, streets: 1, lastFrac: 0.5, raised: true },
  { aggrW: 0, checked: 2 },
];
const BANDS: Array<[number, number] | null> = [null, [0.44, 0.91], [0.2, 0.7], [0.6, 1]];

describe('LAW: the converged Omaha read of horsePostflopIsPricedNeverRolled is cheaper and exactly the same', () => {
  it('the thin value pool equals its ten-triple form on 400 PLO4/PLO5 flops and turns', () => {
    const r = rng(20261213);
    let compared = 0;
    for (let t = 0; t < 400; t++) {
      const n = t % 2 === 0 ? 4 : 5;
      const boardLen = t % 4 < 2 ? 3 : 4;
      const deadN = t % 5 === 0 ? 2 : 0;
      const cs = deal(r, n + boardLen + deadN);
      const hole = cs.slice(0, n);
      const board = cs.slice(n, n + boardLen);
      const dead = cs.slice(n + boardLen);
      const got = omahaThinValuePool(hole, board, dead);
      const want = poolReference(hole, board, dead);
      expect(got).toEqual(want);
      if (want) compared++;
    }
    expect(compared).toBeGreaterThanOrEqual(390);
  });

  it('simulateEquity reads the same estimate, and leaves the stream at the same place, inside the scope', () => {
    const r = rng(1213);
    const variants = ['plo4', 'plo5', 'plo8', 'plo6'];
    let compared = 0;
    for (let t = 0; t < 240; t++) {
      const v = variants[t % variants.length];
      const vi = variantInfo(v);
      const n = vi.holeCount;
      const boardLen = t % 3 === 0 ? 3 : t % 3 === 1 ? 4 : 5;
      const opps = 1 + (t % 3);
      const cs = deal(r, n + boardLen + 1);
      const hole = cs.slice(0, n);
      const board = cs.slice(n, n + boardLen);
      const dead = t % 7 === 0 ? cs.slice(n + boardLen) : [];
      const bands = Array.from({ length: opps }, (_, o) => BANDS[(t + o) % BANDS.length]);
      const reads = Array.from({ length: opps }, (_, o) => READS[(t + 2 * o) % READS.length]);
      const iters = 120 + (t % 5) * 90;
      const adaptive = t % 4 === 3;
      const read = (scoped: boolean): [number, number] => {
        seedFastRandom(7000 + t);
        const go = () =>
          simulateEquity(
            hole,
            board,
            opps,
            vi,
            iters,
            bands,
            adaptive,
            undefined,
            reads,
            undefined,
            dead
          );
        const e = scoped ? withOmahaHeroRunoutScoreMemo(go) : go();
        return [e, fastRandom()];
      };
      const plain = read(false);
      const scoped = read(true);
      expect(scoped).toEqual(plain);
      // the scope is left: a read after it is the plain read
      expect(read(false)).toEqual(plain);
      compared++;
    }
    expect(compared).toBe(240);
  });

  it('a nested read inside the scope never reads a score of another call', () => {
    const r = rng(77);
    const vi = variantInfo('plo5');
    for (let t = 0; t < 40; t++) {
      const cs = deal(r, 5 + 4 + 5 + 4);
      const a = { hole: cs.slice(0, 5), board: cs.slice(5, 9) };
      const b = { hole: cs.slice(9, 14), board: cs.slice(14, 18) };
      const plain = (x: typeof a, s: number) => {
        seedFastRandom(s);
        return simulateEquity(x.hole, x.board, 1, vi, 300, [[0.3, 0.9]], false);
      };
      const wantA = plain(a, 1 + t);
      const wantB = plain(b, 2 + t);
      const [gotA, gotB] = withOmahaHeroRunoutScoreMemo(() => {
        const x = plain(a, 1 + t);
        const y = plain(b, 2 + t);
        return [x, y];
      });
      expect([gotA, gotB]).toEqual([wantA, wantB]);
    }
  });
});
