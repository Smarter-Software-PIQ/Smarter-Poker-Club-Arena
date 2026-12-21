/**
 * ═══════════════════════════════════════════════════════════════════════════
 *  LAW: CLIENT BOOT WAITLIST, PAIRING & OWN-PROFILE QUERY COALESCING
 * ═══════════════════════════════════════════════════════════════════════════
 *
 * Eliminates three client boot/mount PostgREST duplicate-query storms measured
 * in `PokerIQ-Production` `pg_stat_statements` (2,241,873 calls combined) while
 * preserving 100% of waitlist seat-offer speed, reconnect gap recovery, device
 * pairing responsiveness, and wallet/profile post-mutation freshness:
 *
 *   1. `GlobalWaitlistListener.tsx` (introduced in 73b1995c00b / #12923):
 *      Skips the duplicate `refreshWatchedTables()` on the initial clean
 *      `SUBSCRIBED` event when the mount refresh is in flight or completed
 *      cleanly < 2,000 ms ago for the same user with zero intervening channel
 *      errors or dirty waitlist/notification events. Reconnect `SUBSCRIBED`
 *      after `CHANNEL_ERROR` / `TIMED_OUT` / `CLOSED` or failed mount reads
 *      ALWAYS re-runs `refreshWatchedTables()`.
 *
 *   2. `src/lib/activeLogin.ts` (introduced in 995a7fae74e / #9263 and
 *      dbd5afdc9dc / #11153):
 *      Coalesces concurrent `ca_pairing_requests` reads in `startApproveListener`
 *      and `waitForPairingVerdict` and skips the duplicate initial clean
 *      `SUBSCRIBED` read when the mount/setup read is in flight or completed
 *      cleanly < 1,500 ms ago without disconnect or intervening payload/poll
 *      ticks, while always re-reading on reconnect `SUBSCRIBED` and foreground
 *      resume.
 *
 *   3. `src/lib/ownProfile.ts` (introduced in 886cc965546 / #5679 Ruling 25,
 *      amplified across boot readers in #7998 / #8355):
 *      Coalesces concurrent in-flight and < 2,000 ms boot `ownProfile(userId)`
 *      reads across `useUserStore`, `useInterfaceThemeHydration`,
 *      `useProfileAccountSync`, `DynamicWallet`, and `ProfilePage` into a
 *      single `get_my_full_profile` RPC with exact per-caller column/alias/JSON
 *      arrow projection, isolated caller `AbortSignal` cancellation, zero
 *      caching of errors or null rows, and synchronous `MasterBus` invalidation.
 */
import React from 'react';
import { act, cleanup, render, screen } from '@testing-library/react';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const fx = vi.hoisted(() => ({
  user: { id: '11111111-1111-4111-8111-111111111111' } as { id: string } | null,
  tableWaitlistCalls: 0,
  cashGameWaitlistCalls: 0,
  pairingQueryCalls: 0,
  ownProfileRpcCalls: 0,
  lastOwnProfileSelect: '',
  tableWaitlistResponder: vi.fn<() => Promise<{ data: unknown; error: unknown }>>(),
  cashGameWaitlistResponder: vi.fn<() => Promise<{ data: unknown; error: unknown }>>(),
  pairingQueryResponder: vi.fn<() => Promise<{ data: unknown; error: unknown }>>(),
  ownProfileResponder: vi.fn<() => Promise<{ data: unknown; error: unknown }>>(),
  rpcResponder:
    vi.fn<(name: string, args?: unknown) => Promise<{ data: unknown; error: unknown }>>(),
  watchSubscribeCbs: [] as Array<(status: string) => void>,
  watchPayloadCbs: [] as Array<(payload: Record<string, unknown>) => void>,
  pairingSubscribeCbs: [] as Array<{ topic: string; cb: (status: string) => void }>,
  pairingPayloadCbs: [] as Array<{
    topic: string;
    cb: (payload: { new: Record<string, unknown> }) => void;
  }>,
}));

vi.mock('../src/hooks/useAuthUser', () => ({
  useAuthUser: () => ({ user: fx.user }),
}));
vi.mock('../src/services/tableWarmup', () => ({ warmTable: vi.fn() }));
vi.mock('../src/services/SoundService', () => ({
  soundService: { playSeatTaken: vi.fn(), playBuyInConfirm: vi.fn() },
  haptic: { medium: vi.fn(), light: vi.fn() },
}));
vi.mock('../src/lib/cashSeatOfferTiming', () => ({
  recordCashSeatOfferStage: vi.fn(),
}));
vi.mock('../src/services/WaitlistService', () => ({
  waitlistService: {
    joinWaitlist: vi.fn(async () => null),
    getPosition: vi.fn(async () => null),
  },
}));
vi.mock('../src/stores/useArenaStore', () => ({ useArenaStore: {} }));
vi.mock('../src/stores/useClubStore', () => ({ useClubStore: {} }));
vi.mock('../src/stores/useTableStore', () => ({ useTableStore: {} }));
vi.mock('../src/stores/useUnionStore', () => ({ useUnionStore: {} }));
vi.mock('../src/stores/useWalletStore', () => ({ useWalletStore: {} }));
vi.mock('../src/stores/useSettingsStore', () => ({ useSettingsStore: {} }));
vi.mock('../src/stores/useUserStore', () => ({
  useUserStore: {
    getState: () => ({ user: fx.user }),
  },
}));
vi.mock('../src/services/RealtimeChannelService', () => ({ realtimeChannelService: {} }));

vi.mock('../src/lib/supabase', () => ({
  supabase: {
    channel: vi.fn((topic: string) => {
      const ch: Record<string, unknown> = {};
      ch.on = vi.fn((_event: string, _filter: unknown, cb: (p: any) => void) => {
        if (topic.includes('global-waitlist-auto-seat-watch')) {
          fx.watchPayloadCbs.push(cb);
        } else if (topic.startsWith('pairing-')) {
          fx.pairingPayloadCbs.push({ topic, cb });
        }
        return ch;
      });
      ch.subscribe = vi.fn((cb?: (status: string) => void) => {
        if (cb) {
          if (topic.includes('global-waitlist-auto-seat-watch')) {
            fx.watchSubscribeCbs.push(cb);
          } else if (topic.startsWith('pairing-')) {
            fx.pairingSubscribeCbs.push({ topic, cb });
          } else {
            cb('SUBSCRIBED');
          }
        }
        return ch;
      });
      ch.unsubscribe = vi.fn(() => Promise.resolve('ok'));
      return ch;
    }),
    removeChannel: vi.fn(() => Promise.resolve('ok')),
    auth: {
      getSession: vi.fn(() =>
        Promise.resolve({
          data: { session: fx.user ? { user: { id: fx.user.id } } : null },
          error: null,
        })
      ),
      onAuthStateChange: vi.fn(() => ({
        data: { subscription: { unsubscribe: vi.fn() } },
      })),
    },
    from: vi.fn((table: string) => {
      if (table === 'table_waitlist') {
        return {
          select: vi.fn().mockReturnThis(),
          eq: vi.fn().mockReturnThis(),
          in: vi.fn(() => {
            fx.tableWaitlistCalls += 1;
            return fx.tableWaitlistResponder();
          }),
        };
      }
      if (table === 'cash_game_waitlist') {
        return {
          select: vi.fn().mockReturnThis(),
          eq: vi.fn().mockReturnThis(),
          limit: vi.fn(() => {
            fx.cashGameWaitlistCalls += 1;
            return fx.cashGameWaitlistResponder();
          }),
        };
      }
      if (table === 'ca_pairing_requests') {
        const q: Record<string, unknown> = {};
        q.select = vi.fn(() => q);
        q.eq = vi.fn(() => q);
        q.gte = vi.fn(() => {
          fx.pairingQueryCalls += 1;
          return fx.pairingQueryResponder();
        });
        q.maybeSingle = vi.fn(() => {
          fx.pairingQueryCalls += 1;
          return fx.pairingQueryResponder();
        });
        return q;
      }
      return {
        select: vi.fn().mockReturnThis(),
        eq: vi.fn().mockReturnThis(),
        maybeSingle: vi.fn(async () => ({ data: null, error: null })),
      };
    }),
    rpc: vi.fn((name: string, args?: unknown) => {
      if (name === 'get_my_full_profile') {
        const builder: Record<string, unknown> = {};
        builder.eq = vi.fn(() => builder);
        builder.select = vi.fn((cols: string) => {
          fx.lastOwnProfileSelect = cols;
          return builder;
        });
        builder.abortSignal = vi.fn((signal: AbortSignal) => {
          const abortedBuilder = {
            ...builder,
            maybeSingle: vi.fn(() => {
              if (signal?.aborted) {
                return Promise.reject(
                  signal.reason ?? new DOMException('The operation was aborted.', 'AbortError')
                );
              }
              fx.ownProfileRpcCalls += 1;
              return new Promise<{ data: unknown; error: unknown }>((resolve, reject) => {
                const onAbort = () =>
                  reject(
                    signal.reason ?? new DOMException('The operation was aborted.', 'AbortError')
                  );
                signal?.addEventListener('abort', onAbort, { once: true });
                fx.ownProfileResponder().then(
                  (res) => {
                    signal?.removeEventListener('abort', onAbort);
                    if (!signal?.aborted) resolve(res);
                  },
                  (err) => {
                    signal?.removeEventListener('abort', onAbort);
                    reject(err);
                  }
                );
              });
            }),
          };
          return abortedBuilder;
        });
        builder.maybeSingle = vi.fn(() => {
          fx.ownProfileRpcCalls += 1;
          return fx.ownProfileResponder();
        });
        return builder;
      }
      return fx.rpcResponder(name, args);
    }),
  },
}));

vi.unmock('../src/core/MasterBus');

import { masterBus } from '../src/core/MasterBus';
import GlobalWaitlistListener from '../src/components/common/GlobalWaitlistListener';
import { __resetActiveLoginForTests, enrollDevice } from '../src/lib/activeLogin';
import { __resetDeviceSightingForTests } from '../src/lib/deviceSighting';
import { invalidateOwnProfileCache, ownProfile } from '../src/lib/ownProfile';
import { PLAYER_NAME_COLUMNS } from '../src/utils/playerDisplayName';

const SID_1 = '11111111-2222-4333-8444-555555555555';
const DEV_1 = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';

function tokenWith(sessionId: string): string {
  const payload = Buffer.from(JSON.stringify({ session_id: sessionId, sub: fx.user?.id ?? 'u1' }))
    .toString('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
  return `header.${payload}.sig`;
}

async function flushMicrotasks(turns = 6): Promise<void> {
  for (let i = 0; i < turns; i += 1) {
    await Promise.resolve();
  }
}

function LocationProbe() {
  const loc = useLocation();
  return React.createElement('div', { 'data-testid': 'loc' }, `${loc.pathname}${loc.search}`);
}

describe('LAW: client boot waitlist, device pairing, and ownProfile query coalescing', () => {
  beforeEach(() => {
    fx.user = { id: '11111111-1111-4111-8111-111111111111' };
    fx.tableWaitlistCalls = 0;
    fx.cashGameWaitlistCalls = 0;
    fx.pairingQueryCalls = 0;
    fx.ownProfileRpcCalls = 0;
    fx.lastOwnProfileSelect = '';
    fx.watchSubscribeCbs.length = 0;
    fx.watchPayloadCbs.length = 0;
    fx.pairingSubscribeCbs.length = 0;
    fx.pairingPayloadCbs.length = 0;
    fx.tableWaitlistResponder.mockReset().mockResolvedValue({ data: [], error: null });
    fx.cashGameWaitlistResponder.mockReset().mockResolvedValue({ data: [], error: null });
    fx.pairingQueryResponder.mockReset().mockResolvedValue({ data: [], error: null });
    fx.ownProfileResponder.mockReset().mockResolvedValue({
      data: {
        id: fx.user.id,
        username: 'kingfish',
        display_name: 'Dan',
        alias: 'KingFish',
        display_name_preference: 'alias',
        use_real_name: false,
        first_name: 'Dan',
        last_name: 'Player',
        full_name: 'Dan Player',
        avatar_url: 'https://cdn.smarter.poker/social.webp',
        arena_avatar_url: 'https://cdn.smarter.poker/arena.webp',
        use_avatar_as_profile_pic: true,
        tier: 'Newcomer',
        is_vip: true,
        vip_tier: 'diamond',
        vip_expires_at: null,
        created_at: '2026-01-01T00:00:00.000Z',
        player_number: 77,
        diamonds: 420,
        login_streak: 9,
        bio: ' Grinder ',
        player_tags: ['LAG'],
        settings: {
          theme: 'light',
          achievementNotifications: false,
          settlementAlerts: true,
        },
      },
      error: null,
    });
    fx.rpcResponder.mockReset().mockResolvedValue({ data: { ok: true }, error: null });
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' });
    localStorage.clear();
    document.body.innerHTML = '';
    masterBus.reset();
    invalidateOwnProfileCache();
    __resetActiveLoginForTests();
    __resetDeviceSightingForTests();
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    masterBus.reset();
    invalidateOwnProfileCache();
    __resetActiveLoginForTests();
    document.body.innerHTML = '';
  });

  describe('1. GlobalWaitlistListener boot mount + initial SUBSCRIBED coalescing', () => {
    it('skips duplicate table_waitlist & cash_game_waitlist queries on initial clean SUBSCRIBED, but re-reads immediately after CHANNEL_ERROR reconnect', async () => {
      vi.useFakeTimers();

      render(
        React.createElement(
          MemoryRouter,
          { initialEntries: ['/clubs/midway'] },
          React.createElement(GlobalWaitlistListener),
          React.createElement(LocationProbe)
        )
      );

      await act(async () => {
        await flushMicrotasks();
      });

      expect(fx.tableWaitlistCalls).toBe(1);
      expect(fx.cashGameWaitlistCalls).toBe(1);
      expect(fx.watchSubscribeCbs).toHaveLength(1);

      // 100 ms later (< 2,000 ms), watchChannel transitions to initial SUBSCRIBED with no errors.
      await act(async () => {
        await vi.advanceTimersByTimeAsync(100);
        fx.watchSubscribeCbs[0]('SUBSCRIBED');
        await flushMicrotasks();
      });

      // Must NOT double-fire on clean initial SUBSCRIBED!
      expect(fx.tableWaitlistCalls).toBe(1);
      expect(fx.cashGameWaitlistCalls).toBe(1);

      // Now simulate a socket drop (CHANNEL_ERROR) followed by reconnect SUBSCRIBED
      // while a seat offer was written during the disconnect gap.
      const offeredTableId = '22222222-2222-4222-8222-222222222222';
      const now = Date.now();
      fx.tableWaitlistResponder.mockResolvedValue({
        data: [
          {
            id: '33333333-3333-4333-8333-333333333333',
            table_id: offeredTableId,
            user_id: fx.user!.id,
            status: 'notified',
            notified_at: new Date(now).toISOString(),
            hold_expires_at: new Date(now + 55_000).toISOString(),
          },
        ],
        error: null,
      });

      await act(async () => {
        fx.watchSubscribeCbs.at(-1)!('CHANNEL_ERROR');
        await vi.advanceTimersByTimeAsync(1_050);
        await flushMicrotasks();
      });

      // Reconnected channel transitions to SUBSCRIBED -> MUST re-read and auto-navigate!
      await act(async () => {
        fx.watchSubscribeCbs.at(-1)!('SUBSCRIBED');
        await flushMicrotasks();
      });

      expect(fx.tableWaitlistCalls).toBe(2);
      expect(screen.getByTestId('loc').textContent).toBe(`/table/${offeredTableId}?buyin=1`);
    });

    it('re-reads on initial SUBSCRIBED when the mount refresh failed with an error', async () => {
      fx.tableWaitlistResponder
        .mockResolvedValueOnce({ data: null, error: { message: 'transient boot failure' } })
        .mockResolvedValue({ data: [], error: null });

      render(
        React.createElement(
          MemoryRouter,
          { initialEntries: ['/clubs/midway'] },
          React.createElement(GlobalWaitlistListener)
        )
      );

      await act(async () => {
        await flushMicrotasks();
      });
      expect(fx.tableWaitlistCalls).toBe(1);

      await act(async () => {
        fx.watchSubscribeCbs[0]('SUBSCRIBED');
        await flushMicrotasks();
      });

      expect(fx.tableWaitlistCalls).toBe(2);
    });
  });

  describe('2. activeLogin ca_pairing_requests boot & pairing coalescing', () => {
    it('startApproveListener skips duplicate initial SUBSCRIBED read on clean boot, coalesces concurrent resume events, and re-reads on reconnect SUBSCRIBED', async () => {
      fx.rpcResponder.mockResolvedValue({
        data: { ok: true, bound: true, device_id: DEV_1 },
        error: null,
      });
      fx.pairingQueryResponder.mockResolvedValue({ data: [], error: null });

      await enrollDevice(tokenWith(SID_1));
      await flushMicrotasks(10);

      expect(fx.pairingQueryCalls).toBe(1);
      const approveSub = fx.pairingSubscribeCbs.find((s) => s.topic.startsWith('pairing-approve:'));
      expect(approveSub).toBeDefined();

      // Clean initial SUBSCRIBED ~80 ms after boot read -> must NOT fire a 2nd read!
      approveSub!.cb('SUBSCRIBED');
      await flushMicrotasks(6);
      expect(fx.pairingQueryCalls).toBe(1);

      // Simultaneous pageshow + visibilitychange burst -> coalesces in-flight read into 1 query!
      let resolveResume!: (value: { data: unknown; error: null }) => void;
      fx.pairingQueryResponder.mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveResume = resolve;
          })
      );
      window.dispatchEvent(new Event('pageshow'));
      document.dispatchEvent(new Event('visibilitychange'));
      expect(fx.pairingQueryCalls).toBe(2);
      resolveResume({ data: [], error: null });
      await flushMicrotasks(6);

      // Channel disconnect + reconnect SUBSCRIBED -> MUST re-read missed pending request!
      fx.pairingQueryResponder.mockResolvedValue({
        data: [
          {
            id: 'req-missed-1',
            user_id: fx.user!.id,
            target_device_id: DEV_1,
            label: 'Safari On Mac',
            status: 'pending',
            created_at: new Date().toISOString(),
          },
        ],
        error: null,
      });
      approveSub!.cb('CHANNEL_ERROR');
      approveSub!.cb('SUBSCRIBED');
      await flushMicrotasks(8);

      expect(fx.pairingQueryCalls).toBe(3);
      expect(document.body.textContent).toContain('Add A New Browser?');
    });

    it('waitForPairingVerdict skips duplicate initial clean SUBSCRIBED read while re-reading after disconnect', async () => {
      fx.rpcResponder.mockImplementation(async (name: string) => {
        if (name === 'ca_claim_active_login') {
          const claims = fx.rpcResponder.mock.calls.filter((c) => c[0] === 'ca_claim_active_login');
          if (claims.length === 1) {
            return {
              data: { ok: true, needs_choice: true, devices: [{ id: DEV_1, label: 'Studio Mac' }] },
              error: null,
            };
          }
          return { data: { ok: true, bound: true, device_id: DEV_1 }, error: null };
        }
        if (name === 'ca_request_pairing') {
          return { data: { ok: true, request_id: 'pair-req-1' }, error: null };
        }
        return { data: { ok: true }, error: null };
      });
      fx.pairingQueryResponder.mockResolvedValue({ data: { status: 'pending' }, error: null });

      await enrollDevice(tokenWith(SID_1));
      await flushMicrotasks(10);

      const sameBtn = Array.from(document.querySelectorAll('button')).find((b) =>
        (b.textContent || '').includes('Same As Studio Mac')
      );
      expect(sameBtn).toBeTruthy();
      sameBtn!.click();
      await flushMicrotasks(10);

      expect(fx.pairingQueryCalls).toBe(1);
      const waitSub = fx.pairingSubscribeCbs.find((s) => s.topic === 'pairing-wait:pair-req-1');
      expect(waitSub).toBeDefined();

      // Initial clean SUBSCRIBED right after initial readVerdict -> must NOT double-query!
      waitSub!.cb('SUBSCRIBED');
      await flushMicrotasks(6);
      expect(fx.pairingQueryCalls).toBe(1);

      // Disconnect followed by reconnect SUBSCRIBED -> MUST re-read and resolve approval!
      fx.pairingQueryResponder.mockResolvedValue({ data: { status: 'approved' }, error: null });
      waitSub!.cb('TIMED_OUT');
      waitSub!.cb('SUBSCRIBED');
      await flushMicrotasks(12);

      // 1 (initial wait read) + 1 (reconnect wait read -> approved -> enrolls -> 1 approve listener boot read)
      expect(localStorage.getItem('ca_enrolled_device_id')).toBe(DEV_1);
    });
  });

  describe('3. ownProfile single-flight + 2,000 ms L1 row cache + projection + invalidation', () => {
    it('coalesces 4 concurrent boot readers + <2s follow-up across distinct projections into 1 get_my_full_profile RPC', async () => {
      const uid = fx.user!.id;
      let resolveRpc!: (v: { data: unknown; error: unknown }) => void;
      const defaultResponse = await fx.ownProfileResponder();
      fx.ownProfileRpcCalls = 0;
      fx.ownProfileResponder.mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveRpc = resolve;
          })
      );

      const storePromise = ownProfile(uid)
        .select(
          `id, ${PLAYER_NAME_COLUMNS}, first_name, last_name, full_name, avatar_url:arena_avatar_url, tier, is_vip, vip_tier, vip_expires_at, created_at, player_number`
        )
        .maybeSingle();
      const themePromise = ownProfile(uid).select('settings').maybeSingle();
      const syncAbort = new AbortController();
      const syncPromise = ownProfile(uid)
        .select(
          `id,${PLAYER_NAME_COLUMNS},bio,player_tags,login_streak,is_vip,vip_tier,vip_expires_at,profile_theme:settings->theme,achievement_notifications:settings->achievementNotifications,settlement_alerts:settings->settlementAlerts,diamonds`
        )
        .abortSignal(syncAbort.signal)
        .maybeSingle();
      const walletAbort = new AbortController();
      const walletPromise = ownProfile(uid)
        .select('diamonds')
        .abortSignal(walletAbort.signal)
        .maybeSingle();

      expect(fx.ownProfileRpcCalls).toBe(1);
      resolveRpc(defaultResponse);

      const [storeRes, themeRes, syncRes, walletRes] = await Promise.all([
        storePromise,
        themePromise,
        syncPromise,
        walletPromise,
      ]);

      expect(fx.ownProfileRpcCalls).toBe(1);
      // Aliased `avatar_url:arena_avatar_url` resolved to arena_avatar_url for useUserStore
      expect(storeRes.error).toBeNull();
      expect(storeRes.data).toMatchObject({
        id: uid,
        alias: 'KingFish',
        avatar_url: 'https://cdn.smarter.poker/arena.webp',
        player_number: 77,
      });
      expect((storeRes.data as Record<string, unknown>).diamonds).toBeUndefined();

      // Theme hydration received `settings`
      expect(themeRes.data).toEqual({
        settings: {
          theme: 'light',
          achievementNotifications: false,
          settlementAlerts: true,
        },
      });

      // ProfileAccountSync received JSON arrow projections + diamonds
      expect(syncRes.data).toMatchObject({
        id: uid,
        alias: 'KingFish',
        profile_theme: 'light',
        achievement_notifications: false,
        settlement_alerts: true,
        diamonds: 420,
      });

      // DynamicWallet received exact `diamonds` projection
      expect(walletRes.data).toEqual({ diamonds: 420 });

      // Follow-up ProfilePage read within < 2,000 ms preserves BOTH avatar_url and arena_avatar_url from L1 cache!
      const profilePageRes = await ownProfile(uid)
        .select('id, avatar_url, arena_avatar_url, diamonds')
        .maybeSingle();
      expect(fx.ownProfileRpcCalls).toBe(1);
      expect(profilePageRes.data).toEqual({
        id: uid,
        avatar_url: 'https://cdn.smarter.poker/social.webp',
        arena_avatar_url: 'https://cdn.smarter.poker/arena.webp',
        diamonds: 420,
      });
    });

    it('isolates caller AbortSignal cancellation so one aborted caller never aborts sibling in-flight callers', async () => {
      const uid = fx.user!.id;
      let resolveRpc!: (v: { data: unknown; error: unknown }) => void;
      const defaultResponse = await fx.ownProfileResponder();
      fx.ownProfileRpcCalls = 0;
      fx.ownProfileResponder.mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveRpc = resolve;
          })
      );

      const abortedCaller = new AbortController();
      const p1 = ownProfile(uid).select('diamonds').abortSignal(abortedCaller.signal).maybeSingle();
      const p2 = ownProfile(uid).select('settings').maybeSingle();

      abortedCaller.abort();
      await expect(p1).rejects.toThrow();

      resolveRpc(defaultResponse);
      const res2 = await p2;
      expect(res2.error).toBeNull();
      expect(res2.data).toEqual({
        settings: {
          theme: 'light',
          achievementNotifications: false,
          settlementAlerts: true,
        },
      });
      expect(fx.ownProfileRpcCalls).toBe(1);
    });

    it('synchronously invalidates on MasterBus mutations and never caches errors or null rows', async () => {
      const uid = fx.user!.id;

      // 1. Error responses are never cached
      fx.ownProfileResponder.mockResolvedValueOnce({
        data: null,
        error: { message: 'temporary 503' },
      });
      const errRes = await ownProfile(uid).select('diamonds').maybeSingle();
      expect(errRes.error).toEqual({ message: 'temporary 503' });
      expect(fx.ownProfileRpcCalls).toBe(1);

      // 2. Null rows are never cached
      fx.ownProfileResponder.mockResolvedValueOnce({ data: null, error: null });
      const nullRes = await ownProfile(uid).select('diamonds').maybeSingle();
      expect(nullRes.data).toBeNull();
      expect(fx.ownProfileRpcCalls).toBe(2);

      // 3. Valid row populates 2,000 ms L1 cache
      const ok1 = await ownProfile(uid).select('diamonds').maybeSingle();
      expect(ok1.data).toEqual({ diamonds: 420 });
      expect(fx.ownProfileRpcCalls).toBe(3);

      const cachedHit = await ownProfile(uid).select('diamonds').maybeSingle();
      expect(cachedHit.data).toEqual({ diamonds: 420 });
      expect(fx.ownProfileRpcCalls).toBe(3);

      // 4. MasterBus BALANCE_UPDATED synchronously invalidates cache before subscribers re-read
      fx.ownProfileResponder.mockResolvedValue({
        data: {
          id: uid,
          diamonds: 999,
          settings: { theme: 'dark' },
        },
        error: null,
      });
      masterBus.emit('BALANCE_UPDATED', { source: 'reroll' } as never);

      const freshAfterBus = await ownProfile(uid).select('diamonds').maybeSingle();
      expect(fx.ownProfileRpcCalls).toBe(4);
      expect(freshAfterBus.data).toEqual({ diamonds: 999 });
    });
  });
});
