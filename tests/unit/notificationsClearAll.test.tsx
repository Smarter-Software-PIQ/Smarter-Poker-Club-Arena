/**
 * Clear All on the Notifications page (Dan, 2026-12-24: "add a clear all, and
 * don't put restrictions on how many notifications a user can delete").
 */
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const fx = vi.hoisted(() => ({
  user: { id: 'account-a' },
  emit: vi.fn(),
  fetch: vi.fn(),
  rows: [] as unknown[],
  clear: [] as { ok: boolean; body: unknown }[],
}));
vi.mock('../../src/hooks/useAuthUser', () => ({ useAuthUser: () => ({ user: fx.user }) }));
vi.mock('../../src/hooks/useVisibilityRefresh', () => ({ useVisibilityRefresh: () => {} }));
vi.mock('../../src/hooks/useMasterBusChannel', () => ({ useMasterBusChannel: () => undefined }));
vi.mock('../../src/components/notifications/PushEnableBanner', () => ({ default: () => null }));
vi.mock('../../src/core/MasterBus', () => ({ masterBus: { emit: fx.emit } }));
vi.mock('../../src/lib/supabase', () => ({
  supabase: {
    auth: {
      getSession: async () => ({
        data: { session: { access_token: 'token-a', user: { id: 'account-a' } } },
      }),
    },
  },
}));
import NotificationsPage from '../../src/pages/NotificationsPage';

const NEWEST = '2026-12-24T03:21:43.666799+00:00';
const row = (id: string, created_at: string, read = false) => ({
  id,
  type: 'system',
  title: id,
  message: `message ${id}`,
  read,
  created_at,
  link: null,
});
const calls = (url: string) => fx.fetch.mock.calls.filter(([u]) => String(u).startsWith(url));
const flush = () =>
  act(async () => {
    for (let i = 0; i < 30; i++) await Promise.resolve();
  });

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  fx.rows = [
    row('one', '2026-12-24T03:21:43.666100+00:00'),
    row('two', NEWEST, true),
    row('three', '2026-12-20T00:00:00+00:00'),
  ];
  fx.clear = [{ ok: true, body: { success: true, deleted: 3, done: true } }];
  fx.fetch.mockImplementation(async (url: string) => {
    if (String(url) === '/api/notifications/delete') {
      const next = fx.clear.shift()!;
      if (next.ok && (next.body as { done?: boolean }).done) fx.rows = [];
      return { ok: next.ok, json: async () => next.body };
    }
    return { ok: true, json: async () => ({ success: true, notifications: fx.rows }) };
  });
  vi.stubGlobal('fetch', fx.fetch);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

async function open() {
  render(
    <MemoryRouter>
      <NotificationsPage />
    </MemoryRouter>
  );
  await flush();
  fireEvent.click(screen.getByTestId('ca-notif-clear-all'));
}
const confirm = () =>
  screen.getByTestId('ca-notif-clear-all-sheet').querySelector('.ca-notif__clearConfirm')!;

it('asks first, and keeping them sends nothing', async () => {
  await open();
  expect(calls('/api/notifications/delete')).toHaveLength(0);
  fireEvent.click(screen.getByText('Keep Them'));
  await flush();
  expect(screen.queryByTestId('ca-notif-clear-all-sheet')).toBeNull();
  expect(calls('/api/notifications/delete')).toHaveLength(0);
});

it('clears everything in one request, bounded by the newest row on screen', async () => {
  await open();
  fireEvent.click(confirm());
  await flush();
  const sent = calls('/api/notifications/delete');
  expect(sent).toHaveLength(1);
  expect(JSON.parse(sent[0][1].body)).toEqual({ all: true, through: NEWEST });
  expect(screen.getByText('No Signals Yet')).toBeInTheDocument();
  expect(screen.queryByTestId('ca-notif-clear-all')).toBeNull();
  expect(fx.emit).toHaveBeenCalledWith('NOTIFICATION_READ', {
    notifId: null,
    allRead: true,
    userId: 'account-a',
  });
  for (const notificationId of ['one', 'two', 'three']) {
    expect(fx.emit).toHaveBeenCalledWith('NOTIFICATION_DISMISSED', {
      notificationId,
      userId: 'account-a',
    });
  }
});

it('keeps going until a very long list is finished', async () => {
  fx.clear = [
    { ok: true, body: { success: true, deleted: 5000, done: false } },
    { ok: true, body: { success: true, deleted: 3104, done: true } },
  ];
  await open();
  fireEvent.click(confirm());
  await flush();
  expect(calls('/api/notifications/delete')).toHaveLength(2);
  expect(screen.getByText('No Signals Yet')).toBeInTheDocument();
});

it('a refusal keeps every row and says so', async () => {
  fx.clear = [{ ok: false, body: { success: false } }];
  await open();
  fireEvent.click(confirm());
  await flush();
  expect(
    screen.getAllByText('Not Everything Could Be Cleared. Please Try Again.')
  ).not.toHaveLength(0);
  expect(screen.getByText('message one')).toBeInTheDocument();
  expect(fx.emit).not.toHaveBeenCalled();
});
