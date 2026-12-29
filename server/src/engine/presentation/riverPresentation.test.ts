import { describe, it, expect, vi } from 'vitest';
import { createRiverPresentation } from './riverPresentation.js';
describe('the dealer owns one presentation deadline', () => {
  it('never restarts the budget across duplicate broadcasts and resyncs', () => {
    const now = vi.spyOn(Date, 'now').mockReturnValue(1700000000000);
    try {
      const river = createRiverPresentation(123);
      const pots = vi.fn(() => [
        { amount: 100, eligiblePlayers: ['a', 'b', 'c'] },
        { amount: 8, eligiblePlayers: ['b', 'c'] },
        { amount: 10, eligiblePlayers: ['b'] },
      ]);
      river.observe(3, pots);
      river.observe(4, pots);
      river.observe(4, pots);
      expect(river.fields(123, 4)).toEqual({
        river_claimants: [
          ['a', 'b', 'c'],
          ['b', 'c'],
        ],
      });
      river.observe(5, pots);
      now.mockReturnValue(1700000009500);
      for (let i = 0; i < 2000; i++) river.observe(5, pots);
      expect(river.fields(123, 5)).toEqual({
        river_claimants: [
          ['a', 'b', 'c'],
          ['b', 'c'],
        ],
        river_deadline_ms: 1700000003000,
      });
      expect(river.fields(124, 5)).toEqual({});
      expect(pots).toHaveBeenCalledTimes(1);
    } finally {
      now.mockRestore();
    }
  });
  it('keeps recovery and an unavailable pot projection independent of settlement', () => {
    const river = createRiverPresentation(124);
    river.observe(5, () => []);
    expect(river.fields(124, 5)).toEqual({ river_deadline_ms: 0 });
    const fresh = createRiverPresentation(125);
    fresh.observe(4, () => {
      throw Error('unavailable');
    });
    expect(fresh.fields(125, 4)).toEqual({});
  });
});
