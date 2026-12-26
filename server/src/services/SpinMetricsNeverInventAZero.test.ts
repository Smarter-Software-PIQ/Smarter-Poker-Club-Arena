import { describe, expect, it, vi } from 'vitest';

const db = vi.hoisted(() => ({ rpc: vi.fn() }));
vi.mock('./supabase.js', () => ({ supabase: { rpc: db.rpc } }));
vi.mock('./errorReporter.js', () => ({ reportError: vi.fn() }));

import { SpinMetrics } from './SpinMetrics.js';

/** The collector's own gauges; counters this process keeps itself are truly zero at boot. */
const samples = (lines: string[]) =>
  lines.filter((l) => /^poker_spin_(?!.*refus)/.test(l)).map((l) => l.split(/[ {]/)[0]);

/** A cold boot printed zero for every Spin count: "nothing is stuck", from a collector that had read nothing. */
describe('the Spin metrics never invent a zero', () => {
  it('before the first read only constants and staleness carry a value', () => {
    const lines = new SpinMetrics().toPrometheus();
    expect(samples(lines).sort()).toEqual([
      'poker_spin_human_arrival_max_seconds',
      'poker_spin_ladder_full_envelope_seconds',
      'poker_spin_metrics_stale_seconds',
    ]);
    expect(lines).toContain('poker_spin_metrics_stale_seconds 86400');
  });

  it('a failed first read still publishes no count', async () => {
    db.rpc.mockResolvedValue({ data: null, error: { message: 'down' } });
    const m = new SpinMetrics();
    await m.refresh();
    expect(samples(m.toPrometheus())).toHaveLength(3);
  });
});
