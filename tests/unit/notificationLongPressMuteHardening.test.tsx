import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LONG_PRESS_MS } from '@/lib/notificationTypeMute';

const fx = vi.hoisted(() => ({
  user: { id: 'account-a' } as { id: string } | null,
  getSession: vi.fn(),
  fetch: vi.fn(),
  emit: vi.fn(),
  navigate: vi.fn(),
}));

vi.mock('react-router-dom', async (importOriginal) => {
  const actual = await importOriginal<typeof import('react-router-dom')>();
  return {
    ...actual,
    useNavigate: () => fx.navigate,
  };
});
vi.mock('@/hooks/useAuthUser', () => ({ useAuthUser: () => ({ user: fx.user }) }));
vi.mock('@/hooks/useVisibilityRefresh', () => ({ useVisibilityRefresh: () => {} }));
vi.mock('@/components/notifications/PushEnableBanner', () => ({ default: () => null }));
vi.mock('@/lib/openExternal', () => ({ leaveForHub: vi.fn(), openInBrowser: vi.fn() }));
vi.mock('@/utils/errorReporter', () => ({ reportError: vi.fn() }));
vi.mock('@/core/MasterBus', () => ({
  masterBus: {
    emit: fx.emit,
    getOrCreateChannel: (name: string) => {
      const channel: Record<string, unknown> = { name, state: 'closed' };
      channel.on = () => channel;
      channel.subscribe = () => channel;
      return channel;
    },
    registerChannelFactory: vi.fn(),
    removeChannelFactory: vi.fn(),
    removeRegisteredChannel: vi.fn(),
  },
}));
vi.mock('@/lib/subscribeRealtime', () => ({ subscribeRealtime: () => {} }));
vi.mock('@/lib/supabase', () => ({
  supabase: { auth: { getSession: fx.getSession } },
}));

import NotificationsPage from '@/pages/NotificationsPage';

const FEED_ROWS = [
  {
    id: 'n-seat',
    user_id: 'account-a',
    type: 'seat_open',
    title: 'Seat Open',
    actor_name: 'Kings Club',
    message: 'Seat available at Table 4.',
    created_at: new Date('2026-12-12T04:00:00Z').toISOString(),
    read: false,
    link: '/hub/club-arena/table/table-4',
  },
  {
    id: 'n-friend',
    user_id: 'account-a',
    type: 'friend_request',
    title: 'Friend Request',
    actor_name: 'River Rat',
    message: 'Sent you a friend request.',
    created_at: new Date('2026-12-12T03:00:00Z').toISOString(),
    read: true,
    link: null,
  },
];

async function flush(ms = 0) {
  await act(async () => {
    if (ms > 0) await vi.advanceTimersByTimeAsync(ms);
    for (let i = 0; i < 8; i++) await Promise.resolve();
  });
}

function mountPage() {
  return render(
    <MemoryRouter>
      <NotificationsPage />
    </MemoryRouter>
  );
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-12-12T05:00:00Z'));
  vi.clearAllMocks();
  localStorage.clear();
  fx.user = { id: 'account-a' };
  fx.getSession.mockImplementation(async () => ({
    data: {
      session: fx.user ? { user: { id: fx.user.id }, access_token: `tok-${fx.user.id}` } : null,
    },
    error: null,
  }));
  fx.fetch.mockImplementation(async (url: string, init?: RequestInit) => {
    if (url.includes('/api/notifications/feed')) {
      return {
        ok: true,
        status: 200,
        json: async () => ({ success: true, notifications: FEED_ROWS }),
      };
    }
    if (url === '/api/notifications/push-types' && (!init?.method || init.method === 'GET')) {
      return { ok: true, status: 200, json: async () => ({ prefs: {} }) };
    }
    if (url === '/api/notifications/push-types' && init?.method === 'PATCH') {
      return { ok: true, status: 200, json: async () => ({ ok: true }) };
    }
    if (url === '/api/notifications/mark-read') {
      return { ok: true, status: 200, json: async () => ({ success: true }) };
    }
    return { ok: true, status: 200, json: async () => ({ success: true }) };
  });
  vi.stubGlobal('fetch', fx.fetch);
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('NotificationsPage long-press mute & options sheet hardening (#13261)', () => {
  it('cancels long-press timer on pointerCancel, pointerLeave, window scroll, multi-touch, and unmount', async () => {
    const { container, unmount } = mountPage();
    await flush();

    const row = container.querySelector('[data-notif-id="n-seat"]') as HTMLElement;
    expect(row).toBeTruthy();

    // Pointer cancel aborts long-press
    fireEvent.touchStart(row, { touches: [{ clientX: 50, clientY: 50 }] });
    fireEvent.pointerCancel(row);
    await flush(LONG_PRESS_MS + 50);
    expect(screen.queryByTestId('ca-notif-action-sheet')).toBeNull();

    // Pointer leave aborts long-press
    fireEvent.touchStart(row, { touches: [{ clientX: 50, clientY: 50 }] });
    fireEvent.pointerLeave(row);
    await flush(LONG_PRESS_MS + 50);
    expect(screen.queryByTestId('ca-notif-action-sheet')).toBeNull();

    // Window scroll aborts long-press
    fireEvent.touchStart(row, { touches: [{ clientX: 50, clientY: 50 }] });
    window.dispatchEvent(new Event('scroll'));
    await flush(LONG_PRESS_MS + 50);
    expect(screen.queryByTestId('ca-notif-action-sheet')).toBeNull();

    // Multi-touch aborts long-press
    fireEvent.touchStart(row, {
      touches: [
        { clientX: 50, clientY: 50 },
        { clientX: 80, clientY: 80 },
      ],
    });
    await flush(LONG_PRESS_MS + 50);
    expect(screen.queryByTestId('ca-notif-action-sheet')).toBeNull();

    // Unmount clears pending timer cleanly
    fireEvent.touchStart(row, { touches: [{ clientX: 50, clientY: 50 }] });
    unmount();
    await flush(LONG_PRESS_MS + 50);
    expect(screen.queryByTestId('ca-notif-action-sheet')).toBeNull();
  });

  it('does not leave suppressNextTapRef stuck after long-pressing a non-clickable notification', async () => {
    const { container } = mountPage();
    await flush();

    const nonClickableRow = container.querySelector('[data-notif-id="n-friend"]') as HTMLElement;
    fireEvent.touchStart(nonClickableRow, { touches: [{ clientX: 20, clientY: 20 }] });
    await flush(LONG_PRESS_MS + 10);
    expect(screen.getByTestId('ca-notif-action-sheet')).toBeTruthy();

    // Close the sheet and immediately tap the DIFFERENT clickable notification.
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByTestId('ca-notif-action-sheet')).toBeNull();

    const clickableBtn = container.querySelector(
      '[data-notif-id="n-seat"] .ca-notif__tap--clickable'
    ) as HTMLButtonElement;
    fireEvent.click(clickableBtn);
    expect(fx.navigate).toHaveBeenCalledWith('/table/table-4');
  });

  it('traps focus in options sheet and blocks Escape/backdrop/Cancel while mute RPC is busy', async () => {
    let resolvePatch!: (res: unknown) => void;
    fx.fetch.mockImplementation((url: string, init?: RequestInit) => {
      if (url.includes('/api/notifications/feed')) {
        return Promise.resolve({
          ok: true,
          status: 200,
          json: async () => ({ success: true, notifications: FEED_ROWS }),
        });
      }
      if (url === '/api/notifications/push-types' && init?.method === 'PATCH') {
        return new Promise((resolve) => {
          resolvePatch = resolve;
        });
      }
      return Promise.resolve({ ok: true, status: 200, json: async () => ({ prefs: {} }) });
    });

    mountPage();
    await flush();

    fireEvent.click(screen.getAllByRole('button', { name: 'Notification Options' })[0]);
    await flush();

    const sheet = screen.getByTestId('ca-notif-action-sheet');
    expect(sheet.getAttribute('role')).toBe('dialog');
    expect(sheet.getAttribute('aria-modal')).toBe('true');

    // Focus trap wraps Tab from last control back to first control inside the sheet.
    const cancelBtn = screen.getByRole('button', { name: 'Cancel' });
    const muteBtn = screen.getByRole('button', {
      name: /Don't Receive Seat Available Notifications/i,
    });
    cancelBtn.focus();
    fireEvent.keyDown(document, { key: 'Tab' });
    expect(document.activeElement).toBe(muteBtn);

    // Trigger mute (stays in flight) -> Escape, backdrop click, and Cancel must NOT dismiss the sheet.
    fireEvent.click(muteBtn);
    await flush();
    expect(sheet.getAttribute('aria-busy')).toBe('true');
    expect(cancelBtn).toBeDisabled();

    fireEvent.keyDown(window, { key: 'Escape' });
    fireEvent.click(sheet);
    expect(screen.getByTestId('ca-notif-action-sheet')).toBeTruthy();

    // Finish PATCH -> sheet closes and Undo bar appears with polite live region.
    await act(async () => {
      resolvePatch({ ok: true, status: 200, json: async () => ({ ok: true }) });
    });
    await flush();
    expect(screen.queryByTestId('ca-notif-action-sheet')).toBeNull();
    const undoBar = screen.getByTestId('ca-notif-mute-undo-bar');
    expect(undoBar.getAttribute('aria-live')).toBe('polite');
  });

  it('prevents double-submit on Undo via synchronous busyRef and rolls back on RPC failure', async () => {
    let patchCount = 0;
    let resolveUndo!: (res: unknown) => void;
    fx.fetch.mockImplementation((url: string, init?: RequestInit) => {
      if (url.includes('/api/notifications/feed')) {
        return Promise.resolve({
          ok: true,
          status: 200,
          json: async () => ({ success: true, notifications: FEED_ROWS }),
        });
      }
      if (url === '/api/notifications/push-types' && init?.method === 'PATCH') {
        patchCount += 1;
        if (patchCount === 1) {
          return Promise.resolve({ ok: true, status: 200, json: async () => ({ ok: true }) });
        }
        return new Promise((resolve) => {
          resolveUndo = resolve;
        });
      }
      return Promise.resolve({ ok: true, status: 200, json: async () => ({ prefs: {} }) });
    });

    mountPage();
    await flush();

    // Mute seat_open
    fireEvent.click(screen.getAllByRole('button', { name: 'Notification Options' })[0]);
    await flush();
    fireEvent.click(
      screen.getByRole('button', { name: /Don't Receive Seat Available Notifications/i })
    );
    await flush();
    expect(patchCount).toBe(1);

    // Double-click Undo synchronously before React re-renders -> only ONE Undo PATCH may fire.
    const undoBtn = screen.getByRole('button', { name: 'Undo' });
    fireEvent.click(undoBtn);
    fireEvent.click(undoBtn);
    await flush();
    expect(patchCount).toBe(2);

    // Undo PATCH fails -> Undo bar stays visible, error alert shows, and muted state stays rolled back (muted).
    await act(async () => {
      resolveUndo({ ok: false, status: 500, json: async () => ({ error: 'Server error' }) });
    });
    await flush();

    expect(screen.getByTestId('ca-notif-mute-undo-bar')).toBeTruthy();
    expect(screen.getByRole('alert')).toHaveTextContent(
      /Could Not Update Notification Preference/i
    );

    // Re-opening options sheet still reflects muted state (Turn On ...) because Undo failed.
    fx.fetch.mockImplementationOnce(async () => ({
      ok: true,
      status: 200,
      json: async () => ({ prefs: { seat_open: false } }),
    }));
    fireEvent.click(screen.getAllByRole('button', { name: 'Notification Options' })[0]);
    await flush();
    expect(
      screen.getByRole('button', { name: /Turn On Seat Available Notifications/i })
    ).toBeTruthy();
  });

  it('discards stale pref load responses and isolates state across account switches', async () => {
    let resolveSlowPrefs!: (res: unknown) => void;
    let getPrefsCount = 0;
    fx.fetch.mockImplementation((url: string, init?: RequestInit) => {
      if (url.includes('/api/notifications/feed')) {
        return Promise.resolve({
          ok: true,
          status: 200,
          json: async () => ({ success: true, notifications: FEED_ROWS }),
        });
      }
      if (url === '/api/notifications/push-types' && (!init?.method || init.method === 'GET')) {
        getPrefsCount += 1;
        if (getPrefsCount === 1) {
          return Promise.resolve({
            ok: true,
            status: 200,
            json: async () => ({ prefs: {} }),
          });
        }
        if (getPrefsCount === 2) {
          return new Promise((resolve) => {
            resolveSlowPrefs = resolve;
          });
        }
        return Promise.resolve({
          ok: true,
          status: 200,
          json: async () => ({ prefs: { seat_open: false } }),
        });
      }
      if (url === '/api/notifications/push-types' && init?.method === 'PATCH') {
        return Promise.resolve({ ok: true, status: 200, json: async () => ({ ok: true }) });
      }
      return Promise.resolve({ ok: true, status: 200, json: async () => ({ success: true }) });
    });

    const { rerender } = mountPage();
    await flush();

    // Open sheet (slow GET starts), immediately click Mute (PATCH succeeds -> seat_open muted).
    fireEvent.click(screen.getAllByRole('button', { name: 'Notification Options' })[0]);
    await flush();
    fireEvent.click(
      screen.getByRole('button', { name: /Don't Receive Seat Available Notifications/i })
    );
    await flush();
    expect(screen.getByTestId('ca-notif-mute-undo-bar')).toBeTruthy();

    // Now the stale initial GET resolves claiming nothing is muted -> must be ignored.
    await act(async () => {
      resolveSlowPrefs({ ok: true, status: 200, json: async () => ({ prefs: {} }) });
    });
    await flush();

    // Switch account -> Undo bar and muted state from account-a must NEVER bleed into account-b.
    fx.user = { id: 'account-b' };
    rerender(
      <MemoryRouter>
        <NotificationsPage />
      </MemoryRouter>
    );
    await flush();
    expect(screen.queryByTestId('ca-notif-mute-undo-bar')).toBeNull();
    expect(screen.queryByTestId('ca-notif-action-sheet')).toBeNull();
  });
});
