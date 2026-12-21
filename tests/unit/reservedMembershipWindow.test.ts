import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { awaitMembershipWindow } from '../../scripts/ci/platform-freeze-window.mjs';

describe('reserved membership admission during the Monday payout', () => {
  it('waits for the actual round owner to release before the first action', async () => {
    const read = vi
      .fn()
      .mockResolvedValueOnce([{ phase: 'draining' }])
      .mockResolvedValueOnce([{ phase: 'ready' }])
      .mockResolvedValueOnce([{ phase: 'paying' }])
      .mockResolvedValueOnce([]);
    const sleep = vi.fn(async () => {});
    await awaitMembershipWindow(read, sleep);
    expect(read).toHaveBeenCalledTimes(4);
    expect(sleep).toHaveBeenCalledTimes(3);
    for (const [path, signal] of read.mock.calls) {
      const url = new URL(path, 'https://example.invalid');
      expect(url.pathname).toBe('/rest/v1/weekly_accounting_payout_pauses');
      expect(Object.fromEntries(url.searchParams)).toEqual({
        select: 'phase',
        instance_id: 'eq.weekly-payout-rounds',
        phase: 'neq.released',
        expires_at: 'gt.now',
        limit: '1',
      });
      expect(signal).toBeInstanceOf(AbortSignal);
    }
  });

  it('fails closed on malformed, denied or exhausted observations', async () => {
    for (const value of [null, {}, [null], [{}], [{ phase: 'released' }], [{ phase: 'unknown' }]]) {
      await expect(
        awaitMembershipWindow(
          async () => value,
          async () => {}
        )
      ).rejects.toThrow(/payout/);
    }
    await expect(
      awaitMembershipWindow(
        async () => {
          throw Error('sensitive');
        },
        async () => {}
      )
    ).rejects.toThrow(/^Weekly payout state unreadable/);
    const read = vi.fn(async () => [{ phase: 'paying' }]);
    await expect(awaitMembershipWindow(read, async () => {})).rejects.toThrow(/payout.*busy/);
    expect(read.mock.calls.length).toBeLessThanOrEqual(121);
  });

  it('covers reserved staff, the mobile invite, both routed joins and the delayed departure', () => {
    const source = (path: string) => readFileSync(path, 'utf8');
    const staff = source('scripts/ci/production-e2e-account.mjs');
    expect(staff).toMatch(/await awaitMembershipWindow\([\s\S]*?\/rpc\/fn_join_club/);
    const mobile = source('tests/e2e/production-mobile-lobby-chrome.spec.ts');
    expect(mobile).toMatch(
      /await requireMembershipWindow\(environment\);[\s\S]*?'preferences-lifecycle'[\s\S]*?await ensureClubMembership/
    );
    for (const spec of ['production-club-channel-lifecycle', 'gameplay-customization-runtime']) {
      const parts = source('tests/e2e/' + spec + '.spec.ts').split(
        /\.rpc\('fn_(?:join_club|remove_settled_club_member)'/
      );
      expect(parts).toHaveLength(3);
      for (const before of parts.slice(0, -1)) {
        expect(before).toContain('await requireMembershipWindow(environment);');
      }
    }
  });
});
