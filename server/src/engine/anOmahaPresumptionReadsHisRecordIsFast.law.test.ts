/**
 * LAW: THE PRESUMPTION ON HIS RECORD IS BOUNDED IN COST WHERE IT APPLIES (PLO lead-16 stackoff 2026-12-08,
 * omahaPresumptionReadsHisRecord). Where the Omaha presumption would apply it reads one packet entry, three worker
 * counter rows and one Beta tail. Measured on real PLO flop decisions of the re-raised flop fixture where it applies
 * (receipt omaha_presumption_measured_withheld or _kept), the engine's own decide, on against off, telemetry off and
 * on, with src/testing/relativeCost.ts: on costs at most RATIO times off.
 */
import { describe, expect, it } from 'vitest';
import { measureRelativeCost } from '../testing/relativeCost.js';
import { flopCapDecide } from './HorseOmahaFlopPressureCap.test-support.js';
import { loadReraisedFlopFoldNodes } from './HorseOmahaReraisedFlopFold.test-support.js';

const RATIO = 1.5;
const OPTION = 'omahaPresumptionReadsHisRecord';
// the fixture holds 6 such decisions (2026-12-08)
const MIN_APPLICABLE = 5;

describe('LAW: the presumption on his record is bounded in cost where it applies', () => {
  const applicable = loadReraisedFlopFoldNodes().filter((n) => {
    const f = flopCapDecide(n.player, n.gs, { ...n.opts, [OPTION]: true }).fired;
    return f.has('omaha_presumption_measured_withheld') || f.has('omaha_presumption_measured_kept');
  });

  it('the measured states are ones the option actually reads', () => {
    expect(applicable.length).toBeGreaterThanOrEqual(MIN_APPLICABLE);
  });

  for (const telemetry of [false, true])
    it(`presumed opponent read, telemetry ${telemetry ? 'on' : 'off'}: on costs a bounded multiple of off`, () => {
      const cost = measureRelativeCost(
        () => {
          for (const n of applicable)
            flopCapDecide(n.player, n.gs, { ...n.opts, [OPTION]: true }, 1, telemetry);
        },
        () => {
          for (const n of applicable) flopCapDecide(n.player, n.gs, { ...n.opts }, 1, telemetry);
        },
        { warmupRounds: 1, rounds: 5 }
      );
      console.info(
        `[presumption on his record telemetry ${telemetry ? 'on' : 'off'}] ${applicable.length} decisions: on ${(cost.subjectMs / applicable.length).toFixed(2)} ms, off ${(cost.referenceMs / applicable.length).toFixed(2)} ms per decision, ratio ${cost.ratio.toFixed(2)} (limit ${RATIO})`
      );
      expect(cost.ratio).toBeLessThan(RATIO);
    }, 300_000);
});
