/**
 * LAW (PLO lead-26 worker sweepH, 2026-12-25): THE MATH CORE NEVER RE-DECIDES THE VPIP FLOOR'S OWN LIMP.
 *
 * Owner, 2026-11-17: at a floored table the floor limps for a big blind and does nothing else. That limp keeps the
 * Horse's seat; it is not a poker choice, and a hand it is made with is a fold by EV. omahaMathCore is the outermost
 * owner of the decision, so with omahaMathCorePreflop on it turned those limps back into folds: on a
 * dry run of the package (development hands) 125 of the 169 preflop calls it folded were floor limps. A Horse at a floored table would
 * have folded its way under the line and lost the seat. Off the floor the core still decides.
 */
import { describe, expect, it } from 'vitest';
import type { HorseDecideOpts } from '../HorseLogic.js';
import { drainFires, enableBrainTelemetry } from '../BrainTelemetry.js';
import {
  PRODUCTION_28372C9A,
  SPOTS,
  decideAt,
  type SpotName,
  type Table,
} from '../HorseVpipFloorLimpOnly.test-support.js';

const FLOOR: HorseDecideOpts = { ...PRODUCTION_28372C9A, vpipFloorLimpOnly: true };
const CORE: HorseDecideOpts = {
  ...FLOOR,
  omahaMathCore: true,
  omahaMathCorePreflop: true,
  omahaNoCategoricalRules: true,
};
const WEAK = ['Kc9d7h5s3c', 'JcTd6h5s2c', 'Qc8d6h3s2c', 'Th8c5d3s2h'];
const under: Table = { variant: 'plo5', floor: 50, ownVpip: { hands: 30, vpip: 40 } };
const noFloor: Table = { variant: 'plo5', floor: 0 };
const at = (spot: SpotName, t: Table, hole: string, o: HorseDecideOpts) => {
  drainFires();
  const d = decideAt(SPOTS[spot], t, hole, { telemetry: true, ...o }, 7).decision;
  return { action: d.action, fires: new Set(drainFires().map((f) => f.feature)) };
};

describe('LAW: the math core keeps the limp the VPIP floor made', () => {
  it('under the line the floor limp stands with the core on; off the floor the core folds the same hand', () => {
    enableBrainTelemetry();
    let limps = 0;
    let coreFolds = 0;
    for (const spot of ['utgFirstIn', 'btnFirstIn', 'btnLimped'] as const)
      for (const hole of WEAK) {
        const floor = at(spot, under, hole, FLOOR);
        if (!floor.fires.has('vpip_floor_limp_only_limp')) continue;
        limps += 1;
        expect(floor.action, `${spot} ${hole}`).toBe('call');
        const core = at(spot, under, hole, CORE);
        expect(core.fires.has('vpip_floor_limp_only_limp'), `${spot} ${hole}`).toBe(true);
        expect(core.action, `${spot} ${hole}: the core re-decided the floor's limp`).toBe('call');
        if (at(spot, noFloor, hole, CORE).action === 'fold') coreFolds += 1;
      }
    expect(limps).toBeGreaterThanOrEqual(6);
    // the law bites: these are hands the core itself folds
    expect(coreFolds).toBeGreaterThanOrEqual(3);
  });
});
