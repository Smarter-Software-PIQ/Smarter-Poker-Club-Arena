import { describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { requirePlayableTables } from '../e2e/support/servingTableReadiness';

const health = (phase: string, done: number, sha = 'a') =>
  JSON.stringify({
    running: true,
    liveness: 'ok',
    releaseSha: sha.repeat(40),
    maintenance: { active: phase !== 'idle', phase, resumeWaves: { done, total: 2 } },
  });

describe('published table proof readiness', () => {
  it('starts immediately when tables are already playing', async () => {
    const sleep = vi.fn();
    await requirePlayableTables(async () => health('idle', 2), sleep);
    expect(sleep).not.toHaveBeenCalled();
  });
  it('requires the last resume wave even when the serving release changed during maintenance', async () => {
    const read = vi
      .fn()
      .mockResolvedValueOnce(health('last_hand', 0))
      .mockResolvedValueOnce(health('counting_down', 0))
      .mockRejectedValueOnce(new Error('gateway'))
      .mockResolvedValueOnce(health('idle', 1, 'b'))
      .mockResolvedValueOnce(health('idle', 2, 'b'));
    await requirePlayableTables(read, async () => {});
    expect(read).toHaveBeenCalledTimes(5);
  });
  it.each([
    ['unreadable', '{}'],
    ['exhausted', health('finalizing', 0)],
  ])('fails closed when %s', async (outcome, body) => {
    await expect(
      requirePlayableTables(
        async () => body,
        async () => {}
      )
    ).rejects.toThrow(outcome);
  });
  it.each(['production-desktop-table-layout', 'gameplay-customization-runtime'])(
    'gates %s before the first test',
    (name) => {
      const spec = readFileSync(join(__dirname, '../e2e', name + '.spec.ts'), 'utf8');
      expect(spec.slice(0, spec.indexOf('test.describe('))).toMatch(
        /test\.beforeAll\([\s\S]*await requirePlayableTables\(\)/
      );
    }
  );
});
