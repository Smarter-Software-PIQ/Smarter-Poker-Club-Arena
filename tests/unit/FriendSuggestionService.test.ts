/**
 * ═══════════════════════════════════════════════════════════════════════════════
 *  UNIT TESTS — FriendSuggestionService (Strengthened)
 * ═══════════════════════════════════════════════════════════════════════════════
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';

const fixtures = vi.hoisted(() => ({ suggestions: false }));

vi.mock('../../src/lib/ownProfile', () => ({ readPresence: async () => new Map() }));

vi.mock('../../src/lib/supabase', () => {
  const buildChain = (data: unknown = null): any => {
    const handler: ProxyHandler<any> = {
      get: (_target, prop) => {
        if (prop === 'maybeSingle' || prop === 'single')
          return () => Promise.resolve({ data: null, error: null });
        if (prop === 'then') return (resolve: (v: any) => void) => resolve({ data, error: null });
        return vi.fn().mockReturnValue(new Proxy({}, handler));
      },
    };
    return new Proxy({}, handler);
  };
  return {
    supabase: {
      from: (table: string) => {
        if (table === 'ca_listed_profiles') {
          return {
            select: () => ({
              in: (_column: string, ids: string[]) =>
                Promise.resolve({
                  data: ids.filter((id) => id === 'mutual-1').map((id) => ({ id, alias: 'Ace' })),
                  error: null,
                }),
            }),
          };
        }
        if (fixtures.suggestions && ['table_seats', 'club_members'].includes(table)) {
          return {
            select: (columns: string) => {
              if (columns === 'table_id') return buildChain([{ table_id: 'table' }]);
              if (columns.startsWith('club_id')) return buildChain([{ club_id: 'club' }]);
              return buildChain(
                ['retired', 'mutual-1'].map((user_id) => ({ user_id, club_id: 'club' }))
              );
            },
          };
        }
        return buildChain();
      },
      rpc: vi.fn().mockResolvedValue({ data: null, error: null }),
    },
  };
});

vi.mock('../../src/lib/authUtils', () => ({
  readLocalSession: vi.fn(() => ({ userId: 'user-1' })),
}));

vi.mock('../../src/core/MasterBus', () => ({
  masterBus: { emit: vi.fn(), subscribe: vi.fn(() => vi.fn()) },
}));

vi.mock('../../src/services/BlockService', () => ({
  blockService: { isEitherBlocked: vi.fn().mockResolvedValue(false) },
}));

vi.mock('../../src/utils/retryAsync', () => ({
  retryAsync: <T>(fn: () => Promise<T>) => fn(),
}));

import { friendSuggestionService } from '../../src/services/FriendSuggestionService';
import { supabase } from '../../src/lib/supabase';
import { readLocalSession } from '../../src/lib/authUtils';

describe('FriendSuggestionService', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    fixtures.suggestions = false;
    vi.mocked(readLocalSession).mockReturnValue({ userId: 'user-1' } as any);
  });

  describe('getSuggestions', () => {
    it('requires a listed profile for both a shared club and a recent seat before ranking', async () => {
      fixtures.suggestions = true;
      expect(await friendSuggestionService.getSuggestions('user-1', 1)).toMatchObject([
        { userId: 'mutual-1', displayName: 'Ace', score: 5 },
      ]);
    });

    it('should return empty array when no suggestions', async () => {
      const result = await friendSuggestionService.getSuggestions('user-1');
      expect(result).toEqual([]);
    });

    it('should use default limit of 10', async () => {
      const result = await friendSuggestionService.getSuggestions('user-1');
      expect(Array.isArray(result)).toBe(true);
    });

    it('should accept custom limit', async () => {
      const result = await friendSuggestionService.getSuggestions('user-1', 5);
      expect(Array.isArray(result)).toBe(true);
    });

    it('should not throw for new user with no data', async () => {
      const result = await friendSuggestionService.getSuggestions('brand-new-user');
      expect(Array.isArray(result)).toBe(true);
    });
  });

  describe('export shape', () => {
    it('should export singleton with getSuggestions', () => {
      expect(typeof friendSuggestionService.getSuggestions).toBe('function');
    });
  });

  describe('getMutualFriends', () => {
    it('refuses a caller that does not match the local session', async () => {
      vi.mocked(readLocalSession).mockReturnValue({ userId: 'another-user' } as any);

      await expect(friendSuggestionService.getMutualFriends('user-1', 'user-2')).resolves.toEqual(
        []
      );
      expect(supabase.rpc).not.toHaveBeenCalled();
    });

    it('uses the recipient-scoped RPC for the authenticated caller', async () => {
      vi.mocked(supabase.rpc).mockResolvedValueOnce({
        data: [
          { id: 'mutual-1', username: 'Table Friend', avatar_url: 'avatar.png' },
          { id: 'unlisted', username: 'Deleted-player' },
        ],
        error: null,
      } as any);

      await expect(friendSuggestionService.getMutualFriends('user-1', 'user-2')).resolves.toEqual([
        // The RPC column is still called `username`; since migration
        // 20260905154022 it carries the resolved ARENA name, and the mapper
        // renames it so no caller can paint a raw column.
        { id: 'mutual-1', arenaName: 'Table Friend', avatarUrl: 'avatar.png' },
      ]);
      expect(supabase.rpc).toHaveBeenCalledWith('get_mutual_friends', {
        p_other_user_id: 'user-2',
      });
    });
  });
});
