/**
 * LAW: THE SHORT-HANDED BLINDS ARE PRICED (holdemTournamentShortHandedBlindsArePriced, default OFF; 2026-12-10 PLO
 * lead-17 worker nlh-hu; HorseHoldemTournamentShortHanded.ts, wired in HorseHoldemTournamentRaiseDefenceWiring.ts).
 *
 * The defect at its source: the heads-up big blind facing a raise is answered by HorsePreflop's short-stack node, a
 * jam over a fixed strength bar or a fold, with no call branch and no price (off: 85% folded at 12bb or less on
 * 211 real nodes, Dec 6-9); the three-handed small blind first in is answered by the open chart's one three-handed
 * width at every depth (44% folded at 12-20bb, 208 nodes). With the option on the answer at those nodes is the fold,
 * call or jam of highest chip value (the pay-jump factor weighting losses where it is live) against the opener's
 * measured width and his best-response call of the jam. Every decision here goes through HorseLogic.decide with the
 * production switch snapshot and the base persona (HorseHoldemTournamentRaiseDefence.spots.ts), one combo per class
 * weighted by its combos.
 */
// The production switch snapshot is read through productionDecideOpts, where no scanner sees it: a change to it runs this test.
// @reads-docs: docs/horse-option-switch-state.json
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { HorseLogic, type HorseGameStateV2 } from './HorseLogic.js';
import { HorseMind } from './HorseMind.js';
import { seedFastRandom } from './HorseEval.js';
import { withFrozenDecisionClock } from './testing/frozenDecisionClock.js';
import { seedHorseBetSizeRandom } from './horsePublicBetSize.js';
import { seedHorseTimingRandom } from './horsePublicActionTime.js';
import { drainFires, enableBrainTelemetry } from './BrainTelemetry.js';
import { HOLDEM_CLASSES, holdemClassComboCount } from './HorseHoldemTournamentAllInCall.js';
import { classVsClassEquity } from './HorseHoldemTournamentRaiseDefence.js';
import { holdemRaiseDefenceOfLastDecision } from './HorseHoldemTournamentRaiseDefenceWiring.js';
import {
  HU_OPEN_RAISE_SHARE,
  huOpenRaiseShare,
  ownRecordRatio,
  priceShortHanded,
  type ShortHandedSpot,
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

const OPT = 'holdemTournamentShortHandedBlindsArePriced';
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
afterEach(() => HorseMind.reset());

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
function run(spec: RaiseDefenceSpotSpec, extra: Record<string, unknown>, mode?: 'cash'): Run {
  const { gs, player } = buildRaiseDefenceSpot(spec);
  if (mode === 'cash') {
    gs.gameMode = 'cash' as never;
    delete (gs as { tournament?: unknown }).tournament;
  }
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
/** Heads-up: seat 1 the dealer and small blind raises to `open` big blinds; seat 2 the big blind decides. */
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
/** Three dealt: seat 1 the button folds; seat 2 the small blind decides first in; seat 3 the big blind. */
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

describe('holdemTournamentShortHandedBlindsArePriced', () => {
  it('is registered dark: release default OFF', () => {
    expect(OPTION_SWITCH_RELEASE_DEFAULT_OFF).toContain(OPT);
  });

  it('off (absent or false) decides exactly as before in every state of the neighbouring options', () => {
    const states: Record<string, unknown>[] = [{}, BASE, { [HU]: true }, { ...BASE, [HU]: true }];
    const spots = [
      ...[8, 15, 40].flatMap((d) => SAMPLE.map((c) => huSpot(d, 2, comboOf(c)))),
      ...[10, 18, 30].flatMap((d) => SAMPLE.map((c) => sb3Spot(d, comboOf(c)))),
    ];
    for (const st of states)
      for (const sp of spots) {
        const a = run(sp, st);
        const b = run(sp, { ...st, [OPT]: false });
        expect([b.action, b.amount]).toEqual([a.action, a.amount]);
        expect(a.fires.filter((f) => f.startsWith('holdem_tournament_short_handed'))).toEqual([]);
      }
  });

  it('the source: off, the heads-up big blind at 10bb is jam-or-fold (no call branch); on, it calls and folds near the price', () => {
    const off = shares((c) => huSpot(10, 2, c), BASE).out;
    expect(off.fold).toBeGreaterThan(0.6);
    const on = shares((c) => huSpot(10, 2, c), { ...BASE, [OPT]: true }).out;
    expect(on.fold).toBeGreaterThan(0.1);
    expect(on.fold).toBeLessThan(0.35);
    expect(on.call).toBeGreaterThan(0.25);
  });

  it('the three-handed small blind first in at 15bb: only folds change, to the jam; the fold share falls toward chip Nash', () => {
    const off = shares((c) => sb3Spot(15, c), BASE);
    const on = shares((c) => sb3Spot(15, c), { ...BASE, [OPT]: true });
    off.per.forEach((s, i) => {
      if (s !== 'fold') expect(on.per[i], HOLDEM_CLASSES[i]).toBe(s);
      else expect(['fold', 'all_in']).toContain(on.per[i]);
    });
    expect(on.out.fold).toBeLessThan(off.out.fold);
    expect(on.out.fold).toBeGreaterThan(0.25);
    expect(on.out.fold).toBeLessThan(0.55);
  });

  it('sits after the raise-defence options: inside the heads-up option the anchored price owns the node', () => {
    const r = run(huSpot(15, 2, comboOf('K9o')), { ...BASE, [HU]: true, [OPT]: true });
    expect(holdemRaiseDefenceOfLastDecision()?.kind).toBe('hu_bb');
    expect(r.fires.filter((f) => f.startsWith('holdem_tournament_short_handed'))).toEqual([]);
    run(huSpot(40, 2, comboOf('K9o')), { ...BASE, [HU]: true, [OPT]: true });
    expect(holdemRaiseDefenceOfLastDecision()?.kind).toBe('short_handed_hu_bb');
  });

  it('out of scope it changes nothing: cash, three dealt big blind facing a raise', () => {
    for (const c of SAMPLE) {
      const a = run(huSpot(15, 2, comboOf(c)), BASE, 'cash');
      const b = run(huSpot(15, 2, comboOf(c)), { ...BASE, [OPT]: true }, 'cash');
      expect([b.action, b.amount]).toEqual([a.action, a.amount]);
      const spec: RaiseDefenceSpotSpec = {
        ...sb3Spot(15, comboOf(c)),
        hero: 3,
        preflop: [[1, 'fold', 0] as Act, [2, 'raise', 2 * BB] as Act],
      };
      const x = run(spec, BASE);
      const y = run(spec, { ...BASE, [OPT]: true });
      expect([y.action, y.amount]).toEqual([x.action, x.amount]);
    }
  });

  const spot = (o: Partial<ShortHandedSpot>): ShortHandedSpot => ({
    node: 'hu_bb',
    hero: 0,
    pot: 3,
    toCall: 1,
    heroAdds: 14,
    oppAdds: 13,
    sprAfterCall: 13 / 4,
    openWidth: 0.5,
    foldRatio: null,
    bubbleFactor: 1,
    canCall: true,
    canJam: true,
    ...o,
  });
  const foldShare = (o: Partial<ShortHandedSpot>) => {
    let f = 0;
    let n = 0;
    HOLDEM_CLASSES.forEach((cls, h) => {
      const v = priceShortHanded(spot({ ...o, hero: h }))!;
      const w = holdemClassComboCount(cls);
      if (v.action === 'fold') f += w;
      n += w;
    });
    return f / n;
  };
  const jamShare = (o: Partial<ShortHandedSpot>) => {
    let f = 0;
    let n = 0;
    HOLDEM_CLASSES.forEach((cls, h) => {
      const v = priceShortHanded(spot({ ...o, hero: h }))!;
      const w = holdemClassComboCount(cls);
      if (v.action === 'jam') f += w;
      n += w;
    });
    return f / n;
  };

  it('price direction: a wider opener is defended wider; a live pay jump jams and calls no wider; an over-folder is jammed no less', () => {
    expect(foldShare({ openWidth: 0.9 })).toBeLessThanOrEqual(foldShare({ openWidth: 0.3 }));
    expect(foldShare({ bubbleFactor: 1.6 })).toBeGreaterThanOrEqual(foldShare({ bubbleFactor: 1 }));
    expect(jamShare({ foldRatio: 1.4 })).toBeGreaterThanOrEqual(jamShare({ foldRatio: null }));
    expect(
      jamShare({ node: 'sb3', canCall: false, toCall: 0.5, pot: 1.5, heroAdds: 9.5, oppAdds: 9 })
    ).toBeGreaterThan(
      jamShare({ node: 'sb3', canCall: false, toCall: 0.5, pot: 1.5, heroAdds: 29.5, oppAdds: 29 })
    );
  });

  it('the jam is priced against a call that is right against it: the three-handed jam range is near chip Nash', () => {
    // Small blind against big blind, no ante: chip Nash jams about 58% at 10bb and about 41% at 20bb.
    const at = (d: number) =>
      jamShare({
        node: 'sb3',
        canCall: false,
        toCall: 0.5,
        pot: 1.5,
        heroAdds: d - 0.5,
        oppAdds: d - 1,
      });
    expect(at(10)).toBeGreaterThan(0.45);
    expect(at(10)).toBeLessThan(0.75);
    expect(at(20)).toBeGreaterThan(0.3);
    expect(at(20)).toBeLessThan(0.55);
  });

  // The crossing of a discrete game is a mix: his pure best response to the jam set at the crossing sits within one
  // step of the call the price used (0.1 of his range; a price that mis-reads his call is off by 0.3 to 0.6).
  it("his call is his best response to the Horse's own jam range (checked from the class table, independently)", () => {
    for (const d of [8, 12, 20]) {
      const o = {
        node: 'sb3' as const,
        canCall: false,
        toCall: 0.5,
        pot: 1.5,
        heroAdds: d - 0.5,
        oppAdds: d - 1,
      };
      const jam: number[] = [];
      let fold = 0;
      HOLDEM_CLASSES.forEach((_, h) => {
        const v = priceShortHanded(spot({ ...o, hero: h }))!;
        if (v.action === 'jam') jam.push(h);
        fold = v.oppFold;
      });
      const price = (d - 1) / (1.5 + (d - 0.5) + (d - 1));
      let call = 0;
      let all = 0;
      HOLDEM_CLASSES.forEach((cls, v) => {
        let num = 0;
        let den = 0;
        for (const h of jam) {
          const w = holdemClassComboCount(HOLDEM_CLASSES[h]);
          num += w * classVsClassEquity(v, h);
          den += w;
        }
        const w = holdemClassComboCount(cls);
        if (num / den >= price) call += w;
        all += w;
      });
      expect(
        Math.abs(1 - fold - call / all),
        `${d}bb: his call ${(1 - fold).toFixed(3)} vs best response ${(call / all).toFixed(3)}`
      ).toBeLessThan(0.1);
    }
  });

  it('is deterministic and the spot memo never leaks between spots', () => {
    const a = priceShortHanded(spot({ hero: 40 }));
    const b = priceShortHanded(spot({ hero: 40, openWidth: 0.9 }));
    const c = priceShortHanded(spot({ hero: 40 }));
    expect(c).toEqual(a);
    expect(b?.openWidth).toBe(0.9);
  });

  it('own record moves the model only past two standard errors', () => {
    expect(ownRecordRatio({ mean: 0.5, n: 5 }, 0.4)).toBeNull();
    expect(ownRecordRatio({ mean: 0.42, n: 40 }, 0.4)).toBeNull();
    expect(ownRecordRatio({ mean: 0.7, n: 40 }, 0.4)).toBeCloseTo(1.75, 6);
  });

  it('the measured width table counts each player once and no player dominates a cell', () => {
    for (const [, share, n, players, top] of HU_OPEN_RAISE_SHARE) {
      expect(share).toBeGreaterThan(0);
      expect(share).toBeLessThanOrEqual(1);
      expect(n).toBeGreaterThanOrEqual(300);
      expect(players).toBeGreaterThanOrEqual(50);
      expect(top).toBeLessThanOrEqual(0.3);
    }
    expect(huOpenRaiseShare(12)).toBeGreaterThan(huOpenRaiseShare(8));
  });

  it('costs under three times the same decisions without it (src/testing/relativeCost.ts)', () => {
    const specs = [
      ...[8, 15, 30, 50].flatMap((d) => SAMPLE.map((c) => huSpot(d, 2.2, comboOf(c)))),
      ...[12, 18, 30].flatMap((d) => SAMPLE.map((c) => sb3Spot(d, comboOf(c)))),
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

  it('reads no unshown card: the price module imports only class tables', () => {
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
