import { act, renderHook, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, afterEach, expect, it, vi } from 'vitest';
import type { ReactNode } from 'react';
const state = vi.hoisted(() => ({
  row: null as null | { value: unknown },
  writes: [] as any[],
  error: null as unknown,
  read: null as Promise<any> | null,
  revision: 0,
  bases: [] as unknown[],
  remote: null as null | { value: boolean; revision: number },
}));
vi.mock('../../src/lib/supabase', () => ({
  supabase: {
    from: () => ({
      select: () => {
        const builder = {
          eq: () => builder,
          maybeSingle: () => state.read ?? Promise.resolve({ data: state.row, error: null }),
        };
        return builder;
      },
    }),
    /* fn_save_page_preferences (2026-11-05): every write goes through the
       revision-checked function; the row it records is what the old upsert
       recorded, so each assertion below still names exactly what was saved. */
    rpc: async (fn: string, args: any) => {
      const { useUserStore } = await import('../../src/stores/useUserStore');
      const user = useUserStore.getState().user?.id;
      if (fn !== 'fn_save_page_preferences') return { data: null, error: { message: fn } };
      const c = args.p_changes[0];
      state.bases.push(c.base);
      state.writes.push({ user_id: user, preference_key: c.field, value: c.value });
      if (state.remote && (c.base == null || c.base < state.remote.revision)) {
        return {
          data: { ok: true, results: [{ field: c.field, status: 'conflict', ...state.remote }] },
          error: null,
        };
      }
      if (state.error) return { data: null, error: state.error };
      state.revision += 1;
      return {
        data: {
          ok: true,
          results: [
            { field: c.field, status: 'applied', revision: state.revision, value: c.value },
          ],
        },
        error: null,
      };
    },
  },
}));
vi.mock('../../src/utils/errorReporter', () => ({ reportError: vi.fn() }));
import { useUserStore } from '../../src/stores/useUserStore';
import { usePlayerPreference } from '../../src/hooks/usePlayerPreference';
import { readTableSettingIntent } from '../../src/lib/tableSettingIntents';
import { notePagePreferenceRevision } from '../../src/lib/pagePreferenceSave';
const wrapper = ({ children }: { children: ReactNode }) => <MemoryRouter>{children}</MemoryRouter>;
beforeEach(() => {
  localStorage.clear();
  state.row = null;
  state.writes = [];
  state.bases = [];
  state.remote = null;
  state.error = null;
  state.read = null;
  useUserStore.setState({ user: { id: 'preference-a' } as any });
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});
it('saves a selection immediately and restores it after remount without writing defaults', async () => {
  const first = renderHook(() => usePlayerPreference('history:filter', 'all'), { wrapper });
  act(() => first.result.current[1]('mine'));
  expect(localStorage.getItem('ca_player_preference:preference-a:history:filter:global')).toBe(
    '"mine"'
  );
  first.unmount();
  await waitFor(() => expect(state.writes).toHaveLength(1));
  const second = renderHook(() => usePlayerPreference('history:filter', 'all'), { wrapper });
  expect(second.result.current[0]).toBe('mine');
  await act(async () => {});
  expect(state.writes).toHaveLength(1);
});
it('does not replace a newer selection when an older read arrives', async () => {
  let reply!: (value: any) => void;
  state.read = new Promise((resolve) => {
    reply = resolve;
  });
  const { result, unmount } = renderHook(() => usePlayerPreference('history:sort', 'recent'), {
    wrapper,
  });
  act(() => result.current[1]('largest'));
  await act(async () => {
    reply({ data: { value: 'recent' }, error: null });
  });
  expect(result.current[0]).toBe('largest');
  unmount();
  await act(async () => {});
});
it('keeps failed account saves pending across remount and refuses another account cache', async () => {
  state.error = { message: 'offline' };
  const first = renderHook(() => usePlayerPreference('history:filter', 'all'), { wrapper });
  act(() => first.result.current[1]('mine'));
  first.unmount();
  await waitFor(() => expect(state.writes).toHaveLength(1));
  expect(readTableSettingIntent('preference-a', 'page:history:filter:global')).not.toBeNull();
  state.row = { value: 'all' };
  const second = renderHook(() => usePlayerPreference('history:filter', 'all'), { wrapper });
  expect(second.result.current[0]).toBe('mine');
  await act(async () => {});
  act(() => useUserStore.setState({ user: { id: 'preference-b' } as any }));
  expect(second.result.current[0]).toBe('all');
});
it('flushes one final debounced preference value instead of writing every keystroke', async () => {
  vi.useFakeTimers();
  const { result, unmount } = renderHook(() => usePlayerPreference('history:view', ''), {
    wrapper,
  });
  act(() => {
    for (const value of ['a', 'ab', 'abc']) result.current[1](value);
  });
  expect(state.writes).toHaveLength(0);
  await act(async () => {
    await vi.advanceTimersByTimeAsync(500);
  });
  expect(state.writes.map((row) => row.value)).toEqual(['abc']);
  unmount();
});

it('keeps closed mounted consumers synchronized without an older read undoing the gesture', async () => {
  let reply!: (value: any) => void;
  state.read = new Promise((resolve) => {
    reply = resolve;
  });
  const a = renderHook(() => usePlayerPreference('studio:game', 'ALL'), { wrapper });
  const b = renderHook(() => usePlayerPreference('studio:game', 'ALL'), { wrapper });
  act(() => a.result.current[1]('PLO'));
  expect(b.result.current[0]).toBe('PLO');
  await act(async () => {
    reply({ data: { value: 'ALL' }, error: null });
  });
  expect(a.result.current[0]).toBe('PLO');
  expect(b.result.current[0]).toBe('PLO');
  a.unmount();
  b.unmount();
  await waitFor(() => expect(state.writes).toHaveLength(1));
});

it('flushes the selected value before logout instead of losing the debounce window', async () => {
  const { flushPreferencesBeforeLogout } = await import('../../src/lib/tableSettingIntents');
  const view = renderHook(() => usePlayerPreference('instant:logout', 'all'), { wrapper });
  act(() => view.result.current[1]('mine'));
  expect(state.writes).toHaveLength(0);
  await act(async () => {
    await flushPreferencesBeforeLogout('preference-a');
  });
  expect(state.writes).toEqual([
    {
      user_id: 'preference-a',
      preference_key: 'instant:logout:global',
      value: 'mine',
    },
  ]);
  expect(readTableSettingIntent('preference-a', 'page:instant:logout:global')).toBeNull();
  view.unmount();
});

it('never lets an older mounted consumer overwrite a newer already-flushed choice', async () => {
  vi.useFakeTimers();
  const older = renderHook(() => usePlayerPreference('studio:flush-order', 'ALL'), { wrapper });
  const newer = renderHook(() => usePlayerPreference('studio:flush-order', 'ALL'), { wrapper });
  act(() => older.result.current[1]('PLO'));
  act(() => newer.result.current[1]('HOLDEM'));
  newer.unmount();
  await act(async () => {});
  expect(state.writes.map((row) => row.value)).toEqual(['HOLDEM']);
  expect(readTableSettingIntent('preference-a', 'page:studio:flush-order:global')).toBeNull();
  await act(async () => {
    await vi.advanceTimersByTimeAsync(500);
  });
  expect(state.writes.map((row) => row.value)).toEqual(['HOLDEM']);
  expect(older.result.current[0]).toBe('HOLDEM');
  older.unmount();
});

it('still saves the latest choice when browser journal storage is unavailable', async () => {
  const view = renderHook(() => usePlayerPreference('studio:unavailable-storage', 'ALL'), {
    wrapper,
  });
  act(() => view.result.current[1]('HOLDEM'));
  const store = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
    throw new Error('quota');
  });
  act(() => view.result.current[1]('PLO'));
  view.unmount();
  await waitFor(() => expect(state.writes.map((row) => row.value)).toEqual(['PLO']));
  store.mockRestore();
});

it('retires an older local debounce when a different tab confirms a newer choice', async () => {
  vi.useFakeTimers();
  const view = renderHook(() => usePlayerPreference('studio:other-tab', 'ALL'), { wrapper });
  act(() => view.result.current[1]('PLO'));
  act(() => {
    window.dispatchEvent(
      new StorageEvent('storage', {
        key: 'ca_player_preference:preference-a:studio:other-tab:global',
        newValue: JSON.stringify('HOLDEM'),
      })
    );
  });
  expect(view.result.current[0]).toBe('HOLDEM');
  await act(async () => {
    await vi.advanceTimersByTimeAsync(500);
  });
  expect(state.writes).toHaveLength(0);
  view.unmount();
  expect(state.writes).toHaveLength(0);
});

it('keeps an offline notification gesture pending and saves that same intent once on reconnect', async () => {
  vi.useFakeTimers();
  const online = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
  const view = renderHook(() => usePlayerPreference('NotificationsPage:filter', 'unread'), {
    wrapper,
  });
  act(() => view.result.current[1]('all'));
  const intent = readTableSettingIntent('preference-a', 'page:NotificationsPage:filter:global');
  expect(intent?.value).toBe('all');
  await act(async () => {
    await vi.advanceTimersByTimeAsync(500);
  });
  expect(view.result.current[0]).toBe('all');
  expect(state.writes).toHaveLength(0);
  expect(readTableSettingIntent('preference-a', 'page:NotificationsPage:filter:global')).toEqual(
    intent
  );
  online.mockReturnValue(true);
  await act(async () => {
    window.dispatchEvent(new Event('online'));
    window.dispatchEvent(new Event('online'));
  });
  expect(state.writes).toEqual([
    {
      user_id: 'preference-a',
      preference_key: 'NotificationsPage:filter:global',
      value: 'all',
    },
  ]);
  expect(readTableSettingIntent('preference-a', 'page:NotificationsPage:filter:global')).toBeNull();
  view.unmount();
  online.mockRestore();
});

it('resumes a remounted offline notification intent only for its current account', async () => {
  vi.useFakeTimers();
  const online = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
  const first = renderHook(() => usePlayerPreference('NotificationsPage:filter', 'unread'), {
    wrapper,
  });
  act(() => first.result.current[1]('all'));
  const intent = readTableSettingIntent('preference-a', 'page:NotificationsPage:filter:global');
  first.unmount();
  const next = renderHook(() => usePlayerPreference('NotificationsPage:filter', 'unread'), {
    wrapper,
  });
  expect(next.result.current[0]).toBe('all');
  expect(state.writes).toHaveLength(0);
  act(() => useUserStore.setState({ user: { id: 'preference-b' } as any }));
  online.mockReturnValue(true);
  await act(async () => {
    window.dispatchEvent(new Event('online'));
  });
  expect(state.writes).toHaveLength(0);
  expect(readTableSettingIntent('preference-a', 'page:NotificationsPage:filter:global')).toEqual(
    intent
  );
  act(() => useUserStore.setState({ user: { id: 'preference-a' } as any }));
  await act(async () => {});
  expect(state.writes).toEqual([
    {
      user_id: 'preference-a',
      preference_key: 'NotificationsPage:filter:global',
      value: 'all',
    },
  ]);
  next.unmount();
  online.mockRestore();
});

it('resumes the same failed notification save on reconnect without remounting', async () => {
  vi.useFakeTimers();
  state.error = { message: 'connection lost' };
  const view = renderHook(
    () => usePlayerPreference('NotificationsPage:reconnect-filter', 'unread'),
    {
      wrapper,
    }
  );
  act(() => view.result.current[1]('all'));
  const intent = readTableSettingIntent(
    'preference-a',
    'page:NotificationsPage:reconnect-filter:global'
  );
  await act(async () => {
    await vi.advanceTimersByTimeAsync(500);
  });
  expect(state.writes).toHaveLength(1);
  expect(
    readTableSettingIntent('preference-a', 'page:NotificationsPage:reconnect-filter:global')
  ).toEqual(intent);
  state.error = null;
  await act(async () => {
    window.dispatchEvent(new Event('online'));
  });
  expect(view.result.current[0]).toBe('all');
  expect(state.writes.map((row) => row.value)).toEqual(['all', 'all']);
  expect(
    readTableSettingIntent('preference-a', 'page:NotificationsPage:reconnect-filter:global')
  ).toBeNull();
  view.unmount();
});

it('keeps an explicit Simple selection when the initial Advanced preference arrives late', async () => {
  let resolveRead!: (result: unknown) => void;
  state.read = new Promise((resolve) => {
    resolveRead = resolve;
  });
  const view = renderHook(() => usePlayerPreference('roster:simpleMode', true, 'club'), {
    wrapper,
  });
  await act(async () => {});
  expect(view.result.current[0]).toBe(true);
  act(() => view.result.current[1](true));
  await act(async () => {
    window.dispatchEvent(new Event('pagehide'));
  });
  expect(state.writes).toEqual([]);
  await act(async () => resolveRead({ data: { value: false, revision: 7 }, error: null }));
  expect(view.result.current[0]).toBe(true);
  await waitFor(() => expect(state.bases).toEqual([7]));
  view.unmount();
  await waitFor(() => expect(state.writes.map((row) => row.value)).toEqual([true]));
});

it('hydrates Advanced without a gesture and skips a repeated choice after hydration', async () => {
  state.row = { value: false };
  const view = renderHook(() => usePlayerPreference('roster:simpleMode', true, 'hydrated'), {
    wrapper,
  });
  await waitFor(() => expect(view.result.current[0]).toBe(false));
  act(() => view.result.current[1](false));
  view.unmount();
  await act(async () => {});
  expect(state.writes).toEqual([]);
});

it('keeps a previously observed revision when Simple is selected during hydration', async () => {
  notePagePreferenceRevision('preference-a', 'roster:simpleMode:known', 3);
  let resolveRead!: (result: unknown) => void;
  state.read = new Promise((resolve) => {
    resolveRead = resolve;
  });
  const view = renderHook(() => usePlayerPreference('roster:simpleMode', true, 'known'), {
    wrapper,
  });
  await act(async () => {});
  act(() => view.result.current[1](true));
  state.remote = { value: false, revision: 7 };
  await act(async () => resolveRead({ data: state.remote, error: null }));
  await act(async () => {
    window.dispatchEvent(new Event('pagehide'));
  });
  await waitFor(() => expect(state.bases).toEqual([3]));
  expect(view.result.current[0]).toBe(false);
  view.unmount();
});

it('keeps an explicit Simple click from a cached Advanced view during its first account read', async () => {
  const key = 'roster:simpleMode:cold';
  localStorage.setItem('ca_player_preference:preference-a:' + key, 'false');
  state.remote = { value: false, revision: 9 };
  let resolveRead!: (result: unknown) => void;
  state.read = new Promise((resolve) => {
    resolveRead = resolve;
  });
  const view = renderHook(() => usePlayerPreference('roster:simpleMode', true, 'cold'), {
    wrapper,
  });
  await act(async () => {});
  expect(view.result.current[0]).toBe(false);
  act(() => view.result.current[1](true));
  await act(async () => {
    window.dispatchEvent(new Event('pagehide'));
  });
  await act(async () => resolveRead({ data: state.remote, error: null }));
  await waitFor(() => expect(state.bases).toEqual([9]));
  expect(view.result.current[0]).toBe(true);
  view.unmount();
});

it('accepts a newer remote choice made after the cold read used for a gesture', async () => {
  let resolveRead!: (result: unknown) => void;
  state.read = new Promise((resolve) => {
    resolveRead = resolve;
  });
  const view = renderHook(() => usePlayerPreference('roster:simpleMode', true, 'later'), {
    wrapper,
  });
  await act(async () => {});
  act(() => view.result.current[1](true));
  await act(async () => resolveRead({ data: { value: false, revision: 4 }, error: null }));
  state.remote = { value: false, revision: 5 };
  await act(async () => {
    window.dispatchEvent(new Event('pagehide'));
  });
  await waitFor(() => expect(view.result.current[0]).toBe(false));
  expect(state.bases).toEqual([4]);
  view.unmount();
});

it('keeps a gesture that matches the shown value when the account read arrives later', async () => {
  // Post-deploy run 42370089738: a fresh device shows the default (Simple),
  // the player taps Simple, then the account's older Advanced arrives.
  let reply!: (value: any) => void;
  state.read = new Promise((resolve) => {
    reply = resolve;
  });
  const { result, unmount } = renderHook(() => usePlayerPreference('roster:simpleMode', true), {
    wrapper,
  });
  expect(result.current[0]).toBe(true);
  act(() => result.current[1](true));
  await act(async () => {
    reply({ data: { value: false, revision: 3 }, error: null });
  });
  expect(result.current[0]).toBe(true);
  unmount();
  await waitFor(() => expect(state.writes.map((row) => row.value)).toEqual([true]));
});

it('treats re-selecting the shown value as a no-op once the account value is known', async () => {
  state.row = { value: false };
  const { result, unmount } = renderHook(() => usePlayerPreference('roster:simpleMode', true), {
    wrapper,
  });
  await waitFor(() => expect(result.current[0]).toBe(false));
  act(() => result.current[1](false));
  unmount();
  await act(async () => {});
  expect(state.writes).toHaveLength(0);
});

it('leaves an identity updater idle while the account preference is loading', async () => {
  let resolveRead!: (result: unknown) => void;
  state.read = new Promise((resolve) => {
    resolveRead = resolve;
  });
  const view = renderHook(() => usePlayerPreference('roster:simpleMode', true, 'updater'), {
    wrapper,
  });
  await act(async () => {});
  act(() => view.result.current[1]((previous) => previous));
  expect(readTableSettingIntent('preference-a', 'page:roster:simpleMode:updater')).toBeNull();
  await act(async () => resolveRead({ data: { value: false, revision: 7 }, error: null }));
  expect(view.result.current[0]).toBe(false);
  view.unmount();
  await act(async () => {});
  expect(state.writes).toEqual([]);
});

it('keeps Action Controller colors and both preset groups account-wide across mounted tables and remount', async () => {
  const { useActionControllerSettings } =
    await import('../../src/hooks/useActionControllerSettings');
  const first = renderHook(() => useActionControllerSettings(), { wrapper });
  const second = renderHook(() => useActionControllerSettings(), { wrapper });
  await act(async () => {});
  act(() => first.result.current.update({ color: 'navy' }));
  act(() => second.result.current.update({ preflop: [2, 2.2, 5, 6] }));
  act(() => first.result.current.update({ postflop: [25, 40, 60, 125] }));
  const expected = { color: 'navy', preflop: [2, 2.2, 5, 6], postflop: [25, 40, 60, 125] };
  expect(second.result.current.settings).toEqual(expected);
  first.unmount();
  second.unmount();
  await waitFor(() => expect(state.writes.at(-1)?.value).toEqual(expected));
  expect(state.writes.at(-1)?.preference_key).toBe('action-controller:global');
  const remount = renderHook(() => useActionControllerSettings(), { wrapper });
  expect(remount.result.current.settings).toEqual(expected);
  act(() => useUserStore.setState({ user: { id: 'preference-b' } as any }));
  expect(remount.result.current.settings.color).toBe('blue');
  expect(remount.result.current.settings.preflop).toEqual([2.5, 3, 3.5, 4]);
});
