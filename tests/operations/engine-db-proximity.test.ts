/**
 * The host-move pre-check's arithmetic (scripts/ops/engine-db-proximity-lib.mjs,
 * runbook docs/ops/engine-db-proximity-runbook.md). Numbers are the ones
 * measured on 2026-12-17: Ashburn engine 95 ms REST p50, Hetzner Hillsboro
 * about 15-20 ms, Nuremberg Backup 210 ms.
 */
import { describe, expect, it } from 'vitest';
import {
  boundaryModel,
  parseProbe,
  percentile,
  summarize,
  THRESHOLDS,
  verdict,
} from '../../scripts/ops/engine-db-proximity-lib.mjs';

const probe = (restMs: number[], status = 200, pooler: number[] = [6, 6, 7]) =>
  JSON.stringify({
    region: 'us-west',
    availabilityZone: 'hil-dc1',
    cfColo: 'PDX',
    poolerTcp: { 'aws-0-us-west-2.pooler.supabase.com': pooler },
    rest: restMs.map((ms) => ({ ms, status })),
    errors: [],
  });

describe('engine-db proximity pre-check', () => {
  it('percentiles interpolate and ignore non-numbers', () => {
    expect(percentile([1, 2, 3, 4, 5], 50)).toBe(3);
    expect(percentile([10, Number.NaN, 20], 50)).toBe(15);
    expect(percentile([], 50)).toBeNull();
    expect(summarize([5, 1, 3]).p50).toBe(3);
  });

  it('counts only answers that came from the region, never an edge 401', () => {
    const edge = parseProbe(probe([9, 10, 11], 401));
    expect(edge.ok).toBe(false);
    expect(edge.restNonRegional).toBe(3);
    const regional = parseProbe(probe([15, 16, 18]));
    expect(regional.ok).toBe(true);
    expect(regional.restWarm.p50).toBe(16);
    expect(parseProbe('not json').ok).toBe(false);
  });

  it('says GO for a Hillsboro-like host and NO-GO for a far one', () => {
    const baseline = parseProbe(probe([94, 95, 96], 200, [78, 79, 80]));
    const near = parseProbe(probe([15, 17, 19]));
    const far = parseProbe(probe([200, 210, 220], 200, [167, 168, 170]));
    const go = verdict({
      baseline,
      candidate: near,
      playerRtt: { baselineP50: 43, candidateP50: 70 },
    });
    expect(go.go).toBe(true);
    expect(go.savedMsPerRoundTrip).toBe(78);
    const noGo = verdict({ baseline, candidate: far, playerRtt: null });
    expect(noGo.go).toBe(false);
    expect(noGo.reasons.join(' ')).toMatch(/REST p50/);
    const playersHurt = verdict({
      baseline,
      candidate: near,
      playerRtt: { baselineP50: 20, candidateP50: 20 + THRESHOLDS.maxPlayerRttIncreaseMs + 1 },
    });
    expect(playersHurt.go).toBe(false);
    expect(verdict({ baseline, candidate: { ok: false }, playerRtt: null }).measured).toBe(false);
  });

  it('turns /health phase data into round trips and saved milliseconds', () => {
    const health = {
      eventDbBulkhead: { transitFloorMs: 100 },
      nextHandGap: {
        restMs: 1500,
        byMode: {
          tournament: {
            samples: 244,
            p50Ms: 1500,
            phaseP50Ms: {
              load_next_hand_inputs: 130,
              dealing: 280,
              allocate_hand_number: 13,
              load_seats: 1,
              await_post_hand_tasks: 1000,
            },
          },
        },
      },
    };
    const m = boundaryModel(health, 78);
    expect(m.ok).toBe(true);
    const t = m.modes.tournament;
    expect(t.preDealRoundTrips).toBe(4.1); // 1.3 + 2.8; the 13 ms and 1 ms phases are in-memory
    expect(t.preDealP50Ms).toBe(424);
    expect(t.preDealProjectedMs).toBe(424 - Math.round(1.3 * 78) - Math.round(2.8 * 78));
    expect(t.postHandRoundTrips).toBe(10);
    expect(t.postHandProjectedMs).toBe(1000 - 780);
    expect(boundaryModel({}, 78).ok).toBe(false);
  });
});
