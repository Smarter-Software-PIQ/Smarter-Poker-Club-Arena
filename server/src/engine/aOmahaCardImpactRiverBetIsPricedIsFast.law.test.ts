/**
 * LAW: omahaCardImpactRiverBetIsPriced IS BOUNDED IN COST WHERE IT APPLIES (lead-20 cardimpact20, 2026-12-13).
 *
 * The option adds one candidate (the engine's own river bet, already priced by card impact) to the comparison card
 * impact makes; it computes nothing new. Measured on PLO5 cash river and turn decisions with nothing to call through
 * HorseLogic.decide, with omahaCardImpact on, option on against off, telemetry off and on, using paired rounds via
 * src/testing/relativeCost.ts (never raw wall-clock assertions): on costs at most RATIO (4) times off.
 */
import { afterEach, describe, expect, it } from 'vitest';
import type { Card, CardRank, CardSuit } from '../types.js';
import { measureRelativeCost } from '../testing/relativeCost.js';
import {
  disarmBrainTelemetryForTest,
  drainFires,
  enableBrainTelemetry,
  withDecisionFireScope,
} from './BrainTelemetry.js';
import { seedFastRandom } from './HorseEval.js';
import { HorseLogic } from './HorseLogic.js';
import { HorseMind } from './HorseMind.js';
import { omahaCardImpactResetCache } from './HorseOmahaCardImpact.js';
import { replayProfiles, stateAt, type ComplaintFixture } from './HorseComplaintReplay.js';
import { harnessStreamSeed } from './harnessStreamSeed.js';
import ACES from './horseComplaints/plo5-aces-up-leads-the-board-pairing-river-into-a-two-street-caller.fixture.json';
import STRAIGHT from './horseComplaints/plo5-straight-barrels-the-board-pairing-turn-then-folds-the-river.fixture.json';

const RATIO = 4;
const SUIT: Record<string, CardSuit> = { c: 'clubs', d: 'diamonds', h: 'hearts', s: 'spades' };
const cards = (spec: string): Card[] =>
  (spec.match(/../g) ?? []).map((x) => ({ rank: x[0] as CardRank, suit: SUIT[x[1]] }));
const LIVE = replayProfiles('cash').find((p) => p.live)!;
const FIXED_TIME_MS = Date.UTC(2026, 11, 13, 12, 0, 0);

function buildCases() {
  const out: Array<{ key: string; st: ReturnType<typeof stateAt> }> = [];
  const holes = ['6d5d4c3s2s', '8s8d7c6c5h', 'KdKc9s8c3d', 'JsTs9d8c7h'];
  const boards = ['QdJh5c5s9d', 'Th9h4c2s8h', 'Th9h4c2s3s'];
  for (const [name, fx] of [
    ['aces', ACES],
    ['straight', STRAIGHT],
  ] as const)
    for (const h of holes)
      for (const b of boards)
        for (const [ord, board] of [
          [18, b],
          [16, b.slice(0, 8)],
        ] as const) {
          const f = JSON.parse(JSON.stringify(fx)) as ComplaintFixture;
          f.hole['5'] = cards(h);
          const n = f.actions.find((a) => a.ord === ord)!;
          n.publicNode!.boards = [board];
          try {
            out.push({ key: `${name}-${h}-${board}`, st: stateAt(f, n) });
          } catch {
            /* a node the fixture cannot build */
          }
        }
  return out;
}

afterEach(() => {
  drainFires();
  disarmBrainTelemetryForTest();
  HorseMind.reset();
  omahaCardImpactResetCache();
});

describe('LAW: omahaCardImpactRiverBetIsPriced is fast where it applies (ratio <= 4)', () => {
  const cases = buildCases();
  const runBatch = (on: boolean, telemetry: boolean) => {
    if (telemetry) enableBrainTelemetry();
    else disarmBrainTelemetryForTest();
    let count = 0;
    for (let i = 0; i < cases.length; i++) {
      const c = cases[i]!;
      seedFastRandom(harnessStreamSeed(c.key, i));
      omahaCardImpactResetCache();
      const exec = () =>
        HorseLogic.decide(c.st.hero, c.st.gs, LIVE.style, LIVE.mods, {
          mind: false,
          telemetry,
          decisionTimeMs: FIXED_TIME_MS,
          omahaCardImpact: true,
          omahaCardImpactRiverBetIsPriced: on,
        });
      if (telemetry) withDecisionFireScope(exec);
      else exec();
      count++;
    }
    return count;
  };

  it('has cases', () => {
    expect(cases.length).toBeGreaterThan(20);
  });

  it('telemetry off: ON costs at most 4x OFF on PLO5 turn and river spots', () => {
    const res = measureRelativeCost(
      () => runBatch(false, false),
      () => runBatch(true, false),
      { rounds: 5 }
    );
    expect(res.ratio).toBeLessThanOrEqual(RATIO);
  });

  it('telemetry on: ON costs at most 4x OFF on PLO5 turn and river spots', () => {
    const res = measureRelativeCost(
      () => runBatch(false, true),
      () => runBatch(true, true),
      { rounds: 5 }
    );
    expect(res.ratio).toBeLessThanOrEqual(RATIO);
  });
});
