/**
 * LAW: THE 5-BET ALL IN OF A CASH GAME IS PRICED BY DEPTH, AND NOTHING ELSE IS TOUCHED
 * (holdemCashFiveBetJamIsPricedByDepth, default OFF; cashtwo25, 2026-12-22;
 * docs/horse-root-causes.d/the-cash-five-bet-jam-had-no-depth-price.md).
 *
 * WHY. Facing a 4-bet a cash Horse moved all in on one fixed strength bar at every depth. The 4-bet that is not all in
 * is aces, kings, queens and ace-king and never folds to the all in, so queens and ace-king all in at 100 big blinds or
 * deeper lost 22 +/- 9 big blinds a time (n 79, every card known) while under 100 they did not.
 *
 * WHAT IT GUARDS:
 *  A  the arithmetic: the three prices equal an independent calculation, fees in; the range is read between band centres;
 *  B  where the bar says all in and the price does not, the all in is gone (queens and ace-king deep); where the price
 *     agrees (shallow stacks) it stays; aces and kings are never moved;
 *  C  the price draws nothing and gives the same answer on the same state;
 *  D  a loose, thin or unknown 4-bettor, a heads-up table, a 4-bet that is all in, a third player, a tournament, an
 *     All-In-Or-Fold table, a straddle and another game pass through; no name or label changes the answer;
 *  E  the record is the stored public profile at the learner's arithmetic, and the table's rule is the engine's;
 *  F  the table: only measured classes, every band counted, the fit's rule;
 *  G  registered off, and cheap: at most 1.5 times the option-off decision.
 */
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { drainFires, enableBrainTelemetry } from './BrainTelemetry.js';
import { saveFastRandom, seedFastRandom } from './HorseEval.js';
import { HorseLogic, type HorseGameStateV2 } from './HorseLogic.js';
import { HorseMind, SCOPED_SHRINK_PRIOR, SCOPED_SHRINK_STRENGTH } from './HorseMind.js';
import { EXPLOIT_LONG_DECAY, EXPLOIT_LONG_HALF_LIFE_HANDS } from './HorseOpponentExploit.js';
import { HORSE_HYBRID_PROFILES } from './HorseHybridProfile.js';
import {
  CASH_FIVE_BET_MIN_EVIDENCE,
  CASH_FIVE_BET_RECORD_HALF_LIFE,
  CASH_FIVE_BET_RULE,
  CASH_FOUR_BET_CALL_REALIZATION,
  cashFiveBetPrice,
  cashFiveBetVerdict,
  cashFourBetRangeAt,
  cashFourBettorLooseness,
} from './HorseHoldemCashFiveBetJam.js';
import {
  BB,
  FOUR_BET_BB,
  THREE_BET_BB,
  VILLAIN,
  cards,
  fiveBetSpot,
  idOf,
  setPublicVpip,
  type FiveBetSpot,
} from './HorseHoldemCashFiveBetJam.test-support.js';
import { holdemExactHeadsUpEquity } from './HorseHoldemPreflopExactEquity.js';
import { NASH_PUSH_FOLD_V2 } from './HorseNashPushFoldV2.data.js';
import tables from './HorseHoldemCashFourBetRanges.json' with { type: 'json' };
import { OPTION_SWITCH_RELEASE_DEFAULT_OFF } from './HorseOptionSwitch.js';
import { measureRelativeCost } from '../testing/relativeCost.js';

// the repository fit of the table: the law holds the table's rule to the fit's and the engine's
const { RULE, DEPTH_BANDS } = (await import(
  new URL('../../../scripts/ops/holdem-cash-four-bet-range-fit.mjs', import.meta.url).href
)) as Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

const OPT = 'holdemCashFiveBetJamIsPricedByDepth';
const TIGHT = [{ size: 'full' as const, hands: 400, vpip: 0.28 }];
const LOOSE = [{ size: 'full' as const, hands: 200, vpip: 0.6 }];
const SEEDS = [1, 7, 42, 101, 2026, 5, 13, 77];
const hy = HORSE_HYBRID_PROFILES.cash;
/** A looser production style: its 5-bet bar is low enough for queens (the cash profile's own bar only lets kings and
 *  aces through). */
const LOOSER = { ...hy.mods, tightness: 0.85 };
type Rows = Parameters<typeof setPublicVpip>[0] | null;
const CLASSES: readonly string[] = NASH_PUSH_FOLD_V2.classes;

function run(
  spot: FiveBetSpot,
  rows: Rows,
  on: boolean,
  seed = 1,
  patch: (gs: HorseGameStateV2) => void = () => {},
  mods: typeof hy.mods = LOOSER
) {
  const { gs, player } = fiveBetSpot(spot);
  patch(gs);
  HorseMind.reset();
  if (rows) setPublicVpip(rows);
  drainFires();
  seedFastRandom(seed);
  const d = HorseLogic.decide(player, gs, hy.style, { ...mods }, {
    mind: true,
    telemetry: true,
    ...(on ? { [OPT]: true } : {}),
  } as never);
  const fires = new Set(drainFires().map((f) => f.feature));
  return { d, fires };
}
/** A decision without its stopwatch readings (the receipts carry how long each step took). */
const untimed = (d: unknown) =>
  JSON.parse(JSON.stringify(d, (k, v) => (k === 'elapsedMs' || k === 'latencyMs' ? undefined : v)));
const record = (hands: number, vpip: number) => {
  const l = (1 - Math.pow(EXPLOIT_LONG_DECAY, hands)) / (1 - EXPLOIT_LONG_DECAY);
  return { hands: l, vpip: l * vpip };
};
const tightRecord = () => record(400, 0.28);

beforeAll(() => enableBrainTelemetry());
afterEach(() => {
  HorseMind.reset();
  drainFires();
});

describe('LAW A: the three prices', () => {
  it('equal an independent calculation', () => {
    for (const [hero, depth] of [
      ['QhQd', 150],
      ['AhKh', 220],
      ['KhKd', 150],
      ['AsKd', 70],
    ] as const) {
      const pot = (THREE_BET_BB + FOUR_BET_BB) * BB;
      const call = (FOUR_BET_BB - THREE_BET_BB) * BB;
      const jam = (depth - THREE_BET_BB) * BB;
      const p = cashFiveBetPrice(cards(hero), depth, pot, call, jam, { jam: 0.01, call: 0.03 });
      expect(p).not.toBeNull();
      if (!p) return;
      // nobody in the table folds to the all in: the continuing range is the range
      const range = cashFourBetRangeAt(depth);
      const eq = holdemExactHeadsUpEquity(cards(hero), range)!;
      expect(p.foldShare).toBeCloseTo(0, 9);
      expect(p.equityRange).toBeCloseTo(eq, 9);
      expect(p.equityCalled).toBeCloseTo(eq, 9);
      const jamValue = eq * (pot + 2 * jam - call) * 0.99 - jam;
      const callValue = CASH_FOUR_BET_CALL_REALIZATION * eq * (pot + call) * 0.97 - call;
      expect(p.jam).toBeCloseTo(jamValue, 6);
      expect(p.call).toBeCloseTo(callValue, 6);
      expect(p.answer).toBe(
        jamValue >= Math.max(callValue, 0) ? 'jam' : callValue > 0 ? 'call' : 'fold'
      );
    }
  });
  it('the range is the band share at a band centre and moves between centres', () => {
    const centre = tables.depth.centre as number[];
    const share = (depth: number, cls: string) =>
      cashFourBetRangeAt(depth)[CLASSES.indexOf(cls)] *
      (cls.length === 2 ? 6 : cls.endsWith('s') ? 4 : 12);
    const k = tables.rule.shrinkBets;
    const all = (cls: string) =>
      (tables.fourBet as Record<string, number[]>)[cls].reduce((a, b) => a + b, 0);
    const total = Object.keys(tables.fourBet).reduce((a, c) => a + all(c), 0);
    for (let b = 0; b < centre.length; b++)
      for (const cls of ['AA', 'QQ', 'AKo']) {
        const n = (tables.fourBet as Record<string, number[]>)[cls][b];
        const bandN = tables.depth.fourBets[b];
        expect(share(centre[b], cls)).toBeCloseTo((n + (k * all(cls)) / total) / (bandN + k), 9);
      }
    const mid = (centre[2] + centre[3]) / 2;
    expect(share(mid, 'AA')).toBeCloseTo((share(centre[2], 'AA') + share(centre[3], 'AA')) / 2, 9);
    expect(share(10, 'AA')).toBeCloseTo(share(centre[0], 'AA'), 12);
    expect(share(5000, 'AA')).toBeCloseTo(share(centre[centre.length - 1], 'AA'), 12);
    // the shares of the classes sum to one at every depth
    for (const d of [40, 120, 260, 500]) {
      let s = 0;
      for (const cls of Object.keys(tables.fourBet)) s += share(d, cls);
      expect(s).toBeCloseTo(1, 9);
    }
  });
  it('queens and ace-king lose their all in deep and keep it shallow; aces and kings stand down', () => {
    const at = (hero: string, depthBB: number) => {
      const { gs, player } = fiveBetSpot({ hero, depthBB });
      return cashFiveBetVerdict(player, gs, 8, tightRecord);
    };
    for (const hero of ['QhQd', 'AhKd', 'AsKs']) {
      for (const d of [150, 220, 320]) {
        const v = at(hero, d);
        expect(v?.kind === 'priced' && v.answer, `${hero} ${d}`).not.toBe('jam');
        expect(v?.kind === 'priced' && v.jam).toBeLessThan(0);
      }
      expect(at(hero, 40)).toMatchObject({ kind: 'priced', answer: 'jam' });
    }
    for (const hero of ['AhAd', 'KhKd'])
      for (const d of [40, 150, 300])
        expect(at(hero, d)).toEqual({ kind: 'stands_down', why: 'premium_pair' });
  });
});

describe('LAW B: through the whole decision', () => {
  it('an all in the price does not rank first is gone; nothing else changes', () => {
    let offJams = 0;
    let changed = 0;
    for (const hero of ['QhQd', 'AhKd', 'AsKs', 'QsQc'])
      for (const depthBB of [150, 220])
        for (const seed of SEEDS) {
          const off = run({ hero, depthBB }, TIGHT, false, seed);
          const on = run({ hero, depthBB }, TIGHT, true, seed);
          expect(on.fires.has('holdem_cash_five_bet_jam_priced_seen')).toBe(true);
          if (off.d.action === 'all_in') {
            offJams += 1;
            expect(on.d.action, `${hero} ${depthBB} seed ${seed}`).not.toBe('all_in');
            expect(
              on.fires.has('holdem_cash_five_bet_jam_priced_fold') ||
                on.fires.has('holdem_cash_five_bet_jam_priced_call')
            ).toBe(true);
            changed += 1;
          } else {
            expect(untimed(on.d)).toEqual(untimed(off.d));
            expect(on.fires.has('holdem_cash_five_bet_jam_priced_fold')).toBe(false);
            expect(on.fires.has('holdem_cash_five_bet_jam_priced_call')).toBe(false);
          }
        }
    // the fixture reaches the bar: the law is not vacuous
    expect(offJams).toBeGreaterThan(0);
    expect(changed).toBe(offJams);
  });
  it('kings, shallow stacks and aces keep their all in, on the looser style and on the cash profile', () => {
    let jams = 0;
    for (const mods of [LOOSER, hy.mods])
      for (const [hero, depthBB] of [
        ['KhKd', 150],
        ['KhKd', 220],
        ['KhKd', 320],
        ['QhQd', 40],
        ['AsKs', 40],
        ['AhAd', 150],
        ['AhAd', 320],
      ] as const)
        for (const seed of SEEDS) {
          const off = run({ hero, depthBB }, TIGHT, false, seed, undefined, mods);
          const on = run({ hero, depthBB }, TIGHT, true, seed, undefined, mods);
          expect(untimed(on.d), `${hero} ${depthBB} seed ${seed}`).toEqual(untimed(off.d));
          if (off.d.action === 'all_in') jams += 1;
        }
    expect(jams).toBeGreaterThan(0);
  });
});

describe('LAW C: no draw, one answer for one state', () => {
  it('the price leaves the random stream alone and repeats', () => {
    seedFastRandom(9);
    const before = saveFastRandom();
    const { gs, player } = fiveBetSpot({ hero: 'QhQd', depthBB: 180, raked: true });
    const a = cashFiveBetVerdict(player, gs, 8, tightRecord);
    const b = cashFiveBetVerdict(player, gs, 8, tightRecord);
    expect(saveFastRandom()).toEqual(before);
    expect(a).toEqual(b);
    expect(a?.kind).toBe('priced');
  });
  it('the same seed gives the same decision twice', () => {
    for (const seed of SEEDS)
      expect(untimed(run({ hero: 'QhQd', depthBB: 180 }, TIGHT, true, seed).d)).toEqual(
        untimed(run({ hero: 'QhQd', depthBB: 180 }, TIGHT, true, seed).d)
      );
  });
});

describe('LAW D: everybody else passes through', () => {
  const same = (spot: FiveBetSpot, rows: Rows, patch?: (gs: HorseGameStateV2) => void) => {
    for (const seed of SEEDS) {
      const off = run(spot, rows, false, seed, patch);
      const on = run(spot, rows, true, seed, patch);
      expect(untimed(on.d)).toEqual(untimed(off.d));
      for (const k of ['priced_seen', 'priced_call', 'priced_fold'])
        expect(on.fires.has(`holdem_cash_five_bet_jam_${k}`)).toBe(false);
    }
  };
  const SPOT: FiveBetSpot = { hero: 'QhQd', depthBB: 200 };
  it('a loose, a thin and an unknown 4-bettor', () => {
    same(SPOT, LOOSE);
    same(SPOT, [{ size: 'full', hands: 19, vpip: 0.2 }]);
    same(SPOT, null);
    expect(run(SPOT, LOOSE, true).fires.has('holdem_cash_five_bet_jam_loose_record_seen')).toBe(
      true
    );
    expect(run(SPOT, null, true).fires.has('holdem_cash_five_bet_jam_thin_record_seen')).toBe(true);
  });
  it('a heads-up table, a 4-bet that is all in, a third player', () => {
    same({ ...SPOT, dealt: 2 }, [{ size: 'hu', hands: 400, vpip: 0.3 }]);
    same({ ...SPOT, fourBetAllIn: true }, TIGHT);
    same({ ...SPOT, third: true }, TIGHT);
  });
  it('a tournament, an All-In-Or-Fold table, a straddle, another game', () => {
    same(SPOT, TIGHT, (gs) => Object.assign(gs, { gameMode: 'tournament' }));
    same(SPOT, TIGHT, (gs) => Object.assign(gs, { allInOrFold: true }));
    same(SPOT, TIGHT, (gs) => Object.assign(gs, { straddleActive: true }));
    same(SPOT, TIGHT, (gs) => Object.assign(gs, { gameVariant: 'short_deck' }));
  });
  it('nobody is read by name or label', () => {
    // every seat a Horse, then every seat a person: the same answer as the plain state
    const labelled = (horse: boolean) => (gs: HorseGameStateV2) => {
      for (const p of gs.players) Object.assign(p, { is_horse: horse, username: 'x' });
      gs.humanUserIds = horse ? [] : [idOf(VILLAIN)];
    };
    for (const seed of SEEDS) {
      const base = run(SPOT, TIGHT, true, seed).d;
      for (const horse of [true, false])
        expect(run(SPOT, TIGHT, true, seed, labelled(horse)).d.action).toBe(base.action);
    }
  });
});

describe('LAW E: the record is the stored public profile', () => {
  it('20 straight hands open it, both ring sizes count, the line is the table rule', () => {
    expect(cashFourBettorLooseness(record(19, 0.2), 'full')).toBeNull();
    expect(cashFourBettorLooseness(record(20, 0.2), 'full')).not.toBeNull();
    const r = record(100, 0.3);
    expect(cashFourBettorLooseness(r, 'full')).toBeCloseTo(
      (r.vpip + 16 * SCOPED_SHRINK_PRIOR['holdem:full'].vpip!) / (r.hands + 16),
      12
    );
    // through the decision: his short-handed row alone opens a full-ring read
    expect(
      run(
        { hero: 'QhQd', depthBB: 200 },
        [{ size: 'short', hands: 300, vpip: 0.3 }],
        true
      ).fires.has('holdem_cash_five_bet_jam_priced_seen')
    ).toBe(true);
  });
  it('the constants are the engine constants and the fit rule', () => {
    expect(CASH_FIVE_BET_RECORD_HALF_LIFE).toBe(EXPLOIT_LONG_HALF_LIFE_HANDS);
    expect(CASH_FIVE_BET_RULE.priorHands).toBe(SCOPED_SHRINK_STRENGTH);
    expect(CASH_FIVE_BET_RULE.startingVpip.full).toBe(SCOPED_SHRINK_PRIOR['holdem:full'].vpip);
    expect(CASH_FIVE_BET_RULE.startingVpip.short).toBe(SCOPED_SHRINK_PRIOR['holdem:short'].vpip);
    expect(tables.rule).toEqual(JSON.parse(JSON.stringify(RULE)));
    expect(tables.depth.bands).toEqual(JSON.parse(JSON.stringify(DEPTH_BANDS)));
    expect(CASH_FIVE_BET_MIN_EVIDENCE).toBeCloseTo(
      (1 - Math.pow(EXPLOIT_LONG_DECAY, 20)) / (1 - EXPLOIT_LONG_DECAY),
      9
    );
  });
  it('no stored row: no read', () => {
    HorseMind.reset();
    HorseMind.setDecisionScope('holdem:full', 'nlh', 'cash');
    expect(HorseMind.publicRingVpipOf(idOf(VILLAIN))).toBeNull();
    HorseMind.setDecisionScope(null);
  });
});

describe('LAW F: the table', () => {
  it('holds known classes, every band counted, an answer for every class it prices', () => {
    for (const [cls, row] of Object.entries(tables.fourBet)) {
      expect(CLASSES).toContain(cls);
      expect(row.length).toBe(tables.depth.bands.length);
      expect(tables.answer).toHaveProperty(cls);
    }
    tables.depth.fourBets.forEach((n, b) => {
      expect(n).toBeGreaterThanOrEqual(100);
      expect(Object.values(tables.fourBet).reduce((a, row) => a + row[b], 0)).toBe(n);
    });
    expect(tables.call.n).toBeGreaterThanOrEqual(200);
    expect(CASH_FOUR_BET_CALL_REALIZATION).toBe(tables.call.realization);
  });
});

describe('LAW G: registered, and cheap', () => {
  it('ships off', () => expect(OPTION_SWITCH_RELEASE_DEFAULT_OFF).toContain(OPT));
  it('costs at most 1.5 times the option-off decision', () => {
    const spots: FiveBetSpot[] = [
      { hero: 'QhQd', depthBB: 150 },
      { hero: 'AhKd', depthBB: 220 },
      { hero: 'KhKd', depthBB: 150 },
      { hero: '9h9d', depthBB: 120 },
    ];
    const all = (on: boolean) => () => {
      for (const s of spots) for (let i = 0; i < 6; i++) run(s, TIGHT, on, i + 1);
    };
    const cost = measureRelativeCost(all(true), all(false), { warmupRounds: 3, rounds: 15 });
    expect(cost.ratio).toBeLessThanOrEqual(1.5);
  }, 120_000);
});
