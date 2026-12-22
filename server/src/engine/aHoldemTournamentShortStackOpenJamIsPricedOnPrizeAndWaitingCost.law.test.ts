/**
 * LAW (PLO lead-24 worker shortstack24, 2026-12-21; bars: lane shortstack24/BARS.md, hashed before the code):
 * holdemTournamentShortStackOpenJamIsPricedOnPrizeAndWaitingCost.
 *
 * Owner order (Dec 21 11:38 AM): the shorter Horse stacks must understand the value and position they are in, how
 * important it is to finish in the money, and protect their stack. Measured (lane STEP1.md, hands Dec 4-21): the folded-to
 * open jam of a short Horse from the chip push/fold table is prize-negative within 2% of the money and on the bubble
 * while chip-positive. Where on, that jam is read at the prize factor of the players actually behind, the fold charged
 * its waiting cost (posted chips plus the next hand's forced bets), never above the chip answer.
 *
 * B1  the per-opponent factor equals an independent exact Malmuth-Harville calculation (written here, not the engine's)
 *     within 0.02 on fields of ten or fewer, and an independent Plackett-Luce sample on a 300-player field within its
 *     error; the next hand's forced bets equal an independent seat rotation on every probe.
 * B2  off is off (absent = false); on, a decision changes only from all in to fold or check, never adds a jam, and fires
 *     its per-hand rule receipt exactly when it changes; facing a raise or an all in nothing changes; cash untouched.
 * B6  rulings: a 20+ bb stack facing an all in of under 3 bb answers exactly as off; no early-position open shove of
 *     20-35 bb is produced.
 * B7  one clock population per priced decision at most; relative cost <= 1.5x the option-off decision.
 * B8  the same answer on a seed twice and with Math.random replaced; the option draws nothing from the global stream.
 */
import { readFileSync } from 'node:fs';
import { beforeAll, describe, expect, it } from 'vitest';
import {
  HorseLogic,
  shortOpenJamPrizeJamProbability,
  shortOpenJamPrizeOfLastDecision,
  type HorseGameStateV2,
} from './HorseLogic.js';
import { HorseMind } from './HorseMind.js';
import { fastRandom, seedFastRandom } from './HorseEval.js';
import { drainFires, enableBrainTelemetry } from './BrainTelemetry.js';
import { icmEstimatorCacheStats, withIcmBustPaysPlace } from './IcmModel.js';
import { nashV2CallWidth } from './HorseNashPushFoldV2.js';
import {
  nextHandForcedBets,
  shortStackOpenJamPrizeFactor,
  type ShortOpenJamPrizeOpponent,
} from './HorseHoldemTournamentShortStackOpenJamPrize.js';
import {
  NO_BOUNTY,
  buildSpot,
  repositoryPayoutLadder,
  uid,
  type SpotSpec,
} from './AShortStackJamPricesThePayJump.test-support.js';
import { OPTION_SWITCH_RELEASE_DEFAULT_OFF } from './HorseOptionSwitch.js';
import { OPTION_COST_LAWS } from './HorseOptionCostProof.js';
import {
  HAND_OPTION_RECEIPT_OPTIONS,
  HAND_OPTION_RULE_RECEIPTS,
} from './HorseHandOptionReceipts.js';
import { measureRelativeCost } from '../testing/relativeCost.js';
import { productionDecideOpts } from './HorseHoldemTournamentRaiseDefence.spots.js';

const OPT = 'holdemTournamentShortStackOpenJamIsPricedOnPrizeAndWaitingCost';
const RECEIPT = 'holdem_tournament_short_open_jam_prize';
/** The live base: production's switch snapshot (docs/horse-option-switch-state.json) mapped by this build, telemetry on. */
let BASE: Record<string, unknown> = {};
let ON: Record<string, unknown> = {};
const FIXTURE = JSON.parse(
  readFileSync(
    new URL('./ABountyOnlyEventKeepsTheReferenceAction.fixture.json', import.meta.url),
    'utf8'
  )
);
const PAYOUT = repositoryPayoutLadder(86);
const REMOTE = [900_000, 30_000, 25_000, 41_000, 22_000];

beforeAll(async () => {
  enableBrainTelemetry();
  BASE = { ...(await productionDecideOpts()), telemetry: true, observeMind: false };
  ON = { ...BASE, [OPT]: true };
});

/** A field around the table: `remote` players at other tables. */
function field(
  stacks: Record<number, number>,
  left: number,
  paid: number,
  remote = REMOTE,
  extra: Record<string, unknown> = {}
) {
  const byUser: Record<string, number> = {};
  for (const [s, v] of Object.entries(stacks)) byUser[uid(Number(s))] = v;
  remote.forEach((v, i) => (byUser[`remote-${i}`] = v));
  return {
    ...NO_BOUNTY,
    playersLeft: left,
    spotsPaid: paid,
    inMoney: left <= paid,
    finalTable: false,
    nearBubble: left <= paid + 1,
    payoutPct: PAYOUT,
    stacks: [...Object.values(stacks), ...remote].sort((a, b) => b - a),
    stackByUser: byUser,
    contextStatus: 'complete',
    ...extra,
  };
}
const TABLE = {
  1: 74_332,
  2: 69_856,
  3: 310_173,
  4: 126_232,
  5: 124_308,
  6: 48_000,
  7: 191_640,
  8: 38_469,
  9: 342_381,
};
/** Folded to the cutoff (seat 6, 8 bb) on the bubble: 14 left, 13 paid. */
const bubbleSpot = (hand: string, heroChips = 48_000): SpotSpec => {
  const stacks = { ...TABLE, 6: heroChips };
  return { stacks, hand, tournament: field(stacks, 9 + REMOTE.length, 13) };
};
/** The same table far from the money: 60 left, 13 paid. */
const farSpot = (hand: string): SpotSpec => {
  const remote = Array.from({ length: 51 }, (_, i) => 60_000 + 7_000 * (i % 9));
  return { stacks: TABLE, hand, tournament: field(TABLE, 60, 13, remote) };
};

function run(spec: SpotSpec, opts: Record<string, unknown>, seed = 1) {
  const { gs, hero } = buildSpot(spec);
  seedFastRandom(seed);
  HorseMind.reset();
  drainFires();
  const d = withIcmBustPaysPlace(true, () =>
    HorseLogic.decide(hero, gs, FIXTURE.style as never, FIXTURE.mods as never, opts as never)
  ) as { action: string; amount?: number };
  const fires = drainFires().map((f) => f.feature);
  const next = fastRandom();
  return { action: d.action, amount: d.amount ?? null, fires, next };
}

const HANDS = [
  'K7o',
  'Q8s',
  'A2o',
  '44',
  'J9s',
  'T8o',
  '96s',
  'K2s',
  'Q9o',
  'A5o',
  'JTo',
  '22',
  'K9o',
  '87s',
  'QTo',
  'A8o',
];

// ---------- independent exact Malmuth-Harville (not the engine's) ----------
function exactEquity(stacks: number[], payouts: number[], hero: number): number {
  const live = stacks.map((s, i) => [s, i] as const).filter(([s]) => s > 0);
  const n = live.length;
  const memo = new Map<number, number>();
  const rec = (mask: number, place: number): number => {
    if (place >= n) return 0;
    const key = mask * 16 + place;
    const k = memo.get(key);
    if (k !== undefined) return k;
    let tot = 0;
    for (let j = 0; j < n; j++) if (!(mask & (1 << j))) tot += live[j][0];
    let e = 0;
    for (let j = 0; j < n; j++) {
      if (mask & (1 << j)) continue;
      const p = live[j][0] / tot;
      e += p * (live[j][1] === hero ? (payouts[place] ?? 0) : rec(mask | (1 << j), place + 1));
    }
    memo.set(key, e);
    return e;
  };
  return live.some(([, i]) => i === hero) ? rec(0, 0) : 0;
}
function independentFactor(
  stacks: number[],
  payouts: number[],
  hero: number,
  opp: number,
  foldCost: number
): number {
  const live = stacks.filter((s) => s > 0).length;
  const risk = Math.min(stacks[hero], stacks[opp]);
  const folded = stacks.slice();
  folded[hero] = Math.max(0, stacks[hero] - foldCost);
  const up = stacks.slice();
  up[hero] += risk;
  up[opp] -= risk;
  const down = stacks.slice();
  down[hero] -= risk;
  down[opp] += risk;
  const now = exactEquity(folded, payouts, hero);
  const gain = exactEquity(up, payouts, hero) - now;
  const downEq = down[hero] <= 0 ? (payouts[live - 1] ?? 0) : exactEquity(down, payouts, hero);
  if (gain <= 1e-12) return 5;
  return Math.max(1, Math.min(5, (now - downEq) / gain));
}
function independentNextCost(
  seats: number[],
  dealer: number,
  seat: number,
  sb: number,
  bb: number,
  bbAnte: number,
  perAnte: number
): number {
  const s = seats.slice().sort((a, b) => a - b);
  const after = (x: number) => s.find((y) => y > x) ?? s[0];
  const nd = after(dealer);
  if (s.length === 2) return perAnte + (seat === nd ? sb : seat === dealer ? bb + bbAnte : 0);
  const nsb = after(nd);
  const nbb = after(nsb);
  return perAnte + (seat === nsb ? sb : 0) + (seat === nbb ? bb + bbAnte : 0);
}

describe('LAW: a short stack folded to prices its jam on prize value and the cost of waiting', () => {
  it('ships dark, with its per-hand rule receipt and its cost law', () => {
    expect(OPTION_SWITCH_RELEASE_DEFAULT_OFF).toContain(OPT);
    expect(HAND_OPTION_RECEIPT_OPTIONS).toContain(OPT);
    expect((HAND_OPTION_RULE_RECEIPTS as Record<string, string>)[`${RECEIPT}_fold`]).toBe(OPT);
    expect(OPTION_COST_LAWS[OPT]).toBe(
      `engine/aHoldemTournamentShortStackOpenJamIsPricedOnPrizeAndWaitingCost.law.test.ts`
    );
  });

  it('B1: each factor equals an independent exact Malmuth-Harville calculation on fields of ten or fewer', () => {
    const probes: Array<{
      stacks: number[];
      payouts: number[];
      hero: number;
      opps: number[];
      fold: number;
    }> = [
      {
        stacks: [40, 120, 95, 60, 30, 210, 70, 55, 80, 44],
        payouts: [40, 25, 15, 10, 6, 4],
        hero: 0,
        opps: [1, 2, 5],
        fold: 0,
      },
      {
        stacks: [40, 120, 95, 60, 30, 210, 70, 55, 80, 44],
        payouts: [40, 25, 15, 10, 6, 4],
        hero: 0,
        opps: [1, 2, 5],
        fold: 3,
      },
      {
        stacks: [18, 300, 140, 60, 22, 75, 90],
        payouts: [50, 30, 20],
        hero: 4,
        opps: [1, 3, 0],
        fold: 2.5,
      },
      { stacks: [12, 50, 33, 80], payouts: [65, 35], hero: 0, opps: [1, 2, 3], fold: 1 },
    ];
    for (const pr of probes) {
      const opponents: ShortOpenJamPrizeOpponent[] = pr.opps.map((idx) => ({
        idx,
        chips: pr.stacks[idx],
        kind: 'open',
      }));
      const r = withIcmBustPaysPlace(true, () =>
        shortStackOpenJamPrizeFactor({
          stacks: pr.stacks,
          payouts: pr.payouts,
          heroIdx: pr.hero,
          heroChips: pr.stacks[pr.hero],
          foldCostChips: pr.fold,
          opponents,
          behind: 4,
          anteBB: 1,
          bigBlind: 2,
          payoutWeight: 1,
          seatOwner: 'probe',
        })
      )!;
      expect(r).not.toBeNull();
      let num = 0;
      let den = 0;
      pr.opps.forEach((o, k) => {
        const ind = independentFactor(pr.stacks, pr.payouts, pr.hero, o, pr.fold);
        expect(
          Math.abs(r.perOpponent[k][0] - ind),
          `probe ${pr.stacks.length} opp ${o}`
        ).toBeLessThanOrEqual(0.02);
        const w =
          nashV2CallWidth(4, 'open', Math.min(pr.stacks[pr.hero], pr.stacks[o]) / 2, 1, 1) / 100;
        num += ind * w;
        den += w;
      });
      expect(Math.abs(r.raw - num / den)).toBeLessThanOrEqual(0.02);
      // the fold's cost of waiting lowers the factor (a short stack that waits pays for it)
    }
    const a = shortStackOpenJamPrizeFactor({
      stacks: probes[0].stacks,
      payouts: probes[0].payouts,
      heroIdx: 0,
      heroChips: 40,
      foldCostChips: 0,
      opponents: [{ idx: 1, chips: 120, kind: 'open' }],
      behind: 4,
      anteBB: 1,
      bigBlind: 2,
      payoutWeight: 1,
    })!;
    const b = shortStackOpenJamPrizeFactor({
      stacks: probes[0].stacks,
      payouts: probes[0].payouts,
      heroIdx: 0,
      heroChips: 40,
      foldCostChips: 6,
      opponents: [{ idx: 1, chips: 120, kind: 'open' }],
      behind: 4,
      anteBB: 1,
      bigBlind: 2,
      payoutWeight: 1,
    })!;
    expect(b.raw).toBeLessThan(a.raw);
  });

  it('B1: on a 300-player field the factor matches an independent Plackett-Luce sample within its error', () => {
    const stacks = Array.from({ length: 300 }, (_, i) => 20 + ((i * 7919) % 180));
    stacks[0] = 25;
    const payouts = repositoryPayoutLadder(450).slice(0, 45);
    const r = withIcmBustPaysPlace(true, () =>
      shortStackOpenJamPrizeFactor({
        stacks,
        payouts,
        heroIdx: 0,
        heroChips: 25,
        foldCostChips: 1.5,
        opponents: [{ idx: 7, chips: stacks[7], kind: 'open' }],
        behind: 5,
        anteBB: 1,
        bigBlind: 2.5,
        payoutWeight: 1,
      })
    )!;
    // independent: exponential race with a fixed linear congruential stream (common numbers for the three vectors)
    let seed = 12345;
    const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) + 0.5) / 2147483648;
    const T = 6000;
    const risk = Math.min(25, stacks[7]);
    const vecs = [
      stacks.map((s, i) => (i === 0 ? 23.5 : s)),
      stacks.map((s, i) => (i === 0 ? 25 + risk : i === 7 ? s - risk : s)),
      stacks.map((s, i) => (i === 0 ? 0 : i === 7 ? s + risk : s)),
    ];
    const acc = [0, 0];
    for (let t = 0; t < T; t++) {
      const e = stacks.map(() => -Math.log(rnd()));
      for (let v = 0; v < 2; v++) {
        const h = e[0] / vecs[v][0];
        let place = 1;
        for (let i = 1; i < stacks.length; i++)
          if (vecs[v][i] > 0 && e[i] / vecs[v][i] < h) place++;
        acc[v] += payouts[place - 1] ?? 0;
      }
    }
    const now = acc[0] / T;
    const gain = acc[1] / T - now;
    const ind = Math.max(1, Math.min(5, (now - (payouts[299] ?? 0)) / gain));
    expect(Math.abs(r.perOpponent[0][0] - ind) / ind).toBeLessThanOrEqual(0.25);
  });

  it("B1: the next hand's forced bets equal an independent seat rotation", () => {
    const cases: Array<[number[], number]> = [
      [[1, 2, 3, 4, 5, 6, 7, 8, 9], 7],
      [[1, 3, 4, 8], 8],
      [[2, 5, 9], 9],
      [[4, 6], 4],
      [[4, 6], 6],
    ];
    for (const [seats, dealer] of cases) {
      const after = (x: number) => seats.find((y) => y > x) ?? seats[0];
      const order: number[] = [];
      let c = dealer;
      for (let i = 0; i < seats.length; i++) order.push((c = after(c)));
      for (const seat of seats)
        for (const [bbAnte, perAnte] of [
          [0, 0],
          [600, 0],
          [0, 50],
        ] as const) {
          const got = nextHandForcedBets({
            order,
            seat,
            smallBlind: 300,
            bigBlind: 600,
            ante: perAnte || bbAnte,
            bigBlindAnte: bbAnte > 0,
            bigBlindAnteTotal: bbAnte,
          });
          expect(got, `${seats} d${dealer} s${seat}`).toBe(
            independentNextCost(seats, dealer, seat, 300, 600, bbAnte, perAnte)
          );
        }
    }
  });

  it('B2: off is off; on, only all in -> fold/check changes, never a jam added, every change carries the receipt', () => {
    let changed = 0;
    let priced = 0;
    for (const spec of [
      ...HANDS.map((h) => bubbleSpot(h)),
      ...HANDS.map((h) => bubbleSpot(h, 30_000)),
      ...HANDS.map((h) => farSpot(h)),
    ])
      for (const seed of [1, 7, 42]) {
        const absent = run(spec, BASE, seed);
        const off = run(spec, { ...BASE, [OPT]: false }, seed);
        expect([off.action, off.amount]).toEqual([absent.action, absent.amount]);
        expect(off.fires.some((f) => f.startsWith(RECEIPT))).toBe(false);
        const on = run(spec, ON, seed);
        if (on.fires.includes(`${RECEIPT}_priced_seen`)) priced++;
        const ruled = on.fires.includes(`${RECEIPT}_fold`);
        if (on.action !== off.action) {
          changed++;
          expect(off.action).toBe('all_in');
          expect(['fold', 'check']).toContain(on.action);
          expect(ruled).toBe(true);
        }
        // the receipt marks a fold at a node whose jam chance the price lowered (a superset of the changes)
        if (ruled) expect(['fold', 'check']).toContain(on.action);
        expect(on.action === 'all_in' && off.action !== 'all_in').toBe(false);
        // B8: the option draws nothing from the global stream
        expect(on.next).toBe(off.next);
      }
    expect(priced).toBeGreaterThan(0);
    expect(changed).toBeGreaterThan(0);
  }, 300_000);

  it('B2: facing a raise or an all in, and at a cash table, nothing changes and nothing is priced', () => {
    for (const hand of HANDS) {
      const stacks = { ...TABLE, 6: 60_000, 9: 60_000 };
      const call: SpotSpec = {
        stacks,
        hero: 9,
        hand,
        jammer: 6,
        foldedAfterJam: [7, 8],
        tournament: field(stacks, 14, 13),
      };
      const a = run(call, BASE);
      const b = run(call, ON);
      expect([b.action, b.amount]).toEqual([a.action, a.amount]);
      expect(b.fires.some((f) => f.startsWith(RECEIPT))).toBe(false);
      const cash = bubbleSpot(hand);
      cash.tournament = null;
      cash.gs = { gameMode: 'cash', format: undefined };
      const c = run(cash, BASE);
      const d = run(cash, ON);
      expect([d.action, d.amount]).toEqual([c.action, c.amount]);
      expect(d.fires.some((f) => f.startsWith(RECEIPT))).toBe(false);
    }
  }, 300_000);

  it('B6: a 20+ bb stack facing an all in of under 3 bb answers exactly as with the option off', () => {
    for (const hand of ['72o', '83o', 'T2o', 'J4o', '95o', 'K3o']) {
      const stacks = { ...TABLE, 6: 15_000, 9: 150_000 };
      const spec: SpotSpec = {
        stacks,
        hero: 9,
        hand,
        jammer: 6,
        foldedAfterJam: [7, 8],
        tournament: field(stacks, 14, 13),
      };
      for (const seed of [1, 7]) {
        const a = run(spec, BASE, seed);
        const b = run(spec, ON, seed);
        expect([b.action, b.amount], hand).toEqual([a.action, a.amount]);
      }
    }
  }, 300_000);

  it('B6: no early-position open shove of 20-35 bb is produced', () => {
    for (const hand of ['A9o', 'KJo', 'QTs', '77', 'A5s', 'KQo']) {
      const stacks = { ...TABLE, 1: 150_000 };
      const spec: SpotSpec = {
        stacks,
        hero: 1,
        foldedBefore: [],
        hand,
        tournament: field(stacks, 14, 13),
      };
      for (const seed of [1, 7, 42]) {
        const a = run(spec, BASE, seed);
        const b = run(spec, ON, seed);
        expect(b.action === 'all_in' && a.action !== 'all_in', hand).toBe(false);
        expect([b.action, b.amount]).toEqual([a.action, a.amount]);
      }
    }
  }, 300_000);

  it('B8: where the chip answer jams on every seed, the option gives one answer on every seed', () => {
    let checked = 0;
    for (const spec of [
      ...HANDS.map((h) => bubbleSpot(h)),
      ...HANDS.map((h) => bubbleSpot(h, 30_000)),
    ]) {
      const seeds = [1, 2, 3, 4, 5, 6, 7, 42];
      const off = seeds.map((s) => run(spec, BASE, s).action);
      if (!off.every((a) => a === 'all_in')) continue;
      checked++;
      const on = new Set(seeds.map((s) => run(spec, ON, s).action));
      expect(on.size).toBe(1);
    }
    expect(checked).toBeGreaterThan(0);
  }, 300_000);
  it('B2: a jam the tournament shove cap would rewrite is not priced (the capped raise is never turned into a fold)', () => {
    for (const hand of ['K7o', 'Q8s', 'A2o', 'J9s']) {
      const stacks = { ...TABLE, 1: 84_000 };
      const spec: SpotSpec = {
        stacks,
        hero: 1,
        foldedBefore: [],
        hand,
        tournament: field(stacks, 14, 13),
      };
      for (const seed of [1, 7, 42]) {
        const a = run(spec, BASE, seed);
        const b = run(spec, ON, seed);
        expect([b.action, b.amount], hand).toEqual([a.action, a.amount]);
      }
    }
  }, 300_000);
  it('B8: the same answer on a seed twice and with Math.random replaced', () => {
    for (const hand of HANDS.slice(0, 8)) {
      const spec = bubbleSpot(hand);
      for (const seed of [1, 7, 42]) {
        const x = run(spec, ON, seed);
        const y = run(spec, ON, seed);
        const rnd = Math.random;
        Math.random = () => 0.999;
        let z;
        try {
          z = run(spec, ON, seed);
        } finally {
          Math.random = rnd;
        }
        expect([y.action, y.amount]).toEqual([x.action, x.amount]);
        expect([z.action, z.amount]).toEqual([x.action, x.amount]);
      }
    }
  }, 300_000);

  it('B7: one clock population per priced decision at most, on a 300-player field', () => {
    const stacks = Array.from({ length: 300 }, (_, i) => 20 + ((i * 7919) % 180));
    const before = icmEstimatorCacheStats().builds;
    shortStackOpenJamPrizeFactor({
      stacks,
      payouts: repositoryPayoutLadder(450).slice(0, 45),
      heroIdx: 3,
      heroChips: stacks[3],
      foldCostChips: 1,
      opponents: [1, 2, 4, 5, 6, 7, 8].map((idx) => ({
        idx,
        chips: stacks[idx],
        kind: 'open' as const,
      })),
      behind: 7,
      anteBB: 1,
      bigBlind: 2.5,
      payoutWeight: 1,
      seatOwner: 'pop',
    });
    expect(icmEstimatorCacheStats().builds - before).toBeLessThanOrEqual(1);
  });

  it('B7: costs at most 1.5x the option-off decision measured relative to it (src/testing/relativeCost.ts)', () => {
    const specs = HANDS.map((h) => bubbleSpot(h));
    const runAll = (opts: Record<string, unknown>) => () => {
      for (const spec of specs) run(spec, opts);
    };
    const cost = measureRelativeCost(runAll(ON), runAll(BASE), { warmupRounds: 3, rounds: 15 });
    expect(cost.ratio).toBeLessThanOrEqual(1.5);
  }, 300_000);
});

/**
 * HARDENING (root cause: docs/horse-root-causes.d/short-stack-open-jam-read-no-prize-input.md). The short stack's jam was
 * mispriced because its reader took the chips alone: no players-left / paid-places / pay-jump input, no field, no cover,
 * no cost of waiting. This law enumerates every input the priced jam must read and fails if any one stops moving the
 * price: players left against places paid, the pay jump (ladder), shorter stacks at other tables, who covers whom among
 * the players behind, the Horse's position and the players behind it, the blinds and ante it posts next hand, an open
 * field (re-entry / rebuy / late registration), and the bounty share of the award.
 */
describe('LAW: the tournament short-stack jam reads every input it needs (none can be dropped silently)', () => {
  const factor = (spec: SpotSpec, hand = 'K7o'): number | null => {
    const { gs, hero } = buildSpot(spec);
    const r = withIcmBustPaysPlace(true, () =>
      shortOpenJamPrizeJamProbability(gs, hero, hand, 3, (hero.stack + hero.bet) / 6000, 1, 1, {
        telemetry: false,
      } as never)
    );
    const pend = shortOpenJamPrizeOfLastDecision();
    return r === null && pend === null ? null : (pend?.factor ?? null);
  };
  const base = bubbleSpot('K7o', 36_000);
  const f0 = factor(base)!;
  const moved = (spec: SpotSpec, why: string) => {
    const f = factor(spec);
    expect(f, why).not.toBeNull();
    expect(Math.abs(f! - f0), why).toBeGreaterThan(1e-6);
  };
  it('the probe is priced above 1 on the bubble', () => {
    expect(f0).toBeGreaterThan(1);
  });
  it('players left against places paid', () => {
    const s = structuredClone(base);
    (s.tournament as Record<string, unknown>).spotsPaid = 11;
    (s.tournament as Record<string, unknown>).payoutPct = repositoryPayoutLadder(70);
    moved(s, 'players left vs paid');
  });
  it('the pay jump (the ladder)', () => {
    const s = structuredClone(base);
    const flat = PAYOUT.map(() => 100 / PAYOUT.length);
    (s.tournament as Record<string, unknown>).payoutPct = flat;
    moved(s, 'ladder');
  });
  it('shorter stacks alive at other tables', () => {
    const s = structuredClone(base);
    const stacks = s.stacks!;
    s.tournament = field(stacks, 14, 13, [900_000, 300_000, 250_000, 410_000, 220_000]);
    moved(s, 'shorter stacks elsewhere');
  });
  it('who covers whom among the players behind', () => {
    const s = structuredClone(base);
    s.stacks = { ...s.stacks!, 9: 30_000, 7: 33_000 };
    s.tournament = field(s.stacks, 14, 13);
    moved(s, 'cover');
  });
  it('position and the players behind', () => {
    const { gs, hero } = buildSpot(base);
    const a = withIcmBustPaysPlace(true, () =>
      shortOpenJamPrizeJamProbability(gs, hero, 'K7o', 3, 6, 1, 1, { telemetry: false } as never)
    );
    const fa = shortOpenJamPrizeOfLastDecision()!.factor;
    const s = structuredClone(base);
    s.hero = 4;
    s.foldedBefore = [1, 2, 3];
    s.stacks = { ...s.stacks!, 4: 36_000, 6: 124_308 };
    s.tournament = field(s.stacks, 14, 13);
    const f4 = factor(s);
    expect(a === null && fa === undefined).toBe(false);
    expect(f4).not.toBeNull();
    expect(Math.abs(f4! - fa)).toBeGreaterThan(1e-6);
  });
  it('the blinds and ante it posts next hand (the cost of waiting)', () => {
    // seat 1 posts the big blind and the ante next hand when the button is on 8; seat 6 posts nothing
    const s = structuredClone(base);
    s.hero = 1;
    s.foldedBefore = [];
    s.dealer = 7;
    s.stacks = { ...s.stacks!, 1: 36_000, 6: 124_308 };
    s.tournament = field(s.stacks, 14, 13);
    const fBlindNext = factor(s)!;
    const { gs, hero } = buildSpot(s);
    const order = [8, 9, 1, 2, 3, 4, 5, 6, 7];
    const next = nextHandForcedBets({
      order,
      seat: hero.seat,
      smallBlind: 3000,
      bigBlind: 6000,
      ante: 6000,
      bigBlindAnte: true,
      bigBlindAnteTotal: 6000,
    });
    expect(next).toBe(12_000);
    // the engine's price equals the module's with the fold charged posted chips + the next hand's 12,000, and differs from
    // the same price with the fold free: the cost of waiting is in the price
    const t = gs.tournament!;
    const vec = (t.stacks as number[]).slice();
    const used = new Set<number>();
    const slot = (v: number) => {
      const i = vec.findIndex((x, k) => !used.has(k) && Math.abs(x - v) <= 0.005);
      used.add(i);
      return i;
    };
    const heroIdx = slot(36_000);
    const kinds: Record<number, 'open' | 'sb' | 'bb'> = { 8: 'sb', 9: 'bb' };
    const opponents = gs.players
      .filter((p) => p.seat !== hero.seat && !p.is_folded)
      .map((p) => ({
        idx: slot((t.stackByUser as Record<string, number>)[p.user_id]),
        chips: p.stack + p.bet,
        kind: kinds[p.seat] ?? ('open' as const),
      }));
    const at = (fold: number) =>
      withIcmBustPaysPlace(
        true,
        () =>
          shortStackOpenJamPrizeFactor({
            stacks: vec,
            payouts: t.payoutPct as number[],
            heroIdx,
            heroChips: 36_000,
            foldCostChips: fold,
            opponents,
            behind: 3,
            anteBB: 1,
            bigBlind: 6000,
            payoutWeight: 1,
            seatOwner: hero.user_id,
          })!.factor
      );
    expect(at(hero.bet + next)).toBeCloseTo(fBlindNext, 9);
    expect(Math.abs(at(hero.bet) - fBlindNext)).toBeGreaterThan(1e-6);
    expect(at(hero.bet)).toBeGreaterThan(fBlindNext);
  });
  it('an open field (re-entry, rebuy or late registration) is not priced', () => {
    for (const k of ['reentryOpen', 'rebuyOpen', 'lateRegistrationOpen']) {
      const s = structuredClone(base);
      (s.tournament as Record<string, unknown>)[k] = true;
      expect(factor(s), k).toBeNull();
    }
  });
  it('an untrusted context (schema 1, not complete) is not priced; a trusted one is', () => {
    const s = structuredClone(base);
    Object.assign(s.tournament as Record<string, unknown>, {
      schemaVersion: 1,
      contextStatus: 'incomplete',
    });
    expect(factor(s)).toBeNull();
    (s.tournament as Record<string, unknown>).contextStatus = 'complete';
    expect(factor(s)).not.toBeNull();
  });
  it('the bounty share of the award moves the factor toward 1', () => {
    const s = structuredClone(base);
    Object.assign(s.tournament as Record<string, unknown>, {
      isBounty: true,
      prizePoolCents: 50_000,
      bountyPoolCents: 50_000,
      bountyFactor: 0.5,
    });
    const fb = factor(s)!;
    expect(fb).toBeLessThan(f0);
    expect(fb - 1).toBeCloseTo((f0 - 1) * 0.5, 6);
  });
});

export type { HorseGameStateV2 };
