/**
 * LAW: A MULTIWAY OMAHA FIELD IS DRAWN FROM ITS OWN STREAMS, NEVER FROM THE BETTOR'S WALK (PLO lead-24, walkfix24,
 * 2026-12-20; docs/horse-root-causes.d/omaha-multiway-field-draws-share-one-walk.md).
 *
 * In the five joint multiway samplers of Omaha facing-bet pricing (the flop counts omahaFlopEvCounts, the turn and
 * river joint omahaShownJoint, the PLO6 river joint of plo6FacingBetPricedV2, plo6MultiwayTurnJoint and
 * plo6MultiwayRiverVerdict) the holding drawn for every other player (a caller, an earlier all-in, a player still to
 * act) comes from his own seeded stream (HorseOmahaFieldDraws):
 *  1. every field draw is a function of the decision's sample seed, the player's role and slot, and the showdown set
 *     alone: it equals the value his stream gives at that set, whatever the bettor's walk drew or consumed, and the
 *     same field is drawn when the bettor's regions change (another value share);
 *  2. no field player's draw depends on the bettor's: the table of the bettor's walk position (value sets) against
 *     each field player's draw position shows no dependence (chi-square under df + 6 sd; 10 x 10 on the flop, 5 x 5
 *     elsewhere) and the rate a field player draws in the stronger half of his range is within 4.5 SE of his overall
 *     rate in every quintile of the bettor's position;
 *  3. a decision is reproducible run to run: the same node gives the same counts and the same verdict on a re-run,
 *     after unrelated decisions in between and after the flop sample cache is cleared;
 *  4. heads-up (no field) the bettor's walks are untouched: the flop counts serialize to the hash recorded from the
 *     code before the fix.
 * The walk the samplers used before the fix (one golden-ratio step shared by the bettor and the field) fails 1 and 2
 * on every sampler (shown by swapping the streams for that walk; recorded in the root-cause entry).
 *
 * Hands are generated (fixed LCGs): the Horse's own cards and the board only. Nothing reads another player's cards.
 */
import { createHash } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';
import type { Card, SeatPlayer } from '../types.js';
import type { HorseGameStateV2 } from './HorseLogic.js';
import { HorseMind } from './HorseMind.js';
import { omahaFacingBetEvSpot } from './HorseOmahaFacingBetEv.js';
import { omahaShownJoint } from './HorseOmahaFacingBetEvShownField.js';
import {
  omahaFieldDrawStream,
  omahaFieldDrawSubSeed,
  omahaFieldDrawTag,
  omahaFieldDrawTraceSet,
  type OmahaFieldDrawSource,
} from './HorseOmahaFieldDraws.js';
import { omahaFlopEvCounts, omahaFlopEvCountsResetCache } from './HorseOmahaFlopFacingBetEv.js';
import { plo6FacingBetPricedV2 } from './HorsePlo6FacingBetPricedV2.js';
import { plo6MultiwayTurnJoint } from './HorsePlo6MultiwayTurnField.js';
import { plo6MultiwayRiverVerdict } from './HorsePlo6RiverDefence.js';
import { PLO6_SHOWN_SETS, plo6ShownMultiwayEquity } from './HorsePlo6RiverShownRange.js';

const RANKS = ['2', '3', '4', '5', '6', '7', '8', '9', 'T', 'J', 'Q', 'K', 'A'] as const;
const SUITS = ['clubs', 'diamonds', 'hearts', 'spades'] as const;

function dealer(seed: number) {
  let s = seed >>> 0;
  const rnd = (): number => {
    s = (Math.imul(s, 1103515245) + 12345) >>> 0;
    return s / 4294967296;
  };
  return (holeCount: number, boardCount: number): { hole: Card[]; board: Card[] } => {
    const deck = SUITS.flatMap((suit) => RANKS.map((rank) => ({ rank, suit }) as Card));
    for (let i = deck.length - 1; i > 0; i--) {
      const j = Math.floor(rnd() * (i + 1));
      [deck[i], deck[j]] = [deck[j], deck[i]];
    }
    return { hole: deck.slice(0, holeCount), board: deck.slice(holeCount, holeCount + boardCount) };
  };
}

interface Rec {
  source: OmahaFieldDrawSource;
  seed: number;
  inCount: number;
  slot: number;
  bettor: number;
  value: boolean;
  field: number[];
}
function traced(run: () => unknown): { recs: Rec[]; result: unknown } {
  const recs: Rec[] = [];
  omahaFieldDrawTraceSet((source, seed, inCount, slot, bettor, value, field) =>
    recs.push({ source, seed, inCount, slot, bettor, value, field: [...field] })
  );
  try {
    return { recs, result: run() };
  } finally {
    omahaFieldDrawTraceSet(null);
  }
}

/** Each field draw equals his own stream's value at that set (slot k = the (k+1)-th number of the stream). */
function drawsArePure(recs: Rec[]): boolean {
  if (recs.length === 0) return false;
  const streams = new Map<string, { at: number; next: () => number; last: number }>();
  for (const r of recs)
    for (let f = 0; f < r.field.length; f++) {
      const id = `${r.source}|${r.seed}|${omahaFieldDrawTag(f, r.inCount)}`;
      let s = streams.get(id);
      if (!s || s.at > r.slot) {
        s = {
          at: -1,
          next: omahaFieldDrawStream(
            omahaFieldDrawSubSeed(r.seed, omahaFieldDrawTag(f, r.inCount))
          ),
          last: NaN,
        };
        streams.set(id, s);
      }
      while (s.at < r.slot) {
        s.last = s.next();
        s.at++;
      }
      if (s.last !== r.field[f]) return false;
    }
  return true;
}

/** Chi-square of the Q x Q table bettor (value sets) x field slot, and the largest z of the strong-half rate by quintile. */
function dependence(
  recs: Rec[],
  slot: number,
  Q: number
): { chi2: number; df: number; zMax: number } {
  const value = recs.filter((r) => r.value);
  const g = Array.from({ length: Q }, () => new Array<number>(Q).fill(0));
  const q5 = Array.from({ length: 5 }, () => [0, 0]);
  for (const r of value) {
    const a = Math.min(Q - 1, Math.floor(r.bettor * Q));
    const b = Math.min(Q - 1, Math.floor(r.field[slot] * Q));
    g[a][b]++;
    const a5 = Math.min(4, Math.floor(r.bettor * 5));
    q5[a5][0]++;
    if (r.field[slot] < 0.5) q5[a5][1]++;
  }
  const n = value.length;
  const row = g.map((x) => x.reduce((u, v) => u + v, 0));
  const col = g[0].map((_, b) => g.reduce((u, x) => u + x[b], 0));
  let chi2 = 0;
  for (let a = 0; a < Q; a++)
    for (let b = 0; b < Q; b++) {
      const e = (row[a] * col[b]) / n;
      if (e > 0) chi2 += (g[a][b] - e) ** 2 / e;
    }
  const p = q5.reduce((u, x) => u + x[1], 0) / n;
  let zMax = 0;
  for (const [c, h] of q5)
    if (c > 0) zMax = Math.max(zMax, Math.abs(h / c - p) / Math.sqrt((p * (1 - p)) / c));
  return { chi2, df: (Q - 1) * (Q - 1), zMax };
}
const independent = (recs: Rec[], Q: number): boolean => {
  if (recs.filter((r) => r.value).length < 100) return false;
  for (let slot = 0; slot < recs[0].field.length; slot++) {
    const d = dependence(recs, slot, Q);
    if (!(d.chi2 < d.df + 6 * Math.sqrt(2 * d.df) && d.zMax < 4.5)) return false;
  }
  return true;
};

// --- PLO6 river states (a bettor, the Horse, `behind` players still to act) ---
function riverState(
  hole: Card[],
  board: Card[],
  toCall: number,
  behind: number
): { hero: SeatPlayer; gs: HorseGameStateV2 } {
  const pot = 100;
  const seat = (s: number, name: string, extra: Partial<Record<string, unknown>>): SeatPlayer =>
    ({
      seat: s,
      user_id: `00000000-0000-4000-8000-00000000000${s}`,
      name,
      stack: 300,
      bet: 0,
      totalInvested: 20,
      cards: [],
      is_folded: false,
      is_all_in: false,
      is_sitting_out: false,
      ...extra,
    }) as unknown as SeatPlayer;
  const hero = seat(2, 'hero', { cards: hole, is_horse: true });
  const players: SeatPlayer[] = [
    seat(1, 'bettor', { bet: toCall, totalInvested: 20 + toCall }),
    hero,
  ];
  const history: NonNullable<HorseGameStateV2['actionHistory']> = [
    { userId: 'u1', seat: 1, stage: 'preflop', action: 'call', amount: 2, timestamp: 1 },
  ];
  for (let i = 0; i < behind; i++) {
    players.push(seat(3 + i, `behind${i}`, {}));
    history.push({
      userId: `u${3 + i}`,
      seat: 3 + i,
      stage: 'preflop',
      action: 'call',
      amount: 2,
      timestamp: 1,
    });
  }
  history.push(
    { userId: 'u2', seat: 2, stage: 'preflop', action: 'check', amount: 0, timestamp: 2 },
    { userId: 'u1', seat: 1, stage: 'river', action: 'bet', amount: toCall, timestamp: 3 }
  );
  const gs = {
    gameVariant: 'plo6',
    gameMode: 'cash',
    bettingStructure: 'pot_limit',
    stage: 'river',
    boardCount: 1,
    bombPot: false,
    allInOrFold: false,
    wagersCapped: false,
    rakeConfig: { percent: 0, cap: 0 },
    bigBlind: 2,
    smallBlind: 1,
    dealerSeat: 2 + behind,
    pot,
    currentBet: toCall,
    toCall,
    minRaiseTo: 2 * toCall,
    maxRaiseTo: toCall + pot + toCall,
    communityCards: board,
    players,
    legalActions: ['fold', 'call', 'raise', 'all_in'],
    actionHistory: history,
  } as unknown as HorseGameStateV2;
  return { hero, gs };
}

// One generated decision of each sampler, with a field of `shape` (callers already in, players behind).
type Case = { source: OmahaFieldDrawSource; Q: number; run: (share: number) => unknown };
const SHAPES = [
  { always: [0.55], behind: 1 },
  { always: [] as number[], behind: 2 },
];
function cases(d: number): Case[] {
  const shape = SHAPES[d % SHAPES.length];
  const deal = dealer(1000 + d);
  const f = deal(d % 2 === 0 ? 4 : 5, 3);
  const t = deal(d % 2 === 0 ? 4 : 5, 4);
  const r = deal(d % 2 === 0 ? 5 : 4, 5);
  const t6 = deal(6, 4);
  const r6 = deal(6, 5);
  const behind6 = 1 + (d % 2);
  return [
    {
      source: 'flop',
      Q: 10,
      run: (share) => {
        omahaFlopEvCountsResetCache();
        return omahaFlopEvCounts(f.hole, f.board, [], share, {
          always: shape.always,
          behind: shape.behind,
          behindShare: 0.55,
        });
      },
    },
    {
      source: 'shown',
      Q: 5,
      run: (share) => omahaShownJoint(t.hole, t.board, [], share, shape.always, shape.behind, 0.45),
    },
    {
      source: 'shown',
      Q: 5,
      run: (share) => omahaShownJoint(r.hole, r.board, [], share, shape.always, shape.behind, 0.35),
    },
    {
      source: 'plo6Turn',
      Q: 5,
      run: (share) =>
        plo6MultiwayTurnJoint(t6.hole, t6.board, [], share, shape.always, shape.behind, 0.4),
    },
    {
      source: 'plo6River',
      Q: 5,
      run: (share) => {
        const { hero, gs } = riverState(r6.hole, r6.board, 50, behind6);
        const spot = omahaFacingBetEvSpot(hero, gs, { plo6Priced: true });
        return spot
          ? plo6MultiwayRiverVerdict(hero, gs, { rake: 0 }, { ...spot, valueShare: share })
          : null;
      },
    },
    {
      source: 'plo6V2River',
      Q: 5,
      // the V2 river joint reads its value share from the bet: a second size is a second set of bettor regions
      run: (share) => {
        const { hero, gs } = riverState(r6.hole, r6.board, share < 0.4 ? 50 : 90, behind6);
        return plo6FacingBetPricedV2(hero, gs, { rake: 0, inPosition: true, realization: 0.9 });
      },
    },
  ];
}
const DECISIONS = 6;

afterEach(() => {
  omahaFieldDrawTraceSet(null);
  HorseMind.reset();
});

describe('LAW: a multiway Omaha field is drawn from its own streams, never from the bettor walk', () => {
  it('every sampler draws a field, and every field draw is his own stream at that set (whatever the bettor drew)', () => {
    const seen = new Map<OmahaFieldDrawSource, number>();
    for (let d = 0; d < DECISIONS; d++)
      for (const c of cases(d)) {
        const { recs } = traced(() => c.run(0.3));
        if (recs.length === 0) continue;
        expect(recs.every((x) => x.source === c.source)).toBe(true);
        seen.set(c.source, (seen.get(c.source) ?? 0) + 1);
        expect(drawsArePure(recs)).toBe(true);
      }
    for (const s of ['flop', 'shown', 'plo6Turn', 'plo6River', 'plo6V2River'] as const)
      expect(seen.get(s) ?? 0).toBeGreaterThanOrEqual(3);
  });

  it('the same field is drawn when the bettor regions change (another value share), set by set', () => {
    let compared = 0;
    for (let d = 0; d < DECISIONS; d++)
      for (const c of cases(d)) {
        const a = traced(() => c.run(0.25)).recs;
        const b = traced(() => c.run(0.6)).recs;
        if (a.length === 0 || b.length === 0) continue;
        const bySlot = new Map(b.map((x) => [x.slot, x.field.join(',')]));
        for (const x of a) {
          const y = bySlot.get(x.slot);
          if (y !== undefined) {
            expect(y).toBe(x.field.join(','));
            compared++;
          }
        }
      }
    expect(compared).toBeGreaterThan(1000);
  });

  it('no field player is drawn in step with the bettor: no dependence in any decision of any sampler', () => {
    let tables = 0;
    for (let d = 0; d < DECISIONS; d++)
      for (const c of cases(d)) {
        const { recs } = traced(() => c.run(0.3));
        if (recs.filter((x) => x.value).length < 100) continue;
        expect({ source: c.source, d, independent: independent(recs, c.Q) }).toEqual({
          source: c.source,
          d,
          independent: true,
        });
        tables++;
      }
    expect(tables).toBeGreaterThanOrEqual(15);
  });

  it('a decision is reproducible run to run (other decisions in between, the flop cache cleared)', () => {
    for (let d = 0; d < DECISIONS; d++) {
      const cs = cases(d);
      const first = cs.map((c) => JSON.stringify(c.run(0.3)));
      // unrelated decisions in between
      for (const c of cases(d + 50)) c.run(0.45);
      omahaFlopEvCountsResetCache();
      const again = [...cs]
        .reverse()
        .map((c) => JSON.stringify(c.run(0.3)))
        .reverse();
      expect(again).toEqual(first);
    }
  });

  it('heads-up (no field) the flop counts are the numbers of the code before the fix', () => {
    const deal = dealer(4242);
    const res: unknown[] = [];
    for (let i = 0; i < 12; i++) {
      const x = deal(i % 2 === 0 ? 4 : 5, 3);
      omahaFlopEvCountsResetCache();
      const c = omahaFlopEvCounts(x.hole, x.board, [], [0.3, 0.5, 0.7][i % 3]!);
      res.push(
        c === null
          ? null
          : { value: c.value, other: c.other, jointValue: c.jointValue, jointOther: c.jointOther }
      );
    }
    expect(createHash('sha256').update(JSON.stringify(res)).digest('hex')).toBe(
      'ccbb1dd943106569d54ed75500f80dddf212906757a44f50c49fcb95451173c4'
    );
  });

  // The sixth sampler draws twice for each set. Its two streams have the
  // same slot numbers, so compare them separately instead of keying by slot.
  it('PLO6 shown-hand river draws keep both streams independent and reproducible', () => {
    const deal = dealer(1962);
    // Broad synthetic ranges keep enough disjoint hands available even
    // when two players have to be drawn from the same range.
    const first = [1, 2, 3, 4, 5, 6, 7, 8].map((weight) => weight / 36);
    const second = [...first].reverse();
    for (const { always, behind } of SHAPES) {
      const { hole, board } = deal(6, 5);
      const run = (hist: readonly number[]) =>
        traced(() => plo6ShownMultiwayEquity(hole, board, [], hist, always.length, behind));
      const a = run(first);
      const b = run(second);
      expect(a.result).not.toBeNull();
      expect(b.result).not.toBeNull();
      expect(a.recs).toHaveLength(2 * PLO6_SHOWN_SETS);
      expect(
        a.recs.every(
          (r) =>
            r.source === 'plo6ShownRiver' &&
            r.inCount === always.length &&
            r.field.length === always.length + behind
        )
      ).toBe(true);
      expect(drawsArePure(a.recs)).toBe(true);
      const seeds = new Set(a.recs.map((r) => r.seed));
      expect(seeds.size).toBe(2);
      for (const seed of seeds) {
        const stream = a.recs.filter((r) => r.seed === seed);
        expect(stream).toHaveLength(PLO6_SHOWN_SETS);
        expect(independent(stream, 5)).toBe(true);
      }
      expect(b.recs).toEqual(a.recs);
      expect(run(first).result).toEqual(a.result);
    }
  });

  it('each role and slot has its own sub-seed and stream', () => {
    const seeds = new Set(
      ['in:0', 'in:1', 'behind:0', 'behind:1', 'behind:2'].map((t) =>
        omahaFieldDrawSubSeed(12345, t)
      )
    );
    expect(seeds.size).toBe(5);
    expect(omahaFieldDrawSubSeed(12345, 'behind:0')).not.toBe(
      omahaFieldDrawSubSeed(12346, 'behind:0')
    );
  });
});
