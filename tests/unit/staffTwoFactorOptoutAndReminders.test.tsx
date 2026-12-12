/**
 * TIER B — CLUB STAFF TWO-FACTOR REMINDERS (2026-12-12, security wave 2b).
 *
 * Verifies the owner's "Remind Unenrolled Staff" button in ClubStaffTwoFactorRule:
 *   - shown when not all staff are enrolled and api.remind is wired;
 *   - hidden when everyone is enrolled (ready === true) or rule is already on;
 *   - displays counts only (never names/ids), handles 0 reminded ("Turn Yours On Above"),
 *     and translates REMINDER_COOLDOWN into a clean human message.
 */
import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { ClubStaffTwoFactorRule } from '../../src/components/security/ClubStaffTwoFactorRule';
import { refusalText, type RuleApi } from '../../src/lib/secondFactor/clubStaffRule';

describe('ClubStaffTwoFactorRule reminders', () => {
  it('lets the owner remind unenrolled staff, shows count only, and hides button when ready', async () => {
    const remind = vi.fn(async () => ({
      reminded_count: 2,
      reminded_at: '2026-12-12T16:40:00Z',
      next_allowed_at: '2026-12-13T16:40:00Z',
    }));
    const api: RuleApi = {
      read: vi.fn(async () => ({
        staff_total: 3,
        staff_enrolled: 1,
        ready: false,
        enforce: false,
      })),
      set: vi.fn(),
      remind,
    };

    const view = render(<ClubStaffTwoFactorRule clubId="club-1" isOwner api={api} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Remind Unenrolled Staff' }));
    expect(remind).toHaveBeenCalledWith('club-1');
    expect(
      await screen.findByText('Reminder Sent To 2 Unenrolled Staff Members.')
    ).toBeInTheDocument();
    view.unmount();

    // When all staff are enrolled, the reminder button is hidden.
    const readyView = render(
      <ClubStaffTwoFactorRule
        clubId="club-1"
        isOwner
        api={{
          read: vi.fn(async () => ({
            staff_total: 3,
            staff_enrolled: 3,
            ready: true,
            enforce: false,
          })),
          set: vi.fn(),
          remind,
        }}
      />
    );
    expect(await screen.findByText('3 Of 3')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Remind Unenrolled Staff' })).toBeNull();
    readyView.unmount();
  });

  it('handles 0 other staff unenrolled and translates REMINDER_COOLDOWN without raw SQL', async () => {
    expect(
      refusalText({
        code: 'P0001',
        message: 'REMINDER_COOLDOWN: staff were already reminded within the last 24 hours',
      })
    ).toBe('Staff Were Already Reminded In The Last 24 Hours. Try Again Later.');

    const zeroView = render(
      <ClubStaffTwoFactorRule
        clubId="club-1"
        isOwner
        api={{
          read: vi.fn(async () => ({
            staff_total: 2,
            staff_enrolled: 1,
            ready: false,
            enforce: false,
          })),
          set: vi.fn(),
          remind: vi.fn(async () => ({
            reminded_count: 0,
            all_other_staff_enrolled: true,
          })),
        }}
      />
    );
    fireEvent.click(await screen.findByRole('button', { name: 'Remind Unenrolled Staff' }));
    expect(
      await screen.findByText(
        'All Other Club Staff Already Have Two-Factor On. Turn Yours On Above.'
      )
    ).toBeInTheDocument();
    zeroView.unmount();

    const coolView = render(
      <ClubStaffTwoFactorRule
        clubId="club-1"
        isOwner
        api={{
          read: vi.fn(async () => ({
            staff_total: 3,
            staff_enrolled: 1,
            ready: false,
            enforce: false,
          })),
          set: vi.fn(),
          remind: vi.fn(async () => {
            throw Object.assign(
              new Error('REMINDER_COOLDOWN: staff were already reminded within the last 24 hours'),
              { code: 'P0001' }
            );
          }),
        }}
      />
    );
    fireEvent.click(await screen.findByRole('button', { name: 'Remind Unenrolled Staff' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Staff Were Already Reminded In The Last 24 Hours. Try Again Later.'
    );
    coolView.unmount();
  });
});
