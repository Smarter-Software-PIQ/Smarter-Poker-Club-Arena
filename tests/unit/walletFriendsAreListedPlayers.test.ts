import { beforeEach, describe, expect, it, vi } from 'vitest';

/* Dan, 2026-10-16: deleted players "must never appear in any search". The
   Wallet's friend search read `profiles` directly and offered 158 accounts
   that every other list hides (measured 2027-01-02). */
const db = vi.hoisted(() => ({ tables: {} as Record<string, unknown[]>, fail: '' }));
vi.mock('../../src/lib/supabase', () => ({
  supabase: {
    from: (table: string) => {
      let rows = (db.tables[table] ?? []) as Record<string, unknown>[];
      const q: any = {
        select: () => q,
        order: () => q,
        range: () => q,
        eq: (c: string, v: unknown) => ((rows = rows.filter((r) => r[c] === v)), q),
        in: (c: string, v: unknown[]) => ((rows = rows.filter((r) => v.includes(r[c]))), q),
        then: (ok: any, no: any) =>
          Promise.resolve(
            db.fail === table
              ? { data: null, error: new Error('down') }
              : { data: rows, error: null }
          ).then(ok, no),
      };
      return q;
    },
  },
}));
import { readWalletFriends } from '../../src/services/walletFriends';

beforeEach(() => {
  db.fail = '';
  db.tables = {
    friendships: [
      { id: 1, user_id: 'me', friend_id: 'zed', status: 'accepted' },
      { id: 2, user_id: 'ace', friend_id: 'me', status: 'accepted' },
      { id: 3, user_id: 'me', friend_id: 'gone', status: 'accepted' },
      { id: 4, user_id: 'me', friend_id: 'asked', status: 'pending' },
    ],
    ca_listed_profiles: [
      { id: 'zed', username: 'Zed' },
      { id: 'ace', username: 'Ace' },
      { id: 'asked', username: 'Asked' },
    ],
    profiles: ['zed', 'ace', 'gone', 'asked'].map((id, i) => ({ id, player_number: i + 1 })),
  };
});

describe('the friends a player can send diamonds to', () => {
  it('are accepted either way round, listed, numbered and in name order', async () => {
    expect(await readWalletFriends('me')).toEqual([
      { id: 'ace', name: 'Ace (#2)' },
      { id: 'zed', name: 'Zed (#1)' },
    ]);
  });
  it('can be only the ones on the rows being shown', async () => {
    expect(await readWalletFriends('me', ['zed', 'gone'])).toEqual([
      { id: 'zed', name: 'Zed (#1)' },
    ]);
  });
  it('are never a shorter list after a failed read', async () => {
    for (const table of ['friendships', 'ca_listed_profiles', 'profiles']) {
      db.fail = table;
      await expect(readWalletFriends('me')).rejects.toThrow('down');
    }
  });
});
