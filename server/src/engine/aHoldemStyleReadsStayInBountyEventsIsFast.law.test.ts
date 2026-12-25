/**
 * LAW: KEEPING THE STYLE READ IN A BOUNTY EVENT IS BOUNDED IN COST (holdemStyleReadsStayInBountyEvents; PLO lead-17
 * worker nlh-phase2, 2026-12-10). The option adds one scan of the seats per gated style consumer; the reads it keeps
 * are the ones every regular event already runs. Measured on bounty-event decisions where it keeps a read (receipt
 * holdem_style_read_kept_in_bounty_seen), the engine's own decide, on against off, telemetry off and on, with
 * src/testing/relativeCost.ts: on costs at most RATIO times off.
 */
import { describe, expect, it } from 'vitest';
import { measureRelativeCost } from '../testing/relativeCost.js';
import { HERO, VILLAIN, decide, type Spot } from './HorseOpponentStyle.contexts.test-support.js';
import { FX, ON, installFixture, spotOf } from './HorseOpponentStyle.fixtures.test-support.js';

const RATIO = 1.5;
const OPTION = 'holdemStyleReadsStayInBountyEvents';
const MIN_APPLICABLE = 4;
const STYLE = { ...ON, styleValueExtraction: true };

function bountySpot(f: (typeof FX)[number]): Spot {
  const spot = spotOf({ ...f, format: 'tournament' });
  (spot.gs as Record<string, unknown>).tournament = {
    entrants: 100,
    playersLeft: 40,
    spotsPaid: 15,
    inMoney: true,
    nearBubble: false,
    bountyFactor: 0.3,
    meanBountyCents: 100,
    bountyByUser: { [VILLAIN]: 100, [HERO]: 100 },
    bountyPoolCents: 5000,
  };
  return spot;
}

describe('LAW: keeping the style read in a bounty event is bounded in cost where it applies', () => {
  const applicable = FX.filter((f) => {
    const tf = { ...f, format: 'tournament' as const };
    installFixture(tf);
    return (
      (decide(bountySpot(f), { ...STYLE, [OPTION]: true }).fires
        .holdem_style_read_kept_in_bounty_seen ?? 0) > 0
    );
  });

  it('the measured states are ones the option actually keeps a read in', () => {
    expect(applicable.length).toBeGreaterThanOrEqual(MIN_APPLICABLE);
  });

  for (const telemetry of [false, true])
    it(`kept style read, telemetry ${telemetry ? 'on' : 'off'}: on costs a bounded multiple of off`, () => {
      const pass = (opts: Record<string, unknown>) => {
        for (const f of applicable) {
          installFixture({ ...f, format: 'tournament' });
          decide(bountySpot(f), { ...opts, telemetry });
        }
      };
      const cost = measureRelativeCost(
        () => pass({ ...STYLE, [OPTION]: true }),
        () => pass(STYLE),
        { warmupRounds: 1, rounds: 5 }
      );
      console.info(
        `[style read kept in bounty, telemetry ${telemetry ? 'on' : 'off'}] ${applicable.length} decisions: on ${(cost.subjectMs / applicable.length).toFixed(2)} ms, off ${(cost.referenceMs / applicable.length).toFixed(2)} ms per decision, ratio ${cost.ratio.toFixed(2)} (limit ${RATIO})`
      );
      expect(cost.ratio).toBeLessThan(RATIO);
    }, 300_000);
});
