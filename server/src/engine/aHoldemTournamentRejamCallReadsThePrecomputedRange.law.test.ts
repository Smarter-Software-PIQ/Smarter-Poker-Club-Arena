/**
 * LAW: THE PRECOMPUTED RE-JAM RANGE IS THE MEASURED RE-JAM RANGE, AT LOWER COST
 * (holdemTournamentRejamCallReadsPrecomputedRange, default OFF; PLO lead-17 nlh-rejam2, 2026-12-10).
 *
 * The predecessor, holdemTournamentRejamCallReadsMeasuredRange, passed every bar of its one grade except the speed
 * maximum. Its decision is kept exactly; this option changes cost only:
 *
 * P1 the table: for every measured cell and every own-record scale, the precomputed read returns exactly the range,
 *    cell, players and scale measuredRejamRange builds, and a caller writing into the range it was handed cannot
 *    change the stored table.
 * P2 the decision: through HorseLogic.decide, the predecessor and the successor give the same action, amount,
 *    priced equity, required equity and verdict, in every raise-defence state, against a lone re-jam and against a
 *    re-jam with a caller still to act behind (the overcall scenario).
 * P3 off is off: without a raise-defence option the successor changes nothing; absent or false every state decides
 *    as it did.
 * P4 receipts: the successor names its own receipts (holdem_tournament_rejam_precomputed_*), never the
 *    predecessor's; against a lone re-jam its per-hand receipts are the predecessor's, renamed.
 * P5 cost at the source: the receipt's option-off look runs no second Monte Carlo (source: the lean branch returns
 *    before the Monte Carlo), and the decision costs under twice the same decision without the option.
 */
// The production switch snapshot is read through productionDecideOpts, where no scanner sees it: a change to it runs this test.
// @reads-docs: docs/horse-option-switch-state.json
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import {
  HorseLogic,
  holdemAllInCallVerdictOfLastDecision,
  type HorseGameStateV2,
} from './HorseLogic.js';
import { HorseMind } from './HorseMind.js';
import { seedFastRandom } from './HorseEval.js';
import { withFrozenDecisionClock } from './testing/frozenDecisionClock.js';
import { seedHorseBetSizeRandom } from './horsePublicBetSize.js';
import { seedHorseTimingRandom } from './horsePublicActionTime.js';
import { drainFires, enableBrainTelemetry, withDecisionFireScope } from './BrainTelemetry.js';
import { measuredRejamRange } from './HorseHoldemTournamentRejamRange.js';
import {
  measuredRejamRangePrecomputed,
  REJAM_PRECOMPUTED_CELLS,
} from './HorseHoldemTournamentRejamRangePrecomputed.js';
import {
  HOLDEM_TOURNAMENT_REJAM_CELLS,
  HOLDEM_TOURNAMENT_REJAM_DEPTH_EDGES,
} from './HorseHoldemTournamentRejamRange.data.js';
import {
  BASE_MODS,
  BASE_STYLE,
  buildRaiseDefenceSpot,
  productionDecideOpts,
  type Act,
  type RaiseDefenceSpotSpec,
} from './HorseHoldemTournamentRaiseDefence.spots.js';
import { HAND_OPTION_RECEIPT_OPTIONS, handOptionReceiptsOf } from './HorseHandOptionReceipts.js';
import { OPTION_SWITCH_RELEASE_DEFAULT_OFF } from './HorseOptionSwitch.js';
import { measureRelativeCost } from '../testing/relativeCost.js';
import type { SeatPlayer } from '../types.js';

const OPTION = 'holdemTournamentRejamCallReadsPrecomputedRange';
const PREDECESSOR = 'holdemTournamentRejamCallReadsMeasuredRange';
const HU = 'holdemTournamentHeadsUpBigBlindDefenceIsPriced';
const BLIND = 'holdemTournamentBlindDefenceIsPriced';
const COMMIT = 'holdemTournamentCommittedRaiseIsPriced';
const PRICED = 'holdemTournamentAllInCallIsPriced';
const BB = 100;
const NINE = [1, 2, 3, 4, 5, 6, 7, 8, 9];
const DECISION_TIME_MS = 1795000000000;

let PROD: Record<string, unknown> = {};
beforeAll(async () => {
  PROD = await productionDecideOpts();
  enableBrainTelemetry();
});
afterEach(() => {
  vi.restoreAllMocks();
  HorseMind.reset();
});

const comboOf = (cls: string) =>
  cls.length === 2
    ? `${cls[0]}c${cls[1]}d`
    : cls.endsWith('s')
      ? `${cls[0]}c${cls[1]}c`
      : `${cls[0]}c${cls[1]}d`;

/** Nine dealt: the button (7) opens, the small blind folds, the big blind (9) jams; the button decides (a lone re-jam). */
const loneSpot = (depth: number, open: number, heroCards: string): RaiseDefenceSpotSpec => ({
  bb: BB,
  seats: NINE,
  dealer: 7,
  hero: 7,
  heroCards,
  stacks: Object.fromEntries(NINE.map((s) => [s, depth * BB])),
  preflop: [
    ...[1, 2, 3, 4, 5, 6].map((s) => [s, 'fold', 0] as Act),
    [7, 'raise', open * BB],
    [8, 'fold', 0],
    [9, 'all_in', 0],
  ],
  ante: 'bba',
  playersLeft: 40,
  spotsPaid: 6,
});
/** The hijack (5) opens, the cutoff (6) calls, the big blind (9) jams; the hijack decides with the cutoff still to act
 * behind (the price's overcall scenario: the decision's own Monte Carlo prices it, the receipt look must not). */
const behindSpot = (depth: number, open: number, heroCards: string): RaiseDefenceSpotSpec => ({
  bb: BB,
  seats: NINE,
  dealer: 7,
  hero: 5,
  heroCards,
  stacks: Object.fromEntries(NINE.map((s) => [s, depth * BB])),
  preflop: [
    ...[1, 2, 3, 4].map((s) => [s, 'fold', 0] as Act),
    [5, 'raise', open * BB],
    [6, 'call', open * BB],
    [7, 'fold', 0],
    [8, 'fold', 0],
    [9, 'all_in', 0],
  ],
  ante: 'bba',
  playersLeft: 40,
  spotsPaid: 6,
});

interface Ran {
  action: string;
  amount: number | null;
  fires: string[];
  receipts: ReturnType<typeof handOptionReceiptsOf>;
  equity: number | null;
  required: number | null;
  verdict: string | null;
}
function decide(spec: RaiseDefenceSpotSpec, extra: Record<string, unknown>): Ran {
  const { gs, player } = buildRaiseDefenceSpot(spec);
  seedFastRandom(1);
  seedHorseBetSizeRandom(1 ^ 0x5bd1e995);
  seedHorseTimingRandom(1 ^ 0x9e3779b9);
  drainFires();
  const scoped = withDecisionFireScope(() =>
    withFrozenDecisionClock(() =>
      HorseLogic.decide(
        structuredClone(player) as SeatPlayer,
        structuredClone(gs) as HorseGameStateV2,
        BASE_STYLE as never,
        BASE_MODS as never,
        {
          ...PROD,
          [PRICED]: true,
          ...extra,
          telemetry: true,
          observeMind: false,
          decisionTimeMs: DECISION_TIME_MS,
        } as never
      )
    )
  );
  const d = scoped.value as unknown as { action: string; amount?: number };
  const v = holdemAllInCallVerdictOfLastDecision();
  return {
    action: d.action,
    amount: d.amount ?? null,
    fires: drainFires().map((f) => f.feature),
    receipts: handOptionReceiptsOf(scoped.ruleReceipts as never),
    equity: v ? v.price.equity : null,
    required: v ? v.price.requiredEquity : null,
    verdict: v ? v.price.verdict : null,
  };
}
const decisionKey = (r: Ran) =>
  JSON.stringify([r.action, r.amount, r.equity, r.required, r.verdict]);

describe('P1 the precomputed table is the measured table', () => {
  it('every cell, every depth, seat, open size and own-record scale: the same range, cell, players and scale', () => {
    expect(REJAM_PRECOMPUTED_CELLS).toBeGreaterThan(20);
    const depths = [
      ...HOLDEM_TOURNAMENT_REJAM_DEPTH_EDGES.map((e) => e - 0.01),
      ...HOLDEM_TOURNAMENT_REJAM_DEPTH_EDGES,
      3,
      9.5,
      40,
      Number.NaN,
      0,
    ];
    let compared = 0;
    for (const raiseIndex of [1, 2, 3, 4])
      for (const depthBB of depths)
        for (const seat of ['bb', 'sb', 'other'] as const)
          for (const openBB of [2, 2.25, 2.26, 3, Number.NaN])
            for (const ownScale of [null, 1, 0.3, 0.5, 0.8, 1.7, 3, 7]) {
              const q = { raiseIndex, depthBB, seat, openBB, ownScale };
              const a = measuredRejamRange(q);
              const b = measuredRejamRangePrecomputed(q);
              if (a === null) {
                expect(b, JSON.stringify(q)).toBeNull();
                continue;
              }
              compared++;
              expect(b, JSON.stringify(q)).not.toBeNull();
              expect(b!.cell).toBe(a.cell);
              expect(b!.players).toBe(a.players);
              expect(b!.scale).toBe(a.scale);
              expect(Array.from(b!.range)).toEqual(Array.from(a.range));
            }
    expect(compared).toBeGreaterThan(500);
    for (const k of Object.keys(HOLDEM_TOURNAMENT_REJAM_CELLS)) expect(k).toMatch(/^[23](\||$)/);
  });

  it('a caller writing into the range it was handed cannot change the stored table', () => {
    const q = { raiseIndex: 2, depthBB: 14, seat: 'bb' as const, openBB: 2.2, ownScale: null };
    const first = measuredRejamRangePrecomputed(q)!;
    first.range.fill(0);
    expect(Array.from(measuredRejamRangePrecomputed(q)!.range)).toEqual(
      Array.from(measuredRejamRange(q)!.range)
    );
  });
});

describe('P2/P3/P4 through HorseLogic.decide', () => {
  const SWEEP = [
    'AA',
    'TT',
    '77',
    '44',
    'AKo',
    'AJo',
    'ATo',
    'A8o',
    'KQo',
    'KJs',
    'QJs',
    'A5s',
    'T9s',
  ];

  it('P2 the successor decides exactly as the predecessor: lone re-jams and re-jams with a caller behind, every raise-defence state', () => {
    const states: Array<Record<string, unknown>> = [
      { [BLIND]: true },
      { [HU]: true },
      { [COMMIT]: true },
      { [BLIND]: true, [HU]: true, [COMMIT]: true },
    ];
    let priced = 0;
    let behindPriced = 0;
    for (const st of states)
      for (const depth of [10, 14, 20])
        for (const cls of SWEEP)
          for (const spot of [loneSpot, behindSpot]) {
            const spec = () => spot(depth, 2.2, comboOf(cls));
            const pre = decide(spec(), { ...st, [PREDECESSOR]: true });
            const mine = decide(spec(), { ...st, [OPTION]: true });
            expect(decisionKey(mine), `${cls} ${depth}bb ${spot.name}`).toBe(decisionKey(pre));
            if (mine.equity !== null) {
              priced++;
              if (spot === behindSpot) behindPriced++;
            }
          }
    expect(priced).toBeGreaterThan(100);
    expect(behindPriced).toBeGreaterThan(30);
  }, 600_000);

  it('P3 off is off: no raise-defence option, the successor changes nothing; absent or false, every state decides as it did', () => {
    const states: Array<Record<string, unknown>> = [
      {},
      { [BLIND]: true },
      { [HU]: true },
      { [COMMIT]: true },
      { [BLIND]: true, [HU]: true, [COMMIT]: true },
    ];
    const key = (r: Ran) => JSON.stringify([r.action, r.amount, r.equity, r.verdict, r.fires]);
    for (const depth of [10, 20])
      for (const cls of ['TT', 'AJo', 'A8o', 'KQo', '98s'])
        for (const spot of [loneSpot, behindSpot]) {
          const spec = () => spot(depth, 2.2, comboOf(cls));
          expect(key(decide(spec(), { [OPTION]: true })), `${cls} ${depth}`).toBe(
            key(decide(spec(), {}))
          );
          for (const st of states)
            expect(key(decide(spec(), { ...st, [OPTION]: false })), `${cls} ${depth}`).toBe(
              key(decide(spec(), st))
            );
        }
    expect(OPTION_SWITCH_RELEASE_DEFAULT_OFF).toContain(OPTION);
  }, 600_000);

  it("P4 the successor names its own receipts, never the predecessor's; against a lone re-jam they are the predecessor's, renamed", () => {
    expect(HAND_OPTION_RECEIPT_OPTIONS as readonly string[]).toContain(OPTION);
    let named = 0;
    for (const depth of [10, 14, 20])
      for (const cls of SWEEP) {
        const spec = () => loneSpot(depth, 2.2, comboOf(cls));
        const pre = decide(spec(), { [BLIND]: true, [PREDECESSOR]: true });
        const mine = decide(spec(), { [BLIND]: true, [OPTION]: true });
        if (mine.equity === null) continue;
        expect(
          mine.fires.filter((f) => /^holdem_tournament_rejam_(measured|own|unmeasured)/.test(f))
        ).toEqual([]);
        expect(mine.fires).toContain('holdem_tournament_rejam_precomputed_range_seen');
        const rename = (f: string) =>
          f
            .replace(
              'holdem_tournament_rejam_measured_range_seen',
              'holdem_tournament_rejam_precomputed_range_seen'
            )
            .replace(
              'holdem_tournament_rejam_own_record_seen',
              'holdem_tournament_rejam_precomputed_own_record_seen'
            )
            .replace(
              'holdem_tournament_rejam_unmeasured_seen',
              'holdem_tournament_rejam_precomputed_unmeasured_seen'
            )
            .replace('holdem_tournament_rejam_measured_', 'holdem_tournament_rejam_precomputed_');
        expect(
          mine.fires.filter((f) => f.startsWith('holdem_tournament_rejam_')),
          `${cls} ${depth}bb`
        ).toEqual(pre.fires.filter((f) => f.startsWith('holdem_tournament_rejam_')).map(rename));
        const mineR = (mine.receipts ?? []).filter((r) => r.option === OPTION);
        const preR = (pre.receipts ?? []).filter((r) => r.option === PREDECESSOR);
        expect((mine.receipts ?? []).filter((r) => r.option === PREDECESSOR)).toEqual([]);
        expect(mineR.map((r) => [r.before, r.after])).toEqual(preR.map((r) => [r.before, r.after]));
        named += mineR.length;
      }
    expect(named).toBeGreaterThan(0);
  }, 600_000);
});

describe('P5 cost at the source', () => {
  it('the receipt look of the successor returns before the Monte Carlo wherever the decision priced one', () => {
    const logic = readFileSync(new URL('./HorseLogic.ts', import.meta.url), 'utf8');
    const start = logic.indexOf('function priceHoldemTournamentPreflopAllInCall(');
    const end = logic.indexOf('function priceHoldemTournamentPostflopCall(');
    const body = logic.slice(start, end);
    const lean = body.indexOf(
      'if (receiptLook && leanFrom !== null && (ranges.length > 1 || leanFrom.scenarios.length > 1))'
    );
    const mc = body.indexOf('const equity0 =');
    expect(lean).toBeGreaterThan(0);
    expect(mc).toBeGreaterThan(lean);
    const branch = body.slice(lean, mc);
    expect(branch).not.toMatch(/holdemRangeEquity\(/);
    expect(branch).toMatch(/return leanPrice === null \? 'unpriced'/);
    // the receipt look is handed the decision's own stash only under the successor
    expect(logic).toMatch(/rejamPre \? holdemRejamLeanStash : null/);
  });

  it('the re-jam call with the successor on costs under twice the same call with it off, telemetry on', () => {
    const nodes = [10, 14, 20].flatMap((depth) =>
      ['TT', 'AJo', 'A8o', 'KQo', 'QJs', '98s'].flatMap((cls) => [
        buildRaiseDefenceSpot(loneSpot(depth, 2.2, comboOf(cls))),
        buildRaiseDefenceSpot(behindSpot(depth, 2.2, comboOf(cls))),
      ])
    );
    const runAll = (extra: Record<string, unknown>) => () => {
      for (const n of nodes) {
        seedFastRandom(1);
        HorseLogic.decide(
          structuredClone(n.player),
          structuredClone(n.gs),
          BASE_STYLE as never,
          BASE_MODS as never,
          {
            ...PROD,
            [PRICED]: true,
            [BLIND]: true,
            ...extra,
            telemetry: true,
            observeMind: false,
            decisionTimeMs: DECISION_TIME_MS,
          } as never
        );
      }
    };
    const cost = measureRelativeCost(runAll({ [OPTION]: true }), runAll({}), {
      warmupRounds: 3,
      rounds: 15,
    });
    expect(cost.ratio).toBeLessThan(2);
  }, 300_000);
});
