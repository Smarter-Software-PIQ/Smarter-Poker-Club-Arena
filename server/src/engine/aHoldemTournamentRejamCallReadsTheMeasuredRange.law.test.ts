/**
 * LAW: WITH A RAISE-DEFENCE OPTION ON, THE ALL-IN CALL AGAINST A RE-JAM READS THE MEASURED RE-JAM RANGE, NEVER THE
 * SOLVED JAM RANGE (holdemTournamentRejamCallReadsMeasuredRange, default OFF; PLO lead-17 nlh-rejam, 2026-12-10).
 *
 * The defect (lane nlh-decisions, first real-hand replay grade of the raise-defence options, 2026-12-09): with
 * holdemTournamentBlindDefenceIsPriced (or either sibling) on, HorseLogic.priceHoldemTournamentPreflopAllInCall read a
 * jam over an open from HorseHoldemTournamentRaiseDefenceSolved.solvedJamRange, the range a solver re-jams; the calls
 * that added lost 0.61 +/- 0.27 bb each on real cards (n 223).
 *
 * G1 the pick point: with the option on the solved range is never asked for (rejamCallRange never calls its thunk);
 *    off, the measured range is never asked for.
 * G2 the source: in HorseLogic the solved jam range is reachable only through that pick point, and the measured-range
 *    module imports neither the solved tables nor the first-in (Nash open-jam) range.
 * G3 the decision: through HorseLogic.decide, the priced equity of a re-jam call is the equity against the measured
 *    range with the option on and against the solved range with it off (the fix removed -> this fails).
 * G4 off is off: the option changes nothing without a raise-defence option, and absent or false it is the decision
 *    it was in every state of the raise-defence options.
 * G5 his own record: read only past two standard errors; a wide re-raiser's range is wider and is called more.
 * G6 prize pressure: where the tournament context prices a pay jump, the same call needs more equity.
 * G7 receipts: every verdict the option changes is named per hand, and nothing else is.
 * G8 cost: the decision with the option on costs under twice the same decision with it off (relativeCost).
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
import {
  HOLDEM_CLASSES,
  holdemClassComboCount,
  holdemRangeWidth,
  holdemTopRange,
  rejamWidth,
  STRENGTH_ORDER,
  type HoldemClassRange,
} from './HorseHoldemTournamentAllInCall.js';
import { equityVsRange } from './HorseHoldemTournamentRaiseDefence.js';
import { solvedJamRange } from './HorseHoldemTournamentRaiseDefenceSolved.js';
import {
  measuredRejamRange,
  rejamCallRange,
  rejamCellKey,
  rejamOwnScale,
  REJAM_OWN_RECORD_MIN_OPPS,
  REJAM_OWN_SCALE_MAX,
  REJAM_OWN_SCALE_MIN,
} from './HorseHoldemTournamentRejamRange.js';
import {
  HOLDEM_TOURNAMENT_REJAM_BIN_EDGES,
  HOLDEM_TOURNAMENT_REJAM_CELLS,
  HOLDEM_TOURNAMENT_REJAM_DEPTH_EDGES,
} from './HorseHoldemTournamentRejamRange.data.js';
import {
  BASE_MODS,
  BASE_STYLE,
  buildRaiseDefenceSpot,
  cards,
  productionDecideOpts,
  type Act,
  type RaiseDefenceSpotSpec,
} from './HorseHoldemTournamentRaiseDefence.spots.js';
import { exploitEnvelopeFor, type OpponentExploitRead } from './HorseOpponentExploit.js';
import { HAND_OPTION_RECEIPT_OPTIONS, handOptionReceiptsOf } from './HorseHandOptionReceipts.js';
import { OPTION_SWITCH_RELEASE_DEFAULT_OFF } from './HorseOptionSwitch.js';
import { measureRelativeCost } from '../testing/relativeCost.js';
import type { SeatPlayer } from '../types.js';

const OPTION = 'holdemTournamentRejamCallReadsMeasuredRange';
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

/** Nine dealt: the button (7) opens to `open` bb, the small blind folds, the big blind (9) jams; the button decides. */
const rejamSpot = (
  depth: number,
  open: number,
  heroCards: string,
  left = 40,
  paid = 6
): RaiseDefenceSpotSpec => ({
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
  playersLeft: left,
  spotsPaid: paid,
});
/** The big blind's seat id in these spots (AHoldemTournamentAllInCallIsPriced.fixtures ID). */
const JAMMER_ID = '00000000-0000-4000-8066-000000000009';

interface Ran {
  action: string;
  amount: number | null;
  fires: string[];
  receipts: ReturnType<typeof handOptionReceiptsOf>;
  equity: number | null;
  required: number | null;
  bubble: number | null;
  verdict: string | null;
}
function decide(
  spec: RaiseDefenceSpotSpec,
  extra: Record<string, unknown>,
  mutate?: (gs: HorseGameStateV2, player: SeatPlayer) => void
): Ran {
  const { gs, player } = buildRaiseDefenceSpot(spec);
  mutate?.(gs, player);
  seedFastRandom(1);
  seedHorseBetSizeRandom(1 ^ 0x5bd1e995);
  seedHorseTimingRandom(1 ^ 0x9e3779b9);
  drainFires();
  const scoped = withDecisionFireScope(() =>
    withFrozenDecisionClock(() =>
      HorseLogic.decide(
        structuredClone(player),
        structuredClone(gs),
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
    bubble: v ? v.price.bubbleFactor : null,
    verdict: v ? v.price.verdict : null,
  };
}
const placeOf: number[] = (() => {
  const out = new Array<number>(169).fill(0);
  let cum = 0;
  for (const i of STRENGTH_ORDER) {
    const n = holdemClassComboCount(HOLDEM_CLASSES[i]);
    out[i] = (cum + n / 2) / 1326;
    cum += n;
  }
  return out;
})();
/** The range's mean strength place (0 = the strongest hand). */
const meanPlace = (r: HoldemClassRange) => {
  let num = 0;
  let den = 0;
  for (let i = 0; i < 169; i++) {
    const w = r[i] * holdemClassComboCount(HOLDEM_CLASSES[i]);
    num += w * placeOf[i];
    den += w;
  }
  return num / den;
};
const fakeRead = (mean: number, n: number): OpponentExploitRead => {
  const stat = { mean: 0, n: 0, engaged: null, excess: 0 };
  return {
    version: 'test',
    envelope: 'test',
    scope: 'holdem:full',
    stats: new Proxy(
      { threeBet: { mean, n, engaged: null, excess: 0 } },
      { get: (t, k) => (k in t ? (t as never)[k] : stat) }
    ),
  } as never;
};
const POP = exploitEnvelopeFor('holdem:full' as never, 'nlh')!.threeBet.mean;

describe('G1/G2: the one place the re-jam call picks its range', () => {
  it('on: the solved thunk is never called; off: the measured thunk is never called', () => {
    const boom = () => {
      throw new Error('must not be asked for');
    };
    const m = holdemTopRange(0.1);
    const w = holdemTopRange(0.2);
    const s = holdemTopRange(0.3);
    expect(
      rejamCallRange({ measuredOn: true, measured: () => m, solved: boom, widths: boom })
    ).toBe(m);
    expect(
      rejamCallRange({ measuredOn: true, measured: () => null, solved: boom, widths: () => w })
    ).toBe(w);
    expect(
      rejamCallRange({ measuredOn: false, measured: boom, solved: () => s, widths: boom })
    ).toBe(s);
    expect(
      rejamCallRange({ measuredOn: false, measured: boom, solved: () => null, widths: () => w })
    ).toBe(w);
  });

  it('HorseLogic reaches the solved jam range of the call price only through that pick point; the measured module never imports the solved or the first-in jam range', () => {
    const logic = readFileSync(new URL('./HorseLogic.ts', import.meta.url), 'utf8');
    const start = logic.indexOf('function priceHoldemTournamentPreflopAllInCall(');
    const end = logic.indexOf('function priceHoldemTournamentPostflopCall(');
    expect(start).toBeGreaterThan(0);
    expect(end).toBeGreaterThan(start);
    const body = logic.slice(start, end);
    const calls = [...body.matchAll(/solvedJam\(/g)].length;
    const guarded = [...body.matchAll(/solved: \(\) => solvedJam\(/g)].length;
    expect(calls).toBe(2);
    expect(guarded).toBe(2);
    expect([...body.matchAll(/rejamCallRange\(\{/g)].length).toBe(2);
    expect(body).toMatch(/case 'rejam':\s+return rejamCallRange\(\{/);
    expect(body).toMatch(/case 'jam_over_three_bet':\s+return rejamCallRange\(\{/);
    // the measured branch is on only under the option, inside the raise-defence path
    expect(body).toMatch(/const rejamMeasuredOn = solvedJamOn && rejamMeasured;/);
    expect(body).toMatch(/measuredOn: rejamMeasuredOn,/);
    const mod = readFileSync(
      new URL('./HorseHoldemTournamentRejamRange.ts', import.meta.url),
      'utf8'
    );
    const imports = mod.split('\n').filter((l) => /^import |^\} from |^ {2}[A-Za-z_]+,$/.test(l));
    expect(imports.join('\n')).not.toMatch(/RaiseDefenceSolved|solvedJamRange/);
    expect(imports.join('\n')).not.toMatch(/holdemOpenJamRange|NashPushFold|nashV2/);
  });
});

describe('the measured table and the range it gives', () => {
  it('every cell sums to one, an own cell has ten players, and every depth and seat has a re-jam cell', () => {
    for (const [k, c] of Object.entries(HOLDEM_TOURNAMENT_REJAM_CELLS)) {
      expect(c.shares.length, k).toBe(HOLDEM_TOURNAMENT_REJAM_BIN_EDGES.length);
      expect(Math.abs(c.shares.reduce((a, b) => a + b, 0) - 1), k).toBeLessThan(1e-3);
      for (const s of c.shares) expect(s, k).toBeGreaterThanOrEqual(0);
      if (c.own && k.includes('|')) expect(c.players, k).toBeGreaterThanOrEqual(10);
    }
    for (let d = 0; d <= HOLDEM_TOURNAMENT_REJAM_DEPTH_EDGES.length; d++)
      for (const seat of ['bb', 'sb', 'other'] as const)
        expect(HOLDEM_TOURNAMENT_REJAM_CELLS[`2|${d}|${seat}`], `2|${d}|${seat}`).toBeDefined();
    expect(rejamCellKey({ raiseIndex: 2, depthBB: 10, seat: 'bb', openBB: 2.2 })).toBe(
      '2|1|bb|small'
    );
    expect(rejamCellKey({ raiseIndex: 2, depthBB: 10, seat: 'bb', openBB: 3 })).toBe('2|1|bb|big');
    expect(rejamCellKey({ raiseIndex: 4, depthBB: 10, seat: 'bb', openBB: 3 })).toBeNull();
    expect(rejamCellKey({ raiseIndex: 2, depthBB: Number.NaN, seat: 'bb', openBB: 3 })).toBeNull();
  });

  it('the range is the shown composition: weights in 0..1, strongest bin at the top, a wider record wider, a tighter one tighter, the scale bounded', () => {
    const q = { raiseIndex: 2, depthBB: 14, seat: 'bb' as const, openBB: 2.2 };
    const base = measuredRejamRange({ ...q, ownScale: null })!;
    expect(base.scale).toBe(1);
    let max = 0;
    for (let i = 0; i < 169; i++) {
      expect(base.range[i]).toBeGreaterThanOrEqual(0);
      expect(base.range[i]).toBeLessThanOrEqual(1);
      max = Math.max(max, base.range[i]);
    }
    expect(max).toBe(1);
    expect(base.range[HOLDEM_CLASSES.indexOf('AA')]).toBeGreaterThan(
      base.range[HOLDEM_CLASSES.indexOf('72o')]
    );
    const wide = measuredRejamRange({ ...q, ownScale: 2.5 })!;
    const tight = measuredRejamRange({ ...q, ownScale: 0.6 })!;
    expect(meanPlace(wide.range)).toBeGreaterThan(meanPlace(base.range) * 1.8);
    expect(meanPlace(tight.range)).toBeLessThan(meanPlace(base.range) * 0.8);
    expect(measuredRejamRange({ ...q, ownScale: 50 })!.scale).toBe(REJAM_OWN_SCALE_MAX);
    expect(measuredRejamRange({ ...q, ownScale: 0.01 })!.scale).toBe(REJAM_OWN_SCALE_MIN);
    expect(measuredRejamRange({ ...q, raiseIndex: 5, ownScale: null })).toBeNull();
    // what re-jammers show is not the solver's re-jam: the measured range is the stronger one
    const solved = solvedJamRange({
      dealt: 9,
      raiseIndex: 2,
      openerBehind: 2,
      defender: 'bb',
      depthBB: 14,
      openBB: 2.2,
      anteBB: 1,
    })!;
    expect(meanPlace(base.range)).toBeLessThan(meanPlace(solved));
  });

  it('G5 his own record is read only past two standard errors of the population share, on ten opportunities or more', () => {
    expect(rejamOwnScale(null, 'nlh')).toBeNull();
    // the population share itself, any sample: nothing to read
    expect(rejamOwnScale(fakeRead(POP, 40), 'nlh')).toBeNull();
    // three times the population on 30 opportunities: past two standard errors
    const se30 = Math.sqrt((POP * (1 - POP)) / 30);
    expect(3 * POP - POP).toBeGreaterThan(2 * se30);
    expect(rejamOwnScale(fakeRead(3 * POP, 30), 'nlh')).toBeCloseTo(3, 6);
    // the same share on too few opportunities: not read
    expect(rejamOwnScale(fakeRead(3 * POP, REJAM_OWN_RECORD_MIN_OPPS - 1), 'nlh')).toBeNull();
    // just inside two standard errors: not read
    expect(rejamOwnScale(fakeRead(POP + 1.9 * se30, 30), 'nlh')).toBeNull();
    expect(rejamOwnScale(fakeRead(POP + 2.1 * se30, 30), 'nlh')).toBeCloseTo(
      (POP + 2.1 * se30) / POP,
      6
    );
    // bounded
    expect(rejamOwnScale(fakeRead(0.9, 40), 'nlh')).toBe(REJAM_OWN_SCALE_MAX);
    // a presumed read is not his record
    expect(rejamOwnScale({ ...fakeRead(3 * POP, 30), presumed: true } as never, 'nlh')).toBeNull();
  });
});

describe('G3/G4: through HorseLogic.decide', () => {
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
    '98s',
  ];
  const DEPTHS = [10, 14, 20];

  it('G3 the priced equity is the equity against the measured range with the option on and against the solved range with it off', () => {
    let differ = 0;
    let changed = 0;
    for (const depth of DEPTHS)
      for (const cls of SWEEP) {
        const hero = comboOf(cls);
        const on = decide(rejamSpot(depth, 2.2, hero), { [BLIND]: true, [OPTION]: true });
        const off = decide(rejamSpot(depth, 2.2, hero), { [BLIND]: true });
        if (on.equity === null || off.equity === null) continue;
        const measured = measuredRejamRange({
          raiseIndex: 2,
          depthBB: depth,
          seat: 'bb',
          openBB: 2.2,
          ownScale: null,
        })!;
        const solved = solvedJamRange({
          dealt: 9,
          raiseIndex: 2,
          openerBehind: 2,
          defender: 'bb',
          depthBB: depth,
          openBB: 2.2,
          anteBB: 1,
        })!;
        const eqMeasured = equityVsRange(cards(hero), measured.range)!;
        const eqSolved = equityVsRange(cards(hero), solved)!;
        // a seeded Monte Carlo of 3,000 deals against the class table: within three points
        expect(Math.abs(on.equity - eqMeasured), `${cls} ${depth}bb on`).toBeLessThan(0.03);
        expect(Math.abs(off.equity - eqSolved), `${cls} ${depth}bb off`).toBeLessThan(0.03);
        expect(on.fires, `${cls} ${depth}bb`).toContain(
          'holdem_tournament_rejam_measured_range_seen'
        );
        expect(off.fires.filter((f) => f.startsWith('holdem_tournament_rejam_'))).toEqual([]);
        if (Math.abs(eqMeasured - eqSolved) > 0.06) {
          differ++;
          // the guard: reading the solved range again would put the priced equity on the solved side
          expect(Math.abs(on.equity - eqSolved), `${cls} ${depth}bb`).toBeGreaterThan(0.03);
        }
        if (on.verdict !== off.verdict) changed++;
      }
    expect(differ).toBeGreaterThan(8);
    expect(changed).toBeGreaterThan(0);
  }, 300_000);

  it('G4 off is off: no raise-defence option, the option changes nothing; absent or false, every raise-defence state decides as it did', () => {
    const states: Array<Record<string, unknown>> = [
      {},
      { [BLIND]: true },
      { [HU]: true },
      { [COMMIT]: true },
      { [BLIND]: true, [HU]: true, [COMMIT]: true },
    ];
    const key = (r: Ran) => JSON.stringify([r.action, r.amount, r.equity, r.verdict, r.fires]);
    for (const depth of [10, 20])
      for (const cls of ['TT', 'AJo', 'A8o', 'KQo', '98s']) {
        const spec = () => rejamSpot(depth, 2.2, comboOf(cls));
        // without a raise-defence option the measured branch is never entered
        expect(key(decide(spec(), { [OPTION]: true })), `${cls} ${depth}`).toBe(
          key(decide(spec(), {}))
        );
        for (const st of states)
          expect(key(decide(spec(), { ...st, [OPTION]: false })), `${cls} ${depth}`).toBe(
            key(decide(spec(), st))
          );
      }
    expect(OPTION_SWITCH_RELEASE_DEFAULT_OFF).toContain(OPTION);
  }, 300_000);

  it('a jam the table does not measure (a jam over a jam) keeps the widths, never the solved range', () => {
    const spec: RaiseDefenceSpotSpec = {
      ...rejamSpot(12, 2.2, 'TcTd'),
      // the cutoff (6) open-jams 12bb, the deeper button (7) jams over it, the small blind (8) decides: the button's
      // jam is over a jam, which the table does not measure
      hero: 8,
      stacks: { ...Object.fromEntries(NINE.map((x) => [x, 12 * BB])), 7: 20 * BB },
      preflop: [
        ...[1, 2, 3, 4, 5].map((s) => [s, 'fold', 0] as Act),
        [6, 'all_in', 0],
        [7, 'all_in', 0],
      ],
    };
    const on = decide(spec, { [BLIND]: true, [OPTION]: true });
    expect(on.equity).not.toBeNull();
    {
      expect(on.fires).toContain('holdem_tournament_rejam_unmeasured_seen');
      expect(on.fires).not.toContain('holdem_tournament_rejam_measured_range_seen');
      const none = decide(spec, {});
      expect(on.verdict).toBe(none.verdict);
      expect(Math.abs(on.equity! - none.equity!)).toBeLessThan(1e-9);
    }
    expect(holdemRangeWidth(holdemTopRange(rejamWidth(12)))).toBeGreaterThan(0.05);
  });

  it('G5 a re-jammer whose own record is a wide re-raiser is read wider and called more; an unread one is the table', () => {
    const base: Ran[] = [];
    const wide: Ran[] = [];
    const sweep = ['99', '66', 'AJo', 'ATo', 'A8o', 'KQo', 'KJs', 'QJs', 'A5s', 'A9s', 'KTs'];
    for (const cls of sweep) {
      base.push(decide(rejamSpot(14, 2.2, comboOf(cls)), { [BLIND]: true, [OPTION]: true }));
      vi.spyOn(HorseMind, 'opponentRead').mockImplementation((id: string) =>
        id === JAMMER_ID ? fakeRead(3 * POP, 30) : null
      );
      wide.push(decide(rejamSpot(14, 2.2, comboOf(cls)), { [BLIND]: true, [OPTION]: true }));
      vi.restoreAllMocks();
    }
    let more = 0;
    for (let i = 0; i < sweep.length; i++) {
      if (base[i].equity === null || wide[i].equity === null) continue;
      expect(base[i].fires).not.toContain('holdem_tournament_rejam_own_record_seen');
      expect(wide[i].fires, sweep[i]).toContain('holdem_tournament_rejam_own_record_seen');
      // against a wider range every one of these hands has more equity
      expect(wide[i].equity!, sweep[i]).toBeGreaterThan(base[i].equity! - 0.02);
      if (wide[i].verdict === 'call' && base[i].verdict === 'fold') more++;
      expect(wide[i].verdict === 'fold' && base[i].verdict === 'call', sweep[i]).toBe(false);
    }
    expect(more).toBeGreaterThan(0);
  }, 300_000);

  it('G6 prize pressure reaches the call: with stacks and payouts in the context and a pay jump live, the same call needs more equity', () => {
    // 40 left, 6 paid: no pay jump live, chip price. 7 left, 6 paid (the bubble): the bubble factor prices the loss.
    const chip = decide(rejamSpot(14, 2.2, 'AcJd', 40, 6), { [BLIND]: true, [OPTION]: true });
    const bubble = decide(
      rejamSpot(14, 2.2, 'AcJd', 9, 6),
      { [BLIND]: true, [OPTION]: true },
      (gs) => {
        const t = gs.tournament as unknown as Record<string, unknown>;
        t.nearBubble = true;
        t.isPko = false;
        t.isMysteryBounty = false;
        t.satellite = false;
      }
    );
    expect(chip.bubble).toBe(1);
    expect(bubble.bubble).not.toBeNull();
    expect(bubble.bubble!).toBeGreaterThan(1);
    expect(bubble.required!).toBeGreaterThan(chip.required! + 0.01);
    // the range read is the measured one in both
    expect(bubble.fires).toContain('holdem_tournament_rejam_measured_range_seen');
    expect(Math.abs(bubble.equity! - chip.equity!)).toBeLessThan(0.03);
  });

  it('G7 every verdict the option changes is named per hand (before: the option off; after: on), and nothing else is', () => {
    expect(HAND_OPTION_RECEIPT_OPTIONS as readonly string[]).toContain(OPTION);
    let named = 0;
    for (const depth of [10, 14, 20])
      for (const cls of [
        'TT',
        '77',
        '44',
        'AJo',
        'ATo',
        'A8o',
        'KQo',
        'KJs',
        'QJs',
        'A5s',
        'T9s',
      ]) {
        const hero = comboOf(cls);
        const on = decide(rejamSpot(depth, 2.2, hero), { [BLIND]: true, [OPTION]: true });
        const off = decide(rejamSpot(depth, 2.2, hero), { [BLIND]: true });
        if (on.equity === null || off.equity === null) continue;
        const mine = (on.receipts ?? []).filter((r) => r.option === OPTION);
        expect((off.receipts ?? []).filter((r) => r.option === OPTION)).toEqual([]);
        const measured = measuredRejamRange({
          raiseIndex: 2,
          depthBB: depth,
          seat: 'bb',
          openBB: 2.2,
          ownScale: null,
        })!;
        const solved = solvedJamRange({
          dealt: 9,
          raiseIndex: 2,
          openerBehind: 2,
          defender: 'bb',
          depthBB: depth,
          openBB: 2.2,
          anteBB: 1,
        })!;
        const gap = Math.abs(off.equity - off.required!);
        // clear of the price by more than the Monte Carlo noise: the receipt's table price and the decision agree
        if (
          gap < 0.03 ||
          Math.abs(
            equityVsRange(cards(hero), measured.range)! - equityVsRange(cards(hero), solved)!
          ) < 1e-9
        )
          continue;
        if (on.verdict !== off.verdict) {
          named++;
          expect(mine.length, `${cls} ${depth}bb`).toBe(1);
          expect(mine[0].after).toBe(on.verdict === 'fold' ? 'fold' : 'call');
          expect(mine[0].before).toBe(off.verdict === 'fold' ? 'fold' : 'call');
        } else expect(mine, `${cls} ${depth}bb`).toEqual([]);
      }
    expect(named).toBeGreaterThan(0);
  }, 300_000);
});

describe('G8 cost (holdemTournamentRejamCallReadsMeasuredRange)', () => {
  it('the re-jam call with the option on costs under twice the same call with it off, telemetry on', () => {
    const nodes = [10, 14, 20].flatMap((depth) =>
      ['TT', 'AJo', 'A8o', 'KQo', 'QJs', '98s'].map((cls) =>
        buildRaiseDefenceSpot(rejamSpot(depth, 2.2, comboOf(cls)))
      )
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
