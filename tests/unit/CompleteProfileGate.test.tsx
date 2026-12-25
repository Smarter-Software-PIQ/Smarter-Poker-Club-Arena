/**
 * ═══════════════════════════════════════════════════════════════════════════════
 *  THE PROFILE GATE — two bugs that stopped people playing (2026-08-30)
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * 1. "Select Avatar" silently failed. AvatarGallery portals to document.body at
 *    z-index 9999; CompleteProfileModal's overlay is a sibling at 10000 with an
 *    85% black fill and an 8px backdrop blur. The gallery opened every time and
 *    was painted underneath it, while AvatarGallery locked body scroll and
 *    trapped focus in a dialog nobody could see.
 *
 * 2. The gate stopped members who had already passed it. It decided from the
 *    Zustand user, which four hydration paths seed with a session stub whose
 *    avatar_url is null — the avatar lives in profiles.arena_avatar_url and a
 *    JWT does not carry it.
 *
 * Both pins are behavioural: the first asserts the two surfaces are never on
 * screen together, the second asserts the gate never opens for a complete row
 * no matter what the store says.
 */

import React from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  profileRow: { username: 'danimal5022', arena_avatar_url: '/avatars/table/free_samurai@2x.webp' },
  profileError: null as any,
  profileFailuresRemaining: 0,
  profileReadCount: 0,
  user: {
    id: 'user-1',
    username: 'danimal5022',
    display_name: 'Danimal Bekavac',
    avatar_url: '/avatars/table/free_samurai@2x.webp',
    vip_level: 'bronze',
  } as any,
  setUser: vi.fn(),
  setUserAvatar: vi.fn(),
}));

vi.mock('../../src/lib/supabase', () => {
  const builder: any = {
    select: () => builder,
    eq: () => builder,
    ilike: () => builder,
    neq: () => builder,
    update: () => builder,
    limit: () => Promise.resolve({ data: [], error: null }),
    maybeSingle: () => {
      mocks.profileReadCount += 1;
      if (mocks.profileFailuresRemaining > 0) {
        mocks.profileFailuresRemaining -= 1;
        return Promise.resolve({
          data: null,
          error: { code: '08006', message: 'connection failure' },
        });
      }
      return Promise.resolve({ data: mocks.profileRow, error: mocks.profileError });
    },
  };
  return { supabase: { from: () => builder } };
});

vi.mock('../../src/stores/useUserStore', () => ({
  useUserStore: () => ({ user: mocks.user, setUser: mocks.setUser }),
}));

vi.mock('../../src/utils/errorReporter', () => ({ reportError: vi.fn() }));
vi.mock('../../src/services/AvatarService', () => ({
  avatarService: { setUserAvatar: mocks.setUserAvatar },
}));

// The gallery's own internals are covered by AvatarGalleryAccessibility. Here it
// only has to be a portalled, fixed-position surface so the stacking question is
// the same one the browser asks.
vi.mock('../../src/components/customization/AvatarGallery', () => ({
  AvatarGallery: ({ isOpen, onClose, onAvatarChanged }: any) =>
    isOpen ? (
      <div data-testid="avatar-gallery">
        <button
          onClick={() => {
            onAvatarChanged('/avatars/table/free_fox@2x.webp');
            onClose();
          }}
        >
          Choose Fox
        </button>
        <button onClick={onClose}>Close Gallery</button>
      </div>
    ) : null,
}));

import CompleteProfileModal, {
  useCompleteProfile,
} from '../../src/components/modals/CompleteProfileModal';

beforeEach(() => {
  vi.useRealTimers();
  mocks.profileError = null;
  mocks.profileFailuresRemaining = 0;
  mocks.profileReadCount = 0;
  mocks.profileRow = {
    username: 'danimal5022',
    arena_avatar_url: '/avatars/table/free_samurai@2x.webp',
  };
  mocks.user = {
    id: 'user-1',
    username: 'danimal5022',
    display_name: 'Danimal Bekavac',
    avatar_url: '/avatars/table/free_samurai@2x.webp',
    vip_level: 'bronze',
  };
  mocks.setUser.mockReset();
  mocks.setUserAvatar.mockReset();
  mocks.setUserAvatar.mockResolvedValue(true);
});

describe('Choosing an avatar is never hidden behind the gate that demands one', () => {
  it('takes the profile modal off screen while the gallery is open, and brings it back', async () => {
    render(<CompleteProfileModal isOpen onComplete={vi.fn()} />);

    expect(screen.getByText('Complete Your Profile')).toBeTruthy();
    expect(screen.queryByTestId('avatar-gallery')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: /Avatar/i }));

    // The two surfaces are never both mounted: whichever is not being used
    // steps off the screen rather than stacking underneath.
    await waitFor(() => expect(screen.getByTestId('avatar-gallery')).toBeTruthy());
    expect(screen.queryByText('Complete Your Profile')).toBeNull();

    fireEvent.click(screen.getByText('Close Gallery'));

    await waitFor(() => expect(screen.getByText('Complete Your Profile')).toBeTruthy());
    expect(screen.queryByTestId('avatar-gallery')).toBeNull();
  });

  it('keeps the alias the player typed while the gallery is up', async () => {
    render(<CompleteProfileModal isOpen onComplete={vi.fn()} />);

    const input = screen.getByPlaceholderText('E.G. SharkPro99') as HTMLInputElement;
    fireEvent.change(input, { target: { value: 'RiverShark42' } });

    fireEvent.click(screen.getByRole('button', { name: /Avatar/i }));
    await waitFor(() => expect(screen.getByTestId('avatar-gallery')).toBeTruthy());
    fireEvent.click(screen.getByText('Close Gallery'));

    await waitFor(() =>
      expect((screen.getByPlaceholderText('E.G. SharkPro99') as HTMLInputElement).value).toBe(
        'RiverShark42'
      )
    );
  });
});

describe('The gate reads the profile row, not the session stub', () => {
  it('does not open for a member whose row has an alias and an arena avatar', async () => {
    const { result } = renderHook(() => useCompleteProfile({ id: 'user-1' }));

    await waitFor(() => expect(result.current.isReady).toBe(true));
    expect(result.current.showProfileModal).toBe(false);
    expect(result.current.profileStatus).toBe('complete');
  });

  it('does not open just because the store user arrived as a stub', async () => {
    // Exactly what IdentityDNA/AuthGuard/useAuthUser write before the profile
    // lands: the email prefix as a username and a null avatar.
    const stub = { id: 'user-1', username: 'daniel', avatar_url: null };

    const { result } = renderHook(() => useCompleteProfile(stub));

    await waitFor(() => expect(result.current.isReady).toBe(true));
    expect(result.current.showProfileModal).toBe(false);
  });

  it('opens for a row that really is incomplete', async () => {
    mocks.profileRow = { username: 'Player4821', arena_avatar_url: null } as any;

    const { result } = renderHook(() => useCompleteProfile({ id: 'user-2' }));

    await waitFor(() => expect(result.current.isReady).toBe(true));
    expect(result.current.showProfileModal).toBe(true);
    expect(result.current.profileStatus).toBe('incomplete');
  });

  it.each([
    ['Player4821', true],
    ['Player12345678a', true],
    ['Player12345678b', false],
    ['FirstRun5a0123', false],
  ] as const)('decides %s with the default Shadow Ninja avatar', async (username, incomplete) => {
    mocks.profileRow = { username, arena_avatar_url: '/avatars/table/free_ninja@2x.webp' };
    const { result } = renderHook(() =>
      useCompleteProfile({ id: '12345678-abcd-4def-8000-000000000000' })
    );
    await waitFor(() => expect(result.current.isReady).toBe(true));
    expect(result.current.showProfileModal).toBe(incomplete);
    expect(result.current.profileStatus).toBe(incomplete ? 'incomplete' : 'complete');
  });

  it('opens for a real alias with no arena avatar', async () => {
    mocks.profileRow = { username: 'danimal5022', arena_avatar_url: '' } as any;

    const { result } = renderHook(() => useCompleteProfile({ id: 'user-3' }));

    await waitFor(() => expect(result.current.isReady).toBe(true));
    expect(result.current.showProfileModal).toBe(true);
  });

  it('recovers the same signed-in account after a transient profile read failure', async () => {
    vi.useFakeTimers();
    mocks.profileFailuresRemaining = 1;

    const { result } = renderHook(() => useCompleteProfile({ id: 'user-4' }));

    await act(async () => {
      await Promise.resolve();
      await vi.advanceTimersByTimeAsync(1_000);
    });
    expect(result.current.isReady).toBe(true);
    expect(result.current.showProfileModal).toBe(false);
    expect(result.current.profileStatus).toBe('complete');
    expect(mocks.profileReadCount).toBe(2);
  });

  it('never gates on a query that remains unavailable after bounded retries', async () => {
    vi.useFakeTimers();
    mocks.profileError = { code: '08006', message: 'connection failure' };

    const { result } = renderHook(() => useCompleteProfile({ id: 'user-4' }));

    await act(async () => await Promise.resolve());
    for (const delay of [1_000, 2_000, 4_000]) {
      await act(async () => {
        await vi.advanceTimersByTimeAsync(delay);
        await Promise.resolve();
      });
    }
    expect(mocks.profileReadCount).toBe(4);
    expect(result.current.isReady).toBe(true);
    expect(result.current.showProfileModal).toBe(false);
    expect(result.current.profileStatus).toBe('unavailable');
  });

  it('does not re-litigate the gate when the store rewrites the user on token refresh', async () => {
    const { result, rerender } = renderHook(({ u }) => useCompleteProfile(u), {
      initialProps: { u: { id: 'user-1', username: 'danimal5022', avatar_url: 'x' } as any },
    });

    await waitFor(() => expect(result.current.isReady).toBe(true));

    // TOKEN_REFRESHED -> hydrateUserFromSession() replaces the object with a
    // stub. Same account, so the gate must not ask again and must not flicker.
    await act(async () => {
      rerender({ u: { id: 'user-1', username: 'daniel', avatar_url: null } as any });
    });

    expect(result.current.showProfileModal).toBe(false);
  });
});

describe('A skipped poker avatar uses the player’s assigned portrait', () => {
  it.each(['Player12345678a', 'Player4821'])('cannot finish with placeholder %s', (username) => {
    mocks.user = { ...mocks.user, id: '12345678-abcd-4def-8000-000000000000', username };
    const onComplete = vi.fn();
    const { container } = render(<CompleteProfileModal isOpen onComplete={onComplete} />);
    const input = container.querySelector('#complete-profile-alias')!;
    fireEvent.change(input, { target: { value: username } });
    expect(screen.getByRole('button', { name: /Enter Arena/i })).toBeDisabled();
    fireEvent.submit(input.closest('form')!);
    expect(mocks.setUserAvatar).not.toHaveBeenCalled();
    expect(onComplete).not.toHaveBeenCalled();
  });

  it('drops the old portrait as soon as the account changes', async () => {
    mocks.profileRow.username = 'Player4821';
    const { result, rerender } = renderHook((id: string) => useCompleteProfile({ id }), {
      initialProps: 'user-1',
    });
    await waitFor(() => expect(result.current.showProfileModal).toBe(true));
    expect(result.current.profileAvatar).toContain('free_samurai');
    mocks.profileRow = {
      username: 'Player4822',
      arena_avatar_url: '/avatars/table/free_lion@2x.webp',
    };
    rerender('user-2');
    expect(result.current.profileAvatar).toBeUndefined();
    expect(result.current.showProfileModal).toBe(false);
    await waitFor(() => expect(result.current.profileAvatar).toContain('free_lion'));
  });

  it('keeps a newer gallery choice over the initial profile without a duplicate save', async () => {
    const done = vi.fn();
    render(
      <CompleteProfileModal
        isOpen
        onComplete={done}
        profileAvatar={mocks.profileRow.arena_avatar_url}
      />
    );
    fireEvent.click(screen.getByRole('button', { name: /Avatar/i }));
    fireEvent.click(await screen.findByText('Choose Fox'));
    expect(screen.getByAltText('Your Avatar')).toHaveAttribute(
      'src',
      expect.stringContaining('free_fox')
    );
    fireEvent.click(screen.getByRole('button', { name: /Enter Arena/i }));
    await waitFor(() => expect(done).toHaveBeenCalledOnce());
    expect(mocks.setUserAvatar).not.toHaveBeenCalled();
    expect(mocks.setUser).toHaveBeenLastCalledWith(
      expect.objectContaining({ avatar_url: '/avatars/table/free_fox@2x.webp' })
    );
  });

  it('keeps the confirmed poker portrait on an alias-only save before store hydration', async () => {
    mocks.profileRow = {
      username: 'Player4821',
      arena_avatar_url: '/avatars/table/free_samurai@2x.webp',
    };
    mocks.user = { ...mocks.user, avatar_url: null };
    const { result } = renderHook(() => useCompleteProfile(mocks.user));
    await waitFor(() => expect(result.current.profileStatus).toBe('incomplete'));
    const done = vi.fn();
    render(
      <CompleteProfileModal isOpen onComplete={done} profileAvatar={result.current.profileAvatar} />
    );
    expect(screen.getByAltText('Your Avatar')).toHaveAttribute(
      'src',
      expect.stringContaining('free_samurai')
    );
    fireEvent.click(screen.getByRole('button', { name: /Enter Arena/i }));
    await waitFor(() => expect(done).toHaveBeenCalledOnce());
    expect(mocks.setUserAvatar).not.toHaveBeenCalled();
    expect(mocks.setUser).toHaveBeenCalledWith(
      expect.objectContaining({ avatar_url: mocks.profileRow.arena_avatar_url })
    );
  });

  it('previews and persists /avatars/table/free_knight@2x.webp if the user joins without choosing an avatar', async () => {
    mocks.user = {
      id: '10000000-0000-4000-8000-000000000002',
      username: 'NewShark',
      display_name: 'New Shark',
      avatar_url: null,
      vip_level: 'bronze',
    };
    const onComplete = vi.fn();

    render(<CompleteProfileModal isOpen onComplete={onComplete} />);

    const preview = screen.getByAltText('Your Avatar') as HTMLImageElement;
    expect(preview.getAttribute('src')).toContain('/avatars/table/free_knight@2x.webp');
    expect(preview.getAttribute('src')).not.toMatch(/^data:image\/svg\+xml/);

    fireEvent.click(screen.getByRole('button', { name: /Enter Arena/i }));

    await waitFor(() => expect(mocks.setUserAvatar).toHaveBeenCalledTimes(1));
    expect(mocks.setUserAvatar).toHaveBeenCalledWith(
      '10000000-0000-4000-8000-000000000002',
      '/avatars/table/free_knight@2x.webp'
    );
    expect(onComplete).toHaveBeenCalledTimes(1);
  });

  it('replaces a stale legacy letter-SVG avatar in store with Shadow Ninja on Enter Arena', async () => {
    const { generateAvatarSvg } = await import('../../src/utils/avatarGenerator');
    mocks.user = {
      id: 'user-legacy',
      username: 'OldLetterUser',
      display_name: 'Old Letter User',
      avatar_url: generateAvatarSvg('user-legacy', 'OL'),
      vip_level: 'bronze',
    };
    const onComplete = vi.fn();

    render(<CompleteProfileModal isOpen onComplete={onComplete} />);

    const preview = screen.getByAltText('Your Avatar') as HTMLImageElement;
    expect(preview.getAttribute('src')).toContain('/avatars/table/free_ninja@2x.webp');

    fireEvent.click(screen.getByRole('button', { name: /Enter Arena/i }));

    await waitFor(() => expect(mocks.setUserAvatar).toHaveBeenCalledTimes(1));
    expect(mocks.setUserAvatar).toHaveBeenCalledWith(
      'user-legacy',
      '/avatars/table/free_ninja@2x.webp'
    );
    expect(onComplete).toHaveBeenCalledTimes(1);
  });
});
