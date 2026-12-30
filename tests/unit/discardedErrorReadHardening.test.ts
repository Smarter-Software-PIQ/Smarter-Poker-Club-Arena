/**
 * Regression suite for Wave O discarded-error-read zeroing.
 *
 * Proves that resolved Supabase `{ data: null, error }` failures on hardened
 * client services/utilities are bound, reported via `reportError`, and never
 * poison caches, fail open on money/security gates, or zero out unread counts.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';

const {
  fromMock,
  rpcMock,
  getSessionMock,
  reportErrorMock,
  emitMock,
  subscribeMock,
  readLocalSessionMock,
} = vi.hoisted(() => ({
  fromMock: vi.fn(),
  rpcMock: vi.fn(),
  getSessionMock: vi.fn(),
  reportErrorMock: vi.fn(),
  emitMock: vi.fn(),
  subscribeMock: vi.fn(() => () => {}),
  readLocalSessionMock: vi.fn(),
}));

vi.mock('../../src/lib/supabase', () => ({
  supabase: {
    from: (...args: unknown[]) => fromMock(...args),
    rpc: (...args: unknown[]) => rpcMock(...args),
    auth: {
      getSession: (...args: unknown[]) => getSessionMock(...args),
      onAuthStateChange: vi.fn(() => ({ data: { subscription: { unsubscribe: vi.fn() } } })),
    },
  },
}));

vi.mock('../../src/utils/errorReporter', () => ({
  reportError: (...args: unknown[]) => reportErrorMock(...args),
  reportWarning: vi.fn(),
}));

vi.mock('../../src/core/MasterBus', () => ({
  masterBus: {
    emit: (...args: unknown[]) => emitMock(...args),
    subscribe: (...args: unknown[]) => subscribeMock(...args),
  },
}));

vi.mock('../../src/lib/authUtils', () => ({
  readLocalSession: (...args: unknown[]) => readLocalSessionMock(...args),
  getTokenExpiry: vi.fn(() => Date.now() + 600_000),
}));

vi.mock('../../src/utils/clubIdResolver', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/utils/clubIdResolver')>();
  return {
    ...actual,
    resolveClubUUID: vi.fn(async (id: string) => id),
  };
});

function chainReturning(result: unknown) {
  const chain: Record<string, unknown> = {};
  const self = () => chain;
  for (const method of [
    'select',
    'eq',
    'neq',
    'in',
    'gte',
    'lte',
    'is',
    'not',
    'or',
    'order',
    'limit',
    'range',
    'update',
  ]) {
    chain[method] = vi.fn(self);
  }
  chain.maybeSingle = vi.fn().mockResolvedValue(result);
  chain.single = vi.fn().mockResolvedValue(result);
  chain.then = (onFulfilled: (v: unknown) => unknown, onRejected?: (r: unknown) => unknown) =>
    Promise.resolve(result).then(onFulfilled, onRejected);
  return chain;
}

describe('Wave O discarded-error-read hardening', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('unionScope.resolveClubUnionId and clubGamesOrFilter reject on DB read error without poisoning cache', async () => {
    const { resolveClubUnionId, clubGamesOrFilter, clearUnionScopeCache } =
      await import('../../src/utils/unionScope');
    clearUnionScopeCache();

    const dbErr = { message: 'timeout', code: '57014' };
    fromMock
      .mockReturnValueOnce(chainReturning({ data: null, error: dbErr }))
      .mockReturnValueOnce(chainReturning({ data: null, error: dbErr }))
      .mockReturnValueOnce(chainReturning({ data: { union_id: 'union-999' }, error: null }));

    await expect(resolveClubUnionId('club-1')).rejects.toEqual(dbErr);
    expect(reportErrorMock).toHaveBeenCalledWith(dbErr, 'unionScope.resolveClubUnionId');

    // clubGamesOrFilter must also reject rather than silently dropping union games.
    await expect(clubGamesOrFilter('club-1')).rejects.toEqual(dbErr);

    // Because the transient error was not cached, the next call recovers the real union_id.
    const filter = await clubGamesOrFilter('club-1');
    expect(filter).toBe('club_id.eq.club-1,union_id.eq.union-999');
  });

  it('ChipFlowService.transfer fails closed on rate-limit read error and does not call transfer RPC', async () => {
    const { ChipFlowService } = await import('../../src/services/ChipFlowService');
    const rateErr = { message: 'db offline', code: '08006' };
    fromMock.mockReturnValueOnce(chainReturning({ data: null, error: rateErr }));

    await expect(
      ChipFlowService.transfer('user-a', 'user-b', 100, 'transfer', 'test')
    ).rejects.toThrow('Unable to verify transfer rate limit: db offline');

    expect(reportErrorMock).toHaveBeenCalledWith(
      rateErr,
      'ChipFlowService.transfer.rate_limit_check',
      { fromUserId: 'user-a' }
    );
    expect(rpcMock).not.toHaveBeenCalled();
  });

  it('NotificationService.markAsRead reports recount error without emitting a bogus zero count', async () => {
    const { notificationService } = await import('../../src/services/NotificationService');
    const countErr = { message: 'recount failed', code: '57014' };

    fromMock
      .mockReturnValueOnce(chainReturning({ data: { user_id: 'user-1' }, error: null }))
      .mockReturnValueOnce(chainReturning({ data: null, error: null }))
      .mockReturnValueOnce(chainReturning({ count: null, error: countErr }));

    const ok = await notificationService.markAsRead('notif-1');
    expect(ok).toBe(true);
    expect(reportErrorMock).toHaveBeenCalledWith(
      countErr,
      'NotificationService.markAsRead.recount_failed'
    );
    expect(emitMock).toHaveBeenCalledWith('NOTIFICATION_READ', {
      notifId: 'notif-1',
      allRead: false,
      userId: 'user-1',
    });
    expect(emitMock).not.toHaveBeenCalledWith('NOTIFICATION_COUNT_CHANGED', expect.anything());
  });

  it('BlockService.isBlocked clears prior account cache and throws cleanly on warmCache error', async () => {
    const { blockService } = await import('../../src/services/BlockService');
    blockService.invalidateCache();

    // Warm cache for account A with blocked user 'target-x'
    fromMock.mockReturnValueOnce(
      chainReturning({ data: [{ blocked_id: 'target-x' }], error: null })
    );
    expect(await blockService.isBlocked('account-a', 'target-x')).toBe(true);

    // Switching to account B when B's read errors must clear A's cached set and reject —
    // never returning true from account A's cache.
    const readErr = { message: 'rls timeout', code: '57014' };
    fromMock
      .mockReturnValueOnce(chainReturning({ data: null, error: readErr }))
      .mockReturnValueOnce(chainReturning({ data: [{ blocked_id: 'bad-actor' }], error: null }));

    await expect(blockService.isBlocked('account-b', 'target-x')).rejects.toEqual(readErr);
    expect(reportErrorMock).toHaveBeenCalledWith(readErr, 'BlockService.warmCache');

    // Next call for account B retries cleanly and sees only B's blocks.
    expect(await blockService.isBlocked('account-b', 'target-x')).toBe(false);
    expect(await blockService.isBlocked('account-b', 'bad-actor')).toBe(true);
  });

  it('CreditService.setCreditLine reports and throws DB error instead of false missing-agent error', async () => {
    const { CreditService } = await import('../../src/services/CreditService');
    const dbErr = { message: 'connection reset', code: '08006' };
    fromMock.mockReturnValueOnce(chainReturning({ data: null, error: dbErr }));

    await expect(CreditService.setCreditLine('user-1', 'club-1', 500, false)).rejects.toEqual(
      dbErr
    );
    expect(reportErrorMock).toHaveBeenCalledWith(
      dbErr,
      'CreditService.setCreditLine.agent_lookup',
      { userId: 'user-1', clubId: 'club-1' }
    );
    expect(rpcMock).not.toHaveBeenCalled();
  });

  it('AgentService.getAgentPlayers reports and throws agent lookup error instead of returning empty', async () => {
    const { AgentService } = await import('../../src/services/AgentService');
    const dbErr = { message: 'agents read failed', code: '57014' };
    fromMock.mockReturnValueOnce(chainReturning({ data: null, error: dbErr }));

    await expect(AgentService.getAgentPlayers('agent-1', 'club-1')).rejects.toEqual(dbErr);
    expect(reportErrorMock).toHaveBeenCalledWith(
      dbErr,
      'AgentService.getAgentPlayers.agent_lookup',
      { agentId: 'agent-1' }
    );
  });

  it('CommissionService.getRates reports and throws sub_agents read error', async () => {
    const { CommissionService } = await import('../../src/services/CommissionService');
    const subErr = { message: 'sub_agents unavailable', code: '57014' };
    fromMock
      .mockReturnValueOnce(
        chainReturning({
          data: {
            id: 'agent-1',
            club_id: 'club-1',
            commission_rate: 0.4,
            player_rakeback_rate: 0.1,
            updated_at: '2026-12-12T00:00:00Z',
          },
          error: null,
        })
      )
      .mockReturnValueOnce(chainReturning({ data: null, error: subErr }));

    await expect(CommissionService.getRates('agent-1')).rejects.toEqual(subErr);
    expect(reportErrorMock).toHaveBeenCalledWith(subErr, 'CommissionService.getRates.sub_agents', {
      agentId: 'agent-1',
    });
  });

  it('settlementLock.checkSettlementLock reports both club and lock_row errors while staying fail-open', async () => {
    const { checkSettlementLock } = await import('../../src/utils/settlementLock');
    const clubErr = { message: 'clubs read failed', code: '57014' };
    const lockErr = { message: 'locks read failed', code: '57014' };

    fromMock
      .mockReturnValueOnce(chainReturning({ data: null, error: clubErr }))
      .mockReturnValueOnce(chainReturning({ data: null, error: lockErr }));

    const result = await checkSettlementLock('club-1');
    expect(result).toEqual({ locked: false });
    expect(reportErrorMock).toHaveBeenCalledWith(clubErr, 'settlementLock.club_flag_read');
    expect(reportErrorMock).toHaveBeenCalledWith(lockErr, 'settlementLock.lock_row_read');
  });

  it('authToken.getFreshAccessToken reports getSession error and falls back to localStorage', async () => {
    const authErr = { message: 'session refresh failed', status: 503 };
    getSessionMock.mockResolvedValue({ data: { session: null }, error: authErr });
    readLocalSessionMock.mockReturnValue(null);

    const { initAuthTokenCache, getFreshAccessToken } = await import('../../src/lib/authToken');
    initAuthTokenCache();
    await vi.waitFor(() => expect(getSessionMock).toHaveBeenCalledTimes(1));
    await vi.waitFor(() =>
      expect(reportErrorMock).toHaveBeenCalledWith(authErr, 'authToken.initAuthTokenCache')
    );
    reportErrorMock.mockClear();

    readLocalSessionMock.mockReturnValueOnce({ accessToken: 'local-fallback-jwt' });
    const token = await getFreshAccessToken();
    expect(token).toBe('local-fallback-jwt');
    expect(reportErrorMock).toHaveBeenCalledWith(authErr, 'authToken.getFreshAccessToken');
  });

  it('ProfileService.getLeaderboard reports and throws read errors instead of returning empty', async () => {
    const { profileService } = await import('../../src/services/ProfileService');
    const dbErr = { message: 'profiles unavailable', code: '57014' };
    fromMock.mockReturnValueOnce(chainReturning({ data: null, error: dbErr }));

    await expect(profileService.getLeaderboard('hands', 10)).rejects.toEqual(dbErr);
    expect(reportErrorMock).toHaveBeenCalledWith(dbErr, 'ProfileService.getLeaderboard', {
      metric: 'hands',
      limit: 10,
    });
  });

  it('AchievementService.getProgress reports and throws read errors instead of returning 0', async () => {
    const { achievementService } = await import('../../src/services/AchievementService');
    const dbErr = { message: 'achievements read timeout', code: '57014' };
    fromMock.mockReturnValueOnce(chainReturning({ data: null, error: dbErr }));

    await expect(achievementService.getProgress('user-1', 'first_win')).rejects.toEqual(dbErr);
    expect(reportErrorMock).toHaveBeenCalledWith(dbErr, 'AchievementService.getProgress', {
      userId: 'user-1',
      achievementId: 'first_win',
    });
  });

  it('PromotionService.updateWagerProgress reports read error and skips update write', async () => {
    const { promotionService } = await import('../../src/services/PromotionService');
    const dbErr = { message: 'claim read failed', code: '57014' };
    fromMock.mockReturnValueOnce(chainReturning({ data: null, error: dbErr }));

    await promotionService.updateWagerProgress('claim-1', 50);
    expect(reportErrorMock).toHaveBeenCalledWith(
      dbErr,
      'PromotionService.updateWagerProgress.read',
      { claimId: 'claim-1' }
    );
    expect(fromMock).toHaveBeenCalledTimes(1);
  });
});
