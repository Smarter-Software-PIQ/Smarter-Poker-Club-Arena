import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
const mock = vi.hoisted(() => ({ from: vi.fn(), rpc: vi.fn() }));
vi.mock('../../src/lib/supabase', () => ({ supabase: { from: mock.from, rpc: mock.rpc } }));
import { __resetVipEntitlement } from '../../src/services/vipEntitlement';
import { throwableService } from '../../src/services/ThrowableService';
type State = 'lifetime' | 'vip' | 'trial' | 'none' | 'unreadable';
/** `used` is counted by the server for an included player and by throw_usage for anyone else. */
function data(state: State, used: number | null = 0, error: unknown = null, packs: unknown[] = []) {
  const allowance = { lifetime: null, vip: 500, trial: 125, none: 0, unreadable: 0 }[state];
  mock.rpc.mockResolvedValue(
    state === 'unreadable'
      ? { data: null, error: { message: 'unavailable' } }
      : {
          data: {
            user_id: 'user',
            state,
            is_vip: state === 'vip' || state === 'lifetime',
            ends_at: null,
            features: { throwable: state !== 'none' },
            allowances: {
              throwable: {
                unlimited: state === 'lifetime',
                allowance,
                used: state === 'none' ? 0 : used,
                remaining: allowance === null ? null : Math.max(0, allowance - (used ?? 0)),
              },
            },
          },
          error: null,
        }
  );
  const gte = vi.fn().mockResolvedValue({ count: used, error });
  mock.from.mockImplementation(() => {
    const chain: any = {
      select: () => chain,
      eq: () => chain,
      gte,
      then: (resolve: any) => Promise.resolve({ data: packs, error: null }).then(resolve),
    };
    return chain;
  });
  return gte;
}
beforeEach(() => {
  __resetVipEntitlement();
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-09-01T01:00:00Z'));
});
afterEach(() => {
  vi.useRealTimers();
  vi.clearAllMocks();
});
describe('throwable allowance is what the server says it is', () => {
  it('shows what is left of the VIP allowance without counting throws itself', async () => {
    const gte = data('vip', 499);
    expect(await throwableService.getThrowAllowance('user')).toMatchObject({
      isVip: true,
      freeThrowsRemaining: 1,
      diamondCost: 0,
    });
    expect(gte).not.toHaveBeenCalled();
  });
  it('shows the free first week its own 125', async () => {
    data('trial', 25);
    expect(await throwableService.getThrowAllowance('user')).toMatchObject({
      isVip: true,
      freeThrowsRemaining: 100,
      diamondCost: 0,
    });
  });
  it('gives a player with nothing the ordinary member allowance, by UTC month', async () => {
    const gte = data('none');
    expect(await throwableService.getThrowAllowance('user')).toMatchObject({
      isVip: false,
      freeThrowsRemaining: 10,
      diamondCost: 0,
    });
    expect(gte).toHaveBeenCalledWith('created_at', '2026-09-01T00:00:00.000Z');
  });
  it('shows lifetime membership as unlimited', async () => {
    data('lifetime', 700);
    expect(await throwableService.getThrowAllowance('user')).toMatchObject({
      unlimited: true,
      diamondCost: 0,
    });
  });
  it('uses only positive unexpired pack credits after monthly allowance is exhausted', async () => {
    data('vip', 500, null, [
      { uses_remaining: 3, expires_at: null },
      { uses_remaining: 9, expires_at: '2026-08-01' },
      { uses_remaining: -1, expires_at: null },
    ]);
    expect(await throwableService.getThrowAllowance('user')).toMatchObject({
      freeThrowsRemaining: 0,
      packThrowsRemaining: 3,
      diamondCost: 0,
    });
  });
  it('an unreadable entitlement is unavailable, not a price and not free throws', async () => {
    data('unreadable');
    expect(await throwableService.getThrowAllowance('user')).toMatchObject({
      unavailable: true,
      freeThrowsRemaining: 0,
    });
  });
});

describe('ordinary member monthly allowance', () => {
  it('shows the 10th free throw without requiring VIP', async () => {
    data('none', 9);
    expect(await throwableService.getThrowAllowance('user')).toMatchObject({
      isVip: false,
      freeThrowsRemaining: 1,
      diamondCost: 0,
    });
  });
  it('falls back to pack credits once all 10 free throws are used', async () => {
    data('none', 10, null, [{ uses_remaining: 4, expires_at: null }]);
    expect(await throwableService.getThrowAllowance('user')).toMatchObject({
      freeThrowsRemaining: 0,
      packThrowsRemaining: 4,
      diamondCost: 0,
    });
  });
  it('falls back to diamonds after the member allowance and pack credits', async () => {
    data('none', 10);
    expect(await throwableService.getThrowAllowance('user')).toMatchObject({
      freeThrowsRemaining: 0,
      diamondCost: 2,
    });
  });
  it('charges a VIP past the allowance the member price', async () => {
    data('vip', 500);
    expect(await throwableService.getThrowAllowance('user')).toMatchObject({
      isVip: true,
      isMember: true,
      freeThrowsRemaining: 0,
      diamondCost: 1,
    });
  });
  it('shows the free week the price it is charged past its allowance, not the member price', async () => {
    data('trial', 125);
    expect(await throwableService.getThrowAllowance('user')).toMatchObject({
      isVip: true,
      isMember: false,
      freeThrowsRemaining: 0,
      diamondCost: 2,
    });
  });
  it('does not promise free throws when the member usage query fails', async () => {
    data('none', null, { message: 'unavailable' });
    expect(await throwableService.getThrowAllowance('user')).toMatchObject({
      unavailable: true,
      freeThrowsRemaining: 0,
    });
  });
});
