import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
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
  rpc: vi.fn(),
  prefs: {} as Record<string, unknown>,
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
  supabase: { auth: { getSession: fx.getSession }, rpc: fx.rpc },
}));

import NotificationsPage from '@/pages/NotificationsPage';

const row = (
  id: string,
  type: string,
  title: string,
  hoursAgo: number,
  read = false,
  data: Record<string, unknown> = {}
) => ({
  id,
  user_id: 'account-a',
  type,
  title,
  actor_name: title,
  message: `${title} message ${id}.`,
  created_at: new Date(Date.parse('2026-12-12T05:00:00Z') - hoursAgo * 3600e3).toISOString(),
  read,
  is_read: read,
  link: null,
  data,
});

const ROWS = [
  row('dm', 'daily_challenge', 'Daily Missions Are Live', 0.5),
  row('b1', 'bonus', 'Bonus Landed', 1),
  row('b2', 'bonus', 'Bonus Landed', 2, true),
  row('b3', 'bonus', 'Bonus Landed', 3),
  row('ach', 'achievement', 'Achievement Unlocked', 3.5),
  row('marked', 'club_announcement', 'Club News', 4, true, { turned_off: true }),
  row('ops', 'system', 'Unintended Delay Between Hands', 4.5, false, {
    source: 'owner-real-alert',
    kind: 'hand_delay',
  }),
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
  fx.prefs = {};
  fx.rpc.mockResolvedValue({ data: {}, error: null });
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
        json: async () => ({ success: true, notifications: ROWS }),
      };
    }
    if (url === '/api/notifications/push-types' && (!init?.method || init.method === 'GET')) {
      return { ok: true, status: 200, json: async () => ({ prefs: fx.prefs }) };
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

const shownIds = (container: HTMLElement) =>
  Array.from(container.querySelectorAll('[data-notif-id]')).map((el) =>
    el.getAttribute('data-notif-id')
  );

describe('the Notifications page shows only what the player receives (Dan, 2026-12-17)', () => {
  it('never shows a turned-off type or a row stored turned off, never says Muted, and every count matches', async () => {
    fx.prefs = { achievement: false };
    const { container } = mountPage();
    await flush();
    expect(shownIds(container)).toEqual(['dm', 'b1', 'ops']);
    expect(container.textContent).not.toMatch(/Muted/);
    expect(screen.getByRole('button', { name: /^All/ })).toHaveTextContent('All 5');
    expect(screen.getByTestId('ca-notif-muted-manager-trigger')).toHaveTextContent(
      'Turned Off (1)'
    );
  });

  it('folds repeats behind the newest row and opens them on request', async () => {
    const { container } = mountPage();
    await flush();
    const key = screen.getByTestId('ca-notif-show-earlier');
    expect(key).toHaveTextContent('Show 2 Earlier Like This (1 Unread)');
    fireEvent.click(key);
    await flush();
    expect(shownIds(container)).toEqual(['dm', 'b1', 'b2', 'b3', 'ach', 'ops']);
  });

  it('snoozes a type through the database and hides it at once', async () => {
    const { container } = mountPage();
    await flush();
    fireEvent.click(
      container.querySelector('[data-notif-id="dm"] .ca-notif__options') as HTMLElement
    );
    await flush();
    fireEvent.click(screen.getByTestId('ca-notif-snooze-hour'));
    await flush();
    expect(fx.rpc).toHaveBeenCalledWith('set_notification_snooze', {
      p_key: 'daily_challenge',
      p_until: new Date(Date.parse('2026-12-12T06:00:00Z')).toISOString(),
    });
    expect(shownIds(container)).not.toContain('dm');
  });

  it('turns only the phone push off, keeping the row', async () => {
    const { container } = mountPage();
    await flush();
    fireEvent.click(
      container.querySelector('[data-notif-id="b1"] .ca-notif__options') as HTMLElement
    );
    await flush();
    fireEvent.click(screen.getByTestId('ca-notif-phone-toggle'));
    await flush();
    expect(fx.rpc).toHaveBeenCalledWith('set_notification_phone_pref', {
      p_key: 'bonus',
      p_enabled: false,
    });
    expect(shownIds(container)).toContain('b1');
  });

  it('turns one ops alert kind off by its own switch, never the System switch', async () => {
    const { container } = mountPage();
    await flush();
    fireEvent.click(
      container.querySelector('[data-notif-id="ops"] .ca-notif__options') as HTMLElement
    );
    await flush();
    fireEvent.click(
      screen.getByRole('button', {
        name: /Don't Receive Ops Alerts: Delay Between Hands Notifications/,
      })
    );
    await flush();
    expect(fx.rpc).toHaveBeenCalledWith('set_push_type_pref', {
      p_key: 'ops_hand_delay',
      p_enabled: false,
    });
    expect(
      fx.fetch.mock.calls.some(
        ([u, i]) => u === '/api/notifications/push-types' && i?.method === 'PATCH'
      )
    ).toBe(false);
    expect(shownIds(container)).not.toContain('ops');
  });
});
