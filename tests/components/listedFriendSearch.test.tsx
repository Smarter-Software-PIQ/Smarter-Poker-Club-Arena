import { fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { expect, it, vi } from 'vitest';
import FriendListPanel from '../../src/components/social/FriendListPanel';

const calls = vi.hoisted(() => ({ insert: vi.fn(), lookup: vi.fn() }));
vi.mock('../../src/hooks/useAuthUser', () => ({ useAuthUser: () => ({ user: { id: 'me' } }) }));
vi.mock('../../src/hooks/useMasterBusSubscription', () => ({ useMasterBusSubscription: vi.fn() }));
vi.mock('../../src/hooks/useProfilePresence', () => ({ useProfilePresence: () => new Map() }));
vi.mock('../../src/components/avatars/PlayerAvatar', () => ({ PlayerAvatar: () => null }));
vi.mock('../../src/components/common/PlayerNoteMarker', () => ({ NotedPlayerMark: () => null }));
vi.mock('../../src/lib/supabase', () => ({
  supabase: {
    from(table: string) {
      const listed = table === 'ca_listed_profiles';
      const hidden = { id: 'removed', username: 'Deleted-player' };
      const visible = { id: 'visible', username: 'Ace', alias: 'Ace' };
      return {
        select(columns: string) {
          return {
            eq: () => ({
              eq: () => ({
                data: columns.includes('friend_id')
                  ? [
                      { id: 1, friend_id: 'visible' },
                      { id: 2, friend_id: 'removed' },
                    ]
                  : [{ id: 3, user_id: 'test' }],
                maybeSingle: () => ({ data: null }),
              }),
            }),
            in: () => ({ data: listed ? [visible] : [visible, hidden] }),
            ilike(column: string, name: string) {
              calls.lookup(table, column, name);
              return { maybeSingle: () => ({ data: listed ? null : hidden }) };
            },
          };
        },
        insert: calls.insert,
      };
    },
  },
}));

it('omits missing profiles in both friendship directions and refuses unlisted invite targets', async () => {
  render(
    <MemoryRouter>
      <FriendListPanel onMessageClick={vi.fn()} />
    </MemoryRouter>
  );
  await screen.findByText('Ace');
  expect(screen.getAllByTitle('Message')).toHaveLength(1);
  fireEvent.click(screen.getByText('+'));
  fireEvent.change(screen.getByPlaceholderText('Enter Username...'), {
    target: { value: 'test_user' },
  });
  fireEvent.click(screen.getByText('Add'));
  await screen.findByText('User Not Found');
  expect(calls.lookup).toHaveBeenCalledWith('ca_listed_profiles', 'username', 'test\\_user');
  expect(calls.insert).not.toHaveBeenCalled();
});
