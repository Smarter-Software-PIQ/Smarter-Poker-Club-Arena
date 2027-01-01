import { describe, expect, it } from 'vitest';
import { KnockoutWaits } from './knockoutWaits.js';

/*
 * LAW: EVERY WAITING KNOCKOUT COUNTS FROM ITS OWN START (freeze rehearsal, 2027-01-01).
 * One clock for the whole field let progress for one player hide another who was stuck.
 */
describe('a waiting knockout counts from its own start', () => {
  it('progress for one player never hides another', () => {
    const waits = new KnockoutWaits();
    waits.observe(['stuck', 'a'], 1_000);
    waits.gotNoAnswer('stuck', 9_000);
    for (let i = 0; i < 20; i++) {
      waits.observe(['stuck', `b${i}`], 10_000 + i * 10_000);
      waits.resolved(`b${i}`);
      waits.gotNoAnswer('stuck', 15_000 + i * 10_000);
    }
    expect(waits.oldestMs(241_000)).toBe(240_000);
    expect(waits.unansweredMs(249_000)).toBe(240_000);
    expect(waits.ids()).toEqual(['stuck']);
  });

  it('a refusal is an answer: the alert still counts it, the watchdog does not', () => {
    const waits = new KnockoutWaits();
    waits.observe(['refused'], 1_000);
    waits.gotNoAnswer('refused', 2_000);
    waits.refused('refused');
    expect(waits.unansweredMs(301_000)).toBe(0);
    expect(waits.oldestMs(301_000)).toBe(300_000);
  });

  it('an open rebuy window is not a wait', () => {
    const waits = new KnockoutWaits();
    waits.observe(['deciding'], 1_000);
    waits.stillDeciding('deciding', 31_000);
    expect(waits.oldestMs(61_000)).toBe(30_000);
  });

  it('a player gone from the roster is over, and a later bust starts again', () => {
    const waits = new KnockoutWaits();
    waits.observe(['a', 'b'], 1_000);
    waits.observe(['b'], 50_000);
    waits.observe(['a', 'b'], 90_000);
    waits.resolved('b');
    expect(waits.oldestMs(100_000)).toBe(10_000);
    waits.clear();
    expect(waits.oldestMs(100_000)).toBe(0);
    expect(waits.unansweredMs(100_000)).toBe(0);
  });
});
