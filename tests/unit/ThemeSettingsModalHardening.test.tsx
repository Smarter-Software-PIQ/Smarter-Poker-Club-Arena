import React from 'react';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { REALTIME_SAFETY_POLL_MS } from '../../src/lib/realtimeAwarePoll';

const mocks = vi.hoisted(() => ({
  themeResult: Promise.resolve({ data: [], error: null }) as Promise<{
    data: unknown[];
    error: unknown;
  }>,
  purchaseResult: Promise.resolve({ data: [], error: null }) as Promise<{
    data: unknown[];
    error: unknown;
  }>,
  unlockResult: Promise.resolve({ data: [], error: null }) as Promise<{
    data: unknown[];
    error: unknown;
  }>,
  pricingResult: Promise.resolve({ data: [], error: null }) as Promise<{
    data: unknown[];
    error: unknown;
  }>,
  rpc: vi.fn(),
  applyAppearance: vi.fn(),
  persistMode: vi.fn(),
  navigate: vi.fn(),
  themeListeners: new Set<(event: { payload: unknown }) => void>(),
  entitlementInsert: null as null | ((payload: { new: Record<string, unknown> }) => void),
  entitlementStatus: null as null | ((status: string) => void),
  autoEntitlementSubscribe: true,
  autoThemeSubscribe: true,
  removeChannel: vi.fn(),
  loadDiamonds: vi.fn(),
  themeSelect: '',
  themeReads: 0,
  collections: {
    favorites: [] as string[],
    loadouts: [null, null, null] as Array<Record<string, string> | null>,
    recent: [] as string[],
    syncState: 'synced' as 'local' | 'loading' | 'synced' | 'error',
    realtimeState: 'live' as 'local' | 'connecting' | 'live' | 'error',
    toggleFavorite: vi.fn(),
    saveLoadout: vi.fn(),
    renameLoadout: vi.fn(),
    clearLoadout: vi.fn(),
    retrySync: vi.fn(),
    rememberRecent: vi.fn(),
  },
  toast: {
    success: vi.fn(),
    error: vi.fn(),
    warning: vi.fn(),
    info: vi.fn(),
  },
}));

// This UI/PostgREST fixture owns an already-open authenticated transport.
// Keep the real subscription helper; native socket/admission deadlines are
// covered by useUserThemeSettings.admission.test.tsx with the locked SDK.
vi.mock('../../src/lib/realtimeAdmission', () => ({
  realtimeAdmission: { ready: async () => {} },
}));

vi.mock('../../src/core/MasterBus', () => ({
  masterBus: {
    subscribe: vi.fn((type: string, listener: (event: { payload: unknown }) => void) => {
      if (type === 'UI_THEME_CHANGED') mocks.themeListeners.add(listener);
      return () => mocks.themeListeners.delete(listener);
    }),
    emit: vi.fn((type: string, payload: unknown) => {
      if (type !== 'UI_THEME_CHANGED') return;
      for (const listener of mocks.themeListeners) listener({ payload });
    }),
  },
}));

vi.mock('react-router-dom', async () => {
  const actual = await vi.importActual<typeof import('react-router-dom')>('react-router-dom');
  return { ...actual, useNavigate: () => mocks.navigate };
});

vi.mock('../../src/components/common/Toast', () => ({
  useToast: () => mocks.toast,
}));

vi.mock('../../src/utils/errorReporter', () => ({
  reportError: vi.fn(),
}));

vi.mock('../../src/services/AvatarService', () => ({
  avatarService: {
    getAvatarLibraryResult: vi.fn().mockResolvedValue({ avatars: [] }),
  },
}));

vi.mock('../../src/hooks/useTableStudioCollections', () => ({
  useTableStudioCollections: () => mocks.collections,
}));

vi.mock('../../src/components/table/TableStudioGameplayPreview', () => ({
  default: ({
    selection,
  }: {
    selection: {
      table_id: string;
      background_id: string;
      button_id: string;
      cards_id: string;
    };
  }) => (
    <div
      data-testid="gameplay-preview"
      data-table-theme={selection.table_id}
      data-background-theme={selection.background_id}
      data-button-theme={selection.button_id}
      data-card-back={selection.cards_id}
    />
  ),
}));

vi.mock('../../src/components/vip/DiamondTopUpModal', () => ({
  DiamondTopUpModal: ({
    isOpen,
    onClose,
    returnParams,
  }: {
    isOpen: boolean;
    onClose: () => void;
    returnParams?: string;
  }) =>
    isOpen ? (
      <div role="dialog" aria-label="Diamond Store" data-return-params={returnParams}>
        <button onClick={onClose}>Close Diamond Store</button>
      </div>
    ) : null,
}));

/** What the server's entitlement answer says when the modal asks for itself. */
const vip = vi.hoisted(() => ({
  isVIP: false,
  isMember: false,
  known: true,
  isLoading: false,
  refresh: vi.fn(),
}));
vi.mock('../../src/hooks/useVIP', () => ({ useVIPStatus: () => vip }));

vi.mock('../../src/lib/applyTableAppearance', () => ({
  applyTableAppearance: mocks.applyAppearance,
}));

vi.mock('../../src/lib/persistInterfaceTheme', () => ({
  persistInterfaceTheme: mocks.persistMode,
}));

vi.mock('../../src/lib/supabase', () => ({
  supabase: {
    from: vi.fn((table: string) => {
      const result = () =>
        table === 'user_theme_settings'
          ? mocks.themeResult
          : table === 'feature_pricing'
            ? mocks.pricingResult
            : table === 'theme_asset_unlocks'
              ? mocks.unlockResult
              : mocks.purchaseResult;
      const builder: Record<string, unknown> = {};
      const chain = () => builder;
      builder.select = vi.fn((columns: string) => {
        if (table === 'user_theme_settings') mocks.themeSelect = columns;
        return builder;
      });
      for (const method of ['eq', 'like']) builder[method] = vi.fn(chain);
      builder.then = (
        resolve: (value: unknown) => unknown,
        reject: (reason: unknown) => unknown
      ) => {
        if (table === 'user_theme_settings') mocks.themeReads += 1;
        return result().then(resolve, reject);
      };
      return builder;
    }),
    rpc: mocks.rpc,
    channel: vi.fn((name: string) => {
      const isEntitlementChannel = name.startsWith('table-studio-entitlements:');
      const channel = {
        on: vi.fn(
          (
            _event: string,
            _filter: Record<string, unknown>,
            handler: (payload: { new: Record<string, unknown> }) => void
          ) => {
            if (isEntitlementChannel) mocks.entitlementInsert = handler;
            return channel;
          }
        ),
        subscribe: vi.fn((listener: (status: string) => void) => {
          if (isEntitlementChannel) mocks.entitlementStatus = listener;
          if (name.startsWith('user-theme-settings:') && !mocks.autoThemeSubscribe) return channel;
          if (!isEntitlementChannel || mocks.autoEntitlementSubscribe) listener('SUBSCRIBED');
          return channel;
        }),
      };
      return channel;
    }),
    removeChannel: mocks.removeChannel,
  },
}));

import { useSettingsStore } from '../../src/stores/useSettingsStore';
import { useWalletStore } from '../../src/stores/useWalletStore';
import { useUserStore } from '../../src/stores/useUserStore';
import { ThemeSettingsModal } from '../../src/components/table/ThemeSettingsModal';
import { masterBus } from '../../src/core/MasterBus';
import {
  readTableStudioCheckoutIntent,
  rememberTableStudioCheckoutIntent,
} from '../../src/lib/tableStudioCheckoutResume';

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

const savedTheme = {
  game_type: 'ALL',
  theme_id: 'default-dark',
  table_id: 'classic_green',
  button_id: 'classic-white',
  background_id: 'midnight',
  cards_id: 'classic_red',
};

/* Only setInterval is faked, and the fake clock still moves with real time,
   so every other wait in a test behaves as before. The realtime-backed polls
   (src/lib/realtimeAwarePoll.ts) are the intervals this lets a test step. */
function fakeIntervals() {
  vi.useFakeTimers({ shouldAdvanceTime: true, toFake: ['setInterval', 'clearInterval'] });
}

function renderStudio(checkoutReturnResult: 'success' | 'canceled' | null = null) {
  return render(
    <ThemeSettingsModal
      isOpen
      onClose={vi.fn()}
      userId="user-1"
      isVip={false}
      checkoutReturnResult={checkoutReturnResult}
    />
  );
}

describe('ThemeSettingsModal hardening', () => {
  it('remembers the selected game scope after remount and keeps accounts separate', async () => {
    const view = renderStudio();
    fireEvent.change(screen.getByLabelText('Apply To'), { target: { value: 'PLO' } });
    expect(screen.getByLabelText('Apply To')).toHaveValue('PLO');
    view.unmount();
    const returning = renderStudio();
    expect(screen.getByLabelText('Apply To')).toHaveValue('PLO');
    act(() => useUserStore.setState({ user: { id: 'user-2' } as any }));
    returning.rerender(
      <ThemeSettingsModal isOpen onClose={vi.fn()} userId="user-2" isVip={false} />
    );
    expect(screen.getByLabelText('Apply To')).toHaveValue('ALL');
    act(() => useUserStore.setState({ user: { id: 'user-1' } as any }));
    returning.rerender(
      <ThemeSettingsModal isOpen onClose={vi.fn()} userId="user-1" isVip={false} />
    );
    expect(screen.getByLabelText('Apply To')).toHaveValue('PLO');
    await act(async () => {});
  });

  it('a Studio kept mounted while closed opens on the scope another Studio saved', async () => {
    // Settings, the hamburger menu and the table panel each keep one mounted.
    localStorage.setItem(
      'ca_player_preference:user-1:tableStudio.gameType:global',
      JSON.stringify('ALL')
    );
    const resident = render(
      <ThemeSettingsModal isOpen={false} onClose={vi.fn()} userId="user-1" isVip={false} />
    );
    const other = renderStudio();
    fireEvent.change(screen.getByLabelText('Apply To'), { target: { value: 'PLO' } });
    other.unmount();
    resident.rerender(
      <ThemeSettingsModal isOpen onClose={vi.fn()} userId="user-1" isVip={false} />
    );
    expect(screen.getByLabelText('Apply To')).toHaveValue('PLO');
    await act(async () => {});
  });

  beforeEach(() => {
    useUserStore.setState({ user: { id: 'user-1' } as any });
    mocks.themeResult = Promise.resolve({ data: [savedTheme], error: null });
    mocks.purchaseResult = Promise.resolve({ data: [], error: null });
    mocks.unlockResult = Promise.resolve({ data: [], error: null });
    mocks.pricingResult = Promise.resolve({
      data: [
        { feature: 'studio:table_id:neon_city', diamond_cost: 350 },
        { feature: 'card_back_gold', diamond_cost: 150 },
      ],
      error: null,
    });
    mocks.rpc.mockReset();
    mocks.rpc.mockResolvedValue({ data: { success: true, cost: 350 }, error: null });
    mocks.applyAppearance.mockReset();
    mocks.applyAppearance.mockResolvedValue({ ok: true });
    mocks.persistMode.mockReset();
    mocks.persistMode.mockResolvedValue({ ok: true });
    mocks.navigate.mockReset();
    mocks.entitlementInsert = null;
    mocks.entitlementStatus = null;
    mocks.autoEntitlementSubscribe = true;
    mocks.autoThemeSubscribe = true;
    mocks.removeChannel.mockReset();
    mocks.loadDiamonds.mockReset();
    mocks.loadDiamonds.mockResolvedValue(undefined);
    mocks.themeSelect = '';
    mocks.themeReads = 0;
    mocks.collections.favorites = [];
    mocks.collections.loadouts = [null, null, null];
    mocks.collections.recent = [];
    mocks.collections.syncState = 'synced';
    mocks.collections.realtimeState = 'live';
    for (const method of [
      mocks.collections.toggleFavorite,
      mocks.collections.saveLoadout,
      mocks.collections.renameLoadout,
      mocks.collections.clearLoadout,
      mocks.collections.retrySync,
      mocks.collections.rememberRecent,
    ]) {
      method.mockReset();
    }
    for (const method of Object.values(mocks.toast)) method.mockReset();
    useSettingsStore.setState({ theme: 'dark', themePreference: 'dark' });
    useWalletStore.setState({
      diamonds: 1_000,
      loadDiamonds: mocks.loadDiamonds,
    });
    window.localStorage.clear();
    window.sessionStorage.clear();
    window.history.replaceState({}, '', '/table/test-table');
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('finishes a slow initial design read while periodic refreshes are requested', async () => {
    const firstRead = deferred<{ data: unknown[]; error: null }>();
    mocks.themeResult = firstRead.promise;
    renderStudio();
    expect(await screen.findByText('Loading Your Saved Design')).toBeVisible();

    const nextRead = deferred<{ data: unknown[]; error: null }>();
    mocks.themeResult = nextRead.promise;
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 2_100));
    });
    await act(async () => {
      firstRead.resolve({ data: [{ ...savedTheme, table_id: 'carbon_red' }], error: null });
      await firstRead.promise;
    });

    await waitFor(() => expect(screen.getByRole('button', { name: 'Carbon Club' })).toBeEnabled());
    expect(screen.getByTestId('gameplay-preview')).toHaveAttribute(
      'data-table-theme',
      'carbon_red'
    );
    expect(mocks.themeReads).toBe(1);
  });

  it('refreshes an invalidated initial read without waiting for realtime to connect', async () => {
    mocks.autoThemeSubscribe = false;
    const initial = deferred<{ data: unknown[]; error: null }>();
    mocks.themeResult = initial.promise;
    renderStudio();
    expect(await screen.findByText('Loading Your Saved Design')).toBeVisible();
    await act(async () => {
      masterBus.emit('UI_THEME_CHANGED', {
        userId: 'user-1',
        key: 'ALL',
        value: { table_id: 'carbon_red' },
      });
    });
    // A broadcast can update one field while the initial SELECT is pending.
    // Its older full row must not undo that field, and the editor must obtain
    // a fresh full snapshot even if its Realtime channel is still connecting.
    mocks.themeResult = Promise.resolve({
      data: [{ ...savedTheme, table_id: 'carbon_red', cards_id: 'royal' }],
      error: null,
    });
    await act(async () => {
      initial.resolve({ data: [savedTheme], error: null });
      await initial.promise;
    });
    await waitFor(() => expect(screen.getByRole('button', { name: 'Carbon Club' })).toBeEnabled());
    expect(mocks.themeReads).toBe(2);
    expect(screen.getByTestId('gameplay-preview')).toHaveAttribute(
      'data-table-theme',
      'carbon_red'
    );
    expect(screen.getByTestId('gameplay-preview')).toHaveAttribute('data-card-back', 'royal');
  });

  it('starts a separate read when the account changes during an unfinished load', async () => {
    const oldAccount = deferred<{ data: unknown[]; error: null }>();
    mocks.themeResult = oldAccount.promise;
    const view = renderStudio();
    expect(await screen.findByText('Loading Your Saved Design')).toBeVisible();

    const currentAccount = deferred<{ data: unknown[]; error: null }>();
    mocks.themeResult = currentAccount.promise;
    view.rerender(<ThemeSettingsModal isOpen onClose={vi.fn()} userId="user-2" isVip={false} />);
    await act(async () => {
      oldAccount.resolve({ data: [{ ...savedTheme, table_id: 'carbon_red' }], error: null });
      await oldAccount.promise;
    });
    expect(screen.getByRole('button', { name: 'Carbon Club' })).toBeDisabled();
    expect(screen.getByTestId('gameplay-preview')).toHaveAttribute(
      'data-table-theme',
      'classic_black'
    );
    await act(async () => {
      currentAccount.resolve({ data: [{ ...savedTheme, table_id: 'ocean_blue' }], error: null });
      await currentAccount.promise;
    });
    await waitFor(() => expect(screen.getByRole('button', { name: 'Carbon Club' })).toBeEnabled());
    expect(screen.getByTestId('gameplay-preview')).toHaveAttribute(
      'data-table-theme',
      'ocean_blue'
    );
    expect(mocks.themeReads).toBe(2);
  });

  it('keeps customization choices disabled until the saved row is known', async () => {
    const pendingTheme = deferred<{ data: unknown[]; error: null }>();
    mocks.themeResult = pendingTheme.promise;
    renderStudio();

    expect(await screen.findByText('Loading Your Saved Design')).toBeVisible();
    expect(screen.getByRole('button', { name: 'House Classic' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Shuffle Look' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Restore Defaults' })).toBeDisabled();

    await act(async () => {
      pendingTheme.resolve({ data: [savedTheme], error: null });
      await pendingTheme.promise;
    });

    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'House Classic' })).toBeEnabled()
    );
    expect(screen.queryByText('Loading Your Saved Design')).not.toBeInTheDocument();
  });

  it('renders a named visual loadout and wires equip, rename, and guarded clear', async () => {
    mocks.collections.loadouts = [
      {
        theme_id: 'default-dark',
        table_id: 'classic_green',
        button_id: 'classic-white',
        background_id: 'midnight',
        cards_id: 'classic_red',
        name: 'Main Event',
        saved_at: '2026-08-29T22:00:00.000Z',
      },
      null,
      null,
    ];
    renderStudio();
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'House Classic' })).toBeEnabled()
    );

    const locker = screen.getByRole('region', { name: 'My Looks' });
    const firstLook = within(locker).getAllByRole('listitem')[0];
    const name = within(firstLook).getByRole('textbox', { name: 'Name For Look 1' });
    expect(name).toHaveValue('Main Event');

    fireEvent.click(within(firstLook).getByRole('button', { name: 'Equip' }));
    await waitFor(() =>
      expect(mocks.applyAppearance).toHaveBeenCalledWith(
        expect.objectContaining({ table_id: 'classic_green', background_id: 'midnight' }),
        expect.objectContaining({ userId: 'user-1', gameType: 'ALL' })
      )
    );

    fireEvent.change(name, { target: { value: 'Sunday Final' } });
    fireEvent.blur(name);
    expect(mocks.collections.renameLoadout).toHaveBeenCalledWith(0, 'Sunday Final');

    fireEvent.click(within(firstLook).getByRole('button', { name: 'Clear' }));
    expect(within(firstLook).getByText('Clear This Look?')).toBeVisible();
    fireEvent.click(within(firstLook).getByRole('button', { name: 'Clear' }));
    expect(mocks.collections.clearLoadout).toHaveBeenCalledWith(0);
  });

  it('surfaces a failed collection channel and reconnects it from the locker', async () => {
    mocks.collections.realtimeState = 'error';
    renderStudio();
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'House Classic' })).toBeEnabled()
    );

    expect(screen.getByText('Review Sync')).toBeVisible();
    const retry = screen.getByRole('button', { name: 'Retry Sync' });
    fireEvent.click(retry);

    expect(mocks.collections.retrySync).toHaveBeenCalledTimes(1);
  });

  it('loads row timestamps so the editor matches last-write-wins gameplay precedence', async () => {
    renderStudio();
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'House Classic' })).toBeEnabled()
    );

    expect(mocks.themeSelect).toContain('updated_at');
  });

  it('does not present a purchased card back as VIP-locked while ownership loads', async () => {
    const pendingOwnership = deferred<{ data: unknown[]; error: null }>();
    mocks.purchaseResult = pendingOwnership.promise;
    renderStudio();

    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'House Classic' })).toBeEnabled()
    );
    fireEvent.click(screen.getByRole('tab', { name: 'Cards' }));

    expect(
      screen.getByRole('button', { name: 'Golden Sunburst, Checking Ownership' })
    ).toBeDisabled();
    expect(screen.getByText('Checking Your Purchases And Rewards')).toBeVisible();

    await act(async () => {
      pendingOwnership.resolve({ data: [{ feature: 'card_back_gold' }], error: null });
      await pendingOwnership.promise;
    });

    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Golden Sunburst' })).toBeEnabled()
    );
  });

  it('keeps premium card backs unavailable when ownership cannot be verified', async () => {
    mocks.purchaseResult = Promise.resolve({
      data: [],
      error: { code: '42501', message: 'ownership query failed' },
    });
    renderStudio();

    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'House Classic' })).toBeEnabled()
    );
    fireEvent.click(screen.getByRole('tab', { name: 'Cards' }));

    expect(await screen.findByText('Purchases Could Not Be Verified')).toBeVisible();
    expect(
      screen.getByRole('button', { name: 'Golden Sunburst, Ownership Unavailable' })
    ).toBeDisabled();
  });

  it('neither lends nor sells a premium design while nobody can say who is VIP', async () => {
    const studio = () => <ThemeSettingsModal isOpen onClose={vi.fn()} userId="user-1" />;
    Object.assign(vip, { isVIP: false, known: false, isLoading: false });
    const view = render(studio());
    fireEvent.click(screen.getByRole('tab', { name: 'Cards' }));
    const back = await screen.findByRole('button', {
      name: 'Golden Sunburst, Ownership Unavailable',
    });
    await waitFor(() => expect(back).toBeDisabled());
    fireEvent.click(await screen.findByRole('button', { name: 'Try Again' }));
    expect(vip.refresh).toHaveBeenCalled();

    // The same modal once the server has said yes: no prop, no profile read.
    Object.assign(vip, { isVIP: true, known: true });
    view.rerender(studio());
    expect(screen.queryByText('Purchases Could Not Be Verified')).not.toBeInTheDocument();
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Golden Sunburst' })).toBeEnabled()
    );
    Object.assign(vip, { isVIP: false });
  });

  it('shows a retryable catalog failure instead of leaving paid prices silently unavailable', async () => {
    mocks.pricingResult = Promise.resolve({
      data: [],
      error: { code: '42501', message: 'pricing query failed' },
    });
    renderStudio();

    expect(await screen.findByText('Purchase Prices Could Not Be Loaded')).toBeVisible();
    mocks.pricingResult = Promise.resolve({
      data: [{ feature: 'studio:table_id:neon_city', diamond_cost: 350 }],
      error: null,
    });
    fireEvent.click(screen.getByRole('button', { name: 'Try Again' }));

    await waitFor(() =>
      expect(screen.queryByText('Purchase Prices Could Not Be Loaded')).not.toBeInTheDocument()
    );
    fireEvent.click(screen.getByRole('tab', { name: 'Tables' }));
    expect(screen.getByText('350 ◆')).toBeVisible();
  });

  it('surfaces and reconnects a failed entitlement realtime channel', async () => {
    renderStudio();
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'House Classic' })).toBeEnabled()
    );

    act(() => mocks.entitlementStatus?.('CHANNEL_ERROR'));
    expect(await screen.findByText('Live Unlock Updates Are Disconnected')).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Reconnect' }));

    await waitFor(() => expect(mocks.removeChannel).toHaveBeenCalled());
    await waitFor(() =>
      expect(screen.queryByText('Live Unlock Updates Are Disconnected')).not.toBeInTheDocument()
    );
  });

  it('treats checkout as its own dialog and Escape closes only checkout', async () => {
    renderStudio();
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'House Classic' })).toBeEnabled()
    );
    fireEvent.click(screen.getByRole('tab', { name: 'Tables' }));

    const locked = screen
      .getAllByRole('button')
      .find((button) => button.getAttribute('aria-label')?.includes('Purchase Or VIP Required'));
    expect(locked).toBeDefined();
    fireEvent.click(locked!);

    const purchaseDialog = await screen.findByRole('dialog', { name: 'Unlock Neon City' });
    expect(purchaseDialog).toBeVisible();
    expect(screen.getByRole('button', { name: /Buy For 350/ })).toHaveFocus();

    fireEvent.keyDown(document, { key: 'Escape' });

    await waitFor(() =>
      expect(screen.queryByRole('dialog', { name: 'Unlock Neon City' })).not.toBeInTheDocument()
    );
    expect(screen.getByRole('dialog', { name: 'Make The Table Yours' })).toBeVisible();
  });

  it.each([
    ['Tables', 'Imperial Velvet', 'table_id', 'imperial_velvet'],
    ['Scenes', 'Velvet Opera', 'background_id', 'velvet_opera'],
  ])(
    'keeps exclusive %s out of checkout and lets VIP players apply them',
    async (tab, name, field, id) => {
      const studio = (isVip: boolean) => (
        <ThemeSettingsModal isOpen onClose={vi.fn()} userId="user-1" isVip={isVip} />
      );
      const view = render(studio(false));
      await waitFor(() =>
        expect(screen.getByRole('button', { name: 'House Classic' })).toBeEnabled()
      );
      fireEvent.click(screen.getByRole('tab', { name: tab }));
      const tile = await screen.findByRole('button', { name: name + ', VIP Only' });
      await waitFor(() => expect(tile).toBeDisabled());
      expect(tile).not.toHaveAttribute('data-storefront-feature');
      fireEvent.click(tile);
      expect(mocks.applyAppearance).not.toHaveBeenCalled();
      view.rerender(studio(true));
      fireEvent.click(await screen.findByRole('button', { name }));
      await waitFor(() =>
        expect(mocks.applyAppearance).toHaveBeenCalledWith(
          { [field]: id },
          expect.objectContaining({ userId: 'user-1', gameType: 'ALL' })
        )
      );
      const key = tab === 'Tables' ? 'data-table-theme' : 'data-background-theme';
      expect(screen.getByTestId('gameplay-preview')).toHaveAttribute(key, id);
      view.rerender(studio(false));
      expect(screen.getByTestId('gameplay-preview')).toHaveAttribute(
        key,
        tab === 'Tables' ? 'classic_black' : 'midnight'
      );
      expect(mocks.rpc).not.toHaveBeenCalledWith('fn_purchase_feature_v2', expect.anything());
    }
  );

  it('purchases and auto-applies a premium felt through its exact server SKU', async () => {
    renderStudio();
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'House Classic' })).toBeEnabled()
    );
    fireEvent.click(screen.getByRole('tab', { name: 'Tables' }));
    fireEvent.click(screen.getByRole('button', { name: 'Neon City, Purchase Or VIP Required' }));
    fireEvent.click(await screen.findByRole('button', { name: /Buy For 350/ }));

    await waitFor(() =>
      expect(mocks.rpc).toHaveBeenCalledWith('fn_purchase_feature_v2', {
        p_user_id: 'user-1',
        p_feature: 'studio:table_id:neon_city',
        p_request_id: expect.any(String),
      })
    );
    await waitFor(() =>
      expect(mocks.applyAppearance).toHaveBeenCalledWith(
        { table_id: 'neon_city' },
        expect.objectContaining({ userId: 'user-1', gameType: 'ALL' })
      )
    );
    expect(mocks.toast.success).toHaveBeenCalledWith('Neon City Purchased And Applied', {
      vital: true,
    });
  });

  it('reconciles an idempotent purchase receipt without reporting another Diamond spend', async () => {
    vi.mocked(masterBus.emit).mockClear();
    mocks.rpc.mockResolvedValue({
      data: { success: true, cost: 350, idempotent: true, granted: false },
      error: null,
    });
    renderStudio();
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'House Classic' })).toBeEnabled()
    );
    fireEvent.click(screen.getByRole('tab', { name: 'Tables' }));
    fireEvent.click(screen.getByRole('button', { name: 'Neon City, Purchase Or VIP Required' }));
    fireEvent.click(await screen.findByRole('button', { name: /Buy For 350/ }));

    await waitFor(() =>
      expect(mocks.toast.success).toHaveBeenCalledWith('Design Restored And Applied', {
        vital: true,
      })
    );
    expect(vi.mocked(masterBus.emit)).not.toHaveBeenCalledWith('DIAMOND_SPENT', expect.anything());
  });

  it('keeps a late purchase response owned by the account that started it', async () => {
    const accountAPurchase = deferred<{
      data: { success: true; cost: number };
      error: null;
    }>();
    const accountBPurchase = deferred<{
      data: { success: true; cost: number };
      error: null;
    }>();
    mocks.rpc.mockImplementation((name, args) => {
      if (name === 'fn_purchase_feature_v2') {
        if (args.p_user_id === 'account-a') return accountAPurchase.promise;
        if (args.p_user_id === 'account-b') return accountBPurchase.promise;
      }
      if (name === 'fn_save_page_preferences') {
        return Promise.resolve({
          data: {
            results: args.p_changes.map((change: { field: string; value: unknown }) => ({
              ...change,
              status: 'applied',
              revision: 1,
            })),
          },
          error: null,
        });
      }
      throw new Error(`Unexpected RPC in purchase ownership proof: ${name}`);
    });
    const purchaseCalls = () =>
      mocks.rpc.mock.calls.filter(([name]) => name === 'fn_purchase_feature_v2');
    const onClose = vi.fn();
    const { rerender } = render(
      <ThemeSettingsModal isOpen onClose={onClose} userId="account-a" isVip={false} />
    );

    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'House Classic' })).toBeEnabled()
    );
    fireEvent.click(screen.getByRole('tab', { name: 'Tables' }));
    fireEvent.click(screen.getByRole('button', { name: 'Neon City, Purchase Or VIP Required' }));
    fireEvent.click(await screen.findByRole('button', { name: /Buy For 350/ }));
    await waitFor(() => expect(purchaseCalls()).toHaveLength(1));

    rerender(<ThemeSettingsModal isOpen onClose={onClose} userId="account-b" isVip={false} />);
    expect(screen.queryByRole('dialog', { name: 'Unlock Neon City' })).not.toBeInTheDocument();
    const accountBNeon = await screen.findByRole('button', {
      name: 'Neon City, Purchase Or VIP Required',
    });
    await waitFor(() => expect(accountBNeon).toBeEnabled());
    fireEvent.click(accountBNeon);
    const accountBBuy = await screen.findByRole('button', { name: /Buy For 350/ });
    fireEvent.click(accountBBuy);
    // Flush the real pending tab preference while both purchases are unresolved.
    act(() => window.dispatchEvent(new Event('pagehide')));
    await waitFor(() =>
      expect(mocks.rpc).toHaveBeenCalledWith(
        'fn_save_page_preferences',
        expect.objectContaining({
          p_changes: [expect.objectContaining({ field: 'tableStudio.tab:global', value: 'table' })],
        })
      )
    );
    await waitFor(() => expect(purchaseCalls()).toHaveLength(2));
    await waitFor(() => expect(accountBBuy).toBeDisabled());

    await act(async () => {
      accountAPurchase.resolve({ data: { success: true, cost: 350 }, error: null });
      await accountAPurchase.promise;
    });

    expect(mocks.applyAppearance).not.toHaveBeenCalled();
    expect(mocks.toast.success).not.toHaveBeenCalled();
    await waitFor(() => expect(accountBBuy).toBeDisabled());
    expect(onClose).not.toHaveBeenCalled();

    await act(async () => {
      accountBPurchase.resolve({ data: { success: true, cost: 350 }, error: null });
      await accountBPurchase.promise;
    });

    await waitFor(() =>
      expect(mocks.applyAppearance).toHaveBeenCalledWith(
        { table_id: 'neon_city' },
        expect.objectContaining({ userId: 'account-b', gameType: 'ALL' })
      )
    );
    expect(mocks.applyAppearance).toHaveBeenCalledTimes(1);
    expect(mocks.toast.success).toHaveBeenCalledWith('Neon City Purchased And Applied', {
      vital: true,
    });
    expect(purchaseCalls()[0]?.[1]).toEqual(
      expect.objectContaining({ p_user_id: 'account-a', p_request_id: expect.any(String) })
    );
    expect(purchaseCalls()[1]?.[1]).toEqual(
      expect.objectContaining({ p_user_id: 'account-b', p_request_id: expect.any(String) })
    );
  });

  it('turns a short diamond balance into a working store continuation', async () => {
    useWalletStore.setState({ diamonds: 100 });
    renderStudio();
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'House Classic' })).toBeEnabled()
    );
    fireEvent.click(screen.getByRole('tab', { name: 'Tables' }));
    fireEvent.click(screen.getByRole('button', { name: 'Neon City, Purchase Or VIP Required' }));

    const addDiamonds = await screen.findByRole('button', { name: 'Add 250 Diamonds' });
    await waitFor(() => expect(addDiamonds).toBeEnabled());
    fireEvent.click(addDiamonds);

    const store = await screen.findByRole('dialog', { name: 'Diamond Store' });
    expect(store).toBeVisible();
    expect(store).toHaveAttribute('data-return-params', 'from=table-studio');
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it('restores the exact locked design after Stripe and waits for the credited balance', async () => {
    useWalletStore.setState({ diamonds: 0 });
    rememberTableStudioCheckoutIntent({
      userId: 'user-1',
      tab: 'table',
      assetId: 'neon_city',
    });
    window.history.replaceState(
      {},
      '',
      '/table/test-table?club=club-1&from=table-studio&purchase=success'
    );

    renderStudio('success');

    expect(await screen.findByRole('dialog', { name: 'Unlock Neon City' })).toBeVisible();
    expect(screen.getByRole('button', { name: 'Syncing Diamond Balance...' })).toBeDisabled();
    expect(mocks.loadDiamonds).toHaveBeenCalledWith('user-1', { force: true });
    expect(mocks.toast.success).toHaveBeenCalledWith('Payment Received. Restoring Neon City.', {
      vital: true,
    });
    expect(window.location.search).toBe('?club=club-1');

    act(() => useWalletStore.setState({ diamonds: 500 }));
    expect(await screen.findByRole('button', { name: /Buy For 350/ })).toBeEnabled();
  });

  it('does not let a hidden duplicate modal consume the global Stripe return', async () => {
    rememberTableStudioCheckoutIntent({
      userId: 'user-1',
      tab: 'table',
      assetId: 'neon_city',
    });
    window.history.replaceState({}, '', '/settings?from=table-studio&purchase=success');

    renderStudio();
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'House Classic' })).toBeEnabled()
    );

    expect(screen.queryByRole('dialog', { name: 'Unlock Neon City' })).not.toBeInTheDocument();
    expect(readTableStudioCheckoutIntent('user-1')).not.toBeNull();
  });

  it('keeps the Pending design available after a canceled Stripe checkout', async () => {
    rememberTableStudioCheckoutIntent({
      userId: 'user-1',
      tab: 'table',
      assetId: 'neon_city',
    });
    window.history.replaceState({}, '', '/table/test-table?from=table-studio&purchase=canceled');

    renderStudio('canceled');

    expect(await screen.findByRole('dialog', { name: 'Unlock Neon City' })).toBeVisible();
    expect(mocks.toast.info).toHaveBeenCalledWith(
      'Checkout Canceled. No Charge Was Made; Your Design Is Still Waiting.',
      { vital: true }
    );
    expect(mocks.loadDiamonds).not.toHaveBeenCalledWith('user-1', { force: true });
  });

  it('opens the Diamond Store if the server rejects a stale balance as insufficient', async () => {
    mocks.rpc.mockResolvedValue({
      data: { success: false, error: 'insufficient_diamonds' },
      error: null,
    });
    renderStudio();
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'House Classic' })).toBeEnabled()
    );
    fireEvent.click(screen.getByRole('tab', { name: 'Tables' }));
    fireEvent.click(screen.getByRole('button', { name: 'Neon City, Purchase Or VIP Required' }));
    fireEvent.click(await screen.findByRole('button', { name: /Buy For 350/ }));

    expect(await screen.findByRole('dialog', { name: 'Diamond Store' })).toBeVisible();
    expect(mocks.toast.info).toHaveBeenCalledWith('Add Diamonds To Finish Unlocking This Design.', {
      vital: true,
    });
  });

  it('unlocks an already-open catalog when another device delivers an entitlement', async () => {
    renderStudio();
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'House Classic' })).toBeEnabled()
    );
    fireEvent.click(screen.getByRole('tab', { name: 'Tables' }));
    expect(
      screen.getByRole('button', { name: 'Neon City, Purchase Or VIP Required' })
    ).toBeEnabled();

    act(() => {
      mocks.entitlementInsert?.({
        new: { user_id: 'user-1', category: 'table_id', asset_id: 'neon_city' },
      });
    });

    expect(await screen.findByRole('button', { name: 'Neon City' })).toBeEnabled();
  });

  it('repairs a missed entitlement in the authoritative snapshot after realtime activity', async () => {
    renderStudio();
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'House Classic' })).toBeEnabled()
    );
    expect(
      screen.getByRole('button', { name: 'Neon Ice, Purchase Or VIP Required' })
    ).toBeEnabled();

    // Simulate a burst where Postgres Changes delivers one component row but
    // the composite theme row itself is dropped. The event is only the wakeup;
    // the subsequent server snapshot is the durable ownership truth.
    mocks.unlockResult = Promise.resolve({
      data: [
        { category: 'table_id', asset_id: 'neon_city' },
        { category: 'theme_id', asset_id: 'neon-blue' },
      ],
      error: null,
    });
    act(() => {
      mocks.entitlementInsert?.({
        new: { user_id: 'user-1', category: 'table_id', asset_id: 'neon_city' },
      });
    });

    expect(
      await screen.findByRole('button', { name: 'Neon Ice' }, { timeout: 2_000 })
    ).toBeEnabled();
    expect(screen.getByText('Table Art Live')).toBeVisible();
  });

  it('repairs ownership when a sleeping tab missed the entire realtime burst', async () => {
    fakeIntervals();
    renderStudio();
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'House Classic' })).toBeEnabled()
    );
    expect(
      screen.getByRole('button', { name: 'Neon Ice, Purchase Or VIP Required' })
    ).toBeEnabled();

    mocks.unlockResult = Promise.resolve({
      data: [{ category: 'theme_id', asset_id: 'neon-blue' }],
      error: null,
    });

    // The channel is live, so there is no two-second read any more...
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 2_100));
    });
    expect(
      screen.getByRole('button', { name: 'Neon Ice, Purchase Or VIP Required' })
    ).toBeEnabled();
    // ...but the safety read still repairs the missed burst.
    act(() => {
      vi.advanceTimersByTime(REALTIME_SAFETY_POLL_MS);
    });
    expect(
      await screen.findByRole('button', { name: 'Neon Ice' }, { timeout: 3_000 })
    ).toBeEnabled();
    expect(screen.getByText('Table Art Live')).toBeVisible();
  });

  it('never re-locks verified designs while a background reconciliation is in flight', async () => {
    mocks.unlockResult = Promise.resolve({
      data: [{ category: 'theme_id', asset_id: 'neon-blue' }],
      error: null,
    });
    renderStudio();
    expect(await screen.findByRole('button', { name: 'Neon Ice' })).toBeEnabled();

    const refresh = deferred<{ data: unknown[]; error: unknown }>();
    mocks.unlockResult = refresh.promise;
    act(() => {
      mocks.entitlementInsert?.({
        new: { user_id: 'user-1', category: 'table_id', asset_id: 'neon_city' },
      });
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 350));
    });

    expect(screen.getByRole('button', { name: 'Neon Ice' })).toBeEnabled();
    expect(screen.getByText('Table Art Live')).toBeVisible();
    await act(async () => {
      refresh.resolve({
        data: [
          { category: 'theme_id', asset_id: 'neon-blue' },
          { category: 'table_id', asset_id: 'neon_city' },
        ],
        error: null,
      });
      await refresh.promise;
    });
  });

  it('re-reads ownership every two seconds while the entitlement channel is not subscribed', async () => {
    fakeIntervals();
    mocks.autoEntitlementSubscribe = false;
    renderStudio();
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'House Classic' })).toBeEnabled()
    );
    fireEvent.click(screen.getByRole('tab', { name: 'Tables' }));
    expect(
      screen.getByRole('button', { name: 'Neon City, Purchase Or VIP Required' })
    ).toBeEnabled();

    // Still linking: the read is the only path, so it runs at the fast cadence.
    mocks.unlockResult = Promise.resolve({
      data: [{ category: 'table_id', asset_id: 'neon_city' }],
      error: null,
    });
    act(() => {
      vi.advanceTimersByTime(2_000);
    });
    expect(await screen.findByRole('button', { name: 'Neon City' })).toBeEnabled();

    // Live, then dropped: the fast cadence resumes the moment it drops.
    act(() => mocks.entitlementStatus?.('SUBSCRIBED'));
    expect(await screen.findByText('Table Art Live')).toBeVisible();
    act(() => mocks.entitlementStatus?.('CHANNEL_ERROR'));
    expect(await screen.findByText('Live Unlock Updates Are Disconnected')).toBeVisible();
    mocks.unlockResult = Promise.resolve({
      data: [
        { category: 'table_id', asset_id: 'neon_city' },
        { category: 'theme_id', asset_id: 'neon-blue' },
      ],
      error: null,
    });
    fireEvent.click(screen.getByRole('tab', { name: 'Looks' }));
    act(() => {
      vi.advanceTimersByTime(2_000);
    });
    expect(await screen.findByRole('button', { name: 'Neon Ice' })).toBeEnabled();
  });

  it('reconciles ownership after subscription before declaring Table Art live', async () => {
    mocks.autoEntitlementSubscribe = false;
    renderStudio();
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'House Classic' })).toBeEnabled()
    );

    expect(screen.getByText('Linking...')).toBeVisible();
    expect(screen.queryByText('Table Art Live')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('tab', { name: 'Tables' }));
    expect(
      screen.getByRole('button', { name: 'Neon City, Purchase Or VIP Required' })
    ).toBeEnabled();

    mocks.unlockResult = Promise.resolve({
      data: [{ category: 'table_id', asset_id: 'neon_city' }],
      error: null,
    });
    act(() => mocks.entitlementStatus?.('SUBSCRIBED'));

    await waitFor(() => expect(screen.getByRole('button', { name: 'Neon City' })).toBeEnabled());
    expect(await screen.findByText('Table Art Live')).toBeVisible();
  });

  it('clears ownership loading when a slow snapshot succeeds during a newer refresh', async () => {
    mocks.autoEntitlementSubscribe = false;
    renderStudio();
    const studio = await screen.findByRole('dialog', { name: 'Make The Table Yours' });
    const grid = studio.querySelector('.theme-modal__grid');
    expect(grid).not.toBeNull();
    await waitFor(() => expect(grid).toHaveAttribute('aria-busy', 'false'));

    const firstRefresh = deferred<{ data: unknown[]; error: null }>();
    mocks.unlockResult = firstRefresh.promise;
    act(() => mocks.entitlementStatus?.('SUBSCRIBED'));
    await waitFor(() => expect(grid).toHaveAttribute('aria-busy', 'true'));

    // Keep the next (focus) reconciliation pending. The first valid snapshot
    // is no longer the newest request when it returns, but it still proves the
    // same user's monotonic ownership ledger is readable and must clear busy.
    const newerRefresh = deferred<{ data: unknown[]; error: null }>();
    await act(async () => {
      mocks.unlockResult = newerRefresh.promise;
      window.dispatchEvent(new Event('focus'));
      await new Promise((resolve) => setTimeout(resolve, 100));
    });
    await act(async () => {
      firstRefresh.resolve({ data: [], error: null });
      await firstRefresh.promise;
    });

    await waitFor(() => expect(grid).toHaveAttribute('aria-busy', 'false'));

    await act(async () => {
      newerRefresh.resolve({ data: [], error: null });
      await newerRefresh.promise;
    });
  });

  it('does not claim a completed purchase was applied when the appearance save fails', async () => {
    mocks.applyAppearance.mockResolvedValue({ ok: false, error: new Error('save failed') });
    renderStudio();
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'House Classic' })).toBeEnabled()
    );
    fireEvent.click(screen.getByRole('tab', { name: 'Tables' }));
    fireEvent.click(screen.getByRole('button', { name: 'Neon City, Purchase Or VIP Required' }));
    fireEvent.click(await screen.findByRole('button', { name: /Buy For 350/ }));

    await waitFor(() =>
      expect(mocks.toast.success).toHaveBeenCalledWith('Neon City Purchased', { vital: true })
    );
    expect(mocks.toast.success).not.toHaveBeenCalledWith('Neon City Purchased And Applied', {
      vital: true,
    });
    expect(mocks.toast.error).toHaveBeenCalledWith('Could Not Save Your Theme. Please Try Again.');
  });

  it('applies interface mode immediately and persists it to the signed-in account', async () => {
    renderStudio();
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'House Classic' })).toBeEnabled()
    );

    fireEvent.click(screen.getByRole('button', { name: 'Light' }));

    expect(useSettingsStore.getState().theme).toBe('light');
    await waitFor(() => expect(mocks.persistMode).toHaveBeenCalledWith('user-1', 'light'));
  });

  it('can choose explicit Light while Auto currently resolves to Light', async () => {
    useSettingsStore.setState({ theme: 'light', themePreference: 'auto' });
    renderStudio();
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'House Classic' })).toBeEnabled()
    );
    fireEvent.click(screen.getByRole('button', { name: 'Light' }));
    await waitFor(() => expect(mocks.persistMode).toHaveBeenCalledWith('user-1', 'light'));
    expect(useSettingsStore.getState().themePreference).toBe('light');
  });
  it('does not roll another account back after a delayed mode failure', async () => {
    const pending = deferred<{ ok: false; error: Error }>();
    mocks.persistMode.mockReturnValue(pending.promise);
    const view = renderStudio();
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'House Classic' })).toBeEnabled()
    );
    fireEvent.click(screen.getByRole('button', { name: 'Light' }));
    view.rerender(<ThemeSettingsModal isOpen onClose={vi.fn()} userId="user-2" isVip={false} />);
    useSettingsStore.setState({ theme: 'light', themePreference: 'auto' });
    await act(async () => {
      pending.resolve({ ok: false, error: new Error('old write failed') });
      await pending.promise;
    });
    expect(useSettingsStore.getState().themePreference).toBe('auto');
    expect(mocks.toast.error).not.toHaveBeenCalled();
  });
  it('keeps interface mode selected when account persistence fails', async () => {
    mocks.persistMode.mockResolvedValue({ ok: false, error: new Error('write failed') });
    renderStudio();
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'House Classic' })).toBeEnabled()
    );

    fireEvent.click(screen.getByRole('button', { name: 'Light' }));

    await waitFor(() => expect(useSettingsStore.getState().theme).toBe('light'));
    expect(mocks.toast.error).toHaveBeenCalledWith(
      'Interface Mode Saved On This Device Only. Could Not Sync To Your Account.'
    );
  });

  it('keeps an open studio synchronized with live changes for the same account and bucket', async () => {
    renderStudio();
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'House Classic' })).toBeEnabled()
    );

    act(() => {
      masterBus.emit('UI_THEME_CHANGED', {
        key: 'ALL',
        value: { button_id: 'blue-crystal', cards_id: 'classic_blue' },
        userId: 'user-1',
      });
    });

    expect(screen.getByTestId('gameplay-preview')).toHaveAttribute(
      'data-button-theme',
      'blue-crystal'
    );
    expect(screen.getByTestId('gameplay-preview')).toHaveAttribute(
      'data-card-back',
      'classic_blue'
    );

    act(() => {
      masterBus.emit('UI_THEME_CHANGED', {
        key: 'ALL',
        value: { button_id: 'red-d-gear' },
        userId: 'somebody-else',
      });
      masterBus.emit('UI_THEME_CHANGED', {
        key: 'PLO',
        value: { button_id: 'gray-d-gear' },
        userId: 'user-1',
      });
    });

    expect(screen.getByTestId('gameplay-preview')).toHaveAttribute(
      'data-button-theme',
      'blue-crystal'
    );
  });

  it('repairs an open studio when the appearance realtime event was entirely missed', async () => {
    fakeIntervals();
    renderStudio();
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'House Classic' })).toBeEnabled()
    );
    expect(screen.getByTestId('gameplay-preview')).toHaveAttribute(
      'data-table-theme',
      'classic_green'
    );
    // Opening reads the row once, and once more when the appearance channel
    // reports SUBSCRIBED (the catch-up read for anything missed while it
    // connected). Under a loaded CI runner that second read could start after
    // the row below was swapped, so it read 'ocean_blue' inside the window that
    // asserts nothing is read (Client Unit Tests shard 3, PRs #12341 and #12346,
    // 2026-11-28; measured: 1 read at the swap in the failing run, 2 otherwise).
    // Swap the row only once both opening reads are done.
    await waitFor(() => expect(mocks.themeReads).toBe(2));
    await act(async () => {
      await mocks.themeResult;
    });

    mocks.themeResult = Promise.resolve({
      data: [
        {
          ...savedTheme,
          theme_id: 'ocean-suite',
          table_id: 'ocean_blue',
          background_id: 'royal_indigo',
          button_id: 'classic-white',
          cards_id: 'classic_blue',
          updated_at: '2026-08-31T13:30:00.000Z',
        },
      ],
      error: null,
    });

    // Live channel: no two-second snapshot any more, only the safety read.
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 2_100));
    });
    expect(screen.getByTestId('gameplay-preview')).toHaveAttribute(
      'data-table-theme',
      'classic_green'
    );
    act(() => {
      vi.advanceTimersByTime(REALTIME_SAFETY_POLL_MS);
    });
    await waitFor(
      () =>
        expect(screen.getByTestId('gameplay-preview')).toHaveAttribute(
          'data-table-theme',
          'ocean_blue'
        ),
      { timeout: 3_500 }
    );
    expect(screen.getByTestId('gameplay-preview')).toHaveAttribute(
      'data-background-theme',
      'royal_indigo'
    );
    expect(screen.getByText('Table Art Live')).toBeVisible();
  });

  it('keeps the authoritative repair active for an open studio on a hidden second device', async () => {
    fakeIntervals();
    const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
    try {
      renderStudio();
      await waitFor(() =>
        expect(screen.getByRole('button', { name: 'House Classic' })).toBeEnabled()
      );
      expect(screen.getByTestId('gameplay-preview')).toHaveAttribute(
        'data-table-theme',
        'classic_green'
      );

      // Model a Postgres Changes frame that the backgrounded device never
      // received. The durable snapshot must still repair its open preview.
      mocks.themeResult = Promise.resolve({
        data: [
          {
            ...savedTheme,
            theme_id: 'ocean-suite',
            table_id: 'ocean_blue',
            background_id: 'royal_indigo',
            button_id: 'classic-white',
            cards_id: 'classic_blue',
            updated_at: '2026-08-31T13:30:00.000Z',
          },
        ],
        error: null,
      });

      act(() => {
        vi.advanceTimersByTime(REALTIME_SAFETY_POLL_MS);
      });
      await waitFor(
        () =>
          expect(screen.getByTestId('gameplay-preview')).toHaveAttribute(
            'data-table-theme',
            'ocean_blue'
          ),
        { timeout: 3_500 }
      );
      expect(screen.getByTestId('gameplay-preview')).toHaveAttribute(
        'data-background-theme',
        'royal_indigo'
      );
    } finally {
      visibility.mockRestore();
    }
  });

  it('does not let an in-flight appearance snapshot roll back a newer realtime change', async () => {
    fakeIntervals();
    renderStudio();
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'House Classic' })).toBeEnabled()
    );

    const staleRefresh = deferred<{ data: unknown[]; error: null }>();
    mocks.themeResult = staleRefresh.promise;
    await act(async () => {
      vi.advanceTimersByTime(REALTIME_SAFETY_POLL_MS);
      await new Promise((resolve) => setTimeout(resolve, 100));
    });

    act(() => {
      masterBus.emit('UI_THEME_CHANGED', {
        key: 'ALL',
        value: {
          theme_id: 'ocean-suite',
          table_id: 'ocean_blue',
          background_id: 'royal_indigo',
          cards_id: 'classic_blue',
        },
        userId: 'user-1',
        updatedAt: '2026-08-31T13:31:00.000Z',
      });
    });
    expect(screen.getByTestId('gameplay-preview')).toHaveAttribute(
      'data-table-theme',
      'ocean_blue'
    );

    // A focus refresh shares the still-pending SELECT. It must retain that
    // read's original mutation revision, from before the realtime change.
    act(() => window.dispatchEvent(new Event('focus')));
    await act(async () => {
      staleRefresh.resolve({ data: [savedTheme], error: null });
      await staleRefresh.promise;
    });
    expect(screen.getByTestId('gameplay-preview')).toHaveAttribute(
      'data-table-theme',
      'ocean_blue'
    );
  });
});
