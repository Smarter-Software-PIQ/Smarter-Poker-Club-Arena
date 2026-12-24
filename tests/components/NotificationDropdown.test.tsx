import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  user: { id: 'user-a' } as { id: string } | null,
  getSession: vi.fn(),
  selectCalls: [] as Array<{ cols: string; userId: unknown }>,
  fallbackRows: [] as any[],
  updateCalls: [] as Array<{ payload: unknown; filters: Array<[string, unknown]> }>,
  masterBusEmit: vi.fn(),
}));

vi.mock('../../src/hooks/useAuthUser', () => ({
  useAuthUser: () => ({ user: mocks.user }),
}));

vi.mock('../../src/hooks/useMasterBusChannel', () => ({
  useMasterBusChannel: vi.fn(),
}));

vi.mock('../../src/hooks/useMasterBusSubscription', () => ({
  useMasterBusSubscription: vi.fn(),
}));

vi.mock('../../src/core/MasterBus', () => ({
  masterBus: {
    emit: mocks.masterBusEmit,
  },
}));

vi.mock('../../src/lib/openExternal', () => ({
  leaveForHub: vi.fn(),
  openInBrowser: vi.fn(),
}));

vi.mock('../../src/lib/supabase', () => ({
  supabase: {
    auth: {
      getSession: mocks.getSession,
    },
    from: vi.fn(() => ({
      select: vi.fn((cols: string) => {
        const entry = { cols, userId: undefined as unknown };
        mocks.selectCalls.push(entry);
        const chain: Record<string, any> = {};
        chain.eq = vi.fn((_col: string, val: unknown) => {
          entry.userId = val;
          return chain;
        });
        chain.or = vi.fn(() => chain);
        chain.order = vi.fn(() => chain);
        chain.limit = vi.fn(async () => ({ data: mocks.fallbackRows, error: null }));
        return chain;
      }),
      update: vi.fn((payload: unknown) => {
        const record = { payload, filters: [] as Array<[string, unknown]> };
        mocks.updateCalls.push(record);
        const chain: Record<string, any> = {
          eq(col: string, val: unknown) {
            record.filters.push([col, val]);
            return chain;
          },
          or(expr: string) {
            record.filters.push(['or', expr]);
            return chain;
          },
          then(resolve: (v: unknown) => unknown, reject?: (e: unknown) => unknown) {
            return Promise.resolve({ error: null }).then(resolve, reject);
          },
        };
        return chain;
      }),
    })),
  },
}));

import NotificationDropdown from '../../src/components/navigation/NotificationDropdown';

function makeRow(id: string, title: string, overrides: Record<string, unknown> = {}) {
  return {
    id,
    type: 'club',
    title,
    message: `${title} body`,
    read: false,
    is_read: false,
    created_at: new Date().toISOString(),
    link: null,
    ...overrides,
  };
}

describe('NotificationDropdown hardening', () => {
  beforeEach(() => {
    mocks.user = { id: 'user-a' };
    mocks.selectCalls = [];
    mocks.fallbackRows = [];
    mocks.updateCalls = [];
    mocks.masterBusEmit.mockReset();
    mocks.getSession.mockReset();
    mocks.getSession.mockImplementation(async () => ({
      data: {
        session: mocks.user ? { access_token: 'tok', user: { id: mocks.user.id } } : null,
      },
      error: null,
    }));
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('prevents a stale account fetch from overwriting the newly signed-in account and resets on logout', async () => {
    let resolveUserA!: (res: unknown) => void;
    let resolveUserB!: (res: unknown) => void;
    const fetchMock = vi
      .fn()
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveUserA = resolve;
          })
      )
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveUserB = resolve;
          })
      );
    vi.stubGlobal('fetch', fetchMock);

    const { rerender } = render(<NotificationDropdown />);
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));

    // Switch to user B before user A's response returns
    mocks.user = { id: 'user-b' };
    rerender(<NotificationDropdown />);
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));

    // User B resolves first
    await act(async () => {
      resolveUserB({
        ok: true,
        json: async () => ({
          success: true,
          notifications: [makeRow('b-1', 'User B Alert')],
        }),
      });
    });

    // Open dropdown to verify user B's row
    fireEvent.click(screen.getByRole('button'));
    expect(await screen.findByText('User B Alert')).toBeInTheDocument();

    // Now user A's stale response arrives — must be ignored
    await act(async () => {
      resolveUserA({
        ok: true,
        json: async () => ({
          success: true,
          notifications: [makeRow('a-1', 'User A Secret'), makeRow('a-2', 'User A Secret 2')],
        }),
      });
    });

    expect(screen.getByText('User B Alert')).toBeInTheDocument();
    expect(screen.queryByText('User A Secret')).not.toBeInTheDocument();

    // Sign out -> resets list, badge, and closes dropdown
    mocks.user = null;
    rerender(<NotificationDropdown />);
    expect(screen.queryByText('Notifications')).not.toBeInTheDocument();
  });

  it('does not schedule stagger timers if unmounted while loading', async () => {
    let resolveFetch!: (res: unknown) => void;
    vi.stubGlobal(
      'fetch',
      vi.fn(
        () =>
          new Promise((resolve) => {
            resolveFetch = resolve;
          })
      )
    );

    const { unmount } = render(<NotificationDropdown />);
    await waitFor(() => expect(resolveFetch).toBeTypeOf('function'));

    const timeoutSpy = vi.spyOn(globalThis, 'setTimeout');
    unmount();

    await act(async () => {
      resolveFetch({
        ok: true,
        json: async () => ({
          success: true,
          notifications: [makeRow('n1', 'Late Alert 1'), makeRow('n2', 'Late Alert 2')],
        }),
      });
    });

    expect(timeoutSpy).not.toHaveBeenCalled();
  });

  it('does not corrupt unread badge or emit NOTIFICATION_READ when clicking an already-read item', async () => {
    const fetchMock = vi.fn(async (url: string) => {
      if (String(url).includes('/api/notifications/mark-read')) {
        return { ok: true, json: async () => ({ success: true }) };
      }
      return {
        ok: true,
        json: async () => ({
          success: true,
          notifications: [
            makeRow('unread-1', 'Unread Item', { read: false, is_read: false }),
            makeRow('read-1', 'Already Read Item', { read: true, is_read: true }),
          ],
        }),
      };
    });
    vi.stubGlobal('fetch', fetchMock);

    render(<NotificationDropdown />);
    expect(await screen.findByText('1')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button'));
    fireEvent.click(await screen.findByText('Already Read Item'));

    await new Promise((r) => setTimeout(r, 0));
    expect(mocks.updateCalls).toHaveLength(0);
    expect(mocks.masterBusEmit).not.toHaveBeenCalled();
    expect(screen.getByText('1')).toBeInTheDocument();

    // Clicking the unread item marks it read through the authenticated endpoint
    fireEvent.click(screen.getByRole('button'));
    fireEvent.click(await screen.findByText('Unread Item'));
    await waitFor(() =>
      expect(mocks.masterBusEmit).toHaveBeenCalledWith('NOTIFICATION_READ', {
        notifId: 'unread-1',
        allRead: false,
        userId: 'user-a',
      })
    );
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/notifications/mark-read',
      expect.objectContaining({
        method: 'POST',
        headers: expect.objectContaining({ Authorization: 'Bearer tok' }),
      })
    );
  });

  it('refuses protocol-relative and non-http/non-relative destinations on notification click', async () => {
    const { leaveForHub } = await import('../../src/lib/openExternal');
    const onNavigate = vi.fn();
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        if (String(url).includes('/api/notifications/mark-read')) {
          return { ok: true, json: async () => ({ success: true }) };
        }
        return {
          ok: true,
          json: async () => ({
            success: true,
            notifications: [
              makeRow('bad-proto', 'Protocol Relative', {
                read: true,
                is_read: true,
                link: '//evil.example/phish',
              }),
              makeRow('bad-js', 'Javascript Scheme', {
                read: true,
                is_read: true,
                link: 'javascript:alert(1)',
              }),
            ],
          }),
        };
      })
    );

    render(<NotificationDropdown onNavigate={onNavigate} />);
    fireEvent.click(screen.getByRole('button'));
    fireEvent.click(await screen.findByText('Protocol Relative'));
    fireEvent.click(screen.getByRole('button'));
    fireEvent.click(await screen.findByText('Javascript Scheme'));

    expect(onNavigate).not.toHaveBeenCalled();
    expect(leaveForHub).not.toHaveBeenCalled();
  });

  it('selects read and is_read in fallback query, honours is_read, and closes on Escape', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({ ok: false }))
    );
    mocks.fallbackRows = [
      makeRow('fb-read', 'Read Via IsRead Column', { read: false, is_read: true }),
      makeRow('fb-unread', 'Still Unread', { read: false, is_read: false }),
    ];

    render(<NotificationDropdown />);
    // Only 1 unread because fb-read has is_read: true
    expect(await screen.findByText('1')).toBeInTheDocument();
    expect(mocks.selectCalls[0].cols).toContain('is_read');
    expect(mocks.selectCalls[0].userId).toBe('user-a');

    // Open dropdown, verify Escape closes it
    fireEvent.click(screen.getByRole('button'));
    expect(await screen.findByText('Notifications')).toBeInTheDocument();
    fireEvent.keyDown(document, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByText('Notifications')).not.toBeInTheDocument());
  });

  it('routes /hub/club-arena/tournaments/:id in-SPA while sending non-boundary /hub/club-arena-extra paths to leaveForHub', async () => {
    const { leaveForHub } = await import('../../src/lib/openExternal');
    const onNavigate = vi.fn();
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        if (String(url).includes('/api/notifications/mark-read')) {
          return { ok: true, json: async () => ({ success: true }) };
        }
        return {
          ok: true,
          json: async () => ({
            success: true,
            notifications: [
              makeRow('trn-link', 'Unintended Delay Alert', {
                read: true,
                is_read: true,
                link: '/hub/club-arena/tournaments/11111111-2222-4333-8444-555555555555',
              }),
              makeRow('sibling-hub', 'Sibling Hub Page', {
                read: true,
                is_read: true,
                link: '/hub/club-arena-guide',
              }),
            ],
          }),
        };
      })
    );

    render(<NotificationDropdown onNavigate={onNavigate} />);
    fireEvent.click(screen.getByRole('button'));
    fireEvent.click(await screen.findByText('Unintended Delay Alert'));
    expect(onNavigate).toHaveBeenCalledWith('/tournaments/11111111-2222-4333-8444-555555555555');

    fireEvent.click(screen.getByRole('button'));
    fireEvent.click(await screen.findByText('Sibling Hub Page'));
    expect(leaveForHub).toHaveBeenCalledWith('/hub/club-arena-guide');
    expect(onNavigate).not.toHaveBeenCalledWith('-guide');
  });

  it('CA-P4-6: renders Resolved vs Active operational status pills and routes expanded in-app Club Arena destinations', async () => {
    const { leaveForHub } = await import('../../src/lib/openExternal');
    vi.mocked(leaveForHub).mockClear();
    const onNavigate = vi.fn();
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        if (String(url).includes('/api/notifications/mark-read')) {
          return { ok: true, json: async () => ({ success: true }) };
        }
        return {
          ok: true,
          json: async () => ({
            success: true,
            notifications: [
              makeRow(
                'ops-resolved',
                'Hand Gap Watch [tournament 18f7c294-1111-4222-8333-444444444444]',
                {
                  type: 'system',
                  read: true,
                  is_read: true,
                  message:
                    'Recovered phase=deal_retain_start [table 7a8db697-8592-4c7e-8588-99ad001fb5f7]',
                  link: '/engine',
                  operational_resolution: { status: 'resolved' },
                }
              ),
              makeRow('ops-open', 'Financial Incident', {
                type: 'financial_incident',
                read: true,
                is_read: true,
                message: 'Investigating Tournament.final_table_count_unavailable',
                link: null,
                action_url: '/financial-incidents',
                data: { operational_resolution: { status: 'open' } },
              }),
            ],
          }),
        };
      })
    );

    render(<NotificationDropdown onNavigate={onNavigate} />);
    fireEvent.click(screen.getByRole('button'));

    expect(await screen.findByTestId('ca-dropdown-resolution-resolved')).toHaveTextContent(
      'Resolved'
    );
    expect(screen.getByTestId('ca-dropdown-resolution-open')).toHaveTextContent('Active');

    // Internal [tournament ...] and [table ...] tokens are stripped and =/. snake_case telemetry is humanised.
    expect(screen.getByText('Hand Gap Watch')).toBeInTheDocument();
    expect(screen.getByText('Recovered phase=Deal Retain Start')).toBeInTheDocument();
    expect(
      screen.getByText('Investigating Tournament.Final Table Count Unavailable')
    ).toBeInTheDocument();

    fireEvent.click(screen.getByText('Hand Gap Watch'));
    expect(onNavigate).toHaveBeenCalledWith('/engine');

    fireEvent.click(screen.getByRole('button'));
    fireEvent.click(await screen.findByText('Financial Incident'));
    expect(onNavigate).toHaveBeenCalledWith('/financial-incidents');
    expect(leaveForHub).not.toHaveBeenCalled();
  });

  it('CA-P5-8: subscribes to Realtime *, updates operational rows in place, coalesces background feed refresh, and silently refetches on open/visibility without flashing Loading...', async () => {
    const { useMasterBusChannel } = await import('../../src/hooks/useMasterBusChannel');
    const channelMock = vi.mocked(useMasterBusChannel);
    channelMock.mockClear();

    let feedVersion = 1;
    const fetchMock = vi.fn(async (url: string) => {
      if (String(url).includes('/api/notifications/push-types')) {
        return { ok: true, json: async () => ({ prefs: {} }) };
      }
      if (String(url).includes('/api/notifications/feed')) {
        return {
          ok: true,
          json: async () => ({
            success: true,
            notifications:
              feedVersion === 1
                ? [
                    makeRow('ops-live-1', 'Unpaid VIP Signup', {
                      type: 'operational_alert',
                      read: false,
                      is_read: false,
                      message:
                        'Paid VIP signup left unpaid. It is still open and waiting for your review.',
                      data: {
                        source: 'owner-attention',
                        alert_store: 'financial_alerts',
                        action_url: '/financial-alerts',
                      },
                      operational_resolution: { status: 'open' },
                    }),
                  ]
                : [
                    makeRow('ops-live-1', 'Unpaid VIP Signup', {
                      type: 'operational_alert',
                      read: true,
                      is_read: true,
                      message:
                        'Paid VIP signup left unpaid. It is still open and waiting for your review.',
                      data: {
                        source: 'owner-attention',
                        alert_store: 'financial_alerts',
                        action_url: '/financial-alerts',
                      },
                      operational_resolution: { status: 'resolved' },
                    }),
                  ],
          }),
        };
      }
      return { ok: true, json: async () => ({ success: true }) };
    });
    vi.stubGlobal('fetch', fetchMock);

    let nowMs = 1_766_448_500_000;
    vi.spyOn(Date, 'now').mockImplementation(() => nowMs);

    render(<NotificationDropdown />);
    expect(await screen.findByText('1')).toBeInTheDocument();

    const channelCall = channelMock.mock.calls.find(
      ([opts]) => opts.table === 'notifications'
    )?.[0];
    expect(channelCall?.event).toBe('*');

    // Open within 10s of initial fetch -> throttled (no extra /api/notifications/feed call, no Loading... flash).
    const feedCallsAfterMount = fetchMock.mock.calls.filter(([u]) =>
      String(u).includes('/api/notifications/feed')
    ).length;
    expect(feedCallsAfterMount).toBe(1);

    fireEvent.click(screen.getByRole('button'));
    expect(screen.queryByText('Loading...')).not.toBeInTheDocument();
    expect(await screen.findByTestId('ca-dropdown-resolution-open')).toHaveTextContent('Active');
    expect(
      screen.getByText('Paid VIP signup left unpaid. It is still open and waiting for your review.')
    ).toBeInTheDocument();
    expect(
      fetchMock.mock.calls.filter(([u]) => String(u).includes('/api/notifications/feed')).length
    ).toBe(1);

    // Realtime UPDATE marks row read + updates operational state and triggers coalesced background feed refresh -> Active becomes Resolved live!
    feedVersion = 2;
    await act(async () => {
      channelCall!.onPayload({
        eventType: 'UPDATE',
        new: {
          id: 'ops-live-1',
          type: 'operational_alert',
          title: 'Unpaid VIP Signup',
          message: 'Paid VIP signup left unpaid. It is still open and waiting for your review.',
          read: true,
          is_read: true,
          data: {
            source: 'owner-attention',
            alert_store: 'financial_alerts',
            action_url: '/financial-alerts',
          },
        },
      });
    });
    // Badge immediately drops to 0 from in-place UPDATE before background refresh completes!
    expect(screen.queryByText('1')).not.toBeInTheDocument();

    // Wait >150ms for coalesced operational feed refresh to complete -> pill flips to Resolved & trailing open copy becomes "Resolved."!
    await waitFor(() =>
      expect(screen.getByTestId('ca-dropdown-resolution-resolved')).toHaveTextContent('Resolved')
    );
    expect(screen.getByText('Paid VIP signup left unpaid. Resolved.')).toBeInTheDocument();
    expect(screen.queryByText('Loading...')).not.toBeInTheDocument();

    // Close, advance >= 10,000 ms, reopen -> silent refetch runs without flashing Loading...!
    const feedCallsBeforeReopen = fetchMock.mock.calls.filter(([u]) =>
      String(u).includes('/api/notifications/feed')
    ).length;
    fireEvent.click(screen.getByRole('button', { name: 'Notifications' }));
    nowMs += 15_000;
    fireEvent.click(screen.getByRole('button', { name: 'Notifications' }));
    expect(screen.queryByText('Loading...')).not.toBeInTheDocument();
    await waitFor(() =>
      expect(
        fetchMock.mock.calls.filter(([u]) => String(u).includes('/api/notifications/feed')).length
      ).toBeGreaterThan(feedCallsBeforeReopen)
    );
  });

  it('CA-P5-9: classifies operational_alert, admin_alert, owner-attention, and alert_store as steel system alerts, aliases mute targets, and routes www.smarter.poker vs external browser URLs consistently', async () => {
    const { leaveForHub, openInBrowser } = await import('../../src/lib/openExternal');
    const {
      categoriseNotification,
      formatNotificationDisplayText,
      isOperationalTelemetryNotification,
      isSameSmarterPokerHost,
      isSystemAlertNotification,
    } = await import('../../src/lib/notificationDisplay');
    const { resolveNotificationMuteTarget } = await import('../../src/lib/notificationTypeMute');
    const { navigateFromNotificationCenter } = await import('../../src/pages/NotificationCenter');

    vi.mocked(leaveForHub).mockClear();
    vi.mocked(openInBrowser).mockClear();

    // System & operational telemetry parity
    expect(isSystemAlertNotification('operational_alert')).toBe(true);
    expect(isSystemAlertNotification('admin_alert')).toBe(true);
    expect(isSystemAlertNotification('custom_notice', { source: 'owner-attention' })).toBe(true);
    expect(
      isSystemAlertNotification('custom_notice', { alert_store: 'operational_alert_events' })
    ).toBe(true);
    expect(
      isSystemAlertNotification('custom_notice', {
        operational_resolution: { status: 'open' },
      })
    ).toBe(true);
    expect(isOperationalTelemetryNotification('operational_alert')).toBe(true);
    expect(isOperationalTelemetryNotification('admin_alert')).toBe(true);
    expect(
      categoriseNotification('operational_alert', 'Tournament seat open check').dropdownIcon
    ).toBe('◆');
    expect(resolveNotificationMuteTarget({ type: 'operational_alert' })?.key).toBe('system');
    expect(resolveNotificationMuteTarget({ type: 'admin_alert' })?.key).toBe('system');

    // Resolved trailing sentence replacement matching World Hub
    expect(
      formatNotificationDisplayText(
        'Alert vip_signup_promo_chips delayed. It is still open and waiting for your review.',
        'custom_notice',
        { source: 'owner-attention', operational_resolution: { status: 'resolved' } }
      )
    ).toBe('Alert Vip Signup Promo Chips delayed. Resolved.');

    // Host recognition & routing parity across NotificationDropdown and NotificationCenter
    expect(isSameSmarterPokerHost('smarter.poker', 'localhost')).toBe(true);
    expect(isSameSmarterPokerHost('www.smarter.poker', 'localhost')).toBe(true);
    expect(isSameSmarterPokerHost('ca-static.smarter.poker', 'ca-static.smarter.poker')).toBe(true);
    expect(isSameSmarterPokerHost('stripe.com', 'smarter.poker')).toBe(false);

    const centerNav = vi.fn();
    const centerHub = vi.fn();
    expect(
      navigateFromNotificationCenter(
        {
          title: 'WWW Arena Link',
          type: 'operational_alert',
          link: 'https://www.smarter.poker/hub/club-arena/financial-alerts?tab=1',
        },
        centerNav,
        centerHub
      )
    ).toBe(true);
    expect(centerNav).toHaveBeenCalledWith('/financial-alerts?tab=1');

    expect(
      navigateFromNotificationCenter(
        {
          title: 'External Runbook',
          type: 'admin_alert',
          link: 'https://dashboard.stripe.com/payments/pi_123',
        },
        centerNav,
        centerHub
      )
    ).toBe(true);
    expect(openInBrowser).toHaveBeenCalledWith('https://dashboard.stripe.com/payments/pi_123');

    vi.mocked(openInBrowser).mockClear();
    const onNavigate = vi.fn();
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({
        ok: true,
        json: async () => ({
          success: true,
          notifications: [
            makeRow('www-arena', 'WWW Smarter Poker Alert', {
              type: 'operational_alert',
              read: true,
              is_read: true,
              link: 'https://www.smarter.poker/hub/club-arena/engine?view=gap',
            }),
            makeRow('ext-url', 'External Incident Link', {
              type: 'admin_alert',
              read: true,
              is_read: true,
              link: null,
              data: { action_url: 'https://status.supabase.com/incidents/abc' },
            }),
          ],
        }),
      }))
    );

    render(<NotificationDropdown onNavigate={onNavigate} />);
    fireEvent.click(screen.getByRole('button'));
    fireEvent.click(await screen.findByText('WWW Smarter Poker Alert'));
    expect(onNavigate).toHaveBeenCalledWith('/engine?view=gap');

    fireEvent.click(screen.getByRole('button'));
    fireEvent.click(await screen.findByText('External Incident Link'));
    expect(openInBrowser).toHaveBeenCalledWith('https://status.supabase.com/incidents/abc');
  });
});
