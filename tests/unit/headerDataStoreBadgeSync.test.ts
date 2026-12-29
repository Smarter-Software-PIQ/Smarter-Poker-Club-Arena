import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({
  notifResponses: [] as Array<{ count: number | null; error: unknown } | Error>,
  profileResponses: [] as Array<{ data: unknown; error: unknown } | Error>,
  realtimeHandler: null as ((payload: any) => void) | null,
  subscribeStatus: null as ((status: string, err?: Error) => void) | null,
  emitted: [] as Array<[string, any]>,
  reported: [] as Array<[unknown, string]>,
}));

vi.mock('@/lib/supabase', () => {
  const nextOr = <T>(queue: Array<T | Error>, fallback: T): Promise<T> => {
    const next = queue.shift();
    if (next instanceof Error) return Promise.reject(next);
    return Promise.resolve(next ?? fallback);
  };

  const builder = (table: string) => {
    const chain: Record<string, unknown> = {};
    let orCount = 0;
    chain.select = vi.fn(() => chain);
    chain.eq = vi.fn(() => chain);
    chain.not = vi.fn(() => chain);
    chain.or = vi.fn(() => {
      if (table === 'notifications' || table === 'personal_notifications') {
        orCount += 1;
        // queryUnreadNotifications chains two .or() filters (chat + non-alert types);
        // return chain on the first call and resolve on the second (or when awaited).
        if (orCount === 1) {
          return Object.assign(chain, {
            then: (res: (v: unknown) => unknown, rej?: (e: unknown) => unknown) =>
              nextOr(state.notifResponses, { count: 0, error: null }).then(res, rej),
          });
        }
        return nextOr(state.notifResponses, { count: 0, error: null });
      }
      return chain;
    });
    chain.abortSignal = vi.fn(() => chain);
    chain.maybeSingle = vi.fn(() => nextOr(state.profileResponses, { data: null, error: null }));
    return chain;
  };

  return {
    supabase: {
      from: vi.fn((table: string) => builder(table)),
      auth: {
        getSession: vi.fn(async () => ({ data: { session: null }, error: null })),
      },
    },
  };
});

vi.mock('@/lib/subscribeRealtime', () => ({
  subscribeRealtime: vi.fn((_ch: unknown, cb: (status: string, err?: Error) => void) => {
    state.subscribeStatus = cb;
  }),
}));

vi.mock('@/utils/errorReporter', () => ({
  reportError: vi.fn((err: unknown, ctx: string) => {
    state.reported.push([err, ctx]);
  }),
}));

vi.mock('@/core/MasterBus', () => ({
  masterBus: {
    emit: vi.fn((event: string, payload: unknown) => {
      state.emitted.push([event, payload]);
    }),
    subscribe: vi.fn(() => () => {}),
    getOrCreateChannel: vi.fn(() => ({
      on: vi.fn(function (
        this: unknown,
        _type: string,
        _filter: unknown,
        cb: (payload: any) => void
      ) {
        state.realtimeHandler = cb;
        return this;
      }),
      subscribe: vi.fn(),
    })),
    removeRegisteredChannel: vi.fn(),
  },
}));

const USER = '47965354-0e56-43ef-931c-ddaab82af765';

async function freshStore() {
  vi.resetModules();
  const mod = await import('@/stores/useHeaderDataStore');
  return mod.useHeaderDataStore;
}

describe('useHeaderDataStore badge & error resilience', () => {
  let setAppBadge: ReturnType<typeof vi.fn>;
  let clearAppBadge: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    localStorage.clear();
    state.notifResponses = [];
    state.profileResponses = [];
    state.realtimeHandler = null;
    state.subscribeStatus = null;
    state.emitted = [];
    state.reported = [];

    setAppBadge = vi.fn(async () => undefined);
    clearAppBadge = vi.fn(async () => undefined);
    Object.defineProperty(navigator, 'setAppBadge', {
      value: setAppBadge,
      configurable: true,
      writable: true,
    });
    Object.defineProperty(navigator, 'clearAppBadge', {
      value: clearAppBadge,
      configurable: true,
      writable: true,
    });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('forwards the active account referral reward to the invite dialog', async () => {
    const store = await freshStore();
    store.getState().loadOnce(USER);
    await vi.waitFor(() => expect(state.realtimeHandler).toBeTruthy());
    const row = {
      user_id: USER,
      type: 'bonus',
      data: { source: 'midway_referral', club_id: 'club-1' },
    };
    state.realtimeHandler?.({ eventType: 'INSERT', new: { ...row, user_id: 'someone-else' } });
    state.realtimeHandler?.({ eventType: 'INSERT', new: row });
    expect(state.emitted.filter(([name]) => name === 'NOTIFICATION_RECEIVED')).toEqual([
      ['NOTIFICATION_RECEIVED', { notification: row }],
    ]);
  });

  it('retains cached notificationCount and OS badge when initial notifications read returns an error', async () => {
    localStorage.setItem(`ca-notif-count:${USER}`, '5');
    localStorage.setItem(`ca-msg-count:${USER}`, '2');
    state.profileResponses = [{ data: null, error: null }];
    state.notifResponses = [
      { count: null, error: { code: '57014', message: 'statement timeout' } },
    ];

    const useHeaderDataStore = await freshStore();
    useHeaderDataStore.getState().loadOnce(USER);

    await vi.waitFor(() => {
      expect(
        state.reported.some(([, ctx]) => ctx === 'useHeaderDataStore.notification_count_fetch')
      ).toBe(true);
    });

    expect(useHeaderDataStore.getState().notificationCount).toBe(5);
    expect(localStorage.getItem(`ca-notif-count:${USER}`)).toBe('5');
    expect(setAppBadge).toHaveBeenCalledWith(7);
    expect(clearAppBadge).not.toHaveBeenCalled();
  });

  it('syncs OS badge, emits bus events, and retains count on error during the 2s retry', async () => {
    vi.useFakeTimers();
    localStorage.setItem(`ca-notif-count:${USER}`, '4');
    localStorage.setItem(`ca-msg-count:${USER}`, '1');
    // First attempt throws to trigger the 2s retry
    state.profileResponses = [new Error('transient'), { data: null, error: null }];
    state.notifResponses = [
      { count: null, error: { code: '', message: 'Failed to fetch' } },
      { count: 9, error: null },
    ];

    const useHeaderDataStore = await freshStore();
    useHeaderDataStore.getState().loadOnce(USER);
    await vi.advanceTimersByTimeAsync(2100);

    expect(useHeaderDataStore.getState().notificationCount).toBe(9);
    expect(setAppBadge).toHaveBeenCalledWith(10);
    expect(state.emitted).toContainEqual(['NOTIFICATION_COUNT_CHANGED', { count: 9 }]);
    expect(state.emitted).toContainEqual(['UNREAD_DM_COUNT_CHANGED', { userId: USER, count: 1 }]);

    // Now verify retry preserves notificationCount when nR.error is set
    useHeaderDataStore.getState().teardown();
    vi.clearAllMocks();
    state.emitted = [];
    localStorage.setItem(`ca-notif-count:${USER}`, '6');
    const store2 = await freshStore();
    state.profileResponses = [new Error('transient'), { data: null, error: null }];
    state.notifResponses = [
      { count: 0, error: null },
      { count: null, error: { code: '500', message: 'boom' } },
    ];
    store2.getState().loadOnce(USER);
    await vi.advanceTimersByTimeAsync(2100);

    expect(store2.getState().notificationCount).toBe(6);
    expect(setAppBadge).toHaveBeenCalledWith(6);
  });

  it('zeroes badge counts when switching from user A to user B whose read fails', async () => {
    const USER_B = '99999999-0e56-43ef-931c-ddaab82af765';
    state.profileResponses = [
      { data: null, error: null },
      { data: null, error: null },
    ];
    state.notifResponses = [
      { count: 5, error: null },
      { count: null, error: { code: '57014', message: 'timeout for user B' } },
    ];

    const useHeaderDataStore = await freshStore();
    useHeaderDataStore.getState().loadOnce(USER);
    await vi.waitFor(() => {
      expect(useHeaderDataStore.getState().notificationCount).toBe(5);
    });
    expect(localStorage.getItem(`ca-notif-count:${USER}`)).toBe('5');

    // Switch directly to user B whose notification count read errors
    useHeaderDataStore.getState().loadOnce(USER_B);
    expect(useHeaderDataStore.getState().notificationCount).toBe(0);

    await vi.waitFor(() => {
      expect(
        state.reported.some(([, ctx]) => ctx === 'useHeaderDataStore.notification_count_fetch')
      ).toBe(true);
    });

    // User B must NEVER inherit user A's badge count (5)
    expect(useHeaderDataStore.getState().notificationCount).toBe(0);
    expect(localStorage.getItem(`ca-notif-count:${USER_B}`)).toBe('0');
  });

  it('ignores realtime notification count errors instead of zeroing the badge', async () => {
    vi.useFakeTimers();
    state.profileResponses = [{ data: null, error: null }];
    state.notifResponses = [
      { count: 3, error: null },
      { count: null, error: { code: '57014', message: 'timeout' } },
    ];

    const useHeaderDataStore = await freshStore();
    useHeaderDataStore.getState().loadOnce(USER);
    await vi.advanceTimersByTimeAsync(10);
    expect(useHeaderDataStore.getState().notificationCount).toBe(3);

    setAppBadge.mockClear();
    clearAppBadge.mockClear();

    // Trigger realtime payload -> schedules debounced count fetch which errors
    state.realtimeHandler?.({ eventType: 'INSERT', new: { type: 'club', user_id: USER } });
    await vi.advanceTimersByTimeAsync(1300);

    expect(useHeaderDataStore.getState().notificationCount).toBe(3);
    expect(clearAppBadge).not.toHaveBeenCalled();
  });

  it('teardown clears pending count timers and zeroes the OS PWA badge', async () => {
    vi.useFakeTimers();
    state.profileResponses = [{ data: null, error: null }];
    state.notifResponses = [
      { count: 4, error: null },
      { count: 8, error: null },
    ];

    const useHeaderDataStore = await freshStore();
    useHeaderDataStore.getState().loadOnce(USER);
    await vi.advanceTimersByTimeAsync(10);
    expect(useHeaderDataStore.getState().notificationCount).toBe(4);

    // Queue a debounced count timer, then log out before it fires
    state.realtimeHandler?.({ eventType: 'INSERT', new: { type: 'club', user_id: USER } });
    clearAppBadge.mockClear();
    setAppBadge.mockClear();

    useHeaderDataStore.getState().teardown();
    expect(clearAppBadge).toHaveBeenCalledTimes(1);
    expect(useHeaderDataStore.getState().notificationCount).toBe(0);

    // Advancing past debounce must not invoke the cancelled timer or re-set badge
    await vi.advanceTimersByTimeAsync(2000);
    expect(setAppBadge).not.toHaveBeenCalled();
    expect(useHeaderDataStore.getState().notificationCount).toBe(0);
  });
});
