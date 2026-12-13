/**
 * Wave Q Client Reads Hardening Regression Suite:
 * - P1 Item 1: AdminDashboardPage DashboardTab single-flight + trailing rerun + debounced realtime
 * - P1 Item 2: UnionService.getMyUnions error reporting & owned preservation + ClubsPage cache preservation
 * - P1 Item 3: InvitePage transient membership read error keeps club card + Join/Retry & error-card Try Again
 * - P2 Item 6: ArenaLedger, AgentAnalyticsDashboard, PlayerActivityFeed prop-change reset + seq guard + error alert
 */
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { STORAGE_KEYS } from '../../src/lib/storage';

const IDS = vi.hoisted(() => ({
  USER_A: '10000000-0000-4000-8000-00000000000a',
  USER_B: '10000000-0000-4000-8000-00000000000b',
  CLUB_A: '30000000-0000-4000-8000-00000000000a',
  CLUB_B: '30000000-0000-4000-8000-00000000000b',
  UNION_1: '20000000-0000-4000-8000-000000000001',
  UNION_2: '20000000-0000-4000-8000-000000000002',
}));

interface RecordedQuery {
  table: string;
  selectCols: string;
  eqs: Record<string, unknown>;
  ins: Array<{ column: string; values: unknown[] }>;
  single: boolean;
}

const state = vi.hoisted(() => ({
  authUser: { id: '10000000-0000-4000-8000-00000000000a' } as { id: string } | null,
  fromHandler: null as null | ((q: RecordedQuery) => Promise<unknown> | unknown),
  rpcHandler: null as
    | null
    | ((name: string, args?: Record<string, unknown>) => Promise<unknown> | unknown),
  realtimeCallbacks: [] as Array<() => void>,
  reportErrorCalls: [] as Array<[unknown, string]>,
  membershipsMock: vi.fn(async () => []),
  joinMock: vi.fn(async () => ({ success: true, status: 'active' })),
}));

vi.mock('../../src/hooks/useAuthUser', () => ({
  useAuthUser: () => ({ user: state.authUser, isHydrating: false }),
}));

vi.mock('../../src/lib/authUtils', async (importActual) => ({
  ...(await importActual<typeof import('../../src/lib/authUtils')>()),
  getAuthUser: async () => ({ data: { user: state.authUser }, error: null }),
}));

vi.mock('../../src/hooks/useVisibilityRefresh', () => ({
  useVisibilityRefresh: () => ({ markFresh: () => undefined, isRefreshing: false }),
}));

vi.mock('../../src/hooks/useMasterBusSubscription', () => ({
  useMasterBusSubscription: () => undefined,
  useMasterBusSubscriptions: () => undefined,
}));

vi.mock('../../src/hooks/usePlayerPreference', () => ({
  usePlayerPreference: (_key: string, initial: string) => [initial, vi.fn()],
}));

vi.mock('../../src/hooks/useCanCreateUnion', () => ({
  useCanCreateUnion: () => ({ canCreate: false, loading: false }),
}));

vi.mock('../../src/utils/errorReporter', () => ({
  reportError: (err: unknown, ctx: string) => {
    state.reportErrorCalls.push([err, ctx]);
  },
  reportWarning: vi.fn(),
}));

vi.mock('../../src/utils/retryFetch', () => ({
  retryFetch: (fn: () => unknown) => fn(),
}));

vi.mock('../../src/utils/clubIdResolver', async (importActual) => ({
  ...(await importActual<typeof import('../../src/utils/clubIdResolver')>()),
  resolveClubUUID: async (id: string) => id,
  resolveClubLookupFilter: async (id: string) => ({ column: 'id', value: id }),
}));

vi.mock('../../src/utils/unionScope', () => ({
  clubGamesOrFilter: async (clubId: string) => `club_id.eq.${clubId}`,
  resolveClubUnionId: async () => null,
}));

vi.mock('../../src/utils/decodeClubInviteQr', () => ({
  decodeClubInviteQr: vi.fn(async () => null),
}));

vi.mock('../../src/components/common/Toast', () => {
  const toast = { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() };
  return { useToast: () => toast };
});

vi.mock('../../src/core/MasterBus', () => {
  const channel: Record<string, any> = {};
  channel.on = (_type: string, _filter: unknown, cb: () => void) => {
    state.realtimeCallbacks.push(cb);
    return channel;
  };
  channel.subscribe = () => channel;
  const base: Record<string, unknown> = {
    subscribe: vi.fn(() => vi.fn()),
    subscribeDebounced: vi.fn(() => vi.fn()),
    getOrCreateChannel: vi.fn(() => channel),
    removeRegisteredChannel: vi.fn(),
    registerChannelFactory: vi.fn(),
    removeChannelFactory: vi.fn(),
    emit: vi.fn(),
  };
  return {
    masterBus: new Proxy(base, {
      get: (target, key: string) => (key in target ? target[key] : () => () => undefined),
    }),
  };
});

vi.mock('../../src/services/ClubsService', () => ({
  ClubsService: {
    getUserMemberships: (...args: unknown[]) => (state.membershipsMock as any)(...args),
  },
}));

vi.mock('../../src/services/ClubJoinService', () => ({
  ClubJoinService: {
    join: (...args: unknown[]) => (state.joinMock as any)(...args),
  },
}));

vi.mock('../../src/services/ClubInviteService', () => ({
  claimInvite: vi.fn(async () => ({ success: false })),
  clearPendingInviteCode: vi.fn(),
  normalizeInviteCode: (c: string | null) => c,
  readPendingInviteCode: vi.fn(() => null),
  safeInviteNextPath: () => null,
}));

vi.mock('../../src/lib/supabase', () => {
  const from = (table: string) => {
    const rec: RecordedQuery = { table, selectCols: '', eqs: {}, ins: [], single: false };
    const builder: Record<string, any> = {};
    builder.select = (cols: string) => {
      rec.selectCols = cols;
      return builder;
    };
    builder.eq = (col: string, val: unknown) => {
      rec.eqs[col] = val;
      return builder;
    };
    builder.in = (col: string, values: unknown[]) => {
      rec.ins.push({ column: col, values });
      return builder;
    };
    for (const m of ['or', 'order', 'gte', 'lte', 'neq', 'not', 'is', 'limit', 'range']) {
      builder[m] = () => builder;
    }
    const settle = (single: boolean) => {
      rec.single = single;
      const ans = state.fromHandler
        ? state.fromHandler(rec)
        : { data: single ? null : [], error: null, count: 0 };
      return Promise.resolve(ans);
    };
    builder.maybeSingle = () => settle(true);
    builder.single = () => settle(true);
    builder.then = (resolve: (v: unknown) => unknown, reject?: (e: unknown) => unknown) =>
      settle(false).then(resolve, reject);
    return builder;
  };
  const rpc = (name: string, args?: Record<string, unknown>) =>
    Promise.resolve(state.rpcHandler ? state.rpcHandler(name, args) : { data: [], error: null });
  return {
    getAuthUser: async () => ({ data: { user: state.authUser }, error: null }),
    supabase: {
      from,
      rpc,
      channel: () => ({ on: () => ({ subscribe: () => undefined }), subscribe: () => undefined }),
      removeChannel: () => undefined,
      auth: {
        getSession: async () => ({ data: { session: null }, error: null }),
        onAuthStateChange: () => ({ data: { subscription: { unsubscribe: () => undefined } } }),
      },
    },
  };
});

import { DashboardTab } from '../../src/pages/AdminDashboardPage';
import { unionService } from '../../src/services/UnionService';
import ClubsPage from '../../src/pages/ClubsPage';
import InvitePage from '../../src/pages/InvitePage';
import ArenaLedger from '../../src/components/admin/ArenaLedger';
import AgentAnalyticsDashboard from '../../src/components/agent/AgentAnalyticsDashboard';
import PlayerActivityFeed from '../../src/components/social/PlayerActivityFeed';

describe('Wave Q P1/P2 Client Reads Hardening', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    sessionStorage.clear();
    state.authUser = { id: IDS.USER_A };
    state.fromHandler = null;
    state.rpcHandler = null;
    state.realtimeCallbacks = [];
    state.reportErrorCalls = [];
    state.membershipsMock.mockResolvedValue([]);
  });

  afterEach(() => {
    vi.useRealTimers();
    cleanup();
  });

  it('P1-1: AdminDashboardPage DashboardTab renders health and runs <=2 cycles under 10 rapid realtime reloads 100ms apart with 300ms queries', async () => {
    vi.useFakeTimers();
    let memberBatchStarts = 0;

    state.fromHandler = (q) => {
      if (q.table === 'club_members' && q.selectCols.includes('is_active')) {
        memberBatchStarts += 1;
      }
      return new Promise((resolve) => {
        setTimeout(() => {
          if (q.table === 'club_members' && q.selectCols.includes('is_active')) {
            resolve({
              data: [
                { user_id: 'u1', role: 'player', is_active: true },
                { user_id: 'u2', role: 'agent', is_active: true },
              ],
              error: null,
              count: 2,
            });
          } else if (q.table === 'tables') {
            resolve({ data: [{ id: 't1', current_players: 4, status: 'active' }], error: null });
          } else if (q.table === 'player_stats') {
            resolve({ data: [{ total_rake: 500 }], error: null });
          } else {
            resolve({ data: [], error: null, count: 1 });
          }
        }, 300);
      });
    };

    render(
      <MemoryRouter>
        <DashboardTab clubId={IDS.CLUB_A} />
      </MemoryRouter>
    );

    // Let setupRealtime register callbacks while initial 300ms load is in flight
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10);
    });
    expect(state.realtimeCallbacks.length).toBeGreaterThanOrEqual(1);
    const realtimeCb = state.realtimeCallbacks[0];

    // Fire 10 realtime reloads 100ms apart (0..900ms) while queries take 300ms
    for (let i = 0; i < 10; i++) {
      await act(async () => {
        realtimeCb();
        await vi.advanceTimersByTimeAsync(100);
      });
    }

    // Advance past debounce (450ms) + trailing query (300ms)
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1000);
    });

    // Health dashboard MUST be rendered (never trapped in skeleton spinner)
    expect(screen.getByText('Overall Club Health')).toBeTruthy();
    // Initial cycle + at most 1 debounced/trailing cycle = <= 2 cycles total!
    expect(memberBatchStarts).toBeLessThanOrEqual(2);
    expect(memberBatchStarts).toBeGreaterThanOrEqual(1);
  });

  it('P1-2a: UnionService.getMyUnions reports batch/admin/member errors and preserves owned unions', async () => {
    const adminErr = { message: 'union_admins timeout', code: '57014' };
    const batchErr = { message: 'unions batch timeout', code: '57014' };

    state.fromHandler = (q) => {
      if (q.table === 'unions' && q.eqs.owner_id === IDS.USER_A) {
        return {
          data: [
            {
              id: IDS.UNION_1,
              slug: 'alpha-union',
              name: 'Alpha Union',
              owner_id: IDS.USER_A,
              member_count: 42,
              club_count: 2,
              total_rake: 1000,
              created_at: '2026-01-01T00:00:00Z',
              updated_at: '2026-01-01T00:00:00Z',
            },
          ],
          error: null,
        };
      }
      if (q.table === 'union_admins') {
        return { data: null, error: adminErr };
      }
      if (q.table === 'club_members') {
        return { data: [{ club_id: IDS.CLUB_A }], error: null };
      }
      if (q.table === 'union_clubs' && q.ins.some((i) => i.column === 'club_id')) {
        return { data: [{ union_id: IDS.UNION_2 }], error: null };
      }
      if (q.table === 'unions' && q.ins.some((i) => i.column === 'id')) {
        return { data: null, error: batchErr };
      }
      return { data: [], error: null };
    };

    const unions = await unionService.getMyUnions(IDS.USER_A);
    expect(unions.map((u) => u.id)).toEqual([IDS.UNION_1]);
    expect(state.reportErrorCalls).toContainEqual([
      adminErr,
      'UnionService.getMyUnions.admin_unions',
    ]);
    expect(state.reportErrorCalls).toContainEqual([
      batchErr,
      'UnionService.getUserUnions.batch_unions',
    ]);
  });

  it('P1-2b: ClubsPage preserves cached union card and localStorage when getMyUnions rejects', async () => {
    const cachedUnion = {
      id: IDS.UNION_1,
      slug: 'alpha-union',
      name: 'Alpha Union',
      ownerId: IDS.USER_A,
      clubCount: 3,
      memberCount: 120,
      totalRake: 5000,
    };
    const cachedRaw = JSON.stringify([cachedUnion]);
    localStorage.setItem(STORAGE_KEYS.CLUBS_PAGE_UNIONS_CACHE, cachedRaw);
    sessionStorage.setItem(STORAGE_KEYS.INTRO_SHOWN, 'true');

    const spy = vi
      .spyOn(unionService, 'getMyUnions')
      .mockRejectedValueOnce(new Error('unions service unavailable'));

    try {
      render(
        <MemoryRouter initialEntries={['/clubs']}>
          <ClubsPage />
        </MemoryRouter>
      );

      // Visible refresh-failed notice appears
      const alert = await screen.findByRole('alert');
      expect(alert.textContent).toMatch(/Could Not Refresh Your Unions/i);
      // Cached owner union card remains visible
      expect(screen.getByText('Alpha Union')).toBeTruthy();
      // localStorage cache is untouched (not overwritten with '[]')
      expect(localStorage.getItem(STORAGE_KEYS.CLUBS_PAGE_UNIONS_CACHE)).toBe(cachedRaw);
    } finally {
      spy.mockRestore();
    }
  });

  it('P1-3: InvitePage keeps club card with Join/Retry on transient club_members error and offers Try Again on load error', async () => {
    const memErr = { message: 'club_members read timeout', code: '57014' };
    state.fromHandler = (q) => {
      if (q.table === 'clubs') {
        return {
          data: {
            id: IDS.CLUB_A,
            club_id: 12345,
            slug: 'royal-club',
            name: 'Royal Club',
            description: 'High stakes poker',
            member_count: 50,
            is_public: true,
          },
          error: null,
        };
      }
      if (q.table === 'club_members') {
        return { data: null, error: memErr };
      }
      return { data: null, error: null };
    };

    render(
      <MemoryRouter initialEntries={[`/invite/${IDS.CLUB_A}`]}>
        <Routes>
          <Route path="/invite/:clubId" element={<InvitePage />} />
        </Routes>
      </MemoryRouter>
    );

    expect(await screen.findByRole('heading', { name: 'Royal Club' })).toBeTruthy();
    expect(screen.queryByText(/This Invite/i)).toBeNull();
    expect(screen.getByRole('button', { name: 'Join Club' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Retry' })).toBeTruthy();
    cleanup();

    // Load-error card also offers Try Again without leaving the invite URL
    let clubAttempts = 0;
    state.fromHandler = (q) => {
      if (q.table === 'clubs') {
        clubAttempts += 1;
        if (clubAttempts === 1) return { data: null, error: { message: 'db down' } };
        return {
          data: {
            id: IDS.CLUB_A,
            club_id: 12345,
            slug: 'royal-club',
            name: 'Royal Club',
            member_count: 50,
          },
          error: null,
        };
      }
      return { data: null, error: null };
    };

    render(
      <MemoryRouter initialEntries={[`/invite/${IDS.CLUB_A}`]}>
        <Routes>
          <Route path="/invite/:clubId" element={<InvitePage />} />
        </Routes>
      </MemoryRouter>
    );

    const tryAgain = await screen.findByRole('button', { name: 'Try Again' });
    fireEvent.click(tryAgain);
    expect(await screen.findByRole('heading', { name: 'Royal Club' })).toBeTruthy();
    expect(clubAttempts).toBe(2);
  });

  it('P2-6a: ArenaLedger clears previous club rows and shows error when switched clubId errors', async () => {
    state.fromHandler = (q) => {
      if (q.eqs.club_id === IDS.CLUB_A) {
        if (q.table === 'audit_trail') {
          return {
            data: [
              {
                id: 'a1',
                action: 'chip_mint',
                actor_id: 'u1',
                details: null,
                created_at: '2026-12-01T00:00:00Z',
              },
            ],
            error: null,
          };
        }
        return {
          data: [
            {
              id: 'm1',
              content: 'Club A Secret Msg',
              sender_id: 'u1',
              created_at: '2026-12-01T00:00:00Z',
            },
          ],
          error: null,
        };
      }
      return { data: null, error: { message: 'club B read failed' } };
    };

    const { rerender } = render(<ArenaLedger clubId={IDS.CLUB_A} />);
    expect(await screen.findByText('Club A Secret Msg')).toBeTruthy();

    rerender(<ArenaLedger clubId={IDS.CLUB_B} />);
    expect(await screen.findByRole('alert')).toBeTruthy();
    expect(screen.queryByText('Club A Secret Msg')).toBeNull();
  });

  it('P2-6b: AgentAnalyticsDashboard clears previous club data and shows error when switched clubId errors', async () => {
    state.fromHandler = (q) => {
      if (q.eqs.club_id === IDS.CLUB_A) {
        return {
          data: [
            {
              amount: 7777,
              created_at: new Date().toISOString(),
              transaction_type: 'agent_to_player',
              clawed_back: false,
              to_user_id: 'p1',
            },
          ],
          error: null,
        };
      }
      return { data: null, error: { message: 'analytics read failed' } };
    };

    const { rerender } = render(
      <AgentAnalyticsDashboard userId={IDS.USER_A} clubId={IDS.CLUB_A} />
    );
    await waitFor(() => expect(screen.getAllByText('7,777').length).toBeGreaterThan(0));

    rerender(<AgentAnalyticsDashboard userId={IDS.USER_A} clubId={IDS.CLUB_B} />);
    expect(await screen.findByRole('alert')).toBeTruthy();
    expect(screen.queryByText('7,777')).toBeNull();
  });

  it('P2-6c: PlayerActivityFeed clears previous user items and shows error when switched userId errors', async () => {
    state.fromHandler = (q) => {
      if (q.eqs.user_id === IDS.USER_A) {
        if (q.table === 'training_user_achievements') {
          return {
            data: [
              {
                id: 'ach1',
                achievement_id: 'royal_flush_master',
                unlocked_at: new Date().toISOString(),
              },
            ],
            error: null,
          };
        }
        return { data: [], error: null };
      }
      return { data: null, error: { message: 'activity read failed' } };
    };

    const { rerender } = render(<PlayerActivityFeed userId={IDS.USER_A} />);
    expect(await screen.findByText('Royal Flush Master')).toBeTruthy();

    rerender(<PlayerActivityFeed userId={IDS.USER_B} />);
    expect(await screen.findByRole('alert')).toBeTruthy();
    expect(screen.queryByText('Royal Flush Master')).toBeNull();
  });
});
