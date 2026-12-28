import { describe, expect, it } from 'vitest';
import { proveMissionResetReplay } from '../e2e/support/missionResetReplay';

describe('Daily Missions reset receipts on a shared queue', () => {
  const receipt = { id: 'player-cycle' };
  function verify(counts: number[], reads: { id: string }[][]) {
    return proveMissionResetReplay(
      async () => counts.shift()!,
      async () => reads.shift()!,
      5000
    );
  }

  it('counts the player once even when other players join either batch', async () => {
    await expect(verify([2, 1], [[receipt], [receipt]])).resolves.toEqual(receipt);
    await expect(verify([0, 0], [[receipt], [receipt]])).resolves.toEqual(receipt);
  });

  it('fails on missing, duplicated or replaced receipts even for ideal global counts', async () => {
    for (const reads of [
      [[], [receipt]],
      [[receipt], []],
      [[receipt], [receipt, receipt]],
      [[receipt], [{ id: 'replacement' }]],
    ]) {
      await expect(verify([1, 0], reads)).rejects.toThrow(/receipt/);
    }
  });

  it('requires a bounded integer count from both calls', async () => {
    for (const counts of [
      [NaN, 0],
      [-1, 0],
      [1, 5001],
      [1, 0.5],
    ]) {
      await expect(verify(counts, [[receipt], [receipt]])).rejects.toThrow(/batch count/);
    }
  });
});
