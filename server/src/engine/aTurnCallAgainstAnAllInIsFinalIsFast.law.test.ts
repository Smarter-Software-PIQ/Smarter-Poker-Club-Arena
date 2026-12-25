/**
 * LAW (cost) aTurnCallAgainstAnAllInIsFinalIsFast (option omahaTurnCallAgainstAnAllInIsFinal, default OFF; PLO lead-18
 * worker turn-gap 2026-12-10; named in HorseOptionCostProof). The option is one pass over the seats when the facing-bet
 * spot is built; where it acts (a turn call nobody can bet after) the final verdict skips the realization work and one
 * telemetry-only verdict names the receipt. On real PLO4/PLO5 nodes, and the same turn nodes with the bettor all in:
 *  1. total decide time ON / OFF < 3, telemetry off and on;
 *  2. worst case: no decision's ON time (best of 3) exceeds 3 x its OFF time (best of 3) + 5 ms;
 *  3. slow tail: p99 of the ON times <= 3 x p99 of the OFF times.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { measureRelativeCost } from '../testing/relativeCost.js';
import { omahaFacingBetEvSpot } from './HorseOmahaFacingBetEv.js';
import { turnPotDecide } from './HorseOmahaTurnPotPrior.test-support.js';
import { PEOPLE_TABLES_LIVE_BASE } from './HorseOmahaPeopleTables.test-support.js';

const RATIO = 3;
const BASE = Object.freeze({
  ...PEOPLE_TABLES_LIVE_BASE,
  omahaFacingBetPriorIsPeopleMeasured: false,
});
const ON = Object.freeze({ ...BASE, omahaTurnCallAgainstAnAllInIsFinal: true });
type Node = { gs: any; player: any };
const load = (f: string, every = 1): Node[] =>
  gunzipSync(readFileSync(join(__dirname, `${f}.states.ndjson.gz`)))
    .toString('utf8')
    .split('\n')
    .filter((l) => l.trim())
    .map((l) => JSON.parse(l) as Node)
    .filter(
      (n, i) =>
        i % every === 0 && ['plo4', 'plo5'].includes(String(n.gs.gameVariant ?? '').toLowerCase())
    );
const REAL: Node[] = [
  ...load('HorseOmahaBluffRollIsPriced'),
  ...load('HorseOmahaPeopleRaiseFold'),
  ...load('HorseOptionTailCost'),
  ...load('HorseOmahaFacingBetPriced', 4),
];
/** The same real turn nodes with the bettor all in (heads-up after him): the spots the option acts on. */
const ALL_IN: Node[] = REAL.flatMap((n) => {
  if (String(n.gs.stage) !== 'turn') return [];
  const s = omahaFacingBetEvSpot(n.player, n.gs);
  if (!s || s.final) return [];
  const others = (n.gs.players ?? []).filter(
    (p: any) => p.seat !== n.player.seat && !p.is_folded && !p.is_sitting_out
  );
  if (others.length !== 1) return [];
  const gs = structuredClone(n.gs);
  for (const p of gs.players)
    if (p.seat === s.bettorSeat) Object.assign(p, { stack: 0, is_all_in: true });
  return [{ gs, player: structuredClone(n.player) }];
});
const NODES = [...REAL, ...ALL_IN];
const best3 = (f: () => void): number => {
  let b = Number.POSITIVE_INFINITY;
  for (let r = 0; r < 3; r++) {
    const t = performance.now();
    f();
    b = Math.min(b, performance.now() - t);
  }
  return b;
};
const p99 = (xs: number[]): number =>
  [...xs].sort((a, b) => a - b)[Math.floor(0.99 * (xs.length - 1))];

describe('LAW aTurnCallAgainstAnAllInIsFinalIsFast', () => {
  it('measures real PLO4/PLO5 nodes and the all-in turn spots made from them', () => {
    expect(REAL.length).toBeGreaterThanOrEqual(300);
    expect(ALL_IN.length).toBeGreaterThanOrEqual(20);
  });

  for (const telemetry of [false, true])
    it(`telemetry ${telemetry ? 'on' : 'off'}: on costs under ${RATIO}x off in total`, () => {
      const cost = measureRelativeCost(
        () => {
          for (const n of NODES) turnPotDecide(n, ON, false, 1, telemetry);
        },
        () => {
          for (const n of NODES) turnPotDecide(n, BASE, false, 1, telemetry);
        },
        { warmupRounds: 1, rounds: 3 }
      );
      console.info(
        `[omahaTurnCallAgainstAnAllInIsFinal telemetry ${telemetry ? 'on' : 'off'}] ${NODES.length} decisions ratio ${cost.ratio.toFixed(2)}`
      );
      expect(cost.ratio).toBeLessThan(RATIO);
    }, 600_000);

  it('worst case and slow tail (telemetry on)', () => {
    const on: number[] = [];
    const off: number[] = [];
    const worst: string[] = [];
    NODES.forEach((n, i) => {
      const a = best3(() => turnPotDecide(n, ON, false, 1, true));
      const b = best3(() => turnPotDecide(n, BASE, false, 1, true));
      on.push(a);
      off.push(b);
      if (a > RATIO * b + 5) worst.push(`${i}: on ${a.toFixed(2)} ms off ${b.toFixed(2)} ms`);
    });
    console.info(
      `[omahaTurnCallAgainstAnAllInIsFinal] median per-decision on/off ${[...on.map((x, k) => x / Math.max(1e-9, off[k]))].sort((x, y) => x - y)[Math.floor(on.length / 2)].toFixed(2)}, p99 on ${p99(on).toFixed(2)} ms, off ${p99(off).toFixed(2)} ms`
    );
    expect(worst).toEqual([]);
    expect(p99(on)).toBeLessThanOrEqual(RATIO * p99(off));
  }, 900_000);
});
