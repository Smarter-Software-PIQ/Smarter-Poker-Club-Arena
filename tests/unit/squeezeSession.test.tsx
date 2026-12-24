/**
 * THE SQUEEZE, BOUGHT FOR A SESSION (2026-12-24). The purchase itself is proved in
 * squeezePrice.pg.test.ts; this is what the screen does with it.
 */
import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
} from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const USER = '11111111-1111-4111-8111-111111111111';
const h = vi.hoisted(() => ({
  rows: [] as { expires_at: string }[],
  error: null as { message: string } | null,
  reads: [] as string[],
  vip: { isVIP: false, known: true },
  listeners: new Set<(e: { payload: Record<string, unknown> }) => void>(),
  toasts: [] as string[],
  sellable: true,
}));

vi.mock('../../src/lib/supabase', () => ({
  supabase: {
    from: (table: string) => {
      h.reads.push(table);
      const q: Record<string, unknown> = {};
      for (const m of ['select', 'eq', 'gt', 'order']) q[m] = () => q;
      q.limit = async () => ({ data: h.error ? null : h.rows, error: h.error });
      return q;
    },
  },
}));
vi.mock('../../src/core/MasterBus', () => ({
  masterBus: {
    subscribe: (_t: string, fn: (e: { payload: Record<string, unknown> }) => void) => {
      h.listeners.add(fn);
      return () => h.listeners.delete(fn);
    },
    emit: (type: string, payload: { message?: string }) => {
      if (type === 'SHOW_TOAST') h.toasts.push(String(payload.message));
    },
  },
}));
vi.mock('../../src/utils/errorReporter', () => ({ reportError: vi.fn(), reportWarning: vi.fn() }));
vi.mock('../../src/hooks/useAuthUser', () => ({ useAuthUser: () => ({ user: { id: USER } }) }));
vi.mock('../../src/hooks/useVIP', () => ({
  useVIPStatus: () => ({ ...h.vip, isMember: false, isLoading: false, refresh: vi.fn() }),
}));
vi.mock('../../src/hooks/useVipIntroEligibility', () => ({
  useVipIntroEligibility: () => ({ priceLine: null, reasonLine: null }),
  withVipUpgradePrice: (m: string) => m,
}));
vi.mock('../../src/services/rabbitHuntPricing', () => ({
  fetchRabbitHuntChargePreview: async () => null,
  describeAutoRunAllowance: () => null,
}));
vi.mock('../../src/services/featurePricingLoader', () => ({
  isPurchasable: () => h.sellable,
  loadFeaturePricing: async () => ({ all_in_squeeze: { costWithoutVip: 10 } }),
}));

import { useSqueezeSession } from '../../src/hooks/useSqueezeSession';
import { TableSettingsPanel } from '../../src/components/table/TableSettingsPanel';
import { DEFAULT_USER_TABLE_SETTINGS } from '../../src/hooks/useUserTableSettings';

const inMs = (ms: number) => [{ expires_at: new Date(Date.now() + ms).toISOString() }];

beforeEach(() => {
  h.rows = [];
  h.error = null;
  h.reads = [];
  h.vip = { isVIP: false, known: true };
  h.toasts = [];
  h.sellable = true;
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe('useSqueezeSession', () => {
  it('is open while a bought session runs and closed without one', async () => {
    h.rows = inMs(60_000);
    const open = renderHook(() => useSqueezeSession(USER, true));
    expect(open.result.current).toBe(false);
    await waitFor(() => expect(open.result.current).toBe(true));
    h.rows = [];
    const none = renderHook(() => useSqueezeSession(USER, true));
    await act(async () => {});
    expect(none.result.current).toBe(false);
  });

  it('closes when the session ends, with the table still open', async () => {
    vi.useFakeTimers();
    h.rows = inMs(5_000);
    const { result } = renderHook(() => useSqueezeSession(USER, true));
    await act(async () => {});
    expect(result.current).toBe(true);
    await act(async () => void vi.advanceTimersByTime(5_002));
    expect(result.current).toBe(false);
  });

  it('opens on the table that is already up when the purchase lands', async () => {
    const { result } = renderHook(() => useSqueezeSession(USER, true));
    await act(async () => {});
    expect(result.current).toBe(false);
    h.rows = inMs(60_000);
    await act(async () => {
      for (const fn of h.listeners)
        fn({ payload: { userId: USER, category: 'table_feature', assetId: 'all_in_squeeze' } });
    });
    expect(result.current).toBe(true);
  });

  it('never opens on a failed read, and reads nothing for a player who has VIP', async () => {
    h.error = { message: 'offline' };
    const { result } = renderHook(() => useSqueezeSession(USER, true));
    await act(async () => {});
    expect(result.current).toBe(false);
    h.reads = [];
    renderHook(() => useSqueezeSession(USER, false));
    await act(async () => {});
    expect(h.reads).toEqual([]);
  });
});

describe('the All In Squeeze switch without VIP', () => {
  const squeezeRow = () => screen.getByRole('switch', { name: 'All In Squeeze' });
  const panel = (onToggle = vi.fn()) => {
    render(
      <TableSettingsPanel
        settings={{ ...DEFAULT_USER_TABLE_SETTINGS }}
        loading={false}
        onToggle={onToggle}
      />
    );
    return onToggle;
  };

  it('is off, does not switch, and says both ways to get it', async () => {
    const onToggle = panel();
    await act(async () => {});
    expect(squeezeRow().getAttribute('aria-checked')).toBe('false');
    await act(async () => void fireEvent.click(squeezeRow()));
    expect(onToggle).not.toHaveBeenCalled();
    expect(h.toasts).toEqual([
      'You Need A VIP Card To Use The All In Squeeze. Visit The VIP Page To Get One. Or Buy It There For 10 Diamonds A Session.',
    ]);
  });

  it('names no price the server does not sell at', async () => {
    h.sellable = false;
    panel();
    await act(async () => void fireEvent.click(squeezeRow()));
    expect(h.toasts[0]).not.toMatch(/Diamonds/);
  });

  it('is a working switch while a bought session runs', async () => {
    h.rows = inMs(60_000);
    const onToggle = panel();
    await waitFor(() => expect(squeezeRow().getAttribute('aria-checked')).toBe('true'));
    fireEvent.click(squeezeRow());
    expect(onToggle).toHaveBeenCalledWith('all_in_squeeze');
    expect(h.toasts).toEqual([]);
  });
});
