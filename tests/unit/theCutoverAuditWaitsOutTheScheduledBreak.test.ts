import { describe, expect, it } from 'vitest';
import {
  evaluateLiveHealth,
  readHealthAfterScheduledBreak,
  SCHEDULED_BREAK_WAIT_MS,
} from '../../scripts/ops/post-cutover-audit-lib.mjs';

// 2026-12-27 00:59 CST: the 01:00 keep-serving audit read the engine's own scheduled last hand as a fault.
function clock() {
  let t = 1_000_000;
  return { now: () => t, sleep: async (ms: number) => void (t += ms) };
}
const health = (phase: string) => ({ status: 200, body: { maintenance: { phase } } });

describe('the post-cutover audit waits out the scheduled break', () => {
  it('re-reads until the scheduled last hand and countdown end, then judges idle', async () => {
    const c = clock();
    const seq = ['last_hand', 'last_hand', 'counting_down', 'idle'];
    let reads = 0;
    const res = await readHealthAfterScheduledBreak(
      { ...c, fetchHealth: async () => health(seq[Math.min(reads++, seq.length - 1)]) },
      'u'
    );
    expect(res.body.maintenance.phase).toBe('idle');
    expect(reads).toBe(4);
    expect(
      evaluateLiveHealth(res.body).failures.some((f: string) => f.includes('maintenance.phase'))
    ).toBe(false);
  });

  it('reads once when the engine is already idle', async () => {
    let reads = 0;
    await readHealthAfterScheduledBreak(
      { ...clock(), fetchHealth: async () => (reads++, health('idle')) },
      'u'
    );
    expect(reads).toBe(1);
  });

  it('still fails a break that does not end within the bound', async () => {
    const c = clock();
    const start = c.now();
    const res = await readHealthAfterScheduledBreak(
      { ...c, fetchHealth: async () => health('last_hand') },
      'u'
    );
    expect(c.now() - start).toBeLessThanOrEqual(SCHEDULED_BREAK_WAIT_MS);
    expect(c.now() - start).toBeGreaterThanOrEqual(SCHEDULED_BREAK_WAIT_MS);
    expect(evaluateLiveHealth(res.body).failures).toContain(
      'maintenance.phase=last_hand (expected idle)'
    );
  });

  it('never waits on an unknown phase or a failed response', async () => {
    let reads = 0;
    await readHealthAfterScheduledBreak(
      { ...clock(), fetchHealth: async () => (reads++, health('frozen_forever')) },
      'u'
    );
    await readHealthAfterScheduledBreak(
      {
        ...clock(),
        fetchHealth: async () => (
          reads++,
          { status: 503, body: { maintenance: { phase: 'last_hand' } } }
        ),
      },
      'u'
    );
    expect(reads).toBe(2);
  });
});
