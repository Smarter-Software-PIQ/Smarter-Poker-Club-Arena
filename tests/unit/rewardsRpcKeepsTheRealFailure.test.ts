/**
 * The daily-rewards read keeps the real failure as `cause` (2026-12-11).
 *
 * rewardsRpc used to replace every failed read with a new
 * "Daily Rewards Are Temporarily Unavailable" error, so reportError could not
 * see that a read had been cancelled by the page's own navigation and logged it
 * as an outage (client certificates of 2026-12-11, smoke "No console errors").
 */
import { afterEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({
  answer: { data: null as unknown, error: null as unknown },
}));

vi.mock('../../src/lib/supabase', () => ({
  supabase: {
    auth: {
      getSession: async () => ({
        data: { session: { user: { id: 'member-1' }, access_token: 'synthetic-fixture-token' } },
      }),
    },
    rpc: () => ({ setHeader: async () => state.answer }),
  },
}));

import { rewardsRpc } from '../../src/components/member-rewards/memberRewards';
import { wasCancelledByLeavingPage } from '../../src/lib/leavingDocument';

afterEach(() => {
  window.dispatchEvent(new Event('pageshow'));
});

describe('rewardsRpc keeps the real failure', () => {
  it('shows the friendly message and keeps a transport failure as its cause', async () => {
    const transport = { message: 'TypeError: Failed to fetch', details: '', hint: '', code: '' };
    state.answer = { data: null, error: transport };
    const thrown = await rewardsRpc('member-1', 'arena').catch((e: unknown) => e as Error);
    expect(thrown).toBeInstanceOf(Error);
    expect((thrown as Error).message).toBe('Daily Rewards Are Temporarily Unavailable');
    expect((thrown as Error & { cause?: unknown }).cause).toBe(transport);
    // So the page's own navigation is recognised, and a live page still reports it.
    expect(wasCancelledByLeavingPage(thrown)).toBe(false);
    window.dispatchEvent(new Event('pagehide'));
    expect(wasCancelledByLeavingPage(thrown)).toBe(true);
  });

  it('keeps a server refusal as the cause, which is never hidden', async () => {
    const refusal = { message: 'permission denied', code: '42501', details: null, hint: null };
    state.answer = { data: null, error: refusal };
    window.dispatchEvent(new Event('pagehide'));
    const thrown = await rewardsRpc('member-1', 'arena').catch((e: unknown) => e as Error);
    expect((thrown as Error & { cause?: unknown }).cause).toBe(refusal);
    expect(wasCancelledByLeavingPage(thrown)).toBe(false);
  });

  it('maps a declared server outcome without inventing a cause', async () => {
    state.answer = { data: { ok: false, error: 'stale_day' }, error: null };
    const thrown = await rewardsRpc('member-1', 'arena').catch((e: unknown) => e as Error);
    expect((thrown as Error).message).toBe('The Reward Date Changed. Refresh Before Trying Again.');
    expect((thrown as Error & { cause?: unknown }).cause).toBeUndefined();
  });
});
