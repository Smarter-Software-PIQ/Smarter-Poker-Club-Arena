/** An owner who removed the wrong player has him back in one tap, on the same screen (2027-01-02). */
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  lifecycle: 'departed' as string,
  asked: [] as unknown[],
  bringBackMember: vi.fn(),
  toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() },
}));

vi.mock('../../src/lib/supabase', () => {
  const answer = (table: string) => {
    if (table === 'club_members') {
      return {
        data: [
          {
            user_id: 'member-1',
            role: 'player',
            chip_balance: 0,
            created_at: '2026-09-01T00:00:00Z',
            last_active: null,
            status: h.lifecycle === 'departed' ? 'suspended' : 'active',
            membership_lifecycle_status: h.lifecycle,
            total_rake: 0,
          },
        ],
        error: null,
      };
    }
    return {
      data: [{ id: 'member-1', username: 'rr_1987', alias: 'River Rat', avatar_url: '' }],
      error: null,
    };
  };
  const chainFor = (table: string) => {
    const chain: Record<string, unknown> = {};
    for (const m of ['select', 'eq', 'order', 'in', 'limit', 'abortSignal']) chain[m] = () => chain;
    chain.or = (filter: string) => {
      h.asked.push(filter);
      return chain;
    };
    chain.then = (resolve: (v: unknown) => void) => resolve(answer(table));
    return chain;
  };
  return {
    supabase: {
      from: (table: string) => chainFor(table),
    },
  };
});

vi.mock('../../src/services/MembershipService', () => ({
  MembershipService: {
    bringBackMember: (...args: unknown[]) => h.bringBackMember(...args),
    updateStatus: vi.fn(),
    updateRole: vi.fn(),
    removeMember: vi.fn(),
  },
}));
vi.mock('../../src/components/common/Toast', () => ({ useToast: () => h.toast }));
vi.mock('../../src/utils/clubIdResolver', () => ({
  resolveClubUUID: (id: string) => Promise.resolve(`uuid-of-${id}`),
}));
vi.mock('../../src/services/IntegrityActionService', () => ({
  liveSeatTableIds: vi.fn(() => Promise.resolve([])),
}));
vi.mock('../../src/utils/errorReporter', () => ({ reportError: vi.fn() }));

import { ClubMemberManagement } from '../../src/components/admin/ClubMemberManagement';

describe('A Player Staff Removed', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    h.asked = [];
    h.lifecycle = 'departed';
  });

  it('is not listed or counted as a member, and is one tap from being back', async () => {
    h.bringBackMember.mockImplementation(async () => {
      h.lifecycle = 'active';
    });
    render(<ClubMemberManagement clubId="club-7" isAdmin />);

    const key = await screen.findByRole('button', { name: 'Bring Back River Rat' });
    expect(screen.getByText('Members (0)')).toBeTruthy();
    expect(screen.getByText('Removed Players (1)')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Ban' })).toBeNull();
    // Whoever left some other way is not asked for at all.
    expect(h.asked[0]).toBe(
      'membership_lifecycle_status.eq.active,departure_reason.eq.Removed By Club Staff'
    );

    fireEvent.click(key);
    await waitFor(() => expect(screen.getByText('Members (1)')).toBeTruthy());
    expect(h.bringBackMember).toHaveBeenCalledExactlyOnceWith('club-7', 'member-1');
    expect(h.toast.success).toHaveBeenCalledWith('River Rat Is Back In The Club');
    expect(screen.queryByText(/Removed Players/)).toBeNull();
  });

  it("stays removed and says the server's reason when it is refused", async () => {
    h.bringBackMember.mockRejectedValue(new Error('This Club Is Closed'));
    render(<ClubMemberManagement clubId="club-7" isAdmin />);
    fireEvent.click(await screen.findByRole('button', { name: 'Bring Back River Rat' }));
    await waitFor(() => expect(h.toast.error).toHaveBeenCalledWith('This Club Is Closed'));
    expect(h.toast.success).not.toHaveBeenCalled();
    expect(screen.getByText('Removed Players (1)')).toBeTruthy();
  });
});
