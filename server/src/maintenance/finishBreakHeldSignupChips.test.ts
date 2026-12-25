import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { finishBreakHeldSignupChips } from './finishBreakHeldSignupChips.js';

describe('finishBreakHeldSignupChips', () => {
  it('asks again only while the door says more players are waiting', async () => {
    const call = vi
      .fn()
      .mockResolvedValueOnce({ ok: true, settled: 10, more: true })
      .mockResolvedValueOnce({ ok: true, settled: 2, more: false });
    expect(await finishBreakHeldSignupChips(call, vi.fn())).toBe(12);
    expect(call).toHaveBeenCalledTimes(2);
  });

  it('stops when the platform is frozen again, and always ends', async () => {
    const frozen = vi.fn().mockResolvedValue({ ok: false, status: 'frozen', settled: 0 });
    await finishBreakHeldSignupChips(frozen, vi.fn());
    expect(frozen).toHaveBeenCalledTimes(1);
    const endless = vi.fn().mockResolvedValue({ ok: true, settled: 1, more: true });
    await finishBreakHeldSignupChips(endless, vi.fn());
    expect(endless).toHaveBeenCalledTimes(20);
  });

  it('reports a failure and never throws into the release', async () => {
    const report = vi.fn();
    const failure = new Error('database unavailable');
    expect(await finishBreakHeldSignupChips(() => Promise.reject(failure), report)).toBe(0);
    expect(report).toHaveBeenCalledWith(failure);
  });

  it('is called by the break release itself, never from a timer', () => {
    const server = readFileSync(new URL('../GameServer.ts', import.meta.url), 'utf8');
    const at = server.indexOf('onReleased: (freezeStartedAt) => {');
    expect(at).toBeGreaterThan(0);
    expect(server.slice(at, server.indexOf('\n    },', at))).toContain(
      'void finishBreakHeldSignupChips('
    );
    expect(server.split('finishBreakHeldSignupChips(').length - 1).toBe(1);
  });
});
