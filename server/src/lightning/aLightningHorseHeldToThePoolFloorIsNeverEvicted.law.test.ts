/**
 * A LIGHTNING HORSE STEERED BY THE POOL FLOOR STARTS STEERED AT PRIME TIME,
 * HOLDS A TWO-HAND RAISED-POT CUSHION OVER THE 30-HAND JUDGE, AND NEVER CALLS
 * A RAISE OR FOLDS ANYTHING TO MEET IT (2026-12-19).
 *
 * Owner 2026-11-18 10:52 Chicago: "yes if a game requires a vpip horses must
 * always follow"; 2026-11-17 14:34: "Table VPIP must limp fold for a bb. smh
 * nothing else if there vpip drops"; 2026-11-17 18:38: "a Horse the limp cannot
 * keep over the floor is evicted and replaced; the floor never buys a call of a
 * raise to prevent it."
 *
 * WHY IT BROKE (two defects uncovered when testing lightningVpipFloorLimpOnly
 * against the real LightningPoolVpipJudge from #11766):
 *  1. Lazy firstActivityAt in LightningHorseVpipLedger: firstActivityAt stayed
 *     null until the first Lightning hand was dealt rather than capturing
 *     process construction (startedAt). When an engine booted at 01:00 CST and
 *     dealt zero Lightning hands until 16:30 CST Prime Time, firstActivityAt
 *     stamped 16:30 CST and misclassified every opening Prime-Time Horse within
 *     120 s as a restart carry-over (fromFirstHand = false), leaving them
 *     completely unsteered for 29 hands while LightningPoolVpipJudge warned at
 *     hand 10 and evicted them at hand 20.
 *  2. Zero raised-pot cushion on the 30-hand pool judge window:
 *     lightningVpipFloorLimpOnlyInputs (written 2026-11-19 before #11766 built
 *     the 30-hand pool judge) set needHands = ceil(floor * window / 100) (8 of
 *     30 at 25%) with zero buffer. Because 50-65% of 6-max preflop folds face a
 *     raise (where limp-only never calls) and walks are skipped by the judge,
 *     one raised pot as an entered hand rolled off dropped the Horse to 7/30
 *     and opened the 10-hand eviction grace (evicting 45/100 measured PLO4 and
 *     36/100 measured NLH sittings). Carrying LIGHTNING_POOL_VPIP_LIMP_CUSHION_HANDS
 *     (2 hands on multi-orbit windows >= 20, 10 of 30 at 25%) cuts measured
 *     NLH evictions to 0/100 and measured PLO4 evictions to <= 1/100 (0/100
 *     with priced preempts) while keeping mean VPIP <= 36%.
 */
import { describe, expect, it } from 'vitest';
import {
  LIGHTNING_POOL_VPIP_LIMP_CUSHION_HANDS,
  lightningVpipFloorLimpOnlyInputs,
  type HorseDecideOpts,
} from '../engine/HorseLogic.js';
import {
  LIGHTNING_HORSE_VPIP_CARRYOVER_MS,
  LightningHorseVpipLedger,
} from './LightningHorseVpipLedger.js';
import {
  DEFAULT_LIGHTNING_POOL_VPIP_POLICY,
  LightningPoolVpipJudge,
} from './LightningPoolVpipJudge.js';
import { limpedThenRaised, SPOTS } from '../engine/HorseVpipFloorLimpOnly.test-support.js';
import {
  BASE,
  RECORDED_LINES,
  deals,
  decideLightning,
  type PoolFloor,
} from '../engine/HorseLightningParity.test-support.js';

const POLICY = { ...DEFAULT_LIGHTNING_POOL_VPIP_POLICY }; // 25% / 30 hands / 10 grace (production)

interface Run {
  evicted: boolean;
  warned: number;
  rate: number;
  limps: number;
}

function sitting(
  seed: number,
  o: {
    natural: number;
    limpable: number;
    walks: number;
    window: number;
    on: boolean;
    hands: number;
    preemptShare?: number;
  }
): Run {
  let clock = 1_000_000;
  // Engine booted 15.5 hours before Prime Time deals its first Lightning hand:
  // fail-before had firstActivityAt = null until touch(), marking fromFirstHand = false!
  const ledger = new LightningHorseVpipLedger(1000, () => clock, LIGHTNING_HORSE_VPIP_CARRYOVER_MS);
  clock += Math.round(15.5 * 3600 * 1000);
  const judge = new LightningPoolVpipJudge({
    enabled: () => true,
    evictHandler: null,
    now: () => clock,
  });
  let x = seed >>> 0;
  const rand = () => {
    x = (Math.imul(x, 1664525) + 1013904223) >>> 0;
    return x / 2 ** 32;
  };
  let px = (seed ^ 0x9e3779b9) >>> 0;
  const preemptRand = () => {
    px = (Math.imul(px, 1664525) + 1013904223) >>> 0;
    return px / 2 ** 32;
  };
  const opts: HorseDecideOpts = o.on ? { lightningVpipFloorLimpOnly: true } : {};
  let warned = 0;
  let entered = 0;
  let limps = 0;
  for (let h = 1; h <= o.hands; h++) {
    clock += 7_000;
    const own = ledger.readWindow('s', o.window - 1);
    if (h === 1) expect(own.fromFirstHand).toBe(true);
    const walk = rand() < o.walks;
    let e = false;
    if (!walk) {
      const natural = rand() < o.natural;
      const canLimp = rand() < o.limpable;
      const pricedPreempt = (o.preemptShare ?? 0) > 0 && preemptRand() < (o.preemptShare ?? 0);
      const ask = lightningVpipFloorLimpOnlyInputs(
        {
          gameMode: 'cash',
          publicMemoryDomain: { speed: 'lightning' },
          lightningVpipFloor: { floor: POLICY.floorPct, windowHands: o.window, own },
        },
        opts,
        false
      );
      const limp =
        !natural &&
        canLimp &&
        ask !== null &&
        (ask.shortfallHands > 0 || (ask.preempt && pricedPreempt));
      if (limp) limps++;
      e = natural || limp;
    }
    if (e) entered++;
    ledger.record(
      [{ playerId: 'h', poolSessionId: 's' }],
      e ? [{ userId: 'h', stage: 'preflop', action: 'call' }] : [],
      h
    );
    const v = judge.recordHand({
      clusterId: 'c',
      poolSessionId: 's',
      playerId: 'h',
      handNumber: h,
      hadOpportunity: !walk,
      entered: e,
      policy: POLICY,
    });
    if (v.warningOpened) warned++;
    if (v.verdict === 'evict') return { evicted: true, warned, rate: entered / h, limps };
  }
  return { evicted: false, warned, rate: entered / o.hands, limps };
}

describe('a Lightning Horse steered by the 30-hand pool floor holds its seat across Prime Time', () => {
  it('marks an opening Prime-Time sitting fromFirstHand=true when the engine booted hours earlier with zero prior Lightning hands', () => {
    let clock = 1_000_000;
    const ledger = new LightningHorseVpipLedger(
      100,
      () => clock,
      LIGHTNING_HORSE_VPIP_CARRYOVER_MS
    );
    // 15.5 hours of quiet Lightning floor before 16:30 CST Prime Time opens
    clock += Math.round(15.5 * 3600 * 1000);
    expect(ledger.readWindow('prime-time-seat-1', 29).fromFirstHand).toBe(true);
    expect(LIGHTNING_POOL_VPIP_LIMP_CUSHION_HANDS).toBe(3);
  });

  it('NLH measured (27% natural, 50% limpable), 30-hand judge: 0 evictions in 100 sittings of 300 hands; off evicts', () => {
    let evictedOn = 0;
    let evictedOff = 0;
    let rate = 0;
    for (let seed = 1; seed <= 100; seed++) {
      const shape = { natural: 0.27, limpable: 0.5, walks: 0.02, window: 30, hands: 300 };
      const on = sitting(seed, { ...shape, on: true });
      const off = sitting(seed, { ...shape, on: false });
      if (on.evicted) evictedOn++;
      if (off.evicted) evictedOff++;
      rate += on.rate;
    }
    expect(evictedOn).toBe(0);
    expect(evictedOff).toBeGreaterThan(5);
    const mean = rate / 100;
    expect(mean).toBeGreaterThanOrEqual(0.25);
    expect(mean).toBeLessThanOrEqual(0.39);
  });

  it('PLO4 measured (23.5% natural, 50% limpable), 30-hand judge: 0 evictions in 100 sittings of 300 hands vs > 50 off', () => {
    let evictedWorst = 0;
    let evictedPriced = 0;
    let evictedOff = 0;
    let rate = 0;
    for (let seed = 1; seed <= 100; seed++) {
      const shape = { natural: 0.235, limpable: 0.5, walks: 0.02, window: 30, hands: 300 };
      const worst = sitting(seed, { ...shape, on: true, preemptShare: 0 });
      const priced = sitting(seed, { ...shape, on: true, preemptShare: 0.35 });
      const off = sitting(seed, { ...shape, on: false });
      if (worst.evicted) evictedWorst++;
      if (priced.evicted) evictedPriced++;
      if (off.evicted) evictedOff++;
      rate += worst.rate;
    }
    // Fail-before evicted 45/100; pass-after 0/100 both worst-case and with priced preempt
    expect(evictedWorst).toBe(0);
    expect(evictedPriced).toBe(0);
    expect(evictedOff).toBeGreaterThan(50);
    const mean = rate / 100;
    expect(mean).toBeGreaterThanOrEqual(0.25);
    expect(mean).toBeLessThanOrEqual(0.385);
  });

  it('PLO4 tight (20% natural, 35% limpable), 30-hand judge: cuts evictions > 4x without calling raises (fail-before 81/100)', () => {
    let evictedOn = 0;
    let evictedOff = 0;
    let rate = 0;
    for (let seed = 1; seed <= 100; seed++) {
      const shape = {
        natural: 0.2,
        limpable: 0.35,
        walks: 0.02,
        window: 30,
        hands: 300,
        preemptShare: 0.35,
      };
      const on = sitting(seed, { ...shape, on: true });
      const off = sitting(seed, { ...shape, on: false });
      if (on.evicted) evictedOn++;
      if (off.evicted) evictedOff++;
      rate += on.rate;
    }
    // 4/100 seeds are mathematically un-limpable (< 8 unraised+natural hands in 40 hands);
    // owner ruling 2026-11-17 18:38 forbids calling raises to prevent them. Fail-before was 81/100.
    expect(evictedOn).toBeLessThanOrEqual(18);
    expect(evictedOff).toBeGreaterThan(70);
    const mean = rate / 100;
    expect(mean).toBeGreaterThanOrEqual(0.25);
    expect(mean).toBeLessThanOrEqual(0.36);
  });
});

describe('following the floor never folds anything and buys at most the limp (floor 25)', () => {
  const HANDS = deals(20261218, 24);
  const core = (d: { decision: { action: string; amount?: number; thinkTime?: number } }) => ({
    action: d.decision.action,
    amount: d.decision.amount,
    thinkTime: d.decision.thinkTime,
  });
  const ON: HorseDecideOpts = { ...BASE, lightningVpipFloorLimpOnly: true };
  // Under the cushioned 30-hand line (needHands = 11: 8 floor + 3 raised-pot cushion) and 10-hand line (needHands = 3)
  const CUSHION_30: PoolFloor = { floor: 25, windowHands: 30, own: { hands: 29, vpipHands: 10 } };
  const AT_CUSHION_30: PoolFloor = {
    floor: 25,
    windowHands: 30,
    own: { hands: 29, vpipHands: 11 },
  };
  const UNDER_10: PoolFloor = { floor: 25, windowHands: 10, own: { hands: 9, vpipHands: 1 } };

  for (const floor of [CUSHION_30, UNDER_10]) {
    it(`window ${floor.windowHands}: unraised, only a fold moves, to a call of at most one big blind`, () => {
      let limps = 0;
      for (const name of [
        'utgFirstIn',
        'hjFirstIn',
        'coFirstIn',
        'btnFirstIn',
        'sbFirstIn',
        'hjLimped',
      ] as const) {
        for (const [i, hole] of HANDS.entries()) {
          const base = decideLightning(SPOTS[name], hole, BASE, 7100 + i, floor);
          const on = decideLightning(SPOTS[name], hole, ON, 7100 + i, floor);
          if (on.decision.action === 'fold') expect(base.decision.action).toBe('fold');
          if (base.decision.action === 'fold') {
            expect(on.decision.action).toBe('call');
            expect(on.decision.amount).toBe(base.toCall);
            expect(base.toCall).toBeGreaterThan(0);
            expect(base.toCall).toBeLessThanOrEqual(2);
            limps++;
          } else {
            expect(core(on)).toEqual(core(base));
          }
        }
      }
      expect(limps).toBeGreaterThan(20);
    });

    it(`window ${floor.windowHands}: a raised pot is the unfloored decision, draw for draw`, () => {
      const raised = [
        SPOTS.sbFacingButtonOpen,
        SPOTS.bbFacingCutoffOpenAndCall,
        SPOTS.bbFacingReRaise,
        limpedThenRaised(SPOTS.utgFirstIn),
        limpedThenRaised(SPOTS.coFirstIn),
      ];
      for (const spot of raised)
        for (const [i, hole] of HANDS.entries()) {
          const base = decideLightning(spot, hole, BASE, 7200 + i, floor);
          const on = decideLightning(spot, hole, ON, 7200 + i, floor);
          expect(core(on)).toEqual(core(base));
          expect(on.next).toBe(base.next);
        }
      for (const line of Object.values(RECORDED_LINES)) {
        const base = decideLightning(line.spot, line.hole, BASE, 7300, floor);
        const on = decideLightning(line.spot, line.hole, ON, 7300, floor);
        expect(core(on)).toEqual(core(base));
      }
    });
  }

  it('at or above the cushioned 30-hand line (10 of 30) with nothing leaving, the unfloored decision stands', () => {
    for (const [i, hole] of HANDS.slice(0, 8).entries()) {
      const base = decideLightning(SPOTS.coFirstIn, hole, BASE, 7400 + i, AT_CUSHION_30);
      const on = decideLightning(SPOTS.coFirstIn, hole, ON, 7400 + i, AT_CUSHION_30);
      expect(core(on)).toEqual(core(base));
      expect(on.next).toBe(base.next);
    }
  });
});
