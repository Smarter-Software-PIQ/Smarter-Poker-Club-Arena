/**
 * LAW: THE PAIRWISE PRIZE FACTOR IS EXACT MALMUTH-HARVILLE AGAINST THAT OPPONENT (PLO lead-21 worker icm21,
 * 2026-12-17).
 *
 * WHY. The grade of holdemTournamentAllInIsPricedOnPrizeAgainstThePlayersInvolved failed its bar B16: the bar's own
 * checker disagreed with the engine on 99 of 200 real late-stage spots (max 3.59). A third independent computation
 * settled it: the engine was exact on all 200 (|diff| < 1e-13); the checker valued the hero's bust at the place
 * above the one he finishes in (it counted the players left AFTER the bust). Nothing pinned the live pairwise factor
 * to the definition, so either side could drift unseen. This law pins it. Written first, it found a real defect in
 * the live path: HorseLogic.opponentPayJumpFactor placed hero through realIcmInputs as (chips / bigBlind) * bigBlind,
 * a number that differs from the chips in the last bit for about one stack in eight, while the risk stayed the raw
 * chips; hero kept a dust stack where he busts and the bust was priced as a survival (paid bust off: 4.70 read as
 * 1.29 on a real final table). Fixed at the source: realIcmInputs takes chips (2026-12-17).
 *
 * DEFINITION (IcmModel.pairwiseBubbleFactor's doc comment): hero risks r = min(risk, hero, opponent) against THAT
 * opponent, every other stack unchanged; factor = (equity now - equity after losing r) / (equity after winning r -
 * equity now), clamped to 1..5 (5 where nothing can be won); a bust is worth the place it finishes (n-th of the n
 * alive before the pot) with icmBustPaysPlace, 0 without; the fold branch is the stack less foldCostChips.
 *
 * Holds, against the independent recursion below (a forward pass over the SET of players already placed, sharing no
 * code with IcmModel), within 1e-9:
 *  (1) IcmModel.pairwiseBubbleFactor on the 200 fixed real spots (fixture: final-table hands Dec 7-14 2026, stacks
 *      and payouts only; the B16 spots), with the paid bust on and off;
 *  (2) the same on 400 generated fields (3-10 alive, tied payouts, partial risks, a fold cost);
 *  (3) HorseLogic.opponentPayJumpFactor end to end on the 200 spots (the opponent found by identity in the context's
 *      vector): the clamped factor, null below OPPONENT_PRIZE_EQUITY_MIN_FACTOR.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  OPPONENT_PRIZE_EQUITY_MIN_FACTOR,
  opponentPayJumpFactor,
  withOpponentPrizeEquity,
} from './HorseLogic.js';
import { pairwiseBubbleFactor, withIcmBustPaysPlace } from './IcmModel.js';
import { NO_BOUNTY, buildSpot, uid } from './AShortStackJamPricesThePayJump.test-support.js';

interface Spot {
  stacks: number[];
  pay: number[];
  hero: number;
  opp: number;
}
const SPOTS: Spot[] = JSON.parse(
  readFileSync(
    new URL('./APairwisePrizeFactorIsExactMalmuthHarville.fixture.json', import.meta.url),
    'utf8'
  )
);

/** Prize equity of h: f[S] = P(the first |S| places are exactly S); a zero stack takes the bottom places. */
function independentEquity(
  st: number[],
  pay: number[],
  h: number,
  aliveBefore: number,
  bustPays: boolean
): number {
  if (!(st[h]! > 0)) return bustPays ? (pay[aliveBefore - 1] ?? 0) : 0;
  const idx = st.map((_, k) => k).filter((k) => st[k]! > 0);
  const n = idx.length;
  const total = idx.reduce((a, k) => a + st[k]!, 0);
  const hp = idx.indexOf(h);
  let f = new Map<number, number>([[0, 1]]);
  let eq = 0;
  for (let size = 0; size < n; size++) {
    const g = new Map<number, number>();
    for (const [S, p] of f) {
      let placed = 0;
      for (let j = 0; j < n; j++) if ((S >> j) & 1) placed += st[idx[j]!]!;
      const rem = total - placed;
      for (let j = 0; j < n; j++) {
        if ((S >> j) & 1) continue;
        const q = (p * st[idx[j]!]!) / rem;
        if (j === hp) eq += q * (pay[size] ?? 0);
        else g.set(S | (1 << j), (g.get(S | (1 << j)) ?? 0) + q);
      }
    }
    f = g;
  }
  return eq;
}
function independentFactor(
  st: number[],
  pay: number[],
  h: number,
  o: number,
  risk: number,
  bustPays: boolean,
  foldCost = 0
): number {
  const r = Math.min(risk, st[h]!, st[o]!);
  const alive = st.filter((x) => x > 0).length;
  const up = st.slice();
  up[h]! += r;
  up[o]! -= r;
  const dn = st.slice();
  dn[h]! -= r;
  dn[o]! += r;
  const folded = st.slice();
  folded[h] = Math.max(0, st[h]! - foldCost);
  const now = independentEquity(folded, pay, h, alive, bustPays);
  const gain = independentEquity(up, pay, h, alive, bustPays) - now;
  const loss = now - independentEquity(dn, pay, h, alive, bustPays);
  if (gain <= 1e-12) return 5;
  return Math.max(1, Math.min(5, loss / gain));
}
const pct = (pay: number[]) => {
  const s = pay.reduce((a, b) => a + b, 0);
  return pay.map((x) => (100 * x) / s);
};

/** Deterministic generator (no global random draw). */
function lcg(seed: number) {
  let x = seed >>> 0;
  return () => (x = (Math.imul(x, 1664525) + 1013904223) >>> 0) / 2 ** 32;
}
function generated(count: number) {
  const rnd = lcg(20261217);
  const out: Array<Spot & { risk: number; foldCost: number }> = [];
  for (let i = 0; i < count; i++) {
    const n = 3 + Math.floor(rnd() * 8);
    const stacks = Array.from({ length: n }, () => 1 + Math.floor(rnd() * 1_000_000));
    const places = 1 + Math.floor(rnd() * (n + 2));
    const pay: number[] = [];
    let v = 100;
    for (let k = 0; k < places; k++) {
      if (k > 0 && rnd() > 0.25) v *= 0.4 + rnd() * 0.6; // a quarter of places tie the one above
      pay.push(v);
    }
    const hero = Math.floor(rnd() * n);
    let opp = Math.floor(rnd() * (n - 1));
    if (opp >= hero) opp++;
    const cap = Math.min(stacks[hero]!, stacks[opp]!);
    const risk = rnd() < 0.5 ? cap : Math.max(1, Math.floor(cap * rnd()));
    const foldCost = rnd() < 0.3 ? Math.floor(stacks[hero]! * 0.2 * rnd()) : 0;
    out.push({ stacks, pay, hero, opp, risk, foldCost });
  }
  return out;
}

describe('LAW: the pairwise prize factor is exact Malmuth-Harville against that opponent', () => {
  it('the fixture is the 200 fixed real spots', () => {
    expect(SPOTS.length).toBe(200);
    for (const s of SPOTS) {
      expect(s.stacks.length).toBeGreaterThanOrEqual(3);
      expect(s.stacks.length).toBeLessThanOrEqual(10);
      expect(s.hero).not.toBe(s.opp);
    }
  });

  for (const bustPays of [true, false]) {
    it(`IcmModel.pairwiseBubbleFactor equals the independent recursion on the 200 real spots (paid bust ${bustPays ? 'on' : 'off'})`, () => {
      let worst = 0;
      for (const s of SPOTS) {
        const pay = pct(s.pay);
        const risk = Math.min(s.stacks[s.hero]!, s.stacks[s.opp]!);
        const engine = withIcmBustPaysPlace(bustPays, () =>
          pairwiseBubbleFactor(s.stacks.slice(), pay, s.hero, s.opp, risk)
        );
        worst = Math.max(
          worst,
          Math.abs(engine - independentFactor(s.stacks, pay, s.hero, s.opp, risk, bustPays))
        );
      }
      expect(worst).toBeLessThan(1e-9);
    });

    it(`IcmModel.pairwiseBubbleFactor equals the independent recursion on 400 generated fields (paid bust ${bustPays ? 'on' : 'off'})`, () => {
      let worst = 0;
      for (const s of generated(400)) {
        const engine = withIcmBustPaysPlace(bustPays, () =>
          pairwiseBubbleFactor(
            s.stacks.slice(),
            s.pay.slice(),
            s.hero,
            s.opp,
            s.risk,
            undefined,
            s.foldCost
          )
        );
        const exact = independentFactor(
          s.stacks,
          s.pay,
          s.hero,
          s.opp,
          s.risk,
          bustPays,
          s.foldCost
        );
        worst = Math.max(worst, Math.abs(engine - exact));
      }
      expect(worst).toBeLessThan(1e-9);
    });
  }

  it('HorseLogic.opponentPayJumpFactor prices the 200 real spots at the exact factor against THAT opponent', () => {
    let priced = 0;
    for (const s of SPOTS) {
      const n = s.stacks.length;
      const seatStacks: Record<number, number> = {};
      s.stacks.forEach((v, i) => (seatStacks[i + 1] = v));
      const pay = pct(s.pay);
      const { gs } = buildSpot({
        stacks: seatStacks,
        dealer: 1,
        sb: 2,
        bb: 3,
        hero: s.hero + 1,
        foldedBefore: [],
        tournament: {
          ...NO_BOUNTY,
          playersLeft: n,
          spotsPaid: pay.length,
          inMoney: n <= pay.length,
          finalTable: true,
          payoutPct: pay,
          stacks: s.stacks.slice(),
          stackByUser: Object.fromEntries(s.stacks.map((v, i) => [uid(i + 1), v])),
        },
      });
      const hero = s.stacks[s.hero]!;
      const opp = s.stacks[s.opp]!;
      const risk = Math.min(hero, opp);
      for (const bustPays of [true, false]) {
        const got = withIcmBustPaysPlace(bustPays, () =>
          withOpponentPrizeEquity(true, () =>
            opponentPayJumpFactor(
              gs,
              uid(s.hero + 1),
              hero,
              { userId: uid(s.opp + 1), chips: opp },
              risk
            )
          )
        );
        const exact = independentFactor(s.stacks, pay, s.hero, s.opp, risk, bustPays);
        if (exact < OPPONENT_PRIZE_EQUITY_MIN_FACTOR) expect(got).toBeNull();
        else {
          expect(got).not.toBeNull();
          expect(Math.abs(got! - exact)).toBeLessThan(1e-9);
          priced++;
        }
      }
    }
    // the law must price real spots, not pass by returning null everywhere
    expect(priced).toBeGreaterThan(100);
  });
});
