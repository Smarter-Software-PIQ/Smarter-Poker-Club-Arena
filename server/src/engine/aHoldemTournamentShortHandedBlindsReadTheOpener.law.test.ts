/**
 * LAW: THE SHORT-HANDED BLINDS READ THE OPENER (holdemTournamentShortHandedBlindsReadTheOpener, default OFF;
 * 2026-12-10 PLO lead-17 worker nlh-hu2; the successor of holdemTournamentShortHandedBlindsArePriced, PR #13086).
 *
 * The predecessor's two failures, each traced to its source (nlh-hu2 LOG):
 *  (1) against an opener who raises only the top 10% (the B5 premiums card, 18bb, 2,000 pairs) every one of the 70
 *      priced heads-up big-blind nodes had NO exploit read (HorseMind.opponentRead is null unless a statistic is
 *      engaged, and rfi engages only on the high side), so the price defended against the population's 56% open
 *      width. The successor reads his own raw record of opens (HorseMind.openRecordOf): the population width at the
 *      depth is the prior and his own rate replaces it once past two standard errors.
 *  (2) the three-handed small blind turned the engine's fold into a jam at every depth. The successor jams only up
 *      to the depth where the repo's chip-EV equilibrium (the solved raise-defence tables, small blind first in
 *      against one big blind) stops being jam-or-fold (its jam mass falls below its open mass, at the node's ante),
 *      and only classes whose solved jam beats their solved open, and only where the live jam beats folding.
 * Every decision here goes through HorseLogic.decide with the production switch snapshot and the base persona.
 */
// The production switch snapshot is read through productionDecideOpts, where no scanner sees it: a change to it runs this test.
// @reads-docs: docs/horse-option-switch-state.json
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { HorseLogic, type HorseGameStateV2 } from './HorseLogic.js';
import { HorseMind } from './HorseMind.js';
import { seedFastRandom } from './HorseEval.js';
import { withFrozenDecisionClock } from './testing/frozenDecisionClock.js';
import { seedHorseBetSizeRandom } from './horsePublicBetSize.js';
import { seedHorseTimingRandom } from './horsePublicActionTime.js';
import { drainFires, enableBrainTelemetry } from './BrainTelemetry.js';
import { HOLDEM_CLASSES, holdemClassComboCount } from './HorseHoldemTournamentAllInCall.js';
import {
  HOLDEM_RAISE_DEFENCE_SOLVED_INDEX,
  solvedKind,
  solvedNode,
} from './HorseHoldemTournamentRaiseDefenceSolved.js';
import { holdemRaiseDefenceOfLastDecision } from './HorseHoldemTournamentRaiseDefenceWiring.js';
import {
  huOpenRaiseShare,
  openerWidthFromRecord,
  sbJamBeatsOpenSolved,
  sbJamOrFoldMaxDepthBB,
} from './HorseHoldemTournamentShortHanded.js';
import {
  BASE_MODS,
  BASE_STYLE,
  buildRaiseDefenceSpot,
  productionDecideOpts,
  type Act,
  type RaiseDefenceSpotSpec,
} from './HorseHoldemTournamentRaiseDefence.spots.js';
import { OPTION_SWITCH_RELEASE_DEFAULT_OFF } from './HorseOptionSwitch.js';
import type { SeatPlayer } from '../types.js';
import { measureRelativeCost } from '../testing/relativeCost.js';

const OPT = 'holdemTournamentShortHandedBlindsReadTheOpener';
const OLD = 'holdemTournamentShortHandedBlindsArePriced';
const HU = 'holdemTournamentHeadsUpBigBlindDefenceIsPriced';
const BD = 'holdemTournamentBlindDefenceIsPriced';
const SUCC = 'holdemTournamentRejamCallReadsPrecomputedRange';
const BASE = { [BD]: true, [SUCC]: true };
const BB = 100;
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
type Shape = 'fold' | 'call' | 'all_in' | 'raise';
interface Run {
  shape: Shape;
  action: string;
  amount: number | null;
  fires: string[];
}
function shapeOf(
  d: { action: string; amount?: number },
  gs: HorseGameStateV2,
  player: SeatPlayer
): Shape {
  const matchable = Math.min(
    player.stack + player.bet,
    Math.max(
      ...gs.players
        .filter((p) => p.seat !== player.seat && !p.is_folded)
        .map((p) => p.stack + p.bet)
    )
  );
  if (d.action === 'fold') return 'fold';
  if (d.action === 'call' || d.action === 'check') return 'call';
  if (d.action === 'all_in') return 'all_in';
  return (d.amount ?? 0) >= matchable - 1e-9 ? 'all_in' : 'raise';
}
function run(spec: RaiseDefenceSpotSpec, extra: Record<string, unknown>): Run {
  const { gs, player } = buildRaiseDefenceSpot(spec);
  HorseMind.reset();
  seedFastRandom(1);
  seedHorseBetSizeRandom(1 ^ 0x5bd1e995);
  seedHorseTimingRandom(1 ^ 0x9e3779b9);
  drainFires();
  const d = withFrozenDecisionClock(() =>
    HorseLogic.decide(
      structuredClone(player),
      structuredClone(gs),
      BASE_STYLE as never,
      BASE_MODS as never,
      {
        ...PROD,
        ...extra,
        telemetry: true,
        observeMind: false,
        decisionTimeMs: DECISION_TIME_MS,
      } as never
    )
  ) as unknown as { action: string; amount?: number };
  return {
    shape: shapeOf(d, gs, player),
    action: d.action,
    amount: d.amount ?? null,
    fires: drainFires().map((f) => f.feature),
  };
}
const huSpot = (depth: number, open: number, heroCards: string): RaiseDefenceSpotSpec => ({
  bb: BB,
  seats: [1, 2],
  dealer: 1,
  hero: 2,
  heroCards,
  stacks: { 1: depth * BB, 2: depth * BB },
  preflop: [[1, 'raise', open * BB]],
  ante: 'none',
  playersLeft: 2,
  spotsPaid: 1,
  format: 'spin',
});
const sb3Spot = (depth: number, heroCards: string): RaiseDefenceSpotSpec => ({
  bb: BB,
  seats: [1, 2, 3],
  dealer: 1,
  hero: 2,
  heroCards,
  stacks: { 1: depth * BB, 2: depth * BB, 3: depth * BB },
  preflop: [[1, 'fold', 0] as Act],
  ante: 'none',
  playersLeft: 3,
  spotsPaid: 1,
  format: 'spin',
});
function shares(spotOf: (cards: string) => RaiseDefenceSpotSpec, extra: Record<string, unknown>) {
  const out: Record<Shape, number> = { fold: 0, call: 0, all_in: 0, raise: 0 };
  let n = 0;
  const per: Shape[] = [];
  for (const cls of HOLDEM_CLASSES) {
    const w = holdemClassComboCount(cls);
    const r = run(spotOf(comboOf(cls)), extra);
    out[r.shape] += w;
    n += w;
    per.push(r.shape);
  }
  for (const k of Object.keys(out) as Shape[]) out[k] /= n;
  return { out, per };
}
const SAMPLE = ['AA', 'KQs', 'A5o', 'T9s', '87o', 'Q4o', '72o', '22', 'K9o', 'J3s'];
/** His record of opens as HorseMind.openRecordOf returns it. */
const record = (rfi: number, rfiOpp: number) => ({ rfi, rfiOpp, foldTo3Bet: 0, foldTo3BetOpp: 0 });
const ro = (fires: string[]) =>
  fires.filter((f) => f.startsWith('holdem_tournament_short_handed_ro_'));

describe('holdemTournamentShortHandedBlindsReadTheOpener', () => {
  it('is registered dark: release default OFF', () => {
    expect(OPTION_SWITCH_RELEASE_DEFAULT_OFF).toContain(OPT);
  });

  it('off (absent or false) decides exactly as before in every state of the neighbouring options, the predecessor included', () => {
    const states: Record<string, unknown>[] = [
      {},
      BASE,
      { ...BASE, [HU]: true },
      { ...BASE, [OLD]: true },
      { ...BASE, [HU]: true, [OLD]: true },
    ];
    const spots = [
      ...[8, 18, 40].flatMap((d) => SAMPLE.map((c) => huSpot(d, 2, comboOf(c)))),
      ...[10, 18].flatMap((d) => SAMPLE.map((c) => sb3Spot(d, comboOf(c)))),
    ];
    for (const st of states)
      for (const sp of spots) {
        const a = run(sp, st);
        const b = run(sp, { ...st, [OPT]: false });
        expect([b.action, b.amount]).toEqual([a.action, a.amount]);
        expect(ro(a.fires)).toEqual([]);
        expect(ro(b.fires)).toEqual([]);
      }
  });

  it('the source (1): with no exploit read, the predecessor defends a top-10% opener at the population width; the successor reads his record and folds more', () => {
    // He opened 4 of 50 first-in chances (8%); the population opens about 59% at 18bb.
    vi.spyOn(HorseMind, 'openRecordOf').mockReturnValue(record(4, 50));
    vi.spyOn(HorseMind, 'opponentRead').mockReturnValue(null);
    const old = shares((c) => huSpot(18, 2.5, c), { ...BASE, [OLD]: true }).out;
    const neu = shares((c) => huSpot(18, 2.5, c), { ...BASE, [OPT]: true }).out;
    expect(neu.fold).toBeGreaterThan(old.fold + 0.2);
    expect(neu.call + neu.all_in).toBeLessThan(0.45);
    // the predecessor never read the record: the same answer with no record at all
    vi.spyOn(HorseMind, 'openRecordOf').mockReturnValue(null);
    const oldNone = shares((c) => huSpot(18, 2.5, c), { ...BASE, [OLD]: true }).out;
    expect(oldNone).toEqual(old);
  });

  it('a record inside two standard errors of the population, or thin, prices exactly as the population', () => {
    const p0 = huOpenRaiseShare(18);
    const inside = Math.round(p0 * 50);
    for (const rec of [record(inside, 50), record(0, 6), null]) {
      vi.spyOn(HorseMind, 'openRecordOf').mockReturnValue(rec);
      const r = SAMPLE.map((c) => run(huSpot(18, 2.5, comboOf(c)), { ...BASE, [OPT]: true }));
      vi.spyOn(HorseMind, 'openRecordOf').mockReturnValue(null);
      const s = SAMPLE.map((c) => run(huSpot(18, 2.5, comboOf(c)), { ...BASE, [OPT]: true }));
      expect(r.map((x) => [x.action, x.amount])).toEqual(s.map((x) => [x.action, x.amount]));
    }
  });

  it('openerWidthFromRecord: the population is the prior; his own rate only past two standard errors, clamped', () => {
    expect(openerWidthFromRecord(null, 0.5)).toEqual({ width: 0.5, own: false });
    expect(openerWidthFromRecord({ rfi: 1, rfiOpp: 9 }, 0.5)).toEqual({ width: 0.5, own: false });
    // 0.5 +/- 2 x 0.0707 on 50: 0.40 is inside, 0.20 outside
    expect(openerWidthFromRecord({ rfi: 20, rfiOpp: 50 }, 0.5).own).toBe(false);
    expect(openerWidthFromRecord({ rfi: 10, rfiOpp: 50 }, 0.5)).toEqual({ width: 0.2, own: true });
    expect(openerWidthFromRecord({ rfi: 50, rfiOpp: 50 }, 0.5)).toEqual({ width: 1, own: true });
    expect(openerWidthFromRecord({ rfi: 0, rfiOpp: 50 }, 0.5)).toEqual({ width: 0.03, own: true });
    // a wider opener read from his record is defended wider
    vi.spyOn(HorseMind, 'openRecordOf').mockReturnValue(record(45, 50));
    const wide = shares((c) => huSpot(18, 2.5, c), { ...BASE, [OPT]: true }).out;
    vi.spyOn(HorseMind, 'openRecordOf').mockReturnValue(record(4, 50));
    const tight = shares((c) => huSpot(18, 2.5, c), { ...BASE, [OPT]: true }).out;
    expect(wide.fold).toBeLessThan(tight.fold);
  });

  it('the jam-or-fold depth is the crossing of the solved equilibrium (checked independently at the grid), and it widens with the ante', () => {
    const kind = solvedKind(3, 1, 'bb');
    const opens = [
      ...new Set(HOLDEM_RAISE_DEFENCE_SOLVED_INDEX.filter((x) => x.kind === kind).map((x) => x.o)),
    ];
    const depths = [
      ...new Set(HOLDEM_RAISE_DEFENCE_SOLVED_INDEX.filter((x) => x.kind === kind).map((x) => x.S)),
    ].sort((a, b) => a - b);
    const tot = HOLDEM_CLASSES.reduce((s, c) => s + holdemClassComboCount(c), 0);
    const margin = (S: number, o: number, A: number) => {
      const n = solvedNode({ kind, depthBB: S, openBB: o, anteBB: A }, 'o_root')!;
      let d = 0;
      HOLDEM_CLASSES.forEach((c, i) => {
        d +=
          holdemClassComboCount(c) *
          (n.p[n.actions.indexOf('jam')][i] - n.p[n.actions.indexOf('open')][i]);
      });
      return d / tot;
    };
    for (const A of [0, 1]) {
      const dstar = sbJamOrFoldMaxDepthBB(A);
      // at every solved open size the jam mass is at least the open mass at the grid depths at or below the crossing
      for (const o of opens)
        for (const S of depths) if (S <= dstar) expect(margin(S, o, A)).toBeGreaterThanOrEqual(0);
      // and at the first grid depth past it, at least one open size opens more than it jams
      const past = depths.find((S) => S > dstar)!;
      expect(Math.min(...opens.map((o) => margin(past, o, A)))).toBeLessThan(0);
    }
    expect(sbJamOrFoldMaxDepthBB(1)).toBeGreaterThan(sbJamOrFoldMaxDepthBB(0));
    expect(sbJamOrFoldMaxDepthBB(0)).toBeGreaterThan(depths[0]);
  });

  it("the source (2): past the jam-or-fold depth the three-handed small blind's folds stand; inside it only folds change, to jams of classes whose solved jam beats their open", () => {
    const d0 = sbJamOrFoldMaxDepthBB(0);
    expect(d0).toBeLessThan(15);
    const off15 = shares((c) => sb3Spot(15, c), BASE);
    const old15 = shares((c) => sb3Spot(15, c), { ...BASE, [OLD]: true });
    const on15 = shares((c) => sb3Spot(15, c), { ...BASE, [OPT]: true });
    expect(old15.out.fold).toBeLessThan(off15.out.fold); // the predecessor jammed here
    expect(on15.per).toEqual(off15.per); // the successor keeps every answer
    const off10 = shares((c) => sb3Spot(9, c), BASE);
    const on10 = shares((c) => sb3Spot(9, c), { ...BASE, [OPT]: true });
    let changed = 0;
    off10.per.forEach((s, i) => {
      if (s !== 'fold') expect(on10.per[i], HOLDEM_CLASSES[i]).toBe(s);
      else if (on10.per[i] !== 'fold') {
        changed++;
        expect(on10.per[i]).toBe('all_in');
        expect(sbJamBeatsOpenSolved(i, 9, 0), HOLDEM_CLASSES[i]).toBe(true);
      }
    });
    expect(changed).toBeGreaterThan(0);
  });

  it('sits after the raise-defence options: inside the heads-up option the anchored price owns the node', () => {
    const r = run(huSpot(15, 2, comboOf('K9o')), { ...BASE, [HU]: true, [OPT]: true });
    expect(holdemRaiseDefenceOfLastDecision()?.kind).toBe('hu_bb');
    expect(ro(r.fires)).toEqual([]);
    run(huSpot(40, 2, comboOf('K9o')), { ...BASE, [HU]: true, [OPT]: true });
    expect(holdemRaiseDefenceOfLastDecision()?.kind).toBe('short_handed_hu_bb');
  });

  it('is deterministic', () => {
    vi.spyOn(HorseMind, 'openRecordOf').mockReturnValue(record(4, 50));
    const a = SAMPLE.map((c) => run(huSpot(18, 2.5, comboOf(c)), { ...BASE, [OPT]: true }));
    const b = SAMPLE.map((c) => run(huSpot(18, 2.5, comboOf(c)), { ...BASE, [OPT]: true }));
    expect(a.map((x) => [x.action, x.amount])).toEqual(b.map((x) => [x.action, x.amount]));
  });

  it('costs under three times the same decisions without it (src/testing/relativeCost.ts)', () => {
    const specs = [
      ...[8, 15, 30, 50].flatMap((d) => SAMPLE.map((c) => huSpot(d, 2.2, comboOf(c)))),
      ...[9, 12, 18, 30].flatMap((d) => SAMPLE.map((c) => sb3Spot(d, comboOf(c)))),
    ].map((sp) => buildRaiseDefenceSpot(sp));
    const runAll = (extra: Record<string, unknown>) => () => {
      for (const n of specs)
        HorseLogic.decide(
          structuredClone(n.player),
          structuredClone(n.gs),
          BASE_STYLE as never,
          BASE_MODS as never,
          {
            ...PROD,
            ...BASE,
            ...extra,
            telemetry: true,
            observeMind: false,
            decisionTimeMs: DECISION_TIME_MS,
          } as never
        );
    };
    const cost = measureRelativeCost(runAll({ [OPT]: true }), runAll({}), {
      warmupRounds: 3,
      rounds: 15,
    });
    expect(cost.ratio).toBeLessThan(3);
  }, 300_000);

  it('reads no unshown card: the price module imports only class and solved tables', () => {
    const src = readFileSync(
      new URL('./HorseHoldemTournamentShortHanded.ts', import.meta.url),
      'utf8'
    );
    const imports = [...src.matchAll(/from '([^']+)'/g)].map((m) => m[1]).sort();
    expect(imports).toEqual([
      './HorseHoldemTournamentAllInCall.js',
      './HorseHoldemTournamentRaiseDefence.js',
      './HorseHoldemTournamentRaiseDefenceSolved.js',
    ]);
    expect(src).not.toMatch(/Math\.random|Date\.now|performance\.now/);
  });
});
