/**
 * LAW: THE BIG-BLIND CALL PRICE READS ONLY THE PARTS OF THE REALISED SHARE THAT REPEAT FROM WEEK TO WEEK
 * (holdemTournamentBigBlindCallShareIsReplicated, default OFF; HorseHoldemTournamentBigBlindCallReplicated.ts, wired in
 * HorseHoldemTournamentRaiseDefenceWiring.bigBlindCallAnswer; acts only where its parent
 * holdemTournamentBigBlindCallIsPricedAtEffectiveDepth acts).
 *
 * Why (lane lead-25 worker nlh28, 2026-12-24; root cause docs/horse-root-causes.d/
 * the-big-blind-call-share-kept-one-weeks-hand-shape-noise.md): the parent's hand-shape terms were fitted on one week
 * and do not repeat on the next (small pairs priced 1.0 +/- 0.24 bb high on Dec 16-22; across Dec 4-10 and Dec 16-22
 * the covariance of the twelve shape terms is -0.0013). The option reads the share without them, except ace-high offsuit,
 * kept at a fixed -0.081 (the one shape negative in every period looked at; a selection made after looking at Dec 4-23).
 */
// The production switch snapshot is read through productionDecideOpts, where no scanner sees it: a change to it runs this test.
// @reads-docs: docs/horse-option-switch-state.json
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { HorseLogic } from './HorseLogic.js';
import { HorseMind } from './HorseMind.js';
import { seedFastRandom } from './HorseEval.js';
import { withFrozenDecisionClock } from './testing/frozenDecisionClock.js';
import { seedHorseBetSizeRandom } from './horsePublicBetSize.js';
import { seedHorseTimingRandom } from './horsePublicActionTime.js';
import { drainFires, enableBrainTelemetry } from './BrainTelemetry.js';
import { HOLDEM_CLASSES } from './HorseHoldemTournamentAllInCall.js';
import {
  BIG_BLIND_CALL_LOWER_SHARE,
  BIG_BLIND_CALL_OPTION,
  bigBlindHandShape,
  bigBlindRealisedShare,
  priceBigBlindCall,
  type BigBlindCallSpot,
  type BigBlindOpenerGroup,
} from './HorseHoldemTournamentBigBlindCall.js';
import { BIG_BLIND_CALL_SHARE } from './HorseHoldemTournamentBigBlindCall.data.js';
import {
  BIG_BLIND_CALL_A_OFF_SHAPE_TERM,
  BIG_BLIND_CALL_SHARE_REPLICATED_OPTION,
  bigBlindReplicatedShare,
  priceBigBlindCallReplicated,
  priceBigBlindCallWith,
} from './HorseHoldemTournamentBigBlindCallReplicated.js';
import {
  BASE_MODS,
  BASE_STYLE,
  buildRaiseDefenceSpot,
  cards,
  productionDecideOpts,
  type Act,
  type RaiseDefenceSpotSpec,
} from './HorseHoldemTournamentRaiseDefence.spots.js';
import { OPTION_SWITCH_RELEASE_DEFAULT_OFF } from './HorseOptionSwitch.js';
import { OPTION_COST_LAWS } from './HorseOptionCostProof.js';
import {
  HAND_OPTION_RECEIPT_OPTIONS,
  HAND_OPTION_RULE_RECEIPTS,
} from './HorseHandOptionReceipts.js';
import { measureRelativeCost } from '../testing/relativeCost.js';
import {
  SETTLE_NEAR_LIMIT,
  settledCostLine,
  unsettledCostMessage,
} from '../testing/settledCost.js';

const OPT = BIG_BLIND_CALL_SHARE_REPLICATED_OPTION;
const PARENT = BIG_BLIND_CALL_OPTION;
const CHANGED = 'holdem_tournament_big_blind_call_share_replicated_changed';
const BB = 100;
const NINE = [1, 2, 3, 4, 5, 6, 7, 8, 9];
const GROUPS: BigBlindOpenerGroup[] = ['ep', 'hj', 'co', 'btn', 'sb'];
const combo = (c: string) =>
  c.length === 2 ? `${c[0]}c${c[1]}d` : c.endsWith('s') ? `${c[0]}c${c[1]}c` : `${c[0]}c${c[1]}d`;

let PROD: Record<string, unknown> = {};
beforeAll(async () => {
  PROD = await productionDecideOpts();
  enableBrainTelemetry();
});
afterEach(() => HorseMind.reset());

// ---- the price (pure)
const priced = (
  cls: string,
  group: BigBlindOpenerGroup,
  eff: number,
  f: number | null
): BigBlindCallSpot => ({
  cards: cards(combo(cls)),
  group,
  potBB: group === 'sb' ? 4.2 : 4.7,
  callBB: 1.2,
  heroBB: eff,
  raiserBB: eff + 6,
  heroBetBB: 1,
  openBB: 2.2,
  canShove: true,
  bubbleFactor: () => f,
});
const GRID: BigBlindCallSpot[] = [];
for (const cls of HOLDEM_CLASSES)
  for (const group of GROUPS)
    for (const eff of [7, 11, 12, 14, 19, 25])
      for (const f of [null, 1.3]) GRID.push(priced(cls, group, eff, f));

describe('the price', () => {
  it("the copy handed the parent's own share IS the parent's price, on every class, seat group and depth, in chips and in the prize zone", () => {
    for (const s of GRID)
      expect(priceBigBlindCallWith(s, bigBlindRealisedShare)).toEqual(priceBigBlindCall(s));
  });

  it("the share it reads is the parent's without the hand-shape term, except ace-high offsuit held at the fixed -0.081, and nothing else", () => {
    expect(BIG_BLIND_CALL_A_OFF_SHAPE_TERM).toBe(-0.081);
    let aOff = 0;
    for (const cls of HOLDEM_CLASSES)
      for (const group of GROUPS)
        for (const eff of [7, 12, 12.01, 25]) {
          const shape = bigBlindHandShape(cls);
          const term = BIG_BLIND_CALL_SHARE.shape[shape];
          const kept = shape === 'A-off' ? BIG_BLIND_CALL_A_OFF_SHAPE_TERM : 0;
          if (shape === 'A-off') aOff++;
          expect(bigBlindReplicatedShare(cls, group, eff)).toBeCloseTo(
            bigBlindRealisedShare(cls, group, eff) - term + kept,
            12
          );
        }
    // ace-high offsuit is 12 classes (AKo .. A2o)
    expect(aOff).toBe(12 * GROUPS.length * 4);
    for (const s of GRID) {
      const a = priceBigBlindCall(s);
      const b = priceBigBlindCallReplicated(s);
      expect(b === null).toBe(a === null);
      if (!a || !b) continue;
      // the same range, equity, opener fold and cells: only the share moved
      expect([b.equity, b.fold, b.rangeCell, b.foldCell]).toEqual([
        a.equity,
        a.fold,
        a.rangeCell,
        a.foldCell,
      ]);
    }
  });

  it('ONE WAY: it never folds a hand the parent calls or moves in (the parts kept stand above the lower share in every cell), and it changes some answer', () => {
    // eleven shapes stand above the lower share without their term; ace-high offsuit stands at or above the parent's own
    // share for it (the kept -0.081 is not below the parent's term), so the lower of (share, 0.7) never falls
    expect(BIG_BLIND_CALL_A_OFF_SHAPE_TERM).toBeGreaterThanOrEqual(
      BIG_BLIND_CALL_SHARE.shape['A-off']
    );
    for (const cls of HOLDEM_CLASSES)
      for (const group of GROUPS)
        for (const eff of [5, 12, 13, 25]) {
          if (bigBlindHandShape(cls) === 'A-off')
            expect(bigBlindReplicatedShare(cls, group, eff)).toBeGreaterThanOrEqual(
              bigBlindRealisedShare(cls, group, eff)
            );
          else
            expect(bigBlindReplicatedShare(cls, group, eff)).toBeGreaterThan(
              BIG_BLIND_CALL_LOWER_SHARE
            );
        }
    let added = 0;
    for (const s of GRID) {
      const a = priceBigBlindCall(s);
      const b = priceBigBlindCallReplicated(s);
      if (!a || !b) continue;
      if (a.action !== 'fold') expect(b.action).not.toBe('fold');
      if (a.action === 'fold' && b.action !== 'fold') added++;
    }
    // on the code before the option nothing is added
    expect(added).toBeGreaterThan(0);
  });
});

describe('registration', () => {
  it('ships dark, with its receipt and its cost law', () => {
    expect(OPTION_SWITCH_RELEASE_DEFAULT_OFF).toContain(OPT);
    expect(HAND_OPTION_RECEIPT_OPTIONS).toContain(OPT);
    expect((HAND_OPTION_RULE_RECEIPTS as Record<string, string>)[CHANGED]).toBe(OPT);
    expect(OPTION_COST_LAWS[OPT]).toBe(
      'engine/aHoldemTournamentBigBlindCallShareIsReplicated.law.test.ts'
    );
  });
});

// ---- through HorseLogic.decide
/** Nine dealt, button 7, small blind 8, big blind 9 (the Horse); `opener` opens to 2.2 bb, everyone else folds. */
function spot(own: number, raiser: number, opener: number, cls: string): RaiseDefenceSpotSpec {
  const pre: Act[] = [];
  for (const seat of NINE) {
    if (seat === 9) break;
    pre.push(seat === opener ? [seat, 'raise', 2.2 * BB] : [seat, 'fold', 0]);
  }
  const stacks = Object.fromEntries(NINE.map((x) => [x, 30 * BB]));
  stacks[9] = own * BB;
  stacks[opener] = raiser * BB;
  return {
    bb: BB,
    seats: NINE,
    dealer: 7,
    hero: 9,
    heroCards: combo(cls),
    stacks,
    preflop: pre,
    ante: 'bba',
    playersLeft: 60,
    spotsPaid: 6,
  };
}
function decide(spec: RaiseDefenceSpotSpec, extra: Record<string, unknown>, seed = 1) {
  const { gs, player } = buildRaiseDefenceSpot(spec);
  HorseMind.reset();
  seedFastRandom(seed);
  seedHorseBetSizeRandom(seed ^ 0x5bd1e995);
  seedHorseTimingRandom(seed ^ 0x9e3779b9);
  drainFires();
  const d = withFrozenDecisionClock(() =>
    HorseLogic.decide(
      player,
      gs,
      BASE_STYLE as never,
      BASE_MODS as never,
      {
        ...PROD,
        // stated by the law, never read from the live file
        [PARENT]: false,
        [OPT]: false,
        ...extra,
        telemetry: true,
        observeMind: false,
        decisionTimeMs: 1795000000000,
      } as never
    )
  );
  const fires = drainFires().map((f) => f.feature);
  return { action: String(d.action), amount: d.amount ?? null, fires };
}
const SPECS = (cls: string) => [
  spot(20, 30, 7, cls),
  spot(14, 22, 6, cls),
  spot(11, 30, 4, cls),
  spot(24, 18, 8, cls),
  spot(9, 30, 5, cls),
];

describe('through HorseLogic.decide', () => {
  it('without its parent it does nothing; with its parent it changes only a fold into a call or an all in, or the choice between the two, and names every change', () => {
    let changed = 0;
    for (const cls of HOLDEM_CLASSES.filter((_, i) => i % 2 === 0))
      for (const spec of SPECS(cls)) {
        const off = decide(spec, {});
        const alone = decide(spec, { [OPT]: true });
        expect([alone.action, alone.amount], cls).toEqual([off.action, off.amount]);
        expect(
          alone.fires.filter((f) => f === CHANGED),
          cls
        ).toEqual([]);
        const parent = decide(spec, { [PARENT]: true });
        const both = decide(spec, { [PARENT]: true, [OPT]: true });
        const n = both.fires.filter((f) => f === CHANGED).length;
        if (both.action === parent.action) {
          expect(n, cls).toBe(0);
          expect(both.amount, cls).toBe(parent.amount);
          continue;
        }
        changed++;
        expect(n, cls).toBe(1);
        expect(both.action, cls).not.toBe('fold');
        expect(['fold', 'call', 'all_in'], cls).toContain(parent.action);
      }
    expect(changed).toBeGreaterThan(0);
  }, 900_000);

  it('the same answer on every seed', () => {
    for (const cls of HOLDEM_CLASSES.filter((_, i) => i % 9 === 0))
      for (const spec of SPECS(cls)) {
        const seen = new Set<string>();
        for (const seed of [1, 7, 42])
          seen.add(
            decide(spec, { [PARENT]: true, [OPT]: true }, seed)
              .fires.filter((f) => f === CHANGED)
              .length.toString()
          );
        expect(seen.size, cls).toBe(1);
      }
  }, 600_000);

  it("costs at most 1.2x the parent's decision measured relative to it (src/testing/relativeCost.ts)", () => {
    const specs = HOLDEM_CLASSES.filter((_, i) => i % 10 === 0).flatMap((cls) => SPECS(cls));
    const runAll = (extra: Record<string, unknown>) => () => {
      for (const spec of specs) decide(spec, extra);
    };
    const cost = measureRelativeCost(
      runAll({ [PARENT]: true, [OPT]: true }),
      runAll({ [PARENT]: true }),
      { warmupRounds: 3, rounds: 9, settle: SETTLE_NEAR_LIMIT }
    );
    console.info(settledCostLine('aHoldemTournamentBigBlindCallShareIsReplicated', cost));
    expect(cost.settled, unsettledCostMessage(cost)).toBe(true);
    expect(cost.ratio).toBeLessThanOrEqual(1.2);
  }, 600_000);

  it('a real cost fails it: half of the parent\u2019s decisions made once more on the option\u2019s side', () => {
    const specs = HOLDEM_CLASSES.filter((_, i) => i % 10 === 0).flatMap((cls) => SPECS(cls));
    const half = specs.filter((_, i) => i % 2 === 0);
    const runAll = (extra: Record<string, unknown>, list: typeof specs) => {
      for (const spec of list) decide(spec, extra);
    };
    const cost = measureRelativeCost(
      () => {
        runAll({ [PARENT]: true, [OPT]: true }, specs);
        runAll({ [PARENT]: true }, half);
      },
      () => {
        runAll({ [PARENT]: true }, specs);
      },
      { warmupRounds: 3, rounds: 9, settle: SETTLE_NEAR_LIMIT }
    );
    console.info(
      settledCostLine('aHoldemTournamentBigBlindCallShareIsReplicated, added cost', cost)
    );
    expect(cost.settled, unsettledCostMessage(cost)).toBe(true);
    expect(cost.ratio).toBeGreaterThan(1.2);
  }, 600_000);
});
