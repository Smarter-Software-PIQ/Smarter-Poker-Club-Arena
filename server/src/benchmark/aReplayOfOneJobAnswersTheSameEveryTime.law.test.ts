/**
 * LAW: A REPLAY OF ONE JOB ANSWERS THE SAME EVERY TIME (2026-12-25, PLO lead-26 worker identity44).
 * The grade replay seeded the strategy stream and not the bet-size stream (horsePublicBetSize), which the operating
 * system seeds at load. Two replays of one job differed on 410 of 6,284 nodes, all in the arm omahaBetSizeByPublicState:
 * its grade could be run again until it passed. (1) Every harness decision that seeds the strategy stream by node seeds
 * the size stream too. (2) The same nodes replayed twice, with the size stream moved in between, give the same sizes;
 * and the option really draws from it.
 */
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { replayAt, replayProfiles, type stateAt } from '../engine/HorseComplaintReplay.js';
import { loadSeededEstimateNodes } from '../engine/HorseEstimatesAreSeededPerNode.test-support.js';
import { seedHorseBetSizeRandom } from '../engine/horsePublicBetSize.js';

const SRC = fileURLToPath(new URL('../', import.meta.url));

describe('LAW: a replay of one job answers the same every time', () => {
  it('whoever seeds the strategy stream by node seeds the size stream in the same place', () => {
    const files = (readdirSync(SRC, { recursive: true }) as string[]).filter(
      (f) => f.endsWith('.ts') && !/\.test\.|test-support/.test(f)
    );
    const seeding = files.filter((f) =>
      /=\s*harnessStreamSeedFor\(|\(harnessStreamSeedFor\(/.test(readFileSync(join(SRC, f), 'utf8'))
    );
    expect(seeding.sort()).toEqual([
      'benchmark/ReplayOpponentMemory.ts',
      'engine/HorseComplaintReplay.ts',
    ]);
    for (const f of seeding)
      expect(readFileSync(join(SRC, f), 'utf8'), f).toMatch(
        /seedFastRandom\(stream\);[\s\S]{0,400}seedHorseBetSizeRandom\(\(stream \^/
      );
  });

  it('the same nodes twice give the same sizes, wherever the size stream stood', () => {
    const nodes = loadSeededEstimateNodes()
      .filter((n) => (n.gv === 'plo4' || n.gv === 'plo5') && n.mode === 'cash')
      .slice(0, 80);
    const profile = replayProfiles('cash')[0]!;
    const sizes = (start: number): string => {
      seedHorseBetSizeRandom(start);
      return JSON.stringify(
        nodes.map((n) => {
          const st = {
            hero: n.player,
            gs: n.gs,
            pn: { toCall: n.gs.toCall, currentBet: n.gs.currentBet, bigBlind: n.gs.bigBlind },
          } as unknown as ReturnType<typeof stateAt>;
          return replayAt(st, profile, [1, 7, 42], { omahaBetSizeByPublicState: true }).sizesBb;
        })
      );
    };
    const once = sizes(1);
    expect(once).toMatch(/\d/);
    expect(sizes(987654321)).toBe(once);
  }, 120_000);
});
